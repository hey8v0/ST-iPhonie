/**
 * Fact Conflict Relation Classifier & Strict Character Epistemic Guard (Phase 3B).
 *
 * Classifies inter-evidence relations across 7 explicit categories, grades epistemic
 * credibility without naive "latest-floor" or "highest-frequency" traps, and enforces
 * hard perspective isolation (0% forbidden secret leakage to uninformed characters).
 * Pure: no DOM, no host, no persistence, 0 LLM requests.
 */
import { effectiveFieldValue, factFields, normalizeName } from '../facts/model.js';
import { isRestrictedPerspective, matchKnownNamesInText, resolvePerspectivePeople } from '../shared/entity-match.js';
import { normalizeChineseWeekdays } from '../shared/text.js';
import { compareStoryTimeRanks } from './query-intent.js';

export const FACT_NATURES = Object.freeze({
    PERMANENT_EVENT: 'permanent_event',
    CURRENT_STATE: 'current_state',
    SUPERSEDED_STATE: 'superseded_state',
    PLAN_OR_PROMISE: 'plan_or_promise',
    RETRACTED_OR_NEGATED: 'retracted_or_negated',
    RUMOR_OR_SPECULATION: 'rumor_or_speculation',
    SUBJECTIVE_BELIEF: 'subjective_belief',
    DISPUTED_CONFLICT: 'disputed_conflict',
});

export const EVIDENCE_RELATIONS = Object.freeze({
    SUPPLEMENT: 'supplement',
    UPDATE: 'update',
    SUPERSEDE: 'supersede',
    REFUTE: 'refute',
    COEXIST: 'coexist',
    DIFFERENT_TIME: 'different_time',
    DIFFERENT_BELIEF: 'different_belief',
});

export const TEMPORAL_TAGS = Object.freeze({
    CURRENT_VALID: '当前有效',
    HISTORICAL: '历史状态',
    INVALIDATED: '已失效',
    UNCONFIRMED: '尚未证实',
    REFUTED: '已被反驳',
    CHARACTER_BELIEF: '角色认知',
    DISPUTED: '状态存在争议',
});

const escapeRegExp = v => String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const RUMOR_HEARSAY_RE = /(?:传闻|谣传|谣言|传言|风传|流言|坊间传|坊间议论|(?:大家|众人|大伙|茶客|路人|酒客|闲汉|街坊|盐工|船夫|矿工|学童|食客)(?:们)?(?:都在|纷纷)(?:议论|传言|传|说)|茶客(?:们)?(?:议论|闲聊|私语|说)|路人(?:议论|传言|说)|街头巷尾|道听途说|据说|听说|听闻|听人说|听别人说|有人传|有人议论|外界传|未经证实|小道消息|\b(?:rumor(?:ed|s)?|gossip|supposedly|allegedly|hearsay|word\s+around|people\s+say)\b|噂では|噂)/i;
const SPECULATION_RE = /(?:猜测|推测|猜想|或许|也许|大概|可能|恐怕|疑似|估计|兴许|说不定|未必|不敢肯定|没准|也许是|可能是|\b(?:maybe|perhaps|probably|suspect(?:s|ed)?|might\s+be|could\s+be|guess(?:ed|ing)?)\b|たぶん|おそらく)/i;
const COUNTERFACTUAL_RE = /(?:(?:如果|要是|倘若)[^，,。！？!?]{1,22}(?:就好了|该多好|才好)|(?:如果|要是|倘若)当初(?:没有|没|不))/;
const DREAM_HYPO_RE = /(?:梦见|做梦|梦里|梦中|噩梦|幻觉|幻想|假想|假如|如果|要是|倘若|万一|假设|演戏|排练|开玩笑|玩笑话|假装|假扮|装作|戏言|\b(?:dreamt|dreamed|in\s+a\s+dream|pretend(?:ed|ing)?|if\s+only|hypothetical|joking)\b|夢の中)/i;
const PLAN_FUTURE_RE = /(?:打算|准备(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|下月|稍后|待会儿|把|将|交|递|送|给|还|搬|去|走|回|前往|离开)|决定(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|要|把|将|交|递|送|给|还|搬|去|走|回|前往)|约定(?:周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|上午|下午|晚上|傍晚|清晨|明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|[一二三四五六七八九十\d]+[月日号点]|在|于|把|将|交|递|送|给|还|一起|去|碰头|见面|会面|喝茶)|(?:相约|约好)(?:在|于|去|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|明|今|后|上午|下午|晚上|[一二三四五六七八九十\d]+点)|约在[^，,。！？!?]{1,12}(?:碰头|见面|会面|喝茶|吃饭|相见)|承诺(?:日后|以后|明天|明日|本月|会|将|一定)|答应(?:明天|明日|初[一二三四五六七八九十]|日后|以后|会|将)|发誓(?:要|会|一定)|预计|拟于|将要|将在|将于|即将|原打算|\b(?:plan(?:s|ned|ning)?\s+to|intend(?:s|ed)?\s+to|will\s+(?:give|hand|return|go|move|meet)|promised\s+to|agreed\s+to\s+meet)\b)/i;
const PLAN_EXEC_PREFIX_RE = /(?:按照|按着|按|依照|依|照着?|如|原|依原|按原|执行|完成|落实|实施|履行|兑现)$/;
const PROSPECTIVE_PLAN_WORD_RE = /计划(?:着|要|把|将|交|递|送|给|还|搬|去|走|回|前往|离开|明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|下月|稍后|待会儿)/g;
const PLAN_CANCELLED_RE = /(?:取消(?:了)?[^，,。！？!?]{0,14}(?:计划|约定|会面|见面|碰头|行程|打算|婚约|护送|出售|转交|交付|聚会|安排|约会)|(?:(?:原定|原本|原来|之前|原先)[^，,。！？!?]{0,16})?(?:约定|会面|见面|碰头|计划|行程|聚会|安排|约会|婚约)[^，,。！？!?]{0,6}(?:已|已经|正式|彻底)?(?:取消|作废|撤回|告吹)|作废|毁约|反悔|食言|违约|未能兑现|没能兑现|没去成|终究没去|放弃(?:了)?(?:计划|打算|约定|会面|见面)|搁置|泡汤|落空|推迟无限期|\b(?:cancel(?:led|ed)|called\s+off|broke\s+the\s+promise|never\s+went|abandoned\s+the\s+plan)\b)/i;
const PLAN_FULFILLED_RE = /(?:兑现(?:了)?(?:承诺|约定|诺言)|履行(?:了)?(?:约定|承诺)|如约|按约|终于完成|已经完成|全部竣工|竣工验收|彻底查清结案|已经彻底结案|彻底结案|顺利交付|如期送达|照约交出|实际改走|实际改道|\b(?:fulfilled|kept\s+the\s+promise|completed\s+the\s+plan)\b)/i;
const INTERROGATIVE_END_RE = /(?:[？?]\s*$|(?:吗|么|呢|对吗|行吗|好吗|算吗|算数吗|算不算)\s*[？?]?$)/;

const FLASHBACK_RE = /(?:回忆起?|回想起?|想起(?:当年|从前|过去|去年|前年|昔日|曾经|那年|那晚|那天|以前|旧事|往事)|(?:翻出|翻阅|读到|看到)[^，,。！？!?]{0,14}(?:旧信|泛黄旧信|旧日记|泛黄日记)|(?:旧信|旧日记|日记)(?:中|里)(?:写着|记着)|多年前|三年前|四年前|五年前|六年前|十年前|年前(?:曾|在|那次|的)|那年(?:冬天|夏天|春天|秋天)|往事|回忆中|回忆里|倒叙|早年间|\b(?:flashback|years\s+ago|remembered\s+when|recalled\s+how|back\s+in\s+those\s+days)\b)/i;
const PRESENT_RESET_RE = /(?:如今|现在|此刻|眼下|目前|今天|今日|刚才|刚刚|后来证实|后来查明|结果发现|真相是|实则|实际上|事实上|但实际上|然而实际上|终于查清|时间循环重置|时间倒流)/;

const UNVERIFIED_GUARD_RE = /(?:无人查证|尚未证实|尚无[^，,。！？!?]{0,8}证实|未经证实|未查证|并未查验|尚未查明|无从查证|毫无实证|没有实证|没有证实|并未证实|并未查证|无官文证实)/;
const CLARIFICATION_PROOF_RE = /(?:真相(?:是|其实|大白)|实则|实际上|事实上|实为|但实际上|然而实际上|澄清|辟谣|揭穿|拆穿|戳穿|揭露|水落石出|查明|查证|证实|确凿|铁证|亲眼看见|亲眼目睹|亲眼见到|亲眼查|亲眼指证|亲眼见人|亲耳听到|当场查获|当场搜出|当众打开|当面坦白|承认(?:撒谎|编造|伪造|偷拿)|(?:断定|咬定|发誓)[^，,。！？!?]{0,20}(?:绝非|并非|不是)|绝非|并非[^，,。！？!?]{1,18}而是|纯属谣言|子虚乌有|绝无此事|误会解开|真相大白|闻过[^，,。！？!?]{0,8}断定|检验实证|指证|查获实证|\b(?:in\s+fact|actually|the\s+truth\s+is|proved|eyewitness|saw\s+with\s+.*eyes|debunked|clarified|confessed)\b)/i;
const STRONG_PROOF_RE = /(?:亲眼|目睹|当场|铁证|确凿|查获|指证|戳穿|拆穿|真相大白|水落石出|检验实证|当面坦白)/;
const SELF_CORRECTION_RE = /(?:记错了|说错了|搞错了|认错了|听错了|看错了|之前(?:说|记|以为)[^，,。！？!?]{0,12}(?:错了|不准|有误)|更正|纠正|改口承认|改口确认|明确改口|刚才说错了|不对[，,].*?(?:弄错了|记错了|改口|改成)|前面设定(?:弄错|记错|有误)|\b(?:misremembered|got\s+it\s+wrong|corrected\s+himself|corrected\s+herself|my\s+mistake)\b)/i;
const USER_RETCON_RE = /(?:不对[，,].*?(?:弄错了|记错了|改口|改成)|我(?:明确)?改口|前面设定(?:弄错|记错|有误)|设定记错了|设定弄错了)/;
const SELF_CLAIM_RE = /(?:声称|坚称|宣称|自称|口口声声|矢口否认|(?:他|她)说自己(?:没有|没|从未|并没)|随口说|[\u4e00-\u9fa5A-Za-z]{2,5}说[^，,。！？!?]{1,18}(?:其实|存放在|藏在|放在|由[^，,。]{1,8}收着|交给|拿走|将于|会在))/;
const DECEPTION_LIE_RE = /(?:撒谎|说谎|谎称|编造|胡诌|故意骗|骗(?:他|她|大家|众人|过去)|嘴上(?:说|声称|应付)|表面上(?:说|答应|装作)|假称|伪造|瞒天过海|糊弄|故意隐瞒|\b(?:lied|falsely\s+claimed|made\s+up|fabricated|deceived)\b)/i;
const REFUTATION_RE = /(?:绝非|并非|纯属谣言|纯属虚构|子虚乌有|绝无此事|根本不是|其实不是|压根不是|辟谣|揭穿|拆穿|戳穿|推翻|证伪|否认(?:了)?(?:传闻|谣言|说法)|不是.*?而是|\b(?:not\s+true|false\s+rumor|debunked|refuted|never\s+happened)\b)/i;
const DOUBLE_NEGATION_RE = /(?:并非不是|不是没有|并非没有|没有否认|并未否认|没否认|没说[^，,。！？!?]{0,4}(?:没有|没)|绝非没有|不可能不是)/;
const RHETORICAL_QUESTION_RE = /(?:难道不是|岂不是|难道没|莫非不是|不是吗[？?]?|[？?]\s*$)/;

const BELIEF_VERB_RE = /(?:误以为|一直以为|错以为|以为|坚信|确信|怀疑|深信|自以为|认为|相信|觉得|猜想)(?!是自己听错)/;
const PUBLIC_ANNOUNCEMENT_RE = /(?:【公告】|全校广播|全城广播|校园广播|广播(?:中|里)?(?:公布|宣布|通知|播报)|当众(?:宣布|公布|告知|说明|宣称|揭露|澄清)|公开(?:宣布|公布|公告|通知|揭露)|向全校(?:公开)?(?:通知|宣布|公布)|张贴公告|贴出公告|公告栏|全体师生|全城皆知|众人皆知|人尽皆知|公开集会|春季集会|秋季集会|秋季音乐会|公开庆典|庙会|集市)/;
const PRIVATE_MEETING_RE = /(?:(?:在|于|躲进|关上门|反锁)[^，,。！？!?；;\n]{0,10}(?:书房|阁楼|密室|卧室|房内|房间里|内堂|里屋|屏风后|私宅|暗室|地窖)[^，,。！？!?；;\n]{0,14}(?:商量|商议|讨论|密谈|约定|计划|藏进|藏匿|藏起|低语|私语)|(?:两人|二人|独自两人)[^，,。！？!?；;\n]{0,10}(?:商量|商议|讨论|密谈|约定|计划|低语))/;
const EXCLUSIVE_DIRECTED_RE = /(?:(?:只|仅|唯独|独独|单独|仅仅)(?:当面|私下里?|悄悄地?|偷偷地?|暗中|低声|单独|亲自|口头|专门|特意)?(?:告诉|告知|转告|透露|通知|交代|叮嘱|嘱咐|说给|对|向|给|跟|与)(?:了|过)?([^，,。！？!?；;\n]{1,14})|(?:当面|私下里?|悄悄|暗中)?(?:告诉|告知|转告|通知|透露)(?:了)?([^，,。！？!?；;\n]{1,10}?)(?:一人|一个人|本人))/g;
const UNDELIVERED_COMM_RE = /(?:(?:仍|还|一直|始终|却|但|暂|终究)?(?:没|未|还没|尚未|没有|并未|未能|终究没|一直没|暂未)(?:寄出?|发出?|发出去|送出?|送达|投递|递出?|交出?|给出去|发给|寄给|送给|打开|拆开|读到|看到)|尚未(?:寄出?|发出?|送达|投递)|(?:压|锁|塞|放|留|搁|收|藏)(?:在|进|回|入)(?:抽屉|桌肚|信封|袖中|怀里|袋里|箱底|柜底|枕下|口袋|暗格)|草稿(?:没发|未发|尚未发|压着|留着)|(?:写好了?|写完了?|拟好了?|起草了?)[^，,。！？!?；;\n]{0,12}(?:却|但|可|并未|还没|尚未|没有)(?:寄|发|送|递|交))/;
const DELIVERED_OVERRIDE_RE = /(?:后来(?:寄出|发出|送达|收到|拆开|读到)|次日(?:寄出|送达|收到)|终于(?:寄出|送达|收到|拆开|读到)|已经(?:寄出|送达|收到|拆开))/;
const UNSENT_COMM_NOUN_RE = /(?:密信|信件|纸条|便条|字条|草稿|短信|消息|邮件|信)/;
const UNSENT_BACKREF_RE = /(?:密信|信件|纸条|便条|字条|草稿|短信|消息|邮件|信|它|这封|那封|这份|那份|这张|那张|此信|该信|抽屉|箱底|柜底|袖中|怀里|袋里|枕下|口袋|暗格|寄出?|发出?|发出去|送出?|送达|投递)/;
const UNSENT_CONTENT_BRIDGE_RE = /(?:信里|信中|纸条上|便条上|字条上|草稿里|写明|写着|写道|(?:上面|里面|其中)[^，,。！？!?]{0,6}(?:写|记|载|提|列|说)|内容是|密信|信件|纸条|便条|字条|草稿|信)/;
const UNSENT_CONTINUATION_START_RE = /^(?:(?:而且|并且|另外|且)\s*)?(?:(?:这封|那封|此|该)?(?:信|密信|信件|纸条|便条|字条|草稿|信纸)(?:里|中|上)|上面|里面|内容|其中)/;
const UNSENT_TARGET_INTRO_RE = /(?:针对|关于|冲着|冲|替|帮|揭发|告发|控告|指控|质问|举报|检举|弹劾|斥责|责问|怀疑|揭露|写给|寄给|送给|留给|递给|发给|转给|交给|致|给|向|对)([^，,。！？!?；;\n]{1,20})/g;
const UNSENT_BA_OBJECT_RE = /(?:把|将)([^，,。！？!?；;\n]{1,30}?)(?:密信|信件|纸条|便条|字条|草稿|短信|消息|邮件|信)/g;
const UNSENT_VERB_BOUNDARY_RE = /(?:写好了?|写完了?|写了|起草了?|草拟了?|拟好了?|拟定了?|写就|拟定|写给|留了|藏进|藏在|藏着|藏起|锁进|锁在|塞回|塞进|塞在|压在|放回|放进|放在|留在|搁在|收进|收在|没寄|未寄|没有寄|未发|没发)/;
const UNSENT_SUBJECT_BOUNDARY_RE = /(?:针对|关于|冲着|冲|替|帮|给|向|对|把|将|揭发|告发|控告|指控|质问|举报|检举|弹劾|斥责|责问|写好了?|写完了?|写了|起草了?|草拟了?|拟好了?|拟定了?|写就|拟定|写给|留了|藏进|藏在|藏着|藏起|锁进|锁在|塞回|塞进|塞在|压在|放回|放进|放在|留在|搁在|收进|收在|连夜|悄悄地?|偷偷地?|暗中|私下里?|独自|亲自|特意|刻意|早就|早已|已经|刚刚|重新|提前|反复|还是|终究|却|但|可)/;
const UNSENT_NON_AUTHOR_RE = /^(?:有人|某人|对方|别人|旁人|众人|大家|自己|他|她|它|我|你|抽屉|箱底|桌肚|信封|房间|书房|屋里|桌上|这里|那里|信纸|密信|信件|纸条|便条|字条|草稿|此信|该信|那封|这封|昨天|今天|明天|夜里|深夜|清晨|午后|傍晚|次日|翌日|事后|此前|当时|原本|本来|差点|结果|后来|随后|最终|反复|权衡|悄悄|偷偷|暗中|私下|连夜|刚刚|已经|曾经)$/;
const UNSENT_NON_AUTHOR_TAIL_RE = /(?:里|中|内|上|下|的|前|后|边|旁|处|底)$/;
const UNSENT_ACTION_CLAUSE_CUE_RE = /(?:写好了?|写完了?|写了|起草了?|草拟了?|拟好了?|拟定了?|写就|拟定|写给|留了|把|将|针对|关于|藏进|藏在|锁进|锁在|塞回|塞进|压在|放回|放进|密信|信件|纸条|便条|字条|草稿|信)/;
const LEADING_FLOOR_PREFIX_RE = /^\s*(?:第[0-9一二三四五六七八九十百千]+[楼层回章幕天日夜]\s*[：:，,、\s]*|【[^】]{1,20}】\s*)/;
const LEADING_SCENE_MODIFIER_RE = /^(?:次日|翌日|隔日|当晚|那天|那晚|昨晚|今夜|今晚|清晨|早晨|上午|中午|午后|下午|傍晚|黄昏|夜里|深夜|后来|随后|最终|于是|之后|在[^，,]{1,10}[里中内旁前下])\s*/;

export function isSentenceUndeliveredComm(sent = '') {
    const s = String(sent || '');
    return UNDELIVERED_COMM_RE.test(s) && !DELIVERED_OVERRIDE_RE.test(s);
}

/**
 * Merges adjacent sentences within a single floor/paragraph when a trailing sentence declares
 * an unsent/drawer-hidden status for a letter/draft introduced in the immediately preceding
 * sentence(s). Prevents splitting a 2-sentence unsent letter into an unprotected body sentence
 * plus a standalone drawer sentence (P0-2).
 */
export function groupAdjacentUnsentCommUnits(sents = []) {
    const list = Array.isArray(sents) ? sents.map(s => String(s || '').trim()).filter(Boolean) : [];
    if (list.length <= 1) {
        return list.map(text => ({
            text,
            isUnsentGroup: Boolean(isSentenceUndeliveredComm(text) && UNSENT_COMM_NOUN_RE.test(text)),
        }));
    }
    const merged = [];
    for (let i = 0; i < list.length; i += 1) {
        const cur = list[i];
        const curIsUnsent = isSentenceUndeliveredComm(cur) && UNSENT_BACKREF_RE.test(cur);
        if (curIsUnsent && merged.length > 0) {
            let pulled = 0;
            const buf = [cur];
            while (pulled < 2 && merged.length > 0) {
                const prev = merged[merged.length - 1];
                if (prev.isUnsentGroup) break;
                if (!UNSENT_CONTENT_BRIDGE_RE.test(prev.text) || DELIVERED_OVERRIDE_RE.test(prev.text)) break;
                merged.pop();
                buf.unshift(prev.text);
                pulled += 1;
                if (
                    !UNSENT_CONTINUATION_START_RE.test(prev.text)
                    && UNSENT_COMM_NOUN_RE.test(prev.text)
                    && /(?:写|起草|草拟|拟|留|藏|把|将|针对|关于|一封|一张|一份)/.test(prev.text)
                ) {
                    break;
                }
            }
            if (pulled > 0) {
                merged.push({ text: buf.join(''), isUnsentGroup: true });
                continue;
            }
        }
        merged.push({
            text: cur,
            isUnsentGroup: Boolean(isSentenceUndeliveredComm(cur) && UNSENT_COMM_NOUN_RE.test(cur)),
        });
    }
    return merged;
}

/**
 * Deterministically separates true agent/author from target/recipient on an unsent communication
 * (P0-1). Strictly extracts author from the leading subject position BEFORE object/target intro
 * markers (`针对/关于/揭发/质问/给/向/对/把/将`) and writing/hiding verbs, and NEVER falls back
 * to a target/recipient when the author is absent from `people`.
 */
export function parseUnsentCommRoles(text = '', people = []) {
    const clean = String(text || '').replace(LEADING_FLOOR_PREFIX_RE, '').trim();
    const targetSet = new Set();

    // 1. Collect all people introduced by target/recipient/patient markers (`针对/关于/揭发/质问/给/向/对...`)
    UNSENT_TARGET_INTRO_RE.lastIndex = 0;
    for (const m of clean.matchAll(UNSENT_TARGET_INTRO_RE)) {
        const rawSpan = String(m[1] || '');
        const verbCut = rawSpan.search(UNSENT_VERB_BOUNDARY_RE);
        const targetSpan = verbCut >= 0 ? rawSpan.slice(0, verbCut) : rawSpan;
        for (const p of matchPeopleInSpan(targetSpan, people)) {
            targetSet.add(p);
        }
    }

    // 2. Collect all people inside `把/将 ... (密信|信件|信|纸条|草稿)` object spans
    UNSENT_BA_OBJECT_RE.lastIndex = 0;
    for (const m of clean.matchAll(UNSENT_BA_OBJECT_RE)) {
        for (const p of matchPeopleInSpan(String(m[1] || ''), people)) {
            targetSet.add(p);
        }
    }

    // 3. Extract leading subject strictly BEFORE earliest target/object/action/adverb boundary
    let knownAuthor = '';
    let rawAuthor = '';
    const clauses = clean.split(/[，,。！？!?；;\n]+/).map(s => s.trim()).filter(Boolean);
    const actionClause = clauses.find(c => UNSENT_ACTION_CLAUSE_CUE_RE.test(c)) || clauses[0] || '';
    const clauseLead = actionClause
        .replace(LEADING_FLOOR_PREFIX_RE, '')
        .replace(LEADING_SCENE_MODIFIER_RE, '')
        .trim();
    const bIdx = clauseLead.search(UNSENT_SUBJECT_BOUNDARY_RE);
    const subjectSpan = bIdx > 0 ? clauseLead.slice(0, bIdx).trim() : '';

    if (subjectSpan) {
        const matchedKnown = matchPeopleInSpan(subjectSpan, people).filter(n => !targetSet.has(n));
        if (matchedKnown.length) {
            knownAuthor = matchedKnown[matchedKnown.length - 1];
            rawAuthor = knownAuthor;
        } else {
            const rawMatch = subjectSpan.match(/(?:^|[\s、和与跟])([\u4e00-\u9fa5]{2,4})$/);
            const cand = rawMatch ? rawMatch[1] : '';
            if (
                cand
                && !targetSet.has(cand)
                && !GENERIC_PERSON_STOP.has(cand)
                && !UNSENT_NON_AUTHOR_RE.test(cand)
                && !UNSENT_NON_AUTHOR_TAIL_RE.test(cand)
            ) {
                rawAuthor = cand;
            }
        }
    }

    const author = knownAuthor || rawAuthor;

    // 4. Any other known person mentioned anywhere in the unsent communication who is NOT the confirmed author
    // is treated conservatively as an unnotified target/non-author (NEVER promoted to author).
    const authorNorm = author ? normalizeName(author) : '';
    for (const p of matchPeopleInSpan(clean, people)) {
        if (authorNorm && normalizeName(p) === authorNorm) continue;
        targetSet.add(p);
    }

    return {
        knownAuthor,
        rawAuthor,
        author,
        targets: [...targetSet],
    };
}
const PRIVATE_CHANNEL_PATTERNS = [
    /(?:给|向|对)([^，,。！？!?；;\n]{1,12}?)(?:发了?|寄了?|写了?|递了?|塞了?|打了个?|打了|拨了?|传了?|留了?)(?:一?[条封张通份个])?(?:短信|微信|私信|消息|语音|邮件|电报|纸条|便条|字条|信件?|密信|电话|语音电话|视频电话)/g,
    /(?:发|寄|写|递|塞)(?:了)?(?:一?[条封张份个])?(?:短信|微信|私信|消息|语音|邮件|电报|纸条|便条|字条|信件?|密信)(?:给)([^，,。！？!?；;\n]{1,12})/g,
    /(?:发|寄|写|拟|留)(?:好了?|完了?|了)?(?:一?[条封张份个])?(?:给|向|对)([^，,。！？!?；;\n]{1,12}?)(?:的)?(?:短信|微信|私信|消息|语音|邮件|电报|纸条|便条|字条|信件?|密信)/g,
    /(?:与|和|跟)([^，,。！？!?；;\n]{1,12}?)(?:私聊|通话|通电话|打(?:了|过)?电话|发短信|发私信|传纸条)/g,
];
const INNER_THOUGHT_RE = /(?:心里|心中|心底|内心|暗自|暗暗|心下|私心里?)(?:却|还|仍|依然|早已|已经|暗|悄悄|默默|一直|始终){0,3}(?:暗想|暗道|默念|想着|盘算|决定|明白|清楚|知道|思忖|嘀咕|戒备|提防|防备|警惕|怀疑|怨恨|忌惮|记恨|不满|放不下|没放下|并未原谅|没有原谅|释怀|原谅|放下|松了口气|不再计较|信赖|信任|动容|愧疚|厌恶|敌视|冷笑)/;
const SURFACE_ACTION_RE = /(?:表面上?|面上)(?=道歉|握手|和解|和好|微笑|笑笑|答应|客气|寒暄|和气|礼貌|装作|点头|应承)/g;
const WHISPER_RE = /(?:凑到|伏在|附在)([^，,。！？!?；;\n]{2,10}?)(?:耳边|耳畔)(?:低语|轻声说|悄悄说|压低声音说|说道)/g;
const PRIVATE_GUESS_RE = /([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:只|只是|仅仅|不过|暗自|心里)(?:猜到|猜测|猜想|怀疑|隐约觉得|隐约怀疑)/g;
const SURPRISE_PLAN_TARGET_RE = /(?:(?:给|为|替|对)([^，,。！？!?；;\n]{2,18}?)(?:策划|筹备|准备|安排|办|布设|设下|制造)[^，,。！？!?；;\n]{0,16}(?:惊喜|秘密派对|惊喜派对|秘密求婚|求婚惊喜|陷阱|埋伏|圈套|整蛊|恶作剧)|(?:策划|筹备|准备|安排)[^，,。！？!?；;\n]{0,10}(?:给|为|对)([^，,。！？!?；;\n]{2,18}?)(?:的)?[^，,。！？!?；;\n]{0,10}(?:惊喜|秘密派对|惊喜派对|求婚|陷阱|埋伏|圈套|整蛊|恶作剧)|\b(?:planning|preparing|organizing|arranging|setting\s+up)\s+(?:a\s+)?(?:surprise|trap|ambush|prank)[^.!?\n]{0,24}\b(?:for|against)\s+([A-Za-z]{2,20})\b)/gi;
const SECRET_CUE_RE = /(?:【(?:秘密|只有[^】\n]{1,14}知道)】|第四面墙|上帝视角|幕后真相|的秘密|秘密|密室|私密|暗中|暗地里|暗藏|私藏|藏匿|密藏|私自|暗自|不为人知|独自知晓|偷偷|悄悄|背地里|私下里?|低声(?:讨论|商量|商议|说道|告诉|告知|转告|通知)|耳边低语|压低声音|偷听|旁听|窃听|说漏嘴|瞒着|隐瞒|隐去了?|守口如瓶|只字未提|绝口不提|闭口未提|没有透露|未透露|并未透露|(?:只|仅|唯独|独独|单独)(?:当面|私下里?|悄悄|偷偷|暗中|低声|亲自)?(?:告诉|告知|转告|通知|透露)|(?:没|未|没有|并未)(?:说|提)(?:起|及|到)?(?:去哪|地点|在哪|具体|原因|真相|时间|日期|名字|是谁|[^，,。！？!?；;\n]{0,8}(?:密码|暗语|秘密|去向|下落|时间|日期|地点|真相|原因|计划|原稿|信封|车票|钥匙))|(?:仍|还|暂|尚|却|并)?(?:没|没有|未|并未|未曾)(?:跟|和|同|向|对|给)[^，,。！？!?；;\n]{1,12}(?:提(?:起|及|过)?|说(?:起|过|明|出)?|讲(?:起|过|明)?|谈(?:起|及|过)?|聊(?:起|过)?|透露|告知|告诉|通知|打招呼|交代|透风)|趁着?[^，,。！？!?；;\n]{1,10}(?:不在|离开|外出|睡着|未归)|(?:避开|避着|绕开)[^，,。！？!?；;\n]{1,10}|(?:对|向)[^，,。！？!?；;\n]{1,10}(?:保密|隐瞒|守口如瓶|只字未提|绝口不提|闭口不谈)|不让[^，,。！？!?]{1,10}知道|绝不能让[^，,。！？!?]{1,10}(?:知道|知晓)|别让[^，,。！？!?]{1,10}(?:知道|知晓)|(?:(?:绝|决)?不(?:可|能|得|准|要)|切勿|严禁|禁止|千万别|万不可)(?:告知|告诉|通知|透露给?)|(?:(?:绝|决)?不(?:可|能|得|准|要)?|切勿|严禁|禁止)(?:向|对|给|跟)[^，,。！？!?；;\n]{1,14}(?:告知|告诉|通知|透露|提起|提及|言明|说漏|泄露)|不要告诉|绝不告诉|(?:仍|还|暂|尚)?(?:没有|未|并未|未曾)(?:告诉|告知|通知|透露给?)[^，,。！？!?]{1,10}|(?:给|为|替|对)[^，,。！？!?；;\n]{1,18}(?:策划|筹备|准备|安排|设下|布设)[^，,。！？!?；;\n]{0,16}(?:惊喜|秘密派对|惊喜派对|求婚|陷阱|埋伏|圈套|整蛊|恶作剧)|(?:策划|筹备|准备|安排)[^，,。！？!?；;\n]{0,10}(?:给|为|对)[^，,。！？!?；;\n]{1,18}(?:的)?[^，,。！？!?；;\n]{0,10}(?:惊喜|秘密派对|惊喜派对|求婚|陷阱|埋伏|圈套|整蛊|恶作剧)|故意骗[^，,。！？!?]{1,12}说|蒙在鼓里|毫不知情|不知情|并不知道|尚不知晓|不知道|一无所知|(?:并不|并没|根本不|完全不|没|不)在场|不在身边|独自[^，,。！？!?；;\n]{0,16}(?:密谋|密谈|会见|密室)|(?:只有|仅有|仅限|唯独|仅)[^，,。！？!?；;\n]{1,16}(?:知道|知晓|知情|晓得|明白|掌握|发现)|[\u4e00-\u9fa5A-Za-z]{2,8}(?:并|却|仍|还|至今|完全|根本|尚|暂)?不知(?:原因|内情|原委|真相|实情|底细|此事|详情|背后|其中|其因|(?=[，,。！？!?；;、\s*）》」』]|$))|\b(?:secretly|in\s+secret|hidden\s+from|kept\s+secret\s+from|unaware|doesn't\s+know|didn't\s+know|was\s+absent|were\s+absent|not\s+present|behind\s+[A-Za-z]{2,16}'s\s+back|met\s+[^.!?\n]{1,24}\s+alone|planning\s+(?:a\s+)?surprise)\b)/i;
const ABSENT_SCENE_RE = /(?:([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:并|根本|完全|当时)?(?:不|没)在场|([\u4e00-\u9fa5A-Za-z]{2,10}?)不在身边|趁着?([\u4e00-\u9fa5A-Za-z]{2,10}?)不在(?:场|身边)?|\bwhile\s+([A-Za-z]{2,16})\s+(?:was|were|is)\s+(?:absent|away|not\s+there|asleep|unaware)\b|\b([A-Za-z]{2,16})\s+(?:was|were)\s+(?:absent|not\s+present)\b)/i;
const FOURTH_WALL_HEADER_RE = /(?:第四面墙|上帝视角|幕后真相|作者备注|剧透备忘|隐藏真相)/;
const DISCLOSURE_CUE_RE = /(?:告诉(?:了)?|告知(?:了)?|向[^，,。！？!?]{1,10}(?:澄清|坦白|和盘托出|揭晓|说明|透露|交代|亮明)|当面(?:告诉|揭穿|说出|坦白)|终于(?:得知|知道了|明白了|发现)|亲眼(?:看见|发现|目睹)|当场(?:发现|撞见|听见)|揭开了真相|真相大白|\b(?:told|confessed\s+to|revealed\s+to|learned\s+the\s+truth|found\s+out|discovered)\b)/i;

const GENERIC_PERSON_STOP = new Set([
    '大家', '众人', '别人', '外人', '旁人', '路人', '他们', '她们', '我们', '你们', '自己', '对方',
    '所有', '全部', '没人', '无人', '有人', '任何人', '谁都', '这里', '那里', '现在', '如今', '当时',
]);

function hasProspectivePlanWord(text = '') {
    PROSPECTIVE_PLAN_WORD_RE.lastIndex = 0;
    let m;
    while ((m = PROSPECTIVE_PLAN_WORD_RE.exec(text))) {
        const before = text.slice(Math.max(0, m.index - 4), m.index).trim();
        if (!PLAN_EXEC_PREFIX_RE.test(before)) return true;
    }
    return false;
}

function splitSentences(text = '') {
    return (String(text || '').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
}

function matchPeopleInSpan(span = '', knownPeople = []) {
    const cleanSpan = String(span || '');
    if (!cleanSpan) return [];
    const filtered = (Array.isArray(knownPeople) ? knownPeople : [])
        .map(p => String(p || '').trim())
        .filter(name => name.length >= 1 && !GENERIC_PERSON_STOP.has(name));
    if (!filtered.length) return [];
    const minLen = filtered.some(n => n.length === 1) ? 1 : 2;
    return matchKnownNamesInText(cleanSpan, filtered, { minLength: minLen });
}

const TRAILING_EPISTEMIC_TAIL_RE = /(?:知道|知晓|晓得|得知|察觉|看见|看到|发现|听见|听到|了解|明白|知情|此事|这件事|真相|秘密).*$/;
const BAD_FALLBACK_ACTOR_CHAR_RE = /[把将从在用并且而的了着过捡拿藏放去来到里中上下缝门窗桌箱]/;

/**
 * Extracts who is explicitly hidden from, who knows, and who is disclosed to in a text span.
 */
export function extractEpistemicAudience(text = '', knownPeople = [], { speaker = '' } = {}) {
    const raw = String(text || '');
    const hiddenFrom = [];
    const knownBy = [];
    const disclosedTo = [];
    const guessedBy = [];
    const people = [...new Set((Array.isArray(knownPeople) ? knownPeople : []).map(s => String(s || '').trim()).filter(s => s.length >= 1 && !GENERIC_PERSON_STOP.has(s)))];
    if (speaker && speaker.length >= 1 && !/^(?:旁白|助手|系统|用户|我|茶客|路人)$/.test(speaker)) {
        if (!people.includes(speaker)) people.push(speaker);
    }
    const knownPeopleSet = new Set(people);
    const addUnique = (arr, name) => {
        const clean = String(name || '').trim();
        if (!clean || GENERIC_PERSON_STOP.has(clean)) return;
        if (clean.length < 2 && !knownPeopleSet.has(clean)) return;
        if (!arr.includes(clean)) arr.push(clean);
    };

    // 0. Guess / suspicion extraction (kept distinct from verified knowledge: guessing NEVER confirms a secret!)
    PRIVATE_GUESS_RE.lastIndex = 0;
    for (const m of raw.matchAll(PRIVATE_GUESS_RE)) {
        const span = m[1] || '';
        const matched = matchPeopleInSpan(span, people);
        if (matched.length) matched.forEach(n => addUnique(guessedBy, n));
        else if (span.length >= 2 && span.length <= 4 && !BAD_FALLBACK_ACTOR_CHAR_RE.test(span)) addUnique(guessedBy, span);
    }

    // 1. Explicit 【只有X知道】 tags and "X的秘密" ownership
    for (const m of raw.matchAll(/【只有([^】\n]{2,16})知道】/g)) {
        const matched = matchPeopleInSpan(m[1], people);
        if (matched.length) matched.forEach(n => addUnique(knownBy, n));
        else {
            for (const part of m[1].split(/[、,，和与跟]/)) addUnique(knownBy, part);
        }
    }
    for (const m of raw.matchAll(/(?:是|属于)([\u4e00-\u9fa5A-Za-z]{2,12}?)的秘密/g)) {
        const matched = matchPeopleInSpan(m[1], people);
        if (matched.length) matched.forEach(n => addUnique(knownBy, n));
        else if (m[1].length >= 2 && m[1].length <= 4 && !BAD_FALLBACK_ACTOR_CHAR_RE.test(m[1])) addUnique(knownBy, m[1]);
    }

    // 1b. Ear whispers & inner thoughts (presence in the same room does NOT grant overheard whisper or mind-reading!)
    WHISPER_RE.lastIndex = 0;
    for (const m of raw.matchAll(WHISPER_RE)) {
        const recipMatched = matchPeopleInSpan(m[1] || '', people);
        for (const r of recipMatched) { addUnique(knownBy, r); addUnique(disclosedTo, r); }
        const before = raw.slice(Math.max(0, (m.index || 0) - 24), m.index || 0);
        const spkMatched = matchPeopleInSpan(before, people);
        if (spkMatched.length) addUnique(knownBy, spkMatched[spkMatched.length - 1]);
    }
    if (INNER_THOUGHT_RE.test(raw)) {
        for (const sent of splitSentences(raw)) {
            const idx = sent.search(INNER_THOUGHT_RE);
            if (idx < 0) continue;
            const before = sent.slice(0, idx);
            // Check local clause immediately before `心里/内心/暗自` first (`温宁心里早已释怀` -> `温宁`).
            // If omitted subject after comma (`谢衡表面道歉并与温宁当众握手，心里却仍戒备`), attribute to
            // the grammatical SUBJECT (first non-prepositional person) of the preceding clause (`谢衡`),
            // NEVER to a prepositional object (`与温宁` / `对温宁`)!
            const lastSep = Math.max(before.lastIndexOf('，'), before.lastIndexOf(','), before.lastIndexOf('；'), before.lastIndexOf(';'));
            const localBefore = lastSep >= 0 ? before.slice(lastSep + 1) : before;
            const nonPrepPeople = span => matchPeopleInSpan(span, people).filter(name => {
                const pos = span.indexOf(name);
                if (pos <= 0) return true;
                return !/[与和跟对向给朝冲被把将着]/.test(span[pos - 1]);
            });
            const localThinkers = nonPrepPeople(localBefore);
            if (localThinkers.length) {
                addUnique(knownBy, localThinkers[localThinkers.length - 1]);
            } else {
                const prevSubjects = nonPrepPeople(before);
                if (prevSubjects.length) addUnique(knownBy, prevSubjects[0]);
            }
        }
    }

    // 2. Explicit hiddenFrom patterns: "瞒着X / 背着X / 不可告知X / 绝不向X提起 / 没跟X提起 / 趁X不在 / 避开X / 对X保密 / X不知(情/道) / 策划给X的惊喜"
    const hidePatterns = [
        /(?:瞒着|背着|隐瞒|避开|避着|绕开|(?:绝|决)?不(?:能|可|得|准)?让|切莫让|别让|(?:(?:绝|决)?不(?:可|能|得|准|要)|切勿|严禁|禁止|千万别|万不可)(?:告知|告诉|透露给?)|不要告诉|切莫告诉|绝不告诉|(?:仍|还|暂|尚)?(?:没有|未|并未|未曾)(?:告诉|告知|透露给?))([^，,。！？!?；;\n]{2,18})/g,
        /(?:(?:绝|决)?不(?:可|能|得|准|要)?|切勿|严禁|禁止)(?:向|对|给|跟)([^，,。！？!?；;\n]{2,14}?)(?:告知|告诉|透露|提起|提及|言明|说漏|泄露)/g,
        /(?:仍|还|暂|尚|却|并)?(?:没|没有|未|并未|未曾)(?:跟|和|同|向|对|给)([^，,。！？!?；;\n]{2,14}?)(?:提(?:起|及|过)?|说(?:起|过|明|出)?|讲(?:起|过|明)?|谈(?:起|及|过)?|聊(?:起|过)?|透露|告知|告诉|打招呼|交代|透风)/g,
        /趁着?([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:不在(?:场|身边)?|离开|外出|睡着|未归)/g,
        /(?:对|向)([\u4e00-\u9fa5A-Za-z]{2,12}?)(?:保密|隐瞒|守口如瓶|只字未提|绝口不提|三缄其口|闭口不谈)/g,
        /([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:还|仍|依然|根本|完全|至今|一直|目前|当时|并|却|尚|暂)?(?:毫不知情|不知情|并不知道|尚不知晓|不知道|蒙在鼓里|被蒙在鼓里|一无所知|(?:并不|并没|没|不)在场|不在身边|不知(?=[，,。！？!?；;、\s*）》」』]|$|此事|真相|原因|内情|原委|实情|底细|背后|其中|其因))/g,
        /([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:对|关于|对于)[^，,。！？!?；;\n]{1,28}?(?:还|仍|依然|根本|完全|至今|一直|目前|当时|并|却|尚)?(?:毫不知情|不知情|并不知道|尚不知晓|不知道|一无所知|蒙在鼓里|不知(?=[，,。！？!?；;、\s*）》」』]|$|此事|真相|原因|内情|原委|实情|底细))/g,
        /\b(?:while\s+)?([A-Za-z]{2,16})\s+(?:was|were|is)\s+(?:absent|away|not\s+there|not\s+present|unaware)\b/gi,
        /\b(?:hidden\s+from|kept\s+secret\s+from|behind)\s+([A-Za-z]{2,16})(?:'s\s+back)?\b/gi,
        /\b([A-Za-z]{2,16})\s+(?:didn't|did\s+not|doesn't|does\s+not)\s+know\b/gi,
    ];
    for (const re of hidePatterns) {
        for (const m of raw.matchAll(re)) {
            const span = m[1] || '';
            const matched = matchPeopleInSpan(span, people);
            if (matched.length) {
                matched.forEach(n => addUnique(hiddenFrom, n));
            } else {
                const stripped = span.replace(TRAILING_EPISTEMIC_TAIL_RE, '').trim();
                for (const part of stripped.split(/[、,，和与跟]/)) {
                    const cleanPart = part.trim();
                    if (cleanPart.length >= 2 && cleanPart.length <= 6 && /^[\u4e00-\u9fa5A-Za-z]+$/.test(cleanPart)) {
                        addUnique(hiddenFrom, cleanPart);
                    }
                }
            }
        }
    }

    // 2b. Behind-the-scenes surprise / trap planning target (`Nana 和 Hitomi 给 Kuroha 策划生日惊喜`):
    // The beneficiary/target is merely MENTIONED, never automatically informed; planners before the target clause are knowers.
    for (const m of raw.matchAll(SURPRISE_PLAN_TARGET_RE)) {
        const targetSpan = m[1] || m[2] || m[3] || '';
        const targetMatched = matchPeopleInSpan(targetSpan, people);
        const targetNames = targetMatched.length
            ? targetMatched
            : targetSpan.split(/[、,，和与跟\s]+/).map(s => s.trim()).filter(s => s.length >= 2 && s.length <= 16 && /^[\u4e00-\u9fa5A-Za-z]+$/.test(s));
        for (const tn of targetNames) addUnique(hiddenFrom, tn);
        const beforeTarget = raw.slice(0, m.index || 0);
        const planners = matchPeopleInSpan(beforeTarget, people).filter(n => !hiddenFrom.includes(n));
        for (const pl of planners) addUnique(knownBy, pl);
    }

    // 2c. Deception with hidden reality (`林晚故意骗顾宁说...，实则...`): target of deception does not know the hidden truth.
    for (const m of raw.matchAll(/(?:故意骗|骗|谎称给|糊弄)([^，,。！？!?；;\n]{2,12}?)(?:说|称|道|以为)/g)) {
        const span = m[1] || '';
        const matched = matchPeopleInSpan(span, people);
        if (matched.length) matched.forEach(n => addUnique(hiddenFrom, n));
    }

    // 3. Explicit knownBy: "只有X知道 / 仅X知情 / X暗中 / X偷偷 / X亲眼看见"
    const onlyKnowRe = /(?:只有|仅有|仅限|唯独|仅)([^，,。！？!?；;\n]{2,18}?)(?:知道|知晓|知情|晓得|明白|看见|掌握|发现|清楚)/g;
    for (const m of raw.matchAll(onlyKnowRe)) {
        const matched = matchPeopleInSpan(m[1], people);
        if (matched.length) {
            matched.forEach(n => addUnique(knownBy, n));
        } else {
            const stripped = m[1].replace(/(?:本人|一人|自己)$/, '').trim();
            for (const part of stripped.split(/[、,，和与跟]/)) {
                const cleanPart = part.trim();
                if (cleanPart.length >= 2 && cleanPart.length <= 6 && /^[\u4e00-\u9fa5A-Za-z]+$/.test(cleanPart)) {
                    addUnique(knownBy, cleanPart);
                }
            }
        }
    }
    const secretActorRe = /([\u4e00-\u9fa5A-Za-z]{2,8}?)(?:悄悄|偷偷|暗中|暗地里|背地里|私下|独自)(?:[\u4e00-\u9fa5]{0,4})?(?:把|将|拿|捡|藏|收|换|偷|取|留|带|放|烧|毁|看|改|调包|破坏|藏匿|投毒|拜访|写下|查出|查明|签下|预订|准备|筹备|打磨|锻造|重制|刻下|咬牙|包扎|抄录|藏进|塞进|锁进|折返)/g;
    for (const m of raw.matchAll(secretActorRe)) {
        const matched = matchPeopleInSpan(m[1], people).filter(n => !hiddenFrom.includes(n));
        if (matched.length) {
            matched.forEach(n => addUnique(knownBy, n));
            continue;
        }
        // Check preceding clause for a known person subject when the adverb occurs mid-clause
        // (e.g. "傅伯趁夜从廊下石缝捡到珊瑚耳坠并悄悄藏进..." or "沈舟包扎后独自咬牙收好半成品").
        const idx = m.index || 0;
        let clauseStart = 0;
        for (let pos = idx - 1; pos >= 0; pos -= 1) {
            if (/[，,。！？!?；;：:\n]/.test(raw[pos])) { clauseStart = pos + 1; break; }
        }
        const clausePrefix = raw.slice(clauseStart, idx + m[1].length);
        const clauseMatched = matchPeopleInSpan(clausePrefix, people).filter(n => !hiddenFrom.includes(n));
        if (clauseMatched.length) {
            addUnique(knownBy, clauseMatched[clauseMatched.length - 1]);
            continue;
        }
        // Fallback when `knownPeople` is empty: accept ONLY clean clause-initial short names (<= 4 chars, no verbs/prepositions).
        const prevChar = idx > 0 ? raw[idx - 1] : '';
        const atClauseEdge = idx === 0 || /[\s，,。！？!?；;：:「『“"（(\n]/.test(prevChar);
        if (atClauseEdge && m[1].length >= 2 && m[1].length <= 4 && !BAD_FALLBACK_ACTOR_CHAR_RE.test(m[1]) && !hiddenFrom.includes(m[1])) {
            addUnique(knownBy, m[1]);
        }
    }
    // 3b. Exclusive-recipient communication (`程砚只告诉沈知微...`, `顾远只私下通知苏念...`) & Point-to-point
    // private channels (`发短信`, `递纸条`, `打电话`, `写信`, `私信`) — bounded strictly to sender + recipient!
    // CRITICAL B-03 GUARD: Undelivered letters/drafts (`写信未发`, `压在抽屉里没寄出去`, `草稿没发`)
    // NEVER count as told/disclosed to the intended recipient — ONLY the author knows until delivered!
    let hasExclusiveOrPrivateChannel = false;
    let hasUndeliveredComm = false;
    const undeliveredTo = [];
    const isCollectiveOrBroadcast = /(?:群发|在群里|全体师生|全校广播|全城广播|校园广播|公开(?:宣布|公布|通知)|当众(?:宣布|公布)|【公告】)/.test(raw);
    const sentenceIsUndelivered = isSentenceUndeliveredComm;
    if (!isCollectiveOrBroadcast) {
        EXCLUSIVE_DIRECTED_RE.lastIndex = 0;
        for (const m of raw.matchAll(EXCLUSIVE_DIRECTED_RE)) {
            const span = m[1] || m[2] || '';
            const before = raw.slice(Math.max(0, (m.index || 0) - 8), m.index || 0);
            if (/(?:没有|并未|未曾|绝不|不可|严禁)/.test(before)) continue;
            const recips = matchPeopleInSpan(span, people);
            if (recips.length) {
                hasExclusiveOrPrivateChannel = true;
                for (const r of recips) { addUnique(disclosedTo, r); addUnique(knownBy, r); }
                const matchIdx = m.index || 0;
                let cStart = 0;
                for (let pos = matchIdx - 1; pos >= 0; pos -= 1) {
                    if (/[，,。！？!?；;：:\n]/.test(raw[pos])) { cStart = pos + 1; break; }
                }
                const senders = matchPeopleInSpan(raw.slice(cStart, matchIdx), people).filter(n => !hiddenFrom.includes(n) && !guessedBy.includes(n));
                if (senders.length) addUnique(knownBy, senders[senders.length - 1]);
            }
        }
        const commUnits = groupAdjacentUnsentCommUnits(splitSentences(raw));
        for (const unit of commUnits) {
            const sent = unit.text;
            const isUnsent = unit.isUnsentGroup || sentenceIsUndelivered(sent);
            if (isUnsent && (unit.isUnsentGroup || UNSENT_COMM_NOUN_RE.test(sent))) {
                hasUndeliveredComm = true;
                const roles = parseUnsentCommRoles(sent, people);
                for (const t of roles.targets) {
                    addUnique(undeliveredTo, t);
                    addUnique(hiddenFrom, t);
                }
                for (const chRe of PRIVATE_CHANNEL_PATTERNS) {
                    chRe.lastIndex = 0;
                    for (const m of sent.matchAll(chRe)) {
                        const recips = matchPeopleInSpan(m[1] || '', people);
                        for (const r of recips) {
                            addUnique(undeliveredTo, r);
                            addUnique(hiddenFrom, r);
                        }
                    }
                }
                if (roles.author && !undeliveredTo.includes(roles.author) && !hiddenFrom.includes(roles.author)) {
                    addUnique(knownBy, roles.author);
                }
                continue;
            }
            for (const chRe of PRIVATE_CHANNEL_PATTERNS) {
                chRe.lastIndex = 0;
                for (const m of sent.matchAll(chRe)) {
                    const span = m[1] || '';
                    const recips = matchPeopleInSpan(span, people);
                    if (recips.length) {
                        hasExclusiveOrPrivateChannel = true;
                        const matchIdx = m.index || 0;
                        let cStart = 0;
                        for (let pos = matchIdx - 1; pos >= 0; pos -= 1) {
                            if (/[，,。！？!?；;：:\n]/.test(sent[pos])) { cStart = pos + 1; break; }
                        }
                        const senders = matchPeopleInSpan(sent.slice(cStart, matchIdx), people).filter(n => !hiddenFrom.includes(n) && !guessedBy.includes(n));
                        if (senders.length) addUnique(knownBy, senders[senders.length - 1]);
                        if (isUnsent) {
                            hasUndeliveredComm = true;
                            for (const r of recips) {
                                addUnique(undeliveredTo, r);
                                addUnique(hiddenFrom, r);
                            }
                        } else {
                            for (const r of recips) { addUnique(disclosedTo, r); addUnique(knownBy, r); }
                        }
                    }
                }
            }
        }
    }

    // 4. Explicit disclosure / eavesdropping / slip-of-tongue to specific characters (NEVER auto-syncs outsiders!)
    const disclosePatterns = [
        /(?:(?:当面|私下里?|悄悄|暗中|低声|亲自|单独|托人|派人|顺口)?(?:告诉|告知|转告|通知|提醒|叮嘱|嘱咐)(?:了|过)?)([^，,。！？!?；;\n]{1,14})/g,
        /(?:透露|说明|交代|带话)(?:了)?[^，,。！？!?；;\n]{0,8}?给([^，,。！？!?；;\n]{1,12})/g,
        /(?:向|对|给)([^，,。！？!?；;\n]{1,14}?)(?:单独|私下里?|悄悄|暗中|低声|当面|亲自|直接|最终|后来|托人|一时说漏嘴|不小心)?(?:澄清|坦白|和盘托出|揭晓|揭露|说明|透露|交代|道出|告知|告诉|通知|带话|传话|传授|转告|说漏嘴|说出了?真相|讲明了?真相|亮明)/g,
        /当着([^，,。！？!?；;\n]{1,12}?)的面(?:说漏嘴|说出|道出|吐露|泄露|抖出|捅出)/g,
        /(?:把|将)(?:真相|实情|秘密|一切|[^，,。！？!?；;\n]{1,16}?)(?:告诉了?|告知了?|转告了?|通知了?|透露给?|全盘托出给?|交代给?)([^，,。！？!?；;\n]{1,12})/g,
        /([\u4e00-\u9fa5A-Za-z]{1,10}?)(?:终于|这才|当场|亲眼|亲耳)(?:得知|知道了?|明白了?|发现|看见|目睹|听见|查明|识破)/g,
        /([\u4e00-\u9fa5A-Za-z]{1,10}?)(?:在[^，,。！？!?；;\n]{0,10})?(?:偷听|旁听|窃听)(?:到|见|了)?/g,
        /\b(?:told|confessed\s+to|revealed\s+to|informed|notified|overheard|texted|messaged)\s+([A-Za-z]{2,16})\b/gi,
    ];
    for (const re of disclosePatterns) {
        for (const m of raw.matchAll(re)) {
            const span = m[1] || '';
            // Strict negation/prohibition guard ("没有告诉林晚", "并未告知林晚", "不可告知顾宁", "严禁告知顾宁", "绝不向顾宁透露", "没跟裴明提起")
            const before = raw.slice(Math.max(0, (m.index || 0) - 14), m.index || 0);
            if (/(?:没有|并未|并没|未曾|未|没|绝不|决不|不要|别|从未|尚未|还没|不可|不得|不能|不准|不许|切勿|严禁|禁止|切莫|万不可|绝口不|隐瞒|瞒着|不让)/.test(before)) continue;
            // Do not mark undelivered communication recipients as disclosed in an unsent-draft clause
            const matchIdx = m.index || 0;
            const localEnd = raw.indexOf('。', matchIdx);
            const localSlice = raw.slice(Math.max(0, matchIdx - 24), localEnd >= 0 ? localEnd + 1 : raw.length);
            if (sentenceIsUndelivered(localSlice) && /(?:写|寄|发|信|草稿)/.test(localSlice)) continue;
            const matched = matchPeopleInSpan(span, people);
            if (matched.length) {
                for (const n of matched) {
                    if (undeliveredTo.includes(n)) continue;
                    addUnique(disclosedTo, n);
                    addUnique(knownBy, n);
                }
            } else {
                const tok = span.match(/^([\u4e00-\u9fa5A-Za-z]{2,4})/)?.[1] || '';
                if (tok && !GENERIC_PERSON_STOP.has(tok) && !BAD_FALLBACK_ACTOR_CHAR_RE.test(tok) && !undeliveredTo.includes(tok)) {
                    addUnique(disclosedTo, tok);
                    addUnique(knownBy, tok);
                }
            }
            // Also attribute the discloser (subject immediately preceding `向/对/给/告诉/转告/通知/坦白/当着...说漏嘴`)
            if (matchIdx > 0 && !/偷听|旁听|窃听|亲眼|亲耳|终于|这才/.test(m[0])) {
                let cStart = 0;
                for (let pos = matchIdx - 1; pos >= 0; pos -= 1) {
                    if (/[，,。！？!?；;：:\n]/.test(raw[pos])) { cStart = pos + 1; break; }
                }
                const preActors = matchPeopleInSpan(raw.slice(cStart, matchIdx), people).filter(n => !hiddenFrom.includes(n) && !guessedBy.includes(n));
                if (preActors.length) addUnique(knownBy, preActors[preActors.length - 1]);
            }
        }
    }

    // 5. Event-level visibility classification & participant attribution:
    const isPublicAnnouncement = PUBLIC_ANNOUNCEMENT_RE.test(raw)
        && hiddenFrom.length === 0
        && !hasExclusiveOrPrivateChannel
        && !hasUndeliveredComm
        && !WHISPER_RE.test(raw)
        && !INNER_THOUGHT_RE.test(raw)
        && !PRIVATE_MEETING_RE.test(raw)
        && !/(?:瞒着|隐瞒|不可告知|严禁|禁止|暗中|私下|偷偷|悄悄|背地里)/.test(raw);
    const hasPrivateMeeting = !isPublicAnnouncement && PRIVATE_MEETING_RE.test(raw);
    const hasInnerThought = INNER_THOUGHT_RE.test(raw);
    const hasWhisper = (WHISPER_RE.lastIndex = 0, WHISPER_RE.test(raw));
    const hasPureGuess = guessedBy.length > 0 && !isPublicAnnouncement;
    const hasCollectiveAudience = /(?:大家|众人|全员|全校|全城|师生|全体|所有人|众人皆知)/.test(raw);
    const hasBoundedDirectedDisclosure = !isPublicAnnouncement
        && !hasCollectiveAudience
        && disclosedTo.length > 0
        && !/(?:亲眼|亲耳|当场发现|当场撞见|终于得知|查明|识破)/.test(raw);
    const hasSecretCue = !isPublicAnnouncement && (
        SECRET_CUE_RE.test(raw)
        || hiddenFrom.length > 0
        || hasExclusiveOrPrivateChannel
        || hasUndeliveredComm
        || hasPrivateMeeting
        || hasInnerThought
        || hasWhisper
        || hasPureGuess
        || hasBoundedDirectedDisclosure
    );

    if (hasSecretCue && people.length) {
        const ACTOR_CUE_RE = /(?:瞒着|隐瞒|没有告诉|未告诉|没跟|没有跟|并未跟|未跟|没和|没有和|绝不(?:提前)?(?:让|告诉|告知|通知|向)|不可(?:告知|告诉|通知)|不得(?:告知|告诉|通知)|严禁|禁止|切勿|只有|悄悄|偷偷|暗中|私下|独自|(?:只|仅|唯独|独独|单独)(?:当面|私下里?|悄悄|暗中|低声|亲自)?(?:告诉|告知|通知|转告)|发了一条|发短信|发私信|发微信|发消息|打电话|在[^，,。！？!?；;\n]{0,8}(?:书房|阁楼|密室|卧室|房内|内堂|里屋|私宅|暗室|地窖)|两人|二人|低声(?:讨论|商量|商议|告诉|告知|通知|说道)|向[^，,。！？!?；;\n]{1,12}(?:坦白|透露|转告|通知|交代|澄清)|转告|说漏嘴|当着[^，,。！？!?；;\n]{1,12}的面)/;
        for (const sent of splitSentences(raw)) {
            if (PUBLIC_ANNOUNCEMENT_RE.test(sent) && !/(?:瞒着|隐瞒|严禁|禁止|不可告知|私下|暗中|偷偷|悄悄|低语|暗想)/.test(sent)) continue;
            const sentRestricted = SECRET_CUE_RE.test(sent) || PRIVATE_MEETING_RE.test(sent) || hiddenFrom.length > 0 || hasExclusiveOrPrivateChannel || hasUndeliveredComm;
            if (!sentRestricted) continue;
            const cuePos = sent.search(ACTOR_CUE_RE);
            if (cuePos > 0) {
                const beforeCue = sent.slice(0, cuePos);
                const lastBoundary = Math.max(beforeCue.lastIndexOf('，'), beforeCue.lastIndexOf(','), beforeCue.lastIndexOf('；'), beforeCue.lastIndexOf(';'));
                const localPrefix = lastBoundary >= 0 ? beforeCue.slice(lastBoundary + 1) : beforeCue;
                const localActors = matchPeopleInSpan(localPrefix, people).filter(n => !hiddenFrom.includes(n) && !guessedBy.includes(n));
                const actors = localActors.length
                    ? localActors
                    : matchPeopleInSpan(beforeCue, people).filter(n => !hiddenFrom.includes(n) && !guessedBy.includes(n));
                for (const a of actors) addUnique(knownBy, a);
            } else if (!knownBy.length && hiddenFrom.length > 0) {
                const nonHiddenInSent = matchPeopleInSpan(sent, people).filter(n => !hiddenFrom.includes(n) && !guessedBy.includes(n));
                if (nonHiddenInSent.length === 1) addUnique(knownBy, nonHiddenInSent[0]);
            }
        }
    }

    const visibility = isPublicAnnouncement ? 'public' : (hasSecretCue ? 'restricted' : 'unspecified');
    const isSecret = hasSecretCue;
    return { isSecret, visibility, hiddenFrom, knownBy, disclosedTo, guessedBy, undeliveredTo, hasUndeliveredComm };
}

/**
 * Analyzes epistemic & temporal nature of a prose passage or single sentence.
 */
export function analyzeProseEpistemicProfile(text = '', { speaker = '', knownPeople = [], isUser = false } = {}) {
    const raw = String(text || '').trim();
    if (!raw) {
        return {
            isRumorOrHearsay: false,
            isSpeculation: false,
            isDreamOrHypo: false,
            isQuestion: false,
            isPlanOrPromise: false,
            isPlanCancelled: false,
            isPlanFulfilled: false,
            isFlashback: false,
            isClarificationOrProof: false,
            isSelfCorrection: false,
            isDeceptionOrLie: false,
            isExplicitRefutation: false,
            isSubjectiveBelief: false,
            beliefHolders: [],
            isMisconception: false,
            secretInfo: { isSecret: false, hiddenFrom: [], knownBy: [], disclosedTo: [] },
            credibilityTier: 2,
            epistemicBasis: 'objective_narration',
            defaultNature: FACT_NATURES.CURRENT_STATE,
        };
    }

    const sentences = splitSentences(raw);
    let hasClarification = false;
    let hasRefutation = false;
    let hasSelfCorrection = false;
    let hasUserRetcon = false;
    let hasSelfClaim = false;
    let hasCounterfactual = false;
    let hasRumor = false;
    let hasSpeculation = false;
    let hasDreamOrHypo = false;
    let hasQuestion = false;
    let hasDeclarative = false;
    let hasPlan = false;
    let hasPlanCancelled = false;
    let hasPlanFulfilled = false;
    let hasFlashback = false;
    let hasPresentReset = false;
    let hasDeception = false;
    let hasSubjectiveBelief = false;
    let hasMisconception = false;
    const beliefHolders = [];

    for (const s of sentences) {
        const isRhetorical = RHETORICAL_QUESTION_RE.test(s);
        const isDoubleNeg = DOUBLE_NEGATION_RE.test(s);
        const isInterrogative = INTERROGATIVE_END_RE.test(s) && !isDoubleNeg;
        if (isInterrogative) hasQuestion = true;
        else if (s.replace(/[\s\p{P}\p{S}]+/gu, '').length >= 2) hasDeclarative = true;
        const isUnverifiedNote = UNVERIFIED_GUARD_RE.test(s) && !STRONG_PROOF_RE.test(s);
        if (CLARIFICATION_PROOF_RE.test(s) && !isRhetorical && !isUnverifiedNote) hasClarification = true;
        if (SELF_CORRECTION_RE.test(s)) {
            hasSelfCorrection = true;
            hasClarification = true;
        }
        if (isUser && USER_RETCON_RE.test(s)) {
            hasUserRetcon = true;
            hasSelfCorrection = true;
            hasClarification = true;
            hasRefutation = true;
        }
        if (REFUTATION_RE.test(s) && !isDoubleNeg && !isRhetorical) hasRefutation = true;
        if (COUNTERFACTUAL_RE.test(s)) {
            hasCounterfactual = true;
            hasDreamOrHypo = true;
        }
        if (SELF_CLAIM_RE.test(s)) hasSelfClaim = true;
        if (RUMOR_HEARSAY_RE.test(s)) hasRumor = true;
        if (SPECULATION_RE.test(s)) hasSpeculation = true;
        if (DREAM_HYPO_RE.test(s)) hasDreamOrHypo = true;
        if (PLAN_CANCELLED_RE.test(s)) hasPlanCancelled = true;
        if (PLAN_FULFILLED_RE.test(s)) hasPlanFulfilled = true;
        if ((PLAN_FUTURE_RE.test(s) || hasProspectivePlanWord(s)) && !PLAN_FULFILLED_RE.test(s)) hasPlan = true;
        if (FLASHBACK_RE.test(s)) hasFlashback = true;
        if (PRESENT_RESET_RE.test(s) && !isUnverifiedNote) hasPresentReset = true;
        if (DECEPTION_LIE_RE.test(s)) hasDeception = true;
        if (BELIEF_VERB_RE.test(s)) {
            hasSubjectiveBelief = true;
            if (/(?:误以为|错以为|自以为|蒙在鼓里|误会)/.test(s)) hasMisconception = true;
            const bMatch = /([\u4e00-\u9fa5A-Za-z]{2,8}?)(?:都|一直|始终|仍|还|却)?(?:误以为|错以为|自以为|以为|坚信|确信|怀疑|深信|认为|相信|觉得)/.exec(s);
            if (bMatch && bMatch[1]) {
                const holder = bMatch[1].replace(/^(?:但|可是|然而|不过|其实|而|连|只有)/, '').trim();
                if (holder.length >= 2 && !GENERIC_PERSON_STOP.has(holder) && !beliefHolders.includes(holder)) {
                    beliefHolders.push(holder);
                }
            }
        }
    }

    // Speaker-level rumor indicator (e.g., anonymous gossip speaker without proof)
    if (!hasClarification && /^(?:茶客|路人|酒客|闲汉|坊间|传闻|盐工|矿工|船客|学童|食客)$/.test(String(speaker || '').trim())) {
        if (/(?:说|议论|传|听说|据说|所致|好像|大概|因为)/.test(raw)) hasRumor = true;
    }

    // If a floor contains BOTH a rumor/lie/belief AND an explicit reality reset/proof,
    // the passage as a whole carries verified truth / clarification, NOT pure rumor!
    const pureRumor = hasRumor && !hasClarification && !hasRefutation;
    const pureSpeculation = hasSpeculation && !hasClarification && !hasRefutation && !hasDeception;
    const pureDreamOrHypo = hasDreamOrHypo && !hasClarification && !hasPresentReset;
    const pureQuestion = hasQuestion && !hasDeclarative && !hasClarification;
    const pureFlashback = hasFlashback && !hasPresentReset && !hasClarification;
    const purePlan = hasPlan && !hasPlanFulfilled && !hasPlanCancelled && !hasClarification && !pureQuestion && !pureDreamOrHypo;
    const pureBelief = hasSubjectiveBelief && !hasClarification && !hasDeception && !hasPresentReset;

    const secretInfo = extractEpistemicAudience(raw, knownPeople, { speaker });

    let credibilityTier = 3;
    let epistemicBasis = 'objective_narration';
    let defaultNature = FACT_NATURES.CURRENT_STATE;

    if (hasUserRetcon) {
        credibilityTier = 4;
        epistemicBasis = 'user_locked';
        defaultNature = FACT_NATURES.CURRENT_STATE;
    } else if (hasClarification || hasSelfCorrection) {
        credibilityTier = 3;
        epistemicBasis = /(?:亲眼|目睹|当场|实证|铁证|查获|指证)/.test(raw) ? 'witnessed' : 'objective_narration';
        defaultNature = FACT_NATURES.CURRENT_STATE;
    } else if (pureDreamOrHypo || hasCounterfactual || pureQuestion) {
        credibilityTier = 1;
        epistemicBasis = pureQuestion ? 'question' : 'dream_or_hypo';
        defaultNature = FACT_NATURES.RUMOR_OR_SPECULATION;
    } else if (pureRumor) {
        credibilityTier = 1;
        epistemicBasis = 'hearsay';
        defaultNature = FACT_NATURES.RUMOR_OR_SPECULATION;
    } else if (hasDeception && !/(?:实则|其实|暗中|暗地里|偷偷|悄悄|背地里)/.test(raw)) {
        // Pure lie / unmasked false claim without revealing truth in same sentence
        credibilityTier = 1;
        epistemicBasis = 'self_claim';
        defaultNature = FACT_NATURES.RETRACTED_OR_NEGATED;
    } else if (purePlan) {
        credibilityTier = 1;
        epistemicBasis = 'speculation';
        defaultNature = FACT_NATURES.PLAN_OR_PROMISE;
    } else if (hasPlanCancelled) {
        credibilityTier = 3;
        epistemicBasis = 'objective_narration';
        defaultNature = FACT_NATURES.RETRACTED_OR_NEGATED;
    } else if (pureBelief) {
        credibilityTier = 1;
        epistemicBasis = 'self_claim';
        defaultNature = FACT_NATURES.SUBJECTIVE_BELIEF;
    } else if (pureSpeculation) {
        credibilityTier = 1;
        epistemicBasis = 'speculation';
        defaultNature = FACT_NATURES.RUMOR_OR_SPECULATION;
    } else if (hasSelfClaim) {
        credibilityTier = 2;
        epistemicBasis = 'self_claim';
        defaultNature = FACT_NATURES.CURRENT_STATE;
    } else if (isUser) {
        credibilityTier = 2;
        epistemicBasis = 'self_claim';
        defaultNature = FACT_NATURES.CURRENT_STATE;
    }

    return {
        isRumorOrHearsay: pureRumor,
        hasRumorMention: hasRumor,
        isSpeculation: pureSpeculation,
        isCounterfactual: hasCounterfactual,
        isDreamOrHypo: pureDreamOrHypo,
        isQuestion: pureQuestion,
        isPlanOrPromise: purePlan,
        isPlanCancelled: hasPlanCancelled,
        isPlanFulfilled: hasPlanFulfilled,
        isFlashback: pureFlashback,
        isClarificationOrProof: hasClarification,
        isSelfCorrection: hasSelfCorrection,
        isUserRetcon: hasUserRetcon,
        isSelfClaim: hasSelfClaim,
        isDeceptionOrLie: hasDeception,
        isExplicitRefutation: hasRefutation,
        isSubjectiveBelief: pureBelief,
        hasBeliefMention: hasSubjectiveBelief,
        beliefHolders,
        isMisconception: hasMisconception,
        secretInfo,
        credibilityTier,
        epistemicBasis,
        defaultNature,
    };
}

function valuesIncompatible(a = '', b = '') {
    const na = normalizeName(a);
    const nb = normalizeName(b);
    if (!na || !nb) return false;
    if (na === nb) return false;
    if (na.includes(nb) || nb.includes(na)) return false;
    return true;
}

/**
 * Classifies the relationship between two state observations on the same entity.
 */
export function classifyEvidenceRelation(prevNode, nextNode) {
    if (!prevNode || !nextNode) {
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: nextNode || prevNode, loser: null, reason: 'single_node' };
    }

    // 1. Different attributes (e.g. owner vs holder, or attitude:A->B vs attitude:B->A) coexist cleanly.
    if (prevNode.attribute !== nextNode.attribute) {
        return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, reason: 'distinct_attribute' };
    }

    // 2. Different character beliefs coexist without overwriting objective truth or each other.
    if (prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF && nextNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF) {
        const holderA = normalizeName(prevNode.beliefHolder || '');
        const holderB = normalizeName(nextNode.beliefHolder || '');
        if (holderA && holderB && holderA !== holderB) {
            return { relation: EVIDENCE_RELATIONS.DIFFERENT_BELIEF, winner: null, loser: null, reason: 'distinct_belief_holder' };
        }
    }
    if ((prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF) !== (nextNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF)) {
        // Objective fact vs subjective belief: if objective explicitly clarifies/refutes the misconception, mark refute;
        // otherwise they represent different epistemic layers (objective fact vs character belief).
        const obj = prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF ? nextNode : prevNode;
        const bel = prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF ? prevNode : nextNode;
        if (obj.credibilityTier >= 3 && (obj.isExplicitRefutation || obj.isClarificationOrProof || valuesIncompatible(obj.value, bel.value))) {
            return { relation: EVIDENCE_RELATIONS.DIFFERENT_BELIEF, winner: obj, loser: bel, reason: 'objective_vs_belief' };
        }
        return { relation: EVIDENCE_RELATIONS.DIFFERENT_BELIEF, winner: obj, loser: bel, reason: 'coexisting_belief' };
    }

    // 3. User-locked fields are NEVER silently overwritten by automated observations.
    if (prevNode.userLocked && !nextNode.userLocked) {
        if (nextNode.credibilityTier >= 3 && valuesIncompatible(prevNode.value, nextNode.value)) {
            return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, disputed: true, reason: 'user_locked_preserved' };
        }
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, reason: 'user_locked_priority' };
    }

    // 4. Time-loop / timeline reset explicitly supersedes prior floors even if storyTime resets to Day 1!
    if (nextNode.isTimeReset && Number.isInteger(prevNode.sourceFloor) && Number.isInteger(nextNode.sourceFloor) && nextNode.sourceFloor > prevNode.sourceFloor) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'time_loop_reset' };
    }

    // 4b. Flashback / strictly earlier storyTime NEVER overwrites a newer present-time state.
    if (nextNode.isFlashback && !prevNode.isFlashback) {
        return { relation: EVIDENCE_RELATIONS.DIFFERENT_TIME, winner: prevNode, loser: nextNode, reason: 'flashback_does_not_overwrite_present' };
    }
    if (prevNode.isFlashback && !nextNode.isFlashback) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'present_state_supersedes_flashback' };
    }
    const timeCmp = compareStoryTimeRanks(prevNode.storyTimeRank, nextNode.storyTimeRank);
    if (timeCmp !== null && timeCmp > 0 && !nextNode.isClarificationOrProof) {
        // `prevNode` has a strictly LATER in-story time than `nextNode` (out-of-order narration / recollection).
        return { relation: EVIDENCE_RELATIONS.DIFFERENT_TIME, winner: prevNode, loser: nextNode, reason: 'earlier_story_time_recollection' };
    }

    // 5. Unconfirmed rumor / speculation / dream / unexecuted plan NEVER overwrites verified truth.
    const prevLow = prevNode.credibilityTier <= 1 || prevNode.nature === FACT_NATURES.RUMOR_OR_SPECULATION || prevNode.nature === FACT_NATURES.PLAN_OR_PROMISE;
    const nextLow = nextNode.credibilityTier <= 1 || nextNode.nature === FACT_NATURES.RUMOR_OR_SPECULATION || nextNode.nature === FACT_NATURES.PLAN_OR_PROMISE;

    if (prevLow && !nextLow) {
        if (prevNode.nature === FACT_NATURES.PLAN_OR_PROMISE && nextNode.actionType === 'cancel') {
            return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'plan_cancelled' };
        }
        if (prevNode.nature === FACT_NATURES.PLAN_OR_PROMISE && nextNode.actionType !== 'cancel') {
            return { relation: EVIDENCE_RELATIONS.UPDATE, winner: nextNode, loser: prevNode, reason: 'plan_progressed_or_executed' };
        }
        if (nextNode.isExplicitRefutation || nextNode.isClarificationOrProof || valuesIncompatible(prevNode.value, nextNode.value)) {
            return { relation: EVIDENCE_RELATIONS.REFUTE, winner: nextNode, loser: prevNode, reason: 'verified_refutes_rumor_or_claim' };
        }
        return { relation: EVIDENCE_RELATIONS.UPDATE, winner: nextNode, loser: prevNode, reason: 'verified_confirms_claim' };
    }
    if (!prevLow && nextLow) {
        if (nextNode.nature === FACT_NATURES.PLAN_OR_PROMISE) {
            return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, reason: 'unexecuted_plan_does_not_overwrite_state' };
        }
        if (prevNode.isExplicitRefutation || prevNode.isClarificationOrProof || valuesIncompatible(prevNode.value, nextNode.value)) {
            return { relation: EVIDENCE_RELATIONS.REFUTE, winner: prevNode, loser: nextNode, reason: 'existing_verified_refutes_later_rumor' };
        }
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, reason: 'low_credibility_does_not_overwrite' };
    }

    // 6. Both verified / comparable credibility:
    if (!valuesIncompatible(prevNode.value, nextNode.value)) {
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: nextNode, loser: null, reason: 'corroborating_value' };
    }

    // Explicit self-correction / clarification / retraction / higher-tier verified proof refutes an earlier non-transition claim.
    const laterInTimeForRefute = (timeCmp !== null && timeCmp < 0)
        || (Number.isInteger(prevNode.sourceFloor) && Number.isInteger(nextNode.sourceFloor) && nextNode.sourceFloor > prevNode.sourceFloor);
    if (nextNode.actionType === 'cancel' && nextNode.attribute === 'promise' && laterInTimeForRefute && (nextNode.credibilityTier || 0) >= 3) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'promise_cancelled' };
    }
    if (nextNode.isSelfCorrection || nextNode.isExplicitRefutation || nextNode.actionType === 'clarify' || nextNode.actionType === 'cancel') {
        return { relation: EVIDENCE_RELATIONS.REFUTE, winner: nextNode, loser: prevNode, reason: 'explicit_correction_or_refutation' };
    }
    if ((nextNode.credibilityTier || 0) >= 3
        && (nextNode.isClarificationOrProof || nextNode.isExplicitRefutation || nextNode.isSelfCorrection)
        && (prevNode.credibilityTier || 0) <= 2
        && prevNode.epistemicBasis === 'self_claim'
        && !(prevNode.isStateTransitionAction && laterInTimeForRefute && !nextNode.isExplicitRefutation && !nextNode.isSelfCorrection)) {
        return { relation: EVIDENCE_RELATIONS.REFUTE, winner: nextNode, loser: prevNode, reason: 'verified_proof_resolves_claim' };
    }

    // Two uncorroborated equal-credibility subjective claims with incompatible values -> preserve honest dispute!
    if (prevNode.epistemicBasis === 'self_claim' && nextNode.epistemicBasis === 'self_claim'
        && prevNode.credibilityTier === 2 && nextNode.credibilityTier === 2
        && !nextNode.isSelfCorrection && !nextNode.userLocked) {
        return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, disputed: true, reason: 'unresolved_equal_claims_conflict' };
    }

    // Clear chronological transition (later floor or later storyTime with explicit state-change action).
    const laterInTime = (timeCmp !== null && timeCmp < 0)
        || (Number.isInteger(prevNode.sourceFloor) && Number.isInteger(nextNode.sourceFloor) && nextNode.sourceFloor > prevNode.sourceFloor);
    const hasExplicitTransitionAction = Boolean(nextNode.isStateTransitionAction || prevNode.isStateTransitionAction);

    if (laterInTime && hasExplicitTransitionAction) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'chronological_state_transition' };
    }

    // Incompatible claims of equal credibility without clear chronological transition -> preserve honest dispute!
    if (prevNode.sourceOrigin === 'card_conflict' || nextNode.sourceOrigin === 'card_conflict' || (!hasExplicitTransitionAction && nextNode.attribute === 'fact')) {
        return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, disputed: true, reason: 'unresolved_equal_credibility_conflict' };
    }

    if (laterInTime) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'later_verified_update' };
    }

    return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, disputed: true, reason: 'ambiguous_order_conflict' };
}

function exactNameMatch(list, povNorm, povAliasSet = null) {
    if (!Array.isArray(list) || !povNorm) return false;
    return list.some(n => {
        const norm = normalizeName(n);
        if (!norm) return false;
        if (norm === povNorm) return true;
        return Boolean(povAliasSet && povAliasSet.has(norm));
    });
}

function unwrapSummaryShell(raw = '') {
    const str = String(raw || '');
    const openMatch = /^(\s*<bakemono[^>]*>\s*(?:<details[^>]*>\s*(?:<summary[^>]*>[\s\S]*?<\/summary>\s*)?)?)/i.exec(str);
    const closeMatch = /(\s*(?:<\/details>\s*)?<\/bakemono>\s*)$/i.exec(str);
    if (!openMatch && !closeMatch) return { prefix: '', body: str, suffix: '' };
    const prefix = openMatch ? openMatch[1] : '';
    const suffix = closeMatch ? closeMatch[1] : '';
    const endIdx = suffix ? str.length - suffix.length : str.length;
    const body = str.slice(prefix.length, Math.max(prefix.length, endIdx));
    return { prefix, body, suffix };
}

const SECTION_HEADING_RE = /^(?:➤\s*[^\n]{0,12}【[^】]+】|#{1,4}\s+\S+|【(?:第四面墙|上帝视角|幕后真相|作者备注|剧透备忘|隐藏真相)[^】]*】)$/;
const BULLET_ITEM_LINE_RE = /^\s*(?:[-*•·]|(?:\d{1,2})[.)、]|[①②③④⑤⑥⑦⑧⑨⑩])\s*\S/;
const SUMMARY_SHELL_LINE_RE = /^(?:【[^】]*『[^』]*』[^】]*】|【(?:第一|第二|第三|第四|第五|第六|第七|第八|第九|第十|\d+)[卷章回幕节阶段][^】]*】|➤\s*[^\n]{0,12}【[^】]+】|📋\s*剧情摘要|#{1,4}\s+\S+)$/;
const BARE_LEADIN_CLAUSE_RE = /^(?:清晨|上午|中午|午后|傍晚|黄昏|深夜|夜里|当晚|次日|初[一二三四五六七八九十]|第[一二三四五六七八九十0-9]+[天日夜回章幕楼]|后来|随后|期间|当时)?[^，,。！？!?]{0,24}(?:时|之际|期间|之前|之后|后)$/;
const MIXED_CLAUSE_SPLIT_RE = /(?=[，,；;]\s*(?:但|但是|却|不过|唯独|然而|而|同时|实则|实际上|事实上|私下|暗中|暗地里|背地里|心里|心中|心底|内心|暗自|暗暗|心下|私心里?|没有透露|未透露|并未透露|闭口未提|(?:没|未|没有|并未)(?:说|提|跟|和)(?:起|及|到)?|仍(?:然)?(?:刻意|故意)?瞒|隐瞒|隐去|不可告知|不得告知|严禁|禁止|绝不向|对[^，,。！？!?；;\n]{1,10}(?:保密|隐瞒|守口如瓶|只字未提|绝口不提)|[\u4e00-\u9fa5A-Za-z]{2,10}?(?:只|只是|仅仅)?(?:怀疑|猜到|猜测|猜想)))/;
const CLAUSE_SECRET_VERB_RE = /(?:瞒着|刻意瞒|故意瞒|隐瞒|隐去了?|守口如瓶|只字未提|绝口不提|闭口未提|没有透露|未透露|并未透露|(?:没|未|没有|并未)(?:说|提)(?:起|及|到)?(?:去哪|地点|在哪|具体|原因|真相|时间|日期|[^，,。！？!?；;\n]{0,8}(?:密码|暗语|秘密|去向|下落|时间|日期|地点|真相|原因|计划|原稿|信封|车票|钥匙))|(?:没|没有|未|并未|未曾)(?:跟|和|同|向|对|给)[^，,。！？!?；;\n]{1,12}(?:提(?:起|及|过)?|说(?:起|过|明|出)?|讲(?:起|过|明)?|谈(?:起|及|过)?|聊(?:起|过)?|透露|告知|告诉|通知)|不可告知|不得告知|严禁|禁止|切勿告知|绝不向|实则|的秘密|秘密|密室|耳边低语|(?:心里|心中|心底|内心|暗自|暗暗|心下|私心里?)(?:却|还|仍|依然|早已|已经|暗|悄悄|默默|一直|始终){0,3}(?:暗想|暗道|默念|想着|盘算|决定|明白|清楚|知道|思忖|嘀咕|戒备|提防|防备|警惕|怀疑|怨恨|忌惮|记恨|不满|放不下|没放下|并未原谅|没有原谅|释怀|原谅|放下|松了口气|不再计较|信赖|信任|动容|愧疚|厌恶|敌视|冷笑)|对[^，,。！？!?]{1,10}保密|避开|避着|绕开|趁着?[^，,。！？!?]{1,10}(?:不在|离开|外出|睡着|未归)|没(?:有)?告诉|未(?:曾)?告诉|并未(?:告诉|告知)|毫?不知情|并不知道|尚不知晓|不知道|一无所知|蒙在鼓里|不知(?=[，,。！？!?；;、\s*）》」』]|$|此事|真相|原因|内情|原委|实情|底细|背后|其中|其因)|暗中|暗地里|私下里?|悄悄|偷偷|背地里|第四面墙|上帝视角|幕后真相)/;
const ANAPHORIC_SECRECY_CLAUSE_RE = /^(?:但|但是|却|不过|然而|只是|唯独|并且|且)?\s*(?:(?:这|此|该|那|其)?(?:件事|事|事儿|秘密|真相|计划|安排|消息|一切|东西|内容)?(?:仍(?:然)?|依然|一直|始终|刻意|故意)?(?:瞒着|隐瞒|严禁|禁止|不可告知|不得告知|不可告诉|没有告诉|并未告诉|未告诉|没告诉|不让|不能让|绝不让|绝不向|切勿|对[^，,。！？!?；;\n]{1,10}(?:保密|隐瞒|守口如瓶))|(?:仍|还|暂|尚|并)?(?:没|没有|未|并未|未曾)(?:跟|和|同|向|对|给)[^，,。！？!?；;\n]{1,12}(?:提(?:起|及|过)?|说(?:起|过|明|出)?|讲(?:起|过|明)?|谈(?:起|及|过)?|聊(?:起|过)?|透露|告知|告诉)|[\u4e00-\u9fa5A-Za-z]{2,10}(?:并|却|仍|还|至今|一直|完全|根本)?(?:毫不知情|不知情|并不知道|尚不知晓|不知道|蒙在鼓里|一无所知|并不在场|不在场))/;

function splitIntoSections(body = '') {
    const lines = String(body || '').split(/\r?\n/);
    const sections = [];
    let current = { header: '', isFourthWall: false, lines: [] };
    const pushCurrent = () => {
        if (current.header || current.lines.length) sections.push(current);
    };
    for (const line of lines) {
        const trimmed = line.trim();
        if (SECTION_HEADING_RE.test(trimmed)) {
            pushCurrent();
            current = {
                header: line,
                isFourthWall: FOURTH_WALL_HEADER_RE.test(trimmed),
                lines: [],
            };
        } else {
            current.lines.push(line);
        }
    }
    pushCurrent();
    return sections;
}

/**
 * Expands any perspective specification (`character`, `group_intersection`, `public_only`, or `null`)
 * into a deterministic list of single-character viewers (honoring `characterId` and downgrading
 * ambiguous homonyms to `PUBLIC_OUTSIDER_SENTINEL`). Returns `null` for unrestricted omniscient mode.
 */
export function expandPerspectiveViewers(perspective = null, { knownPeople = [], povAliases = [], scopedFacts = null } = {}) {
    if (!isRestrictedPerspective(perspective)) return null;
    if (perspective.mode === 'public_only') {
        return [{ mode: 'character', character: PUBLIC_OUTSIDER_SENTINEL, characterId: '', povAliases: [], ambiguous: false }];
    }
    if (scopedFacts && Array.isArray(scopedFacts.cards) && scopedFacts.cards.length) {
        const info = resolvePerspectivePeople(scopedFacts, perspective);
        const list = (info.resolvedMembers || []).map(m => ({
            mode: 'character',
            character: m.character || PUBLIC_OUTSIDER_SENTINEL,
            characterId: m.characterId || '',
            povAliases: Array.isArray(m.povAliases) ? m.povAliases : [],
            exclusiveAliases: Array.isArray(m.exclusiveAliases) ? m.exclusiveAliases : [],
            isHomonymCanonical: Boolean(m.isHomonymCanonical),
            ambiguous: Boolean(m.ambiguous),
            matchedCardId: m.matchedCardId || '',
        }));
        if (!list.length) {
            return [{ mode: 'character', character: PUBLIC_OUTSIDER_SENTINEL, characterId: '', povAliases: [], exclusiveAliases: [], isHomonymCanonical: false, ambiguous: true }];
        }
        list.sort((a, b) => normalizeName(a.character).localeCompare(normalizeName(b.character), 'zh-Hans-CN')
            || String(a.characterId || '').localeCompare(String(b.characterId || '')));
        return list;
    }
    if (perspective.mode === 'character') {
        const ch = String(perspective.character || '').trim();
        if (!ch) return [{ mode: 'character', character: PUBLIC_OUTSIDER_SENTINEL, characterId: '', povAliases: [], ambiguous: true }];
        return [{
            mode: 'character',
            character: ch,
            characterId: String(perspective.characterId || '').trim(),
            povAliases: Array.isArray(povAliases) ? povAliases : [],
            ambiguous: false,
        }];
    }
    if (perspective.mode === 'group_intersection') {
        const rawMembers = Array.isArray(perspective.members) && perspective.members.length
            ? perspective.members
            : (Array.isArray(perspective.characters)
                ? perspective.characters.map((c, idx) => ({ character: c, characterId: perspective.characterIds?.[idx] || '' }))
                : []);
        const list = rawMembers
            .map(m => ({
                mode: 'character',
                character: String(m?.character || '').trim() || PUBLIC_OUTSIDER_SENTINEL,
                characterId: String(m?.characterId || '').trim(),
                povAliases: [],
                ambiguous: false,
            }))
            .filter(m => m.character);
        if (!list.length) {
            return [{ mode: 'character', character: PUBLIC_OUTSIDER_SENTINEL, characterId: '', povAliases: [], ambiguous: false }];
        }
        list.sort((a, b) => normalizeName(a.character).localeCompare(normalizeName(b.character), 'zh-Hans-CN')
            || String(a.characterId || '').localeCompare(String(b.characterId || '')));
        return list;
    }
    return null;
}

const FAST_EPISTEMIC_FLOOR_CUE_RE = /(?:秘密|密室|私密|暗中|暗地里|暗藏|私藏|藏匿|密藏|私自|暗自|偷偷|悄悄|背地里|私下|低声|耳边|压低声音|偷听|旁听|窃听|瞒着|隐瞒|隐去|守口如瓶|只字未提|绝口不提|闭口|没透露|未透露|并未透露|没告诉|未告诉|没有告诉|并未告诉|不让|绝不能让|别让|不可告知|不得告知|严禁|禁止|绝不向|保密|趁着?|避开|不知情|不知道|尚不知晓|蒙在鼓里|不在场|只有|仅有|仅限|唯独|仅(?:当面|私下|悄悄|偷偷|暗中|单独)?(?:告诉|告知|转告|通知|透露)|只(?:当面|私下|悄悄|偷偷|暗中|单独)?(?:告诉|告知|转告|通知|透露)|心里|心中|心底|内心|心下|私心|未发|没寄|未寄|没发|抽屉|箱底|塞回|藏进|草稿|第四面墙|上帝视角|幕后真相|策划|惊喜|短信|私信|纸条|密信|写信|写了一封信|告诉|告知|转告|通知|澄清|坦白|secret|hidden\s+from|unaware|absent|private)/i;

/**
 * Computes the live set of floors 100% forbidden for `perspective` (and any floor-level redacted prose),
 * bounded strictly by `scope.effectiveMaxFloor` so rolled-back/deleted/swiped floors NEVER pollute results.
 * Used to close synonym-paraphrase leaks across summaries, fact cards, timelines, reflections, and readback.
 */
/**
 * Single-pass pre-scan of candidate secret floors for a chat + knownPeople pool.
 * Reused across multi-viewer intersections (e.g. Moments / group chat) so `<bakemono>` stripping
 * and `extractEpistemicAudience` run at most ONCE per floor instead of once per viewer per tier.
 */
export function scanEpistemicCandidateFloors(chat = [], { knownPeople = [], scope = null } = {}) {
    const list = Array.isArray(chat) ? chat : [];
    if (!list.length) return [];
    const maxFl = Number.isInteger(scope?.effectiveMaxFloor)
        ? Math.min(list.length - 1, scope.effectiveMaxFloor)
        : list.length - 1;
    const excludedId = Number.isInteger(scope?.excludeMessageId) ? scope.excludeMessageId : null;
    const out = [];
    for (let fl = 0; fl <= maxFl; fl += 1) {
        if (excludedId !== null && fl === excludedId) continue;
        const msg = list[fl];
        if (!msg || !msg.mes) continue;
        if (scope && typeof scope.isFloorInLiveScope === 'function' && !scope.isFloorInLiveScope(fl)) continue;
        const rawText = String(msg.mes || '').replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, '').trim();
        if (!rawText || !FAST_EPISTEMIC_FLOOR_CUE_RE.test(rawText)) continue;
        const speaker = String(msg.name || '');
        const aud = extractEpistemicAudience(rawText, knownPeople, { speaker });
        if (!aud.isSecret) continue;
        out.push({ fl, rawText, speaker });
    }
    return out;
}

export function computeForbiddenFloorsForPerspective(chat = [], perspective = null, {
    knownPeople = [],
    povAliases = [],
    scopedFacts = null,
    scope = null,
    floorScanCache = null,
} = {}) {
    const forbiddenFloors = new Set();
    const redactedFloors = new Map();
    const list = Array.isArray(chat) ? chat : [];
    if (!list.length || !isRestrictedPerspective(perspective)) {
        return { forbiddenFloors, redactedFloors };
    }
    const viewers = expandPerspectiveViewers(perspective, { knownPeople, povAliases, scopedFacts });
    if (!viewers || !viewers.length) return { forbiddenFloors, redactedFloors };
    const peoplePool = knownPeople.length
        ? knownPeople
        : (scopedFacts ? resolvePerspectivePeople(scopedFacts, perspective).knownPeople : []);
    const candidates = Array.isArray(floorScanCache)
        ? floorScanCache
        : scanEpistemicCandidateFloors(list, { knownPeople: peoplePool, scope });
    for (let i = 0; i < candidates.length; i += 1) {
        const { fl, rawText, speaker } = candidates[i];
        let current = rawText;
        let allowedAll = true;
        let anyRedacted = false;
        for (const v of viewers) {
            const perm = isAllowedForPerspective(
                { text: current, speaker },
                v,
                { knownPeople: peoplePool, povAliases: v.povAliases },
            );
            if (!perm.allowed) {
                allowedAll = false;
                break;
            }
            if (perm.redacted && perm.redactedText) {
                current = perm.redactedText;
                anyRedacted = true;
            }
        }
        if (!allowedAll || !String(current || '').trim()) {
            forbiddenFloors.add(fl);
        } else if (anyRedacted) {
            redactedFloors.set(fl, current);
        }
    }
    return { forbiddenFloors, redactedFloors };
}

export { UNDELIVERED_COMM_RE, INNER_THOUGHT_RE };

/**
 * Splits a passage that mixes a legitimately disclosed clause with an explicitly hidden clause
 * (e.g. "私下告诉了苏晚主使是甲，但仍刻意瞒着苏晚密库在乙，苏晚不知情") so restricted POV only sees
 * the clause explicitly disclosed to them and NEVER leaks the hidden half.
 */
export function redactTextForPerspective(text = '', perspective = null, { knownPeople = [], speaker = '', povAliases = [], scopedFacts = null, _depth = 0 } = {}) {
    const raw = String(text || '');
    if (!raw || !isRestrictedPerspective(perspective)) return { allowed: true, text: raw, redacted: false };
    if (perspective.mode === 'group_intersection' || perspective.mode === 'public_only') {
        const viewers = expandPerspectiveViewers(perspective, { knownPeople, povAliases, scopedFacts });
        if (!viewers || !viewers.length) return { allowed: true, text: raw, redacted: false };
        let cur = raw;
        let anyRed = false;
        for (const v of viewers) {
            const r = redactTextForPerspective(cur, v, { knownPeople, speaker, povAliases: v.povAliases, _depth });
            if (!r.allowed || !String(r.text || '').trim()) return { allowed: false, text: '', redacted: true };
            if (r.redacted) anyRed = true;
            cur = r.text;
        }
        return { allowed: true, text: cur, redacted: anyRed };
    }
    if (scopedFacts && perspective.mode === 'character' && perspective.isHomonymCanonical === undefined && perspective.character !== PUBLIC_OUTSIDER_SENTINEL) {
        const viewers = expandPerspectiveViewers(perspective, { knownPeople, povAliases, scopedFacts });
        if (viewers && viewers.length === 1) {
            return redactTextForPerspective(raw, viewers[0], { knownPeople, speaker, povAliases: viewers[0].povAliases, _depth });
        }
    }
    const povNorm = normalizeName(String(perspective.character || '').trim());
    if (!povNorm) return { allowed: true, text: raw, redacted: false };
    const aliasSet = new Set((Array.isArray(povAliases) ? povAliases : []).map(normalizeName).filter(Boolean));
    // For homonym characters disambiguated by `characterId` (e.g. `lin_1` = `林舟` / `阿舟`),
    // authorizing private/secret ownership requires an unambiguous exclusive alias (`阿舟`),
    // NEVER the bare shared homonym (`林舟`), while `hiddenFrom` conservatively checks both.
    const isHomonymViewer = Boolean(perspective.isHomonymCanonical);
    const authAliasSet = isHomonymViewer
        ? new Set((Array.isArray(perspective.exclusiveAliases) ? perspective.exclusiveAliases : []).map(normalizeName).filter(Boolean))
        : new Set([povNorm, ...aliasSet]);
    const hasPovHidden = list => exactNameMatch(list, povNorm, aliasSet);
    const hasPov = list => (isHomonymViewer
        ? (authAliasSet.size > 0 && Array.isArray(list) && list.some(n => authAliasSet.has(normalizeName(n))))
        : exactNameMatch(list, povNorm, aliasSet));

    // 0. Unwrap <bakemono><details><summary>...</summary>...</details></bakemono> shell so
    // section/line redaction never leaves malformed tags or lets shell text mask inner blocks.
    if (_depth === 0) {
        const shell = unwrapSummaryShell(raw);
        if (shell.prefix || shell.suffix) {
            const innerRes = redactTextForPerspective(shell.body, perspective, { knownPeople, speaker, povAliases, _depth: _depth + 1 });
            if (!innerRes.allowed || !innerRes.text.trim()) {
                return { allowed: false, text: '', redacted: true };
            }
            if (!innerRes.redacted) {
                return { allowed: true, text: raw, redacted: false };
            }
            return { allowed: true, text: `${shell.prefix}${innerRes.text}${shell.suffix}`, redacted: true };
        }
    }

    // 1. Multi-section & Fourth-Wall / Meta-Perspective structural isolation (NEVER short-circuit across sections!).
    const sections = _depth < 2 ? splitIntoSections(raw) : [];
    const hasNamedSection = sections.some(s => Boolean(s.header));
    if (hasNamedSection && (sections.length >= 2 || sections.some(s => s.isFourthWall))) {
        const keptBlocks = [];
        let removedAny = false;
        let hasSubstantiveContent = false;
        for (const sec of sections) {
            const secBody = sec.lines.join('\n').trim();
            if (sec.isFourthWall) {
                // Fourth-wall / omniscient meta blocks are default-DENY under character POV:
                // drop unconditionally unless explicitly owned by POV and not hidden from POV.
                if (!secBody) {
                    removedAny = true;
                    continue;
                }
                const fwAud = extractEpistemicAudience(secBody, knownPeople, { speaker });
                const fwOwnedByPov = !hasPovHidden(fwAud.hiddenFrom) && (hasPov(fwAud.knownBy) || hasPov(fwAud.disclosedTo));
                if (!fwOwnedByPov) {
                    removedAny = true;
                    continue;
                }
                const fwSub = redactTextForPerspective(secBody, perspective, { knownPeople, speaker, povAliases, _depth: _depth + 1 });
                if (fwSub.allowed && fwSub.text.trim()) {
                    keptBlocks.push(sec.header ? `${sec.header}\n${fwSub.text.trim()}` : fwSub.text.trim());
                    hasSubstantiveContent = true;
                    if (fwSub.redacted) removedAny = true;
                } else {
                    removedAny = true;
                }
                continue;
            }
            if (!secBody) {
                if (sec.header) keptBlocks.push(sec.header);
                continue;
            }
            const sub = redactTextForPerspective(secBody, perspective, { knownPeople, speaker, povAliases, _depth: _depth + 1 });
            if (sub.allowed && sub.text.trim()) {
                const bodyTrim = sub.text.trim();
                const nonHeaderLines = bodyTrim.split(/\r?\n/).map(l => l.trim()).filter(l => l && !SUMMARY_SHELL_LINE_RE.test(l));
                if (nonHeaderLines.length > 0) hasSubstantiveContent = true;
                keptBlocks.push(sec.header ? `${sec.header}\n${bodyTrim}` : bodyTrim);
                if (sub.redacted) removedAny = true;
            } else {
                removedAny = true;
            }
        }
        if (!hasSubstantiveContent) {
            return { allowed: false, text: '', redacted: true };
        }
        const joined = keptBlocks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        return { allowed: true, text: joined, redacted: removedAny || joined !== raw.trim() };
    }

    const aud = extractEpistemicAudience(raw, knownPeople, { speaker });
    if (!aud.isSecret && !FOURTH_WALL_HEADER_RE.test(raw)) return { allowed: true, text: raw, redacted: false };

    const rawLines = raw.split(/\r?\n/);
    const bulletCount = rawLines.filter(l => BULLET_ITEM_LINE_RE.test(l)).length;
    const sents = splitSentences(raw);
    const hasContrastClause = MIXED_CLAUSE_SPLIT_RE.test(raw);
    const isMultiItemOrSection = bulletCount >= 2 || rawLines.filter(l => l.trim() && !SUMMARY_SHELL_LINE_RE.test(l.trim())).length >= 2 && /\n\s*\n/.test(raw);
    const isComposite = isMultiItemOrSection || sents.length >= 2 || hasContrastClause || FOURTH_WALL_HEADER_RE.test(raw);

    const povExplicitHidden = hasPovHidden(aud.hiddenFrom);
    const povExplicitKnown = hasPov(aud.knownBy);
    const povExplicitDisclosed = hasPov(aud.disclosedTo);
    const povExplicitGuessed = hasPov(aud.guessedBy || []);
    // Pronoun contrast clause after partial disclosure to POV (e.g. "只告诉苏晚A，但刻意瞒着她B")
    const hasPronounHiddenContrast = /(?:[，,;；]\s*)?(?:但|但是|却|不过|唯独|然而)\s*(?:仍(?:然)?)?(?:刻意|故意|暗中)?(?:瞒着|隐瞒|没(?:有)?告诉|未(?:曾)?告诉|不(?:愿|敢|肯)?告诉)\s*[他她]/.test(raw);
    const effectiveHidden = povExplicitHidden || (povExplicitDisclosed && hasPronounHiddenContrast);

    // CRITICAL A-4 GUARD: Never short-circuit composite multi-bullet / multi-sentence / mixed-clause passages!
    if (!isComposite && !effectiveHidden && (povExplicitKnown || povExplicitDisclosed || povExplicitGuessed)) {
        return { allowed: true, text: raw, redacted: false };
    }

    // B-03 / P0-2 HARD GUARD: An undelivered communication (including 2-sentence single-floor forms like
    // "甲写好一封揭发乙的密信。可权衡后还是把信塞回抽屉没寄出去。") belongs strictly to its author until
    // delivered — NEVER split across clauses or linked sentences to release the unsent letter body!
    const logicalUnits = !isMultiItemOrSection
        ? groupAdjacentUnsentCommUnits(sents)
        : sents.map(text => ({ text, isUnsentGroup: false }));
    if (aud.hasUndeliveredComm && logicalUnits.length <= 1 && !isMultiItemOrSection) {
        if (povExplicitKnown && !povExplicitHidden) {
            return { allowed: true, text: raw, redacted: false };
        }
        return { allowed: false, text: '', redacted: true };
    }

    // Whole-floor absent-POV scene ("X并不在场" / "while X was absent") with NO explicit disclosure to POV:
    // Applies ONLY to non-multi-item single scenes so a single private bullet in a stage summary cannot
    // either leak or nuke unrelated public bullets in the same stage summary!
    const absentMatch = ABSENT_SCENE_RE.test(raw);
    if (absentMatch && effectiveHidden && !povExplicitDisclosed && !isMultiItemOrSection) {
        return { allowed: false, text: '', redacted: true };
    }

    // Multi-bullet / numbered-list itemized summary (e.g. `<bakemono>` / markdown `- event` / `1. event` list):
    // Evaluate EVERY bullet independently so one disclosed bullet NEVER short-circuits a secret bullet,
    // and one secret bullet NEVER wipes out legitimate public bullets!
    if (bulletCount >= 2) {
        const safeLines = [];
        let hasSubstantiveBullet = false;
        let removedAny = false;
        for (const line of rawLines) {
            const trimmed = line.trim();
            if (!trimmed) {
                if (safeLines.length && safeLines[safeLines.length - 1] !== '') safeLines.push('');
                continue;
            }
            if (SUMMARY_SHELL_LINE_RE.test(trimmed)) {
                if (FOURTH_WALL_HEADER_RE.test(trimmed)) {
                    removedAny = true;
                    continue;
                }
                safeLines.push(line);
                continue;
            }
            const lAud = extractEpistemicAudience(trimmed, knownPeople, { speaker });
            if (!lAud.isSecret && !FOURTH_WALL_HEADER_RE.test(trimmed)) {
                safeLines.push(line);
                if (BULLET_ITEM_LINE_RE.test(line) || trimmed.replace(/[\s，,。．.！!？?、；;：:]/g, '').length >= 8) {
                    hasSubstantiveBullet = true;
                }
                continue;
            }
            const subRed = redactTextForPerspective(trimmed, perspective, { knownPeople, speaker, povAliases, _depth: _depth + 1 });
            if (subRed.allowed && subRed.text) {
                safeLines.push(subRed.text);
                hasSubstantiveBullet = true;
                if (subRed.redacted) removedAny = true;
            } else {
                removedAny = true;
            }
        }
        if (hasSubstantiveBullet) {
            const joined = safeLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
            return { allowed: true, text: joined, redacted: removedAny || joined !== raw.trim() };
        }
        return { allowed: false, text: '', redacted: true };
    }

    // Multi-paragraph custom summary separated by blank lines (evaluate each paragraph independently)
    const paragraphs = raw.split(/\r?\n\s*\r?\n/).map(p => p.trim()).filter(Boolean);
    if (paragraphs.length >= 2) {
        const safeParas = [];
        let removedAny = false;
        for (const para of paragraphs) {
            if (FOURTH_WALL_HEADER_RE.test(para)) {
                const pSub = redactTextForPerspective(para, perspective, { knownPeople, speaker, povAliases, _depth: _depth + 1 });
                if (pSub.allowed && pSub.text.trim()) {
                    safeParas.push(pSub.text.trim());
                    if (pSub.redacted) removedAny = true;
                } else {
                    removedAny = true;
                }
                continue;
            }
            const pSub = redactTextForPerspective(para, perspective, { knownPeople, speaker, povAliases, _depth: _depth + 1 });
            if (pSub.allowed && pSub.text.trim()) {
                safeParas.push(pSub.text.trim());
                if (pSub.redacted) removedAny = true;
            } else {
                removedAny = true;
            }
        }
        if (!safeParas.length) return { allowed: false, text: '', redacted: true };
        const joined = safeParas.join('\n\n').trim();
        return { allowed: true, text: joined, redacted: removedAny || joined !== raw.trim() };
    }

    // Multi-sentence composite summary/record where an earlier sentence is genuinely public/POV-present
    // and a separate sentence introduces a secret hidden from POV (evaluated per sentence so partial disclosure
    // in one sentence never short-circuits another secret sentence!).
    const BARE_HEADER_SENT_RE = /^(?:第[一二三四五六七八九十百千0-9]+[天日夜回章幕节阶段楼]\s*[，,、\s]*(?:[\u4e00-\u9fa5A-Za-z0-9·]{0,12})?|[\u4e00-\u9fa5]{2,8}(?:清晨|上午|中午|午后|傍晚|黄昏|深夜|夜里|雨夜)?|【[^】]*『[^』]*』[^】]*】(?:➤[^\n]*)?)[。．.！!？?]?$/;
    const BACKREF_SECRECY_SENT_RE = /(?:(?:这|此|该|那|其|上述)(?:行|句|件|事|个|封|份|枚|把|次|秘密|真相|计划|刻字|字|话|安排)|(?:只有|仅有|仅限|唯独|仅)[^，,。！？!?]{1,12}(?:知道|知晓|知情)|(?:绝|决)?不(?:能|可|得|准|要)?(?:提前|向|让|告知|告诉)[^，,。！？!?]{1,14}(?:知道|知晓|透露|走漏|察觉)?|瞒着[^，,。！？!?]{1,10})/;
    if (sents.length >= 2) {
        // Check if any trailing secret sentence retroactively restricts the preceding sentences in this paragraph.
        let retroactiveSecretBlocksPrefix = false;
        for (let si = 1; si < sents.length; si += 1) {
            const curSent = sents[si].trim();
            const sAudCheck = extractEpistemicAudience(curSent, knownPeople, { speaker });
            if (!sAudCheck.isSecret) continue;
            const povAllowedThisSent = !hasPovHidden(sAudCheck.hiddenFrom) && (hasPov(sAudCheck.knownBy) || hasPov(sAudCheck.disclosedTo));
            if (povAllowedThisSent) continue;
            // If this sentence itself explicitly discloses part of its content to POV (partial disclosure +
            // leftover secret in the same sentence), never nuke the whole paragraph retroactively — let
            // per-sentence mixed-clause redaction keep the disclosed clause and strip the hidden clause.
            if (hasPov(sAudCheck.disclosedTo)) continue;
            if (BACKREF_SECRECY_SENT_RE.test(curSent)) {
                const prevSent = sents[si - 1].trim();
                const prevExplicitlyPublic = /(?:当众|公开)/.test(prevSent) && !/(?:离开后|先行离开|先离开|先回家|走后|退场后|不在现场|独自|悄悄|偷偷|暗中|暗格|密室|私下|背地里)/.test(prevSent);
                if (prevExplicitlyPublic) continue;
                const prefixJoined = sents.slice(0, si).join('');
                const prefixHasExplicitPov = Boolean(
                    [...authAliasSet].some(a => a && normalizeName(prefixJoined).includes(a)),
                );
                const prefixPublicCue = /(?:当众|公开|告知|告诉了?|一同|一起|两人|众人)/.test(prefixJoined);
                const prefixHasPrivateShift = /(?:离开后|先行离开|先离开|先回家|走后|退场后|不在现场|独自|悄悄|偷偷|暗中|暗格|密室|私下|背地里)/.test(prefixJoined);
                if (!prefixHasExplicitPov || !prefixPublicCue || prefixHasPrivateShift) {
                    if (prefixHasExplicitPov && prefixPublicCue && prefixHasPrivateShift) {
                        const clauses = prefixJoined.split(/([，,；;])/).filter(Boolean);
                        const safeClauses = [];
                        for (let ci = 0; ci < clauses.length; ci += 1) {
                            const piece = clauses[ci];
                            if (/(?:离开|先回家|走后|退场|不在现场|独自|悄悄|偷偷|暗中|暗格|密室|私下|背地里|毒药|藏下|抄录|烧掉)/.test(piece)) {
                                break;
                            }
                            safeClauses.push(piece);
                        }
                        const safeHead = safeClauses.join('').replace(/[，,；;\s]+$/, '').trim();
                        if (safeHead.replace(/[\s，,。．.！!？?、；;：:]/g, '').length >= 8 && !SECRET_CUE_RE.test(safeHead)) {
                            return { allowed: true, text: `${safeHead}。`, redacted: true };
                        }
                    }
                    retroactiveSecretBlocksPrefix = true;
                    break;
                }
            }
        }
        if (retroactiveSecretBlocksPrefix) {
            return { allowed: false, text: '', redacted: true };
        }
        const safeSents = [];
        let sawSecretSent = false;
        let removedAny = false;
        let hasSubstantivePublic = false;
        for (const unit of logicalUnits) {
            const trimmedSent = unit.text.trim();
            if (!trimmedSent) continue;
            const sAud = extractEpistemicAudience(trimmedSent, knownPeople, { speaker });
            if (unit.isUnsentGroup || sAud.hasUndeliveredComm) {
                const unitAuthorAllowed = !hasPovHidden(sAud.hiddenFrom) && hasPov(sAud.knownBy);
                if (unitAuthorAllowed) {
                    safeSents.push(trimmedSent);
                    hasSubstantivePublic = true;
                } else {
                    removedAny = true;
                    sawSecretSent = true;
                }
                continue;
            }
            if (!sAud.isSecret && !FOURTH_WALL_HEADER_RE.test(trimmedSent)) {
                // Only block trailing unmarked narration if it is inside an ongoing private room (absent scene)
                // rather than an independent dated event in a stage summary.
                const isNewDatedEvent = /^(?:次日|翌日|隔日|当晚|随后|后来|初[一二三四五六七八九十]|第[一二三四五六七八九十0-9]+[天日夜回章幕楼]|上午|下午|午后|清晨|傍晚|深夜)/.test(trimmedSent);
                if (!sawSecretSent || isNewDatedEvent || (povNorm && normalizeName(trimmedSent).includes(povNorm))) {
                    safeSents.push(trimmedSent);
                    if (!BARE_HEADER_SENT_RE.test(trimmedSent) && trimmedSent.replace(/[\s，,。．.！!？?、；;：:]/g, '').length >= 8) {
                        hasSubstantivePublic = true;
                    }
                } else {
                    removedAny = true;
                }
                continue;
            }
            const subRed = redactTextForPerspective(trimmedSent, perspective, { knownPeople, speaker, povAliases, _depth: _depth + 1 });
            if (subRed.allowed && subRed.text) {
                safeSents.push(subRed.text);
                hasSubstantivePublic = true;
                if (subRed.redacted) {
                    removedAny = true;
                    sawSecretSent = true;
                }
            } else {
                removedAny = true;
                sawSecretSent = true;
            }
        }
        if (hasSubstantivePublic && safeSents.length > 0) {
            const joined = safeSents.join('');
            return { allowed: true, text: joined, redacted: removedAny || joined !== raw.trim() };
        }
        return { allowed: false, text: '', redacted: true };
    }

    // Single sentence with mixed clauses (e.g. partial disclosure + remaining secret,
    // knows outcome but not cause, or public action + another character's secret action):
    // First check anaphoric secrecy binding (P0-1): if a trailing clause is an anaphoric secrecy restriction
    // referring back to the opening event (e.g. "周小舟亲眼目击...，但这件事瞒着裴明"), NEVER release the
    // opening event as public to hidden/uninformed characters!
    if (hasContrastClause) {
        const parts = raw.split(MIXED_CLAUSE_SPLIT_RE);
        if (parts.length >= 2) {
            const strippedParts = parts.map(p => p.trim().replace(/^[，,；;]\s*/, '').trim()).filter(Boolean);
            const trailingAnaphoricSecret = strippedParts.slice(1).some(sp => ANAPHORIC_SECRECY_CLAUSE_RE.test(sp));
            // Authorized knower of the whole restricted event (not hidden by any clause, no partial omission against POV):
            const hasPartialOmissionAgainstPov = povExplicitDisclosed && /(?:没说|未说|没提|未提|没有透露|未透露|并未透露|闭口未提|仍(?:然)?(?:刻意|故意)?瞒着|隐瞒)/.test(strippedParts.slice(1).join('，'));
            if (!effectiveHidden && !hasPartialOmissionAgainstPov && (povExplicitKnown || povExplicitDisclosed)) {
                return { allowed: true, text: raw, redacted: false };
            }

            const safeParts = [];
            let droppedAny = false;
            let droppedInnerAttitude = false;
            let lastSubjectActors = [];
            for (let pi = 0; pi < strippedParts.length; pi++) {
                const strippedLead = strippedParts[pi];
                const partAud = extractEpistemicAudience(strippedLead, knownPeople, { speaker });
                // Inherit subject actor for omitted-subject inner-thought/attitude clauses
                // (e.g. "甲表面道歉并与乙当众握手，心里却仍戒备" -> inner clause belongs strictly to `甲`!).
                const partHasInner = INNER_THOUGHT_RE.test(strippedLead);
                let inheritedKnownBy = [...partAud.knownBy];
                if (partHasInner) {
                    const innerIdx = strippedLead.search(INNER_THOUGHT_RE);
                    const explicitThinkers = matchPeopleInSpan(strippedLead.slice(0, Math.max(0, innerIdx)), knownPeople);
                    if (explicitThinkers.length) {
                        inheritedKnownBy = [explicitThinkers[explicitThinkers.length - 1]];
                    } else if (lastSubjectActors.length) {
                        inheritedKnownBy = [lastSubjectActors[0]];
                    }
                } else {
                    const leadingPeople = matchPeopleInSpan(strippedLead, knownPeople);
                    if (leadingPeople.length) lastSubjectActors = leadingPeople;
                }
                const partPovHidden = hasPovHidden(partAud.hiddenFrom);
                const partPovAllowed = !partPovHidden && (hasPov(partAud.disclosedTo) || hasPov(inheritedKnownBy));
                const partPovGuessed = !partPovHidden && hasPov(partAud.guessedBy || []);
                const partHasSecretVerb = CLAUSE_SECRET_VERB_RE.test(strippedLead);
                const isExplicitPublicPart = PUBLIC_ANNOUNCEMENT_RE.test(strippedLead) && !partHasSecretVerb;
                const isPovExplicitKnowClause = Boolean(
                    !partPovHidden
                    && (partPovAllowed || [...authAliasSet].some(a => a && new RegExp(`(?:${escapeRegExp(a)}).*?(?:知道|知晓|明白|清楚|亲眼|看见|发现)`).test(normalizeName(strippedLead)))),
                );
                // P0-1 anaphoric secrecy binding: an opening event clause followed by an anaphoric secrecy
                // restriction ("但这件事瞒着X" / "严禁向X透露") is bound to that restriction unless it is
                // itself an independent partial disclosure to POV, POV's own known/guessed fact, or public broadcast.
                if (pi === 0 && trailingAnaphoricSecret && !isPovExplicitKnowClause && !partPovGuessed && !isExplicitPublicPart) {
                    droppedAny = true;
                    continue;
                }
                // Directed private disclosure clause ("后来沈知微告诉裴明六点出发"): only visible to its own knowers/recipients!
                const isDirectedDisclosurePart = partAud.disclosedTo.length > 0 && !isExplicitPublicPart;
                if (isDirectedDisclosurePart && !partPovAllowed) {
                    droppedAny = true;
                    continue;
                }
                if (partPovHidden) {
                    droppedAny = true;
                    continue;
                }
                if (partHasInner && !partPovAllowed) {
                    droppedAny = true;
                    droppedInnerAttitude = true;
                    continue;
                }
                if (partHasSecretVerb && !partPovAllowed) {
                    droppedAny = true;
                    continue;
                }
                if (partAud.isSecret && !partPovAllowed && !partPovGuessed) {
                    droppedAny = true;
                    continue;
                }
                if (BARE_LEADIN_CLAUSE_RE.test(strippedLead.replace(/[，,；;。！？!?]+$/, ''))) {
                    droppedAny = true;
                    continue;
                }
                const cleaned = strippedLead.replace(/[，,;；]+$/, '').trim();
                if (cleaned.replace(/[\s，,。．.！!？?、；;：:]/g, '').length >= 4) {
                    safeParts.push(cleaned);
                } else {
                    droppedAny = true;
                }
            }
            if (safeParts.length > 0 && droppedAny) {
                let joinedBody = safeParts.join('，').replace(/[。！？!?]+$/, '');
                // When another character's private inner attitude was stripped ("表面道歉并握手，心里却仍戒备"),
                // neutralize the omniscient qualifier "表面/面上" so outsiders/partners only see the observable action!
                if (droppedInnerAttitude) {
                    joinedBody = joinedBody.replace(SURFACE_ACTION_RE, '').trim();
                }
                const joined = `${joinedBody}。`;
                const recheck = extractEpistemicAudience(joined, knownPeople, { speaker });
                if (!hasPovHidden(recheck.hiddenFrom) && (!recheck.isSecret || hasPov(recheck.disclosedTo) || hasPov(recheck.knownBy) || hasPov(recheck.guessedBy || []))) {
                    return { allowed: true, text: joined, redacted: true };
                }
            }
            if (!droppedAny && !effectiveHidden && (povExplicitKnown || povExplicitDisclosed || povExplicitGuessed)) {
                return { allowed: true, text: raw, redacted: false };
            }
        }
    }

    if (!effectiveHidden && (povExplicitKnown || povExplicitDisclosed || povExplicitGuessed)) {
        return { allowed: true, text: raw, redacted: false };
    }

    return { allowed: false, text: '', redacted: true };
}

/**
 * HARD SECURITY INVARIANT:
 * Under restricted character perspective (`perspective.mode === 'character'`), ANY secret,
 * fourth-wall note, or hidden event not explicitly witnessed by or disclosed to `perspective.character`
 * MUST be completely filtered out — never leaked even via conflict explanations or short-name substring!
 */
export function isAllowedForPerspective(item, perspective = null, { disclosureByTopic = null, knownPeople = [], povAliases = [], scopedFacts = null } = {}) {
    if (!isRestrictedPerspective(perspective)) return { allowed: true, reason: 'omniscient' };
    if (perspective.mode === 'group_intersection' || perspective.mode === 'public_only') {
        const viewers = expandPerspectiveViewers(perspective, { knownPeople, povAliases, scopedFacts });
        if (!viewers || !viewers.length) return { allowed: true, reason: 'omniscient' };
        let currentItem = item;
        let anyRedacted = false;
        let redactedText = '';
        for (const v of viewers) {
            const res = isAllowedForPerspective(currentItem, v, { disclosureByTopic, knownPeople, povAliases: v.povAliases });
            if (!res.allowed) return res;
            if (res.redacted && res.redactedText) {
                anyRedacted = true;
                redactedText = res.redactedText;
                currentItem = currentItem && typeof currentItem === 'object'
                    ? { ...currentItem, text: res.redactedText, ...(currentItem.bodyText ? { bodyText: res.redactedText } : {}), ...(currentItem.summaryText ? { summaryText: res.redactedText } : {}) }
                    : currentItem;
            }
        }
        return anyRedacted
            ? { allowed: true, redacted: true, redactedText, reason: 'group_intersection_redacted' }
            : { allowed: true, reason: 'group_intersection_allowed' };
    }
    if (scopedFacts && perspective.mode === 'character' && perspective.isHomonymCanonical === undefined && perspective.character !== PUBLIC_OUTSIDER_SENTINEL) {
        const viewers = expandPerspectiveViewers(perspective, { knownPeople, povAliases, scopedFacts });
        if (viewers && viewers.length === 1) {
            return isAllowedForPerspective(item, viewers[0], { disclosureByTopic, knownPeople, povAliases: viewers[0].povAliases });
        }
    }
    const povName = String(perspective.character || '').trim();
    const povNorm = normalizeName(povName);
    if (!povNorm) return { allowed: true, reason: 'no_pov_character' };
    const aliasSet = new Set((Array.isArray(povAliases) ? povAliases : []).map(normalizeName).filter(Boolean));
    const isHomonymViewer = Boolean(perspective.isHomonymCanonical);
    const authAliasSet = isHomonymViewer
        ? new Set((Array.isArray(perspective.exclusiveAliases) ? perspective.exclusiveAliases : []).map(normalizeName).filter(Boolean))
        : new Set([povNorm, ...aliasSet]);
    const listHasPovHidden = list => exactNameMatch(list, povNorm, aliasSet);
    const listHasPov = list => (isHomonymViewer
        ? (authAliasSet.size > 0 && Array.isArray(list) && list.some(n => authAliasSet.has(normalizeName(n))))
        : exactNameMatch(list, povNorm, aliasSet));

    // 1. Direct structured node check
    if (item && typeof item === 'object') {
        const text = String(item.text || item.bodyText || item.summaryText || item.evidenceSnippet || '');
        const hiddenFrom = item.uninformedBy || item.povRestriction?.hiddenFrom || [];
        const knownBy = item.knownBy || item.povRestriction?.knownBy || item.povRestriction?.restrictedTo || [];
        const isSecretFlag = Boolean(item.povRestriction?.secret || item.isSecret);

        // Text-level clause check first so mixed partial disclosure can safely redact the hidden half
        // AND explicit "hiddenFrom" in text can NEVER be bypassed by a broad entity-level disclosure!
        if (text) {
            const aud = extractEpistemicAudience(text, knownPeople, { speaker: item.speaker || item.name || '' });
            if (aud.isSecret) {
                const red = redactTextForPerspective(text, perspective, { knownPeople, speaker: item.speaker || item.name || '', povAliases });
                if (!red.allowed) {
                    return { allowed: false, reason: listHasPovHidden(aud.hiddenFrom) ? 'prose_explicitly_hidden_from_pov' : 'prose_secret_uninformed_pov' };
                }
                if (red.redacted) {
                    return { allowed: true, redacted: true, redactedText: red.text, reason: 'prose_partial_disclosure_redacted' };
                }
                return { allowed: true, reason: 'prose_known_by_pov' };
            }
        }

        if (listHasPovHidden(hiddenFrom)) {
            return { allowed: false, reason: 'explicitly_hidden_from_pov' };
        }
        if (listHasPov(knownBy)) {
            return { allowed: true, reason: 'known_by_pov' };
        }
        if (isSecretFlag) {
            return { allowed: false, reason: 'secret_uninformed_pov' };
        }
    }

    return { allowed: true, reason: 'public_or_unspecified' };
}

function proseOverlapBigrams(raw = '') {
    const norm = String(raw || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const set = new Set();
    for (let i = 0; i < norm.length - 1; i += 1) set.add(norm.slice(i, i + 2));
    return set;
}

function checkSegmentAgainstLiveProseForPov(segText, liveProse, perspective, { knownPeople = [], povAliases = [] } = {}) {
    const seg = String(segText || '').trim();
    const prose = String(liveProse || '').replace(/<[^>]+>/g, '\n').trim();
    if (!seg || !prose) return { allowed: true };
    const segBi = proseOverlapBigrams(seg);
    if (!segBi.size) return { allowed: true };
    const rawParas = prose.split(/\n+/).map(p => p.trim()).filter(Boolean);
    const units = rawParas.length >= 2
        ? rawParas
        : (prose.match(/[^。！？!?]+[。！？!?]?/g) || []).map(p => p.trim()).filter(Boolean);
    for (const u of units) {
        const uBi = proseOverlapBigrams(u);
        if (!uBi.size) continue;
        let shared = 0;
        for (const g of segBi) if (uBi.has(g)) shared += 1;
        if (shared / Math.min(segBi.size, uBi.size) < 0.25) continue;
        const ep = extractEpistemicAudience(u, knownPeople);
        if (!ep.isSecret) continue;
        const perm = isAllowedForPerspective(
            {
                text: u,
                knownBy: ep.knownBy,
                uninformedBy: ep.hiddenFrom,
                povRestriction: { secret: true, restrictedTo: ep.knownBy, hiddenFrom: ep.hiddenFrom },
            },
            perspective,
            { knownPeople, povAliases },
        );
        if (!perm.allowed) return { allowed: false };
    }
    return { allowed: true };
}

const SYNTHETIC_MARKER_RE = /\b[A-Za-z]{2,10}[-_#]\d{2,8}\b/g;
const FLOOR_REF_TOKEN_RE = /(?:第\s*(\d+)\s*楼|#(\d+)\b)/g;

function extractForbiddenSyntheticTokens(liveChat, forbiddenSet, redactedMap = null) {
    const out = new Set();
    if (!Array.isArray(liveChat)) return out;
    const hasForb = Boolean(forbiddenSet && forbiddenSet.size);
    const hasRed = Boolean(redactedMap && redactedMap.size);
    if (!hasForb && !hasRed) return out;
    const allowedTokens = new Set();
    for (let fl = 0; fl < liveChat.length; fl += 1) {
        if (hasForb && forbiddenSet.has(fl)) continue;
        const safeMes = hasRed && redactedMap.has(fl)
            ? String(redactedMap.get(fl) || '')
            : String(liveChat[fl]?.mes || '');
        if (!safeMes) continue;
        SYNTHETIC_MARKER_RE.lastIndex = 0;
        let m;
        while ((m = SYNTHETIC_MARKER_RE.exec(safeMes))) allowedTokens.add(m[0]);
    }
    const secretSourceFloors = new Set([
        ...(hasForb ? forbiddenSet : []),
        ...(hasRed ? redactedMap.keys() : []),
    ]);
    for (const fl of secretSourceFloors) {
        if (!Number.isInteger(fl) || fl < 0 || fl >= liveChat.length) continue;
        const mes = String(liveChat[fl]?.mes || '');
        if (!mes) continue;
        SYNTHETIC_MARKER_RE.lastIndex = 0;
        let m;
        while ((m = SYNTHETIC_MARKER_RE.exec(mes))) {
            if (!allowedTokens.has(m[0])) out.add(m[0]);
        }
    }
    return out;
}

function isCorroboratedBySafeProse(candidateText = '', safeProse = '', knownPeople = [], minRatio = 0.30) {
    let cand = normalizeChineseWeekdays(String(candidateText || '').replace(/<[^>]+>/g, ' ').trim());
    let safe = normalizeChineseWeekdays(String(safeProse || '').replace(/<[^>]+>/g, ' ').trim());
    if (!cand || !safe) return false;
    // Strip shared known person names before checking overlap so a synonym-paraphrased secret
    // mentioning the same actor ("秦岳在石座夹层内留有神秘刻痕") does NOT falsely corroborate
    // a benign redacted clause ("秦岳在石台前独自停留片刻") merely by sharing the name "秦岳"!
    for (const p of (Array.isArray(knownPeople) ? knownPeople : [])) {
        if (p && p.length >= 2) {
            cand = cand.split(p).join(' ');
            safe = safe.split(p).join(' ');
        }
    }
    const candBi = proseOverlapBigrams(cand);
    const safeBi = proseOverlapBigrams(safe);
    if (!candBi.size || !safeBi.size) return false;
    let shared = 0;
    for (const g of candBi) if (safeBi.has(g)) shared += 1;
    return (shared / Math.min(candBi.size, safeBi.size)) >= minRatio;
}

const GENERIC_CARD_TITLE_SUFFIX_RE = /(?:约定|碰头|会面|见面|线索|事件|计划|安排|记录|任务|委托|事项|备忘|档案)$/;
const MIXED_CARD_STATIC_META_KEYS = new Set(['状态', '参与者']);
const MIXED_PERSON_PROFILE_KEYS = new Set(['身份', '性格', '外貌', '年龄', '性别', '职业']);

function isClauseCorroboratedBySafeCorpus(clause = '', safeCorpus = '', normSafeCorpus = '', knownPeople = [], minRatio = 0.30) {
    const clean = String(clause || '').trim();
    if (!clean) return false;
    const normClause = normalizeChineseWeekdays(clean);
    if (normClause.length >= 2 && normSafeCorpus.includes(normClause)) return true;
    return isCorroboratedBySafeProse(clean, safeCorpus, knownPeople, minRatio);
}

function filterMixedCardClausesBySafeCorpus(rawVal = '', safeCorpus = '', normSafeCorpus = '', knownPeople = []) {
    const text = String(rawVal || '').trim();
    if (!text) return '';
    if (!safeCorpus) return '';
    const clauses = text.split(/[；;。\n]+/).map(c => c.trim()).filter(Boolean);
    if (!clauses.length) return '';
    const kept = [];
    for (const clause of clauses) {
        // Handle comma-joined mixed clauses (e.g. "老集市买桂花糕，废井深处石盒存有房产文书")
        const commaParts = clause.split(/[，,]+/).map(p => p.trim()).filter(Boolean);
        if (commaParts.length >= 2) {
            const subKept = [];
            let droppedSub = false;
            for (const sub of commaParts) {
                let strippedSub = sub;
                for (const p of (Array.isArray(knownPeople) ? knownPeople : [])) {
                    if (p && p.length >= 2) strippedSub = strippedSub.split(p).join('');
                }
                const substantiveLen = strippedSub.replace(/[\s、：:（）()「」『』""''—\-]/g, '').length;
                if (substantiveLen < 4) {
                    if (isClauseCorroboratedBySafeCorpus(sub, safeCorpus, normSafeCorpus, knownPeople, 0.25)) {
                        subKept.push(sub);
                    } else {
                        droppedSub = true;
                    }
                    continue;
                }
                if (isClauseCorroboratedBySafeCorpus(sub, safeCorpus, normSafeCorpus, knownPeople, 0.25)) {
                    subKept.push(sub);
                } else {
                    droppedSub = true;
                }
            }
            if (droppedSub) {
                if (subKept.length) kept.push(subKept.join('，'));
                continue;
            }
        }
        if (isClauseCorroboratedBySafeCorpus(clause, safeCorpus, normSafeCorpus, knownPeople, 0.30)) {
            kept.push(clause);
        }
    }
    return kept.join('；');
}

function sanitizeMixedCardTitle(rawTitle = '', safeCorpus = '', normSafeCorpus = '', knownPeople = []) {
    const title = String(rawTitle || '').trim();
    if (!title) return { safe: true, title: '', droppedSegments: [] };
    const checkPart = part => {
        const clean = String(part || '').trim();
        if (!clean) return false;
        const normPart = normalizeChineseWeekdays(clean);
        if (normPart.length >= 2 && normSafeCorpus.includes(normPart)) return true;
        if (isCorroboratedBySafeProse(clean, safeCorpus, knownPeople, 0.45)) return true;
        const core = clean.replace(GENERIC_CARD_TITLE_SUFFIX_RE, '').trim();
        if (core.length >= 2 && core !== clean) {
            const normCore = normalizeChineseWeekdays(core);
            if (normSafeCorpus.includes(normCore) || isCorroboratedBySafeProse(core, safeCorpus, knownPeople, 0.45)) {
                return true;
            }
        }
        return false;
    };

    const rawSegments = title.split(/[与和及跟同、,，/／&+；;：:·—\-]+/).map(s => s.trim()).filter(Boolean);
    if (rawSegments.length >= 2) {
        const safeSegs = [];
        const droppedSegs = [];
        for (const seg of rawSegments) {
            if (checkPart(seg)) safeSegs.push(seg);
            else if (seg.length >= 2) droppedSegs.push(seg);
        }
        if (droppedSegs.length === 0) return { safe: true, title, droppedSegments: [] };
        return {
            safe: safeSegs.length > 0,
            title: safeSegs.join('、'),
            droppedSegments: [title, ...droppedSegs],
        };
    }
    if (checkPart(title)) return { safe: true, title, droppedSegments: [] };
    return { safe: false, title: '', droppedSegments: [title] };
}

function citesUncorroboratedRedactedFloor(text = '', redactedMap = null, knownPeople = []) {
    if (!text || !redactedMap || !redactedMap.size) return false;
    FLOOR_REF_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = FLOOR_REF_TOKEN_RE.exec(text))) {
        const fl = Number(m[1] ?? m[2]);
        if (Number.isInteger(fl) && redactedMap.has(fl)) {
            if (!isCorroboratedBySafeProse(text, redactedMap.get(fl), knownPeople)) return true;
        }
    }
    return false;
}

function citesForbiddenFloor(text = '', forbiddenSet = null) {
    if (!text || !forbiddenSet || !forbiddenSet.size) return false;
    FLOOR_REF_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = FLOOR_REF_TOKEN_RE.exec(text))) {
        const fl = Number(m[1] ?? m[2]);
        if (Number.isInteger(fl) && forbiddenSet.has(fl)) return true;
    }
    return false;
}

function containsAnyToken(text = '', tokenSet = null) {
    if (!text || !tokenSet || !tokenSet.size) return false;
    for (const tok of tokenSet) {
        if (tok && text.includes(tok)) return true;
    }
    return false;
}

function extractSummaryBackingFloors(item, liveChatLen = 0) {
    if (!item || typeof item !== 'object') return [];
    const floors = [];
    const seen = new Set();
    const pushFl = v => {
        const n = Number(v);
        if (Number.isInteger(n) && n >= 0 && (!liveChatLen || n < liveChatLen) && !seen.has(n)) {
            seen.add(n);
            floors.push(n);
        }
    };
    if (Array.isArray(item.sourceMessageIds)) {
        for (const id of item.sourceMessageIds) pushFl(id);
    }
    if (!floors.length && Number.isInteger(Number(item.messageId))) {
        pushFl(item.messageId);
    }
    if (!floors.length && Number.isInteger(Number(item.sourceStart)) && Number.isInteger(Number(item.sourceEnd))) {
        const s = Number(item.sourceStart);
        const e = Number(item.sourceEnd);
        if (s >= 0 && e >= s && e - s <= 80) {
            for (let fl = s; fl <= e; fl += 1) pushFl(fl);
        }
    }
    return floors;
}

/**
 * Non-mutating perspective filter for direct summary blocks (`stageSummaries`, `storySummaries`,
 * `epicSummaries`, `stageIndex`) under restricted POV (`character`, `group_intersection`, `public_only`).
 * Cross-checks backing live floor prose AND `forbiddenFloors` so both omitted secrecy clauses AND
 * 100% synonym-paraphrased summaries backed by forbidden floors NEVER leak!
 */
export function filterSummariesForPerspective(blocks = [], perspective = null, {
    knownPeople = [],
    povAliases = [],
    chat = null,
    forbiddenFloors = null,
    forbiddenAudit = null,
    scopedFacts = null,
} = {}) {
    if (!Array.isArray(blocks) || !blocks.length || !isRestrictedPerspective(perspective)) {
        return blocks;
    }
    const viewers = expandPerspectiveViewers(perspective, { knownPeople, povAliases, scopedFacts });
    if (!viewers || !viewers.length) return blocks;
    if (viewers.length > 1) {
        const floorScanCache = Array.isArray(chat) && chat.length
            ? scanEpistemicCandidateFloors(chat, { knownPeople })
            : null;
        let cur = blocks;
        for (const v of viewers) {
            const vAudit = floorScanCache
                ? computeForbiddenFloorsForPerspective(chat, v, { knownPeople, povAliases: v.povAliases, floorScanCache })
                : null;
            cur = filterSummariesForPerspective(cur, v, {
                knownPeople,
                povAliases: v.povAliases,
                chat,
                forbiddenFloors,
                forbiddenAudit: vAudit,
            });
            if (!cur.length) break;
        }
        return cur;
    }
    const activeViewer = viewers[0];
    const activeAliases = activeViewer.povAliases?.length ? activeViewer.povAliases : povAliases;
    const liveChat = Array.isArray(chat) ? chat : null;
    const forbiddenSet = forbiddenFloors instanceof Set ? new Set(forbiddenFloors) : new Set();
    const redactedMap = new Map();
    if (forbiddenAudit && (forbiddenAudit.forbiddenFloors instanceof Set || forbiddenAudit.redactedFloors instanceof Map)) {
        if (forbiddenAudit.forbiddenFloors instanceof Set) {
            for (const fl of forbiddenAudit.forbiddenFloors) forbiddenSet.add(fl);
        }
        if (forbiddenAudit.redactedFloors instanceof Map) {
            for (const [fl, safeTxt] of forbiddenAudit.redactedFloors.entries()) redactedMap.set(fl, safeTxt);
        }
    } else if (liveChat) {
        const computed = computeForbiddenFloorsForPerspective(liveChat, activeViewer, {
            knownPeople,
            povAliases: activeAliases,
        });
        for (const fl of computed.forbiddenFloors) forbiddenSet.add(fl);
        for (const [fl, safeTxt] of computed.redactedFloors.entries()) redactedMap.set(fl, safeTxt);
    }
    const forbiddenTokens = liveChat && (forbiddenSet.size || redactedMap.size)
        ? extractForbiddenSyntheticTokens(liveChat, forbiddenSet, redactedMap)
        : new Set();

    const out = [];
    for (const item of blocks) {
        if (!item) continue;
        const rawText = typeof item === 'string' ? item : String(item.content || item.text || item.summary || '');
        const rawTitle = typeof item === 'object' ? String(item.title || '') : '';
        if (containsAnyToken(rawText, forbiddenTokens) && !rawText.includes('\n')) continue;

        // Backing-floor hard check:
        // 1) If ALL backing floors are 100% forbidden -> drop unconditionally (kills 100% synonym paraphrases!).
        // 2) If ALL backing floors are forbidden OR partially-redacted -> drop unless the summary actually
        //    corroborates the safe surviving redacted prose (kills synonym paraphrases of secret clauses on
        //    floors that also had a benign opening clause!).
        const backingFloors = (typeof item === 'object' && !item.carriedOver && !item.externalImport)
            ? extractSummaryBackingFloors(item, liveChat ? liveChat.length : 0)
            : [];
        if (backingFloors.length > 0 && (forbiddenSet.size > 0 || redactedMap.size > 0)) {
            if (backingFloors.every(fl => forbiddenSet.has(fl))) continue;
            if (backingFloors.every(fl => forbiddenSet.has(fl) || redactedMap.has(fl))) {
                const safeCombined = backingFloors.map(fl => redactedMap.get(fl) || '').filter(Boolean).join('\n');
                if (!safeCombined || !isCorroboratedBySafeProse(rawText, safeCombined, knownPeople)) continue;
            }
        }

        const perm = isAllowedForPerspective({ text: rawText }, activeViewer, { knownPeople, povAliases: activeAliases });
        if (!perm.allowed) continue;
        let finalText = (perm.redacted && perm.redactedText) ? perm.redactedText : rawText;
        let finalTitle = rawTitle;
        let mutated = Boolean(perm.redacted && perm.redactedText);
        if (rawTitle) {
            const titleForbidden = containsAnyToken(rawTitle, forbiddenTokens)
                || citesForbiddenFloor(rawTitle, forbiddenSet)
                || citesUncorroboratedRedactedFloor(rawTitle, redactedMap, knownPeople)
                || !isAllowedForPerspective({ text: rawTitle }, activeViewer, { knownPeople, povAliases: activeAliases }).allowed;
            if (titleForbidden) {
                const fl = backingFloors.length ? backingFloors[0] : (item.floor ?? item.messageId ?? null);
                finalTitle = Number.isInteger(Number(fl)) ? `此前记录 #${fl}` : '此前记录';
                mutated = true;
            } else {
                const titlePerm = isAllowedForPerspective({ text: rawTitle }, activeViewer, { knownPeople, povAliases: activeAliases });
                if (titlePerm.redacted && titlePerm.redactedText) {
                    finalTitle = titlePerm.redactedText;
                    mutated = true;
                }
            }
        }

        // Cross-check local summary against backing live floor prose, forbiddenFloors & redactedMap
        if (liveChat && typeof item === 'object' && !item.carriedOver && !item.externalImport && backingFloors.length > 0 && backingFloors.length <= 80) {
            const secretFloorTexts = [];
            let hasAnyRestrictedBacking = false;
            for (const fl of backingFloors) {
                if (forbiddenSet.has(fl) || redactedMap.has(fl)) hasAnyRestrictedBacking = true;
                const mes = String(liveChat[fl]?.mes || '');
                if (mes && (forbiddenSet.has(fl) || redactedMap.has(fl) || SECRET_CUE_RE.test(mes) || FAST_EPISTEMIC_FLOOR_CUE_RE.test(mes))) {
                    secretFloorTexts.push(mes);
                }
            }
            const liveProse = secretFloorTexts.join('\n');
            if (liveProse || hasAnyRestrictedBacking) {
                const checkLineOk = seg => {
                    if (citesForbiddenFloor(seg, forbiddenSet)
                        || citesUncorroboratedRedactedFloor(seg, redactedMap, knownPeople)
                        || containsAnyToken(seg, forbiddenTokens)) {
                        return false;
                    }
                    if (liveProse && !checkSegmentAgainstLiveProseForPov(seg, liveProse, activeViewer, { knownPeople, povAliases: activeAliases }).allowed) {
                        return false;
                    }
                    return true;
                };
                const shell = unwrapSummaryShell(finalText);
                const innerBody = shell.body;
                const lines = innerBody.split(/\r?\n/);
                if (lines.filter(l => BULLET_ITEM_LINE_RE.test(l)).length >= 2) {
                    const keptLines = [];
                    let removedAny = false;
                    let keptSubstantive = false;
                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (!trimmed || !BULLET_ITEM_LINE_RE.test(line)) {
                            keptLines.push(line);
                            continue;
                        }
                        if (checkLineOk(trimmed)) {
                            keptLines.push(line);
                            keptSubstantive = true;
                        } else {
                            removedAny = true;
                        }
                    }
                    if (removedAny) {
                        if (!keptSubstantive) continue;
                        const rebuilt = keptLines.join('\n').trim();
                        finalText = (shell.prefix || shell.suffix) ? `${shell.prefix}${rebuilt}${shell.suffix}` : rebuilt;
                        mutated = true;
                    }
                } else {
                    const bodySents = splitSentences(innerBody);
                    if (bodySents.length >= 2) {
                        const keptSents = [];
                        let removedAny = false;
                        for (const sent of bodySents) {
                            if (checkLineOk(sent)) {
                                keptSents.push(sent);
                            } else {
                                removedAny = true;
                            }
                        }
                        if (removedAny) {
                            if (!keptSents.length) continue;
                            const rebuilt = keptSents.join('').trim();
                            finalText = (shell.prefix || shell.suffix) ? `${shell.prefix}${rebuilt}${shell.suffix}` : rebuilt;
                            mutated = true;
                        }
                    } else if (!checkLineOk(innerBody)) {
                        continue;
                    }
                }
            }
        } else if (typeof item === 'string' && (citesForbiddenFloor(finalText, forbiddenSet) || containsAnyToken(finalText, forbiddenTokens))) {
            continue;
        }

        if (mutated) {
            if (typeof item === 'string') out.push(finalText);
            else out.push({ ...item, ...(item.title !== undefined ? { title: finalTitle } : {}), ...(item.content !== undefined ? { content: finalText } : {}), ...(item.text !== undefined ? { text: finalText } : {}) });
        } else {
            out.push(item);
        }
    }
    return out;
}

/**
 * Non-mutating perspective filter for `scopedFacts` when restricted POV is active
 * (`character`, `group_intersection`, `public_only`).
 * Never alters persisted cards; enforces `characterId` homonym isolation, `forbiddenFloors`
 * anti-paraphrase protection, per-field timeline rollback, and granular epistemic facet projection.
 */
export function filterFactsForPerspective(scopedFacts, perspective = null, {
    disclosureByTopic = null,
    forbiddenFloors = null,
    forbiddenAudit = null,
    epistemicState = null,
    chat = null,
    scope = null,
} = {}) {
    if (!scopedFacts || !isRestrictedPerspective(perspective)) {
        return scopedFacts;
    }
    const viewers = expandPerspectiveViewers(perspective, { scopedFacts });
    if (!viewers || !viewers.length) return scopedFacts;
    if (viewers.length > 1) {
        const groupEpistemicState = epistemicState && typeof epistemicState.projectCardField === 'function'
            ? { ...epistemicState, projectCardField: (card, key) => epistemicState.projectCardField(card, key, viewers) }
            : epistemicState;
        const knownForScan = resolvePerspectivePeople(scopedFacts, perspective).knownPeople;
        const floorScanCache = Array.isArray(chat) && chat.length
            ? scanEpistemicCandidateFloors(chat, { knownPeople: knownForScan, scope })
            : null;
        let cur = scopedFacts;
        for (const v of viewers) {
            const vAudit = floorScanCache
                ? computeForbiddenFloorsForPerspective(chat, v, { knownPeople: knownForScan, povAliases: v.povAliases, scope, floorScanCache })
                : null;
            cur = filterFactsForPerspective(cur, v, {
                disclosureByTopic,
                forbiddenFloors: null,
                forbiddenAudit: vAudit,
                epistemicState: groupEpistemicState,
                chat,
                scope,
            });
        }
        return cur;
    }
    const activeViewer = viewers[0];
    const povName = String(activeViewer.character || '').trim();
    const povNorm = normalizeName(povName);
    if (!povNorm) return scopedFacts;
    const povCardId = String(activeViewer.matchedCardId || activeViewer.characterId || '').trim();
    const cards = Array.isArray(scopedFacts.cards) ? scopedFacts.cards : [];
    const povPeopleResolved = resolvePerspectivePeople(scopedFacts, activeViewer);
    const knownPeople = povPeopleResolved.knownPeople.length
        ? povPeopleResolved.knownPeople
        : cards.filter(c => c?.kind === 'person' && c.name).map(c => c.name);
    const povAliases = Array.isArray(activeViewer.povAliases) && activeViewer.povAliases.length
        ? activeViewer.povAliases
        : (() => {
            const povCard = povCardId
                ? cards.find(c => c?.kind === 'person' && String(c.id || '') === povCardId)
                : cards.find(c => c?.kind === 'person' && [c.name, ...(c.aliases || [])].some(n => normalizeName(n) === povNorm));
            return povCard ? [povCard.name, ...(povCard.aliases || [])] : [];
        })();
    const aliasSet = new Set(povAliases.map(normalizeName).filter(Boolean));

    const liveChat = Array.isArray(chat) ? chat : null;
    const forbiddenSet = forbiddenFloors instanceof Set ? new Set(forbiddenFloors) : new Set();
    const redactedMap = new Map();
    if (forbiddenAudit && (forbiddenAudit.forbiddenFloors instanceof Set || forbiddenAudit.redactedFloors instanceof Map)) {
        if (forbiddenAudit.forbiddenFloors instanceof Set) {
            for (const fl of forbiddenAudit.forbiddenFloors) forbiddenSet.add(fl);
        }
        if (forbiddenAudit.redactedFloors instanceof Map) {
            for (const [fl, safeTxt] of forbiddenAudit.redactedFloors.entries()) redactedMap.set(fl, safeTxt);
        }
    } else if (liveChat) {
        const computed = computeForbiddenFloorsForPerspective(liveChat, activeViewer, {
            knownPeople,
            povAliases,
            scope,
        });
        for (const fl of computed.forbiddenFloors) forbiddenSet.add(fl);
        for (const [fl, safeTxt] of computed.redactedFloors.entries()) redactedMap.set(fl, safeTxt);
    }
    const forbiddenTokens = liveChat && (forbiddenSet.size || redactedMap.size)
        ? extractForbiddenSyntheticTokens(liveChat, forbiddenSet, redactedMap)
        : new Set();

    const checkText = (str, entityKey = '') => {
        if (containsAnyToken(str, forbiddenTokens)
            || citesForbiddenFloor(str, forbiddenSet)
            || citesUncorroboratedRedactedFloor(str, redactedMap, knownPeople)) {
            return { allowed: false, reason: 'forbidden_floor_or_token' };
        }
        return isAllowedForPerspective(
            { text: str, entityKey },
            activeViewer,
            { disclosureByTopic, knownPeople, povAliases },
        );
    };

    const hasAffirmativeDisclosureToPov = (val, targetName) => {
        if (!val || !targetName || targetName === PUBLIC_OUTSIDER_SENTINEL) return false;
        const escName = targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?:告诉了?|告知了?|通知了?|向|对|给|与)${escName}(?:共同|一起|也知道|真相|实情)?|${escName}(?:也知道|已知晓|已知情|亲眼看见)`, 'g');
        for (const m of val.matchAll(re)) {
            const before = val.slice(Math.max(0, (m.index || 0) - 10), m.index || 0);
            if (/(?:没有|并未|并没|未曾|未|没|绝不|不要|别|从未|尚未|还没|来不及|隐瞒|瞒着|不让|不能让|不可让|切勿)/.test(before)) continue;
            return true;
        }
        return false;
    };

    const rollbackFieldValueFromTimeline = (card, key) => {
        const tl = Array.isArray(card?.timeline) ? card.timeline : [];
        const fieldEntries = tl
            .filter(item => item && item.field === key && Number.isInteger(Number(item.floor)))
            .sort((a, b) => Number(a.floor) - Number(b.floor));
        let bestAllowed = '';
        for (const entry of fieldEntries) {
            const fl = Number(entry.floor);
            if (!forbiddenSet.has(fl)) {
                const candidate = String(entry.to ?? entry.value ?? '').trim();
                if (candidate && checkText(candidate, normalizeName(card.name)).allowed) {
                    bestAllowed = candidate;
                }
            } else if (!bestAllowed) {
                const prior = String(entry.from ?? '').trim();
                if (prior && checkText(prior, normalizeName(card.name)).allowed) {
                    bestAllowed = prior;
                }
            }
        }
        return bestAllowed;
    };

    const droppedSecretNames = new Set();
    const filteredCards = [];
    for (const card of cards) {
        if (!card) continue;
        const entityKey = normalizeName(card.name);
        const isSelfCard = card.kind === 'person' && povName !== PUBLIC_OUTSIDER_SENTINEL && (
            povCardId
                ? String(card.id || '') === povCardId
                : [card.name, ...(card.aliases || [])].some(n => normalizeName(n) === povNorm)
        );

        // Card-birth floor guard (B-05): if a non-self card's recorded floors ALL fall inside
        // `forbiddenSet` (or `redactedMap` without corroboration by the safe surviving redacted text),
        // drop the entire card and remember its name so reflection cannot cite it!
        const cardFloors = Array.isArray(card.floors)
            ? card.floors.map(Number).filter(Number.isInteger)
            : [];
        if (!isSelfCard && !card.carriedOver && !card.externalImport && cardFloors.length > 0 && (forbiddenSet.size > 0 || redactedMap.size > 0)) {
            if (cardFloors.every(fl => forbiddenSet.has(fl))) {
                if (card.name && String(card.name).trim().length >= 2) droppedSecretNames.add(String(card.name).trim());
                continue;
            }
            if (cardFloors.every(fl => forbiddenSet.has(fl) || redactedMap.has(fl))) {
                const safeCombined = cardFloors.map(fl => redactedMap.get(fl) || '').filter(Boolean).join('\n');
                const cardProbe = [card.name, ...Object.values(card.fields || {})].filter(Boolean).join(' ');
                const personStillMentioned = card.kind === 'person'
                    && Boolean(safeCombined && [card.name, ...(card.aliases || [])].some(n => n && safeCombined.includes(n)));
                if (!safeCombined || (!personStillMentioned && !isCorroboratedBySafeProse(cardProbe, safeCombined, knownPeople))) {
                    if (card.name && String(card.name).trim().length >= 2) droppedSecretNames.add(String(card.name).trim());
                    continue;
                }
            }
        }

        // Mixed-floor guard (B-05): when a non-self card spans BOTH safe/public floors and
        // forbidden/redacted floors, collect safe prose strictly from its non-forbidden floors
        // so uncorroborated synonym-paraphrase clauses and secret title suffixes NEVER leak!
        const hasMixedForbiddenFloors = Boolean(
            !isSelfCard
            && !card.carriedOver
            && !card.externalImport
            && liveChat
            && cardFloors.length > 0
            && cardFloors.some(fl => forbiddenSet.has(fl) || redactedMap.has(fl)),
        );
        const safeCardCorpus = hasMixedForbiddenFloors
            ? cardFloors
                .map(fl => {
                    if (forbiddenSet.has(fl)) return '';
                    if (redactedMap.has(fl)) return String(redactedMap.get(fl) || '');
                    return String(liveChat[fl]?.mes || '').replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, '');
                })
                .filter(Boolean)
                .join('\n')
            : '';
        const normSafeCardCorpus = safeCardCorpus ? normalizeChineseWeekdays(safeCardCorpus) : '';

        const rawCardParts = [
            ...(Array.isArray(card.participants) ? card.participants : typeof card.participants === 'string' ? [card.participants] : []),
            card.fields?.['参与者'],
        ].filter(Boolean).join('、');
        const cardParticipants = rawCardParts.split(/[、,，/／\s;；|｜]+/).map(normalizeName).filter(Boolean);
        const isCardParticipant = Boolean(
            card.kind !== 'person'
            && povName !== PUBLIC_OUTSIDER_SENTINEL
            && cardParticipants.length > 0
            && cardParticipants.some(pn => pn === povNorm || aliasSet.has(pn)),
        );

        // Side-channel title/name guard: if a thread/note/item card's own `name` or `aliases` explicitly
        // encodes a secret hidden from POV, drop the entire card!
        if (!isSelfCard) {
            const nameProbe = [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])].filter(Boolean).join(' ');
            if (nameProbe) {
                if (containsAnyToken(nameProbe, forbiddenTokens) || citesForbiddenFloor(nameProbe, forbiddenSet)) {
                    if (card.name) droppedSecretNames.add(String(card.name).trim());
                    continue;
                }
                if (isCardParticipant) {
                    const nameAud = extractEpistemicAudience(nameProbe, knownPeople);
                    if (exactNameMatch(nameAud.hiddenFrom, povNorm, aliasSet)) {
                        if (card.name) droppedSecretNames.add(String(card.name).trim());
                        continue;
                    }
                } else if (!checkText(nameProbe, entityKey).allowed) {
                    if (card.name) droppedSecretNames.add(String(card.name).trim());
                    continue;
                }
            }
        }

        const isFloorlessLegacyCard = Boolean(
            !(Array.isArray(card.floors) && card.floors.length)
            && !Object.keys(card.asOf || {}).length
            && !(Array.isArray(card.timeline) && card.timeline.length),
        );
        let mutated = false;
        const RESERVED_POV_TOP_KEYS = new Set([
            'id', 'kind', 'name', 'aliases', 'triggers', 'triggersBy', 'relations', 'fields',
            'status', 'statusBy', 'pinned', 'userFields', 'updatedAt', 'updatedBy', 'sourceStage',
            'timeline', 'floors', 'sourceFloors', 'evidenceFloors', 'sourceMessageIds', 'sources',
            'causalFloors', 'causes', 'confidence', 'fieldConfidence', 'fieldEvidence', 'evidence',
            'milestones', 'milestoneArchive', 'carriedOver', 'externalImport', 'asOf', 'owner', 'sourceChatId',
        ]);
        const nextTopPatch = {};
        const filterOneFieldVal = (key, rawVal) => {
            const val = String(rawVal ?? '').trim();
            if (!val) return { changed: false, value: rawVal };

            // Granular epistemic projection override (B-01 / B-02):
            // If `epistemicState` holds a verified per-facet projection for `(card, key, activeViewer)`
            // (e.g. old appointment before restricted reschedule, or partial conveyance of changed / location / time),
            // apply it BEFORE `isCardParticipant` could accidentally pass through a forbidden future field!
            if (!isSelfCard && epistemicState && typeof epistemicState.projectCardField === 'function') {
                const proj = epistemicState.projectCardField(card, key, activeViewer);
                if (proj && proj.override === true) {
                    return { changed: proj.value !== rawVal, value: proj.value };
                }
            }

            // Per-field provenance floor guard (B-01 / B-05):
            // Even when `isCardParticipant === true`, if this specific field was last updated on a floor
            // hidden from `pov` (or redacted without corroboration), roll back via timeline or clear!
            const evFl = Number(card.fieldEvidence?.[key]?.floor);
            const asOfFl = Number(card.asOf?.[key]);
            const fieldFloor = Number.isInteger(evFl) ? evFl : (Number.isInteger(asOfFl) ? asOfFl : null);
            const hasExplicitSafeFieldFloor = Boolean(
                fieldFloor !== null
                && !forbiddenSet.has(fieldFloor)
                && !redactedMap.has(fieldFloor),
            );
            if (!isSelfCard && (forbiddenSet.size > 0 || redactedMap.size > 0)) {
                if (fieldFloor !== null && (
                    forbiddenSet.has(fieldFloor)
                    || (redactedMap.has(fieldFloor) && !isCorroboratedBySafeProse(val, redactedMap.get(fieldFloor), knownPeople))
                )) {
                    const rolledBack = rollbackFieldValueFromTimeline(card, key);
                    return { changed: true, value: rolledBack };
                }
            }

            if (containsAnyToken(val, forbiddenTokens) || citesForbiddenFloor(val, forbiddenSet)) {
                const rolledBack = rollbackFieldValueFromTimeline(card, key);
                return { changed: true, value: rolledBack };
            }

            // Mixed-floor clause corroboration guard (B-05):
            // When a card mixes public + forbidden floors and a substantive field lacks explicit safe
            // field-level `asOf`/`fieldEvidence`, strip any clause not corroborated by `safeCardCorpus`
            // so pure-Chinese synonym paraphrases from forbidden floors NEVER pass through!
            if (hasMixedForbiddenFloors
                && !hasExplicitSafeFieldFloor
                && !MIXED_CARD_STATIC_META_KEYS.has(key)
                && !(card.kind === 'person' && MIXED_PERSON_PROFILE_KEYS.has(key))) {
                const filteredClauses = filterMixedCardClausesBySafeCorpus(val, safeCardCorpus, normSafeCardCorpus, knownPeople);
                if (filteredClauses !== val) {
                    if (!filteredClauses) {
                        const rolledBack = rollbackFieldValueFromTimeline(card, key);
                        return { changed: true, value: rolledBack };
                    }
                    return { changed: true, value: filteredClauses };
                }
            }

            if (!isSelfCard && /^(?:认知|秘密|机密|暗语|密码|情报|目标|内容|备注|说明|暗线|cognition|secret|goal)$/i.test(key)) {
                const cogAud = extractEpistemicAudience(val, knownPeople);
                const isExplicitSecretField = /^(?:认知|秘密|机密|暗语|密码|情报|暗线|cognition|secret)$/i.test(key);
                const hasNegatedDisclosureToPov = Boolean(
                    povName && povName !== PUBLIC_OUTSIDER_SENTINEL && new RegExp(`(?:还没|尚未|未曾|没有|并未|并没|绝不|不让|来不及|没来得及).{0,6}(?:告诉|告知|通知|让).{0,4}${povName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(val),
                );
                const povExplicitlyInformed = Boolean(
                    !hasNegatedDisclosureToPov
                    && !exactNameMatch(cogAud.hiddenFrom, povNorm, aliasSet)
                    && (isCardParticipant
                        || exactNameMatch(cogAud.disclosedTo, povNorm, aliasSet)
                        || exactNameMatch(cogAud.knownBy, povNorm, aliasSet)
                        || hasAffirmativeDisclosureToPov(val, povName)),
                );
                if (hasNegatedDisclosureToPov || (!povExplicitlyInformed && (
                    (isExplicitSecretField && (isFloorlessLegacyCard || /秘密|隐瞒|瞒着|不知|偷偷|暗中|私藏|暗藏|只有|知道|发现|藏在|刻有|刻着|密码|暗号/.test(val)))
                    || (!isExplicitSecretField && /秘密|隐瞒|瞒着|偷偷|暗中|私下|背地里|绝不提前|绝不让|不让.{1,8}(?:知道|知晓)/.test(val))
                ))) {
                    return { changed: true, value: '' };
                }
            }
            if (isCardParticipant) {
                const valAud = extractEpistemicAudience(val, knownPeople);
                if (exactNameMatch(valAud.hiddenFrom, povNorm, aliasSet)) return { changed: true, value: '' };
                return { changed: false, value: rawVal };
            }
            const perm = checkText(val, entityKey);
            if (!perm.allowed) return { changed: true, value: '' };
            if (perm.redacted && perm.redactedText) return { changed: true, value: perm.redactedText };
            return { changed: false, value: rawVal };
        };

        const nextFields = { ...(card.fields || {}) };
        const fieldKeys = new Set([...(factFields[card.kind] || []), ...Object.keys(nextFields)]);
        for (const key of fieldKeys) {
            const rawV = nextFields[key] ?? effectiveFieldValue(card, key) ?? '';
            const res = filterOneFieldVal(key, rawV);
            if (res.changed) {
                nextFields[key] = res.value;
                mutated = true;
            }
        }
        for (const topKey of Object.keys(card)) {
            if (RESERVED_POV_TOP_KEYS.has(topKey) || typeof card[topKey] !== 'string') continue;
            const res = filterOneFieldVal(topKey, card[topKey]);
            if (res.changed) {
                nextTopPatch[topKey] = res.value;
                mutated = true;
            }
        }

        // Preserve `card.userFields` array intact (in ST-iPhonie facts model, `userFields` is an array of locked field names!).
        let nextUserFields = card.userFields;
        if (card.userFields && typeof card.userFields === 'object' && !Array.isArray(card.userFields)) {
            const ufCopy = { ...card.userFields };
            let ufChanged = false;
            for (const [k, rawV] of Object.entries(ufCopy)) {
                const v = String(rawV || '').trim();
                if (!v) continue;
                const perm = checkText(v, entityKey);
                if (!perm.allowed) {
                    ufCopy[k] = '';
                    ufChanged = true;
                } else if (perm.redacted && perm.redactedText) {
                    ufCopy[k] = perm.redactedText;
                    ufChanged = true;
                }
            }
            if (ufChanged) {
                nextUserFields = ufCopy;
                mutated = true;
            }
        }

        let nextTimeline = card.timeline;
        if (Array.isArray(card.timeline) && card.timeline.length) {
            const keptTl = [];
            let tlChanged = false;
            for (const item of card.timeline) {
                if (!item || typeof item !== 'object') { tlChanged = true; continue; }
                const itemFl = Number(item.floor);
                if (Number.isInteger(itemFl) && forbiddenSet.has(itemFl)) { tlChanged = true; continue; }
                const probeStr = [item.from, item.to, item.value, item.summary, item.note, item.text].filter(Boolean).join(' ');
                if (!probeStr) { keptTl.push(item); continue; }
                if (hasMixedForbiddenFloors && (!Number.isInteger(itemFl) || redactedMap.has(itemFl))
                    && !isClauseCorroboratedBySafeCorpus(probeStr, safeCardCorpus, normSafeCardCorpus, knownPeople, 0.30)) {
                    tlChanged = true;
                    continue;
                }
                const perm = checkText(probeStr, entityKey);
                if (!perm.allowed) { tlChanged = true; continue; }
                if (perm.redacted) {
                    const copy = { ...item };
                    for (const tk of ['from', 'to', 'value', 'summary', 'note', 'text']) {
                        if (typeof copy[tk] === 'string' && copy[tk].trim()) {
                            const fp = checkText(copy[tk], entityKey);
                            if (!fp.allowed) copy[tk] = '';
                            else if (fp.redacted && fp.redactedText) copy[tk] = fp.redactedText;
                        }
                    }
                    keptTl.push(copy);
                    tlChanged = true;
                } else {
                    keptTl.push(item);
                }
            }
            if (tlChanged) {
                nextTimeline = keptTl;
                mutated = true;
            }
        }

        let nextMilestones = card.milestones;
        if (Array.isArray(card.milestones) && card.milestones.length) {
            const keptMs = card.milestones.filter(ms => {
                if (!ms || typeof ms !== 'object') return false;
                const msFl = Number(ms.floor ?? ms.sourceFloor);
                if (Number.isInteger(msFl) && forbiddenSet.has(msFl)) return false;
                const probeStr = [ms.text, ms.userText, ms.summary, ms.from, ms.to, ms.excerpt].filter(Boolean).join(' ');
                if (probeStr && hasMixedForbiddenFloors && (!Number.isInteger(msFl) || redactedMap.has(msFl))
                    && !isClauseCorroboratedBySafeCorpus(probeStr, safeCardCorpus, normSafeCardCorpus, knownPeople, 0.30)) {
                    return false;
                }
                return !probeStr || checkText(probeStr, entityKey).allowed;
            });
            if (keptMs.length !== card.milestones.length) {
                nextMilestones = keptMs;
                mutated = true;
            }
        }

        let nextMilestoneArchive = card.milestoneArchive;
        if (Array.isArray(card.milestoneArchive) && card.milestoneArchive.length) {
            const keptArch = card.milestoneArchive.filter(ms => {
                if (!ms || typeof ms !== 'object') return false;
                const msFl = Number(ms.floor ?? ms.sourceFloor);
                if (Number.isInteger(msFl) && forbiddenSet.has(msFl)) return false;
                const probeStr = [ms.text, ms.userText, ms.summary, ms.from, ms.to, ms.excerpt].filter(Boolean).join(' ');
                if (probeStr && hasMixedForbiddenFloors && (!Number.isInteger(msFl) || redactedMap.has(msFl))
                    && !isClauseCorroboratedBySafeCorpus(probeStr, safeCardCorpus, normSafeCardCorpus, knownPeople, 0.30)) {
                    return false;
                }
                return !probeStr || checkText(probeStr, entityKey).allowed;
            });
            if (keptArch.length !== card.milestoneArchive.length) {
                nextMilestoneArchive = keptArch;
                mutated = true;
            }
        }

        let nextTriggers = card.triggers;
        if (!isSelfCard && Array.isArray(card.triggers) && card.triggers.length) {
            const keptTrig = card.triggers.filter(tr => {
                if (!tr) return true;
                const trStr = String(tr);
                if (!checkText(trStr, entityKey).allowed) return false;
                if (hasMixedForbiddenFloors && card.kind !== 'person'
                    && !isClauseCorroboratedBySafeCorpus(trStr, safeCardCorpus, normSafeCardCorpus, knownPeople, 0.40)) {
                    return false;
                }
                return true;
            });
            if (keptTrig.length !== card.triggers.length) {
                nextTriggers = keptTrig;
                mutated = true;
            }
        }

        let nextAliases = card.aliases;
        if (hasMixedForbiddenFloors && !isSelfCard && Array.isArray(card.aliases) && card.aliases.length) {
            const keptAliases = card.aliases.filter(al => {
                const s = String(al || '').trim();
                if (!s) return false;
                if (!checkText(s, entityKey).allowed) return false;
                if (card.kind !== 'person' && !isClauseCorroboratedBySafeCorpus(s, safeCardCorpus, normSafeCardCorpus, knownPeople, 0.45)) {
                    if (s.length >= 2) droppedSecretNames.add(s);
                    return false;
                }
                return true;
            });
            if (keptAliases.length !== card.aliases.length) {
                nextAliases = keptAliases;
                mutated = true;
            }
        }

        let nextRelations = card.relations;
        if (Array.isArray(card.relations) && card.relations.length) {
            const keptRel = card.relations.filter(rel => {
                if (!rel || typeof rel !== 'object') return false;
                const relFl = Number(rel.floor ?? rel.asOf);
                if (Number.isInteger(relFl) && forbiddenSet.has(relFl)) return false;
                const probeStr = [rel.rel, rel.target, rel.note, rel.label, rel.state].filter(Boolean).join(' ');
                if (!probeStr) return true;
                if (!isSelfCard && /秘密|密账|密信|密令|暗码|暗号|偷藏|私藏|暗藏|隐瞒|瞒着|偷偷|暗中|背地里/.test(probeStr)
                    && !hasAffirmativeDisclosureToPov(probeStr, povName)) {
                    return false;
                }
                return checkText(probeStr, entityKey).allowed;
            });
            if (keptRel.length !== card.relations.length) {
                nextRelations = keptRel;
                mutated = true;
            }
        }

        const hasRemainingSubstantiveFields = Object.entries(nextFields)
            .some(([k, v]) => !MIXED_CARD_STATIC_META_KEYS.has(k) && String(v || '').trim().length > 0)
            || (!Array.isArray(nextUserFields) && Object.values(nextUserFields || {}).some(v => String(v || '').trim().length > 0));

        // Thread/note cards (and mixed-floor non-person cards) whose entire substantive fields were redacted are dropped cleanly
        if (((card.kind === 'note' || card.kind === 'thread') || (hasMixedForbiddenFloors && card.kind !== 'person')) && mutated) {
            if (!hasRemainingSubstantiveFields) {
                if (card.name) droppedSecretNames.add(String(card.name).trim());
                continue;
            }
        }

        // Mixed-floor title sanitization (B-05): never leak an uncorroborated secret title segment
        // (e.g. `老集市与井下房产文书` -> `老集市`, dropping `井下房产文书` and recording it in `droppedSecretNames`).
        let nextName = card.name;
        if (hasMixedForbiddenFloors && !isSelfCard && card.kind !== 'person' && card.name) {
            const titleCheck = sanitizeMixedCardTitle(card.name, safeCardCorpus, normSafeCardCorpus, knownPeople);
            if (titleCheck.droppedSegments.length) {
                for (const ds of titleCheck.droppedSegments) {
                    if (ds && ds.length >= 2) droppedSecretNames.add(ds);
                }
                if (titleCheck.safe && titleCheck.title) {
                    nextName = titleCheck.title;
                    mutated = true;
                } else if (hasRemainingSubstantiveFields) {
                    const firstSafeVal = Object.entries(nextFields)
                        .filter(([k, v]) => !MIXED_CARD_STATIC_META_KEYS.has(k) && String(v || '').trim())
                        .map(([, v]) => String(v).trim().split(/[；;。\n]/)[0].trim())
                        .find(Boolean) || '';
                    if (firstSafeVal && isClauseCorroboratedBySafeCorpus(firstSafeVal, safeCardCorpus, normSafeCardCorpus, knownPeople, 0.30)) {
                        nextName = firstSafeVal.length <= 16 ? firstSafeVal : `${firstSafeVal.slice(0, 15).trim()}…`;
                        mutated = true;
                    } else {
                        continue;
                    }
                } else {
                    continue;
                }
            }
        }

        filteredCards.push(mutated
            ? {
                ...card,
                ...nextTopPatch,
                ...(nextName !== card.name ? { name: nextName } : {}),
                ...(nextAliases !== card.aliases ? { aliases: nextAliases } : {}),
                fields: nextFields,
                ...(nextUserFields !== card.userFields ? { userFields: nextUserFields } : {}),
                ...(nextTimeline !== card.timeline ? { timeline: nextTimeline } : {}),
                ...(nextMilestones !== card.milestones ? { milestones: nextMilestones } : {}),
                ...(nextMilestoneArchive !== card.milestoneArchive ? { milestoneArchive: nextMilestoneArchive } : {}),
                ...(nextTriggers !== card.triggers ? { triggers: nextTriggers } : {}),
                ...(nextRelations !== card.relations ? { relations: nextRelations } : {}),
            }
            : card);
    }

    // Filter ALL reflection narrative fields under restricted POV (checking text, `asOf` / `sourceFloors`,
    // forbidden synthetic tokens, dropped secret card names, AND backing forbidden floor prose!)
    let nextReflection = scopedFacts.reflection;
    if (scopedFacts.reflection && typeof scopedFacts.reflection === 'object') {
        const reflCopy = { ...scopedFacts.reflection };
        const reflAsOf = reflCopy.asOf;
        const reflSourceFloors = Array.isArray(reflCopy.sourceFloors) ? reflCopy.sourceFloors.map(Number).filter(Number.isInteger) : [];
        const allReflFloorsForbidden = reflSourceFloors.length > 0 && forbiddenSet.size > 0 && reflSourceFloors.every(fl => forbiddenSet.has(fl));
        const forbiddenLiveProse = (liveChat && (forbiddenSet.size || redactedMap.size))
            ? [...new Set([...forbiddenSet, ...redactedMap.keys()])].map(fl => String(liveChat[fl]?.mes || '')).filter(Boolean).join('\n')
            : '';
        for (const key of ['mainline', 'threads', 'arcs', 'tensions', 'summary', 'situation', 'mood']) {
            if (typeof reflCopy[key] !== 'string' || !reflCopy[key].trim()) continue;
            const keyFloor = (reflAsOf && typeof reflAsOf === 'object' && Number.isInteger(Number(reflAsOf[key])))
                ? Number(reflAsOf[key])
                : (Number.isInteger(Number(reflAsOf)) ? Number(reflAsOf) : null);
            if (allReflFloorsForbidden
                || (keyFloor !== null && forbiddenSet.has(keyFloor))
                || (keyFloor !== null && redactedMap.has(keyFloor) && !isCorroboratedBySafeProse(reflCopy[key], redactedMap.get(keyFloor), knownPeople))) {
                reflCopy[key] = '';
                continue;
            }
            const reflSents = splitSentences(reflCopy[key]);
            if (reflSents.length >= 2) {
                const keptReflSents = [];
                for (const sent of reflSents) {
                    if (containsAnyToken(sent, forbiddenTokens)
                        || citesForbiddenFloor(sent, forbiddenSet)
                        || citesUncorroboratedRedactedFloor(sent, redactedMap, knownPeople)) continue;
                    if ([...droppedSecretNames].some(dn => dn.length >= 2 && sent.includes(dn))) continue;
                    if (forbiddenLiveProse && !checkSegmentAgainstLiveProseForPov(sent, forbiddenLiveProse, activeViewer, { knownPeople, povAliases }).allowed) continue;
                    const p = checkText(sent);
                    if (!p.allowed) continue;
                    keptReflSents.push(p.redacted && p.redactedText ? p.redactedText : sent);
                }
                reflCopy[key] = keptReflSents.join('').trim();
            } else {
                const val = reflCopy[key];
                if (containsAnyToken(val, forbiddenTokens)
                    || citesForbiddenFloor(val, forbiddenSet)
                    || citesUncorroboratedRedactedFloor(val, redactedMap, knownPeople)
                    || [...droppedSecretNames].some(dn => dn.length >= 2 && val.includes(dn))
                    || (forbiddenLiveProse && !checkSegmentAgainstLiveProseForPov(val, forbiddenLiveProse, activeViewer, { knownPeople, povAliases }).allowed)) {
                    reflCopy[key] = '';
                    continue;
                }
                const perm = checkText(val);
                if (!perm.allowed) reflCopy[key] = '';
                else if (perm.redacted && perm.redactedText) reflCopy[key] = perm.redactedText;
            }
        }
        nextReflection = reflCopy;
    }

    // Filter open conflicts referencing forbidden secrets
    const nextConflicts = Array.isArray(scopedFacts.conflicts)
        ? scopedFacts.conflicts.filter(c => {
            const cFl = Number(c?.floor);
            if (Number.isInteger(cFl) && forbiddenSet.has(cFl)) return false;
            return checkText(`${c?.current || ''} ${c?.says || ''}`, normalizeName(c?.name || '')).allowed;
        })
        : [];

    return {
        ...scopedFacts,
        cards: filteredCards,
        reflection: nextReflection,
        conflicts: nextConflicts,
    };
}

export const PUBLIC_OUTSIDER_SENTINEL = '__ST_PUBLIC_OUTSIDER__';

/**
 * Builds canonical people, unambiguous alias lookup, homonym collision set, and bound-character set
 * from scoped story fact cards (for conservative cross-App epistemic filtering).
 */
export function resolveAudiencePeople(scopedFacts = null, { extraPeople = [] } = {}) {
    const cards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const personCards = cards.filter(c => c && c.kind === 'person' && String(c.name || '').trim());
    const nameCounts = new Map();
    const tokenOwners = new Map();

    for (let idx = 0; idx < personCards.length; idx += 1) {
        const card = personCards[idx];
        const canonical = String(card.name || '').trim();
        const canonicalNorm = normalizeName(canonical);
        if (!canonicalNorm) continue;
        nameCounts.set(canonicalNorm, (nameCounts.get(canonicalNorm) || 0) + 1);
        const ownerKey = String(card.id || `${idx}:${canonicalNorm}`);
        const tokens = [canonical, ...(Array.isArray(card.aliases) ? card.aliases : [])]
            .map(s => String(s || '').trim())
            .filter(Boolean);
        for (const tok of tokens) {
            const norm = normalizeName(tok);
            if (!norm) continue;
            if (!tokenOwners.has(norm)) tokenOwners.set(norm, new Set());
            tokenOwners.get(norm).add(ownerKey);
        }
    }

    const homonymNames = new Set();
    for (const [norm, count] of nameCounts.entries()) {
        if (count >= 2) homonymNames.add(norm);
    }
    for (const [norm, owners] of tokenOwners.entries()) {
        if (owners.size >= 2) homonymNames.add(norm);
    }

    const aliasesByName = new Map();
    const boundNames = new Set();
    const knownPeopleSet = new Set();

    for (const card of personCards) {
        const canonical = String(card.name || '').trim();
        const canonicalNorm = normalizeName(canonical);
        if (!canonicalNorm) continue;
        knownPeopleSet.add(canonical);
        boundNames.add(canonicalNorm);
        const isHomCanonical = homonymNames.has(canonicalNorm);
        const unambiguous = isHomCanonical ? [] : [canonical];
        for (const alias of (Array.isArray(card.aliases) ? card.aliases : [])) {
            const clean = String(alias || '').trim();
            const norm = normalizeName(clean);
            if (!norm) continue;
            const owners = tokenOwners.get(norm);
            if (owners && owners.size === 1) {
                unambiguous.push(clean);
                knownPeopleSet.add(clean);
                boundNames.add(norm);
            }
        }
        if (isHomCanonical) continue;
        const uniqueList = [...new Set(unambiguous)];
        for (const label of uniqueList) {
            const norm = normalizeName(label);
            if (norm) aliasesByName.set(norm, uniqueList);
        }
    }

    for (const extra of (Array.isArray(extraPeople) ? extraPeople : [])) {
        const clean = String(extra || '').trim();
        if (clean.length >= 2) knownPeopleSet.add(clean);
    }

    const byId = new Map();
    for (const card of personCards) {
        if (card.id) {
            const canonical = String(card.name || '').trim();
            const canonicalNorm = normalizeName(canonical);
            const isHomCanonical = Boolean(canonicalNorm && homonymNames.has(canonicalNorm));
            const ownerKey = String(card.id);
            const unambiguous = [canonical];
            const exclusiveAliases = isHomCanonical ? [] : [canonical];
            for (const alias of (Array.isArray(card.aliases) ? card.aliases : [])) {
                const clean = String(alias || '').trim();
                const norm = normalizeName(clean);
                if (!norm) continue;
                const owners = tokenOwners.get(norm);
                if (!owners || owners.size <= 1 || (owners.size === 1 && owners.has(ownerKey))) {
                    unambiguous.push(clean);
                    if (!homonymNames.has(norm)) exclusiveAliases.push(clean);
                }
            }
            byId.set(String(card.id), {
                character: canonical,
                characterId: String(card.id),
                povAliases: [...new Set(unambiguous)],
                exclusiveAliases: [...new Set(exclusiveAliases)],
                isHomonymCanonical: isHomCanonical,
            });
        }
    }

    return {
        knownPeople: [...knownPeopleSet],
        aliasesByName,
        homonymNames,
        boundNames,
        byId,
    };
}

/**
 * Resolves effective restricted perspective(s) for a cross-App audience specification.
 * Supports: 'omniscient' | 'public_only' | 'character' (with optional `characterId`) | 'group_intersection'.
 * Conservatively downgrades ambiguous homonyms (without `characterId`) and unbound contacts to public-only.
 */
export function resolveEffectiveAudiencePerspectives(audience = null, peopleInfo = null, { textHint = '' } = {}) {
    if (!audience || audience.mode === 'omniscient') return { mode: 'omniscient', perspectives: [] };
    const info = peopleInfo || {};
    const homonyms = info.homonymNames instanceof Set ? info.homonymNames : new Set(Array.isArray(info.homonymNames) ? info.homonymNames : []);
    const bound = info.boundNames instanceof Set ? info.boundNames : new Set(Array.isArray(info.boundNames) ? info.boundNames : []);
    const aliasesMap = info.aliasesByName instanceof Map ? info.aliasesByName : null;
    const byIdMap = info.byId instanceof Map ? info.byId : null;

    if (audience.mode === 'public_only') {
        return { mode: 'public_only', perspectives: [{ character: PUBLIC_OUTSIDER_SENTINEL, povAliases: [] }] };
    }

    const rawEntries = audience.mode === 'character'
        ? [{ character: audience.character || audience.characters?.[0] || '', characterId: audience.characterId || audience.characterIds?.[0] || '' }]
        : (Array.isArray(audience.members) && audience.members.length
            ? audience.members.map(m => ({ character: m?.character || m?.name || '', characterId: m?.characterId || m?.id || '' }))
            : (Array.isArray(audience.characters)
                ? audience.characters.map((c, idx) => ({ character: c, characterId: audience.characterIds?.[idx] || '' }))
                : (audience.character ? [{ character: audience.character, characterId: audience.characterId || '' }] : [])));
    const entries = [];
    const seenEntry = new Set();
    for (const e of rawEntries) {
        const ch = String(e?.character || '').trim();
        const cid = String(e?.characterId || '').trim();
        if (!ch && !cid) continue;
        const key = `${cid}|${normalizeName(ch)}`;
        if (seenEntry.has(key)) continue;
        seenEntry.add(key);
        entries.push({ character: ch, characterId: cid });
    }
    if (!entries.length) {
        return { mode: 'public_only', perspectives: [{ character: PUBLIC_OUTSIDER_SENTINEL, povAliases: [] }] };
    }

    const normHint = textHint ? normalizeName(textHint) : '';
    const perspectives = [];
    for (const { character: name, characterId } of entries) {
        if (characterId && byIdMap?.has(characterId)) {
            const matched = byIdMap.get(characterId);
            perspectives.push({
                character: matched.character,
                characterId: matched.characterId,
                povAliases: [...matched.povAliases],
                exclusiveAliases: Array.isArray(matched.exclusiveAliases) ? [...matched.exclusiveAliases] : [],
                isHomonymCanonical: Boolean(matched.isHomonymCanonical),
            });
            continue;
        }
        const norm = normalizeName(name);
        if (!norm || homonyms.has(norm)) {
            perspectives.push({ character: PUBLIC_OUTSIDER_SENTINEL, povAliases: [] });
            continue;
        }
        const isUnbound = bound.size > 0 && !bound.has(norm);
        if (isUnbound && (!normHint || !normHint.includes(norm))) {
            perspectives.push({ character: PUBLIC_OUTSIDER_SENTINEL, povAliases: [] });
            continue;
        }
        const aliasList = aliasesMap?.get(norm) || [];
        perspectives.push({ character: name, ...(characterId ? { characterId } : {}), povAliases: aliasList });
    }
    return {
        mode: audience.mode === 'group_intersection' && perspectives.length > 1 ? 'group_intersection' : 'character',
        perspectives,
    };
}

/**
 * Pure audience-aware text redactor for cross-App memory, recent story lines, and journal entries.
 * - 'omniscient': untouched
 * - 'public_only': removes all fourth-wall notes and all private/secret clauses
 * - 'character': enforces single-character POV (with homonym & unbound-contact safety)
 * - 'group_intersection': retains ONLY content allowed for EVERY member in the group
 */
export function filterTextForAudience(text = '', audience = null, peopleInfo = null, { speaker = '' } = {}) {
    const raw = String(text || '');
    if (!raw || !audience || audience.mode === 'omniscient') {
        return { allowed: true, text: raw, redacted: false };
    }
    const info = peopleInfo || {};
    const knownPeople = Array.isArray(info.knownPeople) ? info.knownPeople : [];
    const resolved = resolveEffectiveAudiencePerspectives(audience, info, { textHint: raw });
    if (resolved.mode === 'omniscient' || !resolved.perspectives.length) {
        return { allowed: true, text: raw, redacted: false };
    }
    let current = raw;
    let redacted = false;
    for (const pov of resolved.perspectives) {
        const res = redactTextForPerspective(current, {
            mode: 'character',
            character: pov.character,
            ...(pov.characterId ? { characterId: pov.characterId } : {}),
            ...(pov.isHomonymCanonical !== undefined ? { isHomonymCanonical: pov.isHomonymCanonical } : {}),
            ...(Array.isArray(pov.exclusiveAliases) ? { exclusiveAliases: pov.exclusiveAliases } : {}),
        }, {
            knownPeople,
            povAliases: pov.povAliases,
            speaker,
        });
        if (!res.allowed || !String(res.text || '').trim()) {
            return { allowed: false, text: '', redacted: true };
        }
        if (res.redacted) redacted = true;
        current = res.text;
    }
    return { allowed: true, text: current, redacted };
}

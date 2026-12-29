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
import {
    DELIVERED_OVERRIDE_RE,
    GENERIC_PERSON_STOP,
    INNER_THOUGHT_RE,
    UNDELIVERED_COMM_RE,
    UNSENT_COMM_NOUN_RE,
    groupAdjacentUnsentCommUnits,
    isSentenceUndeliveredComm,
    matchPeopleInSpan,
    parseUnsentCommRoles,
} from './unsent-comm.js';
import {
    EVIDENCE_RELATIONS,
    FACT_NATURES,
    TEMPORAL_TAGS,
    classifyEvidenceRelation,
    valuesIncompatible,
} from './evidence-relations.js';
import {
    MIXED_CARD_STATIC_META_KEYS,
    MIXED_PERSON_PROFILE_KEYS,
    citesForbiddenFloor,
    citesUncorroboratedRedactedFloor,
    containsAnyToken,
    extractForbiddenSyntheticTokens,
    extractSummaryBackingFloors,
    filterMixedCardClausesBySafeCorpus,
    isClauseCorroboratedBySafeCorpus,
    isCorroboratedBySafeProse,
    proseOverlapBigrams,
    sanitizeMixedCardTitle,
} from './perspective-corroboration.js';
import {
    PUBLIC_OUTSIDER_SENTINEL,
    SECRET_CUE_RE,
    BULLET_ITEM_LINE_RE,
    splitSentences,
    exactNameMatch,
    unwrapSummaryShell,
    extractEpistemicAudience,
    expandPerspectiveViewers,
    redactTextForPerspective,
    resolveEffectiveAudiencePerspectives,
    filterTextForAudience,
} from './audience-filter.js';

export {
    FACT_NATURES,
    EVIDENCE_RELATIONS,
    TEMPORAL_TAGS,
    classifyEvidenceRelation,
    UNDELIVERED_COMM_RE,
    INNER_THOUGHT_RE,
    isSentenceUndeliveredComm,
    groupAdjacentUnsentCommUnits,
    parseUnsentCommRoles,
    PUBLIC_OUTSIDER_SENTINEL,
    extractEpistemicAudience,
    expandPerspectiveViewers,
    redactTextForPerspective,
    resolveEffectiveAudiencePerspectives,
    filterTextForAudience,
};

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
const DISCLOSURE_CUE_RE = /(?:告诉(?:了)?|告知(?:了)?|向[^，,。！？!?]{1,10}(?:澄清|坦白|和盘托出|揭晓|说明|透露|交代|亮明)|当面(?:告诉|揭穿|说出|坦白)|终于(?:得知|知道了|明白了|发现)|亲眼(?:看见|发现|目睹)|当场(?:发现|撞见|听见)|揭开了真相|真相大白|\b(?:told|confessed\s+to|revealed\s+to|learned\s+the\s+truth|found\s+out|discovered)\b)/i;

function hasProspectivePlanWord(text = '') {
    PROSPECTIVE_PLAN_WORD_RE.lastIndex = 0;
    let m;
    while ((m = PROSPECTIVE_PLAN_WORD_RE.exec(text))) {
        const before = text.slice(Math.max(0, m.index - 4), m.index).trim();
        if (!PLAN_EXEC_PREFIX_RE.test(before)) return true;
    }
    return false;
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

/**
 * Phase 3C-1.3: Adaptive Explainable Memory-Need Gate.
 *
 * Classifies each turn into one of 7 continuous need tiers:
 *   - `none`: pure daily chatter / greeting / fully answered by visible recent context -> 0 extra historical recall
 *   - `recent_continuation`: natural continuation with weak/ambiguous cues -> light gated probe (0 hits if weak)
 *   - `current_state_patch`: current ownership / status / location check -> concise current state
 *   - `specific_event`: concrete event / verbatim quote / implicit action hook -> exact prose / scene
 *   - `relation_and_cause`: relationship shifts, promises, foreshadowing, cause-effect -> bridged evidence
 *   - `multi_stage_compare`: evolution / trajectory / past-vs-now comparison -> state chain + distinct stages
 *   - `deep_history`: broad retrospective / multi-question historical deep dive -> full user cap
 *
 * Strictly NEVER removes baseline `facts` / pinned rules (only gates extra historical recall),
 * and NEVER skips solely for missing `?`, short input, missing explicit person name, or action-only prose!
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests.
 */
import { normalizeLexicalText, tokenizeBm25Text } from '../vector/bm25-index.js';
import { hasShortActionLexicalHit } from '../vector/recall-gate.js';
import { QUERY_INTENTS } from '../temporal/query-intent.js';

export const MEMORY_NEED_LEVELS = Object.freeze({
    NONE: 'none',
    RECENT_CONTINUATION: 'recent_continuation',
    CURRENT_STATE_PATCH: 'current_state_patch',
    SPECIFIC_EVENT: 'specific_event',
    RELATION_AND_CAUSE: 'relation_and_cause',
    MULTI_STAGE_COMPARE: 'multi_stage_compare',
    DEEP_HISTORY: 'deep_history',
});

export const MEMORY_NEED_LABELS = Object.freeze({
    none: '无需额外历史召回',
    recent_continuation: '近期剧情延续',
    current_state_patch: '当前状态补充',
    specific_event: '特定历史事件',
    relation_and_cause: '人物关系与因果',
    multi_stage_compare: '多阶段对比',
    deep_history: '深度历史回忆',
});

const DAILY_CHATTER_RE = /^(?:(?:早安|早上好|午安|下午好|晚上好|晚安|睡吧|睡觉吧|去睡了|去睡觉|睡得还好吗|睡得好吗|吃饭吧|去吃饭|吃什么|今晚吃什么|好饿|饿了|散步吧|出去走走|去散散步|逛逛|休息一下|累了|休息吧|嗯+|哦+|噢+|好(?:的|呀|吧|嘞|啊)?|行(?:吧|啊)?|可以|没问题|知道了|明白|明白了|收到|哈哈+|嘿嘿+|呵呵+|谢谢|多谢|辛苦了|辛苦你了|再见|拜拜|继续|往下写|接着写|天色不早了|今天天气真好|今天天气不错|喝杯茶|喝杯水|倒杯茶|坐下来休息|洗洗睡吧|慢慢吃|慢慢走|慢走|路上小心|注意安全|明天见)[，,、。！!？?~～\s「」『』“”"']*)+$|^(?:\s*["'「」『』“”]?\s*(?:good\s+(?:morning|afternoon|evening|night)|see\s+you\s+tomorrow|sweet\s+dreams|sleep\s+well|ready\s+for\s+(?:breakfast|lunch|dinner)|the\s+soup\s+tastes\s+great(?:\s+today)?|what\s+a\s+peaceful\s+evening|let'?s\s+(?:rest|eat|grab\s+(?:coffee|lunch|dinner|breakfast)))\b[^?!]{0,40}[.!?~"'」』”\s]*)+$|^(?:[「『“"]?\s*(?:おはよう|おやすみ|また明日ね?|よく眠れた|朝ごはん|いい天気だね?|少し休もう|静かな夜だね?|今日のスープ美味しいね?)[^？！?]{0,36}[。！!？?」』”\s]*)+$/i;
const NEUTRAL_AMBIENT_MICRO_ACTION_RE = /^(?:[我她他])?(?:只是|轻轻|微微|默默|静静|缓缓|顺手|随手|漫不经心地)?(?:点了点头|点点头|摇了摇头|摇摇头|笑了笑|轻笑一声|叹了口气|眨了眨眼|眨眨眼|抿了口茶|放下茶杯|喝了口水|端起杯子|转过头|移开视线|坐了下来|站起身|整理了一下衣袖|嗯了一声|应了一声)[。…！!~～\s]*$/;
const DAILY_ROUTINE_TOPICS_RE = /(?:睡觉|睡吧|睡得|睡醒|晚安|早安|早上好|下午好|晚上好|起床|刷牙|洗脸|洗澡|吃饭|晚饭|午饭|早饭|夜宵|喝茶|喝水|喝粥|喝咖啡|奶茶|热茶|热汤面|阳春面|鲜肉包|包子|豆浆|混沌|馄饨|莲子羹|排骨|时蔬|橘子|点心|散步|遛弯|逛街|消消食|晒太阳|天气|起风|刮风|下雨了|雨停了|天冷|天热|保暖|添衣|加件衣|关窗|开窗|窗户关上|喝口热水|暖暖身|茶挺香|茶真香|真舒服|风景不错|挺安静|真好吃|好香|鲜|歇会儿|歇着|休息|发呆|打哈欠|伸懒腰|盖好被子|关灯|吹灯|洗漱|辛苦|开心|笑死|桂花|海棠花|被子|衣领|果盘|闲书|游记|菌菇汤|清蒸鱼|拌面|\b(?:good\s+morning|good\s+night|sleep\s+well|breakfast|lunch|dinner|coffee|pastries|tea|soup|walk|stroll|nap|relax|rest|peaceful\s+evening|sunny\s+afternoon|quiet\s+afternoon|lovely|super\s+nice|rain\s+finally\s+stopped|see\s+you\s+tomorrow)\b|おはよう|おやすみ|朝ごはん|お昼|夕飯|ご飯|お茶|スープ|焼きパン|いい天気|休もう|静かな夜|食べに行こう|商店街|よく眠れた)/i;
const HISTORICAL_POINTER_RE = /(?:当初|当年|那天|那晚|那夜|那次|当晚|当日|当天|那[七几三五十两一]分钟|以前|上次|上回|从前|过去|曾经|早先|之前|还记得|记不记得|记得|想起|提起|说起|约定|约好了|说好了|答应|承诺|发誓|立誓|秘密|真相|谎言|不在场|证据|拆穿|戳穿|失踪|案件|婚礼|典礼|来历|下落|线索|原因|起因|后果|原话|复述|流转|变化|转折|一步步|最初|原先|原来|一开始|从头到尾|后来|发生过(?:哪些|什么)?|哪些(?:关键)?(?:事件|大事)|完整回顾|回顾一下|总结一下|这半年来?|这几个月|这段时间以来|一路以来|为什么又|怎么又|又这样|还是原来|还是老样子|又来了|这次也是吗|又是这里|和那天一样|你忘了吗|\b(?:back\s+then|originally|remember|remind\s+me|promised|exact\s+words|what\s+happened|who\s+said|where\s+did|why\s+did|what\s+code|what\s+did)\b|覚えて|約束|以前|あの時|その後|またここ|どこに隠した|何だった|何が書いて|何番|何時|何階)/i;
const GENERIC_TRANSITION_RARE_STOP_RE = /^(?:次日|第二天|隔天|隔日|翌日|清晨|清早|早晨|上午|正午|中午|午后|下午|傍晚|晚上|深夜|几天|数日|一周|半个|一个|月后|日常|照常|例行|常规|处理|文件|报表|季度|邮件|工作|上班|公司|办公|办公室|工位|值班|考勤|早会|例会)$/;
const IMPLICIT_ACTION_HOOK_RE = /(?:空掉|空荡|早已|旧伤|隐隐作痛|停下脚步|斑驳|摩挲|攥紧|垂眸|凝视|下意识望向|久久没有推开|\b(?:empty\s+space|touched\s+the\s+empty|old\s+scar)\b)/i;
const RELATION_CAUSE_RE = /(?:关系|态度|信任|决裂|和好|背叛|误会|隐瞒|知道吗|知情|为什么|为何|起因|原因|后果|答应|约定|承诺|发誓|伏笔|暗线|真相|借给|转交|交给|归还)/;
const MULTI_STAGE_RE = /(?:从头到尾|一步步|流转|完整过程|怎么变化|如何变化|对比|相比|当初.*现在|以前.*现在|最早.*最后|原先.*如今|经历过哪些|几次转手|几个阶段)/;
const DEEP_HISTORY_RE = /(?:整件事的来龙去脉|全部经过|前因后果|完整梳理|完整回顾|回顾一下|发生过哪些|哪些关键事件|哪些大事|这半年来?|这几个月|这段时间以来|一路以来|回溯|所有线索|那段往事|当年发生的一切)/;

const meaningful = text => String(text || '').replace(/[\s\p{P}\p{S}]/gu, '');

/**
 * Checks whether the query's specific content terms are ALREADY present in the visible recent context window.
 */
function computeRecentContextCoverage(queryText = '', recentBeforeLines = []) {
    const qToks = tokenizeBm25Text(queryText || '', { scrub: true, includeShortUnigrams: false });
    if (!qToks.length) return 1;
    const recentJoined = normalizeLexicalText((recentBeforeLines || []).slice(-6).join('\n'));
    if (!recentJoined) return 0;
    let covered = 0;
    for (const tok of qToks) {
        if (recentJoined.includes(tok)) covered++;
    }
    return covered / qToks.length;
}

/**
 * Checks whether non-question / action prose carries an implicit hook into older recallable history
 * (rare object/place/clue in BM25 postings, factsHints floors, or active thread/secret terms).
 */
function detectImplicitHistoricalHook({
    queryProfile,
    factsHints,
    recallRecords,
    lexicalIndex,
    configuredTriggers = [],
}) {
    const text = queryProfile?.effectivePrimaryText || '';
    const lower = text.toLowerCase();
    const reasons = [];

    if (configuredTriggers.some(w => w && lower.includes(String(w).toLowerCase()))) {
        reasons.push('命中自定义触发词');
    }
    if ((factsHints?.causalFloors?.length || 0) > 0) {
        reasons.push('命中因果关联楼层');
    }
    if ((factsHints?.floors?.length || 0) > 0 || (factsHints?.named?.length || 0) > 0) {
        // Distinguish rare/specific card floor hints from omnipresent protagonist mentions in daily chatter
        const specificActive = (queryProfile?.activeEntities || []).filter(e => !e.isHighFreq);
        if (specificActive.length > 0 || (queryProfile?.activeEntities?.length || 0) === 0) {
            reasons.push('命中剧情事实卡关联旧楼层');
        }
    }

    // Check rare non-generic terms in action/dialogue prose against older recallable BM25 index!
    const compact = meaningful(text);
    if (compact.length >= 2 && lexicalIndex && typeof lexicalIndex.termDocumentFrequency === 'function') {
        const docCount = Number(lexicalIndex.stats?.().documents) || 0;
        if (docCount > 0) {
            // Check explicit entity names first
            for (const ent of queryProfile?.activeEntities || []) {
                if (!ent.isHighFreq && ent.kind !== 'person' && ent.df >= 1) {
                    reasons.push(`提及低频历史实体「${ent.name}」`);
                    break;
                }
            }
            // Check concrete action/object/place tokens (e.g., "打开密匣", "摩挲玉佩", "推开暗门")
            // Never let pure greeting/acknowledgment chatter trigger short-action lexical hit on generic words like "知道"
            const isPureGreetingOrRoutine = DAILY_CHATTER_RE.test(text) || DAILY_ROUTINE_TOPICS_RE.test(text);
            if (!reasons.length && compact.length <= 8 && !isPureGreetingOrRoutine) {
                if (hasShortActionLexicalHit(compact, recallRecords, { lexicalIndex })) {
                    reasons.push('短动作命中历史低频词项');
                }
            } else if (!reasons.length && queryProfile?.predicateTerms?.length && !DAILY_CHATTER_RE.test(text)) {
                const maxRareDf = docCount <= 10 ? Math.max(2, Math.floor(docCount * 0.4)) : Math.max(3, Math.floor(docCount * 0.12));
                let rareHits = 0;
                const matchedRare = [];
                for (const term of queryProfile.predicateTerms) {
                    if (term.length < 2 || GENERIC_TRANSITION_RARE_STOP_RE.test(term)) continue;
                    const df = Number(lexicalIndex.termDocumentFrequency(term) || 0);
                    if (df >= 1 && df <= maxRareDf) {
                        rareHits++;
                        if (matchedRare.length < 3) matchedRare.push(term);
                    }
                }
                if (rareHits >= 1 && (!DAILY_ROUTINE_TOPICS_RE.test(text) || rareHits >= 2 || queryProfile?.hasQuestionMark)) {
                    reasons.push(`动作/叙述命中低频历史线索（${matchedRare.join('、')}）`);
                }
            }
        }
    }

    return { hasHook: reasons.length > 0, reasons };
}

/**
 * Pre-retrieval adaptive memory-need judgment (0 LLM requests).
 * Determines whether to skip extra historical recall (`none`), probe lightly (`recent_continuation`),
 * or dispatch full targeted recall with an explainable need level and continuous `needScore` in [0, 1].
 */
export function assessPreRetrievalMemoryNeed({
    queryProfile,
    recentBeforeLines = [],
    factsHints = null,
    configuredTriggers = [],
    recallRecords = [],
    lexicalIndex = null,
    sceneContinuity = null,
    ablation = {},
} = {}) {
    if (ablation?.disableNeedGate || !queryProfile) {
        return {
            level: MEMORY_NEED_LEVELS.SPECIFIC_EVENT,
            label: MEMORY_NEED_LABELS.specific_event,
            needScore: 0.7,
            shouldRecall: true,
            skipReason: '',
            reasons: ['记忆需求门控已旁路'],
            recentContextCoverage: 0,
            implicitHook: false,
        };
    }

    // Explicit manual preview search always recalls!
    if (queryProfile.isExplicit) {
        const ti = queryProfile.temporalIntent?.primaryIntent;
        const level = ti === QUERY_INTENTS.STATE_TRANSITION || ti === QUERY_INTENTS.COMPARISON || MULTI_STAGE_RE.test(queryProfile.effectivePrimaryText)
            ? MEMORY_NEED_LEVELS.MULTI_STAGE_COMPARE
            : (ti === QUERY_INTENTS.CURRENT_STATE ? MEMORY_NEED_LEVELS.CURRENT_STATE_PATCH
                : (ti === QUERY_INTENTS.CAUSE || ti === QUERY_INTENTS.WHO_KNOWS_WHAT || RELATION_CAUSE_RE.test(queryProfile.effectivePrimaryText)
                    ? MEMORY_NEED_LEVELS.RELATION_AND_CAUSE
                    : MEMORY_NEED_LEVELS.SPECIFIC_EVENT));
        return {
            level,
            label: MEMORY_NEED_LABELS[level],
            needScore: 0.85,
            shouldRecall: true,
            skipReason: '',
            reasons: ['显式检索查询'],
            recentContextCoverage: 0,
            implicitHook: false,
        };
    }

    const text = String(queryProfile.effectivePrimaryText || '').trim();
    const compact = meaningful(text);
    const reasons = [];

    if (!compact) {
        return {
            level: MEMORY_NEED_LEVELS.NONE,
            label: MEMORY_NEED_LABELS.none,
            needScore: 0,
            shouldRecall: false,
            skipReason: '本轮输入不含有效剧情词句，无需额外历史召回（基础设定与事实保持生效）。',
            reasons: ['有效内容为空（或仅含 OOC/格式指令）'],
            recentContextCoverage: 1,
            implicitHook: false,
        };
    }

    const recentCoverage = computeRecentContextCoverage(text, recentBeforeLines);
    const hasHistoricalPointer = HISTORICAL_POINTER_RE.test(text);
    const hasRelationCause = RELATION_CAUSE_RE.test(text);
    const ti = queryProfile.temporalIntent?.primaryIntent;
    const hasMultiStage = MULTI_STAGE_RE.test(text) || ti === QUERY_INTENTS.STATE_TRANSITION || ti === QUERY_INTENTS.COMPARISON || Boolean(queryProfile.topicInheritance?.isProgressionFollowUp);
    const hasDeepHistory = DEEP_HISTORY_RE.test(text) || (queryProfile.distinctQuestions?.length || 0) >= 2;
    const hasInheritedTopic = Boolean(queryProfile.topicInheritance?.inherited);
    const hook = detectImplicitHistoricalHook({
        queryProfile,
        factsHints,
        recallRecords,
        lexicalIndex,
        configuredTriggers,
    });

    const activeEntities = queryProfile.activeEntities || [];
    const specificEntities = activeEntities.filter(e => !e.isHighFreq);
    const onlyHighFreqEntities = activeEntities.length > 0 && specificEntities.length === 0;
    const isDailyChatter = DAILY_CHATTER_RE.test(text)
        || (DAILY_ROUTINE_TOPICS_RE.test(text)
            && sceneContinuity?.discourseType !== 'location_shift_continuation'
            && !hasHistoricalPointer
            && !hasRelationCause
            && !hook.hasHook
            && !hasInheritedTopic
            && specificEntities.length === 0);

    // Explicit topic switch into pure daily routine MUST return `none` immediately (even if it mentions a noun like "不聊密印了")!
    if (queryProfile.topicInheritance?.topicSwitched
        && DAILY_ROUTINE_TOPICS_RE.test(text)
        && !hasHistoricalPointer
        && !queryProfile.hasQuestionMark) {
        return {
            level: MEMORY_NEED_LEVELS.NONE,
            label: MEMORY_NEED_LABELS.none,
            needScore: 0.04,
            shouldRecall: false,
            skipReason: '本轮已切换至日常话题，无需翻找旧话题历史（固定记忆与常驻事实保持生效）。',
            reasons: ['显式切换至日常互动话题'],
            recentContextCoverage: Number(recentCoverage.toFixed(3)),
            implicitHook: false,
        };
    }

    // Pure time/day/work scene transition with zero historical cues, zero specific entities, and no question -> `none` (0 extra recall)
    if (sceneContinuity?.discourseType === 'real_scene_transition'
        && !hasHistoricalPointer
        && !hasRelationCause
        && !hook.hasHook
        && specificEntities.length === 0
        && !queryProfile.wantsVerbatimQuote
        && !queryProfile.hasQuestionMark) {
        return {
            level: MEMORY_NEED_LEVELS.NONE,
            label: MEMORY_NEED_LABELS.none,
            needScore: 0.05,
            shouldRecall: false,
            skipReason: '本轮已进入新时段或日常转场，且未指向历史事件，无需强行翻找旧场景记忆。',
            reasons: ['真实场景/时段切换且无历史指向'],
            recentContextCoverage: Number(recentCoverage.toFixed(3)),
            implicitHook: false,
        };
    }

    // Clear daily routine / pure greeting / ambient chatter with ZERO historical pointer, ZERO rare entity, ZERO implicit hook -> `none` (0 extra historical recall)!
    if (isDailyChatter && !hasHistoricalPointer && !hasInheritedTopic && !hook.hasHook && !queryProfile.wantsVerbatimQuote) {
        reasons.push('属于普通日常寒暄或起居互动');
        if (onlyHighFreqEntities) reasons.push('仅涉及高频常驻角色且无历史指向');
        if (recentCoverage >= 0.5) reasons.push('近期可见上下文已充分覆盖');
        return {
            level: MEMORY_NEED_LEVELS.NONE,
            label: MEMORY_NEED_LABELS.none,
            needScore: 0.05,
            shouldRecall: false,
            skipReason: '本轮为普通日常对话，无需翻找远期历史（固定记忆与常驻事实保持生效）。',
            reasons,
            recentContextCoverage: Number(recentCoverage.toFixed(3)),
            implicitHook: false,
        };
    }

    // Phase 5E: Pure silence / hug / short emotional reaction during an active scene keeps continuity alive
    // without force-dumping all preparation details every single turn!
    if (sceneContinuity?.suppressHeavyDump === true
        && sceneContinuity?.active === true
        && !queryProfile.wantsVerbatimQuote
        && !queryProfile.hasQuestionMark) {
        return {
            level: MEMORY_NEED_LEVELS.RECENT_CONTINUATION,
            label: MEMORY_NEED_LABELS.recent_continuation,
            needScore: 0.36,
            shouldRecall: true,
            skipReason: '',
            reasons: ['连续场景下的短情绪/沉默互动：保持轻量关联，不强行灌入全部前情'],
            recentContextCoverage: Number(recentCoverage.toFixed(3)),
            implicitHook: false,
            suppressHeavyDump: true,
        };
    }

    // Phase C (C-05): Neutral ambient micro-action ("她轻轻点了点头。", "他抿了口茶。") without any question,
    // historical cue, entity, or unanswered prior question -> 0 extra historical recall (never stuff budget).
    const lastBeforeLine = Array.isArray(recentBeforeLines) && recentBeforeLines.length
        ? String(recentBeforeLines[recentBeforeLines.length - 1] || '')
        : '';
    const isNeutralMicroAction = Boolean(
        (sceneContinuity?.discourseType === 'neutral_ambient_action' || NEUTRAL_AMBIENT_MICRO_ACTION_RE.test(text))
        && !hasHistoricalPointer
        && !hasRelationCause
        && !hook.hasHook
        && specificEntities.length === 0
        && !queryProfile.wantsVerbatimQuote
        && !queryProfile.hasQuestionMark
        && !/[?？]/.test(lastBeforeLine),
    );
    if (isNeutralMicroAction) {
        return {
            level: MEMORY_NEED_LEVELS.NONE,
            label: MEMORY_NEED_LABELS.none,
            needScore: 0.06,
            shouldRecall: false,
            skipReason: '本轮为常规微动作承接，未指向历史事件，无需额外历史召回。',
            reasons: ['中性微动作反馈，无历史指向'],
            recentContextCoverage: Number(recentCoverage.toFixed(3)),
            implicitHook: false,
        };
    }

    // Pure ambient physical reaction (no ?, no historical cue, no rare term, no inherited topic, no implicit loss/memory action cue) -> `none`
    const hasImplicitActionCue = IMPLICIT_ACTION_HOOK_RE.test(text);
    if (queryProfile.isActionOnly && !hasHistoricalPointer && !hasInheritedTopic && !hook.hasHook && !hasImplicitActionCue && specificEntities.length === 0 && compact.length <= 24) {
        return {
            level: MEMORY_NEED_LEVELS.NONE,
            label: MEMORY_NEED_LABELS.none,
            needScore: 0.1,
            shouldRecall: false,
            skipReason: '本轮为常规动作衔接，未涉及历史线索，无需额外历史召回。',
            reasons: ['常规动作描写，未命中历史实体或低频线索'],
            recentContextCoverage: Number(recentCoverage.toFixed(3)),
            implicitHook: false,
        };
    }

    // Compute continuous needScore and classify into the 6 positive tiers
    let needScore = 0.25;
    if (hasHistoricalPointer) { needScore += 0.32; reasons.push('包含明确历史或回顾指向'); }
    if (hasInheritedTopic) { needScore += 0.28; reasons.push(`继承近期话题（${queryProfile.topicInheritance.triggerPhrase || '上下文衔接'}）`); }
    if (queryProfile.wantsVerbatimQuote) { needScore += 0.30; reasons.push('需要精确台词/原文回忆'); }
    if (hook.hasHook) { needScore += 0.26; reasons.push(...hook.reasons); }
    if (specificEntities.length > 0) {
        const topSpec = Math.max(...specificEntities.map(e => e.specificity || 0.7));
        needScore += 0.22 * topSpec;
        reasons.push(`涉及高区分度实体（${specificEntities.slice(0, 3).map(e => e.name).join('、')}）`);
    }
    if (hasMultiStage) { needScore += 0.24; reasons.push('涉及跨阶段流转或今昔对比'); }
    if (hasRelationCause) { needScore += 0.20; reasons.push('涉及人物关系、因果或承诺'); }
    if (hasDeepHistory) { needScore += 0.22; reasons.push('涉及多问题或深层历史回顾'); }
    if (recentCoverage >= 0.75 && !hasHistoricalPointer && !queryProfile.wantsVerbatimQuote && !hasInheritedTopic) {
        needScore -= 0.22;
        reasons.push('多数词项已在近期上下文可见');
    }
    needScore = Math.max(0.05, Math.min(1, Number(needScore.toFixed(3))));

    let level = MEMORY_NEED_LEVELS.RECENT_CONTINUATION;
    if (hasDeepHistory && (hasMultiStage || hasHistoricalPointer || (queryProfile.distinctQuestions?.length || 0) >= 2)) {
        level = MEMORY_NEED_LEVELS.DEEP_HISTORY;
    } else if (hasMultiStage || ti === QUERY_INTENTS.STATE_TRANSITION || ti === QUERY_INTENTS.COMPARISON || ti === QUERY_INTENTS.INTERMEDIATE_STATE) {
        level = MEMORY_NEED_LEVELS.MULTI_STAGE_COMPARE;
    } else if (hasRelationCause || ti === QUERY_INTENTS.CAUSE || ti === QUERY_INTENTS.WHO_KNOWS_WHAT || (factsHints?.causalFloors?.length || 0) > 0) {
        level = MEMORY_NEED_LEVELS.RELATION_AND_CAUSE;
    } else if (queryProfile.wantsVerbatimQuote || ti === QUERY_INTENTS.ORIGIN_STATE || ti === QUERY_INTENTS.HISTORICAL_TIME || ti === QUERY_INTENTS.FACT_CORRECTION || hook.hasHook || hasHistoricalPointer || hasInheritedTopic) {
        level = MEMORY_NEED_LEVELS.SPECIFIC_EVENT;
    } else if (ti === QUERY_INTENTS.CURRENT_STATE || (specificEntities.length > 0 && queryProfile.hasQuestionMark)) {
        level = MEMORY_NEED_LEVELS.CURRENT_STATE_PATCH;
    } else if (needScore < 0.34 && recentCoverage >= 0.65 && !queryProfile.hasQuestionMark) {
        return {
            level: MEMORY_NEED_LEVELS.NONE,
            label: MEMORY_NEED_LABELS.none,
            needScore,
            shouldRecall: false,
            skipReason: '当前对话已在近期上下文内完整衔接，无需额外翻找远期历史。',
            reasons: reasons.length ? reasons : ['近期上下文已覆盖'],
            recentContextCoverage: Number(recentCoverage.toFixed(3)),
            implicitHook: false,
        };
    } else {
        level = MEMORY_NEED_LEVELS.RECENT_CONTINUATION;
        if (!reasons.length) reasons.push('普通剧情延续，轻度探查历史关联');
    }

    return {
        level,
        label: MEMORY_NEED_LABELS[level],
        needScore,
        shouldRecall: true,
        skipReason: '',
        reasons,
        recentContextCoverage: Number(recentCoverage.toFixed(3)),
        implicitHook: hook.hasHook,
    };
}

/**
 * Post-retrieval evidence quality check: lets low-need probes (`recent_continuation`) or false-premise queries
 * cleanly collapse to 0 extra historical hits instead of injecting noisy weak matches.
 */
export function assessPostRetrievalNeed({
    preNeed,
    queryProfile = null,
    groups = [],
    falsePremise = null,
    temporalDiag = null,
    threshold = 0.45,
    ablation = {},
} = {}) {
    if (ablation?.disableNeedGate || !preNeed) {
        return { allowInject: true, reason: '', topCandidateScore: 0, ambiguityStatus: 'clear' };
    }
    const validGroups = Array.isArray(groups) ? groups : [];
    const topScore = validGroups.length ? Math.max(...validGroups.map(g => Number(g?.rerankScore ?? g?.score ?? 0))) : 0;

    if (falsePremise?.detected) {
        const anyCorroborated = validGroups.some(g => !g?.falsePremiseDowngraded && (g?.lexicalEvidence || g?.vectorEvidence || g?.graphRelation));
        if (!anyCorroborated) {
            return {
                allowInject: false,
                reason: `前提核验拦截：${falsePremise.reason}`,
                topCandidateScore: Number(topScore.toFixed(4)),
                ambiguityStatus: 'false_premise',
            };
        }
    }

    // Phase 4E honesty guard: generic callbacks ("和那天一样。" / "你忘了吗？" / "你明明答应过的。")
    // with ZERO corpus-grounded unique clues must refuse speculative BM25 guesses instead of fabricating history!
    if (queryProfile?.isGenericCallback) {
        if (queryProfile.callbackGrounding === 'zero_evidence') {
            const hasSemanticVector = validGroups.some(g => !g?.falsePremiseDowngraded && g?.vectorEvidence === true);
            if (!hasSemanticVector) {
                return {
                    allowInject: false,
                    reason: '泛指追问缺少可靠历史线索，拒绝盲目匹配并保持未知。',
                    topCandidateScore: Number(topScore.toFixed(4)),
                    ambiguityStatus: 'zero_evidence',
                };
            }
        }
        const strongGrounded = validGroups.filter(g => !g?.falsePremiseDowngraded && (
            g?.graphRelation === true
            || g?.causalHit === true
            || g?.vectorEvidence === true
            || (g?.lexicalEvidence === true && Number(g?.rerankScore ?? g?.score ?? 0) >= Math.max(threshold, 0.48))
        ));
        // Check if >=2 unrelated historical candidates tie closely without a unique disambiguating cue.
        if (strongGrounded.length >= 2) {
            const sorted = strongGrounded.slice().sort((a, b) => Number(b.rerankScore ?? b.score ?? 0) - Number(a.rerankScore ?? a.score ?? 0));
            const s1 = Number(sorted[0]?.rerankScore ?? sorted[0]?.score ?? 0);
            const s2 = Number(sorted[1]?.rerankScore ?? sorted[1]?.score ?? 0);
            const fl1 = Number(sorted[0]?.messageId);
            const fl2 = Number(sorted[1]?.messageId);
            const distinctEvents = !(Number.isInteger(fl1) && Number.isInteger(fl2) && Math.abs(fl1 - fl2) <= 2);
            if (distinctEvents && Math.abs(s1 - s2) <= 0.08 && queryProfile.callbackGrounding !== 'grounded_unique') {
                return {
                    allowInject: true,
                    reason: '泛指追问存在多个同样合理的历史解释，保留候选并标注歧义。',
                    topCandidateScore: Number(topScore.toFixed(4)),
                    ambiguityStatus: 'ambiguous_multiple',
                };
            }
        }
    }

    // Phase 5D/5E ambiguity detection for anaphoric references ("他手上那道疤" / "那枚戒指" / "那个朋友")
    // when >= 2 distinct non-adjacent authorized events tie closely without a unique disambiguating cue!
    const ANAPHORIC_AMBIGUOUS_REF_RE = /(?:那道|那枚|那把|那处|那个|那位|那件|那封|那张|他手上|她手上|手上那|身上那)/;
    if (!queryProfile?.isGenericCallback
        && ANAPHORIC_AMBIGUOUS_REF_RE.test(queryProfile?.effectivePrimaryText || '')
        && !(queryProfile?.quotedSnippets?.length > 0)) {
        const strongCands = validGroups
            .filter(g => !g?.falsePremiseDowngraded && !g?.isFactMilestone && (
                g?.lexicalEvidence === true
                || g?.vectorEvidence === true
                || g?.graphRelation === true
                || g?.hierarchyRelation === true
            ) && Number(g?.rerankScore ?? g?.score ?? 0) >= Math.min(threshold * 0.78, 0.35))
            .sort((a, b) => Number(b.rerankScore ?? b.score ?? 0) - Number(a.rerankScore ?? a.score ?? 0));
        if (strongCands.length >= 2) {
            const top1 = strongCands[0];
            const s1 = Number(top1?.rerankScore ?? top1?.score ?? 0);
            const fl1 = Number(top1?.messageId);
            // Compare top1 against the highest-scoring candidate from a DISTINCT non-adjacent event
            // (so a saved summary + prose pair from the SAME floor never masks a true competing event!).
            const top2 = strongCands.find((c, idx) => {
                if (idx === 0) return false;
                const fl2 = Number(c?.messageId);
                return !(Number.isInteger(fl1) && Number.isInteger(fl2) && Math.abs(fl1 - fl2) <= 3);
            });
            if (top2) {
                const s2 = Number(top2?.rerankScore ?? top2?.score ?? 0);
                if (Math.abs(s1 - s2) <= 0.12) {
                    return {
                        allowInject: true,
                        reason: '指代线索存在多处同等合理的历史事件，保留候选并提示不武断下结论。',
                        topCandidateScore: Number(topScore.toFixed(4)),
                        ambiguityStatus: 'ambiguous_multiple',
                    };
                }
            }
        }
    }

    if (Array.isArray(temporalDiag?.featureAmbiguousItems) && temporalDiag.featureAmbiguousItems.length >= 2 && validGroups.length >= 1) {
        return {
            allowInject: true,
            reason: '特征线索同时匹配多件历史物件，保留候选并提示确认。',
            topCandidateScore: Number(topScore.toFixed(4)),
            ambiguityStatus: 'ambiguous_multiple',
        };
    }

    if (preNeed.level === MEMORY_NEED_LEVELS.RECENT_CONTINUATION && !preNeed.implicitHook) {
        const hasStrongCorroboration = validGroups.some(g =>
            g?.graphRelation === true
            || g?.causalHit === true
            || g?.vectorEvidence === true
            || (g?.lexicalEvidence === true && Number(g?.rerankScore ?? g?.score ?? 0) >= Math.max(threshold, 0.56)),
        );
        if (!hasStrongCorroboration) {
            return {
                allowInject: false,
                reason: '近期剧情延续且候选证据较弱，本轮无需注入额外远期历史。',
                topCandidateScore: Number(topScore.toFixed(4)),
                ambiguityStatus: 'weak_continuation',
            };
        }
    }

    return {
        allowInject: true,
        reason: '',
        topCandidateScore: Number(topScore.toFixed(4)),
        ambiguityStatus: 'clear',
    };
}

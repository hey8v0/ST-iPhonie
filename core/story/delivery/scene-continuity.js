/**
 * Phase 5E: Lightweight Bounded Multi-Turn Scene Continuity (跨轮连续场景延续).
 *
 * Design principles:
 * - Every turn re-verifies what the model can actually see in THIS turn's context.
 *   Prior injection NEVER proves current visibility or current relevance.
 * - Maintains at most 3 competing active scene threads per `(state, chatIdentity|perspectiveKey)`,
 *   storing ONLY lightweight source references (entity names, corpus-grounded topic terms,
 *   committed floor numbers, confirmed overlay eventIds) — NEVER copied prose, NEVER fixed injection slots!
 * - Silence, hugs, short emotional reactions, pronouns, short physical actions, brief digressions
 *   (e.g. phone call & hangup), and location shifts do NOT prematurely terminate an active scene.
 * - Real scene transitions (time skip, day/work shift, explicit topic switch) immediately release
 *   old threads so past scenes never crowd out new story; later re-mentions naturally reactivate via retrieval.
 * - Strict anti-self-amplification: injected text, hit counts, and model echoes NEVER independently
 *   upgrade into new facts or confirmed plot edges.
 * - Strict lifecycle invalidation: auto-clears on chat switch, reload, edit, delete, rewind, swipe,
 *   cancel/abort, retry, concurrent late arrival, and user rejection.
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests, zero regex lookbehinds (iOS < 16.4 safe).
 */
import { normalizeLexicalText, tokenizeBm25Text } from '../vector/bm25-index.js';
import { collapsePredicateRoots, extractStructuredEntities, extractConcretePredicateTerms, stripQueryNoise } from '../adaptive/query-understanding.js';

export const MAX_ACTIVE_SCENE_THREADS = 3;
const MAX_SCOPE_BUCKETS = 4;

const REAL_TIME_OR_WORK_SHIFT_RE = /(?:次日|第二天|隔天|隔日|几天后|数日后|一周后|半个月后|一个月后|数月后|转眼(?:来到|已是|过了)|清晨来到(?:公司|办公室|工坊|学校|实验室)|回到(?:公司|办公室|岗位|工位)|开始(?:一天的工作|上班|开会|值班|巡检)|早会|例会|上班|处理(?:文件|报表|公文|邮件|案卷)|\b(?:the\s+next\s+(?:day|morning)|a\s+(?:week|month)\s+later|back\s+at\s+(?:work|the\s+office))\b)/i;
const EXPLICIT_RELEASE_RE = /(?:换个话题|先不说这个|不说这个了|不提这个了|先不提这个|别提这个|翻篇了|岔开话题|不聊[^，,。！？!?\n]{0,8}了|别聊[^，,。！？!?\n]{0,8}了|早安|早上好|晚安|去睡觉|去吃饭|吃早饭|吃午饭|吃晚饭|\b(?:change\s+the\s+subject|drop\s+it|good\s+morning|good\s+night)\b)/i;
const BRIEF_DIGRESSION_RE = /(?:来电|打来电话|电话响|手机响|接起?电话|接听|挂断(?:了)?电话|挂了电话|回了个电话|发来(?:微信|短信|消息)|门铃响|快递到了|有人敲门|\b(?:phone\s+rang|incoming\s+call|hung\s+up|text\s+message)\b)/i;
const RESUME_AFTER_DIGRESSION_RE = /(?:挂断|挂了|放下手机|收起手机|继续(?:聊|说|问|看|刚才)|接着(?:聊|说|问)|回到刚才|换到|上车|进了车|车内|车里|边走边聊|边走边说|\b(?:hung\s+up|back\s+to|got\s+in\s+the\s+car|continued\s+talking)\b)/i;
const LOCATION_SHIFT_CUE_RE = /(?:换到|坐进|上了车|上车|车内|车里|走进|回到房间|换个地方|移步|来到阳台|走到窗边|推门走出|出门|\b(?:into\s+the\s+car|moved\s+to|walked\s+outside)\b)/i;
const SHORT_EMOTIONAL_REACTION_RE = /^(?:[…\.。，,！!？?~～\s「」『』“”"']+|(?:我)?(?:轻轻|静静|默默|缓缓|紧紧|慢慢|只是|下意识|把头|伸手|抬手|轻声)?(?:愣住(?:了)?|怔住(?:了)?|呆住(?:了)?|僵住(?:了)?|沉默(?:了)?|没(?:有)?说话|没有出声|没有发出声音|说不出话(?:来)?|张了张嘴|眼眶红了|红了眼眶|红着眼眶|红了眼|红着眼|鼻尖一酸|擦了擦眼泪|捂住嘴|低下头|垂下眼睫|垂眸|咬了咬唇|咬着唇|点头|点点头|摇摇头|深吸一口气|叹了口气|笑了笑|轻笑一声|抱住[他她你]|紧紧抱住[他她你]|拥抱[他她你]?|扑进[他她你]怀里|靠进[他她你]怀里|靠在[他她你](?:肩上|肩膀上|胸口|怀里|身旁)|依偎在[他她你](?:怀里|身旁|肩上)|握紧[他她你]的手指?|牵住[他她你]的手指?|拉住[他她你]的手|埋进[他她你]怀里|笨蛋|傻瓜|你这人|真是的|讨厌|混蛋|终于回来了|呜+|唔+|嗯[…\.。]+|……|\b(?:idiot|fool|dummy|hugged\s+(?:him|her)|froze|stayed\s+silent)\b)[，,、。！!？?…\.～~\s「」『』“”"']*)+$/i;
const NEUTRAL_AMBIENT_MICRO_ACTION_RE = /^(?:[我她他])?(?:只是|轻轻|微微|默默|静静|缓缓|顺手|随手|漫不经心地)?(?:点了点头|点点头|摇了摇头|摇摇头|笑了笑|轻笑一声|叹了口气|眨了眨眼|眨眨眼|抿了口茶|放下茶杯|喝了口水|端起杯子|转过头|移开视线|坐了下来|站起身|整理了一下衣袖|嗯了一声|应了一声)[。…！!~～\s]*$/;
const QUIET_PHYSICAL_EMOTION_CUE_RE = /(?:眼睫|眼眶|眼泪|泪水|红着眼|红了眼|衣角|袖口|呼吸|发颤|颤抖|心跳|屏住|咬唇|咬着唇|半晌|沉默|无言|没说话|没有说话|没有出声|没有发出声音|扑进|抱住|拥抱|靠在|靠进|依偎|埋进|贴在|低头|低下头|垂眸|垂下|愣住|怔住|笨蛋|傻瓜)/;
const SUBSTANTIVE_INQUIRY_OR_ARTIFACT_RE = /(?:[?？]|伤疤|旧疤|疤痕|那道疤|疤|内侧|背面|刻(?:了|着|的)|原话|准备|多久|什么时候|怎么|为何|为什么|谁|哪|知情|知道|筹备|婚礼|安排|当年|当初|后来|原来|其实|记得|忘记|密信|账本|钥匙|怀表|戒指|玉佩|木匣|望远镜|罗盘|曲谱|手风琴|虎符|玉印|茶盏)/;
const ANAPHORA_OR_FOLLOWUP_CUE_RE = /(?:他|她|它|这(?:个|件|枚|把|道|块|封|份|里|些)|那(?:个|件|枚|把|道|块|封|份|里|些|次|天|晚|时候)|里面|内侧|背面|手上|掌心|指尖|伤疤|那道疤|旧疤|疤|多久|什么时候|怎么|为何|为什么|原话|刻(?:了|着|的)|写(?:了|着|的)|后来|然后|接着|还有|继续|刚才|刚刚|\b(?:he|she|it|this|that|scar|inside|engraved|how\s+long|what\s+did)\b)/i;
const DAILY_CHORE_RE = /(?:早安|早上好|午安|下午好|晚上好|晚安|睡得还好|睡得好吗|睡吧|睡觉吧|洗洗睡|吃饭|早饭|午饭|晚饭|夜宵|喝茶|泡茶|煮茶|喝咖啡|喝奶茶|奶茶|豆浆|饺子|炒饭|烤面包|阳春面|热汤面|吃点|天气(?:真好|不错|挺安静|挺好)|挺安静|休息一分钟|休息吧|散步吧|遛弯|逛逛|\b(?:good\s+(?:morning|afternoon|evening|night)|sleep\s+well|breakfast|lunch|dinner|coffee|pastries|tea|soup|nice\s+weather|let'?s\s+(?:rest|eat|grab))\b|おはよう|おやすみ|朝ごはん|お昼|夕飯|ご飯|お茶|食べに行こう|いい天気|休もう|静かな夜)/i;
const GENERIC_SCENE_STOP_RE = /^(?:我们|你们|他们|她们|大家|有人|现在|刚才|刚刚|这里|那里|继续|接着|然后|后来|之后|时候|事情|东西|地方|问题|一下|一直|已经|没有|不是|什么|怎么|为什么|多少|多久|原话|说话|开口|看着|盯着|轻轻|慢慢|突然|终于|记录|日志|营业|查看|整理|处理|报告|文件|消息|通知|回复|普通|照常|日常|情况|一分钟|休息|好的|可以|明白|收到|知道)$/;

const meaningful = text => String(text || '').replace(/[\s\p{P}\p{S}]/gu, '');

function fastTextHash(text = '') {
    const s = normalizeLexicalText(text);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${s.length}:${h.toString(36)}`;
}

function inspectReplyAt(liveChat, replyFloor) {
    if (!Array.isArray(liveChat) || !Number.isInteger(replyFloor) || replyFloor < 0 || replyFloor >= liveChat.length) {
        return null;
    }
    const msg = liveChat[replyFloor];
    if (!msg || msg.is_user) return null;
    return {
        swipeId: Number(msg.swipe_id ?? msg.swipeId ?? 0) || 0,
        textHash: fastTextHash(msg.mes || ''),
    };
}

function uniqueShortList(list = [], max = 6) {
    const out = [];
    const seen = new Set();
    for (const item of list) {
        const s = String(item || '').trim();
        if (!s || s.length < 2 || GENERIC_SCENE_STOP_RE.test(s)) continue;
        const k = s.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(s);
        if (out.length >= max) break;
    }
    return out;
}

function extractRareGroundedTerms(text = '', entityNames = [], lexicalIndex = null, maxTerms = 5) {
    // Only extract corpus-grounded rare terms when backed by a real lexicalIndex (never blind unindexed bigrams).
    const totalDocs = Number(lexicalIndex?.stats?.().documents) || 0;
    if (!lexicalIndex?.termDocumentFrequency || totalDocs <= 0) return [];
    const pred = extractConcretePredicateTerms(text, entityNames);
    const terms = [];
    const seen = new Set();
    const maxRareDf = totalDocs <= 15 ? 4 : Math.max(4, Math.floor(totalDocs * 0.07));
    for (const t of pred.terms || []) {
        if (!t || t.length < 2 || GENERIC_SCENE_STOP_RE.test(t)) continue;
        const norm = normalizeLexicalText(t);
        if (!norm || seen.has(norm)) continue;
        const df = Number(lexicalIndex.termDocumentFrequency(norm) || 0);
        if (df <= 0 || df > maxRareDf) continue;
        seen.add(norm);
        terms.push(t);
        if (terms.length >= maxTerms) break;
    }
    return terms;
}

const SCENE_OBJECT_NOUN_RE = /(?:[\u4e00-\u9fff]{0,2})?(戒指盒|丝绒盒|绒盒|首饰盒|戒指|指环|钻戒|婚戒|礼盒|木匣|铜匣|锦匣|漆匣|玉匣|信封|密信|书信|信笺|手帕|钥匙|玉佩|怀表|项链|发卡|耳坠|印章|日记|账本|账册|伤疤|旧疤|疤痕|药瓶|药方|药钵|船票|车票|契约|照片|手链|手镯|情书|胸针|音乐盒|八音盒|挂坠|玉坠|袖扣|铜铃|香囊|锦囊|望远镜|罗盘|指南针|曲谱|乐谱|手风琴|胶片|相机|茶盏|门牌|虎符|玉印|佩刀|长枪|铁箱|铁牌|卷宗)/g;
const CLASSIFIER_OBJECT_RE = /(?:那|这)(?:枚|把|架|封|份|本|张|支|只|件|块|串|幅|盒|盏|柄|根|颗|套|卷|台|杆|口|面|株|棵|朵|盆|瓶|罐|袋|箱|包|双|对|扇|座|艘|辆|匹)([^\s，,。！？!?;；：:"'「」『』“”说写藏放留给被是的里上下中内外旁边缘了着过吗呢吧啊呀拿递打开关看听问回找来去愣怔呆僵笑哭红低垂摸碰握牵拉推]{2,6})/g;
const GENERIC_CLASSIFIER_STOP_RE = /^(?:东西|事情|地方|时候|问题|情况|消息|样子|意思|个人|女人|男人|孩子|声音|身影|目光|眼神|画面|场景|一刻|瞬间|句话|段话|封信|件事|件物)$/;

function extractSceneObjectTerms(text = '', lexicalIndex = null) {
    const raw = String(text || '');
    if (!raw) return [];
    const out = [];
    const seen = new Set();
    const totalDocs = Number(lexicalIndex?.stats?.().documents) || 0;
    const pushCandidateList = candidates => {
        let picked = '';
        if (lexicalIndex && totalDocs > 0) {
            for (const cand of candidates) {
                const norm = normalizeLexicalText(cand);
                const df = Number(lexicalIndex.termDocumentFrequency?.(norm) || 0);
                if (df > 0 || Boolean(lexicalIndex.hasSubstringMatch?.(cand))) {
                    picked = cand;
                    break;
                }
            }
            if (!picked) return;
        } else {
            picked = candidates[0] || '';
        }
        if (!picked || seen.has(picked) || GENERIC_SCENE_STOP_RE.test(picked) || GENERIC_CLASSIFIER_STOP_RE.test(picked)) return;
        seen.add(picked);
        out.push(picked);
    };
    for (const m of raw.matchAll(SCENE_OBJECT_NOUN_RE)) {
        const full = String(m[0] || '').trim();
        const core = String(m[1] || '').trim();
        const baseCore = core.endsWith('盒') && core.length >= 3 ? core.slice(0, -1) : core;
        if (core.length < 2) continue;
        const candidates = [...new Set([core, baseCore, full])].filter(s => s && s.length >= 2);
        pushCandidateList(candidates);
        if (out.length >= 4) break;
    }
    if (out.length < 4) {
        for (const m of raw.matchAll(CLASSIFIER_OBJECT_RE)) {
            const phrase = String(m[1] || '').trim();
            if (!phrase || phrase.length < 2 || GENERIC_CLASSIFIER_STOP_RE.test(phrase)) continue;
            const cands = [phrase];
            if (phrase.length >= 4) cands.push(phrase.slice(-3), phrase.slice(-2));
            else if (phrase.length === 3) cands.push(phrase.slice(-2));
            pushCandidateList([...new Set(cands)].filter(s => s.length >= 2 && !GENERIC_CLASSIFIER_STOP_RE.test(s)));
            if (out.length >= 4) break;
        }
    }
    return out;
}

/**
 * Classifies the discourse relationship between the current turn and active scene threads.
 * Pure, general, zero story-specific hardcoding.
 */
export function classifyTurnDiscourse(primaryClean = '', {
    activeThreads = [],
    primaryEntities = [],
    curObjTerms = [],
    recentAssistantClean = '',
    lexicalIndex = null,
    topicSwitched = false,
} = {}) {
    const text = String(primaryClean || '').trim();
    const compact = meaningful(text);
    const hasActive = Array.isArray(activeThreads) && activeThreads.length > 0;
    const threadAnchorNames = new Set(
        activeThreads.flatMap(t => (t.anchorEntities || [])).map(s => String(s || '').toLowerCase()).filter(s => s.length >= 2),
    );
    const threadEntNames = new Set(
        activeThreads.flatMap(t => [...(t.anchorEntities || []), ...(t.topicTerms || [])]).map(s => String(s || '').toLowerCase()).filter(s => s.length >= 2),
    );
    const lower = text.toLowerCase();
    const sharesThreadAnchor = Boolean(
        hasActive && (
            primaryEntities.some(e => !e.isHighFreq && threadAnchorNames.has(String(e.name || '').toLowerCase()))
            || [...threadAnchorNames].some(term => term.length >= 2 && lower.includes(term))
        ),
    );
    const BODY_MARK_CUE_RE = /(?:伤疤|旧疤|疤痕|旧伤)$/;
    const hasDistinctNewObject = (Array.isArray(curObjTerms) ? curObjTerms : []).some(obj => {
        const ol = String(obj || '').toLowerCase();
        if (BODY_MARK_CUE_RE.test(ol)) return false;
        return ol.length >= 2 && !threadEntNames.has(ol) && ![...threadEntNames].some(a => a.includes(ol) || ol.includes(a));
    });
    const hasDistinctNewSpecificEntity = primaryEntities.some(e => !e.isHighFreq && !threadEntNames.has(String(e.name || '').toLowerCase()))
        || hasDistinctNewObject;

    const hasQuestion = /[?？]/.test(text);
    const hasQuietEmotionCue = QUIET_PHYSICAL_EMOTION_CUE_RE.test(text);

    // 1. Real scene transition: explicit release, time/day/work skip without sharing active anchor, or daily chore shift.
    if (topicSwitched || (EXPLICIT_RELEASE_RE.test(text) && !sharesThreadAnchor)) {
        return 'real_scene_transition';
    }
    if (REAL_TIME_OR_WORK_SHIFT_RE.test(text) && !sharesThreadAnchor) {
        return 'real_scene_transition';
    }
    if (DAILY_CHORE_RE.test(text) && !sharesThreadAnchor && !hasQuestion && !hasQuietEmotionCue && !ANAPHORA_OR_FOLLOWUP_CUE_RE.test(text)) {
        return 'real_scene_transition';
    }
    if (recentAssistantClean && !sharesThreadAnchor && !hasQuestion && !hasQuietEmotionCue) {
        if (REAL_TIME_OR_WORK_SHIFT_RE.test(recentAssistantClean)) {
            return 'real_scene_transition';
        }
        if (DAILY_CHORE_RE.test(recentAssistantClean) && primaryEntities.length === 0 && !ANAPHORA_OR_FOLLOWUP_CUE_RE.test(text)) {
            return 'real_scene_transition';
        }
    }

    // 2. Brief digression vs resume after digression (e.g. phone call rings -> hang up and move to car to keep talking).
    const hasDigression = BRIEF_DIGRESSION_RE.test(text);
    const hasResume = RESUME_AFTER_DIGRESSION_RE.test(text);
    const hasLocationShift = LOCATION_SHIFT_CUE_RE.test(text);
    if (hasDigression && !hasResume && !sharesThreadAnchor) {
        return 'brief_digression';
    }
    if (hasActive && (hasLocationShift || (hasDigression && hasResume)) && (hasResume || ANAPHORA_OR_FOLLOWUP_CUE_RE.test(text) || sharesThreadAnchor || compact.length <= 28)) {
        return 'location_shift_continuation';
    }

    // 2.5 Phase C (C-05): Neutral ambient micro-action ("她轻轻点了点头。", "他抿了口茶。")
    // when NOT responding to a direct question from the assistant and carrying zero entities/questions.
    if (NEUTRAL_AMBIENT_MICRO_ACTION_RE.test(text)
        && !hasQuestion
        && !sharesThreadAnchor
        && !hasDistinctNewSpecificEntity
        && !(recentAssistantClean && /[?？]/.test(recentAssistantClean))) {
        return 'neutral_ambient_action';
    }

    // 3. Silence / hug / short emotional or physical reaction (never ends active scene, never forces heavy dump!).
    // Strictly require empty input, explicit emotional reaction, or compact physical-emotion silence reaction
    // with ZERO question marks, ZERO new topic entities, and ZERO artifact/inquiry hooks!
    const isShortReaction = Boolean(
        !compact
        || SHORT_EMOTIONAL_REACTION_RE.test(text)
        || (hasActive && hasQuietEmotionCue && !hasQuestion && compact.length <= 40 && !SUBSTANTIVE_INQUIRY_OR_ARTIFACT_RE.test(text)),
    );
    if (isShortReaction && !hasDistinctNewSpecificEntity) {
        return 'short_reaction_or_silence';
    }

    // 4. Grounded continuation: require active thread AND either shared anchor OR genuine anaphoric/follow-up cue
    // without introducing a self-contained unrelated new event, novel proper name, unseen premise, or multiple novel roots!
    const predInfo = extractConcretePredicateTerms(text, primaryEntities.map(e => e.name));
    const recentAssistLower = String(recentAssistantClean || '').toLowerCase();
    const novelPredicates = (predInfo.terms || []).filter(t => {
        const tl = String(t || '').toLowerCase();
        if (tl.length < 2) return false;
        if (threadEntNames.has(tl) || [...threadEntNames].some(a => a.includes(tl) || tl.includes(a))) return false;
        if (recentAssistLower && recentAssistLower.includes(tl)) return false;
        return true;
    });
    const novelRoots = collapsePredicateRoots(novelPredicates)
        .filter(r => !/^(?:下周|上周|这周|本周|下个月|上个月|今年|去年|明年|周末)$/.test(r));
    const totalDocs = Number(lexicalIndex?.stats?.().documents) || 0;
    const hasNovelUnseenRoot = Boolean(
        lexicalIndex
        && totalDocs >= 5
        && typeof lexicalIndex.termDocumentFrequency === 'function'
        && novelRoots.some(r => Number(lexicalIndex.termDocumentFrequency(r) || 0) === 0 && !(lexicalIndex.hasSubstringMatch?.(r))),
    );
    const hasNovelLatinProper = (() => {
        const stopLatin = /^(?:the|and|for|with|from|into|onto|about|that|this|these|those|there|here|then|back|now|still|what|which|who|where|when|why|how|did|does|was|were|have|has|had|can|could|will|would|should|you|your|she|her|him|his|they|them|their|not|are|but|out|all|one|too|very|just|again|before|after|long|work|made)$/i;
        for (const m of text.matchAll(/\b([A-Za-z][A-Za-z0-9_-]{2,})\b/g)) {
            const low = String(m[1] || '').toLowerCase();
            if (stopLatin.test(low)) continue;
            if (threadEntNames.has(low) || (recentAssistLower && recentAssistLower.includes(low))) continue;
            return true;
        }
        return false;
    })();
    const isBodyMarkFollowUp = !hasQuestion && BODY_MARK_CUE_RE.test(text);
    const isSelfContainedNewTopic = !sharesThreadAnchor && !isBodyMarkFollowUp && (
        hasDistinctNewSpecificEntity
        || (predInfo.hasSpecificEventAssertion && novelPredicates.length >= 1)
        || (hasQuestion && hasNovelUnseenRoot)
        || hasNovelLatinProper
        || (hasQuestion && novelRoots.length >= 2)
    );
    if (hasActive && !isSelfContainedNewTopic && (sharesThreadAnchor || ANAPHORA_OR_FOLLOWUP_CUE_RE.test(text))) {
        return 'grounded_continuation';
    }

    // 5. Fresh topic or competing thread (does NOT immediately wipe active threads unless it's a real transition).
    return 'fresh_or_competing';
}

export function createSceneContinuityStore() {
    const byState = new WeakMap(); // state -> Map<scopeKey, bucket>
    const pendingByState = new WeakMap(); // state -> pendingUpdate

    function createEmptyBucket(chatLen = 0, historyAnchor = '') {
        return {
            lastChatLen: chatLen,
            lastHistoryAnchor: historyAnchor,
            lastReplyFloor: -1,
            lastReplySwipeId: 0,
            lastReplyHash: '',
            prevSnapshot: null,
            threads: [],
        };
    }

    function getBucket(state, scopeKey, { chatLen = 0, historyAnchor = '', liveChat = null } = {}) {
        if (!state || typeof state !== 'object') return null;
        let stateMap = byState.get(state);
        if (!stateMap) {
            stateMap = new Map();
            byState.set(state, stateMap);
        }
        let bucket = stateMap.get(scopeKey);
        if (!bucket) {
            bucket = createEmptyBucket(chatLen, historyAnchor);
            stateMap.set(scopeKey, bucket);
            while (stateMap.size > MAX_SCOPE_BUCKETS) {
                const oldest = stateMap.keys().next().value;
                stateMap.delete(oldest);
            }
            return bucket;
        }
        let replySwipedOrEdited = false;
        if (liveChat && bucket.lastReplyFloor >= 0) {
            const info = inspectReplyAt(liveChat, bucket.lastReplyFloor);
            if (!info || info.swipeId !== bucket.lastReplySwipeId || (bucket.lastReplyHash && info.textHash !== bucket.lastReplyHash)) {
                replySwipedOrEdited = true;
            }
        }
        if (replySwipedOrEdited
            || chatLen < bucket.lastChatLen
            || (chatLen === bucket.lastChatLen && historyAnchor && bucket.lastHistoryAnchor && historyAnchor !== bucket.lastHistoryAnchor)) {
            bucket.threads = [];
            bucket.lastChatLen = chatLen;
            bucket.lastHistoryAnchor = historyAnchor;
            bucket.lastReplyFloor = -1;
            bucket.lastReplySwipeId = 0;
            bucket.lastReplyHash = '';
        }
        return bucket;
    }

    function clearState(state) {
        if (state && typeof state === 'object') {
            byState.delete(state);
            pendingByState.delete(state);
        }
    }

    function discardPendingTurn(state) {
        if (state && typeof state === 'object') pendingByState.delete(state);
    }

    function rollbackTurnForRetry(state, { scopeKey = '', chatLen = null } = {}) {
        discardPendingTurn(state);
        if (!state || typeof state !== 'object') return false;
        const stateMap = byState.get(state);
        if (!stateMap || !stateMap.size) return false;
        let rolledBack = false;
        const targets = scopeKey && stateMap.has(scopeKey)
            ? [stateMap.get(scopeKey)]
            : [...stateMap.values()];
        for (const bucket of targets) {
            if (!bucket?.prevSnapshot) continue;
            if (chatLen !== null && Number.isInteger(Number(chatLen))) {
                const effLen = Number(chatLen);
                if (bucket.lastChatLen < effLen && bucket.lastReplyFloor < effLen) continue;
            }
            const snap = bucket.prevSnapshot;
            bucket.lastChatLen = snap.lastChatLen;
            bucket.lastHistoryAnchor = snap.lastHistoryAnchor;
            bucket.lastReplyFloor = snap.lastReplyFloor;
            bucket.lastReplySwipeId = snap.lastReplySwipeId;
            bucket.lastReplyHash = snap.lastReplyHash;
            bucket.threads = Array.isArray(snap.threads) ? snap.threads.map(t => ({ ...t })) : [];
            bucket.prevSnapshot = null;
            rolledBack = true;
        }
        return rolledBack;
    }

    /**
     * Validates and prunes stale/deleted/out-of-scope/rejected references from active threads.
     * Ensures invalid floors or user-rejected overlay links NEVER survive into recall.
     */
    function pruneInvalidThreads(threads = [], { chatLen = 0, turnScope = null, overlay = null } = {}) {
        const rejectedMap = overlay?.rejectedLinks && typeof overlay.rejectedLinks === 'object' ? overlay.rejectedLinks : null;
        const validEvents = overlay?.events && typeof overlay.events === 'object' ? overlay.events : null;
        const liveThreads = [];
        for (const t of threads) {
            if (!t) continue;
            // Drop threads that have gone idle too long (> 4 turns) or sat in digression too long (> 2 turns).
            if ((t.idleTurns || 0) > 4 || (t.digressionTurns || 0) > 2) continue;
            const validFloors = (t.sourceFloors || []).filter(fl =>
                Number.isInteger(fl)
                && fl >= 0
                && fl < chatLen
                && (!turnScope || turnScope.isFloorInLiveScope(fl)),
            );
            const validEventIds = (t.confirmedEventIds || []).filter(evId => {
                if (!validEvents || !validEvents[evId]) return false;
                if (rejectedMap) {
                    const ev = validEvents[evId];
                    const keys = (ev.sources || []).map(s => s.summaryKey).filter(Boolean);
                    if (keys.length && keys.every(k => Object.keys(rejectedMap).some(rk => rk.includes(k)))) return false;
                }
                return true;
            });
            const hasAnchor = (t.anchorEntities?.length || 0) > 0 || (t.topicTerms?.length || 0) > 0 || validEventIds.length > 0;
            if (!hasAnchor) continue;
            liveThreads.push({
                ...t,
                sourceFloors: validFloors.slice(-6),
                confirmedEventIds: validEventIds.slice(0, 4),
            });
            if (liveThreads.length >= MAX_ACTIVE_SCENE_THREADS) break;
        }
        return liveThreads;
    }

    /**
     * Rebuilds lightweight scene anchor references ONLY from committed recent visible chat turns
     * (used cleanly after page reload or on the first turn of an active scene — NEVER from prior injected text!).
     * Walks newest-to-oldest and stops at scene/activity boundaries so an unrelated earlier daily turn
     * cannot crowd out or hijack a fresh scene in the immediately preceding turn.
     */
    function deriveThreadsFromCommittedRecentChat({
        recentCommittedLines = [],
        chatLen = 0,
        scopedFacts = null,
        sceneEntities = [],
        participantNames = [],
        lexicalIndex = null,
    } = {}) {
        const lines = (Array.isArray(recentCommittedLines) ? recentCommittedLines : [])
            .map(l => stripQueryNoise(String(l || '')).clean)
            .filter(Boolean);
        if (!lines.length) return [];

        const ignoreNames = (Array.isArray(participantNames) ? participantNames : [])
            .map(n => String(n || '').trim())
            .filter(n => n.length >= 2);
        const ignoreNameSet = new Set(ignoreNames.map(n => n.toLowerCase()));
        const filterNonParticipant = arr => arr.filter(t => !ignoreNameSet.has(String(t || '').toLowerCase()));

        const PASSIVE_WAIT_LINE_RE = /^(?:[我她他])?(?:静静|默默|轻轻|缓缓|只是|抬头|抬起头|低头|低下头|看着[他她你]|望着[他她你]|盯着[他她你]|笑了笑|轻笑|点点头|点头|摇摇头|摇头|沉默|没有说话|没有出声|没有念出声|喘着气(?:点点头|点头)|仍然?等着[他她你]的?(?:回应|回答|回复)|对方没有立刻作答|周围一片安静|……)[\u4e00-\u9fff，,、。…\s]{0,20}$/;
        const analyzeLine = txt => {
            const ents = extractStructuredEntities(txt, scopedFacts, sceneEntities, lexicalIndex);
            const specificEnts = ents.filter(e => !e.isHighFreq && !ignoreNameSet.has(String(e.name || '').toLowerCase())).map(e => e.name);
            const objTerms = extractSceneObjectTerms(txt, lexicalIndex);
            const entityMask = [...ents.map(e => e.name), ...ignoreNames];
            const rareTerms = filterNonParticipant(extractRareGroundedTerms(txt, entityMask, lexicalIndex, 4));
            const predTerms = filterNonParticipant(extractConcretePredicateTerms(txt, entityMask).terms || []);
            const tokens = new Set(
                [...specificEnts, ...objTerms, ...rareTerms, ...predTerms]
                    .map(t => normalizeLexicalText(t))
                    .filter(t => t.length >= 2 && !GENERIC_SCENE_STOP_RE.test(t)),
            );
            const hasConcreteAnchor = specificEnts.length > 0 || objTerms.length > 0 || rareTerms.length > 0;
            // Even when a brand-new scene turn contains NO indexed entities or preset object nouns
            // (e.g. a natural dialogue/action transition like "Hitomi单膝跪下，轻声说：「嫁给我好吗？」"
            // or "顾安推门冲进来喊道：「我找到失踪的弟弟了！」"), treat it as establishing a new scene boundary
            // so backward traversal NEVER tunnels through it into an unrelated earlier daily/rare turn!
            const hasQuotedDialogue = /[「『“"][^「」『』“”"]{2,}[」』”"]/.test(txt);
            const isPassiveReactionOrWait = SHORT_EMOTIONAL_REACTION_RE.test(txt)
                || PASSIVE_WAIT_LINE_RE.test(txt)
                || (!hasQuotedDialogue && meaningful(txt).length < 10 && !hasConcreteAnchor);
            const isSubstantiveSceneLine = !isPassiveReactionOrWait && (
                hasConcreteAnchor
                || hasQuotedDialogue
                || (meaningful(txt).length >= 10 && tokens.size >= 2)
            );
            return {
                txt,
                specificEnts,
                objTerms,
                rareTerms,
                tokens,
                hasConcreteAnchor,
                isSubstantiveSceneLine,
            };
        };

        // Walk backward newest-to-oldest (up to 4 committed turns), stopping at real time/work/daily boundaries
        // OR when an earlier turn shares zero non-participant topic/object/predicate overlap with a newer
        // turn that ALREADY establishes a concrete or substantive scene!
        const collected = [];
        const activeSceneTokens = new Set();
        let hasConcreteNewerScene = false;
        const startIdx = lines.length - 1;
        const minIdx = Math.max(0, lines.length - 4);
        for (let i = startIdx; i >= minIdx; i -= 1) {
            const txt = lines[i];
            if (REAL_TIME_OR_WORK_SHIFT_RE.test(txt) || EXPLICIT_RELEASE_RE.test(txt)) {
                break;
            }
            if (DAILY_CHORE_RE.test(txt)) {
                break;
            }
            const info = analyzeLine(txt);
            if (hasConcreteNewerScene) {
                let sharesTopic = false;
                for (const tok of info.tokens) {
                    if (activeSceneTokens.has(tok)) { sharesTopic = true; break; }
                    for (const at of activeSceneTokens) {
                        if (at.length >= 2 && tok.length >= 2 && (at.includes(tok) || tok.includes(at))) {
                            sharesTopic = true;
                            break;
                        }
                    }
                    if (sharesTopic) break;
                }
                if (!sharesTopic) {
                    break;
                }
            }
            collected.push(info); // newest first!
            for (const tok of info.tokens) activeSceneTokens.add(tok);
            if (info.hasConcreteAnchor || info.isSubstantiveSceneLine) hasConcreteNewerScene = true;
        }
        if (!collected.length) return [];

        // Preserve newest-first priority so fresh scene entities/objects always outrank older turns.
        const allSpecificEnts = [];
        const allObjTerms = [];
        const allRareTerms = [];
        for (const info of collected) {
            allSpecificEnts.push(...info.specificEnts);
            allObjTerms.push(...info.objTerms);
            allRareTerms.push(...info.rareTerms);
        }
        const anchorEntities = uniqueShortList(
            [
                ...allSpecificEnts,
                ...allObjTerms,
                ...((allSpecificEnts.length === 0 && allObjTerms.length === 0) ? allRareTerms.slice(0, 2) : []),
            ],
            4,
        );
        const topicTerms = uniqueShortList([...allObjTerms, ...allRareTerms], 5);
        // Only bootstrap a derived scene thread from committed recent chat when backed by at least one real
        // specific entity, concrete scene object, or corpus-grounded rare term!
        if (!anchorEntities.length) return [];

        // Keep ONLY committed non-emotional anchor snippet (<= 48 chars) from the newest substantive scene turn.
        const anchorInfo = collected.find(c => !SHORT_EMOTIONAL_REACTION_RE.test(c.txt) && c.hasConcreteAnchor && meaningful(c.txt).length >= 4)
            || collected.find(c => !SHORT_EMOTIONAL_REACTION_RE.test(c.txt) && meaningful(c.txt).length >= 4)
            || collected[0];
        return [{
            threadKey: `scene:${normalizeLexicalText((anchorEntities[0] || topicTerms[0] || 'active')).slice(0, 24)}`,
            anchorEntities,
            topicTerms,
            sourceFloors: [],
            confirmedEventIds: [],
            anchorSnippet: anchorInfo.txt.slice(0, 48),
            lastActiveChatLen: chatLen,
            idleTurns: 0,
            digressionTurns: 0,
            location: '',
            sourceProvenance: 'committed_story',
        }];
    }

    function applyPendingCommit(state, scopeKey, { chatLen = 0, liveChat = null } = {}) {
        const pending = pendingByState.get(state);
        if (!pending) return;
        pendingByState.delete(state);
        const replyInfo = inspectReplyAt(liveChat, pending.chatLen);
        const replyWasSwiped = Boolean(replyInfo && replyInfo.swipeId > 0);
        if (pending.scopeKey === scopeKey && chatLen > pending.chatLen && !replyWasSwiped) {
            commitRecord({ ...pending, liveChat });
        } else if (replyWasSwiped) {
            const stMap = byState.get(state);
            const b = stMap?.get(scopeKey);
            if (b) b.threads = [];
        }
    }

    function commitRecord({
        state,
        scopeKey = '',
        chatLen = 0,
        historyAnchor = '',
        liveChat = null,
        threads = [],
    } = {}) {
        if (!state || !scopeKey) return;
        const bucket = getBucket(state, scopeKey, { chatLen, historyAnchor, liveChat });
        if (!bucket) return;
        bucket.prevSnapshot = {
            lastChatLen: bucket.lastChatLen,
            lastHistoryAnchor: bucket.lastHistoryAnchor,
            lastReplyFloor: bucket.lastReplyFloor,
            lastReplySwipeId: bucket.lastReplySwipeId,
            lastReplyHash: bucket.lastReplyHash,
            threads: Array.isArray(bucket.threads) ? bucket.threads.map(t => ({ ...t })) : [],
        };
        bucket.lastChatLen = chatLen;
        bucket.lastHistoryAnchor = historyAnchor;
        const replyInfo = inspectReplyAt(liveChat, chatLen);
        if (replyInfo) {
            bucket.lastReplyFloor = chatLen;
            bucket.lastReplySwipeId = replyInfo.swipeId;
            bucket.lastReplyHash = replyInfo.textHash;
        } else {
            bucket.lastReplyFloor = -1;
            bucket.lastReplySwipeId = 0;
            bucket.lastReplyHash = '';
        }
        bucket.threads = Array.isArray(threads) ? threads.slice(0, MAX_ACTIVE_SCENE_THREADS) : [];
    }

    function commitPendingTurn(state, { liveChat = null } = {}) {
        if (!state || !pendingByState.has(state)) return false;
        const pending = pendingByState.get(state);
        pendingByState.delete(state);
        if (!pending) return false;
        commitRecord({ ...pending, liveChat });
        return true;
    }

    function stageTurn(payload) {
        if (!payload?.state || payload.isExplicit) return;
        pendingByState.set(payload.state, {
            ...payload,
            threads: Array.isArray(payload.threads) ? payload.threads.slice(0, MAX_ACTIVE_SCENE_THREADS) : [],
        });
    }

    /**
     * Evaluates continuous scene state for the current turn BEFORE query understanding & retrieval.
     * Returns lightweight verified anchor hints (0 fixed injection slots, 0 fabricated facts).
     */
    function evaluateTurnContinuity({
        state,
        scopeKey = '',
        chatLen = 0,
        historyAnchor = '',
        liveChat = null,
        recentUserLines = [],
        recentBeforeLines = [],
        scopedFacts = null,
        sceneEntities = [],
        participantNames = [],
        overlay = null,
        turnScope = null,
        lexicalIndex = null,
        isExplicit = false,
        previewOnly = false,
        enabled = true,
    } = {}) {
        const emptyResult = {
            enabled: Boolean(enabled),
            active: false,
            discourseType: 'none',
            preservedThreads: [],
            nextThreads: [],
            bridgeEntities: [],
            bridgeTerms: [],
            bridgeTopicText: '',
            suppressHeavyDump: false,
            releasedReason: '',
        };
        if (!enabled || !state || isExplicit) return emptyResult;

        if (!previewOnly) {
            applyPendingCommit(state, scopeKey, { chatLen, liveChat });
        }
        const bucket = previewOnly
            ? (byState.get(state)?.get(scopeKey) || createEmptyBucket(chatLen, historyAnchor))
            : getBucket(state, scopeKey, { chatLen, historyAnchor, liveChat });
        if (!bucket) return emptyResult;

        let activeThreads = pruneInvalidThreads(bucket.threads, { chatLen, turnScope, overlay });

        // Cold/reloaded bucket: derive lightweight scene anchors strictly from committed recent chat turns!
        if (!activeThreads.length) {
            const committedPool = [
                ...(Array.isArray(recentBeforeLines) ? recentBeforeLines.slice(-4) : []),
                ...(Array.isArray(recentUserLines) && recentUserLines.length > 1 ? recentUserLines.slice(0, -1) : []),
            ];
            activeThreads = deriveThreadsFromCommittedRecentChat({
                recentCommittedLines: committedPool,
                chatLen,
                scopedFacts,
                sceneEntities,
                participantNames,
                lexicalIndex,
            });
        }

        const ignoreNames = (Array.isArray(participantNames) ? participantNames : [])
            .map(n => String(n || '').trim())
            .filter(n => n.length >= 2);
        const ignoreNameSet = new Set(ignoreNames.map(n => n.toLowerCase()));
        const filterNonParticipant = arr => arr.filter(t => !ignoreNameSet.has(String(t || '').toLowerCase()));

        const rawPrimary = Array.isArray(recentUserLines) && recentUserLines.length
            ? String(recentUserLines[recentUserLines.length - 1] || '')
            : '';
        const primaryClean = stripQueryNoise(rawPrimary).clean;
        const recentAssistantClean = Array.isArray(recentBeforeLines) && recentBeforeLines.length
            ? stripQueryNoise(String(recentBeforeLines[recentBeforeLines.length - 1] || '')).clean
            : '';
        const primaryEntities = extractStructuredEntities(primaryClean, scopedFacts, sceneEntities, lexicalIndex);
        const curObjTerms = extractSceneObjectTerms(primaryClean, lexicalIndex);

        // Also inspect the immediately preceding committed assistant turn so newly named objects/entities
        // introduced by the scene narration (e.g. holding up a specific ring/letter/item right before an
        // anaphoric user question) refresh the active thread ahead of stale earlier terms.
        const assistIsDailyOrShift = Boolean(
            recentAssistantClean
            && (REAL_TIME_OR_WORK_SHIFT_RE.test(recentAssistantClean) || DAILY_CHORE_RE.test(recentAssistantClean)),
        );
        const assistEntities = (recentAssistantClean && !assistIsDailyOrShift)
            ? extractStructuredEntities(recentAssistantClean, scopedFacts, sceneEntities, lexicalIndex)
            : [];
        const assistObjTerms = (recentAssistantClean && !assistIsDailyOrShift)
            ? extractSceneObjectTerms(recentAssistantClean, lexicalIndex)
            : [];
        const assistSpecificEnts = assistEntities
            .filter(e => !e.isHighFreq && !ignoreNameSet.has(String(e.name || '').toLowerCase()))
            .map(e => e.name);
        const assistRareTerms = (recentAssistantClean && !assistIsDailyOrShift && !assistSpecificEnts.length && !assistObjTerms.length)
            ? filterNonParticipant(extractRareGroundedTerms(recentAssistantClean, [...assistEntities.map(e => e.name), ...ignoreNames], lexicalIndex, 3))
            : [];
        const assistAnchorEntities = uniqueShortList([...assistSpecificEnts, ...assistObjTerms], 3);
        const assistTopicTerms = uniqueShortList([...assistObjTerms, ...assistRareTerms], 3);

        const discourseType = classifyTurnDiscourse(primaryClean, {
            activeThreads,
            primaryEntities,
            curObjTerms,
            recentAssistantClean,
            lexicalIndex,
            topicSwitched: false,
        });

        // Case 1: Real scene transition -> immediately release all old scene threads!
        if (discourseType === 'real_scene_transition') {
            return {
                ...emptyResult,
                discourseType,
                nextThreads: [],
                releasedReason: 'real_scene_transition',
            };
        }

        // Derive any fresh committed anchors from the CURRENT turn (for multi-thread tracking & next turn!).
        const curRareTerms = filterNonParticipant(extractRareGroundedTerms(primaryClean, [...primaryEntities.map(e => e.name), ...ignoreNames], lexicalIndex, 4));
        const curSpecificEnts = primaryEntities.filter(e => !e.isHighFreq && !ignoreNameSet.has(String(e.name || '').toLowerCase())).map(e => e.name);
        const curAnchorEntities = uniqueShortList([...curSpecificEnts, ...curObjTerms], 4);
        const curTopicTerms = uniqueShortList([...curObjTerms, ...curRareTerms], 5);
        const curHasNewAnchor = curAnchorEntities.length > 0 || curTopicTerms.length > 0;

        // Build nextThreads cleanly without mutating live bucket until generation commits!
        const nextThreads = activeThreads.map(t => ({ ...t }));

        if (discourseType === 'brief_digression') {
            // Keep active scene thread(s) dormant across brief interruption (e.g. phone call), NEVER forcing old scene injection on this turn!
            for (const t of nextThreads) {
                t.digressionTurns = (t.digressionTurns || 0) + 1;
                t.idleTurns = (t.idleTurns || 0) + 1;
            }
            return {
                ...emptyResult,
                active: false,
                discourseType,
                preservedThreads: activeThreads,
                nextThreads: pruneInvalidThreads(nextThreads, { chatLen, turnScope, overlay }),
                releasedReason: '',
            };
        }

        // Pick the best matching active thread instead of blindly pinning index 0 (prevents a transient
        // side-character question from hijacking the primary object/scene thread on subsequent turns!).
        const selectBestThreadIndex = threadsList => {
            if (!Array.isArray(threadsList) || threadsList.length <= 1) return 0;
            const pLower = primaryClean.toLowerCase();
            const aLower = recentAssistantClean.toLowerCase();
            const curSet = new Set([...curAnchorEntities, ...curTopicTerms].map(s => String(s || '').toLowerCase()).filter(s => s.length >= 2));
            let bestIdx = 0;
            let bestScore = -Infinity;
            for (let i = 0; i < threadsList.length; i += 1) {
                const t = threadsList[i];
                if (!t) continue;
                const anchors = [...(t.anchorEntities || []), ...(t.topicTerms || [])].map(s => String(s || '').toLowerCase()).filter(s => s.length >= 2);
                let sc = -i * 0.15;
                let directHits = 0;
                for (const a of anchors) {
                    if (curSet.has(a) || (pLower && pLower.includes(a))) { sc += 4; directHits += 1; }
                    else if (aLower && aLower.includes(a)) { sc += 1.5; }
                }
                // When current turn has no explicit person/thread match, prefer durable object/topic threads over transient single-turn mentions.
                if (directHits === 0 && (t.topicTerms?.length || 0) > 0) sc += 0.8;
                if (sc > bestScore) { bestScore = sc; bestIdx = i; }
            }
            return bestIdx;
        };

        if (discourseType === 'neutral_ambient_action') {
            return {
                ...emptyResult,
                active: false,
                discourseType,
                preservedThreads: activeThreads,
                nextThreads: pruneInvalidThreads(nextThreads, { chatLen, turnScope, overlay }),
                suppressHeavyDump: true,
            };
        }

        if (discourseType === 'short_reaction_or_silence') {
            // Preserve active scene thread so next follow-up stays grounded, while preventing heavy multi-floor dump!
            const bestIdx = selectBestThreadIndex(nextThreads);
            if (bestIdx > 0 && nextThreads[bestIdx]) {
                const [promoted] = nextThreads.splice(bestIdx, 1);
                nextThreads.unshift(promoted);
            }
            for (const t of nextThreads) {
                t.lastActiveChatLen = chatLen;
                t.digressionTurns = 0;
            }
            const top = nextThreads[0] || null;
            return {
                ...emptyResult,
                active: Boolean(top),
                discourseType,
                preservedThreads: activeThreads,
                nextThreads: pruneInvalidThreads(nextThreads, { chatLen, turnScope, overlay }),
                bridgeEntities: top ? [...(top.anchorEntities || [])] : [],
                bridgeTerms: top ? [...(top.topicTerms || [])] : [],
                bridgeTopicText: top?.anchorSnippet || '',
                suppressHeavyDump: true,
            };
        }

        if (discourseType === 'location_shift_continuation' || discourseType === 'grounded_continuation') {
            const bestIdx = selectBestThreadIndex(nextThreads);
            if (bestIdx > 0 && nextThreads[bestIdx]) {
                const [promoted] = nextThreads.splice(bestIdx, 1);
                nextThreads.unshift(promoted);
            }
            const top = nextThreads[0] || null;
            if (top) {
                top.lastActiveChatLen = chatLen;
                top.idleTurns = 0;
                top.digressionTurns = 0;
                // Prioritize newly introduced user or immediate-assistant anchors ahead of stale older terms
                // so a concrete object named right before an anaphoric follow-up leads the active thread!
                const freshAnchors = uniqueShortList([...curAnchorEntities, ...assistAnchorEntities], 4);
                const freshTopics = uniqueShortList([...curTopicTerms, ...assistTopicTerms], 5);
                if (freshAnchors.length) {
                    top.anchorEntities = uniqueShortList([...freshAnchors, ...(top.anchorEntities || [])], 4);
                }
                if (freshTopics.length) {
                    top.topicTerms = uniqueShortList([...freshTopics, ...(top.topicTerms || [])], 5);
                }
                if (assistAnchorEntities.length && recentAssistantClean.length >= 4) {
                    top.anchorSnippet = recentAssistantClean.slice(0, 48);
                }
                for (let i = 1; i < nextThreads.length; i += 1) {
                    nextThreads[i].idleTurns = (nextThreads[i].idleTurns || 0) + 1;
                }
            } else if (curHasNewAnchor || assistAnchorEntities.length) {
                const seedAnchors = uniqueShortList([...curAnchorEntities, ...assistAnchorEntities], 4);
                const seedTopics = uniqueShortList([...curTopicTerms, ...assistTopicTerms], 5);
                nextThreads.unshift({
                    threadKey: `scene:${normalizeLexicalText(seedAnchors[0] || seedTopics[0]).slice(0, 24)}`,
                    anchorEntities: seedAnchors,
                    topicTerms: seedTopics,
                    sourceFloors: [],
                    confirmedEventIds: [],
                    anchorSnippet: (assistAnchorEntities.length ? recentAssistantClean : primaryClean).slice(0, 48),
                    lastActiveChatLen: chatLen,
                    idleTurns: 0,
                    digressionTurns: 0,
                    location: '',
                    sourceProvenance: 'committed_story',
                });
            }
            const lead = nextThreads[0] || activeThreads[0] || null;
            // When the immediate assistant turn introduced a concrete object/entity right before an anaphoric
            // user question (zero explicit primary entities), lead with those fresh direct anchors rather than
            // letting older Turn-1 terms dominate bridgeTerms.
            const directAssistFocus = Boolean(
                assistAnchorEntities.length > 0
                && curAnchorEntities.length === 0
                && ANAPHORA_OR_FOLLOWUP_CUE_RE.test(primaryClean),
            );
            const outBridgeEntities = directAssistFocus
                ? uniqueShortList([...assistAnchorEntities, ...(lead?.anchorEntities || []).slice(0, 1)], 3)
                : (lead ? [...(lead.anchorEntities || [])] : []);
            const outBridgeTerms = directAssistFocus
                ? uniqueShortList([...assistTopicTerms, ...(lead?.topicTerms || []).slice(0, 1)], 3)
                : (lead ? [...(lead.topicTerms || [])] : []);
            return {
                ...emptyResult,
                active: Boolean(lead),
                discourseType,
                preservedThreads: activeThreads,
                nextThreads: pruneInvalidThreads(nextThreads, { chatLen, turnScope, overlay }),
                bridgeEntities: outBridgeEntities,
                bridgeTerms: outBridgeTerms,
                bridgeTopicText: lead?.anchorSnippet || '',
                suppressHeavyDump: false,
            };
        }

        // Case 5: Fresh or competing thread — add as top competing thread (max 3), aging untouched older threads so
        // sustained new story cleanly evicts old scenes without blocking brief side threads!
        for (const t of nextThreads) {
            t.idleTurns = (t.idleTurns || 0) + 1;
        }
        if (curHasNewAnchor) {
            const newKey = `scene:${normalizeLexicalText(curAnchorEntities[0] || curTopicTerms[0]).slice(0, 24)}`;
            const existingIdx = nextThreads.findIndex(t => t.threadKey === newKey);
            if (existingIdx >= 0) {
                const [found] = nextThreads.splice(existingIdx, 1);
                found.idleTurns = 0;
                found.digressionTurns = 0;
                found.lastActiveChatLen = chatLen;
                found.anchorEntities = uniqueShortList([...curAnchorEntities, ...(found.anchorEntities || [])], 4);
                found.topicTerms = uniqueShortList([...curTopicTerms, ...(found.topicTerms || [])], 5);
                nextThreads.unshift(found);
            } else {
                nextThreads.unshift({
                    threadKey: newKey,
                    anchorEntities: curAnchorEntities,
                    topicTerms: curTopicTerms,
                    sourceFloors: [],
                    confirmedEventIds: [],
                    anchorSnippet: primaryClean.slice(0, 48),
                    lastActiveChatLen: chatLen,
                    idleTurns: 0,
                    digressionTurns: 0,
                    location: '',
                    sourceProvenance: 'committed_story',
                });
            }
        }
        return {
            ...emptyResult,
            active: false,
            discourseType,
            preservedThreads: activeThreads,
            nextThreads: pruneInvalidThreads(nextThreads, { chatLen, turnScope, overlay }),
        };
    }

    return {
        evaluateTurnContinuity,
        stageTurn,
        commitPendingTurn,
        discardPendingTurn,
        rollbackTurnForRetry,
        clearState,
    };
}

/**
 * Traceable Temporal State Evolution Ledger (Phase 3B).
 *
 * Builds an evidence-backed, per-(entity, attribute) state evolution chain directly from:
 *   1. Existing `scopedFacts` (`cards`, `asOf`, `timeline`, `milestones`, `conflicts`, `userFields`) —
 *      ZERO contradictory second fact database;
 *   2. Valid scoped candidate prose records (cached per `(floor, textHash)` so 20k-floor chats
 *      stay O(K) per turn with zero full-history scans and instant recomputation on edit/delete/swipe).
 *
 * Pure: no DOM, no host, no persistence, 0 LLM requests.
 */
import {
    allCardMilestones,
    clip,
    effectiveFieldConfidence,
    effectiveFieldValue,
    effectiveMilestoneText,
    effectiveRelationshipState,
    effectiveThreadStatus,
    effectiveTimelineFrom,
    effectiveTimelineTo,
    factFields,
    hearsayMarker,
    isTimelineItemActive,
    normalizeName,
    storyOrder,
} from '../facts/model.js';
import { extractStoryTimeFromText } from '../facts/scene-frame.js';
import { getHash } from '../shared/text.js';
import { parseStoryTimeRank, compareStoryTimeRanks } from './query-intent.js';
import {
    analyzeProseEpistemicProfile,
    classifyEvidenceRelation,
    EVIDENCE_RELATIONS,
    FACT_NATURES,
    isAllowedForPerspective,
} from './conflict-epistemic.js';

const escapeRegExp = v => String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// --- General Item Lifecycle Extraction Patterns ---
const ITEM_TEMP_INSPECT_RE = /(?:递给|递予|交给|交予|借给|拿给)[^，,。！？!?；;\n]{0,12}(?:看|瞧|端详|端看|鉴赏|验看|一观|一眼|翻看|试戴|观摩)/;
const ITEM_DESTROY_RE = /(?:烧毁|烧成灰|焚毁|摔碎|摔成碎片|摔得粉碎|砸碎|折断|断成两截|毁坏|毁于大火|彻底毁掉|销毁|熔毁|撕毁作废|撕毁|沉入海底无法找回|化为齑粉|化为废墟|\b(?:destroyed|burned|shattered|smashed)\b)/i;
const ITEM_DAMAGE_RE = /(?:损坏|损毁|裂开|出现裂纹|摔出裂[纹痕]|轧裂|破损|缺了一角|生锈|受损|断裂|碎裂|劈成两半|一分为二|受潮|\b(?:damaged|cracked|broken)\b)/i;
const ITEM_REPAIR_RE = /(?:修好|修复|修补|补好|重新焊接|恢复完好|修补完毕|重新拼接|重合完好|重合完整|重新凑齐|凑齐|缝补加固完好|完好无损重回|完好无损|\b(?:repaired|fixed|restored)\b)/i;
const ITEM_LOSE_RE = /(?:遗失|弄丢|丢失|漂丢进?|丢进|落入|沉入|坠海|冲走|遗忘在|不知所踪|不翼而飞|下落不明|掉进|滑落|丢在|不见了|找不到了|失踪了|不知去向|去向不明|被[^，,。！？!?]{1,6}(?:偷走|抢走|卷进)|\b(?:lost|missing|dropped\s+into)\b)/i;
const ITEM_FIND_RE = /(?:捡起|捡走|捡到|拾起|拾到|找回|找到|搜出|摸出|翻出|重新发现|拾得|\b(?:found|picked\s+up|recovered)\b)/i;
const ITEM_PAWN_RE = /(?:典当给了?|暂押(?:在|给)了?|抵押给了?)([^，,。！？!?；;\n]{1,14})/;
const ITEM_REDEEM_RE = /(?:赎回了?|赎走了?)/;
const ITEM_STORE_RE = /(?:锁进了?|锁在了?|锁回了?|锁入了?|放进了?|放在了?|放回了?|藏进了?|藏在了?|藏好了?|藏入了?|存放在了?|存进了?|收进了?|收入了?|压在了?|埋在了?|挂在了?|寄存在了?|转移到了?|沉入了?|带去了?|留在了?|留在|夹在)([^，,。！？!?；;\n]{2,18})/;
const ITEM_LEND_RE = /(?:借给|借予|暂借给?|转借给?|借用|暂由|先借给|借了[^，,。！？!?；;\n]{0,8}给)([^，,。！？!?；;\n]{1,14})/;
const ITEM_RETURN_RE = /(?:还给|交还给?|归还给?|退还给?|退回给?|物归原主|还了回去|放回原处|收回|拿回|取回)([^，,。！？!?；;\n]{0,14})/;
const ITEM_GIFT_TRANSFER_RE = /(?:赠予|赠给|赠送给?|送给|转赠给?|转交给?|移交给?|上交给?|交给|交予|交到|托付给?|交付给?|让给|留给|卖给|抵给|转手(?:给|交给?)|传给|赐予|赐给|递给)([^，,。！？!?；;\n]{1,14})/;
const ITEM_BY_HOLDER_RE = /由([\u4e00-\u9fa5A-Za-z]{2,8}?)(?:收着|保管|保存|持有|看管|拿着)/;
const ITEM_ACQUIRE_HOLD_RE = /(?:获得|拿到|得到|取出|买下|买了|购得|购入|定做|打造|打制|领到|领了|继承|接过|收下|收好|夺走|抢走|偷走|拿走|带走|拿着|持有|保管|留作自用|随身携带|贴身带着|贴身留着|贴身收藏|自己留着|戴着|佩戴|佩在|揣进|握着|摆在|摆放在|签下|立约)/;
const TIME_LOOP_RESET_RE = /(?:时间循环重置|循环重置|时间重置|时间倒流|重开一轮|时光倒流|重置回到|重回[^，,。！？!?]{1,8}掌心|重回[^，,。！？!?]{1,8}手中)/;

// --- General Relationship Evolution Patterns (Non-Mechanical Stability Guards!) ---
const REL_MINOR_QUARREL_RE = /(?:吵了一架|大吵一架|拌嘴|赌气|斗了几句气|争执|口角|斗嘴|冷着脸|小小争吵|闹了点别扭)/;
const REL_TEMP_DEPART_RE = /(?:暂别|暂时分别|先行离开|明日再见|过几天回来|出差|暂去|先走一步)/;
const REL_POLITE_TOUCH_RE = /(?:拍了拍肩|安慰地抱了一下|礼貌拥抱|轻拍肩膀|扶了一把)/;
const REL_BREAKUP_BETRAY_RE = /(?:彻底决裂|正式决裂|决裂|反目成仇|反目|折剑断义|背叛|断交|绝交|分手|解除婚约|退婚|恩断义绝|分道扬镳|形同陌路|翻脸成仇|一刀两断|敌对|成为死敌|沦为仇敌|冷笑拔刀)/;
const REL_RECONCILE_RE = /(?:和好|重归于好|破镜重圆|冰释前嫌|化解误会|误会解开|解除误会|言归于好|重修旧好|复合|重新结盟|恢复信任)/;
const REL_ALLY_INTIMATE_RE = /(?:结盟|结为同盟|正式合作|确立恋人|成为恋人|确立恋爱|相恋成为情侣|成为情侣|订婚|成婚|结婚|告白成功|心意相通|生死之交|结拜|定情)/;
const REL_ESTRANGE_COLD_RE = /(?:冷战|疏离|疏远|渐行渐远|互不理睬|不再往来|产生隔阂|心生嫌隙)/;
const REL_MISUNDERSTAND_RE = /(?:误会|误解|误以为[^，,。！？!?]{1,16}(?:背叛|出卖|害|骗|抢|偷|泄露)|产生误解|怀疑[^，,。！？!?]{1,12}出卖)/;
const REL_FIRST_MEET_RE = /(?:初识|初次见面|第一次见面|素不相识|陌生人|刚认识)/;
const REL_PEACEFUL_EX_RE = /(?:和平分手|友好分手|退回朋友|以朋友身份相处|继续做朋友)/;
const REL_FAKE_COUPLE_RE = /(?:假扮情侣|假装情侣|假扮恋人|卧底演戏|假扮夫妻)/;
const REL_TEMP_ALLIANCE_RE = /(?:暂时联手|临时联手|临时合作|暂时合作|共敌[^。]{0,12}(?:仍|事后|事毕))/;
const REL_ASYMMETRIC_RE = /(?:单方面原谅|单向原谅|拒绝和好|没有原谅|仍心怀芥蒂|耿耿于怀|尚未释怀)/;
const REL_ONE_SIDED_CRUSH_RE = /(?:单方面暗恋|单向暗恋|暗恋[^。]{0,18}(?:只把|当作普通))/;
const REL_TSUNDERE_GUARD_RE = /(?:嘴上[^，,。！？!?]{1,14}(?:冷声|赶人|别跟着)[^。]{0,20}(?:暗中|却)[^。]{0,16}(?:护着|挡下|保护))/;
const REL_BOND_INTACT_RE = /(?:仍是挚友|仍是好友|情分未断|未断)/;

// --- Other General Mutable State Patterns ---
const INJURY_RELAPSE_RE = /(?:旧伤崩裂|旧伤复发|再度受重伤|再次受重伤|再度受伤)/;
const INJURY_HURT_RE = /(?:旧伤崩裂|旧伤复发|再度受重伤|受了?重伤|受伤|中箭|中刀|中毒|身中剧毒|骨折|坠马断了|冻伤重伤|昏迷|不省人事|高烧|左臂骨折|右肩中弹|重创)/;
const INJURY_HEAL_RE = /(?:痊愈|伤愈|完全康复|康复|解毒|毒已解|余毒(?:彻底)?肃清|毫发无伤|并没有断臂|拆线|恢复如初|伤口愈合|苏醒|醒了过来|已无大碍)/;
const IDENTITY_CHANGE_RE = /(?:真实身份(?:其实)?是|原来(?:是|就是)|竟是|受雇(?:出任|担任)|入职(?:担任)?|重新复职(?:回任)?|复职(?:回任)?|卸任|辞去|辞职离开|辞职|升任|被封为|改任|转行(?:经营)?|暴露了?卧底身份|冒充|其实并不是|真实来历是)([^，,。！？!?；;\n]{0,20})/;
const RESIDENCE_MOVE_RE = /(?:搬到|搬去|搬进了?|迁居|定居(?:在|于)?|改住(?:在)?|移居|逃往|躲进|住进了?|再度离开[^，,。！？!?]{1,10}(?:前往|奔赴)|启程离开[^，,。！？!?]{1,10}(?:前往|奔赴|南下|北上)|乘船离开[^，,。！？!?]{1,10}|重新回到|回到|常驻|奔赴)([^，,。！？!?；;\n]{2,16})/;
const ORG_CHANGE_RE = /(?:加入(?:了)?|脱离(?:了)?|叛离(?:了)?|退出(?:了)?|被逐出|效忠于?|投靠(?:了)?)([^，,。！？!?；;\n]{2,16})/;

// --- Common Item/Entity Extraction when No Fact Cards Exist ---
const ITEM_NOUN_RE = /([^\s，,。！？!?；;：:"“”'‘’（）()【】\[\]把将给拿取带借还送丢偷藏留交找看对在的了着过是有和与跟向被由从到这那一某曾又却再仍还已刚正]{0,4}(?:钥匙|密匙|药匙|铜钥|玉佩|玉坠|玉牌|玉印|玉符|玉簪|玉珏|扳指|戒指|银戒|印章|印鉴|印盒|印箱|令牌|舵令|符牌|信物|怀表|匕首|短匕|短剑|短刀|佩剑|长剑|剑穗|手札|手记|日记|账本|账册|地契|金契|密信|密函|地图|卷轴|徽章|舵徽|吊坠|项链|发簪|耳坠|手镯|锦囊|药瓶|药碾|解药|护符|怀刀|铜镜|罗盘|星盘|银哨|铜哨|角哨|警哨|船票|车票|通行证|密钥卡|门禁卡|信号灯|航灯|矿灯|望远镜|指南针|档案袋|U盘|硬盘|契约|盒|匣|酒壶|茶盏|茶壶|算盘|铃铛|驼铃|梳子|折扇|镇纸|水囊|古砚|针匣|香炉|主帆|铜筒|雪参|书签|屏风|沙漏|铁箱|避水珠|六分仪|烟斗|短笛|戒尺))/g;
const QUALIFIER_STOP_RE = /^(?:一把|一枚|一块|一件|一只|一支|一柄|一盏|一架|一具|一对|一本|一份|那把|那枚|那块|那件|那柄|那盏|这把|这枚|这块|这件|这柄|这盏|他的|她的|我的|你的|那个|这个|将|把|给|拿|取|带|借|还|送|丢|偷|藏|留|交|找|看|对|在|的|了|着|过|是|有|和|与|把那|将那|把这|将这)+/;
const EVENT_INTRO_BOUNDARY_RE = /(?:都在议论|都在传|都在说|纷纷议论|纷纷传言|议论|传闻|谣传|传言|风传|流言|听说|据说|听闻|声称|谎称|发誓|断定|咬定|亲眼看见|亲眼目睹|亲眼见到|亲眼查证|亲眼查明|亲耳听到|看见|看到|目睹|发现|查证|查明|证实|确认|坚称|认为|以为|怀疑|提到|关于|起因是|真相是|那场|这场|当年那场|上次那场|所谓)/g;

const RECIPIENT_STOP_RE = /^(?:他|她|它|我|你|自己|本人|原处|原地|那里|这里|那边|这边|柜里|柜中|河里|海中|地上|桌上|手心|怀里|袖中|口袋|看|瞧|一眼)$/;

const proseObsCache = new Map();
const MAX_PROSE_OBS_CACHE = 800;

function trimProseCache() {
    while (proseObsCache.size > MAX_PROSE_OBS_CACHE) {
        const first = proseObsCache.keys().next().value;
        proseObsCache.delete(first);
    }
}

function cleanEntitySurface(raw = '') {
    let s = String(raw || '').trim();
    const splitMatch = s.match(/.*[把将的给拿取借还送丢偷藏交留]([^\s]{2,})$/);
    if (splitMatch && splitMatch[1]) s = splitMatch[1];
    s = s
        .replace(QUALIFIER_STOP_RE, '')
        .replace(/^(?:买下|购得|捡到|拾获|拾得|锁进|藏进|放进|收入|放入|进|入|出|从)/, '')
        .replace(/^[一二两三四五六七八九十]?[架只枚把件柄块颗串座根卷封张页本条副顶尊盏]/, '')
        .replace(/^[的了着过]+|[的了着过]+$/g, '')
        .trim();
    return s.length >= 2 ? s : '';
}

export function extractQueryItemNames(text = '') {
    const out = [];
    const seen = new Set();
    ITEM_NOUN_RE.lastIndex = 0;
    let m;
    while ((m = ITEM_NOUN_RE.exec(String(text || '')))) {
        const clean = cleanEntitySurface(m[1]);
        const norm = normalizeName(clean);
        if (clean.length >= 2 && norm && !seen.has(norm)) {
            seen.add(norm);
            out.push(clean);
        }
    }
    return out;
}

function cleanRecipient(raw = '', knownPeople = []) {
    const s = String(raw || '').trim().replace(/^[了着过的]+/, '');
    if (!s) return '';
    // Prefer known person match at start/inside span
    const sorted = [...knownPeople].filter(p => p.length >= 2).sort((a, b) => b.length - a.length);
    for (const p of sorted) {
        if (s.includes(p)) return p;
    }
    const token = s.match(/^([\u4e00-\u9fa5A-Za-z]{2,6})/)?.[1] || '';
    const cleaned = token.replace(/(?:保管|收好|拿着|手里|手中|处|那边|那里|来看|看一眼|使用)$/, '').trim();
    if (!cleaned || cleaned.length < 2 || RECIPIENT_STOP_RE.test(cleaned)) return '';
    return cleaned;
}

function splitProseSentences(raw = '') {
    return (String(raw || '').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
}

/**
 * Normalizes an event/topic phrase into a stable topic key so rumor-vs-truth conflicts
 * on arbitrary story events (e.g., "城北粮仓大火") link together even without cards!
 */
export function extractEventTopicKey(sentence = '', knownEntities = []) {
    const s = String(sentence || '').trim();
    if (!s) return null;
    // Strip leading narrative/speech intro clauses so "茶客们都在议论城北粮仓大火" and
    // "周伯亲眼看见城北粮仓大火" normalize to the EXACT same canonical event key "城北粮仓大火".
    const cleanEventSpan = raw => {
        let span = String(raw || '').trim();
        let lastCut = 0;
        EVENT_INTRO_BOUNDARY_RE.lastIndex = 0;
        let m;
        while ((m = EVENT_INTRO_BOUNDARY_RE.exec(span))) {
            const end = m.index + m[0].length;
            if (span.length - end >= 3) lastCut = end;
        }
        if (lastCut > 0) span = span.slice(lastCut);
        span = span
            .replace(/^[\u4e00-\u9fa5A-Za-z]{1,6}?(?:发誓|断定|咬定|证实|坚称|声称|谎称|宣称)/, '')
            .replace(/^(?:关于|听说|据说|传闻|其实|原来|那场|这场|当年|上次|近日|昨天|昨晚|人们|茶客|路人|大家|众人|大伙|街坊|盐工|矿工|船夫|船客|学童|食客)+/, '')
            .replace(/^[们都在说见看听把将的了着过是有却又只就才]+/, '')
            .trim();
        return span;
    };
    // 1. Event noun phrase (e.g. "城北粮仓大火", "南门药库失窃", "三号气闸爆炸", "东井井水变苦")
    const eventHead = s.match(/([\u4e00-\u9fa5A-Za-z0-9]{2,14}(?:大火|火灾|失火|着火|谋杀|命案|中毒案|中毒|失踪|爆炸|坍塌|倾覆|疫情|政变|叛乱|沉船|劫案|盗窃|伏击|暗杀|死因|事故|断流|停电|塌方|渗水|失窃|血案|失守|坠毁|泄密|越狱|变苦|发黑))/);
    if (eventHead && eventHead[1]) {
        const clean = cleanEventSpan(eventHead[1]);
        if (clean.length >= 3) return { key: `event:${normalizeName(clean)}`, name: clean };
    }
    // 2. General subject before copula / refutation ("X不是..." / "X绝非..." / "X其实...")
    const copula = s.match(/([\u4e00-\u9fa5A-Za-z0-9]{2,14})(?:到底|究竟|其实|实则|绝非|并非|不是|纯是|纯属|将于|将在|确实|从未去过|潜入了|是|系|乃|因|由)/);
    if (copula && copula[1]) {
        const cand = cleanEventSpan(copula[1])
            .replace(/^(?:因为|所以|但是|可是|不过|然而|那件事|这件事|真相是|我记错了[，,]?|记错了[，,]?|更正[：:]?|连忙更正[：:]?|随口说)/, '')
            .replace(/(?:当晚(?:寅时|丑时|子时|亥时)?|出发日期|日期)$/, m => (m === '出发日期' ? '' : ''))
            .trim();
        if (cand.length >= 2 && !/^(?:什么|怎么|为什么|这件事|那件事|大家|众人|我们|他们|自己|我|他|她)$/.test(cand)) {
            return { key: `topic:${normalizeName(cand)}`, name: cand };
        }
    }
    // 3. Place / target anchor for movement/lie/rumor sentences ("去过北岸船坞" / "潜入了北岸船坞" / "北山古庙地底")
    const anchorM = s.match(/(?:去过|潜入了?|前往|封|埋着)([\u4e00-\u9fa5A-Za-z0-9]{2,8})/)
        || s.match(/([\u4e00-\u9fa5]{2,5}(?:船坞|船队|古庙|港口|南港|北港|码头|粮仓|盐田|矿井|石碑|药库|府衙|当铺|钱庄|客栈))/);
    if (anchorM && anchorM[1]) {
        const cleanA = cleanEventSpan(anchorM[1]);
        if (cleanA.length >= 2) return { key: `topic:${normalizeName(cleanA)}`, name: cleanA };
    }
    for (const ent of knownEntities) {
        if (ent.length >= 2 && s.includes(ent)) {
            return { key: `topic:${normalizeName(ent)}`, name: ent };
        }
    }
    return null;
}

/**
 * Extracts structured, evidence-backed state observations from a single floor's prose.
 * Cached by `(floor, textHash, entitySig)` for O(1) warm lookup on repeated turns.
 */
export function extractProseStateObservations(floor, rawText, {
    speaker = '',
    isUser = false,
    knownCards = [],
    knownPeople = [],
    storyTime = '',
    swipeKey = '',
} = {}) {
    const text = String(rawText || '').trim();
    if (!text) return [];
    const cards = Array.isArray(knownCards) ? knownCards : [];
    const people = [...new Set([
        ...(Array.isArray(knownPeople) ? knownPeople : []),
        ...cards.filter(c => c?.kind === 'person').flatMap(c => [c.name, ...(c.aliases || [])]),
    ].map(s => String(s || '').trim()).filter(s => s.length >= 2))];

    const entitySig = cards.length ? getHash(cards.map(c => c.id || c.name).sort().join('|')) : 'nocards';
    const peopleSig = people.length ? getHash(people.slice().sort().join('|')) : 'nopeople';
    const cacheKey = `${floor}|${getHash(text)}|${speaker}|${isUser ? 1 : 0}|${storyTime || ''}|${entitySig}|${peopleSig}`;
    if (proseObsCache.has(cacheKey)) {
        return proseObsCache.get(cacheKey);
    }

    const floorStoryTime = storyTime || extractStoryTimeFromText(text);
    const floorTimeRank = parseStoryTimeRank(floorStoryTime);
    const floorProfile = analyzeProseEpistemicProfile(text, { speaker, knownPeople: people, isUser });

    const itemCards = cards.filter(c => c?.kind === 'item' && c.name);
    const personCards = cards.filter(c => c?.kind === 'person' && c.name);
    const relCards = cards.filter(c => c?.kind === 'relationship' && c.name);
    const threadCards = cards.filter(c => c?.kind === 'thread' && c.name);
    const allEntityNames = [...new Set(cards.filter(c => c?.kind !== 'note' && c?.name).map(c => c.name))];

    const observations = [];
    let seq = 0;

    const pushObs = obs => {
        const id = `${obs.entityKey}:${obs.attribute}:${floor ?? 'x'}:${seq++}`;
        observations.push({
            id,
            cardId: obs.cardId || '',
            entityKey: obs.entityKey,
            entityName: obs.entityName,
            entityKind: obs.entityKind || 'general',
            attribute: obs.attribute,
            value: clip(obs.value || '', 64),
            actionType: obs.actionType || 'assert',
            isStateTransitionAction: Boolean(obs.isStateTransitionAction),
            nature: obs.nature,
            epistemicBasis: obs.epistemicBasis,
            credibilityTier: obs.credibilityTier,
            confidence: obs.credibilityTier >= 3 ? 'fact' : (obs.credibilityTier === 2 ? 'claim' : 'guess'),
            userLocked: Boolean(obs.userLocked),
            sourceFloor: Number.isInteger(floor) ? floor : null,
            sourceVariant: swipeKey || '',
            storyTime: obs.isFlashback ? (obs.storyTime || '') : (obs.storyTime ?? floorStoryTime),
            storyTimeRank: obs.isFlashback ? (obs.storyTimeRank || null) : (obs.storyTimeRank ?? floorTimeRank),
            isFlashback: Boolean(obs.isFlashback),
            isTimeReset: Boolean(obs.isTimeReset),
            isClarificationOrProof: Boolean(obs.isClarificationOrProof),
            isSelfCorrection: Boolean(obs.isSelfCorrection),
            isExplicitRefutation: Boolean(obs.isExplicitRefutation),
            beliefHolder: obs.beliefHolder || '',
            knownBy: obs.knownBy || [],
            uninformedBy: obs.uninformedBy || [],
            povRestriction: obs.povRestriction || null,
            supportingFloors: Number.isInteger(floor) ? [floor] : [],
            refutingFloors: [],
            evidenceSnippet: clip(obs.evidenceSnippet || text, 56),
            sourceOrigin: 'prose_floor',
        });
    };

    const sentences = splitProseSentences(text);

    for (const sentence of sentences) {
        const sentProfile = analyzeProseEpistemicProfile(sentence, { speaker, knownPeople: people, isUser });
        // Inherit floor-level flashback context ONLY when sentence doesn't reset to reality/proof.
        // Crucially, flashbacks NEVER inherit the outer present-day floor header time (e.g. "第14日").
        const effectiveFlashback = sentProfile.isFlashback || (floorProfile.isFlashback && !sentProfile.isClarificationOrProof);
        const rawSentTime = extractStoryTimeFromText(sentence);
        const sentTime = effectiveFlashback ? (rawSentTime || '') : (rawSentTime || floorStoryTime);
        const sentTimeRank = effectiveFlashback
            ? (parseStoryTimeRank(sentence) || (rawSentTime ? parseStoryTimeRank(rawSentTime) : null))
            : (parseStoryTimeRank(sentTime) || floorTimeRank);
        const flashbackNature = nat => (effectiveFlashback && nat === FACT_NATURES.CURRENT_STATE ? FACT_NATURES.SUPERSEDED_STATE : nat);
        const povRestriction = sentProfile.secretInfo.isSecret
            ? { secret: true, restrictedTo: sentProfile.secretInfo.knownBy, hiddenFrom: sentProfile.secretInfo.hiddenFrom }
            : (floorProfile.secretInfo.isSecret && !sentProfile.isClarificationOrProof
                ? { secret: true, restrictedTo: floorProfile.secretInfo.knownBy, hiddenFrom: floorProfile.secretInfo.hiddenFrom }
                : null);

        // --- A. Item Lifecycle Extraction (Carded + Pure-Prose Card-less Items) ---
        const mentionedItems = [];
        const seenItemKeys = new Set();
        const addItemCand = (name, card = null) => {
            const clean = card ? card.name : cleanEntitySurface(name);
            const norm = normalizeName(clean);
            if (!norm || clean.length < 2) return;
            const key = card?.id ? `item:${card.id}` : `item:${norm}`;
            if (seenItemKeys.has(key)) return;
            seenItemKeys.add(key);
            mentionedItems.push({ key, name: clean, card });
        };
        for (const ic of itemCards) {
            if ([ic.name, ...(ic.aliases || [])].some(n => n && sentence.includes(n))) {
                addItemCand(ic.name, ic);
            }
        }
        ITEM_NOUN_RE.lastIndex = 0;
        let im;
        while ((im = ITEM_NOUN_RE.exec(sentence))) {
            const rawItem = cleanEntitySurface(im[1]);
            if (!rawItem) continue;
            // Respect same-name distinct item qualifiers! Do NOT collapse "旧银钥匙" into "仓库银钥匙"
            const exactCard = itemCards.find(c => normalizeName(c.name) === normalizeName(rawItem)
                || (c.aliases || []).some(a => normalizeName(a) === normalizeName(rawItem)));
            if (exactCard) {
                addItemCand(exactCard.name, exactCard);
                continue;
            }
            // Skip noisy verb/classifier-prefixed surface if an already-matched itemCard is its exact suffix
            if (mentionedItems.some(mi => mi.card && mi.name.length >= 2 && rawItem.endsWith(mi.name))) {
                continue;
            }
            // Disambiguate same-name items belonging to different owners ("顾宁把自己的银戒..." vs "林溪把自己的银戒...")
            const beforeIdx = Math.max(0, im.index - 14);
            const prefixSpan = sentence.slice(beforeIdx, im.index + 2);
            const ownerPerson = people.find(p => prefixSpan.includes(p) && /(?:的|自己的|随身)/.test(prefixSpan));
            if (ownerPerson) {
                const qualName = `${ownerPerson}的${rawItem}`;
                const qualKey = `item:${normalizeName(ownerPerson)}::${normalizeName(rawItem)}`;
                if (!seenItemKeys.has(qualKey)) {
                    seenItemKeys.add(qualKey);
                    mentionedItems.push({ key: qualKey, name: qualName, card: null });
                }
            } else {
                addItemCand(rawItem, null);
            }
        }

        // Check for deception-split clauses ("嘴上说丢在海里，实则偷偷藏进袖中")
        // Do NOT treat "实则并未查验/尚未证实" as a factual reality split — that's an unverified belief!
        const realitySplit = sentence.split(/(?:实则|实际上|事实上|但实际上|然而实际上|却暗中|却偷偷|却悄悄)/);
        const splitRightIsUnverified = realitySplit.length >= 2 && /^(?:并未查验|尚未查验|无人查证|尚未证实|未查证|没有证实|并未证实)/.test(String(realitySplit[1] || '').trim());
        const hasSplitDeception = realitySplit.length >= 2 && !splitRightIsUnverified && (sentProfile.isDeceptionOrLie || sentProfile.hasBeliefMention || sentProfile.hasRumorMention);

        for (const item of mentionedItems) {
            if (ITEM_TEMP_INSPECT_RE.test(sentence)) continue;

            const processItemSpan = (span, spanProf, forceSecret = false) => {
                const spanSecret = spanProf.secretInfo.isSecret || forceSecret;
                const spanPov = spanSecret
                    ? {
                        secret: true,
                        restrictedTo: [...new Set([...(spanProf.secretInfo.knownBy || []), ...(sentProfile.secretInfo.knownBy || [])])],
                        hiddenFrom: [...new Set([...(spanProf.secretInfo.hiddenFrom || []), ...(sentProfile.secretInfo.hiddenFrom || [])])],
                    }
                    : povRestriction;
                const baseCommon = {
                    cardId: item.card?.id || '',
                    entityKey: item.key,
                    entityName: item.name,
                    entityKind: 'item',
                    nature: flashbackNature(spanProf.defaultNature),
                    epistemicBasis: spanProf.epistemicBasis,
                    credibilityTier: spanProf.credibilityTier,
                    userLocked: Boolean(spanProf.isUserRetcon),
                    storyTime: sentTime,
                    storyTimeRank: sentTimeRank,
                    isFlashback: effectiveFlashback,
                    isClarificationOrProof: spanProf.isClarificationOrProof,
                    isSelfCorrection: spanProf.isSelfCorrection,
                    isExplicitRefutation: spanProf.isExplicitRefutation,
                    beliefHolder: spanProf.beliefHolders[0] || '',
                    knownBy: spanProf.secretInfo.knownBy.length ? spanProf.secretInfo.knownBy : sentProfile.secretInfo.knownBy,
                    uninformedBy: spanProf.secretInfo.hiddenFrom.length ? spanProf.secretInfo.hiddenFrom : sentProfile.secretInfo.hiddenFrom,
                    povRestriction: spanPov,
                    evidenceSnippet: span,
                };

                // Guard counterfactual wishes/regrets ("如果他拿走了钥匙就好了", "如果当初没有把钥匙交给他……")
                if (spanProf.isCounterfactual) return;

                // Partial negation ("钥匙确实被拿走了，但不是他拿的") -> item IS taken, never attribute to negated suspect
                if (/确实被(?:拿走|偷走|取走|带走)/.test(span) && /(?:但不是|并非|不是[^，,。]{1,6}拿的)/.test(span)) {
                    pushObs({ ...baseCommon, attribute: 'holder', value: '已被拿走（非涉事者/去向不明）', actionType: 'lose', isStateTransitionAction: true });
                    return;
                }

                // Guard explicit negation ("没有把X交给Y" / "并未遗失" / "从没送给先生")
                const isSimpleNegated = /(?:没有|并未|并没|从未|从没|没把|没将|没丢|没坏|绝没|没送过)/.test(span) && !/(?:而是|实则|其实|却|仍然|一直|锁在|留着)/.test(span);

                // Time-loop reset explicitly supersedes prior broken/lost state
                if (!isSimpleNegated && TIME_LOOP_RESET_RE.test(span)) {
                    pushObs({ ...baseCommon, attribute: 'condition', value: '已重置完好', actionType: 'repair', isStateTransitionAction: true, isTimeReset: true });
                    pushObs({ ...baseCommon, attribute: 'holder', value: '时间重置重回原主', actionType: 'return', isStateTransitionAction: true, isTimeReset: true });
                    return;
                }

                // Explicit plan cancellation involving an item ("取消了出售/转交X的计划，仍自己留着")
                if (spanProf.isPlanCancelled) {
                    pushObs({ ...baseCommon, attribute: 'holder', value: '已取消转交/仍自留', actionType: 'return', isStateTransitionAction: true, nature: FACT_NATURES.CURRENT_STATE });
                    return;
                }

                if (!isSimpleNegated && ITEM_DESTROY_RE.test(span)) {
                    pushObs({ ...baseCommon, attribute: 'condition', value: '已损毁/销毁', actionType: 'destroy', isStateTransitionAction: true });
                    pushObs({ ...baseCommon, attribute: 'holder', value: '已损毁/作废', actionType: 'destroy', isStateTransitionAction: true });
                    return;
                }
                if (!isSimpleNegated && ITEM_REPAIR_RE.test(span)) {
                    pushObs({ ...baseCommon, attribute: 'condition', value: '已修复完好', actionType: 'repair', isStateTransitionAction: true });
                    pushObs({ ...baseCommon, attribute: 'holder', value: '已修复完好', actionType: 'repair', isStateTransitionAction: true });
                } else if (!isSimpleNegated && ITEM_DAMAGE_RE.test(span)) {
                    pushObs({ ...baseCommon, attribute: 'condition', value: '受损/破损', actionType: 'damage', isStateTransitionAction: true });
                    pushObs({ ...baseCommon, attribute: 'holder', value: '受损/拆分', actionType: 'damage', isStateTransitionAction: true });
                }

                const lendMatch = !isSimpleNegated ? ITEM_LEND_RE.exec(span) : null;
                const retMatch = !isSimpleNegated ? ITEM_RETURN_RE.exec(span) : null;
                const rawGiftMatch = !isSimpleNegated ? ITEM_GIFT_TRANSFER_RE.exec(span) : null;
                const giftNegated = rawGiftMatch && /(?:从没|从未|没有|并未|并没|没|未)$/.test(span.slice(Math.max(0, rawGiftMatch.index - 4), rawGiftMatch.index));
                const giftMatch = giftNegated ? null : rawGiftMatch;
                const byHolderMatch = !isSimpleNegated ? ITEM_BY_HOLDER_RE.exec(span) : null;
                const pawnMatch = !isSimpleNegated ? ITEM_PAWN_RE.exec(span) : null;
                const redeemMatch = !isSimpleNegated ? ITEM_REDEEM_RE.exec(span) : null;
                const storeMatch = !isSimpleNegated ? ITEM_STORE_RE.exec(span) : null;

                if (!isSimpleNegated && ITEM_LOSE_RE.test(span)) {
                    pushObs({ ...baseCommon, attribute: 'holder', value: '已遗失/下落不明', actionType: 'lose', isStateTransitionAction: true });
                    pushObs({ ...baseCommon, attribute: 'status', value: '已遗失/下落不明', actionType: 'lose', isStateTransitionAction: true });
                    const locM = /(?:掉进|落入|丢在|遗失在|沉入|漂丢进?|遗忘在)([^，,。！？!?；;\n]{2,14})/.exec(span);
                    if (locM && locM[1]) {
                        pushObs({ ...baseCommon, attribute: 'location', value: `遗失于${locM[1].trim()}`, actionType: 'lose', isStateTransitionAction: true });
                    }
                    return;
                }
                if (!isSimpleNegated && ITEM_FIND_RE.test(span)) {
                    const finder = people.find(p => {
                        const idx = span.indexOf(p);
                        return idx >= 0 && idx < span.search(ITEM_FIND_RE) + 4;
                    }) || (speaker && !/^(?:旁白|助手|系统)$/.test(speaker) ? speaker : '');
                    pushObs({
                        ...baseCommon,
                        attribute: 'holder',
                        value: finder ? `${finder}（拾得/找回）` : '已找回',
                        actionType: 'find',
                        isStateTransitionAction: true,
                    });
                    pushObs({ ...baseCommon, attribute: 'status', value: '已找回/完好', actionType: 'find', isStateTransitionAction: true });
                    if (storeMatch && storeMatch[1]) {
                        pushObs({ ...baseCommon, attribute: 'location', value: storeMatch[1].trim(), actionType: 'store', isStateTransitionAction: true });
                    }
                    return;
                }
                if (redeemMatch) {
                    const preSpan = span.slice(0, redeemMatch.index);
                    const knownActor = people.find(p => span.includes(p));
                    const extractedPreActor = !knownActor && preSpan
                        ? (preSpan.match(/([\u4e00-\u9fa5A-Za-z]{2,6})(?:出钱|出银|替[\u4e00-\u9fa5]{1,4}|帮[\u4e00-\u9fa5]{1,4}|花钱|亲自|赶来|前来|从[^\s，,。]{1,8}|将|把)?\s*$/)?.[1] || '')
                            .replace(/^(?:后来|最终|最后|于是|随后|但是|可是|却|而|并|又|被|由)/, '')
                            .trim()
                        : '';
                    const validExtracted = extractedPreActor.length >= 2 && !RECIPIENT_STOP_RE.test(extractedPreActor) ? extractedPreActor : '';
                    const actor = knownActor || validExtracted || (speaker && !/^(?:旁白|助手|系统|我)$/.test(speaker) ? speaker : '') || '原主';
                    pushObs({ ...baseCommon, attribute: 'holder', value: `${actor}（已赎回）`, actionType: 'return', isStateTransitionAction: true });
                    if (storeMatch && storeMatch[1]) {
                        const loc = storeMatch[1].trim().replace(/^[了着]+/, '').replace(/[里内中]$/, '') || storeMatch[1].trim();
                        pushObs({ ...baseCommon, attribute: 'location', value: loc, actionType: 'store', isStateTransitionAction: true });
                    }
                    return;
                }
                if (pawnMatch) {
                    const target = pawnMatch[1].trim().replace(/[里内中处]$/, '') || pawnMatch[1].trim();
                    pushObs({ ...baseCommon, attribute: 'holder', value: `典当/抵押于${target}`, actionType: 'transfer', isStateTransitionAction: true });
                    pushObs({ ...baseCommon, attribute: 'location', value: target, actionType: 'store', isStateTransitionAction: true });
                    return;
                }
                if (lendMatch) {
                    // Lending changes `holder` ONLY, NEVER `owner`!
                    const borrower = cleanRecipient(lendMatch[1], people);
                    if (borrower) {
                        pushObs({ ...baseCommon, attribute: 'holder', value: `${borrower}（借用）`, actionType: 'lend', isStateTransitionAction: true });
                    }
                    const giver = people.find(p => p !== borrower && span.indexOf(p) >= 0 && span.indexOf(p) < lendMatch.index);
                    if (giver) {
                        pushObs({ ...baseCommon, attribute: 'owner', value: giver, actionType: 'hold', isStateTransitionAction: false });
                    }
                    return;
                }
                if (retMatch) {
                    const owner = cleanRecipient(retMatch[1], people)
                        || people.find(p => span.indexOf(p) >= 0 && span.indexOf(p) < retMatch.index && /(?:收回|拿回|取回)/.test(span));
                    pushObs({
                        ...baseCommon,
                        attribute: 'holder',
                        value: owner ? `${owner}（已归还）` : '已归还原主',
                        actionType: 'return',
                        isStateTransitionAction: true,
                    });
                    if (giftMatch) {
                        const rec = cleanRecipient(giftMatch[1], people);
                        if (rec) {
                            pushObs({ ...baseCommon, attribute: 'holder', value: rec, actionType: 'gift', isStateTransitionAction: true });
                            pushObs({ ...baseCommon, attribute: 'owner', value: rec, actionType: 'gift', isStateTransitionAction: true });
                        }
                    }
                    if (storeMatch && storeMatch[1]) {
                        const loc = storeMatch[1].trim().replace(/^[了着]+/, '').replace(/[里内中]$/, '') || storeMatch[1].trim();
                        pushObs({ ...baseCommon, attribute: 'location', value: loc, actionType: 'store', isStateTransitionAction: true });
                    }
                    return;
                }
                if (giftMatch) {
                    const rec = cleanRecipient(giftMatch[1], people);
                    if (rec) {
                        const isPermanentGift = /(?:赠予|赠给|赠送|送给|转赠|卖给|抵给|传给|赐予|让给|留给|上交|移交)/.test(giftMatch[0]);
                        pushObs({ ...baseCommon, attribute: 'holder', value: rec, actionType: isPermanentGift ? 'gift' : 'transfer', isStateTransitionAction: true });
                        if (isPermanentGift) {
                            pushObs({ ...baseCommon, attribute: 'owner', value: rec, actionType: 'gift', isStateTransitionAction: true });
                        }
                    }
                    return;
                }
                if (storeMatch && storeMatch[1]) {
                    const loc = storeMatch[1].trim().replace(/^[了着]+/, '').replace(/[里内中]$/, '') || storeMatch[1].trim();
                    pushObs({ ...baseCommon, attribute: 'location', value: loc, actionType: 'store', isStateTransitionAction: true });
                    // Storing/locking/hiding an item into a container or place also advances its custody (`holder`)
                    // timeline without touching legal `owner`, keeping 5-stage chains (buy->lend->return->gift->store) unified.
                    const actor = people.find(p => span.indexOf(p) >= 0 && span.indexOf(p) < storeMatch.index) || '';
                    pushObs({
                        ...baseCommon,
                        attribute: 'holder',
                        value: actor ? `${actor}（存放于${loc}）` : `存放于${loc}`,
                        actionType: 'store',
                        isStateTransitionAction: true,
                    });
                    return;
                }
                if (byHolderMatch && byHolderMatch[1]) {
                    const holder = cleanRecipient(byHolderMatch[1], people) || byHolderMatch[1].trim();
                    if (holder) {
                        pushObs({ ...baseCommon, attribute: 'holder', value: holder, actionType: 'hold', isStateTransitionAction: false });
                        return;
                    }
                }
                if (!isSimpleNegated && ITEM_ACQUIRE_HOLD_RE.test(span)) {
                    const actor = people.find(p => span.includes(p)) || (isUser || /我自己|自己贴身|自己留着/.test(span) ? '我' : '');
                    if (actor) {
                        pushObs({ ...baseCommon, attribute: 'holder', value: actor, actionType: 'acquire', isStateTransitionAction: true });
                        if (/(?:买下|买了|购得|购入|定做|打造|继承|归自己所有|所有)/.test(span)) {
                            pushObs({ ...baseCommon, attribute: 'owner', value: actor, actionType: 'acquire', isStateTransitionAction: true });
                        }
                    }
                }
            };

            if (hasSplitDeception) {
                const falsePart = realitySplit[0];
                const truePart = realitySplit.slice(1).join('，');
                const falseProf = analyzeProseEpistemicProfile(falsePart, { speaker, knownPeople: people, isUser });
                falseProf.credibilityTier = 1;
                falseProf.defaultNature = sentProfile.hasBeliefMention ? FACT_NATURES.SUBJECTIVE_BELIEF : FACT_NATURES.RETRACTED_OR_NEGATED;
                processItemSpan(falsePart, falseProf, false);

                const trueProf = analyzeProseEpistemicProfile(truePart, { speaker, knownPeople: people, isUser });
                trueProf.credibilityTier = 3;
                trueProf.defaultNature = FACT_NATURES.CURRENT_STATE;
                trueProf.isClarificationOrProof = true;
                processItemSpan(truePart, trueProf, /(?:偷偷|悄悄|暗中|暗地里|背地里|瞒着)/.test(truePart));
            } else {
                processItemSpan(sentence, sentProfile, false);
            }
        }

        // --- B. Relationship Evolution Extraction (Multi-Facet, Non-Mechanical) ---
        const mentionedPeople = people.filter(p => sentence.includes(p));
        const matchedRelCard = relCards.find(rc => {
            const parties = String(rc.fields?.['双方'] || rc.name || '').split(/[与和跟同、,，/&+\s]+/).filter(Boolean);
            return parties.length >= 2 && parties.every(pt => sentence.includes(pt));
        });
        const hasFirstPersonRel = mentionedPeople.length === 1
            && (sentence.includes('我') || REL_BREAKUP_BETRAY_RE.test(sentence) || REL_ALLY_INTIMATE_RE.test(sentence) || REL_RECONCILE_RE.test(sentence));
        if (matchedRelCard || mentionedPeople.length >= 2 || hasFirstPersonRel) {
            const pairNames = matchedRelCard
                ? [matchedRelCard.name]
                : (mentionedPeople.length >= 2
                    ? mentionedPeople.slice(0, 2).sort((a, b) => a.localeCompare(b))
                    : [mentionedPeople[0]]);
            const singlePersonCard = !matchedRelCard && mentionedPeople.length === 1
                ? personCards.find(c => normalizeName(c.name) === normalizeName(mentionedPeople[0]))
                : null;
            const relKey = matchedRelCard?.id
                ? `rel:${matchedRelCard.id}`
                : (singlePersonCard?.id ? `person:${singlePersonCard.id}` : `rel:${normalizeName(pairNames.join('&'))}`);
            const relLabel = matchedRelCard
                ? matchedRelCard.name
                : (mentionedPeople.length >= 2 ? `${pairNames[0]}与${pairNames[1]}` : mentionedPeople[0]);

            // Non-mechanical guard: minor quarrel / temp departure / polite comfort / tsundere / intact bond alone does NOT overwrite bond!
            const isOnlyMinor = (REL_MINOR_QUARREL_RE.test(sentence) || REL_TEMP_DEPART_RE.test(sentence) || REL_POLITE_TOUCH_RE.test(sentence) || REL_TSUNDERE_GUARD_RE.test(sentence) || REL_BOND_INTACT_RE.test(sentence))
                && !REL_BREAKUP_BETRAY_RE.test(sentence)
                && !REL_RECONCILE_RE.test(sentence)
                && !REL_ALLY_INTIMATE_RE.test(sentence);

            const relBase = {
                cardId: matchedRelCard?.id || singlePersonCard?.id || '',
                entityKey: relKey,
                entityName: relLabel,
                entityKind: matchedRelCard || mentionedPeople.length >= 2 ? 'relationship' : 'person',
                nature: flashbackNature(sentProfile.defaultNature),
                epistemicBasis: sentProfile.epistemicBasis,
                credibilityTier: sentProfile.credibilityTier,
                userLocked: Boolean(sentProfile.isUserRetcon),
                storyTime: sentTime,
                storyTimeRank: sentTimeRank,
                isFlashback: effectiveFlashback,
                isClarificationOrProof: sentProfile.isClarificationOrProof,
                isSelfCorrection: sentProfile.isSelfCorrection,
                isExplicitRefutation: sentProfile.isExplicitRefutation,
                beliefHolder: sentProfile.beliefHolders[0] || '',
                knownBy: sentProfile.secretInfo.knownBy,
                uninformedBy: sentProfile.secretInfo.hiddenFrom,
                povRestriction,
                evidenceSnippet: sentence,
            };

            if (!isOnlyMinor && !REL_TSUNDERE_GUARD_RE.test(sentence)) {
                // Nuanced complex-relationship guards BEFORE generic stage labels!
                if (REL_FAKE_COUPLE_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '假扮情侣（实为搭档）', actionType: 'ally', isStateTransitionAction: true });
                } else if (REL_PEACEFUL_EX_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '和平分手/朋友', actionType: 'peaceful_ex', isStateTransitionAction: true });
                } else if (REL_TEMP_ALLIANCE_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '死敌/临时联手', actionType: 'temp_ally', isStateTransitionAction: true });
                } else if (REL_ASYMMETRIC_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '单向缓和/尚未完全和好', actionType: 'asymmetric', isStateTransitionAction: true });
                } else if (REL_ONE_SIDED_CRUSH_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '单向好感/未确立关系', actionType: 'one_sided', isStateTransitionAction: true });
                } else if (REL_RECONCILE_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '和解/重归于好', actionType: 'reconcile', isStateTransitionAction: true });
                } else if (REL_BREAKUP_BETRAY_RE.test(sentence) && !REL_BOND_INTACT_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '决裂/敌对', actionType: 'breakup', isStateTransitionAction: true });
                } else if (REL_ALLY_INTIMATE_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: /(?:恋人|恋爱|情侣|订婚|成婚|结婚|定情)/.test(sentence) ? '亲密/恋人' : '结盟/同盟', actionType: 'ally', isStateTransitionAction: true });
                } else if (REL_ESTRANGE_COLD_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '疏离/冷战', actionType: 'estrange', isStateTransitionAction: true });
                } else if (REL_FIRST_MEET_RE.test(sentence)) {
                    pushObs({ ...relBase, attribute: 'relationship_status', value: '初识/陌生', actionType: 'first_meet', isStateTransitionAction: true });
                }
            }
            if (REL_MISUNDERSTAND_RE.test(sentence)) {
                pushObs({ ...relBase, attribute: 'misunderstanding', value: clip(sentence, 40), actionType: 'misunderstand', isStateTransitionAction: true });
            }
            // One-way attitude detection ("A对B信任 / B却私下怀疑A")
            if (mentionedPeople.length >= 2) {
                const [p1, p2] = mentionedPeople;
                const attRe = new RegExp(`(${escapeRegExp(p1)}|${escapeRegExp(p2)})[^，,。！？!?；;\n]{0,10}?(?:对(${escapeRegExp(p1)}|${escapeRegExp(p2)})|暗中|私下|始终|依然)?[^，,。！？!?；;\n]{0,8}?(信任|怀疑|提防|防备|戒备|怨恨|敌视|倾心|信赖|忌惮|原谅)`);
                const am = attRe.exec(sentence);
                if (am && am[1] && am[3]) {
                    const subj = am[1];
                    const obj = am[2] && am[2] !== subj ? am[2] : (subj === p1 ? p2 : p1);
                    pushObs({
                        ...relBase,
                        attribute: `attitude:${normalizeName(subj)}->${normalizeName(obj)}`,
                        value: `${subj}对${obj}：${am[3]}`,
                        actionType: 'attitude',
                        isStateTransitionAction: true,
                    });
                }
            }
        }

        // --- C. Other General Mutable Person/Thread States (Injury, Identity, Residence, Org, Promise) ---
        let primaryPerson = mentionedPeople[0]
            || (speaker && !/^(?:旁白|助手|系统|用户|茶客|路人)$/.test(speaker) ? speaker : '');
        // Pure-prose card-less person discovery on injury/recovery/flashback clauses ("江潮右臂伤势已完全痊愈")
        if (!primaryPerson && (INJURY_RELAPSE_RE.test(sentence) || INJURY_HEAL_RE.test(sentence) || INJURY_HURT_RE.test(sentence))) {
            const pHealthM = sentence.match(/(?:^|[。，,；;\s])([\u4e00-\u9fa5]{2,4}?)(?:的)?(?:右臂|左臂|右肩|左肩|手臂|右腿|左腿|背部|胸口|伤势|旧伤|重伤|受伤|痊愈|康复|回忆起|回想起)/);
            if (pHealthM && pHealthM[1] && !/^(?:经过|由于|因为|当时|后来|次日|如今|现在|目前|大家|众人|有人|药庐|客栈)$/.test(pHealthM[1])) {
                primaryPerson = pHealthM[1];
            }
        }
        if (primaryPerson) {
            const pCard = personCards.find(c => normalizeName(c.name) === normalizeName(primaryPerson)
                || (c.aliases || []).some(a => normalizeName(a) === normalizeName(primaryPerson)));
            const pKey = pCard?.id ? `person:${pCard.id}` : `person:${normalizeName(primaryPerson)}`;
            const pBase = {
                cardId: pCard?.id || '',
                entityKey: pKey,
                entityName: pCard?.name || primaryPerson,
                entityKind: 'person',
                nature: flashbackNature(sentProfile.defaultNature),
                epistemicBasis: sentProfile.epistemicBasis,
                credibilityTier: sentProfile.credibilityTier,
                userLocked: Boolean(sentProfile.isUserRetcon),
                storyTime: sentTime,
                storyTimeRank: sentTimeRank,
                isFlashback: effectiveFlashback,
                isClarificationOrProof: sentProfile.isClarificationOrProof,
                isSelfCorrection: sentProfile.isSelfCorrection,
                isExplicitRefutation: sentProfile.isExplicitRefutation,
                beliefHolder: sentProfile.beliefHolders[0] || '',
                knownBy: sentProfile.secretInfo.knownBy,
                uninformedBy: sentProfile.secretInfo.hiddenFrom,
                povRestriction,
                evidenceSnippet: sentence,
            };
            if (INJURY_RELAPSE_RE.test(sentence)) {
                const m = INJURY_RELAPSE_RE.exec(sentence);
                pushObs({ ...pBase, attribute: 'injury', value: m[0], actionType: 'hurt', isStateTransitionAction: true });
            } else if (INJURY_HEAL_RE.test(sentence)) {
                pushObs({ ...pBase, attribute: 'injury', value: '已痊愈/康复', actionType: 'heal', isStateTransitionAction: true });
            } else if (INJURY_HURT_RE.test(sentence)) {
                const m = INJURY_HURT_RE.exec(sentence);
                pushObs({ ...pBase, attribute: 'injury', value: m[0], actionType: 'hurt', isStateTransitionAction: true });
            }
            const idM = IDENTITY_CHANGE_RE.exec(sentence);
            if (idM) {
                const val = `${idM[0].slice(0, 8)}${(idM[1] || '').trim()}`.trim();
                if (val.length >= 2) {
                    pushObs({ ...pBase, attribute: 'identity', value: val, actionType: 'identity', isStateTransitionAction: true });
                }
            }
            const resM = RESIDENCE_MOVE_RE.exec(sentence);
            if (resM && resM[1]) {
                const dir = /(?:离开)/.test(resM[0]) ? `离开并前往${resM[1].trim()}` : resM[1].trim();
                pushObs({ ...pBase, attribute: 'residence', value: dir, actionType: 'move', isStateTransitionAction: true });
            }
            const orgM = ORG_CHANGE_RE.exec(sentence);
            if (orgM && orgM[1]) {
                pushObs({ ...pBase, attribute: 'organization', value: `${orgM[0].slice(0, 2)}${orgM[1].trim()}`, actionType: 'org', isStateTransitionAction: true });
            }
        }

        // Promises / Threads (including delay, re-promise, and completed->follow-up task chains)
        const hasFollowupTask = /(?:引出后续任务|衍生[^，,。]{0,6}任务|新的后续任务)/.test(sentence);
        const hasRePromise = /(?:重新立约|重新承诺|重新约定)/.test(sentence);
        const hasDelay = /(?:延期到|推迟到|改期至)/.test(sentence);
        if (sentProfile.isPlanOrPromise || sentProfile.isPlanCancelled || sentProfile.isPlanFulfilled || hasFollowupTask || hasRePromise || hasDelay) {
            const tCard = threadCards.find(tc => [tc.name, ...(tc.aliases || []), ...(tc.triggers || [])].some(k => k && sentence.includes(k)));
            const topic = tCard
                ? { key: `thread:${tCard.id}`, name: tCard.name }
                : extractEventTopicKey(sentence, allEntityNames);
            if (topic) {
                const isActiveTransition = hasFollowupTask || hasRePromise || hasDelay || sentProfile.isPlanFulfilled || sentProfile.isPlanCancelled;
                const val = hasFollowupTask ? `衍生后续任务：${clip(sentence, 28)}`
                    : hasRePromise ? `重新立约：${clip(sentence, 28)}`
                        : hasDelay ? `已延期：${clip(sentence, 28)}`
                            : sentProfile.isPlanFulfilled ? '已兑现/完成'
                                : sentProfile.isPlanCancelled ? '已取消/作废'
                                    : '计划/约定（未兑现）';
                pushObs({
                    cardId: tCard?.id || '',
                    entityKey: topic.key,
                    entityName: topic.name,
                    entityKind: 'thread',
                    attribute: 'promise',
                    value: val,
                    actionType: hasFollowupTask ? 'followup' : hasRePromise ? 'repromise' : sentProfile.isPlanFulfilled ? 'fulfill' : sentProfile.isPlanCancelled ? 'cancel' : 'plan',
                    isStateTransitionAction: isActiveTransition,
                    nature: (hasFollowupTask || hasRePromise || hasDelay || sentProfile.isPlanFulfilled) ? FACT_NATURES.CURRENT_STATE
                        : sentProfile.isPlanCancelled ? FACT_NATURES.RETRACTED_OR_NEGATED
                            : FACT_NATURES.PLAN_OR_PROMISE,
                    epistemicBasis: sentProfile.epistemicBasis,
                    credibilityTier: (hasFollowupTask || hasRePromise || hasDelay) ? 3 : (sentProfile.isPlanOrPromise ? 1 : sentProfile.credibilityTier),
                    storyTime: sentTime,
                    storyTimeRank: sentTimeRank,
                    isFlashback: effectiveFlashback,
                    isClarificationOrProof: sentProfile.isClarificationOrProof,
                    isSelfCorrection: sentProfile.isSelfCorrection,
                    isExplicitRefutation: sentProfile.isExplicitRefutation,
                    knownBy: sentProfile.secretInfo.knownBy,
                    uninformedBy: sentProfile.secretInfo.hiddenFrom,
                    povRestriction,
                    evidenceSnippet: sentence,
                });
            }
        }

        // --- D. General Event/Claim Conflict Extraction (Rumor vs Eyewitness Proof / Self-Correction / Lie) ---
        if (sentProfile.isRumorOrHearsay || sentProfile.isSpeculation || sentProfile.isClarificationOrProof
            || sentProfile.isExplicitRefutation || sentProfile.isSelfCorrection || sentProfile.isSubjectiveBelief
            || sentProfile.isDeceptionOrLie || sentProfile.isSelfClaim) {
            const topic = extractEventTopicKey(sentence, allEntityNames)
                || ((sentProfile.isRumorOrHearsay || sentProfile.isSpeculation || sentProfile.isSubjectiveBelief)
                    ? { key: `epistemic:floor:${floor}`, name: clip(sentence, 16) }
                    : null);
            if (topic) {
                pushObs({
                    entityKey: topic.key,
                    entityName: topic.name,
                    entityKind: 'event',
                    attribute: 'fact',
                    value: clip(sentence, 56),
                    actionType: sentProfile.isClarificationOrProof || sentProfile.isExplicitRefutation ? 'clarify'
                        : sentProfile.isRumorOrHearsay ? 'rumor'
                            : sentProfile.isSubjectiveBelief ? 'believe'
                                : 'assert',
                    isStateTransitionAction: sentProfile.isClarificationOrProof || sentProfile.isExplicitRefutation || sentProfile.isSelfCorrection,
                    nature: sentProfile.defaultNature,
                    epistemicBasis: sentProfile.epistemicBasis,
                    credibilityTier: sentProfile.credibilityTier,
                    storyTime: sentTime,
                    storyTimeRank: sentTimeRank,
                    isFlashback: effectiveFlashback,
                    isClarificationOrProof: sentProfile.isClarificationOrProof,
                    isSelfCorrection: sentProfile.isSelfCorrection,
                    isExplicitRefutation: sentProfile.isExplicitRefutation,
                    beliefHolder: sentProfile.beliefHolders[0] || '',
                    knownBy: sentProfile.secretInfo.knownBy,
                    uninformedBy: sentProfile.secretInfo.hiddenFrom,
                    povRestriction,
                    evidenceSnippet: sentence,
                });
            }
        }
    }

    proseObsCache.set(cacheKey, observations);
    trimProseCache();
    return observations;
}

function cardAttributeMap(card) {
    if (!card) return [];
    if (card.kind === 'item') return [['持有者', 'holder'], ['描述', 'condition'], ['意义', 'fact']];
    if (card.kind === 'relationship') return [['当前关系', 'relationship_status'], ['态度', 'attitude']];
    if (card.kind === 'person') return [['处境', 'residence'], ['认知', 'secret'], ['持有', 'holder']];
    if (card.kind === 'thread') return [['状态', 'promise'], ['结果', 'fact']];
    return [];
}

function entityKeyForCard(card) {
    if (!card) return '';
    const prefix = card.kind === 'relationship' ? 'rel' : (card.kind || 'entity');
    return card.id ? `${prefix}:${card.id}` : `${prefix}:${normalizeName(card.name)}`;
}

/**
 * Seeds lightweight temporal nodes from existing `scopedFacts.cards` (never duplicating data).
 */
function collectCardStateObservations(scopedFacts) {
    const out = [];
    if (!scopedFacts || !Array.isArray(scopedFacts.cards)) return out;
    const cards = scopedFacts.cards;
    const people = cards.filter(c => c?.kind === 'person' && c.name).map(c => c.name);
    let seq = 0;

    for (const card of cards) {
        if (!card || card.kind === 'note' || !card.name) continue;
        const eKey = entityKeyForCard(card);
        const userFields = new Set(Array.isArray(card.userFields) ? card.userFields : []);

        // 1. Historical timeline transitions (strictly respect stale evidence so invalidated endpoints never reflux!)
        for (const item of storyOrder(card.timeline || [])) {
            if (!item || !isTimelineItemActive(item, card)) continue;
            const mapped = cardAttributeMap(card).find(([f]) => f === item.field);
            const attr = mapped ? mapped[1] : `field:${item.field || 'state'}`;
            const floor = Number.isInteger(item.floor) ? item.floor : null;
            const effFrom = effectiveTimelineFrom(item);
            if (effFrom) {
                const fromConf = item.fromUserLocked ? 'fact' : (item.fromConfidence || 'fact');
                const fromProf = analyzeProseEpistemicProfile(effFrom, { knownPeople: people });
                out.push({
                    id: `card-tl-from:${card.id}:${attr}:${floor ?? 'x'}:${seq++}`,
                    cardId: card.id,
                    entityKey: eKey,
                    entityName: card.name,
                    entityKind: card.kind,
                    attribute: attr,
                    value: clip(effFrom, 64),
                    actionType: 'update',
                    isStateTransitionAction: true,
                    nature: FACT_NATURES.SUPERSEDED_STATE,
                    epistemicBasis: item.fromUserLocked ? 'user_locked' : 'card_fact',
                    credibilityTier: item.fromUserLocked ? 4 : (fromConf === 'guess' ? 1 : fromConf === 'claim' ? 2 : 3),
                    confidence: fromConf,
                    userLocked: Boolean(item.fromUserLocked),
                    sourceFloor: Number.isInteger(item.fromEvidence?.floor) ? item.fromEvidence.floor : (floor != null ? Math.max(0, floor - 1) : null),
                    sourceVariant: item.fromEvidence?.swipeKey || '',
                    storyTime: '',
                    storyTimeRank: null,
                    isFlashback: Boolean(item.past),
                    isClarificationOrProof: false,
                    isSelfCorrection: false,
                    isExplicitRefutation: false,
                    beliefHolder: '',
                    knownBy: fromProf.secretInfo.knownBy,
                    uninformedBy: fromProf.secretInfo.hiddenFrom,
                    povRestriction: fromProf.secretInfo.isSecret ? { secret: true, restrictedTo: fromProf.secretInfo.knownBy, hiddenFrom: fromProf.secretInfo.hiddenFrom } : null,
                    supportingFloors: Number.isInteger(item.fromEvidence?.floor) ? [item.fromEvidence.floor] : [],
                    refutingFloors: [],
                    evidenceSnippet: clip(`${card.name}·${item.field}：${effFrom}`, 56),
                    sourceOrigin: 'card_timeline',
                });
            }
            const effTo = effectiveTimelineTo(item, card);
            const fallbackTo = (!item.to && !(item.toEvidence?.stale === true && !item.toUserLocked))
                ? String(item.value || item.summary || '').trim()
                : '';
            const toVal = String(effTo || fallbackTo).trim();
            if (toVal) {
                const toConf = item.toUserLocked ? 'fact' : 'fact';
                const toProf = analyzeProseEpistemicProfile(toVal, { knownPeople: people });
                out.push({
                    id: `card-tl-to:${card.id}:${attr}:${floor ?? 'x'}:${seq++}`,
                    cardId: card.id,
                    entityKey: eKey,
                    entityName: card.name,
                    entityKind: card.kind,
                    attribute: attr,
                    value: clip(toVal, 64),
                    actionType: 'update',
                    isStateTransitionAction: true,
                    nature: FACT_NATURES.CURRENT_STATE,
                    epistemicBasis: item.toUserLocked ? 'user_locked' : 'card_fact',
                    credibilityTier: item.toUserLocked ? 4 : 3,
                    confidence: toConf,
                    userLocked: Boolean(item.toUserLocked),
                    sourceFloor: floor,
                    sourceVariant: item.toEvidence?.swipeKey || '',
                    storyTime: '',
                    storyTimeRank: null,
                    isFlashback: Boolean(item.past),
                    isClarificationOrProof: false,
                    isSelfCorrection: false,
                    isExplicitRefutation: false,
                    beliefHolder: '',
                    knownBy: toProf.secretInfo.knownBy,
                    uninformedBy: toProf.secretInfo.hiddenFrom,
                    povRestriction: toProf.secretInfo.isSecret ? { secret: true, restrictedTo: toProf.secretInfo.knownBy, hiddenFrom: toProf.secretInfo.hiddenFrom } : null,
                    supportingFloors: floor != null ? [floor] : [],
                    refutingFloors: [],
                    evidenceSnippet: clip(`${card.name}·${item.field}→${toVal}`, 56),
                    sourceOrigin: 'card_timeline',
                });
            }
        }

        // 2. Current effective card fields
        for (const [fieldKey, attr] of cardAttributeMap(card)) {
            const val = card.kind === 'relationship' && fieldKey === '当前关系'
                ? effectiveRelationshipState(card).value
                : (card.kind === 'thread' && fieldKey === '状态'
                    ? effectiveThreadStatus(card)
                    : effectiveFieldValue(card, fieldKey));
            if (!val) continue;
            const locked = userFields.has(fieldKey);
            const conf = locked ? 'fact' : (effectiveFieldConfidence(card, fieldKey) || card.confidence || 'fact');
            const isHearsay = !locked && (conf === 'guess' || hearsayMarker.test(val));
            const evFloor = Number.isInteger(card.fieldEvidence?.[fieldKey]?.floor)
                ? card.fieldEvidence[fieldKey].floor
                : (Number.isInteger(card.asOf?.[fieldKey]) ? card.asOf[fieldKey] : (card.floors?.at(-1) ?? null));
            const prof = analyzeProseEpistemicProfile(val, { knownPeople: people });
            out.push({
                id: `card-field:${card.id}:${attr}:${evFloor ?? 'x'}:${seq++}`,
                cardId: card.id,
                entityKey: eKey,
                entityName: card.name,
                entityKind: card.kind,
                attribute: attr,
                value: clip(val, 64),
                actionType: 'update',
                isStateTransitionAction: true,
                nature: isHearsay ? FACT_NATURES.RUMOR_OR_SPECULATION
                    : (card.kind === 'thread' && fieldKey === '状态' && /未了/.test(val) ? FACT_NATURES.PLAN_OR_PROMISE : FACT_NATURES.CURRENT_STATE),
                epistemicBasis: locked ? 'user_locked' : (isHearsay ? 'hearsay' : 'card_fact'),
                credibilityTier: locked ? 4 : (isHearsay ? 1 : (conf === 'claim' ? 2 : 3)),
                confidence: conf,
                userLocked: locked,
                sourceFloor: evFloor,
                sourceVariant: card.fieldEvidence?.[fieldKey]?.swipeKey || '',
                storyTime: '',
                storyTimeRank: null,
                isFlashback: false,
                isClarificationOrProof: false,
                isSelfCorrection: false,
                isExplicitRefutation: false,
                beliefHolder: '',
                knownBy: prof.secretInfo.knownBy,
                uninformedBy: prof.secretInfo.hiddenFrom,
                povRestriction: prof.secretInfo.isSecret ? { secret: true, restrictedTo: prof.secretInfo.knownBy, hiddenFrom: prof.secretInfo.hiddenFrom } : null,
                supportingFloors: evFloor != null ? [evFloor] : [],
                refutingFloors: [],
                evidenceSnippet: clip(`${card.name}·${fieldKey}：${val}`, 56),
                sourceOrigin: 'card_field',
            });
        }

        // 3. Verified permanent milestones (never erased when later current state changes,
        //    and never refluxing invalidated/stale evidence!)
        for (const ms of allCardMilestones(card)) {
            if (!ms || ms.stale || (ms.toEvidence?.stale === true && !ms.toUserLocked)) continue;
            const body = effectiveMilestoneText(ms);
            if (!body) continue;
            const msFloor = Number.isInteger(ms.floor) ? ms.floor : null;
            const msProf = analyzeProseEpistemicProfile(body, { knownPeople: people });
            out.push({
                id: `card-ms:${card.id}:${ms.id}:${seq++}`,
                cardId: card.id,
                entityKey: eKey,
                entityName: card.name,
                entityKind: card.kind,
                attribute: ms.field ? `milestone:${ms.field}` : 'milestone',
                value: clip(body, 64),
                actionType: 'event',
                isStateTransitionAction: false,
                nature: FACT_NATURES.PERMANENT_EVENT,
                epistemicBasis: ms.verified ? 'witnessed' : 'card_fact',
                credibilityTier: ms.verified ? 3 : (ms.confidence === 'guess' ? 1 : 2),
                confidence: ms.confidence || 'fact',
                userLocked: false,
                sourceFloor: msFloor,
                sourceVariant: ms.swipeKey || '',
                storyTime: ms.storyTime || '',
                storyTimeRank: parseStoryTimeRank(ms.storyTime || ''),
                isFlashback: false,
                isClarificationOrProof: false,
                isSelfCorrection: false,
                isExplicitRefutation: false,
                beliefHolder: '',
                knownBy: msProf.secretInfo.knownBy,
                uninformedBy: msProf.secretInfo.hiddenFrom,
                povRestriction: msProf.secretInfo.isSecret ? { secret: true, restrictedTo: msProf.secretInfo.knownBy, hiddenFrom: msProf.secretInfo.hiddenFrom } : null,
                supportingFloors: msFloor != null ? [msFloor] : [],
                refutingFloors: [],
                evidenceSnippet: clip(body, 56),
                sourceOrigin: 'card_milestone',
            });
        }
    }

    // 4. Open conflicts in `facts.conflicts` -> explicitly preserved as `disputed_conflict`!
    for (const conflict of Array.isArray(scopedFacts.conflicts) ? scopedFacts.conflicts : []) {
        if (!conflict || conflict.status !== 'open') continue;
        const card = cards.find(c => c.id === conflict.cardId) || null;
        const eKey = card ? entityKeyForCard(card) : `entity:${normalizeName(conflict.name || '')}`;
        const mapped = card ? cardAttributeMap(card).find(([f]) => f === conflict.field) : null;
        const attr = mapped ? mapped[1] : `field:${conflict.field || 'fact'}`;
        const floor = Number.isInteger(conflict.floorTo) ? conflict.floorTo : null;
        out.push({
            id: `card-conflict:${conflict.id || seq++}`,
            cardId: card?.id || conflict.cardId || '',
            entityKey: eKey,
            entityName: conflict.name || card?.name || '',
            entityKind: card?.kind || 'general',
            attribute: attr,
            value: clip(conflict.says || conflict.current || '存在未决争议', 64),
            actionType: 'dispute',
            isStateTransitionAction: false,
            nature: FACT_NATURES.DISPUTED_CONFLICT,
            epistemicBasis: 'card_fact',
            credibilityTier: 2,
            confidence: 'claim',
            userLocked: false,
            sourceFloor: floor,
            sourceVariant: '',
            storyTime: '',
            storyTimeRank: null,
            isFlashback: false,
            isClarificationOrProof: false,
            isSelfCorrection: false,
            isExplicitRefutation: false,
            beliefHolder: '',
            knownBy: [],
            uninformedBy: [],
            povRestriction: null,
            supportingFloors: floor != null ? [floor] : [],
            refutingFloors: [],
            evidenceSnippet: clip(`争议：${conflict.current || ''} vs ${conflict.says || ''}`, 56),
            sourceOrigin: 'card_conflict',
            conflictId: conflict.id || '',
        });
    }

    return out;
}

/**
 * Builds the traceable per-(entity, attribute) temporal state evolution ledger over
 * scoped fact cards + scoped candidate records (O(K) in candidate count, never scans 20k floors).
 */
export function buildTemporalStateLedger({
    scopedFacts = null,
    candidateRecords = [],
    perspective = null,
    queryText = '',
} = {}) {
    const allCards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];

    // Deduplicate candidate floors first so card scoping can be strictly O(activeCards) even with 5,000+ cards!
    const floorBestRecord = new Map();
    for (const rec of Array.isArray(candidateRecords) ? candidateRecords : []) {
        if (!rec || rec.isFactMilestone) continue;
        const fl = Number(rec.messageId);
        if (!Number.isInteger(fl) || fl < 0 || fl >= Number.MAX_SAFE_INTEGER) continue;
        const text = String(rec.bodyText || rec.text || rec.summaryText || '').trim();
        if (!text) continue;
        const prev = floorBestRecord.get(fl);
        if (!prev || (!prev.isFullBody && rec.bodyText) || text.length > prev.text.length) {
            floorBestRecord.set(fl, {
                floor: fl,
                text,
                isFullBody: Boolean(rec.bodyText || rec.kind !== 'summary'),
                speaker: String(rec.speaker || rec.name || '').trim(),
                isUser: rec.role === 'user',
                swipeKey: String(rec.swipeKey || ''),
            });
        }
    }
    const sortedFloorRecords = [...floorBestRecord.values()].sort((a, b) => a.floor - b.floor);

    // Scope cards to active relevant subset when card count is large (> 120) so 5,000 cards stay < 15 ms!
    let cards = allCards;
    if (allCards.length > 120) {
        const corpus = `${String(queryText || '')}\n${sortedFloorRecords.map(r => r.text).join('\n')}`;
        const conflictCardIds = new Set(
            (Array.isArray(scopedFacts?.conflicts) ? scopedFacts.conflicts : [])
                .filter(c => c?.status === 'open' && c.cardId)
                .map(c => c.cardId),
        );
        const povNorm = perspective?.mode === 'character' ? normalizeName(perspective.character || '') : '';
        cards = allCards.filter(c => {
            if (!c || c.kind === 'note') return false;
            if (conflictCardIds.has(c.id)) return true;
            if (povNorm && c.kind === 'person' && [c.name, ...(c.aliases || [])].some(n => normalizeName(n) === povNorm)) return true;
            if (Array.isArray(c.floors) && c.floors.some(fl => floorBestRecord.has(Number(fl)))) return true;
            return [c.name, ...(c.aliases || [])].some(n => n && n.length >= 2 && corpus.includes(n));
        });
    }

    const knownPeople = [...new Set(
        cards.filter(c => c?.kind === 'person').flatMap(c => [c.name, ...(c.aliases || [])]).map(s => String(s || '').trim()).filter(s => s.length >= 2),
    )];
    const cardByNormName = new Map();
    for (const c of cards) {
        if (!c || c.kind === 'note') continue;
        for (const n of [c.name, ...(c.aliases || [])]) {
            const norm = normalizeName(n);
            if (!norm) continue;
            if (!cardByNormName.has(`${c.kind}:${norm}`)) cardByNormName.set(`${c.kind}:${norm}`, c);
            if (!cardByNormName.has(`any:${norm}`)) cardByNormName.set(`any:${norm}`, c);
        }
    }

    const activeScopedFacts = cards === allCards ? scopedFacts : { ...scopedFacts, cards };
    const rawNodes = collectCardStateObservations(activeScopedFacts);
    const disclosureByTopic = new Map(); // normalized entity/topic key -> Set<normalized character>

    for (const item of sortedFloorRecords) {
        const obsList = extractProseStateObservations(item.floor, item.text, {
            speaker: item.speaker,
            isUser: item.isUser,
            knownCards: cards,
            knownPeople,
            swipeKey: item.swipeKey,
        });
        for (const obs of obsList) {
            rawNodes.push(obs);
            if (obs.knownBy.length && !obs.povRestriction?.hiddenFrom?.length) {
                const keys = [obs.entityKey, normalizeName(obs.entityName)].filter(Boolean);
                for (const k of keys) {
                    if (!disclosureByTopic.has(k)) disclosureByTopic.set(k, new Set());
                    for (const kn of obs.knownBy) disclosureByTopic.get(k).add(normalizeName(kn));
                }
            }
        }
        // Also track explicit disclosure statements in prose (even if they didn't emit an item transition)
        const floorProf = analyzeProseEpistemicProfile(item.text, { speaker: item.speaker, knownPeople, isUser: item.isUser });
        if (floorProf.secretInfo.disclosedTo.length && !floorProf.secretInfo.hiddenFrom.length) {
            const mentionedKeys = obsList.map(o => o.entityKey);
            for (const c of cards) {
                if (c?.name && item.text.includes(c.name)) {
                    mentionedKeys.push(entityKeyForCard(c), normalizeName(c.name));
                }
            }
            const topic = extractEventTopicKey(item.text, cards.map(c => c?.name).filter(Boolean));
            if (topic) mentionedKeys.push(topic.key, normalizeName(topic.name));
            for (const k of new Set(mentionedKeys.filter(Boolean))) {
                if (!disclosureByTopic.has(k)) disclosureByTopic.set(k, new Set());
                for (const d of floorProf.secretInfo.disclosedTo) disclosureByTopic.get(k).add(normalizeName(d));
            }
        }
    }

    // Group observations by (entityKey, attribute) — strictly O(M) with Map lookup!
    const povCard = perspective?.mode === 'character'
        ? cards.find(c => c?.kind === 'person' && [c.name, ...(c.aliases || [])].some(n => normalizeName(n) === normalizeName(perspective.character || '')))
        : null;
    const povAliases = povCard ? [povCard.name, ...(povCard.aliases || [])] : [];
    const chainBuckets = new Map();
    for (const raw of rawNodes) {
        // Under restricted character perspective, drop disallowed secret nodes BEFORE chain resolution
        // so forbidden secrets can NEVER affect current state, conflict notes, or rankings!
        if (perspective?.mode === 'character') {
            const perm = isAllowedForPerspective(raw, perspective, { disclosureByTopic, knownPeople, povAliases });
            if (!perm.allowed) continue;
        }
        // Canonicalize entityKey via O(1) Map lookup so card-sourced (`item:id`) and prose-sourced (`item:normName`) merge cleanly!
        let canonEntityKey = raw.entityKey;
        if (!raw.cardId && raw.entityName && !raw.entityKey.includes('::')) {
            const norm = normalizeName(raw.entityName);
            const matchedCard = cardByNormName.get(`${raw.entityKind}:${norm}`)
                || ((raw.entityKind === 'general' || raw.entityKind === 'event') ? cardByNormName.get(`any:${norm}`) : null);
            if (matchedCard) canonEntityKey = entityKeyForCard(matchedCard);
        }
        const bucketKey = `${canonEntityKey}::${raw.attribute}`;
        if (!chainBuckets.has(bucketKey)) chainBuckets.set(bucketKey, []);
        chainBuckets.get(bucketKey).push({ ...raw, entityKey: canonEntityKey });
    }

    // Merge event/topic buckets sharing a canonical >= 4-char core (e.g., "城东丝绸坊失火" & "丝绸坊失火", "东井井水变苦" & "井水变苦")
    const eventBucketKeys = [...chainBuckets.keys()]
        .filter(k => (k.startsWith('event:') || k.startsWith('topic:')) && k.endsWith('::fact'))
        .sort((a, b) => a.length - b.length);
    for (let i = 0; i < eventBucketKeys.length; i++) {
        const shortKey = eventBucketKeys[i];
        if (!chainBuckets.has(shortKey)) continue;
        const shortCore = shortKey.replace(/^(?:event|topic):/, '').replace(/::fact$/, '');
        if (shortCore.length < 4) continue;
        for (let j = i + 1; j < eventBucketKeys.length; j++) {
            const longKey = eventBucketKeys[j];
            if (!chainBuckets.has(longKey)) continue;
            const longCore = longKey.replace(/^(?:event|topic):/, '').replace(/::fact$/, '');
            if (longCore.length > shortCore.length && (longCore.endsWith(shortCore) || longCore.includes(shortCore))) {
                const targetList = chainBuckets.get(shortKey);
                const shortEntKey = targetList[0]?.entityKey || shortKey.replace(/::fact$/, '');
                const shortEntName = targetList[0]?.entityName || shortCore;
                for (const moved of chainBuckets.get(longKey)) {
                    targetList.push({ ...moved, entityKey: shortEntKey, entityName: shortEntName });
                }
                chainBuckets.delete(longKey);
            }
        }
    }

    const chains = new Map();
    const conflicts = [];
    const floorRoles = new Map(); // floor -> { floor, roles: Set, tags: [], nodes: [], primaryNature, entityKeys: Set }

    const touchFloorRole = (floor, node, roleLabel) => {
        if (!Number.isInteger(floor) || floor < 0) return;
        let entry = floorRoles.get(floor);
        if (!entry) {
            entry = {
                floor,
                roles: new Set(),
                nodes: [],
                entityKeys: new Set(),
                hasCurrentFinal: false,
                hasOriginInitial: false,
                hasSuperseded: false,
                hasRefuted: false,
                hasUnconfirmedRumor: false,
                hasPlan: false,
                hasSubjectiveBelief: false,
                hasDisputed: false,
                hasPermanentEvent: false,
                supersededByFloor: null,
                refutedByFloor: null,
            };
            floorRoles.set(floor, entry);
        }
        entry.roles.add(roleLabel);
        entry.nodes.push(node);
        entry.entityKeys.add(node.entityKey);
        if (roleLabel === 'current_final') entry.hasCurrentFinal = true;
        if (roleLabel === 'origin_initial') entry.hasOriginInitial = true;
        if (roleLabel === 'intermediate_superseded' || roleLabel === 'superseded') {
            entry.hasSuperseded = true;
            if (Number.isInteger(node.validUntilFloor)) {
                entry.supersededByFloor = entry.supersededByFloor == null
                    ? node.validUntilFloor
                    : Math.max(entry.supersededByFloor, node.validUntilFloor);
            }
        }
        if (roleLabel === 'refuted_rumor') {
            entry.hasRefuted = true;
            if (node.refutingFloors?.length) {
                entry.refutedByFloor = Math.max(...node.refutingFloors);
            }
        }
        if (roleLabel === 'unconfirmed_rumor') entry.hasUnconfirmedRumor = true;
        if (roleLabel === 'unexecuted_plan') entry.hasPlan = true;
        if (roleLabel === 'subjective_belief') entry.hasSubjectiveBelief = true;
        if (roleLabel === 'disputed_conflict') entry.hasDisputed = true;
        if (roleLabel === 'permanent_event') entry.hasPermanentEvent = true;
    };

    for (const [bucketKey, list] of chainBuckets) {
        // Order chronologically: flashbacks first, then comparable storyTimeRank (unless a time-loop reset
        // resets storyTime back to Day 1, in which case sourceFloor governs!), then sourceFloor.
        const ordered = list.slice().sort((a, b) => {
            if (a.isFlashback !== b.isFlashback) return a.isFlashback ? -1 : 1;
            if (!a.isTimeReset && !b.isTimeReset) {
                const tc = compareStoryTimeRanks(a.storyTimeRank, b.storyTimeRank);
                if (tc !== null && tc !== 0) return tc;
            }
            const fa = Number.isInteger(a.sourceFloor) ? a.sourceFloor : -1;
            const fb = Number.isInteger(b.sourceFloor) ? b.sourceFloor : -1;
            if (fa !== fb) return fa - fb;
            const srcRank = n => (n.sourceOrigin === 'prose_floor' ? 1 : 0);
            return srcRank(a) - srcRank(b);
        });

        let activeNode = null;
        let hasOpenDispute = false;
        const resolvedNodes = [];

        for (let i = 0; i < ordered.length; i++) {
            const node = {
                ...ordered[i],
                validFromFloor: ordered[i].sourceFloor,
                validUntilFloor: null,
                prevNodeId: null,
                nextNodeId: null,
                isCurrentValid: false,
                relationToPrev: null,
            };

            if (node.nature === FACT_NATURES.PERMANENT_EVENT) {
                node.isCurrentValid = true;
                resolvedNodes.push(node);
                touchFloorRole(node.sourceFloor, node, 'permanent_event');
                continue;
            }
            if (node.nature === FACT_NATURES.DISPUTED_CONFLICT) {
                hasOpenDispute = true;
                node.isCurrentValid = false;
                resolvedNodes.push(node);
                conflicts.push({
                    entityKey: node.entityKey,
                    entityName: node.entityName,
                    attribute: node.attribute,
                    relation: EVIDENCE_RELATIONS.COEXIST,
                    resolved: false,
                    winnerFloor: null,
                    loserFloor: node.sourceFloor,
                    reason: 'open_card_conflict',
                });
                touchFloorRole(node.sourceFloor, node, 'disputed_conflict');
                continue;
            }

            if (!activeNode) {
                activeNode = node;
                if (node.isFlashback) {
                    node.nature = FACT_NATURES.SUPERSEDED_STATE;
                    node.isCurrentValid = false;
                } else {
                    node.isCurrentValid = node.nature === FACT_NATURES.CURRENT_STATE;
                }
                resolvedNodes.push(node);
                continue;
            }

            // If an open dispute was previously active and a higher-tier verified proof / user retcon arrives,
            // resolve the dispute cleanly in favor of the verified proof!
            if (hasOpenDispute && (node.credibilityTier >= 3 || node.userLocked || node.isClarificationOrProof)) {
                hasOpenDispute = false;
                for (const prev of resolvedNodes) {
                    if (prev.nature === FACT_NATURES.DISPUTED_CONFLICT) {
                        prev.nature = FACT_NATURES.SUPERSEDED_STATE;
                        prev.isCurrentValid = false;
                        prev.validUntilFloor = node.sourceFloor;
                        if (Number.isInteger(node.sourceFloor) && !prev.refutingFloors.includes(node.sourceFloor)) {
                            prev.refutingFloors.push(node.sourceFloor);
                        }
                    }
                }
                node.nature = FACT_NATURES.CURRENT_STATE;
                node.isCurrentValid = true;
                activeNode = node;
                resolvedNodes.push(node);
                conflicts.push({
                    entityKey: node.entityKey,
                    entityName: node.entityName,
                    attribute: node.attribute,
                    relation: EVIDENCE_RELATIONS.REFUTE,
                    resolved: true,
                    winnerFloor: node.sourceFloor,
                    loserFloor: null,
                    reason: 'verified_proof_resolves_open_dispute',
                });
                continue;
            }

            const verdict = classifyEvidenceRelation(activeNode, node);
            node.relationToPrev = verdict.relation;

            if (verdict.disputed) {
                hasOpenDispute = true;
                activeNode.nature = FACT_NATURES.DISPUTED_CONFLICT;
                activeNode.isCurrentValid = false;
                node.nature = FACT_NATURES.DISPUTED_CONFLICT;
                node.isCurrentValid = false;
                resolvedNodes.push(node);
                conflicts.push({
                    entityKey: node.entityKey,
                    entityName: node.entityName,
                    attribute: node.attribute,
                    relation: verdict.relation,
                    resolved: false,
                    winnerFloor: null,
                    loserFloor: null,
                    floors: [activeNode.sourceFloor, node.sourceFloor].filter(Number.isInteger),
                    reason: verdict.reason,
                });
                continue;
            }

            if (verdict.relation === EVIDENCE_RELATIONS.SUPERSEDE) {
                activeNode.nature = FACT_NATURES.SUPERSEDED_STATE;
                activeNode.isCurrentValid = false;
                activeNode.validUntilFloor = node.sourceFloor;
                activeNode.nextNodeId = node.id;
                node.prevNodeId = activeNode.id;
                node.nature = node.actionType === 'cancel' ? FACT_NATURES.RETRACTED_OR_NEGATED : FACT_NATURES.CURRENT_STATE;
                node.isCurrentValid = node.nature === FACT_NATURES.CURRENT_STATE;
                activeNode = node;
                resolvedNodes.push(node);
            } else if (verdict.relation === EVIDENCE_RELATIONS.REFUTE) {
                const winner = verdict.winner === node ? node : activeNode;
                const loser = verdict.loser === node ? node : activeNode;
                loser.nature = FACT_NATURES.RETRACTED_OR_NEGATED;
                loser.isCurrentValid = false;
                if (Number.isInteger(winner.sourceFloor) && !loser.refutingFloors.includes(winner.sourceFloor)) {
                    loser.refutingFloors.push(winner.sourceFloor);
                }
                if (winner === node) {
                    loser.validUntilFloor = node.sourceFloor;
                    loser.nextNodeId = node.id;
                    node.prevNodeId = loser.id;
                    node.nature = node.actionType === 'cancel' ? FACT_NATURES.RETRACTED_OR_NEGATED : FACT_NATURES.CURRENT_STATE;
                    node.isCurrentValid = node.nature === FACT_NATURES.CURRENT_STATE;
                    activeNode = node;
                } else {
                    winner.isCurrentValid = winner.nature === FACT_NATURES.CURRENT_STATE;
                }
                resolvedNodes.push(node);
                conflicts.push({
                    entityKey: node.entityKey,
                    entityName: node.entityName,
                    attribute: node.attribute,
                    relation: EVIDENCE_RELATIONS.REFUTE,
                    resolved: true,
                    winnerFloor: winner.sourceFloor,
                    loserFloor: loser.sourceFloor,
                    reason: verdict.reason,
                });
            } else if (verdict.relation === EVIDENCE_RELATIONS.UPDATE) {
                if (verdict.winner === node) {
                    activeNode.nature = activeNode.nature === FACT_NATURES.PLAN_OR_PROMISE
                        ? FACT_NATURES.SUPERSEDED_STATE
                        : FACT_NATURES.SUPERSEDED_STATE;
                    activeNode.isCurrentValid = false;
                    activeNode.validUntilFloor = node.sourceFloor;
                    activeNode.nextNodeId = node.id;
                    node.prevNodeId = activeNode.id;
                    node.isCurrentValid = node.nature === FACT_NATURES.CURRENT_STATE;
                    activeNode = node;
                }
                resolvedNodes.push(node);
            } else if (verdict.relation === EVIDENCE_RELATIONS.DIFFERENT_TIME) {
                // Earlier flashback/recollection does NOT displace active present state!
                if (verdict.loser === node) {
                    node.nature = FACT_NATURES.SUPERSEDED_STATE;
                    node.isCurrentValid = false;
                    node.validUntilFloor = activeNode.sourceFloor;
                }
                resolvedNodes.push(node);
            } else if (verdict.relation === EVIDENCE_RELATIONS.DIFFERENT_BELIEF) {
                if (verdict.winner === node) {
                    node.isCurrentValid = node.nature === FACT_NATURES.CURRENT_STATE;
                    activeNode = node;
                }
                resolvedNodes.push(node);
            } else {
                // SUPPLEMENT / COEXIST
                if (verdict.winner === node && node.nature === FACT_NATURES.CURRENT_STATE) {
                    if (Number.isInteger(activeNode.sourceFloor) && !node.supportingFloors.includes(activeNode.sourceFloor)) {
                        node.supportingFloors.push(activeNode.sourceFloor);
                    }
                    node.isCurrentValid = true;
                    // Earlier duplicate corroboration stays valid support unless superseded
                    activeNode = node;
                }
                resolvedNodes.push(node);
            }
        }

        // Retroactively mark any earlier rumor/speculation nodes in the same chain that were refuted by a verified final node!
        const finalVerified = [...resolvedNodes].reverse().find(n => n.isCurrentValid && n.credibilityTier >= 3) || null;
        if (finalVerified) {
            for (const n of resolvedNodes) {
                if (n === finalVerified) continue;
                if (n.nature === FACT_NATURES.RUMOR_OR_SPECULATION || (n.credibilityTier <= 1 && n.nature !== FACT_NATURES.PLAN_OR_PROMISE && n.nature !== FACT_NATURES.SUBJECTIVE_BELIEF)) {
                    if (finalVerified.isExplicitRefutation || finalVerified.isClarificationOrProof || normalizeName(n.value) !== normalizeName(finalVerified.value)) {
                        n.nature = FACT_NATURES.RETRACTED_OR_NEGATED;
                        n.isCurrentValid = false;
                        if (Number.isInteger(finalVerified.sourceFloor) && !n.refutingFloors.includes(finalVerified.sourceFloor)) {
                            n.refutingFloors.push(finalVerified.sourceFloor);
                        }
                        if (!conflicts.some(c => c.loserFloor === n.sourceFloor && c.winnerFloor === finalVerified.sourceFloor && c.entityKey === n.entityKey)) {
                            conflicts.push({
                                entityKey: n.entityKey,
                                entityName: n.entityName,
                                attribute: n.attribute,
                                relation: EVIDENCE_RELATIONS.REFUTE,
                                resolved: true,
                                winnerFloor: finalVerified.sourceFloor,
                                loserFloor: n.sourceFloor,
                                reason: 'batch_verified_refutes_rumor',
                            });
                        }
                    }
                }
            }
        }

        // Assign semantic floor roles across this chain
        const stateNodes = resolvedNodes.filter(n =>
            n.nature === FACT_NATURES.CURRENT_STATE || n.nature === FACT_NATURES.SUPERSEDED_STATE,
        );
        const originNode = stateNodes[0] || null;
        const currentNode = hasOpenDispute
            ? null
            : ([...resolvedNodes].reverse().find(n => n.isCurrentValid && n.nature === FACT_NATURES.CURRENT_STATE) || null);

        for (const n of resolvedNodes) {
            if (n.nature === FACT_NATURES.DISPUTED_CONFLICT) {
                touchFloorRole(n.sourceFloor, n, 'disputed_conflict');
            } else if (n.nature === FACT_NATURES.RETRACTED_OR_NEGATED) {
                touchFloorRole(n.sourceFloor, n, 'refuted_rumor');
            } else if (n.nature === FACT_NATURES.RUMOR_OR_SPECULATION) {
                touchFloorRole(n.sourceFloor, n, 'unconfirmed_rumor');
            } else if (n.nature === FACT_NATURES.PLAN_OR_PROMISE) {
                touchFloorRole(n.sourceFloor, n, 'unexecuted_plan');
            } else if (n.nature === FACT_NATURES.SUBJECTIVE_BELIEF) {
                touchFloorRole(n.sourceFloor, n, 'subjective_belief');
            } else if (n === currentNode) {
                touchFloorRole(n.sourceFloor, n, 'current_final');
                if (stateNodes.length === 1 && n === originNode) {
                    touchFloorRole(n.sourceFloor, n, 'origin_initial');
                }
            } else if (n === originNode && stateNodes.length >= 2) {
                touchFloorRole(n.sourceFloor, n, 'origin_initial');
                touchFloorRole(n.sourceFloor, n, 'superseded');
            } else if (n.nature === FACT_NATURES.SUPERSEDED_STATE) {
                touchFloorRole(n.sourceFloor, n, 'intermediate_superseded');
            }
        }

        chains.set(bucketKey, {
            key: bucketKey,
            entityKey: resolvedNodes[0]?.entityKey || '',
            entityName: resolvedNodes[0]?.entityName || '',
            entityKind: resolvedNodes[0]?.entityKind || 'general',
            attribute: resolvedNodes[0]?.attribute || '',
            nodes: resolvedNodes,
            originNode,
            currentNode,
            hasOpenDispute,
            hasTransition: stateNodes.length >= 2,
            hasRefutedRumor: resolvedNodes.some(n => n.nature === FACT_NATURES.RETRACTED_OR_NEGATED),
            hasUnconfirmed: resolvedNodes.some(n => n.nature === FACT_NATURES.RUMOR_OR_SPECULATION),
            hasBelief: resolvedNodes.some(n => n.nature === FACT_NATURES.SUBJECTIVE_BELIEF),
        });
    }

    return {
        chains,
        conflicts,
        floorRoles,
        disclosureByTopic,
        knownPeople,
        stats: {
            chainCount: chains.size,
            transitionChainCount: [...chains.values()].filter(c => c.hasTransition).length,
            resolvedConflictCount: conflicts.filter(c => c.resolved).length,
            openDisputeCount: conflicts.filter(c => !c.resolved).length,
            trackedFloors: floorRoles.size,
        },
    };
}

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
import { getHash, normalizeChineseWeekdays } from '../shared/text.js';
import { parseStoryTimeRank, compareStoryTimeRanks } from './query-intent.js';
import {
    analyzeProseEpistemicProfile,
    classifyEvidenceRelation,
    EVIDENCE_RELATIONS,
    FACT_NATURES,
    INNER_THOUGHT_RE,
    isAllowedForPerspective,
} from './conflict-epistemic.js';
import { isRestrictedPerspective, resolvePerspectivePeople } from '../shared/entity-match.js';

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
const ITEM_NOUN_RE = /([^\s，,。！？!?；;：:"“”'‘’（）()【】\[\]把将给拿取带借还送丢偷藏留交找看对在的了着过是有和与跟向被由从到这那一某曾又却再仍还已刚正]{0,4}(?:钥匙|密匙|药匙|铜钥|玉佩|玉坠|玉牌|玉印|玉符|玉簪|玉珏|扳指|戒指|银戒|印章|印鉴|印盒|印箱|令牌|舵令|符牌|信物|怀表|匕首|短匕|短剑|短刀|佩剑|长剑|剑穗|手札|手记|日记|账本|账册|地契|金契|密信|密函|地图|卷轴|徽章|舵徽|吊坠|项链|发簪|耳坠|手镯|锦囊|药瓶|药碾|解药|护符|怀刀|铜镜|罗盘|星盘|银哨|铜哨|角哨|警哨|铁哨|骨哨|竹哨|哨子|船票|车票|通行证|密钥卡|门禁卡|信号灯|航灯|矿灯|望远镜|指南针|档案袋|U盘|硬盘|契约|盒|匣|酒壶|茶盏|茶壶|算盘|铃铛|驼铃|铜铃|银铃|铁铃|金铃|风铃|梳子|折扇|镇纸|水囊|古砚|针匣|香炉|主帆|铜筒|雪参|书签|屏风|沙漏|铁箱|避水珠|六分仪|烟斗|短笛|戒尺))/g;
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

// Matching depends on labels, trigger cues, participants, time/place cues, and relation parties,
// even if IDs stay stable. Preserve order because some extraction paths iterate cards in order.
function observationCardSignature(cards) {
    if (!Array.isArray(cards) || !cards.length) return 'nocards';
    const raw = JSON.stringify(cards.map(card => {
        const f = card?.fields && typeof card.fields === 'object' ? card.fields : null;
        return [
            card?.id || '',
            card?.kind || '',
            card?.name || '',
            Array.isArray(card?.aliases) ? card.aliases : [],
            Array.isArray(card?.triggers) ? card.triggers : [],
            f ? [
                f['双方'] || '',
                f['参与者'] || '',
                f['人物'] || '',
                f['涉及人物'] || '',
                f['期限'] || '',
                f['时间'] || '',
                f['日期'] || '',
                f['地点'] || '',
                f['内容'] || '',
                f['起因'] || '',
            ] : null,
        ];
    }));
    return `${getHash(raw)}:${raw.length}`;
}

function cloneObservation(obs) {
    return {
        ...obs,
        knownBy: Array.isArray(obs.knownBy) ? obs.knownBy.slice() : [],
        uninformedBy: Array.isArray(obs.uninformedBy) ? obs.uninformedBy.slice() : [],
        povRestriction: obs.povRestriction ? {
            ...obs.povRestriction,
            restrictedTo: Array.isArray(obs.povRestriction.restrictedTo) ? obs.povRestriction.restrictedTo.slice() : [],
            hiddenFrom: Array.isArray(obs.povRestriction.hiddenFrom) ? obs.povRestriction.hiddenFrom.slice() : [],
        } : null,
        supportingFloors: Array.isArray(obs.supportingFloors) ? obs.supportingFloors.slice() : [],
        refutingFloors: Array.isArray(obs.refutingFloors) ? obs.refutingFloors.slice() : [],
        ...(Array.isArray(obs.ambiguousCardIds) ? { ambiguousCardIds: obs.ambiguousCardIds.slice() } : {}),
        ...(Array.isArray(obs.participants) ? { participants: obs.participants.slice() } : {}),
        ...(Array.isArray(obs.places) ? { places: obs.places.slice() } : {}),
        ...(Array.isArray(obs.timeCues) ? { timeCues: obs.timeCues.slice() } : {}),
    };
}

const PROMISE_DELAY_RE = /(?:延期到|推迟到|改期至)/;
const PROMISE_RESCHEDULE_RE = /(?:延期到|推迟到|改期(?:至|到)?|改到|改在|改至|改为|换到|移到|调整到|顺延到|延后到|提前到)/;
const PROMISE_EVENT_NOUN_RE = /(?:约定|会面|见面|碰头|约会|相约|喝茶|赴约|聚会|面谈|商议|计划|行程|安排)/;
const HYPO_ITEM_GUARD_RE = /(?:如果|要是|倘若|假如|万一|假设|梦见|做梦|梦里|梦中)/;
const NON_PERSON_PAIR_STOP_RE = /^(?:原定|原本|原来|原先|之前|后来|今天|明天|后天|昨天|今晚|明晚|周五|周六|周日|周一|周二|周三|周四|上午|下午|晚上|清晨|傍晚|茶馆|渡口|码头|车站|广场|花店|邮局|会面|见面|碰头|约定|计划|事情|时间|地点|消息|电话|短信|大家|众人|他们|她们|我们|你们|自己|对方|停业|取消|别人|外人|路人|有人|没人|这里|那里|那场|这场|旧约|新约)$/;

export function extractProseParticipants(sentence = '', knownPeople = [], { includeQueryPairs = false } = {}) {
    const out = [];
    const add = raw => {
        const clean = String(raw || '').trim();
        if (clean.length < 2 || clean.length > 6) return;
        if (NON_PERSON_PAIR_STOP_RE.test(clean)) return;
        if (/[的了着过在把将到去来有是要没不又再都还已刚正很也与和跟同给向对被由从]/.test(clean)) return;
        if (!out.includes(clean)) out.push(clean);
    };
    for (const p of (Array.isArray(knownPeople) ? knownPeople : [])) {
        if (p && p.length >= 2 && sentence.includes(p)) add(p);
    }
    if (out.length < 2) {
        const pairPatterns = [
            /(?:^|[，,。！？!?；;\s])([\u4e00-\u9fa5]{2,3})(?:和|与|跟|同)([\u4e00-\u9fa5]{2,3})(?=(?:彻底|正式|最终|已经|已|又|再度|再次|还是|临时|只好|决定|随后|干脆|直接)?(?:约定|相约|约好|把|将|在|去|取消|改|推迟|延期|决定|打算|一起))/g,
            /(?:^|[，,。！？!?；;\s])([\u4e00-\u9fa5]{2,3})(?:给|向|对)([\u4e00-\u9fa5]{2,3})(?=打电话|打去电话|发短信|发消息|传话|通知|留话|写信|说)/g,
        ];
        if (includeQueryPairs) {
            pairPatterns.push(
                /(?:^|[，,。！？!?；;\s])([\u4e00-\u9fa5]{2,3})(?:和|与|跟|同)([\u4e00-\u9fa5]{2,3})(?=(?:周|星期|礼拜|今天|明天|后天|昨天|原定|原本|原先|原来|最初|现在|目前|还|的|那场|那次|那回|之前|早先))/g,
            );
        }
        for (const re of pairPatterns) {
            re.lastIndex = 0;
            let m;
            while ((m = re.exec(sentence))) {
                add(m[1]);
                add(m[2]);
            }
        }
    }
    return out;
}

function extractProsePlaces(sentence = '') {
    const out = [];
    const add = raw => {
        const clean = String(raw || '').trim().replace(/^[的了着在到于去]+/, '').replace(/[里内中处上下的]$/, '').trim();
        if (clean.length < 2 || clean.length > 6) return;
        if (/[的了着过在把将给向对和与跟点分时午]/.test(clean)) return;
        if (/^(?:周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|明天|今天|后天|这里|那里|原定|原来|见面|会面|碰头|约定|时候|时间|地方|打电话|发短信)$/.test(clean)) return;
        if (!out.includes(clean)) out.push(clean);
    };
    const patterns = [
        /(?:在|于|到|去)([\u4e00-\u9fa5]{2,5}?)(?:碰头|见面|会面|喝茶|吃饭|相见|相约|等候|见)/g,
        /(?:改到|改在|改至|换到|移到)(?:[^，,。！？!?；;]{0,12}?的)?([\u4e00-\u9fa5]{2,5})(?=[，,。！？!?；;]|$|碰头|见面|会面|喝茶|见)/g,
        /(?:^|[，,。！？!?；;\s])([\u4e00-\u9fa5]{2,5}?)(?:停业|关门|歇业|封锁|失火|塌方)/g,
        /(?:^|[，,。！？!?；;\s把将在到于的])([\u4e00-\u9fa5]{2,5}?)(?:的)?(?:会面|见面|碰头|约定)/g,
    ];
    for (const re of patterns) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(sentence))) add(m[1]);
    }
    return out;
}

function extractProseTimeCues(sentence = '') {
    const cues = new Set();
    const norm = normalizeChineseWeekdays(sentence);
    THREAD_TIME_CUE_RE.lastIndex = 0;
    let m;
    while ((m = THREAD_TIME_CUE_RE.exec(norm))) {
        const tok = String(m[0] || '').trim();
        if (tok.length >= 2) {
            cues.add(tok);
            const wd = tok.match(/^周[一二三四五六日]/);
            if (wd) cues.add(wd[0]);
        }
    }
    for (const wd of (norm.match(/周[一二三四五六日]/g) || [])) {
        cues.add(wd);
    }
    return [...cues];
}

const THREAD_TIME_CUE_RE = /(?:(?:周|星期|礼拜)[一二三四五六日天]|第[0-9一二三四五六七八九十百零两]+[日天夜回章幕月]|[0-9一二三四五六七八九十]+月[0-9一二三四五六七八九十]+[日号]|(?:初|十|廿|卅)[一二三四五六七八九十]|(?:上午|下午|晚上|傍晚|清晨|午后|夜间|深夜|凌晨|子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时)?[0-9一二三四五六七八九十]+点(?:半|[0-9一二三四五六七八九十]+分)?|(?:今|明|后|昨|前)[天日夜早晚]|(?:端午|中秋|元宵|重阳|冬至|除夕|立春|清明))/g;

function extractThreadParticipants(card) {
    const f = card?.fields && typeof card.fields === 'object' ? card.fields : {};
    const raw = [f['参与者'], f['人物'], f['涉及人物'], f['双方']].filter(Boolean).join('、');
    return [...new Set(
        raw.split(/[与和跟同、,，/&+；;\s]+/)
            .map(s => s.trim())
            .filter(s => s.length >= 2),
    )];
}

function extractThreadTimeCues(card) {
    const f = card?.fields && typeof card.fields === 'object' ? card.fields : {};
    const raw = normalizeChineseWeekdays([f['期限'], f['时间'], f['日期'], f['内容'], card?.name].filter(Boolean).join(' '));
    const cues = new Set();
    THREAD_TIME_CUE_RE.lastIndex = 0;
    let m;
    while ((m = THREAD_TIME_CUE_RE.exec(raw))) {
        const tok = String(m[0] || '').trim();
        if (tok.length >= 2) {
            cues.add(tok);
            const wd = tok.match(/^周[一二三四五六日]/);
            if (wd) cues.add(wd[0]);
        }
    }
    for (const wd of (raw.match(/周[一二三四五六日]/g) || [])) {
        cues.add(wd);
    }
    return [...cues];
}

function extractThreadPlaceOrContentCues(card) {
    const f = card?.fields && typeof card.fields === 'object' ? card.fields : {};
    const out = new Set();
    for (const tr of (card?.triggers || [])) {
        const s = String(tr || '').trim();
        if (s.length >= 2) out.add(s);
    }
    for (const raw of [f['地点'], f['起因']]) {
        for (const part of String(raw || '').split(/[与和跟同、,，。！？!?；;\s]+/)) {
            const s = part.trim();
            if (s.length >= 2 && s.length <= 12) out.add(s);
        }
    }
    return [...out];
}

// Order-independent thread candidate disambiguation: triggers only propose candidates;
// when multiple thread cards match, require a unique direct name/alias hit or strict
// dominance on non-shared participants/date/place cues, else leave ambiguous for verification.
function resolveMatchingThreadCard(threadCards, sentence) {
    const normSentence = normalizeChineseWeekdays(sentence);
    const matched = threadCards.filter(tc =>
        [tc.name, ...(tc.aliases || []), ...(tc.triggers || [])].some(k => k && (sentence.includes(k) || normSentence.includes(normalizeChineseWeekdays(k)))),
    );
    if (matched.length === 0) return { card: null, ambiguous: false, candidates: [] };
    if (matched.length === 1) return { card: matched[0], ambiguous: false, candidates: matched };

    const meta = matched.map(tc => ({
        card: tc,
        directNameHit: [tc.name, ...(tc.aliases || [])].some(k => k && k.length >= 2 && (sentence.includes(k) || normSentence.includes(normalizeChineseWeekdays(k)))),
        participants: extractThreadParticipants(tc),
        timeCues: extractThreadTimeCues(tc),
        placeCues: extractThreadPlaceOrContentCues(tc),
    }));

    const directWinners = meta.filter(m => m.directNameHit);
    if (directWinners.length === 1) {
        return { card: directWinners[0].card, ambiguous: false, candidates: matched };
    }
    if (directWinners.length > 1) {
        return { card: null, ambiguous: true, candidates: matched };
    }

    const totalCands = meta.length;
    const countShared = getter => {
        const counts = new Map();
        for (const item of meta) {
            for (const cue of new Set(getter(item))) {
                counts.set(cue, (counts.get(cue) || 0) + 1);
            }
        }
        return counts;
    };
    const pCounts = countShared(m => m.participants);
    const tCounts = countShared(m => m.timeCues);
    const plCounts = countShared(m => m.placeCues);

    const cueSets = meta.map(m => {
        const cues = new Set();
        for (const p of m.participants) {
            if ((pCounts.get(p) || 0) < totalCands && sentence.includes(p)) cues.add(`p:${p}`);
        }
        for (const t of m.timeCues) {
            const normT = normalizeChineseWeekdays(t);
            if ((tCounts.get(t) || 0) < totalCands && (sentence.includes(t) || normSentence.includes(normT))) cues.add(`t:${normT}`);
        }
        for (const pl of m.placeCues) {
            if ((plCounts.get(pl) || 0) < totalCands && sentence.includes(pl)) cues.add(`pl:${pl}`);
        }
        return { card: m.card, cues };
    });

    const dominators = cueSets.filter(cand => {
        if (cand.cues.size === 0) return false;
        return cueSets.every(other => {
            if (other === cand) return true;
            if (other.cues.size >= cand.cues.size) return false;
            for (const c of other.cues) {
                if (!cand.cues.has(c)) return false;
            }
            return true;
        });
    });

    if (dominators.length === 1) {
        return { card: dominators[0].card, ambiguous: false, candidates: matched };
    }
    return { card: null, ambiguous: true, candidates: matched };
}

/**
 * Extracts structured, evidence-backed state observations from a single floor's prose.
 * Cached by `(floor, textHash, swipeKey, entitySig, peopleSig)` for O(1) warm lookup on repeated turns.
 */
export function extractProseStateObservations(floor, rawText, {
    speaker = '',
    isUser = false,
    knownCards = [],
    knownPeople = [],
    storyTime = '',
    swipeKey = '',
    cardSignature = null,
} = {}) {
    const text = String(rawText || '').trim();
    if (!text) return [];
    const cards = Array.isArray(knownCards) ? knownCards : [];
    const people = [...new Set([
        ...(Array.isArray(knownPeople) ? knownPeople : []),
        ...cards.filter(c => c?.kind === 'person').flatMap(c => [c.name, ...(c.aliases || [])]),
    ].map(s => String(s || '').trim()).filter(s => s.length >= 2))];

    const entitySig = cardSignature ?? observationCardSignature(cards);
    const peopleRaw = people.length ? JSON.stringify(people) : '';
    const peopleSig = peopleRaw ? `${getHash(peopleRaw)}:${peopleRaw.length}` : 'nopeople';
    const cacheKey = JSON.stringify([floor, getHash(text), text.length, speaker, Boolean(isUser), storyTime || '', swipeKey || '', entitySig, peopleSig]);
    if (proseObsCache.has(cacheKey)) {
        const hit = proseObsCache.get(cacheKey);
        proseObsCache.delete(cacheKey);
        proseObsCache.set(cacheKey, hit);
        return hit.map(cloneObservation);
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
            ...(obs.pendingVerification ? { pendingVerification: true } : {}),
            ...(Array.isArray(obs.ambiguousCardIds) && obs.ambiguousCardIds.length ? { ambiguousCardIds: obs.ambiguousCardIds.slice() } : {}),
            ...(obs.isTerminalCancel ? { isTerminalCancel: true } : {}),
            ...(obs.promiseStatus ? { promiseStatus: obs.promiseStatus } : {}),
            ...(Array.isArray(obs.participants) && obs.participants.length ? { participants: obs.participants.slice() } : {}),
            ...(Array.isArray(obs.places) && obs.places.length ? { places: obs.places.slice() } : {}),
            ...(Array.isArray(obs.timeCues) && obs.timeCues.length ? { timeCues: obs.timeCues.slice() } : {}),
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

                // Guard counterfactual wishes/regrets, conditional hypotheticals ("要是交给他呢？"), and pure questions ("他接到了吗？")
                if (spanProf.isCounterfactual || spanProf.isQuestion || (spanProf.isDreamOrHypo && HYPO_ITEM_GUARD_RE.test(span))) return;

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

            const hasSurfaceWithInnerWary = /(?:表面(?:上)?(?:道歉|握手|和解|和好|客气|微笑|原谅)[^。！？!\n]{0,20}(?:心里|心中|心底|内心|暗自|实则|却)[^。！？!\n]{0,14}(?:戒备|提防|防备|警惕|记恨|不满|放不下|并未原谅|没有原谅|怀疑))/.test(sentence);
            if (hasSurfaceWithInnerWary) {
                // Non-mechanical B-04 rule: surface apology/handshake with inner wariness NEVER establishes mutual reconciliation!
                pushObs({
                    ...relBase,
                    attribute: 'relationship_public_action',
                    value: '公开道歉/握手（表面互动，未确认双方内心和解）',
                    actionType: 'public_action',
                    isStateTransitionAction: true,
                    knownBy: [],
                    uninformedBy: [],
                    povRestriction: null,
                });
            } else if (!isOnlyMinor && !REL_TSUNDERE_GUARD_RE.test(sentence)) {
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
            // Directional attitude detection (emits BOTH `A->B` and `B->A` independently, gating private inner attitudes!)
            if (mentionedPeople.length >= 2) {
                const [p1, p2] = mentionedPeople;
                const attRe = new RegExp(`(${escapeRegExp(p1)}|${escapeRegExp(p2)})[^，,。！？!?；;\n]{0,14}?(?:对(${escapeRegExp(p1)}|${escapeRegExp(p2)})|心里|心中|内心|暗自|暗中|私下|始终|依然)?[^，,。！？!?；;\n]{0,10}?(信任|怀疑|提防|防备|戒备|警惕|怨恨|敌视|倾心|信赖|忌惮|原谅|释怀|不再计较)`, 'g');
                const seenDir = new Set();
                let am;
                while ((am = attRe.exec(sentence))) {
                    if (!am[1] || !am[3]) continue;
                    const subj = am[1];
                    const obj = am[2] && am[2] !== subj ? am[2] : (subj === p1 ? p2 : p1);
                    const dk = `${normalizeName(subj)}->${normalizeName(obj)}`;
                    if (seenDir.has(dk)) continue;
                    seenDir.add(dk);
                    const isPrivateInner = INNER_THOUGHT_RE.test(am[0]) || /(?:心里|心中|内心|暗自|暗中|私下)/.test(am[0]);
                    pushObs({
                        ...relBase,
                        attribute: `attitude:${dk}`,
                        value: `${subj}对${obj}：${am[3]}`,
                        actionType: 'attitude',
                        isStateTransitionAction: true,
                        ...(isPrivateInner
                            ? {
                                knownBy: [subj],
                                uninformedBy: [obj],
                                povRestriction: { secret: true, knownBy: [subj], restrictedTo: [subj], hiddenFrom: [obj] },
                            }
                            : {}),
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

        // Promises / Threads (including schedule, reschedule/replace, pure cancel, re-promise, and follow-up task chains)
        const hasFollowupTask = /(?:引出后续任务|衍生[^，,。]{0,6}任务|新的后续任务)/.test(sentence);
        const hasRePromise = /(?:重新立约|重新承诺|重新约定)/.test(sentence);
        const hasLegacyDelay = PROMISE_DELAY_RE.test(sentence);
        const hasReschedule = PROMISE_RESCHEDULE_RE.test(sentence) && (hasLegacyDelay || PROMISE_EVENT_NOUN_RE.test(sentence));
        const isHypoOrQuestionPromise = sentProfile.isCounterfactual || sentProfile.isQuestion
            || (sentProfile.isDreamOrHypo && HYPO_ITEM_GUARD_RE.test(sentence));
        if (!isHypoOrQuestionPromise && (sentProfile.isPlanOrPromise || sentProfile.isPlanCancelled || sentProfile.isPlanFulfilled || hasFollowupTask || hasRePromise || hasReschedule)) {
            const threadMatch = resolveMatchingThreadCard(threadCards, sentence);
            const tCard = threadMatch.card;
            const ambiguousCardIds = threadMatch.ambiguous
                ? threadMatch.candidates.map(c => c.id).filter(Boolean).sort()
                : [];
            const participants = extractProseParticipants(sentence, people);
            const places = extractProsePlaces(sentence);
            const timeCues = extractProseTimeCues(sentence);
            const pairKey = participants.length >= 2
                ? `promise:pair:${participants.slice(0, 2).map(normalizeName).sort().join('&')}`
                : '';
            const topic = tCard
                ? { key: `thread:${tCard.id}`, name: tCard.name }
                : threadMatch.ambiguous
                    ? {
                        key: `thread:ambiguous:${ambiguousCardIds.join('+') || 'multi'}`,
                        name: `待核实约定（${threadMatch.candidates.map(c => c.name).sort().join(' / ')}）`,
                    }
                    : pairKey
                        ? { key: pairKey, name: `${participants[0]}与${participants[1]}的约定` }
                        : (extractEventTopicKey(sentence, allEntityNames)
                            || ((places.length || timeCues.length)
                                ? { key: `promise:orphan:${places[0] || timeCues[0]}`, name: `${places[0] || timeCues[0]}的约定` }
                                : null));
            if (topic) {
                const isPureCancel = !hasReschedule && !hasRePromise && !hasFollowupTask && !sentProfile.isPlanFulfilled && sentProfile.isPlanCancelled;
                const isActiveTransition = !threadMatch.ambiguous && !effectiveFlashback
                    && (hasFollowupTask || hasRePromise || hasReschedule || sentProfile.isPlanFulfilled || isPureCancel);
                const val = hasFollowupTask ? `衍生后续任务：${clip(sentence, 28)}`
                    : hasRePromise ? `重新立约：${clip(sentence, 28)}`
                        : hasLegacyDelay ? `已延期：${clip(sentence, 28)}`
                            : hasReschedule ? `已改期：${clip(sentence, 36)}`
                                : sentProfile.isPlanFulfilled ? '已兑现/完成'
                                    : isPureCancel ? `已取消/作废：${clip(sentence, 36)}`
                                        : `约定：${clip(sentence, 36)}`;
                const promiseStatus = hasFollowupTask ? 'followup'
                    : hasRePromise ? 'repromised'
                        : hasReschedule ? 'rescheduled'
                            : sentProfile.isPlanFulfilled ? 'fulfilled'
                                : isPureCancel ? 'cancelled'
                                    : 'scheduled';
                const rawNature = threadMatch.ambiguous
                    ? FACT_NATURES.DISPUTED_CONFLICT
                    : (hasFollowupTask || hasRePromise || hasReschedule || sentProfile.isPlanFulfilled)
                        ? FACT_NATURES.CURRENT_STATE
                        : isPureCancel
                            ? FACT_NATURES.RETRACTED_OR_NEGATED
                            : FACT_NATURES.PLAN_OR_PROMISE;
                const finalNature = effectiveFlashback && !threadMatch.ambiguous
                    ? FACT_NATURES.SUPERSEDED_STATE
                    : rawNature;
                pushObs({
                    cardId: tCard?.id || '',
                    entityKey: topic.key,
                    entityName: topic.name,
                    entityKind: 'thread',
                    attribute: 'promise',
                    value: val,
                    actionType: threadMatch.ambiguous ? 'dispute'
                        : hasFollowupTask ? 'followup'
                            : hasRePromise ? 'repromise'
                                : hasReschedule ? 'reschedule'
                                    : sentProfile.isPlanFulfilled ? 'fulfill'
                                        : isPureCancel ? 'cancel'
                                            : 'plan',
                    isStateTransitionAction: isActiveTransition,
                    nature: finalNature,
                    epistemicBasis: sentProfile.epistemicBasis,
                    credibilityTier: threadMatch.ambiguous ? 1
                        : (hasFollowupTask || hasRePromise || hasReschedule || isPureCancel) ? (effectiveFlashback ? 2 : 3)
                            : (sentProfile.isPlanOrPromise ? 1 : sentProfile.credibilityTier),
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
                    promiseStatus,
                    ...(isPureCancel && !threadMatch.ambiguous && !effectiveFlashback ? { isTerminalCancel: true } : {}),
                    ...(participants.length ? { participants } : {}),
                    ...(places.length ? { places } : {}),
                    ...(timeCues.length ? { timeCues } : {}),
                    ...(threadMatch.ambiguous ? { pendingVerification: true, ambiguousCardIds } : {}),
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

    proseObsCache.set(cacheKey, observations.map(cloneObservation));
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
            if (c.kind === 'thread' && Array.isArray(c.triggers) && c.triggers.some(t => t && t.length >= 2 && corpus.includes(t))) return true;
            if (c.kind === 'relationship' && c.fields?.['双方']) {
                const parties = String(c.fields['双方']).split(/[与和跟同、,，/&+\s]+/).filter(pt => pt.length >= 2);
                if (parties.length >= 2 && parties.every(pt => corpus.includes(pt))) return true;
            }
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

    // Compute once per scoped card set outside the floor loop.
    const cardSignature = sortedFloorRecords.length ? observationCardSignature(cards) : null;
    for (const item of sortedFloorRecords) {
        const obsList = extractProseStateObservations(item.floor, item.text, {
            speaker: item.speaker,
            isUser: item.isUser,
            knownCards: cards,
            knownPeople,
            swipeKey: item.swipeKey,
            cardSignature,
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
    const povPeopleInfo = isRestrictedPerspective(perspective)
        ? resolvePerspectivePeople(activeScopedFacts, perspective)
        : null;
    const povAliases = povPeopleInfo?.povAliases || [];
    const chainBuckets = new Map();
    for (const raw of rawNodes) {
        // Under ANY restricted perspective (`character`, `group_intersection`, `public_only`),
        // drop disallowed secret/private-correction nodes BEFORE chain resolution so forbidden
        // disclosures or private corrections NEVER refute an uninformed character's belief or leak!
        if (isRestrictedPerspective(perspective)) {
            const perm = isAllowedForPerspective(raw, perspective, {
                disclosureByTopic,
                knownPeople,
                povAliases,
                scopedFacts: activeScopedFacts,
            });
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

    // Link un-paired prose promise buckets (`topic:*::promise`) to a UNIQUE matching `thread:*` or `promise:pair:*` bucket
    // by shared place/time cues (strictly skipping when 0 or >= 2 candidates match so ambiguity is never guessed).
    const promiseTargets = [...chainBuckets.entries()].filter(([k]) =>
        k.endsWith('::promise') && (k.startsWith('thread:') || k.startsWith('promise:pair:')) && !k.startsWith('thread:ambiguous:'),
    );
    const orphanPromises = [...chainBuckets.keys()].filter(k =>
        k.endsWith('::promise') && !k.startsWith('thread:') && !k.startsWith('promise:pair:'),
    );
    if (promiseTargets.length && orphanPromises.length) {
        const targetCues = promiseTargets.map(([k, nodes]) => {
            const places = new Set(nodes.flatMap(n => n.places || []));
            const times = new Set(nodes.flatMap(n => (n.timeCues || []).map(normalizeChineseWeekdays)));
            const parts = new Set(nodes.flatMap(n => (n.participants || []).map(normalizeName)));
            return { key: k, nodes, places, times, parts };
        });
        for (const orphanKey of orphanPromises) {
            const orphanNodes = chainBuckets.get(orphanKey);
            if (!orphanNodes?.length) continue;
            const oPlaces = new Set(orphanNodes.flatMap(n => n.places || []));
            const oTimes = new Set(orphanNodes.flatMap(n => (n.timeCues || []).map(normalizeChineseWeekdays)));
            const oParts = new Set(orphanNodes.flatMap(n => (n.participants || []).map(normalizeName)));
            const oSnippetNorm = normalizeName(orphanNodes.map(n => `${n.evidenceSnippet || ''} ${n.value || ''}`).join(' '));
            if (!oPlaces.size && !oTimes.size && !oParts.size) continue;
            const matchingTargets = targetCues.filter(t => {
                if (oParts.size && t.parts.size && ![...oParts].some(p => t.parts.has(p))) return false;
                const placeHit = [...oPlaces].some(p => t.places.has(p));
                const timeHit = [...oTimes].some(tm => t.times.has(tm));
                const partHit = (oParts.size > 0 && [...oParts].some(p => t.parts.has(p)))
                    || (oSnippetNorm && [...t.parts].some(p => p.length >= 2 && oSnippetNorm.includes(p)));
                return placeHit || (partHit && timeHit);
            });
            if (matchingTargets.length === 1) {
                const dest = matchingTargets[0];
                const destEntKey = dest.nodes[0]?.entityKey || dest.key.replace(/::promise$/, '');
                const destEntName = dest.nodes[0]?.entityName || '';
                const destCardId = dest.nodes[0]?.cardId || '';
                for (const moved of orphanNodes) {
                    dest.nodes.push({
                        ...moved,
                        entityKey: destEntKey,
                        ...(destEntName ? { entityName: destEntName } : {}),
                        ...(destCardId && !moved.cardId ? { cardId: destCardId } : {}),
                    });
                }
                chainBuckets.delete(orphanKey);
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
                    reason: node.pendingVerification ? 'ambiguous_thread_match' : 'open_card_conflict',
                    ...(Array.isArray(node.ambiguousCardIds) && node.ambiguousCardIds.length ? { ambiguousCardIds: node.ambiguousCardIds.slice() } : {}),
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
                node.isCurrentValid = node.nature === FACT_NATURES.CURRENT_STATE || Boolean(node.isTerminalCancel);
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
        // Never misclassify superseded states or earlier scheduled promises as refuted rumors.
        const finalVerified = [...resolvedNodes].reverse().find(n => n.isCurrentValid && n.credibilityTier >= 3) || null;
        if (finalVerified) {
            for (const n of resolvedNodes) {
                if (n === finalVerified) continue;
                if (n.nature === FACT_NATURES.RUMOR_OR_SPECULATION || (n.credibilityTier <= 1 && n.nature !== FACT_NATURES.PLAN_OR_PROMISE && n.nature !== FACT_NATURES.SUPERSEDED_STATE && n.nature !== FACT_NATURES.SUBJECTIVE_BELIEF && n.attribute !== 'promise')) {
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
            n.nature === FACT_NATURES.CURRENT_STATE
            || n.nature === FACT_NATURES.SUPERSEDED_STATE
            || n.isTerminalCancel === true
            || (n.attribute === 'promise' && n.nature === FACT_NATURES.PLAN_OR_PROMISE),
        );
        const originNode = stateNodes[0] || null;
        const currentNode = hasOpenDispute
            ? null
            : ([...resolvedNodes].reverse().find(n => n.isCurrentValid && (n.nature === FACT_NATURES.CURRENT_STATE || n.isTerminalCancel === true)) || null);
        const isCancelled = Boolean(currentNode?.isTerminalCancel);

        for (const n of resolvedNodes) {
            if (n.nature === FACT_NATURES.DISPUTED_CONFLICT) {
                touchFloorRole(n.sourceFloor, n, 'disputed_conflict');
            } else if (n === currentNode) {
                touchFloorRole(n.sourceFloor, n, 'current_final');
                if (n.isTerminalCancel) touchFloorRole(n.sourceFloor, n, 'cancelled_terminal');
                if (stateNodes.length === 1 && n === originNode) {
                    touchFloorRole(n.sourceFloor, n, 'origin_initial');
                }
            } else if (n.nature === FACT_NATURES.RETRACTED_OR_NEGATED) {
                touchFloorRole(n.sourceFloor, n, 'refuted_rumor');
            } else if (n.nature === FACT_NATURES.RUMOR_OR_SPECULATION) {
                touchFloorRole(n.sourceFloor, n, 'unconfirmed_rumor');
            } else if (n.nature === FACT_NATURES.PLAN_OR_PROMISE) {
                touchFloorRole(n.sourceFloor, n, 'unexecuted_plan');
            } else if (n.nature === FACT_NATURES.SUBJECTIVE_BELIEF) {
                touchFloorRole(n.sourceFloor, n, 'subjective_belief');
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
            isCancelled,
            hasRefutedRumor: resolvedNodes.some(n => n.nature === FACT_NATURES.RETRACTED_OR_NEGATED && !n.isTerminalCancel),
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

// --- Phase C (C-06): Multi-Step Task Progress & Unfulfilled Wish Ledger (pure local, 0 LLM, zero lookbehinds) ---

export const FAST_QUEST_WISH_CUE_RE = /(?:第一步|第二步|第三步|步骤[一二三四1-4]|三步|两步|委托|托付|拜托|心愿|遗愿|未达成|遗憾的是|未能如愿|想再听|想再看|想再见)/;
const NUMBERED_STEP_RE = /(?:第([一二三四五1-5])步|步骤([一二三四五1-5])|([1-5])[.、）)])\s*[：:，,]?\s*(?:先去|先|再去|再|然后去|然后|最后去|最后)?([^，,；;。！？!\n]{2,36})/g;
const SEQ_TASK_TRIGGER_RE = /(?:委托|托付|拜托|请求|交给[^，,。！？!?\n]{0,8}(?:完成|去办)|任务|营救|救援|解救|寻找|找回|护送|需要(?:先|按步骤)?)/;
const WISH_CLAUSE_RE = /(?:未达成的心愿|未了的心愿|最大的心愿|平生心愿|临终遗愿|遗愿|心愿|一直想|遗憾的是|未能如愿)(?:[——\-—：:，,\s]*)([^。！？!\n]{3,48})/;
const EXPLICIT_DEADLINE_RE = /(?:(?:期限|截止(?:时间|日期)?)[：:是为]?\s*([^，,；;。！？!\n]{2,18})|必须在([^，,；;。！？!\n]{2,14}?)(?:之前|以前|前|内)(?:完成|救出|送达|交付))/;
const STEP_COMPLETE_VERB_RE = /(?:成功|已经|终于|顺利|已)?(?:取到了?|拿到了?|找到了?|寻到了?|买回了?|买到了?|购得了?|换上了?|装上了?|点亮了?|寄出了?|寄回了?|写好了?|修好了?|收集了?|集齐了?|打开了?|推开了?|撬开了?|解开了?|救出了?|救回了?|带回了?|送到了?|交付了?|完成了?|奏响了?|弹奏了?|演奏了?|实现了?|达成了?|修复了?|治好了?)/;
const STEP_NEGATED_RE = /(?:没有|并未|未曾|还没|尚未|未能|没能|无法|失败|落空|没取到|没拿到|没找到|没打开|没救出)/;
const EXPLICIT_EXPIRED_RE = /(?:已过期|已经过期|已逾期|已经逾期|错过了?期限|超过期限|过期作废|超时失效)/;
const EXPLICIT_CANCELLED_RE = /(?:任务(?:已)?(?:取消|作废|放弃)|放弃了?(?:这次)?(?:营救|委托|任务)|取消了?(?:这次)?(?:委托|任务))/;

const STEP_STOP_WORD_RE = /^(?:第一|第二|第三|第四|步骤|先去|再去|然后|最后|用钥|用它|打开|去钟|需要|完成|任务|委托|拜托|大家|自己|这里|那里|一下|一把|那把|这个|那个|被困|里面|其中)$/;

function extractStepKeywords(stepText = '') {
    const clean = String(stepText || '')
        .replace(/^(?:先去|先|再去|再|然后去|然后|最后去|最后|用|拿|去|把|将)/, '')
        .replace(/[的了着过在里中上下那这把枚只件个]/g, ' ')
        .trim();
    const out = [];
    const seen = new Set();
    for (const seg of clean.split(/[\s，,、；;：:（）()]+/)) {
        const s = seg.trim();
        if (s.length < 2) continue;
        if (s.length <= 4 && !STEP_STOP_WORD_RE.test(s) && !seen.has(s)) {
            seen.add(s);
            out.push(s);
        }
        for (let i = 0; i <= s.length - 2; i += 1) {
            const bg = s.slice(i, i + 2);
            if (!STEP_STOP_WORD_RE.test(bg) && !seen.has(bg)) {
                seen.add(bg);
                out.push(bg);
            }
        }
    }
    return out.slice(0, 8);
}

/**
 * Extracts concrete step/object needles from a quest-origin floor so `temporal-selector.js`
 * can harvest non-adjacent step-completion floors (e.g. `铜钥匙`, `地下铁门`) in pure prose.
 */
export function extractQuestStepNeedles(text = '') {
    const raw = String(text || '');
    if (!raw || !FAST_QUEST_WISH_CUE_RE.test(raw)) return [];
    const needles = [];
    const seen = new Set();
    const push = s => {
        const c = String(s || '').trim();
        if (c.length >= 2 && c.length <= 6 && !STEP_STOP_WORD_RE.test(c) && !seen.has(c)) {
            seen.add(c);
            needles.push(c);
        }
    };
    NUMBERED_STEP_RE.lastIndex = 0;
    let m;
    while ((m = NUMBERED_STEP_RE.exec(raw))) {
        for (const kw of extractStepKeywords(m[4] || '').slice(0, 3)) push(kw);
    }
    const wm = raw.match(WISH_CLAUSE_RE);
    if (wm?.[1]) {
        for (const kw of extractStepKeywords(wm[1]).slice(0, 2)) push(kw);
    }
    return needles.slice(0, 8);
}

function parseStepIndex(raw = '') {
    const map = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5 };
    return map[raw] || Number(raw) || 0;
}

/**
 * Tracks multi-step tasks and unfulfilled wishes from live scoped prose (pure local, 0 LLM).
 * - Separates `in_progress` vs `completed` vs `expired` vs `cancelled`.
 * - NEVER marks an entire multi-step task completed after only 1 step.
 * - NEVER invents an expiration date when no explicit deadline exists in story evidence.
 */
export function buildQuestAndWishLedger(records = [], {
    knownPeople = [],
    perspective = null,
    scopedFacts = null,
    forbiddenFloors = null,
} = {}) {
    const list = (Array.isArray(records) ? records : [])
        .filter(r => r && Number.isInteger(Number(r.messageId ?? r.floor)) && String(r.bodyText || r.text || '').trim())
        .map(r => ({
            floor: Number(r.messageId ?? r.floor),
            text: String(r.bodyText || r.text || '').replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, '').trim(),
            speaker: String(r.speaker || r.name || ''),
        }))
        .sort((a, b) => a.floor - b.floor);

    if (!list.length || !list.some(item => FAST_QUEST_WISH_CUE_RE.test(item.text))) {
        return { quests: [], wishes: [] };
    }

    const povInfo = isRestrictedPerspective(perspective) && scopedFacts
        ? resolvePerspectivePeople(scopedFacts, perspective)
        : null;
    const povAliases = povInfo?.povAliases || [];
    const forbSet = forbiddenFloors instanceof Set ? forbiddenFloors : null;
    const allowedList = isRestrictedPerspective(perspective)
        ? list.filter(item => {
            if (forbSet && forbSet.has(item.floor)) return false;
            return isAllowedForPerspective({ text: item.text, speaker: item.speaker }, perspective, {
                knownPeople,
                povAliases,
                scopedFacts,
            }).allowed;
        })
        : list;

    const quests = [];
    const wishes = [];

    // Pass 1: discover multi-step quest declarations and unfulfilled wishes
    for (const item of allowedList) {
        const { floor, text } = item;
        if (!FAST_QUEST_WISH_CUE_RE.test(text)) continue;
        const participants = extractProseParticipants(text, knownPeople);
        const delegateMatch = text.match(/(?:守灯人|看门人|渡船人|负责人|老镇长|老村长|镇长|村长|馆长|师傅|船长|老板|掌柜|长老|执事|院长|校长|先生|夫人|小姐)?([\u4e00-\u9fff]{2,3})(?:委托|拜托|请求|恳请|托付|交托|嘱托)([\u4e00-\u9fff]{2,3}?)(?=完成|去|修|找|救|买|送|取|拿|帮|替|给|把|将|前|来|到|[，,。：:；;\s]|$)/);
        if (delegateMatch) {
            for (const nm of [delegateMatch[1], delegateMatch[2]]) {
                if (nm && !participants.includes(nm)) participants.push(nm);
            }
        }
        const questGiver = participants[0] || (delegateMatch?.[1] || '');

        // 1a. Multi-step quest extraction
        const steps = [];
        NUMBERED_STEP_RE.lastIndex = 0;
        let m;
        while ((m = NUMBERED_STEP_RE.exec(text))) {
            const idx = parseStepIndex(m[1] || m[2] || m[3] || '');
            const stepText = String(m[4] || '').trim().replace(/[，,；;。！？!]+$/, '');
            if (idx > 0 && stepText.length >= 2 && !steps.some(s => s.index === idx)) {
                steps.push({
                    index: idx,
                    text: stepText,
                    keywords: extractStepKeywords(stepText),
                    completed: false,
                    completedFloor: null,
                });
            }
        }
        // Fallback for `先...再...最后...` multi-step delegation without explicit numbers
        if (steps.length < 2 && SEQ_TASK_TRIGGER_RE.test(text)) {
            const seqMatch = text.match(/先([^，,；;。！？!\n]{2,22})[，,；;]\s*(?:再|然后)([^，,；;。！？!\n]{2,22})(?:[，,；;]\s*(?:最后|再|然后)([^，,；;。！？!\n]{2,26}))?/);
            if (seqMatch && seqMatch[1] && seqMatch[2]) {
                [seqMatch[1], seqMatch[2], seqMatch[3]].filter(Boolean).forEach((seg, idx) => {
                    const stepText = seg.trim();
                    steps.push({
                        index: idx + 1,
                        text: stepText,
                        keywords: extractStepKeywords(stepText),
                        completed: false,
                        completedFloor: null,
                    });
                });
            }
        }
        if (steps.length >= 2) {
            steps.sort((a, b) => a.index - b.index);
            const dlMatch = text.match(EXPLICIT_DEADLINE_RE);
            const explicitDeadline = dlMatch ? String(dlMatch[1] || dlMatch[2] || '').trim() : '';
            const firstSent = (text.match(/^[^。！？!\n]+/)?.[0] || text).trim();
            const introClause = firstSent.split(/[：:]/)[0]?.trim() || firstSent;
            const motivation = introClause.slice(0, 64);
            quests.push({
                id: `quest:${floor}:${questGiver || 'task'}`,
                originFloor: floor,
                questGiver,
                participants,
                motivation,
                steps,
                explicitDeadline,
                hasExplicitDeadline: Boolean(explicitDeadline),
                status: 'in_progress',
                statusFloor: floor,
            });
        }

        // 1b. Unfulfilled wish extraction
        const wishMatch = text.match(WISH_CLAUSE_RE);
        if (wishMatch && wishMatch[1]) {
            const wishText = String(wishMatch[1]).trim().replace(/[，,；;。！？!]+$/, '');
            if (wishText.length >= 3) {
                wishes.push({
                    id: `wish:${floor}:${questGiver || 'wish'}`,
                    originFloor: floor,
                    holder: questGiver || participants[0] || '',
                    participants,
                    text: wishText,
                    keywords: extractStepKeywords(wishText),
                    fulfilled: false,
                    fulfilledFloor: null,
                });
            }
        }
    }

    if (!quests.length && !wishes.length) return { quests, wishes };

    // Pass 2: track step completions, wish fulfillments, and explicit cancellations/expirations on later floors
    // Clause-level negation guard (P1-5): evaluate each clause independently so a contrast tail
    // ("成功取到了通行令，但还没来得及修好水闸") completes Step 1 without the trailing "还没" killing Step 1!
    for (const item of allowedList) {
        const { floor, text } = item;
        const clauses = text.split(/[，,；;。！？!?\n]+/).map(s => s.trim()).filter(Boolean);
        const positiveCompletedClauses = clauses.filter(c => STEP_COMPLETE_VERB_RE.test(c) && !STEP_NEGATED_RE.test(c));
        for (const q of quests) {
            if (floor <= q.originFloor) continue;
            if (EXPLICIT_CANCELLED_RE.test(text) && q.participants.some(p => text.includes(p))) {
                q.status = 'cancelled';
                q.statusFloor = floor;
                continue;
            }
            if (q.hasExplicitDeadline && EXPLICIT_EXPIRED_RE.test(text)) {
                q.status = 'expired';
                q.statusFloor = floor;
                continue;
            }
            if (!positiveCompletedClauses.length) continue;
            for (const step of q.steps) {
                if (step.completed) continue;
                for (const clause of positiveCompletedClauses) {
                    const matchedKw = step.keywords.filter(kw => kw.length >= 2 && clause.includes(kw));
                    if (matchedKw.length >= 1) {
                        const strongMatch = matchedKw.some(kw => kw.length >= 3) || matchedKw.length >= 2;
                        if (strongMatch) {
                            step.completed = true;
                            step.completedFloor = floor;
                            break;
                        }
                    }
                }
            }
            if (q.status === 'in_progress' && q.steps.every(s => s.completed)) {
                q.status = 'completed';
                q.statusFloor = floor;
            }
        }
        if (!positiveCompletedClauses.length) continue;
        for (const w of wishes) {
            if (floor <= w.originFloor || w.fulfilled) continue;
            for (const clause of positiveCompletedClauses) {
                const matchedKw = w.keywords.filter(kw => kw.length >= 2 && clause.includes(kw));
                if (matchedKw.some(kw => kw.length >= 3) || matchedKw.length >= 2) {
                    w.fulfilled = true;
                    w.fulfilledFloor = floor;
                    break;
                }
            }
        }
    }

    return { quests, wishes };
}

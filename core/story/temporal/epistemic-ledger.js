/**
 * Phase B: Granular Epistemic Knowledge & Directional Relationship Ledger.
 *
 * Models `(person × topic × facet × version)` knowledge provenance, undelivered communications,
 * attributed rumors with per-recipient corrections, and directional relationship attitudes
 * (`A->B` vs `B->A`, separating public observable actions from permission-gated inner attitudes).
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests, zero JS regex lookbehinds.
 * Always recomputes deterministically from live active chat/swipe/scope so rewind, swipe toggle,
 * delete, and reload NEVER carry stale epistemic state across versions.
 */
import { normalizeChineseWeekdays } from '../shared/text.js';
import { normalizeName } from '../facts/model.js';
import {
    isRestrictedPerspective,
    matchKnownNamesInText,
    resolvePerspectivePeople,
} from '../shared/entity-match.js';
import {
    INNER_THOUGHT_RE,
    PUBLIC_OUTSIDER_SENTINEL,
    UNDELIVERED_COMM_RE,
    expandPerspectiveViewers,
    extractEpistemicAudience,
    groupAdjacentUnsentCommUnits,
    isSentenceUndeliveredComm,
    parseUnsentCommRoles,
} from './conflict-epistemic.js';

export const HOST_LEAK_RISK_CHANNELS = Object.freeze([
    Object.freeze({
        channel: 'host_recent_chat_history',
        controlledByPlugin: false,
        risk: '宿主直接发送给模型的近期聊天记录若仍包含私密楼层原文，插件记忆通路过滤无法拦截宿主正文，需配合隐藏楼层或分视角消息裁剪。',
    }),
    Object.freeze({
        channel: 'host_worldbook',
        controlledByPlugin: false,
        risk: '酒馆全局/角色世界书条目由宿主直接注入上下文，不受小手机剧情记忆视角过滤控制。',
    }),
    Object.freeze({
        channel: 'host_character_card',
        controlledByPlugin: false,
        risk: '角色卡描述、设定、作者注或开场白中若直接写明秘密，宿主会原样发送给模型。',
    }),
    Object.freeze({
        channel: 'third_party_extensions',
        controlledByPlugin: false,
        risk: '其他第三方记忆或提示词扩展注册的独立槽位不受本插件视角隔离控制。',
    }),
]);

const FAST_LEDGER_CUE_RE = /(?:约定|约好|相约|碰头|会面|见面|喝茶|改期|改到|改在|换到|换成|推迟|延后|取消|作废|有变|变动|改了|写信|写了一封信|密信|没寄|未寄|未发|没发|抽屉|箱底|塞回|藏进|草稿|传闻|谣传|谣言|传言|听说|误以为|澄清|辟谣|真相|其实|并非|道歉|握手|和解|和好|释怀|原谅|戒备|提防|防备|警惕|怨恨|敌视|忌惮|心里|心中|心底|内心|暗自|通知|告知|告诉|转告|带话|传话|时间|地点)/;

const APPOINTMENT_SETUP_RE = /(?:约定|约好|相约|商定|定好|约在|定在)[^。！？!\n]{2,40}/;
const RESCHEDULE_CUE_RE = /(?:改期|改到|改在|改为|改至|换到|换在|换成|推迟到|推迟至|延后到|延后至|挪到|改了|有变|变动|取消(?:了)?(?:原|之前|周|星期|礼拜)?[^，,。！？!?]{0,12}(?:约|碰头|会面|见面|安排))/;
const CANCEL_ONLY_RE = /(?:彻底取消|正式取消|取消(?:了)?(?:约定|碰头|会面|见面|安排)|(?:约定|碰头|会面|见面)[^，,。！？!?]{0,6}(?:取消|作废|告吹))/;
const TIME_SPAN_RE = /(?:(?:周|星期|礼拜)[一二三四五六日天]|明[天日早晚]|次日|后天|今晚|今夜|今早|下周[一二三四五六日天]?|\d{1,2}月\d{1,2}[日号])?(?:清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|晚上|晚间|深夜)?(?:\d{1,2}|[一二两三四五六七八九十]{1,3})(?:点(?:半|钟|\d{1,2}分)?|时|[:：]\d{2})|(?:(?:周|星期|礼拜)[一二三四五六日天])(?:清晨|早晨|早上|上午|中午|午后|下午|傍晚|晚上|晚间)?/;
const PLACE_CUE_RE = /(?:改在|改到|换在|换到|约在|定在|在|去|前往|移至)([\u4e00-\u9fa5A-Za-z0-9]{2,10}?(?:茶馆|茶楼|书社|书店|灯塔|渡口|码头|广场|公园|车站|咖啡馆|酒馆|客栈|山亭|阁楼|书房|图书馆|画廊|旧宅|老宅|戏院|教堂|桥头|花圃|长廊|庭院|钟楼|医馆|药铺|餐馆|饭馆|餐厅|教室|礼堂|操场|港湾|港口|岸边|侧门|北门|南门|东门|西门|驿站|水闸|花园|戏楼|古庙|河畔|湖畔|亭子))/;
const GENERIC_PLACE_CHANGE_RE = /(?:新(?:碰头|见面|会面)?地点(?:改在|改到|定在|换在|换到|换成|改为|改至|是|为|在)|地点(?:改在|改到|定在|换在|换到|换成|改为|改至|是|为|在)|(?:改期到|改期至|改在|改到|改为|改至|换在|换到|换成|定在|挪到|推迟到|推迟至|延后到|延后至|移至))([\u4e00-\u9fa5A-Za-z0-9:：]{2,22}?)(?=(?:见面|碰头|会面|喝茶|吃饭|用餐|相见|对稿|商议|商量|谈事|等候|汇合|会合|聚会|小聚|一叙|见|等|[，,。！？!?；;\s]|$))/;
const APPOINTMENT_PLACE_RE = /(?:约在|定在|改在|改到|换在|换到|在)((?:(?!在)[\u4e00-\u9fa5A-Za-z0-9]){2,10}?)(?=(?:碰头|见面|会面|喝茶|吃饭|用餐|相见|对稿|商议|商量|谈事|等候|汇合|会合|聚会|小聚|一叙|见|聊))/;
const LEADING_TIME_WITH_LINK_RE = /^(?:(?:(?:周|星期|礼拜)[一二三四五六日天]|明[天日早晚]|次日|后天|今晚|今夜|今早|下周[一二三四五六日天]?|\d{1,2}月\d{1,2}[日号])(?:清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|晚上|晚间|深夜)?(?:(?:\d{1,2}|[一二两三四五六七八九十]{1,3})(?:点(?:半|钟|\d{1,2}分)?|时|[:：]\d{2}))?|(?:清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|晚上|晚间|深夜)(?:(?:\d{1,2}|[一二两三四五六七八九十]{1,3})(?:点(?:半|钟|\d{1,2}分)?|时|[:：]\d{2}))?|(?:\d{1,2}|[一二两三四五六七八九十]{1,3})(?:点(?:半|钟|\d{1,2}分)?|时|[:：]\d{2}))(?:在|去|到|的)?/;
const TIME_NEGATED_RE = /(?:(?:具体)?时间[^，,。！？!?；;\n]{0,8}(?:没说|未说|还没说|尚未说|待定|回头再定|还没定|未知|不知|没提|未提)|(?:没|未|还没|尚未|没来得及)(?:说|提|告知|告诉|讲)(?:具体)?(?:改到哪和)?(?:几点|时间|日期|哪天))/;
const PLACE_NEGATED_RE = /(?:(?:具体)?地点[^，,。！？!?；;\n]{0,8}(?:没说|未说|还没说|尚未说|待定|未知|不知|没提|未提)|(?:没|未|还没|尚未|没来得及)(?:说|提|告知|告诉|讲)(?:具体)?(?:改到哪|去哪|在哪|地点|位置))/;
const NON_PLACE_WORD_RE = /^(?:具体|什么|哪里|哪儿|时间|几点|原定|之前|以前|现在|今天|明天|后来|待定|另定|再定|未定|未知|这里|那里|别处|原处|原地点|新地点|新时间|约定|碰头|会面|见面|安排|计划|活动|事项|会议|通知|消息|日程|行程|内容|方案|改期|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|上午|下午|晚上|清晨|中午|傍晚)$/;
const NON_PLACE_TAIL_RE = /(?:电话里?|微信里?|短信里?|手机里?|信[里中]|心[里中底]|梦[里中]|面前|身旁|身边|耳边|眼前|脑海|之中|里面|当中|的(?:碰头|约定|会面|见面|安排|时间|计划)|之后|以前|以后|时候)$/;
const NON_PLACE_PREFIX_RE = /^(?:此|这|那|原|该|他|她|我|你|谁|一起|共同|独自|私下|暗中|当众|公开|另行|稍后|回头|暂时)/;
const NON_PLACE_INNER_RE = /(?:告诉|告知|通知|转告|带话|还没|尚未|未定|待定|再说|再定|时间|几点|取消|作废)/;

const RUMOR_HEARD_RE = /(?:传闻|谣传|谣言|传言|流言|风传|小道消息|听(?:路人|茶客|街坊|别人|人)?说|道听途说)/;
const CORRECTION_CUE_RE = /(?:澄清|辟谣|揭穿|拆穿|纠正|其实是?|实则|真相是|并非[^，,。！？!?]{1,12}而是|(?:传闻|谣言|说法)(?:都)?是假的|根本不是|纯属谣言|误传)/;

const PUBLIC_REL_ACTION_RE = /(?:当众(?:道歉|握手|致歉|拥抱|争执|吵架|冷脸|寒暄)|(?:表面上?|面上)?道歉并(?:与[^，,。！？!?]{1,8})?(?:当众)?握手|当众握手|两人握手|握了手|互相握手|握手言和|公开道歉|当面道歉)/;
const INNER_WARINESS_RE = /(?:心里|心中|心底|内心|暗自|暗暗|心下|私心里?)(?:却|还|仍|依然|始终|一直)?(?:仍|依然|还)?(?:戒备|提防|防备|警惕|怀疑|怨恨|忌惮|记恨|不满|并未原谅|没有原谅|放不下|没放下|不信|存疑)/;
const INNER_FORGIVE_RE = /(?:心里|心中|心底|内心|暗自|暗暗|心下|私心里?)(?:其实)?(?:早已|已经|已|其实已|默默)?(?:释怀|原谅|放下|不再计较|松了口气|解开心结|冰释)/;
const SPOKEN_FORGIVE_RE = /(?:(?:笑着|亲口|当面|公开|坦然)?(?:表示|说道?|开口|告诉|告知)[^，,。！？!?；;\n]{0,12}(?:已经)?(?:释怀|原谅|不再计较)|当面原谅)/;
const BARE_FORGIVE_RE = /(?:已(?:经)?释怀|早已释怀|已经原谅|已原谅|不再计较)/;

function splitSents(text = '') {
    return (String(text || '').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
}

function cleanProse(raw = '') {
    return String(raw || '')
        .replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .trim();
}

function clip(raw = '', max = 96) {
    const s = String(raw || '').trim();
    return s.length <= max ? s : `${s.slice(0, Math.max(12, max - 1)).trim()}…`;
}

function extractTimeSpan(text = '') {
    const norm = normalizeChineseWeekdays(String(text || ''));
    const m = TIME_SPAN_RE.exec(norm);
    if (!m || !m[0]) return '';
    const v = m[0].trim();
    return v.length >= 2 ? v : '';
}

function extractAllTimeSpans(text = '') {
    const norm = normalizeChineseWeekdays(String(text || ''));
    const re = new RegExp(TIME_SPAN_RE.source, 'g');
    const out = [];
    let m;
    while ((m = re.exec(norm))) {
        const v = String(m[0] || '').trim();
        if (v.length >= 2 && !out.includes(v)) out.push(v);
    }
    return out;
}

function cleanExtractedPlace(raw = '', peopleSet = null) {
    let s = String(raw || '').trim();
    if (!s) return '';
    // Strip leading time/weekday phrases + optional connector (`在`/`去`/`到`/`的`), e.g.
    // `礼拜四晚上七点的云帆工坊` -> `云帆工坊`, `周六上午九点在临江渡口` -> `临江渡口`
    for (let pass = 0; pass < 2; pass += 1) {
        const next = s.replace(LEADING_TIME_WITH_LINK_RE, '').trim();
        if (next === s) break;
        s = next;
    }
    const inIdx = s.lastIndexOf('在');
    if (inIdx >= 0 && inIdx < s.length - 2) {
        s = s.slice(inIdx + 1).trim();
    }
    s = s
        .replace(/^(?:在|去|到)(?=[\u4e00-\u9fa5A-Za-z0-9]{2,})/, '')
        .replace(/(?:见面|碰头|会面|喝茶|吃饭|用餐|相见|对稿|商议|商量|谈事|等候|汇合|会合|聚会|小聚|一叙|见|等|聊|那里|那边)$/, '')
        .trim();
    if (s.length < 2
        || s.length > 12
        || NON_PLACE_WORD_RE.test(s)
        || NON_PLACE_TAIL_RE.test(s)
        || NON_PLACE_PREFIX_RE.test(s)
        || NON_PLACE_INNER_RE.test(s)
        || /(?:周|星期|礼拜|上午|下午|晚上|几点|[:：]\d{2})/.test(s)
        || /^\d+$/.test(s)
        || (peopleSet && peopleSet.has(s))) {
        return '';
    }
    return s;
}

function extractPlaceSpan(text = '', knownPlaces = [], peopleSet = null) {
    const raw = String(text || '');
    if (!raw) return '';
    if (Array.isArray(knownPlaces) && knownPlaces.length) {
        const matched = matchKnownNamesInText(raw, knownPlaces, { minLength: 2 });
        if (matched.length) return matched[0];
    }
    const m1 = PLACE_CUE_RE.exec(raw);
    if (m1 && m1[1]) {
        const cleaned = cleanExtractedPlace(m1[1], peopleSet);
        if (cleaned) return cleaned;
    }
    const m2 = GENERIC_PLACE_CHANGE_RE.exec(raw);
    if (m2 && m2[1]) {
        const cleaned = cleanExtractedPlace(m2[1], peopleSet);
        if (cleaned) return cleaned;
    }
    const m3 = APPOINTMENT_PLACE_RE.exec(raw);
    if (m3 && m3[1]) {
        const cleaned = cleanExtractedPlace(m3[1], peopleSet);
        if (cleaned) return cleaned;
    }
    return '';
}

function extractAllPlaceSpans(text = '', knownPlaces = [], peopleSet = null) {
    const raw = String(text || '');
    const out = [];
    const add = v => {
        const s = cleanExtractedPlace(v, peopleSet);
        if (s && !out.includes(s)) out.push(s);
    };
    if (Array.isArray(knownPlaces) && knownPlaces.length) {
        for (const p of matchKnownNamesInText(raw, knownPlaces, { minLength: 2 })) {
            const clean = String(p || '').trim();
            if (clean.length >= 2 && !out.includes(clean)) out.push(clean);
        }
    }
    const re1 = new RegExp(PLACE_CUE_RE.source, 'g');
    let m;
    while ((m = re1.exec(raw))) if (m[1]) add(m[1]);
    const re2 = new RegExp(GENERIC_PLACE_CHANGE_RE.source, 'g');
    while ((m = re2.exec(raw))) if (m[1]) add(m[1]);
    const re3 = new RegExp(APPOINTMENT_PLACE_RE.source, 'g');
    while ((m = re3.exec(raw))) if (m[1]) add(m[1]);
    out.sort((a, b) => raw.lastIndexOf(a) - raw.lastIndexOf(b));
    return out;
}

function extractConveyanceChannel(text = '') {
    const s = String(text || '');
    if (/(?:当面[^，,。！？!?]{0,10}(?:通知|告诉|告知|说明|澄清))/.test(s)) return '当面通知';
    if (/(?:私下[^，,。！？!?]{0,10}(?:通知|告诉|告知|澄清|透露))/.test(s)) return '私下通知';
    if (/(?:托人|派人)[^，,。！？!?]{0,10}(?:带话|转告|传话|通知)/.test(s)) return '托人带话';
    if (/(?:发(?:了)?(?:一?[条封份])?(?:短信|微信|私信|消息|邮件))/.test(s)) return '消息通知';
    if (/(?:打电话|通话|语音)/.test(s)) return '电话告知';
    if (/(?:寄信|来信|信件|纸条|便条)/.test(s)) return '书信/纸条';
    if (/(?:偷听|旁听|窃听)/.test(s)) return '旁听得知';
    if (/(?:亲眼|目睹|当场看见)/.test(s)) return '亲眼目睹';
    if (/(?:广播|当众|公开(?:宣布|通知|公布|澄清)|【公告】)/.test(s)) return '公开宣布';
    if (/(?:传闻|谣传|听说|听路人|听茶客|街坊)/.test(s)) return '传闻听闻';
    if (/(?:顺口(?:告诉|告知|提)|告知|告诉|转告|通知|澄清)/.test(s)) return '告知';
    return '口头告知';
}

function pairKeyOf(a = '', b = '') {
    const list = [String(a || '').trim(), String(b || '').trim()].filter(Boolean).sort();
    return list.length === 2 ? `${list[0]}::${list[1]}` : '';
}

function isAmbiguousIdentityKey(key = '') {
    return String(key || '').startsWith('homonym:');
}

/**
 * Builds the live, scope-bounded, swipe-aware granular epistemic & directional relation ledger.
 */
export function buildGranularEpistemicState({
    chat = [],
    scope = null,
    scopedFacts = null,
    summaryOverlay = null,
    knownPeople = [],
} = {}) {
    const cards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const peopleSet = new Set();
    const placesSet = new Set();
    const threadCards = [];
    const personCards = cards.filter(c => c && c.kind === 'person' && String(c.name || '').trim());

    // Build homonym & exclusive-alias ownership tables (B-06):
    // - Shared names across 2+ person cards (e.g. `林舟`) map to `homonym:<norm>` (`ambiguous: true`).
    // - Exclusive aliases owned by a single card (e.g. `阿舟` -> `id:lin_1`, `老林` -> `id:lin_2`)
    //   stay in `peoplePool` and map unambiguously to `id:<cardId>`!
    const personNameCounts = new Map();
    const aliasOwners = new Map();
    for (let i = 0; i < personCards.length; i += 1) {
        const c = personCards[i];
        const cleanName = String(c.name || '').trim();
        const normName = normalizeName(cleanName);
        if (!normName) continue;
        personNameCounts.set(normName, (personNameCounts.get(normName) || 0) + 1);
        const ownerKey = String(c.id || `idx:${i}:${normName}`);
        for (const rawSurf of [cleanName, ...(Array.isArray(c.aliases) ? c.aliases : [])]) {
            const st = String(rawSurf || '').trim();
            const sn = normalizeName(st);
            if (!sn) continue;
            if (!aliasOwners.has(sn)) aliasOwners.set(sn, new Set());
            aliasOwners.get(sn).add(ownerKey);
        }
    }

    const homonymNames = new Set();
    for (const [norm, cnt] of personNameCounts.entries()) {
        if (cnt >= 2) homonymNames.add(norm);
    }
    for (const [norm, owners] of aliasOwners.entries()) {
        if (owners.size >= 2) homonymNames.add(norm);
    }

    const surfaceToIdentity = new Map();
    const cardIdToIdentity = new Map();

    for (let i = 0; i < personCards.length; i += 1) {
        const c = personCards[i];
        const cleanName = String(c.name || '').trim();
        const normName = normalizeName(cleanName);
        if (!normName) continue;
        const cardId = c.id ? String(c.id) : '';
        const cardKey = cardId ? `id:${cardId}` : `name:${normName}`;
        const isHomCanonical = homonymNames.has(normName);

        peopleSet.add(cleanName);
        if (cardId) {
            cardIdToIdentity.set(cardId, {
                key: cardKey,
                displayName: cleanName,
                cardId,
                ambiguous: false,
            });
        }
        if (isHomCanonical) {
            surfaceToIdentity.set(normName, {
                key: `homonym:${normName}`,
                displayName: cleanName,
                cardId: '',
                ambiguous: true,
            });
        } else if (!surfaceToIdentity.has(normName)) {
            surfaceToIdentity.set(normName, {
                key: cardKey,
                displayName: cleanName,
                cardId,
                ambiguous: false,
            });
        }

        // Preserve exclusive aliases for EVERY person card (including homonym cards!)
        for (const a of (Array.isArray(c.aliases) ? c.aliases : [])) {
            const at = String(a || '').trim();
            const an = normalizeName(at);
            if (!at || !an) continue;
            peopleSet.add(at);
            const owners = aliasOwners.get(an);
            if (!homonymNames.has(an) && owners && owners.size === 1) {
                surfaceToIdentity.set(an, {
                    key: cardKey,
                    displayName: isHomCanonical ? `${cleanName}（${at}）` : cleanName,
                    cardId,
                    ambiguous: false,
                });
            } else if (homonymNames.has(an)) {
                surfaceToIdentity.set(an, {
                    key: `homonym:${an}`,
                    displayName: at,
                    cardId: '',
                    ambiguous: true,
                });
            }
        }
    }

    const addExtraPerson = (name, { allowSingleChar = false } = {}) => {
        const clean = String(name || '').trim();
        if (clean.length < (allowSingleChar ? 1 : 2)) return;
        const norm = normalizeName(clean);
        if (!norm) return;
        peopleSet.add(clean);
        if (!surfaceToIdentity.has(norm)) {
            const isHom = homonymNames.has(norm);
            surfaceToIdentity.set(norm, {
                key: isHom ? `homonym:${norm}` : `name:${norm}`,
                displayName: clean,
                cardId: '',
                ambiguous: isHom,
            });
        }
    };

    for (const c of cards) {
        if (!c || !c.name) continue;
        if (c.kind === 'place') {
            placesSet.add(String(c.name).trim());
            for (const a of (c.aliases || [])) if (String(a || '').trim().length >= 2) placesSet.add(String(a).trim());
        } else if (c.kind === 'thread') {
            threadCards.push(c);
            const loc = String(c.fields?.['地点'] || '').trim();
            if (loc.length >= 2 && loc.length <= 16) placesSet.add(loc);
            const rawParts = [
                ...(Array.isArray(c.participants) ? c.participants : []),
                c.fields?.['参与者'],
                c.fields?.['人物'],
            ].filter(Boolean).join('、');
            for (const pt of rawParts.split(/[与和跟同、,，/&+；;\s]+/)) {
                const t = pt.trim();
                if (t.length >= 1 && t.length <= 8) addExtraPerson(t, { allowSingleChar: true });
            }
        }
    }
    for (const p of (Array.isArray(knownPeople) ? knownPeople : [])) addExtraPerson(p, { allowSingleChar: true });

    const list = Array.isArray(chat) ? chat : [];
    const maxFl = Number.isInteger(scope?.effectiveMaxFloor)
        ? Math.min(list.length - 1, scope.effectiveMaxFloor)
        : list.length - 1;
    const excludedId = Number.isInteger(scope?.excludeMessageId) ? scope.excludeMessageId : null;

    // Also include speakers from live chat so 1-char / 2-char names (e.g. `甲`/`乙`/`丙` or 2-char names) work!
    for (let fl = 0; fl <= maxFl; fl += 1) {
        if (excludedId !== null && fl === excludedId) continue;
        const msg = list[fl];
        if (!msg || !msg.name || msg.is_system) continue;
        const sp = String(msg.name).trim();
        if (sp.length >= 1 && !/^(?:旁白|助手|系统|用户|我|茶客|路人)$/.test(sp)) addExtraPerson(sp, { allowSingleChar: true });
    }

    const peoplePool = [...peopleSet];
    const personMinLen = peoplePool.some(n => n.length === 1) ? 1 : 2;
    const placesPool = [...placesSet];

    const resolvePersonInfo = rawSurface => {
        if (!rawSurface) return null;
        if (typeof rawSurface === 'object' && rawSurface.key) return rawSurface;
        const clean = String(rawSurface || '').trim();
        const norm = normalizeName(clean);
        if (!norm || norm === normalizeName(PUBLIC_OUTSIDER_SENTINEL)) return null;
        if (surfaceToIdentity.has(norm)) return surfaceToIdentity.get(norm);
        if (homonymNames.has(norm)) {
            return { key: `homonym:${norm}`, displayName: clean, cardId: '', ambiguous: true };
        }
        return { key: `name:${norm}`, displayName: clean, cardId: '', ambiguous: false };
    };

    const resolveIdentityKey = rawSurface => resolvePersonInfo(rawSurface)?.key || '';

    const resolveViewerIdentityKey = viewer => {
        if (!viewer) return '';
        if (typeof viewer === 'string') {
            if (viewer.startsWith('id:') || viewer.startsWith('name:') || viewer.startsWith('homonym:')) {
                return isAmbiguousIdentityKey(viewer) ? '' : viewer;
            }
            const norm = normalizeName(viewer);
            if (!norm || norm === normalizeName(PUBLIC_OUTSIDER_SENTINEL) || homonymNames.has(norm)) return '';
            return resolveIdentityKey(viewer);
        }
        if (typeof viewer === 'object') {
            if (viewer.ambiguous || viewer.character === PUBLIC_OUTSIDER_SENTINEL) return '';
            const cid = String(viewer.matchedCardId || viewer.characterId || '').trim();
            if (cid) return `id:${cid}`;
            const norm = normalizeName(viewer.character || '');
            if (!norm || homonymNames.has(norm)) return '';
            return resolveIdentityKey(viewer.character || '');
        }
        return '';
    };

    const dedupePeopleByOrder = (textSpan, matchedSurfaces) => {
        const ordered = [...matchedSurfaces].sort((a, b) => {
            const ia = textSpan.indexOf(a);
            const ib = textSpan.indexOf(b);
            return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
        });
        const out = [];
        const seenKeys = new Set();
        for (const raw of ordered) {
            const info = resolvePersonInfo(raw);
            if (!info || !info.key || seenKeys.has(info.key)) continue;
            seenKeys.add(info.key);
            out.push({ ...info, raw });
        }
        return out;
    };

    // Pick the true initiator (author / corrector / conveyor) while NEVER inverting onto a recipient (`disclosedTo`)!
    const pickInitiator = (aud, sentPeopleOrdered, { excludeKeys = new Set() } = {}) => {
        const disclosedKeys = new Set((aud.disclosedTo || []).map(resolveIdentityKey).filter(Boolean));
        const hiddenKeys = new Set((aud.hiddenFrom || []).map(resolveIdentityKey).filter(Boolean));
        const isBlocked = k => !k || disclosedKeys.has(k) || hiddenKeys.has(k) || excludeKeys.has(k);
        for (const p of (aud.knownBy || [])) {
            const info = resolvePersonInfo(p);
            if (info && !isBlocked(info.key)) return info;
        }
        for (const info of (sentPeopleOrdered || [])) {
            if (info && !isBlocked(info.key)) return info;
        }
        for (const p of [...(aud.knownBy || []), ...(sentPeopleOrdered || [])]) {
            const info = resolvePersonInfo(p);
            if (info && info.key && !excludeKeys.has(info.key) && !hiddenKeys.has(info.key)) return info;
        }
        return null;
    };

    const topics = []; // Appointment/schedule topics with per-person facets keyed by identity key
    const unsentComms = [];
    const rumors = [];
    const relationPairs = new Map(); // pairKey -> { pairKey, people: [A, B], peopleKeys: [kA, kB], publicEvents: [], directions: Map<'kA->kB', Array> }

    const ensureTopicKnowledge = (topic, personRef) => {
        const info = resolvePersonInfo(personRef);
        if (!info || !info.key) return null;
        if (!topic.knowledgeByPerson.has(info.key)) {
            topic.knowledgeByPerson.set(info.key, {
                person: info.displayName,
                key: info.key,
                ambiguous: Boolean(info.ambiguous),
                versionFloor: topic.originFloor,
                facets: {
                    changed: { known: false, learnedFloor: null, learnedFrom: '', channel: '', excerpt: '' },
                    location: {
                        known: Boolean(topic.oldLocation),
                        value: topic.oldLocation || '',
                        isOldVersion: true,
                        learnedFloor: topic.originFloor,
                        learnedFrom: '',
                        channel: '共同约定',
                        excerpt: '',
                    },
                    time: {
                        known: Boolean(topic.oldTime),
                        value: topic.oldTime || '',
                        isOldVersion: true,
                        learnedFloor: topic.originFloor,
                        learnedFrom: '',
                        channel: '共同约定',
                        excerpt: '',
                    },
                },
            });
        }
        return topic.knowledgeByPerson.get(info.key);
    };

    const matchTopicForSentence = (sent, sentPeopleOrdered, sentPlaces, sentTimes) => {
        if (!topics.length) return null;
        let best = null;
        let bestScore = 0;
        const normSent = normalizeChineseWeekdays(sent);
        for (const t of topics) {
            let sc = 0;
            if (t.oldLocation && normSent.includes(t.oldLocation)) sc += 3;
            if (t.newLocation && normSent.includes(t.newLocation)) sc += 3;
            if (t.oldTime && normSent.includes(t.oldTime)) sc += 2;
            if (t.newTime && normSent.includes(t.newTime)) sc += 2;
            if (sentPlaces.some(p => p === t.oldLocation || p === t.newLocation)) sc += 2;
            if (sentTimes.some(tm => tm === t.oldTime || tm === t.newTime)) sc += 1.5;
            const partHits = sentPeopleOrdered.filter(p => t.participantKeys.includes(p.key)).length;
            if (partHits >= 2) sc += 2;
            else if (partHits === 1 && /(?:约定|约好|碰头|会面|见面|改期|改了|改在|改到|新地点|新时间|时间|地点|安排)/.test(sent)) sc += 1.5;
            if (sc > bestScore) {
                bestScore = sc;
                best = t;
            }
        }
        if (best && bestScore >= 1.5) return best;
        if (topics.length === 1 && /(?:约定|约好|碰头|会面|见面|改期|改了|新地点|新时间|时间定在|安排)/.test(sent)) {
            return topics[0];
        }
        return null;
    };

    const ensureRelPair = (infoA, infoB) => {
        const a = resolvePersonInfo(infoA);
        const b = resolvePersonInfo(infoB);
        if (!a || !b || a.key === b.key) return null;
        const pk = pairKeyOf(a.key, b.key);
        if (!pk) return null;
        if (!relationPairs.has(pk)) {
            const ordered = [a, b].sort((x, y) => x.key.localeCompare(y.key));
            relationPairs.set(pk, {
                pairKey: pk,
                people: ordered.map(x => x.displayName),
                peopleKeys: ordered.map(x => x.key),
                publicEvents: [],
                directions: new Map(),
            });
        }
        return relationPairs.get(pk);
    };

    const pushDirAttitude = (pair, fromRef, toRef, entry) => {
        if (!pair) return;
        const fromInfo = resolvePersonInfo(fromRef);
        const toInfo = resolvePersonInfo(toRef);
        if (!fromInfo || !toInfo) return;
        const dirKey = `${fromInfo.key}->${toInfo.key}`;
        if (!pair.directions.has(dirKey)) pair.directions.set(dirKey, []);
        pair.directions.get(dirKey).push({
            from: fromInfo.displayName,
            fromKey: fromInfo.key,
            to: toInfo.displayName,
            toKey: toInfo.key,
            ...entry,
        });
    };

    // Walk every live floor in chronological order (fast regex pre-filter keeps 20k-floor scan < 3ms!)
    for (let fl = 0; fl <= maxFl; fl += 1) {
        if (excludedId !== null && fl === excludedId) continue;
        const msg = list[fl];
        if (!msg || !msg.mes) continue;
        if (scope && typeof scope.isFloorInLiveScope === 'function' && !scope.isFloorInLiveScope(fl)) continue;
        const text = cleanProse(msg.mes);
        if (!text || !FAST_LEDGER_CUE_RE.test(text)) continue;

        const floorSpeaker = String(msg.name || '').trim();
        const sents = splitSents(text);
        const sentUnits = groupAdjacentUnsentCommUnits(sents);
        for (const unit of sentUnits) {
            const sent = unit.text;
            if (!sent || !FAST_LEDGER_CUE_RE.test(sent)) continue;
            const aud = extractEpistemicAudience(sent, peoplePool, { speaker: floorSpeaker });
            const matchedSurfaces = matchKnownNamesInText(sent, peoplePool, { minLength: personMinLen });
            const uniqueSentPeople = dedupePeopleByOrder(sent, matchedSurfaces);
            const sentPlaces = extractAllPlaceSpans(sent, placesPool, peopleSet);
            const sentTimes = extractAllTimeSpans(sent);
            for (const p of sentPlaces) if (!placesPool.includes(p)) placesPool.push(p);

            // --- 1. Undelivered communications (B-03 / B-06 / P0-1 / P0-2) ---
            if (unit.isUnsentGroup || aud.hasUndeliveredComm || ((UNDELIVERED_COMM_RE.test(sent) || isSentenceUndeliveredComm(sent)) && /(?:信|密信|信件|纸条|便条|草稿|短信|消息|邮件)/.test(sent))) {
                const roles = parseUnsentCommRoles(sent, peoplePool);
                const rawUndelivered = [
                    ...(aud.undeliveredTo?.length ? aud.undeliveredTo : aud.hiddenFrom),
                    ...roles.targets,
                ]
                    .map(resolvePersonInfo)
                    .filter(Boolean);
                const undeliveredKeySet = new Set(rawUndelivered.map(x => x.key));
                // Strictly resolve author from leading subject before target/action markers — NEVER fall back to
                // target/recipient (`uniqueSentPeople[0]`) when the true author is absent from `peoplePool`!
                let authorInfo = roles.author ? resolvePersonInfo(roles.author) : null;
                if (authorInfo && undeliveredKeySet.has(authorInfo.key)) {
                    authorInfo = null;
                }
                const intendedInfos = rawUndelivered.filter(x => !authorInfo || x.key !== authorInfo.key);
                const intendedSeen = new Set();
                const intendedNames = [];
                const intendedKeys = [];
                for (const inf of intendedInfos) {
                    if (intendedSeen.has(inf.key)) continue;
                    intendedSeen.add(inf.key);
                    intendedNames.push(inf.displayName);
                    intendedKeys.push(inf.key);
                }
                unsentComms.push({
                    floor: fl,
                    author: authorInfo ? authorInfo.displayName : '',
                    authorKey: authorInfo ? authorInfo.key : '',
                    authorAmbiguous: authorInfo ? Boolean(authorInfo.ambiguous) : true,
                    intendedRecipients: intendedNames,
                    intendedRecipientKeys: intendedKeys,
                    content: clip(sent, 180),
                    delivered: false,
                    reason: '未送达，不计为已告知',
                });
                continue;
            }

            // --- 2. Rumors & Targeted Corrections (B-03 / B-06) ---
            if (RUMOR_HEARD_RE.test(sent) && !CORRECTION_CUE_RE.test(sent)) {
                const holderInfo = uniqueSentPeople[0]
                    || (floorSpeaker && !/^(?:旁白|助手|系统|茶客|路人)$/.test(floorSpeaker) ? resolvePersonInfo(floorSpeaker) : null);
                const attrMatch = sent.match(/(?:听|从)([^，,。！？!?]{1,8}?)(?:传闻|谣传|谣言|传言|说)|(?:路人|茶客|街坊|坊间|酒馆|集市)[^，,。！？!?]{0,6}(?:传闻|谣传|谣言|传言)/);
                const attribution = attrMatch ? attrMatch[0].trim() : '传闻';
                if (holderInfo) {
                    rumors.push({
                        id: `rumor:${fl}:${holderInfo.key}`,
                        floor: fl,
                        holder: holderInfo.displayName,
                        holderKey: holderInfo.key,
                        holderAmbiguous: Boolean(holderInfo.ambiguous),
                        attribution,
                        claim: clip(sent, 140),
                        status: 'believed_rumor',
                        objectiveTruth: '',
                        objectiveFloor: null,
                        correctedFloor: null,
                        correctedBy: '',
                        correctedByKey: '',
                        correctionChannel: '',
                    });
                }
            } else if (CORRECTION_CUE_RE.test(sent) && rumors.length) {
                const isPublicCorr = aud.visibility === 'public' || (!aud.isSecret && !aud.disclosedTo.length && !aud.hiddenFrom.length);
                const channel = extractConveyanceChannel(sent);
                const informedSet = new Set([
                    ...(aud.knownBy || []),
                    ...(aud.disclosedTo || []),
                ].map(resolveIdentityKey).filter(Boolean));
                const hiddenSet = new Set((aud.hiddenFrom || []).map(resolveIdentityKey).filter(Boolean));
                const correctorInfo = pickInitiator(aud, uniqueSentPeople);
                for (const r of rumors) {
                    if (r.floor >= fl) continue;
                    // Check topic relevance (any shared 2-char content token or single active rumor)
                    const sharedContent = rumors.length === 1
                        || [...new Set(r.claim.match(/[\u4e00-\u9fa5]{2,4}/g) || [])]
                            .some(tok => tok.length >= 2 && !/^(?:听说|传闻|谣言|酒馆|路人|大家|有人|说)$/.test(tok) && sent.includes(tok));
                    if (!sharedContent) continue;
                    r.objectiveTruth = clip(sent, 140);
                    r.objectiveFloor = fl;
                    const holderHeard = !hiddenSet.has(r.holderKey) && (isPublicCorr || informedSet.has(r.holderKey));
                    if (holderHeard && r.status !== 'corrected') {
                        r.status = 'corrected';
                        r.correctedFloor = fl;
                        r.correctedBy = correctorInfo ? correctorInfo.displayName : '';
                        r.correctedByKey = correctorInfo ? correctorInfo.key : '';
                        r.correctionChannel = channel;
                    }
                }
            }

            // --- 3. Appointment / Schedule Establishment, Restricted Reschedule & Tiered Conveyance (B-01 / B-02) ---
            const isReschedule = RESCHEDULE_CUE_RE.test(sent);
            const isSetup = !isReschedule && APPOINTMENT_SETUP_RE.test(sent) && (sentTimes.length > 0 || sentPlaces.length > 0);
            if (isSetup && !aud.isSecret) {
                const oldTime = sentTimes[0] || '';
                const oldLocation = sentPlaces[0] || '';
                const matchedCard = threadCards.find(c => {
                    const blob = normalizeChineseWeekdays(`${c.name || ''} ${c.fields?.['内容'] || ''} ${c.fields?.['地点'] || ''} ${c.fields?.['期限'] || ''}`);
                    return (oldLocation && blob.includes(oldLocation))
                        || (oldTime && blob.includes(oldTime));
                });
                const cardPartInfos = matchedCard
                    ? String(matchedCard.fields?.['参与者'] || '')
                        .split(/[与和跟同、,，/&+；;\s]+/)
                        .map(s => s.trim())
                        .filter(s => s.length >= 1)
                        .map(resolvePersonInfo)
                        .filter(Boolean)
                    : [];
                const partMap = new Map();
                for (const inf of [...uniqueSentPeople, ...cardPartInfos]) {
                    if (inf && inf.key && !partMap.has(inf.key)) partMap.set(inf.key, inf);
                }
                const topicPartInfos = [...partMap.values()];
                const topic = {
                    id: matchedCard?.id ? `thread:${matchedCard.id}` : `topic:${fl}:${oldLocation || oldTime || 'schedule'}`,
                    cardId: matchedCard?.id || '',
                    cardName: matchedCard?.name || `${oldLocation || oldTime || '约定'}碰头`,
                    originFloor: fl,
                    latestFloor: fl,
                    oldTime,
                    oldLocation,
                    newTime: '',
                    newLocation: '',
                    supersededTimes: new Set(),
                    supersededLocations: new Set(),
                    hasRescheduled: false,
                    cancelled: false,
                    participants: topicPartInfos.map(p => p.displayName),
                    participantKeys: topicPartInfos.map(p => p.key),
                    participantInfos: topicPartInfos,
                    originText: clip(sent, 120),
                    latestText: clip(sent, 120),
                    knowledgeByPerson: new Map(),
                };
                for (const p of topicPartInfos) ensureTopicKnowledge(topic, p);
                topics.push(topic);
            } else if (isReschedule || /(?:新地点|新时间|时间定在|地点改在|地点定在|原定|之前的约定|约定已经改)/.test(sent)) {
                const targetTopic = matchTopicForSentence(sent, uniqueSentPeople, sentPlaces, sentTimes);
                if (targetTopic) {
                    const channel = extractConveyanceChannel(sent);
                    const timeNegated = TIME_NEGATED_RE.test(sent);
                    const placeNegated = PLACE_NEGATED_RE.test(sent);
                    const isSameOrSubVal = (cand, ref) => Boolean(cand && ref && (cand === ref || ref.includes(cand)));
                    const keepsOldPlaceExplicitly = /(?:仍在原地点|还在原地点|地点不变|地点未变|地点没变|原地点不变)/.test(sent);
                    const keepsOldTimeExplicitly = /(?:仍在原时间|时间不变|时间未变|时间没变|原时间不变)/.test(sent);

                    const nonOldTimes = sentTimes.filter(tm => !isSameOrSubVal(tm, targetTopic.oldTime));
                    const nonOldPlaces = sentPlaces.filter(pl => !isSameOrSubVal(pl, targetTopic.oldLocation));
                    const brandNewTimes = targetTopic.newTime
                        ? nonOldTimes.filter(tm => !isSameOrSubVal(tm, targetTopic.newTime) && !targetTopic.supersededTimes.has(tm))
                        : nonOldTimes;
                    const brandNewPlaces = targetTopic.newLocation
                        ? nonOldPlaces.filter(pl => !isSameOrSubVal(pl, targetTopic.newLocation) && !targetTopic.supersededLocations.has(pl))
                        : nonOldPlaces;

                    // NEVER fall back to `oldTime` / `oldLocation` when no new value was stated!
                    const extractedNewTime = timeNegated
                        ? ''
                        : (brandNewTimes[brandNewTimes.length - 1]
                            || nonOldTimes[nonOldTimes.length - 1]
                            || (keepsOldTimeExplicitly && targetTopic.oldTime ? targetTopic.oldTime : ''));
                    const extractedNewPlace = placeNegated
                        ? ''
                        : (brandNewPlaces[brandNewPlaces.length - 1]
                            || nonOldPlaces[nonOldPlaces.length - 1]
                            || (keepsOldPlaceExplicitly && targetTopic.oldLocation ? targetTopic.oldLocation : ''));
                    const isPureCancel = CANCEL_ONLY_RE.test(sent) && !extractedNewTime && !extractedNewPlace;

                    // Determine who is informed on this floor:
                    // - Restricted notification (`仅当面通知乙`, `只私下通知苏念`, `告诉丙`, `托人给丙带话`):
                    //   ONLY `aud.knownBy` + `aud.disclosedTo` (excluding `aud.hiddenFrom`)!
                    // - Unmarked public reschedule (`大家商议改到...`): all topic participants + mentioned people!
                    const isRestrictedUpdate = aud.isSecret || aud.disclosedTo.length > 0 || aud.hiddenFrom.length > 0;
                    const hiddenKeySet = new Set((aud.hiddenFrom || []).map(resolveIdentityKey).filter(Boolean));
                    const notifierInfo = pickInitiator(aud, uniqueSentPeople);
                    const recipientMap = new Map();
                    const rawRecipList = isRestrictedUpdate
                        ? [...(aud.knownBy || []), ...(aud.disclosedTo || [])].map(resolvePersonInfo).filter(Boolean)
                        : [...(targetTopic.participantInfos || []), ...uniqueSentPeople];
                    for (const inf of rawRecipList) {
                        if (inf && inf.key && !hiddenKeySet.has(inf.key) && !recipientMap.has(inf.key)) {
                            recipientMap.set(inf.key, inf);
                        }
                    }
                    const recipients = [...recipientMap.values()];

                    // Update objective truth for initial reschedule AND subsequent multi-step reschedules (A -> B -> C),
                    // while ignoring outdated repeats of already-superseded versions.
                    const isNewerObjectiveTime = Boolean(
                        extractedNewTime
                        && extractedNewTime !== targetTopic.newTime
                        && !targetTopic.supersededTimes.has(extractedNewTime),
                    );
                    const isNewerObjectivePlace = Boolean(
                        extractedNewPlace
                        && extractedNewPlace !== targetTopic.newLocation
                        && !targetTopic.supersededLocations.has(extractedNewPlace),
                    );
                    if (!targetTopic.hasRescheduled || isNewerObjectiveTime || isNewerObjectivePlace || isPureCancel) {
                        if (isReschedule || extractedNewTime || extractedNewPlace || isPureCancel) {
                            targetTopic.hasRescheduled = true;
                            targetTopic.latestFloor = fl;
                            if (isNewerObjectiveTime) {
                                if (targetTopic.newTime) targetTopic.supersededTimes.add(targetTopic.newTime);
                                targetTopic.newTime = extractedNewTime;
                            }
                            if (isNewerObjectivePlace) {
                                if (targetTopic.newLocation) targetTopic.supersededLocations.add(targetTopic.newLocation);
                                targetTopic.newLocation = extractedNewPlace;
                            }
                            if (isPureCancel) targetTopic.cancelled = true;
                            targetTopic.latestText = clip(sent, 120);
                        }
                    }

                    // Update ONLY the informed recipients' granular facets (never touch uninformed participants!)
                    const isSupersedingReschedule = Boolean(isNewerObjectiveTime || isNewerObjectivePlace || isPureCancel);
                    for (const personInfo of recipients) {
                        const pk = ensureTopicKnowledge(targetTopic, personInfo);
                        if (!pk) continue;
                        const learnedFrom = notifierInfo && personInfo.key !== notifierInfo.key ? notifierInfo.displayName : '';
                        // 1) Change / reschedule awareness
                        if ((!pk.facets.changed.known || isSupersedingReschedule) && (isReschedule || extractedNewTime || extractedNewPlace || /(?:改了|改期|变动|有变|取消|新地点|新时间)/.test(sent))) {
                            pk.facets.changed = {
                                known: true,
                                learnedFloor: fl,
                                learnedFrom,
                                channel,
                                excerpt: clip(sent, 96),
                            };
                            pk.versionFloor = Math.max(pk.versionFloor, fl);
                            // Once they know it changed (or changed again), invalidate stale location/time unless conveyed on this floor!
                            if (!extractedNewPlace && (pk.facets.location.isOldVersion || (isSupersedingReschedule && (placeNegated || isNewerObjectivePlace)))) {
                                pk.facets.location = { ...pk.facets.location, known: false };
                            }
                            if (!extractedNewTime && (pk.facets.time.isOldVersion || (isSupersedingReschedule && (timeNegated || isNewerObjectiveTime)))) {
                                pk.facets.time = { ...pk.facets.time, known: false };
                            }
                        }
                        // 2) New location facet (ONLY if conveyed and NOT negated on this floor; preserve earlier provenance if already known with same value!)
                        if (extractedNewPlace && (!pk.facets.location.known || pk.facets.location.isOldVersion || pk.facets.location.value !== extractedNewPlace)) {
                            pk.facets.location = {
                                known: true,
                                value: extractedNewPlace,
                                isOldVersion: false,
                                learnedFloor: fl,
                                learnedFrom,
                                channel,
                                excerpt: clip(sent, 96),
                            };
                            pk.versionFloor = Math.max(pk.versionFloor, fl);
                        }
                        // 3) New time facet (ONLY if conveyed and NOT negated on this floor; preserve earlier provenance if already known with same value!)
                        if (extractedNewTime && (!pk.facets.time.known || pk.facets.time.isOldVersion || pk.facets.time.value !== extractedNewTime)) {
                            pk.facets.time = {
                                known: true,
                                value: extractedNewTime,
                                isOldVersion: false,
                                learnedFloor: fl,
                                learnedFrom,
                                channel,
                                excerpt: clip(sent, 96),
                            };
                            pk.versionFloor = Math.max(pk.versionFloor, fl);
                        }
                    }
                }
            }

            // --- 4. Directional Relationship Tracking (B-04: public action vs private inner attitude, A->B vs B->A) ---
            const isPureBystanderObservation = /(?:旁观者|一旁(?:只)?(?:看见|看到|见)|只(?:看见|看到|见))/.test(sent) && !INNER_WARINESS_RE.test(sent) && !INNER_FORGIVE_RE.test(sent);
            const hasPublicAct = !isPureBystanderObservation && PUBLIC_REL_ACTION_RE.test(sent);
            const hasInnerWary = INNER_WARINESS_RE.test(sent);
            const hasInnerForgive = INNER_FORGIVE_RE.test(sent) || (BARE_FORGIVE_RE.test(sent) && !SPOKEN_FORGIVE_RE.test(sent));
            const hasSpokenForgive = SPOKEN_FORGIVE_RE.test(sent);
            if (hasPublicAct || hasInnerWary || hasInnerForgive || hasSpokenForgive) {
                const pairCandidates = uniqueSentPeople.length >= 2
                    ? [uniqueSentPeople[0], uniqueSentPeople[1]]
                    : (uniqueSentPeople.length === 1 && relationPairs.size > 0
                        ? (() => {
                            const lastPair = [...relationPairs.values()].reverse().find(p =>
                                p.peopleKeys.includes(uniqueSentPeople[0].key),
                            );
                            return lastPair
                                ? lastPair.peopleKeys.map((k, idx) => ({ key: k, displayName: lastPair.people[idx], ambiguous: isAmbiguousIdentityKey(k) }))
                                : null;
                        })()
                        : null);
                if (pairCandidates && pairCandidates.length === 2) {
                    const [pA, pB] = pairCandidates;
                    const pair = ensureRelPair(pA, pB);
                    if (hasPublicAct) {
                        const cleanAct = sent
                            .replace(/(?:[，,；;]\s*(?:但|但是|却|不过)?\s*(?:心里|心中|心底|内心|暗自|暗暗|心下|私心里?)[^。！？!?\n]+)/g, '')
                            .replace(/(?:表面上?|面上)(?=道歉|握手|和解|和好|微笑|客气|寒暄|和气|礼貌)/g, '')
                            .trim();
                        pair.publicEvents.push({
                            floor: fl,
                            action: clip(cleanAct || `${pA.displayName}与${pB.displayName}公开握手`, 96),
                            actors: [pA.displayName, pB.displayName],
                            mutualReconciledConfirmed: false,
                        });
                    }
                    if (hasInnerWary) {
                        const waryIdx = sent.search(INNER_WARINESS_RE);
                        const beforeWary = sent.slice(0, Math.max(0, waryIdx));
                        const matchedHolders = dedupePeopleByOrder(beforeWary, matchKnownNamesInText(beforeWary, peoplePool, { minLength: personMinLen }));
                        const holder = matchedHolders.length ? matchedHolders[0] : pA;
                        const target = holder.key === pA.key ? pB : pA;
                        const wm = INNER_WARINESS_RE.exec(sent);
                        pushDirAttitude(pair, holder, target, {
                            floor: fl,
                            visibility: 'inner_private',
                            privateTo: holder.displayName,
                            privateToKey: holder.key,
                            privateToAmbiguous: Boolean(holder.ambiguous),
                            innerAttitude: wm ? wm[0].trim() : '内心仍心存戒备',
                            surfaceAction: hasPublicAct ? '公开道歉并握手' : '',
                            excerpt: clip(sent, 110),
                        });
                    }
                    if (hasInnerForgive || hasSpokenForgive) {
                        const forgRe = hasSpokenForgive ? SPOKEN_FORGIVE_RE : (INNER_FORGIVE_RE.test(sent) ? INNER_FORGIVE_RE : BARE_FORGIVE_RE);
                        const forgIdx = sent.search(forgRe);
                        const beforeForg = sent.slice(0, Math.max(0, forgIdx));
                        const matchedHolders = dedupePeopleByOrder(beforeForg, matchKnownNamesInText(beforeForg, peoplePool, { minLength: personMinLen }));
                        const holder = matchedHolders.length ? matchedHolders[matchedHolders.length - 1] : pB;
                        const target = holder.key === pA.key ? pB : pA;
                        const fm = forgRe.exec(sent);
                        pushDirAttitude(pair, holder, target, {
                            floor: fl,
                            visibility: hasSpokenForgive ? 'expressed_public' : 'inner_private',
                            privateTo: hasSpokenForgive ? '' : holder.displayName,
                            privateToKey: hasSpokenForgive ? '' : holder.key,
                            privateToAmbiguous: hasSpokenForgive ? false : Boolean(holder.ambiguous),
                            innerAttitude: fm ? fm[0].trim() : '已释怀',
                            surfaceAction: hasSpokenForgive ? '亲口表示释怀' : '',
                            excerpt: clip(sent, 110),
                        });
                    }
                }
            }
        }
    }

    const getTopicFacetViewForPerson = (topic, viewerOrKey, { allowAmbiguous = false } = {}) => {
        if (!topic || !viewerOrKey) return null;
        let lookupKey = '';
        if (typeof viewerOrKey === 'string' && (viewerOrKey.startsWith('id:') || viewerOrKey.startsWith('name:') || viewerOrKey.startsWith('homonym:'))) {
            if (!allowAmbiguous && isAmbiguousIdentityKey(viewerOrKey)) return null;
            lookupKey = viewerOrKey;
        } else {
            lookupKey = resolveViewerIdentityKey(viewerOrKey);
        }
        if (!lookupKey || (!allowAmbiguous && isAmbiguousIdentityKey(lookupKey))) return null;
        const pk = topic.knowledgeByPerson.get(lookupKey) || null;
        if (!pk) return null;
        const ch = pk.facets.changed;
        const loc = pk.facets.location;
        const tm = pk.facets.time;
        if (!topic.hasRescheduled) {
            return {
                stage: 'initial_shared',
                knowsChanged: false,
                location: topic.oldLocation,
                time: topic.oldTime,
                needsVerification: false,
                provenance: { location: loc, time: tm },
            };
        }
        if (!ch.known) {
            return {
                stage: 'knows_old_only',
                knowsChanged: false,
                location: topic.oldLocation,
                time: topic.oldTime,
                needsVerification: false,
                provenance: { location: loc, time: tm },
            };
        }
        const knowsNewLoc = Boolean(loc.known && !loc.isOldVersion && loc.value);
        const knowsNewTime = Boolean(tm.known && !tm.isOldVersion && tm.value);
        if (knowsNewLoc && knowsNewTime) {
            return {
                stage: 'knows_full',
                knowsChanged: true,
                location: loc.value,
                time: tm.value,
                needsVerification: false,
                provenance: { changed: ch, location: loc, time: tm },
            };
        }
        if (knowsNewLoc && !knowsNewTime) {
            return {
                stage: 'knows_location_only',
                knowsChanged: true,
                location: loc.value,
                time: '',
                oldTime: topic.oldTime,
                needsVerification: true,
                provenance: { changed: ch, location: loc, time: tm },
            };
        }
        if (!knowsNewLoc && knowsNewTime) {
            return {
                stage: 'knows_time_only',
                knowsChanged: true,
                location: '',
                oldLocation: topic.oldLocation,
                time: tm.value,
                needsVerification: true,
                provenance: { changed: ch, location: loc, time: tm },
            };
        }
        return {
            stage: 'knows_changed_only',
            knowsChanged: true,
            location: '',
            time: '',
            oldLocation: topic.oldLocation,
            oldTime: topic.oldTime,
            needsVerification: true,
            provenance: { changed: ch, location: loc, time: tm },
        };
    };

    const formatProvenance = f => {
        if (!f || !Number.isInteger(f.learnedFloor)) return '';
        const who = f.learnedFrom ? `${f.learnedFrom}${f.channel || '告知'}` : (f.channel || '已知');
        return `第${f.learnedFloor}楼·${who}`;
    };

    const findMatchingTopicForCard = card => {
        if (!card || card.kind !== 'thread' || !topics.length) return null;
        if (card.id) {
            const byId = topics.find(t => t.cardId === card.id);
            if (byId) return byId;
        }
        const blob = normalizeChineseWeekdays(`${card.name || ''} ${card.fields?.['内容'] || ''} ${card.fields?.['地点'] || ''} ${card.fields?.['期限'] || ''}`);
        return topics.find(t =>
            (t.newLocation && blob.includes(t.newLocation))
            || (t.oldLocation && blob.includes(t.oldLocation))
            || (t.newTime && blob.includes(t.newTime))
            || (t.oldTime && blob.includes(t.oldTime)),
        ) || null;
    };

    const computeSharedTopicView = (topic, viewerOrViewers) => {
        if (!topic || !viewerOrViewers) return null;
        const viewerList = Array.isArray(viewerOrViewers) ? viewerOrViewers : [viewerOrViewers];
        if (!viewerList.length) return null;
        const memberViews = viewerList.map(v => getTopicFacetViewForPerson(topic, v));
        if (memberViews.some(mv => !mv)) return null;
        if (!topic.hasRescheduled) {
            return {
                stage: 'initial_shared',
                knowsChanged: false,
                location: topic.oldLocation,
                time: topic.oldTime,
                needsVerification: false,
                provenance: memberViews[0].provenance,
            };
        }
        const allKnowChanged = memberViews.every(mv => mv.knowsChanged);
        if (!allKnowChanged) {
            return {
                stage: 'knows_old_only',
                knowsChanged: false,
                location: topic.oldLocation,
                time: topic.oldTime,
                needsVerification: false,
                provenance: memberViews[0].provenance,
            };
        }
        // Strict facet-and-version intersection across all viewers:
        // - Single viewer uses its OWN learned `mv.location` / `mv.time` (NEVER global `topic.newLocation` / `topic.newTime`!).
        // - `group_intersection` only exposes a new location/time when EVERY member holds the EXACT SAME learned value;
        //   if member A knows C while member B only knows B, never leak C into their shared view!
        const allHaveNewLoc = memberViews.every(mv => mv.location && (mv.stage === 'knows_full' || mv.stage === 'knows_location_only'));
        const locVals = allHaveNewLoc ? [...new Set(memberViews.map(mv => mv.location))] : [];
        const sharedLoc = locVals.length === 1 ? locVals[0] : '';

        const allHaveNewTime = memberViews.every(mv => mv.time && (mv.stage === 'knows_full' || mv.stage === 'knows_time_only'));
        const timeVals = allHaveNewTime ? [...new Set(memberViews.map(mv => mv.time))] : [];
        const sharedTime = timeVals.length === 1 ? timeVals[0] : '';

        if (sharedLoc && sharedTime) {
            return {
                stage: 'knows_full',
                knowsChanged: true,
                location: sharedLoc,
                time: sharedTime,
                needsVerification: false,
                provenance: memberViews[0].provenance,
            };
        }
        if (sharedLoc && !sharedTime) {
            const vMin = memberViews.find(mv => mv.stage === 'knows_location_only') || memberViews[0];
            return {
                stage: 'knows_location_only',
                knowsChanged: true,
                location: sharedLoc,
                time: '',
                oldTime: topic.oldTime,
                needsVerification: true,
                provenance: vMin.provenance,
            };
        }
        if (!sharedLoc && sharedTime) {
            const vMin = memberViews.find(mv => mv.stage === 'knows_time_only') || memberViews[0];
            return {
                stage: 'knows_time_only',
                knowsChanged: true,
                location: '',
                oldLocation: topic.oldLocation,
                time: sharedTime,
                needsVerification: true,
                provenance: vMin.provenance,
            };
        }
        const vMin = memberViews.find(mv => mv.stage === 'knows_changed_only') || memberViews[0];
        return {
            stage: 'knows_changed_only',
            knowsChanged: true,
            location: '',
            time: '',
            oldLocation: topic.oldLocation,
            oldTime: topic.oldTime,
            needsVerification: true,
            provenance: vMin.provenance,
        };
    };

    /**
     * Per-field card projection callback consumed by `filterFactsForPerspective`.
     * Prevents a restricted reschedule from leaking through a participant's shared thread card,
     * and projects exact partial-conveyance facets (`B-01` / `B-02`) without mutating global state!
     */
    const projectCardField = (card, fieldKey, viewerOrViewers) => {
        if (!viewerOrViewers || !card || card.kind !== 'thread') return null;
        const topic = findMatchingTopicForCard(card);
        if (!topic || !topic.hasRescheduled) return null;
        const view = computeSharedTopicView(topic, viewerOrViewers);
        if (!view) return null;
        if (view.stage === 'knows_full') {
            // Viewer has independently learned ALL facets (even if the original reschedule floor was restricted!) ->
            // authorize the known current values so `forbiddenFloors` rollback does NOT revert them to the old schedule!
            if (fieldKey === '地点' && view.location) return { override: true, value: view.location };
            if ((fieldKey === '期限' || fieldKey === '时间') && view.time) return { override: true, value: view.time };
            if (fieldKey === '内容' || fieldKey === '进展') {
                const desc = [view.time, view.location ? `在${view.location}见` : ''].filter(Boolean).join('');
                return desc ? { override: true, value: desc } : null;
            }
            return null;
        }

        if (view.stage === 'knows_old_only') {
            if (fieldKey === '地点' && view.location) return { override: true, value: view.location };
            if ((fieldKey === '期限' || fieldKey === '时间') && view.time) return { override: true, value: view.time };
            if (fieldKey === '内容' || fieldKey === '进展') {
                const desc = [view.time, view.location ? `在${view.location}碰头` : ''].filter(Boolean).join('');
                return { override: true, value: desc || topic.originText };
            }
            return null;
        }
        if (view.stage === 'knows_changed_only') {
            const prov = formatProvenance(view.provenance.changed);
            if (fieldKey === '地点') return { override: true, value: `待求证（原：${topic.oldLocation || '原地点'}）` };
            if (fieldKey === '期限' || fieldKey === '时间') return { override: true, value: `待求证（原：${topic.oldTime || '原时间'}）` };
            if (fieldKey === '内容' || fieldKey === '进展') {
                return {
                    override: true,
                    value: `原定约定已改期（来源：${prov || '已获知变动'}），新地点与新时间尚未知晓，需进一步求证`,
                };
            }
            return null;
        }
        if (view.stage === 'knows_location_only') {
            const locProv = formatProvenance(view.provenance.location);
            const chProv = formatProvenance(view.provenance.changed);
            if (fieldKey === '地点') return { override: true, value: `${view.location}（${locProv}）` };
            if (fieldKey === '期限' || fieldKey === '时间') return { override: true, value: `待求证（原：${topic.oldTime || '原时间'}）` };
            if (fieldKey === '内容' || fieldKey === '进展') {
                return {
                    override: true,
                    value: `原定约定已改期（${chProv}）；已知新地点：${view.location}（${locProv}）；新时间尚未知晓，待询问确认`,
                };
            }
            return null;
        }
        if (view.stage === 'knows_time_only') {
            const tmProv = formatProvenance(view.provenance.time);
            const chProv = formatProvenance(view.provenance.changed);
            if (fieldKey === '地点') return { override: true, value: `待求证（原：${topic.oldLocation || '原地点'}）` };
            if (fieldKey === '期限' || fieldKey === '时间') return { override: true, value: `${view.time}（${tmProv}）` };
            if (fieldKey === '内容' || fieldKey === '进展') {
                return {
                    override: true,
                    value: `原定约定已改期（${chProv}）；已知新时间：${view.time}（${tmProv}）；新地点尚未知晓，待询问确认`,
                };
            }
            return null;
        }
        return null;
    };

    return {
        topics,
        unsentComms,
        rumors,
        relationPairs,
        knownPeople: peoplePool,
        homonymNames,
        resolveViewerIdentityKey,
        getTopicFacetViewForPerson,
        computeSharedTopicView,
        projectCardField,
        hasSignal: Boolean(topics.length || unsentComms.length || rumors.length || relationPairs.size),
    };
}

/**
 * Projects the granular epistemic & directional relation state for ANY perspective mode:
 * - `character` (with `characterId` homonym disambiguation)
 * - `group_intersection` (strict facet-by-facet & relation intersection across all members)
 * - `public_only` (only shared public observables)
 * - `omniscient` (clearly separates objective narrator facts vs character knowledge boundaries,
 *   explicitly marked `soft_omniscient_annotated`, never claiming hard isolation)
 */
export function projectEpistemicStateForPerspective(epistemicState, perspective = null, {
    scopedFacts = null,
    includeOmniscientBoundaries = false,
} = {}) {
    const empty = {
        mode: 'omniscient',
        isolationMode: 'soft_omniscient_annotated',
        homonymAmbiguous: false,
        lines: [],
        text: '',
        topics: [],
        unsentComms: [],
        rumors: [],
        relations: [],
        hostLeakRisks: HOST_LEAK_RISK_CHANNELS,
    };
    if (!epistemicState) return empty;

    const formatProv = f => {
        if (!f || !Number.isInteger(f.learnedFloor)) return '';
        const who = f.learnedFrom ? `${f.learnedFrom}${f.channel || '告知'}` : (f.channel || '已知');
        return `第${f.learnedFloor}楼·${who}`;
    };

    // --- A. Unrestricted Omniscient Narrator Mode ---
    if (!isRestrictedPerspective(perspective)) {
        if (!includeOmniscientBoundaries || !epistemicState.hasSignal) return empty;
        const objectiveLines = [];
        const boundaryLines = [];
        const topicSnapshots = [];

        for (const t of epistemicState.topics) {
            const curDesc = t.cancelled
                ? `原约（${[t.oldTime, t.oldLocation].filter(Boolean).join(' ')}）已取消（第${t.latestFloor}楼）`
                : (t.hasRescheduled
                    ? `原约（${[t.oldTime, t.oldLocation].filter(Boolean).join(' ')}）已改期为：${[t.newTime, t.newLocation].filter(Boolean).join(' ')}（第${t.latestFloor}楼）`
                    : `${[t.oldTime, t.oldLocation].filter(Boolean).join(' ')}（第${t.originFloor}楼）`);
            objectiveLines.push(`- ${t.cardName}：${curDesc}`);
            const perPerson = {};
            for (const [pKey, pk] of t.knowledgeByPerson.entries()) {
                const view = epistemicState.getTopicFacetViewForPerson(t, pKey, { allowAmbiguous: true });
                if (!view) continue;
                const personLabel = pk.ambiguous ? `${pk.person}（同名待消歧）` : pk.person;
                perPerson[personLabel] = view;
                if (view.stage === 'knows_old_only') {
                    boundaryLines.push(`- ${personLabel}（未获悉变更）：仍只知原约 ${[view.time, view.location].filter(Boolean).join(' ')}，不可提前说出新地点或新时间`);
                } else if (view.stage === 'knows_changed_only') {
                    boundaryLines.push(`- ${personLabel}（仅获悉改期·${formatProv(view.provenance.changed)}）：知晓已变动，但尚不知新地点与新时间`);
                } else if (view.stage === 'knows_location_only') {
                    boundaryLines.push(`- ${personLabel}（部分获悉）：已知新地点 ${view.location}（${formatProv(view.provenance.location)}），尚不知新时间`);
                } else if (view.stage === 'knows_time_only') {
                    boundaryLines.push(`- ${personLabel}（部分获悉）：已知新时间 ${view.time}（${formatProv(view.provenance.time)}），尚不知新地点`);
                } else if (view.stage === 'knows_full') {
                    const isLatestVersion = (!t.newLocation || view.location === t.newLocation)
                        && (!t.newTime || view.time === t.newTime);
                    if (isLatestVersion) {
                        boundaryLines.push(`- ${personLabel}（已全部获悉）：知晓 ${[view.time, view.location].filter(Boolean).join(' ')}`);
                    } else {
                        boundaryLines.push(`- ${personLabel}（仍停留在旧改期版本）：仍只知 ${[view.time, view.location].filter(Boolean).join(' ')}，尚未获悉最新改期`);
                    }
                }
            }
            topicSnapshots.push({ id: t.id, name: t.cardName, objective: curDesc, perPerson });
        }
        for (const u of epistemicState.unsentComms) {
            const authorLabel = u.author
                ? (u.authorAmbiguous ? `${u.author}（同名待消歧）` : u.author)
                : '作者未明';
            objectiveLines.push(`- 未送达书信（第${u.floor}楼·${authorLabel}写给${u.intendedRecipients.join('、') || '对方'}，未寄出）：${u.content}`);
            if (u.intendedRecipients.length) {
                boundaryLines.push(`- ${u.intendedRecipients.join('、')}：未收到第${u.floor}楼信件，不知信中内容`);
            }
        }
        for (const r of epistemicState.rumors) {
            const holderLabel = r.holderAmbiguous ? `${r.holder}（同名待消歧）` : r.holder;
            if (r.objectiveTruth) {
                objectiveLines.push(`- 客观真相（第${r.objectiveFloor}楼）：${r.objectiveTruth}`);
            }
            if (r.status === 'believed_rumor') {
                boundaryLines.push(`- ${holderLabel}（尚未获悉澄清）：当前仍相信第${r.floor}楼${r.attribution}（${r.claim}）`);
            } else {
                boundaryLines.push(`- ${holderLabel}（第${r.correctedFloor}楼获悉澄清）：原信第${r.floor}楼${r.attribution}，后经${r.correctedBy || '澄清'}纠正`);
            }
        }
        for (const pair of epistemicState.relationPairs.values()) {
            for (const pe of pair.publicEvents) {
                objectiveLines.push(`- 公开互动（第${pe.floor}楼）：${pe.action}`);
            }
            for (const dirList of pair.directions.values()) {
                const latest = dirList[dirList.length - 1];
                if (!latest) continue;
                const tag = latest.visibility === 'inner_private' ? '内心态度（仅本人知晓）' : '公开表态';
                const fromLabel = latest.privateToAmbiguous ? `${latest.from}（同名待消歧）` : latest.from;
                boundaryLines.push(`- ${fromLabel}→${latest.to}（第${latest.floor}楼·${tag}）：${latest.innerAttitude}`);
            }
        }

        const blocks = [];
        if (objectiveLines.length) blocks.push(`【客观真相（旁白视角）】\n${objectiveLines.join('\n')}`);
        if (boundaryLines.length) blocks.push(`【角色认知与内心边界（角色不可越界说出未获悉内容）】\n${boundaryLines.join('\n')}`);
        return {
            mode: 'omniscient',
            isolationMode: 'soft_omniscient_annotated',
            homonymAmbiguous: false,
            lines: [...objectiveLines, ...boundaryLines],
            text: blocks.join('\n\n'),
            topics: topicSnapshots,
            unsentComms: epistemicState.unsentComms,
            rumors: epistemicState.rumors,
            relations: [...epistemicState.relationPairs.values()],
            hostLeakRisks: HOST_LEAK_RISK_CHANNELS,
        };
    }

    // --- B. Restricted Perspectives (`character` / `group_intersection` / `public_only`) ---
    const povInfo = scopedFacts ? resolvePerspectivePeople(scopedFacts, perspective) : null;
    const viewers = expandPerspectiveViewers(perspective, { scopedFacts }) || [];
    const homonymAmbiguous = Boolean(povInfo?.homonymAmbiguous || viewers.some(v => v.ambiguous));
    const isPublicOnly = perspective.mode === 'public_only'
        || viewers.some(v => v.character === PUBLIC_OUTSIDER_SENTINEL);
    const isGroup = perspective.mode === 'group_intersection' && viewers.length > 1;
    const isolationMode = isPublicOnly
        ? 'hard_plugin_public_only'
        : (isGroup ? 'hard_plugin_group_intersection' : 'hard_plugin_single_pov');

    const lines = [];
    const projectedTopics = [];
    const projectedUnsent = [];
    const projectedRumors = [];
    const projectedRelations = [];

    // 1. Topics (strict facet intersection across viewers!)
    for (const t of epistemicState.topics) {
        if (isPublicOnly) {
            if (!t.hasRescheduled) {
                const desc = `${t.cardName}：${[t.oldTime, t.oldLocation].filter(Boolean).join(' ')}（第${t.originFloor}楼）`;
                lines.push(`- ${desc}`);
                projectedTopics.push({ id: t.id, stage: 'public_initial', location: t.oldLocation, time: t.oldTime });
            }
            continue;
        }
        const sharedView = typeof epistemicState.computeSharedTopicView === 'function'
            ? epistemicState.computeSharedTopicView(t, viewers)
            : null;
        if (!sharedView) continue;

        if (!sharedView.knowsChanged) {
            const oldDesc = [t.oldTime, t.oldLocation].filter(Boolean).join(' ');
            if (oldDesc) {
                const note = t.hasRescheduled
                    ? `${t.cardName}：当前掌握的约定仍为 ${oldDesc}（第${t.originFloor}楼共同约定，若对方提及变动可进一步核实）`
                    : `${t.cardName}：${oldDesc}（第${t.originFloor}楼）`;
                lines.push(`- ${note}`);
                projectedTopics.push({ id: t.id, stage: 'knows_old_only', location: t.oldLocation, time: t.oldTime, knowsChanged: false });
            }
        } else if (sharedView.stage === 'knows_full') {
            const locProv = formatProv(sharedView.provenance?.location);
            const tmProv = formatProv(sharedView.provenance?.time);
            const provStr = [locProv ? `地点来源：${locProv}` : '', tmProv ? `时间来源：${tmProv}` : ''].filter(Boolean).join('；');
            lines.push(`- ${t.cardName}：已获悉改期为 ${sharedView.time} ${sharedView.location}${provStr ? `（${provStr}）` : ''}`);
            projectedTopics.push({
                id: t.id,
                stage: 'knows_full',
                knowsChanged: true,
                location: sharedView.location,
                time: sharedView.time,
                provenance: sharedView.provenance,
            });
        } else if (sharedView.stage === 'knows_location_only') {
            const chProv = formatProv(sharedView.provenance?.changed);
            const locProv = formatProv(sharedView.provenance?.location);
            lines.push(`- ${t.cardName}：已知原约定已改期（${chProv}），已知新地点为 ${sharedView.location}（${locProv}），但新时间尚未知晓，需进一步求证`);
            projectedTopics.push({
                id: t.id,
                stage: 'knows_location_only',
                knowsChanged: true,
                location: sharedView.location,
                time: '',
                provenance: sharedView.provenance,
            });
        } else if (sharedView.stage === 'knows_time_only') {
            const chProv = formatProv(sharedView.provenance?.changed);
            const tmProv = formatProv(sharedView.provenance?.time);
            lines.push(`- ${t.cardName}：已知原约定已改期（${chProv}），已知新时间为 ${sharedView.time}（${tmProv}），但新地点尚未知晓，需进一步求证`);
            projectedTopics.push({
                id: t.id,
                stage: 'knows_time_only',
                knowsChanged: true,
                location: '',
                time: sharedView.time,
                provenance: sharedView.provenance,
            });
        } else {
            const chProv = formatProv(sharedView.provenance?.changed);
            lines.push(`- ${t.cardName}：仅获悉原约定（${[t.oldTime, t.oldLocation].filter(Boolean).join(' ')}）已改期（来源：${chProv}），新地点与新时间均未知，需进一步求证`);
            projectedTopics.push({
                id: t.id,
                stage: 'knows_changed_only',
                knowsChanged: true,
                location: '',
                time: '',
                provenance: sharedView.provenance,
            });
        }
    }

    // 2. Unsent letters/drafts (ONLY visible to single-POV author matched by identity key — NEVER recipient, shared group, or ambiguous homonym!)
    const resolveViewerKey = typeof epistemicState.resolveViewerIdentityKey === 'function'
        ? epistemicState.resolveViewerIdentityKey
        : (v => {
            const cid = String(v?.matchedCardId || v?.characterId || '').trim();
            return cid ? `id:${cid}` : `name:${normalizeName(v?.character || '')}`;
        });
    if (!isPublicOnly && !isGroup && viewers.length === 1) {
        const vKey = resolveViewerKey(viewers[0]);
        if (vKey) {
            for (const u of epistemicState.unsentComms) {
                if (!u.authorAmbiguous && u.authorKey === vKey) {
                    lines.push(`- 未发出的信件（第${u.floor}楼，尚未送达${u.intendedRecipients.join('、') || '对方'}）：${u.content}`);
                    projectedUnsent.push(u);
                }
            }
        }
    }

    // 3. Rumors & beliefs (attributed strictly to holder identity key; uncorrected rumors stay active!)
    if (!isPublicOnly && !isGroup && viewers.length === 1) {
        const vKey = resolveViewerKey(viewers[0]);
        if (vKey) {
            for (const r of epistemicState.rumors) {
                if (r.holderAmbiguous || r.holderKey !== vKey) continue;
                if (r.status === 'believed_rumor') {
                    lines.push(`- 当前听闻（第${r.floor}楼·来源：${r.attribution}，尚未获知澄清）：${r.claim}`);
                    projectedRumors.push({ floor: r.floor, attribution: r.attribution, claim: r.claim, status: 'believed_rumor' });
                } else {
                    lines.push(`- 已获知澄清（第${r.correctedFloor}楼·${r.correctedBy || '澄清'}${r.correctionChannel ? `·${r.correctionChannel}` : ''}）：${r.objectiveTruth}（此前第${r.floor}楼曾听闻${r.attribution}）`);
                    projectedRumors.push({ floor: r.floor, attribution: r.attribution, status: 'corrected', correctedFloor: r.correctedFloor, correctedBy: r.correctedBy || '', truth: r.objectiveTruth });
                }
            }
        }
    }

    // 4. Directional relationships (public observable actions for all; private inner attitude ONLY for holder identity key!)
    for (const pair of epistemicState.relationPairs.values()) {
        const relView = { pairKey: pair.pairKey, people: pair.people, publicEvents: [...pair.publicEvents], visibleDirections: [] };
        for (const pe of pair.publicEvents) {
            lines.push(`- 公开互动（第${pe.floor}楼）：${pe.action}`);
        }
        if (!isPublicOnly) {
            for (const dirList of pair.directions.values()) {
                const latest = dirList[dirList.length - 1];
                if (!latest) continue;
                const allAllowed = viewers.every(v => {
                    if (latest.visibility === 'expressed_public') return true;
                    const vk = resolveViewerKey(v);
                    return Boolean(vk && !latest.privateToAmbiguous && vk === latest.privateToKey);
                });
                if (!allAllowed) continue;
                const label = latest.visibility === 'inner_private' ? '自身内心态度' : '公开表态';
                lines.push(`- ${latest.from}对${latest.to}（第${latest.floor}楼·${label}）：${latest.innerAttitude}`);
                relView.visibleDirections.push(latest);
            }
        }
        if (relView.publicEvents.length || relView.visibleDirections.length) {
            projectedRelations.push(relView);
        }
    }

    const header = isPublicOnly
        ? '【公开可见信息（受限视角）】'
        : (isGroup
            ? `【共同视角共享认知（${viewers.map(v => v.character).join(' ∩ ')}）】`
            : `【${viewers[0]?.character || '当前角色'}视角已知信息与关系认知】`);
    return {
        mode: isPublicOnly ? 'public_only' : (isGroup ? 'group_intersection' : 'character'),
        isolationMode,
        homonymAmbiguous,
        lines,
        text: lines.length ? `${header}\n${lines.join('\n')}` : '',
        topics: projectedTopics,
        unsentComms: projectedUnsent,
        rumors: projectedRumors,
        relations: projectedRelations,
        hostLeakRisks: HOST_LEAK_RISK_CHANNELS,
    };
}

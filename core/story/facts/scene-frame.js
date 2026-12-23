/**
 * Working-memory current scene frame (当前场景帧), derived locally with 0 LLM requests.
 * Extracts time, location, present characters, departed characters, and immediate state from recent
 * <bakemono> / structured summaries and the latest chat turns so silent characters in the room stay anchored
 * until the scene shifts or they leave. Pure: no DOM, no host, no persistence.
 */
import { cardMatchesName, cardMentions, clip, isSentChatMessage, isUserPersonaCard, resolvePlaceHierarchy } from './model.js';

const unknownValue = /^(?:未知|无|暂无|未说明|地点(?:\/状态)?|本[轮楼批](?:出现|在场)角色|在场角色|时间(?:\/时间跨度)?)$/;
const departureVerb = '(?:(?:先行|转身|起身|独自|已经|已|匆匆|推门|拂袖|拱手)?(?:离开|离去|走了|告别|告辞|退下|走出|前往|赶往|动身去|回房休息)|\\s+(?:has\\s+|had\\s+)?(?:left|departed|walked\\s+out|went\\s+away|stepped\\s+out|headed\\s+(?:out|to))\\b|(?:は|が)?[^，、。！？!?；;\\n]{0,8}(?:去った|出て行った|立ち去った|帰った|離れた|帰っていった))';
const DEPARTURE_OBSERVER_GAP_RE = /(?:目送|送别|看着|望着|盯着|听见|听说|以为|劝|催|拦住|挽留|得知|发现|见|看)/;
const locationArrivalCue = /(?:来到|抵达|赶到|走进|步入|踏入|回到|转往|潜入|留在|仍在|就在)([^\s，。！？；：“”"'、（）()]{2,18})/g;
const QUESTION_SENTENCE_RE = /[？?][”"'」』）)\s]*$|吗[。！？!?“”"'」』）)\s]*$|か[。！？!?“”"'」』）)\s]*$|有没有|是否|是不是|去了吗|来了吗|离开了吗|走了吗|在不在|见到.{0,12}了吗|^(?:did|does|has|have|is|are|was|were|where|when|why)\b/i;
const PAST_OR_HYPO_CLAUSE_RE = /(?:上次|以前|之前|从前|当初|当年|曾经|那次|那天|昨天|昨晚|前天|早先|回忆起?|想起|提到|说起|聊起|谈起|打听|听说|据说|传闻|如果|假如|要是|倘若|万一|打算|准备(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|今天|今日|改天|改日|稍后|待会儿|去|走|回|前往|动身|离开|搬)|决定(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|今天|今日|改天|改日|稍后|待会儿|要|去|走|回|前往|动身|搬)|约定(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|改天|改日|去|走|回|前往)|明天|明日|明早|明晚|后天|改天|改日|来日|日后|以后再|到时候|稍后再?(?:去|走|回|前往)|待会儿再?(?:去|走|回|前往)|想要(?:去|走|回|前往)|\b(?:yesterday|last\s+time|earlier|before|ago|if|supposedly|rumor|heard\s+that|tomorrow|next\s+time|plan(?:s|ned|ning)?\s+to|intend(?:s|ed)?\s+to|decide[ds]?\s+to|will\s+(?:go|head|walk|visit|leave|move))\b|昨日|昨夜|前回|以前|もし|噂では|明日|今度|また今度|行くつもり|予定)/i;
const PLAN_EXECUTION_PREFIX_RE = /(?:按照|按着|按|依照|依|照着?|如|原|依原|按原|执行|完成|落实|实施)$/;
const PROSPECTIVE_PLAN_RE = /计划(?:着|要|去|走|回|前往|动身|离开|搬|明天|明日|次日|明早|明晚|后天|今晚|今夜|今天|今日|改天|改日|稍后|待会儿)/g;
const PROSPECTIVE_INTENT_BEFORE_CONTRAST_RE = /(?:打算|准备|决定|约定|想要|预计|拟于|拟在|将要|将在|将于|即将|准备在|打算在|决定在|约定在|计划(?:着|在)?|\b(?:plan(?:s|ned|ning)?\s+to|intend(?:s|ed)?\s+to|decide[ds]?\s+to|going\s+to|will)\b|つもり|予定)\s*$/i;
function isProspectiveIntentBeforeContrast(prefix) {
    const clean = String(prefix || '').trim();
    if (!clean) return false;
    const m = PROSPECTIVE_INTENT_BEFORE_CONTRAST_RE.exec(clean);
    if (!m) return false;
    if (/^计划/.test(m[0])) {
        const beforePlan = clean.slice(0, m.index).trim();
        if (PLAN_EXECUTION_PREFIX_RE.test(beforePlan)) return false;
    }
    return true;
}
const FLASHBACK_CUE_RE = /(?:回忆起?|回想起?|想起|梦(?:见|到|里|中)|脑海里(?:浮现|闪过|回荡)|眼前浮现|记忆(?:里|中)|往事|(?:[一二三四五六七八九十百千\d]+|几|多)年前|当年|从前|当初|曾经|那时(?:候)?|当时|\b(?:recalled|remembered|flashback|dreamed|years?\s+ago|back\s+then)\b|思い出|夢の中)/i;
const FLASHBACK_EXIT_RE = /(?:思绪收回|收回思绪|回过神|回到现实|醒来|睁开眼)/;
const PLANNED_OR_WAITING_RE = /(?:打算|准备(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|今天|今日|改天|改日|稍后|待会儿|去|走|回|前往|动身|离开|搬)|决定(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|今天|今日|改天|改日|稍后|待会儿|要|去|走|回|前往|动身|搬)|约定(?:明天|明日|次日|明早|明晚|后天|今晚|今夜|今天|今日|改天|改日|去|走|回|前往)|明天|明日|明早|明晚|后天|改天|改日|来日|日后|以后再|到时候|稍后再?(?:去|走|回|前往|来|到)|待会儿再?(?:去|走|回|前往|来|到)|快到了|应该快到|很快(?:就|会)?到|马上(?:就|要)?到|还没到|尚未到达|\b(?:tomorrow|next\s+time|plan(?:s|ned|ning)?\s+to|intend(?:s|ed)?\s+to|decide[ds]?\s+to|will\s+(?:arrive|come|go|head|walk|visit|leave|move)|on\s+(?:his|her|their)\s+way)\b|明日|今度|また今度|行くつもり|予定)/i;
const REPORTED_SPEECH_CUE_RE = /(?:(?:替|代|帮|托)[^，。！？!?；;\n]{1,14}(?:带话|转告|传话|转达)|转告|转述|带话说?|传话说?|转达|据[^，。！？!?；;\n]{1,12}(?:说|称|言|透露)|按[^，。！？!?；;\n]{1,12}(?:说的|的话|的意思)|听[^，。！？!?；;\n]{1,12}说过)/;
function isPastOrHypoClause(clauseText) {
    const raw = String(clauseText || '');
    if (!raw) return false;
    if (PAST_OR_HYPO_CLAUSE_RE.test(raw) || FLASHBACK_CUE_RE.test(raw) || PLANNED_OR_WAITING_RE.test(raw)) return true;
    // Distinguish prospective planning ("计划明天走进灯塔") from actual plan execution ("按照计划走进了灯塔").
    PROSPECTIVE_PLAN_RE.lastIndex = 0;
    let m;
    while ((m = PROSPECTIVE_PLAN_RE.exec(raw))) {
        const before = raw.slice(Math.max(0, m.index - 4), m.index).trim();
        if (!PLAN_EXECUTION_PREFIX_RE.test(before)) return true;
    }
    return false;
}
const PRESENT_CONTRAST_RE = /(?:现在|如今|此刻|目前|眼下|今天|今日|今晚|仍在|还在|就在|一直坐|一直站|一直陪|一直待|一直留|一直跟|\b(?:now|today|currently|still|right\s+here)\b|今は|今こそ|今日|現在|今も)/i;
const PLACE_ARRIVAL_OR_STAY_PREFIX = '(?:来到|抵达|赶到|走进|步入|踏入|进入|回到|返回|转往|潜入|落脚|身处|位于|留在|待在|呆在|仍在|还在|就在|正身处|正留在|置身于|坐落在|推门进了|推门进入|踏进了|来到了|回到了|走进了|回了)';
const INITIAL_PLACE_STAY_PREFIX = '(?:(?:^|[我咱]|我们|咱们|独自|并肩|一起|一同)?(?:靠|坐|站|立|停|躲|住|睡|躺|蹲)?在)';
const PLACE_NEG_OR_DEPART_PREFIX = '(?:离开|离去|走出|退出|逃离|远离|没去|没到|未去|未到|不去|不到|从未去|从未到|并非在|不在)';
const ABSENCE_VERB_PART = '(?:(?:今天|今日|今晚|现在|此刻|目前|暂时|还|依然|仍然|也|并|压根|根本|一直)?(?:没来|未来|不在场|不在此处|不在|没在|未到|还没来|还没到|未出现|缺席|没来过|失踪|早走了|已走)|\\s+(?:is\\s+not\\s+here|isn\'t\\s+here|didn\'t\\s+come|never\\s+showed\\s+up|is\\s+absent|isn\'t\\s+around)\\b|(?:は|が)?(?:来ていない|来なかった|不在|いない|居ない))';
const PRONOUN_ABSENCE_SENTENCE_RE = /^(?:他|她|对方|那人|此人)(?:今天|今日|今晚|现在|此刻|还|也|并|压根|根本)?(?:没来|未来|不在场|不在|没在|未到|还没来|还没到|未出现|缺席)|^(?:he|she|they)\s+(?:didn't\s+come|isn't\s+here|is\s+not\s+here|is\s+absent)/i;
const DIRECT_PRESENCE_VERB_PART = '(?:说道|问道|笑道|答道|冷笑|轻笑|苦笑|低声|轻声|沉声|冷声|点点头|点头|摇头|皱眉|挑眉|起身|站起|站着|坐下|坐着|走进|推门|抬头|低头|开口|回应|接话|伸手|递过|递给|拿起|举起|握住|靠在|倚着|惊呼|打断|插嘴|说|道|问|笑|叹|看|望|盯|瞥|\\s+(?:said|asked|replied|smiled|nodded|sat\\s+down|stood\\s+up|walked\\s+in|is\\s+sitting|is\\s+standing)\\b|(?:は|が)?(?:言った|尋ねた|笑った|頷いた|座っている|立っている|入ってきた))';
const NON_PRESENT_REF_PREFIX = '(?:上次|以前|之前|从前|当年|曾经|昨天|昨晚|听说|据说|传闻|提到|说起|聊起|谈起|想起|惦记|想念|打听|寻找|问起|没见到|没看见|没碰到|未见到|未看见|联系|通知|去找|去见|等|盼|告别|道别|告辞|辞别|离开|撇下|丢下|抛下|甩开|留下)';
const CONTINUATION_PRESENCE_CUE_RE = /(?:回来|折返|赶来|赶到|抵达|现身|推门进来|推门而入|走进来|刚到|来了|坐在|站在|就在|陪在|跟在|在我身边|在身旁|在身边|在场|一直坐|一直站|一直陪|一直待|一直留|\b(?:returned|came\s+back|is\s+sitting|is\s+here|right\s+beside)\b|戻った|戻ってきた|隣に座って|ここにいる)/i;
const CONTINUATION_SUBJECT_PREFIX_RE = /^(?:但|但是|不过|可是|然而|却|而|她|他|对方|如今|现在|此刻|目前|眼下|今天|今日|今晚|已经|已|又|反而|倒|but\b|however\b|yet\b|today\b|now\b|でも|しかし|だが|今は|今日は)/i;

function cleanToken(value, max = 40) {
    const out = String(value ?? '').replace(/<[^>]+>/g, '').replace(/^[\s★☆【】\[\]()（）「」『』]+|[\s★☆【】\[\]()（）「」『』]+$/g, '').trim();
    if (!out || unknownValue.test(out)) return '';
    return clip(out, max);
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const ASCII_ONLY_RE = /^[\x20-\x7e]+$/;
const INLINE_VISUAL_BLOCK_RE = /<(?:i-img|img-prompt|img|outfit|sfx|bgm|ambience|script|style)\b[^>]*>[\s\S]*?<\/(?:i-img|img-prompt|img|outfit|sfx|bgm|ambience|script|style)\s*>/gi;
const PROMPT_TAG_TOKEN_RE = /^(?:\d+(?:girl|boy|solo|people|person|other|male|female)s?|[\d.]+::.*|.*::[\d.]+|[a-z0-9]+_[a-z0-9_]+|solo|multiple\s+girls?|multiple\s+boys?|1girl|1boy)$/i;
const NAME_PARTICLE_WORDS = new Set(['de', 'del', 'della', 'di', 'da', 'du', 'des', 'la', 'le', 'van', 'von', 'der', 'den', 'ter', 'al', 'bin', 'ibn', 'of', 'the', 'and', 'el']);
const NAME_TITLE_PREFIX_RE = /^(?:Dr|Mr|Mrs|Ms|Miss|Sir|Lady|Lord|Prof|St|Capt|Sgt|Lt|Gen|Rev)\.?$/i;
// Structural English pose/expression/garment/prop descriptors (replaces blanket `/ing$/` which falsely killed
// Chinese pinyin nicknames like `xiaoming`/`yuning`/`qingling`, and avoids banning standalone names `White`/`Black`).
const VISUAL_POSE_ACTION_WORDS = new Set([
    'kneeling', 'standing', 'sitting', 'smiling', 'crying', 'blushing', 'frowning', 'lying', 'leaning',
    'running', 'walking', 'holding', 'wearing', 'looking', 'staring', 'pointing', 'reaching', 'sleeping',
    'reading', 'eating', 'drinking', 'smoking', 'waving', 'hugging', 'kissing', 'floating', 'flying',
    'falling', 'glaring', 'grinning', 'pouting', 'sweating', 'trembling', 'crouching', 'squatting',
    'bowing', 'saluting', 'praying', 'dancing', 'singing', 'playing', 'working', 'fighting', 'bleeding',
    'glowing', 'shining', 'raining', 'snowing', 'panting', 'sighing', 'weeping', 'laughing', 'smirking',
]);
const VISUAL_APPAREL_PROP_NOUNS = new Set([
    'shirt', 'blouse', 'vest', 'waistcoat', 'jacket', 'coat', 'cloak', 'cape', 'robe', 'gown', 'dress',
    'skirt', 'pants', 'trousers', 'jeans', 'shorts', 'hoodie', 'sweater', 'cardigan', 'blazer', 'suit',
    'uniform', 'kimono', 'yukata', 'hanfu', 'cheongsam', 'qipao', 'armor', 'armour', 'apron', 'tunic',
    'necktie', 'tie', 'bowtie', 'ribbon', 'bow', 'scarf', 'shawl', 'collar', 'choker', 'belt', 'sash',
    'hat', 'cap', 'beret', 'hood', 'veil', 'crown', 'tiara', 'headband', 'hairpin', 'glasses', 'spectacles',
    'monocle', 'eyepatch', 'mask', 'gloves', 'mittens', 'boots', 'shoes', 'heels', 'sandals', 'socks',
    'stockings', 'tights', 'earrings', 'necklace', 'bracelet', 'ring', 'brooch', 'pendant', 'umbrella',
    'parasol', 'lantern', 'sword', 'katana', 'blade', 'dagger', 'spear', 'staff', 'wand', 'gun', 'pistol',
    'rifle', 'book', 'scroll', 'bag', 'handbag', 'backpack', 'satchel', 'fan', 'pipe', 'cigarette',
    'hair', 'eyes', 'smile', 'tears', 'blush', 'pose', 'background', 'lighting', 'shadow', 'portrait',
    'closeup', 'fullbody', 'cowboy', 'monochrome', 'indoors', 'outdoors', 'night', 'day', 'rain', 'snow',
]);

function stripAttachedParentheticals(raw) {
    let s = String(raw || '')
        .replace(INLINE_VISUAL_BLOCK_RE, ' ')
        .replace(/<[^>]+>/g, ' ')
        .trim();
    if (!s) return '';
    // If the entire string is wrapped in one balanced pair of outer brackets, unwrap it once.
    const unwrapOuter = str => {
        const pairs = [['(', ')'], ['（', '）'], ['[', ']'], ['【', '】']];
        for (const [open, close] of pairs) {
            if (!str.startsWith(open) || !str.endsWith(close)) continue;
            let depth = 0;
            let wrapsAll = true;
            for (let i = 0; i < str.length; i++) {
                if (str[i] === open) depth++;
                else if (str[i] === close) depth--;
                if (depth === 0 && i < str.length - 1) { wrapsAll = false; break; }
            }
            if (wrapsAll && depth === 0) return str.slice(1, -1).trim();
        }
        return str;
    };
    s = unwrapOuter(s);
    // Remove balanced parenthetical annotations attached to names/phrases, e.g. `Nana（white dress shirt, black vest）`.
    let out = '';
    let parenDepth = 0;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '(' || ch === '（') {
            parenDepth++;
            continue;
        }
        if (ch === ')' || ch === '）') {
            if (parenDepth > 0) parenDepth--;
            continue;
        }
        if (parenDepth === 0) out += ch;
    }
    return out.replace(/\s{2,}/g, ' ').trim();
}

function isLowercaseMultiWordPhrase(tok) {
    if (!ASCII_ONLY_RE.test(tok) || !/\s/.test(tok)) return false;
    const words = tok.split(/\s+/).filter(Boolean);
    if (words.length < 2) return false;
    return words.every(w => /^[a-z0-9][a-z0-9'-]*$/.test(w) && /[a-z]/.test(w));
}

function isLowercaseParticipleTag(tok) {
    const low = String(tok || '').trim().toLowerCase();
    return VISUAL_POSE_ACTION_WORDS.has(low);
}

function isVisualDescriptorPhrase(tok) {
    const clean = String(tok || '').trim();
    if (!clean || !ASCII_ONLY_RE.test(clean)) return false;
    const words = clean.split(/\s+/).map(w => w.toLowerCase()).filter(Boolean);
    if (!words.length) return false;
    if (words.length === 1) {
        return VISUAL_POSE_ACTION_WORDS.has(words[0]) || VISUAL_APPAREL_PROP_NOUNS.has(words[0]);
    }
    // Multi-word phrase (lowercase OR Title-Case like `White Dress Shirt`, `Black Vest`, `Red Ribbon`):
    // classify as visual descriptor ONLY when head noun / word is a garment/prop/pose descriptor.
    return VISUAL_APPAREL_PROP_NOUNS.has(words[words.length - 1])
        || VISUAL_POSE_ACTION_WORDS.has(words[0])
        || VISUAL_POSE_ACTION_WORDS.has(words[words.length - 1]);
}

function isAllLowerSingleAscii(tok) {
    return /^[a-z][a-z0-9'-]{1,23}$/.test(tok);
}

function isTitleCaseAsciiWord(w) {
    return NAME_TITLE_PREFIX_RE.test(w)
        || /^[A-Z]\.$/.test(w)
        || /^[A-Z][a-zA-Z0-9'-]*$/.test(w);
}

function isTitleCaseNamePhrase(tok) {
    if (!ASCII_ONLY_RE.test(tok)) return false;
    const words = tok.split(/\s+/).filter(Boolean);
    if (!words.length || words.length > 4) return false;
    let capCount = 0;
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (isTitleCaseAsciiWord(w)) {
            capCount++;
            continue;
        }
        if (i > 0 && i < words.length - 1 && NAME_PARTICLE_WORDS.has(w.toLowerCase())) continue;
        return false;
    }
    return capCount >= 1;
}

function splitWhitespaceChunk(chunk, knownCards = []) {
    const clean = String(chunk || '').replace(/^[【\[（(「『]+|[】\]）)」』]+$/g, '').trim();
    if (!clean || unknownValue.test(clean)) return [];
    const matchesKnownExact = val => Array.isArray(knownCards) && knownCards.some(c => cardMatchesName(c, val));
    if (matchesKnownExact(clean)) return [clean];
    if (!/\s/.test(clean)) return [clean];
    if (isLowercaseMultiWordPhrase(clean)) return [];

    // Pure ASCII multi-word segment: preserve full English names (`Mary Jane Watson`, `Elena Vance`, `Dr. Watson`)
    // unless every individual word matches a distinct existing person card.
    if (ASCII_ONLY_RE.test(clean)) {
        const words = clean.split(/\s+/).filter(Boolean);
        if (words.length >= 2 && words.length <= 4 && isTitleCaseNamePhrase(clean)) {
            if (Array.isArray(knownCards) && knownCards.length && words.every(w => matchesKnownExact(w))) {
                return words;
            }
            return [clean];
        }
        return [];
    }

    // Segment contains CJK (legacy space-separated format like `夏尔 塞巴斯蒂安 林晚` or mixed `夏尔 Mary Jane Watson`):
    // emit each CJK token individually while keeping adjacent ASCII Title-Case runs intact as one full name.
    const words = clean.split(/\s+/).filter(Boolean);
    const out = [];
    let asciiBuf = [];
    const flushAscii = () => {
        if (!asciiBuf.length) return;
        const joined = asciiBuf.join(' ');
        asciiBuf = [];
        if (matchesKnownExact(joined)) { out.push(joined); return; }
        if (isLowercaseMultiWordPhrase(joined)) return;
        if (joined.includes(' ')) {
            if (isTitleCaseNamePhrase(joined)) out.push(joined);
        } else if (!PROMPT_TAG_TOKEN_RE.test(joined) && !isLowercaseParticipleTag(joined)) {
            out.push(joined);
        }
    };
    for (const w of words) {
        if (CJK_CHAR_RE.test(w)) {
            flushAscii();
            out.push(w);
        } else {
            asciiBuf.push(w);
        }
    }
    flushAscii();
    return out;
}

function splitNames(raw, { knownCards = [] } = {}) {
    const pre = stripAttachedParentheticals(
        String(raw || '').replace(/^(?:本[轮楼批](?:出现|在场)角色|在场(?:人物|角色)?|出场(?:人物|角色)?|人物|角色)\s*[：:]\s*/, ''),
    );
    if (!pre || unknownValue.test(pre)) return [];
    const matchesKnownExact = val => Array.isArray(knownCards) && knownCards.some(c => cardMatchesName(c, val));

    // Stage A: split by strong non-ASCII-comma enumerators first so inline English tag runs attached to one
    // entry (`Nana, white dress shirt, black vest, necktie, kneeling`) stay isolated from following entries (`、Mary`).
    const strongChunks = pre.split(/[、，/／;；&｜|]+/).map(s => s.trim()).filter(Boolean);
    const out = [];
    const pushName = val => {
        const clean = String(val || '').replace(/^[【\[（(「『]+|[】\]）)」』]+$/g, '').trim();
        if (!clean || clean.length > 36 || unknownValue.test(clean)) return;
        if (!out.includes(clean)) out.push(clean);
    };

    for (const chunk of strongChunks) {
        const subItems = chunk.split(/\s*,\s*/).map(s => s.trim()).filter(Boolean);
        if (subItems.length <= 1) {
            for (const tok of splitWhitespaceChunk(chunk, knownCards)) {
                if (matchesKnownExact(tok)) { pushName(tok); continue; }
                if (PROMPT_TAG_TOKEN_RE.test(tok) || isLowercaseMultiWordPhrase(tok) || isLowercaseParticipleTag(tok)) continue;
                pushName(tok);
            }
            continue;
        }

        // Stage B: detect structural inline visual/appearance/pose tag clusters inside an ASCII comma list
        // WITHOUT banning English names (`White`, `Black`, `Mary Jane Watson`) or lowercase nicknames (`kuro`, `hitomi`, `mary`).
        const hasTagClusterSignal = subItems.some((t, idx) =>
            !matchesKnownExact(t) && (
                PROMPT_TAG_TOKEN_RE.test(t)
                || isLowercaseMultiWordPhrase(t)
                || isLowercaseParticipleTag(t)
                || (idx > 0 && isVisualDescriptorPhrase(t))
            ),
        );

        let tagRunStarted = false;
        for (let i = 0; i < subItems.length; i++) {
            const sub = subItems[i];
            if (matchesKnownExact(sub)) {
                pushName(sub);
                continue;
            }
            const isExplicitTag = PROMPT_TAG_TOKEN_RE.test(sub)
                || isLowercaseMultiWordPhrase(sub)
                || isLowercaseParticipleTag(sub)
                || (i > 0 && isVisualDescriptorPhrase(sub));
            if (isExplicitTag) {
                tagRunStarted = true;
                continue;
            }
            if (hasTagClusterSignal && tagRunStarted && isAllLowerSingleAscii(sub)) {
                continue;
            }
            for (const tok of splitWhitespaceChunk(sub, knownCards)) {
                if (matchesKnownExact(tok)) { pushName(tok); continue; }
                if (PROMPT_TAG_TOKEN_RE.test(tok)
                    || isLowercaseMultiWordPhrase(tok)
                    || isLowercaseParticipleTag(tok)
                    || (i > 0 && isVisualDescriptorPhrase(tok))) {
                    tagRunStarted = true;
                    continue;
                }
                pushName(tok);
            }
        }
    }

    return out;
}

// Parses one structured summary block (<bakemono> header or Markdown bullet metadata) into { time, location, state, people }.
export function parseSummarySceneMeta(raw, { knownCards = [] } = {}) {
    // P1-1: Strip paired visual/audio tag blocks (`<i-img>...</i-img>`, `<outfit>...</outfit>`)
    // BEFORE generic tag-shell stripping so inner prompt words never fuse onto adjacent character names!
    const source = String(raw || '').replace(/\r\n/g, '\n').replace(INLINE_VISUAL_BLOCK_RE, ' ');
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
                for (const p of splitNames(right, { knownCards })) if (!people.includes(p)) people.push(p);
                continue;
            }
            if (/^(?:地点|场景)\s*[：:]/.test(seg)) {
                const val = cleanToken(seg.replace(/^(?:地点|场景)\s*[：:]\s*/, ''), 32);
                if (val) location = val;
            }
        }
    }

    // 2. Plain / generic & custom-preset summary metadata lines (including single-line pipe/semicolon headers like
    //    `[时间：次日清晨 | 地点：北港灯塔 | 在场：沈砚、林晚]` or `【地点：旧港口｜人物：沈砚、苏明】`).
    const parseMetaToken = rawToken => {
        const line = String(rawToken || '')
            .replace(INLINE_VISUAL_BLOCK_RE, ' ')
            .replace(/<[^>]+>/g, '')
            .replace(/^[【\[（(\s★☆*•➤\-]+|[】\]）)\s★☆]+$/g, '')
            .replace(/^(?:\d+[.、])\s*/, '')
            .trim();
        if (!line) return;
        let m;
        if (!time && (m = line.match(/^(?:当前)?(?:时间|日期)(?:\/时间跨度)?\s*[：:]\s*(.+)$/))) {
            time = cleanToken(m[1], 40);
        } else if (!location && (m = line.match(/^(?:当前)?(?:地点|位置|场景)(?:\/状态)?\s*[：:]\s*(.+)$/))) {
            const locParts = String(m[1] || '').split(/[\/／]/).map(s => s.trim()).filter(Boolean);
            const locVal = cleanToken(locParts[0] || '', 32);
            if (locVal) location = locVal;
            if (!immediateState && locParts.length > 1) {
                const stVal = cleanToken(locParts.slice(1).join('·'), 40);
                if (stVal) immediateState = stVal;
            }
        } else if ((m = line.match(/^(?:在场(?:人物|角色)?|出场(?:人物|角色)?|本[轮楼批](?:出现|在场)角色|人物|角色)\s*[：:]\s*(.+)$/))) {
            for (const p of splitNames(m[1], { knownCards })) if (!people.includes(p)) people.push(p);
        } else if (!immediateState && (m = line.match(/^(?:即时状态|当前态势|当前状态|状态|气氛)\s*[：:]\s*(.+)$/))) {
            immediateState = cleanToken(m[1], 40);
        }
    };
    const inlineMetaKeyRe = /(?:当前)?(?:时间|日期|地点|位置|场景|在场(?:人物|角色)?|出场(?:人物|角色)?|本[轮楼批](?:出现|在场)角色|人物|角色|即时状态|当前态势|当前状态|气氛)\s*[：:]/g;
    for (const rawLine of source.split('\n')) {
        const cleanedLine = rawLine.replace(INLINE_VISUAL_BLOCK_RE, ' ').replace(/<[^>]+>/g, '').replace(/^(?:[-*•➤]|\d+[.、])\s*/, '').trim();
        if (!cleanedLine) continue;
        const unwrapped = cleanedLine.replace(/^[【\[（(]\s*/, '').replace(/\s*[】\]）)]$/, '');
        const keyMatches = unwrapped.match(inlineMetaKeyRe);
        if (keyMatches && keyMatches.length >= 2 && /[|｜；;★]/.test(unwrapped)) {
            for (const part of unwrapped.split(/[|｜；;★]+/)) {
                parseMetaToken(part);
            }
        } else {
            parseMetaToken(cleanedLine);
        }
    }

    if (!time && !location && !people.length && !immediateState) return null;
    return { time, location, immediateState, people };
}

const STORY_TIME_PLACEHOLDER_RE = /^(?:未知|无|暂无|未说明|不详|待定|none|unknown|n\/a|[-—~·.…]+|\d+)$/i;
const HIDDEN_STORY_TIME_TAG_RE = /<(thinking|think(?:_nya~?)?|reasoning|cot|scratchpad|thought|report_nya~?|updatevariable|update|variable|variables|phone|iphonie|i-img|i-tts|sfx|bgm|ambience|outfit|script|style)(?=[\s>/]|$)[^>]*>[\s\S]*?<\/\1\s*>/gi;
const STORY_TIME_SEP = '(?:\\s*[·•|｜/／—–-]\\s*|\\s+)';
const STORY_DATE_CORE = '(?:(?:\\d{2,4}\\s*(?:年|[·•|｜/／.-])\\s*)?\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|第[一二三四五六七八九十百千\\d]+[天日周月年])';
const STORY_WEEKDAY = '(?:星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天])';
const STORY_PERIOD = '(?:凌晨|清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|晚间|晚上|夜晚|深夜|午夜|子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时|[晚夜晨午](?=$|[\\s·•|｜/／,，。！？!?】\\]）)]|\\d))';
const STORY_CLOCK = '(?:(?:[01]?\\d|2[0-3])[:：][0-5]\\d(?:[:：][0-5]\\d)?|\\d{1,2}点(?:\\d{1,2}分?|半|整)?)';
const STORY_DATE_STAMP_RE = new RegExp(
    `${STORY_DATE_CORE}(?:${STORY_TIME_SEP}${STORY_WEEKDAY})?(?:${STORY_TIME_SEP}${STORY_PERIOD})?(?:${STORY_TIME_SEP}${STORY_CLOCK})?`
);
const STORY_DATE_HAS_TIME_OR_WEEK_RE = new RegExp(`(?:${STORY_WEEKDAY}|${STORY_PERIOD}|${STORY_CLOCK})`);
const NON_CURRENT_TIME_CTX_RE = /(?:日程|待办|计划|安排|备忘|提醒|预约|约会|截止|倒计时|考试|活动|下次|上次|发帖|发布|评论|回复|账单|订单|开播|上映|生日|出生|建档|todo|schedule|reminder|event|appointment|deadline|due|created|posted|sent_at|birthday)/i;
const NON_CURRENT_SECTION_HEADING_RE = /^(?:[【\[#*\-•\s]*)(?:日程|待办|备忘|提醒|预约|计划|活动|即将到来|行程|倒计时|课表|考试|todo|schedule|reminders?|events?|calendar)/i;
const CURRENT_STATUS_SECTION_HEADING_RE = /^(?:[【\[#*\-•\s]*)(?:状态栏|当前状态|场景|环境|时间|剧情|chapter|第[一二三四五六七八九十百千\d]+[章回节幕])/i;

function clipStoryTimeSnippet(raw = '') {
    const clean = String(raw || '').replace(/<[^>]+>/g, ' ').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > 44 ? `${clean.slice(0, 43).trim()}…` : clean;
}

function cleanStoryTimeValue(raw = '') {
    const val = String(raw || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[\r\n]+/g, ' ')
        .replace(/(\d{1,2})：(\d{2})/g, '$1:$2')
        .replace(/^[\s【\[（(「『★☆*•·|｜\-—📅📆🗓️🕒⏰🕐🕰️]+|[\s】\]）)」』★☆•·|｜\-—]+$/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!val || val.length < 2 || STORY_TIME_PLACEHOLDER_RE.test(val) || unknownValue.test(val)) return '';
    if (/^第?\s*\d+\s*楼$/.test(val)) return '';
    return val.length > 40 ? val.slice(0, 40).trim() : val;
}

function stripHiddenStoryTimeBlocks(raw) {
    return String(raw || '')
        .replace(/\r\n/g, '\n')
        .replace(/<!--[\s\S]*?-->/g, '\n')
        .replace(HIDDEN_STORY_TIME_TAG_RE, '\n');
}

export function extractStoryTimeDetail(raw) {
    const source = stripHiddenStoryTimeBlocks(raw);
    if (!source.trim()) return { time: '', snippet: '' };
    const hasSlateHeader = /【[^】\n]*『[^』\n]*』([^】\n]+)】/.test(source);
    const metaTime = hasSlateHeader ? cleanStoryTimeValue(parseSummarySceneMeta(source)?.time || '') : '';
    const hasExplicitDate = val => /(?:(?:\d{2,4}\s*(?:年|[·•|｜/／.-])\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|第[一二三四五六七八九十百千\d]+[天日周月年])/.test(val);
    if (metaTime && hasExplicitDate(metaTime)) {
        return { time: metaTime, snippet: clipStoryTimeSnippet(metaTime) };
    }

    const isNonCurrentAround = (text, idx) => {
        const ctx = text.slice(Math.max(0, idx - 90), idx);
        const tail = ctx.split('\n').slice(-2).join(' ');
        return NON_CURRENT_TIME_CTX_RE.test(tail);
    };

    const plain = source
        .replace(/<time\b[^>]*>\s*([^<\n]{1,56})\s*<\/time\s*>/gi, '\n时间：$1\n')
        .replace(/[【\[]((?:当前|剧情|故事|此刻|场景)?(?:日期|时间|时刻|时辰|纪年|年代|date|time))[】\]]\s*[：:]?/gi, '\n$1：')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|tr|h[1-6]|summary|details)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');

    // Tier 1: explicit <time> or explicitly labeled 当前/剧情/故事/此刻/场景时间.
    const explicitDirectPatterns = [
        /<time\b[^>]*>\s*([^<\n]{2,56})\s*<\/time\s*>/gi,
        /<(?:td|th)\b[^>]*>\s*(?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*<\/(?:td|th)\s*>\s*<(?:td|th)\b[^>]*>\s*([^<\n]{2,56})\s*<\/(?:td|th)\s*>/gi,
        /["'“”](?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)["'“”]\s*[:：]\s*["'“”]([^"'”\n]{2,56})["'“”]/gi,
        /\|\s*(?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*\|\s*([^|\n]{2,56})\s*\|/gi,
    ];
    for (const re of explicitDirectPatterns) {
        for (const dm of source.matchAll(re)) {
            if (isNonCurrentAround(source, dm.index || 0)) continue;
            const v = cleanStoryTimeValue(dm[1]);
            if (v) return { time: v, snippet: clipStoryTimeSnippet(dm[0]) };
        }
    }

    // Tier 2: short top-of-message status/chapter header stamp (e.g. "2025 · 12月26日 · 周五 15:02 ·").
    let topHeaderHit = null;
    {
        const lines = plain.split('\n');
        let seenNonEmpty = 0;
        let seenChars = 0;
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            seenNonEmpty++;
            seenChars += line.length;
            if (seenNonEmpty > 8 || seenChars > 500) break;
            if (seenNonEmpty > 2 && line.length > 120) break;
            if (line.length > 68 || NON_CURRENT_TIME_CTX_RE.test(line)) continue;
            if (/^[“"「『]/.test(line)) continue;
            const m = line.match(STORY_DATE_STAMP_RE);
            if (!m) continue;
            const v = cleanStoryTimeValue(m[0]);
            if (!v) continue;
            const isRich = STORY_DATE_HAS_TIME_OR_WEEK_RE.test(v);
            const isHeaderLike = v.length >= line.replace(/[\s·•|｜\-—]+/g, '').length * 0.45;
            if (isRich || isHeaderLike) {
                topHeaderHit = { time: v, snippet: clipStoryTimeSnippet(line) };
                break;
            }
        }
    }

    // Structured generic key-value wrappers (<td/th>, JSON, Markdown table) outside non-current context.
    const genericDirectPatterns = [
        /<(?:td|th)\b[^>]*>\s*(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*<\/(?:td|th)\s*>\s*<(?:td|th)\b[^>]*>\s*([^<\n]{2,56})\s*<\/(?:td|th)\s*>/gi,
        /["'“”](?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)["'“”]\s*[:：]\s*["'“”]([^"'”\n]{2,56})["'“”]/gi,
        /\|\s*(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*\|\s*([^|\n]{2,56})\s*\|/gi,
    ];
    let genericDirectHit = null;
    for (const re of genericDirectPatterns) {
        for (const dm of source.matchAll(re)) {
            const idx = dm.index || 0;
            if (isNonCurrentAround(source, idx)) continue;
            const v = cleanStoryTimeValue(dm[1]);
            if (!v) continue;
            if (!genericDirectHit || idx < genericDirectHit.index) {
                genericDirectHit = { time: v, snippet: clipStoryTimeSnippet(dm[0]), index: idx };
            }
        }
    }
    if (genericDirectHit && (!topHeaderHit || genericDirectHit.index <= 450)) {
        return { time: genericDirectHit.time, snippet: genericDirectHit.snippet };
    }

    // Plain key-value lines (explicit 当前/剧情/故事 labels win immediately; generic labels skip non-current sections).
    let dateVal = '', dateSnippet = '', datePos = Infinity;
    let timeVal = metaTime, timeSnippet = metaTime ? clipStoryTimeSnippet(metaTime) : '', timePos = metaTime ? 0 : Infinity;
    let inNonCurrentSection = false;
    let offset = 0;
    for (const rawLine of plain.split('\n')) {
        const lineTrim = rawLine.trim();
        const linePos = offset;
        offset += rawLine.length + 1;
        if (!lineTrim) {
            inNonCurrentSection = false;
            continue;
        }
        if (NON_CURRENT_SECTION_HEADING_RE.test(lineTrim) && !CURRENT_STATUS_SECTION_HEADING_RE.test(lineTrim)) {
            inNonCurrentSection = true;
            continue;
        }
        if (CURRENT_STATUS_SECTION_HEADING_RE.test(lineTrim)) {
            inNonCurrentSection = false;
        }
        const lineNonCurrent = inNonCurrentSection || NON_CURRENT_TIME_CTX_RE.test(lineTrim);
        const segments = rawLine.split(/[|｜★•·]/).map(s => s.trim()).filter(Boolean);
        for (const seg of segments) {
            const line = seg.replace(/^[\s\-*•➤📅📆🗓️🕒⏰🕐🕰️【\[（(]+/u, '').trim();
            if (!line || line.length > 100) continue;
            let m;
            if ((m = line.match(/^(?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date\s*(?:&|and|\/)\s*time|datetime|date|time)\s*[：:]\s*(.+)$/i))) {
                const v = cleanStoryTimeValue(m[1]);
                if (v) return { time: v, snippet: clipStoryTimeSnippet(lineTrim) };
            }
            if (lineNonCurrent) continue;
            // Standalone status clocks only. A time mentioned in dialogue can be a future appointment.
            if (!timeVal && (m = line.match(/^((?:[01]?\d|2[0-3])[:：][0-5]\d(?:[:：][0-5]\d)?)(?:[】\]]|$)/))) {
                timeVal = m[1].replace(/：/g, ':');
                timeSnippet = clipStoryTimeSnippet(lineTrim);
                timePos = linePos;
            }
            if ((m = line.match(/^(?:日期[与和\/／]时间|时间[与和\/／]日期|date\s*(?:&|and|\/)\s*time|datetime)\s*[：:]\s*(.+)$/i))) {
                const v = cleanStoryTimeValue(m[1]);
                if (v) {
                    if (topHeaderHit && linePos > 450) return topHeaderHit;
                    return { time: v, snippet: clipStoryTimeSnippet(lineTrim) };
                }
            }
            if (!dateVal && (m = line.match(/^(?:日期|纪年|年代|date)\s*[：:]\s*(.+)$/i))) {
                dateVal = cleanStoryTimeValue(m[1]);
                if (dateVal) { dateSnippet = clipStoryTimeSnippet(lineTrim); datePos = linePos; }
            } else if (!timeVal && (m = line.match(/^(?:时间|时刻|时辰|time)(?:\/时间跨度)?\s*[：:]\s*(.+)$/i))) {
                timeVal = cleanStoryTimeValue(m[1]);
                if (timeVal) { timeSnippet = clipStoryTimeSnippet(lineTrim); timePos = linePos; }
            }
        }
    }
    const plainPos = Math.min(datePos, timePos);
    if (topHeaderHit && plainPos > 450) {
        return topHeaderHit;
    }
    if (dateVal && timeVal) {
        if (timeVal.includes(dateVal)) return { time: timeVal, snippet: timeSnippet || dateSnippet };
        if (dateVal.includes(timeVal)) return { time: dateVal, snippet: dateSnippet || timeSnippet };
        return { time: cleanStoryTimeValue(`${dateVal} ${timeVal}`), snippet: clipStoryTimeSnippet(`${dateVal} ${timeVal}`) };
    }
    if (timeVal) return { time: timeVal, snippet: timeSnippet || clipStoryTimeSnippet(timeVal) };
    if (dateVal) return { time: dateVal, snippet: dateSnippet || clipStoryTimeSnippet(dateVal) };
    if (topHeaderHit) return topHeaderHit;
    if (genericDirectHit) return { time: genericDirectHit.time, snippet: genericDirectHit.snippet };

    // Fallback: explicit date/time stamp in a short header/status line (avoid long narrative prose paragraphs).
    inNonCurrentSection = false;
    for (const rawLine of plain.split('\n')) {
        const line = rawLine.trim();
        if (!line) { inNonCurrentSection = false; continue; }
        if (NON_CURRENT_SECTION_HEADING_RE.test(line)) { inNonCurrentSection = true; continue; }
        if (inNonCurrentSection || line.length > 68 || NON_CURRENT_TIME_CTX_RE.test(line)) continue;
        const m = line.match(STORY_DATE_STAMP_RE);
        if (m) {
            const v = cleanStoryTimeValue(m[0]);
            if (v) return { time: v, snippet: clipStoryTimeSnippet(line) };
        }
    }
    return { time: '', snippet: '' };
}

export function extractStoryTimeFromText(raw) {
    return extractStoryTimeDetail(raw).time;
}

const storyTimeObjectCache = new WeakMap();
function cachedStoryTimeDetailForObject(obj, text) {
    if (!obj || typeof obj !== 'object') return extractStoryTimeDetail(text);
    const prev = storyTimeObjectCache.get(obj);
    if (prev && prev.text === text) return prev.detail;
    const detail = extractStoryTimeDetail(text);
    storyTimeObjectCache.set(obj, { text, detail });
    return detail;
}

export function resolveFloorStoryTimeDetail(state, floor, chat = [], { isSummaryValid = null } = {}) {
    if (!Number.isInteger(floor) || floor < 0) return { time: '', snippet: '' };
    const hasChat = Array.isArray(chat) && chat.length > 0;
    if (hasChat && floor >= chat.length) return { time: '', snippet: '' };
    const msg = Array.isArray(chat) ? chat[floor] : null;
    if (msg?.mes) {
        const fromMsg = cachedStoryTimeDetailForObject(msg, msg.mes);
        if (fromMsg.time) return fromMsg;
    }
    const coversFloor = item => {
        if (!item) return false;
        if (hasChat) {
            if (Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.some(id => Number.isInteger(Number(id)) && Number(id) >= chat.length)) return false;
            const endNum = Number(item.sourceEnd);
            if (Number.isInteger(endNum) && endNum < Number.MAX_SAFE_INTEGER && endNum >= chat.length) return false;
            const msgId = Number(item.messageId);
            if (Number.isInteger(msgId) && msgId < Number.MAX_SAFE_INTEGER && msgId >= chat.length) return false;
        }
        if (typeof isSummaryValid === 'function' && !isSummaryValid(item)) return false;
        if (Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.map(Number).includes(floor)) return true;
        if (Number.isInteger(Number(item.messageId)) && Number(item.messageId) === floor) return true;
        const s = Number(item.sourceStart), e = Number(item.sourceEnd);
        return Number.isInteger(s) && Number.isInteger(e) && s <= floor && floor <= e && e < Number.MAX_SAFE_INTEGER;
    };
    const singlePools = [
        ...(Array.isArray(state?.storySummaries) ? state.storySummaries : []),
        ...(Array.isArray(state?.blocks) ? state.blocks : []),
    ];
    for (const item of singlePools) {
        if (!coversFloor(item)) continue;
        const d = cachedStoryTimeDetailForObject(item, item.content || item.text || '');
        if (d.time) return d;
    }
    const stages = Array.isArray(state?.stageSummaries) ? state.stageSummaries : [];
    for (const stage of stages) {
        if (!coversFloor(stage)) continue;
        const d = cachedStoryTimeDetailForObject(stage, stage.content || stage.text || '');
        if (d.time) return d;
    }
    return { time: '', snippet: '' };
}

export function resolveFloorStoryTime(state, floor, chat = [], opts = {}) {
    return resolveFloorStoryTimeDetail(state, floor, chat, opts).time;
}

/**
 * Resolves the effective story clock from recent live floors + optional per-chat manual override.
 * Manual override auto-expires when a newer floor (or an edited floor) provides a new detected story time,
 * unless `manual.locked === true` (which stays pinned until the user resets it or the chat is emptied).
 */
export function resolveStoryClock(chat = [], { floorTime = null, floorDetail = null, manual = null, onClearManual = null } = {}) {
    const list = Array.isArray(chat) ? chat : [];
    let detectedTime = '';
    let detectedFloor = -1;
    let detectedSnippet = '';
    for (let i = list.length - 1, checked = 0; i >= 0 && checked < 4; i--) {
        const m = list[i];
        if (!m || m.is_system) continue;
        checked++;
        let detail;
        if (typeof floorDetail === 'function') {
            const rawDetail = floorDetail(i);
            detail = typeof rawDetail === 'string'
                ? { time: rawDetail.trim(), snippet: '' }
                : { time: String(rawDetail?.time || '').trim(), snippet: String(rawDetail?.snippet || '').trim() };
        } else if (typeof floorTime === 'function') {
            detail = { time: String(floorTime(i) || '').trim(), snippet: '' };
        } else {
            detail = m.mes ? extractStoryTimeDetail(m.mes) : { time: '', snippet: '' };
        }
        if (detail.time) {
            detectedTime = detail.time;
            detectedFloor = i;
            detectedSnippet = detail.snippet;
            break;
        }
    }
    const manualText = String(manual?.text || '').trim().slice(0, 48);
    if (manualText) {
        const locked = manual?.locked === true;
        const setAt = Number.isInteger(manual?.setAtFloor) ? manual.setAtFloor : -1;
        const base = String(manual?.baselineTime || '').trim();
        const truncated = list.length === 0 || (setAt >= 0 && setAt >= list.length);
        const newerDetected = !locked && Boolean(detectedTime) && (
            detectedFloor > setAt
            || (detectedFloor >= 0 && detectedTime !== base)
            || truncated
        );
        if (newerDetected || list.length === 0) {
            onClearManual?.();
            return { time: detectedTime, floor: detectedFloor, manual: false, locked: false, snippet: detectedSnippet, detectedTime, detectedFloor, detectedSnippet };
        }
        return { time: manualText, floor: setAt, manual: true, locked, snippet: '', detectedTime, detectedFloor, detectedSnippet };
    }
    return { time: detectedTime, floor: detectedFloor, manual: false, locked: false, snippet: detectedSnippet, detectedTime, detectedFloor, detectedSnippet };
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripSummaryTags(raw) {
    return String(raw || '')
        .replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, ' ')
        .replace(/<summaryDraft\b[^>]*>[\s\S]*?<\/summaryDraft\s*>/gi, ' ')
        .replace(/<(?:thinking|think|reasoning|i-img|img-prompt|outfit|sfx|bgm|ambience|script|style)\b[^>]*>[\s\S]*?<\/(?:thinking|think|reasoning|i-img|img-prompt|outfit|sfx|bgm|ambience|script|style)\s*>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

const QUOTE_PAIRS = { '“': '”', '「': '」', '『': '』', '"': '"' };

function segmentQuotedRuns(text) {
    const src = String(text || '');
    const runs = [];
    let buf = '';
    let i = 0;
    while (i < src.length) {
        const ch = src[i];
        const closer = QUOTE_PAIRS[ch];
        if (closer) {
            const nlIdx = src.indexOf('\n', i + 1);
            const limit = nlIdx >= 0 ? nlIdx : src.length;
            const closeIdx = src.indexOf(closer, i + 1);
            if (closeIdx > i && closeIdx < limit) {
                if (buf) { runs.push({ text: buf, inQuote: false }); buf = ''; }
                runs.push({ text: src.slice(i, closeIdx + 1), inQuote: true });
                i = closeIdx + 1;
                continue;
            }
        }
        buf += ch;
        i++;
    }
    if (buf) runs.push({ text: buf, inQuote: false });
    return runs;
}

function splitProseSentences(prose) {
    const src = String(prose || '');
    if (!src.trim()) return [];
    const out = [];
    let start = 0;
    let i = 0;
    while (i < src.length) {
        const ch = src[i];
        const closer = QUOTE_PAIRS[ch];
        if (closer) {
            const nlIdx = src.indexOf('\n', i + 1);
            const limit = nlIdx >= 0 ? nlIdx : src.length;
            const closeIdx = src.indexOf(closer, i + 1);
            if (closeIdx > i && closeIdx < limit) {
                i = closeIdx + 1;
                continue;
            }
        }
        const isEndPunct = ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?' || ch === '；' || ch === ';' || ch === '\n'
            || (ch === '.' && (i + 1 >= src.length || /\s/.test(src[i + 1])));
        if (isEndPunct) {
            const piece = src.slice(start, i + 1).trim();
            if (piece) out.push(piece);
            start = i + 1;
        }
        i++;
    }
    const tail = src.slice(start).trim();
    if (tail) out.push(tail);
    return out;
}

const PARALLEL_CUT_CUE_RE = /(?:与此同时|同一时间|同一时刻|就在此时|就在这时|另一边|另一头|另一处|彼时|此时在|而在(?![我咱])|\b(?:meanwhile|elsewhere|at\s+the\s+same\s+time)\b|一方|その頃)/i;
const DISTANT_LOC_MARKER_RE = /(?:远在|远赴|远隔|身在远方|远方(?:的)?|万里之外|千里之外|异地|他乡|遥远的)([^\s，,。！？!?；;：“”"'、（）()]{0,16})/;
const ATTR_OTHER_PLACE_RE = /(?:远在|身在|身处|位于|留在|待在|呆在|仍在|还在|坐镇|留守|驻守)([^\s，,。！？!?；;：“”"'、（）()]{2,14}?)的/;
const PARALLEL_PLACE_PREP_RE = /(?:远在|身在|身处|位于|留在|待在|呆在|仍在|还在|就在|(?:\b|^|[^正])在)([^\s，,。！？!?；;：“”"'、（）()]{2,14})/;
const MICRO_SPOT_RE = /^(?:这|那|一|另)?(?:个|边|头|侧|处)?(?:角落|角落里|窗边|窗旁|窗前|门口|门边|门旁|门外|门内|门后|门前|桌边|桌旁|桌前|灯下|影里|阴影里|阴影中|一旁|一侧|旁边|身旁|身边|楼上|楼下|二楼|三楼|厅里|厅堂|大厅|大堂|屋内|房内|室内|屋外|院里|院中|内室|里间|外间|走廊|走廊里|楼道|楼梯|楼梯口|台阶|栏杆|栏边|壁炉旁|炉边|床边|榻边|案前|书案旁|柜台后|柜台前|阁楼|露台|阳台|这里|此处|这边|原地|当中|其中|手中|手里|心里|心中|眼前|身后|面前|背后|不远处|远处)$/;
const FIRST_PERSON_SUBJECT_RE = /^(?:此时|此刻|这时|随后|接着|然后|后来|不久|终于|但|但是|不过|可是|然而|却|而)?(?:我|我们|咱们|咱)/;
const ARRIVE_AT_CURRENT_CUE_RE = /(?:来到|抵达|赶到|走进|步入|踏入|推门|进入|回到|返回|折返|现身|出现|赶来|回来)/;

function cleanOffscreenPlaceFragment(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const deIdx = s.indexOf('的');
    const head = deIdx > 0 ? s.slice(0, deIdx) : s;
    const stripped = head
        .replace(/^(?:这|那|一)(?:间|座|家|处|栋)(?=.{2,})/, '')
        .replace(/(?:里|内|中|边|旁)$/, '')
        .trim();
    return stripped.length >= 2 ? stripped : head.trim();
}

function isAsciiWordCode(code) {
    return (code >= 48 && code <= 57) || (code >= 97 && code <= 122) || code === 95;
}

function lowerTextContainsToken(lowerText, entry) {
    const needle = entry.str;
    if (!entry.asciiStart && !entry.asciiEnd) return lowerText.includes(needle);
    let from = 0;
    const len = needle.length;
    while (from <= lowerText.length - len) {
        const idx = lowerText.indexOf(needle, from);
        if (idx < 0) return false;
        const okStart = !entry.asciiStart || idx === 0 || !isAsciiWordCode(lowerText.charCodeAt(idx - 1));
        const okEnd = !entry.asciiEnd || idx + len >= lowerText.length || !isAsciiWordCode(lowerText.charCodeAt(idx + len));
        if (okStart && okEnd) return true;
        from = idx + 1;
    }
    return false;
}

const cardLowerCache = new WeakMap();
function cardLowerNames(card) {
    if (!card || typeof card !== 'object') return [];
    const name = String(card.name || '').trim();
    const aliases = Array.isArray(card.aliases) ? card.aliases : [];
    const sig = aliases.length ? `${name}\0${aliases.join('\0')}` : name;
    const hit = cardLowerCache.get(card);
    if (hit && hit.sig === sig) return hit.names;
    const seen = new Set();
    const names = [];
    const pushName = raw => {
        const clean = String(raw || '').trim();
        if (clean.length < 2) return;
        const lower = clean.toLowerCase();
        if (seen.has(lower)) return;
        seen.add(lower);
        names.push({
            str: lower,
            asciiStart: isAsciiWordCode(lower.charCodeAt(0)),
            asciiEnd: isAsciiWordCode(lower.charCodeAt(lower.length - 1)),
        });
    };
    pushName(name);
    for (let i = 0; i < aliases.length; i++) pushName(aliases[i]);
    cardLowerCache.set(card, { sig, names });
    return names;
}

function cardMatchesLowerText(card, lowerText, superNames = null) {
    if (!lowerText) return false;
    let target = lowerText;
    if (superNames && superNames.length) {
        for (let s = 0; s < superNames.length; s++) {
            const sup = superNames[s];
            if (target.includes(sup)) target = target.replaceAll(sup, ' ');
        }
    }
    const names = cardLowerNames(card);
    for (let i = 0; i < names.length; i++) {
        if (lowerTextContainsToken(target, names[i])) return true;
    }
    return false;
}

function buildSuperNameMap(candidateCards = []) {
    const map = new Map();
    if (!Array.isArray(candidateCards) || candidateCards.length < 2) return map;
    const entries = candidateCards.map(card => ({
        card,
        names: cardLowerNames(card).map(n => n.str),
    }));
    for (let i = 0; i < entries.length; i++) {
        const own = entries[i];
        const supers = [];
        for (let j = 0; j < entries.length; j++) {
            if (i === j) continue;
            const other = entries[j];
            for (const otherName of other.names) {
                if (own.names.some(ownName => otherName.length > ownName.length && otherName.includes(ownName))) {
                    if (!supers.includes(otherName)) supers.push(otherName);
                }
            }
        }
        if (supers.length) {
            supers.sort((a, b) => b.length - a.length);
            map.set(own.card, supers);
        }
    }
    return map;
}

function maskSuperNamesInText(text, superNames) {
    if (!text || !superNames || !superNames.length) return text;
    let out = text;
    for (let i = 0; i < superNames.length; i++) {
        const sup = superNames[i];
        const re = new RegExp(escapeRegExp(sup), 'gi');
        out = out.replace(re, ' ');
    }
    return out;
}

function cardNameAlternation(card) {
    const names = [card.name, ...(card.aliases || [])]
        .map(s => String(s || '').trim())
        .filter(s => s.length >= 2)
        .sort((a, b) => b.length - a.length);
    if (!names.length) return '';
    return `(?:${names.map(n => {
        const esc = escapeRegExp(n);
        const pre = /^[a-z0-9_]/i.test(n) ? '\\b' : '';
        const suf = /[a-z0-9_]$/i.test(n) ? '\\b' : '';
        return `${pre}${esc}${suf}`;
    }).join('|')})`;
}

const personRegexCache = new WeakMap();
function getPersonRegexBundle(card) {
    if (!card || typeof card !== 'object') return null;
    const name = String(card.name || '').trim();
    const aliases = Array.isArray(card.aliases) ? card.aliases : [];
    const sig = aliases.length ? `${name}\0${aliases.join('\0')}` : name;
    const hit = personRegexCache.get(card);
    if (hit && hit.sig === sig) return hit.bundle;
    const alt = cardNameAlternation(card);
    const bundle = alt ? {
        alt,
        departureRe: new RegExp(`${alt}([^，。！？!?；;\\n]{0,16})${departureVerb}`, 'i'),
        directAbsenceRe: new RegExp(`${alt}[^，。！？!?；;\\n]{0,12}${ABSENCE_VERB_PART}`, 'i'),
        reenteredRe: new RegExp(`${alt}[^，。！？!?；;\\n]{0,12}(?:回来|折返|追上来|赶来|现身|推门进来|走进来|刚到|来了|\\s+(?:returned|came\\s+back|walked\\s+back\\s+in)\\b|(?:は|が)?(?:戻った|戻ってきた))`, 'i'),
        vocativeRe: new RegExp(`(?:^|[「『“"'（(])${alt}[，,！!]`, 'i'),
        topicPronounRe: new RegExp(`${alt}[，,]\\s*(?:他|她|对方|那人|这人)`),
        directActionRe: new RegExp(`${alt}[^，。！？!?；;\\n]{0,8}${DIRECT_PRESENCE_VERB_PART}`, 'i'),
        arrivalPresenceRe: new RegExp(`(?:${alt}[^，。！？!?；;\\n]{0,10}(?:来到|走进|步入|推门|出现|现身|坐在|站在|就在|也在|陪在|跟在|迎了?上来|凑近|\\s+(?:entered|arrived|appeared|is\\s+here)\\b|(?:は|が)?(?:現れた|やってきた|ここにいる))|(?:与|和|同|跟)${alt}(?:并肩|同坐|对坐|一起在|正在))`, 'i'),
        nonPresentRefRe: new RegExp(`${NON_PRESENT_REF_PREFIX}[^，。！？!?；;\\n]{0,10}${alt}`, 'i'),
        waitingTargetRe: new RegExp(`(?:正在等|等着|等待|等|盼着|盼)[^，。！？!?；;\\n]{0,6}${alt}|\\bwaiting\\s+for\\s+${alt}`, 'i'),
        reportedRefRe: new RegExp(`(?:(?:替|代|帮|托)[^，。！？!?；;\\n]{0,4}${alt}[^，。！？!?；;\\n]{0,4}(?:带话|转告|传话|转达)|(?:据|按|听)${alt}(?:说|称|言|透露|的话|的意思|说过))`, 'i'),
        possessiveRefRe: new RegExp(`${alt}(?:留下|寄来|送来|开的|写的|画的|托人带|送的)`, 'i'),
    } : null;
    personRegexCache.set(card, { sig, bundle });
    return bundle;
}

const placeRegexCache = new WeakMap();
function getPlaceRegexBundle(place) {
    if (!place || typeof place !== 'object') return null;
    const name = String(place.name || '').trim();
    const aliases = Array.isArray(place.aliases) ? place.aliases : [];
    const sig = aliases.length ? `${name}\0${aliases.join('\0')}` : name;
    const hit = placeRegexCache.get(place);
    if (hit && hit.sig === sig) return hit.bundle;
    const alt = cardNameAlternation(place);
    const bundle = alt ? {
        alt,
        stayRe: new RegExp(`${PLACE_ARRIVAL_OR_STAY_PREFIX}[^，。！？!?；;\\n]{0,10}${alt}`, 'g'),
        initialStayRe: new RegExp(`${INITIAL_PLACE_STAY_PREFIX}[^，。！？!?；;\\n]{0,6}${alt}`, 'g'),
        negRe: new RegExp(`${PLACE_NEG_OR_DEPART_PREFIX}[^，。！？!?；;\\n]{0,4}${alt}`),
    } : null;
    placeRegexCache.set(place, { sig, bundle });
    return bundle;
}

function isClauseOffscreen(clauseText, { parallelCutScope = false, currentLocation = '', placeCards = [], isSamePlace = null } = {}) {
    const raw = String(clauseText || '').trim();
    if (!raw) return false;
    const sameLoc = (a, b) => {
        if (!a || !b) return false;
        if (typeof isSamePlace === 'function') return isSamePlace(a, b);
        return a === b || a.includes(b) || b.includes(a);
    };
    const isCurrentSpot = candidate => {
        if (!candidate) return false;
        if (MICRO_SPOT_RE.test(candidate)) return true;
        return Boolean(currentLocation && sameLoc(candidate, currentLocation));
    };

    // 1. Explicit distant-location cue ("远在西渡口的纪聆..." / "远在旧码头的金和..." / "远方的...").
    const distMatch = DISTANT_LOC_MARKER_RE.exec(raw);
    if (distMatch) {
        const place = cleanOffscreenPlaceFragment(distMatch[1] || '');
        if (!place || !isCurrentSpot(place)) {
            if (!FIRST_PERSON_SUBJECT_RE.test(raw)) return true;
        }
    }

    // 2. Attributive location pointing to a different place when an active scene location is already established
    //    ("留在客栈的沈砚..." / "身在北城的周屿..."), while keeping same-location spots ("留在灯塔的唐禾..." / "灯塔二楼角落里的唐禾...").
    if (currentLocation && !FIRST_PERSON_SUBJECT_RE.test(raw)) {
        const attrMatch = ATTR_OTHER_PLACE_RE.exec(raw);
        if (attrMatch && attrMatch[1]) {
            const place = cleanOffscreenPlaceFragment(attrMatch[1]);
            if (place && !isCurrentSpot(place)) return true;
        }
    }

    // 3. Parallel cutaway narration ("与此同时 / 另一边 / 同一时间") anchored at a different place
    //    (e.g. "与此同时，纪聆在西渡口整理账目" / "另一边，在旧码头的金和..."), while keeping same-room corners
    //    ("与此同时，灯塔二楼角落里的唐禾正擦拭油灯" / "与此同时，窗旁的沈砚低声说道").
    if (parallelCutScope && currentLocation && !FIRST_PERSON_SUBJECT_RE.test(raw)) {
        const lower = raw.toLowerCase();
        if (Array.isArray(placeCards) && placeCards.length) {
            for (let i = 0; i < placeCards.length; i++) {
                const place = placeCards[i];
                if (!cardMatchesLowerText(place, lower)) continue;
                if (sameLoc(place.name, currentLocation)) return false;
                if (/(?:在|位于|身处|留在|待在|呆在|仍在|还在|正在|就在|远在|的|里|内|中|上|旁|边)/.test(raw)
                    && !ARRIVE_AT_CURRENT_CUE_RE.test(raw)) {
                    return true;
                }
            }
        }
        const prepMatch = PARALLEL_PLACE_PREP_RE.exec(raw);
        if (prepMatch && prepMatch[1]) {
            const place = cleanOffscreenPlaceFragment(prepMatch[1]);
            if (place && !isCurrentSpot(place) && !GENERIC_NON_PLACE_RE.test(place)) {
                return true;
            }
        }
    }

    return false;
}

// Grammatical role analyzer for remote communication (messaging/calling/writing):
// separates the local sender from the remote recipient and any attributive location attached to that recipient
// (e.g. "我独自走进灯塔，给还在客栈的沈砚发了条消息" -> sender: 我, remote recipient: 还在客栈的沈砚).
const REMOTE_COMM_PREP_RE = /(?:给|向|朝|对)([^，,。！？!?；;\n]{1,28}?)(?:发(?:了|过|去|出|来)?[^，,。！？!?；;\n]{0,6}(?:消息|短信|信息|微信|私信|语音|邮件|信件?|电报|传讯|传音|飞鸽)|打(?:了|过|去|通)?[^，,。！？!?；;\n]{0,4}(?:电话|语音|视频|通讯)|拨通|连线|通话|寄(?:了|过|去|出)?[^，,。！？!?；;\n]{0,4}信|写(?:了|过|去|出)?[^，,。！？!?；;\n]{0,4}信|留(?:了|下)?言)/;
const REMOTE_COMM_POST_RE = /(?:发(?:了|过|去|出)?[^，,。！？!?；;\n]{0,6}(?:消息|短信|信息|微信|私信|语音|邮件|信件?|电报|传讯|传音)|打(?:了|过|去|通)?[^，,。！？!?；;\n]{0,4}(?:电话|语音|视频|通讯)|寄(?:了|过|去|出)?[^，,。！？!?；;\n]{0,4}信|写(?:了|过|去|出)?[^，,。！？!?；;\n]{0,4}信|回(?:了|过)?(?:消息|短信|信|电))给([^，,。！？!?；;\n]{1,28})/;
const REMOTE_COMM_DIRECT_RE = /(?:拨通|联系|致电|传音给|传讯给|留言给)(?:了|过)?([^，,。！？!?；;\n]{1,28})/;
const REMOTE_COMM_RECEIVED_RE = /(?:收到|接到|接通|看到|听见)(?:了|过)?([^，,。！？!?；;\n]{1,28}?)(?:发来(?:了)?[^，,。！？!?；;\n]{0,6}(?:消息|短信|信息|微信|私信|语音|邮件|信件?|传讯|传音)|打来(?:了)?[^，,。！？!?；;\n]{0,4}(?:电话|语音|视频)|的(?:消息|短信|微信|来信|来电|电话|邮件|传音|传讯|留言))/;
const REMOTE_COMM_CHANNEL_PREFIX_RE = /(?:电话(?:那头|里|中)|听筒里(?:传来|响起)?|话筒里(?:传来|响起)?|对讲机(?:那头|里)|通讯器(?:那头|里)|语音(?:那头|里)|视频(?:那头|里|通话中|画面里)|屏幕(?:上)?(?:弹出|亮起|显示)|手机(?:上|屏幕)?(?:弹出|收到|显示|亮起))([^，,。！？!?；;\n]{0,28})/;
const REMOTE_COMM_IN_CHANNEL_RE = /^([^，,。！？!?；;\n]{1,20}?)(?:在(?:微信|电话|手机|语音|视频|群里|聊天框|消息里|短信里|信里|邮件里|通讯器里|电话那头|语音那头|视频那头)|通过(?:电话|微信|手机|语音|视频|短信|邮件|书信))/;
const REMOTE_COMM_WITH_RE = /(?:与|和|同|跟)([^，,。！？!?；;\n]{1,20}?)(?:通(?:了|着|过)?电话|通话|打(?:了|着|过)?(?:电话|语音|视频)|视频通话|连线|聊(?:了|着|过)?微信|发消息)/;
const REMOTE_COMM_INCOMING_RE = /^([^，,。！？!?；;\n]{1,20}?)(?:发来(?:了)?[^，,。！？!?；;\n]{0,6}(?:消息|短信|信息|微信|私信|语音|邮件|信件?|传讯|传音)|打来(?:了)?[^，,。！？!?；;\n]{0,4}(?:电话|语音|视频)|来电|回了(?:条|封|个)?(?:消息|短信|信))/;
const REMOTE_COMM_EN_RE = /\b(?:texted|messaged|called|phoned|emailed|sent\s+a\s+(?:message|text|letter|email)\s+to|wrote\s+to|on\s+the\s+(?:phone|call|line)\s+with)\s+([^,.!?;]{1,36})/i;
const ATTRIBUTIVE_PERSON_AFTER_DE_RE = /^(?:里|内|中|旁|边|门口|外面?)?的(?!(?:时候|那一刻|瞬间|那天|那晚|路上|方向|途中|门|窗|屋|房|厅|楼|院|店|街|镇|城|村|山|林|灯|船|车))([^\s，,。！？!?；;]{1,12})/;
const GENERIC_PERSON_HEAD_RE = /^(?:他|她|对方|那人|此人|众人|大家|同伴|朋友|故人|家人|亲友|熟人|掌柜|老板|店员|侍者|大夫|医生|先生|小姐|姑娘|公子|少年|少女|老人)/;

function extractRemoteCommInfo(clause) {
    const raw = String(clause || '');
    if (!raw) return { isRemote: false, senderSpan: raw, recipientSpan: '' };
    // Check explicit subject-in-remote-channel ("周伯在语音那头叮嘱小心" / "周伯发来消息") BEFORE
    // generic channel-prefix splitting so the remote speaker is never mistaken for the local sender!
    for (const re of [REMOTE_COMM_IN_CHANNEL_RE, REMOTE_COMM_INCOMING_RE]) {
        const inc = re.exec(raw);
        if (inc && inc[1]) {
            return { isRemote: true, senderSpan: '', recipientSpan: inc[1].trim(), fullMatch: inc[0] };
        }
    }
    for (const re of [
        REMOTE_COMM_PREP_RE,
        REMOTE_COMM_POST_RE,
        REMOTE_COMM_RECEIVED_RE,
        REMOTE_COMM_CHANNEL_PREFIX_RE,
        REMOTE_COMM_WITH_RE,
        REMOTE_COMM_DIRECT_RE,
        REMOTE_COMM_EN_RE,
    ]) {
        const m = re.exec(raw);
        if (m && m[1]) {
            const senderSpan = raw.slice(0, m.index).trim();
            const recipientSpan = m[1].trim();
            return { isRemote: true, senderSpan, recipientSpan, fullMatch: m[0] };
        }
    }
    return { isRemote: false, senderSpan: raw, recipientSpan: '' };
}

// Shared clause-level quote, tense, flashback, planned, reported-speech, question & parallel-cutaway analyzer
// used across presence, absence, departure, and location paths.
function analyzeProseClauses(prose) {
    const sentences = splitProseSentences(prose);
    const clauses = [];
    let order = 0;
    let paragraphFlashback = false;
    for (let sentenceIdx = 0; sentenceIdx < sentences.length; sentenceIdx++) {
        const sentence = sentences[sentenceIdx];
        if (FLASHBACK_EXIT_RE.test(sentence)) paragraphFlashback = false;
        const runs = segmentQuotedRuns(sentence);
        let pastOrHypoScope = false;
        let flashbackScope = paragraphFlashback;
        let plannedScope = false;
        let reportedSpeechScope = false;
        let parallelCutScope = false;
        let prevNarrativeRemote = false;

        for (const run of runs) {
            if (run.inQuote) {
                const innerSubSents = (run.text.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [run.text]).map(s => s.trim()).filter(Boolean);
                for (const sub of innerSubSents) {
                    const subIsQuestion = QUESTION_SENTENCE_RE.test(sub);
                    let qPast = pastOrHypoScope;
                    let qFlashback = flashbackScope;
                    let qPlanned = plannedScope;
                    const rawClauses = sub.split(/[，,：:]+/).map(c => c.trim()).filter(Boolean);
                    for (const rawClause of rawClauses) {
                        let text = rawClause;
                        let hasPresentContrast = false;
                        if (FLASHBACK_CUE_RE.test(rawClause)) qFlashback = true;
                        if (PLANNED_OR_WAITING_RE.test(rawClause)) qPlanned = true;
                        const contrast = text.match(PRESENT_CONTRAST_RE);
                        if (contrast) {
                            const prefixBeforeContrast = text.slice(0, contrast.index);
                            const afterContrast = text.slice(contrast.index);
                            if (isProspectiveIntentBeforeContrast(prefixBeforeContrast) || isPastOrHypoClause(afterContrast)) {
                                qPast = true;
                                if (PLANNED_OR_WAITING_RE.test(afterContrast) || isProspectiveIntentBeforeContrast(prefixBeforeContrast)) qPlanned = true;
                            } else {
                                qPast = false;
                                qFlashback = false;
                                qPlanned = false;
                                hasPresentContrast = true;
                                if (isPastOrHypoClause(prefixBeforeContrast)) text = afterContrast;
                            }
                        } else if (isPastOrHypoClause(text)) {
                            qPast = true;
                        }
                        clauses.push({
                            order: order++,
                            sentenceIdx,
                            sentence,
                            rawClause,
                            text,
                            inQuote: true,
                            inRemoteQuote: prevNarrativeRemote,
                            isQuestion: subIsQuestion,
                            pastOrHypoScope: qPast,
                            flashbackScope: qFlashback,
                            plannedScope: qPlanned,
                            reportedSpeechScope,
                            hasPresentContrast,
                            parallelCutScope,
                        });
                    }
                }
                continue;
            }

            const runIsQuestion = QUESTION_SENTENCE_RE.test(run.text);
            const rawClauses = run.text.split(/[，,：:]+/).map(c => c.trim()).filter(Boolean);
            for (const rawClause of rawClauses) {
                let text = rawClause;
                let hasPresentContrast = false;
                if (FLASHBACK_EXIT_RE.test(rawClause)) {
                    flashbackScope = false;
                    paragraphFlashback = false;
                    pastOrHypoScope = false;
                }
                if (PARALLEL_CUT_CUE_RE.test(rawClause)) parallelCutScope = true;
                if (FLASHBACK_CUE_RE.test(rawClause)) {
                    flashbackScope = true;
                    if (/(?:脑海里(?:浮现|闪过|回荡)|眼前浮现|回忆起?|回想起?|梦(?:见|到|里|中))/.test(rawClause)) {
                        paragraphFlashback = true;
                    }
                }
                if (PLANNED_OR_WAITING_RE.test(rawClause)) plannedScope = true;
                const isReportedTrigger = REPORTED_SPEECH_CUE_RE.test(rawClause);
                const remoteCheck = extractRemoteCommInfo(rawClause);
                if (remoteCheck.isRemote) prevNarrativeRemote = true;
                else if (/(?:挂断|挂掉|收起手机|放下手机|放下电话|合上信)/.test(rawClause)) {
                    prevNarrativeRemote = false;
                    reportedSpeechScope = false;
                }

                const contrast = text.match(PRESENT_CONTRAST_RE);
                if (contrast) {
                    const prefixBeforeContrast = text.slice(0, contrast.index);
                    const afterContrast = text.slice(contrast.index);
                    if (isProspectiveIntentBeforeContrast(prefixBeforeContrast) || isPastOrHypoClause(afterContrast)) {
                        pastOrHypoScope = true;
                        if (PLANNED_OR_WAITING_RE.test(afterContrast) || isProspectiveIntentBeforeContrast(prefixBeforeContrast)) {
                            plannedScope = true;
                        }
                    } else {
                        pastOrHypoScope = false;
                        flashbackScope = false;
                        plannedScope = false;
                        hasPresentContrast = true;
                        if (isPastOrHypoClause(prefixBeforeContrast)) {
                            text = afterContrast;
                        }
                    }
                } else if (isPastOrHypoClause(text)) {
                    pastOrHypoScope = true;
                }
                clauses.push({
                    order: order++,
                    sentenceIdx,
                    sentence,
                    rawClause,
                    text,
                    inQuote: false,
                    inRemoteQuote: false,
                    isQuestion: runIsQuestion,
                    pastOrHypoScope,
                    flashbackScope,
                    plannedScope,
                    reportedSpeechScope,
                    hasPresentContrast,
                    parallelCutScope,
                });
                if (isReportedTrigger) reportedSpeechScope = true;
            }
        }
    }
    return { sentences, clauses };
}

// Pre-parses prose and precomputes clause-level mentions, remote-comm spans, and offscreen cutaway flags ONCE
// so evaluating N person cards runs in O(M * C) where M = mentioned cards (not O(P^2 * C) over all cards).
function prepareProseContext(prose, allPersonCards = [], { currentLocation = '', placeCards = [], isSamePlace = null } = {}) {
    const text = String(prose || '');
    if (!text) return null;
    const lowerText = text.toLowerCase();
    const rawCandidateCards = [];
    const list = Array.isArray(allPersonCards) ? allPersonCards : [];
    for (let i = 0; i < list.length; i++) {
        const card = list[i];
        if (card && cardMatchesLowerText(card, lowerText)) {
            rawCandidateCards.push(card);
        }
    }
    const superNameMap = buildSuperNameMap(rawCandidateCards);
    const mentionedCards = [];
    for (let i = 0; i < rawCandidateCards.length; i++) {
        const card = rawCandidateCards[i];
        const supers = superNameMap.get(card) || null;
        if (!supers || cardMatchesLowerText(card, lowerText, supers)) {
            mentionedCards.push(card);
        }
    }
    const { sentences, clauses } = analyzeProseClauses(text);
    const sentenceLowers = sentences.map(s => s.toLowerCase());
    const sentenceNextPronounAbsence = new Array(sentences.length).fill(false);
    for (let i = 0; i + 1 < sentences.length; i++) {
        const next = sentences[i + 1];
        if (next && !QUESTION_SENTENCE_RE.test(next) && !isPastOrHypoClause(next) && PRONOUN_ABSENCE_SENTENCE_RE.test(next)) {
            sentenceNextPronounAbsence[i] = true;
        }
    }
    const firstClauseOrderBySentence = new Array(sentences.length).fill(-1);
    const sameLoc = (a, b) => {
        if (!a || !b) return false;
        if (typeof isSamePlace === 'function') return isSamePlace(a, b);
        return a === b || a.includes(b) || b.includes(a);
    };
    const locLower = currentLocation ? currentLocation.toLowerCase() : '';
    let curSent = -1;
    let sentenceOffscreen = false;
    const enrichedClauses = new Array(clauses.length);
    for (let i = 0; i < clauses.length; i++) {
        const c = clauses[i];
        if (c.sentenceIdx !== curSent) {
            curSent = c.sentenceIdx;
            sentenceOffscreen = false;
            firstClauseOrderBySentence[curSent] = c.order;
        }
        const lowerRaw = c.rawClause.toLowerCase();
        const lowerClause = c.text === c.rawClause ? lowerRaw : c.text.toLowerCase();
        const remoteInfo = extractRemoteCommInfo(c.text);
        const lowerRecipient = remoteInfo.isRemote ? remoteInfo.recipientSpan.toLowerCase() : '';
        const lowerSender = remoteInfo.isRemote ? remoteInfo.senderSpan.toLowerCase() : '';
        const directOffscreen = !c.inQuote && isClauseOffscreen(c.text, {
            parallelCutScope: c.parallelCutScope,
            currentLocation,
            placeCards,
            isSamePlace,
        });
        if (directOffscreen) {
            sentenceOffscreen = true;
        } else if (sentenceOffscreen && !c.inQuote) {
            const returnsToCurrent = Boolean(
                currentLocation
                && ARRIVE_AT_CURRENT_CUE_RE.test(c.text)
                && (lowerClause.includes(locLower) || placeCards.some(p => cardMatchesLowerText(p, lowerClause) && sameLoc(p.name, currentLocation))),
            );
            if (returnsToCurrent || (c.hasPresentContrast && FIRST_PERSON_SUBJECT_RE.test(c.text))) {
                sentenceOffscreen = false;
            }
        }
        const rawMentionedSet = new Set();
        const mentionedSet = new Set();
        for (let j = 0; j < mentionedCards.length; j++) {
            const card = mentionedCards[j];
            const supers = superNameMap.get(card) || null;
            if (cardMatchesLowerText(card, lowerRaw, supers)) rawMentionedSet.add(card);
            if (lowerClause === lowerRaw ? rawMentionedSet.has(card) : cardMatchesLowerText(card, lowerClause, supers)) {
                mentionedSet.add(card);
            }
        }
        enrichedClauses[i] = {
            ...c,
            lowerRaw,
            lowerText: lowerClause,
            remoteInfo,
            lowerRecipient,
            lowerSender,
            offscreen: directOffscreen || sentenceOffscreen,
            rawMentionedSet,
            mentionedSet,
        };
    }
    return {
        prose: text,
        lowerText,
        mentionedCards,
        mentionedSet: new Set(mentionedCards),
        superNameMap,
        sentences,
        sentenceLowers,
        sentenceNextPronounAbsence,
        firstClauseOrderBySentence,
        clauses: enrichedClauses,
    };
}

// Unified 7-state presence/departure/absence evaluator sharing the exact same quote, tense, remote & offscreen rules.
// Classifies each mentioned character into: present | mentioned | remote | flashback | departed | planned | uncertain.
// Later explicit present-tense presence/return cleanly overrides earlier absence or departure.
function evaluatePersonInProse(card, proseOrCtx, allPersonCards = [], options = {}) {
    const empty = { present: false, departed: false, absent: false, inProse: false, status: 'uncertain' };
    if (!card || !proseOrCtx) return empty;
    const ctx = typeof proseOrCtx === 'string'
        ? prepareProseContext(proseOrCtx, allPersonCards, options)
        : proseOrCtx;
    if (!ctx) return empty;
    const supers = ctx.superNameMap?.get(card) || null;
    const isIndexedCard = ctx.mentionedSet.has(card);
    const inCtx = isIndexedCard || cardMatchesLowerText(card, ctx.lowerText, supers);
    if (!inCtx) return empty;
    const bundle = getPersonRegexBundle(card);
    if (!bundle) return empty;
    const {
        departureRe, directAbsenceRe, reenteredRe, vocativeRe, topicPronounRe,
        directActionRe, arrivalPresenceRe, nonPresentRefRe, waitingTargetRe, reportedRefRe, possessiveRefRe,
    } = bundle;
    const { sentences, sentenceLowers, sentenceNextPronounAbsence, firstClauseOrderBySentence, clauses } = ctx;

    let lastDepartPos = -1;
    let lastAbsentPos = -1;
    let lastPresentPos = -1;
    let lastRemotePos = -1;
    let lastFlashbackPos = -1;
    let lastPlannedPos = -1;
    let lastMentionedPos = -1;
    let lastUncertainPos = -1;
    let currentSentenceIdx = -1;
    let sentenceSubjectIsCard = false;

    for (let idx = 0; idx < clauses.length; idx++) {
        const c = clauses[idx];
        if (c.sentenceIdx !== currentSentenceIdx) {
            currentSentenceIdx = c.sentenceIdx;
            sentenceSubjectIsCard = false;
        }
        const rawMentionsCard = isIndexedCard ? c.rawMentionedSet.has(card) : cardMatchesLowerText(card, c.lowerRaw, supers);
        const mentionsCard = isIndexedCard ? c.mentionedSet.has(card) : cardMatchesLowerText(card, c.lowerText, supers);
        const mentionsOther = c.mentionedSet.size > (isIndexedCard && mentionsCard ? 1 : 0);
        if (!c.inQuote) {
            if (rawMentionsCard && !mentionsOther) {
                sentenceSubjectIsCard = true;
            } else if (mentionsOther && !rawMentionsCard) {
                sentenceSubjectIsCard = false;
            }
        }

        const evalText = supers ? maskSuperNamesInText(c.text, supers) : c.text;

        if (mentionsCard) {
            if (c.flashbackScope) {
                lastFlashbackPos = c.order;
                continue;
            }
            if (c.offscreen) {
                lastMentionedPos = c.order;
                continue;
            }
            const remoteInfo = c.remoteInfo;
            if (remoteInfo.isRemote && cardMatchesLowerText(card, c.lowerRecipient, supers) && !cardMatchesLowerText(card, c.lowerSender, supers)) {
                lastRemotePos = c.order;
                continue;
            }

            // Dialogue quotes: spoken mentions of third parties are NOT physical presence unless it is a direct
            // in-room vocative ("林晚，过来") outside a remote call / future plan / past recall.
            if (c.inQuote) {
                if (c.inRemoteQuote) {
                    lastRemotePos = c.order;
                    continue;
                }
                if (c.plannedScope || waitingTargetRe.test(evalText)) {
                    lastPlannedPos = c.order;
                    continue;
                }
                if (c.pastOrHypoScope) {
                    lastMentionedPos = c.order;
                    continue;
                }
                if (!c.isQuestion && directAbsenceRe.test(evalText)) {
                    lastAbsentPos = c.order;
                    continue;
                }
                if (!c.isQuestion && vocativeRe.test(evalText) && !topicPronounRe.test(evalText)
                    && !nonPresentRefRe.test(evalText) && !possessiveRefRe.test(evalText)) {
                    lastPresentPos = c.order;
                    continue;
                }
                if (c.isQuestion) {
                    lastUncertainPos = c.order;
                    continue;
                }
                lastMentionedPos = c.order;
                continue;
            }

            // Narrative clauses (outside quoted speech):
            // Distinguish present physical action mentioning a future object ("林晚晴独自坐在窗边安排明日行程")
            // from prospective arrival/plans where the character is NOT physically here ("周屿明天一早才会赶到").
            const hasPhysicalBeforePlan = (() => {
                if (!c.plannedScope) return false;
                const planM = PLANNED_OR_WAITING_RE.exec(evalText);
                if (!planM) return false;
                const beforePlan = evalText.slice(0, planM.index);
                if (!beforePlan || isProspectiveIntentBeforeContrast(beforePlan) || PAST_OR_HYPO_CLAUSE_RE.test(beforePlan) || FLASHBACK_CUE_RE.test(beforePlan)) {
                    return false;
                }
                return arrivalPresenceRe.test(beforePlan) || directActionRe.test(beforePlan);
            })();
            if ((c.plannedScope && !hasPhysicalBeforePlan) || waitingTargetRe.test(evalText)) {
                lastPlannedPos = c.order;
                continue;
            }
            if (c.pastOrHypoScope && !hasPhysicalBeforePlan) {
                lastMentionedPos = c.order;
                continue;
            }
            if (c.reportedSpeechScope || reportedRefRe.test(evalText)) {
                lastMentionedPos = c.order;
                continue;
            }
            if (!c.isQuestion) {
                const depMatch = evalText.match(departureRe);
                if (depMatch) {
                    const before = evalText.slice(Math.max(0, depMatch.index - 12), depMatch.index);
                    const gap = depMatch[1] || '';
                    const isFarewellTarget = /(?:向|朝|对|跟|和|同|与)着?$/.test(before)
                        && /(?:告辞|告别|道别|辞别)/.test(depMatch[0]);
                    if (!isFarewellTarget
                        && !/(?:从未|并未|没有|不会|还没|[没未不]|(?:didn't|hasn't|hadn't|never|not)\s+)$/i.test(before)
                        && !DEPARTURE_OBSERVER_GAP_RE.test(gap)) {
                        lastDepartPos = c.order;
                        continue;
                    }
                }
                if (directAbsenceRe.test(evalText)) {
                    lastAbsentPos = c.order;
                    continue;
                }
            }
            if (nonPresentRefRe.test(evalText) || possessiveRefRe.test(evalText)) {
                lastMentionedPos = c.order;
                continue;
            }
            if (reenteredRe.test(evalText) || (vocativeRe.test(evalText) && !topicPronounRe.test(evalText))
                || directActionRe.test(evalText) || arrivalPresenceRe.test(evalText)) {
                lastPresentPos = c.order;
                continue;
            }
            if (c.isQuestion) {
                lastUncertainPos = c.order;
                continue;
            }
            if (sentenceNextPronounAbsence[c.sentenceIdx]) {
                lastAbsentPos = c.order;
                continue;
            }
            lastPresentPos = c.order;
        } else if (!c.inQuote && !c.isQuestion && !c.pastOrHypoScope && !c.flashbackScope && !c.plannedScope && !c.offscreen
            && sentenceSubjectIsCard && !mentionsOther
            && (c.hasPresentContrast || CONTINUATION_SUBJECT_PREFIX_RE.test(c.rawClause))
            && CONTINUATION_PRESENCE_CUE_RE.test(c.text)) {
            lastPresentPos = c.order;
        }
    }

    for (let i = 0; i + 1 < sentences.length; i++) {
        if (!sentenceNextPronounAbsence[i]) continue;
        if (!cardMatchesLowerText(card, sentenceLowers[i], supers)) continue;
        const nextClauseOrder = firstClauseOrderBySentence[i + 1] >= 0 ? firstClauseOrderBySentence[i + 1] : (clauses.length + i);
        if (nextClauseOrder > lastAbsentPos) lastAbsentPos = nextClauseOrder;
    }

    const lastAwayPos = Math.max(lastDepartPos, lastAbsentPos);
    if (lastAwayPos >= 0 && lastAwayPos >= lastPresentPos) {
        const departed = lastDepartPos >= lastAbsentPos && lastDepartPos >= 0;
        const absent = lastAbsentPos > lastDepartPos;
        return {
            present: false,
            departed,
            absent,
            inProse: true,
            status: departed ? 'departed' : (lastPlannedPos >= 0 ? 'planned' : 'departed'),
        };
    }
    if (lastPresentPos >= 0) {
        return { present: true, departed: false, absent: false, inProse: true, status: 'present' };
    }
    const candidates = [
        ['remote', lastRemotePos],
        ['flashback', lastFlashbackPos],
        ['planned', lastPlannedPos],
        ['mentioned', lastMentionedPos],
        ['uncertain', lastUncertainPos],
    ].filter(([, pos]) => pos >= 0);
    candidates.sort((a, b) => b[1] - a[1]);
    return {
        present: false,
        departed: false,
        absent: false,
        inProse: true,
        status: candidates[0]?.[0] || 'uncertain',
    };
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

const COMPANION_ADVERB_RE = /(?:一同|一起|并肩|同行|携手|结伴|双双|一道|一齐)/;
const COMPANION_PAIR_PREFIX_RE = /(?:和|与|同|跟)/;
const COMPANION_LEAD_VERB_RE = /(?:拉着|牵着|拽着|带着|领着|携着|扶着|挽着|抱着|背着|护着|陪着|跟着|牵起|拉起|搀着|搂着)/;
const SOLO_OR_LEAVE_TARGET_RE = /(?:独自|单独|一人|一个人|自己|甩开|丢下|撇下|抛下|告别|道别|告辞)/;
const LEAVE_BEHIND_PREV_RE = /(?:告别|道别|告辞|辞别|别过|留下|留在|留在原地|挥手|推开|松开|甩开|丢下|撇下|抛下|目送|离开)/;

function detectNarrativeLocation(prose, placeCards = [], { hasExistingLocation = false, initialLocation = '', personCards = [] } = {}) {
    if (!prose) return { location: '', strong: false, postTransitionProse: '' };
    const lowerProse = String(prose).toLowerCase();
    const mentionedPlaces = [];
    for (let i = 0; i < placeCards.length; i++) {
        const place = placeCards[i];
        if (!cardMatchesLowerText(place, lowerProse)) continue;
        const bundle = getPlaceRegexBundle(place);
        if (bundle) mentionedPlaces.push({ place, bundle });
    }
    const mentionedPeople = Array.isArray(personCards) && personCards.length
        ? personCards.filter(p => cardMatchesLowerText(p, lowerProse))
        : [];
    const samePlace = (locA, locB) => {
        if (!locA || !locB) return false;
        const matched = placeCards.find(place => cardMatchesName(place, locB)) || null;
        return (matched && cardMatchesName(matched, locA)) || locA === locB || locA.includes(locB) || locB.includes(locA);
    };
    const isAttributivePersonLocation = afterMatch => {
        const attr = ATTRIBUTIVE_PERSON_AFTER_DE_RE.exec(afterMatch || '');
        if (!attr || !attr[1]) return false;
        const head = attr[1];
        if (GENERIC_PERSON_HEAD_RE.test(head)) return true;
        if (!mentionedPeople.length) return false;
        const lowerHead = head.toLowerCase();
        for (let i = 0; i < mentionedPeople.length; i++) {
            if (cardMatchesLowerText(mentionedPeople[i], lowerHead)) return true;
        }
        return false;
    };
    let latestStrongLocation = '';
    let latestStrongClauseIdx = -1;
    let activeLoc = initialLocation || '';
    let freeStayLocation = '';
    let fallbackBarePlace = '';

    const { clauses } = analyzeProseClauses(prose);
    let curSent = -1;
    let sentenceOffscreen = false;
    for (let idx = 0; idx < clauses.length; idx++) {
        const c = clauses[idx];
        if (c.sentenceIdx !== curSent) {
            curSent = c.sentenceIdx;
            sentenceOffscreen = false;
        }
        if (c.inQuote || c.isQuestion || c.pastOrHypoScope || c.flashbackScope || c.plannedScope || c.reportedSpeechScope) continue;
        if (isClauseOffscreen(c.text, {
            parallelCutScope: c.parallelCutScope,
            currentLocation: activeLoc,
            placeCards: mentionedPlaces.length ? mentionedPlaces.map(item => item.place) : placeCards,
            isSamePlace: samePlace,
        })) {
            sentenceOffscreen = true;
            continue;
        }
        if (sentenceOffscreen) continue;
        const remoteInfo = extractRemoteCommInfo(c.text);
        const clause = remoteInfo.isRemote ? remoteInfo.senderSpan : c.text;
        if (!clause) continue;
        const lowerClause = clause.toLowerCase();
        let bestPos = -1;
        let bestName = '';
        for (let pIdx = 0; pIdx < mentionedPlaces.length; pIdx++) {
            const { place, bundle } = mentionedPlaces[pIdx];
            if (!cardMatchesLowerText(place, lowerClause)) continue;
            const patterns = activeLoc ? [bundle.stayRe] : [bundle.stayRe, bundle.initialStayRe];
            for (const re of patterns) {
                re.lastIndex = 0;
                let m;
                while ((m = re.exec(clause))) {
                    const before = clause.slice(Math.max(0, m.index - 3), m.index);
                    if (/(?:从未|并未|没有|并非|绝不|远|[没未不])$/.test(before)) continue;
                    const after = clause.slice(m.index + m[0].length);
                    if (isAttributivePersonLocation(after)) continue;
                    if (m.index >= bestPos) {
                        bestPos = m.index;
                        bestName = place.name;
                    }
                }
            }
            if (!bestName && !hasExistingLocation && !activeLoc && !bundle.negRe.test(clause)) {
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
            // Only advance the transition boundary when the narrative actually moves into a DIFFERENT place
            // (so subsequent stay-mentions in the same new scene keep companions who arrived in the transition clause).
            if (!samePlace(activeLoc, bestName)) {
                latestStrongClauseIdx = idx;
                activeLoc = bestName;
            } else if (latestStrongClauseIdx < 0) {
                latestStrongClauseIdx = idx;
            }
            latestStrongLocation = bestName;
        } else if (!hasExistingLocation) {
            const match = [...clause.matchAll(locationArrivalCue)]
                .filter(m => !/(?:从未|并未|没有|并非|绝不|[没未不])$/.test(clause.slice(Math.max(0, m.index - 3), m.index)))
                .at(-1);
            if (match?.[1]) {
                const cand = cleanFreePlaceCandidate(match[1]);
                if (cand) {
                    freeStayLocation = cand;
                    if (!samePlace(activeLoc, cand)) {
                        latestStrongClauseIdx = idx;
                        activeLoc = cand;
                    }
                }
            }
        }
    }

    const joinClauseRange = (start, end) => {
        if (start < 0 || start >= end || start >= clauses.length) return '';
        const clampedEnd = Math.min(end, clauses.length);
        const out = [];
        let lastSentence = clauses[start].sentenceIdx;
        for (let i = start; i < clampedEnd; i++) {
            const c = clauses[i];
            if (i > start) out.push(c.sentenceIdx !== lastSentence ? '。' : '，');
            out.push(c.rawClause);
            lastSentence = c.sentenceIdx;
        }
        return out.join('');
    };
    const splitAtTransition = startIdx => {
        if (startIdx < 0 || startIdx >= clauses.length) return { preTransitionProse: '', postTransitionProse: '' };
        let begin = startIdx;
        const target = clauses[startIdx];
        // Include an immediately preceding same-sentence companion clause ("我拉着沈砚，走进了灯塔。" or "我和沈砚，一同走进了灯塔。")
        // while keeping solo departures, farewells, and stay-behind clauses strictly before the transition boundary.
        if (begin > 0 && !SOLO_OR_LEAVE_TARGET_RE.test(target.text)) {
            const prev = clauses[begin - 1];
            if (prev.sentenceIdx === target.sentenceIdx
                && !prev.isQuestion
                && !prev.pastOrHypoScope
                && !LEAVE_BEHIND_PREV_RE.test(prev.text)
                && (COMPANION_LEAD_VERB_RE.test(prev.text)
                    || (COMPANION_ADVERB_RE.test(target.text) && COMPANION_PAIR_PREFIX_RE.test(prev.text)))) {
                begin -= 1;
            }
        }
        let postTransitionProse = joinClauseRange(begin, clauses.length);
        // Carry over an explicit leading grammatical subject from an immediately preceding same-sentence departure clause
        // (e.g. "随后沈砚独自离开书房，冒雨赶到雾港栈桥") ONLY when the arrival clause has NO subject of its own (e.g. not "我独自走进...").
        if (begin === startIdx && begin > 0 && Array.isArray(personCards) && personCards.length) {
            const prev = clauses[begin - 1];
            if (prev.sentenceIdx === target.sentenceIdx && !prev.isQuestion && !prev.pastOrHypoScope) {
                const targetTrim = String(target.text || '').trim();
                const targetLower = targetTrim.toLowerCase();
                const targetHasOwnSubject = FIRST_PERSON_SUBJECT_RE.test(targetTrim)
                    || /^(?:他|她|他们|她们|众人|大家|对方|你|你们|我们|咱们|\b(?:i|we|he|she|they|you)\b)/i.test(targetTrim)
                    || personCards.some(p => p && cardMatchesLowerText(p, targetLower));
                if (!targetHasOwnSubject) {
                    const prevLead = String(prev.text || '')
                        .replace(/^(?:随后|接着|然后|之后|随即|旋即|于是|这时|此时|不久|片刻后|很快|便|又|也|却|但|不过)\s*/, '')
                        .trim();
                    const prevHasDepartureMotion = /(?:离开|走出|起身|迈出|转身|离去|出屋|出门|推门而出|启程|出发|动身|披衣|抓起|拿上)/.test(prevLead);
                    if (prevHasDepartureMotion) {
                        const subjectCard = personCards.find(p => {
                            if (!p?.name) return false;
                            const names = [p.name, ...(Array.isArray(p.aliases) ? p.aliases : [])].filter(Boolean);
                            return names.some(n => prevLead.startsWith(n));
                        });
                        if (subjectCard && !postTransitionProse.includes(subjectCard.name)) {
                            postTransitionProse = `${subjectCard.name}${postTransitionProse}`;
                        }
                    }
                }
            }
        }
        return {
            preTransitionProse: joinClauseRange(0, begin),
            postTransitionProse,
        };
    };

    if (latestStrongLocation) return { location: latestStrongLocation, strong: true, ...splitAtTransition(latestStrongClauseIdx) };
    if (!hasExistingLocation && freeStayLocation) return { location: freeStayLocation, strong: true, ...splitAtTransition(latestStrongClauseIdx) };
    if (!hasExistingLocation && fallbackBarePlace) return { location: fallbackBarePlace, strong: false, preTransitionProse: '', postTransitionProse: '' };
    return { location: '', strong: false, preTransitionProse: '', postTransitionProse: '' };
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
        const srcIds = Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds.map(Number).filter(Number.isInteger) : [];
        const floor = Number.isInteger(item?.floorEnd) ? item.floorEnd
            : Number.isInteger(item?.messageId) ? item.messageId
                : Number.isInteger(item?.sourceEnd) ? item.sourceEnd
                    : (srcIds.length ? Math.max(...srcIds) : null);
        if (floor == null || floor < minFloor) continue;
        const drifted = Boolean(item?.drifted);
        if (drifted && (floor >= chat.length || !chat[floor])) continue;
        const meta = parseSummarySceneMeta(item.text || item.content || '', { knownCards: personCards });
        if (!meta) continue;
        const existing = byFloorSummary.get(floor);
        // Prefer a fresh (non-drifted) summary over a drifted summary on the same floor.
        if (existing && !existing.drifted && drifted) continue;
        byFloorSummary.set(floor, { ...meta, drifted });
    }
    for (const floor of windowFloors) {
        const rawMes = String(chat[floor]?.mes || '');
        const hasStructuredHeader = /<bakemono\b|『[^』]+』.*★|(?:^|\n)\s*[【\[（(]?(?:当前)?(?:时间|地点|场景|在场(?:人物|角色)?)\s*[：:]/.test(rawMes);
        const inlineMeta = hasStructuredHeader ? parseSummarySceneMeta(rawMes, { knownCards: personCards }) : null;
        const meta = inlineMeta ? { ...inlineMeta, drifted: false } : (byFloorSummary.get(floor) || null);
        if (meta) snapshots.push({ floor, ...meta });
    }
    for (const [floor, meta] of [...byFloorSummary.entries()].sort((a, b) => a[0] - b[0])) {
        if (!snapshots.some(item => item.floor === floor)) snapshots.push({ floor, ...meta });
    }
    snapshots.sort((a, b) => a.floor - b.floor);

    // Replay the bounded lookback window chronologically so snapshots and narrative transitions share one timeline:
    // moving to a new place in prose persists across subsequent turns without reverting to an older snapshot,
    // and same-floor transitions without any prior snapshot cleanly isolate post-transition participants.
    const snapshotByFloor = new Map();
    for (const snap of snapshots) snapshotByFloor.set(snap.floor, snap);
    const timelineFloors = [...new Set([...windowFloors, ...snapshotByFloor.keys()])].sort((a, b) => a - b);

    const latestTwoFloors = windowFloors.slice(-2);
    const latestProse = latestTwoFloors.map(floor => stripSummaryTags(chat[floor]?.mes || '')).filter(Boolean).join('\n');

    let time = '';
    let location = '';
    let immediateState = '';
    let anchorFloor = -1;
    let sceneChanged = false;
    let proseSceneChanged = false;
    let latestSnapFloor = -1;
    const stickyPeople = new Set();
    const sceneTurnSegments = [];

    const isSamePlace = (locA, locB) => {
        if (!locA || !locB) return false;
        const matched = placeCards.find(place => cardMatchesName(place, locB)) || null;
        return (matched && cardMatchesName(matched, locA)) || locA === locB || locA.includes(locB) || locB.includes(locA);
    };

    for (const floor of timelineFloors) {
        const rawSnap = snapshotByFloor.get(floor);
        const rawProse = stripSummaryTags(chat[floor]?.mes || '');
        const prevLocation = location;
        let snapChangedScene = false;
        let snap = rawSnap || null;
        // When a summary's source floor has drifted (source_changed), live prose takes precedence:
        // - If live prose explicitly names a location or transition, discard the drifted snapshot completely
        //   so stale location, people, and immediateState cannot overwrite the rewritten scene.
        // - If live prose has no explicit location, never let a drifted snapshot override an established
        //   location or inject stale people/immediateState; only allow soft spatial/temporal fallback when none exist yet.
        if (snap?.drifted) {
            const liveDet = rawProse
                ? detectNarrativeLocation(rawProse, placeCards, {
                    hasExistingLocation: !!location,
                    initialLocation: location,
                    personCards,
                })
                : { location: '', strong: false };
            if (!liveDet.location) {
                if (!location && snap.location) {
                    location = snap.location;
                    if (anchorFloor < 0) anchorFloor = floor;
                }
                if (!time && snap.time) time = snap.time;
            }
            snap = null;
        }
        if (snap) {
            latestSnapFloor = floor;
            if (snap.time) time = snap.time;
            if (snap.location) {
                if (location && !isSamePlace(location, snap.location)) {
                    sceneChanged = true;
                    snapChangedScene = true;
                    proseSceneChanged = false;
                    stickyPeople.clear();
                    sceneTurnSegments.length = 0;
                    immediateState = '';
                }
                location = snap.location;
                anchorFloor = floor;
            }
            if (snap.immediateState) immediateState = snap.immediateState;
            // Verify summary-header names against this floor's own live prose when available:
            // - Silent bystanders not mentioned in rawProse stay anchored in stickyPeople.
            // - Characters mentioned in rawProse ONLY as departed/absent/mentioned/remote/flashback/planned
            //   must NOT be forced into stickyPeople by an overly broad summary header ("本轮出现角色").
            if (snap.people.length) {
                const snapProseCtx = rawProse
                    ? prepareProseContext(rawProse, personCards, { currentLocation: location, placeCards, isSamePlace })
                    : null;
                for (const name of snap.people) {
                    if (snapProseCtx) {
                        const matchedCard = personCards.find(c => cardMatchesName(c, name)) || { name, aliases: [] };
                        const evalSnap = evaluatePersonInProse(matchedCard, snapProseCtx);
                        if (evalSnap.inProse && !evalSnap.present) {
                            stickyPeople.delete(name);
                            continue;
                        }
                    }
                    stickyPeople.add(name);
                }
            }
        }

        if (!rawProse) continue;
        // When this floor already carries a structured snapshot with an explicit end-of-turn location,
        // trust the snapshot's location as authoritative, while slicing off pre-transition prose from earlier
        // in the same turn so people left behind at the previous location are not pulled into the new scene.
        if (snap?.location) {
            const detected = detectNarrativeLocation(rawProse, placeCards, {
                hasExistingLocation: !!prevLocation,
                initialLocation: prevLocation,
                personCards,
            });
            let segmentText = rawProse;
            if (detected.location && detected.strong && isSamePlace(detected.location, snap.location) && detected.postTransitionProse) {
                const movedFromPrev = Boolean(
                    (prevLocation && !isSamePlace(prevLocation, snap.location))
                    || (detected.preTransitionProse && (() => {
                        const earlier = detectNarrativeLocation(detected.preTransitionProse, placeCards, { hasExistingLocation: false, personCards });
                        return Boolean(earlier.location && !isSamePlace(earlier.location, snap.location));
                    })()),
                );
                if (movedFromPrev) {
                    segmentText = detected.postTransitionProse;
                    if (!sceneChanged) {
                        sceneChanged = true;
                        sceneTurnSegments.length = 0;
                    }
                }
            } else if (snapChangedScene && prevLocation && detected.location && isSamePlace(detected.location, prevLocation)) {
                segmentText = '';
            }
            if (segmentText) sceneTurnSegments.push({ floor, text: segmentText });
            continue;
        }

        const detected = detectNarrativeLocation(rawProse, placeCards, {
            hasExistingLocation: !!location,
            initialLocation: location,
            personCards,
        });
        if (location && detected.location && detected.strong && !isSamePlace(location, detected.location)) {
            sceneChanged = true;
            proseSceneChanged = true;
            stickyPeople.clear();
            immediateState = '';
            location = detected.location;
            anchorFloor = floor;
            sceneTurnSegments.length = 0;
            sceneTurnSegments.push({ floor, text: detected.postTransitionProse || rawProse });
            continue;
        }
        if (!location && detected.location) {
            let splitSameFloor = false;
            if (detected.preTransitionProse && detected.postTransitionProse) {
                const earlierDet = detectNarrativeLocation(detected.preTransitionProse, placeCards, { hasExistingLocation: false, personCards });
                if (earlierDet.location && !isSamePlace(earlierDet.location, detected.location)) {
                    sceneChanged = true;
                    proseSceneChanged = true;
                    stickyPeople.clear();
                    immediateState = '';
                    location = detected.location;
                    anchorFloor = floor;
                    sceneTurnSegments.length = 0;
                    sceneTurnSegments.push({ floor, text: detected.postTransitionProse });
                    splitSameFloor = true;
                }
            }
            if (!splitSameFloor) {
                location = detected.location;
                if (anchorFloor < 0) anchorFloor = floor;
                sceneTurnSegments.push({ floor, text: rawProse });
            }
            continue;
        }
        sceneTurnSegments.push({ floor, text: rawProse });
    }

    if (!time && clockTime) {
        time = cleanToken(String(clockTime).replace(/^当前剧情时间[：:]\s*/, '').replace(/。.*$/, ''), 40);
    }

    // Resolve present & departed character cards strictly within the current scene's bounded prose window:
    // - After a prose transition, evaluate chronologically from the transition clause onward (retaining companions who entered
    //   and newcomers who arrived, while never pulling in characters from before the transition).
    // - Without a prose transition, bound positive prose mentions to the latest 2 turns (after any snapshot scene switch),
    //   while still honoring departures/absences occurring on any turn after the latest snapshot.
    const latestTwoFloorSet = new Set(latestTwoFloors);
    const activePresenceSegments = proseSceneChanged
        ? sceneTurnSegments
        : sceneTurnSegments.filter(seg => latestTwoFloorSet.has(seg.floor) && (!sceneChanged || anchorFloor < 0 || seg.floor >= anchorFloor));
    const presenceProse = activePresenceSegments.map(seg => seg.text).filter(Boolean).join('\n');
    const postSnapProse = sceneTurnSegments
        .filter(seg => seg.floor >= latestSnapFloor)
        .map(seg => seg.text)
        .filter(Boolean)
        .join('\n');
    const departureCheckProse = proseSceneChanged ? presenceProse : (postSnapProse || presenceProse || latestProse);
    const proseOptions = { currentLocation: location, placeCards, isSamePlace };
    const presenceCtx = presenceProse ? prepareProseContext(presenceProse, personCards, proseOptions) : null;
    const departureCtx = departureCheckProse === presenceProse
        ? presenceCtx
        : (departureCheckProse ? prepareProseContext(departureCheckProse, personCards, proseOptions) : null);
    const stickyList = stickyPeople.size ? [...stickyPeople] : [];
    const hasRecentSignal = Boolean(latestProse || stickyList.length);
    const departedNames = [];
    const mentionedNames = [];
    const remoteNames = [];
    const flashbackNames = [];
    const plannedNames = [];
    const uncertainNames = [];
    const presentNames = [];
    const presenceStatus = {};
    const pushUnique = (arr, name) => { if (name && !arr.includes(name)) arr.push(name); };
    const recordStatus = (name, status) => {
        if (!name) return;
        presenceStatus[name] = status;
        if (status === 'present') pushUnique(presentNames, name);
        else if (status === 'departed') pushUnique(departedNames, name);
        else if (status === 'remote') pushUnique(remoteNames, name);
        else if (status === 'flashback') pushUnique(flashbackNames, name);
        else if (status === 'planned') pushUnique(plannedNames, name);
        else if (status === 'mentioned') pushUnique(mentionedNames, name);
        else pushUnique(uncertainNames, name);
    };

    // Match sticky summary-header names cleanly: prefer exact card match first so e.g. "林晚晴" never activates "林晚".
    const exactStickyCardIds = new Set();
    const stickyExactMap = new Map();
    for (const rawName of stickyList) {
        const exact = personCards.find(c => cardMatchesName(c, rawName)) || null;
        if (exact) {
            exactStickyCardIds.add(exact.id);
            stickyExactMap.set(rawName, exact.id);
        }
    }
    const isCardInSticky = card => {
        if (!stickyList.length) return false;
        if (exactStickyCardIds.has(card.id)) return true;
        return stickyList.some(rawName => {
            if (stickyExactMap.has(rawName)) return false;
            if (cardMatchesName(card, rawName)) return true;
            if (card.name.length >= 2 && rawName.length > card.name.length && rawName.includes(card.name)) {
                return !personCards.some(other => other !== card && other.name.length > card.name.length && rawName.includes(other.name));
            }
            return false;
        });
    };

    // P2-1(c): Track per-character current-turn salience so >10-person scenes prioritize active / newly
    // debuting core characters in the 10-person UI display (`presentNames`) while preserving the full list
    // in `allPresentNames` for retrieval, entity matching, and epistemic judgment.
    const salienceTierByName = new Map();
    const markSalience = (name, tier) => {
        if (!name) return;
        const prev = salienceTierByName.get(name);
        if (prev == null || tier < prev) salienceTierByName.set(name, tier);
    };

    for (let i = 0; i < personCards.length; i++) {
        const card = personCards[i];
        const mentionedInPresence = Boolean(presenceCtx && presenceCtx.mentionedSet.has(card));
        const inSticky = isCardInSticky(card);
        const isUser = hasRecentSignal && isUserPersonaCard(card, userName);
        if (!mentionedInPresence && !inSticky && !isUser) continue;
        let presenceEval = null;
        let inLatest = false;
        if (mentionedInPresence) {
            presenceEval = evaluatePersonInProse(card, presenceCtx);
            inLatest = presenceEval.present;
        }
        if (!inLatest && !inSticky && !isUser) {
            if (presenceEval?.inProse) recordStatus(card.name, presenceEval.status || 'mentioned');
            continue;
        }
        if (!isUser && departureCtx) {
            const evalCheck = (departureCtx === presenceCtx && presenceEval)
                ? presenceEval
                : evaluatePersonInProse(card, departureCtx);
            if (evalCheck.departed || evalCheck.absent) {
                recordStatus(card.name, evalCheck.status || 'departed');
                continue;
            }
            if (!inLatest && inSticky && evalCheck.inProse && !evalCheck.present) {
                recordStatus(card.name, evalCheck.status || 'mentioned');
                continue;
            }
        }
        recordStatus(card.name, 'present');
        markSalience(card.name, (inLatest || isUser) ? 0 : 2);
    }
    // Also keep raw names from structured summary headers even before their person card is consolidated!
    const norm = value => String(value || '').trim().toLowerCase().replace(/[\s·・•\-_.]/g, '');
    for (const rawName of stickyList) {
        const matchedCard = personCards.find(card => cardMatchesName(card, rawName));
        if (matchedCard) continue;
        const rn = norm(rawName);
        if (rn && presentNames.some(existing => {
            const en = norm(existing);
            return en === rn || (rn.length >= 2 && (en.includes(rn) || rn.includes(en)));
        })) continue;
        let activeInLatest = false;
        if (rawName.length >= 2 && departureCtx) {
            const evalRaw = evaluatePersonInProse({ name: rawName, aliases: [] }, departureCtx);
            if (evalRaw.departed || evalRaw.absent || (evalRaw.inProse && !evalRaw.present)) {
                recordStatus(rawName, evalRaw.status || 'mentioned');
                continue;
            }
            activeInLatest = Boolean(evalRaw.present || evalRaw.inProse);
        }
        recordStatus(rawName, 'present');
        markSalience(rawName, activeInLatest ? 0 : 1);
    }

    const allPresentNames = [...presentNames];
    const displayPresentNames = allPresentNames.length > 10
        ? allPresentNames
            .map((name, idx) => ({ name, idx, tier: salienceTierByName.get(name) ?? 2 }))
            .sort((a, b) => a.tier - b.tier || a.idx - b.idx)
            .slice(0, 10)
            .map(x => x.name)
        : allPresentNames;

    const nonPresentNames = [...new Set([
        ...departedNames,
        ...mentionedNames,
        ...remoteNames,
        ...flashbackNames,
        ...plannedNames,
        ...uncertainNames,
    ])].filter(name => !allPresentNames.includes(name));

    const placeCard = location ? placeCards.find(place => cardMatchesName(place, location) || location.includes(place.name) || place.name.includes(location)) || null : null;
    const placeHierarchy = placeCard ? resolvePlaceHierarchy(placeCard, placeCards) : null;
    const locationPath = placeHierarchy?.depth ? placeHierarchy.pathText : location;

    return {
        time,
        location,
        locationPath,
        placeCardId: placeCard?.id || null,
        presentNames: displayPresentNames,
        allPresentNames,
        departedNames,
        mentionedNames,
        remoteNames,
        flashbackNames,
        plannedNames,
        uncertainNames,
        nonPresentNames,
        presenceStatus,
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

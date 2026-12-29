/**
 * Lightweight Audience & Restricted-Perspective Text Redactor.
 * Extracted from `conflict-epistemic.js` so cross-App modules (`core/memory.js`,
 * `core/journal/model.js`) share the exact same epistemic guard without pulling
 * `facts/model.js` or `facts/scene-frame.js` into the extension startup closure.
 * Pure: no DOM, no host, no persistence, 0 LLM requests.
 */
import { normalizeName } from '../facts/schema.js';
import { isRestrictedPerspective, resolvePerspectivePeople } from '../shared/entity-match.js';
import {
    GENERIC_PERSON_STOP,
    INNER_THOUGHT_RE,
    UNSENT_COMM_NOUN_RE,
    groupAdjacentUnsentCommUnits,
    isSentenceUndeliveredComm,
    matchPeopleInSpan,
    parseUnsentCommRoles,
} from './unsent-comm.js';

export const PUBLIC_OUTSIDER_SENTINEL = '__ST_PUBLIC_OUTSIDER__';

const escapeRegExp = v => String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PUBLIC_ANNOUNCEMENT_RE = /(?:【公告】|全校广播|全城广播|校园广播|广播(?:中|里)?(?:公布|宣布|通知|播报)|当众(?:宣布|公布|告知|说明|宣称|揭露|澄清)|公开(?:宣布|公布|公告|通知|揭露)|向全校(?:公开)?(?:通知|宣布|公布)|张贴公告|贴出公告|公告栏|全体师生|全城皆知|众人皆知|人尽皆知|公开集会|春季集会|秋季集会|秋季音乐会|公开庆典|庙会|集市)/;
const PRIVATE_MEETING_RE = /(?:(?:在|于|躲进|关上门|反锁)[^，,。！？!?；;\n]{0,10}(?:书房|阁楼|密室|卧室|房内|房间里|内堂|里屋|屏风后|私宅|暗室|地窖)[^，,。！？!?；;\n]{0,14}(?:商量|商议|讨论|密谈|约定|计划|藏进|藏匿|藏起|低语|私语)|(?:两人|二人|独自两人)[^，,。！？!?；;\n]{0,10}(?:商量|商议|讨论|密谈|约定|计划|低语))/;
const EXCLUSIVE_DIRECTED_RE = /(?:(?:只|仅|唯独|独独|单独|仅仅)(?:当面|私下里?|悄悄地?|偷偷地?|暗中|低声|单独|亲自|口头|专门|特意)?(?:告诉|告知|转告|透露|通知|交代|叮嘱|嘱咐|说给|对|向|给|跟|与)(?:了|过)?([^，,。！？!?；;\n]{1,14})|(?:当面|私下里?|悄悄|暗中)?(?:告诉|告知|转告|通知|透露)(?:了)?([^，,。！？!?；;\n]{1,10}?)(?:一人|一个人|本人))/g;
const PRIVATE_CHANNEL_PATTERNS = [
    /(?:给|向|对)([^，,。！？!?；;\n]{1,12}?)(?:发了?|寄了?|写了?|递了?|塞了?|打了个?|打了|拨了?|传了?|留了?)(?:一?[条封张通份个])?(?:短信|微信|私信|消息|语音|邮件|电报|纸条|便条|字条|信件?|密信|电话|语音电话|视频电话)/g,
    /(?:发|寄|写|递|塞)(?:了)?(?:一?[条封张份个])?(?:短信|微信|私信|消息|语音|邮件|电报|纸条|便条|字条|信件?|密信)(?:给)([^，,。！？!?；;\n]{1,12})/g,
    /(?:发|寄|写|拟|留)(?:好了?|完了?|了)?(?:一?[条封张份个])?(?:给|向|对)([^，,。！？!?；;\n]{1,12}?)(?:的)?(?:短信|微信|私信|消息|语音|邮件|电报|纸条|便条|字条|信件?|密信)/g,
    /(?:与|和|跟)([^，,。！？!?；;\n]{1,12}?)(?:私聊|通话|通电话|打(?:了|过)?电话|发短信|发私信|传纸条)/g,
];
const SURFACE_ACTION_RE = /(?:表面上?|面上)(?=道歉|握手|和解|和好|微笑|笑笑|答应|客气|寒暄|和气|礼貌|装作|点头|应承)/g;
const WHISPER_RE = /(?:凑到|伏在|附在)([^，,。！？!?；;\n]{2,10}?)(?:耳边|耳畔)(?:低语|轻声说|悄悄说|压低声音说|说道)/g;
const PRIVATE_GUESS_RE = /([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:只|只是|仅仅|不过|暗自|心里)(?:猜到|猜测|猜想|怀疑|隐约觉得|隐约怀疑)/g;
const SURPRISE_PLAN_TARGET_RE = /(?:(?:给|为|替|对)([^，,。！？!?；;\n]{2,18}?)(?:策划|筹备|准备|安排|办|布设|设下|制造)[^，,。！？!?；;\n]{0,16}(?:惊喜|秘密派对|惊喜派对|秘密求婚|求婚惊喜|陷阱|埋伏|圈套|整蛊|恶作剧)|(?:策划|筹备|准备|安排)[^，,。！？!?；;\n]{0,10}(?:给|为|对)([^，,。！？!?；;\n]{2,18}?)(?:的)?[^，,。！？!?；;\n]{0,10}(?:惊喜|秘密派对|惊喜派对|求婚|陷阱|埋伏|圈套|整蛊|恶作剧)|\b(?:planning|preparing|organizing|arranging|setting\s+up)\s+(?:a\s+)?(?:surprise|trap|ambush|prank)[^.!?\n]{0,24}\b(?:for|against)\s+([A-Za-z]{2,20})\b)/gi;
export const SECRET_CUE_RE = /(?:【(?:秘密|只有[^】\n]{1,14}知道)】|第四面墙|上帝视角|幕后真相|的秘密|秘密|密室|私密|暗中|暗地里|暗藏|私藏|藏匿|密藏|私自|暗自|不为人知|独自知晓|偷偷|悄悄|背地里|私下里?|低声(?:讨论|商量|商议|说道|告诉|告知|转告|通知)|耳边低语|压低声音|偷听|旁听|窃听|说漏嘴|瞒着|隐瞒|隐去了?|守口如瓶|只字未提|绝口不提|闭口未提|没有透露|未透露|并未透露|(?:只|仅|唯独|独独|单独)(?:当面|私下里?|悄悄|偷偷|暗中|低声|亲自)?(?:告诉|告知|转告|通知|透露)|(?:没|未|没有|并未)(?:说|提)(?:起|及|到)?(?:去哪|地点|在哪|具体|原因|真相|时间|日期|名字|是谁|[^，,。！？!?；;\n]{0,8}(?:密码|暗语|秘密|去向|下落|时间|日期|地点|真相|原因|计划|原稿|信封|车票|钥匙))|(?:仍|还|暂|尚|却|并)?(?:没|没有|未|并未|未曾)(?:跟|和|同|向|对|给)[^，,。！？!?；;\n]{1,12}(?:提(?:起|及|过)?|说(?:起|过|明|出)?|讲(?:起|过|明)?|谈(?:起|及|过)?|聊(?:起|过)?|透露|告知|告诉|通知|打招呼|交代|透风)|趁着?[^，,。！？!?；;\n]{1,10}(?:不在|离开|外出|睡着|未归)|(?:避开|避着|绕开)[^，,。！？!?；;\n]{1,10}|(?:对|向)[^，,。！？!?；;\n]{1,10}(?:保密|隐瞒|守口如瓶|只字未提|绝口不提|闭口不谈)|不让[^，,。！？!?]{1,10}知道|绝不能让[^，,。！？!?]{1,10}(?:知道|知晓)|别让[^，,。！？!?]{1,10}(?:知道|知晓)|(?:(?:绝|决)?不(?:可|能|得|准|要)|切勿|严禁|禁止|千万别|万不可)(?:告知|告诉|通知|透露给?)|(?:(?:绝|决)?不(?:可|能|得|准|要)?|切勿|严禁|禁止)(?:向|对|给|跟)[^，,。！？!?；;\n]{1,14}(?:告知|告诉|通知|透露|提起|提及|言明|说漏|泄露)|不要告诉|绝不告诉|(?:仍|还|暂|尚)?(?:没有|未|并未|未曾)(?:告诉|告知|通知|透露给?)[^，,。！？!?]{1,10}|(?:给|为|替|对)[^，,。！？!?；;\n]{1,18}(?:策划|筹备|准备|安排|设下|布设)[^，,。！？!?；;\n]{0,16}(?:惊喜|秘密派对|惊喜派对|求婚|陷阱|埋伏|圈套|整蛊|恶作剧)|(?:策划|筹备|准备|安排)[^，,。！？!?；;\n]{0,10}(?:给|为|对)[^，,。！？!?；;\n]{1,18}(?:的)?[^，,。！？!?；;\n]{0,10}(?:惊喜|秘密派对|惊喜派对|求婚|陷阱|埋伏|圈套|整蛊|恶作剧)|故意骗[^，,。！？!?]{1,12}说|蒙在鼓里|毫不知情|不知情|并不知道|尚不知晓|不知道|一无所知|(?:并不|并没|根本不|完全不|没|不)在场|不在身边|独自[^，,。！？!?；;\n]{0,16}(?:密谋|密谈|会见|密室)|(?:只有|仅有|仅限|唯独|仅)[^，,。！？!?；;\n]{1,16}(?:知道|知晓|知情|晓得|明白|掌握|发现)|[\u4e00-\u9fa5A-Za-z]{2,8}(?:并|却|仍|还|至今|完全|根本|尚|暂)?不知(?:原因|内情|原委|真相|实情|底细|此事|详情|背后|其中|其因|(?=[，,。！？!?；;、\s*）》」』]|$))|\b(?:secretly|in\s+secret|hidden\s+from|kept\s+secret\s+from|unaware|doesn't\s+know|didn't\s+know|was\s+absent|were\s+absent|not\s+present|behind\s+[A-Za-z]{2,16}'s\s+back|met\s+[^.!?\n]{1,24}\s+alone|planning\s+(?:a\s+)?surprise)\b)/i;
const ABSENT_SCENE_RE = /(?:([\u4e00-\u9fa5A-Za-z]{2,10}?)(?:并|根本|完全|当时)?(?:不|没)在场|([\u4e00-\u9fa5A-Za-z]{2,10}?)不在身边|趁着?([\u4e00-\u9fa5A-Za-z]{2,10}?)不在(?:场|身边)?|\bwhile\s+([A-Za-z]{2,16})\s+(?:was|were|is)\s+(?:absent|away|not\s+there|asleep|unaware)\b|\b([A-Za-z]{2,16})\s+(?:was|were)\s+(?:absent|not\s+present)\b)/i;
const FOURTH_WALL_HEADER_RE = /(?:第四面墙|上帝视角|幕后真相|作者备注|剧透备忘|隐藏真相)/;

export function splitSentences(text = '') {
    return (String(text || '').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [])
        .map(s => s.trim())
        .filter(Boolean);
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

export function exactNameMatch(list, povNorm, povAliasSet = null) {
    if (!Array.isArray(list) || !povNorm) return false;
    return list.some(n => {
        const norm = normalizeName(n);
        if (!norm) return false;
        if (norm === povNorm) return true;
        return Boolean(povAliasSet && povAliasSet.has(norm));
    });
}

export function unwrapSummaryShell(raw = '') {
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
export const BULLET_ITEM_LINE_RE = /^\s*(?:[-*•·]|(?:\d{1,2})[.)、]|[①②③④⑤⑥⑦⑧⑨⑩])\s*\S/;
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

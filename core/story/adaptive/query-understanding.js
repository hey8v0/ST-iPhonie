/**
 * Phase 3C-1: Multi-Turn Query Source Separation, Topic Inheritance/Switch Detection
 * & False-Premise Defense.
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests.
 */
import { normalizeLexicalText, scrubLexicalNoise, tokenizeBm25Text } from '../vector/bm25-index.js';
import { normalizeChineseWeekdays } from '../shared/text.js';
import { analyzeTemporalQueryIntent } from '../temporal/query-intent.js';
import { cardSurfaceNames } from '../shared/entity-match.js';

const SENTENCE_SPLIT_RE = /[。！？!?；;\n]+/;
const QUOTE_SEGMENT_RE = /[「『“"]([^「」『』“”"\n]{2,140})[」』”"]/g;
const OOC_NOISE_RE = /(?:^|[\s\n])[\(（\[【]\s*(?:ooc|OOC|系统|系统提示|旁白提示|注|备注|作者注|提示|元指令|meta|system)\s*[：:][^\)）\]】]{0,260}[\)）\]】]/gi;
const META_WRITING_DIRECTIVE_RE = /[\(（\[【]\s*(?:请|麻烦|希望|帮我|要求)?[^\)）\]】]{0,40}(?:字数|文笔|视角|描写细腻|慢一点|快一点|不要抢话|不要替我|继续写|多写点|简短一点|口吻|格式|输出|回复长度|第三人称|第一人称)[^\)）\]】]{0,60}[\)）\]】]/g;
const BRACKET_STORY_DIRECTIVE_RE = /[\(（]([^\)）]{3,120})[\)）]/g;

const EXPLICIT_TOPIC_SWITCH_RE = /(?:换个话题|先不说这个|不说这个了|不提这个了|先不提这个|别提这个|不聊[^，,。！？!?\n]{0,8}了|别聊[^，,。！？!?\n]{0,8}了|别说这事|不说(?:这些|那些)?旧事|翻篇了|岔开话题|话说回来|对了[，,、\s]|顺便问|另外[，,、\s]|还有一件事|转眼来到|镜头转到|另一边[，,、\s]|回到正题|算了[，,\s]*(?:先)?(?:不提|不聊|别聊|别说|别想|去吃|去喝|先去|先回|明天再说|早点|歇|睡)|\b(?:never\s*mind|forget\s+(?:about\s+)?(?:it|that)|change\s+the\s+subject|drop\s+it|anyway[,\s]+let'?s)\b|もういいや|まあいいや|その話は(?:もう)?やめて|別の話[をに]しよう)/i;
const SCENE_SHIFT_ACTION_RE = /(?:离开|走出|转身去了|来到|推开|走进|抵达|回到|赶往|前往)[\u4e00-\u9fff]{2,10}/;
export const VERBATIM_QUOTE_RE = /(?:原话|怎么说的|怎么说来着|复述|一字不差|当时说了什么|那句话|说过什么|原句|原封不动|亲口说|字字|逐字|字样|台词|后半句|下半句|下一句|后面那句|前半句|上一句|前面那句|全句|整句话|那句原话|再(?:看|读|念|说|听)一遍|再重温|重新核对|再核对|里面刻的是什么|刻的是什么|刻着什么|刻了什么字|刻的什么(?:字)?|写的是什么|写着什么|写了什么字|写的什么(?:字)?|(?:的)?原文(?:是|怎么|[，,。！？!?\s]|$)|\b(?:exact\s+words|quote\s+the|what\s+did\s+[a-z]+\s+say|who\s+said|whispered|engraved\s+inside|second\s+half|rest\s+of\s+the\s+(?:sentence|quote|line)|full\s+quote)\b|原話|何て言った|もう一度見せて)/i;
const QUOTE_RECALL_CUE_RE = /(?:原话|说过|是谁说|哪句|这句|记得|原句|台词|讲过|写着|写的是|\b(?:said|quoted|whispered|written|told|exact\s+words|who\s+said)\b|言った|書いて|原話)/i;
const EXPLICIT_FOLLOWUP_RE = /(?:再说说|详细说说|展开讲|具体怎么回事|具体一点|再确认|你确定|刚才说的|刚刚提的|继续讲|后来怎么|然后呢|后来呢|再后来|接着呢|结果呢|最后呢|\b(?:tell\s+me\s+more|what\s+happened\s+next|what\s+happened\s+after)\b|もう一度|詳しく)/i;

const REFERENT_CORRECTION_RE = /(?:(?:我)?(?:是说|说的是|指的是)(?:另外|另一)(?:一个|个|位|名)人?|不是[他她]，?(?:我是说|是)?另(?:一个|一位|外一个|外一位)人?|换另(?:一个|一位)|问的是另(?:一个|一位)|\b(?:i\s+meant|mean|no[,\s]+)\s*the\s+other\s+(?:person|one)\b|違う[、,\s]*もう一人)/i;
const ELLIPTICAL_CONTINUATION_RE = /^(?:那)?(?:后来呢|然后呢|再后来呢|接着呢|结果呢|最后呢|再之后呢|之后呢|怎么了|怎么回事|还有吗|还有呢|为什么|为何|真的吗|是这样吗|然后怎么样了|还是老样子|又来了|这次也是吗|又是这里|和那天一样|你忘了吗|约好了的|说好了的|具体怎么开的|她原话是什么|他原话是什么|那个人是谁来着|在哪儿交接的|当初为何如此|结果怎样了|还有别的细节吗|那东西现在怎样了|那件事具体怎么回事|\b(?:what\s+did\s+(?:he|she|they)\s+say(?:\s+back\s+then)?|what\s+happened\s+(?:next|after(?:\s+that)?)|why\s+did\s+(?:he|she|they)\s+(?:do|give|hide|leave|say|take)\s+(?:it|that)(?:\s+back\s+then)?|you\s+promised|same\s+as\s+(?:that\s+day|before)|here\s+again)\b|その後どうなった(?:の)?|またここ(?:だね)?|約束した(?:よね|はず)?|あの時と同じ)[？?！!。…\s]*$/i;
const PRONOUN_FOLLOWUP_RE = /(?:他知道吗|她知道吗|他知不知|她知不知|那他呢|那她呢|他们呢|她们呢|他呢|她呢|她当时怎么说的|他当时怎么说的|她原话是什么|他原话是什么|还是原来的那个吗|还是那个吗|原来的那个|还是老样子|又来了|这次也是吗|又是这里|和那天一样|约好了的|说好了的|那[七几三五十两一]分钟|那件事|那个东西|那件东西|那东西|那个地方|那个人|那份|那封|那把|那枚|那块|那张|上次也是这样|上回也是这样|为什么又这样|怎么又这样|又这样|你明明答应过|你答应过|你不是答应过|你不是说过|你不是发誓|你忘了吗|你还记得吗|还记得吗|具体怎么开的|在哪儿交接|当初为何如此|结果怎样了|\b(?:what\s+did\s+(?:he|she|they)\s+say|what\s+happened\s+(?:next|after(?:\s+that)?)|why\s+did\s+(?:he|she|they)\s+(?:do|give|hide|leave|say|take)\s+(?:it|that)|you\s+promised)\b|その後どうなった|またここ|約束した|あの時)/i;
const PROMISE_CALLBACK_RE = /(?:答应过|承诺|发誓|立过誓|立誓|约定|约好了|说好了|欠我的|保证过|明明说|上次也是|上回也是|又这样|食言|还是老样子|这次也是吗|\bpromised\b|約束)/i;
const IMPLICIT_LOSS_OR_MEMORY_ACTION_RE = /(?:空掉|空荡|早已|旧伤|隐隐作痛|停下脚步|斑驳|摩挲|攥紧|垂眸|凝视|下意识望向|久久没有推开|\b(?:empty\s+space|touched\s+the\s+empty|old\s+scar|stared\s+at)\b)/i;
const FEMALE_PRONOUN_RE = /她(?:们|的|呢|知道|当时|后来|现在|还)?|\bshe\b|\bher\b|彼女/i;
const MALE_PRONOUN_RE = /他(?:们|的|呢|知道|当时|后来|现在|还)?|\bhe\b|\bhim\b|\bhis\b|彼/i;
const ITEM_OR_PLACE_ANAPHORA_RE = /(?:原来的那个|还是那个|那个东西|那件东西|那东西|那把|那枚|那块|那只|那封|那份|那个地方|那里|那儿|又是这里)/;

const WAIT_OR_REACTION_ONLY_RE = /^(?:[我她他])?(?:静静|默默|轻轻|微微|缓缓|只是|顺手|随手|抬头|抬起头|低头|低下头|皱眉|挑眉|抿了口茶|放下茶杯|倒了杯水|端起杯子|看着[他她你]|盯着[他她你]|等[他她你]开口|等[他她你]回答|等[他她你]说|仍然?等着[他她你]的?(?:回应|回答|回复)|沉默|没有说话|笑了笑|轻笑一声|叹了口气|点了点头|点点头|摇了摇头|摇摇头|眨了眨眼|眨眨眼|移开视线|嗯了一声|应了一声|抱臂|靠在椅背上|坐回椅子上|收起手机|擦了擦手|揉了揉眉心|笨蛋|傻瓜|……)[\u4e00-\u9fff，,、。…\s]{0,28}$/;
const ASSISTANT_CLARIFICATION_ASK_RE = /(?:哪一?[个件把枚位种条只块张封份]|指的是(?:谁|什么|哪)|具体(?:是|指的?是?)哪|你说的是哪|你是说哪|问的是哪|指哪一?[个件把枚位种条只块]|不止一[个件把枚条只块]|\b(?:which\s+one|which\s+of\s+them|do\s+you\s+mean)\b)/i;
const DAILY_GREETING_OR_CHORE_RE = /(?:早安|早上好|午安|下午好|晚上好|晚安|睡得还好|睡得好|睡觉|睡吧|吃饭|晚饭|午饭|早饭|吃什么|面条|热汤面|阳春面|混沌|馄饨|包子|豆浆|鲜肉包|喝茶|喝杯茶|泡茶|煮茶|倒茶|喝水|喝粥|喝咖啡|奶茶|排骨|时蔬|莲子羹|橘子|点心|散步|遛弯|天气|海风|起风|刮风|下雨了|雨停了|天冷|天热|保暖|添衣|加件衣|关窗|开窗|窗户关上|喝口热水|热茶|暖暖身|茶挺香|茶真香|真舒服|风景不错|挺安静|休息|歇会儿|歇一歇|辛苦了|好饿|饿了|烤点?面包|面包|吐司|洗洗睡|洗漱|晒太阳|海棠花|桂花|消消食|\b(?:good\s+morning|good\s+night|good\s+evening|sleep\s+well|breakfast|lunch|dinner|coffee|pastries|tea|soup|walk|stroll|nap|relax|peaceful\s+evening|sunny\s+afternoon|lovely\s+(?:weather|afternoon)|nice\s+day)\b|おはよう|おやすみ|朝ごはん|お昼|夕飯|ご飯|お茶|スープ|焼きパン|いい天気|休もう|静かな夜|食べに行こう|買い物)/i;
const PROGRESSION_FOLLOWUP_RE = /^(?:那)?(?:后来呢|然后呢|再后来呢|接着呢|结果呢|最后呢|再之后呢|之后呢|然后怎么样了|结果怎样了|\bwhat\s+happened\s+(?:next|after\s+that)\b|その後どうなった(?:の)?)[？?！!。…\s]*$/i;

const GENERIC_QUERY_STOP_RE = /(?:第[0-9一二三四五六七八九十百零两]+[日天夜回章幕楼次]|那[只架枚把件柄块颗串座根卷封张页本条副顶尊盏株棵朵盆个次场回天晚夜]|这[只架枚把件柄块颗串座根卷封张页本条副顶尊盏株棵朵盆个次场回天晚夜]|那我们|那你们|那他们|那她们|那咱们|那我|那你|我们|你们|他们|她们|咱们|自己|大家|安排|准备|筹备|换个话题|先不说这个|不说这个了|不提这个了|别提这个|岔开话题|话说回来|对了|顺便问|另外|还有一件事|转眼来到|镜头转到|另一边|回到正题|切回|全知视角|视角|现在|如今|目前|眼下|当前|此刻|今天|今晚|今早|今夜|明天|明早|昨晚|昨天|刚才|刚刚|这会儿|待会儿|一会儿|一会|那天|哪天|哪一天|哪些|几号|几次|几回|几件|几个|到底|究竟|分别|各自|藏在|藏着|放在|放着|在哪儿?|哪里|哪儿|去哪|哪了|什么地方|什么时候|何时|几时|多久|多长时间|多长|几久|多早|里面|内侧|背面|上面|下面|这里|那里|什么|时候|多少|是谁|哪位|归谁|在谁|谁手[里中]?|谁|保管|持有|有没有|还在|还有|好了|没好|伤势|关系|态度|下落|去向|怎么样|怎样|如何|最初|原先|原本|原来|一开始|当初|当时|当年|从头到尾|后来|最后|最终|怎么|一步步|一路|流转|转手|变化|转折|经历|中间|中途|期间|每个阶段|各阶段|完整|梳理|说清楚|为什么(?:要|会|能)?|为何(?:要|会|能)?|原因|真相|真的|是不是|能否|可以|应该|告诉|知道|知晓|听说|记得|还记得|记不记得|确认|发生|情况|事情|问题|一下|一次|一起|之前|之后|以后|以前|曾经|已经|还是|难道|明明|不是|没有|从未|根本|其实|顺便|请问|问一下|想问|话题|期限|截止时间|时间|地点|经过|结果|细节|内容|过程|下场|结局|秘密|线索|日记|暗语|暗号|约定|忌讳|忌口|遗言|原话|意思|说法|传闻|谣传|实证|\b(?:what|which|who|whom|whose|where|when|why|how|did|do|does|is|are|was|were|be|been|being|have|has|had|can|could|will|would|shall|should|may|might|the|and|for|with|from|into|onto|about|that|this|these|those|there|here|then|back|now|still|originally|next|after|before|exact|words|quote|said|say|saying|told|tell|remind|remember|happened|happen|give|gave|kept|keep|put|hide|hid|hidden|find|found|diary|library|one|other|person|me|my|your|his|her|she|he|they|them|their|it|its|we|us|our|in|on|at|to|of|by|as|or|not|no|respectively|each)\b)/gi;

const SPECIFIC_EVENT_PREDICATE_RE = /(?:拍卖会?|成交|结婚|婚礼|离婚|暗杀|谋杀|毒杀|投毒|下毒|纵火|爆炸|炸毁|抢劫|劫持|绑架|流放|处决|私奔|生下|收养|拜师|断绝|签下|签署|销毁|烧毁|砸碎|沉海|沉进|沉入|坠崖|逃往|搬去|求婚|退婚|决斗|击毙|中枪|溺水|越狱|入狱|逮捕|起诉|赔偿|赔款|悬赏|竞拍|参展|熔铸|注射|输掉|举办|驾驶|着陆|迫降|太空站?|航天|火箭|陨石|外星|飞船|星际|核潜艇|核弹|并购|拆弹|十亿|百亿|亿万|火星|月球|南极|北极|莫奈|华尔街|亚马逊|威尼斯|撒哈拉|悉尼|巴黎|伦敦|东京|\b(?:rover|heist|martian|mars|eiffel|auction|wedding|assassination|murder|submarine|merger|bomb)\b)/i;

const CJK_PARTICLES_RE = /[吗呢吧啊呀哦嘛么了着过的地得是在把被给对与和跟就都也还又却再往向从到于]/g;

const meaningful = text => String(text || '').replace(/[\s\p{P}\p{S}]/gu, '');

function uniqueStrings(list = []) {
    const out = [];
    const seen = new Set();
    for (const raw of list) {
        const s = String(raw || '').trim();
        if (!s || seen.has(s)) continue;
        seen.add(s);
        out.push(s);
    }
    return out;
}

/**
 * Strips plugin/OOC/meta-formatting noise while preserving genuine story actions, dialogue, and story directives.
 */
export function stripQueryNoise(rawText = '') {
    const raw = String(rawText || '');
    if (!raw.trim()) return { clean: '', oocRemoved: [], storyDirectives: [] };
    const oocRemoved = [];
    let text = raw.replace(OOC_NOISE_RE, match => {
        oocRemoved.push(match.trim());
        return ' ';
    });
    text = text.replace(META_WRITING_DIRECTIVE_RE, match => {
        oocRemoved.push(match.trim());
        return ' ';
    });
    const storyDirectives = [];
    text = text.replace(BRACKET_STORY_DIRECTIVE_RE, (full, inner) => {
        const trimmed = String(inner || '').trim();
        if (!trimmed) return ' ';
        // Treat non-meta parenthetical content as either action prose or story directive, keeping its meaning.
        if (/(?:让他|让她|剧情|回忆|伏笔|交代|提起|提到|记得|安排|触发|揭示|隐瞒)/.test(trimmed)) {
            storyDirectives.push(trimmed);
            return ` ${trimmed} `;
        }
        return ` ${trimmed} `;
    });
    const scrubbed = scrubLexicalNoise(text).replace(/\s+/g, ' ').trim();
    return { clean: scrubbed, oocRemoved, storyDirectives };
}

/**
 * Separates spoken dialogue (inside quotes) from action/narration prose (outside quotes)
 * WITHOUT discarding either channel.
 */
export function separateDialogueAndAction(cleanText = '') {
    const text = String(cleanText || '').trim();
    if (!text) return { dialogue: [], action: '', quotedSnippets: [] };
    const dialogue = [];
    const quotedSnippets = [];
    const actionOnly = text.replace(QUOTE_SEGMENT_RE, (_full, inner) => {
        const s = String(inner || '').trim();
        if (s) {
            dialogue.push(s);
            if (s.length >= 4) quotedSnippets.push(s);
        }
        return ' ';
    }).replace(/\s+/g, ' ').trim();
    return {
        dialogue,
        action: actionOnly,
        quotedSnippets: uniqueStrings(quotedSnippets),
    };
}

/**
 * Extracts matched fact-card entities & scene entities from text, annotated with DF-based specificity.
 */
export function extractStructuredEntities(text = '', scopedFacts = null, sceneEntities = [], lexicalIndex = null) {
    const clean = String(text || '');
    const lower = clean.toLowerCase();
    const cards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const totalDocs = Number(lexicalIndex?.stats?.().documents) || 0;
    const entities = [];
    const seen = new Set();

    const computeSpecificity = name => {
        if (!lexicalIndex || totalDocs < 10) return { df: 0, dfRatio: 0, specificity: 0.85, isHighFreq: false };
        const df = Number(lexicalIndex.termDocumentFrequency?.(name) || 0);
        const dfRatio = totalDocs > 0 ? df / totalDocs : 0;
        const isHighFreq = totalDocs >= 20 && dfRatio >= 0.35;
        const specificity = df === 0
            ? 0.9
            : Math.max(0.1, Math.min(1, 1 - Math.pow(dfRatio, 0.65)));
        return { df, dfRatio: Number(dfRatio.toFixed(3)), specificity: Number(specificity.toFixed(3)), isHighFreq };
    };

    for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        if (!card || card.kind === 'note' || !card.name) continue;
        const surfaces = cardSurfaceNames(card, { minLength: 2 });
        let matchedSurface = '';
        for (const s of surfaces) {
            if (lower.includes(s.toLowerCase())) {
                matchedSurface = s;
                break;
            }
        }
        // Relationship cards ("甲与乙") also match when both parties appear in the same utterance ("甲和乙")
        if (!matchedSurface && card.kind === 'relationship' && /[与和跟同、,，/&+]/.test(card.name)) {
            const parts = card.name.split(/[与和跟同、,，/&+\s]+/).map(p => p.trim()).filter(p => p.length >= 2);
            if (parts.length >= 2 && parts.every(p => lower.includes(p.toLowerCase()))) {
                matchedSurface = card.name;
            }
        }
        if (!matchedSurface) continue;
        const key = `${card.kind}:${card.id || card.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const stat = computeSpecificity(card.name);
        entities.push({
            id: card.id || '',
            name: card.name,
            matchedSurface,
            kind: card.kind,
            status: card.status || 'active',
            pinned: !!card.pinned,
            floors: Array.isArray(card.floors) ? card.floors.filter(Number.isInteger) : [],
            ...stat,
        });
    }

    for (const rawName of Array.isArray(sceneEntities) ? sceneEntities : []) {
        const name = String(rawName || '').trim();
        if (name.length < 2 || !lower.includes(name.toLowerCase())) continue;
        if (entities.some(e => e.name.toLowerCase() === name.toLowerCase() || e.matchedSurface.toLowerCase() === name.toLowerCase())) continue;
        const stat = computeSpecificity(name);
        entities.push({
            id: '',
            name,
            matchedSurface: name,
            kind: 'scene',
            status: 'active',
            pinned: false,
            floors: [],
            ...stat,
        });
    }

    return entities;
}

/**
 * Strips a negated "I'm not asking X; I'm asking Y" clause so X cannot hijack temporal intent or query terms,
 * while preserving any concrete entity names mentioned ONLY in X so pronouns like "它/it" in Y remain anchored.
 */
function stripNegatedClause(cleanText = '', scopedFacts = null, sceneEntities = [], lexicalIndex = null) {
    const text = String(cleanText || '').trim();
    if (!text) return { text, strippedNegation: false, carriedEntities: [] };
    const patterns = [
        /^[\s\S]{0,24}?(?:我)?(?:不是|并非|别|不要)(?:要)?(?:问|告诉我|说)([^。！？!?\n]{2,48}?)[，,。；;]\s*(?:而是|我是问|我问的是|我只想知道|我是在问|请?告诉我|是问|而是问|只想知道)(.+)$/,
        /^[\s\S]{0,20}?\b(?:i'?m|i\s+am)\s+not\s+asking\s+([^.?!\n]{2,70}?)[.,;]\s*(?:i'?m\s+asking|i\s+am\s+asking|i\s+want\s+to\s+know|tell\s+me)\s+(.+)$/i,
        /^([^。！？\n]{2,40}?)(?:じゃなくて|ではなく)[、,\s]*(.+)$/,
    ];
    for (const re of patterns) {
        const m = text.match(re);
        if (!m) continue;
        const negatedPart = String(m[1] || '').trim();
        const positivePart = String(m[2] || '').trim();
        if (meaningful(positivePart).length < 3) continue;
        // Carry forward concrete entity names mentioned in the negated clause when not already repeated in the positive clause!
        const negEntities = extractStructuredEntities(negatedPart, scopedFacts, sceneEntities, lexicalIndex);
        const posLower = positivePart.toLowerCase();
        const missingEnts = negEntities.filter(e => !posLower.includes(e.name.toLowerCase()));
        const carryNames = missingEnts.map(e => e.name);
        // Also carry concrete non-stop CJK/Latin noun phrases (e.g. "银链", "silver locket") if no card matched
        if (!carryNames.length) {
            const nounMatch = negatedPart.match(/(?:[\u4e00-\u9fff]{2,6}(?:项链|印章|银镜|短匕|怀表|玉佩|令箭|玉笛|钥匙|指南针|locket|compass|ring|seal|key))|\b(?:silver|brass|gold|jade|bronze|amber)\s+[a-z]{3,14}\b/i);
            if (nounMatch && !posLower.includes(nounMatch[0].toLowerCase())) {
                carryNames.push(nounMatch[0]);
            }
        }
        const effective = carryNames.length ? `${carryNames.join(' ')} ${positivePart}` : positivePart;
        return { text: effective.trim(), strippedNegation: true, carriedEntities: negEntities };
    }
    const dismissMatch = text.match(/^[^。！？!?\n]{1,40}?(?:的事|这事|那事|话题)?(?:先)?(?:不提了|别提了|先不提|别再提了|先放一边|翻篇了|跳过)[，,。；;\s]*(?:(?:换个话题|聊点别的|说点别的|先不说这个|不说这个了|不聊这个了)[，,。；;\s]*)?(.+)$/);
    if (dismissMatch) {
        const rest = String(dismissMatch[1] || '').trim();
        if (meaningful(rest).length >= 3) {
            return { text: rest, strippedNegation: true, carriedEntities: [], topicDismissed: true };
        }
    }
    return { text, strippedNegation: false, carriedEntities: [], topicDismissed: false };
}

/**
 * Splits a multi-question OR coordinated multi-event turn ("A 和 B 分别是什么？" / "A、B 这两处线索")
 * into distinct focused sub-queries so neither event dilutes the other's BM25 score below threshold.
 */
function extractDistinctQuestions(cleanText = '') {
    const raw = String(cleanText || '').trim();
    const parts = raw
        .split(SENTENCE_SPLIT_RE)
        .map(s => s.trim())
        .filter(s => meaningful(s).length >= 3);
    const questions = [];
    if (parts.length >= 2) {
        for (const part of parts) {
            if (/[?？]$/.test(part) || /(?:吗|呢|谁|哪|什么|怎么|为何|为什么|多少|几时|何时|是不是|有没有|还记得|原话|下落|真相|在哪|还有|另外)/.test(part)) {
                questions.push(part);
            }
        }
        if (questions.length >= 2) return uniqueStrings(questions).slice(0, 4);
    }
    // Single-sentence coordinated multi-event split: "A 和/以及/还有/、 B 分别..."
    const trimmedRaw = raw.replace(/[。！？!?.]+$/, '').trim();
    const coordMatch = trimmedRaw.match(/^(?:把|请核对|核对一下|查一下|之前)?\s*([^，,。！？!?\n]{4,28}?)\s*(?:和|以及|还有|、)\s*([^，,。！？!?\n]{4,36})$/);
    if (coordMatch) {
        const left = coordMatch[1].replace(/^(?:关于|把|请核对|核对一下|之前)/, '').trim();
        const right = coordMatch[2].replace(/(?:分别|各自|这两处线索|两处线索|都调出来|都说一下|怎么记的|到底怎么回事|究竟怎么回事|怎么回事|是什么情况|是什么|在哪儿?|哪里|是谁|什么时候).*$/, '').trim();
        if (meaningful(left).length >= 4 && meaningful(right).length >= 4 && left !== right) {
            return uniqueStrings([left, right]);
        }
    }
    // Multi-clause comma-joined coordinated question ("A是谁写的，以及B何时封山？" / "A开启方式，以及B落到谁手里？")
    const commaCoord = raw.split(/[，,]\s*(?:以及|还有|另外)\s*/).map(s => s.trim()).filter(s => meaningful(s).length >= 4);
    if (commaCoord.length >= 2) {
        return uniqueStrings(commaCoord).slice(0, 3);
    }
    return [];
}

/**
 * Extracts concrete non-entity predicate/event terms from a query (used for false-premise checking
 * and topic-overlap comparison).
 */
export function extractConcretePredicateTerms(queryText = '', entityNames = []) {
    let residual = normalizeChineseWeekdays(queryText).toLowerCase();
    const sortedNames = [...new Set((entityNames || []).map(n => String(n || '').trim().toLowerCase()).filter(n => n.length >= 2))]
        .sort((a, b) => b.length - a.length);
    for (const name of sortedNames) {
        residual = residual.replaceAll(name, ' ');
    }
    const protectedHe = [];
    residual = residual
        .replace(/(?:缓|平|温|柔|附|调|暖|唱)和|和(?:好|解|平|气|睦|约|谈)/g, match => {
            const idx = protectedHe.length;
            protectedHe.push(match);
            return `\u0001H${idx}\u0001`;
        })
        .replace(GENERIC_QUERY_STOP_RE, ' ')
        .replace(/[你我他她它]/g, ' ')
        .replace(/[\s\p{P}\p{S}]+/gu, ' ')
        .replace(CJK_PARTICLES_RE, ' ')
        .replace(/\u0001H(\d+)\u0001/g, (_m, idx) => protectedHe[Number(idx)] || '')
        .trim();
    if (!residual) return { terms: [], hasSpecificEventAssertion: false };

    const hasSpecificEventAssertion = SPECIFIC_EVENT_PREDICATE_RE.test(residual);
    const terms = [];
    const seen = new Set();
    for (const seg of residual.split(/\s+/)) {
        if (/^[a-z0-9][a-z0-9_-]{2,}$/i.test(seg)) {
            if (!seen.has(seg)) { seen.add(seg); terms.push(seg); }
        } else if (/^[\u4e00-\u9fff]{2,}$/.test(seg)) {
            if (seg.length <= 4) {
                if (!seen.has(seg)) { seen.add(seg); terms.push(seg); }
            }
            for (let i = 0; i <= seg.length - 2; i += 2) {
                const bg = seg.slice(i, i + 2);
                if (!seen.has(bg)) { seen.add(bg); terms.push(bg); }
            }
            if (seg.length >= 3 && seg.length % 2 === 1) {
                const tail = seg.slice(-2);
                if (!seen.has(tail)) { seen.add(tail); terms.push(tail); }
            }
        }
    }
    return { terms, hasSpecificEventAssertion };
}

function lexicalOverlapRatio(textA, textB) {
    const toksA = new Set(tokenizeBm25Text(textA || '', { scrub: true, includeShortUnigrams: false }));
    const toksB = new Set(tokenizeBm25Text(textB || '', { scrub: true, includeShortUnigrams: false }));
    if (!toksA.size || !toksB.size) return 0;
    let shared = 0;
    for (const t of toksA) if (toksB.has(t)) shared++;
    return shared / Math.min(toksA.size, toksB.size);
}

/**
 * Resolves multi-turn topic inheritance for elliptical/pronoun follow-ups and detects topic/character/scene switches.
 */
const RELATIVE_CALENDAR_FILLER_RE = /^(?:下周|上周|这周|本周|下个月|上个月|这个月|今年|去年|明年|前年|后年|周末|平日|日常)$/;
const LATIN_STOP_WORD_RE = /^(?:the|and|for|with|from|into|onto|about|that|this|these|those|there|here|then|back|now|still|what|which|who|whom|whose|where|when|why|how|did|does|was|were|have|has|had|can|could|will|would|should|may|might|you|your|yours|she|her|hers|him|his|they|them|their|its|our|ours|not|are|but|out|all|one|two|too|very|just|really|already|again|before|after|long|work|made|did)$/i;

/**
 * Collapses overlapping CJK/Latin predicate tokens into independent maximal roots (e.g.
 * ["红围巾","红围","围巾"] -> ["红围巾"]) so novelty & false-premise checks measure distinct concepts.
 */
export function collapsePredicateRoots(terms = []) {
    const clean = [...new Set((Array.isArray(terms) ? terms : []).map(t => String(t || '').trim().toLowerCase()).filter(t => t.length >= 2))]
        .sort((a, b) => b.length - a.length);
    const roots = [];
    for (const t of clean) {
        if (roots.some(r => r.includes(t))) continue;
        roots.push(t);
    }
    return roots;
}

/**
 * Corpus-driven structural novelty analysis for distinguishing true elliptical follow-ups
 * from self-contained new subjects/objects or short questions introducing unseen premises.
 */
function analyzeQueryNovelty(primaryClean = '', primaryEntities = [], recentTexts = [], lexicalIndex = null) {
    const clean = String(primaryClean || '').trim();
    const recentNorm = normalizeLexicalText((Array.isArray(recentTexts) ? recentTexts : []).filter(Boolean).join('\n'));
    const entityNames = (Array.isArray(primaryEntities) ? primaryEntities : []).map(e => e.name);
    const predInfo = extractConcretePredicateTerms(clean, entityNames);
    const allRoots = collapsePredicateRoots(predInfo.terms);
    const totalDocs = Number(lexicalIndex?.stats?.().documents) || 0;
    const hasCorpus = Boolean(lexicalIndex && totalDocs >= 5 && typeof lexicalIndex.termDocumentFrequency === 'function');

    const rootInText = (root, hay) => {
        if (!hay || !root) return false;
        if (hay.includes(root)) return true;
        if (root.length >= 3 && /^[\u4e00-\u9fff]+$/.test(root)) {
            for (let i = 0; i <= root.length - 2; i += 1) {
                if (hay.includes(root.slice(i, i + 2))) return true;
            }
        }
        return false;
    };
    const rootInCorpus = root => {
        if (!hasCorpus) return true;
        const norm = normalizeLexicalText(root);
        if (!norm) return true;
        if (Number(lexicalIndex.termDocumentFrequency(norm) || 0) > 0) return true;
        if (typeof lexicalIndex.hasSubstringMatch === 'function' && lexicalIndex.hasSubstringMatch(norm)) return true;
        return false;
    };

    const unseenRoots = [];
    const novelGroundedRoots = [];
    for (const root of allRoots) {
        if (RELATIVE_CALENDAR_FILLER_RE.test(root)) continue;
        if (rootInText(root, recentNorm)) continue;
        if (hasCorpus && !rootInCorpus(root)) {
            unseenRoots.push(root);
        } else {
            novelGroundedRoots.push(root);
        }
    }

    // Detect novel Latin/ASCII proper tokens (e.g. "Kuroha", "Mary") not mentioned in recent visible context
    const novelProperNames = [];
    for (const m of clean.matchAll(/\b([A-Za-z][A-Za-z0-9_-]{2,})\b/g)) {
        const tok = String(m[1] || '');
        const low = tok.toLowerCase();
        if (LATIN_STOP_WORD_RE.test(low)) continue;
        if (recentNorm.includes(low)) continue;
        if (!novelProperNames.includes(low)) novelProperNames.push(low);
    }

    // Detect explicitly qualified demonstrative references ("X送我的那枚银色戒指" / "那封蓝信封")
    // where the modifier or head noun attached to the demonstrative is ABSENT from recent context.
    let qualifiedNewDemonstrative = false;
    for (const m of clean.matchAll(/(?:([A-Za-z]{2,16}|[\u4e00-\u9fff]{2,6})(?:送|给|留|借|买|写|刻|做|藏)[^，,。！？!?\n]{0,6})?(?:那|这)(?:枚|把|架|封|份|本|张|支|只|件|块|串|幅|盒|盏|株|棵|朵|盆|条)([^\s，,。！？!?;；：:呢吗吧啊呀后来怎么是在]{2,8})?/g)) {
        const owner = String(m[1] || '').trim().toLowerCase();
        const noun = String(m[2] || '').trim().toLowerCase();
        if (owner && !/^(?:以前|之前|当初|当年|当时|后来|刚才|刚刚|曾经|原来|最初|最后)$/.test(owner) && !recentNorm.includes(owner)) {
            qualifiedNewDemonstrative = true;
            break;
        }
        if (noun && noun.length >= 2 && !/^(?:东西|事情|地方|时候|个人|家伙|时候|后来|怎么|原话|原文|里面|内侧|背面)$/.test(noun)) {
            // Check whether noun (or its leading qualifier like "银色" in "银色戒指") is genuinely absent from recent context
            const prefix = noun.length >= 4 ? noun.slice(0, 2) : noun;
            if (!recentNorm.includes(noun) && !recentNorm.includes(prefix)) {
                qualifiedNewDemonstrative = true;
                break;
            }
        }
    }

    return {
        allRoots,
        unseenRoots,
        novelGroundedRoots,
        novelProperNames,
        qualifiedNewDemonstrative,
        hasSpecificEventAssertion: predInfo.hasSpecificEventAssertion,
    };
}

function resolveMultiTurnTopic({
    primaryClean,
    primaryEntities,
    earlierUserClean,
    recentAssistantClean,
    olderContextTurns,
    scopedFacts,
    sceneEntities,
    lexicalIndex,
    disableTopicInheritance = false,
}) {
    const result = {
        inherited: false,
        triggerPhrase: '',
        inheritedEntities: [],
        inheritedTopicText: '',
        sourceRole: '',
        topicSwitched: false,
        topicSwitchReason: '',
        earlierUserDetached: false,
        earlierQuestionPreserved: '',
        contextWeight: 0.45,
        earlierUserWeight: 0.35,
    };

    if (!primaryClean) return result;

    // 1. Check whether newest user turn is purely a waiting/reaction action following an unanswered earlier user question.
    const latestEarlierUser = earlierUserClean.length ? earlierUserClean[earlierUserClean.length - 1] : '';
    const earlierHasQuestion = Boolean(
        latestEarlierUser
        && (/[?？]/.test(latestEarlierUser) || /(?:吗|呢|什么|哪里|谁|为什么|怎么|记得|真相|下落)/.test(latestEarlierUser)),
    );
    const primaryIsAmbientReaction = WAIT_OR_REACTION_ONLY_RE.test(primaryClean)
        && primaryEntities.every(e => e.isHighFreq)
        && !/[?？]/.test(primaryClean);
    if (earlierHasQuestion && primaryIsAmbientReaction) {
        result.earlierQuestionPreserved = latestEarlierUser;
        result.earlierUserWeight = 0.95;
        result.contextWeight = 0.35;
        return result;
    }

    // 2. Detect explicit topic/character/scene switch!
    const assistantEntities = recentAssistantClean
        ? extractStructuredEntities(recentAssistantClean, scopedFacts, sceneEntities, lexicalIndex)
        : [];
    const earlierUserEntities = latestEarlierUser
        ? extractStructuredEntities(latestEarlierUser, scopedFacts, sceneEntities, lexicalIndex)
        : [];
    const primaryEntityNames = new Set(primaryEntities.map(e => e.name));
    const assistantEntityNames = new Set(assistantEntities.map(e => e.name));
    const earlierUserEntityNames = new Set(earlierUserEntities.map(e => e.name));

    const hasExplicitSwitch = EXPLICIT_TOPIC_SWITCH_RE.test(primaryClean);

    // Phase C (C-01): Multi-turn clarification reply — when the immediately preceding assistant turn asked
    // "你说的是哪一个？" / "具体是哪一件？" and the user supplies a concise identifying feature ("刻有三道横线的那个。"),
    // preserve the prior unanswered question's intent WITHOUT marking a topic switch and WITHOUT diluting the new feature clue!
    const assistantAskedClarification = Boolean(
        recentAssistantClean
        && ASSISTANT_CLARIFICATION_ASK_RE.test(recentAssistantClean)
        && (/[?？]/.test(recentAssistantClean) || /(?:哪一?[个件把枚位种条只块]|不止一)/.test(recentAssistantClean)),
    );
    const CLARIFY_ABANDON_RE = /^(?:算了|算了吧|还是算了|罢了|没事了?|不用了?|不问了?|别问了?|忘了它|换一个)(?:[，,。！？!?\s]|$)/;
    const isAbandoningClarification = CLARIFY_ABANDON_RE.test(primaryClean);
    const isFreshStandaloneQuestion = Boolean(
        /[?？]/.test(primaryClean)
        && (
            /(?:什么|哪儿|哪里|何时|几时|多少|为什么|为何|怎么了|颜色|名字|是谁)/.test(primaryClean)
            || primaryEntities.some(e => !e.isHighFreq && !assistantEntityNames.has(e.name))
        ),
    );
    if (isAbandoningClarification) {
        result.topicSwitched = true;
        result.topicSwitchReason = 'explicit_switch';
        result.contextWeight = 0;
        return result;
    }
    if (!disableTopicInheritance && assistantAskedClarification && !hasExplicitSwitch
        && !isFreshStandaloneQuestion
        && !DAILY_GREETING_OR_CHORE_RE.test(primaryClean)
        && !WAIT_OR_REACTION_ONLY_RE.test(primaryClean)
        && meaningful(primaryClean).length >= 2 && meaningful(primaryClean).length <= 32) {
        const priorCandidates = [
            ...(latestEarlierUser ? [latestEarlierUser] : []),
            ...(Array.isArray(olderContextTurns) ? olderContextTurns.slice(-2).reverse() : []),
        ].filter(Boolean);
        const priorQuestion = priorCandidates.find(line =>
            /[?？]/.test(line)
            || /(?:谁|哪|什么|怎么|收着|拿着|保管|手里|下落|去向|在哪|归谁|给谁)/.test(line),
        ) || '';
        if (priorQuestion) {
            result.inherited = true;
            result.triggerPhrase = '澄清补充';
            result.inheritedTopicText = priorQuestion.slice(0, 140);
            result.sourceRole = 'clarification_reply';
            result.contextWeight = 0.25;
            return result;
        }
    }

    const hasDistinctNewEntity = primaryEntities.some(e => !e.isHighFreq && !assistantEntityNames.has(e.name));
    const sharesEntityWithAssistant = primaryEntities.some(e => assistantEntityNames.has(e.name));
    const overlapWithAssistant = recentAssistantClean ? lexicalOverlapRatio(primaryClean, recentAssistantClean) : 0;
    const recentTopicTexts = [
        recentAssistantClean,
        ...earlierUserClean.slice(-1),
        ...olderContextTurns.slice(-2),
    ].filter(Boolean);
    const novelty = analyzeQueryNovelty(primaryClean, primaryEntities, recentTopicTexts, lexicalIndex);
    // Explicit new subject/object/event (e.g. "以前Kuroha送我的那枚银色戒指后来怎么了？" or
    // "谢明今年生日送我的礼物刻了什么？") overrides bare classifier anaphora ("那枚", "刻了")!
    const introducesSelfContainedNewTarget = !sharesEntityWithAssistant && overlapWithAssistant < 0.15 && (
        novelty.qualifiedNewDemonstrative
        || (novelty.novelProperNames.length >= 1 && (novelty.novelGroundedRoots.length >= 1 || novelty.unseenRoots.length >= 1 || meaningful(primaryClean).length >= 10))
        || novelty.novelGroundedRoots.length >= 2
    );
    const isElliptical = !introducesSelfContainedNewTarget
        && (ELLIPTICAL_CONTINUATION_RE.test(primaryClean) || PRONOUN_FOLLOWUP_RE.test(primaryClean));

    if (hasExplicitSwitch) {
        result.topicSwitched = true;
        result.topicSwitchReason = 'explicit_switch';
        result.contextWeight = 0;
    } else if (introducesSelfContainedNewTarget && !REFERENT_CORRECTION_RE.test(primaryClean)) {
        result.topicSwitched = true;
        result.topicSwitchReason = novelty.novelProperNames.length ? 'character_shift' : 'entity_shift';
        result.contextWeight = 0;
    } else if (!isElliptical && hasDistinctNewEntity && !sharesEntityWithAssistant && overlapWithAssistant < 0.12 && assistantEntities.length > 0) {
        result.topicSwitched = true;
        result.topicSwitchReason = primaryEntities.some(e => e.kind === 'place') ? 'scene_shift'
            : primaryEntities.some(e => e.kind === 'person') ? 'character_shift' : 'entity_shift';
        result.contextWeight = 0;
    } else if (!isElliptical && SCENE_SHIFT_ACTION_RE.test(primaryClean) && overlapWithAssistant < 0.08 && meaningful(primaryClean).length >= 10) {
        result.topicSwitched = true;
        result.topicSwitchReason = 'scene_shift';
        result.contextWeight = 0.12;
    }

    // Check consecutive user messages: detach unrelated earlier user action/chatter when newest user turn asks a distinct question!
    if (latestEarlierUser && !isElliptical) {
        const sharesWithEarlier = primaryEntities.some(e => earlierUserEntityNames.has(e.name));
        const overlapWithEarlier = lexicalOverlapRatio(primaryClean, latestEarlierUser);
        if ((hasExplicitSwitch || introducesSelfContainedNewTarget || (!sharesWithEarlier && overlapWithEarlier < 0.12)) && meaningful(primaryClean).length >= 6) {
            result.earlierUserDetached = true;
            result.earlierUserWeight = 0;
        }
    }

    if (disableTopicInheritance || result.topicSwitched) return result;

    // 3. Multi-turn Topic Inheritance for referent-correction, elliptical/pronoun/promise follow-ups, & implicit hooks!
    // Never treat ordinary daily greeting/meal/sleep questions ("早安，睡得还好吗？") OR short questions introducing
    // corpus-unseen new facts/premises ("我们约过下周去滑雪吗？", "你送过我红围巾吗？", "那是陈医生给你的吗？")
    // as elliptical follow-ups that should silently inherit the previous scene's artifact!
    const isReferentCorrection = REFERENT_CORRECTION_RE.test(primaryClean);
    const introducesUnseenPremise = !isReferentCorrection && (
        novelty.unseenRoots.length >= 1
        || novelty.hasSpecificEventAssertion
    );
    if (introducesUnseenPremise) {
        return result;
    }
    const isImplicitLossAction = IMPLICIT_LOSS_OR_MEMORY_ACTION_RE.test(primaryClean) && primaryEntities.length === 0;
    const triggerMatch = primaryClean.match(REFERENT_CORRECTION_RE)
        || primaryClean.match(PRONOUN_FOLLOWUP_RE)
        || primaryClean.match(ELLIPTICAL_CONTINUATION_RE);
    const hasUnderspecifiedQuestionCue = /(?:谁|哪|什么|怎么|为什么|为何|多久|多长|何时|真的|后来|然后|结果|呢|原话|原文|细节|开|交接|刻|写|种|藏|放)/.test(primaryClean);
    const isShortNonDailyQuestion = !DAILY_GREETING_OR_CHORE_RE.test(primaryClean)
        && meaningful(primaryClean).length <= 12
        && /[?？]$/.test(primaryClean)
        && primaryEntities.length === 0
        && novelty.novelGroundedRoots.length <= 1
        && hasUnderspecifiedQuestionCue;
    if (!triggerMatch && !isShortNonDailyQuestion && !isImplicitLossAction) {
        return result;
    }

    const triggerPhrase = triggerMatch ? triggerMatch[0] : (isImplicitLossAction ? '隐式动作衔接' : primaryClean);
    const wantsItemOrPlace = ITEM_OR_PLACE_ANAPHORA_RE.test(primaryClean);
    const wantsPromise = PROMISE_CALLBACK_RE.test(primaryClean);
    const wantsPerson = isReferentCorrection || FEMALE_PRONOUN_RE.test(primaryClean) || MALE_PRONOUN_RE.test(primaryClean);

    // Search backwards across recent turns (earlier user -> recent assistant -> older context turns) for substantive topic anchors.
    const candidateTurns = [
        ...(recentAssistantClean ? [{ role: 'assistant', text: recentAssistantClean }] : []),
        ...earlierUserClean.slice().reverse().map(t => ({ role: 'user', text: t })),
        ...olderContextTurns.slice().reverse().map(t => ({ role: 'context', text: t })),
    ].filter(item => meaningful(item.text).length >= 4);

    let chosenEntities = [];
    let chosenTopicText = '';
    let chosenRole = '';

    // Special handling for Pattern C referent correction ("我是说另外一个人" / "I meant the other person" / "違う、もう一人"):
    // Find ALL person entities in recent turns (in appearance order) and rotate AWAY from the first-mentioned person
    // to the OTHER person(s) and their corresponding clause!
    if (isReferentCorrection) {
        const orderedPeople = [];
        const seenP = new Set();
        for (const turn of candidateTurns) {
            const turnEnts = extractStructuredEntities(turn.text, scopedFacts, sceneEntities, lexicalIndex)
                .filter(e => e.kind === 'person');
            const lowerTurn = turn.text.toLowerCase();
            turnEnts.sort((a, b) => lowerTurn.indexOf(a.matchedSurface.toLowerCase()) - lowerTurn.indexOf(b.matchedSurface.toLowerCase()));
            for (const p of turnEnts) {
                if (!seenP.has(p.name)) {
                    seenP.add(p.name);
                    orderedPeople.push({ entity: p, turn });
                }
            }
        }
        if (orderedPeople.length >= 2) {
            const alt = orderedPeople[1];
            chosenEntities = [alt.entity];
            // Extract the specific clause mentioning the alternative person (e.g. "而林雾低声提醒别让周掌柜看见")
            const clauses = alt.turn.text.split(/[，,。；;！？!?\n]+/).map(s => s.trim()).filter(Boolean);
            const altClauses = clauses.filter(c => c.toLowerCase().includes(alt.entity.matchedSurface.toLowerCase()));
            chosenTopicText = (altClauses.join('，') || alt.turn.text).slice(0, 140);
            chosenRole = alt.turn.role;
        }
    }

    if (!chosenEntities.length && !chosenTopicText) {
        // Guard: when the immediately preceding user/assistant exchange was pure daily/ambient chatter
        // with NO structured entities and NO historical pointers, STOP walking further back past the daily
        // chatter boundary into unrelated background narration or old promise cards!
        const lastEarlierUserText = Array.isArray(earlierUserClean) && earlierUserClean.length
            ? String(earlierUserClean[earlierUserClean.length - 1] || '')
            : '';
        const prevTurnBeforeAssistant = !lastEarlierUserText && Array.isArray(olderContextTurns) && olderContextTurns.length
            ? String(olderContextTurns[olderContextTurns.length - 1] || '')
            : '';
        const immediatePriorUser = lastEarlierUserText || prevTurnBeforeAssistant;
        const isPureDailyTurn = txt => {
            const s = String(txt || '').trim();
            if (!s) return false;
            if (extractStructuredEntities(s, scopedFacts, sceneEntities, lexicalIndex).length > 0) return false;
            if (/(?:约定|承诺|发誓|秘密|真相|原话|线索|当年|当初|那天|那晚|之前说过)/.test(s)) return false;
            return DAILY_GREETING_OR_CHORE_RE.test(s) || meaningful(s).length <= 10;
        };
        const immediatelyPrecededByDailyChatter = Boolean(
            (immediatePriorUser
                && DAILY_GREETING_OR_CHORE_RE.test(immediatePriorUser)
                && !extractStructuredEntities(immediatePriorUser, scopedFacts, sceneEntities, lexicalIndex).length
                && (!recentAssistantClean || isPureDailyTurn(recentAssistantClean)))
            || (recentAssistantClean
                && DAILY_GREETING_OR_CHORE_RE.test(recentAssistantClean)
                && !extractStructuredEntities(recentAssistantClean, scopedFacts, sceneEntities, lexicalIndex).length
                && (!immediatePriorUser || isPureDailyTurn(immediatePriorUser))),
        );
        if (immediatelyPrecededByDailyChatter) {
            return result;
        }

        // Search earlier user first (preserves original topic focus), then assistant, then older turns,
        // stopping immediately upon hitting a pure daily-chatter boundary so generic callbacks never
        // tunnel past a daily meal/tea/greeting reset into unrelated older turns!
        const rawStdTurns = [
            ...earlierUserClean.slice().reverse().map(t => ({ role: 'user', text: t })),
            ...(recentAssistantClean ? [{ role: 'assistant', text: recentAssistantClean }] : []),
            ...olderContextTurns.slice().reverse().map(t => ({ role: 'context', text: t })),
        ].filter(item => meaningful(item.text).length >= 4);
        const stdTurns = [];
        for (const turn of rawStdTurns) {
            if (DAILY_GREETING_OR_CHORE_RE.test(turn.text)
                && !extractStructuredEntities(turn.text, scopedFacts, sceneEntities, lexicalIndex).length
                && !/(?:约定|承诺|发誓|秘密|真相|原话|线索)/.test(turn.text)) {
                break;
            }
            stdTurns.push(turn);
        }
        let fallbackEntities = [];
        let fallbackTopicText = '';
        let fallbackRole = '';
        const extractClassifierObject = txt => {
            const m = String(txt || '').match(/(?:那|这)(?:枚|把|架|封|份|本|张|支|只|件|块|串|幅|盒|盏|株|棵|朵|盆|瓶|罐|箱|包)([^\s，,。！？!?;；：:"'「」『』“”说写藏放留给被是的里上下中内外旁边缘了着过吗呢吧啊呀拿递打开关看听问回找来去]{2,6})/);
            return m && m[1] ? String(m[1]).trim() : '';
        };
        const hasGroundedRareOrObject = txt => {
            const s = String(txt || '').trim();
            if (!s) return false;
            if (extractStructuredEntities(s, scopedFacts, sceneEntities, lexicalIndex).length > 0) return true;
            if (extractClassifierObject(s)) return true;
            if (!lexicalIndex?.termDocumentFrequency) return false;
            const totalDocs = Number(lexicalIndex.stats?.().documents) || 0;
            if (totalDocs <= 0) return false;
            const maxRareDf = totalDocs <= 15 ? 2 : Math.max(3, Math.floor(totalDocs * 0.07));
            const pred = extractConcretePredicateTerms(s, []);
            return (pred.terms || []).some(t => t.length >= 2 && Number(lexicalIndex.termDocumentFrequency(t) || 0) >= 1 && Number(lexicalIndex.termDocumentFrequency(t) || 0) <= maxRareDf);
        };
        const isPureWaitingOrReaction = txt => {
            const s = String(txt || '').trim();
            if (!s) return true;
            if (WAIT_OR_REACTION_ONLY_RE.test(s) || ELLIPTICAL_CONTINUATION_RE.test(s)) return true;
            if (/[?？]$/.test(s) && meaningful(s).length <= 10 && !hasGroundedRareOrObject(s)) return true;
            return meaningful(s).length <= 6 && !hasGroundedRareOrObject(s);
        };
        // Search immediate assistant reply FIRST when the user asks a direct anaphoric/detail question
        // (e.g. assistant holds up a ring -> user asks "what's engraved inside?"), while still checking
        // earlier user turns right behind it so multi-turn user follow-ups stay intact.
        const orderedTurns = wantsItemOrPlace || /(?:里面|内侧|背面|刻|写|多久|多长|这株|它)/.test(primaryClean)
            ? [
                ...(recentAssistantClean ? [{ role: 'assistant', text: recentAssistantClean }] : []),
                ...earlierUserClean.slice().reverse().map(t => ({ role: 'user', text: t })),
                ...olderContextTurns.slice().reverse().map(t => ({ role: 'context', text: t })),
            ].filter(item => meaningful(item.text).length >= 4 && !(DAILY_GREETING_OR_CHORE_RE.test(item.text) && !extractStructuredEntities(item.text, scopedFacts, sceneEntities, lexicalIndex).length))
            : stdTurns;
        for (const turn of orderedTurns) {
            const turnEntities = extractStructuredEntities(turn.text, scopedFacts, sceneEntities, lexicalIndex);
            let picked = turnEntities;
            let matchedPreferredKind = true;
            if (wantsItemOrPlace) {
                const ip = turnEntities.filter(e => e.kind === 'item' || e.kind === 'place');
                if (ip.length) picked = ip;
                else matchedPreferredKind = false;
            } else if (wantsPerson) {
                const people = turnEntities.filter(e => e.kind === 'person' || e.kind === 'relationship');
                if (people.length) picked = people;
                else matchedPreferredKind = false;
            }
            if (picked.length) {
                const kindRank = k => (k === 'item' || k === 'thread' || k === 'relationship' ? 0 : (k === 'place' ? 1 : 2));
                const specific = picked.filter(e => !e.isHighFreq);
                const pool = (specific.length ? specific : picked)
                    .slice()
                    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || (b.specificity || 0) - (a.specificity || 0));
                if (matchedPreferredKind) {
                    chosenEntities = pool.slice(0, 3);
                    chosenTopicText = turn.text.slice(0, 140);
                    chosenRole = turn.role;
                    break;
                } else if (!fallbackEntities.length) {
                    fallbackEntities = pool.slice(0, 3);
                    fallbackTopicText = turn.text.slice(0, 140);
                    fallbackRole = turn.role;
                }
            }
            const clsObj = extractClassifierObject(turn.text);
            if (clsObj && !fallbackTopicText) {
                fallbackTopicText = turn.text.slice(0, 140);
                fallbackRole = turn.role;
            }
            if (!fallbackTopicText && meaningful(turn.text).length >= 6 && !isPureWaitingOrReaction(turn.text) && !DAILY_GREETING_OR_CHORE_RE.test(turn.text)) {
                fallbackTopicText = turn.text.slice(0, 140);
                fallbackRole = turn.role;
            }
        }
        if (!chosenEntities.length && fallbackEntities.length) {
            chosenEntities = fallbackEntities;
            chosenTopicText = fallbackTopicText;
            chosenRole = fallbackRole;
        }
        // If no structured entity was found yet, pick substantive non-waiting, non-daily turns (preferring
        // turns with concrete rare corpus terms or scene objects over ambient lines like "周围一片安静").
        // Never blindly concatenate a second older turn across an unrelated scene boundary (e.g. an earlier
        // daily chore floor before a substantive dialogue scene shift); only merge a second turn when it
        // genuinely shares non-protagonist topic/object/predicate overlap with the newest substantive turn.
        if (!chosenEntities.length) {
            const richTurns = orderedTurns.filter(t => meaningful(t.text).length >= 6 && !isPureWaitingOrReaction(t.text) && !DAILY_GREETING_OR_CHORE_RE.test(t.text));
            const groundedRich = richTurns.filter(t => hasGroundedRareOrObject(t.text));
            const chosenRich = groundedRich.length ? groundedRich : richTurns;
            if (chosenRich.length) {
                const newestTurn = chosenRich[0];
                const mergedTurns = [newestTurn];
                if (chosenRich.length >= 2) {
                    const secondTurn = chosenRich[1];
                    const newestEnts = extractStructuredEntities(newestTurn.text, scopedFacts, sceneEntities, lexicalIndex);
                    const highFreqNames = newestEnts.filter(e => e.isHighFreq).map(e => e.name);
                    const newestPred = new Set(extractConcretePredicateTerms(newestTurn.text, highFreqNames).terms);
                    const secondPred = extractConcretePredicateTerms(secondTurn.text, highFreqNames).terms;
                    const newestObj = extractClassifierObject(newestTurn.text);
                    const secondObj = extractClassifierObject(secondTurn.text);
                    const sharesObj = Boolean(newestObj && secondObj && (newestObj.includes(secondObj) || secondObj.includes(newestObj)));
                    const sharesPred = secondPred.some(t => t.length >= 2 && (newestPred.has(t) || [...newestPred].some(nt => nt.length >= 2 && (nt.includes(t) || t.includes(nt)))));
                    if (sharesObj || sharesPred) {
                        mergedTurns.push(secondTurn);
                    }
                }
                chosenTopicText = mergedTurns.map(t => t.text.slice(0, 90)).join(' ').slice(0, 180);
                chosenRole = newestTurn.role;
            } else if (fallbackTopicText) {
                chosenTopicText = fallbackTopicText;
                chosenRole = fallbackRole;
            }
        }
    }

    // For promise/commitment callbacks ("你明明答应过我的") with no entity in recent turns,
    // ONLY bind a card when there is a UNIQUE active unfulfilled promise card (NOT retired/closed threads,
    // and NEVER grabbing unrelated threads when recent turns are pure ambient chatter with zero promise cues!).
    const recentTextsForChatter = [...(Array.isArray(earlierUserClean) ? earlierUserClean.slice(-2) : []), recentAssistantClean].filter(Boolean);
    const recentHasOnlyAmbientChatter = recentTextsForChatter.length > 0 && recentTextsForChatter.every(t => DAILY_GREETING_OR_CHORE_RE.test(t) || meaningful(t).length <= 8);
    if (wantsPromise && !chosenEntities.length && !recentHasOnlyAmbientChatter && Array.isArray(scopedFacts?.cards)) {
        const promiseCards = scopedFacts.cards.filter(c => {
            if (!c || c.status === 'retired') return false;
            const statusText = String(c.fields?.['状态'] || c.fields?.['进展'] || '');
            if (/(?:已了|已完成|已兑现|已取消|已失效|作废|结案)/.test(statusText)) return false;
            const hay = `${c.name || ''} ${JSON.stringify(c.fields || {})}`;
            return /(?:约定|答应|承诺|发誓|欠|誓言|契约)/.test(hay);
        });
        if (promiseCards.length === 1) {
            const c = promiseCards[0];
            chosenEntities = [{
                id: c.id || '',
                name: c.name,
                matchedSurface: c.name,
                kind: c.kind,
                status: c.status || 'active',
                pinned: !!c.pinned,
                floors: Array.isArray(c.floors) ? c.floors.filter(Number.isInteger) : [],
                df: 0,
                dfRatio: 0,
                specificity: 0.9,
                isHighFreq: false,
            }];
            chosenRole = 'facts_thread';
        }
    }

    if (chosenEntities.length || chosenTopicText) {
        result.inherited = true;
        result.triggerPhrase = triggerPhrase;
        result.isProgressionFollowUp = PROGRESSION_FOLLOWUP_RE.test(primaryClean);
        result.inheritedEntities = chosenEntities;
        result.inheritedTopicText = chosenTopicText;
        result.sourceRole = chosenRole;
        result.contextWeight = 0.62;
    }

    return result;
}

/**
 * Full 3C-1 multi-turn query understanding pass (0 LLM requests).
 */
export function analyzeMultiTurnQuery({
    explicitQuery = '',
    recentUserLines = [],
    recentBeforeLines = [],
    scopedFacts = null,
    sceneEntities = [],
    lexicalIndex = null,
    perspective = null,
    sceneContinuity = null,
    ablation = {},
} = {}) {
    const isExplicit = Boolean(String(explicitQuery || '').trim());
    const userLines = (Array.isArray(recentUserLines) ? recentUserLines : []).map(l => String(l || '').trim()).filter(Boolean);
    const beforeLines = (Array.isArray(recentBeforeLines) ? recentBeforeLines : []).map(l => String(l || '').trim()).filter(Boolean);

    const rawPrimary = isExplicit
        ? String(explicitQuery).trim()
        : (userLines.length ? userLines[userLines.length - 1] : (beforeLines[beforeLines.length - 1] || ''));
    const rawEarlierUsers = isExplicit ? [] : userLines.slice(0, -1);
    const rawRecentAssistant = isExplicit ? '' : (beforeLines.length ? beforeLines[beforeLines.length - 1] : '');
    const rawOlderContext = isExplicit ? [] : beforeLines.slice(-4, -1);

    const primaryStripped = stripQueryNoise(rawPrimary);
    const earlierUserClean = rawEarlierUsers.map(l => stripQueryNoise(l).clean).filter(Boolean);
    const recentAssistantClean = stripQueryNoise(rawRecentAssistant).clean;
    const olderContextClean = rawOlderContext.map(l => stripQueryNoise(l).clean).filter(Boolean);

    const { dialogue, action, quotedSnippets } = separateDialogueAndAction(primaryStripped.clean);
    const negRes = stripNegatedClause(primaryStripped.clean, scopedFacts, sceneEntities, lexicalIndex);
    const primaryForAnalysis = negRes.text || primaryStripped.clean;
    const primaryEntities = extractStructuredEntities(primaryForAnalysis, scopedFacts, sceneEntities, lexicalIndex);

    const topic = resolveMultiTurnTopic({
        primaryClean: primaryForAnalysis,
        primaryEntities,
        earlierUserClean,
        recentAssistantClean,
        olderContextTurns: olderContextClean,
        scopedFacts,
        sceneEntities,
        lexicalIndex,
        disableTopicInheritance: Boolean(ablation?.disableTopicInheritance || negRes.topicDismissed),
    });
    if (negRes.topicDismissed) {
        topic.topicSwitched = true;
        topic.inherited = false;
        topic.inheritedEntities = [];
        topic.inheritedTopicText = '';
    }

    // Phase 5E: Fold lightweight committed scene continuity anchors when an active scene is genuinely continuing
    // (silence/short reaction, pronoun/action follow-up, location shift after brief digression) and topic did NOT switch.
    // Never creates fixed slots and never overrides explicit new entities or false-premise checks.
    const sceneBridgeActive = Boolean(
        sceneContinuity?.active === true
        && !topic.topicSwitched
        && topic.sourceRole !== 'clarification_reply'
        && !negRes.topicDismissed
        && !ablation?.disableTopicInheritance
        && (!DAILY_GREETING_OR_CHORE_RE.test(primaryForAnalysis) || sceneContinuity?.discourseType === 'location_shift_continuation')
        && ((sceneContinuity.bridgeEntities?.length || 0) > 0 || (sceneContinuity.bridgeTerms?.length || 0) > 0),
    );
    if (sceneBridgeActive) {
        const bridgeEntObjs = extractStructuredEntities(
            [...(sceneContinuity.bridgeEntities || []), ...(sceneContinuity.bridgeTerms || [])].join(' '),
            scopedFacts,
            sceneEntities,
            lexicalIndex,
        );
        const mergedBridgeTerms = [...new Set([...(sceneContinuity.bridgeEntities || []), ...(sceneContinuity.bridgeTerms || [])])].slice(0, 5);
        if (!topic.inherited) {
            if (bridgeEntObjs.length || mergedBridgeTerms.length) {
                topic.inherited = true;
                topic.triggerPhrase = topic.triggerPhrase || `连续场景(${sceneContinuity.discourseType || 'continuation'})`;
                if (bridgeEntObjs.length) topic.inheritedEntities = bridgeEntObjs.slice(0, 3);
                const fallbackSnippet = [mergedBridgeTerms.join(' '), sceneContinuity.bridgeTopicText || ''].filter(Boolean).join(' ').slice(0, 120);
                if (!topic.inheritedTopicText && fallbackSnippet) topic.inheritedTopicText = fallbackSnippet;
                topic.sourceRole = topic.sourceRole || 'scene_continuity';
                topic.contextWeight = Math.max(topic.contextWeight, 0.55);
            }
        } else if (mergedBridgeTerms.length) {
            // Even when resolveMultiTurnTopic already matched a recent line, merge concrete active-scene
            // anchors (e.g. a plant/item established 2 turns ago before a short action line) if missing!
            const existingNames = new Set((topic.inheritedEntities || []).map(e => String(e?.name || '').toLowerCase()));
            for (const ent of bridgeEntObjs) {
                if (ent?.name && !existingNames.has(ent.name.toLowerCase()) && topic.inheritedEntities.length < 3) {
                    existingNames.add(ent.name.toLowerCase());
                    topic.inheritedEntities.push(ent);
                }
            }
            const curTopicLower = String(topic.inheritedTopicText || '').toLowerCase();
            const missingBridge = mergedBridgeTerms.filter(t => t.length >= 2 && !curTopicLower.includes(t.toLowerCase()));
            if (missingBridge.length && (!topic.inheritedEntities.length || !topic.inheritedTopicText)) {
                topic.inheritedTopicText = [missingBridge.slice(0, 3).join(' '), topic.inheritedTopicText || ''].filter(Boolean).join(' ').slice(0, 140);
            }
        }
    }

    // Determine effective primary text (preserving an unanswered earlier user question if newest turn is a pure wait/reaction).
    const effectivePrimaryText = topic.earlierQuestionPreserved || primaryForAnalysis;
    const allActiveEntities = [];
    const seenEnt = new Set();
    for (const e of [...primaryEntities, ...negRes.carriedEntities, ...topic.inheritedEntities]) {
        const k = `${e.kind}:${e.name}`;
        if (!seenEnt.has(k)) { seenEnt.add(k); allActiveEntities.push(e); }
    }

    const temporalQueryInput = topic.sourceRole === 'clarification_reply'
        ? `${effectivePrimaryText} ${topic.inheritedTopicText || ''}`.trim()
        : (topic.inherited && (topic.inheritedEntities.length || topic.inheritedTopicText)
            ? `${topic.inheritedEntities.map(e => e.name).join(' ')} ${topic.isProgressionFollowUp ? '后来流转变化经过' : ''} ${effectivePrimaryText}`.trim()
            : effectivePrimaryText);
    const temporalIntent = analyzeTemporalQueryIntent(
        temporalQueryInput,
        {
            recentContext: topic.topicSwitched ? '' : recentAssistantClean,
            scopedFacts,
            perspective,
        },
    );

    const distinctQuestions = extractDistinctQuestions(effectivePrimaryText);
    // Extract a focused trailing question clause when present-tense scene narration precedes a question
    // via em-dash or sentence break (e.g. "外面起风了，我们先上车吧——那我们以后婚礼怎么安排？") so the
    // present-tense movement prefix neither dilutes BM25 nor falsely triggers false-premise rejection!
    const focusedQuestionMatch = String(effectivePrimaryText || '').match(/(?:——|—|。|！|!)\s*([^。！？!?——\n]{3,36}[?？])$/);
    const focusedQuestionClause = focusedQuestionMatch ? String(focusedQuestionMatch[1] || '').trim() : '';
    const focusedQuestionPredicates = focusedQuestionClause
        ? extractConcretePredicateTerms(
            focusedQuestionClause,
            allActiveEntities.map(e => e.name).concat(allActiveEntities.map(e => e.matchedSurface)),
        )
        : null;
    // CRITICAL RP FIX: Ordinary spoken dialogue inside 「...」 / "..." MUST NOT unconditionally set wantsVerbatimQuote=true!
    // Only treat a quoted snippet as a verbatim history-quote request when paired with a quote/history cue OR matching a real historical record!
    const hasHistoricalQuoteSnippet = quotedSnippets.length > 0
        && !DAILY_GREETING_OR_CHORE_RE.test(effectivePrimaryText)
        && (QUOTE_RECALL_CUE_RE.test(effectivePrimaryText)
            || quotedSnippets.some(q => lexicalIndex?.hasSubstringMatch?.(q)));
    const wantsVerbatimQuote = VERBATIM_QUOTE_RE.test(effectivePrimaryText) || hasHistoricalQuoteSnippet;
    const explicitFollowUp = EXPLICIT_FOLLOWUP_RE.test(effectivePrimaryText);
    const isActionOnly = Boolean(action && !dialogue.length && !/[?？]/.test(effectivePrimaryText));
    const hasQuestionMark = /[?？]/.test(effectivePrimaryText);
    const predicateInfo = extractConcretePredicateTerms(
        effectivePrimaryText,
        allActiveEntities.map(e => e.name).concat(allActiveEntities.map(e => e.matchedSurface)),
    );
    const inheritedPredicateInfo = (topic.inherited && topic.inheritedTopicText)
        ? extractConcretePredicateTerms(
            topic.inheritedTopicText,
            allActiveEntities.map(e => e.name).concat(allActiveEntities.map(e => e.matchedSurface)),
        )
        : { terms: [], hasSpecificEventAssertion: false };

    // Classify generic callback grounding honestly (Phase 4E):
    // Distinguish unique corpus-grounded clue vs zero-evidence generic callback (never blindly guess on zero evidence!).
    const VAGUE_GENERIC_CALLBACK_RE = /^(?:那件事|那次的事|以前的事|之前的事|上次的事|上回的事|那个东西|那件东西|你忘了吗|你还记得吗|还记得吗|和那天一样|上次也是这样|上回也是这样|又是这里|还是老样子|这次也是吗|又来了|你明明答应过(?:我的|我|的)?|你答应过(?:我的|我|的)?|约好了的|说好了的|怎么又这样|为什么又这样|后来呢|然后呢|再后来呢|接着呢|结果呢|最后呢)[？?！!。…\s]*$/;
    const isGenericCallback = Boolean(
        !primaryEntities.length
        && !quotedSnippets.length
        && (ELLIPTICAL_CONTINUATION_RE.test(effectivePrimaryText)
            || VAGUE_GENERIC_CALLBACK_RE.test(effectivePrimaryText)
            || (PROMISE_CALLBACK_RE.test(effectivePrimaryText) && meaningful(effectivePrimaryText).length <= 14 && predicateInfo.terms.length === 0)),
    );
    const inheritedRareTerms = [];
    const seenInhRare = new Set();
    if (lexicalIndex && inheritedPredicateInfo.terms.length) {
        const totalDocs = Number(lexicalIndex.stats?.().documents) || 0;
        const maxRareDf = totalDocs <= 15 ? 2 : Math.max(3, Math.floor(totalDocs * 0.08));
        for (const term of inheritedPredicateInfo.terms) {
            if (term.length < 2) continue;
            const aspectStripped = term.replace(/([\u4e00-\u9fff])[过着了]([\u4e00-\u9fff])/g, '$1$2');
            const toks = [
                term,
                ...(aspectStripped !== term ? [aspectStripped, ...tokenizeBm25Text(aspectStripped, { scrub: false, includeShortUnigrams: false })] : []),
                ...tokenizeBm25Text(term, { scrub: false, includeShortUnigrams: false }),
            ];
            for (const tok of toks) {
                if (tok.length < 2 || seenInhRare.has(tok)) continue;
                const df = Number(lexicalIndex.termDocumentFrequency?.(tok) || 0);
                if (df >= 1 && df <= maxRareDf) {
                    seenInhRare.add(tok);
                    inheritedRareTerms.push({ term: tok, df });
                }
            }
        }
        inheritedRareTerms.sort((a, b) => a.df - b.df || b.term.length - a.term.length);
    }
    const hasSpecificInheritedEntity = (topic.inheritedEntities || []).some(e => !e.isHighFreq);
    const hasSceneBridgeEvidence = Boolean(
        sceneBridgeActive && ((sceneContinuity?.bridgeEntities?.length || 0) > 0 || (sceneContinuity?.bridgeTerms?.length || 0) > 0),
    );
    const callbackGrounding = !isGenericCallback
        ? 'direct'
        : ((inheritedRareTerms.length > 0 || hasSpecificInheritedEntity || hasSceneBridgeEvidence) ? 'grounded_unique' : 'zero_evidence');

    // Build cleanly separated weighted queries when query separation is active!
    const weightedQueries = [];
    const seenQ = new Set();
    const pushQ = (text, weight, source) => {
        const clean = String(text || '').trim().slice(0, 300);
        const key = meaningful(clean);
        if (!key || seenQ.has(key)) return;
        seenQ.add(key);
        weightedQueries.push({ text: clean, weight: Number(weight.toFixed(3)), source });
    };

    if (ablation?.disableQuerySeparation) {
        if (effectivePrimaryText) pushQ(effectivePrimaryText, 1.0, 'primary');
    } else {
        // 1. Primary question / enriched inherited query
        if (topic.inherited && topic.sourceRole === 'clarification_reply') {
            // Keep the newly supplied feature clue ("刻有三道横线的那个") at full 1.0 weight without dilution,
            // plus a combined query carrying the clarified question intent ("如今由谁收着").
            if (effectivePrimaryText) pushQ(effectivePrimaryText, 1.0, 'clarification_primary');
            const combinedClarify = `${effectivePrimaryText} ${topic.inheritedTopicText || ''}`.trim().slice(0, 240);
            if (combinedClarify && combinedClarify !== effectivePrimaryText) {
                pushQ(combinedClarify, 0.94, 'clarification_combined');
            }
        } else if (topic.inherited && topic.sourceRole === 'scene_continuity') {
            // Scene continuity bridges ONLY verified anchor entity/object terms — NEVER a verbatim slice of a recent
            // turn that would self-match floor N-2 at 1.0 and crowd out distant historical evidence under a 2-floor window!
            const bridgeTermsStr = [...new Set([
                ...topic.inheritedEntities.map(e => e.name),
                ...(sceneContinuity?.bridgeEntities || []),
                ...(sceneContinuity?.bridgeTerms || []),
            ])].slice(0, 4).join(' ');
            const combined = [bridgeTermsStr, effectivePrimaryText].filter(Boolean).join(' ').slice(0, 240);
            if (combined) pushQ(combined, 1.0, 'scene_continuity_primary');
            if (effectivePrimaryText && effectivePrimaryText !== combined) pushQ(effectivePrimaryText, 0.96, 'primary');
            if (bridgeTermsStr && bridgeTermsStr !== combined) pushQ(bridgeTermsStr, 0.72, 'scene_continuity_anchor');
        } else if (topic.inherited && (topic.inheritedEntities.length || topic.inheritedTopicText)) {
            const entityNamesStr = topic.inheritedEntities.map(e => e.name).join(' ');
            const topicSnippet = topic.inheritedTopicText ? topic.inheritedTopicText.slice(0, 96) : '';
            // Combine inherited entities + preceding topic core + follow-up cue so both entity & event clues align,
            // while keeping the user's own primary query intact and never letting inheritedTopicText overpower it!
            const combined = [entityNamesStr, topicSnippet, effectivePrimaryText].filter(Boolean).join(' ').slice(0, 260);
            pushQ(combined, 1.0, 'inherited_primary');
            if (effectivePrimaryText && meaningful(effectivePrimaryText).length >= 4 && effectivePrimaryText !== combined) {
                pushQ(effectivePrimaryText, 0.96, 'primary');
            }
            if (topicSnippet && topicSnippet !== combined) pushQ(topicSnippet, 0.85, 'inherited_topic');
            if (entityNamesStr) pushQ(`${entityNamesStr} ${topicSnippet || effectivePrimaryText}`.trim(), 0.88, 'inherited_entity');
        } else if (effectivePrimaryText) {
            pushQ(effectivePrimaryText, 1.0, 'primary');
        }
        if (focusedQuestionClause && focusedQuestionClause !== effectivePrimaryText) {
            pushQ(focusedQuestionClause, 0.96, 'focused_question_clause');
        }

        // 1b. Rare corpus-grounded clue booster for action/implicit prose (prevents 1 rare historical object/injury
        // term inside a descriptive action sentence from being diluted below threshold by surrounding narration!).
        if (lexicalIndex && (predicateInfo.terms.length || inheritedRareTerms.length)) {
            const totalDocs = Number(lexicalIndex.stats?.().documents) || 0;
            const maxRareDf = totalDocs <= 15 ? 2 : Math.max(3, Math.floor(totalDocs * 0.08));
            const rareTerms = [];
            for (const term of predicateInfo.terms) {
                if (term.length < 2) continue;
                const df = Number(lexicalIndex.termDocumentFrequency?.(term) || 0);
                if (df >= 1 && df <= maxRareDf) {
                    rareTerms.push({ term, df });
                }
            }
            if (rareTerms.length >= 1 && !isExplicit && (isActionOnly || !hasQuestionMark || topic.earlierQuestionPreserved)) {
                rareTerms.sort((a, b) => a.df - b.df || b.term.length - a.term.length);
                const entityPrefix = allActiveEntities.filter(e => !e.isHighFreq).slice(0, 2).map(e => e.name).join(' ');
                const focused = [entityPrefix, ...rareTerms.slice(0, 3).map(r => r.term)].filter(Boolean).join(' ');
                if (meaningful(focused).length >= 2) pushQ(focused, 0.88, 'rare_clue_focus');
            }
            // For grounded generic callbacks (e.g. u1="关于钟表街立誓的事你还记得吗？" -> u2="你忘了吗？"),
            // focus on verified rare corpus-grounded clues from the inherited topic so filler words don't dilute BM25!
            if (isGenericCallback && inheritedRareTerms.length >= 1) {
                const entityPrefix = allActiveEntities.filter(e => !e.isHighFreq).slice(0, 2).map(e => e.name).join(' ');
                const focusedInh = [entityPrefix, ...inheritedRareTerms.slice(0, 3).map(r => r.term)].filter(Boolean).join(' ');
                if (meaningful(focusedInh).length >= 2) pushQ(focusedInh, 0.96, 'rare_inherited_clue');
            }
        }

        // 1c. Japanese hiragana-particle noise reducer: extract content kanji/katakana spans so grammatical
        // particles (は/が/を/に/の/どこに/したの) never dilute BM25 below threshold on Japanese queries!
        if (/[\u3040-\u309f]/.test(effectivePrimaryText) && /[\u4e00-\u9fff\u30a0-\u30ff]/.test(effectivePrimaryText)) {
            const jaChunks = effectivePrimaryText
                .replace(/(?:どこに?|なに|何|いつ|だれ|誰|したの|ですか|ますか|ている|ていた|った|って|んだ|から|まで|より|こと)/g, ' ')
                .replace(/[はがをにでとのへも、。！？?!\s]+/g, ' ')
                .trim();
            if (meaningful(jaChunks).length >= 3 && meaningful(jaChunks) !== meaningful(effectivePrimaryText)) {
                pushQ(jaChunks, 0.96, 'ja_content');
            }
        }

        // 1d. Corpus-grounded Chinese single-morpheme bridge for syntactic demonstrative+classifier+noun ("那道疤", "那把剑")
        // and verb+particle ("刻的是什么", "写的什么") patterns where a single content character gets split off by
        // classifiers/particles and would otherwise have zero 2-char bigram overlap with corpus compounds ("伤疤", "刻字").
        if (lexicalIndex && typeof lexicalIndex.findRareBigramsContainingChar === 'function' && effectivePrimaryText) {
            const orphanChars = [];
            const seenOrphan = new Set();
            const MORPH_STOP_CH = new Set('人东西事天夜次年时地方面话句字个点下上里外前后这那什怎为谁哪吗呢吧啊');
            const addOrphan = ch => {
                if (ch && ch.length === 1 && !MORPH_STOP_CH.has(ch) && !seenOrphan.has(ch)) {
                    seenOrphan.add(ch);
                    orphanChars.push(ch);
                }
            };
            for (const m of effectivePrimaryText.matchAll(/(?:那|这|一)(?:道|枚|把|封|件|块|张|本|只|条|根|支|颗|座|处|口|页)([\u4e00-\u9fff])(?![\u4e00-\u9fff])/g)) {
                addOrphan(m[1]);
            }
            for (const m of effectivePrimaryText.matchAll(/([\u4e00-\u9fff])(?:的|着|了|过)(?:是什么|什么|原话|字|话|内容)/g)) {
                addOrphan(m[1]);
            }
            if (orphanChars.length) {
                const expandedBigrams = [];
                for (const ch of orphanChars.slice(0, 2)) {
                    for (const bg of lexicalIndex.findRareBigramsContainingChar(ch, { maxResults: 3 })) {
                        if (!expandedBigrams.includes(bg)) expandedBigrams.push(bg);
                    }
                }
                if (expandedBigrams.length) {
                    const entityPrefix = allActiveEntities.filter(e => !e.isHighFreq).slice(0, 2).map(e => e.name).join(' ');
                    const morphQuery = [entityPrefix, ...expandedBigrams.slice(0, 4)].filter(Boolean).join(' ');
                    if (meaningful(morphQuery).length >= 2) {
                        pushQ(morphQuery, 0.96, 'corpus_morpheme_bridge');
                    }
                }
            }
        }

        // 2. Quoted old-line snippets get dedicated exact matching queries
        for (const q of quotedSnippets.slice(0, 2)) {
            pushQ(q, 0.94, 'quoted_snippet');
        }

        // 3. Multi-question / coordinated two-event turn: give each distinct sub-event its own strong sub-query
        // so neither event dilutes the other's BM25 denominator below threshold!
        if (distinctQuestions.length >= 2) {
            for (const q of distinctQuestions) {
                pushQ(q, 0.96, 'sub_question');
            }
        } else if (!isExplicit) {
            // Separate action & dialogue clauses when both carry distinct clues so neither drowns the other
            if (dialogue.length && meaningful(dialogue.join(' ')).length >= 4) {
                pushQ(dialogue.join(' '), 0.82, 'dialogue');
            }
            if (action && meaningful(action).length >= 4) {
                pushQ(action, isActionOnly ? 0.95 : 0.76, 'action');
            }
        }

        // 4. Earlier consecutive user messages ONLY if NOT detached!
        if (!topic.earlierUserDetached && earlierUserClean.length && topic.earlierUserWeight > 0) {
            const prevU = earlierUserClean[earlierUserClean.length - 1];
            pushQ(prevU, topic.earlierUserWeight, 'earlier_user');
        }

        // 5. Recent assistant reply ONLY when NOT topic-switched!
        if (!topic.topicSwitched && recentAssistantClean && topic.contextWeight > 0) {
            pushQ(recentAssistantClean.slice(-260), topic.contextWeight, 'recent_assistant');
        }
    }

    const primaryClues = uniqueStrings([
        ...allActiveEntities.filter(e => !e.isHighFreq).map(e => e.name),
        ...quotedSnippets.slice(0, 2),
        ...predicateInfo.terms.slice(0, 6),
    ]).slice(0, 8);
    const weakClues = uniqueStrings([
        ...allActiveEntities.filter(e => e.isHighFreq).map(e => e.name),
        ...(!topic.topicSwitched && recentAssistantClean ? [recentAssistantClean.slice(0, 40)] : []),
    ]).slice(0, 6);

    return {
        isExplicit,
        rawPrimary,
        primaryClean: primaryStripped.clean,
        effectivePrimaryText,
        dialogue,
        action,
        quotedSnippets,
        oocRemoved: primaryStripped.oocRemoved,
        storyDirectives: primaryStripped.storyDirectives,
        primaryEntities,
        inheritedEntities: topic.inheritedEntities,
        activeEntities: allActiveEntities,
        distinctQuestions,
        wantsVerbatimQuote,
        explicitFollowUp,
        isActionOnly,
        hasQuestionMark,
        isGenericCallback,
        callbackGrounding,
        inheritedRareTerms: inheritedRareTerms.slice(0, 4).map(r => r.term),
        temporalIntent,
        predicateTerms: predicateInfo.terms,
        hasSpecificEventAssertion: predicateInfo.hasSpecificEventAssertion,
        topicInheritance: {
            inherited: topic.inherited,
            isProgressionFollowUp: !!topic.isProgressionFollowUp,
            triggerPhrase: topic.triggerPhrase,
            inheritedEntities: topic.inheritedEntities.map(e => e.name),
            inheritedTopicText: topic.inheritedTopicText,
            sourceRole: topic.sourceRole,
            topicSwitched: topic.topicSwitched,
            topicSwitchReason: topic.topicSwitchReason,
            earlierUserDetached: topic.earlierUserDetached,
            earlierQuestionPreserved: topic.earlierQuestionPreserved,
        },
        focusedQuestionClause,
        focusedQuestionPredicates: focusedQuestionPredicates?.terms || [],
        focusedQuestionHasSpecificEvent: Boolean(focusedQuestionPredicates?.hasSpecificEventAssertion),
        sceneContinuityDiscourse: sceneContinuity?.discourseType || '',
        weightedQueries: weightedQueries.slice(0, 7),
        primaryClues,
        weakClues,
        evidenceQuery: topic.inherited && topic.sourceRole === 'clarification_reply'
            ? `${effectivePrimaryText} ${topic.inheritedTopicText || ''}`.trim()
            : (topic.inherited && topic.sourceRole === 'scene_continuity'
                ? [
                    [...new Set([...topic.inheritedEntities.map(e => e.name), ...(sceneContinuity?.bridgeEntities || [])])].slice(0, 3).join(' '),
                    effectivePrimaryText,
                ].filter(Boolean).join(' ').trim()
                : (topic.inherited && (topic.inheritedEntities.length || topic.inheritedTopicText)
                    ? [
                        topic.inheritedEntities.map(e => e.name).join(' '),
                        topic.inheritedTopicText ? topic.inheritedTopicText.slice(0, 120) : '',
                        effectivePrimaryText,
                    ].filter(Boolean).join(' ').trim()
                    : effectivePrimaryText)),
        recentContextForSelection: topic.topicSwitched ? '' : recentAssistantClean,
    };
}

/**
 * 3C-1.4 False-Premise & Negative-Evidence Defense (solves T12-147, HO-44 and unseen false-premise RP queries).
 *
 * Checks whether a query mentioning a REAL entity attaches a concrete event/location/action premise
 * that has ZERO corroboration in candidate evidence and corpus history.
 * - NEVER triggers on valid paraphrase state queries ("现在在谁手里？", "伤好了没？").
 * - NEVER triggers on real causal bridges (`factsCausalLinks` / `graphRelation`) or `vectorEvidence`.
 * - Downgrades ungrounded `hierarchyRelation` / `temporalGrounded` flags so entity-name-only floors
 *   cannot fabricate support for a non-existent event!
 */
export function evaluateFalsePremiseDefense({
    queryProfile,
    candidates = [],
    lexicalIndex = null,
    factsCausalLinks = [],
    recentBeforeLines = [],
    ablation = {},
} = {}) {
    if (ablation?.disableFalsePremiseDefense || !queryProfile) {
        return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
    }
    // Never treat present-tense action narration, genuinely elliptical topic-inherited follow-ups, or corroborated
    // verbatim quote callbacks as asserting a false historical premise!
    // Self-contained queries with explicit primary entities AND concrete predicates (e.g. "周远在北极开破冰船的事还记得吗？")
    // OR short questions introducing corpus-unseen new concrete concepts (e.g. "我们在巴黎买过这个吗？", "我们约过下周去滑雪吗？")
    // MUST still undergo false-premise verification even if topic inheritance fired!
    const hasFocusedClause = Boolean(queryProfile.focusedQuestionClause && Array.isArray(queryProfile.focusedQuestionPredicates) && queryProfile.focusedQuestionPredicates.length > 0);
    const rawPredicates = hasFocusedClause
        ? queryProfile.focusedQuestionPredicates
        : (Array.isArray(queryProfile.predicateTerms) ? queryProfile.predicateTerms : []);
    const predicates = rawPredicates.filter(t => !RELATIVE_CALENDAR_FILLER_RE.test(String(t || '').trim().toLowerCase()));
    const hasSpecificEvent = hasFocusedClause
        ? Boolean(queryProfile.focusedQuestionHasSpecificEvent)
        : Boolean(queryProfile.hasSpecificEventAssertion);
    const hasEntities = Array.isArray(queryProfile.activeEntities) && queryProfile.activeEntities.length > 0;
    const totalCorpusDocs = Number(lexicalIndex?.stats?.().documents) || 0;
    const recentVisibleNormForSkip = normalizeLexicalText((recentBeforeLines || []).slice(-4).join('\n'));
    const hasUnseenCorpusPredicate = Boolean(
        totalCorpusDocs >= 5
        && predicates.some(term => {
            const norm = normalizeLexicalText(term);
            if (!norm || norm.length < 2) return false;
            if (recentVisibleNormForSkip.includes(norm)) return false;
            const df = Number(lexicalIndex?.termDocumentFrequency?.(norm) || 0);
            if (df > 0) return false;
            return !(lexicalIndex?.hasSubstringMatch?.(norm));
        }),
    );
    const isTrulyEllipticalInherited = Boolean(
        queryProfile.topicInheritance?.inherited
        && !hasSpecificEvent
        && !hasUnseenCorpusPredicate
        && !(queryProfile.primaryEntities?.length > 0 && predicates.length >= 2),
    );
    if (queryProfile.isActionOnly || isTrulyEllipticalInherited) {
        return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
    }
    if (queryProfile.wantsVerbatimQuote && Array.isArray(queryProfile.quotedSnippets) && queryProfile.quotedSnippets.length > 0) {
        const quotedInCorpus = queryProfile.quotedSnippets.some(q => lexicalIndex?.hasSubstringMatch?.(q));
        if (quotedInCorpus) {
            return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
        }
    }
    // State-evolution / current-state / origin-state queries WITHOUT a specific out-of-world event verb/noun
    // (e.g. "玄铜令箭一路是怎么流转变化的？把每个阶段都说清楚。") are legitimate paraphrases, not false premises!
    const primaryIntent = queryProfile.temporalIntent?.primaryIntent || '';
    if (!hasSpecificEvent
        && (primaryIntent === 'state_transition' || primaryIntent === 'comparison')
        && hasEntities) {
        return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
    }

    // Require concrete non-entity predicate terms:
    // - With a real entity: >= 2 specific predicate terms, or >= 1 explicit event assertion verb/noun
    // - Without any real entity: >= 2 concrete predicate terms on corpus-backed questions (catches short fabricated
    //   premises like "你送过我红围巾吗？" / "我们约过下周去滑雪吗？" / "我们在巴黎买过这个吗？") or >= 3 otherwise
    const needsCheck = (hasEntities && (
        predicates.length >= 2
        || (hasSpecificEvent && predicates.length >= 1)
    )) || (!hasEntities && (
        predicates.length >= 3
        || (hasSpecificEvent && predicates.length >= 1)
        || (queryProfile.hasQuestionMark && totalCorpusDocs >= 5 && predicates.length >= 2)
    ));
    if (!needsCheck) {
        return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
    }

    // Check predicate corroboration in top candidates, recent visible context, AND full BM25 corpus
    const topCorpusText = normalizeChineseWeekdays(candidates
        .slice(0, 12)
        .map(c => normalizeLexicalText(`${c?.title || ''} ${c?.summaryText || c?.summary || ''} ${c?.bodyText || c?.text || ''}`))
        .join('\n'));
    const recentVisibleNorm = normalizeChineseWeekdays(normalizeLexicalText((recentBeforeLines || []).slice(-4).join('\n')));

    const unseenInCandidates = [];
    const unseenInWholeCorpus = [];
    let matchedInCandidates = 0;

    for (const term of predicates) {
        const norm = normalizeLexicalText(term);
        if (!norm || norm.length < 2) continue;
        const inCand = topCorpusText.includes(norm);
        if (inCand) {
            matchedInCandidates++;
        } else {
            unseenInCandidates.push(term);
            const inRecent = recentVisibleNorm.includes(norm);
            const df = lexicalIndex?.termDocumentFrequency ? Number(lexicalIndex.termDocumentFrequency(norm) || 0) : -1;
            const subHit = inRecent || (df === 0 && lexicalIndex?.hasSubstringMatch ? lexicalIndex.hasSubstringMatch(norm) : df > 0);
            if (!subHit) unseenInWholeCorpus.push(term);
        }
    }

    const totalPreds = matchedInCandidates + unseenInCandidates.length;
    if (totalPreds === 0) {
        return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
    }

    const unseenSpecificEventTerms = unseenInWholeCorpus.filter(term => SPECIFIC_EVENT_PREDICATE_RE.test(term));
    const strongImpossiblePremise = Boolean(
        hasSpecificEvent
        && unseenSpecificEventTerms.length >= 2
        && matchedInCandidates === 0,
    );

    // Never suppress when a causal link is ACTUALLY corroborated by this query's candidates
    // (NOT merely because an unrelated card elsewhere in the save happens to carry `causalFloors`!)
    // or when remote semantic vector evidence corroborates the query — EXCEPT when >=2 concrete
    // impossible/out-of-world event predicates (e.g. "火星" + "拍卖") have zero corpus hits anywhere!
    if (!strongImpossiblePremise && candidates.some(c => c?.causalHit === true || c?.vectorEvidence === true)) {
        return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
    }
    if (!strongImpossiblePremise && Array.isArray(factsCausalLinks) && factsCausalLinks.length > 0) {
        const groundedCandFloors = new Set(
            candidates
                .filter(c => (c?.lexicalEvidence === true || c?.vectorEvidence === true) && Number.isInteger(Number(c?.messageId)))
                .map(c => Number(c.messageId)),
        );
        const hasActiveCausalTrigger = factsCausalLinks.some(link =>
            Array.isArray(link?.triggerFloors) && link.triggerFloors.some(fl => groundedCandFloors.has(Number(fl))),
        );
        if (hasActiveCausalTrigger) {
            return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
        }
    }

    // Trigger false-premise defense ONLY when concrete premise words have zero corpus corroboration:
    // 1. Entity + zero predicate match in candidates + concrete event assertion OR >= 3 unseen corpus terms (>= 78% unseen)
    // 2. Entity + explicit concrete event assertion + >= 4 unseen corpus terms (>= 75% unseen, <= 1 incidental object match)
    // 3. Entity-less query with unseen concrete corpus terms (never blocking cross-language queries when corpus script differs!)
    // Never falsely suppresses ordinary paraphrases or cross-language queries when a predicate already matched!
    const unseenCorpusRoots = collapsePredicateRoots(unseenInWholeCorpus);
    const unseenCorpusRatio = unseenInWholeCorpus.length / totalPreds;
    const hasGraphRel = candidates.some(c => c?.graphRelation === true);
    const queryHasCjk = /[\u4e00-\u9fff]/.test(queryProfile.effectivePrimaryText || '');
    const corpusHasCjk = !topCorpusText || /[\u4e00-\u9fff]/.test(topCorpusText);
    const sameScriptForShortCheck = queryHasCjk === corpusHasCjk;
    const detected = (hasEntities && matchedInCandidates === 0 && (
        (hasSpecificEvent && unseenInWholeCorpus.length >= (hasGraphRel ? 2 : 1))
        || (totalPreds >= 3 && unseenInWholeCorpus.length >= 3 && unseenCorpusRoots.length >= 2 && unseenCorpusRatio >= 0.78)
    )) || (
        hasEntities
        && hasSpecificEvent
        && matchedInCandidates <= 1
        && unseenInWholeCorpus.length >= 3
        && unseenCorpusRatio >= 0.70
    ) || (
        hasSpecificEvent
        && unseenSpecificEventTerms.length >= 1
        && unseenInWholeCorpus.length >= 2
        && unseenCorpusRatio >= 0.50
        && matchedInCandidates <= Math.max(2, Math.floor(unseenInWholeCorpus.length / 2))
    ) || (
        !hasEntities
        && (
            (hasSpecificEvent && unseenInWholeCorpus.length >= 2 && matchedInCandidates <= 1 && unseenCorpusRatio >= 0.78)
            || (!hasSpecificEvent && unseenInWholeCorpus.length >= 3 && matchedInCandidates === 0 && unseenCorpusRatio >= 0.78)
            || (queryProfile.hasQuestionMark
                && totalCorpusDocs >= 5
                && sameScriptForShortCheck
                && matchedInCandidates === 0
                && unseenInWholeCorpus.length >= 2
                && unseenCorpusRatio >= 0.65)
        )
    );

    if (!detected) {
        return { detected: false, reason: '', unseenTerms: [], downgradedCount: 0, candidates };
    }

    // Downgrade entity-only structural overrides (`hierarchyRelation`, `temporalGrounded`, `graphRelation`) on candidates
    // that provide zero corroboration for the queried premise event (or fail to corroborate unseen specific event predicates)!
    const minCorroboratingTerms = matchedInCandidates === 0 ? 1 : 2;
    let downgradedCount = 0;
    const updated = candidates.map(cand => {
        if (!cand) return cand;
        const text = normalizeLexicalText(`${cand.title || ''} ${cand.summaryText || cand.summary || ''} ${cand.bodyText || cand.text || ''}`);
        let predHits = 0;
        let specificEventHits = 0;
        for (const p of predicates) {
            if (p.length >= 2 && text.includes(normalizeLexicalText(p))) {
                predHits++;
                if (SPECIFIC_EVENT_PREDICATE_RE.test(p)) specificEventHits++;
            }
        }
        const corroborated = unseenSpecificEventTerms.length >= 1
            ? (specificEventHits >= 1 && predHits >= minCorroboratingTerms)
            : (predHits >= minCorroboratingTerms);
        if (corroborated) return cand;
        const hadOverride = Boolean(cand.hierarchyRelation || cand.temporalGrounded || cand.graphRelation || cand.guaranteed);
        if (hadOverride) downgradedCount++;
        return {
            ...cand,
            hierarchyRelation: false,
            temporalGrounded: false,
            graphRelation: false,
            lexicalEvidence: false,
            falsePremiseDowngraded: true,
        };
    });

    return {
        detected: true,
        reason: `${hasEntities ? '实体存在但' : ''}前提事件关键词（${unseenInWholeCorpus.slice(0, 4).join('、') || unseenInCandidates.slice(0, 4).join('、')}）在历史中无依据`,
        unseenTerms: unseenInWholeCorpus.length ? unseenInWholeCorpus : unseenInCandidates,
        downgradedCount,
        candidates: updated,
    };
}

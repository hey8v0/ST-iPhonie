// Pure unsent-communication detection, multi-sentence grouping & agent/target role separation
// extracted from core/story/temporal/conflict-epistemic.js.
import { normalizeName } from '../facts/schema.js';
import { matchKnownNamesInText } from '../shared/entity-match.js';

export const GENERIC_PERSON_STOP = new Set([
    '大家', '众人', '别人', '外人', '旁人', '路人', '他们', '她们', '我们', '你们', '自己', '对方',
    '所有', '全部', '没人', '无人', '有人', '任何人', '谁都', '这里', '那里', '现在', '如今', '当时',
]);

export const UNDELIVERED_COMM_RE = /(?:(?:仍|还|一直|始终|却|但|暂|终究)?(?:没|未|还没|尚未|没有|并未|未能|终究没|一直没|暂未)(?:寄出?|发出?|发出去|送出?|送达|投递|递出?|交出?|给出去|发给|寄给|送给|打开|拆开|读到|看到)|尚未(?:寄出?|发出?|送达|投递)|(?:压|锁|塞|放|留|搁|收|藏)(?:在|进|回|入)(?:抽屉|桌肚|信封|袖中|怀里|袋里|箱底|柜底|枕下|口袋|暗格)|草稿(?:没发|未发|尚未发|压着|留着)|(?:写好了?|写完了?|拟好了?|起草了?)[^，,。！？!?；;\n]{0,12}(?:却|但|可|并未|还没|尚未|没有)(?:寄|发|送|递|交))/;
export const DELIVERED_OVERRIDE_RE = /(?:后来(?:寄出|发出|送达|收到|拆开|读到)|次日(?:寄出|送达|收到)|终于(?:寄出|送达|收到|拆开|读到)|已经(?:寄出|送达|收到|拆开))/;
export const UNSENT_COMM_NOUN_RE = /(?:密信|信件|纸条|便条|字条|草稿|短信|消息|邮件|信)/;
export const INNER_THOUGHT_RE = /(?:心里|心中|心底|内心|暗自|暗暗|心下|私心里?)(?:却|还|仍|依然|早已|已经|暗|悄悄|默默|一直|始终){0,3}(?:暗想|暗道|默念|想着|盘算|决定|明白|清楚|知道|思忖|嘀咕|戒备|提防|防备|警惕|怀疑|怨恨|忌惮|记恨|不满|放不下|没放下|并未原谅|没有原谅|释怀|原谅|放下|松了口气|不再计较|信赖|信任|动容|愧疚|厌恶|敌视|冷笑)/;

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

export function matchPeopleInSpan(span = '', knownPeople = []) {
    const cleanSpan = String(span || '');
    if (!cleanSpan) return [];
    const filtered = (Array.isArray(knownPeople) ? knownPeople : [])
        .map(p => String(p || '').trim())
        .filter(name => name.length >= 1 && !GENERIC_PERSON_STOP.has(name));
    if (!filtered.length) return [];
    const minLen = filtered.some(n => n.length === 1) ? 1 : 2;
    return matchKnownNamesInText(cleanSpan, filtered, { minLength: minLen });
}

export function isSentenceUndeliveredComm(sent = '') {
    const s = String(sent || '');
    return UNDELIVERED_COMM_RE.test(s) && !DELIVERED_OVERRIDE_RE.test(s);
}

/**
 * Merges adjacent sentences within a single floor/paragraph when a trailing sentence declares
 * an unsent/drawer-hidden status for a letter/draft introduced in the immediately preceding
 * sentence(s). Prevents splitting a 2- or 3-sentence unsent letter into an unprotected body
 * sentence plus a standalone drawer sentence.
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
 * Deterministically separates true agent/author from target/recipient on an unsent communication.
 * Strictly extracts author from the leading subject position BEFORE object/target intro markers
 * and writing/hiding verbs, and NEVER falls back to a target/recipient when the author is absent.
 */
export function parseUnsentCommRoles(text = '', people = []) {
    const clean = String(text || '').replace(LEADING_FLOOR_PREFIX_RE, '').trim();
    const targetSet = new Set();

    UNSENT_TARGET_INTRO_RE.lastIndex = 0;
    for (const m of clean.matchAll(UNSENT_TARGET_INTRO_RE)) {
        const rawSpan = String(m[1] || '');
        const verbCut = rawSpan.search(UNSENT_VERB_BOUNDARY_RE);
        const targetSpan = verbCut >= 0 ? rawSpan.slice(0, verbCut) : rawSpan;
        for (const p of matchPeopleInSpan(targetSpan, people)) {
            targetSet.add(p);
        }
    }

    UNSENT_BA_OBJECT_RE.lastIndex = 0;
    for (const m of clean.matchAll(UNSENT_BA_OBJECT_RE)) {
        for (const p of matchPeopleInSpan(String(m[1] || ''), people)) {
            targetSet.add(p);
        }
    }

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

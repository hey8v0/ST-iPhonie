// Pure prose relationship-contradiction checks extracted from facts/model.js.
import { normalizeName, cardMatchesName } from './schema.js';

const REL_BREAKUP_CUE_RE = /(?:彻底|正式|当场|决然|最终|终于|已经|决定)?(?:分手|和平分开|决裂|绝交|断交|反目|成仇|陌路|断绝关系|断绝往来|不再往来|不再相见|分道扬镳|一刀两断|恩断义绝|退婚|解除婚约|取消婚约|离婚|和离|休书|撕破脸|闹翻|形同陌路|彻底翻脸|各奔东西|各走各路|散伙|拆伙)/g;
const REL_END_RELATION_RE = /(?:结束|终止|中止|中断|放弃|放下|告别|解除|撤回|退回)(?:了|掉)?(?:这段|彼此的?|双方的?|两人的?|之间的?|原有的?)?(?:恋人|恋爱|情侣|感情|伴侣|婚姻|夫妻|未婚夫妻|婚约|暧昧|同盟|合作|挚友|亲密|男女朋友)?(?:关系|恋情|感情|婚约|婚姻|盟约|情分)|(?:这段|彼此的?|双方的?|两人的?)?(?:恋情|感情|关系|婚约|婚姻|盟约)(?:就此|彻底|正式|终于|已经)?(?:结束|告终|画上句号|破裂|走到尽头|烟消云散|到此为止)/g;
const REL_NO_LONGER_RE = /(?:不再|再也?不|已经不|已不|不复|不再算)(?:是|作|做|当|算)(?:恋人|情侣|伴侣|爱人|夫妻|未婚夫妻|男女朋友|对象|挚友|朋友|同盟|盟友|同伴|搭档|师徒|一家人)|(?:不再|再也?不)(?:相爱|恋爱|交往|在一起|同行|结盟|合作)|(?:不想|不愿|不愿意|不能|无法|没法)再(?:[^，,。！？!?]{0,6}?)(?:做|当|继续|维持)?(?:恋人|情侣|伴侣|夫妻|婚约|这段感情|这段关系|这段恋情|在一起|交往)/g;
const REL_DOWNGRADE_TO_FRIEND_RE = /(?:以后|今后|从此|从今天起|从今往后|约定|决定|还是|退回|变回|做回|改做|改为|依然|仍)?(?:只|仅)(?:做|当|是|成为|保持|维持)(?:普通|一般)?(?:朋友|熟人|同事|同僚|同伴|同学|兄妹|姐弟|上下级)|(?:退回|变回|做回|回到)(?:普通|一般)?(?:朋友|熟人|同事|同僚|陌生人|路人)(?:关系)?/g;
const REL_RECONCILE_CUE_RE = /(?:复合|和好|重归于好|破镜重圆|冰释前嫌|结盟|订婚|成婚|结婚|告白|表白|确认恋爱|重新在一起|成为恋人|成为伴侣|成为夫妻)/g;
const REL_ROLE_SHIFT_RE = /(?:成为|沦为|变成|变为|成了|只是)(仇敌|死敌|宿敌|敌人|对手|陌生人|路人|上下级|普通同事|普通朋友)/g;
const REL_ESTRANGED_STATE_RE = /(?:分手|决裂|绝交|陌路|仇敌|死敌|宿敌|敌对|敌人|离婚|退婚|冷战|陌生人|路人)/;
const REL_ROMANTIC_STATE_RE = /(?:恋爱|恋人|情侣|复合|订婚|未婚|婚约|夫妻|结婚|成婚|伴侣|爱人|男女朋友|暧昧|热恋|相恋|同居|道侣)/;
const REL_QUESTION_RE = /[？?][”"'」』）)\s]*$|吗[。！？!?“”"'」』）)\s]*$|是否|是不是|有没有|要不要|会不会/;
const REL_HYPO_OR_HEARSAY_RE = /(?:如果|假如|要是|倘若|万一|假设|哪怕|就算|即使|除非|梦见|做梦|梦里|幻想|担心|害怕|生怕|恐怕|听说|听闻|听人说|听见|据说|传闻|谣传|传言|坊间传|外界传|以为|误以为|差点|险些|差一点|几乎|开玩笑|玩笑|假装|假意|演戏|排练|打赌)/;
const REL_REALITY_RESET_RE = /(?:其实|实际上|事实上|结果真的|如今确实|现在真的|现实里|现实中)/;
const REL_FICTIONAL_OR_THIRD_PARTY_RE = /(?:片中|剧中|戏里|戏中|书里|书中|故事里|电影里|小说里|动漫里|台词里|歌词里|别人家?|旁人|路人|外人|邻居|隔壁|同事|闺蜜|室友|那对(?:情侣|恋人|夫妻|男女|新人)|男女主角|男主角|女主角|男主|女主|主角|配角|反派|剧中人|角色)/;
const REL_NEGATION_SCOPE_RE = /(?:从来没有|从来没|从没有|从未|压根没|根本没|绝不会|绝不|决不|绝没有|绝无可能|怎么可能|哪会|哪能|岂会|并未|并没有|没有|没想过|没打算|没提过|不想|不愿|不愿意|不会|不可能|不要|别再?|并非|不是|否认|拒绝|打消)/;
const REL_AFFIRM_RESET_RE = /(?:但是|可是|不过|然而|却|还是|最终还是|仍然|依然|终究|结果还是)/;
const REL_DIALOGUE_PAIR_RE = /(?:对|向|朝|跟|看着|望着)[^，,。！？!?；;\n]{1,12}(?:说|道|问|开口|低声|轻声|笑着|哭着|喊|回)/;
const REL_FIRST_PERSON_PAIR_RE = /(?:我们|咱们|咱俩|你我|我俩|两人|二人|彼此|双方)/;
const REL_THIRD_PERSON_PAIR_RE = /(?:他们俩?|她们俩?|那两人|二人|两人)/;
const REL_UNKNOWN_OTHER_PAIR_RE = /(?:^|[，,：:的让把给听见说看桌位])([\u4e00-\u9fa5]{2,3})(?:与|和|跟)([\u4e00-\u9fa5]{2,3})(?=(?:已经|也|都|最终|正式|彻底|刚刚|决定|正在|在|吵|闹|分手|决裂|绝交|离婚|退婚|结婚|订婚|复合|和好|结束|不再|只做))/g;
const REL_PAIR_STOP_RE = /^(?:我们|你们|他们|她们|彼此|双方|两人|二人|对方|自己|以后|今后|从此|今天|昨天|明天|大家|众人|男女|所有|一起|重新|最终|彻底|正式|刚刚|已经|决定|约定|电影|影片|故事|主角|配角|朋友|恋人|情侣|夫妻|感情|关系)$/;

function extractRelationshipPartyGroups(card, allPersonCards = []) {
    if (!card || typeof card !== 'object') return [];
    const rawParts = [];
    const pushSplit = source => {
        const clean = String(source || '').trim();
        if (!clean) return;
        for (const token of clean.split(/[与和跟同、,，/&+\s]+/).map(s => s.trim()).filter(Boolean)) {
            if (!rawParts.includes(token)) rawParts.push(token);
        }
    };
    pushSplit(card.fields?.['双方']);
    pushSplit(card.name);
    if (!rawParts.length) return [];
    const groups = [];
    for (const part of rawParts) {
        const names = [part];
        for (const p of Array.isArray(allPersonCards) ? allPersonCards : []) {
            if (!p || p.kind !== 'person') continue;
            if (cardMatchesName(p, part)) {
                for (const alias of [p.name, ...(p.aliases || [])]) {
                    const a = String(alias || '').trim();
                    if (a && !names.includes(a)) names.push(a);
                }
            }
        }
        groups.push(names);
    }
    return groups;
}

function isCueNegatedInClause(clauseText, cueIndex) {
    const rawBefore = String(clauseText || '').slice(0, Math.max(0, cueIndex));
    if (!rawBefore) return false;
    // If an explicit affirmative contrast ("但还是" / "却") appears before the cue, only check negation after that contrast.
    let scope = rawBefore;
    const resetMatches = [...rawBefore.matchAll(new RegExp(REL_AFFIRM_RESET_RE.source, 'g'))];
    if (resetMatches.length) {
        const last = resetMatches[resetMatches.length - 1];
        scope = rawBefore.slice(last.index + last[0].length);
    }
    const windowText = scope.slice(-20);
    return REL_NEGATION_SCOPE_RE.test(windowText);
}

export function isRelationshipContradictedInProse(prose = '', priorState = '', { card = null, allPersonCards = [] } = {}) {
    const clean = String(prose || '').trim();
    if (!clean) return false;

    const prior = String(priorState || '').trim();
    const priorEstranged = REL_ESTRANGED_STATE_RE.test(prior);
    const priorRomantic = REL_ROMANTIC_STATE_RE.test(prior);

    const partyGroups = extractRelationshipPartyGroups(card, allPersonCards);
    const allPairNames = new Set(partyGroups.flat().map(n => n.toLowerCase()));
    const otherNames = [];
    for (const p of Array.isArray(allPersonCards) ? allPersonCards : []) {
        if (!p || p.kind !== 'person') continue;
        const pNames = [p.name, ...(p.aliases || [])].map(s => String(s || '').trim()).filter(s => s.length >= 2);
        if (pNames.some(n => allPairNames.has(n.toLowerCase()))) continue;
        for (const n of pNames) otherNames.push(n.toLowerCase());
    }

    const countPairHits = lower => {
        if (!partyGroups.length) return 0;
        let hits = 0;
        for (const group of partyGroups) {
            if (group.some(name => lower.includes(name.toLowerCase()))) hits += 1;
        }
        return hits;
    };
    const hasOtherKnownName = lower => {
        for (let i = 0; i < otherNames.length; i++) {
            if (lower.includes(otherNames[i])) return true;
        }
        return false;
    };
    const hasUnknownOtherPair = textBeforeCue => {
        if (!partyGroups.length || !textBeforeCue) return false;
        REL_UNKNOWN_OTHER_PAIR_RE.lastIndex = 0;
        let m;
        while ((m = REL_UNKNOWN_OTHER_PAIR_RE.exec(textBeforeCue))) {
            const a = m[1];
            const b = m[2];
            if (!a || !b) continue;
            if (REL_PAIR_STOP_RE.test(a) || REL_PAIR_STOP_RE.test(b)) continue;
            // Only skip when BOTH names belong to this relationship pair; `A和C` (one party + a third person) is another pair.
            if (allPairNames.has(a.toLowerCase()) && allPairNames.has(b.toLowerCase())) continue;
            return true;
        }
        return false;
    };

    const matchUnnegated = (clauseText, re) => {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(clauseText))) {
            if (!isCueNegatedInClause(clauseText, m.index)) return m;
        }
        return null;
    };

    const rawSentences = clean.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [clean];
    let lastSentenceOwner = 'unknown';

    for (const rawSentence of rawSentences) {
        const sentence = rawSentence.trim();
        if (!sentence || REL_QUESTION_RE.test(sentence)) continue;
        const lowerSentence = sentence.toLowerCase();
        const sentencePairHits = countPairHits(lowerSentence);
        const sentenceDialogueForPair = sentencePairHits >= 2 && REL_DIALOGUE_PAIR_RE.test(sentence);
        const clauses = sentence.split(/[，,：:]+/).map(c => c.trim()).filter(Boolean);

        let hypoOrHearsayScope = false;
        let currentOwner = 'unknown'; // 'pair' | 'other' | 'unknown'
        if (sentencePairHits === 0 && lastSentenceOwner === 'other' && REL_THIRD_PERSON_PAIR_RE.test(sentence)) {
            currentOwner = 'other';
        } else if (sentencePairHits === 0 && lastSentenceOwner === 'pair' && REL_FIRST_PERSON_PAIR_RE.test(sentence)) {
            currentOwner = 'pair';
        }

        for (const clause of clauses) {
            if (!clause) continue;
            const lowerClause = clause.toLowerCase();
            if (REL_REALITY_RESET_RE.test(clause)) {
                hypoOrHearsayScope = false;
            }
            if (REL_HYPO_OR_HEARSAY_RE.test(clause)) {
                hypoOrHearsayScope = true;
            }

            const pairHits = countPairHits(lowerClause);
            const mentionsOtherKnown = hasOtherKnownName(lowerClause);
            const mentionsFictional = REL_FICTIONAL_OR_THIRD_PARTY_RE.test(clause);
            const mentionsUnknownPair = hasUnknownOtherPair(clause);

            if (mentionsFictional || mentionsUnknownPair) {
                currentOwner = 'other';
            } else if (mentionsOtherKnown && pairHits < 2) {
                currentOwner = 'other';
            } else if (pairHits >= 2) {
                currentOwner = 'pair';
            } else if (pairHits === 1 && !mentionsOtherKnown && (sentencePairHits >= 2 || REL_FIRST_PERSON_PAIR_RE.test(clause))) {
                currentOwner = 'pair';
            } else if (sentenceDialogueForPair && REL_FIRST_PERSON_PAIR_RE.test(clause) && !mentionsOtherKnown && !mentionsFictional) {
                currentOwner = 'pair';
            }

            if (hypoOrHearsayScope || currentOwner === 'other') continue;

            // If we know the card's parties, require either explicit/inherited pair ownership or a nameless short edit
            // (never attribute an unowned third-party clause to this pair when other characters appear in the sentence).
            if (partyGroups.length && currentOwner === 'unknown') {
                if (hasOtherKnownName(lowerSentence) || REL_FICTIONAL_OR_THIRD_PARTY_RE.test(sentence)) continue;
            }

            if (!priorEstranged) {
                if (matchUnnegated(clause, REL_BREAKUP_CUE_RE)) return true;
                if (matchUnnegated(clause, REL_END_RELATION_RE)) return true;
                if (matchUnnegated(clause, REL_NO_LONGER_RE)) return true;
                if (priorRomantic && matchUnnegated(clause, REL_DOWNGRADE_TO_FRIEND_RE)) return true;
            } else {
                if (matchUnnegated(clause, REL_RECONCILE_CUE_RE)) return true;
            }
            const roleShift = matchUnnegated(clause, REL_ROLE_SHIFT_RE);
            if (roleShift && roleShift[1] && (!prior || !prior.includes(roleShift[1]))) return true;
        }
        if (currentOwner !== 'unknown') lastSentenceOwner = currentOwner;
    }
    return false;
}


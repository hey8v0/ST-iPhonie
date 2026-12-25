/**
 * Phase C: Bounded local scene read-back (0 external API calls, O(1) per turn).
 *
 * Given ranked strong-evidence prose candidates and a verified `sourceValidityScope`,
 * probes at most 1 local scene (bounded by maxLeft/maxRight neighbors, default ±3)
 * to recover cause, verbatim dialogue/prose, and immediate response of the same event:
 *
 * - Strictly requires a strong original-text prose anchor (never expands from weak PPR,
 *   common names, chapter summaries, milestones, or vague pronoun-only queries).
 * - Strictly bounded by verified sourceValidityScope (live branch/variant/cleaning/permissions/
 *   rollback/excludeMessageId), explicit verified bounds (if any), and chapter bounds
 *   (which clamp max span without assuming an entire chapter is one scene).
 * - Stops immediately on explicit time/location/divider transitions, unauthorized/empty floors,
 *   or insufficient continuity evidence.
 * - Counts full-text quotas strictly BY FLOOR (`sourceFloors.length`) and builds a contiguous
 *   degradation ladder (full verified scene -> contiguous sub-span -> anchor floor -> summary -> skip),
 *   never slicing mid-sentence and never labeling a partial or probe-capped span as complete.
 */
import { normalizeLexicalText, tokenizeBm25Text } from './bm25-index.js';
import { coversSummaryFloors, summaryFloorCoverage } from '../summary/source-metadata.js';
import { getHash } from '../shared/text.js';

export const DEFAULT_SCENE_MAX_LEFT = 3;
export const DEFAULT_SCENE_MAX_RIGHT = 3;
export const MAX_SCENE_CANDIDATE_PROBES = 4;

const GENERIC_SPEAKER_RE = /^(?:旁白|叙述者|叙述|系统|助手|用户|路人|陌生人|众人|某人|未知|我|你|您|他|她|它|咱|咱们|我们|你们|他们|她们|玩家|主角|角色|narrator|system|assistant|user|gm|dm|ai|me|i|you|player|protagonist|passerby|unknown|story)?$/i;

const EXPLICIT_DIVIDER_RE = /(?:^|\n)\s*(?:[-*_—=]{3,}|[◆◇★☆■□•·]{3,}|【\s*(?:转场|场景|新场景|切换场景|次日|翌日|第[一二三四五六七八九十百\d]+[幕场节章回])|\[(?:scene|cut|time\s*skip|next\s*day|transition)\b)/i;

// Leading time-jump / weather-time scene opening markers at the start of a message (first ~32 chars).
const LEADING_TIME_JUMP_RE = /^\s*(?:【[^】]{1,24}】\s*)?(?:前一[晚夜天日]|前[一两二三四五六七八九十\d]+[天日夜周月年]|次日(?:清?晨|早|早晨|上午|午后|下午|傍晚|晚|夜)?|翌[日晨夜朝]|第二[天日]|数(?:小时|日|天|周|月|年)[后後]|几(?:小时|天|日|周|月|年)后|半(?:小时|天|个月)后|[一两二三四五六七八九十\d]+(?:小时|天|日|周|月|年)后|当天(?:晚|夜|下午|午后|清?晨)|那(?:天|晚|夜)之后|几天前|次晨|转眼间|几天过去|数日后|雪夜|雨夜|深夜|午夜|次の日|前の晩|前夜|the\s+next\s+(?:day|morning|afternoon|evening|night)|earlier\s+that\s+(?:day|night)|the\s+(?:previous\s+(?:day|night)|night\s+before)|(?:hours|days|weeks|months)\s+later|later\s+that\s+(?:day|night))/i;

// Leading scene-setting location header (Chinese / general), supporting bracketed location headers,
// "<optional subject>在<Location>..." clauses, and direct "<Location>[里内中前后旁][。：:，,、\n]" headers.
const LOCATION_SUFFIX = '(?:站台|车站|站口|旅店|客栈|酒馆|茶室|茶楼|茶馆|书房|大厅|拍卖厅|会议厅|展厅|教室|病房|急诊室|诊室|修车铺|店铺|铺子|工厂|车间|仓库|库房|塔楼|[东西南北中]?塔|[东西南北中]?苑|[东西南北中]?院|[东西南北中]?门|钟楼|码头|港口|广场|公园|医院|学校|房间|客厅|卧室|厨房|巷口|街口|城门|宫殿|神殿|营地|森林|海边|屋顶|天台|地下室|走廊|办公室|咖啡馆|酒吧|驿站|渡口|山洞|庭院|阁楼|密室|船舱|车厢|甲板|山谷|木屋|集市|药铺|府邸|大门|后院|前厅|街角|桥头|教堂|礼堂|图书馆|实验室|操场|宿舍|商店|酒肆|书店|餐厅|饭馆|画室)';
const BRACKET_LOCATION_HEADER_RE = new RegExp(`^\\s*【\\s*(?:(?:地点|场景)\\s*[：:]\\s*([^】\\n]{1,16})|([\\u4e00-\\u9fa5A-Za-z0-9·]{0,10}${LOCATION_SUFFIX}))\\s*】`);
const TIME_PLUS_LOCATION_HEADER_RE = new RegExp(`^\\s*(?:前一[晚夜天日]|次日[^，,。\\n]{0,4}|翌[日晨夜朝]|第二[天日]|当[晚夜天]|清晨|午后|傍晚|深夜|半夜|雪夜|雨夜|午夜)[，,、\\s]*(?:在\\s*)?([\\u4e00-\\u9fa5A-Za-z0-9·]{0,12}${LOCATION_SUFFIX})(?:[里内中前后旁])?(?=[。：:，,、\\n]|$)`);
const PREP_LOCATION_HEADER_RE = new RegExp(`^\\s*(?:([\\u4e00-\\u9fa5]{1,2})?在\\s*)([\\u4e00-\\u9fa5A-Za-z0-9·]{0,8}${LOCATION_SUFFIX})(?:[里内中前后旁])?`);
const NON_SUBJECT_VERB_BEFORE_ZAI_RE = /[站坐留住待呆停躺趴蹲靠倚藏躲放落走跑回倒挂贴刻写印掉摔撞]$/;
const DIRECT_LOCATION_HEADER_RE = new RegExp(`^\\s*([\\u4e00-\\u9fa5A-Za-z0-9·]{0,10}${LOCATION_SUFFIX})(?:[里内中前后旁])?(?=[。：:，,、\\n]|$)`);

// Conversational / immediate-response continuation cues at message start.
const ANAPHORIC_START_RE = /^\s*(?:那(?!天|晚|夜|日|时|年|月|周|次|回|阵|之后|以后)(?:我|就|好|你|他|她|咱们|我们|你们|他们|这个|那个|把|件|封|张|份|条|只|根|块|本|支|枚|处|边|里|儿|[\u4e00-\u9fa5]{1,3}(?:呢|吗|放|在|去|怎么|哪))|好吧|好，|好的|嗯[，,。]|行[，,。]|明白|收到|于是|所以|因此|听见|听到|听完|闻言|接着|随即|见状|然后|因为|可是|但是|不过|其实|原来|既然|我把|我已经|我已|我接过|我点头|我点了点头|我收起|我连忙|我应了|我赶紧|我低头|我抬头|她把|他把|她接过|他接过|well,|then\b|so\b|okay\b|alright\b|hearing\s+that|i\s+(?:hid|put|kept|gave|left|took|tucked|placed|stashed|handed)\b)/i;

// Directive / handoff / question cues at message end suggesting an immediate reply follows.
const HANDOFF_END_RE = /(?:[？?]|记住|拿着|给我|别忘了|快走|等等|在这里|跟紧|小心|答应我|一言为定|听懂了吗|明白了吗|如何|怎么样|你呢|好吗|行吗)[。！!？”"」』\s]*$/;

// First/second-person or active-scene deictic markers distinguishing in-scene dialogue from standalone ambient narration.
const DIALOGUE_DEIXIS_RE = /(?:我|你|咱|您|这个|那个|这里|那里|这样|这么|这些|那些|私|僕|俺|君|\b(?:I|me|my|you|your|we|us|this|that|here|these|those)\b)/i;

const COMMON_STOP_TERMS = new Set([
    '那个', '这个', '什么', '怎么', '为什么', '哪里', '时候', '东西', '后来', '以前', '曾经', '当时',
    '当初', '上次', '那晚', '那天', '那夜', '那次', '已经', '还是', '就是', '可以', '没有', '不是',
    '一个', '一些', '一下', '这里', '那里', '自己', '我们', '你们', '他们', '她们', '记得', '知道',
    '说话', '说道', '说了', '告诉', '问道', '回答', '干什么', '在这里',
]);

function normalizeSpeaker(rawName) {
    const clean = String(rawName || '').trim();
    return clean;
}

export function isConcreteSpeaker(name) {
    const clean = normalizeSpeaker(name);
    if (!clean) return false;
    return !GENERIC_SPEAKER_RE.test(clean);
}

export function extractLeadingLocation(text) {
    const s = String(text || '').trim();
    const mTimeLoc = s.match(TIME_PLUS_LOCATION_HEADER_RE);
    if (mTimeLoc?.[1]) {
        const loc = mTimeLoc[1].trim();
        if (loc.length >= 2 && !loc.includes('在')) return loc;
    }
    const mBracket = s.match(BRACKET_LOCATION_HEADER_RE);
    if (mBracket) {
        const loc = String(mBracket[1] || mBracket[2] || '').trim();
        if (loc.length >= 2) return loc;
    }
    const mPrep = s.match(PREP_LOCATION_HEADER_RE);
    if (mPrep?.[2]) {
        const prefix = String(mPrep[1] || '');
        const loc = mPrep[2].trim();
        if (loc.length >= 2 && !loc.includes('在') && (!prefix || !NON_SUBJECT_VERB_BEFORE_ZAI_RE.test(prefix))) {
            return loc;
        }
    }
    const mDirect = s.match(DIRECT_LOCATION_HEADER_RE);
    if (mDirect?.[1]) {
        const loc = mDirect[1].trim();
        if (loc.length >= 2 && !loc.includes('在')) return loc;
    }
    return '';
}

export function hasLeadingTimeJump(text) {
    return LEADING_TIME_JUMP_RE.test(String(text || '').trim());
}

export function hasExplicitDivider(text) {
    return EXPLICIT_DIVIDER_RE.test(String(text || ''));
}

export function extractContentTerms(text) {
    const tokens = tokenizeBm25Text(text || '');
    const out = new Set();
    for (const tok of tokens) {
        if (!tok || tok.length < 2) continue;
        if (COMMON_STOP_TERMS.has(tok)) continue;
        if (/^\d+$/.test(tok)) continue;
        out.add(tok);
    }
    return out;
}

/**
 * Extracts compact structural scene boundary signals for a single cleaned floor text.
 * Shared between Phase 1 scene read-back and Phase 2 incremental hierarchical directory segmentation.
 */
export function analyzeSceneFloorSignals(cleanedText, speakerName = '', { isUser = false, isHidden = false } = {}) {
    const text = String(cleanedText || '').trim();
    const speaker = normalizeSpeaker(speakerName || (isUser ? '用户' : ''));
    const concreteSpeaker = isConcreteSpeaker(speaker);
    const isNarrator = !concreteSpeaker && /^(?:旁白|叙述者|叙述|narrator|story|gm|dm)$/i.test(speaker);
    return {
        speaker,
        concreteSpeaker,
        isNarrator,
        isUser: Boolean(isUser),
        isHidden: Boolean(isHidden),
        leadingLocation: extractLeadingLocation(text),
        leadingTimeJump: hasLeadingTimeJump(text),
        explicitDivider: hasExplicitDivider(text),
        anaphoricStart: ANAPHORIC_START_RE.test(text),
        handoffEnd: HANDOFF_END_RE.test(text),
        dialogueDeixis: DIALOGUE_DEIXIS_RE.test(text),
        terms: extractContentTerms(text),
    };
}

function countSharedTerms(setA, setB) {
    if (!setA.size || !setB.size) return 0;
    let count = 0;
    for (const term of setA) {
        if (setB.has(term)) count += 1;
    }
    return count;
}

function buildFloorMeta(floorId, scope, transformFloorText = null) {
    const info = scope.getFloorInfo(floorId);
    if (!info) return null;
    const rawText = String(info.cleanedText || '').trim();
    if (!rawText) return null;
    const speaker = normalizeSpeaker(info.message?.name || (info.message?.is_user ? '用户' : ''));
    const text = typeof transformFloorText === 'function'
        ? String(transformFloorText(floorId, rawText, { speaker, isUser: Boolean(info.message?.is_user), isHidden: Boolean(info.message?.is_system) }) || '').trim()
        : rawText;
    if (!text) return null;
    const concreteSpeaker = isConcreteSpeaker(speaker);
    const isNarrator = !concreteSpeaker && /^(?:旁白|叙述者|叙述|narrator|story|gm|dm)$/i.test(speaker);
    const leadingLocation = extractLeadingLocation(text);
    const leadingTimeJump = hasLeadingTimeJump(text);
    const explicitDivider = hasExplicitDivider(text);
    const terms = extractContentTerms(text);
    return {
        floorId,
        speaker,
        concreteSpeaker,
        isNarrator,
        isUser: Boolean(info.message?.is_user),
        isHidden: Boolean(info.message?.is_system),
        variantKey: info.variantKey || '0',
        cleanedHash: info.cleanedHash || getHash(text),
        text,
        leadingLocation,
        leadingTimeJump,
        explicitDivider,
        anaphoricStart: ANAPHORIC_START_RE.test(text),
        handoffEnd: HANDOFF_END_RE.test(text),
        dialogueDeixis: DIALOGUE_DEIXIS_RE.test(text),
        terms,
    };
}

/**
 * Evaluates whether `neighbor` can join the current contiguous scene across `edge` in `direction` ('left' | 'right').
 * Returns `{ ok: boolean, reason: string, signal?: string }`.
 */
export function evaluateNeighborStep({ edge, neighbor, direction, sceneSpeakers, sceneLocations, explicitBounds = null }) {
    if (!edge || !neighbor) return { ok: false, reason: 'missing_floor_meta' };

    // Verified explicit bounds take precedence for boundary demarcation (still subject to live-scope validity).
    if (explicitBounds && Number.isInteger(explicitBounds.start) && Number.isInteger(explicitBounds.end)) {
        if (neighbor.floorId < explicitBounds.start || neighbor.floorId > explicitBounds.end) {
            return { ok: false, reason: 'explicit_scene_boundary' };
        }
        return { ok: true, reason: 'within_explicit_scene_bounds', signal: 'explicit_bounds' };
    }

    // Hard boundary checks (explicit transitions & dividers).
    if (direction === 'right') {
        if (neighbor.explicitDivider) return { ok: false, reason: 'scene_divider_right' };
        if (neighbor.leadingTimeJump) return { ok: false, reason: 'scene_time_transition_right' };
        if (neighbor.leadingLocation) {
            const sameLoc = sceneLocations.size > 0 && [...sceneLocations].some(loc =>
                loc === neighbor.leadingLocation || loc.includes(neighbor.leadingLocation) || neighbor.leadingLocation.includes(loc),
            );
            if (!sameLoc) return { ok: false, reason: 'scene_location_transition_right' };
        }
        // Narrator summary/interlude after character dialogue with no shared topic/entities -> scene cut.
        if (neighbor.isNarrator && !edge.isNarrator) {
            const shared = countSharedTerms(edge.terms, neighbor.terms);
            const mentionsSpeaker = [...sceneSpeakers].some(sp => sp && neighbor.text.includes(sp));
            if (shared === 0 && !mentionsSpeaker) {
                return { ok: false, reason: 'narrator_shift_no_continuity_right' };
            }
        }
    } else {
        // Probing LEFT: if current left edge ALREADY opened a new scene (time jump, divider, or scene-setting location header),
        // do NOT pull in the previous floor across that scene opening!
        if (edge.explicitDivider) return { ok: false, reason: 'scene_divider_at_edge_left' };
        if (edge.leadingTimeJump) return { ok: false, reason: 'scene_time_opening_at_edge_left' };
        if (edge.leadingLocation) {
            const prevSameLoc = Boolean(neighbor.leadingLocation && (
                neighbor.leadingLocation === edge.leadingLocation
                || neighbor.leadingLocation.includes(edge.leadingLocation)
                || edge.leadingLocation.includes(neighbor.leadingLocation)
            )) || neighbor.text.includes(edge.leadingLocation);
            if (!prevSameLoc || neighbor.leadingTimeJump || neighbor.isNarrator) {
                return { ok: false, reason: 'scene_location_opening_at_edge_left' };
            }
        }
        if (neighbor.leadingTimeJump && neighbor.isNarrator) {
            return { ok: false, reason: 'scene_time_narrator_left' };
        }
        // If the left neighbor opens a DIFFERENT explicit location from the active scene, stop before pulling it in.
        if (neighbor.leadingLocation && sceneLocations.size > 0) {
            const sameLoc = [...sceneLocations].some(loc =>
                loc === neighbor.leadingLocation || loc.includes(neighbor.leadingLocation) || neighbor.leadingLocation.includes(loc),
            );
            if (!sameLoc) return { ok: false, reason: 'scene_location_transition_left' };
        }
        if (neighbor.isNarrator && !edge.isNarrator) {
            const shared = countSharedTerms(edge.terms, neighbor.terms);
            const mentionsSpeaker = [...sceneSpeakers].some(sp => sp && neighbor.text.includes(sp));
            if (shared === 0 && !mentionsSpeaker) {
                return { ok: false, reason: 'narrator_shift_no_continuity_left' };
            }
        }
    }

    // Positive continuity signals: NEVER merge unrelated scenes merely because the same speaker name appears
    // or because user/assistant roles alternate on ambient third-person boilerplate!
    const sharedTerms = countSharedTerms(edge.terms, neighbor.terms);
    const sameConcreteSpeaker = neighbor.concreteSpeaker && sceneSpeakers.has(neighbor.speaker);
    const dialogueTurnLink = direction === 'right'
        ? (neighbor.anaphoricStart || edge.handoffEnd)
        : (edge.anaphoricStart || neighbor.handoffEnd);
    const bothDialogueDeictic = edge.dialogueDeixis && neighbor.dialogueDeixis;
    const directExchangePair = (edge.isUser !== neighbor.isUser)
        && !edge.isNarrator && !neighbor.isNarrator
        && (dialogueTurnLink || sharedTerms > 0 || bothDialogueDeictic);

    if (dialogueTurnLink && !neighbor.isNarrator) {
        return { ok: true, reason: 'dialogue_action_continuation', signal: 'discourse' };
    }
    if (sharedTerms >= 1 && !neighbor.leadingTimeJump) {
        return { ok: true, reason: 'shared_entity_or_topic_continuity', signal: 'lexical' };
    }
    if (directExchangePair) {
        return { ok: true, reason: 'alternating_dialogue_turn', signal: 'dialogue_pair' };
    }
    if (sameConcreteSpeaker && bothDialogueDeictic && !neighbor.leadingLocation) {
        return { ok: true, reason: 'same_participant_dialogue_continuity', signal: 'speaker_deixis' };
    }
    if (direction === 'left' && sameConcreteSpeaker && edge.isUser !== neighbor.isUser && edge.handoffEnd
        && !edge.isNarrator && !neighbor.isNarrator && !neighbor.leadingTimeJump && !neighbor.explicitDivider) {
        return { ok: true, reason: 'same_participant_question_leadin', signal: 'speaker_question' };
    }

    return { ok: false, reason: 'insufficient_continuity' };
}

/**
 * Resolves the narrowest valid chapter coverage range containing `anchorFloor`, if any.
 * Chapter bounds ONLY clamp the maximum probe window; they never prove an entire chapter is one scene.
 */
export function resolveChapterBoundsForFloor(anchorFloor, chapterEvents = []) {
    if (!Number.isInteger(anchorFloor) || !Array.isArray(chapterEvents) || !chapterEvents.length) return null;
    const floorCov = summaryFloorCoverage({ sourceStart: anchorFloor, sourceEnd: anchorFloor });
    let best = null;
    for (const ev of chapterEvents) {
        if (!ev || ev.externalImport || ev.carriedOver) continue;
        const cov = summaryFloorCoverage(ev);
        if (!cov || !coversSummaryFloors(cov, floorCov)) continue;
        const span = cov.end - cov.start;
        if (!best || (cov.floors && !best.floors) || span < (best.end - best.start)) {
            best = cov;
        }
    }
    return best ? { start: best.start, end: best.end, floors: best.floors || null } : null;
}

/**
 * Probes at most `maxLeft` floors left and `maxRight` floors right of `anchorFloor`
 * within `scope`, `chapterBounds`, and optional verified `explicitBounds`.
 *
 * Floors already visible in the recent context window (`scope.isFloorRecentVisible`)
 * may assist boundary checking if needed, but are NEVER included in the injected span
 * (and excluding them sets `complete: false` so a cropped scene is never called complete).
 */
export function probeLocalScene({
    anchorFloor,
    scope,
    chapterBounds = null,
    explicitBounds = null,
    maxLeft = DEFAULT_SCENE_MAX_LEFT,
    maxRight = DEFAULT_SCENE_MAX_RIGHT,
    isFloorAllowed = null,
    transformFloorText = null,
} = {}) {
    const anchorId = Number(anchorFloor);
    const boundedLeft = Math.max(0, Math.min(6, Math.floor(Number(maxLeft ?? DEFAULT_SCENE_MAX_LEFT))));
    const boundedRight = Math.max(0, Math.min(6, Math.floor(Number(maxRight ?? DEFAULT_SCENE_MAX_RIGHT))));

    if (!scope || !Number.isInteger(anchorId) || !scope.isFloorAllowedForScene(anchorId) || scope.isFloorRecentVisible(anchorId)) {
        return null;
    }
    const anchorMeta = buildFloorMeta(anchorId, scope, transformFloorText);
    if (!anchorMeta) return null;
    if (typeof isFloorAllowed === 'function' && !isFloorAllowed(anchorId, anchorMeta)) {
        return null;
    }

    const minAllowed = Math.max(
        0,
        chapterBounds && Number.isInteger(chapterBounds.start) ? chapterBounds.start : 0,
        explicitBounds && Number.isInteger(explicitBounds.start) ? explicitBounds.start : 0,
    );
    const maxAllowed = Math.min(
        scope.effectiveMaxFloor,
        chapterBounds && Number.isInteger(chapterBounds.end) ? chapterBounds.end : scope.effectiveMaxFloor,
        explicitBounds && Number.isInteger(explicitBounds.end) ? explicitBounds.end : scope.effectiveMaxFloor,
    );

    const floorMetas = new Map([[anchorId, anchorMeta]]);
    const sceneSpeakers = new Set();
    const sceneLocations = new Set();
    if (anchorMeta.concreteSpeaker) sceneSpeakers.add(anchorMeta.speaker);
    if (anchorMeta.leadingLocation) sceneLocations.add(anchorMeta.leadingLocation);

    const acceptedLeft = [];
    const acceptedRight = [];
    const probedFloors = [anchorId];
    const rejectedFloors = [];
    let recentOverlapExcluded = false;
    let visibilityTruncated = false;

    // Probe LEFT
    let leftBoundaryConfirmed = false;
    let boundaryLeftReason = '';
    let curLeft = anchorMeta;
    for (let step = 1; step <= boundedLeft; step++) {
        const nextId = anchorId - step;
        if (nextId < minAllowed) {
            leftBoundaryConfirmed = true;
            boundaryLeftReason = explicitBounds && nextId < explicitBounds.start
                ? 'explicit_scene_boundary'
                : (chapterBounds && nextId < chapterBounds.start ? 'chapter_boundary' : 'chat_start');
            break;
        }
        probedFloors.push(nextId);
        if (chapterBounds?.floors && !chapterBounds.floors.has(nextId)) {
            leftBoundaryConfirmed = true;
            boundaryLeftReason = 'chapter_membership_boundary';
            rejectedFloors.push({ floor: nextId, reason: boundaryLeftReason });
            break;
        }
        // Empty, unreadable, or visibility-restricted floors truncate probing WITHOUT confirming a true scene boundary!
        if (scope.chat?.[nextId] && !String(scope.chat[nextId].mes || '').trim()) {
            visibilityTruncated = true;
            boundaryLeftReason = 'empty_or_unreadable_floor';
            rejectedFloors.push({ floor: nextId, reason: boundaryLeftReason });
            break;
        }
        if (!scope.isFloorAllowedForScene(nextId)) {
            visibilityTruncated = true;
            boundaryLeftReason = 'floor_out_of_scope_or_disallowed';
            rejectedFloors.push({ floor: nextId, reason: boundaryLeftReason });
            break;
        }
        const meta = buildFloorMeta(nextId, scope, transformFloorText);
        if (!meta) {
            visibilityTruncated = true;
            boundaryLeftReason = 'empty_or_unreadable_floor';
            rejectedFloors.push({ floor: nextId, reason: boundaryLeftReason });
            break;
        }
        if (typeof isFloorAllowed === 'function' && !isFloorAllowed(nextId, meta)) {
            visibilityTruncated = true;
            boundaryLeftReason = 'floor_restricted_by_perspective_or_temporal';
            rejectedFloors.push({ floor: nextId, reason: boundaryLeftReason });
            break;
        }
        const verdict = evaluateNeighborStep({
            edge: curLeft,
            neighbor: meta,
            direction: 'left',
            sceneSpeakers,
            sceneLocations,
            explicitBounds,
        });
        if (!verdict.ok) {
            leftBoundaryConfirmed = true;
            boundaryLeftReason = verdict.reason;
            rejectedFloors.push({ floor: nextId, reason: verdict.reason });
            break;
        }
        if (scope.isFloorRecentVisible(nextId)) {
            recentOverlapExcluded = true;
            boundaryLeftReason = 'recent_context_window';
            rejectedFloors.push({ floor: nextId, reason: 'recent_context_window' });
            break;
        }
        floorMetas.set(nextId, meta);
        if (meta.concreteSpeaker) sceneSpeakers.add(meta.speaker);
        if (meta.leadingLocation) sceneLocations.add(meta.leadingLocation);
        acceptedLeft.unshift(nextId);
        curLeft = meta;
    }
    if (!leftBoundaryConfirmed && !recentOverlapExcluded && !visibilityTruncated) {
        const nextBeyond = anchorId - boundedLeft - 1;
        if (nextBeyond < minAllowed) {
            leftBoundaryConfirmed = true;
            boundaryLeftReason = explicitBounds && nextBeyond < explicitBounds.start
                ? 'explicit_scene_boundary'
                : (chapterBounds && nextBeyond < chapterBounds.start ? 'chapter_boundary' : 'chat_start');
        } else if (curLeft.leadingLocation || curLeft.leadingTimeJump || curLeft.explicitDivider) {
            leftBoundaryConfirmed = true;
            boundaryLeftReason = 'edge_scene_opening_confirmed';
        } else {
            boundaryLeftReason = 'probe_limit_reached';
        }
    }

    // Probe RIGHT
    let rightBoundaryConfirmed = false;
    let boundaryRightReason = '';
    let curRight = anchorMeta;
    for (let step = 1; step <= boundedRight; step++) {
        const nextId = anchorId + step;
        if (nextId > maxAllowed) {
            rightBoundaryConfirmed = true;
            boundaryRightReason = explicitBounds && nextId > explicitBounds.end
                ? 'explicit_scene_boundary'
                : (chapterBounds && nextId > chapterBounds.end ? 'chapter_boundary' : 'chat_end');
            break;
        }
        probedFloors.push(nextId);
        if (chapterBounds?.floors && !chapterBounds.floors.has(nextId)) {
            rightBoundaryConfirmed = true;
            boundaryRightReason = 'chapter_membership_boundary';
            rejectedFloors.push({ floor: nextId, reason: boundaryRightReason });
            break;
        }
        if (scope.chat?.[nextId] && !String(scope.chat[nextId].mes || '').trim()) {
            visibilityTruncated = true;
            boundaryRightReason = 'empty_or_unreadable_floor';
            rejectedFloors.push({ floor: nextId, reason: boundaryRightReason });
            break;
        }
        if (!scope.isFloorAllowedForScene(nextId)) {
            visibilityTruncated = true;
            boundaryRightReason = 'floor_out_of_scope_or_disallowed';
            rejectedFloors.push({ floor: nextId, reason: boundaryRightReason });
            break;
        }
        const meta = buildFloorMeta(nextId, scope, transformFloorText);
        if (!meta) {
            visibilityTruncated = true;
            boundaryRightReason = 'empty_or_unreadable_floor';
            rejectedFloors.push({ floor: nextId, reason: boundaryRightReason });
            break;
        }
        if (typeof isFloorAllowed === 'function' && !isFloorAllowed(nextId, meta)) {
            visibilityTruncated = true;
            boundaryRightReason = 'floor_restricted_by_perspective_or_temporal';
            rejectedFloors.push({ floor: nextId, reason: boundaryRightReason });
            break;
        }
        const verdict = evaluateNeighborStep({
            edge: curRight,
            neighbor: meta,
            direction: 'right',
            sceneSpeakers,
            sceneLocations,
            explicitBounds,
        });
        if (!verdict.ok) {
            rightBoundaryConfirmed = true;
            boundaryRightReason = verdict.reason;
            rejectedFloors.push({ floor: nextId, reason: verdict.reason });
            break;
        }
        if (scope.isFloorRecentVisible(nextId)) {
            recentOverlapExcluded = true;
            boundaryRightReason = 'recent_context_window';
            rejectedFloors.push({ floor: nextId, reason: 'recent_context_window' });
            break;
        }
        floorMetas.set(nextId, meta);
        if (meta.concreteSpeaker) sceneSpeakers.add(meta.speaker);
        if (meta.leadingLocation) sceneLocations.add(meta.leadingLocation);
        acceptedRight.push(nextId);
        curRight = meta;
    }
    if (!rightBoundaryConfirmed && !recentOverlapExcluded && !visibilityTruncated) {
        const nextBeyond = anchorId + boundedRight + 1;
        if (nextBeyond > maxAllowed) {
            rightBoundaryConfirmed = true;
            boundaryRightReason = explicitBounds && nextBeyond > explicitBounds.end
                ? 'explicit_scene_boundary'
                : (chapterBounds && nextBeyond > chapterBounds.end ? 'chapter_boundary' : 'chat_end');
        } else {
            boundaryRightReason = 'probe_limit_reached';
        }
    }

    const sourceFloors = [...acceptedLeft, anchorId, ...acceptedRight];
    const floorFingerprints = {};
    const lines = [];
    for (const fl of sourceFloors) {
        const meta = floorMetas.get(fl);
        floorFingerprints[fl] = { variantKey: meta.variantKey, cleanedHash: meta.cleanedHash };
        lines.push({
            floor: fl,
            speaker: meta.speaker,
            text: meta.text,
            anaphoricStart: meta.anaphoricStart,
            formatted: meta.speaker ? `${meta.speaker}：${meta.text}` : meta.text,
        });
    }

    // Complete ONLY when BOTH left & right true narrative boundaries were confirmed AND no floor was truncated by recent window or visibility/empty limits.
    const complete = Boolean(leftBoundaryConfirmed && rightBoundaryConfirmed && !recentOverlapExcluded && !visibilityTruncated);

    return {
        anchorFloor: anchorId,
        sourceFloors,
        probedFloors: [...new Set(probedFloors)].sort((a, b) => a - b),
        rejectedFloors,
        complete,
        recentOverlapExcluded,
        visibilityTruncated,
        boundaryLeftReason,
        boundaryRightReason,
        speakers: [...sceneSpeakers],
        locations: [...sceneLocations],
        floorFingerprints,
        lines,
    };
}

/**
 * Formats a contiguous subset of floors from a probed scene cleanly (preserving speaker, order, and verbatim prose).
 */
export function formatSceneSpanText(lines = []) {
    return lines.map(item => item.formatted || item.text).join('\n');
}

/**
 * Measures how well a scene span (its speakers + verbatim prose) corroborates the query & recent context.
 * Purely lexical & speaker-name based — zero domain/sample keywords.
 */
export function scoreSceneCorroboration(sceneLines, { queryText = '', recentContext = '' } = {}) {
    const queryNorm = normalizeLexicalText(queryText);
    const contextNorm = normalizeLexicalText(recentContext);
    const queryTerms = extractContentTerms(queryText);
    const contextTerms = extractContentTerms(recentContext);

    const matchedQueryTerms = new Set();
    const matchedContextTerms = new Set();
    const matchedSpeakers = new Set();
    let queryFloorHits = 0;
    let totalCorroboratedFloors = 0;

    for (const line of sceneLines) {
        const lineTerms = extractContentTerms(`${line.speaker || ''} ${line.text || ''}`);
        let hitQuery = false;
        let hitContext = false;
        for (const term of queryTerms) {
            if (lineTerms.has(term)) {
                matchedQueryTerms.add(term);
                hitQuery = true;
            }
        }
        for (const term of contextTerms) {
            if (lineTerms.has(term)) {
                matchedContextTerms.add(term);
                hitContext = true;
            }
        }
        const sp = normalizeSpeaker(line.speaker);
        if (isConcreteSpeaker(sp)) {
            const spNorm = normalizeLexicalText(sp);
            if (spNorm && queryNorm.includes(spNorm)) {
                matchedSpeakers.add(sp);
                hitQuery = true;
            } else if (spNorm && contextNorm.includes(spNorm)) {
                hitContext = true;
            }
        }
        if (hitQuery) queryFloorHits += 1;
        if (hitQuery || hitContext) totalCorroboratedFloors += 1;
    }

    // Recent context only modestly corroborates a scene that ALREADY matches actual user query terms/speakers,
    // and multi-floor bonus counts query-matched floors first so ambient filler never hijacks anchor selection.
    const hasQueryAnchor = matchedQueryTerms.size > 0 || matchedSpeakers.size > 0;
    const queryCoverage = queryTerms.size > 0 ? matchedQueryTerms.size / Math.min(queryTerms.size, 8) : 0;
    const contextCoverage = hasQueryAnchor && contextTerms.size > 0
        ? matchedContextTerms.size / Math.min(contextTerms.size, 8)
        : 0;
    const speakerBonus = Math.min(2, matchedSpeakers.size) * 0.45;
    const multiFloorHits = hasQueryAnchor ? queryFloorHits : 0;
    const multiFloorBonus = hasQueryAnchor ? Math.min(3, Math.max(0, multiFloorHits - 1)) * 0.22 : 0;
    const totalScore = hasQueryAnchor
        ? (queryCoverage * 1.2 + contextCoverage * 0.22 + speakerBonus + multiFloorBonus)
        : 0;

    return {
        totalScore: Number(totalScore.toFixed(4)),
        matchedQueryTermCount: matchedQueryTerms.size,
        matchedContextTermCount: matchedContextTerms.size,
        matchedSpeakerCount: matchedSpeakers.size,
        matchedQueryTerms,
        multiFloorHits,
    };
}

/**
 * Strong-anchor eligibility check: requires verifiable original-text prose evidence.
 * Explicitly rejects weak PPR-only hints, name-only hits, saved summaries, milestones,
 * summary-only matches, and vague queries with no concrete topic terms.
 */
export function isStrongProseAnchor(group, { threshold = 0.45, hasTopic = true } = {}) {
    if (!group || !hasTopic) return false;
    if (group.isSavedSummary || group.memoryHash || group.isFactMilestone) return false;
    if (group.weakHintOnly || group.summaryOnlyMatch) return false;
    if (!group.bodyText || !Number.isInteger(Number(group.messageId))) return false;
    const lex = Number(group.lexicalScore || 0);
    const sim = Number(group.embeddingScore ?? group.similarity ?? 0);
    const apiRerank = Number(group.apiRerankScore ?? 0);
    const combined = Number(group.rerankScore ?? group.score ?? 0);
    const apiVetoed = group.apiRerankScore !== undefined && group.apiRerankScore !== null
        && apiRerank < Math.min(0.25, threshold * 0.55)
        && combined < threshold;
    if (apiVetoed) return false;
    const hasLexical = group.lexicalEvidence === true && (lex >= 0.25 || (lex >= 0.10 && combined >= threshold));
    const hasVector = group.vectorEvidence === true && sim >= Math.max(threshold, 0.35) && combined >= threshold;
    const hasApiRerank = apiRerank >= Math.max(threshold, 0.55) && combined >= threshold
        && (group.lexicalEvidence === true || group.vectorEvidence === true || group.graphRelation === true || group.hierarchyRelation === true);
    const hasHierarchy = group.hierarchyRelation === true && group.hierarchyGrounded === true && combined >= Math.min(threshold, 0.40);
    const hasTemporal = group.temporalGrounded === true && Number(group.temporalPriorityBucket || 0) >= 2 && combined >= Math.min(threshold, 0.40);
    return hasLexical || hasVector || hasApiRerank || hasHierarchy || hasTemporal;
}

/**
 * Selects at most ONE scene read-back candidate from ranked `groups` (probing at most top 4 strong prose anchors).
 * When multiple strong prose candidates compete, multi-facet corroboration across verified local scenes
 * (query terms + query-mentioned speakers + recent context) resolves ambiguity cleanly without changing
 * baseline retrieval weights or hardcoding any keywords.
 */
export function selectSceneReadbackCandidate({
    groups = [],
    scope,
    queryText = '',
    recentContext = '',
    chapterEvents = [],
    explicitBounds = null,
    fixedAnchorFloor = null,
    threshold = 0.45,
    hasTopic = true,
    maxLeft = DEFAULT_SCENE_MAX_LEFT,
    maxRight = DEFAULT_SCENE_MAX_RIGHT,
    isFloorAllowed = null,
    transformFloorText = null,
} = {}) {
    if (!scope || !Array.isArray(groups) || !groups.length) return null;

    // Fixed-anchor mode (used in controlled benchmark/acceptance experiments only)
    if (Number.isInteger(fixedAnchorFloor)) {
        const anchorGroup = groups.find(g => !g.isSavedSummary && !g.memoryHash && !g.isFactMilestone && Number(g.messageId) === fixedAnchorFloor);
        if (!anchorGroup || !anchorGroup.bodyText) return null;
        const chapterBounds = resolveChapterBoundsForFloor(fixedAnchorFloor, chapterEvents);
        const scene = probeLocalScene({
            anchorFloor: fixedAnchorFloor,
            scope,
            chapterBounds,
            explicitBounds,
            maxLeft,
            maxRight,
            isFloorAllowed,
            transformFloorText,
        });
        if (!scene) return null;
        return {
            anchorGroup,
            scene,
            corroboration: scoreSceneCorroboration(scene.lines, { queryText, recentContext }),
            selectionReason: explicitBounds ? 'fixed_anchor_explicit_bounds' : 'fixed_anchor_auto_bounds',
        };
    }

    if (!hasTopic) return null;

    const hasPositiveTemporalTarget = groups.some(g => Number(g?.temporalPriorityBucket || 0) >= 2 && isStrongProseAnchor(g, { threshold, hasTopic }));
    const strongProse = groups
        .filter(g => {
            if (!isStrongProseAnchor(g, { threshold, hasTopic })) return false;
            // Never let a demoted superseded/refuted floor hijack the Scene Readback anchor slot
            // ahead of a live positive temporal target!
            if (hasPositiveTemporalTarget && Number(g?.temporalPriorityBucket || 0) < 0) return false;
            return true;
        })
        .slice(0, MAX_SCENE_CANDIDATE_PROBES);
    if (!strongProse.length) return null;

    const evaluated = [];
    for (let rankIdx = 0; rankIdx < strongProse.length; rankIdx++) {
        const group = strongProse[rankIdx];
        const anchorFloor = Number(group.messageId);
        const chapterBounds = resolveChapterBoundsForFloor(anchorFloor, chapterEvents);
        const scene = probeLocalScene({
            anchorFloor,
            scope,
            chapterBounds,
            explicitBounds,
            maxLeft,
            maxRight,
            isFloorAllowed,
            transformFloorText,
        });
        if (!scene) continue;
        const corroboration = scoreSceneCorroboration(scene.lines, { queryText, recentContext });
        const baseScore = Number(group.rerankScore ?? group.score ?? 0);
        const tempBucket = Number(group.temporalPriorityBucket || 0);
        // Reject noise / negation queries where neither query terms nor query speakers appear anywhere in the probed scene
        // (unless explicitly backed by a structural PPR graph relation).
        const hasVerifiedGrounding = corroboration.matchedQueryTermCount > 0
            || corroboration.matchedSpeakerCount > 0
            || group.graphRelation === true
            || (group.hierarchyRelation === true && group.hierarchyGrounded === true);
        if (!hasVerifiedGrounding) continue;
        const strongEnough = baseScore >= threshold
            || group.graphRelation === true
            || (group.hierarchyRelation === true && group.hierarchyGrounded === true)
            || (group.temporalGrounded === true && tempBucket >= 2)
            || (group.lexicalEvidence === true && (corroboration.matchedSpeakerCount > 0 || corroboration.multiFloorHits >= 2 || corroboration.matchedContextTermCount > 0 || Number(group.lexicalScore || 0) >= 0.6));
        if (!strongEnough) continue;
        // Combine original rank score with verified query-grounded scene corroboration (dominant base score preserved).
        const composite = baseScore + corroboration.totalScore * 0.45 + (tempBucket >= 2 ? 0.35 : 0);
        evaluated.push({
            anchorGroup: group,
            scene,
            corroboration,
            rankIdx,
            baseScore,
            tempBucket,
            composite,
        });
    }
    if (!evaluated.length) return null;

    // Protect a clearly dominant top strong anchor from being hijacked by a weak low-score candidate
    // unless the challenger genuinely covers strictly more query terms / speakers.
    const topAnchor = evaluated[0];
    const filtered = evaluated.filter(cand => {
        if (cand === topAnchor) return true;
        if (topAnchor.tempBucket >= 2 && cand.tempBucket < 2) return false;
        if (topAnchor.baseScore - cand.baseScore > 0.14
            && cand.corroboration.matchedQueryTermCount <= topAnchor.corroboration.matchedQueryTermCount
            && cand.corroboration.matchedSpeakerCount <= topAnchor.corroboration.matchedSpeakerCount) {
            return false;
        }
        return true;
    });

    filtered.sort((a, b) =>
        (b.tempBucket - a.tempBucket)
        || (b.composite - a.composite)
        || (b.corroboration.matchedSpeakerCount - a.corroboration.matchedSpeakerCount)
        || (b.corroboration.matchedQueryTermCount - a.corroboration.matchedQueryTermCount)
        || (a.rankIdx - b.rankIdx),
    );
    const best = filtered[0];

    return {
        anchorGroup: best.anchorGroup,
        scene: best.scene,
        corroboration: best.corroboration,
        selectionReason: best.rankIdx === 0
            ? 'top_strong_prose_anchor'
            : 'multi_facet_scene_corroboration',
    };
}

/**
 * Builds the strictly shrinking contiguous degradation ladder for a verified local scene:
 *   [fullScene (if fits maxFloorsAllowed), contiguous sub-span (k-1), ..., single anchor (1)]
 * Every variant preserves complete cleaned floors (never cuts mid-sentence), accurate `sourceFloors`,
 * truthful `sceneComplete` flag, and full provenance fingerprints for cache/render validation.
 */
export function buildSceneReadbackVariants({
    scene,
    anchorGroup,
    maxFloorsAllowed = 4,
    queryText = '',
    recentContext = '',
    scope = null,
    selectionReason = '',
} = {}) {
    if (!scene || !anchorGroup || !Array.isArray(scene.sourceFloors) || !scene.sourceFloors.length) return [];
    const capFloors = Math.max(0, Math.floor(Number(maxFloorsAllowed) || 0));
    if (capFloors <= 0) return [];

    const totalLen = scene.lines.length;
    const anchorIdx = scene.lines.findIndex(line => line.floor === scene.anchorFloor);
    if (anchorIdx < 0) return [];

    const maxK = Math.min(totalLen, capFloors);
    // Build a STRICTLY MONOTONIC nested chain W_1 ⊂ W_2 ⊂ ... ⊂ W_maxK growing outward from `anchorIdx`.
    // Because every larger window strictly contains every smaller window, increasing budget by 1 char
    // can NEVER drop a key line that was already preserved at a smaller budget!
    let lo = anchorIdx;
    let hi = anchorIdx;
    const nestedWindows = [{ startIdx: lo, endIdx: hi, slice: [scene.lines[anchorIdx]] }];
    const queryTerms = extractContentTerms(queryText);
    const contextTerms = extractContentTerms(recentContext);
    const queryNorm = normalizeLexicalText(queryText);
    const scoreStepLine = (lineIdx, side) => {
        const line = scene.lines[lineIdx];
        const lineTerms = extractContentTerms(line.text || '');
        let qHits = 0;
        for (const t of queryTerms) if (lineTerms.has(t)) qHits += 1;
        let cHits = 0;
        for (const t of contextTerms) if (lineTerms.has(t)) cHits += 1;
        const spNorm = isConcreteSpeaker(line.speaker) ? normalizeLexicalText(line.speaker) : '';
        const spHit = spNorm && queryNorm.includes(spNorm) ? 0.35 : 0;
        // Immediate reaction (anchor+1) carries the answer/outcome of an anchor directive when lexical gain ties.
        const immediateBonus = side === 'right' && lineIdx === anchorIdx + 1
            ? (line.anaphoricStart ? 0.45 : 0.25)
            : (side === 'left' && lineIdx === anchorIdx - 1 ? 0.12 : 0);
        return qHits * 1.2 + cHits * 0.4 + spHit + immediateBonus;
    };
    while (hi - lo + 1 < maxK) {
        const canLeft = lo > 0;
        const canRight = hi < totalLen - 1;
        if (!canLeft && !canRight) break;
        if (canLeft && canRight) {
            if (scoreStepLine(hi + 1, 'right') >= scoreStepLine(lo - 1, 'left')) hi += 1;
            else lo -= 1;
        } else if (canRight) {
            hi += 1;
        } else {
            lo -= 1;
        }
        nestedWindows.push({ startIdx: lo, endIdx: hi, slice: scene.lines.slice(lo, hi + 1) });
    }

    const variants = [];
    for (let wi = nestedWindows.length - 1; wi >= 0; wi--) {
        const bestWindow = nestedWindows[wi];

        const floors = bestWindow.slice.map(l => l.floor);
        const startFloor = floors[0];
        const endFloor = floors[floors.length - 1];
        const isFullSceneSpan = floors.length === scene.sourceFloors.length;
        const sceneComplete = Boolean(scene.complete && isFullSceneSpan);
        const degradedFromFullScene = !isFullSceneSpan;
        const isMultiFloor = floors.length > 1;
        const text = isMultiFloor
            ? formatSceneSpanText(bestWindow.slice)
            : (bestWindow.slice[0].formatted || bestWindow.slice[0].text);
        const fps = {};
        for (const fl of floors) {
            if (scene.floorFingerprints?.[fl]) fps[fl] = scene.floorFingerprints[fl];
        }
        const rawBodyTitle = String(anchorGroup?.bodyTitle || '').trim();
        const anchorTimePrefix = rawBodyTitle.includes(' · ')
            && !/^(?:助手|用户|楼层|旁白)\b/.test(rawBodyTitle)
            ? rawBodyTitle.split(' · ')[0].trim()
            : '';
        const title = isMultiFloor
            ? `${anchorTimePrefix ? `${anchorTimePrefix} · ` : ''}场景回读 #${startFloor}-#${endFloor}（锚点 #${scene.anchorFloor}）`
            : (rawBodyTitle || `助手 #${scene.anchorFloor}`);

        const variantReason = isMultiFloor
            ? (sceneComplete
                ? `场景回读：锚点 #${scene.anchorFloor} 扩展同幕 #${startFloor}-#${endFloor}（共 ${floors.length} 楼，完整）`
                : `场景回读：锚点 #${scene.anchorFloor} 局部回读 #${startFloor}-#${endFloor}（共 ${floors.length}/${scene.sourceFloors.length} 楼）`)
            : (totalLen > 1
                ? `场景回读降级：仅保留锚点 #${scene.anchorFloor} 原文`
                : `锚点 #${scene.anchorFloor} 原文命中（周边无同幕连续楼层）`);

        variants.push({
            id: isMultiFloor
                ? `scene-${scene.anchorFloor}-${startFloor}-${endFloor}`
                : (anchorGroup.id || `floor-${scene.anchorFloor}`),
            isSceneReadback: true,
            anchorFloor: scene.anchorFloor,
            messageId: scene.anchorFloor,
            sourceFloors: floors,
            sourceMessageIds: floors,
            sourceGroup: isMultiFloor ? `scene:${scene.anchorFloor}:${startFloor}-${endFloor}` : `floor:${scene.anchorFloor}`,
            sceneComplete,
            degradedFromFullScene,
            title,
            text,
            preview: text.slice(0, 220),
            floorFingerprints: fps,
            cleaningKey: scope?.cleaningKey || '',
            historyAnchor: scope?.historyAnchor || '',
            sourceChatIdentity: scope?.chatIdentity || '',
            sceneReadback: {
                anchorFloor: scene.anchorFloor,
                sourceFloors: floors,
                fullSceneFloors: scene.sourceFloors,
                probedFloors: scene.probedFloors,
                rejectedFloors: scene.rejectedFloors,
                complete: sceneComplete,
                degradedFromFullScene,
                boundaryLeftReason: scene.boundaryLeftReason,
                boundaryRightReason: scene.boundaryRightReason,
                selectionReason,
            },
            decisionReason: variantReason,
        });
    }

    return variants;
}

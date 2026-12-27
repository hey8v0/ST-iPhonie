// Pure summary overlay creation, identity resolution, participant role classification,
// and local event extraction extracted verbatim from veins/summary-events.js (R8B).
import { getHash } from '../shared/text.js';
import { matchKnownNamesInText } from '../shared/entity-match.js';
import { parseSummarySceneMeta } from '../facts/scene-frame.js';
import { analyzeProseEpistemicProfile } from '../temporal/conflict-epistemic.js';

export const SUMMARY_OVERLAY_VERSION = 1;

const SECRET_OR_PRIVATE_CUE_RE = /(?:私下|暗中|秘密|密谋|背地里|悄悄|隐瞒|不可告诉|不能让.{1,8}知道|绝不让.{1,8}(?:知道|知晓)|第四面墙|隐藏信息|暗杀|密信|私密|独自一人|偷偷|不为人知|卧底|真相是|真实身份|幕后黑手)/;
const GENERIC_NON_ENTITY_RE = /^(?:我们|你们|他们|她们|大家|众人|有人|无人|无|暂无|未知|今天|今日|昨日|明天|这里|那里|现在|随后|接着|然后|之后|此时|此时此刻|目前|本轮|本楼|剧情|摘要|事件|记录|过程|内容|状态|伏笔|台词|对话|情况|问题|事情|东西|地方|时间|地点|人物|角色|现场|方面|时候|一下|一起|一直|已经|开始|继续|决定|发现|表示|认为|提到|告诉|询问|回答|说道|离开|回到|来到|前往|进入|走出)$/;
const ITEM_OR_ANCHOR_SUFFIX_RE = /[\u4e00-\u9fa5]{1,5}(?:钥匙|发卡|玉佩|怀表|铜锁|密匣|船票|车票|机票|账本|账册|密信|印章|徽章|手帕|戒指|项链|匕首|木匣|地图|档案库|档案|名单|药方|药瓶|药钵|颗粒|信封|纸条|合同|契约|计划|协议|水闸|灯塔|书局|客栈|茶楼|茶室|书斋|银铺|工坊|染坊|温泉|老宅|医馆|驿站|水塔|教堂|酒会|大道|山口|码头|船坞|药铺|仓库|暗门|密室|地窖|阁楼|胸针|挂坠|玉坠|耳坠|手链|手镯|门牌|铁箱|铁牌|虎符|玉印|佩刀|长枪|茶盏|望远镜|罗盘|指南针|手风琴|胶片|相机|遗嘱|密本|卷宗|证物|录像|案件|失窃案|交易|行动|誓约|约定|失忆|心律不齐|烫伤|箭伤|沉船|失踪|火灾|失窃|谣言|毒药|暗杀)/g;
const ALPHANUM_CODE_ANCHOR_RE = /\b[A-Za-z]{1,6}[-_#]?\d{1,6}\b/g;
export const QUOTED_TITLE_RE = /[『「《“"]([^『』「」《》“”"]{2,24})[』」》”"]/;
const BAKEMONO_SECTION_RE = /^\s*(?:➤\s*)?(?:🎬|🎙️|🌍|🪢|💡)?\s*【([^】]{1,16})】\s*$/;
const BULLET_LINE_RE = /^\s*(?:[-*•▪▫◆◇▸►➤]|(?:\d{1,2}|[一二三四五六七八九十])[.、)）])\s+(.+)$/;
const CLAUSE_EVENT_SHIFT_RE = /(?:与此同时|另一边|另一方面|随后转场|转而|此外|另外|紧接着在|稍后在|之后又|第二件事|第三件事|同时在)/;
const LOCAL_TIME_CUE_RE = /(?:次日(?:清晨|清早|早晨|上午|中午|午后|下午|傍晚|晚间|晚上)?|翌日(?:清晨|上午|午后|晚间)?|当晚|当日|当天|清晨|清早|早晨|早上|上午|正午|中午|午后|下午|傍晚|黄昏|入夜|晚间|晚上|夜晚|夜里|睡前|深夜|午夜|半夜|凌晨|早饭后|午饭后|晚饭后)/;
const LOCAL_LOCATION_CUE_RE = /(?:在|于|到|去|前往|来到|回到|走进|进入|躲进|藏进|留在|坐在|潜入|赶到|约在)([\u4e00-\u9fa5]{1,8}(?:咖啡馆|排练厅|音乐厅|候车室|旧书店|古董店|商场|操场|学校|茶楼|茶馆|书局|客栈|酒馆|药铺|码头|船坞|仓库|地窖|密室|阁楼|灯塔|广场|书房|厨房|客厅|卧室|教室|大厅|走廊|花园|山坡|桥头|车厢|餐厅|病房|礼堂|车站|戏院|画廊|钟楼|水闸|老宅|小院|餐桌旁))/;
export const DISTINCT_INSTANCE_MERGE_RE = /(?:另一枚|另一把|另一件|另一只|另一个|另一条|另一份|新买的|新打的|仿品|仿制|赝品|同款|不同的一|并非同一|不是同一|毫无关系|无关|新换的|另外一枚|另外一把)/;
const REMOTE_PARTICIPANT_RE = /(?:电话|来电|微信|短信|语音|视频通话|发消息|发来消息|发来的|邮件|电报|寄信|来信|书信|信中|话筒|那头|线上|远程)/;
const FLASHBACK_PARTICIPANT_RE = /(?:回忆|想起|回想|往事|当年|从前|童年|去年|三年前|五年前|十年前|梦里|梦中|旧信里|日记里)/;
const PLANNED_PARTICIPANT_RE = /(?:明天|明日|次日|后天|下周|稍后|打算|准备|计划|预计|尚未到达|还没到|还没来|在路上|即将抵达)/;
const PLANNED_ARRIVAL_VERB_RE = /(?:来|到|赶来|抵达|见面|会合|赴约|到达)/;
const DEPARTED_PARTICIPANT_RE = /(?:离开|告辞|离去|先走|先行离开|推门离开|起身离开|转身离去|辞别|走了|动身离开)/;
const MENTION_ONLY_PARTICIPANT_RE = /(?:提到|提及|说起|谈起|聊起|转述|听说|谈及|念叨|瞒着|不让|不敢说|准备送给|挑选了)/;

export function createEmptySummaryOverlay() {
    return {
        version: SUMMARY_OVERLAY_VERSION,
        bySummary: {},
        events: {},
        epistemicFacts: {},
        links: {},
        rejectedLinks: {},
        userNotes: {},
        lastSyncRevision: 0,
    };
}

export function ensureSummaryOverlay(state) {
    if (!state || typeof state !== 'object') return createEmptySummaryOverlay();
    const cur = state.summaryOverlay;
    if (!cur || typeof cur !== 'object' || cur.version !== SUMMARY_OVERLAY_VERSION) {
        state.summaryOverlay = createEmptySummaryOverlay();
        return state.summaryOverlay;
    }
    if (!cur.bySummary || typeof cur.bySummary !== 'object') cur.bySummary = {};
    if (!cur.events || typeof cur.events !== 'object') cur.events = {};
    if (!cur.epistemicFacts || typeof cur.epistemicFacts !== 'object') cur.epistemicFacts = {};
    if (!cur.links || typeof cur.links !== 'object') cur.links = {};
    if (!cur.rejectedLinks || typeof cur.rejectedLinks !== 'object') cur.rejectedLinks = {};
    if (!cur.userNotes || typeof cur.userNotes !== 'object') cur.userNotes = {};
    if (!Number.isFinite(Number(cur.lastSyncRevision))) cur.lastSyncRevision = 0;
    return cur;
}

function cleanPlainLine(raw) {
    return String(raw || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .trim();
}

function stripTagsPreserveLines(raw) {
    return String(raw || '')
        .replace(/\r\n/g, '\n')
        .replace(/<\/?(?:bakemono|summaryDraft|details|summary)\b[^>]*>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function clipText(raw, max = 220) {
    const s = String(raw || '').trim();
    if (s.length <= max) return s;
    return `${s.slice(0, Math.max(12, max - 1)).trim()}…`;
}

export function normalizeFloorList(summary) {
    const out = [];
    const seen = new Set();
    const push = v => {
        const n = Number(v);
        if (Number.isInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER && !seen.has(n)) {
            seen.add(n);
            out.push(n);
        }
    };
    if (Array.isArray(summary?.sourceMessageIds)) {
        for (const id of summary.sourceMessageIds) push(id);
    }
    if (!out.length && Number.isInteger(Number(summary?.messageId))) {
        push(summary.messageId);
    }
    if (!out.length && Number.isInteger(Number(summary?.sourceStart)) && Number.isInteger(Number(summary?.sourceEnd))) {
        const s = Number(summary.sourceStart);
        const e = Number(summary.sourceEnd);
        if (s >= 0 && e >= s && e - s <= 40) {
            for (let fl = s; fl <= e; fl += 1) push(fl);
        } else if (s >= 0) {
            push(s);
        }
    }
    out.sort((a, b) => a - b);
    return out;
}

export function classifySummarySourceKind(summary) {
    if (!summary || typeof summary !== 'object') return 'missing';
    if (summary.externalImport || summary.metadata?.externalImport) return 'external_import';
    if (summary.carriedOver || summary.metadata?.carriedOver || summary.sourceChatId || summary.metadata?.sourceChatId) {
        return 'branch_inherited';
    }
    const sk = String(summary.sourceKind || summary.metadata?.sourceKind || '').toLowerCase();
    if (sk === 'manual' || sk === 'user' || summary.editedByUser) return 'manual';
    if (sk === 'missing' || sk === 'fallback_prose') return 'missing';
    if (sk === 'bakemono' || sk === 'inline' || /<bakemono\b/i.test(String(summary.content || ''))) return 'inline';
    if (sk === 'turn' || sk === 'scan' || sk === 'generic') return 'generic';
    if (!summary.provenance && !Array.isArray(summary.sourceMessageIds) && Number.isInteger(Number(summary.messageId))) {
        return 'legacy';
    }
    return 'generic';
}

const summaryContentRevCache = new WeakMap();
function fastSummaryContentHash(summary, rawContent) {
    if (summary && typeof summary === 'object') {
        const cached = summaryContentRevCache.get(summary);
        if (cached && cached.raw === rawContent) return cached.rev;
        const rev = getHash(rawContent);
        summaryContentRevCache.set(summary, { raw: rawContent, rev });
        return rev;
    }
    return getHash(rawContent);
}

/**
 * Reuses existing summary identity, variant, revision, floor provenance, and save scope.
 * Only assigns a deterministic internal `sm:<hash>` identity when legacy/missing items lack a stable ID.
 */
export function resolveSummaryStableIdentity(summary, {
    summaryType = 'story',
    chatId = '',
    swipeVariant = '',
} = {}) {
    const rawContent = String(summary?.content ?? summary?.text ?? '');
    const sourceRevision = fastSummaryContentHash(summary, rawContent);
    const floors = normalizeFloorList(summary);
    const sourceKind = classifySummarySourceKind(summary);
    const saveScope = String(
        summary?.sourceChatId
        || summary?.metadata?.sourceChatId
        || summary?.provenance?.chatId
        || chatId
        || '',
    ).trim();
    const resolvedVariant = String(
        swipeVariant
        || summary?.swipeKey
        || summary?.provenance?.swipeKey
        || summary?.metadata?.swipeKey
        || '',
    ).trim();

    const existingStable = String(
        summary?.stableId
        || summary?.provenance?.summaryKey
        || summary?.id
        || summary?.hash
        || '',
    ).trim();
    const hasSyntheticKey = !existingStable;
    const summaryKey = existingStable
        ? `${summaryType}:${existingStable}`
        : `sm:${summaryType}:${getHash(`${saveScope}|${floors.join(',')}|${sourceRevision.slice(0, 12)}`)}`;

    return {
        summaryKey,
        summaryHash: String(summary?.hash || sourceRevision),
        summaryType,
        sourceRevision,
        sourceKind,
        sourceFloors: floors,
        primaryFloor: floors.length ? floors[floors.length - 1] : null,
        swipeVariant: resolvedVariant,
        saveScope,
        hasSyntheticKey,
        externalImport: sourceKind === 'external_import',
        carriedOver: sourceKind === 'branch_inherited',
    };
}

export function collectKnownEntitiesFromText(text, knownEntities = []) {
    const raw = String(text || '');
    if (!raw) return [];
    const found = [];
    const seen = new Set();
    const add = name => {
        const clean = String(name || '').trim();
        if (!clean || clean.length < 2 || clean.length > 20 || GENERIC_NON_ENTITY_RE.test(clean)) return;
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        found.push(clean);
    };

    const matchedKnown = matchKnownNamesInText(raw, knownEntities, { minLength: 2 });
    for (const name of matchedKnown) add(name);

    ITEM_OR_ANCHOR_SUFFIX_RE.lastIndex = 0;
    let m;
    while ((m = ITEM_OR_ANCHOR_SUFFIX_RE.exec(raw))) {
        add(m[0]);
        if (found.length >= 12) break;
    }

    ALPHANUM_CODE_ANCHOR_RE.lastIndex = 0;
    while ((m = ALPHANUM_CODE_ANCHOR_RE.exec(raw))) {
        add(m[0]);
        if (found.length >= 12) break;
    }

    return found.slice(0, 12);
}

function extractSegmentLocalTime(text = '') {
    const m = String(text || '').match(LOCAL_TIME_CUE_RE);
    return m ? m[0].trim() : '';
}

function extractSegmentLocalLocation(text = '', knownPlaces = []) {
    const raw = String(text || '');
    if (!raw) return '';
    if (Array.isArray(knownPlaces) && knownPlaces.length) {
        const matched = matchKnownNamesInText(raw, knownPlaces, { minLength: 1 });
        if (matched.length) return matched[0];
    }
    const m = raw.match(LOCAL_LOCATION_CUE_RE);
    return m && m[1] ? m[1].trim() : '';
}

function isPrepositionTargetInDeparture(sentence = '', personName = '') {
    const s = String(sentence || '');
    const idx = s.indexOf(personName);
    if (idx <= 0) return false;
    const before = s.slice(Math.max(0, idx - 3), idx);
    const after = s.slice(idx + personName.length, idx + personName.length + 6);
    return /[向朝对跟和同与]$/.test(before) && /^(?:告辞|辞别|道别|告别|挥手告别)/.test(after);
}

function classifyParticipantRole(person, strippedText, allKnownPeople, inSceneHeader) {
    const sentences = String(strippedText || '')
        .split(/[。！？!?；;\n]+/)
        .map(s => s.trim())
        .filter(Boolean);
    const relevant = [];
    for (const s of sentences) {
        const matched = matchKnownNamesInText(s, allKnownPeople, { minLength: 2 });
        if (matched.includes(person)) relevant.push(s);
    }
    if (!relevant.length) return inSceneHeader ? 'present' : 'mentioned';

    let hasDeparted = false;
    let hasRemote = false;
    let hasFlashback = false;
    let hasPlanned = false;
    let hasDirectNonRemote = false;

    for (const s of relevant) {
        const dep = DEPARTED_PARTICIPANT_RE.test(s) && !isPrepositionTargetInDeparture(s, person);
        if (dep) hasDeparted = true;
        const rem = REMOTE_PARTICIPANT_RE.test(s);
        if (rem) hasRemote = true;
        const fb = FLASHBACK_PARTICIPANT_RE.test(s);
        if (fb) hasFlashback = true;
        const pl = PLANNED_PARTICIPANT_RE.test(s) && PLANNED_ARRIVAL_VERB_RE.test(s);
        if (pl) hasPlanned = true;
        if (!rem && !fb && !pl && !MENTION_ONLY_PARTICIPANT_RE.test(s)) {
            hasDirectNonRemote = true;
        }
    }

    if (hasDeparted) return 'departed';
    if (inSceneHeader) return 'present';
    if (hasRemote && !hasDirectNonRemote) return 'remote';
    if (hasFlashback && !hasDirectNonRemote) return 'flashback';
    if (hasPlanned && !hasDirectNonRemote) return 'planned';
    return 'mentioned';
}

function deriveShortEventTitle(segmentText, fallbackTitle = '') {
    const raw = cleanPlainLine(segmentText);
    if (!raw) return clipText(fallbackTitle || '剧情事件', 28);
    const qm = raw.match(QUOTED_TITLE_RE);
    if (qm && qm[1] && qm[1].length >= 3 && qm[1].length <= 20) {
        return qm[1].trim();
    }
    const lead = raw
        .replace(/^(?:\[[^\]]+\]|【[^】]+】)\s*[：:]?\s*/, '')
        .split(/[。！？!?\n；;]/)[0]
        .trim();
    return clipText(lead || fallbackTitle || '剧情事件', 26);
}

/**
 * Extracts 1..N strictly isolated event segments from a single original summary without altering it.
 *
 * Isolation guarantee:
 * - Each event segment carries ONLY its own text span and snippet.
 * - Sibling events on the same floor NEVER bleed into one another's `evidenceSnippet`.
 * - `【第四面墙】` / hidden / private segments are isolated into their own `privacyRestricted: true` event
 *   (or tagged with `knownBy`/`hiddenFrom`), NEVER merged into public events on the same floor.
 * - When there is no clear multi-event structure, preserves the summary as a single cohesive event.
 */
function proseBigramSet(raw = '') {
    const norm = String(raw || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const set = new Set();
    for (let i = 0; i < norm.length - 1; i += 1) set.add(norm.slice(i, i + 2));
    return set;
}

/**
 * Cross-checks a compressed summary/event segment against its backing live floor prose so a
 * secrecy clause omitted during summarization (e.g. "绝不能让X知道" in floor prose) is STILL
 * inherited onto that specific event segment without falsely contaminating sibling public events!
 */
export function inheritLiveProseEpistemic(segmentText = '', backingProse = '', knownPeople = []) {
    const seg = String(segmentText || '').trim();
    const prose = String(backingProse || '').trim();
    if (!seg || !prose) return { isSecret: false, knownBy: [], hiddenFrom: [] };
    const cleanProse = stripTagsPreserveLines(prose);
    if (!cleanProse) return { isSecret: false, knownBy: [], hiddenFrom: [] };
    const segBi = proseBigramSet(seg);
    if (!segBi.size) return { isSecret: false, knownBy: [], hiddenFrom: [] };

    const rawParas = cleanProse.split(/\n+/).map(p => p.trim()).filter(Boolean);
    const units = rawParas.length >= 2
        ? rawParas
        : (cleanProse.match(/[^。！？!?]+[。！？!?]?/g) || []).map(p => p.trim()).filter(Boolean);
    const knownBy = new Set();
    const hiddenFrom = new Set();
    let isSecret = false;

    for (const u of units) {
        const uBi = proseBigramSet(u);
        if (!uBi.size) continue;
        let overlap = 0;
        for (const g of segBi) if (uBi.has(g)) overlap += 1;
        const ratio = overlap / Math.min(segBi.size, uBi.size);
        if (ratio < 0.25) continue;
        const ep = analyzeProseEpistemicProfile(u, { knownPeople });
        if (ep.secretInfo.isSecret) {
            isSecret = true;
            for (const k of ep.secretInfo.knownBy || []) knownBy.add(k);
            for (const h of ep.secretInfo.hiddenFrom || []) hiddenFrom.add(h);
        }
    }
    return {
        isSecret,
        knownBy: [...knownBy],
        hiddenFrom: [...hiddenFrom],
    };
}

export function extractLocalEventsFromSummary(summary, identity, {
    knownPeople = [],
    knownEntities = [],
    knownPlaces = [],
    backingProse = '',
} = {}) {
    const rawContent = String(summary?.content ?? summary?.text ?? '');
    const stripped = stripTagsPreserveLines(rawContent);
    if (!stripped) {
        return {
            title: String(summary?.title || ''),
            overview: '',
            time: '',
            location: '',
            participants: [],
            events: [],
        };
    }

    const sceneMeta = parseSummarySceneMeta(rawContent) || {};
    const titleMatch = rawContent.match(/『([^』\n]{1,36})』/);
    const summaryTitle = String(summary?.title || (titleMatch ? titleMatch[1].trim() : '') || deriveShortEventTitle(stripped));
    const lines = stripped.split('\n');

    // Parse structured sections if `<bakemono>` / markdown headers exist.
    const rawSegments = [];
    let currentSection = 'main';
    let mainBullets = [];
    let parallelBullets = [];
    let secretBullets = [];
    let quotes = [];
    let plainParagraphs = [];

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        // Skip classic slate header line & markdown summary heading.
        if (/^【[^】]*『[^』]*』[^】]*】$/.test(line) || /^📋\s*剧情摘要$/.test(line)) continue;
        if (/^(?:当前)?(?:时间|地点|场景|在场(?:人物|角色)?|本[轮楼批](?:出现|在场)角色)\s*[：:]/.test(line)) continue;

        const secMatch = line.match(BAKEMONO_SECTION_RE);
        if (secMatch) {
            const label = secMatch[1];
            if (/场记|事件|经过|剧情/.test(label)) currentSection = 'events';
            else if (/高光|收音|台词/.test(label)) currentSection = 'quotes';
            else if (/副镜|监视|平行/.test(label)) currentSection = 'parallel';
            else if (/暗线|伏笔/.test(label)) currentSection = 'threads';
            else if (/第四面墙|隐藏|秘密/.test(label)) currentSection = 'secret';
            else currentSection = 'main';
            continue;
        }
        if (/^[*_]?无[*_]?$/.test(line) || /^\[(?:未回收伏笔|✅\s*本回合回收)\]\s*[：:]\s*无$/.test(line)) {
            continue;
        }

        const bm = line.match(BULLET_LINE_RE);
        const content = bm ? bm[1].trim() : line.replace(/^>\s*/, '').trim();
        if (!content || content.length < 4) continue;

        if (currentSection === 'quotes' || line.startsWith('>')) {
            quotes.push(content);
        } else if (currentSection === 'secret') {
            secretBullets.push(content);
        } else if (currentSection === 'parallel') {
            parallelBullets.push(content);
        } else if (currentSection === 'events' || bm) {
            mainBullets.push(content);
        } else if (currentSection === 'threads') {
            if (!/：无$/.test(content)) mainBullets.push(content);
        } else {
            plainParagraphs.push(content);
        }
    }

    // Decide event segmentation cleanly:
    // 1. Multiple explicit bullet lines -> each bullet is an isolated event (capped at 8).
    // 2. Plain prose with explicit multi-paragraph / scene-shift cues -> split into distinct isolated events.
    // 3. Otherwise -> keep the whole summary as 1 cohesive event (never over-fragment!).
    const addSegment = (text, { section = 'main', forcePrivate = false } = {}) => {
        const clean = cleanPlainLine(text);
        if (!clean || clean.length < 4) return;
        const start = stripped.indexOf(text.trim());
        const end = start >= 0 ? start + text.trim().length : clean.length;
        const epProfile = analyzeProseEpistemicProfile(clean, { knownPeople });
        const proseEp = backingProse ? inheritLiveProseEpistemic(clean, backingProse, knownPeople) : { isSecret: false, knownBy: [], hiddenFrom: [] };
        const mergedKnown = [...new Set([...(epProfile.secretInfo.knownBy || []), ...(proseEp.knownBy || [])])];
        const mergedHidden = [...new Set([...(epProfile.secretInfo.hiddenFrom || []), ...(proseEp.hiddenFrom || [])])];
        const privacyRestricted = Boolean(forcePrivate || epProfile.secretInfo.isSecret || proseEp.isSecret || SECRET_OR_PRIVATE_CUE_RE.test(clean));
        rawSegments.push({
            text: clean,
            section,
            evidenceSpan: { start: Math.max(0, start), end: Math.max(0, end) },
            evidenceSnippet: clipText(clean, 220),
            privacyRestricted,
            knownBy: mergedKnown,
            hiddenFrom: mergedHidden,
        });
    };

    if (mainBullets.length >= 2) {
        for (const b of mainBullets.slice(0, 8)) addSegment(b, { section: 'events' });
    } else if (mainBullets.length === 1) {
        addSegment(mainBullets[0], { section: 'events' });
    }

    for (const p of parallelBullets.slice(0, 4)) {
        addSegment(p, { section: 'parallel', forcePrivate: SECRET_OR_PRIVATE_CUE_RE.test(p) });
    }
    for (const s of secretBullets.slice(0, 3)) {
        addSegment(s, { section: 'secret', forcePrivate: true });
    }

    if (!rawSegments.length) {
        if (plainParagraphs.length >= 2) {
            for (const para of plainParagraphs.slice(0, 8)) {
                addSegment(para, { section: 'paragraph' });
            }
        } else {
            const singleBody = plainParagraphs[0] || stripped;
            const shifted = singleBody.split(/[；;\n]+/).map(s => s.trim()).filter(s => s.length >= 8);
            if (shifted.length >= 2 && shifted.some(part => CLAUSE_EVENT_SHIFT_RE.test(part))) {
                for (const part of shifted.slice(0, 6)) addSegment(part, { section: 'clause' });
            } else if (shifted.length >= 2 && shifted.every(part => part.length >= 12)) {
                for (const part of shifted.slice(0, 6)) addSegment(part, { section: 'clause' });
            } else {
                addSegment(singleBody, { section: 'whole' });
            }
        }
    }

    // Attach direct quotes ONLY to the matching event (same speaker/entity overlap) — never leak across unrelated events!
    if (quotes.length && rawSegments.length) {
        for (const q of quotes) {
            const qClean = cleanPlainLine(q);
            if (!qClean) continue;
            if (rawSegments.length === 1) {
                if (!rawSegments[0].evidenceSnippet.includes(qClean.slice(0, 12))) {
                    rawSegments[0].evidenceSnippet = clipText(`${rawSegments[0].evidenceSnippet} ${qClean}`, 240);
                }
                continue;
            }
            const qEnts = collectKnownEntitiesFromText(qClean, [...knownPeople, ...knownEntities]);
            let bestIdx = -1;
            let bestOverlap = 0;
            for (let i = 0; i < rawSegments.length; i += 1) {
                if (rawSegments[i].privacyRestricted) continue;
                const segMatched = qEnts.length ? matchKnownNamesInText(rawSegments[i].text, qEnts, { minLength: 2 }) : [];
                const ov = segMatched.length;
                if (ov > bestOverlap) {
                    bestOverlap = ov;
                    bestIdx = i;
                }
            }
            if (bestIdx >= 0 && !rawSegments[bestIdx].evidenceSnippet.includes(qClean.slice(0, 12))) {
                rawSegments[bestIdx].evidenceSnippet = clipText(`${rawSegments[bestIdx].evidenceSnippet} ${qClean}`, 240);
            }
        }
    }

    const allKnown = [...new Set([...knownPeople, ...knownEntities])];
    const isMultiSegment = rawSegments.length >= 2;
    const segLocalTimes = rawSegments.map(seg => extractSegmentLocalTime(seg.text));
    const anySegmentHasLocalTime = segLocalTimes.some(Boolean);
    const events = rawSegments.map((seg, idx) => {
        const entities = collectKnownEntitiesFromText(seg.text, allKnown);
        const title = deriveShortEventTitle(seg.text, rawSegments.length === 1 ? summaryTitle : `${summaryTitle}#${idx + 1}`);
        const quotedMatch = seg.text.match(QUOTED_TITLE_RE);
        const quotedAnchor = quotedMatch && quotedMatch[1] && quotedMatch[1].length >= 3 ? quotedMatch[1].trim() : '';
        const localHash = getHash(`${identity.summaryKey}|${idx}|${seg.text.slice(0, 80)}`);
        const localTime = segLocalTimes[idx] || '';
        const localLocation = extractSegmentLocalLocation(seg.text, knownPlaces);
        const evTime = localTime || (!isMultiSegment || !anySegmentHasLocalTime ? (sceneMeta.time || '') : '');
        const evLocation = localLocation || (!isMultiSegment
            ? (sceneMeta.location || '')
            : (sceneMeta.location && seg.text.includes(sceneMeta.location) ? sceneMeta.location : ''));
        return {
            localEventKey: `ev:${localHash.slice(0, 12)}`,
            indexOnFloor: idx,
            title,
            quotedAnchor,
            overview: clipText(seg.text, 140),
            entities,
            time: evTime,
            location: evLocation,
            section: seg.section,
            evidenceSpan: seg.evidenceSpan,
            evidenceSnippet: seg.evidenceSnippet,
            privacyRestricted: seg.privacyRestricted,
            knownBy: seg.knownBy,
            hiddenFrom: seg.hiddenFrom,
        };
    });

    const headerPeople = (sceneMeta.people || []).map(p => String(p || '').trim()).filter(Boolean);
    const allPeoplePool = [...new Set([...headerPeople, ...knownPeople])].filter(Boolean);
    const headerPeopleSet = new Set(headerPeople);
    const participants = [];
    const seenPart = new Set();
    for (const p of headerPeople) {
        if (seenPart.has(p)) continue;
        seenPart.add(p);
        participants.push({
            name: p,
            role: classifyParticipantRole(p, stripped, allPeoplePool, true),
        });
    }
    const matchedBodyPeople = matchKnownNamesInText(stripped, allPeoplePool, { minLength: 2 });
    for (const person of matchedBodyPeople) {
        if (!person || seenPart.has(person)) continue;
        seenPart.add(person);
        participants.push({
            name: person,
            role: classifyParticipantRole(person, stripped, allPeoplePool, headerPeopleSet.has(person)),
        });
    }

    return {
        title: summaryTitle,
        overview: clipText(events.length === 1 ? events[0].overview : events.map(e => e.title).join('；'), 140),
        time: sceneMeta.time || '',
        location: sceneMeta.location || '',
        participants: participants.slice(0, 12),
        events,
    };
}


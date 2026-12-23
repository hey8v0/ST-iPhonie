/**
 * Phase 4B: Lossless Summary Overlay & Many-to-Many Multi-Event Model.
 *
 * Design principles:
 * - Original summary text (`storySummaries`, `stageSummaries`, `epicSummaries`, `blocks`) is NEVER mutated.
 * - Derived metadata, per-event splits, and cross-floor event attributions live strictly in `state.summaryOverlay`.
 * - Reuses existing summary identity (`id`/`hash`/`provenance`), variant (`swipeKey`), revision (`getHash(content)`),
 *   floor provenance (`sourceMessageIds`, positioning only), and save scope (`chatId` / `sourceChatId`).
 * - Supports all summary origins: inline `<bakemono>`, generic scan, handwritten/manual, legacy single-floor saves,
 *   missing summaries (local fallback), external imports, and branch-inherited summaries.
 * - 1 summary -> N isolated events: recalling Event #2 on floor F exposes ONLY Event #2's evidence snippet and NEVER
 *   drags private/sibling text from Event #1 or Event #3 on the same floor.
 * - 1 event -> M floor summaries: deleting, editing, or swiping one floor invalidates ONLY that floor's source entry,
 *   retaining remaining independent sources intact.
 *
 * Pure module: no DOM, no host, no persistence, 0 LLM requests, zero regex lookbehinds (iOS < 16.4 safe).
 */

import { getHash } from '../shared/text.js';
import { matchKnownNamesInText } from '../shared/entity-match.js';
import { parseSummarySceneMeta } from '../facts/scene-frame.js';
import { analyzeProseEpistemicProfile, isAllowedForPerspective } from '../temporal/conflict-epistemic.js';

export const SUMMARY_OVERLAY_VERSION = 1;

const SECRET_OR_PRIVATE_CUE_RE = /(?:私下|暗中|秘密|密谋|背地里|悄悄|隐瞒|不可告诉|不能让.{1,8}知道|绝不让.{1,8}(?:知道|知晓)|第四面墙|隐藏信息|暗杀|密信|私密|独自一人|偷偷|不为人知|卧底|真相是|真实身份|幕后黑手)/;
const GENERIC_NON_ENTITY_RE = /^(?:我们|你们|他们|她们|大家|众人|有人|无人|无|暂无|未知|今天|今日|昨日|明天|这里|那里|现在|随后|接着|然后|之后|此时|此时此刻|目前|本轮|本楼|剧情|摘要|事件|记录|过程|内容|状态|伏笔|台词|对话|情况|问题|事情|东西|地方|时间|地点|人物|角色|现场|方面|时候|一下|一起|一直|已经|开始|继续|决定|发现|表示|认为|提到|告诉|询问|回答|说道|离开|回到|来到|前往|进入|走出)$/;
const ITEM_OR_ANCHOR_SUFFIX_RE = /[\u4e00-\u9fa5]{1,5}(?:钥匙|发卡|玉佩|怀表|铜锁|密匣|船票|车票|机票|账本|账册|密信|印章|徽章|手帕|戒指|项链|匕首|木匣|地图|档案库|档案|名单|药方|药瓶|药钵|颗粒|信封|纸条|合同|契约|计划|协议|水闸|灯塔|书局|客栈|茶楼|茶室|书斋|银铺|工坊|染坊|温泉|老宅|医馆|驿站|水塔|教堂|酒会|大道|山口|码头|船坞|药铺|仓库|暗门|密室|地窖|阁楼|胸针|挂坠|玉坠|耳坠|手链|手镯|门牌|铁箱|铁牌|虎符|玉印|佩刀|长枪|茶盏|望远镜|罗盘|指南针|手风琴|胶片|相机|遗嘱|密本|卷宗|证物|录像|案件|失窃案|交易|行动|誓约|约定|失忆|心律不齐|烫伤|箭伤|沉船|失踪|火灾|失窃|谣言|毒药|暗杀)/g;
const ALPHANUM_CODE_ANCHOR_RE = /\b[A-Za-z]{1,6}[-_#]?\d{1,6}\b/g;
const QUOTED_TITLE_RE = /[『「《“"]([^『』「」《》“”"]{2,24})[』」》”"]/;
const BAKEMONO_SECTION_RE = /^\s*(?:➤\s*)?(?:🎬|🎙️|🌍|🪢|💡)?\s*【([^】]{1,16})】\s*$/;
const BULLET_LINE_RE = /^\s*(?:[-*•▪▫◆◇▸►➤]|(?:\d{1,2}|[一二三四五六七八九十])[.、)）])\s+(.+)$/;
const CLAUSE_EVENT_SHIFT_RE = /(?:与此同时|另一边|另一方面|随后转场|转而|此外|另外|紧接着在|稍后在|之后又|第二件事|第三件事|同时在)/;
const LOCAL_TIME_CUE_RE = /(?:次日(?:清晨|清早|早晨|上午|中午|午后|下午|傍晚|晚间|晚上)?|翌日(?:清晨|上午|午后|晚间)?|当晚|当日|当天|清晨|清早|早晨|早上|上午|正午|中午|午后|下午|傍晚|黄昏|入夜|晚间|晚上|夜晚|夜里|睡前|深夜|午夜|半夜|凌晨|早饭后|午饭后|晚饭后)/;
const LOCAL_LOCATION_CUE_RE = /(?:在|于|到|去|前往|来到|回到|走进|进入|躲进|藏进|留在|坐在|潜入|赶到|约在)([\u4e00-\u9fa5]{1,8}(?:咖啡馆|排练厅|音乐厅|候车室|旧书店|古董店|商场|操场|学校|茶楼|茶馆|书局|客栈|酒馆|药铺|码头|船坞|仓库|地窖|密室|阁楼|灯塔|广场|书房|厨房|客厅|卧室|教室|大厅|走廊|花园|山坡|桥头|车厢|餐厅|病房|礼堂|车站|戏院|画廊|钟楼|水闸|老宅|小院|餐桌旁))/;
const DISTINCT_INSTANCE_MERGE_RE = /(?:另一枚|另一把|另一件|另一只|另一个|另一条|另一份|新买的|新打的|仿品|仿制|赝品|同款|不同的一|并非同一|不是同一|毫无关系|无关|新换的|另外一枚|另外一把)/;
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

function clipText(raw, max = 220) {
    const s = String(raw || '').trim();
    if (s.length <= max) return s;
    return `${s.slice(0, Math.max(12, max - 1)).trim()}…`;
}

function normalizeFloorList(summary) {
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

function collectKnownEntitiesFromText(text, knownEntities = []) {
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

/**
 * Computes a conservative cross-floor continuation signature so multi-floor occurrences of the SAME ongoing event
 * (e.g. a 3-floor investigation/quest/ceremony sharing an explicit non-generic anchor or >=2 distinctive entities
 * + topic overlap) share a unified `eventId` while keeping each floor's source entry strictly independent.
 *
 * Anti-false-merge guard: never merges solely on a single generic noun or similar object name without shared context.
 */
const MAX_AUTO_MULTI_FLOOR_SOURCES = 40;
const SPECIFIC_ITEM_CASE_MERGE_RE = /(?:钥匙|发卡|玉佩|怀表|铜锁|密匣|船票|账本|密信|印章|徽章|手帕|戒指|项链|匕首|木匣|地图|档案|名单|药方|信封|纸条|合同|契约|计划|协议|水闸|灯塔|密室|地窖|案件|失窃案|交易|行动|誓约|约定)$/;

function findMatchingMultiFloorEventId(existingEvents, candidate, identity, eventIndex = null) {
    if (!candidate || candidate.privacyRestricted) return null;
    const candFloor = identity.primaryFloor;
    const candEnts = new Set((candidate.entities || []).filter(e => e.length >= 2));

    const candAnchorText = `${candidate.title} ${candidate.overview}`;
    const candQuoted = candidate.quotedAnchor || candAnchorText.match(QUOTED_TITLE_RE)?.[1] || '';
    if (candEnts.size < 2 && !(candQuoted && candQuoted.length >= 3 && candEnts.size >= 1)) return null;

    // Indexed candidate narrowing (O(1) bounded window +-80 floors + O(1) quotedAnchor lookup) instead of O(E) scan!
    let pool;
    if (eventIndex) {
        pool = new Set();
        if (candQuoted && candQuoted.length >= 3) {
            const byQ = eventIndex.byQuoted.get(candQuoted);
            if (byQ) for (const ev of byQ) pool.add(ev);
        }
        if (Number.isInteger(candFloor)) {
            const lo = Math.max(0, candFloor - 80);
            const hi = candFloor + 80;
            for (let fl = lo; fl <= hi; fl += 1) {
                const bucket = eventIndex.byFloor.get(fl);
                if (bucket) for (const ev of bucket) pool.add(ev);
            }
        } else {
            for (const ev of eventIndex.floorless) pool.add(ev);
        }
        if (!pool.size) return null;
    } else {
        pool = Object.values(existingEvents || {});
    }

    let bestId = null;
    let bestScore = 0;

    for (const ev of pool) {
        if (!ev || !Array.isArray(ev.sources) || !ev.sources.length) continue;
        // Do not merge two separate events from the EXACT same summary!
        if (ev.sources.some(src => src.summaryKey === identity.summaryKey)) continue;
        // Never merge a private/secret event into a public event.
        if (ev.sources.some(src => src.privacyRestricted)) continue;
        const evOverview = ev.overview || ev.sources[0]?.evidenceSnippet || '';
        const evText = `${ev.title || ''} ${evOverview}`;
        const evQuoted = ev.quotedAnchor || evText.match(QUOTED_TITLE_RE)?.[1] || '';
        const sharedAnchor = Boolean(
            (candQuoted && candQuoted.length >= 3 && evText.includes(candQuoted))
            || (evQuoted && evQuoted.length >= 3 && candAnchorText.includes(evQuoted)),
        );
        // Cap automatic un-quoted multi-floor merges so recurring daily scenes never snowball into a giant bucket;
        // explicit quoted arcs (`『...』`) remain uncapped for long-running arcs.
        if (!sharedAnchor && ev.sources.length >= MAX_AUTO_MULTI_FLOOR_SOURCES) continue;
        // Anti-false-merge guard: never merge distinct instances ("另一枚", "新买的", "仿品", "同款").
        if ((DISTINCT_INSTANCE_MERGE_RE.test(candAnchorText) || DISTINCT_INSTANCE_MERGE_RE.test(evText))
            && !/(?:原来那|当初那|同一|原版)/.test(candAnchorText)) {
            continue;
        }
        // Keep matching bounded to a reasonable story-window distance or explicit quoted arc name.
        let evMaxFloor = -1;
        for (let si = 0; si < ev.sources.length; si += 1) {
            const fl = ev.sources[si]?.floor;
            if (Number.isInteger(fl) && fl > evMaxFloor) evMaxFloor = fl;
        }
        if (candFloor != null && evMaxFloor >= 0 && Math.abs(candFloor - evMaxFloor) > 80 && !sharedAnchor) {
            continue;
        }

        const evEnts = new Set((ev.entities || []).filter(e => e.length >= 2));
        let sharedEnts = 0;
        for (const e of candEnts) {
            if (evEnts.has(e)) sharedEnts += 1;
        }
        if (sharedEnts < 2 && !(sharedAnchor && sharedEnts >= 1)) continue;

        // Require non-trivial ACTION/TOPIC overlap AFTER stripping shared entity names
        // (prevents unrelated scenes like "林晚和沈砚在北塔广场买花" vs "林晚和沈砚在北塔广场避雨" from false-merging!).
        const stripSharedNames = rawStr => {
            let s = String(rawStr || '');
            for (const e of candEnts) {
                if (evEnts.has(e) && e.length >= 2) s = s.split(e).join(' ');
            }
            return s.replace(/[^\p{L}\p{N}]+/gu, '');
        };
        const candBigrams = new Set();
        const normC = stripSharedNames(candAnchorText);
        for (let i = 0; i < normC.length - 1; i += 1) candBigrams.add(normC.slice(i, i + 2));
        const normE = stripSharedNames(evText);
        let sharedBi = 0;
        for (let i = 0; i < normE.length - 1; i += 1) {
            if (candBigrams.has(normE.slice(i, i + 2))) sharedBi += 1;
        }
        const biRatio = candBigrams.size ? sharedBi / Math.max(candBigrams.size, Math.max(1, normE.length - 1)) : 0;

        // Strong guard: require explicit shared quoted event/arc title OR (>=2 shared entities AND >=0.34 non-entity action overlap
        // OR >=3 shared entities including a specific item/case anchor — NOT merely a recurring plaza/cafe — with >=0.20 action overlap).
        const hasSpecificItemOrCaseAnchor = [...candEnts].some(e => evEnts.has(e) && SPECIFIC_ITEM_CASE_MERGE_RE.test(e));
        const qualified = Boolean(
            sharedAnchor
            || (sharedEnts >= 2 && biRatio >= 0.34)
            || (sharedEnts >= 3 && hasSpecificItemOrCaseAnchor && biRatio >= 0.20),
        );
        if (!qualified) continue;

        const score = sharedEnts * 0.25 + biRatio + (sharedAnchor ? 0.5 : 0);
        if (score > bestScore) {
            bestScore = score;
            bestId = ev.eventId;
        }
    }
    return bestId;
}

/**
 * Collects all currently live summary items (saved storySummaries + inline bakemono blocks) with stable identities.
 * Never mutates any original summary object.
 */
export function collectLiveSummaryEntries(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
} = {}) {
    const entries = [];
    const seenKeys = new Set();
    const seenContentFloor = new Set();

    const addItem = (item, summaryType) => {
        if (!item) return;
        if (scope && typeof scope.isSummaryValidForUse === 'function' && !scope.isSummaryValidForUse(item)) {
            return;
        }
        const floors = normalizeFloorList(item);
        const primaryFloor = floors.length ? floors[floors.length - 1] : null;
        const liveSwipe = (typeof getSwipeKey === 'function' && primaryFloor != null && chat[primaryFloor])
            ? String(getSwipeKey(chat[primaryFloor]) || '')
            : String(item.swipeKey || item.provenance?.swipeKey || '');
        const identity = resolveSummaryStableIdentity(item, {
            summaryType,
            chatId,
            swipeVariant: liveSwipe,
        });
        const dedupeFloorContent = `${primaryFloor ?? 'x'}|${identity.sourceRevision}`;
        if (seenKeys.has(identity.summaryKey) || seenContentFloor.has(dedupeFloorContent)) return;
        seenKeys.add(identity.summaryKey);
        seenContentFloor.add(dedupeFloorContent);
        entries.push({ item, identity });
    };

    for (const s of (Array.isArray(state?.storySummaries) ? state.storySummaries : [])) {
        if (String(s?.sourceKind || s?.metadata?.sourceKind || '') === 'raw') continue;
        addItem(s, 'story');
    }
    // Include inline `<bakemono>` blocks from `state.blocks` not already captured in `storySummaries`.
    for (const b of (Array.isArray(state?.blocks) ? state.blocks : [])) {
        if (!b || b.sourceKind === 'raw' || b.isGeneratedSummary) continue;
        if (!String(b.content || '').trim()) continue;
        addItem(b, 'story');
    }
    // Sort chronologically by primaryFloor so multi-floor event linking is deterministic.
    entries.sort((a, b) => {
        const fa = a.identity.primaryFloor ?? Number.MAX_SAFE_INTEGER;
        const fb = b.identity.primaryFloor ?? Number.MAX_SAFE_INTEGER;
        if (fa !== fb) return fa - fb;
        return a.identity.summaryKey.localeCompare(b.identity.summaryKey);
    });
    return entries;
}

/**
 * Incrementally synchronizes `state.summaryOverlay` against live summaries:
 * - Unchanged summaries (`sourceRevision` & `swipeVariant` & `sourceFloors` unchanged) are skipped in O(1)!
 * - Deleted summaries/floors prune ONLY their own `bySummary[key]` and their source entry inside multi-floor events,
 *   leaving remaining valid sources of multi-floor events 100% intact!
 * - Edited or swiped summaries invalidate and locally rebuild ONLY the changed summary entry (preserving any
 *   user-rejected link tombstones and unrelated summaries!).
 */
export function syncSummaryOverlay(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
    knownPeople = null,
    knownEntities = null,
    forceRebuild = false,
} = {}) {
    const overlay = ensureSummaryOverlay(state);
    const cards = Array.isArray(state?.facts?.cards) ? state.facts.cards : [];
    const peopleList = Array.isArray(knownPeople)
        ? knownPeople
        : cards.filter(c => c?.kind === 'person' && c.name).map(c => c.name);
    const entityList = Array.isArray(knownEntities)
        ? knownEntities
        : cards.filter(c => c && c.kind !== 'note' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));
    const placeList = cards.filter(c => c?.kind === 'place' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));

    const liveEntries = collectLiveSummaryEntries(state, { chat, chatId, getSwipeKey, scope });
    const liveKeySet = new Set(liveEntries.map(e => e.identity.summaryKey));

    let added = 0;
    let updated = 0;
    let invalidated = 0;
    const touchedSummaryKeys = [];

    const recomputeEventMetadataFromSources = ev => {
        if (!ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        ev.overview = ev.sources[0].evidenceSnippet ? clipText(ev.sources[0].evidenceSnippet, 140) : ev.overview;
        ev.time = ev.sources.find(s => s.time)?.time || '';
        ev.location = ev.sources.find(s => s.location)?.location || '';
        const rebuiltEnts = [];
        const seenEnt = new Set();
        for (const s of ev.sources) {
            const srcEnts = Array.isArray(s.entities) && s.entities.length
                ? s.entities
                : collectKnownEntitiesFromText(s.evidenceSnippet || '', [...peopleList, ...entityList]);
            for (const ent of srcEnts) {
                const key = String(ent || '').toLowerCase();
                if (!key || seenEnt.has(key)) continue;
                seenEnt.add(key);
                rebuiltEnts.push(ent);
            }
        }
        ev.entities = rebuiltEnts.slice(0, 16);
    };

    // Maintain lazy O(1) spatial & quotedAnchor event index ONLY when mutations actually occur.
    let eventIndex = null;
    const indexEvent = ev => {
        if (!eventIndex || !ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        let maxFl = -1;
        for (let i = 0; i < ev.sources.length; i += 1) {
            const fl = ev.sources[i]?.floor;
            if (Number.isInteger(fl) && fl > maxFl) maxFl = fl;
        }
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined && prevFl !== maxFl) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
        }
        eventIndex.evFloor.set(ev.eventId, maxFl);
        if (maxFl >= 0) {
            let bucket = eventIndex.byFloor.get(maxFl);
            if (!bucket) { bucket = new Set(); eventIndex.byFloor.set(maxFl, bucket); }
            bucket.add(ev);
        } else {
            eventIndex.floorless.add(ev);
        }
        const qAnchor = ev.quotedAnchor || `${ev.title || ''} ${ev.overview || ''}`.match(QUOTED_TITLE_RE)?.[1] || '';
        if (qAnchor && qAnchor.length >= 3) {
            let qb = eventIndex.byQuoted.get(qAnchor);
            if (!qb) { qb = new Set(); eventIndex.byQuoted.set(qAnchor, qb); }
            qb.add(ev);
            eventIndex.evQuoted.set(ev.eventId, qAnchor);
        }
    };
    const unindexEvent = ev => {
        if (!eventIndex || !ev) return;
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
            eventIndex.evFloor.delete(ev.eventId);
        }
        const prevQ = eventIndex.evQuoted.get(ev.eventId);
        if (prevQ) {
            eventIndex.byQuoted.get(prevQ)?.delete(ev);
            eventIndex.evQuoted.delete(ev.eventId);
        }
    };
    const ensureEventIndex = () => {
        if (eventIndex) return eventIndex;
        eventIndex = { byFloor: new Map(), byQuoted: new Map(), floorless: new Set(), evFloor: new Map(), evQuoted: new Map() };
        for (const ev of Object.values(overlay.events)) indexEvent(ev);
        return eventIndex;
    };

    const detachSummaryFromEvents = summaryKey => {
        const prevEntry = overlay.bySummary[summaryKey];
        const candidateIds = Array.isArray(prevEntry?.eventIds) && prevEntry.eventIds.length
            ? prevEntry.eventIds
            : Object.keys(overlay.events);
        for (const evId of candidateIds) {
            const ev = overlay.events[evId];
            if (!ev || !Array.isArray(ev.sources)) {
                if (ev) unindexEvent(ev);
                delete overlay.events[evId];
                continue;
            }
            const before = ev.sources.length;
            ev.sources = ev.sources.filter(src => src.summaryKey !== summaryKey);
            if (ev.sources.length !== before) {
                if (!ev.sources.length) {
                    unindexEvent(ev);
                    delete overlay.events[evId];
                } else {
                    // Recompute overview & entities strictly from remaining live sources (deleted floor leaves zero ghost text/entities!).
                    recomputeEventMetadataFromSources(ev);
                    indexEvent(ev);
                }
            }
        }
    };

    // 1. Prune deleted / out-of-scope summaries (and invalidate their links while keeping remaining multi-floor sources!).
    for (const existingKey of Object.keys(overlay.bySummary)) {
        if (forceRebuild || !liveKeySet.has(existingKey)) {
            detachSummaryFromEvents(existingKey);
            delete overlay.bySummary[existingKey];
            invalidated += 1;
            touchedSummaryKeys.push(existingKey);
        }
    }

    // 2. Incrementally add or rebuild changed / swiped / floor-shifted summaries.
    for (const { item, identity } of liveEntries) {
        const prev = overlay.bySummary[identity.summaryKey];
        const floorsSame = prev
            && Array.isArray(prev.sourceFloors)
            && prev.sourceFloors.length === identity.sourceFloors.length
            && prev.sourceFloors.every((fl, i) => fl === identity.sourceFloors[i]);
        const unchanged = Boolean(
            !forceRebuild
            && prev
            && prev.sourceRevision === identity.sourceRevision
            && prev.swipeVariant === identity.swipeVariant
            && floorsSame,
        );
        if (unchanged) continue;

        if (prev) {
            detachSummaryFromEvents(identity.summaryKey);
            updated += 1;
        } else {
            added += 1;
        }
        touchedSummaryKeys.push(identity.summaryKey);

        const backingProse = (!identity.externalImport && !identity.carriedOver && Number.isInteger(identity.primaryFloor) && chat?.[identity.primaryFloor]?.mes)
            ? String(chat[identity.primaryFloor].mes || '')
            : '';
        const extracted = extractLocalEventsFromSummary(item, identity, {
            knownPeople: peopleList,
            knownEntities: entityList,
            knownPlaces: placeList,
            backingProse,
        });

        const evIdx = ensureEventIndex();
        const attachedEventIds = [];
        for (const evCand of extracted.events) {
            const matchedEventId = findMatchingMultiFloorEventId(overlay.events, evCand, identity, evIdx);
            const eventId = matchedEventId || evCand.localEventKey;
            const sourceRecord = {
                summaryKey: identity.summaryKey,
                summaryHash: identity.summaryHash,
                floor: identity.primaryFloor,
                sourceFloors: [...identity.sourceFloors],
                sourceRevision: identity.sourceRevision,
                swipeVariant: identity.swipeVariant,
                saveScope: identity.saveScope,
                evidenceSpan: evCand.evidenceSpan,
                evidenceSnippet: evCand.evidenceSnippet,
                entities: [...evCand.entities],
                time: evCand.time,
                location: evCand.location,
                privacyRestricted: evCand.privacyRestricted,
                knownBy: [...evCand.knownBy],
                hiddenFrom: [...evCand.hiddenFrom],
            };
            if (matchedEventId && overlay.events[matchedEventId]) {
                const targetEv = overlay.events[matchedEventId];
                targetEv.sources.push(sourceRecord);
                if (!targetEv.quotedAnchor && evCand.quotedAnchor) targetEv.quotedAnchor = evCand.quotedAnchor;
                if (!targetEv.time && sourceRecord.time) targetEv.time = sourceRecord.time;
                if (!targetEv.location && sourceRecord.location) targetEv.location = sourceRecord.location;
                // O(1) incremental entity union instead of rescanning all prior sources on append!
                if (Array.isArray(sourceRecord.entities) && sourceRecord.entities.length) {
                    const existingEnts = Array.isArray(targetEv.entities) ? targetEv.entities : (targetEv.entities = []);
                    if (existingEnts.length < 16) {
                        const seenLower = new Set(existingEnts.map(e => String(e || '').toLowerCase()));
                        for (const ent of sourceRecord.entities) {
                            const kl = String(ent || '').toLowerCase();
                            if (!kl || seenLower.has(kl)) continue;
                            seenLower.add(kl);
                            existingEnts.push(ent);
                            if (existingEnts.length >= 16) break;
                        }
                    }
                }
                indexEvent(targetEv);
            } else {
                const createdEv = {
                    eventId,
                    title: evCand.title,
                    ...(evCand.quotedAnchor ? { quotedAnchor: evCand.quotedAnchor } : {}),
                    overview: evCand.overview,
                    entities: [...evCand.entities],
                    time: evCand.time,
                    location: evCand.location,
                    sources: [sourceRecord],
                    derivedBy: 'local',
                };
                overlay.events[eventId] = createdEv;
                indexEvent(createdEv);
            }
            attachedEventIds.push(eventId);
        }

        overlay.bySummary[identity.summaryKey] = {
            summaryKey: identity.summaryKey,
            summaryHash: identity.summaryHash,
            summaryType: identity.summaryType,
            sourceRevision: identity.sourceRevision,
            sourceKind: identity.sourceKind,
            sourceFloors: [...identity.sourceFloors],
            primaryFloor: identity.primaryFloor,
            swipeVariant: identity.swipeVariant,
            saveScope: identity.saveScope,
            hasSyntheticKey: identity.hasSyntheticKey,
            externalImport: identity.externalImport,
            carriedOver: identity.carriedOver,
            derivedBy: 'local',
            title: extracted.title,
            overview: extracted.overview,
            time: extracted.time,
            location: extracted.location,
            participants: extracted.participants,
            eventIds: attachedEventIds,
            searchHints: [],
            verificationHints: [],
            updatedAt: new Date().toISOString(),
        };
    }

    if (added > 0 || updated > 0 || invalidated > 0) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }

    return {
        overlay,
        added,
        updated,
        invalidated,
        touchedSummaryKeys,
        summaryCount: Object.keys(overlay.bySummary).length,
        eventCount: Object.keys(overlay.events).length,
    };
}

/**
 * Projects isolated event-level recall candidates from `state.summaryOverlay` for multi-event floors
 * (ONLY when a floor/summary contains >= 2 distinct events, or has retrieval-only `searchHints`).
 *
 * Strict isolation guarantees:
 * - Each event projection carries ONLY its own `evidenceSnippet` — NEVER sibling events on the same floor!
 * - `searchHints` contribute ONLY to `embedText` (retrieval matching), NEVER injected into rendered `text`!
 * - Respects explicit character POV (`perspective`) and history cutoffs (`maxFloor`).
 */
export function buildEventRecallProjections(state, {
    maxFloor = Infinity,
    perspective = '',
    knownPeople = [],
    povAliases = [],
} = {}) {
    const overlay = state?.summaryOverlay;
    if (!overlay || typeof overlay !== 'object' || !overlay.bySummary || !overlay.events) return [];
    const out = [];
    const povObj = typeof perspective === 'string'
        ? (perspective.trim() ? { mode: 'character', character: perspective.trim() } : null)
        : (perspective && typeof perspective === 'object' && perspective.mode === 'character' ? perspective : null);

    for (const entry of Object.values(overlay.bySummary)) {
        if (!entry || !Array.isArray(entry.eventIds) || !entry.eventIds.length) continue;
        // Only project separate event records when a summary holds multiple distinct events (1 floor -> N events)
        // or carries enrichment searchHints; single-event summaries stay compact with zero redundancy.
        const multiEvent = entry.eventIds.length >= 2;
        const hasHints = Array.isArray(entry.searchHints) && entry.searchHints.length > 0;
        if (!multiEvent && !hasHints) continue;

        const floor = Number.isInteger(entry.primaryFloor) ? entry.primaryFloor : null;
        if (floor != null && floor > maxFloor) continue;

        for (const evId of entry.eventIds) {
            const ev = overlay.events[evId];
            if (!ev || !Array.isArray(ev.sources)) continue;
            const src = ev.sources.find(s => s.summaryKey === entry.summaryKey);
            if (!src || !src.evidenceSnippet) continue;
            if (Number.isInteger(src.floor) && src.floor > maxFloor) continue;

            // Perspective isolation: private/secret events hidden from POV are strictly excluded!
            if (povObj) {
                const verdict = isAllowedForPerspective(
                    {
                        text: src.evidenceSnippet,
                        knownBy: src.knownBy || [],
                        uninformedBy: src.hiddenFrom || [],
                        povRestriction: src.privacyRestricted
                            ? { secret: true, restrictedTo: src.knownBy || [], hiddenFrom: src.hiddenFrom || [] }
                            : null,
                    },
                    povObj,
                    { knownPeople, povAliases },
                );
                if (!verdict?.allowed) continue;
            }

            const timePrefix = src.time ? `（${src.time}${src.location ? ` · ${src.location}` : ''}）` : (src.location ? `（${src.location}）` : '');
            const displayTitle = `事件摘要：${ev.title}${timePrefix}`;
            // Rendered `text` contains STRICTLY this single event's isolated snippet (NEVER sibling events, NEVER searchHints!).
            const titleNoEllipsis = String(ev.title || '').replace(/…$/, '');
            const alreadyStartsWithTitle = titleNoEllipsis.length >= 6 && src.evidenceSnippet.startsWith(titleNoEllipsis);
            const renderedText = alreadyStartsWithTitle
                ? `${timePrefix ? `${timePrefix}` : ''}${src.evidenceSnippet}`
                : `${ev.title}${timePrefix}：${src.evidenceSnippet}`;
            // Retrieval-only `embedText` may include `searchHints` for matching, never surfaced as plot facts,
            // and under restricted POV only include searchHints that pass perspective checks.
            const safeHints = hasHints
                ? (povObj
                    ? entry.searchHints.filter(h => isAllowedForPerspective({ text: String(h || '') }, povObj, { knownPeople, povAliases })?.allowed)
                    : entry.searchHints)
                : [];
            const hintTail = safeHints.length ? ` ${safeHints.join(' ')}` : '';

            out.push({
                id: `vec-ev-${entry.summaryKey}-${evId}`,
                kind: 'summary',
                role: 'memory',
                isSavedSummary: true,
                isEventProjection: true,
                eventId: evId,
                summaryKey: entry.summaryKey,
                memoryHash: entry.summaryHash,
                summaryType: 'story',
                sourceRevision: entry.sourceRevision,
                privacyRestricted: Boolean(src.privacyRestricted),
                ...(Array.isArray(src.hiddenFrom) && src.hiddenFrom.length ? { hiddenFrom: [...src.hiddenFrom] } : {}),
                ...(Array.isArray(src.knownBy) && src.knownBy.length ? { knownBy: [...src.knownBy] } : {}),
                messageId: floor != null ? floor : Number.MAX_SAFE_INTEGER,
                sourceStart: entry.sourceFloors.length ? entry.sourceFloors[0] : Number.MAX_SAFE_INTEGER,
                sourceEnd: entry.sourceFloors.length ? entry.sourceFloors[entry.sourceFloors.length - 1] : -1,
                sourceMessageIds: [...entry.sourceFloors],
                title: displayTitle,
                text: renderedText,
                summary: renderedText,
                embedText: `${renderedText}${hintTail}`.slice(0, 600),
                preview: clipText(src.evidenceSnippet, 180),
                entities: [...(ev.entities || [])],
                createdAt: entry.updatedAt || '',
            });
        }
    }
    return out;
}

const PERSIST_LOCAL_SUMMARY_CAP = 250;
const PERSIST_LOCAL_LINK_CAP = 600;

/**
 * Compacts `summaryOverlay` for chat persistence: drops oversized or transient fields without losing
 * user rejections, LLM enrichments, or event attributions, and never copies full prose.
 * For very long chats (>250 summaries or >600 links), ALWAYS keeps 100% of irreplaceable user/LLM
 * enrichments, links, and tombstones while bounding purely locally-recomputable tail caches so
 * `chatMetadata` stays well under ~500 KB even at 50,000 floors (0 API rebuild on reload).
 */
export function compactSummaryOverlayForPersist(overlay) {
    if (!overlay || typeof overlay !== 'object') return createEmptySummaryOverlay();
    const rawBySummary = overlay.bySummary && typeof overlay.bySummary === 'object' ? overlay.bySummary : {};
    const rawEvents = overlay.events && typeof overlay.events === 'object' ? overlay.events : {};
    const rawLinks = overlay.links && typeof overlay.links === 'object' ? overlay.links : {};

    const allSummaryEntries = Object.entries(rawBySummary).filter(([, e]) => e && typeof e === 'object');
    const allLinkEntries = Object.entries(rawLinks).filter(([, l]) => l && typeof l === 'object');
    const needsTrim = allSummaryEntries.length > PERSIST_LOCAL_SUMMARY_CAP || allLinkEntries.length > PERSIST_LOCAL_LINK_CAP;

    let keptSummaryKeySet = null;
    let keptLinkIdSet = null;
    if (needsTrim) {
        keptSummaryKeySet = new Set();
        keptLinkIdSet = new Set();
        const localLinks = [];
        for (const [linkId, link] of allLinkEntries) {
            if (link.establishedBy === 'user' || link.establishedBy === 'llm') {
                keptLinkIdSet.add(linkId);
                if (link.fromSummaryKey) keptSummaryKeySet.add(link.fromSummaryKey);
                if (link.toSummaryKey) keptSummaryKeySet.add(link.toSummaryKey);
            } else {
                localLinks.push([linkId, link]);
            }
        }
        const localSummaries = [];
        for (const [key, entry] of allSummaryEntries) {
            const isIrreplaceable = Boolean(
                entry.derivedBy !== 'local'
                || (Array.isArray(entry.searchHints) && entry.searchHints.length > 0)
                || (Array.isArray(entry.verificationHints) && entry.verificationHints.length > 0)
                || entry.enrichmentMeta
                || keptSummaryKeySet.has(key),
            );
            if (isIrreplaceable) keptSummaryKeySet.add(key);
            else localSummaries.push([key, entry]);
        }
        localSummaries.sort((a, b) => (Number(b[1].primaryFloor ?? -1)) - (Number(a[1].primaryFloor ?? -1)));
        const localBudget = Math.max(0, PERSIST_LOCAL_SUMMARY_CAP - Math.min(50, keptSummaryKeySet.size));
        for (let i = 0; i < Math.min(localBudget, localSummaries.length); i += 1) {
            keptSummaryKeySet.add(localSummaries[i][0]);
        }
        localLinks.sort((a, b) => (Number(b[1].toFloor ?? b[1].establishedAtFloor ?? -1)) - (Number(a[1].toFloor ?? a[1].establishedAtFloor ?? -1)));
        let localLinkAdded = 0;
        const maxLocalLinks = Math.max(0, PERSIST_LOCAL_LINK_CAP - Math.min(100, keptLinkIdSet.size));
        for (const [linkId, link] of localLinks) {
            if (localLinkAdded >= maxLocalLinks) break;
            if (!keptSummaryKeySet.has(link.fromSummaryKey) || !keptSummaryKeySet.has(link.toSummaryKey)) continue;
            keptLinkIdSet.add(linkId);
            localLinkAdded += 1;
        }
    }

    const bySummary = {};
    const referencedEventIds = needsTrim ? new Set() : null;
    for (const [key, entry] of allSummaryEntries) {
        if (keptSummaryKeySet && !keptSummaryKeySet.has(key)) continue;
        const compactEntry = {
            summaryKey: entry.summaryKey || key,
            summaryHash: entry.summaryHash || '',
            summaryType: entry.summaryType || 'story',
            sourceRevision: entry.sourceRevision || '',
            sourceKind: entry.sourceKind || 'generic_summary',
            sourceFloors: Array.isArray(entry.sourceFloors) ? entry.sourceFloors.slice(0, 12) : [],
            primaryFloor: entry.primaryFloor ?? null,
            derivedBy: entry.derivedBy || 'local',
            title: clipText(entry.title || '', 48),
            eventIds: Array.isArray(entry.eventIds) ? entry.eventIds : [],
        };
        if (referencedEventIds) {
            for (const evId of compactEntry.eventIds) referencedEventIds.add(evId);
        }
        if (entry.swipeVariant) compactEntry.swipeVariant = entry.swipeVariant;
        if (entry.saveScope) compactEntry.saveScope = entry.saveScope;
        if (entry.hasSyntheticKey) compactEntry.hasSyntheticKey = true;
        if (entry.externalImport) compactEntry.externalImport = true;
        if (entry.carriedOver) compactEntry.carriedOver = true;
        if (entry.time) compactEntry.time = clipText(entry.time, 32);
        if (entry.location) compactEntry.location = clipText(entry.location, 32);
        if (Array.isArray(entry.participants) && entry.participants.length) compactEntry.participants = entry.participants.slice(0, 10);
        if (entry.derivedBy !== 'local' || compactEntry.eventIds.length >= 2) {
            if (entry.overview) compactEntry.overview = clipText(entry.overview, 120);
        }
        if (Array.isArray(entry.searchHints) && entry.searchHints.length) {
            compactEntry.searchHints = entry.searchHints.slice(0, 8).map(h => clipText(h, 24));
        }
        if (Array.isArray(entry.verificationHints) && entry.verificationHints.length) {
            compactEntry.verificationHints = entry.verificationHints.slice(0, 4);
        }
        if (entry.enrichmentMeta) compactEntry.enrichmentMeta = entry.enrichmentMeta;
        if (entry.epistemicDerivedBy) compactEntry.epistemicDerivedBy = entry.epistemicDerivedBy;
        if (entry.epistemicRevision) compactEntry.epistemicRevision = entry.epistemicRevision;
        bySummary[key] = compactEntry;
    }
    const events = {};
    for (const [evId, ev] of Object.entries(rawEvents)) {
        if (!ev || typeof ev !== 'object' || !Array.isArray(ev.sources) || !ev.sources.length) continue;
        if (referencedEventIds && ev.derivedBy === 'local' && !referencedEventIds.has(evId)) continue;
        const keptSources = keptSummaryKeySet
            ? ev.sources.filter(src => src && (keptSummaryKeySet.has(src.summaryKey) || ev.derivedBy !== 'local'))
            : ev.sources;
        if (!keptSources.length) continue;
        const isMultiOrEnriched = keptSources.length >= 2
            || ev.derivedBy !== 'local'
            || keptSources.some(src => (bySummary[src.summaryKey]?.eventIds?.length || 0) >= 2);
        const compactEv = {
            eventId: ev.eventId || evId,
            title: clipText(ev.title || '', 36),
            entities: Array.isArray(ev.entities) ? ev.entities.slice(0, 10) : [],
            derivedBy: ev.derivedBy || 'local',
            sources: keptSources.map(src => {
                const sOut = {
                    summaryKey: src.summaryKey,
                    summaryHash: src.summaryHash,
                    floor: src.floor ?? null,
                    sourceFloors: Array.isArray(src.sourceFloors) ? src.sourceFloors.slice(0, 12) : [],
                    sourceRevision: src.sourceRevision || '',
                    evidenceSpan: src.evidenceSpan || { start: 0, end: 0 },
                    evidenceSnippet: clipText(src.evidenceSnippet || '', isMultiOrEnriched ? 200 : 88),
                };
                if (isMultiOrEnriched && Array.isArray(src.entities) && src.entities.length) sOut.entities = src.entities.slice(0, 10);
                if (src.swipeVariant) sOut.swipeVariant = src.swipeVariant;
                if (src.saveScope) sOut.saveScope = src.saveScope;
                if (src.time) sOut.time = clipText(src.time, 32);
                if (src.location) sOut.location = clipText(src.location, 32);
                if (src.privacyRestricted) sOut.privacyRestricted = true;
                if (Array.isArray(src.knownBy) && src.knownBy.length) sOut.knownBy = src.knownBy.slice(0, 8);
                if (Array.isArray(src.hiddenFrom) && src.hiddenFrom.length) sOut.hiddenFrom = src.hiddenFrom.slice(0, 8);
                return sOut;
            }),
        };
        if (ev.quotedAnchor) compactEv.quotedAnchor = clipText(ev.quotedAnchor, 28);
        if (ev.time) compactEv.time = clipText(ev.time, 32);
        if (ev.location) compactEv.location = clipText(ev.location, 32);
        if (isMultiOrEnriched && ev.overview && ev.overview !== compactEv.sources[0]?.evidenceSnippet) {
            compactEv.overview = clipText(ev.overview, 120);
        }
        events[evId] = compactEv;
    }
    const compactLinks = {};
    for (const [linkId, link] of allLinkEntries) {
        if (keptLinkIdSet && !keptLinkIdSet.has(linkId)) continue;
        compactLinks[linkId] = {
            ...link,
            ...(link.evidence ? { evidence: clipText(link.evidence, 160) } : {}),
            ...(Array.isArray(link.sharedEntities) ? { sharedEntities: link.sharedEntities.slice(0, 8) } : {}),
        };
    }
    const compactEpistemicFacts = {};
    const rawEpEntries = Object.entries(overlay.epistemicFacts && typeof overlay.epistemicFacts === 'object' ? overlay.epistemicFacts : {})
        .filter(([, ep]) => ep && typeof ep === 'object' && typeof ep.fact === 'string' && ep.fact.trim())
        .sort((a, b) => Number(b[1].primaryFloor ?? b[1].factFloor ?? -1) - Number(a[1].primaryFloor ?? a[1].factFloor ?? -1))
        .slice(0, 160);
    for (const [epId, ep] of rawEpEntries) {
        compactEpistemicFacts[epId] = {
            id: ep.id || epId,
            fact: clipText(ep.fact, 80),
            summaryKey: String(ep.summaryKey || ''),
            summaryHash: String(ep.summaryHash || ''),
            sourceRevision: String(ep.sourceRevision || ''),
            sourceFloors: Array.isArray(ep.sourceFloors) ? ep.sourceFloors.filter(Number.isInteger).slice(-16) : [],
            factFloor: Number.isInteger(ep.factFloor) ? ep.factFloor : (Number.isInteger(ep.primaryFloor) ? ep.primaryFloor : null),
            primaryFloor: Number.isInteger(ep.primaryFloor) ? ep.primaryFloor : (Number.isInteger(ep.factFloor) ? ep.factFloor : null),
            ...(ep.swipeVariant ? { swipeVariant: String(ep.swipeVariant) } : {}),
            ...(ep.saveScope ? { saveScope: String(ep.saveScope) } : {}),
            knowers: (Array.isArray(ep.knowers) ? ep.knowers : []).slice(0, 12).map(k => ({
                person: clipText(k.person || '', 24),
                way: String(k.way || 'witnessed'),
                scope: String(k.scope || 'full'),
                ...(k.knownPart ? { knownPart: clipText(k.knownPart, 64) } : {}),
                ...(k.hiddenPart ? { hiddenPart: clipText(k.hiddenPart, 64) } : {}),
                ...(k.belief ? { belief: clipText(k.belief, 64) } : {}),
                ...(Number.isInteger(k.learnedFloor ?? k.floor) ? { learnedFloor: Number(k.learnedFloor ?? k.floor), floor: Number(k.learnedFloor ?? k.floor) } : {}),
                ...(k.sourceSummaryKey ? { sourceSummaryKey: String(k.sourceSummaryKey) } : {}),
                ...(k.sourceRevision ? { sourceRevision: String(k.sourceRevision) } : {}),
                ...(k.swipeVariant ? { swipeVariant: String(k.swipeVariant) } : {}),
            })),
            hiddenFrom: (Array.isArray(ep.hiddenFrom) ? ep.hiddenFrom : []).slice(0, 12).map(h => clipText(h, 24)).filter(Boolean),
            publicScope: String(ep.publicScope || 'private'),
            ...(Number.isInteger(ep.publicFloor) ? { publicFloor: ep.publicFloor } : {}),
            ...(Array.isArray(ep.history) && ep.history.length ? { history: ep.history.slice(-6) } : {}),
            ...(ep.updatedAt ? { updatedAt: ep.updatedAt } : {}),
        };
    }
    return {
        version: SUMMARY_OVERLAY_VERSION,
        bySummary,
        events,
        epistemicFacts: compactEpistemicFacts,
        links: compactLinks,
        rejectedLinks: overlay.rejectedLinks && typeof overlay.rejectedLinks === 'object' ? overlay.rejectedLinks : {},
        userNotes: overlay.userNotes && typeof overlay.userNotes === 'object' ? overlay.userNotes : {},
        lastSyncRevision: Number(overlay.lastSyncRevision || 0),
        linksSyncedRevision: (!needsTrim && overlay.linksSyncedRevision != null && Number.isFinite(Number(overlay.linksSyncedRevision)))
            ? Number(overlay.linksSyncedRevision)
            : null,
    };
}

/**
 * Prunes out-of-range, diverged, or orphaned entries from `state.summaryOverlay` during
 * chat rewind, truncation, branch divergence, or foreign-save purge. Preserves `rejectedLinks` tombstones.
 */
export function pruneSummaryOverlayForScope(state, {
    maxFloor = Infinity,
    validSummaryHashes = null,
    divergedSummaryHashes = null,
    keepIndependent = true,
} = {}) {
    const overlay = state?.summaryOverlay;
    if (!overlay || typeof overlay !== 'object') return { prunedCount: 0 };
    const bySummary = overlay.bySummary && typeof overlay.bySummary === 'object' ? overlay.bySummary : (overlay.bySummary = {});
    const events = overlay.events && typeof overlay.events === 'object' ? overlay.events : (overlay.events = {});
    const links = overlay.links && typeof overlay.links === 'object' ? overlay.links : (overlay.links = {});
    const validSet = validSummaryHashes instanceof Set ? validSummaryHashes : null;
    const divergedSet = divergedSummaryHashes instanceof Set ? divergedSummaryHashes : new Set(divergedSummaryHashes || []);
    const isFloorOut = fl => Number.isInteger(Number(fl)) && Number(fl) < Number.MAX_SAFE_INTEGER && Number(fl) > maxFloor;

    let prunedCount = 0;
    const droppedKeys = new Set();

    for (const [key, entry] of Object.entries(bySummary)) {
        if (!entry || typeof entry !== 'object') {
            delete bySummary[key];
            droppedKeys.add(key);
            prunedCount += 1;
            continue;
        }
        const independent = Boolean(entry.carriedOver || entry.externalImport);
        if (independent && keepIndependent) continue;
        const hashBad = Boolean(
            (entry.summaryHash && divergedSet.has(entry.summaryHash))
            || (validSet && entry.summaryHash && !validSet.has(entry.summaryHash)),
        );
        const floorBad = isFloorOut(entry.primaryFloor)
            || (Array.isArray(entry.sourceFloors) && entry.sourceFloors.some(isFloorOut));
        if (hashBad || floorBad) {
            delete bySummary[key];
            droppedKeys.add(key);
            prunedCount += 1;
        }
    }

    for (const [evId, ev] of Object.entries(events)) {
        if (!ev || !Array.isArray(ev.sources)) {
            delete events[evId];
            prunedCount += 1;
            continue;
        }
        const before = ev.sources.length;
        ev.sources = ev.sources.filter(src => {
            if (!src || !src.summaryKey) return false;
            if (droppedKeys.has(src.summaryKey) || !bySummary[src.summaryKey]) return false;
            const entry = bySummary[src.summaryKey];
            if (entry && (entry.carriedOver || entry.externalImport) && keepIndependent) return true;
            if (isFloorOut(src.floor)) return false;
            if (Array.isArray(src.sourceFloors) && src.sourceFloors.some(isFloorOut)) return false;
            return true;
        });
        if (ev.sources.length !== before) {
            prunedCount += (before - ev.sources.length);
            if (!ev.sources.length) {
                delete events[evId];
            } else {
                ev.overview = ev.sources[0].evidenceSnippet ? clipText(ev.sources[0].evidenceSnippet, 140) : ev.overview;
                ev.time = ev.sources.find(s => s.time)?.time || '';
                ev.location = ev.sources.find(s => s.location)?.location || '';
                const keptEnts = [];
                const seen = new Set();
                for (const s of ev.sources) {
                    for (const ent of (Array.isArray(s.entities) ? s.entities : [])) {
                        const k = String(ent || '').toLowerCase();
                        if (k && !seen.has(k)) { seen.add(k); keptEnts.push(ent); }
                    }
                }
                if (keptEnts.length) ev.entities = keptEnts.slice(0, 16);
            }
        }
    }

    for (const [linkId, link] of Object.entries(links)) {
        if (!link || typeof link !== 'object') {
            delete links[linkId];
            prunedCount += 1;
            continue;
        }
        const missingEnd = droppedKeys.has(link.fromSummaryKey)
            || droppedKeys.has(link.toSummaryKey)
            || !bySummary[link.fromSummaryKey]
            || !bySummary[link.toSummaryKey];
        const linkFloorOut = isFloorOut(link.fromFloor) || isFloorOut(link.toFloor) || isFloorOut(link.establishedAtFloor);
        if (missingEnd || linkFloorOut) {
            delete links[linkId];
            prunedCount += 1;
        }
    }

    const epistemicFacts = overlay.epistemicFacts && typeof overlay.epistemicFacts === 'object' ? overlay.epistemicFacts : (overlay.epistemicFacts = {});
    for (const [epId, ep] of Object.entries(epistemicFacts)) {
        if (!ep || typeof ep !== 'object') {
            delete epistemicFacts[epId];
            prunedCount += 1;
            continue;
        }
        const backingEntry = ep.summaryKey ? bySummary[ep.summaryKey] : null;
        const independent = Boolean(backingEntry && (backingEntry.carriedOver || backingEntry.externalImport));
        if (independent && keepIndependent) continue;
        const hashBad = Boolean(
            (ep.summaryHash && divergedSet.has(ep.summaryHash))
            || (validSet && ep.summaryHash && !validSet.has(ep.summaryHash)),
        );
        const keyDropped = Boolean(ep.summaryKey && droppedKeys.has(ep.summaryKey));
        const baseFloorBad = isFloorOut(ep.factFloor)
            || isFloorOut(ep.primaryFloor)
            || (Array.isArray(ep.sourceFloors) && ep.sourceFloors.length > 0 && ep.sourceFloors.every(isFloorOut));
        if (hashBad || keyDropped || baseFloorBad) {
            delete epistemicFacts[epId];
            prunedCount += 1;
            continue;
        }
        if (Array.isArray(ep.sourceFloors)) {
            const keptFls = ep.sourceFloors.filter(fl => !isFloorOut(fl));
            if (keptFls.length !== ep.sourceFloors.length) {
                ep.sourceFloors = keptFls;
                prunedCount += 1;
            }
        }
        if (Array.isArray(ep.knowers)) {
            const beforeK = ep.knowers.length;
            ep.knowers = ep.knowers.filter(k => {
                if (!k) return false;
                if (k.sourceSummaryKey && droppedKeys.has(k.sourceSummaryKey)) return false;
                const lf = k.learnedFloor ?? k.floor;
                if (isFloorOut(lf)) return false;
                return true;
            });
            if (ep.knowers.length !== beforeK) prunedCount += (beforeK - ep.knowers.length);
        }
        if (ep.publicScope === 'public' && isFloorOut(ep.publicFloor)) {
            ep.publicScope = 'private';
            delete ep.publicFloor;
            prunedCount += 1;
        }
        if (Array.isArray(ep.history)) {
            const beforeH = ep.history.length;
            ep.history = ep.history.filter(h => h && !isFloorOut(h.floor) && !(h.summaryKey && droppedKeys.has(h.summaryKey)));
            if (ep.history.length !== beforeH) prunedCount += (beforeH - ep.history.length);
        }
    }

    if (prunedCount > 0) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }
    return { prunedCount };
}

/**
 * Remaps floor indices stored inside `state.summaryOverlay` after mid-chat floor insertion/deletion.
 */
export function remapSummaryOverlayFloorShifts(overlay, shiftMap) {
    if (!overlay || typeof overlay !== 'object' || !(shiftMap instanceof Map) || !shiftMap.size) {
        return { mutated: false };
    }
    let mutated = false;
    const mapFloor = fl => {
        if (!Number.isInteger(fl) || !shiftMap.has(fl)) return fl;
        const mapped = shiftMap.get(fl);
        if (mapped !== fl) mutated = true;
        return mapped;
    };
    for (const entry of Object.values(overlay.bySummary || {})) {
        if (!entry || typeof entry !== 'object') continue;
        if (Array.isArray(entry.sourceFloors)) {
            entry.sourceFloors = entry.sourceFloors.map(mapFloor).filter(Number.isInteger).sort((a, b) => a - b);
        }
        if (Number.isInteger(entry.primaryFloor)) entry.primaryFloor = mapFloor(entry.primaryFloor);
    }
    for (const ev of Object.values(overlay.events || {})) {
        if (!ev || !Array.isArray(ev.sources)) continue;
        for (const src of ev.sources) {
            if (!src) continue;
            if (Number.isInteger(src.floor)) src.floor = mapFloor(src.floor);
            if (Array.isArray(src.sourceFloors)) {
                src.sourceFloors = src.sourceFloors.map(mapFloor).filter(Number.isInteger).sort((a, b) => a - b);
            }
        }
    }
    for (const link of Object.values(overlay.links || {})) {
        if (!link || typeof link !== 'object') continue;
        if (Number.isInteger(link.fromFloor)) link.fromFloor = mapFloor(link.fromFloor);
        if (Number.isInteger(link.toFloor)) link.toFloor = mapFloor(link.toFloor);
        if (Number.isInteger(link.establishedAtFloor)) link.establishedAtFloor = mapFloor(link.establishedAtFloor);
    }
    for (const ep of Object.values(overlay.epistemicFacts || {})) {
        if (!ep || typeof ep !== 'object') continue;
        if (Number.isInteger(ep.factFloor)) ep.factFloor = mapFloor(ep.factFloor);
        if (Number.isInteger(ep.primaryFloor)) ep.primaryFloor = mapFloor(ep.primaryFloor);
        if (Number.isInteger(ep.publicFloor)) ep.publicFloor = mapFloor(ep.publicFloor);
        if (Array.isArray(ep.sourceFloors)) {
            ep.sourceFloors = ep.sourceFloors.map(mapFloor).filter(Number.isInteger).sort((a, b) => a - b);
        }
        if (Array.isArray(ep.knowers)) {
            for (const k of ep.knowers) {
                if (!k) continue;
                if (Number.isInteger(k.learnedFloor)) k.learnedFloor = mapFloor(k.learnedFloor);
                if (Number.isInteger(k.floor)) k.floor = mapFloor(k.floor);
            }
        }
        if (Array.isArray(ep.history)) {
            for (const h of ep.history) {
                if (h && Number.isInteger(h.floor)) h.floor = mapFloor(h.floor);
            }
        }
    }
    if (mutated) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }
    return { mutated };
}

/**
 * Resolves only verified, in-scope `summaryOverlay.epistemicFacts` entries for runtime audience delivery.
 * Strictly validates save scope, floor bounds (`factFloor` & per-knower `learnedFloor <= maxFloor`),
 * active summary revision match, and live swipe variant so forged, stale, edited, swiped, or future
 * records can NEVER expand restricted-character permission.
 */
export function resolveValidEpistemicFactsForScope(state, {
    maxFloor = Infinity,
    chatId = '',
    validSummaries = [],
    liveSwipeByFloor = null,
} = {}) {
    const rawMap = state?.summaryOverlay?.epistemicFacts;
    if (!rawMap || typeof rawMap !== 'object') return [];
    const activeByHash = new Map();
    const activeByKey = new Map();
    for (const s of (Array.isArray(validSummaries) ? validSummaries : [])) {
        if (!s) continue;
        const content = String(s.content || s.text || '');
        const rev = getHash(content);
        if (s.hash) activeByHash.set(s.hash, rev);
        const identity = resolveSummaryStableIdentity(s, { summaryType: s.type || 'story', chatId });
        if (identity.summaryKey) activeByKey.set(identity.summaryKey, rev);
    }
    const out = [];
    for (const ep of Object.values(rawMap)) {
        if (!ep || typeof ep !== 'object' || typeof ep.fact !== 'string' || !ep.fact.trim()) continue;
        // 1. Save-scope isolation
        if (ep.saveScope && chatId && ep.saveScope !== chatId) continue;
        // 2. Fact floor must be positioned and within current live floor (cannot pre-authorize unpositioned/future facts)
        const factFloor = Number.isInteger(ep.factFloor) ? ep.factFloor : (Number.isInteger(ep.primaryFloor) ? ep.primaryFloor : null);
        if (factFloor === null || factFloor > maxFloor) continue;
        // 3. Backing summary revision must still match an active valid summary (rejects forged/edited/deleted records)
        const liveRev = (ep.summaryKey && activeByKey.has(ep.summaryKey))
            ? activeByKey.get(ep.summaryKey)
            : (ep.summaryHash && activeByHash.has(ep.summaryHash) ? activeByHash.get(ep.summaryHash) : null);
        if (!liveRev || (ep.sourceRevision && ep.sourceRevision !== liveRev)) continue;
        // 4. Swipe isolation (normalize both '0' and 'swipe:0' representations consistently)
        const normSwipe = v => String(v ?? '').trim().replace(/^swipe:/i, '').split(':')[0];
        if (ep.swipeVariant && liveSwipeByFloor instanceof Map && liveSwipeByFloor.has(factFloor)) {
            const liveSwipe = normSwipe(liveSwipeByFloor.get(factFloor));
            if (liveSwipe && liveSwipe !== normSwipe(ep.swipeVariant)) continue;
        }
        // 5. Filter per-knower entries strictly by positioned `learnedFloor <= maxFloor` and revision match
        const activeKnowers = [];
        for (const k of (Array.isArray(ep.knowers) ? ep.knowers : [])) {
            if (!k || typeof k.person !== 'string' || !k.person.trim()) continue;
            const lf = Number.isInteger(k.learnedFloor) ? k.learnedFloor : (Number.isInteger(k.floor) ? k.floor : null);
            if (lf === null || lf > maxFloor) continue;
            if (k.sourceSummaryKey && activeByKey.has(k.sourceSummaryKey) && k.sourceRevision && activeByKey.get(k.sourceSummaryKey) !== k.sourceRevision) {
                continue;
            }
            if (k.swipeVariant && liveSwipeByFloor instanceof Map && liveSwipeByFloor.has(lf)) {
                const liveKSwipe = normSwipe(liveSwipeByFloor.get(lf));
                if (liveKSwipe && liveKSwipe !== normSwipe(k.swipeVariant)) continue;
            }
            activeKnowers.push({ ...k, learnedFloor: lf });
        }
        const effectivePublic = ep.publicScope === 'public' && Number.isInteger(ep.publicFloor) && ep.publicFloor <= maxFloor;
        out.push({
            id: ep.id,
            fact: ep.fact,
            factFloor,
            summaryKey: ep.summaryKey || '',
            summaryHash: ep.summaryHash || '',
            knowers: activeKnowers,
            hiddenFrom: Array.isArray(ep.hiddenFrom) ? [...ep.hiddenFrom] : [],
            publicScope: effectivePublic ? 'public' : 'private',
            effectivePublic,
            publicFloor: effectivePublic ? ep.publicFloor : null,
        });
    }
    return out;
}

const nowMsOverlay = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const defaultYieldOverlay = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Fast O(N) lightweight source fingerprint detecting mid-flight same-length edits to `storySummaries`,
 * `blocks`, or `chat` messages during frame-sliced async cold builds.
 */
export function computeAsyncSourceFingerprint(state, chat = []) {
    let h = 0x811c9dc5;
    const mixNum = n => {
        h ^= (n >>> 0);
        h = Math.imul(h, 0x01000193) >>> 0;
    };
    const mixStrEdge = s => {
        const len = s.length;
        mixNum(len);
        if (len === 0) return;
        mixNum(s.charCodeAt(0));
        mixNum(s.charCodeAt(len >> 1));
        mixNum(s.charCodeAt(len - 1));
        if (len > 16) {
            mixNum(s.charCodeAt(len >> 2));
            mixNum(s.charCodeAt((len * 3) >> 2));
        }
    };
    const sums = Array.isArray(state?.storySummaries) ? state.storySummaries : [];
    mixNum(sums.length);
    for (let i = 0; i < sums.length; i += 1) {
        const s = sums[i];
        if (!s) continue;
        mixStrEdge(String(s.content ?? s.text ?? ''));
    }
    const blocks = Array.isArray(state?.blocks) ? state.blocks : [];
    mixNum(blocks.length);
    for (let i = 0; i < blocks.length; i += 1) {
        const b = blocks[i];
        if (!b || b.sourceKind === 'raw' || b.isGeneratedSummary) continue;
        mixStrEdge(String(b.content ?? ''));
    }
    const ch = Array.isArray(chat) ? chat : [];
    mixNum(ch.length);
    // Strided check for huge chats (O(1) <= 256 samples) + exact check for <= 256 messages!
    const step = ch.length > 256 ? Math.max(1, Math.floor(ch.length / 256)) : 1;
    for (let i = 0; i < ch.length; i += step) {
        const m = ch[i];
        if (!m) continue;
        mixNum(Number(m.swipe_id ?? m.swipeId ?? 0) || 0);
        mixStrEdge(String(m.mes || ''));
    }
    if (ch.length > 0 && step > 1) {
        const last = ch[ch.length - 1];
        if (last) mixStrEdge(String(last.mes || ''));
    }
    return `${sums.length}:${blocks.length}:${ch.length}:${h.toString(36)}`;
}

function cloneDetachedOverlayForAsync(existing, forceRebuild = false) {
    const base = createEmptySummaryOverlay();
    if (!existing || typeof existing !== 'object') return base;
    base.rejectedLinks = { ...(existing.rejectedLinks || {}) };
    base.userNotes = { ...(existing.userNotes || {}) };
    base.lastSyncRevision = Number(existing.lastSyncRevision || 0);
    if (forceRebuild || !Object.keys(existing.bySummary || {}).length) {
        return base;
    }
    // Shallow-clone top-level maps & entry/event/source records so the detached draft NEVER mutates live state!
    for (const [k, v] of Object.entries(existing.bySummary || {})) {
        if (!v) continue;
        base.bySummary[k] = {
            ...v,
            sourceFloors: Array.isArray(v.sourceFloors) ? [...v.sourceFloors] : [],
            eventIds: Array.isArray(v.eventIds) ? [...v.eventIds] : [],
            participants: Array.isArray(v.participants) ? [...v.participants] : [],
        };
    }
    for (const [k, ev] of Object.entries(existing.events || {})) {
        if (!ev) continue;
        base.events[k] = {
            ...ev,
            entities: Array.isArray(ev.entities) ? [...ev.entities] : [],
            sources: Array.isArray(ev.sources) ? ev.sources.map(s => ({ ...s })) : [],
        };
    }
    for (const [k, l] of Object.entries(existing.links || {})) {
        if (!l) continue;
        base.links[k] = { ...l };
    }
    if (Number.isFinite(Number(existing.linksSyncedRevision))) {
        base.linksSyncedRevision = Number(existing.linksSyncedRevision);
    }
    return base;
}

/**
 * Phase 5E-4: Frame-sliced, cancellable async cold/incremental overlay build.
 *
 * Hard invariants:
 * - Builds strictly onto a DETACHED draft overlay — NEVER mutates `state.summaryOverlay` mid-build!
 * - Yields cooperatively whenever a micro-batch exceeds `timeBudgetMs` (default 12 ms).
 * - Immediately discards draft on `signal?.aborted`, `!isCurrent()`, or live revision drift.
 * - Atomically swaps `state.summaryOverlay = draft` ONLY after 100% completion and integrity check
 *   (or returns `draftOverlay` uncommitted when `commitToState: false` so `syncPlotVeinLinksAsync`
 *   can finish link computation on the same detached draft before a single atomic swap!).
 */
export async function syncSummaryOverlayAsync(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
    knownPeople = null,
    knownEntities = null,
    forceRebuild = false,
    timeBudgetMs = 12,
    signal = null,
    isCurrent = () => true,
    yieldToUi = defaultYieldOverlay,
    commitToState = true,
    onProgress = null,
} = {}) {
    const startLiveOverlay = state?.summaryOverlay || null;
    const startRev = Number(startLiveOverlay?.lastSyncRevision || 0);
    const startChatLen = Array.isArray(chat) ? chat.length : 0;
    const startSourceFp = computeAsyncSourceFingerprint(state, chat);
    const budget = Math.max(2, Number(timeBudgetMs) || 12);
    const shouldAbort = () => Boolean(
        signal?.aborted
        || !isCurrent()
        || (commitToState && state?.summaryOverlay !== startLiveOverlay && startLiveOverlay !== null)
        || (commitToState && Number(state?.summaryOverlay?.lastSyncRevision || 0) !== startRev)
        || computeAsyncSourceFingerprint(state, chat) !== startSourceFp,
    );
    const cancelledRes = (reason = 'cancelled') => ({
        cancelled: true,
        reason,
        overlay: state?.summaryOverlay || null,
        added: 0,
        updated: 0,
        invalidated: 0,
        touchedSummaryKeys: [],
        summaryCount: Object.keys(state?.summaryOverlay?.bySummary || {}).length,
        eventCount: Object.keys(state?.summaryOverlay?.events || {}).length,
        sliceCount: 0,
        maxSliceMs: 0,
    });

    if (shouldAbort()) return cancelledRes();

    const draft = cloneDetachedOverlayForAsync(startLiveOverlay, forceRebuild);
    const cards = Array.isArray(state?.facts?.cards) ? state.facts.cards : [];
    const peopleList = Array.isArray(knownPeople)
        ? knownPeople
        : cards.filter(c => c?.kind === 'person' && c.name).map(c => c.name);
    const entityList = Array.isArray(knownEntities)
        ? knownEntities
        : cards.filter(c => c && c.kind !== 'note' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));
    const placeList = cards.filter(c => c?.kind === 'place' && c.name).map(c => ({ name: c.name, aliases: c.aliases || [] }));

    let sliceStart = nowMsOverlay();
    let sliceCount = 1;
    let maxSliceMs = 0;
    const maybeYield = async (done, total) => {
        const elapsed = nowMsOverlay() - sliceStart;
        if (elapsed >= budget) {
            if (elapsed > maxSliceMs) maxSliceMs = elapsed;
            onProgress?.({ phase: 'overlay', done, total });
            await yieldToUi();
            sliceCount += 1;
            sliceStart = nowMsOverlay();
            return true;
        }
        return false;
    };

    const liveEntries = collectLiveSummaryEntries(state, { chat, chatId, getSwipeKey, scope });
    if (shouldAbort()) return cancelledRes();
    const liveKeySet = new Set(liveEntries.map(e => e.identity.summaryKey));

    let added = 0;
    let updated = 0;
    let invalidated = 0;
    const touchedSummaryKeys = [];

    const recomputeEventMetadataFromSources = ev => {
        if (!ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        ev.overview = ev.sources[0].evidenceSnippet ? clipText(ev.sources[0].evidenceSnippet, 140) : ev.overview;
        ev.time = ev.sources.find(s => s.time)?.time || '';
        ev.location = ev.sources.find(s => s.location)?.location || '';
        const rebuiltEnts = [];
        const seenEnt = new Set();
        for (const s of ev.sources) {
            const srcEnts = Array.isArray(s.entities) && s.entities.length
                ? s.entities
                : collectKnownEntitiesFromText(s.evidenceSnippet || '', [...peopleList, ...entityList]);
            for (const ent of srcEnts) {
                const key = String(ent || '').toLowerCase();
                if (!key || seenEnt.has(key)) continue;
                seenEnt.add(key);
                rebuiltEnts.push(ent);
            }
        }
        ev.entities = rebuiltEnts.slice(0, 16);
    };

    let eventIndex = null;
    const indexEvent = ev => {
        if (!eventIndex || !ev || !Array.isArray(ev.sources) || !ev.sources.length) return;
        let maxFl = -1;
        for (let i = 0; i < ev.sources.length; i += 1) {
            const fl = ev.sources[i]?.floor;
            if (Number.isInteger(fl) && fl > maxFl) maxFl = fl;
        }
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined && prevFl !== maxFl) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
        }
        eventIndex.evFloor.set(ev.eventId, maxFl);
        if (maxFl >= 0) {
            let bucketMap = eventIndex.byFloor.get(maxFl);
            if (!bucketMap) { bucketMap = new Set(); eventIndex.byFloor.set(maxFl, bucketMap); }
            bucketMap.add(ev);
        } else {
            eventIndex.floorless.add(ev);
        }
        const qAnchor = ev.quotedAnchor || `${ev.title || ''} ${ev.overview || ''}`.match(QUOTED_TITLE_RE)?.[1] || '';
        if (qAnchor && qAnchor.length >= 3) {
            let qb = eventIndex.byQuoted.get(qAnchor);
            if (!qb) { qb = new Set(); eventIndex.byQuoted.set(qAnchor, qb); }
            qb.add(ev);
            eventIndex.evQuoted.set(ev.eventId, qAnchor);
        }
    };
    const unindexEvent = ev => {
        if (!eventIndex || !ev) return;
        const prevFl = eventIndex.evFloor.get(ev.eventId);
        if (prevFl !== undefined) {
            if (prevFl >= 0) eventIndex.byFloor.get(prevFl)?.delete(ev);
            else eventIndex.floorless.delete(ev);
            eventIndex.evFloor.delete(ev.eventId);
        }
        const prevQ = eventIndex.evQuoted.get(ev.eventId);
        if (prevQ) {
            eventIndex.byQuoted.get(prevQ)?.delete(ev);
            eventIndex.evQuoted.delete(ev.eventId);
        }
    };
    const ensureEventIndex = () => {
        if (eventIndex) return eventIndex;
        eventIndex = { byFloor: new Map(), byQuoted: new Map(), floorless: new Set(), evFloor: new Map(), evQuoted: new Map() };
        for (const ev of Object.values(draft.events)) indexEvent(ev);
        return eventIndex;
    };

    const detachSummaryFromEvents = summaryKey => {
        const prevEntry = draft.bySummary[summaryKey];
        const candidateIds = Array.isArray(prevEntry?.eventIds) && prevEntry.eventIds.length
            ? prevEntry.eventIds
            : Object.keys(draft.events);
        for (const evId of candidateIds) {
            const ev = draft.events[evId];
            if (!ev || !Array.isArray(ev.sources)) {
                if (ev) unindexEvent(ev);
                delete draft.events[evId];
                continue;
            }
            const before = ev.sources.length;
            ev.sources = ev.sources.filter(src => src.summaryKey !== summaryKey);
            if (ev.sources.length !== before) {
                if (!ev.sources.length) {
                    unindexEvent(ev);
                    delete draft.events[evId];
                } else {
                    recomputeEventMetadataFromSources(ev);
                    indexEvent(ev);
                }
            }
        }
    };

    const existingKeys = Object.keys(draft.bySummary);
    for (let i = 0; i < existingKeys.length; i += 1) {
        const existingKey = existingKeys[i];
        if (forceRebuild || !liveKeySet.has(existingKey)) {
            detachSummaryFromEvents(existingKey);
            delete draft.bySummary[existingKey];
            invalidated += 1;
            touchedSummaryKeys.push(existingKey);
        }
        if ((i & 31) === 31) {
            await maybeYield(i, existingKeys.length + liveEntries.length);
            if (shouldAbort()) return cancelledRes();
        }
    }

    for (let i = 0; i < liveEntries.length; i += 1) {
        const { item, identity } = liveEntries[i];
        const prev = draft.bySummary[identity.summaryKey];
        const floorsSame = prev
            && Array.isArray(prev.sourceFloors)
            && prev.sourceFloors.length === identity.sourceFloors.length
            && prev.sourceFloors.every((fl, idx) => fl === identity.sourceFloors[idx]);
        const unchanged = Boolean(
            !forceRebuild
            && prev
            && prev.sourceRevision === identity.sourceRevision
            && prev.swipeVariant === identity.swipeVariant
            && floorsSame,
        );
        if (!unchanged) {
            if (prev) {
                detachSummaryFromEvents(identity.summaryKey);
                updated += 1;
            } else {
                added += 1;
            }
            touchedSummaryKeys.push(identity.summaryKey);
            const backingProse = (!identity.externalImport && !identity.carriedOver && Number.isInteger(identity.primaryFloor) && chat?.[identity.primaryFloor]?.mes)
                ? String(chat[identity.primaryFloor].mes || '')
                : '';
            const extracted = extractLocalEventsFromSummary(item, identity, {
                knownPeople: peopleList,
                knownEntities: entityList,
                knownPlaces: placeList,
                backingProse,
            });
            const evIdx = ensureEventIndex();
            const attachedEventIds = [];
            for (const evCand of extracted.events) {
                const matchedEventId = findMatchingMultiFloorEventId(draft.events, evCand, identity, evIdx);
                const eventId = matchedEventId || evCand.localEventKey;
                const sourceRecord = {
                    summaryKey: identity.summaryKey,
                    summaryHash: identity.summaryHash,
                    floor: identity.primaryFloor,
                    sourceFloors: [...identity.sourceFloors],
                    sourceRevision: identity.sourceRevision,
                    swipeVariant: identity.swipeVariant,
                    saveScope: identity.saveScope,
                    evidenceSpan: evCand.evidenceSpan,
                    evidenceSnippet: evCand.evidenceSnippet,
                    entities: [...evCand.entities],
                    time: evCand.time,
                    location: evCand.location,
                    privacyRestricted: evCand.privacyRestricted,
                    knownBy: [...evCand.knownBy],
                    hiddenFrom: [...evCand.hiddenFrom],
                };
                if (matchedEventId && draft.events[matchedEventId]) {
                    const targetEv = draft.events[matchedEventId];
                    targetEv.sources.push(sourceRecord);
                    if (!targetEv.quotedAnchor && evCand.quotedAnchor) targetEv.quotedAnchor = evCand.quotedAnchor;
                    if (!targetEv.time && sourceRecord.time) targetEv.time = sourceRecord.time;
                    if (!targetEv.location && sourceRecord.location) targetEv.location = sourceRecord.location;
                    if (Array.isArray(sourceRecord.entities) && sourceRecord.entities.length) {
                        const existingEnts = Array.isArray(targetEv.entities) ? targetEv.entities : (targetEv.entities = []);
                        if (existingEnts.length < 16) {
                            const seenLower = new Set(existingEnts.map(e => String(e || '').toLowerCase()));
                            for (const ent of sourceRecord.entities) {
                                const kl = String(ent || '').toLowerCase();
                                if (!kl || seenLower.has(kl)) continue;
                                seenLower.add(kl);
                                existingEnts.push(ent);
                                if (existingEnts.length >= 16) break;
                            }
                        }
                    }
                    indexEvent(targetEv);
                } else {
                    const createdEv = {
                        eventId,
                        title: evCand.title,
                        ...(evCand.quotedAnchor ? { quotedAnchor: evCand.quotedAnchor } : {}),
                        overview: evCand.overview,
                        entities: [...evCand.entities],
                        time: evCand.time,
                        location: evCand.location,
                        sources: [sourceRecord],
                        derivedBy: 'local',
                    };
                    draft.events[eventId] = createdEv;
                    indexEvent(createdEv);
                }
                attachedEventIds.push(eventId);
            }
            draft.bySummary[identity.summaryKey] = {
                summaryKey: identity.summaryKey,
                summaryHash: identity.summaryHash,
                summaryType: identity.summaryType,
                sourceRevision: identity.sourceRevision,
                sourceKind: identity.sourceKind,
                sourceFloors: [...identity.sourceFloors],
                primaryFloor: identity.primaryFloor,
                swipeVariant: identity.swipeVariant,
                saveScope: identity.saveScope,
                hasSyntheticKey: identity.hasSyntheticKey,
                externalImport: identity.externalImport,
                carriedOver: identity.carriedOver,
                derivedBy: 'local',
                title: extracted.title,
                overview: extracted.overview,
                time: extracted.time,
                location: extracted.location,
                participants: extracted.participants,
                eventIds: attachedEventIds,
                searchHints: [],
                verificationHints: [],
                updatedAt: new Date().toISOString(),
            };
        }
        if ((i & 15) === 15) {
            await maybeYield(i + 1, liveEntries.length);
            if (shouldAbort()) return cancelledRes();
        }
    }

    const tailElapsed = nowMsOverlay() - sliceStart;
    if (tailElapsed > maxSliceMs) maxSliceMs = tailElapsed;

    if (shouldAbort() || (Array.isArray(chat) && chat.length !== startChatLen)) {
        return cancelledRes('stale_state');
    }
    if (added > 0 || updated > 0 || invalidated > 0) {
        draft.lastSyncRevision = Number(draft.lastSyncRevision || 0) + 1;
    }
    // Integrity verification before atomic swap:
    if (draft.version !== SUMMARY_OVERLAY_VERSION || typeof draft.bySummary !== 'object' || typeof draft.events !== 'object') {
        return cancelledRes('integrity_failed');
    }
    if (commitToState && state && typeof state === 'object') {
        // Atomic swap: live state NEVER observes a half-built overlay!
        state.summaryOverlay = draft;
    }
    return {
        cancelled: false,
        overlay: draft,
        added,
        updated,
        invalidated,
        touchedSummaryKeys,
        summaryCount: Object.keys(draft.bySummary).length,
        eventCount: Object.keys(draft.events).length,
        sliceCount,
        maxSliceMs: Number(maxSliceMs.toFixed(2)),
    };
}

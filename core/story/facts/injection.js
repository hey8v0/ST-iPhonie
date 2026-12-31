/**
 * The 剧情事实 section of the injected memory, in layers (v1.40.0):
 * - the user's notes, always;
 * - 当前局面: the cards the latest floors name (the scene), pinned cards and the relationship of two people in the
 *   scene, with every field and their latest change;
 * - 其他相关: cards named a few floors back or by a recalled old summary, relationships and open threads of someone in
 *   the scene, in one line of what is the case now;
 * - the rest is not injected; it comes back when the story names it or reaches back to it.
 * When the budget runs out, the least relevant cards step down one rung at a time (one line → name only → left out),
 * the scene last. A card is never cut in the middle.
 */
import { cardCausalFloors, cardEffectFloors, cardInvolvesPerson, cardMentions, cardTriggerHits, clip, effectiveFieldConfidence, effectiveFieldSegments, effectiveFieldValue, effectiveReflectionValue, effectiveRelationshipState, effectiveThreadStatus, effectiveTimelineFrom, factFields, factKindLabels, hearsayMarker, injectionBudget, isFieldEvidenceStale, isOpenThread, isUserPersonaCard, latestFloor, normalizeName, resolvePlaceHierarchy, segmentsMatchFieldText, storyOrder } from './model.js';
import { formatSceneFrameLine } from './scene-frame.js';
import { normalizeChineseWeekdays } from '../shared/text.js';

// The section goes near the latest message as a block of its own (it changes from round to round, and whatever follows
// a changed block in a prompt cannot be cached), so it stays modular and compact with zero empty XML tags.
export const factsInjectionOpening = '<剧情记忆>\n以下为截至当前时间线的现状记录';
export const wrapFactsInjection = (text, { asOfFloor = -1, hasBuffer = false, crossStage = false, carriedFrom = '' } = {}) => {
    if (!text) return '';
    const cutoff = Number.isInteger(asOfFloor) && asOfFloor >= 0
        ? `（截至第 ${asOfFloor} 楼；第 ${asOfFloor + 1} 楼起的新变化以${hasBuffer ? '下方近期动态及' : ''}最新正文为准）`
        : '';
    const fromLabel = String(carriedFrom || '').trim();
    const crossStageNote = crossStage
        ? `（含承接自${fromLabel ? `前序角色卡「${fromLabel}」` : '前序阶段'}的历史记忆；若发生时间跳跃或设定变更，当前时间、地点、外貌与即时状态以本卡设定、开场白与最新正文为准）`
        : '';
    return `${factsInjectionOpening}${cutoff}${crossStageNote}，供自然延续参考，无需逐条复述。\n\n${text}\n</剧情记忆>`;
};

// Compact one-line state digest from a 剧情摘要 not yet consolidated into cards (0 extra requests).
export function summarizePendingSummary(raw, { maxChars = 150 } = {}) {
    const cleaned = String(raw || '').replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/gi, '').replace(/<[^>]+>/g, '').replace(/\r\n/g, '\n').trim();
    if (!cleaned) return '';
    const lines = cleaned.split('\n').map(line => line.trim()).filter(Boolean);
    const meta = [];
    const pieces = [];
    let section = 'events';
    for (const line of lines) {
        if (/^[📋\s]*(?:剧情摘要|正文摘要|摘要)$/.test(line)) continue;
        if (/^【.*『[^』]*』.*】$/.test(line)) {
            const bits = line.replace(/^【[^『]*『[^』]*』/, '').replace(/[☆】]+$/g, '').split('★').map(bit => bit.trim())
                .filter(bit => bit && !/^(?:时间(?:\/时间跨度)?[：:]\s*未知|未知)$/.test(bit));
            meta.push(...bits);
            continue;
        }
        const sec = line.match(/^➤.*?【([^】]+)】/);
        if (sec) {
            const name = sec[1];
            section = /收音|对话|台词|语录|原话/.test(name) ? 'skip' : 'keep';
            continue;
        }
        if (section === 'skip' || /^>/.test(line)) continue;
        const body = line.replace(/^(?:[-*•]|\d+[.、])\s*/, '').trim();
        if (!body || /^(?:\[(?:未回收伏笔|✅\s*本回合回收)\][：:]\s*无|无)$/.test(body)) continue;
        pieces.push(body);
    }
    const joined = [...(meta.length ? [`[${meta.join(' · ')}]`] : []), ...pieces].join('；');
    return clip(joined, maxChars);
}

// The last couple of transitions of a card, as one clause: 曾经：持有者 林晚（到第 24 楼）、沈砚（到第 51 楼）.
// Transitions whose sole backing evidence became stale (edited/deleted/swiped away and not user-locked) are omitted;
// valid claim/guess historical values preserve their 【自述】/【推测】 markers instead of upgrading into facts.
export function describeTimeline(card, { max = 2 } = {}) {
    const recoveredRel = card?.kind === 'relationship' && isFieldEvidenceStale(card, '当前关系')
        ? effectiveRelationshipState(card)
        : null;
    const items = storyOrder(card.timeline)
        .filter(item => {
            if (item.field === '已结束' || item.field === '恢复') return false;
            // When neutral invalidation reliably replayed `当前关系` back to its prior state,
            // omit the invalidated transition so history doesn't imply the recovered state ended at that floor.
            if (recoveredRel?.recovered && item.field === '当前关系' && item.toEvidence?.stale === true && !item.toUserLocked) {
                return false;
            }
            return true;
        })
        .map(item => ({ item, effFrom: effectiveTimelineFrom(item) }))
        .filter(({ effFrom }) => Boolean(effFrom))
        .slice(-max);
    if (!items.length) return '';
    const byField = new Map();
    for (const entry of items) byField.set(entry.item.field, [...(byField.get(entry.item.field) || []), entry]);
    const when = item => item.floor == null ? '' : item.past ? `（第 ${item.floor} 楼时）` : `（到第 ${item.floor} 楼）`;
    const formatPast = ({ item, effFrom }) => {
        const val = clip(effFrom, 24);
        const level = item.fromUserLocked ? '' : (item.fromConfidence || '');
        const prefix = level && !hearsayMarker.test(val) ? confidencePrefix(level) : '';
        return `${prefix}${val}${when(item)}`;
    };
    return '曾经：' + [...byField.entries()].map(([field, list]) => `${field} ${list.map(formatPast).join('、')}`).join('；');
}

const confidencePrefix = level => level === 'guess' ? '【推测】' : level === 'claim' ? '【自述】' : '';
const formatFieldValue = (card, key) => {
    if (card?.kind === 'thread' && key === '状态') {
        const st = effectiveThreadStatus(card);
        if (!st) return '';
        if (isFieldEvidenceStale(card, '状态')) return st;
        const level = effectiveFieldConfidence(card, '状态');
        const prefix = level && !hearsayMarker.test(st) ? confidencePrefix(level) : '';
        return `${prefix}${st}`;
    }
    if (card?.kind === 'relationship' && key === '当前关系' && isFieldEvidenceStale(card, '当前关系')) {
        const rel = effectiveRelationshipState(card);
        if (rel.recovered && rel.value) {
            const level = rel.prior?.confidence || '';
            const prefix = level && !hearsayMarker.test(rel.value) ? confidencePrefix(level) : '';
            return `${prefix}${rel.value}`;
        }
        if (rel.pendingCheck) {
            const floor = card.fieldEvidence?.['当前关系']?.floor;
            return Number.isInteger(floor) ? `待核查（第 ${floor} 楼已改写）` : '待核查';
        }
        return '';
    }
    const userLocked = Array.isArray(card?.userFields) && card.userFields.includes(key);
    const val = effectiveFieldValue(card, key);
    if (!val) return '';
    if (userLocked) return val;
    const ev = card?.fieldEvidence?.[key];
    if (ev && Array.isArray(ev.segments) && ev.segments.length && segmentsMatchFieldText(card.fields?.[key], ev.segments)) {
        const segs = effectiveFieldSegments(card, key);
        if (!segs.length) return '';
        const hasPerSegMarker = segs.some(seg => seg.confidence && seg.confidence !== 'fact' && !hearsayMarker.test(seg.text));
        if (!hasPerSegMarker) return val;
        return segs.map(seg => {
            const prefix = seg.confidence && !hearsayMarker.test(seg.text) ? confidencePrefix(seg.confidence) : '';
            return `${prefix}${seg.text}`;
        }).join('；');
    }
    const level = effectiveFieldConfidence(card, key);
    const prefix = level && !hearsayMarker.test(val) ? confidencePrefix(level) : '';
    return `${prefix}${val}`;
};
const cardHead = card => {
    const guessTag = card.confidence === 'guess' && !factFields[card.kind].some(k => hearsayMarker.test(effectiveFieldValue(card, k))) ? '（推测）' : '';
    return `${factKindLabels[card.kind]} ${card.name}${card.aliases.length ? `（${card.aliases.join('、')}）` : ''}${card.status === 'retired' ? '（已结束）' : ''}${guessTag}`;
};
// Every field, and the last `timeline` changes.
export function renderFactCardLine(card, { timeline = 2 } = {}) {
    const keys = [...new Set([
        ...(factFields[card.kind] || []),
        ...Object.keys(card.fields || {}).filter(k => typeof card.fields[k] === 'string'),
    ])];
    const fieldsBody = keys
        .map(key => [key, formatFieldValue(card, key)])
        .filter(([, val]) => val)
        .map(([key, val]) => `${key} ${val}`).join('；');
    const body = [fieldsBody, describeTimeline(card, { max: timeline })].filter(Boolean).join('；');
    return `${cardHead(card)}${body ? '：' + body : ''}`;
}
// One line of what is the case now; a card with none of those fields gives its first field instead.
// Open threads include concise action (`内容`) and deadline (`期限`) so an in-scene participant always knows what is due;
// closed threads show status/outcome without acting as an open to-do reminder.
const shortFields = { person: ['处境', '心境', '目标', '认知'], relationship: ['当前关系', '态度'], place: ['所属', '常在此处'], item: ['持有者'], thread: ['状态', '结果', '起因', '参与者'], rule: ['说明'], note: ['内容'] };
const openThreadShortFields = ['状态', '内容', '期限', '参与者', '起因'];
const privateBackgroundCogRe = /【(?:只有[^】\n]{1,14}知道|秘密)】|(?:只有[^，,。！？!?\n]{1,12}知道|瞒着|隐瞒|偷偷|暗中|私下|背地里|绝不让|不让[^，,。！？!?\n]{1,10}知道)/;
function isPrivateCognitionRelevantToContext(cognitionVal, cardName, contextText, personNames = []) {
    const val = String(cognitionVal || '').trim();
    if (!val || !privateBackgroundCogRe.test(val)) return true;
    const ctx = String(contextText || '').toLowerCase();
    if (!ctx) return false;
    // Strip the secrecy tag, owner's own name, AND other known character names so merely mentioning
    // another character in an unrelated context never unhides a private secret involving that character.
    let body = val
        .replace(/【[^】\n]{1,18}】/g, ' ')
        .replace(/(?:只有|知道|瞒着|隐瞒|偷偷|暗中|私下|背地里|藏在|藏进|放进|烧掉|夹层|绝不让|不让|知道此事)/g, ' ');
    const namesToStrip = [...new Set([cardName, ...(Array.isArray(personNames) ? personNames : [])])]
        .map(s => String(s || '').trim())
        .filter(s => s.length >= 2)
        .sort((a, b) => b.length - a.length);
    for (const nm of namesToStrip) {
        body = body.split(nm).join(' ');
    }
    const runs = body.match(/[\u4e00-\u9fff]{2,}|[a-z0-9_-]{3,}/gi) || [];
    for (const run of runs) {
        const lowerRun = run.toLowerCase();
        if (lowerRun.length <= 4 && ctx.includes(lowerRun)) return true;
        if (/^[\u4e00-\u9fff]{5,}$/.test(run)) {
            for (let i = 0; i <= run.length - 3; i += 1) {
                if (ctx.includes(run.slice(i, i + 3).toLowerCase())) return true;
            }
        }
    }
    return false;
}
export function renderFactCardShort(card, { hideUnrelatedPrivateCognition = false, contextText = '', personNames = [] } = {}) {
    const preferred = card.kind === 'thread' && isOpenThread(card) ? openThreadShortFields : (shortFields[card.kind] || []);
    let pairs = preferred
        .map(key => [key, formatFieldValue(card, key)])
        .filter(([key, val]) => {
            if (!val) return false;
            if (hideUnrelatedPrivateCognition && card.kind === 'person' && key === '认知'
                && !isPrivateCognitionRelevantToContext(val, card.name, contextText, personNames)) {
                return false;
            }
            return true;
        });
    if (!pairs.length) {
        const allKeys = [...new Set([
            ...(factFields[card.kind] || []),
            ...Object.keys(card.fields || {}).filter(k => typeof card.fields[k] === 'string'),
        ])];
        const first = allKeys
            .map(key => [key, formatFieldValue(card, key)])
            .find(([key, val]) => {
                if (!val) return false;
                if (hideUnrelatedPrivateCognition && card.kind === 'person' && key === '认知'
                    && !isPrivateCognitionRelevantToContext(val, card.name, contextText, personNames)) {
                    return false;
                }
                return true;
            });
        pairs = first ? [first] : [];
    }
    const body = pairs.map(([key, rendered]) => {
        const val = card.kind === 'thread' && key === '内容' ? clip(rendered, 64) : rendered;
        return `${key} ${val}`;
    }).join('；');
    const threadHistory = card.kind === 'thread' ? describeTimeline(card, { max: 2 }) : '';
    const fullBody = [body, threadHistory].filter(Boolean).join('；');
    return `${cardHead(card)}${fullBody ? '：' + fullBody : ''}`;
}
function renderOpenThreadBrief(card) {
    const rawAction = formatFieldValue(card, '内容');
    const action = rawAction ? clip(rawAction, 48) : '';
    const deadline = formatFieldValue(card, '期限');
    const parts = [action ? `内容 ${action}` : '', deadline ? `期限 ${deadline}` : ''].filter(Boolean);
    if (!parts.length) return renderFactCardShort(card);
    return `${cardHead(card)}：${parts.join('；')}`;
}

// 伏笔与约定 come from the 线索 cards still open, so a closed one leaves the reminder by itself; the text the model
// wrote into reflection.threads is used only by chats that have no 线索 cards (from before v1.36.0).
export function renderOpenThreads(cards = []) {
    return cards.filter(isOpenThread).map(card => {
        const statusText = effectiveThreadStatus(card) || '未了';
        const contentText = effectiveFieldValue(card, '内容');
        const causeText = effectiveFieldValue(card, '起因');
        const participantsText = effectiveFieldValue(card, '参与者');
        const deadlineText = effectiveFieldValue(card, '期限');
        return `${card.name}（${[
            statusText,
            contentText ? clip(contentText, 36) : '',
            causeText ? `起因 ${clip(causeText, 24)}` : '',
            participantsText || '',
            deadlineText ? `期限 ${deadlineText}` : '',
        ].filter(Boolean).join('；')}）`;
    }).join('、');
}
export function renderReflection(reflection, cards = []) {
    const threads = cards.some(card => card.kind === 'thread') ? renderOpenThreads(cards) : effectiveReflectionValue(reflection, 'threads');
    const lines = [
        ['mainline', '主线', effectiveReflectionValue(reflection, 'mainline')],
        ['threads', '伏笔与约定', threads],
        ['arcs', '人物弧线', effectiveReflectionValue(reflection, 'arcs')],
        ['tensions', '信息差', effectiveReflectionValue(reflection, 'tensions')],
    ].filter(([, , value]) => value).map(([, label, value]) => `${label}：${value}`);
    return lines.length ? '## 主线与伏笔\n' + lines.join('\n') : '';
}

const marksLine = '（【】里是传闻、推测或只有部分人物知道的事，不是所有人物都知道的事实。）';
const epistemicLine = '（人物的「认知」与「信息差」标明知情边界：召回前情与他人的秘密不等同于在场角色已知，严禁让角色提前知晓或说出其未亲历、未被告知的事实。）';
const secretKnowledgeRe = /秘密|隐瞒|不知|未告知|独自|只有|偷听|瞒着/;
const emptyPlan = budget => ({ budget, used: 0, full: [], short: [], named: [], dropped: [], buffered: 0, over: false });

// `recent`: { scene, recent, recalled, unconsolidated, userName } (the latest floors, a few floors back, recalled old
// summaries, new summaries not yet consolidated, and the active user persona name), or one string that counts as the scene.
export function renderFactsSection(facts, recent, { budgetChars = injectionBudget(facts?.settings || {}, 0).chars, injectReflection = facts?.settings?.injectReflection !== false, includeSceneFrame = false } = {}) {
    if (!facts?.settings?.enabled) return { text: '', cards: [], omitted: 0, plan: emptyPlan(budgetChars) };
    const parts = recent && typeof recent === 'object' ? recent : { scene: String(recent || '') };
    const scene = String(parts.scene || ''), wide = [parts.scene, parts.recent, parts.recalled].filter(Boolean).join('\n');
    const userName = String(parts.userName || '').trim();
    const sceneFrame = parts.sceneFrame && typeof parts.sceneFrame === 'object' ? parts.sceneFrame : null;
    // Live scene frame is derived locally by regex for the UI overview slate & soft card ranking;
    // do not inject guessed `当前场景帧：...` assertions into `<当前场景>` by default so prose stays authoritative.
    const sceneFrameLine = includeSceneFrame === true ? formatSceneFrameLine(sceneFrame) : '';
    const presentSet = new Set((sceneFrame?.allPresentNames || sceneFrame?.presentNames || []).map(normalizeName).filter(Boolean));
    const departedSet = new Set((sceneFrame?.departedNames || []).map(normalizeName).filter(Boolean));
    const nonPresentSet = new Set([
        ...(sceneFrame?.departedNames || []),
        ...(sceneFrame?.nonPresentNames || []),
    ].map(normalizeName).filter(Boolean));
    const matchesKeySet = (card, set) => set.size > 0 && (set.has(normalizeName(card.name)) || card.aliases.some(alias => set.has(normalizeName(alias))));
    // Floors recall brought back: the 线索 told there (or causally linked to there) come along, closed ones too.
    const recalledFloors = new Set(parts.recalledFloors || []);
    const cards = facts.cards || [];
    // Mask longer known person names before counting mentions of shorter-named person cards in `scene`
    // so e.g. "林晚晴" never falsely triggers `inScene > 0` for "林晚".
    const personSurfaces = cards
        .filter(c => c.kind === 'person')
        .flatMap(c => [c.name, ...(c.aliases || [])].map(s => String(s || '').trim()).filter(s => s.length >= 2).map(s => ({ id: c.id, lower: s.toLowerCase() })));
    const sceneMentionsForCard = card => {
        if (!scene) return 0;
        if (card.kind !== 'person') return cardMentions(card, scene);
        const ownLowers = [card.name, ...(card.aliases || [])].map(s => String(s || '').trim().toLowerCase()).filter(s => s.length >= 2);
        const supers = personSurfaces
            .filter(p => p.id !== card.id && ownLowers.some(own => p.lower.length > own.length && p.lower.includes(own)))
            .map(p => p.lower)
            .sort((a, b) => b.length - a.length);
        if (!supers.length) return cardMentions(card, scene);
        let masked = scene.toLowerCase();
        for (const sup of supers) masked = masked.replaceAll(sup, ' ');
        return cardMentions(card, masked);
    };
    const entries = new Map();
    const add = (card, tier, want, priority) => {
        const previous = entries.get(card.id);
        if (previous && previous.priority >= priority) return;
        entries.set(card.id, { card, tier, want, level: want, priority });
    };
    const isUserInScene = card => card.status === 'active' && isUserPersonaCard(card, userName) && !!(scene.trim() || userName || presentSet.size);
    const isDeparted = card => card.kind === 'person' && matchesKeySet(card, departedSet);
    const isNonPresent = card => card.kind === 'person' && !isUserInScene(card) && !matchesKeySet(card, presentSet) && matchesKeySet(card, nonPresentSet);
    const isFramePresent = card => card.status === 'active' && !isDeparted(card) && !isNonPresent(card)
        && ((card.kind === 'person' && matchesKeySet(card, presentSet)) || (card.kind === 'place' && sceneFrame?.placeCardId === card.id));
    // After an explicit scene transition, characters who appeared only in the previous location stay background-related
    // rather than active witnesses in the new scene.
    const isLeftBehind = card => Boolean(sceneFrame?.sceneChanged && card.kind === 'person' && !isUserInScene(card) && !isFramePresent(card));
    const isNonActivePlace = card => Boolean(card.kind === 'place' && sceneFrame?.placeCardId && card.id !== sceneFrame.placeCardId);
    const scenePeople = cards.filter(card => card.kind === 'person' && !isDeparted(card) && !isNonPresent(card) && !isLeftBehind(card)
        && (sceneMentionsForCard(card) > 0 || isUserInScene(card) || isFramePresent(card)));
    const involves = cardInvolvesPerson;
    const threadQueryHintRe = /(?:约定|碰头|会面|见面|喝茶|改期|改到|取消|算不算|算数|原来|原先|最初|现在|改过几次|约的|约在)/;
    const threadContextScore = (card, targetText) => {
        if (card.kind !== 'thread' || !targetText) return 0;
        const txt = normalizeChineseWeekdays(targetText);
        const parts = String(effectiveFieldValue(card, '参与者') || '').split(/[与和跟同、,，/&+；;\s]+/).map(s => s.trim()).filter(s => s.length >= 2);
        const partHits = parts.filter(p => txt.includes(p)).length;
        const cardCorpus = normalizeChineseWeekdays([
            card.name,
            effectiveFieldValue(card, '内容'),
            effectiveFieldValue(card, '期限'),
            ...(card.timeline || []).flatMap(t => [t?.from, t?.to]),
        ].filter(Boolean).join(' '));
        const cues = new Set();
        for (const wd of (cardCorpus.match(/周[一二三四五六日]/g) || [])) cues.add(wd);
        for (const m of cardCorpus.matchAll(/(?:在|于|到|去)([\u4e00-\u9fa5]{2,5}?)(?:碰头|见面|会面|喝茶|相见|相约|见)/g)) {
            if (m[1] && m[1].length >= 2) cues.add(m[1]);
        }
        for (const w of ['碰头', '会面', '见面', '喝茶', '约定']) {
            if (cardCorpus.includes(w) && txt.includes(w)) cues.add(w);
        }
        const cueHits = [...cues].filter(c => txt.includes(c)).length;
        if (parts.length >= 2 && partHits >= 2) return 2 + cueHits;
        if (partHits >= 1 && cueHits >= 1) return 1 + cueHits;
        if (cueHits >= 2) return cueHits;
        if (threadQueryHintRe.test(scene) && cueHits >= 1) return 1;
        return 0;
    };
    const sceneAsksThreadComparison = /(?:原来|原先|最初|现在|改到|改期|改过几次|还算|算不算|算数|约的哪里|约在哪|原本)/.test(scene);
    for (const card of cards) {
        if (card.kind === 'note') { if (card.status === 'active' && card.fields.内容) add(card, 'note', 'full', 1e7); continue; }
        const active = card.status === 'active';
        const inScene = sceneMentionsForCard(card), around = cardMentions(card, wide);
        const trigScene = active ? cardTriggerHits(card, scene) : 0, trigWide = active ? cardTriggerHits(card, wide) : 0;
        const threadSceneMatch = card.kind === 'thread' ? threadContextScore(card, scene) : 0;
        const threadWideMatch = card.kind === 'thread' ? threadContextScore(card, wide) : 0;
        if (active && card.pinned) add(card, 'scene', 'full', 1e6 + inScene);
        if (inScene && !isDeparted(card) && !isNonPresent(card) && !isLeftBehind(card) && !isNonActivePlace(card)) add(card, 'scene', 'full', (active ? 1e5 : 5e4) + inScene * 10 + around);
        else if (inScene && (isDeparted(card) || isNonPresent(card) || isLeftBehind(card) || isNonActivePlace(card))) add(card, 'related', 'short', 4.8e4 + inScene * 5 + around);
        else if (isUserInScene(card)) add(card, 'scene', 'full', 9.5e4 + around);
        else if (isFramePresent(card)) add(card, 'scene', 'full', 9.2e4 + around);
        if (active && card.kind === 'relationship') {
            const parties = scenePeople.filter(person => involves(person, card)).length;
            if (parties >= 2) add(card, 'scene', 'full', 9e4 + parties);
            else if (parties === 1) add(card, 'related', 'short', 3e4);
        }
        if (!inScene && trigScene) add(card, 'related', 'short', 4.5e4 + trigScene * 5);
        if (card.kind === 'thread' && (threadSceneMatch > 0 || (sceneAsksThreadComparison && (threadWideMatch > 0 || [...(card.floors || []), ...cardCausalFloors(card), ...cardEffectFloors(card)].some(floor => recalledFloors.has(floor)))))) {
            add(card, 'related', sceneAsksThreadComparison && (card.timeline || []).length ? 'full' : 'short', 4.2e4 + threadSceneMatch * 10 + threadWideMatch * 5);
        }
        if (isOpenThread(card) && scenePeople.some(person => involves(person, card))) add(card, 'related', 'short', 2e4 + around);
        if (card.kind === 'thread' && [...(card.floors || []), ...cardCausalFloors(card), ...cardEffectFloors(card)].some(floor => recalledFloors.has(floor))) add(card, 'related', 'short', 1.2e4 + around);
        if (around) add(card, 'related', 'short', (active ? 1e4 : 5e3) + around);
        else if (trigWide) add(card, 'related', 'short', 8e3 + trigWide);
        else if (threadWideMatch >= 2) add(card, 'related', 'short', 7.5e3 + threadWideMatch);
    }
    // Hierarchical places: when a sub-location is active in the scene, pull its ancestor place cards into related
    // so the model always sees the full macro geographic context (大地点 → 中地点 → 小地点 → …).
    for (const entry of [...entries.values()]) {
        if (entry.card.kind !== 'place' || entry.tier !== 'scene') continue;
        const { ancestorCards } = resolvePlaceHierarchy(entry.card, cards);
        ancestorCards.forEach((anc, idx) => {
            if (anc.status === 'active') add(anc, 'related', 'short', 3.4e4 - idx * 1000);
        });
    }
    const ordered = [...entries.values()].sort((a, b) => b.priority - a.priority);
    const shownThreads = new Set(ordered.filter(entry => entry.card.kind === 'thread').map(entry => entry.card.id));
    // Open threads of people who are not here: names in the reminder, the most recent first.
    let otherThreads = cards.filter(card => isOpenThread(card) && !shownThreads.has(card.id))
        .map((card, index) => ({ card, index })).sort((a, b) => latestFloor(b.card) - latestFloor(a.card) || a.index - b.index).map(({ card }) => card.name);
    const legacyThreads = cards.some(card => card.kind === 'thread') ? '' : effectiveReflectionValue(facts, 'threads');
    const allPersonNames = cards
        .filter(c => c.kind === 'person')
        .flatMap(c => [c.name, ...(c.aliases || [])])
        .filter(Boolean);
    const lines = new Map();
    const lineOf = entry => {
        const key = `${entry.card.id}|${entry.level}|${entry.tier}`;
        if (!lines.has(key)) {
            lines.set(key, entry.level === 'full'
                ? renderFactCardLine(entry.card, { timeline: entry.card.kind === 'thread' ? 2 : 1 })
                : entry.level === 'brief'
                    ? renderOpenThreadBrief(entry.card)
                    : renderFactCardShort(entry.card, {
                        hideUnrelatedPrivateCognition: entry.tier === 'related',
                        contextText: wide,
                        personNames: allPersonNames,
                    }));
        }
        return lines.get(key);
    };
    // Working buffer: summaries newer than lastIntegratedFloor not yet consolidated into cards, newest prioritized.
    const rawBuffer = (Array.isArray(parts.unconsolidated) ? parts.unconsolidated : []).map(item => {
        const from = Number.isInteger(item?.floorStart) ? item.floorStart : item?.floorEnd;
        const to = Number.isInteger(item?.floorEnd) ? item.floorEnd : from;
        const digest = summarizePendingSummary(item?.text);
        if (!digest || !Number.isInteger(to)) return null;
        const range = from === to ? `${to}` : `${from}–${to}`;
        return { from, to, line: `- 第 ${range} 楼：${digest}` };
    }).filter(Boolean);
    const bufferCap = Math.min(1200, Math.max(240, Math.floor(budgetChars * 0.28)));
    let bufferUsed = 0;
    let buffered = [];
    for (const item of [...rawBuffer].reverse()) {
        if (buffered.length && bufferUsed + item.line.length + 1 > bufferCap) break;
        bufferUsed += item.line.length + 1;
        buffered.unshift(item);
    }
    const hasRecalledContext = Boolean(String(parts.recalled || '').trim());
    const hasHiddenCharacterSecret = cards.some(card => card && card.status === 'active' && card.kind === 'person'
        && secretKnowledgeRe.test(effectiveFieldValue(card, '认知')));
    const effMainline = effectiveReflectionValue(facts, 'mainline');
    const effArcs = effectiveReflectionValue(facts, 'arcs');
    const effTensions = effectiveReflectionValue(facts, 'tensions');
    const reflectionState = {
        mainline: Boolean(injectReflection && effMainline),
        arcs: Boolean(injectReflection && effArcs),
        tensions: Boolean(injectReflection && effTensions),
    };
    const compose = () => {
        const isActiveLevel = entry => ['full', 'short', 'brief'].includes(entry.level);
        const isOpenThreadEntry = entry => entry.card.kind === 'thread' && isOpenThread(entry.card);
        const shownEntries = (tier, predicate = () => true) => ordered
            .filter(entry => entry.tier === tier && isActiveLevel(entry) && predicate(entry))
            .map(lineOf);
        const notes = shownEntries('note');
        const nowFacts = shownEntries('scene', entry => !isOpenThreadEntry(entry));
        const relatedFacts = shownEntries('related', entry => !isOpenThreadEntry(entry));
        const activeOpenThreads = [
            ...shownEntries('scene', isOpenThreadEntry),
            ...shownEntries('related', isOpenThreadEntry),
        ];
        const named = ordered.filter(entry => entry.level === 'name').map(entry => entry.card.name);
        const allCardLines = [...notes, ...nowFacts, ...relatedFacts, ...activeOpenThreads];

        // 1. <当前场景> (only rendered when live scene frame or unconsolidated recent floors exist)
        const bufferHead = buffered.length
            ? `### 近期隐藏楼层动态（第 ${buffered[0].from === buffered.at(-1).to ? buffered[0].from : `${buffered[0].from}–${buffered.at(-1).to}`} 楼，待归档）`
            : '';
        const sceneLines = [
            ...(sceneFrameLine ? [sceneFrameLine] : []),
            ...(buffered.length ? [bufferHead, ...buffered.map(item => item.line)] : []),
        ];
        const currentSceneBlock = sceneLines.length
            ? `<当前场景>\n${sceneLines.join('\n')}\n</当前场景>`
            : '';

        // 2. <持续事实> (only rendered when notes, ongoing facts, or mainline/arcs/tensions exist)
        const hasVisibleCognitive = ordered.some(entry => isActiveLevel(entry) && entry.card.kind === 'person' && Boolean(effectiveFieldValue(entry.card, '认知')));
        const hasSecretTag = allCardLines.some(line => /【(?:只有[^】\n]{1,12}知道|秘密)】/.test(line));
        const hasEpistemic = hasVisibleCognitive || reflectionState.tensions || hasSecretTag || (hasRecalledContext && hasHiddenCharacterSecret);
        const guardLines = [
            ...(allCardLines.some(line => /【[^】\n]{1,14}】/.test(line)) ? [marksLine] : []),
            ...(hasEpistemic ? [epistemicLine] : []),
        ];
        const ongoingReflectionLines = injectReflection ? [
            ['主线', reflectionState.mainline ? effMainline : ''],
            ['人物弧线', reflectionState.arcs ? effArcs : ''],
            ['信息差', reflectionState.tensions ? effTensions : ''],
        ].filter(([, value]) => value).map(([label, value]) => `${label}：${value}`) : [];

        const ongoingBody = [
            ...notes,
            ...(nowFacts.length ? ['### 当前在场与近况', ...nowFacts] : []),
            ...(relatedFacts.length ? ['### 其他相关', ...relatedFacts] : []),
            ...(named.length ? [`另有：${named.join('、')}（这一轮没写详情，提到时会写出）`] : []),
            ...(ongoingReflectionLines.length ? ['### 主线与关系脉络', ...ongoingReflectionLines] : []),
        ];
        const ongoingFactsBlock = ongoingBody.length
            ? `<持续事实>\n${[...guardLines, ...ongoingBody].join('\n')}\n</持续事实>`
            : '';

        // 3. <未决事项> (only rendered when open threads or pending reminders actually exist)
        const threads = otherThreads.length ? otherThreads.join('、') : legacyThreads;
        const pendingLines = [
            ...activeOpenThreads,
            ...(injectReflection && threads ? [`伏笔与约定：${threads}`] : []),
        ];
        // If no ongoingFactsBlock carried the epistemic/marks guard lines, keep them attached to pendingLines if needed.
        const pendingGuards = (!ongoingBody.length && pendingLines.length) ? guardLines : [];
        const openMattersBlock = pendingLines.length
            ? `<未决事项>\n${[...pendingGuards, ...pendingLines].join('\n')}\n</未决事项>`
            : '';

        return [currentSceneBlock, ongoingFactsBlock, openMattersBlock].filter(Boolean).join('\n\n');
    };
    // Steps down, least relevant first: other cards to a name, the open-thread names past the five most recent, older
    // buffered lines past the latest two, the scene to one line, the remaining thread names, other names out, remaining
    // buffer lines, macro reflection arcs/mainline, the scene to a name, pinned cards to one line, then out (keeping
    // epistemic tensions until last; user's notes never step down).
    const lowFirst = [...ordered].reverse().filter(entry => entry.tier !== 'note');
    const isRelatedOpenThread = entry => entry.tier === 'related' && isOpenThread(entry.card);
    const dropThread = () => { otherThreads = otherThreads.slice(0, -1); };
    const dropOldestBuffer = () => { buffered = buffered.slice(1); };
    const steps = [
        ...lowFirst.filter(entry => entry.tier === 'related' && !isRelatedOpenThread(entry)).map(entry => () => { entry.level = 'name'; }),
        ...lowFirst.filter(isRelatedOpenThread).map(entry => () => { entry.level = 'brief'; }),
        ...otherThreads.slice(5).map(() => dropThread),
        ...buffered.slice(0, -2).map(() => dropOldestBuffer),
        ...lowFirst.filter(entry => entry.tier === 'scene' && !entry.card.pinned).map(entry => () => { entry.level = 'short'; }),
        ...otherThreads.slice(0, 5).map(() => dropThread),
        ...lowFirst.filter(isRelatedOpenThread).map(entry => () => { entry.level = 'name'; }),
        ...lowFirst.filter(entry => entry.tier === 'related').map(entry => () => { entry.level = 'drop'; }),
        ...buffered.slice(-2).map(() => dropOldestBuffer),
        ...(reflectionState.arcs ? [() => { reflectionState.arcs = false; }] : []),
        ...(reflectionState.mainline ? [() => { reflectionState.mainline = false; }] : []),
        ...lowFirst.filter(entry => entry.tier === 'scene' && !entry.card.pinned).map(entry => () => { entry.level = 'name'; }),
        ...lowFirst.filter(entry => entry.card.pinned).map(entry => () => { entry.level = 'short'; }),
        ...lowFirst.filter(entry => entry.tier === 'scene').map(entry => () => { entry.level = 'drop'; }),
        ...(reflectionState.tensions ? [() => { reflectionState.tensions = false; }] : []),
    ];
    let text = compose();
    for (const step of steps) {
        if (text.length <= budgetChars) break;
        step();
        text = compose();
    }
    const names = level => ordered.filter(entry => entry.level === level).map(entry => entry.card.name);
    const injectedCards = ordered.filter(entry => ['full', 'short', 'brief'].includes(entry.level)).map(entry => entry.card);
    const plan = { budget: budgetChars, used: text.length, full: names('full'), short: [...names('short'), ...names('brief')], named: names('name'), dropped: names('drop'), injectedIds: injectedCards.map(c => c.id), buffered: buffered.length, ...(sceneFrameLine ? { sceneFrame: sceneFrameLine.replace(/^当前场景帧：/, '') } : {}), over: text.length > budgetChars };
    return { text, cards: injectedCards, omitted: plan.named.length + plan.dropped.length, plan };
}

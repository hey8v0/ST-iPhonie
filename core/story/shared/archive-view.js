/**
 * Pure presentation & read-only dossier helpers for Story App (剧情 App).
 *
 * Design guarantees:
 * - Zero DOM access, zero API calls, zero state mutation, zero regex lookbehinds.
 * - Presentation-layer cleaning NEVER alters persisted summaries, prose, or cards.
 * - Grounded-only aggregation: every timeline/transfer/event/epistemic node comes from real
 *   floors, summaries, card milestones, history, overlay, or state-ledger records.
 *   Never fabricates shared experiences or transitions when data is insufficient.
 */

import { resolvePlaceHierarchy } from '../facts/model.js';
import { parseSummarySceneMeta } from '../facts/scene-frame.js';

const BOILERPLATE_SUMMARY_HEADER_RE = /^[\s📋🎬🗂️📖✨【\[\(]*(?:剧情摘要|摘要|剧集终了|点击回看|点击展开|展开查看|查看摘要|剧情总结|阶段总结|长篇总结)(?:[\s·•\-—:：]*?(?:点击回看|点击展开|展开查看|查看摘要|剧情摘要|摘要))?[\s·•\-—:：】\]\)]*$/;

const DECORATIVE_HEADER_LINE_RE = /^[\s【\[\(]*[☆★✦✧◆◇❖●○]+.*$/;
const STAGE_CLAPPER_LINE_RE = /^[\s➤►▸▶•\-*]*(?:🎬|📋|🗂️)?\s*【\s*(?:场记打板|场记|剧情摘要|阶段总结|本幕摘要|摘要正文)\s*】\s*$/;
const INLINE_TIME_RE = /(?:★|\||｜|\b|^)\s*(?:时间|剧情时间|时刻)\s*[:：]\s*([^★☆|｜\n【】\[\]]{1,32})/;
const INLINE_PLACE_RE = /(?:★|\||｜|\b|^)\s*(?:地点|场景|位置)\s*[:：]\s*([^★☆|｜\n【】\[\]]{1,36})/;
const INLINE_FLOOR_PLACE_PEOPLE_RE = /第\s*\d+(?:\s*[-–—~至]\s*\d+)?\s*楼\s*[★☆]\s*([^★☆|｜\n]{1,36}?)\s*[|｜]\s*([^★☆\n】\]]{1,60})/;
const INLINE_TITLE_QUOTE_RE = /[『「]([^』」\n]{1,42})[』」]/;

const PLACE_PLAN_PREFIX_RE = /(?:打算|准备|计划|决定|约定|约好|想要|打算明[天早日]|明[天早日]|次日|翌日|稍后|改日|准备去|打算去|计划去|要去|前往|准备回|打算回)(?:[^，,。！？!?；;\n]{0,10})$/;
const PLACE_MENTION_PREFIX_RE = /(?:说起|提起|提到|谈起|谈及|聊起|聊到|听闻|听说|打听|询问|问起|关于|提及|念叨|想起|回忆起|望向|遥望|远眺|位于|坐落于|就在|就在这|旁边|附近|隔壁)(?:[^，,。！？!?；;\n]{0,8})$/;
const PLACE_SETTING_PREFIX_RE = /(?:身处|正在|留在|待在|躲在|藏在|来到|抵达|到达|走进|走入|步入|踏入|进入|回到|返回|赶到|坐在|站在|在)$/;
const PLACE_NEIGHBOR_SUFFIX_RE = /^(?:的?(?:旁边|隔壁|附近|外面|门外|对面|一带|方向|传闻|往事|旧事|故事|秘密|钥匙|地图|图纸))/;

export const PLACE_DOSSIER_PREVIEW_LIMIT = 12;

/**
 * Presentation-layer-only cleaner for Story search result cards, summary reading,
 * and hit detail sheets. Extracts readable plain text with preserved line breaks
 * without executing HTML/scripts and without mutating any stored record.
 */
export function formatSearchHitReadableText(raw, { singleLine = false } = {}) {
  let text = String(raw ?? '');
  if (!text) return '';
  text = text.replace(/\r\n?/g, '\n');
  // 1. Drop executable / non-content HTML blocks and comments completely (zero DOM execution).
  text = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style|iframe|object|embed|noscript|template)\b[^>]*>[\s\S]*$/gi, '');
  // 2. Unwrap <summary> headers: drop boilerplate fold labels, keep substantive custom titles on their own line.
  text = text.replace(/<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/gi, (_m, inner) => {
    const cleanInner = String(inner || '').replace(/<\/?[a-zA-Z][a-zA-Z0-9:_-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/g, '').trim();
    if (!cleanInner || BOILERPLATE_SUMMARY_HEADER_RE.test(cleanInner)) return '\n';
    return `\n${cleanInner}\n`;
  });
  // 3. Preserve line breaks from <br> and block-level HTML tags.
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|ul|ol|blockquote|pre|section|article|header|footer|h[1-6]|tr|details|bakemono)\s*>/gi, '\n')
    .replace(/<(?:p|div|li|blockquote|pre|section|article|h[1-6]|tr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:td|th)\s*>/gi, ' ');
  // 4. Strip remaining ASCII HTML/XML tags & known Chinese wrapper tags while keeping legitimate math/comparisons like `a < b`.
  text = text
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9:_-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/g, '')
    .replace(/<\/?(?:摘要|总结|状态栏|思维链|思考|内心|旁白|系统|行程历更新)(?:\s+[^>]*)?\/?>/g, '');
  // 5. Decode common HTML entities safely (decoding &amp; last to avoid double-decoding).
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
  // 6. Clean whitespace while preserving meaningful line breaks.
  const lines = text
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim());
  if (singleLine) {
    return lines.filter(Boolean).join(' ').replace(/\s{2,}/g, ' ').trim();
  }
  const compact = [];
  let blankRun = 0;
  for (const line of lines) {
    if (!line) {
      if (compact.length && blankRun === 0) {
        compact.push('');
        blankRun = 1;
      }
      continue;
    }
    blankRun = 0;
    compact.push(line);
  }
  while (compact.length && !compact[compact.length - 1]) compact.pop();
  return compact.join('\n');
}

function cleanTokenText(v) {
  return String(v || '').replace(/[☆★✦✧【】\[\]《》]/g, '').replace(/\s+/g, ' ').trim();
}

function normKey(value) {
  return String(value || '').trim().toLowerCase();
}

function parsePeopleList(raw) {
  return String(raw || '')
    .split(/[、,，\/&＆·]+/)
    .map(s => cleanTokenText(s))
    .filter(s => s && s.length <= 16 && !/^(?:等|众人|无|未知|略)$/.test(s));
}

function dedupeParticipants(list) {
  const seen = new Map();
  for (const item of list || []) {
    const name = typeof item === 'string' ? cleanTokenText(item) : cleanTokenText(item?.name);
    if (!name) continue;
    const role = typeof item === 'object' && item?.role ? String(item.role) : '';
    const key = name.toLowerCase();
    const prev = seen.get(key);
    if (!prev || (!prev.role && role) || (prev.role === 'mentioned' && role === 'present')) {
      seen.set(key, { name, role });
    }
  }
  return [...seen.values()];
}

/**
 * Presentation-layer parser for a summary row.
 * Extracts structured reading metadata (time, location, participants, clean title & body)
 * using existing `parseSummarySceneMeta` BEFORE stripping decorative/XML tags,
 * without ever mutating the original summary content.
 */
export function parseSummaryReadableMeta(row = {}, overlayEntry = null) {
  const rawContent = String(row.content || '');
  const fallbackPlain = String(row.plain || '');
  const sceneMeta = parseSummarySceneMeta(rawContent || fallbackPlain) || null;
  const readableFull = formatSearchHitReadableText(rawContent || fallbackPlain);
  const rawHasTags = /<\/?(?:bakemono|details|summary|p|div|br|b|i|span|tts|摘要|总结)\b/i.test(rawContent)
    || /【\s*[☆★]/.test(rawContent);

  let time = cleanTokenText(overlayEntry?.time || row.storyTime || sceneMeta?.time || '');
  let location = cleanTokenText(overlayEntry?.location || row.location || sceneMeta?.location || '');
  const overlayPeople = Array.isArray(overlayEntry?.participants) && overlayEntry.participants.length
    ? overlayEntry.participants
    : (Array.isArray(row.participants) && row.participants.length ? row.participants : []);
  const parsedPeople = [...overlayPeople];
  if (!parsedPeople.length && Array.isArray(sceneMeta?.people) && sceneMeta.people.length) {
    for (const name of sceneMeta.people) {
      parsedPeople.push({ name, role: '' });
    }
  }

  const sourceLines = readableFull.split('\n');
  const bodyLines = [];
  let extractedTitle = '';

  for (let i = 0; i < sourceLines.length; i += 1) {
    const line = sourceLines[i];
    const trimmed = line.trim();
    if (i < 4 && trimmed) {
      if (!time) {
        const tm = trimmed.match(INLINE_TIME_RE);
        if (tm?.[1]) time = cleanTokenText(tm[1]);
      }
      if (!location) {
        const pm = trimmed.match(INLINE_PLACE_RE);
        if (pm?.[1]) location = cleanTokenText(pm[1]);
      }
      const fp = trimmed.match(INLINE_FLOOR_PLACE_PEOPLE_RE);
      if (fp) {
        if (!location && fp[1]) location = cleanTokenText(fp[1]);
        if (fp[2]) {
          for (const name of parsePeopleList(fp[2])) parsedPeople.push({ name, role: '' });
        }
      }
      if (!extractedTitle) {
        const qm = trimmed.match(INLINE_TITLE_QUOTE_RE);
        if (qm?.[1]) extractedTitle = cleanTokenText(qm[1]);
      }
      // Drop pure decorative clapperboard header banners from clean body once metadata is extracted
      if (STAGE_CLAPPER_LINE_RE.test(trimmed)) continue;
      if (DECORATIVE_HEADER_LINE_RE.test(trimmed) && (time || location || extractedTitle || trimmed.includes('★'))) {
        // If there is substantive prose after `☆】` on the same line, keep the trailing prose
        const trailing = trimmed.replace(/^[\s【\[\(]*[☆★][^】\]]*[☆★]?[】\]]\s*(?:[➤►▸▶🎬📋\s]*【[^】]{1,12}】)?\s*/, '').trim();
        if (trailing && trailing !== trimmed && trailing.length >= 2) {
          bodyLines.push(trailing);
        }
        continue;
      }
    }
    bodyLines.push(line);
  }

  while (bodyLines.length && !bodyLines[0].trim()) bodyLines.shift();
  while (bodyLines.length && !bodyLines[bodyLines.length - 1].trim()) bodyLines.pop();

  const cleanBody = bodyLines.join('\n').trim() || readableFull || fallbackPlain || '（空内容）';
  const cleanTitle = cleanTokenText(
    formatSearchHitReadableText(row.title || extractedTitle || row.kindLabel || '剧情摘要', { singleLine: true })
  ) || row.kindLabel || '剧情摘要';
  const excerpt = formatSearchHitReadableText(cleanBody, { singleLine: true });

  return {
    cleanTitle,
    cleanBody,
    excerpt,
    time,
    location,
    headerPeople: Array.isArray(sceneMeta?.people) ? [...sceneMeta.people] : [],
    participants: dedupeParticipants(parsedPeople),
    hasRawMarkup: rawHasTags,
    rawContent: rawContent || fallbackPlain,
  };
}

function cardNameTerms(card, { allCards = [] } = {}) {
  const ownName = String(card?.name || '').trim();
  const aliases = Array.isArray(card?.aliases) ? card.aliases : [];
  // Guard against colliding aliases owned by another card of the same kind (homonym protection)
  const otherPrimaryNames = new Set(
    (allCards || [])
      .filter(c => c && c.id !== card?.id && c.kind === card?.kind)
      .map(c => normKey(c.name))
      .filter(Boolean)
  );
  const terms = [];
  if (ownName.length >= 2) terms.push(ownName);
  for (const a of aliases) {
    const clean = String(a || '').trim();
    if (clean.length < 2) continue;
    if (otherPrimaryNames.has(normKey(clean))) continue;
    terms.push(clean);
  }
  return [...new Set(terms)];
}

function textMentionsAny(haystack, terms) {
  if (!haystack || !terms.length) return false;
  const low = String(haystack).toLowerCase();
  return terms.some(term => low.includes(term.toLowerCase()));
}

function splitLocationSegments(locRaw) {
  return String(locRaw || '')
    .split(/[\/／→>·—–\-、,，|｜\s]+/)
    .map(s => cleanTokenText(s))
    .filter(Boolean);
}

/**
 * Strict segment-aware place name matching:
 * matches exact full location or exact path segment (e.g. `旧城 / 旧城钟楼` matches `旧城钟楼`),
 * without misattributing distinct homonym/compound places (e.g. `旧城钟楼车站` does NOT match `旧城钟楼`).
 */
function matchLocationExactOrSegment(locRaw, terms) {
  const full = normKey(cleanTokenText(locRaw));
  if (!full || !terms.length) return false;
  const segs = splitLocationSegments(locRaw).map(normKey).filter(Boolean);
  for (const term of terms) {
    const t = normKey(term);
    if (!t) continue;
    if (full === t) return true;
    if (segs.includes(t)) return true;
  }
  return false;
}

/**
 * Evaluates occurrences of place terms inside prose when no explicit scene location header exists
 * (or when explicit location points elsewhere). Separates actual scene setting vs planned/mentioned.
 */
function inspectBodyPlaceMentions(cleanBody, terms, { excludeTerms = [] } = {}) {
  const text = String(cleanBody || '');
  const low = text.toLowerCase();
  const excludedLow = (excludeTerms || [])
    .map(normKey)
    .filter(Boolean);
  let hasAny = false;
  let hasActualSetting = false;
  let hasPlanned = false;
  let hasMentioned = false;

  const insideExcludedCompound = (pos, termLen) => {
    for (const ex of excludedLow) {
      if (ex.length <= termLen) continue;
      const startMin = Math.max(0, pos - (ex.length - termLen));
      const endMax = Math.min(low.length, pos + ex.length);
      const windowStr = low.slice(startMin, endMax);
      let idx = windowStr.indexOf(ex);
      while (idx !== -1) {
        const absStart = startMin + idx;
        const absEnd = absStart + ex.length;
        if (absStart <= pos && absEnd >= pos + termLen) return true;
        idx = windowStr.indexOf(ex, idx + 1);
      }
    }
    return false;
  };

  for (const term of terms) {
    const t = normKey(term);
    if (!t) continue;
    let pos = low.indexOf(t);
    while (pos !== -1) {
      if (insideExcludedCompound(pos, t.length)) {
        pos = low.indexOf(t, pos + t.length);
        continue;
      }
      hasAny = true;
      const before = text.slice(Math.max(0, pos - 18), pos);
      const after = text.slice(pos + t.length, Math.min(text.length, pos + t.length + 12));
      const isPlanned = PLACE_PLAN_PREFIX_RE.test(before);
      const isMentionOrNeighbor = PLACE_MENTION_PREFIX_RE.test(before) || PLACE_NEIGHBOR_SUFFIX_RE.test(after);
      const isSetting = PLACE_SETTING_PREFIX_RE.test(before) && !isPlanned && !isMentionOrNeighbor;

      if (isPlanned) hasPlanned = true;
      else if (isMentionOrNeighbor) hasMentioned = true;
      else if (isSetting) hasActualSetting = true;
      else hasMentioned = true;

      pos = low.indexOf(t, pos + t.length);
    }
  }
  return { hasAny, hasActualSetting, hasPlanned, hasMentioned };
}

function allSummaryRowsFromSnapshot(summaries = {}) {
  return [
    ...(Array.isArray(summaries.story) ? summaries.story : []),
    ...(Array.isArray(summaries.stage) ? summaries.stage : []),
    ...(Array.isArray(summaries.epic) ? summaries.epic : []),
  ].filter(Boolean);
}

function summaryFloorsSet(row) {
  const set = new Set();
  if (Array.isArray(row?.sourceMessageIds)) {
    for (const f of row.sourceMessageIds) {
      if (Number.isInteger(Number(f)) && Number(f) >= 0) set.add(Number(f));
    }
  }
  const s = Number(row?.sourceStart);
  const e = Number(row?.sourceEnd);
  if (!set.size && Number.isInteger(s) && s >= 0 && Number.isInteger(e) && e >= s && (e - s) <= 200) {
    for (let f = s; f <= e; f += 1) set.add(f);
  }
  return set;
}

function summaryAnchorFloor(row) {
  const ids = Array.isArray(row?.sourceMessageIds)
    ? row.sourceMessageIds.map(Number).filter(n => Number.isInteger(n) && n >= 0)
    : [];
  if (ids.length) return ids[ids.length - 1];
  if (Number.isInteger(Number(row?.sourceEnd)) && Number(row.sourceEnd) >= 0) return Number(row.sourceEnd);
  if (Number.isInteger(Number(row?.sourceStart)) && Number(row.sourceStart) >= 0) return Number(row.sourceStart);
  return null;
}

function findBestSummaryForFloor(floor, storyRows) {
  if (!Number.isInteger(floor) || floor < 0) return null;
  let best = null;
  let bestSpan = Infinity;
  for (const row of storyRows) {
    if (row.valid === false) continue;
    const set = summaryFloorsSet(row);
    if (!set.has(floor)) continue;
    const span = set.size || 1;
    const levelWeight = Number(row.level ?? (row.kind === 'story' ? 0 : row.kind === 'stage' ? 1 : 2));
    const score = levelWeight * 10000 + span;
    if (score < bestSpan) {
      bestSpan = score;
      best = row;
    }
  }
  return best;
}

function splitMilestonesField(raw) {
  return String(raw || '')
    .split(/[；;]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * Shared grounded scene classifier for `place` cards.
 * Used by BOTH `buildCardStoryTeaser` (list count) and `buildCardDossier` (detail list)
 * so the list count and detail records ALWAYS stay 100% consistent and distinguish
 * actual occurrences (`happened`) from mere mentions / planned visits (`mentioned`).
 */
export function classifyPlaceScenes(card, rows = [], { allCards = [], overlayByHash = null } = {}) {
  const placeCards = (allCards || []).filter(c => c && c.kind === 'place');
  const directChildren = placeCards.filter(other => other.id !== card.id && resolvePlaceHierarchy(other, placeCards).ancestors.at(-1) === card.name);
  const descendants = placeCards.filter(other => other.id !== card.id && resolvePlaceHierarchy(other, placeCards).ancestors.includes(card.name));
  const selfTerms = cardNameTerms(card, { allCards: placeCards });
  const descendantIds = new Set(descendants.map(d => d.id));
  // Unrelated longer place names (e.g. `旧城钟楼车站` for `旧城钟楼`) that must NOT trigger false mentions
  const unrelatedCompoundTerms = placeCards
    .filter(other => other.id !== card.id && !descendantIds.has(other.id))
    .flatMap(other => cardNameTerms(other, { allCards: placeCards }))
    .filter(otherTerm => selfTerms.some(st => otherTerm.length > st.length && normKey(otherTerm).includes(normKey(st))));
  const descendantEntries = descendants.map(child => ({
    card: child,
    terms: cardNameTerms(child, { allCards: placeCards }),
  })).filter(d => d.terms.length > 0);
  const evFloorSet = new Set(
    [...(card.evidenceFloors || []), ...(card.floors || [])]
      .map(Number)
      .filter(n => Number.isInteger(n) && n >= 0)
  );

  const happened = [];
  const mentioned = [];
  const seenHash = new Set();

  for (const row of rows || []) {
    if (!row || row.valid === false || !row.hash || seenHash.has(row.hash)) continue;
    const ov = overlayByHash instanceof Map ? (overlayByHash.get(row.hash) || null) : null;
    const meta = parseSummaryReadableMeta(row, ov);
    const floors = summaryFloorsSet(row);
    const floorHit = [...floors].some(fl => evFloorSet.has(fl));
    const anchorFloor = summaryAnchorFloor(row);

    const hasExplicitLoc = Boolean(meta.location);
    if (hasExplicitLoc) {
      if (matchLocationExactOrSegment(meta.location, selfTerms)) {
        seenHash.add(row.hash);
        happened.push({ row, meta, floor: anchorFloor, matchKind: 'direct', roleTag: meta.location });
        continue;
      }
      const childHit = descendantEntries.find(d => matchLocationExactOrSegment(meta.location, d.terms));
      if (childHit) {
        seenHash.add(row.hash);
        happened.push({ row, meta, floor: anchorFloor, matchKind: 'subplace', roleTag: `子地点 · ${childHit.card.name}` });
        continue;
      }
      // Explicit location is a DIFFERENT place: never count as "happened here".
      // Check if this place (or a child) was mentioned or planned in the body/title.
      const bodyProbe = inspectBodyPlaceMentions(`${meta.cleanTitle} ${meta.cleanBody}`, selfTerms, { excludeTerms: unrelatedCompoundTerms });
      const childBodyHit = !bodyProbe.hasAny && descendantEntries.some(d => textMentionsAny(`${meta.cleanTitle} ${meta.cleanBody}`, d.terms));
      if (bodyProbe.hasAny || childBodyHit) {
        seenHash.add(row.hash);
        const tag = bodyProbe.hasPlanned ? '计划前往' : `仅被提及（身在${meta.location}）`;
        mentioned.push({ row, meta, floor: anchorFloor, matchKind: bodyProbe.hasPlanned ? 'planned' : 'mentioned', roleTag: tag });
      }
      continue;
    }

    // No explicit location metadata: inspect body carefully without conflating mentions/plans with actual occurrence.
    const selfProbe = inspectBodyPlaceMentions(`${meta.cleanTitle} ${meta.cleanBody}`, selfTerms, { excludeTerms: unrelatedCompoundTerms });
    if (selfProbe.hasActualSetting) {
      seenHash.add(row.hash);
      happened.push({ row, meta, floor: anchorFloor, matchKind: 'body_setting', roleTag: card.name });
      continue;
    }
    const childSetting = descendantEntries.find(d => inspectBodyPlaceMentions(`${meta.cleanTitle} ${meta.cleanBody}`, d.terms).hasActualSetting);
    if (childSetting) {
      seenHash.add(row.hash);
      happened.push({ row, meta, floor: anchorFloor, matchKind: 'subplace_body', roleTag: `子地点 · ${childSetting.card.name}` });
      continue;
    }
    if (selfProbe.hasPlanned) {
      seenHash.add(row.hash);
      mentioned.push({ row, meta, floor: anchorFloor, matchKind: 'planned', roleTag: '计划前往' });
      continue;
    }
    if (selfProbe.hasMentioned) {
      seenHash.add(row.hash);
      mentioned.push({ row, meta, floor: anchorFloor, matchKind: 'mentioned', roleTag: '仅被提及' });
      continue;
    }
    if (floorHit) {
      seenHash.add(row.hash);
      happened.push({ row, meta, floor: anchorFloor, matchKind: 'evidence_floor', roleTag: '依据楼层' });
    }
  }

  happened.sort((a, b) => (b.floor ?? -1) - (a.floor ?? -1));
  mentioned.sort((a, b) => (b.floor ?? -1) - (a.floor ?? -1));
  return {
    happened,
    mentioned,
    childCount: directChildren.length,
    descendantCount: descendants.length,
  };
}

/**
 * Evaluates one scope-valid epistemic fact against a specific person card's exact terms.
 * Supports BOTH production `knowers[]` (`{ person, scope, way, knownPart, hiddenPart, learnedFloor }`)
 * AND legacy `{ knownBy, partialKnowers, hiddenFrom }` shapes.
 *
 * Perspective safety:
 * - In `perspectiveMode === 'omniscient'` (player's Story Archive), unknown/hidden/misled/partial
 *   boundaries are clearly labeled so the player sees what the character does NOT know.
 * - In `perspectiveMode === 'character'`, guessed/misled/unaware/hidden parts are NEVER exposed as known.
 */
export function evaluateEpistemicForPerson(ep, personTerms = [], { perspectiveMode = 'omniscient' } = {}) {
  if (!ep || typeof ep !== 'object' || !personTerms.length) return null;
  const termSet = new Set(personTerms.map(normKey).filter(Boolean));
  if (!termSet.size) return null;
  const matchName = name => {
    const nk = normKey(name);
    return Boolean(nk && termSet.has(nk));
  };
  const isCharacterPov = perspectiveMode === 'character';
  const baseFact = String(ep.fact || ep.summary || '').trim();
  const baseFloor = Number.isInteger(Number(ep.factFloor))
    ? Number(ep.factFloor)
    : (Number.isInteger(Number(ep.learnedFloor))
      ? Number(ep.learnedFloor)
      : (Number.isInteger(Number(ep.floor)) ? Number(ep.floor) : null));

  // 1. Production schema: `ep.knowers` array
  const knowers = Array.isArray(ep.knowers) ? ep.knowers : [];
  const matchedKnower = knowers.find(k => k && matchName(k.person || k.character || k.name)) || null;
  if (matchedKnower) {
    const floor = Number.isInteger(Number(matchedKnower.learnedFloor))
      ? Number(matchedKnower.learnedFloor)
      : (Number.isInteger(Number(matchedKnower.floor)) ? Number(matchedKnower.floor) : baseFloor);
    const way = String(matchedKnower.way || '').toLowerCase();
    const scope = String(matchedKnower.scope || '').toLowerCase();
    const knownPart = String(matchedKnower.knownPart || '').trim();
    const hiddenPart = String(matchedKnower.hiddenPart || '').trim();

    if (way === 'misled' || scope === 'misled') {
      if (ep.effectivePublic) {
        return { status: '已知', tone: 'known', text: baseFact, hiddenPart: '', floor: ep.publicFloor ?? floor, summaryHash: ep.summaryHash || '' };
      }
      if (isCharacterPov) return null;
      return {
        status: '被误导',
        tone: 'warn',
        text: knownPart || '接触到的是误导信息',
        hiddenPart: hiddenPart || baseFact,
        floor,
        summaryHash: ep.summaryHash || '',
      };
    }
    if (way === 'guessed' || scope === 'unaware') {
      if (ep.effectivePublic) {
        return { status: '已知', tone: 'known', text: baseFact, hiddenPart: '', floor: ep.publicFloor ?? floor, summaryHash: ep.summaryHash || '' };
      }
      if (isCharacterPov) return null;
      const isGuess = way === 'guessed';
      return {
        status: isGuess ? '仅猜测' : '未知',
        tone: 'warn',
        text: knownPart || (isGuess ? `仅凭猜测（未证实）：${baseFact}` : baseFact),
        hiddenPart: isGuess ? (hiddenPart || baseFact) : '',
        floor,
        summaryHash: ep.summaryHash || '',
      };
    }
    if (scope === 'partial') {
      const text = knownPart || baseFact;
      if (!text) return null;
      return {
        status: '部分知情',
        tone: 'partial',
        text,
        hiddenPart: isCharacterPov ? '' : hiddenPart,
        floor,
        summaryHash: ep.summaryHash || '',
      };
    }
    const text = knownPart || baseFact;
    if (!text) return null;
    return {
      status: '已知',
      tone: 'known',
      text,
      hiddenPart: '',
      floor,
      summaryHash: ep.summaryHash || '',
    };
  }

  // 2. Legacy compatibility: `ep.partialKnowers` / `ep.knownBy`
  const partialHit = (Array.isArray(ep.partialKnowers) ? ep.partialKnowers : [])
    .find(pk => pk && matchName(pk.character || pk.person || pk.name));
  if (partialHit) {
    const text = String(partialHit.knownPart || baseFact).trim();
    if (!text) return null;
    const floor = Number.isInteger(Number(partialHit.learnedFloor)) ? Number(partialHit.learnedFloor) : baseFloor;
    return {
      status: '部分知情',
      tone: 'partial',
      text,
      hiddenPart: isCharacterPov ? '' : String(partialHit.hiddenPart || '').trim(),
      floor,
      summaryHash: ep.summaryHash || '',
    };
  }
  const knownByHit = (Array.isArray(ep.knownBy) ? ep.knownBy : []).some(matchName);
  if (knownByHit && baseFact) {
    return { status: '已知', tone: 'known', text: baseFact, hiddenPart: '', floor: baseFloor, summaryHash: ep.summaryHash || '' };
  }

  // 3. Explicit hiddenFrom
  const hiddenHit = (Array.isArray(ep.hiddenFrom) ? ep.hiddenFrom : []).some(matchName);
  if (hiddenHit) {
    if (ep.effectivePublic && baseFact) {
      return { status: '已知', tone: 'known', text: baseFact, hiddenPart: '', floor: ep.publicFloor ?? baseFloor, summaryHash: ep.summaryHash || '' };
    }
    if (isCharacterPov || !baseFact) return null;
    return { status: '被隐瞒', tone: 'warn', text: baseFact, hiddenPart: '', floor: baseFloor, summaryHash: ep.summaryHash || '' };
  }

  return null;
}

/**
 * Lightweight O(small) card footer teaser for the Archive list view.
 * Strictly grounded in existing card & summary data (never fabricates).
 */
export function buildCardStoryTeaser(card, { allCards = [], summaries = {}, epistemicByPerson = null } = {}) {
  if (!card) return { summary: '', action: '查看详情' };
  const evFloors = Array.isArray(card.evidenceFloors) && card.evidenceFloors.length
    ? card.evidenceFloors
    : (Array.isArray(card.floors) ? card.floors : []);
  const latestFloor = evFloors.length ? Math.max(...evFloors.map(Number).filter(Number.isFinite)) : null;
  const earliestFloor = evFloors.length ? Math.min(...evFloors.map(Number).filter(Number.isFinite)) : null;
  const milestones = Array.isArray(card.milestones) ? card.milestones : [];

  if (card.kind === 'person') {
    const bits = [];
    const epList = epistemicByPerson?.[normKey(card.name)] || [];
    if (evFloors.length) bits.push(`关联 ${evFloors.length} 处剧情`);
    if (milestones.length) bits.push(`历程 ${milestones.length} 条`);
    if (epList.length) bits.push(`认知线索 ${epList.length} 条`);
    if (!bits.length && latestFloor !== null) bits.push(`最近 #${latestFloor}`);
    return { summary: bits.slice(0, 2).join(' · '), action: '履历与速改' };
  }
  if (card.kind === 'relationship') {
    const fieldSteps = splitMilestonesField(card.fields?.经历);
    const total = Math.max(fieldSteps.length, milestones.length);
    const bits = [];
    if (total > 0) bits.push(`记录 ${total} 个变化节点`);
    if (latestFloor !== null) bits.push(`最近 #${latestFloor}`);
    return { summary: bits.join(' · '), action: '查看演变' };
  }
  if (card.kind === 'item') {
    const transferSteps = milestones.filter(m => /持有|归属|流转|位置|下落/.test(String(m.field || m.text || '')));
    const bits = [];
    if (transferSteps.length > 0) bits.push(`流转记录 ${transferSteps.length + 1} 处`);
    else if (evFloors.length) bits.push(`出场 ${evFloors.length} 处`);
    if (earliestFloor !== null) bits.push(`最早 #${earliestFloor}`);
    return { summary: bits.join(' · '), action: '来历与流转' };
  }
  if (card.kind === 'place') {
    const storyRows = (summaries.story || []).filter(r => r.valid !== false);
    const preferRows = storyRows.length ? storyRows : allSummaryRowsFromSnapshot(summaries).filter(r => r.valid !== false);
    const classified = classifyPlaceScenes(card, preferRows, { allCards });
    const bits = [];
    if (classified.happened.length > 0) bits.push(`发生 ${classified.happened.length} 幕`);
    else if (classified.mentioned.length > 0) bits.push(`提及 ${classified.mentioned.length} 幕`);
    else if (evFloors.length) bits.push(`关联 ${evFloors.length} 楼`);
    if (classified.childCount > 0) bits.push(`${classified.childCount} 处子地点`);
    return { summary: bits.join(' · '), action: '地点纪事' };
  }
  if (card.kind === 'thread') {
    const bits = [];
    if (earliestFloor !== null && latestFloor !== null && latestFloor !== earliestFloor) {
      bits.push(`始于 #${earliestFloor} · 进展至 #${latestFloor}`);
    } else if (earliestFloor !== null) {
      bits.push(`记录于 #${earliestFloor}`);
    }
    if (milestones.length) bits.push(`${milestones.length} 条进展`);
    return { summary: bits.join(' · '), action: '伏笔脉络' };
  }
  return {
    summary: evFloors.length ? `依据 ${evFloors.length} 处楼层` : '',
    action: '查看详情',
  };
}

/**
 * Builds a complete, grounded story dossier for a single Archive card.
 * Used both on-demand in host-story.js (with full overlay & stateLedger access)
 * and as a pure fallback in ui/story.js from snapshot data.
 */
export function buildCardDossier(card, {
  summaries = {},
  allCards = [],
  cardHistory = [],
  overlayEntries = [],
  epistemicFacts = [],
  stateLedger = null,
  userName = '',
  perspectiveMode = 'omniscient',
  placePreviewLimit = PLACE_DOSSIER_PREVIEW_LIMIT,
} = {}) {
  if (!card) return null;
  const allRows = allSummaryRowsFromSnapshot(summaries).filter(r => r.valid !== false);
  const storyRows = (summaries.story || []).filter(r => r.valid !== false);
  const preferRows = storyRows.length ? storyRows : allRows;
  const overlayByHash = new Map();
  for (const ent of overlayEntries || []) {
    if (ent?.summaryHash) overlayByHash.set(ent.summaryHash, ent);
    if (ent?.hash) overlayByHash.set(ent.hash, ent);
  }

  const terms = cardNameTerms(card, { allCards });
  const evFloorSet = new Set(
    [...(card.evidenceFloors || []), ...(card.floors || [])]
      .map(Number)
      .filter(n => Number.isInteger(n) && n >= 0)
  );
  const userTerms = userName && String(userName).trim().length >= 1
    ? [String(userName).trim().toLowerCase(), '你', '我', '玩家', 'user', '主角']
    : ['你', '我', '玩家', '主角'];

  const makeSceneRef = (row, roleTag = '', reason = '', preMeta = null) => {
    const meta = preMeta || parseSummaryReadableMeta(row, overlayByHash.get(row.hash) || null);
    const floors = Array.isArray(row.sourceMessageIds)
      ? row.sourceMessageIds.map(Number).filter(n => Number.isInteger(n) && n >= 0)
      : [];
    return {
      summaryKey: String(row.key || row.id || row.hash || ''),
      summaryHash: row.hash,
      sourceRevision: String(row.sourceRevision || ''),
      swipeVariant: String(row.swipeVariant || ''),
      sourceFloors: floors,
      carriedOver: Boolean(row.carriedOver),
      externalImport: Boolean(row.externalImport),
      floor: summaryAnchorFloor(row),
      range: row.range || '',
      time: meta.time || '',
      location: meta.location || '',
      title: meta.cleanTitle,
      excerpt: meta.excerpt.slice(0, 160),
      body: meta.cleanBody.slice(0, 600),
      kindLabel: row.kindLabel || '',
      roleTag,
      reason,
    };
  };

  // Helper: collect summaries linked to this card by evidence floors or explicit name/alias match
  const collectLinkedScenes = (extraTerms = []) => {
    const matchTerms = [...new Set([...terms, ...extraTerms].filter(Boolean))];
    const matched = [];
    const seenHash = new Set();
    for (const row of preferRows) {
      if (!row?.hash || seenHash.has(row.hash)) continue;
      const ov = overlayByHash.get(row.hash) || null;
      const meta = parseSummaryReadableMeta(row, ov);
      const floors = summaryFloorsSet(row);
      const floorHit = [...floors].some(fl => evFloorSet.has(fl));
      const participantHit = meta.participants.find(p => matchTerms.some(t => normKey(p.name) === normKey(t)));
      const headerHit = (meta.headerPeople || []).some(name => matchTerms.some(t => normKey(name) === normKey(t)));
      const textHit = textMentionsAny(`${meta.cleanTitle} ${meta.location} ${meta.cleanBody}`, matchTerms);
      if (!floorHit && !participantHit && !headerHit && !textHit) continue;
      seenHash.add(row.hash);
      matched.push({
        row,
        meta,
        ov,
        floorHit,
        headerHit,
        participantRole: participantHit?.role || '',
        floor: summaryAnchorFloor(row),
      });
    }
    matched.sort((a, b) => (b.floor ?? -1) - (a.floor ?? -1));
    return matched;
  };

  const personCardsAll = (allCards || []).filter(c => c && c.kind === 'person');
  const personIndex = card.kind === 'person'
    ? Math.max(0, personCardsAll.findIndex(c => c.id === card.id))
    : -1;

  const dossier = {
    kind: card.kind,
    personOrder: personIndex >= 0 ? personIndex + 1 : 1,
    hasRoleDistinction: false,
    roleDistinctionNote: '',
    sharedScenes: [],
    soloScenes: [],
    mentionedScenes: [],
    relatedScenes: [],
    allPersonScenes: [],
    earliestScene: null,
    latestScene: null,
    epistemic: [],
    evolution: [],
    transfers: [],
    placeEvents: [],
    placeEventsTotal: 0,
    placeEventsTruncated: false,
    placeOverflowEvents: [],
    placeMentionedEvents: [],
    placeMentionedTotal: 0,
    progress: [],
    participantCards: [],
    linkedCards: [],
  };

  const PROMISE_EVIDENCE_RE = /(?:约定|约好|说好|承诺|誓约|答应|立约|契约|保证|拉钩)/;
  const extractCardSummaryText = targetCard => {
    const f = targetCard?.fields || {};
    return String(
      f.内容 || f.描述 || f.经历 || f.当前关系 || f.基础关系 || f.说明 || f.现状 || f.处境 || ''
    ).trim();
  };
  const isPromiseThread = targetCard => {
    if (!targetCard || targetCard.kind !== 'thread') return false;
    const f = targetCard.fields || {};
    const blob = [targetCard.name, f.内容, f.起因, f.状态, f.期限].filter(Boolean).join(' ');
    return PROMISE_EVIDENCE_RE.test(blob);
  };

  // Detect ambiguous person names / aliases across person cards so reverse links never auto-bind homonyms.
  const personNameCounts = new Map();
  for (const pc of personCardsAll) {
    const seenForCard = new Set();
    for (const raw of [pc.name, ...(Array.isArray(pc.aliases) ? pc.aliases : [])]) {
      const nk = normKey(raw);
      if (!nk || seenForCard.has(nk)) continue;
      seenForCard.add(nk);
      personNameCounts.set(nk, (personNameCounts.get(nk) || 0) + 1);
    }
  }
  const unambiguousSelfTerms = terms.filter(t => (personNameCounts.get(normKey(t)) || 0) <= 1);
  const linkedCardIdsSeen = new Set();
  const pushLinkedCard = (entry, targetCard = null) => {
    if (entry.cardId && linkedCardIdsSeen.has(entry.cardId)) return;
    if (entry.cardId) linkedCardIdsSeen.add(entry.cardId);
    const promiseFlag = targetCard ? isPromiseThread(targetCard) : false;
    const statusText = targetCard ? String(targetCard.fields?.状态 || '').trim() : '';
    dossier.linkedCards.push({
      rel: String(entry.rel || '关联'),
      target: String(entry.target || targetCard?.name || ''),
      cardId: entry.cardId || targetCard?.id || '',
      kind: entry.kind || targetCard?.kind || '',
      kindLabel: entry.kindLabel || targetCard?.kindLabel || '',
      status: statusText,
      isPromise: promiseFlag,
      summaryText: targetCard ? extractCardSummaryText(targetCard) : '',
      fields: targetCard?.fields ? { ...targetCard.fields } : {},
    });
  };

  // Cross-card relations matched to live cards for direct navigation
  for (const rel of card.relations || []) {
    const targetName = String(rel?.target || '').trim();
    if (!targetName) continue;
    const matches = allCards.filter(c => c.id !== card.id && (
      normKey(c.name) === normKey(targetName)
      || (c.aliases || []).some(a => normKey(a) === normKey(targetName))
    ));
    // Ambiguity guard: only auto-bind when match is unambiguous (1 hit, or exact primary name hit)
    const exactPrimary = matches.filter(c => normKey(c.name) === normKey(targetName));
    const hit = exactPrimary.length === 1 ? exactPrimary[0] : (matches.length === 1 ? matches[0] : null);
    pushLinkedCard({
      rel: String(rel?.rel || '关联'),
      target: targetName,
      cardId: hit?.id || '',
      kind: hit?.kind || '',
      kindLabel: hit?.kindLabel || '',
    }, hit);
  }

  // Reliable reverse cross-card links for person cards (strictly unambiguous structured fields only).
  if (card.kind === 'person' && unambiguousSelfTerms.length > 0) {
    const selfNormSet = new Set(unambiguousSelfTerms.map(normKey).filter(Boolean));
    const matchesSelfList = rawStr => {
      const tokens = String(rawStr || '')
        .split(/[、,，\/／&＆×↔—–\-\s与和跟;；|｜]+/)
        .map(s => normKey(cleanTokenText(s)))
        .filter(Boolean);
      return tokens.some(tok => selfNormSet.has(tok));
    };
    for (const other of allCards || []) {
      if (!other || other.id === card.id || linkedCardIdsSeen.has(other.id)) continue;
      const f = other.fields || {};
      if (other.kind === 'relationship' && matchesSelfList(f.双方)) {
        pushLinkedCard({ rel: String(f.当前关系 || '关系').trim() || '关系', target: other.name }, other);
      } else if (other.kind === 'thread' && matchesSelfList(f.参与者)) {
        const relLabel = isPromiseThread(other) ? '约定' : '线索';
        pushLinkedCard({ rel: relLabel, target: other.name }, other);
      } else if (other.kind === 'item' && matchesSelfList(f.持有者)) {
        pushLinkedCard({ rel: '持有', target: other.name }, other);
      } else if (Array.isArray(other.relations) && other.relations.some(r => selfNormSet.has(normKey(r?.target)))) {
        const hitRel = other.relations.find(r => selfNormSet.has(normKey(r?.target)));
        pushLinkedCard({ rel: String(hitRel?.rel || '关联').trim() || '关联', target: other.name }, other);
      }
    }
  }

  if (card.kind === 'person') {
    const linked = collectLinkedScenes();
    const hasStructuredRoles = linked.some(item =>
      item.participantRole === 'present'
      || item.participantRole === 'mentioned'
      || item.participantRole === 'remote'
      || item.participantRole === 'flashback'
      || item.participantRole === 'planned'
      || item.participantRole === 'departed'
    );
    if (hasStructuredRoles) {
      dossier.hasRoleDistinction = true;
      for (const item of linked) {
        const role = item.participantRole;
        if (role === 'mentioned' || role === 'remote' || role === 'flashback' || role === 'planned') {
          const label = role === 'remote' ? '远程联系' : role === 'flashback' ? '回忆提及' : role === 'planned' ? '计划提及' : '仅被提及';
          dossier.mentionedScenes.push(makeSceneRef(item.row, label, '', item.meta));
        } else if (role === 'present' || role === 'departed') {
          // Strict co-presence: require explicit structured `role === 'present'` for user (never infer from body text mention!)
          const userStructuredPresent = item.meta.participants.some(p =>
            (p.role === 'present' || p.role === 'departed') && userTerms.some(u => normKey(p.name) === u)
          );
          if (userStructuredPresent) {
            dossier.sharedScenes.push(makeSceneRef(item.row, '共同在场', '', item.meta));
          } else {
            dossier.soloScenes.push(makeSceneRef(item.row, role === 'departed' ? '在场后离开' : '独自在场', '', item.meta));
          }
        } else {
          dossier.mentionedScenes.push(makeSceneRef(item.row, '仅被提及', '', item.meta));
        }
      }
    } else {
      // Honest degradation: no structured participant-role distinction -> never fabricate shared vs mentioned
      dossier.roleDistinctionNote = linked.length
        ? '当前摘要尚未细分在场与提及角色，以下按关联记录展示（不强行归类为共同经历）。'
        : '';
      dossier.relatedScenes = linked.map(item => makeSceneRef(
        item.row,
        item.headerHit ? '摘要名单' : (item.floorHit ? '依据楼层' : '文本提及'),
        '',
        item.meta
      ));
    }

    const combinedScenes = hasStructuredRoles
      ? [...dossier.sharedScenes, ...dossier.soloScenes, ...dossier.mentionedScenes]
      : [...dossier.relatedScenes];
    combinedScenes.sort((a, b) => (b.floor ?? -1) - (a.floor ?? -1));
    dossier.allPersonScenes = combinedScenes;
    if (combinedScenes.length) {
      dossier.latestScene = combinedScenes[0];
      dossier.earliestScene = combinedScenes[combinedScenes.length - 1];
    }

    // Grounded epistemic items from scope-valid epistemicFacts + card's 认知 field
    const seenEp = new Set();
    for (const ep of epistemicFacts || []) {
      const evaluated = evaluateEpistemicForPerson(ep, terms, { perspectiveMode });
      if (!evaluated) continue;
      const dedupeKey = `${evaluated.status}:${evaluated.text}:${evaluated.hiddenPart || ''}`;
      if (seenEp.has(dedupeKey)) continue;
      seenEp.add(dedupeKey);
      const sum = evaluated.summaryHash
        ? (allRows.find(r => r.hash === evaluated.summaryHash) || (evaluated.floor !== null ? findBestSummaryForFloor(evaluated.floor, allRows) : null))
        : (evaluated.floor !== null ? findBestSummaryForFloor(evaluated.floor, allRows) : null);
      dossier.epistemic.push({
        status: evaluated.status,
        tone: evaluated.tone,
        text: evaluated.text,
        hiddenPart: evaluated.hiddenPart || '',
        floor: evaluated.floor,
        summaryHash: sum?.hash || '',
      });
    }
    const cardCog = String(card.fields?.认知 || '').trim();
    if (cardCog && !seenEp.has(`档案认知:${cardCog}`)) {
      const fEv = card.fieldEvidence?.认知;
      const floor = Number.isInteger(Number(fEv?.floor)) ? Number(fEv.floor) : null;
      const sum = floor !== null ? findBestSummaryForFloor(floor, allRows) : null;
      dossier.epistemic.push({ status: '档案认知', tone: 'card', text: cardCog, hiddenPart: '', floor, summaryHash: sum?.hash || '' });
    }
  } else if (card.kind === 'relationship') {
    const steps = [];
    const seenText = new Set();
    const pushStep = ({ floor = null, stage = '', text = '', excerpt = '' }) => {
      const clean = String(text || '').trim();
      if (!clean) return;
      const key = `${floor ?? 'x'}:${clean}`;
      if (seenText.has(key)) return;
      seenText.add(key);
      const sum = floor !== null ? findBestSummaryForFloor(floor, allRows) : null;
      steps.push({ floor, stage, text: clean, excerpt: String(excerpt || '').trim(), summaryHash: sum?.hash || '' });
    };
    for (const ms of card.milestones || []) {
      const floor = Number.isInteger(Number(ms.floor)) ? Number(ms.floor)
        : (Number.isInteger(Number(ms.sourceFloor)) ? Number(ms.sourceFloor) : null);
      pushStep({ floor, stage: ms.field || '历程', text: ms.text, excerpt: ms.excerpt });
    }
    for (const seg of splitMilestonesField(card.fields?.经历)) {
      if (![...seenText].some(k => k.includes(seg))) {
        pushStep({ floor: null, stage: '关系经历', text: seg });
      }
    }
    for (const entry of cardHistory || []) {
      for (const ch of entry.changes || []) {
        if (/当前关系|态度|经历/.test(String(ch.field || ch.summary || ''))) {
          pushStep({ floor: Number.isInteger(Number(ch.floor)) ? Number(ch.floor) : null, stage: entry.label || '变更', text: ch.summary || `${ch.field} 更新` });
        }
      }
    }
    steps.sort((a, b) => {
      if (a.floor !== null && b.floor !== null) return a.floor - b.floor;
      if (a.floor !== null) return -1;
      if (b.floor !== null) return 1;
      return 0;
    });
    dossier.evolution = steps;
    dossier.relatedScenes = collectLinkedScenes(
      String(card.fields?.双方 || '').split(/[与和跟&×↔—\-\/、\s]+/).filter(s => s.length >= 2)
    ).slice(0, 8).map(item => makeSceneRef(item.row, '相关场次', '', item.meta));
  } else if (card.kind === 'item') {
    const nodes = [];
    const seenNode = new Set();
    const pushNode = ({ floor = null, label = '', holder = '', note = '', current = false }) => {
      const cleanHolder = String(holder || '').trim();
      const cleanNote = String(note || '').trim();
      if (!cleanHolder && !cleanNote) return;
      const key = `${floor ?? 'x'}:${cleanHolder}:${cleanNote}`;
      if (seenNode.has(key)) return;
      seenNode.add(key);
      const sum = floor !== null ? findBestSummaryForFloor(floor, allRows) : null;
      nodes.push({ floor, label, holder: cleanHolder, note: cleanNote, current, summaryHash: sum?.hash || '' });
    };
    // 1. State-ledger observations if available (`buildTemporalStateLedger` returns `{ chains: Map }`)
    if (stateLedger?.chains) {
      const chainValues = stateLedger.chains instanceof Map
        ? [...stateLedger.chains.values()]
        : Object.values(stateLedger.chains || {});
      const ledgerMatches = chainValues.filter(ch =>
        terms.some(t => normKey(ch?.entityName) === normKey(t) || normKey(ch?.entityName).includes(normKey(t)))
      );
      for (const ch of ledgerMatches) {
        const attrLabel = ch.attribute === 'owner' || ch.attribute === 'possession'
          ? '归属变动'
          : (ch.attribute === 'location' ? '位置变动' : '状态记录');
        for (const n of ch.nodes || []) {
          const val = String(n?.value || n?.summary || '').trim();
          if (!val) continue;
          pushNode({
            floor: Number.isInteger(Number(n?.sourceFloor)) ? Number(n.sourceFloor) : null,
            label: attrLabel,
            holder: val,
            note: String(n?.excerpt || n?.snippet || '').slice(0, 80),
          });
        }
      }
    }
    // 2. Archived milestones on item card
    for (const ms of card.milestones || []) {
      const floor = Number.isInteger(Number(ms.floor)) ? Number(ms.floor)
        : (Number.isInteger(Number(ms.sourceFloor)) ? Number(ms.sourceFloor) : null);
      pushNode({
        floor,
        label: ms.field || '历程',
        holder: ms.text,
        note: ms.excerpt || '',
      });
    }
    // 3. History changes touching 持有者/位置
    for (const entry of cardHistory || []) {
      for (const ch of entry.changes || []) {
        if (/持有者|归属|位置|去向/.test(String(ch.field || ch.summary || ''))) {
          pushNode({
            floor: Number.isInteger(Number(ch.floor)) ? Number(ch.floor) : null,
            label: entry.label || '变更',
            holder: ch.summary || `${ch.field} 更新`,
          });
        }
      }
    }
    // 4. Current holder as latest anchor if present and not already last
    const currentHolder = String(card.fields?.持有者 || '').trim();
    if (currentHolder) {
      const holderFloor = Number.isInteger(Number(card.fieldEvidence?.持有者?.floor))
        ? Number(card.fieldEvidence.持有者.floor)
        : (evFloorSet.size ? Math.max(...evFloorSet) : null);
      const alreadyLast = nodes.length && normKey(nodes[nodes.length - 1].holder) === normKey(currentHolder);
      if (alreadyLast) {
        nodes[nodes.length - 1].current = true;
      } else {
        pushNode({
          floor: holderFloor,
          label: '当前归属',
          holder: currentHolder,
          note: String(card.fieldEvidence?.持有者?.quote || '').slice(0, 80),
          current: true,
        });
      }
    }
    nodes.sort((a, b) => {
      if (a.current && !b.current) return 1;
      if (!a.current && b.current) return -1;
      if (a.floor !== null && b.floor !== null) return a.floor - b.floor;
      return 0;
    });
    dossier.transfers = nodes;
    dossier.relatedScenes = collectLinkedScenes().slice(0, 8).map(item => makeSceneRef(item.row, '相关场次', '', item.meta));
  } else if (card.kind === 'place') {
    const classified = classifyPlaceScenes(card, preferRows, { allCards, overlayByHash });
    const cap = Math.max(1, Number(placePreviewLimit) || PLACE_DOSSIER_PREVIEW_LIMIT);
    const allHappenedRefs = classified.happened.map(item => makeSceneRef(item.row, item.roleTag, item.matchKind, item.meta));
    dossier.placeEventsTotal = allHappenedRefs.length;
    dossier.placeEvents = allHappenedRefs.slice(0, cap);
    dossier.placeEventsTruncated = allHappenedRefs.length > cap;
    dossier.placeOverflowEvents = allHappenedRefs.slice(cap, cap + 48);
    const allMentionedRefs = classified.mentioned.map(item => makeSceneRef(item.row, item.roleTag, item.matchKind, item.meta));
    dossier.placeMentionedTotal = allMentionedRefs.length;
    dossier.placeMentionedEvents = allMentionedRefs.slice(0, 8);
  } else if (card.kind === 'thread') {
    const steps = [];
    for (const ms of card.milestones || []) {
      const floor = Number.isInteger(Number(ms.floor)) ? Number(ms.floor)
        : (Number.isInteger(Number(ms.sourceFloor)) ? Number(ms.sourceFloor) : null);
      const sum = floor !== null ? findBestSummaryForFloor(floor, allRows) : null;
      steps.push({ floor, tag: ms.field || '进展', text: String(ms.text || '').trim(), excerpt: String(ms.excerpt || '').trim(), summaryHash: sum?.hash || '' });
    }
    const linked = collectLinkedScenes();
    if (!steps.length && linked.length) {
      const chrono = [...linked].reverse();
      chrono.forEach((item, idx) => {
        steps.push({
          floor: item.floor,
          tag: idx === 0 ? '初现' : (idx === chrono.length - 1 ? '最近进展' : '推进'),
          text: `${item.meta.cleanTitle}：${item.meta.excerpt.slice(0, 72)}`,
          excerpt: '',
          summaryHash: item.row.hash,
        });
      });
    }
    steps.sort((a, b) => (a.floor ?? 999999) - (b.floor ?? 999999));
    dossier.progress = steps;
    dossier.relatedScenes = linked.slice(0, 8).map(item => makeSceneRef(item.row, '线索关联', '', item.meta));

    const partNames = parsePeopleList(card.fields?.参与者 || '');
    for (const name of partNames) {
      const hit = allCards.find(c => c.kind === 'person' && (
        normKey(c.name) === normKey(name)
        || (c.aliases || []).some(a => normKey(a) === normKey(name))
      ));
      dossier.participantCards.push({ name, cardId: hit?.id || '' });
    }
  } else {
    dossier.relatedScenes = collectLinkedScenes().slice(0, 6).map(item => makeSceneRef(item.row, '相关记录', '', item.meta));
  }

  return dossier;
}

/**
 * Formats a human-readable explanation tag for a Memory recall / search hit,
 * replacing raw score numbers on the primary card list while keeping full scores
 * inside the collapsible diagnostics section.
 */
export function buildHumanHitReason(hit = {}) {
  if (!hit) return '';
  if (hit.localDirectSearch) {
    if (hit.matchedKeywords?.length) return `本地直搜 · 命中「${hit.matchedKeywords.slice(0, 3).join('、')}」`;
    return '本地档案直搜（0 费用）';
  }
  if (hit.isSceneReadback) return '同幕原话回读';
  if (hit.isDerivedStateChain) return '状态演进追踪';
  if (hit.isFactMilestone) return '归档历程线索';
  if (hit.graphPathText) {
    const first = String(hit.graphPathText).split(/\s*(?:→|->)\s*/)[0]?.trim();
    if (first) return `关联线索 · ${first}`;
    return '人物/物件图谱联想';
  }
  if (hit.hierarchyPathText) {
    const clean = String(hit.hierarchyPathText).replace(/^[^「]+/, '').slice(0, 24).trim();
    return clean ? `章节定位 · ${clean}` : '章节目录定位';
  }
  if (hit.matchedKeywords?.length) return `提及 · ${hit.matchedKeywords.slice(0, 3).join('、')}`;
  if (hit.decisionReason) return String(hit.decisionReason).split(/[;；]/)[0].trim().slice(0, 28);
  return '相关前情回忆';
}

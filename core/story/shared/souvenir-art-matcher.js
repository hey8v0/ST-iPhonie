/**
 * Pure-local, deterministic, zero-API souvenir illustration auto-matching engine.
 *
 * Strict Guarantees:
 * - ZERO LLM calls, ZERO token overhead, ZERO network requests, ZERO Math.random / timestamps / list indices.
 * - ZERO regex lookbehinds (safe on iOS Safari < 16.4 and all WebViews).
 * - Consumes ONLY the single scene or single card passed in — never inspects future floors, hidden truths,
 *   card current-state fields, or other saves (100% spoiler-proof).
 * - Strips markup/templates first, uses longest-phrase & compound-word exclusions, and filters out
 *   negations, similes/metaphors, hypotheticals/future plans, and romantic/dramatic over-inference.
 */

import { formatSearchHitReadableText } from './archive-view.js';
import {
  NEUTRAL_SOUVENIR_IDS,
  SOUVENIR_CATALOG,
  SOUVENIR_CATALOG_VERSION,
  getSouvenirItem,
  isValidSouvenirId,
} from './souvenir-art-catalog.js';

const CLAUSE_BREAK_RE = /[，,。！？!?；;\n\r（）()【】\[\]「」『』《》]/;

// Direct object negation immediately preceding a concrete object within the same clause.
// Examples excluded: "没带伞", "忘了带雨伞", "没有雨伞", "未携带长剑", "不见钥匙", "没收到信".
const NEGATION_PREFIX_RE = /(?:没有|未曾|并未|忘了|忘记|忘带|漏带|落下|落下了|没带|不带|没拿|没见|不见|没买|没收|没收到|没寄|没写|不拿|无)(?:带|拿|携|携带|备|撑|打|举|握|持|穿|戴|收|收到|寄|送|写|用|开|看|背)?(?:一把|一封|一张|一盘|一件|一根|一只|一支|那把|那封|这把|这封|自己的|我的|他的|她的|你的)?$/;
const NEGATION_SUFFIX_RE = /^(?:没带|忘带|忘了|落[在丢]|不在|不见了?|丢了|坏了|中断|断了)/;

// Simile / metaphor guard within the same clause.
// Examples excluded: "像一把剑的月光", "宛如利剑", "仿佛小船", "如同星群".
const METAPHOR_PREFIX_RE = /(?:好像|就像|犹如|宛如|仿佛|好似|好比|如同|似|如|像)(?:一把|一道|一叶|一轮|一颗|一张|一只|一柄|一根|一座|一片|一束)?(?:[^，,。！？!?；;\n]{0,5})$/;
const METAPHOR_SUFFIX_RE = /^(?:一样|一般|似的|般的|般地|般|似的)/;

// Speculative / hypothetical / future-plan guard for scene events.
const SPECULATION_PREFIX_RE = /(?:如果|假如|要是|万一|或许|也许|可能|大概|好像会|打算|准备|计划|想要|约好|约定|改日再|明天去|明早去|下次再|以后再)(?:[^，,。！？!?；;\n]{0,14})$/;

// Pre-compiled sorted concrete items (non-neutral) with phrases sorted longest-first.
const CONCRETE_ITEMS = SOUVENIR_CATALOG
  .filter(item => !item.isNeutral && Array.isArray(item.phrases) && item.phrases.length > 0)
  .map(item => ({
    ...item,
    sortedPhrases: [...item.phrases]
      .map(p => String(p || '').trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length),
    lowExcludes: (item.excludeCompounds || []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean),
  }));

/**
 * Deterministic 32-bit FNV-1a hash (never uses Math.random, timestamps, or array indices).
 */
export function stableHash32(input) {
  const str = String(input || '');
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pickDeterministicNeutral(stableKey) {
  const pool = NEUTRAL_SOUVENIR_IDS;
  if (!pool.length) return 'sparkle_star';
  const h = stableHash32(`v${SOUVENIR_CATALOG_VERSION}:neutral:${stableKey || 'default'}`);
  return pool[h % pool.length];
}

function isAsciiWord(str) {
  return /^[a-z0-9 _-]+$/i.test(str);
}

function isAsciiWordChar(ch) {
  return Boolean(ch && /[a-z0-9_]/i.test(ch));
}

function extractClauseBefore(text, pos, maxLen = 18) {
  const start = Math.max(0, pos - maxLen);
  const slice = text.slice(start, pos);
  let cut = 0;
  for (let i = slice.length - 1; i >= 0; i -= 1) {
    if (CLAUSE_BREAK_RE.test(slice[i])) {
      cut = i + 1;
      break;
    }
  }
  return slice.slice(cut).trim();
}

function extractClauseAfter(text, endPos, maxLen = 12) {
  const slice = text.slice(endPos, Math.min(text.length, endPos + maxLen));
  for (let i = 0; i < slice.length; i += 1) {
    if (CLAUSE_BREAK_RE.test(slice[i])) return slice.slice(0, i).trim();
  }
  return slice.trim();
}

function isInsideExcludedCompound(lowText, pos, len, lowExcludes) {
  if (!lowExcludes.length) return false;
  for (const ex of lowExcludes) {
    if (!ex) continue;
    const startMin = Math.max(0, pos - Math.max(0, ex.length - len));
    const endMax = Math.min(lowText.length, pos + Math.max(len, ex.length));
    const win = lowText.slice(startMin, endMax);
    let idx = win.indexOf(ex);
    while (idx !== -1) {
      const absStart = startMin + idx;
      const absEnd = absStart + ex.length;
      if (absStart <= pos && absEnd >= pos + len) return true;
      idx = win.indexOf(ex, idx + 1);
    }
  }
  return false;
}

function isContextExcluded(text, pos, len, { checkSpeculation = true } = {}) {
  const before = extractClauseBefore(text, pos, 18);
  const after = extractClauseAfter(text, pos + len, 12);
  if (before && NEGATION_PREFIX_RE.test(before)) return 'negated';
  if (after && NEGATION_SUFFIX_RE.test(after)) return 'negated';
  if (before && METAPHOR_PREFIX_RE.test(before)) return 'metaphor';
  if (after && METAPHOR_SUFFIX_RE.test(after)) return 'metaphor';
  if (checkSpeculation && before && SPECULATION_PREFIX_RE.test(before)) return 'speculation';
  return '';
}

function scanFieldForMotifs(rawText, fieldName, baseWeight, lenBonus, { checkSpeculation = true } = {}) {
  const clean = formatSearchHitReadableText(rawText || '', { singleLine: true });
  if (!clean) return [];
  const low = clean.toLowerCase();
  const hits = [];

  for (const item of CONCRETE_ITEMS) {
    let bestHit = null;
    for (const phrase of item.sortedPhrases) {
      const pLow = phrase.toLowerCase();
      const ascii = isAsciiWord(pLow);
      let pos = low.indexOf(pLow);
      while (pos !== -1) {
        const end = pos + pLow.length;
        const boundaryOk = !ascii || (!isAsciiWordChar(low[pos - 1]) && !isAsciiWordChar(low[end]));
        if (boundaryOk && !isInsideExcludedCompound(low, pos, pLow.length, item.lowExcludes)) {
          const excludedReason = isContextExcluded(clean, pos, pLow.length, { checkSpeculation });
          if (!excludedReason) {
            const score = baseWeight + Math.min(4, pLow.length) * lenBonus;
            if (!bestHit || score > bestHit.score || (score === bestHit.score && pLow.length > bestHit.phrase.length)) {
              bestHit = {
                motifId: item.id,
                category: item.category,
                phrase,
                field: fieldName,
                pos,
                end,
                score,
              };
            }
          }
        }
        pos = low.indexOf(pLow, pos + 1);
      }
    }
    if (bestHit) hits.push(bestHit);
  }
  return hits;
}

/**
 * Checks whether a shorter hit is completely shadowed by a longer, higher-specificity hit
 * covering the exact same character span inside the same field (e.g., `油纸伞` covers `纸伞`,
 * `宇宙飞船` covers `飞船`, `火车站` vs overlapping substrings).
 */
function dropShadowedFieldHits(fieldHits) {
  if (fieldHits.length <= 1) return fieldHits;
  return fieldHits.filter(hit => {
    return !fieldHits.some(other =>
      other !== hit
      && other.field === hit.field
      && other.pos <= hit.pos
      && other.end >= hit.end
      && (other.end - other.pos) > (hit.end - hit.pos)
    );
  });
}

function cardKindFallbackMotif(cardKind, { isPromise = false, stableKey = '' } = {}) {
  if (cardKind === 'relationship') {
    const pool = ['bookmark', 'ribbon', 'diamond_frame', 'paper_sheet'];
    return pool[stableHash32(`rel:${stableKey}`) % pool.length];
  }
  if (cardKind === 'thread') {
    if (isPromise) return 'ribbon';
    const pool = ['bookmark', 'compass', 'paper_sheet'];
    return pool[stableHash32(`thr:${stableKey}`) % pool.length];
  }
  if (cardKind === 'place') {
    const pool = ['signpost', 'map', 'compass'];
    return pool[stableHash32(`plc:${stableKey}`) % pool.length];
  }
  if (cardKind === 'rule') return 'paper_sheet';
  if (cardKind === 'note') return 'folded_corner';
  return '';
}

/**
 * Pure deterministic souvenir matcher for a single scene OR a single Archive link card.
 *
 * @param {object} input
 * @param {'scene'|'card'} [input.mode='scene']
 * @param {string} [input.stableKey=''] Stable record identity (summaryKey / summaryHash / cardId)
 * @param {string} [input.manualOverride=''] '' (auto) | 'none' (hidden) | catalog motif id
 * @param {string} [input.title='']
 * @param {string} [input.body='']
 * @param {string} [input.location='']
 * @param {string[]} [input.keyItems=[]] Grounded items explicitly present in THIS scene (or item card name)
 * @param {string} [input.cardKind=''] For link cards: 'relationship' | 'thread' | 'item' | 'place' | 'rule' | 'note'
 * @param {boolean} [input.isPromise=false] For thread cards with explicit promise evidence
 * @returns {{ motifId: string, hidden: boolean, source: string, reason: string, matchedPhrase?: string, label?: string }}
 */
export function matchSouvenirMotif({
  mode = 'scene',
  stableKey = '',
  manualOverride = '',
  title = '',
  body = '',
  location = '',
  keyItems = [],
  cardKind = '',
  isPromise = false,
} = {}) {
  const override = String(manualOverride || '').trim();
  if (override === 'none') {
    return {
      motifId: '',
      hidden: true,
      source: 'hidden',
      reason: '已手动隐藏插画',
      label: '已隐藏',
    };
  }
  if (override && isValidSouvenirId(override)) {
    const item = getSouvenirItem(override);
    return {
      motifId: override,
      hidden: false,
      source: 'manual',
      reason: `已手动指定「${item?.label || override}」`,
      label: item?.label || '',
    };
  }

  const isCard = mode === 'card';
  const checkSpec = !isCard;
  const itemText = Array.isArray(keyItems) ? keyItems.filter(Boolean).join('、') : String(keyItems || '');

  const fieldHits = [
    ...dropShadowedFieldHits(scanFieldForMotifs(itemText, 'item', 5.2, 0.35, { checkSpeculation: false })),
    ...dropShadowedFieldHits(scanFieldForMotifs(title, 'title', 3.6, 0.30, { checkSpeculation: checkSpec })),
    ...dropShadowedFieldHits(scanFieldForMotifs(location, 'location', 3.0, 0.25, { checkSpeculation: false })),
    ...dropShadowedFieldHits(scanFieldForMotifs(body, 'body', 2.0, 0.20, { checkSpeculation: checkSpec })),
  ];

  // Aggregate per motif across fields (multiple independent fields confirming the same motif strengthen confidence).
  const byMotif = new Map();
  for (const hit of fieldHits) {
    const prev = byMotif.get(hit.motifId);
    if (!prev) {
      byMotif.set(hit.motifId, {
        motifId: hit.motifId,
        category: hit.category,
        totalScore: hit.score,
        bestScore: hit.score,
        bestField: hit.field,
        bestPhrase: hit.phrase,
        fields: new Set([hit.field]),
      });
    } else {
      // Secondary field confirmation adds diminishing reinforcement bonus.
      prev.totalScore += hit.score * 0.65;
      prev.fields.add(hit.field);
      if (hit.score > prev.bestScore) {
        prev.bestScore = hit.score;
        prev.bestField = hit.field;
        prev.bestPhrase = hit.phrase;
      }
    }
  }

  const ranked = [...byMotif.values()].sort((a, b) => {
    if (Math.abs(b.totalScore - a.totalScore) > 0.001) return b.totalScore - a.totalScore;
    if (b.bestPhrase.length !== a.bestPhrase.length) return b.bestPhrase.length - a.bestPhrase.length;
    const ha = stableHash32(`${stableKey}:${a.motifId}`);
    const hb = stableHash32(`${stableKey}:${b.motifId}`);
    return ha - hb;
  });

  if (ranked.length > 0) {
    const top1 = ranked[0];
    const top2 = ranked[1] || null;
    // Conflict / ambiguity guard:
    // If two competing concrete motifs appear in the exact same single field with near-tied scores
    // (e.g. "火车站旁的小船" where neither is an explicit keyItem and no other field disambiguates),
    // fall back safely to a neutral decorative motif instead of guessing arbitrarily.
    const nearTieSameSingleField = Boolean(
      top2
      && top1.bestField !== 'item'
      && top1.fields.size === 1
      && top2.fields.size === 1
      && top1.bestField === top2.bestField
      && top2.totalScore >= top1.totalScore * 0.85
      && top1.bestField !== 'location'
    );
    if (!nearTieSameSingleField) {
      const item = getSouvenirItem(top1.motifId);
      const source = top1.bestField === 'item'
        ? 'item'
        : (top1.bestField === 'location' ? 'location' : 'phrase');
      const fieldLabel = { item: '关键物件', title: '标题', location: '地点', body: '正文' }[top1.bestField] || '内容';
      return {
        motifId: top1.motifId,
        hidden: false,
        source,
        matchedPhrase: top1.bestPhrase,
        reason: `按${fieldLabel}「${top1.bestPhrase}」匹配`,
        label: item?.label || '',
      };
    }
  }

  if (isCard && cardKind) {
    const kindId = cardKindFallbackMotif(cardKind, { isPromise, stableKey: stableKey || title });
    if (kindId && isValidSouvenirId(kindId)) {
      const item = getSouvenirItem(kindId);
      return {
        motifId: kindId,
        hidden: false,
        source: 'kind',
        reason: '按关联档案类型搭配',
        label: item?.label || '',
      };
    }
  }

  const neutralId = pickDeterministicNeutral(stableKey || `${title}|${location}`);
  const neutralItem = getSouvenirItem(neutralId);
  return {
    motifId: neutralId,
    hidden: false,
    source: 'neutral',
    reason: ranked.length > 1 ? '多意象并存，保守选用中性装饰' : '中性纪念装饰',
    label: neutralItem?.label || '',
  };
}

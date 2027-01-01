// Pure, zero-dependency semantic fidelity & O(N) cursor verification helpers for core/voice-plan.js.
// Strictly avoids JS regex lookbehind syntax for maximum WebView/Safari compatibility.

const CURRENCY_SET = new Set(['¥', '$', '€', '£', '₩', '₽', '₹', '฿']);

const ENGINE_TAG_TOKEN_RE = /<#\d+(?:\.\d+)?#>|<\/?(?:break|pause|emphasis|prosody|phoneme|sub)\b[^>]*\/?>|\([a-z][a-z\s'-]{0,30}\)|\[(?:[a-z][a-z0-9\s_.'=-]{0,32}|叹气|轻叹|长叹|笑|笑声|轻笑|大笑|咯咯笑|冷笑|苦笑|偷笑|微笑|嬉笑|哭|哭泣|抽泣|呜咽|哽咽|边哭边说|声音颤抖|停顿|长停顿|短停顿|呼吸|深呼吸|吸气|深吸气|倒吸气|呼气|急促呼气|喘息|喘鸣|低语|耳语|大喊|咕哝|气声|咳嗽|轻咳|清嗓|清嗓子|打哈欠|打喷嚏|呻吟|抽鼻子|惊讶|惊呼|吞咽|咽口水|喷笑|哼|轻哼|轻蔑哼声|抽气|开心|兴奋|伤心|生气|紧张|恐惧|恐慌|厌恶|疲惫|讽刺|结巴|挫败|急切无助)\]/gi;

const EDGE_TAG_SINGLE_RE = /^(?:\s*(?:<#\d+(?:\.\d+)?#>|<\/?(?:break|pause|emphasis|prosody|phoneme|sub)\b[^>]*\/?>|\([a-z][a-z\s'-]{0,30}\)|\[(?:[a-z][a-z0-9\s_.'=-]{0,32}|叹气|轻叹|长叹|笑|笑声|轻笑|大笑|咯咯笑|冷笑|苦笑|偷笑|微笑|嬉笑|哭|哭泣|抽泣|呜咽|哽咽|边哭边说|声音颤抖|停顿|长停顿|短停顿|呼吸|深呼吸|吸气|深吸气|倒吸气|呼气|急促呼气|喘息|喘鸣|低语|耳语|大喊|咕哝|气声|咳嗽|轻咳|清嗓|清嗓子|打哈欠|打喷嚏|呻吟|抽鼻子|惊讶|惊呼|吞咽|咽口水|喷笑|哼|轻哼|轻蔑哼声|抽气|开心|兴奋|伤心|生气|紧张|恐惧|恐慌|厌恶|疲惫|讽刺|结巴|挫败|急切无助)\]))+/i;
const TRAIL_TAG_SINGLE_RE = /(?:\s*(?:<#\d+(?:\.\d+)?#>|<\/?(?:break|pause|emphasis|prosody|phoneme|sub)\b[^>]*\/?>|\([a-z][a-z\s'-]{0,30}\)|\[(?:[a-z][a-z0-9\s_.'=-]{0,32}|叹气|轻叹|长叹|笑|笑声|轻笑|大笑|咯咯笑|冷笑|苦笑|偷笑|微笑|嬉笑|哭|哭泣|抽泣|呜咽|哽咽|边哭边说|声音颤抖|停顿|长停顿|短停顿|呼吸|深呼吸|吸气|深吸气|倒吸气|呼气|急促呼气|喘息|喘鸣|低语|耳语|大喊|咕哝|气声|咳嗽|轻咳|清嗓|清嗓子|打哈欠|打喷嚏|呻吟|抽鼻子|惊讶|惊呼|吞咽|咽口水|喷笑|哼|轻哼|轻蔑哼声|抽气|开心|兴奋|伤心|生气|紧张|恐惧|恐慌|厌恶|疲惫|讽刺|结巴|挫败|急切无助)\]))+\s*$/i;
const FORBIDDEN_EDGE_TAG_RE = /<\/?(?:i-tts|tts)\b|\|/i;

const NUM_ATOM = '(?:\\d+(?:[.:/]\\d+)*|\\.\\d+)(?:%|‰|℃|°[CF]?|°)?';
const NUM_EXPR_RE = new RegExp(
  `${NUM_ATOM}(?:\\s*(?:[-~–—/×÷+=≠≤≥*])\\s*[+-]?${NUM_ATOM})*`,
  'gi',
);

/**
 * Strips ONLY validated TTS performance/sound/pause directives from spoken output,
 * while preserving any literal bracketed text that originally existed in `origProse`.
 */
export function stripVerifiedEngineTags(spokenText, origProse = '') {
  const raw = String(spokenText ?? '');
  const orig = String(origProse ?? '');
  return raw.replace(ENGINE_TAG_TOKEN_RE, match => (orig && orig.includes(match) ? match : ''));
}

/** Alphanumeric/Han content core without stripping literal bracketed prose (e.g. `[不要读]`). */
export function proseCore(text) {
  return String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
}

/** Spoken content core after stripping ONLY verified added engine sound/pause directives. */
export function spokenCore(spokenText, origProse = '') {
  return proseCore(stripVerifiedEngineTags(spokenText, origProse));
}

export function normalizeSemanticChars(text) {
  return String(text ?? '')
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/．/g, '.')
    .replace(/：/g, ':')
    .replace(/％/g, '%')
    .replace(/～/g, '~')
    .replace(/[－−]/g, '-')
    .replace(/＋/g, '+')
    .replace(/￥/g, '¥')
    .replace(/＄/g, '$')
    .replace(/\b(\d{1,3}(?:,\d{3})+)(?!\d)/g, m => m.replace(/,/g, ''));
}

/**
 * Extracts normalized semantic numeric/sign/decimal/currency/unit/operator/time/range tokens.
 * Handles leading decimals (`.5`), spaced unary signs (`− 10`, `＋ 10`), currency prefixes (`￥10` vs `$10`),
 * math operators (`2×3` vs `2+3`), percentages (`5％`), time (`12:30`), ranges (`10-20`), and valid thousands (`1,000`).
 */
export function extractSemanticTokens(text, origProse = '', {isSpoken = false} = {}) {
  const base = isSpoken ? stripVerifiedEngineTags(text, origProse) : String(text ?? '');
  const clean = normalizeSemanticChars(base);
  const tokens = [];
  for (const m of clean.matchAll(NUM_EXPR_RE)) {
    let idx = m.index;
    let sign = '';
    let currency = '';
    // Walk backward across optional horizontal whitespace to pick up unary sign and/or currency symbol.
    for (let step = 0; step < 2; step++) {
      let p = idx - 1;
      while (p >= 0 && (clean[p] === ' ' || clean[p] === '\t')) p--;
      if (p < 0) break;
      const ch = clean[p];
      if (!sign && (ch === '-' || ch === '+')) {
        const before = p > 0 ? clean[p - 1] : '';
        if (before === ch || before === '—' || before === '–') break;
        sign = ch;
        idx = p;
        continue;
      }
      if (!currency && CURRENCY_SET.has(ch)) {
        currency = ch;
        idx = p;
        continue;
      }
      break;
    }
    const body = m[0].replace(/\s+/g, '').replace(/[–—]/g, '-').toLowerCase();
    tokens.push(`${sign}${currency}${body}`);
  }
  return tokens;
}

export function semanticTokensMatch(origText, spokenText) {
  const ta = extractSemanticTokens(origText, origText, {isSpoken: false});
  const tb = extractSemanticTokens(spokenText, origText, {isSpoken: true});
  if (ta.length !== tb.length) return false;
  for (let i = 0; i < ta.length; i++) {
    if (ta[i] !== tb[i]) return false;
  }
  return true;
}

/**
 * True when spoken text has the exact same alphanumeric/Han core as original prose (same language),
 * yet alters numeric/sign/decimal/currency/operator/unit semantics.
 */
export function sameLangSemanticDrifted(origText, spokenText) {
  const oc = proseCore(origText).toLowerCase();
  const sc = spokenCore(spokenText, origText).toLowerCase();
  if (!oc || oc !== sc) return false;
  return !semanticTokensMatch(origText, spokenText);
}

/**
 * Rebuilds confirmed same-language spoken text directly from original prose while keeping
 * ONLY verified edge performance/pause directives added by the model (never arbitrary text).
 */
export function restoreSameLangSpoken(origInner, modelText) {
  const raw = String(modelText ?? '');
  const orig = String(origInner ?? '');
  const leadMatch = EDGE_TAG_SINGLE_RE.exec(raw);
  let lead = leadMatch ? leadMatch[0] : '';
  if (lead && (FORBIDDEN_EDGE_TAG_RE.test(lead) || orig.includes(lead.trim()))) lead = '';
  const leadWithSpace = lead ? raw.slice(0, lead.length + (/^\s+/.exec(raw.slice(lead.length))?.[0]?.length || 0)) : '';

  const rest = leadWithSpace ? raw.slice(leadWithSpace.length) : raw;
  const trailMatch = TRAIL_TAG_SINGLE_RE.exec(rest);
  let trail = trailMatch ? trailMatch[0] : '';
  if (trail && (FORBIDDEN_EDGE_TAG_RE.test(trail) || orig.includes(trail.trim()))) trail = '';

  const cleanOrig = orig.trim();
  const baseOrig = cleanOrig ? orig : orig;
  if (!leadWithSpace && !trail) return baseOrig;
  return `${leadWithSpace}${baseOrig}${trail}`;
}

/**
 * O(N + M) two-pointer cursor verification checking that every applied replacement span
 * parses cleanly to at least its expected `lineCount` dialogue items in context.
 */
export function verifyAssembledSpansCursor(accepted, parsedAfter, {freeMode = false} = {}) {
  if (!accepted.length) return {verified: [], failedItems: []};
  // Ensure parsedAfter is sorted monotonically by span start (usually already sorted from parseDialogue).
  let lines = parsedAfter;
  for (let i = 1; i < lines.length; i++) {
    const prevS = freeMode ? lines[i - 1].start : (lines[i - 1].displayStart ?? lines[i - 1].start);
    const curS = freeMode ? lines[i].start : (lines[i].displayStart ?? lines[i].start);
    if (curS < prevS) {
      lines = lines.slice().sort((a, b) => {
        const as = freeMode ? a.start : (a.displayStart ?? a.start);
        const bs = freeMode ? b.start : (b.displayStart ?? b.start);
        return as - bs || a.end - b.end;
      });
      break;
    }
  }

  const verified = [];
  const failedItems = [];
  let cursor = 0;
  for (const item of accepted) {
    while (cursor < lines.length && lines[cursor].end <= item.newStart) cursor++;
    let hits = 0;
    let scan = cursor;
    while (scan < lines.length) {
      const l = lines[scan];
      const ls = freeMode ? l.start : (l.displayStart ?? l.start);
      if (ls >= item.newEnd) break;
      if (ls >= item.newStart && l.end <= item.newEnd) hits++;
      scan++;
    }
    while (cursor < scan && lines[cursor].end <= item.newEnd) cursor++;
    if (hits >= item.lineCount) {
      verified.push([item.a, item.b, item.voiced, item.candId, item.lineCount]);
    } else {
      failedItems.push(item);
    }
  }
  return {verified, failedItems};
}

/** O(N + S) two-pointer cursor counting how many accepted replacement spans overlapped previously-voiced segments. */
export function countReplacedVoicedSegmentsCursor(accepted, segments) {
  if (!accepted.length || !segments.length) return 0;
  let replaced = 0;
  let segIdx = 0;
  for (const item of accepted) {
    while (segIdx < segments.length && segments[segIdx].origEnd <= item.a) segIdx++;
    let j = segIdx;
    while (j < segments.length && segments[j].origStart < item.b) {
      if (segments[j].kind === 'voiced') {
        replaced++;
        break;
      }
      j++;
    }
  }
  return replaced;
}

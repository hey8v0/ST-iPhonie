import {storyScope, storyText} from './story-scope.js';
// 回复后单独配音: the story model writes the reply without any voice rule; afterwards the plugin asks the model once
// more, with the voice preset's rules, to voice the lines already in it. Candidate quotes inside storyScope are indexed
// with original UTF-16 offsets and temporary per-request IDs (#1, #2, ...) so multiline quotes, repeated lines,
// half-voiced floors and explicit re-voicing preserve original prose, existing tags, and full spoken text cleanly.
// With 回复后单独配图 / 音效 / 背景音乐 on too, all go in one request (combinedRequest / withAudio).
import {parseDialogue, formatExample, isFreeFormat, builtinVoiceFormat, DEFAULT_FORMAT, FREE_FORMAT, isPlaceholderRole} from './protocol.js';
import {parseBgm} from './music.js';
import {parseSounds} from './sounds.js';
import {
  proseCore,
  spokenCore,
  semanticTokensMatch,
  sameLangSemanticDrifted,
  restoreSameLangSpoken,
  verifyAssembledSpansCursor,
  countReplacedVoicedSegmentsCursor,
} from './voice-fidelity.js';

const OPEN = '“"「『‘\'＂', CLOSE = '”"」』’\'＂';
export const VOICE_ARROW = '⇒';
const ARROW_RE = /(?:⇒|=>|→|➡)/;
const TOP_OPEN_MAP = {'“': '”', '「': '」', '『': '』', '"': '"', '＂': '＂'};
const INNER_OPEN_MAP = {'“': '”', '「': '」', '『': '』', '‘': '’'};
const TRAILING_PUNCT_RE = /[。！？!?…~～，,、；;：:\s]+$/u;
const NON_DIALOGUE_RE = /^(?:无|没有|跳过|非对白|非台词|旁白|心理|不配|skip|none)[。.]?$/i;
const DIALECT_LANG_RE = /(?:粤|广|港|台语|闽|吴|沪|上海|四川|川|渝|重庆|东北|陕西|陕|河南|湖南|湘|赣|客家|方言|话$|yue|cantonese|hakka|hokkien|minnan|sichuan|shanghainese|\bwu\b|zh[-_]hk)/i;
const STD_ZH_LANG_RE = /^(?:zh|zh[-_](?:cn|hans|hant|tw|sg)|cmn|chinese|mandarin|中文|汉语|汉|普通话|国语|华语)$/i;

const normCompare = t => String(t ?? '').replace(/\s+/g, '');
const normCompareLoose = t => normCompare(t).replace(TRAILING_PUNCT_RE, '');
const CODE_FENCE_RE = /^```[a-z0-9_-]*$/i;
const CANDIDATE_LIKE_LINE_RE = /^(?:[-*•·]\s*)?(?:\[\s*)?(?:#|编号\s*|ID\s*)\d+/i;

const chineseText = (t, orig = '') => {
  const c = orig ? spokenCore(t, orig) : proseCore(t);
  return /\p{Script=Han}/u.test(c) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(c) && !/[a-z]{3,}/i.test(c);
};

/** Resolves effective language code/label for a speaker from settings (route override -> general.defaultLanguage). */
export function resolveRoleLanguage(role, settings) {
  const name = String(role ?? '').trim();
  const routes = Array.isArray(settings?.routes) ? settings.routes : [];
  const hit = name ? (routes.find(r => String(r?.name || '').trim() === name) || routes.find(r => String(r?.name || '').trim().toLowerCase() === name.toLowerCase())) : null;
  return String(hit?.language || settings?.general?.defaultLanguage || '').trim();
}

/** True only when the target language is explicitly confirmed standard Mandarin/Chinese (not dialect or foreign). */
export function isStandardChineseLanguage(lang) {
  const s = String(lang ?? '').trim();
  if (!s) return false;
  if (STD_ZH_LANG_RE.test(s)) return true;
  if (DIALECT_LANG_RE.test(s)) return false;
  return false;
}

/** True when a built-in format + confirmed standard Chinese route + Chinese prose allow program-held original text. */
function confirmedSameLanguage(role, originalText, format, options = {}) {
  const baseFormat = builtinVoiceFormat(format, false);
  const isBuiltin = baseFormat === DEFAULT_FORMAT || baseFormat === FREE_FORMAT;
  if (!isBuiltin) return false;
  if (typeof options.isSameLanguage === 'function') return !!options.isSameLanguage(role, originalText);
  if (options.sameLanguage === true) return chineseText(originalText);
  if (options.sameLanguage === false) return false;
  if (typeof options.languageOf !== 'function') return false;
  const lang = options.languageOf(role);
  return isStandardChineseLanguage(lang) && chineseText(originalText);
}

/** Collects existing voiced lines from message across active format + optional knownFormats without overlap. */
export function collectExistingVoicedLines(message, format = DEFAULT_FORMAT, knownFormats = []) {
  const source = String(message ?? '');
  const formats = [...new Set([format, ...(Array.isArray(knownFormats) ? knownFormats : [])].filter(Boolean))];
  const collected = [];
  for (const fmt of formats) {
    let lines;
    try { lines = parseDialogue(source, fmt); } catch { continue; }
    for (const l of lines) {
      const a = l.displayStart ?? l.start, b = l.end;
      if (collected.some(x => a < x.end && b > (x.displayStart ?? x.start))) continue;
      collected.push({...l, format: fmt});
    }
  }
  return collected.sort((x, y) => (x.displayStart ?? x.start) - (y.displayStart ?? y.start));
}

function htmlTagRanges(text) {
  const ranges = [];
  for (const m of text.matchAll(/<(?:\/?[A-Za-z][A-Za-z0-9:-]*(?:\s[^<>]*)?|![^<>]*)>/g)) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

/**
 * Scans storyScope(message, scope) for quoted dialogue candidates and existing voiced spans.
 * All start/end offsets refer strictly to the untouched original `message` string.
 */
export function scanVoiceCandidates(message, format = DEFAULT_FORMAT, scope = {}, {knownFormats = []} = {}) {
  const source = String(message ?? '');
  const {masked, contains, ranges: skipped} = storyScope(source, scope);
  const existing = collectExistingVoicedLines(source, format, knownFormats)
    .filter(l => contains(l.displayStart ?? l.start, l.end));
  const tagSpans = htmlTagRanges(masked);
  const occupied = [
    ...existing.map(l => ({a: l.displayStart ?? l.start, b: l.end, kind: 'voiced', line: l})),
    ...tagSpans.map(([a, b]) => ({a, b, kind: 'html'})),
  ].sort((x, y) => x.a - y.a);

  const inOccupied = pos => {
    let lo = 0, hi = occupied.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const r = occupied[mid];
      if (pos < r.a) hi = mid - 1;
      else if (pos >= r.b) lo = mid + 1;
      else return r;
    }
    return null;
  };
  const inSkipped = pos => {
    let lo = 0, hi = skipped.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const r = skipped[mid];
      if (pos < r[0]) hi = mid - 1;
      else if (pos >= r[1]) lo = mid + 1;
      else return r;
    }
    return null;
  };
  const freeMode = isFreeFormat(format);
  const candidates = [];
  let i = 0;

  while (i < masked.length) {
    const sk = inSkipped(i);
    if (sk) { i = Math.max(sk[1], i + 1); continue; }
    const occ = inOccupied(i);
    if (occ) { i = Math.max(occ.b, i + 1); continue; }
    const ch = masked[i];
    const closeCh = TOP_OPEN_MAP[ch];
    if (!closeCh) { i++; continue; }

    // For straight ASCII quotes, skip obvious code/attribute tokens or word-internal quotes.
    if (ch === '"' && i > 0 && /[A-Za-z0-9_=]/.test(masked[i - 1])) { i++; continue; }

    // Walk forward tracking nested quote pairs (e.g. “...「...」...”) without crossing blank-line paragraph breaks or skipped blocks.
    const stack = [closeCh];
    let j = i + 1, matchedEnd = -1, blankBreak = false;
    const limit = Math.min(masked.length, i + 2400);
    while (j < limit) {
      if (inSkipped(j)) { blankBreak = true; break; }
      const occInside = inOccupied(j);
      if (occInside) {
        if (occInside.kind === 'voiced') { blankBreak = true; break; }
        j = occInside.b;
        continue;
      }
      const c = masked[j];
      // Blank line (\n\n or \r\n\r\n) stops unclosed quote runaway; single newline (\n / \r\n) IS allowed inside a quote!
      if (c === '\n') {
        let k = j + 1;
        while (k < limit && (masked[k] === ' ' || masked[k] === '\t' || masked[k] === '\r')) k++;
        if (masked[k] === '\n') { blankBreak = true; break; }
      }
      const topExpected = stack[stack.length - 1];
      if (c === topExpected) {
        stack.pop();
        if (stack.length === 0) { matchedEnd = j + 1; break; }
        j++;
        continue;
      }
      // Push nested opening quote only if it differs from the current closer (avoid infinite stack on straight ").
      const nestedClose = INNER_OPEN_MAP[c];
      if (nestedClose && c !== topExpected && stack.length < 4) {
        stack.push(nestedClose);
      }
      j++;
    }

    if (matchedEnd > i + 1 && !blankBreak && contains(i, matchedEnd)) {
      const innerStart = i + 1, innerEnd = matchedEnd - 1;
      const inner = source.slice(innerStart, innerEnd);
      if (inner.trim().length > 0 && !/<(?:i-tts|tts|i-img|img|sfx|bgm|ambience)\b/i.test(inner)) {
        let insertEnd = matchedEnd;
        if (freeMode) {
          const tail = /^\s*[（(][^()（）\n]{1,2000}[）)]/.exec(source.slice(matchedEnd));
          if (tail && contains(matchedEnd, matchedEnd + tail[0].length)) insertEnd += tail[0].length;
        }
        const order = candidates.length;
        candidates.push({
          id: order + 1,
          order,
          start: i,
          end: insertEnd,
          quoteEnd: matchedEnd,
          innerStart,
          innerEnd,
          openQuote: ch,
          closeQuote: closeCh,
          raw: source.slice(i, insertEnd),
          inner,
          hasNewline: /\r?\n/.test(inner),
          voiced: false,
        });
        i = insertEnd;
        continue;
      }
    }
    i++;
  }

  return {
    candidates,
    existing,
    voicedCount: existing.length,
    unvoicedCount: candidates.length,
  };
}

/** Summarizes how much of `message` inside `scope` is already voiced vs still has unvoiced quoted candidates. */
export function analyzeVoiceCoverage(message, format = DEFAULT_FORMAT, scope = {}, {knownFormats = []} = {}) {
  const scanned = scanVoiceCandidates(message, format, scope, {knownFormats});
  return {
    existing: scanned.existing,
    unvoiced: scanned.candidates,
    voicedCount: scanned.voicedCount,
    unvoicedCount: scanned.unvoicedCount,
    hasAnyVoiced: scanned.voicedCount > 0,
    hasMissing: scanned.unvoicedCount > 0,
  };
}

/** Builds a clean candidate list block for the prompt so the model can anchor rows by #n. */
function candidateListBlock(candidates, {fillOnly = false} = {}) {
  if (!Array.isArray(candidates) || !candidates.length) return '';
  const header = fillOnly
    ? '【待补配候选（仅处理以下尚未配音的候选，已有配音的不要重复输出）】'
    : '【待配音候选（按正文顺序编号；只给真正说出口的台词配音，旁白/心理/书名/非对白跳过或写「#编号 ⇒ 非对白」）】';
  const rows = candidates.map(c => {
    const shown = c.inner.replace(/\r\n/g, '\n').replace(/\n/g, ' ↵ ');
    return `#${c.id}：${shown}`;
  });
  return `${header}\n${rows.join('\n')}`;
}

/** What the model is told to do, after the voice preset's own rules (format, reading rules, 硬性规则). */
export function voicePlanRule(format, {fillOnly = false, hasCandidates = false, sameLanguageAll = false} = {}) {
  const sample = formatExample(format, {译文: '今天天气真好', 角色: '小林', 情绪: '开心', 文本: '今天天气真好'});
  const lines = ['【单独配音】',
    '下面这段正文已经写好了。不改正文、不续写，只给里面的台词配音。',
    fillOnly
      ? '正文里部分台词已有配音标签，只给【待补配候选】里尚未配音、且角色真正说出口的台词配音；已经带标签的不要重复输出。'
      : '找出正文里每一句角色真正说出口的台词（一般在引号里）；旁白、动作、心理描写和没说出口的话都不要。',
    `每句台词输出一行：先写正文里这句台词的原话（一字不差，不带引号），然后写「 ${VOICE_ARROW} 」，再按上面的台词格式写这句台词。一句很长的话可以在 ${VOICE_ARROW} 后面写成好几组，但左边始终是正文里的整句原话。`,
    `例：今天天气真好 ${VOICE_ARROW} ${sample}`,
  ];
  if (hasCandidates) {
    lines.push(sameLanguageAll
      ? `如果提供了【待配音候选】/【待补配候选】编号，请优先在左边写编号（如「#1 ${VOICE_ARROW} ${sample}」或同语种简写「#1 ${VOICE_ARROW} 小林|开心」），同一句不要拆丢后半句，非说出口台词可写「#1 ${VOICE_ARROW} 非对白」或跳过。`
      : `如果提供了【待配音候选】/【待补配候选】编号，请优先在左边写编号（如「#1 ${VOICE_ARROW} ${sample}」），按原编号顺序输出；非说出口台词可写「#1 ${VOICE_ARROW} 非对白」或跳过。`);
  }
  lines.push('按正文里的先后顺序，一句一行，只输出这些行，不要标题、解释或别的内容。正文里没有台词就只输出「无」。');
  return lines.join('\n');
}
const voiceSystem = (rules, format, opts) => [String(rules || '').trim(), voicePlanRule(format, opts)].filter(Boolean).join('\n\n');
const story = (message, before) => (before.length ? `【前情】\n${before.map(m => `${m.name}：${m.text}`).join('\n')}\n\n` : '') + `【这段正文】\n${String(message).trim()}`;

// Validate the same scoped text that is offered to the model, after any old voice tags were removed.
export function voicePlanBody(message, scope) {
  const text = storyText(message, scope).trim();
  const length = text.replace(/<[^>]+>/g, '').replace(/&(?:nbsp|#160|#xa0);/gi, ' ').replace(/[\u200b\ufeff]/g, '').trim().length;
  return {text, length};
}
export const emptyVoiceBody = '正文范围内没有可配音的文字，请检查「正文标签」与「排除的内容」是否把台词排除了。';

/** The request for voicing a reply: rules = the voice preset's prompt for the speakers (promptPlan), joined. */
export function voicePlanRequest({rules, format, message, before = [], scope = {}, body = voicePlanBody(message, scope), candidates = null, fillOnly = false, sameLanguageAll = false}) {
  if (!body.length) throw Error(emptyVoiceBody);
  const cands = Array.isArray(candidates) ? candidates : (message !== undefined ? scanVoiceCandidates(message, format, scope).candidates : []);
  const block = candidateListBlock(cands, {fillOnly});
  return [
    {role: 'system', content: voiceSystem(rules, format, {fillOnly, hasCandidates: cands.length > 0, sameLanguageAll})},
    {role: 'user', content: `${story(body.text, before)}\n\n（只输出台词行。）${block ? `\n\n${block}` : ''}`},
  ];
}

/** Voice and pictures in one request: the picture planner's request (planRequest) with the voicing put in front. */
export function combinedRequest({rules, format, pictures, candidates = [], fillOnly = false, sameLanguageAll = false}) {
  const [system, user] = pictures;
  const count = String(user.content).match(/（请输出 (\d+) 个出图块。）\s*$/)?.[1] || '1';
  const block = candidateListBlock(candidates, {fillOnly});
  const baseUser = String(user.content).replace(/（请输出 \d+ 个出图块。）\s*$/, '');
  const withCandidates = block ? `${baseUser.trimEnd()}\n\n${block}\n\n` : baseUser;
  return [{role: 'system', content: `${voiceSystem(rules, format, {fillOnly, hasCandidates: candidates.length > 0, sameLanguageAll})}\n\n${system.content}\n\n【这次两件事一起做】先写一行「【台词】」，下面一句一行给台词配音；再写一行「【配图】」，下面输出出图块。`},
    {role: 'user', content: `${withCandidates}（先在【台词】下面一句一行给台词配音；再在【配图】下面输出 ${count} 个出图块。）`}];
}

/** Joins continuation lines in a model reply so multiline quotes or multiline <tts> tags stay as one logical row. */
function logicalReplyLines(reply) {
  const rawLines = String(reply ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  const openTagDelta = s => {
    const opens = (s.match(/<(?:i-tts|tts)\b[^>]*>/gi) || []).length;
    const closes = (s.match(/<\/(?:i-tts|tts)\s*>/gi) || []).length;
    return opens - closes;
  };
  let i = 0;
  while (i < rawLines.length) {
    let line = rawLines[i];
    const trimmed = line.trim();
    if (!trimmed) { i++; continue; }
    // Section header or standalone "无" stays standalone.
    if (/^[【\[][^】\]\n]{1,16}[】\]]$/.test(trimmed) || NON_DIALOGUE_RE.test(trimmed)) {
      out.push(trimmed);
      i++;
      continue;
    }
    // If line has NO arrow yet, check if following line(s) complete the left-hand side of a multiline quote before ⇒.
    if (!ARROW_RE.test(line)) {
      let k = i + 1;
      const buf = [line];
      let foundArrow = false;
      while (k < rawLines.length && k - i <= 6) {
        const next = rawLines[k];
        if (!next.trim() || /^[【\[][^】\]\n]{1,16}[】\]]$/.test(next.trim())) break;
        buf.push(next);
        if (ARROW_RE.test(next)) { foundArrow = true; break; }
        k++;
      }
      if (foundArrow) {
        line = buf.join('\n');
        i = k;
      }
    }
    // If right-hand side has an unclosed <tts> / <i-tts> tag, keep appending lines until balanced.
    if (ARROW_RE.test(line)) {
      let delta = openTagDelta(line);
      let openQuotes = ((line.match(/“/g) || []).length - (line.match(/”/g) || []).length);
      let k = i + 1;
      while ((delta > 0 || (openQuotes > 0 && !/<(?:i-tts|tts)\b/i.test(line))) && k < rawLines.length && k - i <= 8) {
        const next = rawLines[k];
        if (/^[【\[][^】\]\n]{1,16}[】\]]$/.test(next.trim())) break;
        // Stop if next line looks like a brand-new row (#n ⇒ or ... ⇒ ...).
        if (ARROW_RE.test(next)) break;
        line += '\n' + next;
        delta = openTagDelta(line);
        openQuotes = ((line.match(/“/g) || []).length - (line.match(/”/g) || []).length);
        k++;
      }
      i = k;
    } else {
      i++;
    }
    out.push(line);
  }
  return out;
}

const ID_LEFT_RE = /^(?:[-*•·]\s*)?(?:\[\s*)?(?:#|编号\s*|ID\s*)(\d+)(?:\s*\])?$/i;

/** Parses structured rows from a model reply, supporting #id anchors, shorthand Role|Emotion, non-dialogue rejections, and multiline rows. */
export function parseVoicedReply(reply, format = DEFAULT_FORMAT) {
  const rows = [];
  const rejectedNonDialogue = [];
  const invalidRows = [];
  const unparsedLines = [];
  const rawLogical = logicalReplyLines(reply);
  let nonDialogueLines = 0;

  for (const raw of rawLogical) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (/^[【\[][^】\]\n]{1,16}[】\]]$/.test(trimmed)) continue;
    if (CODE_FENCE_RE.test(trimmed)) continue;
    if (NON_DIALOGUE_RE.test(trimmed)) {
      nonDialogueLines++;
      continue;
    }
    const m = raw.match(/^\s*([\s\S]+?)\s*(?:⇒|=>|→|➡)\s*([\s\S]+?)\s*$/);
    if (!m) {
      unparsedLines.push(trimmed);
      continue;
    }
    let left = m[1].trim();
    const right = m[2].trim();
    const idMatch = left.match(ID_LEFT_RE);
    if (idMatch) {
      const id = Number(idMatch[1]);
      if (NON_DIALOGUE_RE.test(right)) {
        rejectedNonDialogue.push({id, raw: trimmed});
        continue;
      }
      const parsed = parseDialogue(right, format);
      if (parsed.length) {
        rows.push({kind: 'id', id, said: '', voiced: right, parsed, raw: trimmed});
        continue;
      }
      // Same-language shorthand: `#1 ⇒ 角色|情绪` (or `#1 ⇒ 角色｜情绪`)
      const shortParts = right.replace(/｜/g, '|').split('|').map(s => s.trim());
      if ((shortParts.length === 2 || shortParts.length === 3) && shortParts[0] && !isPlaceholderRole(shortParts[0]) && !/[<>]/.test(shortParts[0]) && shortParts[0].length <= 100 && shortParts[1].length <= 100) {
        const spokenHint = shortParts.length === 3 ? shortParts[2] : '';
        rows.push({
          kind: 'id_shorthand',
          id,
          said: '',
          voiced: right,
          shorthand: {role: shortParts[0], emotion: shortParts[1], text: spokenHint},
          parsed: [],
          raw: trimmed,
        });
        continue;
      }
      invalidRows.push({id, reason: 'invalid_format', raw: trimmed});
      continue;
    }

    // Legacy text-anchored row (strip optional list bullet or `1.` prefix)
    left = left.replace(/^(?:[-*•·]|\d+[.、)）])\s*/, '').trim();
    // Strip matching outer quote pair only if present at ends
    const strippedLeft = left.replace(new RegExp(`^[${OPEN}]+|[${CLOSE}]+$`, 'g'), '').trim();
    if (!strippedLeft) {
      invalidRows.push({reason: 'empty_left', raw: trimmed});
      continue;
    }
    if (NON_DIALOGUE_RE.test(right)) {
      rejectedNonDialogue.push({said: strippedLeft, raw: trimmed});
      continue;
    }
    const parsed = parseDialogue(right, format);
    if (parsed.length) {
      rows.push({kind: 'text', id: null, said: strippedLeft, voiced: right, parsed, raw: trimmed});
    } else {
      invalidRows.push({said: strippedLeft, reason: 'invalid_format', raw: trimmed});
    }
  }

  for (const bad of unparsedLines) {
    if (nonDialogueLines > 0 || rows.length === 0 || CANDIDATE_LIKE_LINE_RE.test(bad) || /<(?:i-tts|tts)\b/i.test(bad)) {
      invalidRows.push({reason: 'malformed_line', raw: bad});
    }
  }
  const explicitEmpty = Boolean(
    nonDialogueLines === 1 &&
    rows.length === 0 &&
    rejectedNonDialogue.length === 0 &&
    invalidRows.length === 0 &&
    unparsedLines.length === 0
  );

  return {rows, rejectedNonDialogue, invalidRows, explicitEmpty};
}

/** Back-compatible helper: returns `[saidOrId, voiced]` pairs for valid rows. */
export function voicedRows(reply, format) {
  const {rows} = parseVoicedReply(reply, format);
  return rows.map(r => [r.kind === 'text' ? r.said : `#${r.id}`, r.voiced]);
}

function escapeTagField(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '｜');
}

function formatBuiltinLine(format, {translation, role, emotion, text}) {
  const tagName = format.includes('<i-tts>') ? 'i-tts' : 'tts';
  const safeRole = escapeTagField(role);
  const safeEmotion = escapeTagField(emotion);
  const safeText = escapeTagField(text);
  if (isFreeFormat(format)) return `<${tagName}>${safeRole}|${safeEmotion}|${safeText}</${tagName}>`;
  return `“${translation}”<${tagName}>${safeRole}|${safeEmotion}|${safeText}</${tagName}>`;
}

function displayTextMatchesOriginal(displayText, origInner) {
  const a = normCompare(displayText), b = normCompare(origInner);
  if (a === b) return true;
  const al = normCompareLoose(displayText), bl = normCompareLoose(origInner);
  return al.length > 0 && al === bl;
}

/**
 * Maps multi-group model translations losslessly onto exact UTF-16 slices of `origInner` so joining slices+gaps === `origInner`.
 * Rejects any digit/word alteration or omitted segment; tolerates only whitespace/newline differences and final trailing punct.
 * Externalizes inter-group newline whitespace into `gaps` so multiline splits do not trap stray `\n` inside the preceding quote.
 */
function mapGroupsToOriginalSlices(origInner, groupTranslations) {
  const source = String(origInner ?? '');
  if (!Array.isArray(groupTranslations) || !groupTranslations.length) return null;
  const slices = [];
  const gaps = [];
  let pos = 0;
  for (let gi = 0; gi < groupTranslations.length; gi++) {
    const isLast = gi === groupTranslations.length - 1;
    const rawGroup = normCompare(groupTranslations[gi]);
    if (!rawGroup) return null;
    const sliceStart = pos;
    let matchedEnd = pos;
    let k = 0;
    while (k < rawGroup.length) {
      while (pos < source.length && /\s/.test(source[pos])) pos++;
      if (pos < source.length && source[pos] === rawGroup[k]) {
        pos++;
        matchedEnd = pos;
        k++;
        continue;
      }
      if (isLast) {
        const restGroup = rawGroup.slice(k);
        const restSource = normCompare(source.slice(pos));
        if (
          (!restGroup || TRAILING_PUNCT_RE.test(restGroup) && restGroup.replace(TRAILING_PUNCT_RE, '') === '') &&
          (!restSource || TRAILING_PUNCT_RE.test(restSource) && restSource.replace(TRAILING_PUNCT_RE, '') === '')
        ) {
          pos = source.length;
          matchedEnd = pos;
          k = rawGroup.length;
          break;
        }
      }
      return null;
    }
    if (isLast) {
      const tailSource = normCompare(source.slice(pos));
      if (tailSource && tailSource.replace(TRAILING_PUNCT_RE, '') !== '') return null;
      pos = source.length;
      slices.push(source.slice(sliceStart, pos));
      gaps.push('');
    } else {
      let wsEnd = matchedEnd;
      while (wsEnd < source.length && /\s/.test(source[wsEnd])) wsEnd++;
      const ws = source.slice(matchedEnd, wsEnd);
      if (ws && /\r?\n/.test(ws)) {
        // Place inter-group newline cleanly between consecutive voiced segments rather than inside the preceding quote.
        slices.push(source.slice(sliceStart, matchedEnd));
        gaps.push(ws);
      } else {
        slices.push(source.slice(sliceStart, wsEnd));
        gaps.push('');
      }
      pos = wsEnd;
    }
  }
  const reconstructed = slices.map((sl, idx) => sl + gaps[idx]).join('');
  if (reconstructed !== source) return null;
  const joinedTrans = groupTranslations.map(t => normCompare(t)).join('');
  if (joinedTrans !== normCompare(source)) {
    const jl = normCompareLoose(joinedTrans), sl = normCompareLoose(source);
    if (!jl || jl !== sl) return null;
  }
  return {slices, gaps};
}

function verifySingleRoundtrip(replacement, format, {freeMode, origInner, origRaw, role, text}) {
  let check;
  try { check = parseDialogue(replacement, format); } catch { return false; }
  if (check.length !== 1) return false;
  const hit = check[0];
  if (hit.role !== role || hit.text !== text) return false;
  if (freeMode) {
    return replacement.startsWith(origRaw) && hit.start >= origRaw.length && hit.end === replacement.length;
  }
  return hit.start === 0 && hit.end === replacement.length && displayTextMatchesOriginal(hit.translation, origInner);
}

function verifyMultiRoundtrip(replacement, format, {freeMode, origRaw, lines, groupSpoken}) {
  let check;
  try { check = parseDialogue(replacement, format); } catch { return false; }
  if (check.length !== lines.length) return false;
  for (let i = 0; i < lines.length; i++) {
    if (check[i].role !== lines[i].role || check[i].text !== groupSpoken[i]) return false;
  }
  if (freeMode) {
    return replacement.startsWith(origRaw) && check[0].start >= origRaw.length && check[check.length - 1].end === replacement.length;
  }
  return check[0].start === 0 && check[check.length - 1].end === replacement.length;
}

function emitSingleBuiltinStandard(format, cand, row, {role, emotion, text}) {
  const origInner = cand ? cand.inner : row.said;
  const tagName = format.includes('<i-tts>') ? 'i-tts' : 'tts';
  if (cand?.raw && cand.openQuote && cand.closeQuote) {
    const tagOnly = `<${tagName}>${escapeTagField(role)}|${escapeTagField(emotion)}|${escapeTagField(text)}</${tagName}>`;
    // Fast path for standard curly quotes “…” without special tag/quote characters;
    // insertVoiced still enforces O(N) post-assembly parseDialogue + cursor verification over the full message.
    if (
      cand.openQuote === '“' &&
      cand.closeQuote === '”' &&
      !origInner.includes('“') && !origInner.includes('”') && !origInner.includes('<') &&
      !String(role).includes('|') && !String(role).includes('<') && !String(role).includes('&') &&
      !String(emotion).includes('|') && !String(emotion).includes('<') && !String(emotion).includes('&') &&
      !String(text).includes('|') && !String(text).includes('<') && !String(text).includes('&')
    ) {
      return {text: cand.raw + tagOnly, verified: true};
    }
    const preserved = cand.raw + tagOnly;
    const check = parseDialogue(preserved, format);
    if (
      check.length === 1 &&
      check[0].start === 0 &&
      check[0].end === preserved.length &&
      check[0].translation === origInner &&
      check[0].role === role &&
      check[0].text === text
    ) {
      return {text: preserved, verified: true};
    }
  }
  return {text: formatBuiltinLine(format, {translation: origInner, role, emotion, text}), verified: false};
}

/**
 * Validates and builds the replacement string for a matched candidate span.
 * - Original prose (characters, punctuation, newlines, and quotes) is ALWAYS program-held:
 *   any model display-text alteration or unrelated substitution is rejected rather than written into `mes`.
 * - On confirmed same-language built-in path: program constructs spoken text from original prose unless
 *   model text matches prose core + semantic tokens verbatim (allowing ONLY verified performance cues).
 * - On multi-group splits: requires lossless ordered mapping onto exact UTF-16 slices of original prose.
 * - On FREE_FORMAT: appends ONLY validated voice tags after untouched `origRaw` (never raw `row.voiced`).
 * - Every built replacement is roundtrip-verified via `parseDialogue(replacement, format)`.
 */
function buildCandidateReplacement(row, cand, format, options = {}) {
  const origInner = cand ? cand.inner : row.said;
  const origRaw = cand ? cand.raw : row.said;
  const origCore = proseCore(origInner);
  const freeMode = isFreeFormat(format);
  const baseFormat = builtinVoiceFormat(format, false);
  const isBuiltinStandard = baseFormat === DEFAULT_FORMAT;

  // Shorthand `#n ⇒ 角色|情绪` is only accepted on confirmed same-language built-in path (or if 3rd spoken field provided).
  if (row.kind === 'id_shorthand') {
    const {role, emotion, text: spokenHint} = row.shorthand;
    const sameLang = confirmedSameLanguage(role, origInner, format, options);
    if (!sameLang && !spokenHint) return {ok: false, reason: 'shorthand_requires_same_lang'};
    if (!sameLang && spokenHint) {
      if (origCore.length > 0 && spokenCore(spokenHint, origInner).length === 0) {
        return {ok: false, reason: 'truncated_spoken_text'};
      }
      if (sameLangSemanticDrifted(origInner, spokenHint)) {
        return {ok: false, reason: 'numeric_mismatch'};
      }
    }
    const spoken = sameLang ? origInner : spokenHint;
    if (freeMode) {
      const tag = formatBuiltinLine(format, {translation: origInner, role, emotion, text: spoken});
      const out = origRaw + tag;
      if (!verifySingleRoundtrip(out, format, {freeMode: true, origInner, origRaw, role, text: spoken})) {
        return {ok: false, reason: 'roundtrip_failed'};
      }
      return {ok: true, replacement: out, sameLanguageFixed: sameLang, lineCount: 1};
    }
    if (isBuiltinStandard) {
      const built = emitSingleBuiltinStandard(format, cand, row, {role, emotion, text: spoken});
      if (!built.verified && !verifySingleRoundtrip(built.text, format, {freeMode: false, origInner, origRaw, role, text: spoken})) {
        return {ok: false, reason: 'roundtrip_failed'};
      }
      return {ok: true, replacement: built.text, sameLanguageFixed: sameLang, lineCount: 1};
    }
    // Custom non-builtin format: emit via active format template and enforce strict roundtrip verification.
    const customOut = formatExample(format, {译文: origInner, 角色: role, 情绪: emotion, 文本: spoken});
    if (!verifySingleRoundtrip(customOut, format, {freeMode: false, origInner, origRaw, role, text: spoken})) {
      return {ok: false, reason: 'custom_shorthand_incompatible'};
    }
    return {ok: true, replacement: customOut, sameLanguageFixed: sameLang, lineCount: 1};
  }

  const lines = row.parsed;
  if (!lines.length) return {ok: false, reason: 'no_parsed_lines'};
  for (const l of lines) {
    if (!l.role || isPlaceholderRole(l.role) || !String(l.text || '').trim()) {
      return {ok: false, reason: 'missing_fields'};
    }
  }

  const allSameLang = lines.every(l => confirmedSameLanguage(l.role, origInner, format, options));

  // Single line replacement
  if (lines.length === 1) {
    const line = lines[0];
    if (!freeMode && !displayTextMatchesOriginal(line.translation, origInner)) {
      return {ok: false, reason: 'display_mismatch'};
    }
    const lineSpokenCore = spokenCore(line.text, origInner);
    const transCore = proseCore(line.translation);
    const semanticMismatch = !semanticTokensMatch(origInner, line.text);
    const isChineseTruncated = Boolean(
      origCore.length >= 4 &&
      lineSpokenCore.length > 0 &&
      lineSpokenCore.length < origCore.length &&
      chineseText(origInner) &&
      chineseText(line.text, origInner) &&
      origCore.includes(lineSpokenCore) &&
      (origCore.length - lineSpokenCore.length >= 2)
    );

    let spokenText = line.text;
    let sameLanguageFixed = false;
    if (allSameLang) {
      // Program holds full original prose; preserve verified engine cues only when prose core and all semantic tokens match!
      if (isChineseTruncated || lineSpokenCore !== origCore || semanticMismatch) {
        spokenText = restoreSameLangSpoken(origInner, line.text);
        sameLanguageFixed = spokenText !== line.text;
      }
    } else {
      if (origCore.length > 0 && lineSpokenCore.length === 0) {
        return {ok: false, reason: 'truncated_spoken_text'};
      }
      if (sameLangSemanticDrifted(origInner, line.text)) {
        return {ok: false, reason: 'numeric_mismatch'};
      }
      if (isChineseTruncated && (freeMode || transCore === origCore || origCore.includes(transCore))) {
        // Cannot confirm same-language routing: still refuse obvious Chinese half-sentence truncation.
        return {ok: false, reason: 'truncated_spoken_text'};
      }
    }

    if (freeMode) {
      const tag = formatBuiltinLine(format, {translation: origInner, role: line.role, emotion: line.emotion, text: spokenText});
      const out = origRaw + tag;
      if (!verifySingleRoundtrip(out, format, {freeMode: true, origInner, origRaw, role: line.role, text: spokenText})) {
        return {ok: false, reason: 'roundtrip_failed'};
      }
      return {ok: true, replacement: out, sameLanguageFixed, lineCount: 1};
    }
    if (isBuiltinStandard) {
      const built = emitSingleBuiltinStandard(format, cand, row, {role: line.role, emotion: line.emotion, text: spokenText});
      if (!built.verified && !verifySingleRoundtrip(built.text, format, {freeMode: false, origInner, origRaw, role: line.role, text: spokenText})) {
        return {ok: false, reason: 'roundtrip_failed'};
      }
      return {ok: true, replacement: built.text, sameLanguageFixed, lineCount: 1};
    }
    // Custom non-builtin format: substitute verified original display text into the format template.
    const customOut = formatExample(format, {译文: origInner, 角色: line.role, 情绪: line.emotion, 文本: spokenText});
    if (!verifySingleRoundtrip(customOut, format, {freeMode: false, origInner, origRaw, role: line.role, text: spokenText})) {
      return {ok: false, reason: 'custom_format_invalid'};
    }
    return {ok: true, replacement: customOut, sameLanguageFixed, lineCount: 1};
  }

  // Multi-group split (long sentence split into ordered groups): must map losslessly onto exact original slices!
  if (freeMode) {
    const joinedRawSpoken = lines.map(l => l.text).join('');
    if (origCore.length > 0) {
      const joinedSpoken = lines.map(l => spokenCore(l.text, origInner)).join('');
      if (allSameLang && (joinedSpoken !== origCore || !semanticTokensMatch(origInner, joinedRawSpoken))) {
        return {ok: false, reason: 'incomplete_group_spoken_coverage'};
      }
      if (!allSameLang && lines.some(l => spokenCore(l.text, origInner).length === 0)) {
        return {ok: false, reason: 'truncated_group_spoken_text'};
      }
      if (!allSameLang && sameLangSemanticDrifted(origInner, joinedRawSpoken)) {
        return {ok: false, reason: 'numeric_mismatch'};
      }
      if (!allSameLang && lines.every(l => chineseText(l.text, origInner)) && chineseText(origInner)) {
        if (joinedSpoken.length < origCore.length && origCore.includes(joinedSpoken) && origCore.length - joinedSpoken.length >= 2) {
          return {ok: false, reason: 'truncated_group_spoken_text'};
        }
      }
    }
    const tags = lines.map(l => formatBuiltinLine(format, {translation: '', role: l.role, emotion: l.emotion, text: l.text})).join('');
    const out = origRaw + tags;
    if (!verifyMultiRoundtrip(out, format, {freeMode: true, origRaw, lines, groupSpoken: lines.map(l => l.text)})) {
      return {ok: false, reason: 'roundtrip_failed'};
    }
    return {ok: true, replacement: out, sameLanguageFixed: false, lineCount: lines.length};
  }

  const mapped = mapGroupsToOriginalSlices(origInner, lines.map(l => l.translation));
  if (!mapped) {
    return {ok: false, reason: 'lossless_group_map_failed'};
  }
  const {slices, gaps} = mapped;

  let sameLanguageFixed = false;
  const groupSpoken = lines.map((l, idx) => {
    if (!allSameLang) return l.text;
    const gSliceCore = proseCore(slices[idx]);
    const gSpokenCore = spokenCore(l.text, slices[idx]);
    if (gSpokenCore === gSliceCore && semanticTokensMatch(slices[idx], l.text)) return l.text;
    sameLanguageFixed = true;
    return restoreSameLangSpoken(slices[idx], l.text);
  });

  if (!allSameLang && origCore.length > 0 && lines.some((l, idx) => proseCore(slices[idx]).length > 0 && spokenCore(l.text, slices[idx]).length === 0)) {
    return {ok: false, reason: 'truncated_group_spoken_text'};
  }

  if (!allSameLang && sameLangSemanticDrifted(origInner, lines.map(l => l.text).join(''))) {
    return {ok: false, reason: 'numeric_mismatch'};
  }
  if (!allSameLang && origCore.length > 0 && lines.every(l => chineseText(l.text, origInner)) && chineseText(origInner)) {
    const joinedSpoken = lines.map(l => spokenCore(l.text, origInner)).join('');
    if (joinedSpoken.length < origCore.length && origCore.includes(joinedSpoken) && origCore.length - joinedSpoken.length >= 2) {
      return {ok: false, reason: 'truncated_group_spoken_text'};
    }
  }

  if (isBuiltinStandard) {
    const rebuiltWithGaps = slices.map((sl, idx) =>
      formatBuiltinLine(format, {translation: sl, role: lines[idx].role, emotion: lines[idx].emotion, text: groupSpoken[idx]}) + gaps[idx]
    ).join('');
    if (verifyMultiRoundtrip(rebuiltWithGaps, format, {freeMode: false, origRaw, lines, groupSpoken})) {
      return {ok: true, replacement: rebuiltWithGaps, sameLanguageFixed, lineCount: lines.length};
    }
    const rebuiltFallback = slices.map((sl, idx) =>
      formatBuiltinLine(format, {translation: sl + gaps[idx], role: lines[idx].role, emotion: lines[idx].emotion, text: groupSpoken[idx]})
    ).join('');
    if (!verifyMultiRoundtrip(rebuiltFallback, format, {freeMode: false, origRaw, lines, groupSpoken})) {
      return {ok: false, reason: 'roundtrip_failed'};
    }
    return {ok: true, replacement: rebuiltFallback, sameLanguageFixed, lineCount: lines.length};
  }

  const customMulti = slices.map((sl, idx) =>
    formatExample(format, {译文: sl, 角色: lines[idx].role, 情绪: lines[idx].emotion, 文本: groupSpoken[idx]}) + gaps[idx]
  ).join('');
  if (verifyMultiRoundtrip(customMulti, format, {freeMode: false, origRaw, lines, groupSpoken})) {
    return {ok: true, replacement: customMulti, sameLanguageFixed, lineCount: lines.length};
  }
  const customFallback = slices.map((sl, idx) =>
    formatExample(format, {译文: sl + gaps[idx], 角色: lines[idx].role, 情绪: lines[idx].emotion, 文本: groupSpoken[idx]})
  ).join('');
  if (!verifyMultiRoundtrip(customFallback, format, {freeMode: false, origRaw, lines, groupSpoken})) {
    return {ok: false, reason: 'custom_format_invalid'};
  }
  return {ok: true, replacement: customFallback, sameLanguageFixed, lineCount: lines.length};
}

/**
 * Strips existing voiced lines inside `scope` into a clean working copy while recording an exact span map
 * back to `original` so explicit re-voicing can replace newly-voiced spans while preserving omitted old tags.
 */
export function buildRevoiceProjection(message, format = DEFAULT_FORMAT, scope = {}, {knownFormats = []} = {}) {
  const source = String(message ?? '');
  const {contains} = storyScope(source, scope);
  const existing = collectExistingVoicedLines(source, format, knownFormats)
    .filter(l => contains(l.displayStart ?? l.start, l.end));
  if (!existing.length) {
    return {stripped: source, segments: [], existing: []};
  }
  let stripped = '', at = 0;
  const segments = [];
  for (const line of existing) {
    const origStart = line.displayStart ?? line.start;
    const origEnd = line.end;
    if (origStart < at) continue;
    const plainBefore = source.slice(at, origStart);
    if (plainBefore) {
      segments.push({kind: 'plain', origStart: at, origEnd: origStart, stripStart: stripped.length, stripEnd: stripped.length + plainBefore.length});
      stripped += plainBefore;
    }
    // Preserve original displayed quote (including 「」/『』/""/“”) so revoice never alters quote style.
    let cleanQuote;
    if (line.tagOnly) {
      cleanQuote = source.slice(origStart, line.start);
    } else {
      const rawSpan = source.slice(origStart, origEnd);
      const tagIdx = rawSpan.search(/<(?:i-tts|tts)\b/i);
      const leadQuote = tagIdx > 0 ? rawSpan.slice(0, tagIdx) : '';
      cleanQuote = leadQuote && TOP_OPEN_MAP[leadQuote[0]] === leadQuote[leadQuote.length - 1]
        ? leadQuote
        : `“${line.translation}”`;
    }
    const stripStart = stripped.length;
    stripped += cleanQuote;
    segments.push({
      kind: 'voiced',
      origStart,
      origEnd,
      stripStart,
      stripEnd: stripped.length,
      origRaw: source.slice(origStart, origEnd),
      line,
    });
    at = origEnd;
  }
  if (at < source.length) {
    const tail = source.slice(at);
    segments.push({kind: 'plain', origStart: at, origEnd: source.length, stripStart: stripped.length, stripEnd: stripped.length + tail.length});
    stripped += tail;
  }
  return {stripped, segments, existing};
}

/** Maps a [stripStart, stripEnd) offset back onto [origStart, origEnd) in O(log S) using binary search. */
function mapStrippedSpanToOriginal(stripStart, stripEnd, segments) {
  const mapPos = (pos, isEnd) => {
    let lo = 0, hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const seg = segments[mid];
      if (!isEnd) {
        if (pos < seg.stripStart) { hi = mid - 1; continue; }
        if (pos >= seg.stripEnd) { lo = mid + 1; continue; }
        if (seg.kind === 'plain') return seg.origStart + (pos - seg.stripStart);
        return pos === seg.stripStart ? seg.origStart : null;
      }
      if (pos <= seg.stripStart) { hi = mid - 1; continue; }
      if (pos > seg.stripEnd) { lo = mid + 1; continue; }
      if (seg.kind === 'plain') return seg.origStart + (pos - seg.stripStart);
      return pos === seg.stripEnd ? seg.origEnd : null;
    }
    return null;
  };
  const a = mapPos(stripStart, false);
  const b = mapPos(stripEnd, true);
  if (a === null || b === null || b <= a) return null;
  return [a, b];
}

/**
 * Puts each voiced line in place of its line in the reply (preserving original offsets, newlines, excluded blocks,
 * and existing tags). Supports both ID-anchored (#n ⇒ ...) and legacy text-anchored rows, plus safe revoice merging.
 * Returns {text, count, kept, unmatched, rejectedNonDialogue, diagnostics}.
 */
export function insertVoiced(message, reply, format = DEFAULT_FORMAT, scope = {}, options = {}) {
  const source = String(message ?? '');
  const mode = options.mode === 'revoice' ? 'revoice' : 'fill';
  const knownFormats = options.knownFormats || [];

  // In explicit revoice mode with existing voiced lines, work on a stripped projection and map ONLY matched spans back,
  // automatically keeping every omitted/failed old tag intact in `source`!
  let workText = source;
  let projection = null;
  if (mode === 'revoice') {
    const proj = buildRevoiceProjection(source, format, scope, {knownFormats});
    if (proj.existing.length) {
      projection = proj;
      workText = proj.stripped;
    }
  }

  const scoped = storyScope(workText, scope);
  const {contains} = scoped;
  const passedValid = Array.isArray(options.candidates) && !projection && options.candidates.every(c =>
    Number.isInteger(c?.start) && Number.isInteger(c?.end) && workText.slice(c.start, c.end) === c.raw
  );
  const scan = passedValid
    ? {candidates: options.candidates, existing: collectExistingVoicedLines(workText, format, knownFormats).filter(l => contains(l.displayStart ?? l.start, l.end))}
    : scanVoiceCandidates(workText, format, scope, {knownFormats});
  const candidates = scan.candidates;
  const existingInWork = scan.existing || [];

  const {rows, rejectedNonDialogue, invalidRows, explicitEmpty} = parseVoicedReply(reply, format);
  const diagnostics = {
    totalCandidates: candidates.length,
    parsedRows: rows.length,
    invalidRows: invalidRows.length,
    rejectedNonDialogue: 0,
    invalidRejected: 0,
    unresolvedCount: candidates.length,
    allCandidatesResolved: false,
    explicitWholeFloorEmpty: false,
    explicitEmpty,
    displayMismatch: 0,
    numericMismatch: 0,
    roundtripFailed: 0,
    unknownId: 0,
    duplicateId: 0,
    ambiguous: 0,
    truncated: 0,
    unmatched: 0,
    sameLanguageFixed: 0,
  };

  const taken = existingInWork.map(l => [l.displayStart ?? l.start, l.end]);
  let takenMaxEnd = taken.reduce((mx, [, y]) => (y > mx ? y : mx), 0);
  const free = (a, b) => (a >= takenMaxEnd ? true : !taken.some(([x, y]) => a < y && b > x));
  const markTaken = (a, b) => { taken.push([a, b]); if (b > takenMaxEnd) takenMaxEnd = b; };
  const spans = []; // [workStart, workEnd, replacement, candId, lineCount]
  const usedIds = new Set();
  const candById = new Map(candidates.map(c => [c.id, c]));

  // Count how many text-anchored rows share each normalized text (for ambiguity detection).
  const textRowsByKey = new Map();
  for (const r of rows) {
    if (r.kind !== 'text') continue;
    const k = normCompareLoose(r.said);
    textRowsByKey.set(k, (textRowsByKey.get(k) || 0) + 1);
  }
  const candsByExact = new Map();
  const candsByLoose = new Map();
  for (const c of candidates) {
    const ke = normCompare(c.inner);
    const kl = normCompareLoose(c.inner);
    if (!candsByExact.has(ke)) candsByExact.set(ke, []);
    candsByExact.get(ke).push(c);
    if (!candsByLoose.has(kl)) candsByLoose.set(kl, []);
    candsByLoose.get(kl).push(c);
  }

  // Track texts that correspond to quoted candidates (so we never fall back to matching identical narration text).
  const quotedKeySet = new Set([...candsByExact.keys(), ...candsByLoose.keys()]);
  const unquotedBoundaryOk = (text, a, b) => {
    const prev = a > 0 ? text[a - 1] : '';
    const next = b < text.length ? text[b] : '';
    const okPrev = !prev || /[\s\n\r：:，,。！？!?—…“"「『(（]/.test(prev);
    const okNext = !next || /[\s\n\r。！？!?…~～，,、；;)）]/.test(next);
    return okPrev && okNext;
  };
  const overlapsAnyCandidate = (a, b) => candidates.some(c => a < c.end && b > c.start);

  const findUnquotedFallback = (said, from, sameKeyCount) => {
    if (options.allowUnquoted === false) return null;
    const key = normCompareLoose(said);
    if (!key || quotedKeySet.has(key)) return null;
    const tries = [said, said.replace(TRAILING_PUNCT_RE, '')].filter(Boolean);
    for (const needle of tries) {
      const hits = [];
      for (let at = workText.indexOf(needle, 0); at >= 0; at = workText.indexOf(needle, at + 1)) {
        let a = at, b = at + needle.length;
        if (OPEN.includes(workText[a - 1] || '\0') && CLOSE.includes(workText[b] || '\0')) { a--; b++; }
        else if (OPEN.includes(workText[a - 1] || '\0') && CLOSE.includes(workText[b + 1] || '\0') && /[。！？!?…~～，,]/.test(workText[b])) { a--; b += 2; }
        if (isFreeFormat(format)) {
          const tail = /^\s*[（(][^()（）\n]{1,2000}[）)]/.exec(workText.slice(b));
          if (tail) b += tail[0].length;
        }
        if (!contains(a, b) || !free(a, b) || overlapsAnyCandidate(a, b)) continue;
        if (!unquotedBoundaryOk(workText, a, b)) continue;
        hits.push([a, b]);
      }
      if (!hits.length) continue;
      // Refuse ambiguous guessing when multiple unquoted occurrences exist and row count < hit count.
      if (hits.length > 1 && sameKeyCount < hits.length) {
        diagnostics.ambiguous++;
        return null;
      }
      return hits.find(([a]) => a >= from) || hits[0];
    }
    return null;
  };

  let cursor = 0;
  for (const row of rows) {
    if (row.kind === 'id' || row.kind === 'id_shorthand') {
      const cand = candById.get(row.id);
      if (!cand) { diagnostics.unknownId++; diagnostics.unmatched++; continue; }
      if (usedIds.has(cand.id) || !free(cand.start, cand.end)) { diagnostics.duplicateId++; diagnostics.unmatched++; continue; }
      const built = buildCandidateReplacement(row, cand, format, options);
      if (!built.ok) {
        if (/truncat|coverage/.test(built.reason)) diagnostics.truncated++;
        if (/display_mismatch|lossless_group_map_failed/.test(built.reason)) diagnostics.displayMismatch++;
        if (built.reason === 'numeric_mismatch') diagnostics.numericMismatch++;
        if (/roundtrip|custom_shorthand|custom_format/.test(built.reason)) diagnostics.roundtripFailed++;
        diagnostics.unmatched++;
        continue;
      }
      if (built.sameLanguageFixed) diagnostics.sameLanguageFixed++;
      usedIds.add(cand.id);
      markTaken(cand.start, cand.end);
      spans.push([cand.start, cand.end, built.replacement, cand.id, built.lineCount || 1]);
      if (cand.start >= cursor) cursor = cand.end;
      continue;
    }

    // Legacy text-anchored row: priority 1 = match full quoted candidates (exact normalized, then punctuation-trimmed).
    const keyExact = normCompare(row.said);
    const keyLoose = normCompareLoose(row.said);
    const matchingCands = (candsByExact.get(keyExact) || candsByLoose.get(keyLoose) || [])
      .filter(c => !usedIds.has(c.id) && free(c.start, c.end));

    if (matchingCands.length > 0) {
      // Count remaining text rows for this key vs remaining unvoiced matching candidates.
      const rowTotalForKey = textRowsByKey.get(keyLoose) || 1;
      const totalCandsForKey = (candsByExact.get(keyExact) || candsByLoose.get(keyLoose) || []).length;
      if (totalCandsForKey > 1 && rowTotalForKey < totalCandsForKey) {
        diagnostics.ambiguous++;
        diagnostics.unmatched++;
        continue;
      }
      const picked = matchingCands.find(c => c.start >= cursor) || matchingCands[0];
      const built = buildCandidateReplacement(row, picked, format, options);
      if (!built.ok) {
        if (/truncat|coverage/.test(built.reason)) diagnostics.truncated++;
        if (/display_mismatch|lossless_group_map_failed/.test(built.reason)) diagnostics.displayMismatch++;
        if (built.reason === 'numeric_mismatch') diagnostics.numericMismatch++;
        if (/roundtrip|custom_shorthand|custom_format/.test(built.reason)) diagnostics.roundtripFailed++;
        diagnostics.unmatched++;
        continue;
      }
      if (built.sameLanguageFixed) diagnostics.sameLanguageFixed++;
      usedIds.add(picked.id);
      markTaken(picked.start, picked.end);
      spans.push([picked.start, picked.end, built.replacement, picked.id, built.lineCount || 1]);
      if (picked.start >= cursor) cursor = picked.end;
      continue;
    }

    // Priority 2: safe unquoted fallback (strictly outside quoted candidates & existing voiced spans).
    const fallbackSpan = findUnquotedFallback(row.said, cursor, textRowsByKey.get(keyLoose) || 1);
    if (!fallbackSpan) {
      diagnostics.unmatched++;
      continue;
    }
    const pseudoCand = {
      id: null,
      start: fallbackSpan[0],
      end: fallbackSpan[1],
      raw: workText.slice(fallbackSpan[0], fallbackSpan[1]),
      inner: workText.slice(fallbackSpan[0], fallbackSpan[1]).replace(new RegExp(`^[${OPEN}]+|[${CLOSE}]+$`, 'g'), ''),
      hasNewline: /\r?\n/.test(workText.slice(fallbackSpan[0], fallbackSpan[1])),
    };
    const built = buildCandidateReplacement(row, pseudoCand, format, options);
    if (!built.ok) {
      if (/truncat|coverage/.test(built.reason)) diagnostics.truncated++;
      if (/display_mismatch|lossless_group_map_failed/.test(built.reason)) diagnostics.displayMismatch++;
      if (built.reason === 'numeric_mismatch') diagnostics.numericMismatch++;
      if (/roundtrip|custom_shorthand|custom_format/.test(built.reason)) diagnostics.roundtripFailed++;
      diagnostics.unmatched++;
      continue;
    }
    if (built.sameLanguageFixed) diagnostics.sameLanguageFixed++;
    markTaken(fallbackSpan[0], fallbackSpan[1]);
    spans.push([fallbackSpan[0], fallbackSpan[1], built.replacement, null, built.lineCount || 1]);
    if (fallbackSpan[0] >= cursor) cursor = fallbackSpan[1];
  }

  // Reconcile non-dialogue rejections strictly against this request's candidate set so unknown, duplicate,
  // conflicting, or incomplete rejections can never mark a floor settled while unresolved candidates remain.
  const validRejectedIds = new Set();
  let invalidRejectedCount = 0;
  for (const rej of rejectedNonDialogue) {
    if (Number.isInteger(rej.id)) {
      const cand = candById.get(rej.id);
      if (!cand) {
        diagnostics.unknownId++;
        invalidRejectedCount++;
        continue;
      }
      if (usedIds.has(cand.id) || validRejectedIds.has(cand.id)) {
        diagnostics.duplicateId++;
        invalidRejectedCount++;
        continue;
      }
      validRejectedIds.add(cand.id);
      continue;
    }
    const kExact = normCompare(rej.said);
    const kLoose = normCompareLoose(rej.said);
    const matches = (candsByExact.get(kExact) || candsByLoose.get(kLoose) || [])
      .filter(c => !usedIds.has(c.id) && !validRejectedIds.has(c.id) && free(c.start, c.end));
    if (matches.length === 1) {
      validRejectedIds.add(matches[0].id);
    } else {
      if (matches.length > 1) diagnostics.ambiguous++;
      invalidRejectedCount++;
    }
  }
  if (invalidRejectedCount > 0) diagnostics.unmatched += invalidRejectedCount;
  // Map spans back onto original `source` FIRST so only mapped + roundtrip-verified spans count toward resolution!
  let mappedSpans = spans;
  if (projection) {
    mappedSpans = [];
    for (const [wa, wb, replacement, candId, lineCount] of spans) {
      const mapped = mapStrippedSpanToOriginal(wa, wb, projection.segments);
      if (!mapped) {
        if (candId !== null) usedIds.delete(candId);
        diagnostics.unmatched++;
        continue;
      }
      mappedSpans.push([mapped[0], mapped[1], replacement, candId, lineCount]);
    }
  }

  const assembleNonOverlapping = list => {
    const ordered = list.slice().sort((x, y) => x[0] - y[0]);
    let out = '', at = 0;
    const accepted = [];
    const dropped = [];
    for (const item of ordered) {
      const [a, b, voiced, candId, lineCount] = item;
      if (a < at) { dropped.push(item); continue; }
      const newStart = out.length + (a - at);
      out += source.slice(at, a) + voiced;
      const newEnd = out.length;
      at = b;
      accepted.push({a, b, voiced, candId, lineCount, newStart, newEnd});
    }
    return {text: out + source.slice(at), accepted, dropped};
  };

  let assembly = assembleNonOverlapping(mappedSpans);
  for (const item of assembly.dropped) {
    if (item[3] !== null) usedIds.delete(item[3]);
    diagnostics.unmatched++;
  }

  // Post-assembly O(N+M) cursor roundtrip check in context: verify every applied span parses cleanly under `format`!
  if (assembly.accepted.length) {
    let parsedAfter = [];
    try { parsedAfter = parseDialogue(assembly.text, format); } catch { parsedAfter = []; }
    const {verified, failedItems} = verifyAssembledSpansCursor(assembly.accepted, parsedAfter, {freeMode: isFreeFormat(format)});
    if (failedItems.length) {
      for (const item of failedItems) {
        if (item.candId !== null) usedIds.delete(item.candId);
        diagnostics.roundtripFailed++;
        diagnostics.unmatched++;
      }
      assembly = assembleNonOverlapping(verified);
    }
  }

  const appliedIds = new Set(assembly.accepted.map(x => x.candId).filter(id => id !== null));
  let kept = existingInWork.length;
  if (projection) {
    const replacedOldCount = countReplacedVoicedSegmentsCursor(assembly.accepted, projection.segments);
    kept = Math.max(0, projection.existing.length - replacedOldCount);
  }

  const unresolvedCount = candidates.filter(c => !appliedIds.has(c.id) && !validRejectedIds.has(c.id)).length;
  const explicitWholeFloorEmpty = Boolean(
    explicitEmpty &&
    rows.length === 0 &&
    rejectedNonDialogue.length === 0 &&
    invalidRows.length === 0 &&
    diagnostics.unmatched === 0
  );
  const allCandidatesResolved = candidates.length > 0
    ? (
        unresolvedCount === 0 &&
        invalidRejectedCount === 0 &&
        diagnostics.invalidRows === 0 &&
        diagnostics.roundtripFailed === 0 &&
        diagnostics.unmatched === 0 &&
        (appliedIds.size + validRejectedIds.size === candidates.length)
      )
    : (explicitWholeFloorEmpty || (diagnostics.invalidRows === 0 && diagnostics.roundtripFailed === 0 && diagnostics.unmatched === 0 && rows.length === 0));
  diagnostics.rejectedNonDialogue = validRejectedIds.size;
  diagnostics.invalidRejected = invalidRejectedCount;
  diagnostics.unresolvedCount = unresolvedCount;
  diagnostics.explicitWholeFloorEmpty = explicitWholeFloorEmpty;
  diagnostics.allCandidatesResolved = allCandidatesResolved;

  if (!assembly.accepted.length) {
    return {
      text: source,
      count: 0,
      kept,
      unmatched: diagnostics.unmatched,
      rejectedNonDialogue: diagnostics.rejectedNonDialogue,
      diagnostics,
    };
  }
  return {
    text: assembly.text,
    count: assembly.accepted.length,
    kept,
    unmatched: diagnostics.unmatched,
    rejectedNonDialogue: diagnostics.rejectedNonDialogue,
    diagnostics,
  };
}

// ---------- 回复后单独 / 合并标注 BGM 与音效 ----------
const AUDIO_HEADER = /^[ \t]*[【\[]音效与配乐[】\]][ \t]*/m;
const NEXT_SECTION = /^[ \t]*[【\[](?!音效与配乐)[^】\]\n]{1,12}[】\]][ \t]*$/m;
const AUDIO_TAG_RE = /<(bgm|ambience|sfx)\b[^>]*>[^<>]{0,300}?<\/\1\s*>/gi;
const START_ANCHOR = /^(?:开头|开场|正文开头|段首|开始|场景开始|全程|整段|本楼|开篇)$/;

/** Builds the instruction block for post-reply BGM and/or sound-effect tagging. */
export function audioPlanRule({soundRule = '', bgmRule = ''} = {}) {
  const parts = [String(bgmRule || '').trim(), String(soundRule || '').trim()].filter(Boolean);
  if (!parts.length) return '';
  const hasBgm = !!String(bgmRule || '').trim(), hasSound = !!String(soundRule || '').trim();
  const formatLines = [
    '【单独标注音效与配乐】',
    '上面这段正文已经写好了。不改正文、不续写，只按上面的规则标出合适的标签：',
    hasBgm ? '· 背景音乐：单独写一行 <bgm>歌名 - 歌手</bgm>（不需要换歌就不写）。' : '',
    hasSound ? '· 开场氛围音：单独写一行 <ambience>名字</ambience>（或 <ambience>停</ambience>；场景没变就不写）。' : '',
    hasSound ? `· 剧情中的音效或换场景氛围音：每条写一行「正文里紧挨着的一小段原话 ${VOICE_ARROW} <sfx>名字</sfx>」（力度明显可写 <sfx>名字|轻</sfx> 或 <sfx>名字|重</sfx>，原话一字不差，用来定位插入位置）。` : '',
    '· 不需要加任何标签就只写「无」。只输出标签行，不要解释。',
  ].filter(Boolean).join('\n');
  return [...parts, formatLines].join('\n\n');
}

/** Standalone post-reply request when only BGM and/or Sounds are planned (without voice or pictures). */
export function audioPlanRequest({rule = '', soundRule = '', bgmRule = '', message, before = [], scope = {}, body = voicePlanBody(message, scope)}) {
  const promptRule = String(rule || '').trim() || audioPlanRule({soundRule, bgmRule});
  if (!promptRule) throw Error('没有开启需要标注的背景音乐或音效');
  if (!body.length) throw Error('正文范围内没有可标注的文字');
  return [{role: 'system', content: promptRule}, {role: 'user', content: `${story(body.text, before)}\n\n（只输出音效与配乐标签行，没有就输出「无」。）`}];
}

/** Appends the 【音效与配乐】 task onto an existing post-reply request (voice, pictures, or combined). */
export function withAudio(prompt, rule) {
  if (!rule) return prompt;
  const [system, user, ...rest] = prompt;
  return [
    {...system, content: `${system.content}\n\n${rule}\n\n【这次还要顺手标注音效与配乐】上面要输出的都写完以后，另起一行写「【音效与配乐】」，下面按【单独标注音效与配乐】的格式写；不需要就在「【音效与配乐】」下面只写「无」。`},
    {...user, content: `${user.content}\n（别忘了在最后加上「【音效与配乐】」那一段。）`},
    ...rest,
  ];
}

/** Splits 「【音效与配乐】」 out of a combined reply: returns {rest, audio}. */
export function audioSection(reply) {
  const text = String(reply ?? ''), at = text.search(AUDIO_HEADER);
  if (at < 0) return {rest: text, audio: ''};
  const tail = text.slice(at).replace(AUDIO_HEADER, '');
  const end = tail.search(NEXT_SECTION);
  const body = (end < 0 ? tail : tail.slice(0, end)).trim();
  const rest = (text.slice(0, at) + (end < 0 ? '' : '\n' + tail.slice(end))).trim();
  if (!body || /^无[。.]?$/.test(body)) return {rest, audio: ''};
  return {rest, audio: body};
}

function validAudioTags(raw, {allowBgm = true, allowSounds = true} = {}) {
  const out = [];
  for (const m of String(raw ?? '').matchAll(AUDIO_TAG_RE)) {
    const full = m[0], kind = m[1].toLowerCase();
    if (kind === 'bgm') {
      if (allowBgm && parseBgm(full).length) out.push({kind, tag: full});
    } else if (allowSounds && parseSounds(full).length) {
      out.push({kind, tag: full});
    }
  }
  return out;
}

/**
 * Inserts planned <bgm>, <ambience>, and <sfx> tags into `message` without altering prose.
 * - <bgm> and unanchored <ambience> go cleanly at the start of the first story range.
 * - Anchored lines (`原句 ⇒ <sfx>...</sfx>`) insert right after the matched phrase inside storyScope.
 * Returns {text, bgm, sounds, count}.
 */
export function insertAudio(message, section, scope = {}, {allowBgm = true, allowSounds = true} = {}) {
  const source = String(message ?? ''), raw = String(section ?? '').trim();
  if (!raw || /^无[。.]?$/.test(raw)) return {text: source, bgm: 0, sounds: 0, count: 0};
  const scoped = storyScope(source, scope);
  const {contains, ranges} = scoped;
  const firstPos = (() => {
    for (const [a, b] of ranges || [[0, source.length]]) {
      const seg = source.slice(a, b);
      const lead = seg.match(/^\s*/)?.[0]?.length || 0;
      if (a + lead < b) return a + lead;
    }
    return 0;
  })();
  const hadBgm = parseBgm(source).length > 0;
  let bgmAdded = 0, soundAdded = 0, cursor = firstPos;
  const headTags = [], inserts = [];

  const findAnchor = (anchor, from) => {
    const clean = anchor.replace(new RegExp(`^[${OPEN}]+|[${CLOSE}]+$`, 'g'), '').trim();
    if (!clean) return -1;
    const tries = [clean, clean.replace(/[。！？!?…~～，,、]+$/, '')];
    if (clean.length > 14) tries.push(clean.slice(-12), clean.slice(0, 12));
    for (const needle of tries) {
      if (!needle || needle.length < 2) continue;
      for (let at = source.indexOf(needle, from); at >= 0; at = source.indexOf(needle, at + 1)) {
        let end = at + needle.length;
        if (/[。！？!?…~～，,、”"」』]/.test(source[end] || '')) end++;
        if (contains(at, end)) return end;
      }
    }
    return -1;
  };

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^无[。.]?$/.test(trimmed)) continue;
    const arrow = trimmed.match(/^\s*(?:[-*•·]|\d+[.、)）])?\s*(.+?)\s*(?:⇒|=>|→|➡)\s*(.+?)\s*$/);
    const anchor = arrow ? arrow[1].trim() : '';
    const tags = validAudioTags(arrow ? arrow[2] : trimmed, {allowBgm: allowBgm && !hadBgm && bgmAdded === 0, allowSounds});
    if (!tags.length) continue;
    const atStart = !anchor || START_ANCHOR.test(anchor);
    const matchedPos = atStart ? -1 : (findAnchor(anchor, cursor) >= 0 ? findAnchor(anchor, cursor) : findAnchor(anchor, 0));
    const bucket = [];
    for (const item of tags) {
      if (item.kind === 'bgm') {
        if (hadBgm || bgmAdded >= 1) continue;
        bgmAdded++;
        headTags.push(item.tag);
      } else if (item.kind === 'ambience') {
        if (matchedPos >= 0) bucket.push(item.tag);
        else headTags.push(item.tag);
        soundAdded++;
      } else {
        if (matchedPos >= 0) { bucket.push(item.tag); soundAdded++; }
      }
    }
    if (bucket.length && matchedPos >= 0) {
      inserts.push([matchedPos, bucket.join('')]);
      if (matchedPos >= cursor) cursor = matchedPos;
    }
  }

  if (!headTags.length && !inserts.length) return {text: source, bgm: 0, sounds: 0, count: 0};
  const all = [...(headTags.length ? [[firstPos, headTags.join('') + '\n']] : []), ...inserts]
    .sort((a, b) => a[0] - b[0]);
  let out = '', at = 0;
  for (const [pos, text] of all) { out += source.slice(at, pos) + text; at = pos; }
  return {text: out + source.slice(at), bgm: bgmAdded, sounds: soundAdded, count: bgmAdded + soundAdded};
}

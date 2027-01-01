// 记忆: a long memory for each phone chat (private or group), in the way of 剧情剪辑台 (BakemonoMemory). The last few
// dozen messages always go to the model as they are; older ones are written up in layers, each kept in this browser:
//   level 0  聊天摘要   one batch of older messages (dates, who said what, promises, gifts, feelings)
//   level 1  阶段总结   several 摘要 merged
//   level 2+ 长期总览   several 阶段总结 (or 总览) merged again, as many levels as it takes
// A node covered by a higher one is not sent again: the model gets the uncovered nodes (the roots), oldest first.
// On top of that, 想起来的旧聊天: older messages cut into small pieces and searched with the latest messages, so the
// exact words of a long-gone moment can come back. Searching is local (BM25 over Chinese two-character pieces, as in
// 剧情剪辑台) and, with a 向量模型 set up, mixed with embedding similarity.
// No DOM, storage or network here: the plans, the prompts, the parsers, the search and the texts sent to the model.
import {promptText, promptOn} from './prompt-rules.js';
import {messageLine} from './chat.js';
import {formatStoryStamp} from './prompt-time.js';
import {filterTextForAudience} from './story/temporal/audience-filter.js';
import {MEMORY_LIMITS, defaultMemory, normalizeMemory, clampMemoryCount as count} from './memory-settings.js';
export {MEMORY_LIMITS, defaultMemory, normalizeMemory};
/** Extension prompts of memory plugins the phone knows by name (any other can be picked by hand). */
export const STORY_MEMORY = Object.freeze({bakemono_memory: '剧情剪辑台', '1_memory': '酒馆总结', '2_floating_prompt': '作者注释', '3_vectors': '向量存储（聊天）', '4_vectors_data_bank': '向量存储（资料库）', chromadb: '智能上下文', DEPTH_PROMPT: '角色备注'});
export const STORY_DELIVERY_STATUS = Object.freeze({OK: 'ok', EMPTY: 'empty', UNAVAILABLE: 'unavailable', ERROR: 'error'});

const BAKEMONO_OWNED_KEYS = new Set(['bakemono_memory', 'bakemono_memory_facts']);
// Production & legacy 剧情剪辑台 paired wrappers:
// - current modular XML:      <剧情记忆>...</剧情记忆> (and nested <当前场景>/<持续事实>/<相关经历>/<历史原文>/<未决事项>)
// - legacy default template:  【剧情剪辑台：长期剧情记忆】...【剧情剪辑台：长期剧情记忆结束】
// - legacy facts wrapper:     【剧情剪辑台：当前局面】...【剧情剪辑台：当前局面结束】
// - legacy/alternate variants:【剧情剪辑台：长期剧情记忆开始】/【剧情剪辑台：长期记忆与事实开始】...结束】
const XML_STORY_MEMORY_PAIRED_RE = /<剧情记忆(?:\s[^>]*)?>[\s\S]*?<\/剧情记忆\s*>/g;
const XML_STORY_MODULE_PAIRED_RE = /<(当前场景|持续事实|相关经历|历史原文|未决事项)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/g;
const XML_STORY_UNCLOSED_OPEN_RE = /^<(?:剧情记忆|当前场景|持续事实|相关经历|历史原文|未决事项)(?:\s[^>]*)?>\s*$/;
const XML_STORY_CLOSE_ONLY_RE = /^<\/(?:剧情记忆|当前场景|持续事实|相关经历|历史原文|未决事项)\s*>\s*$/;
const BAKEMONO_PAIRED_BLOCK_RE = /【剧情剪辑台[：:]([^】\n]{1,24}?)(?:开始)?】[\s\S]*?【剧情剪辑台[：:]\1结束】/g;
const BAKEMONO_GENERIC_PAIRED_RE = /【剧情剪辑台[：:][^】\n]{1,24}】(?:(?!【剧情剪辑台[：:])[\s\S])*?【剧情剪辑台[：:][^】\n]{1,24}结束】/g;
const BAKEMONO_UNCLOSED_OPEN_RE = /^【剧情剪辑台[：:][^】\n]{1,28}】\s*$/;
const BAKEMONO_CLOSE_ONLY_RE = /^【剧情剪辑台[：:][^】\n]{1,28}结束】\s*$/;
const BAKEMONO_TAG_BLOCK_RE = /<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi;
const BAKEMONO_DETAILS_BLOCK_RE = /<details\b[^>]*>\s*<summary[^>]*>[\s\S]*?(?:剧情摘要|剧集终了|剧情剪辑台)[\s\S]*?<\/details\s*>/gi;
const FOURTH_WALL_BLOCK_RE = /(?:^|\n)\s*(?:➤\s*[^\n]*第四面墙[\s\S]*?(?=\n\s*(?:➤|##|【|<\/?(?:剧情记忆|当前场景|持续事实|相关经历|历史原文|未决事项))|$)|\*?[^\n]*第四面墙[^\n]*\*?)/g;
const BAKEMONO_EXCLUSIVE_HEADING_RE = /^#{1,3}\s*(?:长期总览|普通剧情摘要|向量召回记忆|剧情脉络|剧情事实与状态|剧情事实|主线与伏笔|主线与关系脉络|当前在场与近况|此前发生的事件|经历之间的联系|剧情摘要|近期隐藏楼层动态[^\n]*)\s*$/;
const BAKEMONO_AMBIGUOUS_HEADING_RE = /^#{1,3}\s*(?:阶段总结|当前局面|其他相关)\s*$/;
const OMNISCIENT_HEADING_RE = /^#{1,3}\s*(?:长期总览|阶段总结|普通剧情摘要|向量召回记忆|剧情脉络|剧情事实与状态|剧情事实|主线与伏笔|主线与关系脉络|当前在场与近况|此前发生的事件|经历之间的联系|剧情摘要|当前局面|其他相关|近期隐藏楼层动态[^\n]*)\s*$/;
const BAKEMONO_BODY_LINE_RE = /^(?:[-*•·]\s+|(?:\d{1,2})[.)、]\s+|(?:人物|物品|地点|线索|关系|设定|便签)\s+\S+[：:]|当前场景帧[：:]|主线[：:]|弧线[：:]|信息差[：:]|以下内容是已经压缩整理过的剧情记忆|第\s*\d+\s*[-–—~至到]?\s*\d*\s*楼|【(?:第\d+日|☆|👑|剧集终了|剧情摘要)|➤\s*)/;
const EXTERNAL_CARD_OR_LORE_RE = /(?:是(?:一位|一名|一个)|(?:性格|外貌|身世|背景|职业|年龄|设定|世界观)[：:，, ]|以[^，,。！？!?\n]{1,12}闻名|常年在|每年[^，,。！？!?\n]{1,8}(?:都会|举办)|请扮演|角色设定|世界书)/;
const NON_BAKEMONO_OUTER_HEADER_RE = /^【(?!剧情剪辑台|只有|秘密|推测|自述|传闻|已推翻|声称|猜测)[^】\n]{1,28}】/;
const PRESERVED_PLACEHOLDER_RE = /^__ST_(?:TP_BLOCK|KEPT_PRESET)_\d+__$/;
const OMNISCIENT_META_BLOCK_RE = /(?:第四面墙|上帝视角|全知视角|仅GM可见|幕后真相|剧透备忘|【机密世界书】)/;
const SPEAKER_PREFIX_RE = /^([^:：\n]{1,32})[：:]\s*([\s\S]*)$/;

function decodeStoryMemoryEntities(text = '') {
  return String(text || '')
    .replace(/&lt;(\/?history_excerpt\b[^&>\n]*?)&gt;/gi, '')
    .replace(/&lt;(\/?(?:history_excerpt|剧情记忆|当前场景|持续事实|相关经历|历史原文|未决事项)(?=[\s>/]|$))/gi, '<$1')
    .replace(/&#x3010;(剧情剪辑台[：:])/g, '【$1')
    .replace(/&#x2d;(\s*来源[：:])/g, '-$1')
    .replace(/&#x23;(#\s*(?:向量召回记忆|普通剧情摘要|阶段总结|剧情事实|主线与伏笔))/g, '#$1')
    .replace(/&((?:amp;)*)amp;(lt|#x3010|#x2d|#x23);/gi, '&$1$2;');
}

/**
 * Strips omniscient 剧情剪辑台 / `<bakemono>` / fourth-wall blocks from raw text regardless of whether
 * current `extensionPrompts` still match historical snapshots:
 * - Paired blocks (`【剧情剪辑台：长期剧情记忆】...结束】`, `【剧情剪辑台：当前局面】...结束】`, etc.)
 *   are stripped strictly between their own start and end markers so outer text is never swallowed.
 * - Unclosed legacy templates (`legacyInjectionTemplate`) and standalone omniscient markdown sections
 *   are stripped across blank lines until an explicit non-Bakemono outer header, kept preset, or end of message.
 */
export function stripBakemonoAndFourthWallBlocks(text = '', {keptPresetTexts = []} = {}) {
  const raw = decodeStoryMemoryEntities(String(text || ''));
  if (!raw) return {text: '', strippedBakemono: false};
  let strippedBakemono = false;

  // Protect explicitly user-kept preset entries before stripping unclosed blocks.
  const presetTokens = new Map();
  let presetSeq = 0;
  let working = raw;
  const sortedPresets = [...new Set((Array.isArray(keptPresetTexts) ? keptPresetTexts : []).map(t => String(t || '').trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  for (const presetText of sortedPresets) {
    if (working.includes(presetText)) {
      const tok = `__ST_KEPT_PRESET_${++presetSeq}__`;
      presetTokens.set(tok, presetText);
      working = working.split(presetText).join(`\n\n${tok}\n\n`);
    }
  }

  let cleaned = working
    .replace(XML_STORY_MEMORY_PAIRED_RE, () => { strippedBakemono = true; return ''; })
    .replace(XML_STORY_MODULE_PAIRED_RE, () => { strippedBakemono = true; return ''; })
    .replace(BAKEMONO_PAIRED_BLOCK_RE, () => { strippedBakemono = true; return ''; })
    .replace(BAKEMONO_GENERIC_PAIRED_RE, () => { strippedBakemono = true; return ''; })
    .replace(BAKEMONO_TAG_BLOCK_RE, () => { strippedBakemono = true; return ''; })
    .replace(BAKEMONO_DETAILS_BLOCK_RE, () => { strippedBakemono = true; return ''; })
    .replace(FOURTH_WALL_BLOCK_RE, () => { strippedBakemono = true; return ''; });

  // Strip unclosed legacy `【剧情剪辑台：...】` blocks and standalone omniscient markdown sections
  // across internal blank lines without swallowing outer character cards, world info entries with
  // matching generic headings (`## 当前局面`), non-Bakemono outer headers, or kept presets.
  const lines = cleaned.split(/\r?\n/);
  const looksLikeBakemonoSectionBody = startIdx => {
    for (let j = startIdx + 1; j < lines.length && j <= startIdx + 8; j++) {
      const nextTrim = lines[j].trim();
      if (!nextTrim) continue;
      if (BAKEMONO_BODY_LINE_RE.test(nextTrim) || BAKEMONO_EXCLUSIVE_HEADING_RE.test(nextTrim) || BAKEMONO_AMBIGUOUS_HEADING_RE.test(nextTrim)) {
        return true;
      }
      return false;
    }
    return false;
  };
  const isExternalPlainParagraph = startIdx => {
    const paraLines = [];
    for (let j = startIdx; j < lines.length; j++) {
      const t = lines[j].trim();
      if (!t) break;
      paraLines.push(t);
    }
    if (!paraLines.length) return false;
    if (paraLines.some(l => BAKEMONO_BODY_LINE_RE.test(l) || BAKEMONO_EXCLUSIVE_HEADING_RE.test(l) || BAKEMONO_AMBIGUOUS_HEADING_RE.test(l) || BAKEMONO_UNCLOSED_OPEN_RE.test(l) || BAKEMONO_CLOSE_ONLY_RE.test(l))) {
      return false;
    }
    const joined = paraLines.join('\n');
    if (EXTERNAL_CARD_OR_LORE_RE.test(joined)) return true;
    // Multi-line prose paragraph after a blank line with zero Bakemono structural cues belongs to outer card/lore.
    if (paraLines.length >= 2 && !/(?:严禁告知|瞒着|隐瞒|密匣|暗格|秘密|第四面墙)/.test(joined)) return true;
    return false;
  };

  const keptLines = [];
  let skippingUnclosed = false;
  let sawBlankInUnclosed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (BAKEMONO_CLOSE_ONLY_RE.test(trimmed) || XML_STORY_CLOSE_ONLY_RE.test(trimmed)) {
      strippedBakemono = true;
      skippingUnclosed = false;
      sawBlankInUnclosed = false;
      continue;
    }
    if (BAKEMONO_UNCLOSED_OPEN_RE.test(trimmed) || XML_STORY_UNCLOSED_OPEN_RE.test(trimmed) || BAKEMONO_EXCLUSIVE_HEADING_RE.test(trimmed)) {
      strippedBakemono = true;
      skippingUnclosed = true;
      sawBlankInUnclosed = false;
      continue;
    }
    if (BAKEMONO_AMBIGUOUS_HEADING_RE.test(trimmed)) {
      if (skippingUnclosed || looksLikeBakemonoSectionBody(i)) {
        strippedBakemono = true;
        skippingUnclosed = true;
        sawBlankInUnclosed = false;
        continue;
      }
      // Standalone world-info entry using a generic heading like `## 当前局面` with normal prose body: preserve!
      keptLines.push(line);
      continue;
    }
    if (skippingUnclosed) {
      if (!trimmed) {
        sawBlankInUnclosed = true;
        continue;
      }
      if (PRESERVED_PLACEHOLDER_RE.test(trimmed)
        || NON_BAKEMONO_OUTER_HEADER_RE.test(trimmed)
        || (/^#{1,3}\s+/.test(trimmed) && !OMNISCIENT_HEADING_RE.test(trimmed))
        || (sawBlankInUnclosed && isExternalPlainParagraph(i))) {
        skippingUnclosed = false;
        sawBlankInUnclosed = false;
        keptLines.push(line);
        continue;
      }
      sawBlankInUnclosed = false;
      continue;
    }
    keptLines.push(line);
  }
  cleaned = keptLines.join('\n');
  for (const [tok, val] of presetTokens.entries()) {
    cleaned = cleaned.split(tok).join(val);
  }
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  return {text: cleaned, strippedBakemono};
}

/**
 * Conservatively filters a third-party memory prompt (`1_memory`, `3_vectors`, `chromadb`, etc.)
 * line-by-line for a restricted audience: removes embedded `<bakemono>`/fourth-wall blocks, drops
 * secret/excluded lines, preserves legitimate public/known lines, and fails closed on error.
 */
export function filterThirdPartyMemoryTextForAudience(text = '', audience = null, peopleInfo = null) {
  const raw = String(text || '');
  if (!raw) return '';
  if (!audience || audience.mode === 'omniscient') return raw.trim();
  try {
    const {text: withoutBakemono} = stripBakemonoAndFourthWallBlocks(raw);
    const plain = withoutBakemono.replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (!plain) return '';
    const lines = plain.split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) { out.push(''); continue; }
      if (OMNISCIENT_META_BLOCK_RE.test(trimmed)) continue;
      const res = filterTextForAudience(trimmed, audience, peopleInfo);
      if (res.allowed && String(res.text || '').trim()) {
        out.push(String(res.text).trim());
      }
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return '';
  }
}

/** Filters recent mainline story lines (`[{name, text, ...}]`) for a cross-App audience without mutating input (fail-closed). */
export function filterStoryLinesForAudience(lines = [], audience = null, peopleInfo = null) {
  if (!Array.isArray(lines) || !lines.length || !audience || audience.mode === 'omniscient') return lines;
  try {
    const out = [];
    for (const entry of lines) {
      if (!entry) continue;
      const {text: cleanText} = stripBakemonoAndFourthWallBlocks(String(entry.text || ''));
      if (!cleanText) continue;
      const res = filterTextForAudience(cleanText, audience, peopleInfo, {speaker: String(entry.name || '')});
      if (!res.allowed || !String(res.text || '').trim()) continue;
      out.push((res.redacted || res.text !== entry.text) ? {...entry, text: res.text} : entry);
    }
    return out;
  } catch {
    return [];
  }
}

function filterSystemParagraphForAudience(paragraph, audience, peopleInfo, keptPresetNormSet) {
  const trimmed = String(paragraph || '').trim();
  if (!trimmed) return '';
  if (keptPresetNormSet.has(trimmed) && !OMNISCIENT_META_BLOCK_RE.test(trimmed)) {
    return trimmed;
  }
  const lines = trimmed.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (OMNISCIENT_META_BLOCK_RE.test(t)) continue;
    if (keptPresetNormSet.has(t)) { out.push(t); continue; }
    const res = filterTextForAudience(t, audience, peopleInfo);
    if (res.allowed && String(res.text || '').trim()) out.push(String(res.text).trim());
  }
  return out.join('\n').trim();
}

/**
 * Source-aware audience scoping for exact-mode saved prompts (`[{role, content}]`).
 * - Strips omniscient `bakemono_memory` / `bakemono_memory_facts` / `<bakemono>` / fourth-wall blocks
 *   and replaces them ONLY via structured `bakemonoProjection` (strict fail-closed).
 * - Separates & conservatively filters embedded third-party extension prompts (`1_memory`, `3_vectors`, ...).
 * - Preserves explicitly kept user preset entries while conservatively filtering mixed system blocks,
 *   other character cards, world info, and story turns (`user`/`assistant`).
 * - Returns `{status, messages, reason, filteredOutCount, bakemonoReplaced}`.
 */
export function scopeExactMessagesForAudience(messages = [], audience = null, {
  peopleInfo = null,
  prompts = null,
  keptPresetTexts = [],
  bakemonoProjection = null,
} = {}) {
  if (!Array.isArray(messages)) {
    return {status: STORY_DELIVERY_STATUS.UNAVAILABLE, messages: [], reason: 'no_messages', filteredOutCount: 0, bakemonoReplaced: false};
  }
  if (!audience || audience.mode === 'omniscient') {
    return {status: messages.length ? STORY_DELIVERY_STATUS.OK : STORY_DELIVERY_STATUS.EMPTY, messages, reason: '', filteredOutCount: 0, bakemonoReplaced: false};
  }
  try {
    const bakemonoRawTexts = ['bakemono_memory', 'bakemono_memory_facts']
      .map(k => String(prompts?.[k]?.value || '').trim())
      .filter(v => v.length >= 12)
      .sort((a, b) => b.length - a.length);
    const thirdPartyEntries = Object.entries(prompts || {})
      .filter(([k, p]) => !k.startsWith('sttts.') && !BAKEMONO_OWNED_KEYS.has(k) && typeof p?.value === 'string' && p.value.trim().length >= 12)
      .map(([k, p]) => [k, p.value.trim()])
      .sort((a, b) => b[1].length - a[1].length);
    const keptPresetNormSet = new Set(
      (Array.isArray(keptPresetTexts) ? keptPresetTexts : []).map(t => String(t || '').trim()).filter(Boolean),
    );

    const out = [];
    let filteredOutCount = 0;
    let sawBakemonoBlock = false;
    let firstTurnIdx = -1;

    for (const msg of messages) {
      if (!msg || typeof msg.content !== 'string') {
        filteredOutCount++;
        continue;
      }
      const role = msg.role || 'system';
      if (role === 'user' || role === 'assistant') {
        const {text: stripped, strippedBakemono} = stripBakemonoAndFourthWallBlocks(msg.content, {keptPresetTexts});
        if (strippedBakemono) sawBakemonoBlock = true;
        if (!stripped) { filteredOutCount++; continue; }
        const spkMatch = stripped.match(SPEAKER_PREFIX_RE);
        const speaker = String(msg.speaker || (spkMatch ? spkMatch[1] : '') || '').trim();
        const res = filterTextForAudience(stripped, audience, peopleInfo, {speaker});
        if (!res.allowed || !String(res.text || '').trim()) {
          filteredOutCount++;
          continue;
        }
        if (firstTurnIdx < 0) firstTurnIdx = out.length;
        out.push({role, content: String(res.text).trim()});
        continue;
      }

      // System message: strip omniscient bakemono slots (both live-slot matches AND historical/legacy
      // production blocks regardless of current extensionPrompts), separate embedded third-party prompts,
      // preserve kept user presets, and conservatively filter all remaining mixed blocks.
      let body = msg.content;
      for (const rawBak of bakemonoRawTexts) {
        if (body.includes(rawBak)) {
          body = body.split(rawBak).join('');
          sawBakemonoBlock = true;
        }
      }
      const tpTokens = new Map();
      let tpSeq = 0;
      for (const [, tpRaw] of thirdPartyEntries) {
        if (body.includes(tpRaw)) {
          const filteredTp = filterThirdPartyMemoryTextForAudience(tpRaw, audience, peopleInfo);
          const token = `__ST_TP_BLOCK_${++tpSeq}__`;
          tpTokens.set(token, filteredTp);
          body = body.split(tpRaw).join(`\n\n${token}\n\n`);
        }
      }
      const strippedRes = stripBakemonoAndFourthWallBlocks(body, {keptPresetTexts});
      if (strippedRes.strippedBakemono) sawBakemonoBlock = true;
      body = strippedRes.text;

      const paragraphs = body.split(/\n{2,}/);
      const keptParagraphs = [];
      for (const para of paragraphs) {
        const trimmed = para.trim();
        if (!trimmed) continue;
        if (tpTokens.has(trimmed)) {
          const val = tpTokens.get(trimmed);
          if (val) keptParagraphs.push(val);
          continue;
        }
        const safePara = filterSystemParagraphForAudience(trimmed, audience, peopleInfo, keptPresetNormSet);
        if (safePara) keptParagraphs.push(safePara);
      }
      const finalContent = keptParagraphs.join('\n\n').trim();
      if (!finalContent) {
        filteredOutCount++;
        continue;
      }
      out.push({role, content: finalContent});
    }

    let bakemonoReplaced = false;
    if (sawBakemonoBlock && typeof bakemonoProjection === 'function') {
      const proj = bakemonoProjection();
      if (proj && proj.status === STORY_DELIVERY_STATUS.OK && String(proj.text || '').trim()) {
        const injected = {role: 'system', content: String(proj.text).trim()};
        if (firstTurnIdx >= 0) out.splice(firstTurnIdx, 0, injected);
        else out.push(injected);
        bakemonoReplaced = true;
      }
    }

    return {
      status: out.length ? STORY_DELIVERY_STATUS.OK : STORY_DELIVERY_STATUS.EMPTY,
      messages: out,
      reason: out.length ? '' : 'filtered_empty',
      filteredOutCount,
      bakemonoReplaced,
    };
  } catch (error) {
    return {
      status: STORY_DELIVERY_STATUS.ERROR,
      messages: [],
      reason: String(error?.message || 'exact_filter_error'),
      filteredOutCount: messages.length,
      bakemonoReplaced: false,
    };
  }
}

/** Filters exact mainline messages (`[{role, content, ...}]`) for a cross-App audience without mutating input (fail-closed). */
export function filterExactMessagesForAudience(messages = [], audience = null, peopleInfo = null, options = {}) {
  if (!Array.isArray(messages) || !messages.length || !audience || audience.mode === 'omniscient') return messages;
  return scopeExactMessagesForAudience(messages, audience, {peopleInfo, ...options}).messages;
}

/** The story memory other plugins put into the tavern's extension prompts, for the phone's requests ('' without). */
export function storyMemoryText(prompts, keys, cap = 4000, options = null) {
  const audience = options?.audience || null;
  const peopleInfo = options && typeof options === 'object' ? options : null;
  const isRestricted = Boolean(audience && audience.mode !== 'omniscient');
  const clean = key => {
    const raw = decodeStoryMemoryEntities(String(prompts?.[key]?.value ?? '').replace(/<[^>]+>/g, ''))
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!raw) return '';
    if (!isRestricted) return raw;
    return filterThirdPartyMemoryTextForAudience(raw, audience, peopleInfo);
  };
  const list = Array.isArray(keys) ? [...keys] : [];
  const parts = [];
  for (const key of list) {
    // Under any restricted audience, raw omniscient bakemono_memory & bakemono_memory_facts slots
    // MUST NEVER be read directly: structured storyHost projection is their sole authority (fail-closed).
    if (isRestricted && BAKEMONO_OWNED_KEYS.has(key)) continue;
    const value = clean(key);
    if (value) parts.push(value);
  }
  const facts = !isRestricted && list.includes('bakemono_memory') && !list.includes('bakemono_memory_facts')
    ? clean('bakemono_memory_facts')
    : '';
  if (!facts) {
    const text = parts.join('\n\n');
    return text.length > cap ? '……' + text.slice(-cap) : text;
  }
  const base = parts.join('\n\n');
  if (!base) return facts.length > cap ? facts.slice(0, cap) : facts;
  if (base.length + 2 + facts.length <= cap) return `${base}\n\n${facts}`;
  const factsCap = Math.min(facts.length, Math.max(800, Math.floor(cap * 0.45)));
  const baseCap = Math.max(0, cap - factsCap - 2);
  const keptBase = baseCap > 0 ? (base.length > baseCap ? '……' + base.slice(-baseCap) : base) : '';
  const keptFacts = facts.length > factsCap ? facts.slice(0, factsCap) : facts;
  return [keptBase, keptFacts].filter(Boolean).join('\n\n');
}

// ---------- The book: one per chat ----------
export const bookId = threadId => 'book:' + threadId;
export const LEVEL_NAMES = ['聊天摘要', '阶段总结', '长期总览'];
export const levelName = level => LEVEL_NAMES[Math.min(level, 2)] + (level > 2 ? ` L${level}` : '');
const clip = (value, max) => String(value ?? '').slice(0, max);
/** A book as it is stored: {id, kind: 'memory', threadId, name, at, through, throughAt, nodes: [Node]}. through is the
 *  last message written up. Node: {id, level, text, from, to (times), count (messages), covers (ids), coveredBy, at, edited}. */
export function cleanBook(b, at = Date.now()) {
  const threadId = clip(b?.threadId, 512);
  if (!threadId) throw Error('不知道是哪段聊天的记忆');
  const cleanFloor = v => Number.isInteger(v) && v >= 0 ? v : null;
  const nodes = (Array.isArray(b.nodes) ? b.nodes : []).slice(-MEMORY_LIMITS.nodes).map(n => {
    const storyFrom = clip(n?.storyFrom, 48).trim(), storyTo = clip(n?.storyTo, 48).trim();
    const floorFrom = cleanFloor(n?.floorFrom), floorTo = cleanFloor(n?.floorTo);
    return {
      id: clip(n?.id, 100) || crypto.randomUUID(), level: count(n?.level, [0, 9], 0), text: clip(n?.text, MEMORY_LIMITS.text).trim(),
      from: Number(n?.from) || 0, to: Number(n?.to) || 0, count: count(n?.count, [0, 100000], 0),
      covers: (Array.isArray(n?.covers) ? n.covers : []).map(x => clip(x, 100)).slice(0, 50), coveredBy: clip(n?.coveredBy, 100), at: Number(n?.at) || at,
      ...(storyFrom ? {storyFrom} : {}), ...(storyTo ? {storyTo} : {}),
      ...(floorFrom !== null ? {floorFrom} : {}), ...(floorTo !== null ? {floorTo} : {}),
      ...(n?.edited ? {edited: true} : {}),
    };
  }).filter(n => n.text);
  const ids = new Set(nodes.map(n => n.id));
  for (const n of nodes) { if (n.coveredBy && !ids.has(n.coveredBy)) n.coveredBy = ''; n.covers = n.covers.filter(x => ids.has(x)); }
  return {id: bookId(threadId), kind: 'memory', threadId, name: clip(b.name, 60), at, through: clip(b.through, 512), throughAt: Number(b.throughAt) || 0, nodes};
}
export const emptyBook = (threadId, name = '') => cleanBook({threadId, name, nodes: []});
/** The nodes the model gets: not covered by a higher one, oldest first. */
export const roots = book => (book?.nodes || []).filter(n => !n.coveredBy).sort((a, b) => a.from - b.from || a.level - b.level);
const said = thread => (thread?.messages || []).filter(m => m.kind !== 'system');

/** Messages not written up yet: after book.through (or, when that message is gone, after throughAt). */
export function unwritten(thread, book) {
  const list = said(thread);
  if (!book?.through && !book?.throughAt) return list;
  const i = list.findIndex(m => m.id === book.through);
  return i >= 0 ? list.slice(i + 1) : list.filter(m => m.at > (book.throughAt || 0));
}
/**
 * The next batch to write up: older messages than the ones always sent as they are (window), once there are `batch` of
 * them. force (立即整理): whatever older messages there are (at least a few). [] when there is nothing to do.
 */
export function nextBatch(thread, book, {window = 30, batch = 40, force = false} = {}) {
  const waiting = unwritten(thread, book), older = waiting.slice(0, Math.max(0, waiting.length - window));
  if (older.length >= batch) return older.slice(0, batch);
  return force && older.length >= 4 ? older.slice(0, batch * 2) : [];
}
/** The next merge: the oldest `stage` uncovered 摘要 into a 阶段总结, or `epic` uncovered nodes of a higher level into
 *  the next one. null when nothing is due. */
export function nextMerge(book, {stage = 5, epic = 4} = {}) {
  const open = roots(book);
  for (let level = 0; level < 9; level++) {
    const here = open.filter(n => n.level === level), need = level === 0 ? stage : epic;
    if (here.length >= need) return {level: level + 1, nodes: here.slice(0, need)};
  }
  return null;
}
/** Adds a written node to the book: a 摘要 moves `through` on; a merge marks what it covers. */
export function addNode(book, node, {through = null} = {}) {
  const out = structuredClone(book), id = crypto.randomUUID(), at = Date.now();
  const covers = (node.covers || []).filter(x => out.nodes.some(n => n.id === x));
  const coveredNodes = covers.map(x => out.nodes.find(n => n.id === x)).sort((a, b) => a.from - b.from);
  const from = coveredNodes.length ? Math.min(...coveredNodes.map(n => n.from)) : node.from;
  const to = coveredNodes.length ? Math.max(...coveredNodes.map(n => n.to)) : node.to;
  const total = coveredNodes.length ? coveredNodes.reduce((s, n) => s + (n.count || 0), 0) : node.count;
  const storyFrom = clip(coveredNodes.length ? (coveredNodes.find(n => n.storyFrom)?.storyFrom || '') : node.storyFrom, 48).trim();
  const storyTo = clip(coveredNodes.length ? ([...coveredNodes].reverse().find(n => n.storyTo || n.storyFrom)?.storyTo || [...coveredNodes].reverse().find(n => n.storyFrom)?.storyFrom || '') : node.storyTo, 48).trim();
  const floors = coveredNodes.length
    ? coveredNodes.flatMap(n => [n.floorFrom, n.floorTo].filter(v => Number.isInteger(v) && v >= 0))
    : [node.floorFrom, node.floorTo].filter(v => Number.isInteger(v) && v >= 0);
  const floorFrom = floors.length ? Math.min(...floors) : null;
  const floorTo = floors.length ? Math.max(...floors) : null;
  out.nodes.push({
    id, level: node.level, text: clip(node.text, MEMORY_LIMITS.text).trim(), from, to, count: total, covers, coveredBy: '', at,
    ...(storyFrom ? {storyFrom} : {}), ...(storyTo ? {storyTo} : {}),
    ...(floorFrom !== null ? {floorFrom} : {}), ...(floorTo !== null ? {floorTo} : {}),
  });
  for (const n of out.nodes) if (covers.includes(n.id)) n.coveredBy = id;
  if (through) { out.through = through.id; out.throughAt = through.at; }
  out.at = at;
  return out;
}
/** Removes a node: what it covered is uncovered again (and sent again, until merged anew). */
export function removeNode(book, id) {
  const out = structuredClone(book);
  out.nodes = out.nodes.filter(n => n.id !== id);
  for (const n of out.nodes) if (n.coveredBy === id) n.coveredBy = '';
  out.at = Date.now();
  return out;
}

/**
 * The book after messages were deleted (gone: the times they were sent; left: the chat as it is now). A 摘要 made from
 * any of them goes, and so does every 摘要 after it (they would be written again anyway: what is written up goes back
 * to before the first one gone), with the summaries merged from them; the summaries before stand as they were. The
 * messages left there are written up again later, so nothing deleted stays in the memory. Unchanged when no summary
 * held a deleted message.
 */
export function pruneBook(book, gone, left) {
  const times = (gone || []).filter(Number.isFinite);
  const hit = (book?.nodes || []).filter(n => n.level === 0 && times.some(t => t >= n.from && t <= n.to));
  if (!hit.length) return book;
  const earliest = Math.min(...hit.map(n => n.from));
  const drop = new Set(book.nodes.filter(n => n.level === 0 && n.from >= earliest).map(n => n.id));
  // A summary merged from any dropped one goes too (and one merged from that).
  for (let grew = true; grew;) { grew = false; for (const n of book.nodes) if (!drop.has(n.id) && (n.covers || []).some(c => drop.has(c))) { drop.add(n.id); grew = true; } }
  const out = structuredClone(book);
  out.nodes = out.nodes.filter(n => !drop.has(n.id)).map(n => drop.has(n.coveredBy) ? {...n, coveredBy: ''} : n);
  const before = said({messages: left}).filter(m => m.at < earliest).at(-1);
  out.through = before?.id || '';
  out.throughAt = before ? before.at : earliest - 1;
  out.at = Date.now();
  return out;
}

// ---------- Prompts ----------
const pad = n => String(n).padStart(2, '0');
export function day(at) { const d = new Date(at); return `${d.getMonth() + 1}月${d.getDate()}日`; }
export function span(from, to) { const a = day(from), b = day(to); return a === b ? a : `${a}–${b}`; }
const storySpanOf = n => {
  const a = String(n?.storyFrom || '').trim(), b = String(n?.storyTo || '').trim();
  if (a && b) return a === b ? a : `${a}–${b}`;
  return a || b || '';
};
const clock = at => { const d = new Date(at); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** Messages as lines, with the date written where a new day starts and the time on each line. */
export function transcript(messages, user, {timestamps = true, storyTimestamps = false} = {}) {
  let last = '', lastStory = '';
  const out = [];
  for (const m of messages) {
    const line = messageLine(m, user);
    if (!line) continue;
    const storyTag = storyTimestamps ? formatStoryStamp(m?.storyTime) : '';
    const storyPrefix = storyTag && storyTag !== lastStory ? (lastStory = storyTag, `${storyTag} `) : '';
    if (!timestamps) { out.push(`${storyPrefix}${line}`); continue; }
    const today = day(m.at);
    if (today !== last) { out.push(`【${today}】`); last = today; }
    out.push(`${clock(m.at)} ${storyPrefix}${line}`);
  }
  return out.join('\n');
}

/**
 * The request that writes up a batch of messages (level 0) or merges nodes (level 1+).
 * who: the chat's name ('和澄音' or a group's name); user: the user's name.
 */
export function buildMemoryRequest({prompts = {}, level, messages = [], nodes = [], user = '我', who = '', group = false}) {
  const where = group ? `群聊「${who}」` : `${user}和${who}的手机聊天`;
  const timestamps = promptOn(prompts, 'now');
  if (level === 0) {
    const storyTimestamps = (messages || []).some(m => String(m?.storyTime || '').trim());
    return [{role: 'system', content: promptText(prompts, 'memory', 'system', {'摘要': true, '哪里': where})},
      {role: 'user', content: `聊天记录：\n${transcript(messages, user, {timestamps, storyTimestamps})}`}];
  }
  const system = promptText(prompts, 'memory', 'system', {'哪里': where, '下一层': levelName(level - 1), '这一层': levelName(level), '字数': level === 1 ? '300 到 700 字' : '400 到 900 字'});
  return [{role: 'system', content: system},
    {role: 'user', content: nodes.map(n => {
      const sSpan = storySpanOf(n);
      const label = timestamps ? span(n.from, n.to) : sSpan;
      return `【${levelName(n.level)}${label ? ' · ' + label : ''}】\n${n.text}`;
    }).join('\n\n')}];
}
/** The written text: think blocks, code fences and a stray heading line dropped. */
export function parseMemory(reply) {
  const text = String(reply || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/```[a-z]*\n?|```/g, '').trim()
    .replace(/^(?:#+\s*)?(?:聊天摘要|阶段总结|长期总览)[：:]?\s*\n/, '').trim();
  if (text.length < 10) throw Error('这次没有写出摘要，可以再试一次');
  return text.slice(0, MEMORY_LIMITS.text);
}

/** What goes into a request: the roots, oldest first, under a heading. Too long: the newest low-level ones wait out. */
export function memoryText(book, {who = '', cap = MEMORY_LIMITS.cap, timestamps = true, currentStoryFloor = -1} = {}) {
  const list = roots(book);
  if (!list.length) return '';
  const keep = new Set();
  let used = 0;
  for (const n of list.slice().sort((a, b) => b.level - a.level || a.from - b.from)) {
    const cost = n.text.length + 30;
    if (used + cost > cap && keep.size) continue;
    keep.add(n.id); used += cost;
  }
  const tagOf = n => {
    const sSpan = storySpanOf(n);
    if (timestamps) return `（${span(n.from, n.to)}${sSpan ? ` · 剧情时间：${sSpan}` : ''}）`;
    if (sSpan) return `（剧情时间：${sSpan}）`;
    if (Number.isInteger(currentStoryFloor) && currentStoryFloor >= 0 && Number.isInteger(n.floorTo) && currentStoryFloor - n.floorTo >= 4) {
      return `（约 ${currentStoryFloor - n.floorTo} 轮正文前）`;
    }
    return '';
  };
  return `【${who}的长期记忆】（更早的聊天整理成的，按时间排；最近的聊天记录另外附上）\n` + list.filter(n => keep.has(n.id)).map(n => `- ${levelName(n.level)}${tagOf(n)}：${n.text}`).join('\n');
}

// ---------- 想起来的旧聊天: local search (BM25) and embedding similarity ----------
const STOP = new Set('的了是在与和及或也都而被把对从为有还就又很这那中上下来去后前着过于将并但则所其之吗呢吧啊呀哦嗯哈');
const plainText = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
/** Search terms: Latin words and Chinese two-character pieces (names come back without a dictionary). */
export function terms(value) {
  const text = plainText(value), out = text.match(/[a-z0-9][a-z0-9_.-]+/g) || [];
  const useful = word => [...word].filter(c => !STOP.has(c)).length >= 2;
  for (const run of text.match(/[㐀-鿿]+/g) || []) {
    if (run.length > 2 && run.length <= 8 && useful(run)) out.push(run);
    for (let i = 0; i + 2 <= run.length; i++) { const two = run.slice(i, i + 2); if (useful(two)) out.push(two); }
  }
  return out;
}
/** BM25 scores of the records for the query, scaled 0..1 (1: the best match). Each record: {text}. */
export function lexicalScores(records, query) {
  const docs = records.map(r => { const t = terms(r.text), f = new Map(); for (const x of t) f.set(x, (f.get(x) || 0) + 1); return {f, length: t.length}; });
  const n = docs.filter(d => d.length).length || 1, average = docs.reduce((s, d) => s + d.length, 0) / n || 1, k1 = 1.2, b = .75;
  const scores = docs.map(() => 0), hits = docs.map(() => new Set());
  for (const term of new Set(terms(query))) {
    const having = docs.filter(d => d.f.has(term)).length;
    if (!having) continue;
    const idf = Math.log(1 + (n - having + .5) / (having + .5));
    docs.forEach((d, i) => { const f = d.f.get(term); if (!f) return; scores[i] += idf * f * (k1 + 1) / (f + k1 * (1 - b + b * d.length / average)); hits[i].add(term); });
  }
  const top = Math.max(0, ...scores);
  return scores.map((s, i) => ({lexical: top ? s / top : 0, raw: s, matched: [...hits[i]]}));
}
export function cosine(a = [], b = []) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
/** A string's short hash, for remembering embeddings by text. */
export function textKey(text) { let h = 2166136261; for (const c of String(text)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + ':' + String(text).length; }

/**
 * Pieces of the older chat to search: every `chunk` messages before the ones always sent (window), oldest first.
 * {id, from, to, text (lines with dates), messages: ids}.
 */
export function chunks(thread, {window = 30, size = MEMORY_LIMITS.chunk, user = '我', timestamps = true} = {}) {
  const list = said(thread), older = list.slice(0, Math.max(0, list.length - window)), out = [];
  for (let i = 0; i < older.length; i += size) {
    const part = older.slice(i, i + size), text = transcript(part, user, {timestamps});
    if (text.trim()) out.push({id: part[0].id, from: part[0].at, to: part.at(-1).at, text, messages: part.map(m => m.id)});
  }
  return out;
}
/**
 * The pieces worth bringing back for the latest messages (query): scored by BM25 and, when vectors are given (by
 * textKey of each piece and 'query'), by similarity too. Lexical only: a piece needs at least two matched terms.
 * Returns [{...piece, score, matched}] best first, at most `limit`.
 */
export function recall(pieces, query, {limit = 3, vectors = null} = {}) {
  if (!pieces.length || !limit || !String(query || '').trim()) return [];
  const lexical = lexicalScores(pieces, query), q = vectors?.get?.('query');
  const scored = pieces.map((p, i) => {
    const v = q && vectors.get(textKey(p.text)), semantic = v ? Math.max(0, cosine(q, v)) : null;
    const score = semantic === null ? lexical[i].lexical : semantic * .68 + lexical[i].lexical * .32;
    return {...p, score: Math.round(score * 1000) / 1000, semantic, matched: lexical[i].matched};
  });
  return scored.filter(p => p.semantic !== null ? p.score >= .45 : p.matched.length >= 2 && p.score >= .35)
    .sort((a, b) => b.score - a.score || b.from - a.from).slice(0, limit).sort((a, b) => a.from - b.from);
}
export function recallText(found, {who = '', messages = null, user = '我', timestamps = true} = {}) {
  // Re-render selected messages at the request boundary; never strip date-like words from actual message content.
  const text = p => messages ? transcript(messages.filter(m => p.messages.includes(m.id)), user, {timestamps}) : p.text;
  return found.length ? `【想起来的旧聊天】（和现在聊的有关的${who}更早的原话，只作参考）\n` + found.map(text).join('\n……\n') : '';
}

// Pure story-time extraction & clock resolution with zero heavy dependencies, shared by index.js, core/moments.js,
// and core/story/facts/scene-frame.js so phone apps do not pull the full story facts engine just to read timestamps.

const UNKNOWN_META_VALUE = /^(?:未知|无|暂无|未说明|地点(?:\/状态)?|本[轮楼批](?:出现|在场)角色|在场角色|时间(?:\/时间跨度)?)$/;
const INLINE_VISUAL_BLOCK_RE = /<(?:i-img|img-prompt|img|outfit|sfx|bgm|ambience|script|style)\b[^>]*>[\s\S]*?<\/(?:i-img|img-prompt|img|outfit|sfx|bgm|ambience|script|style)\s*>/gi;
const STORY_TIME_PLACEHOLDER_RE = /^(?:未知|无|暂无|未说明|不详|待定|none|unknown|n\/a|[-—~·.…]+|\d+)$/i;
const HIDDEN_STORY_TIME_TAG_RE = /<(thinking|think(?:_nya~?)?|reasoning|cot|scratchpad|thought|report_nya~?|updatevariable|update|variable|variables|phone|iphonie|i-img|i-tts|sfx|bgm|ambience|outfit|script|style)(?=[\s>/]|$)[^>]*>[\s\S]*?<\/\1\s*>/gi;
const STORY_TIME_SEP = '(?:\\s*[·•|｜/／—–-]\\s*|\\s+)';
const STORY_DATE_CORE = '(?:(?:\\d{2,4}\\s*(?:年|[·•|｜/／.-])\\s*)?\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|第[一二三四五六七八九十百千\\d]+[天日周月年])';
const STORY_WEEKDAY = '(?:星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天])';
const STORY_PERIOD = '(?:凌晨|清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|晚间|晚上|夜晚|深夜|午夜|子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时|[晚夜晨午](?=$|[\\s·•|｜/／,，。！？!?】\\]）)]|\\d))';
const STORY_CLOCK = '(?:(?:[01]?\\d|2[0-3])[:：][0-5]\\d(?:[:：][0-5]\\d)?|\\d{1,2}点(?:\\d{1,2}分?|半|整)?)';
const STORY_DATE_STAMP_RE = new RegExp(
  `${STORY_DATE_CORE}(?:${STORY_TIME_SEP}${STORY_WEEKDAY})?(?:${STORY_TIME_SEP}${STORY_PERIOD})?(?:${STORY_TIME_SEP}${STORY_CLOCK})?`
);
const STORY_DATE_HAS_TIME_OR_WEEK_RE = new RegExp(`(?:${STORY_WEEKDAY}|${STORY_PERIOD}|${STORY_CLOCK})`);
const NON_CURRENT_TIME_CTX_RE = /(?:日程|待办|计划|安排|备忘|提醒|预约|约会|截止|倒计时|考试|活动|下次|上次|发帖|发布|评论|回复|账单|订单|开播|上映|生日|出生|建档|todo|schedule|reminder|event|appointment|deadline|due|created|posted|sent_at|birthday)/i;
const NON_CURRENT_SECTION_HEADING_RE = /^(?:[【\[#*\-•\s]*)(?:日程|待办|备忘|提醒|预约|计划|活动|即将到来|行程|倒计时|课表|考试|todo|schedule|reminders?|events?|calendar)/i;
const CURRENT_STATUS_SECTION_HEADING_RE = /^(?:[【\[#*\-•\s]*)(?:状态栏|当前状态|场景|环境|时间|剧情|chapter|第[一二三四五六七八九十百千\d]+[章回节幕])/i;

function clipText(value, max = 40) {
  const s = String(value ?? '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trim()}…` : s;
}

function cleanMetaToken(value, max = 40) {
  const out = String(value ?? '').replace(/<[^>]+>/g, '').replace(/^[\s★☆【】\[\]()（）「」『』]+|[\s★☆【】\[\]()（）「」『』]+$/g, '').trim();
  if (!out || UNKNOWN_META_VALUE.test(out)) return '';
  return clipText(out, max);
}

function extractSlateHeaderTime(raw) {
  const source = String(raw || '').replace(/\r\n/g, '\n').replace(INLINE_VISUAL_BLOCK_RE, ' ');
  if (!source.trim()) return '';
  let time = '';
  const headerMatch = source.match(/【[^】\n]*『[^』\n]*』([^】\n]+)】/);
  if (headerMatch) {
    const segments = headerMatch[1].replace(/[☆】]+$/g, '').split('★').map(seg => seg.trim()).filter(Boolean);
    for (const seg of segments) {
      if (/^时间(?:\/时间跨度)?\s*[：:]/.test(seg)) {
        const val = cleanMetaToken(seg.replace(/^时间(?:\/时间跨度)?\s*[：:]\s*/, ''), 40);
        if (val) time = val;
      }
    }
  }
  if (time) return time;
  const inlineMetaKeyRe = /(?:当前)?(?:时间|日期|地点|位置|场景|在场(?:人物|角色)?|出场(?:人物|角色)?|本[轮楼批](?:出现|在场)角色|人物|角色|即时状态|当前态势|当前状态|气氛)\s*[：:]/g;
  const parseToken = rawToken => {
    if (time) return;
    const line = String(rawToken || '')
      .replace(INLINE_VISUAL_BLOCK_RE, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/^[【\[（(\s★☆*•➤\-]+|[】\]）)\s★☆]+$/g, '')
      .replace(/^(?:\d+[.、])\s*/, '')
      .trim();
    if (!line) return;
    const m = line.match(/^(?:当前)?(?:时间|日期)(?:\/时间跨度)?\s*[：:]\s*(.+)$/);
    if (m) time = cleanMetaToken(m[1], 40);
  };
  for (const rawLine of source.split('\n')) {
    if (time) break;
    const cleanedLine = rawLine.replace(INLINE_VISUAL_BLOCK_RE, ' ').replace(/<[^>]+>/g, '').replace(/^(?:[-*•➤]|\d+[.、])\s*/, '').trim();
    if (!cleanedLine) continue;
    const unwrapped = cleanedLine.replace(/^[【\[（(]\s*/, '').replace(/\s*[】\]）)]$/, '');
    const keyMatches = unwrapped.match(inlineMetaKeyRe);
    if (keyMatches && keyMatches.length >= 2 && /[|｜；;★]/.test(unwrapped)) {
      for (const part of unwrapped.split(/[|｜；;★]+/)) parseToken(part);
    } else {
      parseToken(cleanedLine);
    }
  }
  return time;
}

function clipStoryTimeSnippet(raw = '') {
  const clean = String(raw || '').replace(/<[^>]+>/g, ' ').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > 44 ? `${clean.slice(0, 43).trim()}…` : clean;
}

function cleanStoryTimeValue(raw = '') {
  const val = String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/(\d{1,2})：(\d{2})/g, '$1:$2')
    .replace(/^[\s【\[（(「『★☆*•·|｜\-—📅📆🗓️🕒⏰🕐🕰️]+|[\s】\]）)」』★☆•·|｜\-—]+$/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!val || val.length < 2 || STORY_TIME_PLACEHOLDER_RE.test(val) || UNKNOWN_META_VALUE.test(val)) return '';
  if (/^第?\s*\d+\s*楼$/.test(val)) return '';
  return val.length > 40 ? val.slice(0, 40).trim() : val;
}

function stripHiddenStoryTimeBlocks(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '\n')
    .replace(HIDDEN_STORY_TIME_TAG_RE, '\n');
}

export function extractStoryTimeDetail(raw) {
  const source = stripHiddenStoryTimeBlocks(raw);
  if (!source.trim()) return { time: '', snippet: '' };
  const hasSlateHeader = /【[^】\n]*『[^』\n]*』([^】\n]+)】/.test(source);
  const metaTime = hasSlateHeader ? cleanStoryTimeValue(extractSlateHeaderTime(source)) : '';
  const hasExplicitDate = val => /(?:(?:\d{2,4}\s*(?:年|[·•|｜/／.-])\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|第[一二三四五六七八九十百千\d]+[天日周月年])/.test(val);
  if (metaTime && hasExplicitDate(metaTime)) {
    return { time: metaTime, snippet: clipStoryTimeSnippet(metaTime) };
  }

  const isNonCurrentAround = (text, idx) => {
    const ctx = text.slice(Math.max(0, idx - 90), idx);
    const tail = ctx.split('\n').slice(-2).join(' ');
    return NON_CURRENT_TIME_CTX_RE.test(tail);
  };

  const plain = source
    .replace(/<time\b[^>]*>\s*([^<\n]{1,56})\s*<\/time\s*>/gi, '\n时间：$1\n')
    .replace(/[【\[]((?:当前|剧情|故事|此刻|场景)?(?:日期|时间|时刻|时辰|纪年|年代|date|time))[】\]]\s*[：:]?/gi, '\n$1：')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|summary|details)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const explicitDirectPatterns = [
    /<time\b[^>]*>\s*([^<\n]{2,56})\s*<\/time\s*>/gi,
    /<(?:td|th)\b[^>]*>\s*(?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*<\/(?:td|th)\s*>\s*<(?:td|th)\b[^>]*>\s*([^<\n]{2,56})\s*<\/(?:td|th)\s*>/gi,
    /["'“”](?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)["'“”]\s*[:：]\s*["'“”]([^"'”\n]{2,56})["'“”]/gi,
    /\|\s*(?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*\|\s*([^|\n]{2,56})\s*\|/gi,
  ];
  for (const re of explicitDirectPatterns) {
    for (const dm of source.matchAll(re)) {
      if (isNonCurrentAround(source, dm.index || 0)) continue;
      const v = cleanStoryTimeValue(dm[1]);
      if (v) return { time: v, snippet: clipStoryTimeSnippet(dm[0]) };
    }
  }

  let topHeaderHit = null;
  {
    const lines = plain.split('\n');
    let seenNonEmpty = 0;
    let seenChars = 0;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      seenNonEmpty++;
      seenChars += line.length;
      if (seenNonEmpty > 8 || seenChars > 500) break;
      if (seenNonEmpty > 2 && line.length > 120) break;
      if (line.length > 68 || NON_CURRENT_TIME_CTX_RE.test(line)) continue;
      if (/^[“"「『]/.test(line)) continue;
      const m = line.match(STORY_DATE_STAMP_RE);
      if (!m) continue;
      const v = cleanStoryTimeValue(m[0]);
      if (!v) continue;
      const isRich = STORY_DATE_HAS_TIME_OR_WEEK_RE.test(v);
      const isHeaderLike = v.length >= line.replace(/[\s·•|｜\-—]+/g, '').length * 0.45;
      if (isRich || isHeaderLike) {
        topHeaderHit = { time: v, snippet: clipStoryTimeSnippet(line) };
        break;
      }
    }
  }

  const genericDirectPatterns = [
    /<(?:td|th)\b[^>]*>\s*(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*<\/(?:td|th)\s*>\s*<(?:td|th)\b[^>]*>\s*([^<\n]{2,56})\s*<\/(?:td|th)\s*>/gi,
    /["'“”](?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)["'“”]\s*[:：]\s*["'“”]([^"'”\n]{2,56})["'“”]/gi,
    /\|\s*(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date|time|datetime)\s*\|\s*([^|\n]{2,56})\s*\|/gi,
  ];
  let genericDirectHit = null;
  for (const re of genericDirectPatterns) {
    for (const dm of source.matchAll(re)) {
      const idx = dm.index || 0;
      if (isNonCurrentAround(source, idx)) continue;
      const v = cleanStoryTimeValue(dm[1]);
      if (!v) continue;
      if (!genericDirectHit || idx < genericDirectHit.index) {
        genericDirectHit = { time: v, snippet: clipStoryTimeSnippet(dm[0]), index: idx };
      }
    }
  }
  if (genericDirectHit && (!topHeaderHit || genericDirectHit.index <= 450)) {
    return { time: genericDirectHit.time, snippet: genericDirectHit.snippet };
  }

  let dateVal = '', dateSnippet = '', datePos = Infinity;
  let timeVal = metaTime, timeSnippet = metaTime ? clipStoryTimeSnippet(metaTime) : '', timePos = metaTime ? 0 : Infinity;
  let inNonCurrentSection = false;
  let offset = 0;
  for (const rawLine of plain.split('\n')) {
    const lineTrim = rawLine.trim();
    const linePos = offset;
    offset += rawLine.length + 1;
    if (!lineTrim) {
      inNonCurrentSection = false;
      continue;
    }
    if (NON_CURRENT_SECTION_HEADING_RE.test(lineTrim) && !CURRENT_STATUS_SECTION_HEADING_RE.test(lineTrim)) {
      inNonCurrentSection = true;
      continue;
    }
    if (CURRENT_STATUS_SECTION_HEADING_RE.test(lineTrim)) {
      inNonCurrentSection = false;
    }
    const lineNonCurrent = inNonCurrentSection || NON_CURRENT_TIME_CTX_RE.test(lineTrim);
    const segments = rawLine.split(/[|｜★•·]/).map(s => s.trim()).filter(Boolean);
    for (const seg of segments) {
      const line = seg.replace(/^[\s\-*•➤📅📆🗓️🕒⏰🕐🕰️【\[（(]+/u, '').trim();
      if (!line || line.length > 100) continue;
      let m;
      if ((m = line.match(/^(?:当前|剧情|故事|此刻|场景)(?:日期[与和\/／]时间|时间[与和\/／]日期|日期|时间|时刻|时辰|纪年|年代|date\s*(?:&|and|\/)\s*time|datetime|date|time)\s*[：:]\s*(.+)$/i))) {
        const v = cleanStoryTimeValue(m[1]);
        if (v) return { time: v, snippet: clipStoryTimeSnippet(lineTrim) };
      }
      if (lineNonCurrent) continue;
      if (!timeVal && (m = line.match(/^((?:[01]?\d|2[0-3])[:：][0-5]\d(?:[:：][0-5]\d)?)(?:[】\]]|$)/))) {
        timeVal = m[1].replace(/：/g, ':');
        timeSnippet = clipStoryTimeSnippet(lineTrim);
        timePos = linePos;
      }
      if ((m = line.match(/^(?:日期[与和\/／]时间|时间[与和\/／]日期|date\s*(?:&|and|\/)\s*time|datetime)\s*[：:]\s*(.+)$/i))) {
        const v = cleanStoryTimeValue(m[1]);
        if (v) {
          if (topHeaderHit && linePos > 450) return topHeaderHit;
          return { time: v, snippet: clipStoryTimeSnippet(lineTrim) };
        }
      }
      if (!dateVal && (m = line.match(/^(?:日期|纪年|年代|date)\s*[：:]\s*(.+)$/i))) {
        dateVal = cleanStoryTimeValue(m[1]);
        if (dateVal) { dateSnippet = clipStoryTimeSnippet(lineTrim); datePos = linePos; }
      } else if (!timeVal && (m = line.match(/^(?:时间|时刻|时辰|time)(?:\/时间跨度)?\s*[：:]\s*(.+)$/i))) {
        timeVal = cleanStoryTimeValue(m[1]);
        if (timeVal) { timeSnippet = clipStoryTimeSnippet(lineTrim); timePos = linePos; }
      }
    }
  }
  const plainPos = Math.min(datePos, timePos);
  if (topHeaderHit && plainPos > 450) {
    return topHeaderHit;
  }
  if (dateVal && timeVal) {
    if (timeVal.includes(dateVal)) return { time: timeVal, snippet: timeSnippet || dateSnippet };
    if (dateVal.includes(timeVal)) return { time: dateVal, snippet: dateSnippet || timeSnippet };
    return { time: cleanStoryTimeValue(`${dateVal} ${timeVal}`), snippet: clipStoryTimeSnippet(`${dateVal} ${timeVal}`) };
  }
  if (timeVal) return { time: timeVal, snippet: timeSnippet || clipStoryTimeSnippet(timeVal) };
  if (dateVal) return { time: dateVal, snippet: dateSnippet || clipStoryTimeSnippet(dateVal) };
  if (topHeaderHit) return topHeaderHit;
  if (genericDirectHit) return { time: genericDirectHit.time, snippet: genericDirectHit.snippet };

  inNonCurrentSection = false;
  for (const rawLine of plain.split('\n')) {
    const line = rawLine.trim();
    if (!line) { inNonCurrentSection = false; continue; }
    if (NON_CURRENT_SECTION_HEADING_RE.test(line)) { inNonCurrentSection = true; continue; }
    if (inNonCurrentSection || line.length > 68 || NON_CURRENT_TIME_CTX_RE.test(line)) continue;
    const m = line.match(STORY_DATE_STAMP_RE);
    if (m) {
      const v = cleanStoryTimeValue(m[0]);
      if (v) return { time: v, snippet: clipStoryTimeSnippet(line) };
    }
  }
  return { time: '', snippet: '' };
}

export function extractStoryTimeFromText(raw) {
  return extractStoryTimeDetail(raw).time;
}

/**
 * Resolves the effective story clock from recent live floors + optional per-chat manual override.
 * Manual override auto-expires when a newer floor (or an edited floor) provides a new detected story time,
 * unless `manual.locked === true` (which stays pinned until the user resets it or the chat is emptied).
 */
export function resolveStoryClock(chat = [], { floorTime = null, floorDetail = null, manual = null, onClearManual = null } = {}) {
  const list = Array.isArray(chat) ? chat : [];
  let detectedTime = '';
  let detectedFloor = -1;
  let detectedSnippet = '';
  for (let i = list.length - 1, checked = 0; i >= 0 && checked < 4; i--) {
    const m = list[i];
    if (!m || m.is_system) continue;
    checked++;
    let detail;
    if (typeof floorDetail === 'function') {
      const rawDetail = floorDetail(i);
      detail = typeof rawDetail === 'string'
        ? { time: rawDetail.trim(), snippet: '' }
        : { time: String(rawDetail?.time || '').trim(), snippet: String(rawDetail?.snippet || '').trim() };
    } else if (typeof floorTime === 'function') {
      detail = { time: String(floorTime(i) || '').trim(), snippet: '' };
    } else {
      detail = m.mes ? extractStoryTimeDetail(m.mes) : { time: '', snippet: '' };
    }
    if (detail.time) {
      detectedTime = detail.time;
      detectedFloor = i;
      detectedSnippet = detail.snippet;
      break;
    }
  }
  const manualText = String(manual?.text || '').trim().slice(0, 48);
  if (manualText) {
    const locked = manual?.locked === true;
    const setAt = Number.isInteger(manual?.setAtFloor) ? manual.setAtFloor : -1;
    const base = String(manual?.baselineTime || '').trim();
    const truncated = list.length === 0 || (setAt >= 0 && setAt >= list.length);
    const newerDetected = !locked && Boolean(detectedTime) && (
      detectedFloor > setAt
      || (detectedFloor >= 0 && detectedTime !== base)
      || truncated
    );
    if (newerDetected || list.length === 0) {
      onClearManual?.();
      return { time: detectedTime, floor: detectedFloor, manual: false, locked: false, snippet: detectedSnippet, detectedTime, detectedFloor, detectedSnippet };
    }
    return { time: manualText, floor: setAt, manual: true, locked, snippet: '', detectedTime, detectedFloor, detectedSnippet };
  }
  return { time: detectedTime, floor: detectedFloor, manual: false, locked: false, snippet: detectedSnippet, detectedTime, detectedFloor, detectedSnippet };
}

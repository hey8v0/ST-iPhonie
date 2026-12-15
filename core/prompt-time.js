// Shared prompt-only timestamp helpers for story lines, phone chats, and voice calls.
// Pure: no DOM, storage, or network. Never introduces lookbehind regexes (iOS < 16.4 compat).

const pad = n => String(n).padStart(2, '0');

/** Parses SillyTavern send_date strings or epoch timestamps into epoch ms (0 when unknown). */
export function parseTavernDate(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0;
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  if (/^\d{10,14}$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) ? (raw.length === 10 ? n * 1000 : n) : 0;
  }
  // SillyTavern classic format: "2026-12-14 @20h 11m 32s 123ms"
  const st = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m(?:\s*(\d{1,2})s)?/i);
  if (st) {
    const ms = new Date(Number(st[1]), Number(st[2]) - 1, Number(st[3]), Number(st[4]), Number(st[5]), Number(st[6] || 0)).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  // SillyTavern humanized format: "December 14, 2026 8:11pm"
  const ampm = raw.match(/^([A-Za-z]+\s+\d{1,2},?\s+\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (ampm) {
    let h = Number(ampm[2]);
    const pm = ampm[5].toLowerCase() === 'pm';
    if (pm && h < 12) h += 12;
    else if (!pm && h === 12) h = 0;
    const ms = Date.parse(`${ampm[1]} ${pad(h)}:${ampm[3]}:${ampm[4] || '00'}`);
    return Number.isFinite(ms) ? ms : 0;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** Formats epoch ms as `[MM-DD HH:mm]`; empty when invalid. */
export function formatRealStamp(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `[${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}]`;
}

/** Formats an extracted in-story clock/date label as `[label]`; empty when absent. */
export function formatStoryStamp(storyTime) {
  const clean = String(storyTime ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return clean ? `[${clean}]` : '';
}

/** Prompt timestamp badge for one message or story item under mode `'off' | 'story' | 'real'`. */
export function promptStamp(item, mode = 'off') {
  if (mode === 'real') return formatRealStamp(item?.at > 0 ? item.at : parseTavernDate(item?.send_date));
  if (mode === 'story') return formatStoryStamp(item?.storyTime);
  return '';
}

/** Formats one story message line with an optional prompt timestamp prefix. */
export function formatStoryLine(item, mode = 'off', maxText = 0) {
  const text = maxText > 0 ? String(item?.text || '').trim().slice(0, maxText) : String(item?.text || '');
  if (!text) return '';
  const stamp = promptStamp(item, mode);
  return `${stamp ? stamp + ' ' : ''}${item.name}：${text}`;
}

/**
 * Formats chat/call messages for a prompt with optional timestamps:
 * - `'off'`: plain lines only (unchanged from legacy format)
 * - `'real'`: per-message `[MM-DD HH:mm]`
 * - `'story'`: `[剧情时间]` on the first message of each distinct story-time segment (avoids repeating the same label on every bubble)
 */
export function formatChatTranscript(messages, user, mode = 'off', lineFn = m => String(m?.text || '')) {
  const out = [];
  let lastStoryStamp = '';
  for (const m of messages || []) {
    const line = lineFn(m, user);
    if (!line) continue;
    if (mode === 'real') {
      const stamp = promptStamp(m, 'real');
      out.push(stamp ? `${stamp} ${line}` : line);
    } else if (mode === 'story') {
      const stamp = promptStamp(m, 'story');
      if (stamp && stamp !== lastStoryStamp) {
        out.push(`${stamp} ${line}`);
        lastStoryStamp = stamp;
      } else {
        out.push(line);
      }
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

/**
 * Checks whether main-story floors have advanced after the anchor message in a phone thread.
 * Shared by phone chat (`host-chat.js`) and phone calls (`host-call.js`).
 */
export function detectStoryAdvancement(nonSysHistory, chat, {nudge = false, reroll = false, skipTrailingUser = false, defaultTake = 2} = {}) {
  const list = Array.isArray(nonSysHistory) ? nonSysHistory : [];
  const curFloor = Array.isArray(chat) && chat.length ? chat.length - 1 : -1;
  if (!list.length || curFloor < 0) return {advanced: false, prevFloor: null, takeCount: 0};
  let anchorIdx = list.length - 1;
  if (skipTrailingUser && list[anchorIdx]?.from === 'me') {
    while (anchorIdx >= 0 && list[anchorIdx].from === 'me') anchorIdx--;
  }
  const prevAnchor = anchorIdx >= 0 ? list[anchorIdx] : null;
  if (!prevAnchor) return {advanced: false, prevFloor: null, takeCount: 0};
  const storyRefFloor = typeof prevAnchor.story === 'string' && /\|\d+$/.test(prevAnchor.story)
    ? Number(prevAnchor.story.slice(prevAnchor.story.lastIndexOf('|') + 1))
    : null;
  const prevFloor = Number.isInteger(prevAnchor.storyFloor)
    ? prevAnchor.storyFloor
    : Number.isInteger(prevAnchor.story)
      ? prevAnchor.story
      : Number.isInteger(storyRefFloor)
        ? storyRefFloor
        : null;
  const latestStoryTs = parseTavernDate(chat[curFloor]?.send_date);
  const advanced = prevFloor !== null
    ? curFloor > prevFloor
    : (latestStoryTs > 0 && Number(prevAnchor.at) > 0)
      ? latestStoryTs > Number(prevAnchor.at) + 3000
      : (nudge || reroll || !skipTrailingUser || list.at(-1)?.from !== 'me');
  const takeCount = advanced
    ? (prevFloor !== null && curFloor > prevFloor
      ? Math.min(3, Math.max(1, curFloor - prevFloor))
      : Math.min(3, Math.max(2, defaultTake || 2)))
    : 0;
  return {advanced, prevFloor, takeCount};
}

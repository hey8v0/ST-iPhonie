import {storyText} from './story-scope.js';
import {storyReply} from './outgoing.js';

/** Exact included prose, without excluded panels. No quote/word normalization that could hide real edits. */
export const replyBody = (raw, scope) => storyText(raw, scope).trim();
export function replyRevision(context, id, scope, visit = () => null) {
  const ctx = context(), message = ctx?.chat?.[id], chat = ctx?.getCurrentChatId?.() ?? ctx?.chatId, epoch = visit();
  if (!message) return null;
  const raw = message.mes, body = replyBody(raw, scope), swipe = message.swipe_id, date = message.send_date, name = message.name;
  const current = () => {
    const now = context(), current = now?.chat?.[id];
    if (!storyReply(current) || (now?.getCurrentChatId?.() ?? now?.chatId) !== chat || visit() !== epoch || current.swipe_id !== swipe) return null;
    // Formatting tools may replace a message with a copy. A stable persisted identity is required for that case.
    if (current !== message && !(date && current.send_date === date && current.name === name)) return null;
    return current;
  };
  const target = () => { const now = current(); return now && replyBody(now.mes, scope) === body ? now : null; };
  return {raw, body, swipe, message, target, current};
}
/** Splits user-configured completion markers (comma, Chinese comma/dunhao, semicolon, or newline separated). */
export function parseCompletionTags(raw) {
  return [...new Set(String(raw ?? '')
    .split(/[,，、;；\r\n]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => s.slice(0, 60))
  )].slice(0, 12);
}
const REASONING_BLOCKS_RE = /<(think_nya|report_nya|think|thinking|reasoning|thought|analysis)~?(?:\s[^<>]*)?>[\s\S]*?(?:<\/\1~?\s*>|$)/gi;
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function stripReasoningForCheck(text, reasoning) {
  let out = String(text ?? '');
  const prefix = typeof reasoning?.prefix === 'string' ? reasoning.prefix : '';
  const suffix = typeof reasoning?.suffix === 'string' ? reasoning.suffix : '';
  if (prefix && suffix && !/^<\s*(?:think_nya|report_nya|think|thinking|reasoning|thought|analysis)~?\s*>$/i.test(prefix.trim())) {
    const start = out.length - out.trimStart().length;
    if (out.startsWith(prefix, start)) {
      const end = out.indexOf(suffix, start + prefix.length);
      out = end >= 0 ? out.slice(0, start) + out.slice(end + suffix.length) : out.slice(0, start);
    }
  }
  return out.replace(REASONING_BLOCKS_RE, '');
}
/**
 * Whether `text` contains any configured completion tag/marker outside reasoning blocks.
 * Empty `rawTags` means no restriction (returns true).
 * An opening tag such as `<content>` checks for its closing tag `</content>` to prevent premature triggers.
 */
export function hasCompletionTag(text, rawTags, reasoning = null) {
  const tags = parseCompletionTags(rawTags);
  if (!tags.length) return true;
  const body = stripReasoningForCheck(text, reasoning);
  if (!body) return false;
  for (const tag of tags) {
    const openMatch = tag.match(/^<\s*([^\s/<>]+)(?:\s+[^<>]*)?>$/);
    if (openMatch) {
      const closeRe = new RegExp(`<\\/\\s*${escapeRe(openMatch[1])}\\s*>`, 'i');
      if (closeRe.test(body)) return true;
      continue;
    }
    const closeMatch = tag.match(/^<\/\s*([^\s/<>]+)\s*>$/);
    if (closeMatch) {
      const closeRe = new RegExp(`<\\/\\s*${escapeRe(closeMatch[1])}\\s*>`, 'i');
      if (closeRe.test(body)) return true;
      continue;
    }
    if (body.includes(tag)) return true;
  }
  return false;
}

/** Called after the render event. Bounded quiet checks avoid capturing a half-rewritten body. */
export async function settledReply(context, id, scope, {wait = ms => new Promise(r => setTimeout(r, ms)), delay = 80, checks = 6} = {}) {
  const binding = replyRevision(context, id, scope);
  if (!binding) return false;
  let previous = binding.body;
  for (let i = 0; i < checks; i++) {
    await wait(delay);
    const current = binding.current();
    if (!current) return false;
    const next = replyBody(current.mes, scope);
    if (next === previous) return true;
    previous = next;
  }
  return false;
}

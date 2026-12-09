import {escapeHTML} from './protocol.js';

const THOUGHT = /^(?:think|thinking|reasoning|thought|analysis)$/;
const PHONE_OPEN = /<(?:phone|iphonie)(?=[\s/>])/i;
export const stripPhoneComments = text => text.replace(/<!--[\s\S]*?(?:-->|$)/g, '');

/** Offsets point into the original reply, including any reasoning or literal examples. */
export function phoneTagSpans(text, reasoning) {
  if (!PHONE_OPEN.test(text)) return [];
  const {prefix, suffix} = reasoning || {};
  const blocks = [];
  // Code and comments are consumed first so their tag examples never affect the parser state.
  const tokens = /<!--[\s\S]*?(?:-->|(?![\s\S]))|^[ \t]*(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^[ \t]*\1[ \t]*\r?$|(?![\s\S]))|(`+)[^\r\n]*?\2|<(\/?)(think|thinking|reasoning|thought|analysis|phone|iphonie)(?=[\s/>])([^<>]*)>/gim;
  if (typeof prefix === 'string' && prefix && typeof suffix === 'string' && suffix) {
    const start = text.length - text.trimStart().length;
    if (text.startsWith(prefix, start)) {
      const end = text.indexOf(suffix, start + prefix.length);
      if (end < 0) return [];
      tokens.lastIndex = end + suffix.length;
    }
  }
  let thought = '', open = null;
  for (let match; (match = tokens.exec(text));) {
    const [, , inlineCode, closing, rawName, attrs] = match;
    if (!rawName) {
      if (!inlineCode && !match[0].startsWith('<!--')) open = null;
      continue;
    }
    const name = rawName.toLowerCase();
    if (thought) {
      if (closing && name === thought) thought = '';
      continue;
    }
    if (THOUGHT.test(name)) {
      open = null;
      if (!closing && !/\/\s*$/.test(attrs)) thought = name;
    } else if (closing) {
      if (open?.name === name && !attrs.trim()) {
        blocks.push({start: open.start, end: tokens.lastIndex, group: open.group, text: stripPhoneComments(text.slice(open.content, match.index)).trim()});
      }
      open = null;
    } else if (!/\/\s*$/.test(attrs)) {
      // A new opener ends an unfinished candidate. It cannot close the earlier block.
      const group = (attrs.match(/(?:^|\s)group\s*=\s*["'“”「『]?([^"'“”」』>]+)/i)?.[1] || '').trim();
      open = {name, start: match.index, content: tokens.lastIndex, group};
    }
  }
  return blocks;
}

const SENDER_LINE = /^\s*(?:\*\*)?[[【]?([^\]】:：\n]{1,40}?)[\]】]?(?:\*\*)?\s*[:：]/;
const BULLET_PREFIX = /^\s*(?:[-*•·▪▸–—]\s+|\d+[.)、]\s+)/;
const QUOTE_WRAP = /^(?:「([\s\S]+)」|『([\s\S]+)』|“([\s\S]+)”|"([\s\S]+)")$/;
const QUOTE_REF_HEAD = /^(?:回复|引用)(?:\s|[:：])/;

/**
 * Strips list bullets (`- `, `• `, `1. `) and full-line quote wrappers (`「名字：消息」`)
 * that models often copy from prompt examples, ONLY when the unwrapped line is a `名字：内容` line.
 */
export function cleanPhoneLine(line) {
  const raw = String(line ?? '');
  let s = raw.trim();
  if (!s) return raw;
  const noBullet = s.replace(BULLET_PREFIX, '').trim();
  const unwrap = text => {
    const q = text.match(QUOTE_WRAP);
    const inner = q ? (q[1] ?? q[2] ?? q[3] ?? q[4] ?? '').trim() : '';
    return inner && !QUOTE_REF_HEAD.test(inner) ? inner : text;
  };
  const candidate = unwrap(noBullet);
  if (candidate !== s && SENDER_LINE.test(candidate)) return candidate;
  const unwrappedRaw = unwrap(s);
  if (unwrappedRaw !== s && SENDER_LINE.test(unwrappedRaw)) return unwrappedRaw;
  return raw;
}

export function phoneLineSender(line) {
  return cleanPhoneLine(line).match(SENDER_LINE)?.[1]?.trim();
}

/** Replace only the recognized phone blocks. The rest stays byte-for-byte the same. */
export function renderPhoneNotes(value, reasoning, controls) {
  const text = String(value ?? '');
  let out = '', at = 0;
  let part = -1;
  for (const block of phoneTagSpans(text, reasoning)) {
    if (block.text) part++;
    const names = new Set(block.text.split(/\n/).map(phoneLineSender).filter(Boolean));
    out += text.slice(at, block.start);
    if (names.size) {
      const who = escapeHTML([...names].join('、'));
      const message = block.group ? `群「${escapeHTML(block.group)}」里 ${who} 说了话` : `${who} 给你发了消息`;
      if (controls?.disabled) {
        out += `<span class="sttts-phone-note" title="正文→手机未开启，消息未送进聊天">📱 ${message}（未开启正文→手机）</span>`;
      } else if (controls && !block.group) {
        out += [...names].map(name => {
          const isKnown = typeof controls.resolve === 'function' ? !!controls.resolve(name) : !!controls.known?.has(name);
          return `<button type="button" class="sttts-phone-note" data-sttts-token="${controls.token}" data-sttts-action="phone-text" data-sttts-part="${part}" data-sttts-sender="${escapeHTML(name)}">📱 ${escapeHTML(name)} · ${isKnown ? '查看消息' : '待接收'}</button>`;
        }).join(' ');
      } else out += `<span class="sttts-phone-note">📱 ${message}</span>`;
    }
    at = block.end;
  }
  return out + text.slice(at);
}

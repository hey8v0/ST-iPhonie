// What the story model is sent: the tavern's chat keeps every tag (waves and pictures are drawn from them),
// but the copies handed to the model can leave the tags out, so users need no regex of their own.
import {parseDialogue} from './protocol.js';
import {withoutPictures, hasSavedPicture} from './draw.js';
import {withoutSounds} from './sounds.js';
import {withoutOutfits} from './wardrobe.js';

/**
 * A message of the story: also one hidden from the model (/hide, or a summary plugin hiding old floors marks it
 * is_system), which can still be listened to and watched again; not the tavern's own notes (they carry extra.type).
 */
export const storyMessage = m => !!m && (!m.is_system || !m.extra?.type);
/** A character's reply of the story (hidden ones too). */
export const storyReply = m => storyMessage(m) && !m.is_user;

const UTTERANCE_OPEN_RE = /<span\b[^>]*\bclass=["'][^"']*\b(?:custom-)?sttts-utterance\b[^"']*["'][^>]*>/gi;
const TRANSLATION_OPEN_Y = /\s*<span\b[^>]*\bclass=["'][^"']*\b(?:custom-)?sttts-translation\b[^"']*["'][^>]*>/iy;
const PLAY_BTN_OPEN_Y = /\s*<button\b[^>]*\bclass=["'][^"']*\b(?:custom-)?sttts-play\b[^"']*["'][^>]*>/iy;
const SPAN_CLOSE_Y = /\s*<\/span>/iy;
const MAX_PLAY_BUTTON_BODY = 4096;
// Atomic-equivalent pic span: whitespace never overlaps with `<img`, preventing backtracking on unclosed spans.
const BAKED_PIC = /<span\b[^>]*\bclass=["'][^"']*\b(?:custom-)?sttts-pic\b[^"']*["'][^>]*>\s*(?:<img\b[^>]*>\s*)*<\/span>/gi;

const PIC_TAG_RE = /(?:<|&lt;)(?:i-img|img)(?=[\s/>]|&gt;)/i;

/** Linear-time depth-tracking matcher for the closing `</span>` of a `.sttts-translation` body that may contain nested `<span>`s. */
function findMatchingSpanClose(lower, raw, bodyStart, limit) {
  let depth = 1, pos = bodyStart;
  while (pos < limit) {
    const lt = lower.indexOf('<', pos);
    if (lt < 0 || lt >= limit) return null;
    if (lower.startsWith('</span', lt)) {
      let p = lt + 6;
      while (p < limit && lower.charCodeAt(p) <= 32) p++;
      if (p < limit && lower.charCodeAt(p) === 62) {
        depth--;
        if (depth === 0) return {closeIdx: lt, afterCloseIdx: p + 1};
        pos = p + 1;
        continue;
      }
    } else if (lower.startsWith('<span', lt) && lt + 5 < limit) {
      const ch = lower.charCodeAt(lt + 5);
      if (ch <= 32 || ch === 47 || ch === 62) {
        let p = lt + 5, quote = 0;
        while (p < limit) {
          const c = raw.charCodeAt(p);
          if (quote) { if (c === quote) quote = 0; }
          else if (c === 34 || c === 39) quote = c;
          else if (c === 62) break;
          p++;
        }
        if (p >= limit) return null;
        let back = p - 1;
        while (back > lt && raw.charCodeAt(back) <= 32) back--;
        if (raw.charCodeAt(back) !== 47) depth++;
        pos = p + 1;
        continue;
      }
    }
    pos = lt + 1;
  }
  return null;
}

/** Linear-time, zero-slice replacement for baked `<span class="sttts-utterance">...</span>` blocks (ReDoS-proof). */
function stripBakedUtterances(raw) {
  // Fold ASCII uppercase 1:1 so UTF-16 indices match `raw` even when text contains characters like U+0130 (İ).
  const lower = raw.replace(/[A-Z]/g, c => String.fromCharCode(c.charCodeAt(0) | 32));
  if (!lower.includes('sttts-utterance') || !lower.includes('sttts-translation') || !lower.includes('</button>')) return raw;
  UTTERANCE_OPEN_RE.lastIndex = 0;
  const opens = [];
  let m;
  while ((m = UTTERANCE_OPEN_RE.exec(raw))) opens.push(m.index, m.index + m[0].length);
  if (!opens.length) return raw;

  let out = '';
  let emitted = 0;
  let cachedBtnClose = -2;
  for (let i = 0; i < opens.length; i += 2) {
    const start = opens[i];
    const end = opens[i + 1];
    if (start < emitted) continue;
    const nextStart = i + 2 < opens.length ? opens[i + 2] : raw.length;

    TRANSLATION_OPEN_Y.lastIndex = end;
    const transOpen = TRANSLATION_OPEN_Y.exec(raw);
    if (!transOpen) continue;

    const transBodyStart = TRANSLATION_OPEN_Y.lastIndex;
    if (transBodyStart >= nextStart) continue;
    const spanClose = findMatchingSpanClose(lower, raw, transBodyStart, nextStart);
    if (!spanClose) continue;
    const transClose = spanClose.closeIdx;

    PLAY_BTN_OPEN_Y.lastIndex = spanClose.afterCloseIdx;
    const btnOpen = PLAY_BTN_OPEN_Y.exec(raw);
    if (!btnOpen) continue;

    const btnBodyStart = PLAY_BTN_OPEN_Y.lastIndex;
    if (btnBodyStart >= nextStart) continue;
    if (cachedBtnClose !== -1 && cachedBtnClose < btnBodyStart) {
      cachedBtnClose = lower.indexOf('</button>', btnBodyStart);
    }
    const btnClose = cachedBtnClose;
    if (btnClose < 0) break;
    if (btnClose >= nextStart || btnClose - btnBodyStart > MAX_PLAY_BUTTON_BODY) continue;

    SPAN_CLOSE_Y.lastIndex = btnClose + 9;
    const outerClose = SPAN_CLOSE_Y.exec(raw);
    if (!outerClose) continue;

    out += raw.slice(emitted, start) + raw.slice(transBodyStart, transClose);
    emitted = SPAN_CLOSE_Y.lastIndex;
  }
  return emitted === 0 ? raw : out + raw.slice(emitted);
}

/** Strips rendered ST-iPhonie DOM spans if an imported/converted save accidentally baked HTML into message.mes. */
export function unbakeStaleDom(text) {
  const raw = String(text ?? '');
  if (!raw.includes('sttts-')) return raw;
  let out = stripBakedUtterances(raw);
  if (out.includes('sttts-pic')) out = out.replace(BAKED_PIC, '');
  return out;
}

/** A reply with each voiced line turned back into its translation: “你好”<tts>A|calm|Hello</tts> → “你好”. */
export function withoutVoice(message, formats) {
  const text = unbakeStaleDom(message);
  if (!/<(?:i-tts|tts)(?=[\s/>])/i.test(text) && !formats.some(f => !/<(?:i-tts|tts)(?=[\s/>])/i.test(f))) return text;
  for (const format of formats) {
    let lines;
    try { lines = parseDialogue(text, format); } catch { continue; }
    if (!lines.length) continue;
    let out = '', at = 0;
    for (const line of lines) { out += text.slice(at, line.start) + (line.tagOnly ? '' : '“' + line.translation + '”'); at = line.end; }
    return out + text.slice(at);
  }
  return text;
}

const outgoingCleanCache = new WeakMap();
const outgoingVoiceCheckCache = new WeakMap();

function savedPicsSig(extraPics) {
  if (!extraPics || typeof extraPics !== 'object') return '';
  const keys = Object.keys(extraPics);
  if (!keys.length) return '';
  keys.sort();
  let sig = '';
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!hasSavedPicture(extraPics, k)) continue;
    const v = extraPics[k];
    let token = '1';
    if (v && typeof v === 'object') {
      if (Array.isArray(v.versions) && v.versions.length) {
        const idx = Number.isInteger(v.index) ? v.index : (Number.isInteger(v.current) ? v.current : v.versions.length - 1);
        const active = v.versions[idx] || v.versions[0];
        token = active?.url || active?.photoId || String(v.versions.length);
      } else {
        token = v.url || v.dataUrl || v.photoId || '1';
      }
    }
    sig += k + '=' + token + ';';
  }
  return sig;
}

/**
 * The chat for one story request, changed in place by replacing messages (never mutating them).
 * pictures: drop picture blocks. voice: drop voice tags; keepLatest leaves the newest reply that has voice lines
 * as it is, so the model still sees one example of the format. sounds: drop 音效 tags (the rule says how to write them).
 */
export function outgoingChat(chat, {pictures = true, picturesOnlySaved = false, voice = true, keepLatest = true, formats = [], sounds = true, outfits = true} = {}) {
  if (!Array.isArray(chat) || (!pictures && !sounds && !outfits && !(voice && formats.length))) return chat;
  const fmtSig = voice && formats.length ? formats.join('\x00') : '';
  const baseKey = `${pictures ? (picturesOnlySaved ? 'ps' : 'p') : ''}|${outfits ? 'o' : ''}|${sounds ? 's' : ''}|${fmtSig ? 'v:' + fmtSig : ''}`;
  const voiced = m => {
    if (!m || m.is_user || typeof m.mes !== 'string') return false;
    const hit = outgoingVoiceCheckCache.get(m);
    if (hit && hit.raw === m.mes && hit.fmtSig === fmtSig) return hit.hasVoice;
    const hasVoice = withoutVoice(m.mes, formats) !== m.mes;
    outgoingVoiceCheckCache.set(m, {raw: m.mes, fmtSig, hasVoice});
    return hasVoice;
  };
  let keep = -1;
  if (voice && keepLatest) for (let i = chat.length - 1; i >= 0; i--) if (voiced(chat[i])) { keep = i; break; }
  for (let i = 0; i < chat.length; i++) {
    const m = chat[i];
    if (typeof m?.mes !== 'string') continue;
    const keepVoiceHere = i === keep;
    const raw = m.mes;
    const picsSig = pictures && picturesOnlySaved && PIC_TAG_RE.test(raw)
      ? savedPicsSig(m.extra?.sttts_pics)
      : '';
    if (!keepVoiceHere) {
      const cached = outgoingCleanCache.get(m);
      if (cached && cached.raw === raw && cached.baseKey === baseKey && cached.picsSig === picsSig) {
        if (cached.changed) chat[i] = {...m, mes: cached.mes};
        continue;
      }
    }
    let mes = raw;
    if (mes.includes('sttts-')) mes = unbakeStaleDom(mes);
    if (pictures && PIC_TAG_RE.test(mes)) {
      mes = picturesOnlySaved
        ? withoutPictures(mes, {keep: tag => tag.tagName === 'i-img' || hasSavedPicture(m.extra?.sttts_pics, tag.hash)})
        : withoutPictures(mes);
    }
    if (outfits && /<outfit\b/i.test(mes)) mes = withoutOutfits(mes);
    if (sounds && /<(?:sfx|ambience)\b/i.test(mes)) mes = withoutSounds(mes);
    if (voice && formats.length && !keepVoiceHere) mes = withoutVoice(mes, formats);
    const changed = mes !== raw;
    if (!keepVoiceHere) outgoingCleanCache.set(m, {raw, baseKey, picsSig, mes, changed});
    if (changed) chat[i] = {...m, mes};
  }
  return chat;
}

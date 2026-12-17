import {paragraphs} from './core/draw.js';
import {phoneTagSpans} from './core/phone-tags.js';
import {blockRanges, cleanSkip, NARRATION_SKIP, NARRATION_BODY, storyScope} from './core/story-scope.js';
import {icon} from './ui/icons.js';
import {storyMessage, storyReply} from './core/outgoing.js';

// Match rendered words to the original story, tolerating Markdown syntax/entities without guessing through a regex replacement.
const compact = (doc, text) => {
  const box=doc.createElement('textarea');
  box.innerHTML=String(text ?? '').replace(/<[^>]*>/g,'').replace(/\\([\\`*_{}\[\]()#+\-.!~|>"'])/g,'$1');
  return box.value
    .replace(/[\u200B-\u200D\uFEFF]/g,'')
    .replace(/^[ \t]*(?:>+|#{1,6}|[-+*]|\d+[.)])[ \t]+/gm,'')
    .replace(/[“”]/g,'"')
    .replace(/[‘’]/g,"'")
    .replace(/\.{3,}|…+/g,'…')
    .replace(/—+|--+/g,'—')
    .replace(/[\s*_~`]+/g,'');
};
const blankKeepLines = s => s.replace(/[^\r\n]/g, ' ');
const stripVoiceTags = s => s.replace(/<(?:i-tts|tts)(?=[\s/>])[^>]*>[\s\S]*?<\/(?:i-tts|tts)\s*>/gi, blankKeepLines);
const INLINE_UI_SELECTOR = '.sttts-sound,.sttts-bgm,.sttts-play,[data-sttts-sound],[data-sttts-bgm],[data-sttts-pic],[data-sttts-action],button,input,textarea,select,style,script';
const PASS_THROUGH_CHIP = '.sttts-sound,.sttts-bgm,.sttts-play,[data-sttts-sound],[data-sttts-bgm]';

function cleanRangeText(range) {
  if (typeof range?.cloneContents === 'function') {
    const frag = range.cloneContents();
    for (const node of [...frag.querySelectorAll(INLINE_UI_SELECTOR)]) node.remove();
    return String(frag.textContent ?? '').trim();
  }
  return String(range?.toString?.() ?? '').trim();
}

function cleanElementText(el) {
  if (!el) return '';
  if (typeof el.cloneNode === 'function') {
    const clone = el.cloneNode(true);
    for (const node of [...clone.querySelectorAll(INLINE_UI_SELECTOR)]) node.remove();
    return String(clone.textContent ?? '');
  }
  return String(el.textContent ?? '');
}

// Ordered chunk alignment for selections where a display-only regex deleted or tweaked words inside the rendered text
// (e.g., removing filler words like 「稳稳地」) while raw chat[id].mes still keeps them.
function alignInSlice(needle, slice, maxJump) {
  let ni = 0, si = 0, matched = 0, firstHit = -1, lastHit = -1;
  while (ni < needle.length && si < slice.length) {
    if (ni + 1 < needle.length) {
      const two = needle.slice(ni, ni + 2);
      const at = slice.indexOf(two, si);
      if (at >= 0 && at - si <= maxJump) {
        let run = 2;
        while (ni + run < needle.length && at + run < slice.length && needle[ni + run] === slice[at + run]) run++;
        if (firstHit < 0) firstHit = at;
        lastHit = at + run;
        matched += run;
        ni += run;
        si = at + run;
        continue;
      }
    }
    if (needle[ni] === slice[si]) {
      if (firstHit < 0) firstHit = si;
      lastHit = si + 1;
      matched += 1;
      ni += 1;
      si += 1;
    } else {
      ni += 1;
    }
  }
  if (firstHit < 0 || lastHit <= firstHit) return null;
  return {matched, start: firstHit, end: lastHit};
}

function fuzzyLocateInNormalized(normalized, needle, parts) {
  if (needle.length < 6 || !normalized.length) return null;
  const maxSlack = Math.max(24, Math.round(needle.length * 0.55));
  const minSpan = Math.max(4, needle.length - maxSlack);
  const maxSpan = needle.length + maxSlack;
  const aLen = Math.min(6, Math.max(3, Math.floor(needle.length / 4)));
  const probeOffsets = [...new Set([
    0,
    Math.max(0, Math.floor(needle.length / 3)),
    Math.max(0, Math.floor((needle.length * 2) / 3) - aLen),
    Math.max(0, needle.length - aLen),
  ])];
  const starts = [];
  const seenBucket = new Set();
  const pushStart = pos => {
    const s = Math.max(0, Math.min(normalized.length - 1, pos));
    const bucket = Math.floor(s / 2);
    if (seenBucket.has(bucket) || starts.length >= 64) return;
    seenBucket.add(bucket);
    starts.push(s);
  };
  for (const off of probeOffsets) {
    const probe = needle.slice(off, off + aLen);
    if (probe.length < 3) continue;
    let at = normalized.indexOf(probe);
    let hits = 0;
    while (at >= 0 && hits < 24) {
      pushStart(at - off);
      if (off > 0) pushStart(at - off - Math.min(16, Math.floor(maxSlack / 2)));
      at = normalized.indexOf(probe, at + 1);
      hits++;
    }
  }
  if (!starts.length) return null;
  const byLastPart = new Map();
  for (const estStart of starts) {
    const estEnd = Math.min(normalized.length, estStart + maxSpan + 16);
    const slice = normalized.slice(estStart, estEnd);
    const res = alignInSlice(needle, slice, maxSlack);
    if (!res) continue;
    const coverage = res.matched / needle.length;
    const spanLen = res.end - res.start;
    if (coverage < 0.72 || spanLen < minSpan || spanLen > maxSpan) continue;
    const hit = estStart + res.start;
    const firstPart = parts.findIndex(p => hit < p.stop);
    const lastPart = parts.findIndex(p => hit + spanLen <= p.stop);
    if (firstPart < 0 || lastPart < 0) continue;
    const gap = Math.abs(spanLen - needle.length);
    const prev = byLastPart.get(lastPart);
    if (!prev || coverage > prev.coverage + 1e-6 || (Math.abs(coverage - prev.coverage) <= 1e-6 && gap < prev.gap)) {
      byLastPart.set(lastPart, {hit, len: spanLen, coverage, gap, firstPart, lastPart});
    }
  }
  if (!byLastPart.size) return null;
  const ranked = [...byLastPart.values()].sort((a, b) => b.coverage - a.coverage || a.gap - b.gap);
  if (ranked.length > 1 && ranked[0].coverage - ranked[1].coverage < 0.15) return null;
  return {hit: ranked[0].hit, len: ranked[0].len};
}

// Manual selections can also belong to an expanded extra outside the narration scope.
// Returns {target} when matched inside a literal <details>, {ambiguous: true} when multiple literal <details> match,
// or {none: true} when no literal <details> in raw contains the text (e.g., a display regex wrapped the story in <details open>).
function foldedTarget(doc, snap, panel, text, scope) {
  if (!panel.open || panel.parentElement?.closest('details:not([open])')) return {ambiguous: true};
  const skip=cleanSkip(scope.skip ?? NARRATION_SKIP).filter(tag=>!['details','小剧场','theater'].includes(tag));
  const masked=storyScope(snap.raw,{body:[],skip}).masked;
  const needle=compact(doc,text);
  if (!needle) return {ambiguous: true};
  const title=compact(doc,panel.querySelector(':scope > summary')?.textContent || '');
  const stack=[], matches=[];
  let anyMatch=0;
  for (const tag of masked.matchAll(/<(\/?)(details)(?=[\s>])[^<>]*>/gi)) {
    if (!tag[1]) { stack.push(tag.index+tag[0].length); continue; }
    const start=stack.pop();
    if (start===undefined) continue;
    const raw=snap.raw.slice(start,tag.index);
    const heading=raw.match(/^\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i)?.[1];
    const content=stripVoiceTags(masked.slice(start,tag.index));
    const normContent=compact(doc,content);
    const matched = normContent.includes(needle)
      || (needle.length >= 6 && !!fuzzyLocateInNormalized(normContent, needle, [{start: 0, stop: normContent.length, end: tag.index}]));
    if (!matched) continue;
    anyMatch++;
    if (title && heading && compact(doc,heading)!==title) continue;
    matches.push(tag.index);
  }
  if (matches.length===1) return {target: {snap,text,end:matches[0],context:''}};
  if (anyMatch>0) return {ambiguous: true};
  return {none: true};
}

// Fallback mask for manual user selection when storyScope hid the selected text (e.g., inside <time>, outside <content>,
// or caught by an unclosed status tag). Still strictly excludes comments, code fences, thinking chains, styles/scripts, and plugin tags.
function manualFallbackMask(raw, {excludeDetails = true, keepVoiceText = false} = {}) {
  const text = String(raw ?? ''), ranges = [];
  const addRe = re => { for (const m of text.matchAll(re)) ranges.push([m.index, m.index + m[0].length]); };
  addRe(/<!--[\s\S]*?(?:-->|$)/g);
  addRe(/```[\s\S]*?(?:```|$)/g);
  addRe(/<(?:i-img|img)(?=[\s/>])[^<>]*>[^<]*<\/(?:i-img|img)\s*>|<(?:i-img|img)(?=[\s/>])[^<>]*\/?>/gi);
  if (keepVoiceText) {
    for (const m of text.matchAll(/(<(?:i-tts|tts)(?=[\s/>])[^>]*>)([\s\S]*?)(<\/(?:i-tts|tts)\s*>)/gi)) {
      const openEnd = m.index + m[1].length, body = m[2], closeStart = openEnd + body.length;
      const sep = Math.max(body.lastIndexOf('|'), body.lastIndexOf('｜'));
      ranges.push([m.index, sep >= 0 ? openEnd + sep + 1 : openEnd]);
      ranges.push([closeStart, m.index + m[0].length]);
    }
  } else {
    addRe(/<(?:i-tts|tts)(?=[\s/>])[^>]*>[\s\S]*?<\/(?:i-tts|tts)\s*>/gi);
  }
  addRe(/<(?:think_nya|report_nya)~?(?=[\s>/])[^>]*>[\s\S]*?(?:<\/(?:think_nya|report_nya)~?\s*>(?:\s*<!--\s*<\/think>\s*-->)?|$)/gi);
  addRe(/<think(?=[\s>/])[^>]*>[\s\S]*?(?:<\/think\s*>|<!--\s*<\/think>\s*-->|(?=<(?:think_nya|report_nya)~?(?:[\s>/]|$))|$)/gi);
  addRe(/<(thinking|reasoning|thought|analysis|style|script|sfx|ambience|bgm|outfit|bbi_image)(?=[\s>/])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi);
  if (excludeDetails) addRe(/<details(?=[\s>/])[^>]*>[\s\S]*?<\/details\s*>/gi);
  for (const span of phoneTagSpans(text)) ranges.push([span.start, span.end]);
  ranges.sort((a, b) => a[0] - b[0]);
  let masked = '', at = 0;
  for (const [start, end] of ranges) {
    if (end <= at) continue;
    const a = Math.max(at, start);
    masked += text.slice(at, a) + blankKeepLines(text.slice(a, end));
    at = end;
  }
  return masked + text.slice(at);
}

function lineParagraphs(masked, raw = masked) {
  const out = [];
  const rawLines = String(raw ?? masked).split('\n');
  let offset = 0;
  for (const [i, line] of masked.split('\n').entries()) {
    const clean = line.replace(/<[^>]+>/g, '').trim();
    const rawLine = rawLines[i] ?? line;
    if (clean) out.push({end: offset + rawLine.trimEnd().length});
    offset += line.length + 1;
  }
  return out;
}

function locateInMasked(doc, snap, masked, rawParts, {first, last, needle, text, scope}) {
  let offset = 0, normalized = '';
  const parts = rawParts.map(p => {
    const content = masked.slice(offset, p.end);
    offset = p.end;
    const start = normalized.length;
    normalized += compact(doc, content);
    return {start, stop: normalized.length, end: p.end, text: content.trim()};
  });
  // A whole paragraph disambiguates a short phrase repeated elsewhere in the same reply.
  // If display regexes or extra DOM nodes inside the <p> prevent whole-paragraph matching, fall back to the exact selection needle,
  // and when a display-only regex deleted/tweaked words inside the selection, locate uniquely via ordered chunk alignment.
  const context = first && first === last ? compact(doc, cleanElementText(first)) : '';
  let hit = -1, len = 0;
  if (context && context !== needle && context.includes(needle)) {
    const ctxHit = normalized.indexOf(context);
    if (ctxHit >= 0) {
      if (normalized.indexOf(context, ctxHit + 1) >= 0) return null;
      hit = ctxHit; len = context.length;
    }
  }
  if (hit < 0) {
    const needleHit = normalized.indexOf(needle);
    if (needleHit >= 0) {
      // Identical fragments without a unique location must not write into the wrong paragraph.
      if (normalized.indexOf(needle, needleHit + 1) >= 0) return null;
      hit = needleHit; len = needle.length;
    } else {
      const fuzzy = fuzzyLocateInNormalized(normalized, needle, parts)
        || (context && context !== needle && context.includes(needle) ? fuzzyLocateInNormalized(normalized, context, parts) : null);
      if (!fuzzy) return null;
      hit = fuzzy.hit; len = fuzzy.len;
    }
  }
  const firstPart = parts.findIndex(p => hit < p.stop), lastPart = parts.findIndex(p => hit + len <= p.stop);
  if (firstPart < 0 || lastPart < 0) return null;
  let insertion = parts[lastPart].end;
  const wrappers = new Set((scope.body ?? NARRATION_BODY).map(x => String(x).replace(/[<>/\s]/g, '').toLowerCase()));
  for (const [a, b, name] of blockRanges(snap.raw).sort((x, y) => y[0] - x[0])) {
    if (a < insertion && insertion < b && !wrappers.has(name)) insertion = b;
  }
  const nearby = parts.slice(Math.max(0, firstPart - 1), lastPart + 2).map(p => p.text.replace(/<[^>]*>/g, '')).join('\n');
  return {snap, text, end: insertion, context: nearby.slice(0, 4000)};
}

function storyRange(snap, range) {
  if (!snap || !range || range.collapsed) return null;
  const element = node => node?.nodeType === 1 ? node : node?.parentElement;
  const start = element(range.startContainer), end = element(range.endContainer);
  const body = start?.closest('#chat .mes[mesid] .mes_text');
  if (!body || !body.contains(end) || Number(body.closest('.mes').getAttribute('mesid')) !== snap.id) return null;
  const controls = 'button,input,textarea,[contenteditable=true],[data-sttts-pic],summary';
  const startCtrl = start.closest(controls), endCtrl = end.closest(controls);
  if (startCtrl && endCtrl && startCtrl === endCtrl) return null;
  if ((startCtrl && !start.closest(PASS_THROUGH_CHIP)) || (endCtrl && !end.closest(PASS_THROUGH_CHIP))) return null;
  const panel = start.closest('details');
  if (panel !== end.closest('details') || start.closest('details:not([open])') || end.closest('details:not([open])')) return null;
  const text = cleanRangeText(range);
  return text && text.length <= 12000 ? {start, end, panel, text} : null;
}

export function selectionMessage(ctx, id) {
  const message = ctx.chat?.[id];
  if (!storyMessage(message) || typeof message.mes !== 'string') return null;
  const chat = ctx.getCurrentChatId?.() ?? ctx.chatId ?? ctx.chat_id;
  const inGroup = ctx.groupId != null && ctx.groupId !== '';
  const group = inGroup ? ctx.groups?.find(g => String(g.id) === String(ctx.groupId)) : null;
  const card = ctx.characters?.[ctx.characterId];
  const authorCard = inGroup && !message.is_user ? ctx.characters?.find(c => c.avatar && c.avatar === message.original_avatar) : null;
  const character = inGroup ? (message.is_user ? group?.name || '群聊' : authorCard?.name || message.name || group?.name || '群聊')
    : card?.name || ctx.name2 || (!message.is_user ? message.name : '') || '未知角色';
  const characterId = inGroup ? (message.is_user ? `group:${ctx.groupId}` : authorCard?.avatar || character)
    : card?.avatar || character;
  const source = {chatId: String(chat ?? ''), character, characterId, messageId: id,
    chat: String(chat ?? '').replace(/\.jsonl$/i, '') || group?.name || character,
    sentAt: message.send_date};
  return {message, chat, id, raw: message.mes, swipe: message.swipe_id, source};
}

export function validSelectionMessage(snap, now) {
  return !!now && snap.chat === now.chat && snap.source.characterId === now.source.characterId
    && snap.raw === now.raw && snap.swipe === now.swipe && (snap.message === now.message
      || !!snap.source.sentAt && snap.source.sentAt === now.source.sentAt && snap.message.name === now.message.name);
}

export function selectedStoryTarget(doc, snap, range, scope = {}) {
  const found = storyRange(snap, range);
  if (!found) return null;
  const {start, end, panel, text} = found;
  if (panel) {
    const folded = foldedTarget(doc, snap, panel, text, scope);
    if (folded.target) return folded.target;
    if (folded.ambiguous) return null;
  }
  const needle = compact(doc, text);
  if (!needle) return null;
  const first = start.closest('p,li,blockquote'), last = end.closest('p,li,blockquote');
  const primaryMasked = stripVoiceTags(storyScope(snap.raw, scope).masked);
  const primary = locateInMasked(doc, snap, primaryMasked, paragraphs(snap.raw, scope), {first, last, needle, text, scope});
  if (primary) return primary;
  const fallbackMasked = manualFallbackMask(snap.raw, {excludeDetails: !panel});
  if (fallbackMasked !== primaryMasked) {
    const fallback = locateInMasked(doc, snap, fallbackMasked, lineParagraphs(fallbackMasked, snap.raw), {first, last, needle, text, scope});
    if (fallback) return fallback;
  }
  if (!/<(?:i-tts|tts)(?=[\s/>])/i.test(snap.raw)) return null;
  const voicedMasked = manualFallbackMask(snap.raw, {excludeDetails: !panel, keepVoiceText: true});
  return locateInMasked(doc, snap, voicedMasked, lineParagraphs(voicedMasked, snap.raw), {first, last, needle, text, scope});
}

function toolbarPosition(range, win, width) {
  const viewport=win.visualViewport;
  const left=viewport?.offsetLeft ?? 0, top=viewport?.offsetTop ?? 0;
  const right=left+(viewport?.width ?? win.innerWidth), bottom=top+(viewport?.height ?? win.innerHeight);
  const height=52, margin=8, handleGap=24;
  if (right-left<width+2*margin || bottom-top<height+2*margin) return null;
  const rects=Array.from(range.getClientRects?.() ?? []);
  if (!rects.length) rects.push(range.getBoundingClientRect?.());
  const visible=rects.filter(rect=>rect && rect.width>0 && rect.height>0
    && rect.right>left && rect.left<right && rect.bottom>top && rect.top<bottom);
  const last=visible.at(-1);
  if (!last) return null;
  const x=Math.max(left+margin,Math.min(last.right-width/2,right-width-margin));
  const below=last.bottom+handleGap;
  if (below+height<=bottom-margin) return {x,y:below};

  const y=Math.max(top+margin,Math.min((last.top+last.bottom-height)/2,bottom-height-margin));
  // When the last line is near the keyboard or window edge, keep the button out of the selected text.
  const clearSide=side=>visible.every(rect=>rect.bottom<=y || rect.top>=y+height
    || rect.right<=side || rect.left>=side+width);
  for (const side of [last.right+handleGap,last.left-margin-width]) {
    if (side>=left+margin && side+width<=right-margin && clearSide(side)) return {x:side,y};
  }
  const above=Math.min(...visible.map(rect=>rect.top))-handleGap-height;
  return above>=top+margin ? {x,y:above} : null;
}

export function createSelectionDraw({doc, hidden, drawEnabled = () => true, collectEnabled = () => true, message, valid, scope = () => ({}), draw, collect, notice}) {
  const win = doc.defaultView, viewport = win.visualViewport;
  const requestFrame = win.requestAnimationFrame?.bind(win) ?? (callback => win.setTimeout(callback, 16));
  const cancelFrame = win.cancelAnimationFrame?.bind(win) ?? win.clearTimeout.bind(win);
  let target = null, toolbar = null, frame = null, working = '', matchedRange = null, disposed = false;
  function closeToolbar() { toolbar?.remove(); toolbar = null; }
  function hide() { closeToolbar(); target = null; matchedRange = null; }
  const canDraw = snap => !hidden() && drawEnabled() && typeof draw === 'function' && (!snap.message || storyReply(snap.message));
  const canCollect = () => collectEnabled() && typeof collect === 'function';
  function capture() {
    frame = null;
    if (working === 'draw' || (!canCollect() && (hidden() || !drawEnabled() || typeof draw !== 'function'))) { hide(); return; }
    const selection = doc.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) { hide(); return; }
    const range = selection.getRangeAt(0);
    const sameRange = matchedRange && range.startContainer === matchedRange.startContainer
      && range.endContainer === matchedRange.endContainer && range.startOffset === matchedRange.startOffset
      && range.endOffset === matchedRange.endOffset;
    if (!sameRange || !valid(target.snap)) {
      const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const mes = node?.closest('#chat .mes[mesid]'), snap = mes && message(Number(mes.getAttribute('mesid')));
      const picked = storyRange(snap, range);
      if (!picked || !valid(snap)) { hide(); return; }
      target = {snap, text: picked.text, draw: undefined, saved: false};
      matchedRange = {startContainer: range.startContainer, endContainer: range.endContainer,
        startOffset: range.startOffset, endOffset: range.endOffset};
    }
    if (canDraw(target.snap) && target.draw === undefined) target.draw = selectedStoryTarget(doc, target.snap, range, scope());
    const options = [
      ...(canDraw(target.snap) && target.draw ? [['draw', 'paint', '生图']] : []),
      ...(canCollect() ? [['collect', 'bookmark', target.saved ? '已收录' : '收录']] : [])
    ];
    const position = options.length && toolbarPosition(range, win, options.length * 52 + 8);
    if (!position) { closeToolbar(); return; }
    const signature = options.map(([, , label]) => label).join();
    if (toolbar?.dataset.actions !== signature) {
      closeToolbar();
      toolbar = doc.createElement('div');
      toolbar.className = 'sttts-selection-actions';
      toolbar.dataset.actions = signature;
      toolbar.setAttribute('role', 'group');
      toolbar.setAttribute('aria-label', '正文选句');
      for (const [action, glyph, label] of options) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.dataset.selection = action;
        button.innerHTML = icon(glyph) + `<span>${label}</span>`;
        button.disabled = action === 'collect' && target.saved;
        button.addEventListener('pointerdown', event => event.preventDefault());
        button.addEventListener('click', event => {
          event.preventDefault(); event.stopPropagation();
          if (action === 'draw') activate(target?.draw);
          else save(target);
        });
        toolbar.append(button);
      }
      doc.body.append(toolbar);
    }
    toolbar.style.left = position.x + 'px';
    toolbar.style.top = position.y + 'px';
  }
  function schedule() { if (!disposed && frame === null) frame = requestFrame(capture); }
  async function activate(selected) {
    if (!selected || working) return;
    working = 'draw';
    hide();
    try {
      if (!canDraw(selected.snap) || !valid(selected.snap)) throw Error('正文已经变化，请重新选择文字');
      await draw(selected);
    } catch (error) { notice(error.message); }
    finally { working = ''; }
  }
  async function save(selected) {
    if (!selected || working || selected.saved || !canCollect()) return;
    working = 'collect';
    try {
      if (!valid(selected.snap)) throw Error('正文已经变化，请重新选择文字');
      await collect(selected);
      selected.saved = true;
      schedule();
    } catch (error) { notice(error.message); }
    finally { working = ''; }
  }
  const listeners = [[doc, 'selectionchange'], [doc, 'pointerup', {passive: true}], [doc, 'touchend', {passive: true}], [win, 'scroll', {capture: true, passive: true}], [win, 'resize', {passive: true}],
    [viewport, 'scroll', {passive: true}], [viewport, 'resize', {passive: true}]];
  for (const [source, event, opts] of listeners) source?.addEventListener(event, schedule, opts);
  return {
    refresh() { if (target) { if (valid(target.snap)) schedule(); else hide(); } },
    forMessage(id) { return target?.snap.id === id && canDraw(target.snap) ? target.draw : null; },
    activate,
    dispose() {
      disposed = true;
      if (frame !== null) cancelFrame(frame);
      hide();
      for (const [source, event, opts] of listeners) source?.removeEventListener(event, schedule, opts);
    }
  };
}

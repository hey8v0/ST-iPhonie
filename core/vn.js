// 视觉小说: the story read as a galgame. Its settings, the story cut into pages (core of the stage in vn-stage.js),
// the 立绘 (with their 表情 and 动作) and the requests that draw them, and the cut-out that takes the plain background
// off a drawn 立绘.
import {narrationPieces} from './narration.js';
import {storyScope, NARRATION_SKIP, NARRATION_BODY, cleanSkip} from './story-scope.js';
import {normalizeModels, normalizeMoveFiles} from './model-files.js';
import {visualEmotion, visualEffects, matchesVisualWord, visualWordEmotion, visualWordHits, doneBy} from './visual-emotion.js';
import {activeStyle, sizeFor, tavernPicture} from './draw.js';
import {isV5} from './novelai.js';

/** What a 立绘 asks of the picture, after the 画风 and before the character's own looks. Editable in the app. The
 *  background is added by the plugin (a flat key colour that is easy to take off), unless the rule names one. */
export const SPRITE_RULE = 'solo, cowboy shot, standing, facing viewer, looking at viewer';
const OLD_RULE = 'solo, cowboy shot, standing, facing viewer, looking at viewer, arms at sides, simple background, white background';
export const SPRITE_NEGATIVE = 'multiple views, text, watermark, signature, frame, border, scenery, cropped head, gradient background, shadow';
/** Seconds per character typed, from 慢 to 瞬间 (0: the page shows at once). */
export const VN_SPEEDS = Object.freeze([0.07, 0.045, 0.028, 0.015, 0]);
export const VN_SPEED_NAMES = Object.freeze(['慢', '稍慢', '中', '快', '瞬间']);
export const VN_WAITS = Object.freeze([0.6, 1.2, 2, 3]);
export const VN_FONTS = Object.freeze({s: '小', m: '中', l: '大'});
/** tavern: the tavern's theme colours; phone: the phone's (a copy kept in palette, taken by the 视觉小说 App). */
export const VN_BOXES = Object.freeze({night: '夜幕', day: '晴空', sakura: '樱色', ink: '墨染', tavern: '跟随酒馆', phone: '跟随小手机'});
/** 对白版式: classic bottom frame, comic speech bubble (upper half, follows speaker), or vertical manga strip. */
export const VN_LAYOUTS = Object.freeze({classic: '经典底框', comic: '漫画气泡', vertical: '竖排对白'});
const LIMIT = {cast: 200, rule: 16384, url: 1000, name: 60, actions: 24, words: 20, label: 12, tags: 300, alts: 8, outfits: 6, appearance: 32768};
export const VN_PROMPT_LIMITS = Object.freeze({rule: LIMIT.rule, appearance: LIMIT.appearance});
export function assertVnPrompts(patch) {
  if (!patch || typeof patch !== 'object') return;
  if (typeof patch.rule === 'string' && patch.rule.length > LIMIT.rule) {
    throw Error(`立绘规则超出本地保存上限（当前 ${patch.rule.length} 字符，上限 ${LIMIT.rule} 字符），已保留原内容未覆盖`);
  }
  if (patch.cast && typeof patch.cast === 'object') {
    for (const [name, entry] of Object.entries(patch.cast)) {
      for (const outfit of Array.isArray(entry?.outfits) ? entry.outfits : []) {
        if (typeof outfit?.appearance === 'string' && outfit.appearance.length > LIMIT.appearance) {
          const label = String(outfit.label || '').trim() ? `「${name} · ${String(outfit.label).trim()}」` : `「${name}」`;
          throw Error(`立绘形象${label}的外貌 tag 超出本地保存上限（当前 ${outfit.appearance.length} 字符，上限 ${LIMIT.appearance} 字符），已保留原内容未覆盖`);
        }
      }
    }
  }
}

/**
 * 表情: one 立绘 each, picked by a line's 情绪 (a word or a director's note, English or Chinese). tags: what is added
 * to the 立绘's prompt to draw it.
 */
export const EXPRESSIONS = Object.freeze([
  {id: 'happy', label: '开心', tags: 'smile, happy, open mouth'},
  {id: 'angry', label: '生气', tags: 'angry, frown, v-shaped eyebrows, clenched teeth'},
  {id: 'sad', label: '难过', tags: 'sad, tears, teary eyes, frown'},
  {id: 'surprised', label: '惊讶', tags: 'surprised, wide-eyed, open mouth'},
  {id: 'shy', label: '害羞', tags: 'blush, embarrassed, looking away, shy'},
]);
/** The 表情 a 情绪 names; in a longer note (「强忍着眼泪，却努力笑着」) the one named first. */
export const expressionOf = visualEmotion;

export const defaultVn = () => ({speed: 2, wait: 1, voice: true, narrate: false, font: 'm', box: 'night', layout: 'classic', opacity: 0.86, effects: true, rule: SPRITE_RULE, palette: null, skip: [], cast: {}, moves: [], globalActions: []});
const pick = (value, list, fallback) => list.includes(value) ? value : fallback;
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/+-]+\))$/i;
const PALETTE = ['box', 'box2', 'ink', 'soft', 'plate', 'plateInk', 'line'];
function normalizePalette(p) {
  if (!p || typeof p !== 'object') return null;
  const out = {};
  for (const k of PALETTE) { const c = String(p[k] ?? '').trim(); if (!COLOR.test(c)) return null; out[k] = c; }
  return out;
}
const words = (value,max=LIMIT.label) => [...new Set((Array.isArray(value) ? value : String(value ?? '').split(/[,，、;；\s]+/)).map(w => String(w).trim().slice(0, max)).filter(Boolean))].slice(0, LIMIT.words);
/**
 * cast: {name: {sprite, at, seed, alts, mix, looks: {id: {sprite, at, alts, mix}}, actions: [{id, label, tags, words}],
 * outfits: [{id, label, appearance, sprite, at, seed, alts, mix, looks}]}} — each character's 立绘 (files in the
 * tavern's images, so every device sees them). sprite is the usual one; looks hold the 表情 (EXPRESSIONS ids) and 动作
 * (the character's own actions: what to draw, and the words that bring them on). Each picture can have others in its
 * group (alts: [{sprite, at, seed?}]): sprite is the one in use, or with mix they take turns at random. 形象 (outfits:
 * a school uniform, a monk's robe) each have a whole set of their own; which one a chat uses is kept in that chat.
 * models: VRM / Live2D models (core/model-files.js normalizeModels); useModel: the one the stage shows in place of the
 * 立绘 ('' = the 立绘).
 */
const urlOf = value => tavernPicture(text(value, LIMIT.url));
function normalizeAlts(list) {
  const out = [], seen = new Set();
  for (const a of Array.isArray(list) ? list : []) {
    const sprite = urlOf(a?.sprite), seed = Number(a?.seed);
    if (!sprite || seen.has(sprite)) continue;
    seen.add(sprite);
    out.push({sprite, at: Number(a.at) || 0, ...(Number.isInteger(seed) && seed >= 0 ? {seed} : {})});
  }
  return out.slice(0, LIMIT.alts);
}
/** One picture and its group; null when there is none. */
function normalizeGroup(g) {
  const sprite = urlOf(g?.sprite), alts = normalizeAlts(g?.alts).filter(a => a.sprite !== sprite);
  if (!sprite && !alts.length) return null;
  // A group without the one in use: the first of the others is used.
  const [use, ...rest] = sprite ? [{sprite, at: Number(g.at) || 0}, ...alts] : alts;
  return {sprite: use.sprite, at: use.at, alts: rest, mix: g.mix === true && rest.length > 0};
}
/** A set of 立绘: the usual one (with its seed), the 表情 and 动作 pictures. */
function normalizeSet(c, ids) {
  const looks = {};
  for (const [id, look] of Object.entries(c?.looks && typeof c.looks === 'object' ? c.looks : {})) {
    const g = (ids.has(id) || /^a-[\w-]{1,38}$/.test(id)) && normalizeGroup(look);
    if (g) looks[id] = g;
  }
  const base = normalizeGroup(c), seed = Number(c?.seed);
  return {sprite: base?.sprite || '', at: base?.at || 0, alts: base?.alts || [], mix: !!base?.mix,
    ...(base && Number.isInteger(seed) && seed >= 0 ? {seed} : {}), looks};
}
function cleanActions(items) {
  return (Array.isArray(items) ? items : []).slice(0, LIMIT.actions).map(a => ({id: text(a?.id, 40), label: text(a?.label, LIMIT.label), tags: text(a?.tags, LIMIT.tags), words: words(a?.words,a?.kind==='expression'?80:LIMIT.label), ...(a?.kind==='expression'?{kind:'expression'}:{})})).filter(a => /^a-[\w-]+$/.test(a.id) && a.label);
}
export function actorActions(vn,entry) {
  return [...(entry?.actions || []), ...(vn.globalActions || []).filter(a=>!entry?.hiddenActions?.includes(a.id))];
}
function normalizeCast(value,globals) {
  const cast = {};
  for (const [name, c] of Object.entries(value && typeof value === 'object' ? value : {}).slice(0, LIMIT.cast)) {
    const key = String(name).trim().slice(0, LIMIT.name);
    if (!key || !c || typeof c !== 'object') continue;
    const actions = cleanActions(c.actions);
    const hiddenActions = Array.isArray(c.hiddenActions) ? c.hiddenActions.filter(id => globals.some(a => a.id===id)) : [];
    const ids = new Set([...EXPRESSIONS.map(e => e.id), ...actions.map(a => a.id)]);
    const outfits = (Array.isArray(c.outfits) ? c.outfits : []).slice(0, LIMIT.outfits)
      .map(o => ({id: text(o?.id, 40), label: text(o?.label, LIMIT.label), appearance: text(o?.appearance, LIMIT.appearance), ...normalizeSet(o, ids)}))
      .filter(o => /^o-[\w-]+$/.test(o.id) && o.label);
    const set = normalizeSet(c, ids), {models, useModel} = normalizeModels(c);
    if (!set.sprite && !Object.keys(set.looks).length && !actions.length && !hiddenActions.length && !outfits.length && !models.length) continue;
    cast[key] = {...set, actions, outfits, ...(hiddenActions.length ? {hiddenActions} : {}), ...(models.length ? {models, useModel} : {})};
  }
  return cast;
}
export function normalizeVn(value) {
  const base = defaultVn(), v = value && typeof value === 'object' ? value : {};
  const opacity = Number(v.opacity), globals=cleanActions(v.globalActions);
  return {
    speed: pick(Number(v.speed), [0, 1, 2, 3, 4], base.speed),
    wait: pick(Number(v.wait), [0, 1, 2, 3], base.wait),
    voice: v.voice !== false,
    narrate: v.narrate === true,
    font: Object.hasOwn(VN_FONTS, v.font) ? v.font : base.font,
    box: Object.hasOwn(VN_BOXES, v.box) ? v.box : base.box,
    layout: Object.hasOwn(VN_LAYOUTS, v.layout) ? v.layout : base.layout,
    opacity: Number.isFinite(opacity) ? Math.min(1, Math.max(0.3, Math.round(opacity * 100) / 100)) : base.opacity,
    effects: v.effects !== false,
    rule: typeof v.rule === 'string' ? (v.rule === OLD_RULE ? SPRITE_RULE : v.rule.slice(0, LIMIT.rule)) : base.rule,
    palette: normalizePalette(v.palette),
    // 不演的标签: parts of the story the stage leaves out (on top of 整篇朗读's list).
    skip: cleanSkip(v.skip),
    // 模型的动作文件 (.vrma) the user added, for every VRM character.
    moves: normalizeMoveFiles(v.moves),
    globalActions:globals, cast: normalizeCast(v.cast,globals),
  };
}

/** The tavern files the 视觉小说 cast uses (立绘 in user/images, 模型 in user/files), each once. */
export function castFiles(cast) {
  const out = new Set();
  for (const m of JSON.stringify(cast || {}).matchAll(/"(\/?user\/(?:images|files)\/[^"\\]+)"/g)) out.add(m[1]);
  return [...out];
}
/** The cast with files moved ({old path: new path}) pointing at where they are now. */
export function moveCastFiles(cast, moved) {
  let text = JSON.stringify(cast ?? {});
  for (const [from, to] of Object.entries(moved || {})) if (from !== to) text = text.split(JSON.stringify(from)).join(JSON.stringify(to));
  return JSON.parse(text);
}

/** The set of 立绘 a character wears: the 形象 (outfit id) when it has pictures, else their own. */
export function setOf(entry, outfit = '') {
  const o = outfit && (entry?.outfits || []).find(x => x.id === outfit);
  return o && (o.sprite || Object.keys(o.looks || {}).length) ? o : entry;
}
/** A picture of a group: the one in use; with mix, any of them at random (another than the one shown, when it can). */
function fromGroup(g, last, random) {
  if (!g?.sprite) return '';
  const pool = [g.sprite, ...(g.alts || []).map(a => a.sprite)];
  if (!g.mix || pool.length < 2) return g.sprite;
  const others = pool.filter(u => u !== last);
  return others[Math.floor(random() * others.length) % others.length];
}
/**
 * The 动作 a line is acted with: the one whose words are found nearest to it, in its 情绪, the story just before it
 * (context) or right after it (after), and done by them (name; names: the others who may be named there).
 * {action, word, where: 'emotion' | 'before' | 'after'} or null.
 */
export function actionFor(actions, {emotion = '', context = '', after = '', name = '', names = []} = {}) {
  const before = String(context || ''), next = String(after || '');
  let best = null;
  for (const a of actions || []) {
    if (a.kind === 'expression') continue;
    for (const w of a.words || []) {
      const found = [
        ...visualWordHits(emotion, w).map(h => ({...h, where: 'emotion', far: 0})),
        ...visualWordHits(before, w).filter(h => !name || doneBy(before, h.at, name, names)).map(h => ({...h, where: 'before', far: before.length - h.end})),
        ...visualWordHits(next, w).filter(h => !name || doneBy(next, h.at, name, names)).map(h => ({...h, where: 'after', far: h.at})),
      ];
      for (const h of found) if (!best || h.far < best.far) best = {action: a, word: h.text, where: h.where, far: h.far};
    }
  }
  return best && {action: best.action, word: best.word, where: best.where};
}

/**
 * The 立绘 to show for a line: its 动作 (actionFor) first, then the 表情 of its 情绪, then the usual one. Only pictures
 * that were made count; '' when the character has none. outfit: the 形象 this chat uses (a 动作 it has no picture of
 * is shown in their own clothes); last: the picture on the stage now (a group taking turns shows another).
 * why: an object told what was chosen and why ({kind: 'action' | 'expression' | 'usual', label, word, where}).
 */
export function pickLook(entry, {emotion = '', context = '', after = '', name = '', names = [], outfit = '', last = '', random = Math.random, why = null} = {}) {
  if (!entry) return '';
  const tell = info => { if (why) Object.assign(why, info); };
  const set = setOf(entry, outfit), looks = set.looks || {};
  const drawn = (entry.actions || []).filter(a => a.kind !== 'expression' && (looks[a.id]?.sprite || entry.looks?.[a.id]?.sprite));
  const act = actionFor(drawn, {emotion, context, after, name, names});
  if (act) { tell({kind: 'action', label: act.action.label, word: act.word, where: act.where}); return fromGroup(looks[act.action.id]?.sprite ? looks[act.action.id] : entry.looks[act.action.id], last, random); }
  const feeling=expressionOf(emotion);
  for(const a of entry.actions||[])if(a.kind==='expression'&&looks[a.id]?.sprite&&a.words.some(w=>matchesVisualWord(emotion,w)||(feeling&&visualWordEmotion(w)===feeling))){tell({kind:'expression',label:a.label,word:emotion});return fromGroup(looks[a.id],last,random);}
  const e = feeling;
  if (e && looks[e]?.sprite) { tell({kind: 'expression', label: EXPRESSIONS.find(x => x.id === e)?.label || e, word: emotion}); return fromGroup(looks[e], last, random); }
  tell({kind: 'usual', label: '', word: emotion});
  return set.sprite ? fromGroup(set, last, random) : '';
}

/**
 * A change to one character's pictures, as {entry, gone} (gone: files no longer used). look: '' for the usual one;
 * outfit: the 形象 ('' for their own). url: a new picture — in place of the one in use, or with add, joining its group
 * as the one in use. use: an url of the group to use. drop: an url to take out (true: the one in use; the next one
 * takes its place). mix: whether the group takes turns. dropOutfit: the 形象 goes, with all its pictures.
 */
export function editLook(entry, {look = '', outfit = '', url = '', add = false, use = '', drop = '', mix, seed, dropOutfit = false, now = Date.now()} = {}) {
  const next = structuredClone(entry || {sprite: '', looks: {}, actions: [], outfits: []});
  next.looks ??= {}; next.actions ??= []; next.outfits ??= [];
  const gone = [];
  const filesOf = set => [set.sprite, ...(set.alts || []).map(a => a.sprite), ...Object.values(set.looks || {}).flatMap(g => [g.sprite, ...(g.alts || []).map(a => a.sprite)])].filter(Boolean);
  let set = next;
  if (outfit) {
    const at = next.outfits.findIndex(o => o.id === outfit);
    if (at < 0) throw Error('这个形象已经不在了');
    if (dropOutfit) { gone.push(...filesOf(next.outfits[at])); next.outfits.splice(at, 1); return {entry: next, gone}; }
    set = next.outfits[at];
    set.looks ??= {};
  }
  const g = look ? (set.looks[look] ??= {sprite: '', at: 0, alts: [], mix: false}) : set;
  g.alts ??= [];
  const base = !look, oldSeed = set.seed;
  const putSeed = value => { if (!base) return; if (Number.isInteger(value) && value >= 0) set.seed = value; else delete set.seed; };
  if (url) {
    if (add && g.sprite) g.alts.unshift({sprite: g.sprite, at: g.at || 0, ...(base && Number.isInteger(oldSeed) && oldSeed >= 0 ? {seed: oldSeed} : {})});
    else if (g.sprite && g.sprite !== url) gone.push(g.sprite);
    g.sprite = url; g.at = now;
    putSeed(Number(seed));
    while (g.alts.length > LIMIT.alts) gone.push(g.alts.pop().sprite);
  }
  if (use && use !== g.sprite) {
    const i = g.alts.findIndex(a => a.sprite === use);
    if (i >= 0) {
      const [picked] = g.alts.splice(i, 1);
      if (g.sprite) g.alts.unshift({sprite: g.sprite, at: g.at || 0, ...(base && Number.isInteger(oldSeed) && oldSeed >= 0 ? {seed: oldSeed} : {})});
      g.sprite = picked.sprite; g.at = picked.at || now;
      putSeed(picked.seed);
    }
  }
  if (drop) {
    const target = drop === true ? g.sprite : drop;
    if (target && target === g.sprite) {
      gone.push(target);
      const [after] = g.alts.splice(0, 1);
      g.sprite = after?.sprite || ''; g.at = after?.at || 0;
      putSeed(after?.seed);
    } else if (target) {
      const i = g.alts.findIndex(a => a.sprite === target);
      if (i >= 0) { gone.push(target); g.alts.splice(i, 1); }
    }
  }
  if (typeof mix === 'boolean') g.mix = mix;
  if (g.alts.length === 0) g.mix = false;
  if (look && !g.sprite) delete set.looks[look];
  return {entry: next, gone};
}

/** A text box holds about three lines: longer prose and lines are cut into pages at a sentence end. */
export const PAGE = 90;
const STRONG = ['。', '！', '？', '!', '?', '…', '；', ';', '.'], SOFT = ['，', ',', '、', ' '];
export function pages(value, max = PAGE) {
  const out = [];
  let rest = String(value ?? '').replace(/\s+/g, ' ').trim();
  while (rest) {
    if (rest.length <= max) { out.push(rest); break; }
    const head = rest.slice(0, max), last = list => Math.max(...list.map(c => head.lastIndexOf(c)));
    let cut = last(STRONG);
    if (cut <= max / 3) cut = Math.max(cut, last(SOFT));
    const at = cut > max / 3 ? cut + 1 : max;
    // Closing quotes and brackets stay with what they close.
    let end = at;
    while (end < rest.length && /[」』”’）)】]/.test(rest[end])) end++;
    out.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return out.filter(Boolean);
}

/**
 * One message as the steps of the stage, in story order:
 *   {kind: 'bg', url}                         a picture of the story becomes the background
 *   {kind: 'say', role, text, line, part, emotion}  a voice line (line: its index among the message's lines; part: its page)
 *   {kind: 'narrate', text}                   the story between them
 *   {kind: 'sound', index} / {kind: 'bgm', index}   a sound tag / a <bgm> of the message, where it is in the story
 * lines: the message's voice lines with their places (start, end); pics: [{start, url}] (drawn pictures only);
 * sounds / bgm: [{start, index}].
 * The parts not read aloud by 整篇朗读 (thinking, status bars, code, the phone's tags) are not shown either.
 */
export function storySteps(raw, lines = [], {pics = [], sounds = [], bgm = [], skip = NARRATION_SKIP, body = NARRATION_BODY, max = PAGE} = {}) {
  const {text: source, masked, contains} = storyScope(raw, {skip, body});
  const hidden = (a, b) => !contains(a, b);
  const out = [];
  const prose = (a, b) => { if (b > a) for (const piece of narrationPieces(masked.slice(a, b))) for (const page of pages(piece, max)) out.push({kind: 'narrate', text: page}); };
  const point = (list, kind) => list.filter(p => Number.isFinite(p?.start) && (kind !== 'bg' || p.url)).map(p => ({point: kind, p, start: p.start, end: p.start}));
  const events = [
    ...lines.map((l, i) => ({l, i, start: l?.tagOnly&&Number.isFinite(l.displayStart)?l.displayStart:l?.start, end: l?.end})).filter(x => Number.isFinite(x.start) && Number.isFinite(x.end)),
    ...point(pics, 'bg'), ...point(sounds, 'sound'), ...point(bgm, 'bgm'),
  ].sort((a, b) => a.start - b.start || Number(!a.point) - Number(!b.point));
  let at = 0;
  for (const e of events) {
    if (e.point) {
      prose(at, Math.max(at, e.start)); at = Math.max(at, e.start);
      out.push(e.point === 'bg' ? {kind: 'bg', url: e.p.url} : {kind: e.point, index: e.p.index});
      continue;
    }
    if (e.start < at) continue;
    prose(at, e.start);
    if (!hidden(e.start, e.end)) {
      const shown = String(e.l.translation || e.l.text || '').trim();
      pages(shown, max).forEach((page, part) => out.push({kind: 'say', role: String(e.l.role || ''), text: page, line: e.i, part, emotion: String(e.l.emotion || '')}));
    }
    at = e.end;
  }
  prose(at, source.length);
  // Consecutive images need a page boundary, including galleries with no prose between images.
  for (let i = out.length - 1; i >= 0; i--) if (out[i].kind === 'bg' && (!out[i + 1] || out[i + 1].kind === 'bg')) out.splice(i + 1, 0, {kind: 'narrate', text: '', imageOnly: true});
  return out;
}

/** Pictures other plugins put in the story (<img src>, ![](url)): [{start, url}], where they are. */
export function inlinePictures(raw) {
  const text = String(raw ?? ''), out = [];
  for (const m of text.matchAll(/<img\b[^<>]*?\bsrc\s*=\s*["']([^"']+)["'][^<>]*>|!\[[^\]]*\]\(([^)\s]+)[^)]*\)/gi)) {
    const url = (m[1] || m[2] || '').trim();
    if (/^(https?:|\/|data:image\/|blob:)/i.test(url)) out.push({start: m.index, url});
  }
  return out;
}

/** What the user wrote, as pages said by them (their own message has no voice lines). */
export function userSteps(raw, name, max = PAGE) {
  const out = [];
  for (const piece of narrationPieces(String(raw ?? '').replace(/```[\s\S]*?(?:```|$)/g, ' '))) for (const page of pages(piece, max)) out.push({kind: 'say', role: String(name || '你'), text: page, user: true});
  return out;
}

/** How a line is acted on the stage, from its 情绪 (a word or a director's note): 'shake', 'hop' or ''. */
export const stageMove = emotion => visualEffects(emotion).move;

/**
 * How a line is acted, from its 情绪 (a word or a director's note; the feeling named first wins): move — the speaker
 * shakes, hops, bounces, trembles or sinks; mark — a sign over their head (anger, surprise, sweat, heart, blush, note,
 * drop, dots, sigh); burst — sparkles or hearts around them; tint — the edges of the screen glow red, blue, pink or
 * dark; punch — the picture jumps closer for a moment.
 */
export const lineFx = visualEffects;

/**
 * How a line is staged beyond lineFx, so that lines alike are not all acted alike: the move (one of several for its
 * feeling, picked by `seed`), a pose held while it is said (approach, turn, tilt, sink, droop, shrink, lean), the
 * camera (push, snap, close, zoom, pull, drift, sway, tilt), light around the speaker (glints, bokeh, hearts), the
 * edges (tint), lines rushing in, whether it is strong enough for a cut-in, letterbox bars for a quiet moment, and the
 * tone its words are typed in (toneOf).
 */
const STAGE = {
  happy: {move: ['bounce', 'hop', 'sway', 'bounce'], camera: ['', 'drift', 'push', ''], burst: ['glints', 'glints', 'hearts']},
  angry: {move: ['shake', 'stomp', 'lunge'], camera: ['snap', 'close', 'zoom'], cut: true},
  sad: {move: ['', ''], pose: ['sink', 'droop'], camera: ['push', 'close', 'pull'], bars: true},
  surprised: {move: ['hop', 'recoil', 'hop'], camera: ['snap', 'zoom', 'snap'], cut: true},
  shy: {move: ['', 'sway', ''], pose: ['shrink', 'turn', 'tilt'], camera: ['', 'push', 'drift'], burst: ['bokeh', 'hearts', 'bokeh']},
  nervous: {move: ['tremble', 'tremble'], pose: ['', 'shrink'], camera: ['sway', 'tilt']},
  fearful: {move: ['tremble', 'recoil'], pose: ['shrink', ''], camera: ['sway', 'zoom', 'tilt'], cut: true},
  tired: {move: ['', ''], pose: ['droop', 'sink'], camera: ['', 'pull']},
  confused: {move: ['', ''], pose: ['tilt', 'tilt', ''], camera: ['tilt', '']},
  tender: {move: ['sway', ''], pose: ['approach', 'approach', 'tilt'], camera: ['push', 'close', 'drift'], burst: ['bokeh', 'hearts', 'bokeh'], bars: true},
  sulky: {move: ['puff', ''], pose: ['turn', 'turn', ''], camera: ['tilt', '']},
  worried: {move: ['', 'tremble'], pose: ['shrink', ''], camera: ['sway', 'push']},
  curious: {move: ['', 'hop'], pose: ['lean', 'tilt'], camera: ['tilt', 'push']},
  moved: {move: ['', ''], pose: ['approach', 'sink'], camera: ['push', 'close'], burst: ['glints', 'bokeh'], bars: true},
};
/** A steady number for a value (the same line is always acted the same way). */
export function hashOf(value) {
  let h = 2166136261;
  for (const c of String(value)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
}
const pickOf = (list, n) => list?.length ? list[n % list.length] : '';
/**
 * The tone a line's words are typed in: 'shout' (！！, ！？, or a sharp feeling with ！), 'whisper' (in （）, or said
 * softly), 'tremble' (afraid, nervous), 'slow' (sad, tired), 'bounce' (happy) or ''.
 */
export function toneOf(text, emotion = '') {
  const t = String(text || '').trim(), e = String(emotion || ''), feel = visualEmotion(e);
  if (/^[（(][\s\S]*[）)]$/.test(t) || /小声|低声|轻声|悄悄|耳语|呢喃|嘀咕|喃喃|whisper|murmur|mutter/i.test(e)) return 'whisper';
  if (/[！!]{2,}|[！!][？?]|[？?][！!]/.test(t) || /[！!]/.test(t) && ['angry', 'surprised', 'fearful'].includes(feel) || /大喊|大叫|怒吼|吼道|尖叫|喊道|\bshout|\byell|scream/i.test(e)) return 'shout';
  if (feel === 'fearful' || feel === 'nervous') return 'tremble';
  if (feel === 'sad' || feel === 'tired') return 'slow';
  if (feel === 'happy') return 'bounce';
  return '';
}
const MARK_FOR = {
  happy: 'note', angry: 'anger', sad: 'drop', surprised: 'surprise', shy: 'blush',
  nervous: 'sweat', fearful: 'sweat', tired: 'sigh', confused: 'dots',
  tender: 'heart', sulky: 'anger', worried: 'sweat', curious: 'dots', moved: 'heart',
};
/** lineFx and more for one line: {move, pose, camera, burst, tint, lines, mark, cut, bars, tone, feel, thought}; seed: the line itself. */
export function lineStage(emotion, text = '', seed = '') {
  const base = visualEffects(emotion), feel = visualEmotion(emotion), s = STAGE[feel] || {}, tone = toneOf(text, emotion), k = hashOf(`${seed}|${text}`);
  const strong = tone === 'shout';
  const trimmed = String(text || '').trim();
  const thought = tone === 'whisper' && (/^[（(][\s\S]*[）)]$/.test(trimmed) || /内心|心想|暗想|默念|独白|thought|inner/i.test(String(emotion || '')));
  return {
    move: s.move ? pickOf(s.move, k) : base.move,
    pose: pickOf(s.pose, k >>> 3),
    camera: s.camera ? pickOf(s.camera, k >>> 6) || (strong ? 'snap' : '') : strong ? 'snap' : base.camera,
    burst: s.burst ? pickOf(s.burst, k >>> 9) : base.burst,
    tint: base.tint,
    lines: base.lines || (strong ? 'light' : ''),
    mark: base.mark || MARK_FOR[feel] || '',
    cut: strong && (!!s.cut || /[！!]{2,}/.test(String(text))),
    bars: !!s.bars && (k >>> 12) % 3 !== 0,
    tone, feel, thought,
  };
}

/**
 * What the story between the lines does to the stage: weather — every kind it names, in order, at most two, joined
 * with '+' ('rain', 'storm' (rain and lightning), 'snow', 'petals', 'leaves', 'stars', 'shooting' (falling stars),
 * 'fireflies', 'embers', 'fog', 'dust', 'sparkles', 'bubbles', 'wind', 'fireworks'); 'clear' when it stops or they go
 * inside (which ends what was named before it); '' when it says nothing. Then a flash (lightning, boom), a heartbeat,
 * a blackout (眼前一黑), memory (回忆, 梦里: old-photo colours), impact (a blow lands), glitch (what is seen or heard
 * goes wrong), rays (light pouring in), grade — the light of the scene named last (night, dusk, dawn, day, warm
 * lamplight, cold) — and skip: the time gone by when the text opens with it (第二天清晨, 三天后), for a card.
 */
const WEATHER = [
  ['storm', /暴风雨|雷雨|狂风暴雨|暴雨如注|电闪雷鸣|thunderstorm|\bstorm/gi],
  ['rain', /下雨|下起了?(?:大|小|细|暴)?雨|雨下得|雨越下越|雨水|雨滴|雨点|雨声|大雨|小雨|暴雨|细雨|雨中|雨夜|雨幕|淋雨|阵雨|淅淅沥沥|\brain/gi],
  ['snow', /下雪|下起了?(?:大|小)?雪|雪下得|飘起了?雪|雪花|雪片|大雪|飘雪|雪夜|雪地|风雪|落雪|\bsnow/gi],
  ['petals', /樱花|花瓣|落英|petal|sakura|cherry blossom/gi],
  ['leaves', /落叶|枯叶|红叶|秋叶|fallen leaves/gi],
  ['shooting', /流星|shooting stars?|meteor/gi],
  ['stars', /星空|繁星|星星|银河|满天星|starry/gi],
  ['fireflies', /萤火虫|流萤|firefl/gi],
  ['embers', /篝火|火星|余烬|火堆|烛火|炉火|\bember|bonfire/gi],
  ['fog', /雾气|薄雾|浓雾|大雾|雾霭|晨雾|雾中|白雾|\bfog|\bmist/gi],
  ['dust', /尘埃|灰尘|浮尘|微尘|尘土|\bdust/gi],
  ['sparkles', /闪闪发光|亮晶晶|星光点点|光点|光粒|金光闪闪|波光粼粼|sparkl|glitter/gi],
  ['bubbles', /气泡|泡泡|水下|海底|潜入水|\bbubbles?|underwater/gi],
  ['wind', /狂风|大风|寒风|风呼啸|呼啸的风|一阵风|风很大|狂风大作|\bgust|\bwindy/gi],
  ['fireworks', /烟花|烟火|焰火|礼花|firework/gi],
  ['feathers', /羽毛|白羽|落羽|飘羽|羽翼|\bfeathers?/gi],
  ['aurora', /极光|星纱|流光溢彩|\baurora/gi],
  ['clear', /雨停|雨势渐歇|雨渐渐停|放晴|雪停|天晴了|雾散|雾气散去|风停了|走进屋|进了屋|回到室内|关上窗|\bindoors/gi],
];
const GRADES = [
  ['night', /深夜|夜晚|夜色|月光|月色|夜空|入夜|午夜|凌晨|路灯|黑夜|夜里|\bnight|moonlight/gi],
  ['dusk', /黄昏|夕阳|落日|傍晚|晚霞|余晖|日落|\bdusk|sunset/gi],
  ['dawn', /清晨|黎明|破晓|晨光|朝阳|日出|天亮|一大早|\bdawn|sunrise/gi],
  ['day', /正午|中午|阳光明媚|烈日|大白天|晴空|\bnoon|midday/gi],
  ['warm', /烛光|灯火|炉火|壁炉|暖黄的灯|昏黄的灯|台灯|candlelight|fireplace/gi],
  ['cold', /阴天|乌云|阴沉沉|灰蒙蒙|阴冷|冷风|overcast/gi],
];
const SKIP = /^[\s「『"“（(…—\-*#]*(?:而|直到|等到|到了)?((?:第二天|翌日|次日|隔天|第二日)(?:早上|清晨|一早|中午|下午|傍晚|晚上|夜里)?|(?:几|数|[一二三四五六七八九十两半]+)(?:天|日|周|个星期|星期|个月|年)(?:之)?后|那天(?:晚上|夜里)|当晚|当天晚上|深夜|半夜|清晨|黎明时分|黄昏时分|傍晚时分|午后|入夜(?:后)?)/;
const PLACE_CUE = /(?:来到|踏入|抵达|步入|走进)(?:了)?([^\s，。！？；：、…「」『』“”"（）()\n]{0,10}?(?:城门|宅邸|书房|大厅|花园|庭院|酒馆|旅馆|客栈|咖啡馆|教堂|钟楼|港口|码头|灯塔|车站|月台|走廊|长廊|露台|屋顶|天台|山顶|森林|海边|海岸|湖畔|教室|图书馆|社团室|礼堂|广场|集市|宫殿|王座|神殿|废墟|古城|密室|地牢|病房|医院|街道|小巷|桥上|阁楼|卧室|客厅|厨房|餐厅|茶室))/;
export function storyFx(text) {
  const t = String(text || ''), found = [];
  for (const [kind, re] of WEATHER) for (const m of t.matchAll(re)) found.push({kind, at: m.index});
  found.sort((a, b) => a.at - b.at);
  let kinds = [], cleared = false;
  for (const f of found) { if (f.kind === 'clear') { kinds = []; cleared = true; } else kinds = [...kinds.filter(k => k !== f.kind), f.kind]; }
  // A storm is rain already.
  if (kinds.includes('storm')) kinds = kinds.filter(k => k !== 'rain');
  kinds = kinds.slice(-2);
  let grade = '', at = -1;
  for (const [kind, re] of GRADES) for (const m of t.matchAll(re)) if (m.index > at) { at = m.index; grade = kind; }
  const place = (PLACE_CUE.exec(t)?.[1] || '').replace(/^[那这的]+/, '').trim();
  return {
    weather: kinds.length ? kinds.join('+') : cleared ? 'clear' : '',
    flash: /闪电|雷声|雷鸣|惊雷|电光一闪|lightning|thunder/i.test(t) ? 'lightning' : /爆炸|轰的一声|轰然|巨响|炸开|explo/i.test(t) ? 'boom' : '',
    pulse: /心跳|怦怦|砰砰|心脏狂跳|heartbeat/i.test(t),
    blackout: /眼前一黑|昏了过去|晕了过去|昏迷|失去了?意识|失去知觉|black(?:ed)? out/i.test(t),
    memory: /回忆起|回忆里|回忆中|记忆中|记忆里|那年|多年前|很多年前|梦里|梦中|梦境|flashback/i.test(t),
    impact: /一拳|重重地(?:打|撞|砸|摔)|击中(?![^，。！？]{0,4}心)|撞上|撞向|撞击|砸在|砸向|劈下|斩下|一刀|刺穿|捅进|中枪|开枪|枪声|一脚踢|踹|一巴掌|耳光|\bpunch|\bsmash/i.test(t),
    glitch: /扭曲|故障|乱码|信号(?:中断|失真|不稳)|杂音|电流声|屏幕闪烁|画面闪烁|glitch|静电/i.test(t),
    rays: /阳光(?:洒|透过|穿过|照进|倾泻|铺满)|光柱|一束光|一道光(?!芒)|圣光|光芒(?:四射|万丈|洒)|曙光|晨光(?:洒|照)|sunbeam|god ?rays?/i.test(t),
    grade,
    skip: (SKIP.exec(t)?.[1] || '').replace(/[了，,。]$/, ''),
    place: place.length >= 2 && place.length <= 12 ? place : '',
  };
}

const EYELID_OPEN_RE = /(?:睁开(?:了)?眼|缓缓睁眼|慢慢睁眼|醒来|苏醒|幽幽转醒|恢复(?:了)?意识|从昏迷中醒|睡醒)/;
const EYELID_CLOSE_RE = /(?:闭上(?:了)?眼|合上(?:了)?眼|缓缓闭眼|沉沉睡去|陷入(?:了)?黑暗|陷入昏迷|昏睡过去)/;
const SHUTTER_CUE_RE = /(?:快门|闪回|白光一闪|记忆如潮|刹那间想起|恍惚间|仿佛回到了|那一年|照片里|脑海(?:中|里)闪过)/;
const WIPE_CUE_RE = /(?:推开(?:了)?(?:房|木|大|铁)?门|走出(?:了)?|迈入(?:了)?|踏出(?:了)?|转身离开|穿过(?:了)?|步出(?:了)?|换了个地方)/;
const CLOSEUP_CTX_RE = /(?:凑近|贴近|靠近(?:了)?耳边|在耳边|俯身|俯下身|低头看着|逼近|捧起(?:了)?(?:的)?脸|轻轻抚摸|轻声细语|咬着耳朵|呼吸可闻|鼻尖相抵)/;

/** Detects a semantic cinematic transition curtain for a narration/scene beat: 'eyelid-open' | 'eyelid-close' | 'shutter' | 'wipe' | ''. */
export function transitionOf(text, fx = {}) {
  const t = String(text || '');
  if (!t) return '';
  if (EYELID_OPEN_RE.test(t)) return 'eyelid-open';
  if (EYELID_CLOSE_RE.test(t) || fx?.blackout) return 'eyelid-close';
  if (SHUTTER_CUE_RE.test(t) || fx?.memory) return 'shutter';
  if (fx?.place || WIPE_CUE_RE.test(t)) return 'wipe';
  return '';
}

/** Detects dynamic framing ('closeup' | 'wide' | '') for static-sprite pseudo-camera blocking. */
export function shotOf(feel, tone = '', context = '', actorCount = 1) {
  const ctx = String(context || '');
  if (tone === 'whisper' || ['shy', 'tender', 'moved'].includes(feel) || CLOSEUP_CTX_RE.test(ctx)) return 'closeup';
  if (actorCount >= 2 && (tone === 'shout' || feel === 'angry')) return 'wide';
  return '';
}
/** Whether a CG fills the screen (cut a little at the edges) or is shown whole (its shape is far from the screen's). */
export function coverFits(iw, ih, sw, sh) {
  if (!(iw > 0 && ih > 0 && sw > 0 && sh > 0)) return true;
  const r = (iw / ih) / (sw / sh);
  return r >= 0.72 && r <= 1.38;
}

/** The flat background a 立绘 is drawn on: green, unless the character wears it (then blue, then magenta). */
export function keyColorFor(looks) {
  const l = String(looks || '').toLowerCase();
  if (!/green|emerald|jade|lime|olive|mint|绿|翠/.test(l)) return 'green';
  if (!/blue|azure|navy|cyan|蓝|青/.test(l)) return 'blue';
  return 'magenta';
}
/**
 * The drawing request for a character's 立绘: the 画风 first, then the 立绘 rule, the look's own tags (a 表情 or 动作)
 * and a flat key colour background; their looks as the character. seed: the usual 立绘's, so a 表情 keeps the same face
 * and clothes as far as the engine allows (-1: a new one).
 */
export function spriteRequest(settings, name, {appearance, rule, extra = '', seed = -1} = {}) {
  const draw = settings.draw, style = activeStyle(draw) || {}, vn = normalizeVn(settings.vn);
  const route = (settings.routes || []).find(r => r.name === name);
  const looks = String(appearance ?? route?.appearance ?? '').trim();
  const head = [style.artist, style.positive].map(x => String(x || '').trim()).filter(Boolean);
  const want = String(rule ?? vn.rule).trim(), more = String(extra || '').trim();
  // NovelAI V5 draws a transparent background itself; other engines get a flat key colour to cut out afterwards.
  const clear = (draw.engine === 'nai' || !draw.engine) && isV5(draw.params?.model);
  const backdrop = /background/i.test(want + ',' + more) ? '' : clear ? '2::transparent background::' : `simple background, ${keyColorFor(looks)} background`;
  return {
    prompt: [...head, want, more, backdrop, looks ? '' : name].filter(Boolean).join(', '),
    negative: [String(style.negative || '').trim(), SPRITE_NEGATIVE].filter(Boolean).join(', '),
    characters: looks ? [{prompt: looks, negative: String(route?.negative || '').trim(), position: -1}] : [],
    params: {...draw.params, ...sizeFor(draw.params, '竖'), seed: Number.isInteger(seed) && seed >= 0 ? seed : -1, transparent: clear && !!backdrop},
  };
}

/** A picture that is clear around the edge already (drawn with a transparent background): nothing to cut out. */
export function clearEdges(data, width, height) {
  let clear = 0, all = 0;
  const at = i => { all++; if (data[i * 4 + 3] < 16) clear++; };
  for (let x = 0; x < width; x++) { at(x); at((height - 1) * width + x); }
  for (let y = 1; y < height - 1; y++) { at(y * width); at(y * width + width - 1); }
  return all > 0 && clear / all > .6;
}
/** The colour most of the border has (in 32-step buckets), averaged: [r, g, b]. */
function borderColor(data, width, height) {
  const border = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1);
  const bucket = p => (data[p * 4] >> 3) << 10 | (data[p * 4 + 1] >> 3) << 5 | data[p * 4 + 2] >> 3;
  const counts = new Map();
  for (const p of border) { const k = bucket(p); counts.set(k, (counts.get(k) || 0) + 1); }
  let best = 0, key = 0;
  for (const [k, c] of counts) if (c > best) { best = c; key = k; }
  let r = 0, g = 0, b = 0, m = 0;
  for (const p of border) if (bucket(p) === key) { r += data[p * 4]; g += data[p * 4 + 1]; b += data[p * 4 + 2]; m++; }
  return {color: [r / m, g / m, b / m], border};
}

/**
 * Takes the plain background off a drawn 立绘 (data: RGBA bytes, changed in place; strength 0–255, more takes more).
 * Two ways, by the background's colour (the most common one on the border):
 *  · a strong colour (the green, blue or magenta 立绘 are drawn on): every pixel of that colour goes, wherever it is
 *    (gaps in the hair too), by how much of the colour it has, so pale clothes stay; the colour's tinge on the edges
 *    is taken out;
 *  · white, grey or anything pale (an uploaded picture): from the edges inwards, what is close to it goes; gaps inside
 *    are taken with eraseAt.
 * Returns how many pixels were taken.
 */
export function cutBackground(data, width, height, strength = 40) {
  const n = width * height;
  if (!n || data.length < n * 4) return 0;
  const {color: bg, border} = borderColor(data, width, height);
  // Already see-through around the figure (a PNG made that way): nothing to take.
  if (border.filter(p => data[p * 4 + 3] < 16).length > border.length * 0.6) return 0;
  const top = Math.max(...bg), low = Math.min(...bg);
  if (top - low >= 70) {
    // The key channels: those well above the middle of the background colour.
    const mid = (top + low) / 2, keyed = [0, 1, 2].filter(c => bg[c] > mid), other = [0, 1, 2].filter(c => bg[c] <= mid);
    const amount = (r, g, b) => { const v = [r, g, b]; return Math.min(...keyed.map(c => v[c])) - Math.max(...other.map(c => v[c])); };
    const full = amount(...bg), from = full * Math.max(0.05, 0.36 - strength / 400), to = from + full * 0.22;
    let taken = 0;
    for (let p = 0; p < n; p++) {
      const i = p * 4, a = amount(data[i], data[i + 1], data[i + 2]);
      if (a <= from * 0.6) continue;
      if (a >= to) { data[i + 3] = 0; taken++; continue; }
      if (a > from) data[i + 3] = Math.round(data[i + 3] * (to - a) / (to - from));
      // The tinge of the key colour on the edge: brought down to the other channels.
      const most = Math.max(...other.map(c => data[i + c]));
      for (const c of keyed) if (data[i + c] > most) data[i + c] = most;
    }
    return taken;
  }
  const [r, g, b] = bg, tolerance = strength;
  const far = p => Math.max(Math.abs(data[p * 4] - r), Math.abs(data[p * 4 + 1] - g), Math.abs(data[p * 4 + 2] - b));
  return flood(data, width, height, border.filter(p => far(p) <= tolerance), far, tolerance);
}
/** From the seeds outwards over pixels within tolerance (far(p)), making them see-through; the edge kept soft. */
function flood(data, width, height, seeds, far, tolerance) {
  const n = width * height, seen = new Uint8Array(n), queue = new Int32Array(n);
  let head = 0, tail = 0, taken = 0;
  for (const p of seeds) if (!seen[p]) { seen[p] = 1; queue[tail++] = p; }
  while (head < tail) {
    const p = queue[head++], x = p % width;
    data[p * 4 + 3] = 0; taken++;
    for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
      if (q < 0 || q >= n || seen[q]) continue;
      seen[q] = 1;
      if (data[q * 4 + 3] && far(q) <= tolerance) queue[tail++] = q;
    }
  }
  // Soft edge: a kept pixel next to a taken one keeps part of itself, by how unlike the background it is.
  for (let p = 0; p < n; p++) {
    if (seen[p] !== 1 || data[p * 4 + 3] === 0) continue;
    data[p * 4 + 3] = Math.round(data[p * 4 + 3] * Math.min(1, Math.max(0.25, (far(p) - tolerance) / (tolerance + 24))));
  }
  return taken;
}
/** 点一下去掉: the patch around (x, y) in the colour there (a gap in the hair, a corner left) becomes see-through. */
export function eraseAt(data, width, height, x, y, tolerance = 40) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  const p0 = y * width + x;
  if (!data[p0 * 4 + 3]) return 0;
  const [r, g, b] = [data[p0 * 4], data[p0 * 4 + 1], data[p0 * 4 + 2]];
  const far = p => Math.max(Math.abs(data[p * 4] - r), Math.abs(data[p * 4 + 1] - g), Math.abs(data[p * 4 + 2] - b));
  return flood(data, width, height, [p0], far, tolerance);
}

/** What the background cut took too much of (a white shirt on a white background) comes back: by a tap (restoreAt) or a brush (restoreStroke). original: the picture as it was. */
const PATCH_NEAR = 8, TAKEN = 12;
/** How far each taken pixel is from anything kept, ×3 (a 3-4 chamfer). The picture's edge stops nothing: what is outside it is not known to be kept. */
function distancesIn(taken, width, height) {
  const n = width * height, d = new Int32Array(n), far = 1 << 28;
  for (let p = 0; p < n; p++) d[p] = taken[p] ? far : 0;
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
    if (!taken[p]) continue;
    let v = d[p];
    if (x > 0) v = Math.min(v, d[p - 1] + 3);
    if (y > 0) { v = Math.min(v, d[p - width] + 3); if (x > 0) v = Math.min(v, d[p - width - 1] + 4); if (x < width - 1) v = Math.min(v, d[p - width + 1] + 4); }
    d[p] = v;
  }
  for (let y = height - 1, p = n - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--, p--) {
    if (!taken[p]) continue;
    let v = d[p];
    if (x < width - 1) v = Math.min(v, d[p + 1] + 3);
    if (y < height - 1) { v = Math.min(v, d[p + width] + 3); if (x < width - 1) v = Math.min(v, d[p + width + 1] + 4); if (x > 0) v = Math.min(v, d[p + width - 1] + 4); }
    d[p] = v;
  }
  return d;
}
const bringBack = (data, original, p) => { const i = p * 4; data[i] = original[i]; data[i + 1] = original[i + 1]; data[i + 2] = original[i + 2]; data[i + 3] = original[i + 3]; };
/**
 * 点一下补回: the taken pixels around the tap come back, as far as the narrow place that joins them to the rest of what was taken. A hole in a shirt is usually
 * joined to the background by a thin leak, so joined-up is not enough: from the middle of the tapped part it goes outwards widest first, and stops where going on
 * means squeezing through a narrow place into something much bigger, or reaching what touches the picture's edges. Nothing that narrow (the tap is out in the open
 * background, or the hole lies wide open to it): a patch around the tap, the rest being one more tap or the brush. Returns how many pixels came back.
 */
export function restoreAt(data, original, width, height, x, y) {
  const n = width * height;
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  const taken = new Uint8Array(n);
  for (let p = 0; p < n; p++) if (original[p * 4 + 3] - data[p * 4 + 3] > TAKEN) taken[p] = 1;
  // A tap a little beside it still means it.
  let start = y * width + x;
  if (!taken[start]) {
    let best = Infinity, found = -1;
    for (let dy = -PATCH_NEAR; dy <= PATCH_NEAR; dy++) for (let dx = -PATCH_NEAR; dx <= PATCH_NEAR; dx++) {
      const qx = x + dx, qy = y + dy, far = dx * dx + dy * dy;
      if (qx < 0 || qy < 0 || qx >= width || qy >= height || far >= best || !taken[qy * width + qx]) continue;
      best = far; found = qy * width + qx;
    }
    if (found < 0) return 0;
    start = found;
  }
  const around = p => { const px = p % width; return [px > 0 ? p - 1 : -1, px < width - 1 ? p + 1 : -1, p - width, p + width]; };
  // All that is joined to it, and whether that reaches the top or the sides. The bottom does not count: a figure is often cut off there.
  const part = new Int32Array(n), inPart = new Uint8Array(n);
  let size = 0, open = false;
  part[size++] = start; inPart[start] = 1;
  for (let at = 0; at < size; at++) {
    const p = part[at], px = p % width;
    if (p < width || px === 0 || px === width - 1) open = true;
    for (const q of around(p)) if (q >= 0 && q < n && taken[q] && !inPart[q]) { inPart[q] = 1; part[size++] = q; }
  }
  if (!open) { for (let at = 0; at < size; at++) bringBack(data, original, part[at]); return size; }
  const d = distancesIn(taken, width, height);
  // Up to the middle of the part tapped.
  let top = start;
  for (let moved = true, steps = 0; moved && steps < 8000; steps++) {
    moved = false;
    const px = top % width;
    for (const q of [...around(top), px > 0 ? top - width - 1 : -1, px < width - 1 ? top - width + 1 : -1, px > 0 ? top + width - 1 : -1, px < width - 1 ? top + width + 1 : -1]) if (q >= 0 && q < n && inPart[q] && d[q] > d[top]) { top = q; moved = true; }
  }
  // Outwards, widest first: a pixel's level is the narrowest place on the way to it.
  const peak = d[top], head = new Int32Array(peak + 2).fill(-1), next = new Int32Array(n), reached = new Uint8Array(n), order = new Int32Array(size), levels = new Int32Array(size);
  const push = (p, level) => { next[p] = head[level]; head[level] = p; };
  push(top, peak); reached[top] = 1;
  let done = 0, level = peak, stopAt = -1;
  const steps = [];
  while (level >= 0) {
    const p = head[level];
    if (p < 0) { level--; continue; }
    head[level] = next[p];
    if (!steps.length || steps.at(-1).level !== level) steps.push({level, count: done});
    const px = p % width;
    // At what touches the top or the sides: that is the outside.
    if (p < width || px === 0 || px === width - 1) { stopAt = level; break; }
    order[done] = p; levels[done++] = level;
    for (const q of around(p)) if (q >= 0 && q < n && inPart[q] && !reached[q]) { reached[q] = 1; push(q, Math.min(level, d[q])); }
  }
  const atLevel = i => i + 1 < steps.length ? steps[i + 1].count : done;
  // Squeezing through something narrow into a place at least as big as all so far: what comes before it is the part.
  let keep = done, neck = stopAt < 0 ? 0 : stopAt;
  for (let i = 0; i + 1 < steps.length; i++) {
    const before = atLevel(i), after = atLevel(i + 1);
    if (before >= 60 && steps[i + 1].level <= peak * 0.6 && after >= before * 2) { keep = before; neck = steps[i + 1].level; break; }
  }
  if (stopAt >= 0 && keep === done) { keep = 0; for (let i = 0; i < done && levels[i] > stopAt; i++) keep = i + 1; }
  let count = 0;
  // Nothing narrow on the way: the tap is out in the open.
  if (!keep || neck > peak * 0.6) {
    const radius = Math.max(14, Math.round(Math.min(width, height) * 0.035)), r2 = radius * radius, seen = new Uint8Array(n), queue = new Int32Array(size);
    let tail = 0;
    queue[tail++] = start; seen[start] = 1;
    for (let at = 0; at < tail; at++) {
      const p = queue[at];
      bringBack(data, original, p); count++;
      for (const q of around(p)) {
        if (q < 0 || q >= n || !inPart[q] || seen[q]) continue;
        const dx = (q % width) - (start % width), dy = Math.floor(q / width) - Math.floor(start / width);
        if (dx * dx + dy * dy <= r2) { seen[q] = 1; queue[tail++] = q; }
      }
    }
    return count;
  }
  // The edges of the part: its pixels near what is kept are lower than the neck, so they are reached from it, only so far.
  const mine = new Uint8Array(n);
  let tail = 0;
  const queue = new Int32Array(size);
  for (let i = 0; i < keep; i++) { mine[order[i]] = 1; queue[tail++] = order[i]; }
  const depth = Math.ceil(neck / 3) + 2;
  let from = 0;
  for (let round = 0; round < depth && from < tail; round++) {
    const end = tail;
    for (; from < end; from++) for (const q of around(queue[from])) if (q >= 0 && q < n && inPart[q] && !mine[q] && d[q] <= neck) { mine[q] = 1; queue[tail++] = q; }
  }
  for (let i = 0; i < tail; i++) { bringBack(data, original, queue[i]); count++; }
  return count;
}
/** 涂回来: what lies under a stroke comes back, its edge soft. path: [[x, y], …], radius in the picture's pixels. Returns how many pixels changed. */
export function restoreStroke(data, original, width, height, path, radius) {
  const r = Math.max(1, radius), reach = r + 1, marks = new Map();
  let count = 0;
  const stamp = (cx, cy) => {
    const x0 = Math.max(0, Math.floor(cx - reach)), x1 = Math.min(width - 1, Math.ceil(cx + reach)), y0 = Math.max(0, Math.floor(cy - reach)), y1 = Math.min(height - 1, Math.ceil(cy + reach));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const cover = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(x - cx, y - cy))), i = (y * width + x) * 4;
      if (!cover) continue;
      const alpha = Math.round(original[i + 3] * cover);
      if (alpha <= data[i + 3]) continue;
      if (!data[i + 3] || cover === 1) { data[i] = original[i]; data[i + 1] = original[i + 1]; data[i + 2] = original[i + 2]; }
      data[i + 3] = alpha;
      if (!marks.has(i)) { marks.set(i, 1); count++; }
    }
  };
  const gap = Math.max(1, r / 3);
  path.forEach(([x, y], index) => {
    const [px, py] = path[index - 1] || [x, y], length = Math.hypot(x - px, y - py), pieces = Math.max(1, Math.ceil(length / gap));
    for (let k = index ? 1 : 0; k <= pieces; k++) stamp(px + (x - px) * k / pieces, py + (y - py) * k / pieces);
  });
  return count;
}

/** The box around what is not see-through (alpha above 8), with a little room: {x, y, width, height}; null when empty. */
export function opaqueBounds(data, width, height, pad = 4) {
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] <= 8) continue;
    if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
  }
  if (right < 0) return null;
  left = Math.max(0, left - pad); top = Math.max(0, top - pad); right = Math.min(width - 1, right + pad); bottom = Math.min(height - 1, bottom + pad);
  return {x: left, y: top, width: right - left + 1, height: bottom - top + 1};
}

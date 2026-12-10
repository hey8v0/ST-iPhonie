import {storyScope, storyText} from './story-scope.js';
// 回复后单独配音: the story model writes the reply without any voice rule; afterwards the plugin asks the model once
// more, with the voice preset's rules, to voice the lines already in it. The answer is one row per spoken line, the
// line as the reply has it and the same line in the preset's 台词格式; the plugin puts each in place of its line.
// With 回复后单独配图 / 音效 / 背景音乐 on too, all go in one request (combinedRequest / withAudio).
import {parseDialogue, formatExample, isFreeFormat} from './protocol.js';
import {parseBgm} from './music.js';
import {parseSounds} from './sounds.js';

const OPEN = '“"「『‘\'', CLOSE = '”"」』’\'';
export const VOICE_ARROW = '⇒';

/** What the model is told to do, after the voice preset's own rules (format, reading rules, 硬性规则). */
export function voicePlanRule(format) {
  const sample = formatExample(format, {译文: '今天天气真好', 角色: '小林', 情绪: '开心', 文本: '今天天气真好'});
  return ['【单独配音】',
    '下面这段正文已经写好了。不改正文、不续写，只给里面的台词配音。',
    '找出正文里每一句角色真正说出口的台词（一般在引号里）；旁白、动作、心理描写和没说出口的话都不要。',
    `每句台词输出一行：先写正文里这句台词的原话（一字不差，不带引号），然后写「 ${VOICE_ARROW} 」，再按上面的台词格式写这句台词。一句很长的话可以在 ${VOICE_ARROW} 后面写成好几组，但左边始终是正文里的整句原话。`,
    `例：今天天气真好 ${VOICE_ARROW} ${sample}`,
    '按正文里的先后顺序，一句一行，只输出这些行，不要标题、解释或别的内容。正文里没有台词就只输出「无」。'].join('\n');
}
const voiceSystem = (rules, format) => [String(rules || '').trim(), voicePlanRule(format)].filter(Boolean).join('\n\n');
const story = (message, before) => (before.length ? `【前情】\n${before.map(m => `${m.name}：${m.text}`).join('\n')}\n\n` : '') + `【这段正文】\n${String(message).trim()}`;

// Validate the same scoped text that is offered to the model, after any old voice tags were removed.
export function voicePlanBody(message, scope) {
  const text = storyText(message, scope).trim();
  const length = text.replace(/<[^>]+>/g, '').replace(/&(?:nbsp|#160|#xa0);/gi, ' ').replace(/[\u200b\ufeff]/g, '').trim().length;
  return {text, length};
}
export const emptyVoiceBody = '正文范围内没有可配音的文字，请检查「正文标签」与「排除的内容」是否把台词排除了。';

/** The request for voicing a reply: rules = the voice preset's prompt for the speakers (promptPlan), joined. */
export function voicePlanRequest({rules, format, message, before = [], scope = {}, body = voicePlanBody(message, scope)}) {
  if (!body.length) throw Error(emptyVoiceBody);
  return [{role: 'system', content: voiceSystem(rules, format)}, {role: 'user', content: `${story(body.text, before)}\n\n（只输出台词行。）`}];
}

/** Voice and pictures in one request: the picture planner's request (planRequest) with the voicing put in front. */
export function combinedRequest({rules, format, pictures}) {
  const [system, user] = pictures;
  const count = String(user.content).match(/（请输出 (\d+) 个出图块。）\s*$/)?.[1] || '1';
  return [{role: 'system', content: `${voiceSystem(rules, format)}\n\n${system.content}\n\n【这次两件事一起做】先写一行「【台词】」，下面一句一行给台词配音；再写一行「【配图】」，下面输出出图块。`},
    {role: 'user', content: String(user.content).replace(/（请输出 \d+ 个出图块。）\s*$/, `（先在【台词】下面一句一行给台词配音；再在【配图】下面输出 ${count} 个出图块。）`)}];
}

/** The rows of an answer: [said, voiced] where voiced reads as at least one line in the format. */
export function voicedRows(reply, format) {
  const rows = [];
  for (const raw of String(reply).split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:[-*•·]|\d+[.、)）])?\s*(.+?)\s*(?:⇒|=>|→|➡)\s*(.+?)\s*$/);
    if (!m) continue;
    const said = m[1].replace(new RegExp(`^[${OPEN}]+|[${CLOSE}]+$`, 'g'), '').trim(), voiced = m[2].trim();
    if (said && parseDialogue(voiced, format).length) rows.push([said, voiced]);
  }
  return rows;
}

/**
 * Puts each voiced line in place of its line in the reply (the quotes around it go too, the format brings its own).
 * Lines are looked for in order, each after the one before; one not found after it is looked for from the start,
 * outside the places already taken. Returns {text, count}.
 */
export function insertVoiced(message, reply, format, scope = {}) {
  const source = String(message), taken = [], spans = [], {contains} = storyScope(message, scope);
  const free = (a, b) => !taken.some(([x, y]) => a < y && b > x);
  const find = (said, from) => {
    for (const text of [said, said.replace(/[。！？!?…~～，,、]+$/, '')]) {
      if (!text) continue;
      for (let at = source.indexOf(text, from); at >= 0; at = source.indexOf(text, at + 1)) {
        let a = at, b = at + text.length;
        if (OPEN.includes(source[a - 1] || '\0') && CLOSE.includes(source[b] || '\0')) { a--; b++; }
        else if (OPEN.includes(source[a - 1] || '\0') && CLOSE.includes(source[b + 1] || '\0') && /[。！？!?…~～，,]/.test(source[b])) { a--; b += 2; }
        if (isFreeFormat(format)) { const tail=/^\s*[（(][^()（）\n]{1,2000}[）)]/.exec(source.slice(b)); if(tail)b+=tail[0].length; }
        if (contains(a, b) && free(a, b)) return [a, b];
      }
    }
    // Only accept a unique whitespace-normalized quotation inside the configured story range.
    let match=null;
    for (const q of source.matchAll(/[“「『"]([^”」』"\n]+)[”」』"]/g)) {
      const a=q.index,b=a+q[0].length;
      if(q[1].replace(/\s+/g,'')!==said.replace(/\s+/g,'') || !contains(a,b) || !free(a,b)) continue;
      if(match || isFreeFormat(format)) return null;
      match=[a,b];
    }
    return match;
  };
  let cursor = 0;
  for (const [said, voiced] of voicedRows(reply, format)) {
    const span = find(said, cursor) || find(said, 0);
    if (!span) continue;
    taken.push(span); spans.push([...span, isFreeFormat(format)?source.slice(span[0],span[1])+voiced:voiced]);
    if (span[0] >= cursor) cursor = span[1];
  }
  let out = '', at = 0;
  for (const [a, b, voiced] of spans.sort((x, y) => x[0] - y[0])) { out += source.slice(at, a) + voiced; at = b; }
  return {text: out + source.slice(at), count: spans.length};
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
        // Include a single immediately-following punctuation or closing quote so the tag sits naturally after it.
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
        // Only place <sfx> when anchored to a real phrase in the reply (avoid dumping mid-scene SFX at char 0).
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

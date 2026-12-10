// 音效: ambience and sound effects written into the story, played from the sound library. The story model writes
// <ambience>雨夜</ambience> where a scene starts (it loops until the next one) and <sfx>敲门|轻</sfx> right after the
// sentence the sound happens in. The library holds the user's own files (我传的), ones ElevenLabs made (ElevenLabs) and
// the shipped pack (自带), all under the same names: one name can have several versions, played in turn.
// Pure: no DOM, audio or network (the tavern side plays them: host-sounds.js).

export const SOUND_KINDS = Object.freeze(['sfx', 'ambience']);
export const KIND_NAMES = Object.freeze({sfx: '音效', ambience: '氛围音'});
// An ambience is a 底子 (bed: loops all the time) and 点缀 (dot: now and then, at random, left or right).
export const SOUND_LAYERS = Object.freeze(['bed', 'dot']);
export const LAYER_NAMES = Object.freeze({bed: '底子', dot: '点缀'});
export const SOUND_SOURCES = Object.freeze({mine: '我传的', eleven: 'ElevenLabs', pack: '自带'});
export const STRENGTHS = Object.freeze(['', '轻', '重']);
export const SOUND_LIMITS = Object.freeze({file: 20 * 1024 * 1024, names: 150, versions: [1, 5]});

// ElevenLabs 音效 (0.9.37): what its own page lets one choose. The last used are kept (make); 缺的声音 made by themselves
// take the model, influence and quality from there (their kind decides loop and length).
export const SFX_MODELS = Object.freeze({v3: 'eleven_text_to_sound_v3', v2: 'eleven_text_to_sound_v2'});
// tier: the ElevenLabs plan it needs (mp3 192k from Creator, WAV from Pro); WAV is for effects that do not loop.
export const SFX_FORMATS = Object.freeze({
  mp3: Object.freeze({id: 'mp3_44100_128', label: 'MP3', mime: 'audio/mpeg'}),
  mp3hq: Object.freeze({id: 'mp3_44100_192', label: 'MP3 192k', mime: 'audio/mpeg', tier: 'creator'}),
  wav: Object.freeze({id: 'wav_48000', label: 'WAV 48k', mime: 'audio/wav', tier: 'pro', noLoop: true}),
});
// text: characters a prompt may have; seconds: a set length; count: takes a time; perSecond: credits a second of a set length.
export const SFX_LIMITS = Object.freeze({text: 450, seconds: [0.5, 30], count: 4, perSecond: 40});
const TIERS = ['free', 'starter', 'creator', 'pro', 'scale', 'business', 'growing_business', 'enterprise'];
/** Whether an ElevenLabs plan has what a format needs ('' or unknown: not known, allowed; ElevenLabs answers if not). */
export function tierHas(tier, need) {
  if (!need) return true;
  const at = TIERS.indexOf(String(tier || '').toLowerCase());
  return at < 0 || at >= TIERS.indexOf(need);
}
export function defaultSfx() { return {model: 'v3', loop: false, seconds: 0, influence: 0.3, rewrite: true, count: 1, format: 'mp3'}; }
export function normalizeSfx(value) {
  const base = defaultSfx(), v = value && typeof value === 'object' ? value : {};
  const seconds = Number(v.seconds), count = Math.round(Number(v.count)), format = Object.hasOwn(SFX_FORMATS, v.format) ? v.format : base.format;
  return {
    model: Object.hasOwn(SFX_MODELS, v.model) ? v.model : base.model,
    // A loop is not made as WAV.
    loop: v.loop === true && !SFX_FORMATS[format].noLoop,
    // 0: ElevenLabs picks the length from the prompt.
    seconds: Number.isFinite(seconds) && seconds > 0 ? Math.round(Math.min(SFX_LIMITS.seconds[1], Math.max(SFX_LIMITS.seconds[0], seconds)) * 10) / 10 : 0,
    influence: unit(v.influence, base.influence),
    rewrite: v.rewrite !== false,
    count: Number.isFinite(count) ? Math.min(SFX_LIMITS.count, Math.max(1, count)) : base.count,
    format,
  };
}
/** About how many credits a set of takes costs: a set length, 40 a second each; an automatic one is known after. */
export const sfxEstimate = o => o.seconds > 0 ? Math.round(o.seconds * SFX_LIMITS.perSecond) * o.count : null;
/** What the text model wrote as a prompt: one line, no fences, quotes or "Prompt:", at most the limit. */
export function sfxPromptText(answer, limit = SFX_LIMITS.text) {
  let text = String(answer ?? '').replace(/```[a-z]*\n?|```/gi, '').trim();
  text = text.replace(/^(?:english\s*)?(?:prompt|提示词|英文提示词|改好的描述|描述)\s*[:：]\s*/i, '');
  text = text.replace(/\s+/g, ' ').trim().replace(/^["'“”「『]+|["'“”」』]+$/g, '').trim();
  return text.slice(0, limit);
}

export function defaultSounds() {
  return {enabled: false, tagMode: 'inline', ambienceVolume: 0.45, sfxVolume: 0.8, vary: true, tapOnly: false, generate: false, versions: 2, pack: true, packHidden: [], groups: [], groupOf: {}, order: [], make: defaultSfx()};
}
const unit = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback; };
function normalizeSoundGroups(raw) {
  const seen = new Set(), out = [];
  for (const g of Array.isArray(raw) ? raw : []) {
    if (!g || typeof g !== 'object') continue;
    const id = String(g.id || '').trim().slice(0, 48);
    const name = String(g.name || '').trim().slice(0, 32);
    const type = SOUND_KINDS.includes(g.type) ? g.type : 'sfx';
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({id, name, type, open: g.open !== false});
    if (out.length >= 80) break;
  }
  return out;
}
function normalizeSoundGroupMap(raw, validIds) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim().slice(0, 40), gid = String(v || '').trim();
    if (key && validIds.has(gid)) out[key] = gid;
  }
  return out;
}
export function normalizeSounds(value) {
  const base = defaultSounds();
  if (!value || typeof value !== 'object') return base;
  const versions = Math.round(Number(value.versions));
  const groups = normalizeSoundGroups(value.groups);
  const validIds = new Set(groups.map(g => g.id));
  const groupOf = normalizeSoundGroupMap(value.groupOf, validIds);
  const order = [...new Set((Array.isArray(value.order) ? value.order : []).map(x => String(x || '').trim().slice(0, 56)).filter(Boolean))].slice(0, 600);
  return {
    enabled: value.enabled === true,
    tagMode: value.tagMode === 'separate' ? 'separate' : 'inline',
    ambienceVolume: unit(value.ambienceVolume, base.ambienceVolume),
    sfxVolume: unit(value.sfxVolume, base.sfxVolume),
    vary: value.vary !== false,
    // 只在点的时候放: sound effects and ambience wait for a tap on their ♪.
    tapOnly: value.tapOnly === true,
    generate: value.generate === true,
    versions: Number.isFinite(versions) ? Math.min(SOUND_LIMITS.versions[1], Math.max(SOUND_LIMITS.versions[0], versions)) : base.versions,
    pack: value.pack !== false,
    packHidden: [...new Set((Array.isArray(value.packHidden) ? value.packHidden : []).map(String).filter(id => id.startsWith('pack:')))].slice(0, 2000),
    groups,
    groupOf,
    order,
    make: normalizeSfx(value.make)
  };
}

/** A sound's name as the model and the library write it: no spaces or brackets, at most 20 characters. */
export const soundName = value => String(value ?? '').replace(/[\s<>|｜"'`]+/g, '').slice(0, 20);

// ---------- The tags ----------
const TAG = /<(sfx|ambience)\b[^>]*>([^<>]{0,300}?)<\/\1\s*>/gi;
const SOFT = /^(?:轻|轻轻|轻声|小声|微弱|隐约|远处|远远|慢|缓)$/;
const HARD = /^(?:重|用力|猛|猛烈|急|急促|大声|剧烈|响|快)$/;
const STOP = /^(?:停|停止|无|静|安静|没有|关|stop|none|silence|off)$/i;
/** Reads one tag's text: 名字, then 轻 / 重 and an English description in any order. */
function fields(kind, inner) {
  const [first = '', ...rest] = String(inner).split(/[|｜]/).map(s => s.trim());
  let strength = '', describe = '';
  for (const part of rest) {
    if (SOFT.test(part)) strength = '轻';
    else if (HARD.test(part)) strength = '重';
    else if (/[a-z]/i.test(part) && !describe) describe = part.replace(/\s+/g, ' ').slice(0, 200);
  }
  const stop = kind === 'ambience' && STOP.test(first);
  return {name: stop ? '' : soundName(first), strength, describe: stop ? '' : describe, stop};
}
/** Every sound tag in a reply, in order: {kind, name, strength, describe, stop, start, end, index}. */
export function parseSounds(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(TAG)) {
    const kind = m[1].toLowerCase(), f = fields(kind, m[2]);
    if (!f.name && !f.stop) continue;
    out.push({kind, ...f, start: m.index, end: m.index + m[0].length, index: out.length});
  }
  return out;
}
/** The text without its sound tags (for the story model, the phone's apps, and the chat while 音效 is off). */
export const withoutSounds = text => String(text ?? '').replace(TAG, '');
/** The reply as shown: each tag becomes a small chip (a tap plays it again); while 音效 is off they are left out. */
export function renderSounds(text, marker, on = true) {
  const source = String(text ?? '');
  if (!on) return withoutSounds(source);
  const tags = parseSounds(source);
  if (!tags.length) return source.replace(TAG, '');
  let out = '', at = 0;
  for (const t of tags) {
    const label = t.stop ? '氛围音停' : t.name, said = (t.kind === 'ambience' ? '氛围音' : '音效') + '：' + label;
    out += source.slice(at, t.start).replace(TAG, '') + `<span class="sttts-sound" data-sttts-sound="${t.index}" data-sttts-token="${escape(marker)}"><button type="button" class="sttts-sound-chip" data-sttts-action="sound" data-sttts-kind="${t.kind}" title="${escape(said)}（点一下再听）" aria-label="${escape(said)}">${escape(label)}</button></span>`;
    at = t.end;
  }
  return out + source.slice(at).replace(TAG, '');
}
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

// ---------- The library ----------
/** A library row as kept: {id, name, type: 'sfx'|'ambience', layer: 'bed'|'dot' (ambience), strength, source, describe, mime, size, seconds}. */
export function soundRow(value = {}) {
  const type = SOUND_KINDS.includes(value.type) ? value.type : 'sfx';
  return {
    name: soundName(value.name),
    type,
    layer: type === 'ambience' && value.layer === 'dot' ? 'dot' : type === 'ambience' ? 'bed' : '',
    strength: STRENGTHS.includes(value.strength) ? value.strength : '',
    source: Object.hasOwn(SOUND_SOURCES, value.source) ? value.source : 'mine',
    describe: String(value.describe ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
    seconds: Number.isFinite(Number(value.seconds)) && Number(value.seconds) > 0 ? Math.round(Number(value.seconds) * 10) / 10 : 0
  };
}
// Names are compared loosely: 敲门 finds 敲门声, 下雨 finds 下雨天 (two characters at least).
const loose = name => String(name ?? '').toLowerCase().replace(/[\s·・._\-（）()【】[\]]/g, '').replace(/声$/, '');
/** The rows for a name of one kind: the same name, else one that contains the other. */
export function findSounds(rows, name, kind) {
  const want = loose(name), same = (rows || []).filter(r => r.type === kind);
  if (!want) return [];
  const exact = same.filter(r => loose(r.name) === want);
  if (exact.length) return exact;
  const near = same.filter(r => { const n = loose(r.name); return Math.min(n.length, want.length) >= 2 && (n.includes(want) || want.includes(n)); });
  // Only one name may answer: the closest in length.
  if (!near.length) return [];
  const best = near.reduce((a, b) => Math.abs(loose(a.name).length - want.length) <= Math.abs(loose(b.name).length - want.length) ? a : b).name;
  return near.filter(r => r.name === best);
}
/** One version to play: of the strength asked for when there is one, never the one played last time (when there is a choice). */
export function pickSound(rows, {strength = '', last = '', random = Math.random} = {}) {
  let list = rows || [];
  if (strength && list.some(r => r.strength === strength)) list = list.filter(r => r.strength === strength);
  else if (list.some(r => !r.strength)) list = list.filter(r => !r.strength || r.strength === strength);
  if (list.length > 1) list = list.filter(r => r.id !== last);
  return list.length ? list[Math.min(list.length - 1, Math.floor(random() * list.length))] : null;
}
/** How one playing differs from the last: a little faster or slower (pitch with it) and louder or softer. */
export function variation({strength = '', vary = true, random = Math.random} = {}) {
  const rate = vary ? 1 + (random() - 0.5) * 0.1 : 1;
  let gain = vary ? 0.85 + random() * 0.15 : 1;
  if (strength === '轻') gain *= 0.55;
  return {rate: Math.round(rate * 1000) / 1000, gain: Math.round(gain * 1000) / 1000};
}
/** The names in the library, by kind (an ambience counts once, whatever its layers). */
export function soundNames(rows) {
  const out = {sfx: [], ambience: []};
  for (const r of rows || []) if (out[r.type] && r.name && !out[r.type].includes(r.name)) out[r.type].push(r.name);
  for (const kind of SOUND_KINDS) out[kind] = out[kind].sort((a, b) => a.localeCompare(b, 'zh')).slice(0, SOUND_LIMITS.names);
  return out;
}

// ---------- The rule for the story model ----------
/**
 * What the story model is told, or '' when there is nothing to play (no sounds and no way to make them): costs no
 * context then. now: the ambience playing, so a scene that goes on is not tagged again.
 */
export function soundRule({names = {sfx: [], ambience: []}, generate = false, now = ''} = {}) {
  const has = names.sfx.length || names.ambience.length;
  if (!has && !generate) return '';
  const list = kind => names[kind].length ? names[kind].join('、') : '（还没有）';
  return [
    '【音效】正文里可以加氛围音和音效的标签，插件会播放对应的声音，标签本身不显示：',
    '· 氛围音：场景开始或换场景时，在那段开头写 <ambience>名字</ambience>，会一直循环到下一个氛围音；场景安静下来写 <ambience>停</ambience>。场景没变就不要再写。',
    '· 音效：紧跟在发出声音的那句话后面写 <sfx>名字</sfx>，力度明显时写 <sfx>名字|轻</sfx> 或 <sfx>名字|重</sfx>。',
    '· 只给真正听得见、对气氛有用的声音配音效，一条回复一般 0～4 个，不要每句都加；不要写进台词标签里面。',
    has ? '· 名字从下面的列表里选：' : '',
    has ? `  氛围音：${list('ambience')}` : '',
    has ? `  音效：${list('sfx')}` : '',
    generate ? `· ${has ? '列表里没有合适的，也可以写新的' : '名字自己起'}：<sfx>名字|英文描述</sfx> 或 <ambience>名字|英文描述</ambience>，英文描述写清楚是什么声音（如 heavy wooden door knock, three times、gentle night rain on a window, distant thunder），插件会做出这个声音并记住；以后同一个名字就不用再写描述。` : '',
    now ? `· 现在的氛围音：${now}。` : ''
  ].filter(Boolean).join('\n');
}
/** The extension prompt for the story (same shape as the voice and picture rules: in the chat, as system). */
export function soundPromptPlan(text) {
  return text ? [{key: 'sttts.entry.sound', text, position: 1, depth: 0, role: 0}] : [];
}

// ---------- When each sound plays without voice: as fast as the reply is read ----------
const readable = text => String(text ?? '').replace(TAG, '').replace(/<(?:i-tts|tts)(?=[\s/>])[^>]*>[\s\S]*?<\/(?:i-tts|tts)\s*>/gi, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
/**
 * Seconds from one sound to the next (the first from the reply's start): the characters read in between at
 * perSecond, at least `least` apart and at most `most`.
 */
export function readingGaps(text, tags, {perSecond = 14, least = 0.5, most = 9} = {}) {
  const source = String(text ?? '');
  let at = 0;
  return tags.map((t, i) => {
    const chars = readable(source.slice(at, t.start));
    at = t.end;
    const gap = chars / perSecond;
    return Math.round(Math.min(most, Math.max(i ? least : 0, gap)) * 100) / 100;
  });
}
/** The sounds of a reply that belong before a spoken line: those from `from` (an offset) up to the line's start. */
export function soundsBetween(tags, from, to) {
  return tags.filter(t => t.start >= from && t.start < to);
}
/** The last ambience asked for in these replies (newest last): its name, '' for 停, null when none says. */
export function latestAmbience(texts) {
  for (let i = texts.length - 1; i >= 0; i--) {
    const tags = parseSounds(texts[i]).filter(t => t.kind === 'ambience');
    if (tags.length) { const t = tags.at(-1); return t.stop ? '' : t.name; }
  }
  return null;
}

// ---------- 缺的声音: names the model wrote that the library has none of ----------
export function missingKey(kind, name) { return 'missing:' + kind + ':' + soundName(name); }

// ---------- 自带音效包: sounds/pack.json in the plugin, played from the plugin's folder (never copied into the browser) ----------
/** The shipped pack's rows (no audio; url says where it is). Ids stay the same from one version to the next. */
export function packRows(pack, base) {
  if (!pack || pack.format !== 'st-iphonie-pack' || !Array.isArray(pack.sounds)) return [];
  const credits = pack.credits || {};
  return pack.sounds.filter(s => s && typeof s.file === 'string' && /^[\w.-]+\.mp3$/.test(s.file)).map(s => {
    const row = soundRow({...s, source: 'pack'}), c = credits[s.credit];
    return {...row, id: `pack:${s.file}#${row.name}#${row.layer}`, mime: 'audio/mpeg', size: Number(s.size) || 0, at: 0, url: new URL(s.file, base).href,
      credit: c ? `${String(c.title || '').slice(0, 60)} · ${String(c.user || '').slice(0, 40)}` : ''};
  });
}

// ---------- 音效包: a file of sounds to share ----------
export const PACK_FORMAT = 'st-iphonie-sounds';
/** A pack read from its JSON: its rows with the audio as base64, checked. */
export function readPack(value) {
  const data = typeof value === 'string' ? JSON.parse(value) : value;
  if (!data || data.format !== PACK_FORMAT || !Array.isArray(data.sounds)) throw Error('这不是 ST-iPhonie 的音效包');
  const sounds = data.sounds.filter(s => s && typeof s === 'object' && !Array.isArray(s)).map(s => ({...soundRow(s), mime: /^audio\/[\w.+-]+$/.test(s?.mime) ? s.mime : 'audio/mpeg', data: typeof s?.data === 'string' ? s.data : ''}))
    .filter(s => s.name && s.data);
  if (!sounds.length) throw Error('音效包里没有能用的声音');
  return {name: String(data.name ?? '').slice(0, 60), sounds};
}

// ---------- 声音分类与精准内置场景归类 ----------
export const soundItemKey = (type, name) => `${type}|${soundName(name)}`;

/** Exact 1-to-1 curated scene map for all 141 built-in pack names (44 ambience + 97 sfx). Custom sounds are never guessed. */
export const BUILTIN_SOUND_SCENES = Object.freeze({
  ambience: Object.freeze([
    ['风雨自然', ['雨夜', '雷雨', '雨打窗', '小雨', '风声', '暴风雪', '雪地', '屋檐滴水', '秋风落叶', '草原微风']],
    ['林海田园', ['夏夜虫鸣', '夏日蝉鸣', '海边', '森林', '清晨鸟鸣', '溪流', '洞穴', '海浪轻拍', '夜晚湖边', '竹林', '深海', '小船摇桨', '农场清晨']],
    ['室内居家', ['篝火', '壁炉', '安静房间', '猫咪呼噜', '图书馆', '钟摆滴答', '外婆家厨房']],
    ['城市与旅途', ['咖啡馆', '街道', '夜晚城市', '列车车厢', '地铁站', '教室', '办公室', '酒馆', '集市', '医院', '餐厅', '游乐园', '宇宙飞船', '夜车']],
  ]),
  sfx: Object.freeze([
    ['门窗与室内', ['敲门', '开门', '关门', '摔门', '门吱呀', '门铃', '开关灯', '拉窗帘', '开窗', '钥匙', '锁门', '抽屉', '挪椅子', '衣柜', '躺到床上', '被子', '床吱呀', '时钟', '风铃', '钟声']],
    ['脚步与身体', ['脚步', '高跟鞋', '跑步', '上楼梯', '拉链', '衣服摩擦', '亲吻', '心跳', '喘息', '叹气', '掌声', '人群笑声']],
    ['饮食与器皿', ['倒水', '倒茶', '碰杯', '喝水', '开瓶', '放杯子', '餐具', '切菜', '煎炸', '水壶烧开', '吃东西', '淋浴', '水滴', '水花', '跳入水中']],
    ['文具与数码', ['翻书', '合上书', '写字', '打字', '撕纸', '揉纸', '塑料袋', '手机震动', '消息提示', '电话铃', '相机快门', '划火柴', '打火机', '开伞']],
    ['动物与自然', ['雷声', '树枝断裂', '狗叫', '猫叫', '乌鸦', '猫头鹰', '狼嚎', '青蛙', '蜜蜂', '鸟扑翅膀', '公鸡打鸣', '羊叫', '牛铃', '海鸥']],
    ['交通与战斗', ['汽车开过', '刹车', '汽车喇叭', '船笛', '马车', '马蹄', '枪声', '拔剑', '刀剑碰撞', '拳击', '巴掌', '玻璃碎', '爆炸']],
    ['奇幻与魔法', ['魔法', '金币', '仙子铃铛', '魔杖', '竖琴', '宝箱', '龙吼', '巫婆笑', '怪兽低吼']],
  ]),
});

const SCENE_LOOKUP = (() => {
  const m = new Map();
  for (const type of SOUND_KINDS) {
    for (const [scene, names] of BUILTIN_SOUND_SCENES[type]) {
      for (const n of names) m.set(soundItemKey(type, n), scene);
    }
  }
  return m;
})();

/** Build a layerSort-compatible tree ([{style: key} | {group: {id, name, type, open}, styles: [key]}]) for one kind. */
export function buildSoundTree(keys, type, groups = [], groupOf = {}, order = []) {
  const keySet = new Set(keys);
  const rank = new Map(order.map((k, i) => [k, i]));
  const typedGroups = groups.filter(g => g.type === type);
  const byGroup = new Map(typedGroups.map(g => [g.id, []]));
  const ungrouped = [];
  for (const k of keys) {
    const gid = groupOf[k];
    if (gid && byGroup.has(gid)) byGroup.get(gid).push(k);
    else ungrouped.push(k);
  }
  const sortKeys = list => list.sort((a, b) => {
    const ra = rank.has(a) ? rank.get(a) : 1e9, rb = rank.has(b) ? rank.get(b) : 1e9;
    return ra !== rb ? ra - rb : a.localeCompare(b, 'zh');
  });
  const entries = [];
  for (const g of typedGroups) {
    const members = sortKeys(byGroup.get(g.id));
    if (members.length) entries.push({group: {...g}, styles: members, _token: 'g:' + g.id});
  }
  for (const k of sortKeys(ungrouped)) {
    if (keySet.has(k)) entries.push({style: k, _token: k});
  }
  entries.sort((a, b) => {
    const ra = rank.has(a._token) ? rank.get(a._token) : (a.group ? -1e6 : 1e9);
    const rb = rank.has(b._token) ? rank.get(b._token) : (b.group ? -1e6 : 1e9);
    if (ra !== rb) return ra - rb;
    if (a.group && b.group) return typedGroups.findIndex(x => x.id === a.group.id) - typedGroups.findIndex(x => x.id === b.group.id);
    return (a.style || '').localeCompare(b.style || '', 'zh');
  });
  return entries.map(({_token, ...rest}) => rest);
}

/** Commit a mutated layerSort tree for `type` back into `{groups, groupOf, order}` without touching the other type. */
export function applySoundTree(nextTree, type, prevGroups = [], prevGroupOf = {}, prevOrder = []) {
  const otherGroups = prevGroups.filter(g => g.type !== type);
  const nextGroupOf = {...prevGroupOf};
  const prefix = `${type}|`;
  for (const k of Object.keys(nextGroupOf)) {
    if (k.startsWith(prefix)) delete nextGroupOf[k];
  }
  const takenIds = new Set(otherGroups.map(g => g.id));
  const nextTypedGroups = [];
  const typeOrder = [];
  let seq = 1;
  const freshId = () => {
    while (takenIds.has(`sg-${type}-${seq}`)) seq++;
    const id = `sg-${type}-${seq++}`;
    takenIds.add(id);
    return id;
  };
  for (const entry of nextTree || []) {
    if (entry.style) {
      typeOrder.push(entry.style);
    } else if (entry.group && Array.isArray(entry.styles) && entry.styles.length) {
      const id = entry.group.id && !takenIds.has(entry.group.id) ? entry.group.id : freshId();
      takenIds.add(id);
      nextTypedGroups.push({id, name: String(entry.group.name || '新建组').trim().slice(0, 32) || '新建组', type, open: entry.group.open !== false});
      typeOrder.push('g:' + id);
      for (const k of entry.styles) {
        nextGroupOf[k] = id;
        typeOrder.push(k);
      }
    }
  }
  const otherGroupIds = new Set(otherGroups.map(g => 'g:' + g.id));
  const preservedOrder = prevOrder.filter(tok => !tok.startsWith(prefix) && (!tok.startsWith('g:') || otherGroupIds.has(tok)));
  return {groups: [...otherGroups, ...nextTypedGroups], groupOf: nextGroupOf, order: [...preservedOrder, ...typeOrder]};
}

/** Auto-categorize ONLY ungrouped sounds matching the exact 141 built-in pack names. Never touches already-grouped or unknown custom sounds. */
export function autoGroupBuiltInSounds(allKeys, prevGroups = [], prevGroupOf = {}, prevOrder = []) {
  const groups = prevGroups.map(g => ({...g}));
  const groupOf = {...prevGroupOf};
  const byKey = new Map(groups.map(g => [`${g.type}|${g.name}`, g]));
  let addedCount = 0, createdGroups = 0;
  for (const key of allKeys) {
    if (groupOf[key]) continue;
    const scene = SCENE_LOOKUP.get(key);
    if (!scene) continue;
    const type = key.startsWith('ambience|') ? 'ambience' : 'sfx';
    const lookup = `${type}|${scene}`;
    let g = byKey.get(lookup);
    if (!g) {
      let n = 1, id = `sg-${type}-scene-${n}`;
      while (groups.some(x => x.id === id)) id = `sg-${type}-scene-${++n}`;
      g = {id, name: scene, type, open: false};
      groups.push(g);
      byKey.set(lookup, g);
      createdGroups++;
    }
    groupOf[key] = g.id;
    addedCount++;
  }
  return {groups, groupOf, order: [...prevOrder], addedCount, createdGroups};
}

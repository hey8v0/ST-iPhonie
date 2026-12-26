// Pure MVU (MagVarUpdate / Tavern Helper variables) and prose status-block parser for the Journal RPG HUD.
// Zero DOM, zero network, zero LLM calls. Handles arbitrary Chinese/English variable trees without losing unknown fields.

const META_KEYS = new Set(['$meta', '_meta', '__meta', 'meta', 'template', '$__META_EXTENSIBLE__$', '__proto__', 'constructor', 'prototype']);
const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const normKey = s => String(s || '').trim().toLowerCase().replace(/[\s_\-·・:：()（）【】[\]]+/g, '');
const cleanText = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const WORLD_TIME_RE = /^(?:时间|当前时间|时刻|时段|日期|当前日期|星期|周几|天数|第几天|time|currenttime|datetime|date|day|weekday|season|季节)$/i;
const WORLD_WEATHER_RE = /^(?:天气|气候|温度|weather|climate|temperature)$/i;
const WORLD_LOC_RE = /^(?:地点|当前地点|位置|当前位置|所在地点|所在地|场景|当前场景|区域|地图|location|currentlocation|place|scene|area|region|zone)$/i;
const WORLD_CHAPTER_RE = /^(?:章节|当前章节|剧情阶段|阶段|chapter|arc|stage|episode)$/i;
const WORLD_GROUP_RE = /^(?:世界|环境|场景|当前状态|世界状态|基础信息|基础状态|时间地点|world|environment|env|scene|global|info|statusinfo|system)$/i;

const HERO_GROUP_RE = /^(?:主角|玩家|自身|自己|我|个人|个人状态|主角状态|角色状态|属性|状态|身体状态|hero|player|self|me|protagonist|user|stats|attributes|status|body)$/i;
const CHAR_GROUP_RE = /^(?:人物|角色|同伴|队友|攻略对象|npc|npcs|characters|character|people|party|bonds|relationships|关系|好感|好感度|人物状态|角色状态|人物列表|角色列表)$/i;
const ITEM_GROUP_RE = /^(?:背包|物品|物品栏|道具|道具栏|持有|持有物|随身物品|装备|行李|包裹|仓库|inventory|items|item|bag|equipment|gear|possessions|loot)$/i;
const QUEST_GROUP_RE = /^(?:任务|任务栏|委托|目标|当前目标|主线|支线|线索|事件|待办|quests|quest|tasks|task|missions|mission|objectives|objective|clues|events|todo)$/i;
const PLACE_GROUP_RE = /^(?:地点|地图|已探索|已解锁地点|地点列表|places|locations|map|areas|regions)$/i;

const METER_KEY_RE = /(?:好感|信任|亲密|羁绊|爱意|依赖|警惕|戒心|黑化|堕落|顺从|屈服|支配|兴奋|理智|san|hp|mp|sp|ap|生命|血量|魔力|蓝量|体力|精力|耐力|活力|心情|情绪值|压力|疲劳|饥饿|饱食|口渴|经验|exp|进度|完成度|声望|魅力|智力|力量|敏捷|幸运|affection|favor|favorability|trust|intimacy|bond|love|mood|sanity|stamina|energy|health|mana|hunger|fatigue|stress|progress|corruption|obedience)/i;
const CURRENCY_KEY_RE = /(?:金钱|金币|钱|余额|存款|资金|现金|银币|铜币|积分|点数|货币|灵石|信用点|money|gold|cash|coin|coins|balance|credit|credits|currency|yen|rmb)/i;
const CHAR_HINT_KEY_RE = /(?:好感|信任|亲密|羁绊|情绪|心情|态度|关系|位置|地点|穿着|衣着|服装|状态|想法|目标|秘密|外貌|hp|mp|affection|favor|trust|mood|attitude|relation|location|outfit|status|thought|goal)/i;
const QUEST_DONE_RE = /(?:完成|已完成|已了|已结束|达成|成功|done|completed|finished|cleared|resolved)/i;
const QUEST_FAIL_RE = /(?:失败|失效|已失效|放弃|过期|failed|expired|abandoned|cancelled|canceled)/i;

const PROMPT_NOISE_KEY_RE = /^(?:word_?count|char_?count|token_?count|字数|字数锁|字数要求|prompt|system_?prompt|jailbreak|nsfw|cot|thinking|thought_?chain|思维链|regex|format|rule|rules|instruction|instructions|output_?format|preset|预设|文风|style_?guide|writing_?style|author_?note|听酒|点歌|彩蛋|小剧场开关|开关|toggle|flag|debug|version|schema|config|settings)$/i;
const PROMPT_NOISE_KEY_SUFFIX_RE = /(?:prompt|instruction|format|rule|regex|template|提示词|指令|格式要求|字数锁)$/i;
const PROMPT_NOISE_TEXT_RE = /<\/?[a-z][\w-]{0,24}(?:\s[^>]*)?>|\{\{[^}]{1,40}\}\}|(?:不写入正文|不包代码块|杯外彩蛋|本章落幕后|根据要求生成|只写`|半角连字符|输出格式|严禁输出|请严格按照|代码块包裹|字数锁|字数控制在)/i;

function isRecognizedRpgKey(key) {
  const k = String(key || '').trim();
  if (!k) return false;
  return WORLD_TIME_RE.test(k)
    || WORLD_WEATHER_RE.test(k)
    || WORLD_LOC_RE.test(k)
    || WORLD_CHAPTER_RE.test(k)
    || WORLD_GROUP_RE.test(k)
    || HERO_GROUP_RE.test(k)
    || CHAR_GROUP_RE.test(k)
    || ITEM_GROUP_RE.test(k)
    || QUEST_GROUP_RE.test(k)
    || PLACE_GROUP_RE.test(k)
    || METER_KEY_RE.test(k)
    || CURRENCY_KEY_RE.test(k)
    || /^(?:穿着|衣着|服装|衣装|outfit|clothes|wearing)$/i.test(k);
}

export function isPromptNoiseVariable(key, rawVal) {
  const k = String(key || '').trim();
  if (!k) return true;
  if (PROMPT_NOISE_KEY_RE.test(k) || PROMPT_NOISE_KEY_SUFFIX_RE.test(k)) return true;
  const u = unwrapMvuValue(rawVal);
  if (typeof u.value === 'string') {
    const s = u.value.trim();
    if (PROMPT_NOISE_TEXT_RE.test(s)) return true;
    if (!isRecognizedRpgKey(k) && s.length > 90 && /[`[\]|｜<>]/.test(s)) return true;
  }
  return false;
}

/** Unwraps MVU [value, description] tuples and { value, description } leaves. */
export function unwrapMvuValue(raw) {
  if (Array.isArray(raw)) {
    if (raw.length === 2 && (typeof raw[0] === 'number' || typeof raw[0] === 'string' || typeof raw[0] === 'boolean' || raw[0] === null) && typeof raw[1] === 'string') {
      return { value: raw[0], note: cleanText(raw[1], 160), isTuple: true };
    }
    if (raw.length === 2 && isPlainObject(raw[0]) && typeof raw[1] === 'string') {
      return { value: raw[0], note: cleanText(raw[1], 160), isTuple: true };
    }
  }
  if (isPlainObject(raw)) {
    const keys = Object.keys(raw).filter(k => !META_KEYS.has(k) && !k.startsWith('$'));
    if (keys.length && keys.every(k => ['value', 'val', 'current', 'now', 'max', 'min', 'cap', 'limit', 'note', 'desc', 'description', 'reason', 'comment'].includes(k.toLowerCase()))) {
      const val = raw.value ?? raw.val ?? raw.current ?? raw.now;
      const max = raw.max ?? raw.cap ?? raw.limit;
      const min = raw.min;
      const note = cleanText(raw.note ?? raw.desc ?? raw.description ?? raw.reason ?? raw.comment ?? '', 160);
      if (val !== undefined) {
        return { value: val, max: Number.isFinite(Number(max)) ? Number(max) : null, min: Number.isFinite(Number(min)) ? Number(min) : null, note, isLeaf: true };
      }
    }
  }
  return { value: raw, max: null, min: null, note: '' };
}

function parseRatio(val, explicitMax = null, explicitMin = null, key = '') {
  if (typeof val === 'number' && Number.isFinite(val)) {
    const max = explicitMax ?? (METER_KEY_RE.test(key) && !CURRENCY_KEY_RE.test(key) && val >= -100 && val <= 100 ? 100 : null);
    const min = explicitMin ?? (val < 0 && max === 100 ? -100 : 0);
    return { numeric: val, max, min, display: max !== null ? `${val}/${max}` : String(val) };
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const frac = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?:\s*(.*))?$/);
    if (frac) {
      const num = Number(frac[1]), max = Number(frac[2]);
      if (Number.isFinite(num) && Number.isFinite(max) && max > 0) {
        return { numeric: num, max, min: num < 0 ? -max : 0, display: trimmed };
      }
    }
    const pct = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*%$/);
    if (pct) {
      const num = Number(pct[1]);
      if (Number.isFinite(num)) return { numeric: num, max: 100, min: 0, display: `${num}%` };
    }
    const numOnly = trimmed.match(/^([¥$€£]?\s*-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(元|金币|银币|铜币|点|分|天|级|Lv\.?)?$/i);
    if (numOnly) {
      const num = Number(numOnly[1].replace(/[¥$€£,\s]/g, ''));
      if (Number.isFinite(num)) {
        const isMeter = METER_KEY_RE.test(key) && !CURRENCY_KEY_RE.test(key) && !numOnly[2] && num >= -100 && num <= 100;
        const max = explicitMax ?? (isMeter ? 100 : null);
        return { numeric: num, max, min: explicitMin ?? (num < 0 && max === 100 ? -100 : 0), display: trimmed };
      }
    }
  }
  return { numeric: null, max: null, min: null, display: val === null || val === undefined ? '' : typeof val === 'boolean' ? (val ? '是' : '否') : cleanText(val, 160) };
}

function cleanEntries(obj) {
  if (!isPlainObject(obj)) return [];
  return Object.entries(obj).filter(([k]) => k && !META_KEYS.has(k) && !k.startsWith('$') && !k.startsWith('__'));
}

function hasStructuredRpgSignal(entries) {
  for (const [k, raw] of entries) {
    if (isPromptNoiseVariable(k, raw)) continue;
    if (isRecognizedRpgKey(k)) return true;
    const u = unwrapMvuValue(raw);
    if (u.isTuple || u.isLeaf) return true;
    if (isPlainObject(u.value)) {
      const sub = cleanEntries(u.value).filter(([sk, sv]) => !isPromptNoiseVariable(sk, sv));
      if (sub.some(([sk]) => isRecognizedRpgKey(sk) || CHAR_HINT_KEY_RE.test(sk))) return true;
    }
  }
  return false;
}

function pickStatData(variableSlot) {
  if (!isPlainObject(variableSlot)) return null;
  if (isPlainObject(variableSlot.stat_data)) return variableSlot.stat_data;
  if (isPlainObject(variableSlot.statData)) return variableSlot.statData;
  const entries = cleanEntries(variableSlot).filter(([k, v]) => !isPromptNoiseVariable(k, v));
  if (!entries.length || !hasStructuredRpgSignal(entries)) return null;
  return Object.fromEntries(entries);
}

function messageVariablesAt(message) {
  if (!message || typeof message !== 'object') return null;
  const vars = message.variables;
  if (Array.isArray(vars) && vars.length) {
    const idx = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < vars.length ? message.swipe_id : vars.length - 1;
    const hit = pickStatData(vars[idx]) || pickStatData(vars[0]);
    if (hit) return hit;
  } else if (isPlainObject(vars)) {
    const hit = pickStatData(vars);
    if (hit) return hit;
  }
  const extraVars = message.extra?.variables || message.extra?.stat_data;
  if (isPlainObject(extraVars)) return pickStatData(extraVars);
  return null;
}

/** Lightweight parser for prose <status> / 【状态栏】 / <UpdateVariable> blocks when no structured MVU store exists. */
export function parseProseStatusBlock(text) {
  const src = String(text || '');
  if (!src.trim()) return null;
  const out = {};
  let found = false;
  // 1. <UpdateVariable> with _.set('a.b', value)
  const uv = src.match(/<UpdateVariable[^>]*>([\s\S]*?)<\/UpdateVariable>/i);
  if (uv) {
    for (const m of uv[1].matchAll(/_\.(?:set|assign)\(\s*['"]([^'"]+)['"]\s*,\s*([^,\n)]+)/g)) {
      const path = m[1].split('.').map(s => s.trim()).filter(Boolean);
      if (!path.length) continue;
      let val = m[2].trim().replace(/^['"`]|['"`]$/g, '');
      const n = Number(val);
      if (val !== '' && Number.isFinite(n)) val = n;
      let cur = out;
      for (let i = 0; i < path.length - 1; i++) {
        if (!isPlainObject(cur[path[i]])) cur[path[i]] = {};
        cur = cur[path[i]];
      }
      cur[path.at(-1)] = val;
      found = true;
    }
  }
  // 2. <status> / <StatusBlock> / 【状态栏】 key: value lines
  const block = src.match(/<(?:status|statusblock|statusbar|状态栏?|面板)[^>]*>([\s\S]*?)<\/(?:status|statusblock|statusbar|状态栏?|面板)>/i)
    || src.match(/(?:^|\n)\s*[【\[]\s*(?:状态栏?|当前状态|角色状态|面板)\s*[】\]]\s*\n([\s\S]{10,1600}?)(?:\n\s*\n|\n\s*[【\[]|$)/);
  if (block) {
    let section = out;
    for (const rawLine of block[1].split(/\r?\n/)) {
      const line = rawLine.replace(/<[^>]+>/g, '').replace(/^[\s\-*•·>|]+/, '').trim();
      if (!line || line.length > 240) continue;
      const head = line.match(/^[【\[]\s*([^】\]：:]{1,24})\s*[】\]]\s*$/);
      if (head) {
        const name = head[1].trim();
        if (!isPlainObject(out[name])) out[name] = {};
        section = out[name];
        continue;
      }
      // Support pipe-separated key: value pairs on a single line (e.g. "时间：黄昏｜地点：青石城门｜天气：微雨")
      const parts = line.includes('｜') || line.includes('|') ? line.split(/[|｜]/) : [line];
      for (const part of parts) {
        const kv = part.trim().match(/^([^:：=＝]{1,22})\s*[:：=＝]\s*(.+)$/);
        if (!kv) continue;
        const k = kv[1].trim(), v = kv[2].trim();
        if (!k || !v) continue;
        section[k] = v;
        found = true;
      }
    }
  }
  return found ? out : null;
}

const mvuExtractCache = new WeakMap();

/** Extracts latest + previous variable snapshots from a SillyTavern chat array & chat_metadata. */
export function extractMvuFromChat(chat = [], chatMetadata = null) {
  const list = Array.isArray(chat) ? chat : [];
  const len = list.length;
  const last0 = len > 0 ? list[len - 1] : null;
  const last1 = len > 1 ? list[len - 2] : null;
  const last2 = len > 2 ? list[len - 3] : null;
  const metaVarsRef = isPlainObject(chatMetadata) ? (chatMetadata.variables || chatMetadata.stat_data || null) : null;
  if (len >= 60) {
    const cached = mvuExtractCache.get(list);
    if (
      cached
      && cached.len === len
      && cached.first === list[0]
      && cached.last0 === last0
      && cached.last1 === last1
      && cached.last2 === last2
      && cached.last0Mes === (last0?.mes || '')
      && cached.last1Mes === (last1?.mes || '')
      && cached.last0Vars === (last0?.variables || null)
      && cached.last1Vars === (last1?.variables || null)
      && cached.metaVarsRef === metaVarsRef
      && (cached.floor < 0 || list[cached.floor]?.variables === cached.floorVarsRef)
    ) {
      return cached.result;
    }
  }
  let current = null, previous = null, floor = -1, prevFloor = -1, source = '';
  for (let i = len - 1; i >= 0; i--) {
    const data = messageVariablesAt(list[i]);
    if (!data) continue;
    if (!current) {
      current = data;
      floor = i;
      source = 'mvu';
    } else {
      previous = data;
      prevFloor = i;
      break;
    }
  }
  if (!current && isPlainObject(chatMetadata)) {
    const metaVars = pickStatData(chatMetadata.variables) || pickStatData(chatMetadata.stat_data);
    if (metaVars) {
      current = metaVars;
      floor = Math.max(0, len - 1);
      source = 'mvu';
    }
  }
  if (!current) {
    for (let i = len - 1, scanned = 0; i >= 0 && scanned < 40; i--) {
      const m = list[i];
      if (!m || m.is_user || m.is_system) continue;
      scanned++;
      const parsed = parseProseStatusBlock(m.mes || '');
      if (!parsed) continue;
      if (!current) {
        current = parsed;
        floor = i;
        source = 'status';
      } else {
        previous = parsed;
        prevFloor = i;
        break;
      }
    }
  }
  const result = { current, previous, floor, prevFloor, source };
  if (len >= 60) {
    mvuExtractCache.set(list, {
      len,
      first: list[0],
      last0,
      last1,
      last2,
      last0Mes: last0?.mes || '',
      last1Mes: last1?.mes || '',
      last0Vars: last0?.variables || null,
      last1Vars: last1?.variables || null,
      metaVarsRef,
      floor,
      floorVarsRef: floor >= 0 ? (list[floor]?.variables || null) : null,
      result,
    });
  }
  return result;
}

function flattenLeaves(obj, prefix = '', out = new Map(), depth = 0) {
  if (!isPlainObject(obj) || depth > 5) return out;
  for (const [k, raw] of cleanEntries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    const u = unwrapMvuValue(raw);
    if (isPlainObject(u.value) && !u.isLeaf) {
      flattenLeaves(u.value, path, out, depth + 1);
    } else if (Array.isArray(u.value) && !u.isTuple) {
      out.set(path, { raw: u.value, value: u.value.map(x => isPlainObject(x) ? (x.name || x.名称 || x.title || JSON.stringify(x)) : String(x)).join('、'), numeric: null, note: u.note, isArray: true });
    } else {
      const r = parseRatio(u.value, u.max, u.min, k);
      out.set(path, { raw: u.value, value: r.display, numeric: r.numeric, max: r.max, note: u.note });
    }
  }
  return out;
}

function computeDeltas(current, previous) {
  if (!isPlainObject(current) || !isPlainObject(previous)) return { list: [], byPath: new Map() };
  const cur = flattenLeaves(current), prev = flattenLeaves(previous);
  const list = [], byPath = new Map();
  for (const [path, c] of cur.entries()) {
    const p = prev.get(path);
    const label = path.split('.').slice(-2).join(' · ');
    if (!p) {
      if (c.value) {
        const d = { path, kind: 'added', label, before: '', after: c.value, diff: null, text: `新增 ${label}：${c.value}` };
        list.push(d); byPath.set(path, d);
      }
      continue;
    }
    if (c.numeric !== null && p.numeric !== null && c.numeric !== p.numeric) {
      const diff = Math.round((c.numeric - p.numeric) * 100) / 100;
      const sign = diff > 0 ? `+${diff}` : String(diff);
      const d = { path, kind: 'number', label, before: p.value, after: c.value, diff, text: `${label} ${sign}` };
      list.push(d); byPath.set(path, d);
    } else if (c.value !== p.value && c.value) {
      const d = { path, kind: 'changed', label, before: p.value, after: c.value, diff: null, text: `${label} → ${c.value}` };
      list.push(d); byPath.set(path, d);
    }
  }
  return { list: list.slice(0, 16), byPath };
}

const MVU_NAME_FIELD_RE = /^(?:名字|姓名|名称|角色名|人物名|名讳|name)$/i;
const MVU_NON_CHAR_KEYS = new Set([
  '名字', '姓名', '名称', '角色', '角色名', '角色名称', '人物', '人物名', '人物名称',
  '状态', '当前状态', '身份', '好感', '好感度', '地点', '位置', '心情', '情绪',
  '关系', '备注', '描述', '外貌', '性格', '年龄', '性别', '修为', '境界', '等级',
  '未知', '暂无', '无', '空', '旁白',
  'name', 'status', 'state', 'role', 'char', 'character', 'narrator', 'unknown', 'none', 'null',
]);

function looksLikeCharacterObject(name, obj, knownSet, userNorm) {
  if (!isPlainObject(obj)) return false;
  const n = normKey(name);
  if (!n || n === userNorm || MVU_NON_CHAR_KEYS.has(n)) return false;
  if (knownSet.has(n)) return true;
  const entries = cleanEntries(obj);
  if (!entries.length) return false;
  let hints = 0;
  for (const [k] of entries) if (CHAR_HINT_KEY_RE.test(k)) hints++;
  return hints >= 1 && entries.length <= 24;
}

function parseItemEntries(raw, ownerDefault, prevItemsSet, out) {
  const pushItem = (name, count, desc, owner, note = '') => {
    const cleanName = cleanText(name, 60);
    if (!cleanName || /^无$|^空$|^none$/i.test(cleanName)) return;
    const key = normKey(cleanName);
    const isEmptyOrBool = count === null
      || count === undefined
      || count === ''
      || typeof count === 'boolean'
      || (typeof count === 'string' && !count.trim());
    const parsedCount = isEmptyOrBool
      ? null
      : (Number.isFinite(Number(count)) && Number(count) >= 0 ? Number(count) : null);
    out.push({
      name: cleanName,
      count: parsedCount,
      owner: owner || ownerDefault,
      description: cleanText(desc || note, 200),
      note: cleanText(note, 140),
      isNew: prevItemsSet ? !prevItemsSet.has(key) : false,
    });
  };
  const u = unwrapMvuValue(raw);
  const val = u.value;
  if (typeof val === 'string') {
    for (const part of val.split(/[、,，;；\n]+/)) {
      const t = part.trim();
      if (!t) continue;
      const m = t.match(/^(.+?)\s*[×xX*]\s*(\d+)$/);
      if (m) pushItem(m[1], Number(m[2]), '', ownerDefault);
      else pushItem(t, 1, '', ownerDefault);
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const entry of val) {
      if (typeof entry === 'string') {
        const m = entry.trim().match(/^(.+?)\s*[×xX*]\s*(\d+)$/);
        if (m) pushItem(m[1], Number(m[2]), '', ownerDefault);
        else pushItem(entry, 1, '', ownerDefault);
      } else if (isPlainObject(entry)) {
        const name = entry.name ?? entry.名称 ?? entry.物品 ?? entry.title ?? entry.id;
        const count = entry.count ?? entry.数量 ?? entry.num ?? entry.qty ?? 1;
        const desc = entry.description ?? entry.desc ?? entry.描述 ?? entry.说明 ?? entry.效果 ?? entry.意义 ?? '';
        const owner = entry.owner ?? entry.持有者 ?? ownerDefault;
        if (name) pushItem(name, count, desc, owner);
      }
    }
    return;
  }
  if (isPlainObject(val)) {
    for (const [k, v] of cleanEntries(val)) {
      const iv = unwrapMvuValue(v);
      if (typeof iv.value === 'number') {
        if (iv.value > 0) pushItem(k, iv.value, iv.note, ownerDefault);
      } else if (typeof iv.value === 'string') {
        const num = Number(iv.value);
        if (iv.value !== '' && Number.isFinite(num)) {
          if (num > 0) pushItem(k, num, iv.note, ownerDefault);
        } else {
          pushItem(k, 1, iv.value, ownerDefault, iv.note);
        }
      } else if (typeof iv.value === 'boolean') {
        if (iv.value) pushItem(k, 1, iv.note, ownerDefault);
      } else if (isPlainObject(iv.value)) {
        const obj = iv.value;
        const count = obj.count ?? obj.数量 ?? obj.num ?? obj.qty ?? 1;
        const desc = obj.description ?? obj.desc ?? obj.描述 ?? obj.说明 ?? obj.效果 ?? obj.意义 ?? iv.note;
        const owner = obj.owner ?? obj.持有者 ?? ownerDefault;
        pushItem(obj.name ?? obj.名称 ?? k, count, desc, owner, iv.note);
      }
    }
  }
}

function parseQuestEntries(raw, out) {
  const toStatus = s => QUEST_FAIL_RE.test(String(s || '')) ? 'failed' : QUEST_DONE_RE.test(String(s || '')) ? 'done' : 'active';
  const pushQuest = (name, status, description, deadline = '', participants = []) => {
    const cleanName = cleanText(name, 80);
    if (!cleanName || /^无$|^空$|^none$/i.test(cleanName)) return;
    out.push({
      name: cleanName,
      status: toStatus(status),
      description: cleanText(description, 260),
      deadline: cleanText(deadline, 40),
      participants: Array.isArray(participants) ? participants.map(x => cleanText(x, 30)).filter(Boolean) : [],
    });
  };
  const u = unwrapMvuValue(raw);
  const val = u.value;
  if (typeof val === 'string') {
    for (const part of val.split(/[;；\n]+/)) if (part.trim()) pushQuest(part.trim(), 'active', '');
    return;
  }
  if (Array.isArray(val)) {
    for (const entry of val) {
      if (typeof entry === 'string') pushQuest(entry, 'active', '');
      else if (isPlainObject(entry)) {
        pushQuest(
          entry.name ?? entry.title ?? entry.名称 ?? entry.标题 ?? entry.任务 ?? entry.内容 ?? '',
          entry.status ?? entry.state ?? entry.状态 ?? (entry.completed || entry.done ? 'done' : 'active'),
          entry.description ?? entry.desc ?? entry.内容 ?? entry.描述 ?? entry.目标 ?? entry.进度 ?? '',
          entry.deadline ?? entry.期限 ?? entry.时限 ?? '',
          entry.participants ?? entry.参与者 ?? [],
        );
      }
    }
    return;
  }
  if (isPlainObject(val)) {
    for (const [k, v] of cleanEntries(val)) {
      const qv = unwrapMvuValue(v);
      if (typeof qv.value === 'string') {
        const isStatusOnly = QUEST_DONE_RE.test(qv.value) || QUEST_FAIL_RE.test(qv.value) || /^(?:进行中|未完成|active|ongoing)$/i.test(qv.value.trim());
        pushQuest(k, isStatusOnly ? qv.value : 'active', isStatusOnly ? qv.note : qv.value);
      } else if (typeof qv.value === 'boolean') {
        pushQuest(k, qv.value ? 'done' : 'active', qv.note);
      } else if (isPlainObject(qv.value)) {
        const obj = qv.value;
        pushQuest(
          obj.name ?? obj.title ?? obj.名称 ?? k,
          obj.status ?? obj.state ?? obj.状态 ?? (obj.completed || obj.done ? 'done' : 'active'),
          obj.description ?? obj.desc ?? obj.内容 ?? obj.描述 ?? obj.进度 ?? qv.note,
          obj.deadline ?? obj.期限 ?? '',
          obj.participants ?? obj.参与者 ?? [],
        );
      }
    }
  }
}

function parseCharacterObject(name, obj, basePath, deltaByPath, userName, itemsOut) {
  const meters = [], stats = [], tags = [];
  let location = '', outfit = '', mood = '', relation = '', note = '';
  for (const [k, raw] of cleanEntries(obj)) {
    const path = `${basePath}.${k}`;
    const u = unwrapMvuValue(raw);
    const delta = deltaByPath.get(path) || null;
    if (ITEM_GROUP_RE.test(k)) {
      parseItemEntries(raw, name, null, itemsOut);
      continue;
    }
    if (isPlainObject(u.value) && !u.isLeaf) {
      for (const [sk, sraw] of cleanEntries(u.value)) {
        const su = unwrapMvuValue(sraw);
        const sr = parseRatio(su.value, su.max, su.min, sk);
        const sd = deltaByPath.get(`${path}.${sk}`) || null;
        if (sr.numeric !== null && sr.max !== null) {
          meters.push({ key: sk, label: sk, value: sr.numeric, max: sr.max, min: sr.min, display: sr.display, note: su.note, delta: sd?.diff ?? null });
        } else if (sr.display) {
          stats.push({ key: sk, label: `${k} · ${sk}`, value: sr.display, note: su.note, delta: sd?.diff ?? null });
        }
      }
      continue;
    }
    const r = parseRatio(u.value, u.max, u.min, k);
    if (WORLD_LOC_RE.test(k)) { location = r.display; continue; }
    if (/^(?:穿着|衣着|服装|衣装|outfit|clothes|wearing)$/i.test(k)) { outfit = r.display; continue; }
    if (/^(?:情绪|心情|mood|emotion)$/i.test(k) && r.numeric === null) { mood = r.display; continue; }
    if (/^(?:关系|当前关系|身份|relation|relationship|role|title)$/i.test(k) && r.numeric === null) { relation = r.display; continue; }
    if (/^(?:备注|想法|内心|心思|心声|thought|note|memo)$/i.test(k) && r.numeric === null) { note = r.display; continue; }
    if (r.numeric !== null && (r.max !== null || METER_KEY_RE.test(k))) {
      meters.push({ key: k, label: k, value: r.numeric, max: r.max ?? 100, min: r.min ?? 0, display: r.display, note: u.note, delta: delta?.diff ?? null });
    } else if (r.display) {
      if (r.display.length <= 16 && /^(?:状态|态度|阶段|status|state|stage)$/i.test(k)) tags.push(r.display);
      else stats.push({ key: k, label: k, value: r.display, note: u.note, delta: delta?.diff ?? null });
    }
  }
  return { name: cleanText(name, 40), meters, stats, tags, location, outfit, mood, relation, note };
}

/** Semantic categorizer for any MVU/status object. Unknown groups are preserved in `otherGroups`. */
export function parseMvuState(raw, prevRaw = null, { knownNames = [], userName = '', floor = -1, source = 'mvu' } = {}) {
  const empty = {
    hasData: false, source: '', floor: -1,
    world: { time: '', weather: '', location: '', chapter: '', extras: [] },
    hero: { meters: [], stats: [], tags: [], outfit: '' },
    characters: [], items: [], quests: [], places: [], otherGroups: [], deltas: [],
  };
  if (!isPlainObject(raw)) return empty;
  const entries = cleanEntries(raw);
  if (!entries.length) return empty;

  const knownSet = new Set(knownNames.map(normKey).filter(Boolean));
  const userNorm = normKey(userName || '我');
  const { list: deltas, byPath: deltaByPath } = computeDeltas(raw, prevRaw);

  const prevItemsSet = prevRaw ? new Set() : null;
  if (prevRaw) {
    for (const [k, v] of cleanEntries(prevRaw)) {
      if (ITEM_GROUP_RE.test(k)) {
        const tmp = []; parseItemEntries(v, 'me', null, tmp);
        for (const it of tmp) prevItemsSet.add(normKey(it.name));
      } else if (isPlainObject(v)) {
        for (const [sk, sv] of cleanEntries(v)) {
          if (ITEM_GROUP_RE.test(sk)) {
            const tmp = []; parseItemEntries(sv, 'me', null, tmp);
            for (const it of tmp) prevItemsSet.add(normKey(it.name));
          }
        }
      }
    }
  }

  const world = { time: '', weather: '', location: '', chapter: '', extras: [] };
  const hero = { meters: [], stats: [], tags: [], outfit: '' };
  const charMap = new Map();
  const items = [], quests = [], places = [], otherGroups = [];

  const upsertChar = c => {
    const rawName = String(c?.name || '').trim();
    const k = normKey(rawName);
    if (!k || MVU_NON_CHAR_KEYS.has(k) || /^(?:\{\{?[^}]+\}?\}|<[^>]+>)$/.test(rawName)) return;
    const old = charMap.get(k);
    if (!old) { charMap.set(k, c); return; }
    old.meters.push(...c.meters);
    old.stats.push(...c.stats);
    old.tags = [...new Set([...old.tags, ...c.tags])];
    if (!old.location && c.location) old.location = c.location;
    if (!old.outfit && c.outfit) old.outfit = c.outfit;
    if (!old.mood && c.mood) old.mood = c.mood;
    if (!old.relation && c.relation) old.relation = c.relation;
    if (!old.note && c.note) old.note = c.note;
  };

  const ingestWorldOrHeroLeaf = (k, valRaw, path, preferHero = false) => {
    if (isPromptNoiseVariable(k, valRaw)) return;
    const u = unwrapMvuValue(valRaw);
    const r = parseRatio(u.value, u.max, u.min, k);
    const delta = deltaByPath.get(path) || null;
    if (!r.display) return;
    if (!preferHero && WORLD_TIME_RE.test(k)) { world.time = world.time ? `${world.time} ${r.display}` : r.display; return; }
    if (!preferHero && WORLD_WEATHER_RE.test(k)) { world.weather = r.display; return; }
    if (!preferHero && WORLD_LOC_RE.test(k)) { world.location = r.display; return; }
    if (!preferHero && WORLD_CHAPTER_RE.test(k)) { world.chapter = r.display; return; }
    if (/^(?:穿着|衣着|服装|衣装|outfit|wearing)$/i.test(k)) { hero.outfit = r.display; return; }
    if (r.numeric !== null && (r.max !== null || (METER_KEY_RE.test(k) && !CURRENCY_KEY_RE.test(k)))) {
      hero.meters.push({ key: k, label: k, value: r.numeric, max: r.max ?? 100, min: r.min ?? 0, display: r.display, note: u.note, delta: delta?.diff ?? null });
    } else if (CURRENCY_KEY_RE.test(k) || preferHero || METER_KEY_RE.test(k)) {
      hero.stats.push({ key: k, label: k, value: r.display, note: u.note, delta: delta?.diff ?? null });
    } else {
      world.extras.push({ key: k, label: k, value: r.display, note: u.note, delta: delta?.diff ?? null });
    }
  };

  const ingestOtherGroup = (title, obj, basePath) => {
    const leaves = flattenLeaves(obj, basePath);
    if (!leaves.size) return;
    const list = [];
    for (const [p, leaf] of leaves.entries()) {
      const key = p.startsWith(basePath + '.') ? p.slice(basePath.length + 1) : p;
      const d = deltaByPath.get(p);
      if (leaf.value) list.push({ key, value: leaf.value, note: leaf.note || '', delta: d?.diff ?? null });
    }
    if (list.length) otherGroups.push({ title, entries: list });
  };

  for (const [key, valRaw] of entries) {
    if (isPromptNoiseVariable(key, valRaw)) continue;
    const u = unwrapMvuValue(valRaw);
    const val = u.value;

    if (ITEM_GROUP_RE.test(key)) { parseItemEntries(valRaw, 'me', prevItemsSet, items); continue; }
    if (QUEST_GROUP_RE.test(key)) { parseQuestEntries(valRaw, quests); continue; }

    if (PLACE_GROUP_RE.test(key) && (isPlainObject(val) || Array.isArray(val))) {
      if (Array.isArray(val)) {
        for (const p of val) {
          if (typeof p === 'string' && p.trim()) places.push({ name: cleanText(p, 50), description: '', isCurrent: false, people: [] });
          else if (isPlainObject(p) && (p.name || p.名称)) places.push({ name: cleanText(p.name || p.名称, 50), description: cleanText(p.description || p.描述 || '', 180), isCurrent: false, people: [] });
        }
      } else {
        for (const [pk, pv] of cleanEntries(val)) {
          const pu = unwrapMvuValue(pv);
          places.push({ name: cleanText(pk, 50), description: isPlainObject(pu.value) ? cleanText(pu.value.description || pu.value.描述 || '', 180) : cleanText(pu.value, 180), isCurrent: false, people: [] });
        }
      }
      continue;
    }

    // Flat affection map like { 好感度: { 沈砚: 72, 凛: 45 } }
    if (/^(?:好感|好感度|信任|信任度|亲密度|羁绊|affection|favor|trust|intimacy|bonds)$/i.test(key) && isPlainObject(val)) {
      for (const [ck, cv] of cleanEntries(val)) {
        const cu = unwrapMvuValue(cv);
        const cr = parseRatio(cu.value, cu.max, cu.min, key);
        const cd = deltaByPath.get(`${key}.${ck}`) || null;
        if (cr.numeric !== null) {
          upsertChar({
            name: cleanText(ck, 40),
            meters: [{ key, label: key, value: cr.numeric, max: cr.max ?? 100, min: cr.min ?? 0, display: cr.display, note: cu.note, delta: cd?.diff ?? null }],
            stats: [], tags: [], location: '', outfit: '', mood: '', relation: '', note: '',
          });
        } else if (cr.display) {
          upsertChar({ name: cleanText(ck, 40), meters: [], stats: [{ key, label: key, value: cr.display, note: cu.note, delta: null }], tags: [], location: '', outfit: '', mood: '', relation: '', note: '' });
        }
      }
      continue;
    }

    if (CHAR_GROUP_RE.test(key) && isPlainObject(val)) {
      const subEntries = cleanEntries(val);
      const namePair = subEntries.find(([ck, cv]) => MVU_NAME_FIELD_RE.test(ck) && typeof unwrapMvuValue(cv).value === 'string' && String(unwrapMvuValue(cv).value || '').trim());
      const hasNestedCharObj = subEntries.some(([, cv]) => {
        const cu = unwrapMvuValue(cv);
        return isPlainObject(cu.value) && !cu.isLeaf;
      });
      // Flat single-character status object like { 名字: '孟迟', 好感: 60, 状态: '修炼中' }
      if (namePair && !hasNestedCharObj) {
        const singleName = cleanText(unwrapMvuValue(namePair[1]).value, 40);
        if (singleName && normKey(singleName) !== userNorm && !MVU_NON_CHAR_KEYS.has(normKey(singleName))) {
          const restObj = Object.fromEntries(subEntries.filter(([ck]) => ck !== namePair[0]));
          upsertChar(parseCharacterObject(singleName, restObj, key, deltaByPath, userName, items));
        }
        continue;
      }
      for (const [ck, cv] of subEntries) {
        const cu = unwrapMvuValue(cv);
        if (isPlainObject(cu.value) && !cu.isLeaf) {
          if (normKey(ck) === userNorm || HERO_GROUP_RE.test(ck)) {
            for (const [hk, hv] of cleanEntries(cu.value)) {
              if (ITEM_GROUP_RE.test(hk)) parseItemEntries(hv, 'me', prevItemsSet, items);
              else if (QUEST_GROUP_RE.test(hk)) parseQuestEntries(hv, quests);
              else ingestWorldOrHeroLeaf(hk, hv, `${key}.${ck}.${hk}`, true);
            }
          } else {
            upsertChar(parseCharacterObject(ck, cu.value, `${key}.${ck}`, deltaByPath, userName, items));
          }
        } else {
          if (MVU_NON_CHAR_KEYS.has(normKey(ck))) continue;
          const cr = parseRatio(cu.value, cu.max, cu.min, ck);
          if (cr.display) {
            upsertChar({ name: cleanText(ck, 40), meters: cr.numeric !== null ? [{ key: '好感', label: '好感', value: cr.numeric, max: cr.max ?? 100, min: cr.min ?? 0, display: cr.display, note: cu.note, delta: deltaByPath.get(`${key}.${ck}`)?.diff ?? null }] : [], stats: cr.numeric === null ? [{ key: '状态', label: '状态', value: cr.display, note: cu.note, delta: null }] : [], tags: [], location: '', outfit: '', mood: '', relation: '', note: '' });
          }
        }
      }
      continue;
    }

    if (HERO_GROUP_RE.test(key) && isPlainObject(val) && !u.isLeaf) {
      for (const [hk, hv] of cleanEntries(val)) {
        if (ITEM_GROUP_RE.test(hk)) parseItemEntries(hv, 'me', prevItemsSet, items);
        else if (QUEST_GROUP_RE.test(hk)) parseQuestEntries(hv, quests);
        else if (WORLD_TIME_RE.test(hk) || WORLD_WEATHER_RE.test(hk) || WORLD_LOC_RE.test(hk)) ingestWorldOrHeroLeaf(hk, hv, `${key}.${hk}`, false);
        else {
          const hu = unwrapMvuValue(hv);
          if (isPlainObject(hu.value) && !hu.isLeaf) ingestOtherGroup(`${key} · ${hk}`, hu.value, `${key}.${hk}`);
          else ingestWorldOrHeroLeaf(hk, hv, `${key}.${hk}`, true);
        }
      }
      continue;
    }

    if (WORLD_GROUP_RE.test(key) && isPlainObject(val) && !u.isLeaf) {
      for (const [wk, wv] of cleanEntries(val)) {
        if (ITEM_GROUP_RE.test(wk)) parseItemEntries(wv, 'me', prevItemsSet, items);
        else if (QUEST_GROUP_RE.test(wk)) parseQuestEntries(wv, quests);
        else {
          const wu = unwrapMvuValue(wv);
          if (isPlainObject(wu.value) && !wu.isLeaf) ingestOtherGroup(`${key} · ${wk}`, wu.value, `${key}.${wk}`);
          else ingestWorldOrHeroLeaf(wk, wv, `${key}.${wk}`, false);
        }
      }
      continue;
    }

    if (isPlainObject(val) && !u.isLeaf) {
      if (normKey(key) === userNorm) {
        for (const [hk, hv] of cleanEntries(val)) {
          if (ITEM_GROUP_RE.test(hk)) parseItemEntries(hv, 'me', prevItemsSet, items);
          else if (QUEST_GROUP_RE.test(hk)) parseQuestEntries(hv, quests);
          else ingestWorldOrHeroLeaf(hk, hv, `${key}.${hk}`, true);
        }
      } else if (looksLikeCharacterObject(key, val, knownSet, userNorm)) {
        upsertChar(parseCharacterObject(key, val, key, deltaByPath, userName, items));
      } else {
        ingestOtherGroup(key, val, key);
      }
      continue;
    }

    ingestWorldOrHeroLeaf(key, valRaw, key, false);
  }

  if (world.location) {
    const locKey = normKey(world.location);
    const existing = places.find(p => normKey(p.name) === locKey);
    if (existing) existing.isCurrent = true;
    else places.unshift({ name: world.location, description: '', isCurrent: true, people: [] });
  }

  return {
    hasData: true,
    source,
    floor,
    world,
    hero,
    characters: [...charMap.values()],
    items,
    quests,
    places,
    otherGroups,
    deltas,
  };
}

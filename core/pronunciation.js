// 统一发音词典（全引擎通用 + Procreate 图层式分组）：
// 在发送给任意 TTS 引擎（Fish、ElevenLabs、MiniMax、MiMo、豆包、自定义接口）之前做单遍最长匹配替换，
// 不改写正文显示与字幕，自动参与 requestHash 音频缓存键；支持分组总开关、按角色 / 语言生效与多格式导入导出。
import { tidyGroups, arrangeRows } from './layers.js';
import { TTSParameters } from './parameters.js';

export const PRONUNCIATION_PACK_KIND = 'st-iphonie-pronunciation-dict';
export const PRONUNCIATION_PACK_VERSION = 1;
export const PRONUNCIATION_LIMITS = Object.freeze({
  entries: 3000,
  groups: 120,
  find: 120,
  replace: 200,
  groupName: 40,
  importBytes: 512 * 1024,
});
export const PRONUNCIATION_LANGUAGES = Object.freeze([
  ['zh', '中文（普通话）'],
  ['yue', '粤语'],
  ['ja', '日语'],
  ['en', '英语'],
  ['ko', '韩语'],
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ROLE_SCOPES = 80;
const MAX_LANG_SCOPES = 12;

const KNOWN_PAREN_TAGS = new Set([
  ...(TTSParameters?.vocab?.FISH_S1_EMOTIONS || []),
  ...(TTSParameters?.vocab?.FISH_S1_TONES || []),
  ...(TTSParameters?.vocab?.FISH_S1_SOUNDS || []),
  ...(TTSParameters?.vocab?.MINI_SOUNDS || []),
  ...(TTSParameters?.vocab?.MIMO_SOUNDS || []),
  'break', 'long-break', 'pause', 'whisper', 'sigh', 'laughs', 'chuckle', 'laughing', 'chuckling',
].map(t => String(t).trim().toLowerCase()).filter(Boolean));

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
const cleanOneLine = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);

/** 统一语言标签（用于分组的语言限定匹配）。 */
export function normalizeSpeechLang(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (!s) return '';
  if (s === 'yue' || s === 'cantonese' || s === 'zh-hk' || s === 'zh-yue' || s === '粤语' || s === '广东话' || s === '廣東話') return 'yue';
  if (s === 'zh' || s.startsWith('zh-') || s === 'cmn' || s === 'mandarin' || s === 'chinese' || s === '中文' || s === '普通话' || s === '国语' || s === '汉语') return 'zh';
  if (s === 'ja' || s === 'jp' || s.startsWith('ja-') || s === 'japanese' || s === '日语' || s === '日文' || s === '日本語') return 'ja';
  if (s === 'en' || s.startsWith('en-') || s === 'english' || s === '英语' || s === '英文') return 'en';
  if (s === 'ko' || s === 'kr' || s.startsWith('ko-') || s === 'korean' || s === '韩语' || s === '韩文' || s === '한국어') return 'ko';
  return s.split('-')[0].slice(0, 12);
}

function cleanScopeList(list, normalizeItem, max) {
  if (!Array.isArray(list)) return [];
  const out = [], seen = new Set();
  for (const raw of list) {
    const val = normalizeItem(raw);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= max) break;
  }
  return out;
}

function cleanGroupMeta(g) {
  return {
    enabled: g?.enabled !== false,
    roles: cleanScopeList(g?.roles, x => cleanOneLine(x, 60), MAX_ROLE_SCOPES),
    languages: cleanScopeList(g?.languages, normalizeSpeechLang, MAX_LANG_SCOPES),
  };
}

function cleanEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const find = cleanOneLine(raw.find ?? raw.key ?? raw.from ?? '', PRONUNCIATION_LIMITS.find);
  const replace = cleanOneLine(raw.replace ?? raw.value ?? raw.to ?? raw.alias ?? '', PRONUNCIATION_LIMITS.replace);
  if (!find || !replace) return null;
  const id = cleanOneLine(raw.id, 80) || newId();
  const group = cleanOneLine(raw.group, 80);
  const note = cleanOneLine(raw.note, 100);
  return {
    id,
    find,
    replace,
    enabled: raw.enabled !== false,
    caseSensitive: raw.caseSensitive === true || raw.case_sensitive === true,
    wholeWord: raw.wholeWord === true || raw.whole_word === true,
    ...(group ? { group } : {}),
    ...(note ? { note } : {}),
  };
}

export function defaultPronunciation() {
  return { groups: [], entries: [] };
}

/** 规整发音词典并保留分组的 enabled / roles / languages 扩展字段。 */
export function normalizePronunciation(value) {
  if (!isPlainObject(value)) return defaultPronunciation();
  const rawGroups = Array.isArray(value.groups) ? value.groups : [];
  const meta = new Map();
  const baseGroups = [];
  for (const g of rawGroups) {
    if (!isPlainObject(g) || !g.id || FORBIDDEN_KEYS.has(String(g.id))) continue;
    const id = cleanOneLine(g.id, 80);
    if (!id || meta.has(id)) continue;
    meta.set(id, cleanGroupMeta(g));
    baseGroups.push({ id, name: cleanOneLine(g.name, PRONUNCIATION_LIMITS.groupName) || '新建组', open: g.open !== false });
    if (baseGroups.length >= PRONUNCIATION_LIMITS.groups) break;
  }
  const seenIds = new Set();
  const entries = [];
  for (const raw of Array.isArray(value.entries) ? value.entries : []) {
    const e = cleanEntry(raw);
    if (!e) continue;
    if (seenIds.has(e.id)) e.id = newId();
    seenIds.add(e.id);
    entries.push(e);
    if (entries.length >= PRONUNCIATION_LIMITS.entries) break;
  }
  const [tidyEntries, tidyG] = tidyGroups(entries, baseGroups, '新建组');
  const groups = tidyG.map(g => ({ ...g, ...(meta.get(g.id) || cleanGroupMeta(null)) }));
  return { groups, entries: tidyEntries };
}

/**
 * 按图层树重排条目与分组，同时保住每个分组的 enabled / roles / languages 字段
 * （core/layers.js 的 cleanGroup 会丢弃额外字段，因此在外部做快照并回填）。
 */
export function arrangePronunciation(state, tree) {
  const cur = normalizePronunciation(state);
  if (!Array.isArray(tree)) throw Error('发音词典顺序无效');
  const meta = new Map(cur.groups.map(g => [g.id, cleanGroupMeta(g)]));
  const incomingTree = tree.map(node => {
    if (node?.group && isPlainObject(node.group)) {
      const id = cleanOneLine(node.group.id, 80) || newId();
      const prev = meta.get(id) || cleanGroupMeta(null);
      const nextMeta = {
        enabled: node.group.enabled !== undefined ? node.group.enabled !== false : prev.enabled,
        roles: node.group.roles !== undefined ? cleanScopeList(node.group.roles, x => cleanOneLine(x, 60), MAX_ROLE_SCOPES) : prev.roles,
        languages: node.group.languages !== undefined ? cleanScopeList(node.group.languages, normalizeSpeechLang, MAX_LANG_SCOPES) : prev.languages,
      };
      meta.set(id, nextMeta);
      return {
        group: { id, name: cleanOneLine(node.group.name, PRONUNCIATION_LIMITS.groupName) || '新建组', open: node.group.open !== false },
        styles: Array.isArray(node.styles) ? node.styles.map(String) : [],
      };
    }
    return node;
  });
  const rows = cur.entries.map(e => ({ ...e }));
  const [ordered, tidyG] = arrangeRows(rows, incomingTree, '新建组');
  const groups = tidyG.map(g => ({ ...g, ...(meta.get(g.id) || cleanGroupMeta(null)) }));
  return normalizePronunciation({ groups, entries: ordered });
}

/** 判断某个分组对当前角色与语言是否生效（单角色三态覆盖优先于分组全局开关与作用域）。 */
function groupMatchesContext(group, role, language, groupOverrides = null) {
  if (!group) return true;
  const ov = groupOverrides && typeof groupOverrides === 'object' && Object.hasOwn(groupOverrides, group.id)
    ? groupOverrides[group.id]
    : '';
  if (ov === 'off') return false;
  if (ov === 'on') return true;
  if (group.enabled === false) return false;
  if (Array.isArray(group.roles) && group.roles.length) {
    const who = String(role ?? '').trim().toLowerCase();
    if (!who || !group.roles.some(r => r.trim().toLowerCase() === who)) return false;
  }
  if (Array.isArray(group.languages) && group.languages.length) {
    const lang = normalizeSpeechLang(language);
    if (!lang || !group.languages.includes(lang)) return false;
  }
  return true;
}

/** 统计发音词典条数与当前启用条数。 */
export function countActivePronunciation(state, context = null) {
  const dict = normalizePronunciation(state);
  const gMap = new Map(dict.groups.map(g => [g.id, g]));
  let active = 0;
  for (const e of dict.entries) {
    if (e.enabled === false) continue;
    const g = e.group ? gMap.get(e.group) : null;
    if (context && g) {
      if (!groupMatchesContext(g, context.role, context.language, context.groupOverrides || null)) continue;
    } else if (g && g.enabled === false) {
      continue;
    }
    active++;
  }
  return {
    total: dict.entries.length,
    active,
    groups: dict.groups.length,
    activeGroups: dict.groups.filter(g => g.enabled !== false).length,
  };
}

// 保护标签片段：[情绪/音效]、<SSML/Drama 标签>、以及各引擎已知的 (情绪/语气声) 标签。
// 普通中文括号（如「（宿傩）」）不属于已知标签，仍会正常执行发音替换。
const TOKEN_TAG_RE = /(\[[^\[\]\r\n]{1,80}\]|<\/?[A-Za-z][A-Za-z0-9:_-]*(?:\s[^<>\r\n]*)?\/?>|\(([^()\r\n]{1,40})\)|（([^（）\r\n]{1,40})）)/g;

function splitProtected(text) {
  const parts = [];
  let last = 0;
  TOKEN_TAG_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_TAG_RE.exec(text)) !== null) {
    const parenInner = m[2] ?? m[3];
    if (parenInner !== undefined && !KNOWN_PAREN_TAGS.has(parenInner.trim().toLowerCase())) continue;
    if (m.index > last) parts.push({ raw: text.slice(last, m.index), locked: false });
    parts.push({ raw: m[0], locked: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ raw: text.slice(last), locked: false });
  return parts;
}

const isAsciiWordChar = ch => ch !== undefined && /[A-Za-z0-9_]/.test(ch);
const needsWordBoundary = rule => rule.wholeWord && /[A-Za-z0-9_]/.test(rule.find);
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function replaceSpan(text, rules, re) {
  if (!text || !rules.length) return text;
  let out = '';
  let last = 0;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const hit = m[0];
    // 取当前起点处最符合优先级的规则（最长优先 → 区分大小写优先 → 靠前优先）；
    // 长前缀未满足区分大小写/整词边界时，继续检查同起点更短的规则。
    let picked = null;
    for (const r of rules) {
      if (r.find.length > hit.length) continue;
      const slice = r.find.length === hit.length ? hit : text.slice(start, start + r.find.length);
      const matched = r.caseSensitive ? slice === r.find : slice.toLowerCase() === r.findLower;
      if (!matched) continue;
      if (needsWordBoundary(r)) {
        const before = start > 0 ? text[start - 1] : undefined;
        const after = start + r.find.length < text.length ? text[start + r.find.length] : undefined;
        if (isAsciiWordChar(before) || isAsciiWordChar(after)) continue;
      }
      picked = r;
      break;
    }
    if (picked) {
      if (start > last) out += text.slice(last, start);
      out += picked.replace;
      last = start + picked.find.length;
      re.lastIndex = last;
    } else {
      // 未满足区分大小写 / 整词边界时，从下一个字符继续，避免吞掉较短规则的匹配机会
      re.lastIndex = start + 1;
    }
  }
  if (last === 0) return text;
  return out + text.slice(last);
}

/**
 * 将统一发音词典应用到即将发给 TTS 的台词文本。
 * 单遍最长匹配、不级联二次替换；跳过 [标签]、<标签> 及已知 (声音/情绪) 标签。
 */
export function applyPronunciation(text, dict, { role = '', language = '', groupOverrides = null } = {}) {
  if (typeof text !== 'string' || !text) return text;
  if (!dict || !Array.isArray(dict.entries) || !dict.entries.length) return text;
  const gMap = new Map((Array.isArray(dict.groups) ? dict.groups : []).map(g => [g.id, g]));
  const active = [];
  for (let i = 0; i < dict.entries.length; i++) {
    const e = dict.entries[i];
    if (!e || e.enabled === false) continue;
    const find = String(e.find ?? '');
    const replace = String(e.replace ?? '');
    if (!find || !replace) continue;
    if (e.group) {
      const g = gMap.get(e.group);
      if (g && !groupMatchesContext(g, role, language, groupOverrides)) continue;
    }
    active.push({
      find,
      findLower: find.toLowerCase(),
      replace,
      caseSensitive: e.caseSensitive === true,
      wholeWord: e.wholeWord === true,
      order: i,
    });
  }
  if (!active.length) return text;
  // 最长优先；同长度时区分大小写优先；再按列表顺序。
  active.sort((a, b) => b.find.length - a.find.length || Number(b.caseSensitive) - Number(a.caseSensitive) || a.order - b.order);
  const patternSet = new Set();
  const patterns = [];
  for (const r of active) {
    const key = r.findLower;
    if (patternSet.has(key)) continue;
    patternSet.add(key);
    patterns.push(escapeRegex(r.find));
  }
  const re = new RegExp(patterns.join('|'), 'gi');
  const spans = splitProtected(text);
  let changed = false;
  const out = spans.map(sp => {
    if (sp.locked) return sp.raw;
    const next = replaceSpan(sp.raw, active, re);
    if (next !== sp.raw) changed = true;
    return next;
  });
  return changed ? out.join('') : text;
}

/** 导出为小手机标准 JSON 发音词典包（支持仅导出指定分组）。 */
export function exportPronunciationPack(state, { groupIds = null, name = 'ST-iPhonie 发音词典' } = {}) {
  const dict = normalizePronunciation(state);
  const allow = Array.isArray(groupIds) && groupIds.length ? new Set(groupIds.map(String)) : null;
  const groups = (allow ? dict.groups.filter(g => allow.has(g.id)) : dict.groups).map(g => ({
    id: g.id,
    name: g.name,
    open: g.open !== false,
    enabled: g.enabled !== false,
    ...(g.roles?.length ? { roles: [...g.roles] } : {}),
    ...(g.languages?.length ? { languages: [...g.languages] } : {}),
  }));
  const gIds = new Set(groups.map(g => g.id));
  const entries = (allow ? dict.entries.filter(e => e.group && gIds.has(e.group)) : dict.entries).map(e => ({
    find: e.find,
    replace: e.replace,
    enabled: e.enabled !== false,
    ...(e.caseSensitive ? { caseSensitive: true } : {}),
    ...(e.wholeWord ? { wholeWord: true } : {}),
    ...(e.group && gIds.has(e.group) ? { group: e.group } : {}),
    ...(e.note ? { note: e.note } : {}),
  }));
  return {
    kind: PRONUNCIATION_PACK_KIND,
    version: PRONUNCIATION_PACK_VERSION,
    name: cleanOneLine(name, 80) || 'ST-iPhonie 发音词典',
    exportedAt: new Date().toISOString(),
    groups,
    entries,
  };
}

const xmlEscape = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** 导出为 ElevenLabs 兼容的 W3C Pronunciation Lexicon (.pls) XML 文件。 */
export function exportPronunciationPls(state, { groupIds = null, language = 'zh-CN', alphabet = 'ipa' } = {}) {
  const dict = normalizePronunciation(state);
  const allow = Array.isArray(groupIds) && groupIds.length ? new Set(groupIds.map(String)) : null;
  const entries = allow ? dict.entries.filter(e => e.group && allow.has(e.group)) : dict.entries;
  const lang = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(String(language)) ? String(language) : 'zh-CN';
  const alpha = String(alphabet || 'ipa').replace(/[^a-zA-Z0-9_-]/g, '') || 'ipa';
  const body = entries.map(e => `  <lexeme>\n    <grapheme>${xmlEscape(e.find)}</grapheme>\n    <alias>${xmlEscape(e.replace)}</alias>\n  </lexeme>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<lexicon version="1.0" xmlns="http://www.w3.org/2005/01/pronunciation-lexicon" alphabet="${xmlEscape(alpha)}" xml:lang="${xmlEscape(lang)}">\n${body ? body + '\n' : ''}</lexicon>\n`;
}

/** 解析批量粘贴文本：支持 `原词=读法`、`原词/读法`、`原词 => 读法`、`原词\t读法`。 */
export function parsePronunciationText(text, { defaultGroup = '' } = {}) {
  const lines = String(text ?? '').split(/\r?\n/);
  const entries = [], skipped = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;
    let find = '', replace = '';
    const arrow = raw.indexOf('=>');
    const eq = raw.indexOf('=');
    const tab = raw.indexOf('\t');
    const slash = raw.indexOf('/');
    if (arrow > 0) {
      find = raw.slice(0, arrow);
      replace = raw.slice(arrow + 2);
    } else if (tab > 0) {
      find = raw.slice(0, tab);
      replace = raw.slice(tab + 1);
    } else if (eq > 0 && (slash < 0 || eq < slash)) {
      find = raw.slice(0, eq);
      replace = raw.slice(eq + 1);
    } else if (slash > 0) {
      find = raw.slice(0, slash);
      replace = raw.slice(slash + 1);
    }
    const entry = cleanEntry({ find, replace, group: defaultGroup });
    if (entry) entries.push(entry);
    else skipped.push(`第 ${i + 1} 行：${raw.slice(0, 40)}`);
  }
  return { groups: [], entries, skipped, format: 'text' };
}

function rejectDangerousKeys(obj, depth = 0) {
  if (depth > 6 || !obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) throw Error('导入文件包含不安全的字段名');
    if (obj[key] && typeof obj[key] === 'object') rejectDangerousKeys(obj[key], depth + 1);
  }
}

/** 解析导入内容：支持小手机 JSON 词典包、Fish Audio JSON、键值对象或纯文本行。 */
export function parsePronunciationImport(source) {
  if (typeof source === 'string') {
    const bytes = new TextEncoder().encode(source).length;
    if (bytes > PRONUNCIATION_LIMITS.importBytes) throw Error('导入内容过大（超过 512 KB）');
    const trimmed = source.trim();
    if (!trimmed) throw Error('导入内容是空的');
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let data;
      try { data = JSON.parse(trimmed); } catch { throw Error('JSON 格式有误，请检查括号与逗号'); }
      return parsePronunciationImport(data);
    }
    return parsePronunciationText(trimmed);
  }
  if (!source || typeof source !== 'object') throw Error('无法识别的词典格式');
  rejectDangerousKeys(source);
  const rawText = JSON.stringify(source);
  if (new TextEncoder().encode(rawText).length > PRONUNCIATION_LIMITS.importBytes) throw Error('导入内容过大（超过 512 KB）');

  // 1) 数组形式（Fish Audio / 简单条目数组）
  if (Array.isArray(source)) {
    const entries = source.map(cleanEntry).filter(Boolean);
    if (!entries.length) throw Error('数组里没有找到有效的发音条目（需要 key/value 或 find/replace）');
    return { groups: [], entries, skipped: [], format: 'json-list' };
  }
  // 2) 小手机标准包（或包含 entries 数组）
  if (source.kind === PRONUNCIATION_PACK_KIND || Array.isArray(source.entries)) {
    const gMap = new Map();
    const groups = [];
    for (const g of Array.isArray(source.groups) ? source.groups : []) {
      if (!isPlainObject(g) || !g.id || FORBIDDEN_KEYS.has(String(g.id))) continue;
      const id = cleanOneLine(g.id, 80);
      if (!id || gMap.has(id)) continue;
      const clean = { id, name: cleanOneLine(g.name, PRONUNCIATION_LIMITS.groupName) || '导入分组', open: g.open !== false, ...cleanGroupMeta(g) };
      gMap.set(id, clean);
      groups.push(clean);
    }
    const entries = (Array.isArray(source.entries) ? source.entries : []).map(raw => {
      const e = cleanEntry(raw);
      if (!e) return null;
      if (e.group && !gMap.has(e.group)) delete e.group;
      return e;
    }).filter(Boolean);
    if (!entries.length) throw Error('词典包里没有找到有效的发音条目');
    return { groups, entries, skipped: [], format: source.kind === PRONUNCIATION_PACK_KIND ? 'pack' : 'json-pack', name: cleanOneLine(source.name, 80) };
  }
  // 3) Fish Audio pronunciation_dictionary / items
  const fishItems = Array.isArray(source.items)
    ? source.items
    : Array.isArray(source.pronunciation_dictionary)
      ? source.pronunciation_dictionary.flatMap(d => (Array.isArray(d?.items) ? d.items : []))
      : null;
  if (fishItems) {
    const entries = fishItems.map(cleanEntry).filter(Boolean);
    if (!entries.length) throw Error('Fish 词典里没有找到有效条目');
    return { groups: [], entries, skipped: [], format: 'fish' };
  }
  // 4) 纯键值映射 { "原词": "读法" }
  const entries = [];
  for (const [k, v] of Object.entries(source)) {
    if (FORBIDDEN_KEYS.has(k) || typeof v !== 'string') continue;
    const e = cleanEntry({ find: k, replace: v });
    if (e) entries.push(e);
  }
  if (!entries.length) throw Error('没有识别到可用的发音条目（支持 JSON 词典包、Fish JSON、或每行「原词=读法」）');
  return { groups: [], entries, skipped: [], format: 'json-map' };
}

/** 合并导入的分组与条目到现有词典。 */
export function mergePronunciationImport(state, parsed, { mode = 'merge', groupName = '' } = {}) {
  const cur = normalizePronunciation(state);
  const groups = cur.groups.map(g => ({ ...g, roles: [...(g.roles || [])], languages: [...(g.languages || [])] }));
  const entries = cur.entries.map(e => ({ ...e }));
  const srcGroups = Array.isArray(parsed?.groups) ? parsed.groups : [];
  const srcEntries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const gIdRemap = new Map();
  let groupsAdded = 0, added = 0, updated = 0, skipped = 0;

  let forceGroupId = '';
  const cleanTargetName = cleanOneLine(groupName, PRONUNCIATION_LIMITS.groupName);
  if (cleanTargetName) {
    const existing = groups.find(g => g.name === cleanTargetName);
    if (existing && mode === 'merge') forceGroupId = existing.id;
    else {
      forceGroupId = newId();
      groups.push({ id: forceGroupId, name: cleanTargetName, open: true, enabled: true, roles: [], languages: [] });
      groupsAdded++;
    }
  } else {
    for (const sg of srcGroups) {
      const sameName = mode === 'merge' ? groups.find(g => g.name === sg.name) : null;
      if (sameName) {
        gIdRemap.set(sg.id, sameName.id);
      } else {
        const nid = groups.some(g => g.id === sg.id) ? newId() : sg.id;
        gIdRemap.set(sg.id, nid);
        groups.push({
          id: nid,
          name: cleanOneLine(sg.name, PRONUNCIATION_LIMITS.groupName) || '导入分组',
          open: sg.open !== false,
          ...cleanGroupMeta(sg),
        });
        groupsAdded++;
      }
    }
  }

  const keyOf = e => `${e.group || ''}\u0001${e.caseSensitive ? '1' : '0'}\u0001${e.wholeWord ? '1' : '0'}\u0001${e.caseSensitive ? e.find : e.find.toLowerCase()}`;
  const index = new Map(entries.map((e, i) => [keyOf(e), i]));
  for (const raw of srcEntries) {
    const e = cleanEntry(raw);
    if (!e) { skipped++; continue; }
    e.id = newId();
    if (forceGroupId) e.group = forceGroupId;
    else if (e.group && gIdRemap.has(e.group)) e.group = gIdRemap.get(e.group);
    else delete e.group;
    const k = keyOf(e);
    if (mode === 'merge' && index.has(k)) {
      const at = index.get(k);
      if (entries[at].replace === e.replace && entries[at].enabled === e.enabled && (entries[at].note || '') === (e.note || '')) {
        skipped++;
      } else {
        entries[at] = { ...entries[at], replace: e.replace, enabled: e.enabled, ...(e.note ? { note: e.note } : {}) };
        updated++;
      }
    } else {
      if (entries.length >= PRONUNCIATION_LIMITS.entries) { skipped++; continue; }
      index.set(k, entries.length);
      entries.push(e);
      added++;
    }
  }
  return {
    state: normalizePronunciation({ groups, entries }),
    added,
    updated,
    skipped,
    groupsAdded,
  };
}

/** 从现有 Fish inline_dictionary / MiniMax pronunciation_dict.tone 提取可一键迁入的条目（不改动原配置）。 */
export function extractLegacyEngineDictionaries(connections) {
  const groups = [], entries = [], summary = [];
  const fishRows = connections?.fish?.params?.inline_dictionary;
  if (Array.isArray(fishRows) && fishRows.length) {
    const gid = 'legacy-fish';
    let count = 0;
    for (const r of fishRows) {
      const e = cleanEntry({ find: r?.key, replace: r?.value, caseSensitive: r?.case_sensitive === true, group: gid });
      if (e) { entries.push(e); count++; }
    }
    if (count) {
      groups.push({ id: gid, name: '从 Fish 迁入', open: true, enabled: true, roles: [], languages: [] });
      summary.push(`Fish 直接词典 ${count} 条`);
    }
  }
  const miniTone = connections?.mini?.params?.['pronunciation_dict.tone'];
  if (typeof miniTone === 'string' && miniTone.trim()) {
    const gid = 'legacy-mini';
    const parsed = parsePronunciationText(miniTone, { defaultGroup: gid });
    if (parsed.entries.length) {
      groups.push({ id: gid, name: '从 MiniMax 迁入', open: true, enabled: true, roles: [], languages: [] });
      entries.push(...parsed.entries);
      summary.push(`MiniMax 自定义读音 ${parsed.entries.length} 条`);
    }
  }
  return { groups, entries, summary };
}

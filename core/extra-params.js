// SillyTavern-compatible custom extra request parameters (YAML or JSON) for 文字模型 & 向量模型:
// - includeBody: YAML/JSON object merged into request JSON body
// - excludeBody: YAML array / JSON array / newline list of body keys removed before sending
// - includeHeaders: YAML/JSON object merged into request HTTP headers

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BODY_CHARS = 8000;
const MAX_EXCLUDE_CHARS = 4000;
const MAX_HEADER_CHARS = 4000;

export function normalizeExtraParams(value) {
  if (!value || typeof value !== 'object') return {};
  const includeBody = typeof value.includeBody === 'string' ? value.includeBody.slice(0, MAX_BODY_CHARS) : '';
  const excludeBody = typeof value.excludeBody === 'string' ? value.excludeBody.slice(0, MAX_EXCLUDE_CHARS) : '';
  const includeHeaders = typeof value.includeHeaders === 'string' ? value.includeHeaders.slice(0, MAX_HEADER_CHARS) : '';
  const out = {};
  if (includeBody.trim()) out.includeBody = includeBody;
  if (excludeBody.trim()) out.excludeBody = excludeBody;
  if (includeHeaders.trim()) out.includeHeaders = includeHeaders;
  return out;
}

export function countExtraParams(value) {
  const clean = normalizeExtraParams(value);
  return ['includeBody', 'excludeBody', 'includeHeaders'].filter(k => !!clean[k]).length;
}

function stripComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function splitTopLevel(text, delimiter = ',') {
  const parts = [];
  let start = 0, quote = '', depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === delimiter && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function findMappingColon(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ':' && (i === line.length - 1 || /\s/.test(line[i + 1]))) return i;
  }
  return -1;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if (s === 'null' || s === 'Null' || s === 'NULL' || s === '~') return null;
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    try { return JSON.parse(s); } catch {}
    const inner = s.slice(1, -1).trim();
    return inner ? splitTopLevel(inner).map(parseScalar) : [];
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    try { return JSON.parse(s); } catch {}
    const inner = s.slice(1, -1).trim();
    const obj = {};
    if (inner) {
      for (const pair of splitTopLevel(inner)) {
        const idx = findMappingColon(pair);
        if (idx < 0) throw Error('对象格式有误');
        const k = unquoteKey(pair.slice(0, idx));
        if (!k || FORBIDDEN_KEYS.has(k)) throw Error('包含不允许的参数名');
        obj[k] = parseScalar(pair.slice(idx + 1));
      }
    }
    return obj;
  }
  return s;
}

function unquoteKey(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return String(parseScalar(s)).trim();
  }
  return s;
}

function tokenizeYaml(text) {
  const lines = [];
  for (const rawLine of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const cleaned = stripComment(rawLine).replace(/\s+$/, '');
    if (!cleaned.trim()) continue;
    const indent = cleaned.match(/^[ ]*/)[0].length;
    if (/^\t/.test(cleaned)) throw Error('请使用空格缩进，不要使用 Tab');
    lines.push({indent, text: cleaned.slice(indent)});
  }
  return lines;
}

function parseYamlBlock(lines, state, minIndent) {
  if (state.i >= lines.length) return null;
  const first = lines[state.i];
  if (first.indent < minIndent) return null;
  if (/^-(?:\s+|$)/.test(first.text)) return parseYamlSequence(lines, state, first.indent);
  return parseYamlMapping(lines, state, first.indent);
}

function parseYamlSequence(lines, state, baseIndent) {
  const out = [];
  while (state.i < lines.length) {
    const line = lines[state.i];
    if (line.indent < baseIndent) break;
    if (line.indent > baseIndent || !/^-(?:\s+|$)/.test(line.text)) break;
    const rest = line.text.slice(1).trim();
    state.i++;
    if (!rest) {
      if (state.i < lines.length && lines[state.i].indent > baseIndent) {
        out.push(parseYamlBlock(lines, state, baseIndent + 1));
      } else {
        out.push(null);
      }
      continue;
    }
    const colon = findMappingColon(rest);
    if (colon >= 0 && !rest.startsWith('{') && !rest.startsWith('[')) {
      const k = unquoteKey(rest.slice(0, colon));
      if (!k || FORBIDDEN_KEYS.has(k)) throw Error('包含不允许的参数名');
      const vText = rest.slice(colon + 1).trim();
      const item = {};
      if (vText) item[k] = parseScalar(vText);
      else if (state.i < lines.length && lines[state.i].indent > baseIndent + 1) {
        item[k] = parseYamlBlock(lines, state, baseIndent + 2);
      } else item[k] = null;
      if (state.i < lines.length && lines[state.i].indent > baseIndent) {
        const subIndent = lines[state.i].indent;
        if (!/^-(?:\s+|$)/.test(lines[state.i].text)) {
          const extra = parseYamlMapping(lines, state, subIndent);
          Object.assign(item, extra);
        }
      }
      out.push(item);
    } else {
      out.push(parseScalar(rest));
    }
  }
  return out;
}

function parseYamlMapping(lines, state, baseIndent) {
  const out = {};
  while (state.i < lines.length) {
    const line = lines[state.i];
    if (line.indent < baseIndent) break;
    if (line.indent > baseIndent) throw Error(`缩进格式有误：${line.text}`);
    if (/^-(?:\s+|$)/.test(line.text)) break;
    const colon = findMappingColon(line.text);
    if (colon < 0) throw Error(`缺少冒号分隔：${line.text}`);
    const k = unquoteKey(line.text.slice(0, colon));
    if (!k || FORBIDDEN_KEYS.has(k)) throw Error(`参数名无效：${k || line.text}`);
    const vText = line.text.slice(colon + 1).trim();
    state.i++;
    if (vText) {
      out[k] = parseScalar(vText);
    } else if (state.i < lines.length && lines[state.i].indent > baseIndent) {
      out[k] = parseYamlBlock(lines, state, baseIndent + 1);
    } else if (state.i < lines.length && lines[state.i].indent === baseIndent && /^-(?:\s+|$)/.test(lines[state.i].text)) {
      // Common YAML style: list items aligned with parent key (`order:\n- a\n- b`)
      out[k] = parseYamlSequence(lines, state, baseIndent);
    } else {
      out[k] = null;
    }
  }
  return out;
}

function parseYamlObject(raw, label) {
  const text = String(raw || '').trim();
  if (!text) return {};
  if (text.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw Error(`附加参数（${label}）JSON 格式有误`); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error(`附加参数（${label}）必须是对象`);
    const safe = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (FORBIDDEN_KEYS.has(k)) throw Error(`附加参数（${label}）包含不允许的字段：${k}`);
      safe[k] = v;
    }
    return safe;
  }
  let lines;
  try { lines = tokenizeYaml(text); } catch (e) { throw Error(`附加参数（${label}）格式有误：${e.message}`); }
  if (!lines.length) return {};
  const state = {i: 0};
  let parsed;
  try { parsed = parseYamlBlock(lines, state, 0); } catch (e) { throw Error(`附加参数（${label}）格式有误：${e.message}`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || state.i < lines.length) {
    throw Error(`附加参数（${label}）需要是 YAML 或 JSON 对象（例如 top_k: 20）`);
  }
  return parsed;
}

function parseExcludeList(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw Error('附加参数（排除主体参数）JSON 数组格式有误'); }
    if (!Array.isArray(parsed)) throw Error('附加参数（排除主体参数）需要是数组');
    return [...new Set(parsed.map(x => String(x ?? '').trim()).filter(Boolean))];
  }
  let lines;
  try { lines = tokenizeYaml(text); } catch (e) { throw Error(`附加参数（排除主体参数）格式有误：${e.message}`); }
  if (!lines.length) return [];
  const items = [];
  for (const line of lines) {
    const body = /^-(?:\s+|$)/.test(line.text) ? line.text.slice(1).trim() : line.text.trim();
    if (!body) continue;
    for (const part of body.includes(',') && !/^['"]/.test(body) ? body.split(',') : [body]) {
      const val = String(parseScalar(part) ?? '').trim();
      if (val && !FORBIDDEN_KEYS.has(val)) items.push(val);
    }
  }
  return [...new Set(items)];
}

function parseHeaders(raw) {
  const obj = parseYamlObject(raw, '包括请求标头');
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const name = String(k || '').trim();
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
      throw Error(`附加参数（包括请求标头）标头名无效：${name}`);
    }
    if (v === undefined || v === null) continue;
    const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/[\r\n]/.test(val)) throw Error(`附加参数（包括请求标头）标头「${name}」的值不能包含换行`);
    out[name] = val;
  }
  return out;
}

export function parseExtraParams(value) {
  const clean = normalizeExtraParams(value);
  return {
    includeBody: parseYamlObject(clean.includeBody, '包括主体参数'),
    excludeBody: parseExcludeList(clean.excludeBody),
    includeHeaders: parseHeaders(clean.includeHeaders),
  };
}

/** Delete a top-level or dot-separated key path safely from a plain object. */
export function removeBodyKey(target, path) {
  if (!target || typeof target !== 'object') return;
  if (Object.prototype.hasOwnProperty.call(target, path)) {
    delete target[path];
    return;
  }
  if (!path.includes('.')) return;
  const parts = path.split('.').filter(Boolean);
  if (!parts.length || parts.some(p => FORBIDDEN_KEYS.has(p))) return;
  let cur = target;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur || typeof cur !== 'object') return;
    cur = cur[parts[i]];
  }
  if (cur && typeof cur === 'object') delete cur[parts.at(-1)];
}

export function applyExtraBody(body, extra) {
  const next = {...body};
  for (const [k, v] of Object.entries(extra?.includeBody || {})) {
    if (!FORBIDDEN_KEYS.has(k)) next[k] = v;
  }
  for (const k of extra?.excludeBody || []) removeBodyKey(next, k);
  return next;
}

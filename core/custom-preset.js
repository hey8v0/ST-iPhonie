// Declarative preset layer for 自己的接口 (custom TTS):
// - Separates Preset Definition (endpoint, protocol, catalogs, balance spec, static controls)
//   from User Overrides (voices, selected model, control values, keyOrigin) and KeyStore (API keys).
// - Enforces strict static schema validation, forbidden prototype path guards, proxy-transparent
//   key-to-origin binding, and whitelist-rebuilt credential-scrubbed export/import (no arbitrary JS).
import {proxyAddress, proxyUpstream} from './proxy-url.js';
import {credentialField, redactSecrets} from './secrets.js';

export const PRESET_KIND = 'st-iphonie-custom-tts-preset';
export const PRESET_SCHEMA_VERSION = 1;
const MAX_IMPORT_BYTES = 128 * 1024;
const MAX_CONTROLS = 24;
const MAX_PATH_DEPTH = 8;

/** Dangerous property keys forbidden in all dynamic object paths. */
const FORBIDDEN_SEGMENTS = new Set([
  '__proto__', 'constructor', 'prototype',
  'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf',
  'propertyIsEnumerable', 'toLocaleString',
  '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'
]);
const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const AUTH_HEADER_KEY = /^(authorization|xi-api-key|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-token|token|cookie|set-cookie)$/i;

/** Whitelisted preset definition fields (never includes voices, controlValues, keyOrigin, or keys). */
export const PRESET_DEF_KEYS = Object.freeze([
  'templateId', 'templateVersion', 'service',
  'url', 'method', 'body', 'bodyType', 'headers', 'before',
  'answer', 'path', 'pcmRate', 'langMap',
  'listUrl', 'listPath', 'voiceCatalog',
  'modelUrl', 'modelChoices', 'modelCatalog',
  'balanceUrl', 'balanceCatalog', 'presetControls', 'emotionRule'
]);

/** Validates a dot-delimited object path and returns its segments, rejecting prototype pollution keys. */
export function safePathSegments(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  const parts = text.split('.');
  if (parts.length > MAX_PATH_DEPTH) throw Error(`参数路径层级过深（最多 ${MAX_PATH_DEPTH} 层）：${text}`);
  for (const part of parts) {
    if (!SAFE_SEGMENT.test(part) || FORBIDDEN_SEGMENTS.has(part) || FORBIDDEN_SEGMENTS.has(part.toLowerCase())) {
      throw Error(`参数路径包含不安全或非法字段名「${part}」`);
    }
  }
  return parts;
}

/** Reads a dot-delimited path safely using only own properties (never walks prototype chain). */
export function safeGetPath(obj, rawPath) {
  const parts = safePathSegments(rawPath);
  if (!parts.length) return obj;
  let cur = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/** Writes a dot-delimited path safely into a plain object without ever touching prototype keys. */
export function safeSetPath(target, rawPath, value) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return;
  const parts = safePathSegments(rawPath);
  if (!parts.length) return;
  let cur = target;
  for (const part of parts.slice(0, -1)) {
    const existing = Object.prototype.hasOwnProperty.call(cur, part) ? cur[part] : undefined;
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cur[part] = {};
    }
    cur = cur[part];
  }
  cur[parts.at(-1)] = value;
}

/**
 * Resolves the true upstream HTTP(S) origin of a direct URL or a /proxy/ URL (raw or percent-encoded).
 * Ensures the tavern proxy can never be used to disguise a different host or bypass origin checks.
 */
export function customUpstreamOrigin(rawUrl) {
  const raw = String(rawUrl ?? '').trim();
  if (!raw) return '';
  const target = raw.startsWith('/proxy/') ? proxyUpstream(raw) : raw;
  if (!target || !/^https?:\/\//i.test(target)) return '';
  let u;
  try { u = new URL(target); } catch { return ''; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return '';
  return u.origin.toLowerCase();
}

/**
 * Checks whether a saved API key is authorized to be sent to targetUrl.
 * - Legacy sets without keyOrigin keep working unless a preset update explicitly captured their prior origin.
 * - Once keyOrigin is bound, any change in upstream origin (including via /proxy/) blocks sending the key.
 */
export function checkCustomKeyAuthorization(params, targetUrl, hasKey = true) {
  if (!hasKey) return {ok: true, bound: String(params?.keyOrigin || '').toLowerCase(), current: customUpstreamOrigin(targetUrl)};
  const bound = String(params?.keyOrigin || '').trim().toLowerCase();
  const current = customUpstreamOrigin(targetUrl);
  if (!current) {
    return {
      ok: false,
      code: 'KEY_ORIGIN_INVALID',
      reason: 'invalid_origin',
      bound,
      boundOrigin: bound,
      current: '',
      currentOrigin: '',
      message: '接口地址格式不安全或缺少合法协议与域名（例如包含 user@host、协议相对地址或非法协议），为防止 API Key 泄露已拒绝发送请求。请填写完整的 http:// 或 https:// 地址。'
    };
  }
  if (bound && bound !== current) {
    return {
      ok: false,
      code: 'KEY_ORIGIN_MISMATCH',
      reason: 'origin_mismatch',
      bound,
      boundOrigin: bound,
      current,
      currentOrigin: current,
      message: `接口域名已从「${bound}」变为「${current}」，为防止 API Key 泄露给其他服务器，已暂停携带密钥请求。请在引擎页确认授权新域名，或重新填写密钥。`
    };
  }
  return {ok: true, bound, boundOrigin: bound, current, currentOrigin: current};
}

/** Validates and normalizes a declarative presetControls list (JSON string or array). */
export function parsePresetControls(raw, {strict = false} = {}) {
  if (raw === '' || raw === null || raw === undefined) return [];
  let list = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try { list = JSON.parse(trimmed); }
    catch { if (strict) throw Error('高级参数控件定义不是有效的 JSON'); return []; }
  }
  if (!Array.isArray(list)) {
    if (strict) throw Error('高级参数控件定义需要是 JSON 数组');
    return [];
  }
  if (list.length > MAX_CONTROLS && strict) throw Error(`高级参数控件最多声明 ${MAX_CONTROLS} 项`);
  const seen = new Set(), out = [];
  for (const item of list.slice(0, MAX_CONTROLS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      if (strict) throw Error('高级参数控件条目格式无效');
      continue;
    }
    const id = String(item.id || '').trim();
    if (!SAFE_SEGMENT.test(id) || FORBIDDEN_SEGMENTS.has(id) || seen.has(id)) {
      if (strict) throw Error(`高级参数控件 ID 无效或重复：${id || '(空)'}`);
      continue;
    }
    const type = String(item.type || '').trim();
    if (!['number', 'select', 'boolean', 'text'].includes(type)) {
      if (strict) throw Error(`控件「${id}」的类型不支持：${type}`);
      continue;
    }
    const target = item.target === 'query' ? 'query' : 'body';
    const path = String(item.path || id).trim();
    try {
      const segs = safePathSegments(path);
      if (!segs.length || (target === 'query' && segs.length > 1)) throw Error('invalid');
    } catch (error) {
      if (strict) throw Error(`控件「${id}」的写入路径不安全或无效：${path}`);
      continue;
    }
    const label = String(item.label || id).trim().slice(0, 40);
    const help = String(item.help || '').trim().slice(0, 240);
    const omitDefault = item.omitDefault === true;
    const omitEmpty = item.omitEmpty === true;
    const spec = {id, label, type, target, path, help, omitDefault, omitEmpty};
    if (type === 'number') {
      const min = Number(item.min), max = Number(item.max);
      const step = item.step === undefined ? 0.05 : Number(item.step);
      const def = Number(item.default);
      if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min || !Number.isFinite(step) || step <= 0 || !Number.isFinite(def)) {
        if (strict) throw Error(`数值控件「${id}」的 min/max/step/default 无效`);
        continue;
      }
      spec.min = min;
      spec.max = max;
      spec.step = step;
      spec.default = Math.min(max, Math.max(min, def));
      if (typeof item.unit === 'string' && item.unit.trim()) spec.unit = item.unit.trim().slice(0, 12);
      if (Number.isInteger(item.decimals) && item.decimals >= 0 && item.decimals <= 4) spec.decimals = item.decimals;
    } else if (type === 'select') {
      const rawOpts = Array.isArray(item.options) ? item.options : [];
      const options = rawOpts.map(o => Array.isArray(o) ? [String(o[0] ?? ''), String(o[1] ?? o[0] ?? '')] : [String(o ?? ''), String(o ?? '')]).slice(0, 80);
      if (!options.length) {
        if (strict) throw Error(`下拉控件「${id}」缺少 options 选项`);
        continue;
      }
      const def = item.default === undefined ? options[0][0] : String(item.default);
      spec.options = options;
      spec.default = options.some(([v]) => v === def) ? def : options[0][0];
      if (item.valueType === 'boolean' || item.valueType === 'number') spec.valueType = item.valueType;
    } else if (type === 'boolean') {
      spec.default = item.default === true;
    } else {
      spec.default = String(item.default ?? '').slice(0, 400);
      if (typeof item.placeholder === 'string') spec.placeholder = item.placeholder.slice(0, 120);
    }
    seen.add(id);
    out.push(spec);
  }
  return out;
}

/** Parses user control overrides safely (stored as JSON string or plain object). */
export function parseControlValues(raw) {
  if (!raw) return {};
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try { obj = JSON.parse(trimmed); } catch { return {}; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!SAFE_SEGMENT.test(k) || FORBIDDEN_SEGMENTS.has(k)) continue;
    if (['string', 'number', 'boolean'].includes(typeof v)) out[k] = v;
  }
  return out;
}

/** Coerces one user value against a declarative control spec; returns {valid, value}. */
export function coerceControlValue(ctl, raw) {
  if (ctl.type === 'number') {
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(num)) return {valid: false, value: ctl.default};
    return {valid: true, value: Math.min(ctl.max, Math.max(ctl.min, num))};
  }
  if (ctl.type === 'select') {
    const s = String(raw ?? '');
    if (!ctl.options.some(([v]) => v === s)) return {valid: false, value: ctl.default};
    return {valid: true, value: s};
  }
  if (ctl.type === 'boolean') {
    return {valid: true, value: Boolean(raw)};
  }
  return {valid: true, value: String(raw ?? '').slice(0, 400)};
}

/** Formats a numeric control value cleanly for display next to its slider. */
export function formatControlValue(ctl, val) {
  if (ctl.type !== 'number') return String(val ?? '');
  const n = Number(val);
  if (!Number.isFinite(n)) return '';
  const stepStr = String(ctl.step);
  const autoDec = stepStr.includes('.') ? Math.min(3, stepStr.split('.')[1].length) : 0;
  const dec = Number.isInteger(ctl.decimals) ? ctl.decimals : autoDec;
  return n.toFixed(dec) + (ctl.unit || '');
}

/**
 * Applies declarative presetControls + user controlValues onto a built custom request (body & URL query).
 * Returns a fresh {url, body}; leaves request untouched when no controls are declared.
 */
export function applyPresetControls(params, url, body) {
  const controls = parsePresetControls(params?.presetControls);
  if (!controls.length) return {url, body};
  const overrides = parseControlValues(params?.controlValues);
  let nextUrl = url;
  const nextBody = body && typeof body === 'object' && !Array.isArray(body) ? structuredClone(body) : body;
  const queryUpdates = [];

  for (const ctl of controls) {
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, ctl.id);
    const val = hasOverride ? coerceControlValue(ctl, overrides[ctl.id]).value : ctl.default;
    const isDefault = ctl.type === 'number' ? Math.abs(Number(val) - Number(ctl.default)) < 1e-9 : val === ctl.default;
    if (ctl.omitDefault && isDefault) continue;
    if (ctl.omitEmpty && (val === '' || val === null || val === undefined)) continue;

    let wireVal = val;
    if (ctl.type === 'select' && ctl.valueType === 'boolean') {
      if (val === 'true') wireVal = true;
      else if (val === 'false') wireVal = false;
      else continue;
    } else if (ctl.type === 'select' && ctl.valueType === 'number') {
      const n = Number(val);
      if (!Number.isFinite(n)) continue;
      wireVal = n;
    }

    if (ctl.target === 'query') {
      queryUpdates.push([ctl.path, String(wireVal)]);
    } else if (nextBody && typeof nextBody === 'object' && !Array.isArray(nextBody)) {
      safeSetPath(nextBody, ctl.path, wireVal);
    }
  }

  if (queryUpdates.length) {
    const isManualProxy = nextUrl.startsWith('/proxy/');
    const encodedProxy = /^\/proxy\/https?%3a%2f%2f/i.test(nextUrl);
    const upstream = isManualProxy ? proxyUpstream(nextUrl) : nextUrl;
    if (upstream) {
      try {
        const parsed = new URL(upstream);
        for (const [k, v] of queryUpdates) parsed.searchParams.set(k, v);
        nextUrl = isManualProxy ? '/proxy/' + (encodedProxy ? encodeURIComponent(parsed.href) : parsed.href) : parsed.href;
      } catch { /* invalid URL rejected earlier */ }
    }
  }
  return {url: nextUrl, body: nextBody};
}

/** Validates and parses a declarative balanceCatalog JSON spec. */
export function parseBalanceCatalog(raw, {strict = false} = {}) {
  if (!String(raw || '').trim()) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); }
    catch { if (strict) throw Error('余额字段映射不是有效的 JSON 对象'); return null; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    if (strict) throw Error('余额字段映射需要是 JSON 对象');
    return null;
  }
  const kind = ['balance', 'quota', 'usage'].includes(obj.kind) ? obj.kind : '';
  if (!kind) {
    if (strict) throw Error('余额映射 kind 必须是 balance、quota 或 usage');
    return null;
  }
  const checkPath = field => {
    const p = String(obj[field] || '').trim();
    if (!p) return '';
    safePathSegments(p);
    return p;
  };
  const out = {
    kind,
    value: checkPath('value'),
    used: checkPath('used'),
    limit: checkPath('limit'),
    remaining: checkPath('remaining'),
    resetAt: checkPath('resetAt'),
    tier: checkPath('tier'),
    status: checkPath('status'),
    pending: checkPath('pending'),
    free: checkPath('free'),
    period: checkPath('period'),
    prefix: String(obj.prefix || '').slice(0, 8),
    unit: String(obj.unit || '').slice(0, 16),
    decimals: Number.isInteger(obj.decimals) && obj.decimals >= 0 && obj.decimals <= 4 ? obj.decimals : 2,
    resetUnit: obj.resetUnit === 'ms' ? 'ms' : obj.resetUnit === 'iso' ? 'iso' : 'unix'
  };
  if (kind === 'balance' && !out.value) { if (strict) throw Error('余额型映射缺少 value 字段路径'); return null; }
  if (kind === 'quota' && (!out.used && !out.remaining)) { if (strict) throw Error('额度型映射缺少 used 或 remaining 字段路径'); return null; }
  if (kind === 'usage' && !out.used) { if (strict) throw Error('已用量型映射缺少 used 字段路径'); return null; }
  return out;
}

/** Parses a balance API JSON payload according to a validated balanceCatalog spec. */
export function readCustomBalance(json, rawCatalog) {
  const spec = parseBalanceCatalog(rawCatalog, {strict: true});
  if (!spec) throw Error('未配置余额字段映射');
  const num = p => {
    if (!p) return null;
    const v = safeGetPath(json, p);
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const str = p => {
    if (!p) return '';
    const v = safeGetPath(json, p);
    return v === null || v === undefined ? '' : String(v).trim().slice(0, 80);
  };
  const bool = p => (p ? safeGetPath(json, p) === true : null);
  const parseReset = p => {
    if (!p) return null;
    const raw = safeGetPath(json, p);
    if (raw === null || raw === undefined || raw === '') return null;
    if (spec.resetUnit === 'iso') { const ts = Date.parse(String(raw)); return Number.isFinite(ts) ? ts : null; }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return spec.resetUnit === 'ms' ? n : n * 1000;
  };

  if (spec.kind === 'balance') {
    const value = num(spec.value);
    if (value === null) throw Error('服务返回的余额格式无法识别');
    return {
      engine: 'custom', kind: 'balance', value,
      prefix: spec.prefix, unit: spec.unit, decimals: spec.decimals,
      pending: bool(spec.pending), free: bool(spec.free),
      tier: str(spec.tier), status: str(spec.status)
    };
  }
  if (spec.kind === 'quota') {
    const used = num(spec.used), limit = num(spec.limit), remaining = num(spec.remaining);
    if (used === null && remaining === null) throw Error('服务返回的额度格式无法识别');
    const safeUsed = used ?? (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : 0);
    const safeLimit = limit ?? (remaining !== null ? safeUsed + remaining : 0);
    const left = remaining ?? Math.max(0, safeLimit - safeUsed);
    return {
      engine: 'custom', kind: 'quota', used: safeUsed, limit: safeLimit, left,
      prefix: spec.prefix, unit: spec.unit, decimals: spec.decimals,
      resetAt: parseReset(spec.resetAt), tier: str(spec.tier), status: str(spec.status)
    };
  }
  const used = num(spec.used);
  if (used === null) throw Error('服务返回的用量格式无法识别');
  return {
    engine: 'custom', kind: 'usage', used,
    prefix: spec.prefix, unit: spec.unit, decimals: spec.decimals,
    period: str(spec.period), tier: str(spec.tier), status: str(spec.status)
  };
}

/**
 * Merges a new preset definition onto existing params while strictly preserving the User Override Layer
 * (voices, voiceGroups, cloudModel on same-preset update, valid controlValues, and prior keyOrigin).
 */
export function applyPresetDefinition(existingParams = {}, nextPreset = {}, {
  hasSavedKey = false,
  preserveUserOverrides = true,
  fallbackVoices = []
} = {}) {
  const prevOrigin = String(existingParams.keyOrigin || '').trim().toLowerCase() || customUpstreamOrigin(existingParams.url);
  const nextOrigin = customUpstreamOrigin(nextPreset.url);
  const sameTemplate = !!existingParams.templateId && !!nextPreset.templateId && existingParams.templateId === nextPreset.templateId;
  const merged = {...existingParams};

  // Replace ONLY Preset Definition keys.
  for (const key of PRESET_DEF_KEYS) {
    if (Object.prototype.hasOwnProperty.call(nextPreset, key)) {
      merged[key] = structuredClone(nextPreset[key]);
    }
  }

  // Preserve User Override Layer.
  const prevVoices = Array.isArray(existingParams.voices) ? existingParams.voices : [];
  merged.voices = prevVoices.length ? structuredClone(prevVoices) : structuredClone(fallbackVoices);
  if (Array.isArray(existingParams.voiceGroups)) merged.voiceGroups = structuredClone(existingParams.voiceGroups);

  if (preserveUserOverrides && sameTemplate && String(existingParams.cloudModel || '').trim()) {
    merged.cloudModel = existingParams.cloudModel;
  } else if (Object.prototype.hasOwnProperty.call(nextPreset, 'cloudModel')) {
    merged.cloudModel = String(nextPreset.cloudModel ?? '');
  }
  if (preserveUserOverrides && sameTemplate && String(existingParams.emotionRule || '').trim()) {
    merged.emotionRule = existingParams.emotionRule;
  } else if (Object.prototype.hasOwnProperty.call(nextPreset, 'emotionRule')) {
    merged.emotionRule = String(nextPreset.emotionRule ?? '');
  }

  // Filter & retain user control overrides that remain valid under the updated preset controls.
  const nextControls = parsePresetControls(merged.presetControls);
  const prevOverrides = preserveUserOverrides ? parseControlValues(existingParams.controlValues) : {};
  const keptOverrides = {};
  for (const ctl of nextControls) {
    if (!Object.prototype.hasOwnProperty.call(prevOverrides, ctl.id)) continue;
    const coerced = coerceControlValue(ctl, prevOverrides[ctl.id]);
    if (coerced.valid) keptOverrides[ctl.id] = coerced.value;
  }
  merged.controlValues = Object.keys(keptOverrides).length ? JSON.stringify(keptOverrides) : '';

  // Domain-bound key security: if a saved key already exists and the upstream origin changed, became invalid,
  // or was previously unbound while importing an external preset URL, never silently trust the new origin.
  let originChanged = false;
  if (hasSavedKey && prevOrigin && (!nextOrigin || prevOrigin !== nextOrigin)) {
    merged.keyOrigin = prevOrigin;
    originChanged = true;
  } else if (hasSavedKey && !prevOrigin && nextOrigin) {
    merged.keyOrigin = '';
    originChanged = true;
  } else {
    merged.keyOrigin = String(existingParams.keyOrigin || '');
  }

  return {params: merged, originChanged, prevOrigin, nextOrigin, sameTemplate};
}

// ---------- Whitelist-rebuilt Export & Strict Import ----------
const looksSecretToken = text => {
  const v = String(text || '').trim();
  if (!v || /\{\{\s*(?:key|id|model|voice|text|lang|emotion)\??\s*\}\}/i.test(v)) return false;
  if (/^(?:brz_|sk-|sk_|xi_|hf_|pk_|rk_|ak_|Bearer\s+)/i.test(v)) return true;
  return v.length >= 24 && /[A-Za-z]/.test(v) && /\d/.test(v) && !/\s/.test(v);
};

function scrubUrlForExport(rawUrl, knownSecrets, warnings) {
  const raw = String(rawUrl ?? '').trim();
  if (!raw) return '';
  const isProxy = raw.startsWith('/proxy/');
  const target = isProxy ? proxyUpstream(raw) : raw;
  if (!target) { warnings.push('已忽略格式异常的地址'); return ''; }
  let u;
  try { u = new URL(target); } catch { warnings.push('已忽略无法解析的地址'); return ''; }
  if (u.username || u.password) { u.username = ''; u.password = ''; warnings.push('已移除地址中的账号密码'); }
  for (const [k, v] of [...u.searchParams.entries()]) {
    if (credentialField(k) || looksSecretToken(v) || knownSecrets.some(s => s && v.includes(s))) {
      u.searchParams.set(k, '{{key}}');
      warnings.push(`已脱敏地址查询参数 ${k}`);
    }
  }
  let out = u.href.replace(/%(?:7[bB])%(?:7[bB])([A-Za-z][A-Za-z0-9_]*\??)%(?:7[dD])%(?:7[dD])/g, '{{$1}}');
  // Preserve legitimate {{slot}} template placeholders (e.g. ?api_key={{key}}) while redacting any raw secrets.
  const keptSlots = [];
  out = out.replace(/\{\{[A-Za-z][A-Za-z0-9_]*\??\}\}/g, m => { keptSlots.push(m); return `__ST_SLOT_${keptSlots.length - 1}__`; });
  for (const s of knownSecrets) if (s) out = out.split(s).join('{{key}}');
  out = out.replace(/__ST_SLOT_(\d+)__/g, (_, i) => keptSlots[Number(i)]);
  return isProxy ? '/proxy/' + out : out;
}

function scrubHeadersForExport(rawHeaders, knownSecrets, warnings) {
  const out = [];
  for (const line of String(rawHeaders || '').split('\n')) {
    const m = line.match(/^\s*([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const name = m[1].trim(), val = m[2].trim();
    if (/^(cookie|set-cookie)$/i.test(name)) { warnings.push(`已移除敏感请求头 ${name}`); continue; }
    if (AUTH_HEADER_KEY.test(name) || /key|token|secret|auth/i.test(name)) {
      if (/\{\{\s*key\s*\}\}/i.test(val)) { out.push(`${name}: ${val}`); continue; }
      if (/^authorization$/i.test(name) && /^Bearer\s+/i.test(val)) {
        warnings.push('已移除请求头中的 Authorization Bearer 密钥');
        continue;
      }
      warnings.push(`已将请求头 ${name} 中的凭据替换为 {{key}}`);
      out.push(`${name}: {{key}}`);
      continue;
    }
    if (looksSecretToken(val) || knownSecrets.some(s => s && val.includes(s))) {
      warnings.push(`已将请求头 ${name} 中的疑似密钥替换为 {{key}}`);
      out.push(`${name}: {{key}}`);
      continue;
    }
    out.push(`${name}: ${redactSecrets(val, knownSecrets)}`);
  }
  return out.join('\n');
}

function scrubBodyForExport(rawBody, knownSecrets, warnings, {rejectDangerousKeys = false} = {}) {
  const raw = String(rawBody || '').trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    const walk = node => {
      if (Array.isArray(node)) return node.map(walk);
      if (node && typeof node === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(node)) {
          if (FORBIDDEN_SEGMENTS.has(k) || FORBIDDEN_SEGMENTS.has(k.toLowerCase())) {
            if (rejectDangerousKeys) throw Error(`请求体包含禁止的不安全字段名「${k}」`);
            warnings.push(`已移除不安全字段 ${k}`);
            continue;
          }
          if (typeof v === 'string' && (credentialField(k) || looksSecretToken(v) || knownSecrets.some(s => s && v.includes(s)))) {
            if (!/\{\{\s*key\s*\}\}/i.test(v)) {
              warnings.push(`已脱敏请求体字段 ${k}`);
              out[k] = /^Bearer\s+/i.test(v) ? 'Bearer {{key}}' : '{{key}}';
              continue;
            }
          }
          out[k] = walk(v);
        }
        return out;
      }
      return node;
    };
    return JSON.stringify(walk(parsed), null, 2);
  } catch (err) {
    if (rejectDangerousKeys && /不安全字段名/.test(err?.message || '')) throw err;
    return redactSecrets(raw, knownSecrets);
  }
}

/**
 * Rebuilds a clean, shareable declarative preset JSON strictly by whitelist + credential scan.
 * Never exports API keys, user voices, user control overrides, or bound keyOrigin.
 */
export function exportCustomPreset(params = {}, {name = '', note = '', knownSecrets = []} = {}) {
  const secrets = (knownSecrets || []).filter(s => typeof s === 'string' && s.length >= 4);
  const warnings = [];
  const before = String(params.before || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => scrubUrlForExport(l, secrets, warnings)).filter(Boolean).join('\n');
  const controls = parsePresetControls(params.presetControls);
  const preset = {
    id: String(params.templateId || '').trim().slice(0, 64) || String(params.service || name || 'custom-preset').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'custom-preset',
    version: String(params.templateVersion || '1.0.0').trim().slice(0, 24),
    name: String(name || params.service || '自定义语音预设').trim().slice(0, 40),
    ...(note ? {note: String(note).trim().slice(0, 400)} : {}),
    url: scrubUrlForExport(params.url, secrets, warnings),
    method: params.method === 'GET' ? 'GET' : 'POST',
    body: scrubBodyForExport(params.body, secrets, warnings),
    bodyType: ['json', 'form', 'multipart'].includes(params.bodyType) ? params.bodyType : 'json',
    headers: scrubHeadersForExport(params.headers, secrets, warnings),
    before,
    answer: ['audio', 'url', 'base64', 'gradio'].includes(params.answer) ? params.answer : 'audio',
    path: String(params.path || '').trim().slice(0, 120),
    pcmRate: Number(params.pcmRate) >= 8000 && Number(params.pcmRate) <= 96000 ? Number(params.pcmRate) : 24000,
    langMap: String(params.langMap || '').trim().slice(0, 1000),
    listUrl: scrubUrlForExport(params.listUrl, secrets, warnings),
    listPath: String(params.listPath || '').trim().slice(0, 120),
    voiceCatalog: String(params.voiceCatalog || '').trim(),
    modelUrl: scrubUrlForExport(params.modelUrl, secrets, warnings),
    modelChoices: String(params.modelChoices || '').trim().slice(0, 2000),
    modelCatalog: String(params.modelCatalog || '').trim(),
    balanceUrl: scrubUrlForExport(params.balanceUrl, secrets, warnings),
    balanceCatalog: String(params.balanceCatalog || '').trim(),
    presetControls: controls.length ? JSON.stringify(controls, null, 2) : '',
    emotionRule: redactSecrets(String(params.emotionRule || '').trim().slice(0, 1500), secrets)
  };
  return {
    envelope: {kind: PRESET_KIND, schemaVersion: PRESET_SCHEMA_VERSION, preset},
    json: JSON.stringify({kind: PRESET_KIND, schemaVersion: PRESET_SCHEMA_VERSION, preset}, null, 2),
    warnings: [...new Set(warnings)]
  };
}

function validateSafeCatalogJson(raw, label) {
  const text = String(raw || '').trim();
  if (!text) return '';
  let obj;
  try { obj = JSON.parse(text); } catch { throw Error(`${label} 不是有效的 JSON 对象`); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error(`${label} 需要是 JSON 对象`);
  for (const field of ['path', 'id', 'name', 'language', 'next']) {
    if (obj[field] !== undefined && obj[field] !== '') safePathSegments(obj[field]);
  }
  if (Array.isArray(obj.info)) for (const p of obj.info) safePathSegments(p);
  if (obj.filter && typeof obj.filter === 'object') {
    for (const k of Object.keys(obj.filter)) safePathSegments(k);
  }
  return JSON.stringify(obj, null, 2);
}

function validateImportUrl(raw, label, required = false, warnings = []) {
  const text = String(raw ?? '').trim();
  if (!text) { if (required) throw Error(`预设缺少必填的${label}`); return ''; }
  if (text.startsWith('/proxy/')) proxyAddress(text);
  const origin = customUpstreamOrigin(text);
  if (!origin) throw Error(`预设的${label}必须是合法的 http:// 或 https:// 地址（不允许含账号密码或脚本协议）`);
  return scrubUrlForExport(text, [], warnings);
}

/**
 * Validates and imports a declarative community preset JSON strictly by whitelist.
 * Never executes JS, rejects dangerous paths (__proto__/constructor/prototype), strips embedded secrets,
 * and performs ZERO network requests.
 */
export function parseCustomPresetImport(source) {
  const rawText = typeof source === 'string' ? source : JSON.stringify(source ?? '');
  if (rawText.length > MAX_IMPORT_BYTES) throw Error('预设文件过大（超过 128 KB），已拒绝导入');
  let doc;
  try { doc = typeof source === 'string' ? JSON.parse(source) : source; }
  catch { throw Error('预设不是有效的 JSON 格式，请检查粘贴内容'); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw Error('预设内容必须是 JSON 对象');
  if (doc.kind && doc.kind !== PRESET_KIND) throw Error(`无法识别的预设类型：${String(doc.kind).slice(0, 40)}`);
  if (doc.schemaVersion !== undefined && Number(doc.schemaVersion) > PRESET_SCHEMA_VERSION) {
    throw Error(`该预设需要更新版本的小手机（schemaVersion ${doc.schemaVersion}）`);
  }
  const p = doc.preset && typeof doc.preset === 'object' && !Array.isArray(doc.preset) ? doc.preset : doc;
  const warnings = [];
  const url = validateImportUrl(p.url, '接口地址', true, warnings);
  const listUrl = validateImportUrl(p.listUrl, '音色列表地址', false, warnings);
  const modelUrl = validateImportUrl(p.modelUrl, '模型列表地址', false, warnings);
  const balanceUrl = validateImportUrl(p.balanceUrl, '余额查询地址', false, warnings);
  const before = String(p.before || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => validateImportUrl(l, '换模型地址', false, warnings)).join('\n');

  if (p.path) safePathSegments(p.path);
  if (p.listPath) safePathSegments(p.listPath);
  const voiceCatalog = validateSafeCatalogJson(p.voiceCatalog, '音色目录映射');
  const modelCatalog = validateSafeCatalogJson(p.modelCatalog, '模型目录映射');
  const balanceCatalogObj = parseBalanceCatalog(p.balanceCatalog, {strict: true});
  const balanceCatalog = balanceCatalogObj ? JSON.stringify(balanceCatalogObj, null, 2) : '';
  const controls = parsePresetControls(p.presetControls, {strict: true});
  const headers = scrubHeadersForExport(p.headers, [], warnings);
  const body = scrubBodyForExport(p.body, [], warnings, {rejectDangerousKeys: true});

  // Verify no cross-origin credential bait in catalog/balance/before URLs relative to main url.
  const mainOrigin = customUpstreamOrigin(url);
  for (const [label, extra] of [['音色列表', listUrl], ['模型列表', modelUrl], ['余额查询', balanceUrl], ...before.split('\n').filter(Boolean).map(u => ['前置请求', u])]) {
    const o = customUpstreamOrigin(extra);
    if (o && mainOrigin && o !== mainOrigin) warnings.push(`${label}地址（${o}）与主接口域名（${mainOrigin}）不同，运行时不会向该域名发送密钥`);
  }

  const rawEmotionRule = String(p.emotionRule ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '').trim().slice(0, 1500);
  if (/<\s*script\b|javascript\s*:/i.test(rawEmotionRule)) throw Error('预设的 AI 情绪提示词包含不允许的脚本内容');
  const emotionRule = redactSecrets(rawEmotionRule, []);
  const templateId = String(p.id || p.templateId || '').trim().slice(0, 64);
  const templateVersion = String(p.version || p.templateVersion || '1.0.0').trim().slice(0, 24);
  const name = String(p.name || p.service || templateId || '导入的语音预设').trim().slice(0, 40);
  const params = {
    templateId,
    templateVersion,
    service: name,
    url,
    method: p.method === 'GET' ? 'GET' : 'POST',
    body,
    bodyType: ['json', 'form', 'multipart'].includes(p.bodyType) ? p.bodyType : 'json',
    headers,
    before,
    answer: ['audio', 'url', 'base64', 'gradio'].includes(p.answer) ? p.answer : 'audio',
    path: String(p.path || '').trim().slice(0, 120),
    pcmRate: Number(p.pcmRate) >= 8000 && Number(p.pcmRate) <= 96000 ? Number(p.pcmRate) : 24000,
    langMap: String(p.langMap || '').trim().slice(0, 1000),
    listUrl,
    listPath: String(p.listPath || '').trim().slice(0, 120),
    voiceCatalog,
    modelUrl,
    modelChoices: String(p.modelChoices || '').trim().slice(0, 2000),
    modelCatalog,
    balanceUrl,
    balanceCatalog,
    presetControls: controls.length ? JSON.stringify(controls, null, 2) : '',
    emotionRule
  };
  return {
    name,
    note: String(p.note || '').trim().slice(0, 400),
    origin: mainOrigin,
    templateId,
    templateVersion,
    params,
    controlsCount: controls.length,
    hasBalance: !!(balanceUrl && balanceCatalog),
    warnings: [...new Set(warnings)]
  };
}

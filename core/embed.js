import { redactSecrets } from './secrets.js';
import { apiBase } from './llm.js';
import { runApiRequest } from './story/shared/request-policy.js';
import { cleanEmbeddingText, embeddingCapabilities, estimateEmbeddingTokens, normalizeEmbedLimits, readEmbeddingCapabilities, splitEmbeddingText } from './embed-capabilities.js';
import { normalizeExtraParams, parseExtraParams, applyExtraBody } from './extra-params.js';

export { normalizeEmbedLimits, readEmbeddingCapabilities } from './embed-capabilities.js';
export const EMBED_LIMITS = Object.freeze({ batch: 8, timeout: 60000, text: 2000 });
const learned = new Map(), catalog = new Map();

export function rememberEmbeddingModels(url, models) {
  for (const model of (Array.isArray(models) ? models : []).slice(0, 500)) {
    const caps = readEmbeddingCapabilities(model);
    if (!model?.id || !Object.keys(caps).length) continue;
    if (catalog.size >= 500) catalog.delete(catalog.keys().next().value);
    catalog.set(JSON.stringify([url, model.id]), caps);
  }
}
const advertisedFor = embed => embed.advertised || catalog.get(JSON.stringify([embed.url, embed.model]));

export const EMBED_PRESET_ID = /^[\w-]{1,64}$/;
export function defaultEmbedPreset(id = 'default', name = '默认向量接口') {
  return { id, name, url: '', model: '' };
}
export function defaultEmbed() {
  return { enabled: false, active: 'default', presets: [defaultEmbedPreset()], url: '', model: '' };
}
function normalizeEmbedPreset(value, index) {
  const limits = normalizeEmbedLimits(value?.limits);
  const extraParams = normalizeExtraParams(value?.extraParams);
  return {
    id: EMBED_PRESET_ID.test(String(value?.id || '')) ? String(value.id) : crypto.randomUUID(),
    name: String(value?.name || '').trim().slice(0, 40) || ('向量接口 ' + (index + 1)),
    url: String(value?.url || '').trim().slice(0, 500),
    model: String(value?.model || '').trim().slice(0, 200),
    ...(Object.keys(limits).length ? { limits } : {}),
    ...(Object.keys(extraParams).length ? { extraParams } : {}),
  };
}
export function normalizeEmbed(value) {
  const v = value && typeof value === 'object' ? value : {};
  const list = Array.isArray(v.presets) && v.presets.length
    ? v.presets
    : [{ id: 'default', name: String(v.name || '').trim() || '默认向量接口', url: v.url, model: v.model, limits: v.limits, extraParams: v.extraParams }];
  const presets = [];
  for (const [i, p] of list.slice(0, 30).entries()) {
    const preset = normalizeEmbedPreset(p, i);
    if (presets.some(x => x.id === preset.id)) preset.id = crypto.randomUUID();
    presets.push(preset);
  }
  const activeId = presets.some(p => p.id === v.active) ? v.active : presets[0].id;
  const active = presets.find(p => p.id === activeId);
  return {
    enabled: v.enabled === true,
    active: activeId,
    presets,
    url: active.url,
    model: active.model,
    ...(active.limits ? { limits: active.limits } : {}),
    ...(active.extraParams ? { extraParams: active.extraParams } : {}),
  };
}
export function activeEmbed(value) {
  const embed = normalizeEmbed(value);
  const preset = embed.presets.find(p => p.id === embed.active) || embed.presets[0];
  const url = typeof value?.url === 'string' && value.url.trim() !== preset.url && value.url.trim() ? value.url.trim().slice(0, 500) : preset.url;
  const model = typeof value?.model === 'string' && value.model.trim() !== preset.model && value.model.trim() ? value.model.trim().slice(0, 200) : preset.model;
  return { enabled: embed.enabled, ...preset, url, model };
}
export const embedReady = e => { const cur = e?.presets ? activeEmbed(e) : e; return !!(cur?.enabled && cur.url && cur.model); };

export function embeddingEndpoint(value, protocol) {
  const base = apiBase(value);
  const proxy = base.startsWith('/proxy/');
  const url = new URL(proxy ? base.slice(7) : base);
  if (url.username || url.password) throw Error('向量模型：请将密钥填在密钥栏');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:embeddings?|models|api\/embed)$/i, '');
  url.pathname = protocol === 'ollama' ? path.replace(/\/v1$/, '') + '/api/embed' : path + '/embeddings';
  url.hash = '';
  return { url: (proxy ? '/proxy/' : '') + url.href, host: url.hostname, origin: url.origin };
}

export function embedSpaceKey(embed) {
  const extra = normalizeExtraParams(embed?.extraParams);
  const bodyExtra = (extra.includeBody || extra.excludeBody) ? { includeBody: extra.includeBody || '', excludeBody: extra.excludeBody || '' } : null;
  const key = ['embed-v2', embed.url, embed.model, normalizeEmbedLimits(embed.limits), normalizeEmbedLimits(advertisedFor(embed))];
  if (bodyExtra) key.push(bodyExtra);
  return JSON.stringify(key);
}

// Never log provider fields that can echo input. Preserve recognized standalone error messages and
// structured identifiers, otherwise retain the classification and trace ID without the response body.
function errorDetails(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch {}
  const candidate = parsed?.error?.message ?? parsed?.message ?? parsed?.detail ?? raw;
  const detail = typeof candidate === 'string' ? candidate.trim() : '';
  const code = parsed?.error?.code ?? parsed?.code;
  const config = /missing model|cors proxy is disabled|invalid.api.key|invalid.token|unauthorized|forbidden|model.{0,24}(?:not found|not exist|unsupported|invalid)|(?:unsupported|unknown|invalid).{0,16}(?:dimensions|encoding_format)|(?:dimensions|encoding_format).{0,18}(?:not supported|invalid|must be)/i.test(detail);
  const tooLong = /(?:context length|too long|maximum.{0,16}tokens|token limit|tokens?.{0,12}exceed)/i.test(detail);
  const batch = /batch|input.{0,20}(?:array|string|list)/i.test(detail);
  const safeMessage = /^(?:CORS proxy is disabled|The parameter is invalid\. Please check again\.|Invalid token|Forbidden|Model service overloaded\. Please try again later\.)$/i.test(detail)
    ? detail : /^missing model\b/i.test(detail) ? 'missing model' : '';
  return { code: typeof code === 'number' || /^[a-z_]{1,48}$/i.test(code) ? code : undefined, safeMessage, config, tooLong, batch };
}

function parseVectors(data, count, expected, protocol) {
  const rows = protocol === 'ollama' ? data?.embeddings?.map(embedding => ({ embedding })) : data?.data;
  if (!Array.isArray(rows) || rows.length !== count)
    throw Object.assign(Error('向量模型：接口没有返回向量，或返回数量与输入不一致'), { kind: 'count', actualCount: rows?.length });
  const ordered = Array(count);
  const indexed = rows.some(row => row?.index !== undefined);
  let dimension = expected;
  for (const [position, row] of rows.entries()) {
    const idx = indexed ? row?.index : position;
    if (!Number.isInteger(idx) || idx < 0 || idx >= count || ordered[idx])
      throw Error('向量模型：响应 index 缺失、重复或超出范围');
    const v = row?.embedding;
    if (!Array.isArray(v) || !v.length || v.length > 16384 || !v.every(Number.isFinite) || !v.some(x => x !== 0))
      throw Error('向量模型：接口未返回有效的数值向量');
    if (dimension && dimension !== v.length)
      throw Object.assign(Error('向量模型：返回维度不一致，请检查模型或设置并重建索引'), { expectedDimension: dimension, actualDimension: v.length, kind: 'dimension' });
    dimension = v.length;
    ordered[idx] = v;
  }
  return ordered;
}

/** Returns one vector per source, in order. Long sources average their chunk vectors without losing the source. */
export async function embedTexts({
  embed, key, texts, fetch: send = globalThis.fetch, signal, onDispatch, onDiagnostic, onItem,
  onRejected, maxRequests = 256, probe = false, collect = true,
}) {
  if (!embed?.model) throw Error('请先在「引擎 → 向量模型」里填写模型名');
  const extra = parseExtraParams(embed.extraParams);
  const { url, host, origin } = embeddingEndpoint(embed.url, embed.limits?.protocol);
  const caps = embeddingCapabilities(host, embed.model, advertisedFor(embed), embed.limits);
  const cacheKey = embedSpaceKey(embed);
  const saved = (probe ? null : learned.get(cacheKey)) || {};
  let batchSize = Math.min(caps.maxBatch, saved.batch || Infinity);
  let tokenLimit = Math.max(4, Math.min(caps.maxTokens, caps.totalTokens, saved.tokens || Infinity));
  let format = caps.inputFormat || saved.format;
  let expected = caps.dimensions;
  let requests = 0, retries = 0;
  const out = collect ? new Array(texts.length).fill(null) : [];

  async function request(parts, shape, recovery) {
    if (signal?.aborted) throw Error('向量请求已取消');
    if (requests >= maxRequests) throw Error('向量模型：本次已达请求上限，已完成的片段可在下次重试时复用');
    requests++;
    const input = shape === 'string' ? parts[0].text : parts.map(part => part.text);
    const body = applyExtraBody({ model: embed.model, input, ...(caps.protocol === 'ollama' ? { truncate: false } : {}) }, extra);
    let status, traceId, server, started = Date.now();
    try {
      return await runApiRequest({ url, signal, retries: 0, timeoutMs: EMBED_LIMITS.timeout, onDispatch: () => onDispatch?.(parts.map(part => part.text)),
        init: { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}), ...extra.includeHeaders },
          body: JSON.stringify(body) },
        consume: async response => {
          status = response.status;
          let data;
          try { data = typeof response.text === 'function' ? JSON.parse(await response.text()) : await response.json(); }
          catch { throw Error('向量模型：接口未返回 JSON'); }
          return parseVectors(data, parts.length, expected, caps.protocol);
        },
        // Capture the original response before the shared request policy reduces it to a message.
        fetchImpl: async (address, init) => {
          const response = await send(address, init);
          status = response.status;
          const trace = response.headers?.get('x-siliconcloud-trace-id');
          if (/^[a-z0-9_-]{1,128}$/i.test(trace || '')) traceId = trace;
          if (response.ok) return response;
          server = errorDetails(await response.text());
          if (/cors proxy is disabled/i.test(server.safeMessage)) throw Error('酒馆的跨域代理未开启，请开启后重启酒馆');
          const reason = { 401: '密钥无效或已过期', 403: '没有访问权限', 404: '地址或模型不存在', 413: '输入过长', 429: '请求过于频繁或额度不足' }[status] || (status >= 500 ? '服务暂时出错' : '服务端拒绝请求');
          throw Object.assign(Error('向量模型：' + reason + '（' + status + '）' + (server.safeMessage ? ' ' + server.safeMessage : '')), { status, ...server });
        },
      });
    } catch (error) {
      if (!signal?.aborted) onDiagnostic?.({
        provider: host, endpoint: origin + (caps.protocol === 'ollama' ? '/api/embed' : '/…/embeddings'), model: embed.model,
        status, traceId: traceId && redactSecrets(traceId, [key]),
        code: typeof server?.code === 'string' ? redactSecrets(server.code, [key]) : server?.code, message: server?.safeMessage || (status >= 400 ? '服务端详情已隐藏' : (error.status || error.kind || /^向量模型：/.test(error.message) ? error.message : '网络、超时或响应读取失败')),
        batchSize: parts.length, lengths: parts.map(p => p.text.length), estimatedTokens: parts.map(p => p.tokens),
        inputType: shape, retries, recovery, expectedDimension: error.expectedDimension ?? (expected || undefined),
        actualDimension: error.actualDimension, actualCount: error.actualCount, elapsedMs: Date.now() - started,
      });
      if (/接口等待超时/.test(error.message)) throw Error('向量模型：等太久了，接口没有回应');
      if (!status && !signal?.aborted && !/^向量模型：/.test(error.message)) throw Error('向量模型：连不上接口，请检查地址和跨域设置');
      throw error;
    }
  }

  function remember(update) {
    Object.assign(saved, update);
    if (probe) return;
    if (!learned.has(cacheKey) && learned.size >= 48) learned.delete(learned.keys().next().value);
    learned.set(cacheKey, saved);
  }

  async function accept(part, v) {
    expected ||= v.length;
    const source = part.source;
    source.remaining--;
    // Normalize chunk vectors before weighting them by represented text length.
    let result;
    if (source.single) result = v;
    else {
      const norm = Math.hypot(...v);
      source.sum ??= new Float64Array(v.length);
      for (let i = 0; i < v.length; i++) source.sum[i] += v[i] * (part.tokens / norm);
      if (!source.remaining) {
        const magnitude = Math.hypot(...source.sum);
        result = magnitude > 0 ? Array.from(source.sum, x => x / magnitude) : (source.first || v);
        source.sum = null;
      }
      source.first ??= v;
    }
    if (!source.remaining && !source.rejected) {
      if (collect) out[source.index] = result;
      await onItem?.(source.index, result);
    }
  }

  async function submit(parts, depth = 0, recovery = '') {
    if (parts.every(part => part.source.rejected)) return;
    parts = parts.filter(part => !part.source.rejected);
    if (format === 'string' && parts.length > 1) {
      for (const part of parts) await submit([part], depth, recovery);
      return;
    }
    const shape = format || 'array';
    let vectors;
    try { vectors = await request(parts, shape, recovery); }
    catch (error) {
      const adjustable = !error.config && (error.status === 400 || error.status === 413 || error.status === 422 || error.kind === 'count');
      if (probe || !adjustable || depth >= 8 || retries >= 24 || signal?.aborted) throw error;
      retries++;
      if (parts.length > 1) {
        const half = Math.ceil(parts.length / 2);
        await submit(parts.slice(0, half), depth + 1, 'smaller-batch');
        for (let i = half; i < parts.length;) {
          const end = Math.min(parts.length, i + Math.min(half, batchSize));
          await submit(parts.slice(i, end), depth + 1, 'smaller-batch');
          i = end;
        }
        // Save a proven size only after both halves worked, and honor a smaller learned size.
        if (!parts.some(part => part.source.rejected)) {
          batchSize = Math.min(batchSize, half);
          remember({ batch: batchSize });
        }
        return;
      }
      const part = parts[0];
      if ((error.tooLong || error.status === 413) && part.tokens > 8) {
        const budget = Math.max(4, Math.floor(part.tokens / 2));
        part.source.single = false;
        const pieces = splitEmbeddingText(part.text, budget).map(text => ({ ...part, text, tokens: estimateEmbeddingTokens(text) }));
        part.source.remaining += pieces.length - 1;
        for (const piece of pieces) await submit([piece], depth + 1, 'split-text');
        tokenLimit = Math.min(tokenLimit, budget);
        remember({ tokens: tokenLimit });
        return;
      }
      if (!format && (error.status === 400 || error.status === 422 || error.kind === 'count')) {
        let single;
        try { single = await request(parts, 'string', 'string-input'); }
        catch (singleError) {
          if (singleError.config || ![400, 422].includes(singleError.status)) throw singleError;
        }
        if (single) {
          format = 'string';
          remember({ format });
          await accept(part, single[0]);
          return;
        }
      }
      if (!onRejected) throw error;
      part.source.rejected = true;
      part.source.sum = null;
      part.source.first = null;
      await onRejected(part.source.index, error);
      return;
    }
    for (let i = 0; i < parts.length; i++) await accept(parts[i], vectors[i]);
  }

  let pending = [], tokens = 0;
  async function flush() {
    const batch = pending;
    pending = [];
    tokens = 0;
    for (let start = 0; start < batch.length;) {
      const end = Math.min(batch.length, start + (format === 'string' ? 1 : batchSize));
      await submit(batch.slice(start, end));
      start = end;
    }
  }
  for (let index = 0; index < texts.length; index++) {
    let clean;
    try { clean = cleanEmbeddingText(texts[index]); }
    catch (error) { if (!onRejected) throw error; await onRejected(index, error); continue; }
    if (!clean) {
      await onRejected?.(index, Error('向量模型：输入没有可索引的文字'));
      continue;
    }
    const chunks = splitEmbeddingText(clean, tokenLimit);
    const source = { index, remaining: chunks.length, single: chunks.length === 1 };
    for (const text of chunks) {
      if (source.rejected) break;
      const cost = estimateEmbeddingTokens(text);
      if (pending.length >= (format === 'string' ? 1 : batchSize) || tokens + cost > caps.totalTokens) await flush();
      pending.push({ source, text, tokens: cost });
      tokens += cost;
    }
  }
  await flush();
  return out;
}

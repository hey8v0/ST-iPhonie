// Official fallback model catalogs for providers whose OpenAI-compatible endpoints do not expose GET /models,
// plus lightweight per-endpoint recent-model memory so users never need another plugin just to copy model IDs.

export const ARK_HOST_RE = /volces\.com|volcengine/i;
export const ARK_CODING_RE = /volces\.com\/api\/coding/i;

// Official Volcengine Ark Coding Plan models (checked 2026-12).
// ark-code-latest routes to whichever model or Auto mode the user picks in the Ark Coding Plan console.
export const ARK_CODING_MODELS = Object.freeze([
  'ark-code-latest',
  'doubao-seed-2.0-code',
  'doubao-seed-code',
  'doubao-seed-2.1-pro',
  'doubao-seed-2.1-turbo',
  'deepseek-v3.2',
  'glm-4.7',
  'kimi-k2.5',
]);

// Common public Volcengine Ark model IDs (users may also type ep-... endpoint IDs).
export const ARK_COMMON_MODELS = Object.freeze([
  'doubao-seed-1-6-250615',
  'doubao-seed-1-6-flash-250615',
  'doubao-1-5-pro-32k-250115',
  'deepseek-v3-250324',
  'deepseek-r1-250528',
]);

export function getArkModelCatalog(baseUrl, purpose = 'chat') {
  const raw = String(baseUrl || '').trim();
  if (!raw || !ARK_HOST_RE.test(raw)) return null;
  if (purpose === 'embedding' || purpose === 'rerank') return null;
  if (ARK_CODING_RE.test(raw)) {
    return {
      source: 'official-catalog',
      kind: 'ark-coding',
      models: [...ARK_CODING_MODELS],
      notice: '火山方舟 Coding Plan 无公开模型列表，已列出套餐常用模型（推荐 ark-code-latest 跟随控制台切换）；未校验密钥，仍可手填任意模型名。',
    };
  }
  return {
    source: 'official-catalog',
    kind: 'ark',
    models: [...ARK_COMMON_MODELS],
    notice: '火山方舟无公开模型列表，已列出常用模型参考；也可直接填写推理接入点 ID（ep- 开头）或已开通的模型名。',
  };
}

const RECENT_MODELS_KEY = 'st-iphonie.recentModels.v1';
const MAX_HOSTS = 24;
const MAX_PER_HOST = 12;

export function normalizeModelMemoryKey(baseUrl, kind = 'chat') {
  const raw = String(baseUrl || '').trim().replace(/^\/proxy\//, '');
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|completions|embeddings?|models|rerank|api\/embed)$/i, '');
    return `${kind}:${u.origin.toLowerCase()}${path.toLowerCase()}`;
  } catch {
    return `${kind}:${raw.toLowerCase().replace(/\/+$/, '')}`;
  }
}

function readRecentStore(storage) {
  try {
    const raw = storage?.getItem?.(RECENT_MODELS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeRecentStore(storage, store) {
  try {
    storage?.setItem?.(RECENT_MODELS_KEY, JSON.stringify(store));
  } catch { /* quota or unavailable storage */ }
}

function defaultStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function getRecentModels(baseUrl, kind = 'chat', storage = defaultStorage()) {
  const key = normalizeModelMemoryKey(baseUrl, kind);
  if (!key) return [];
  const store = readRecentStore(storage);
  const entry = store[key];
  const list = Array.isArray(entry?.models) ? entry.models : Array.isArray(entry) ? entry : [];
  return [...new Set(list.map(x => String(x || '').trim()).filter(Boolean))].slice(0, MAX_PER_HOST);
}

export function rememberRecentModel(baseUrl, model, kind = 'chat', storage = defaultStorage()) {
  const key = normalizeModelMemoryKey(baseUrl, kind);
  const id = String(model || '').trim().slice(0, 200);
  if (!key || !id || !storage) return;
  const store = readRecentStore(storage);
  const prev = getRecentModels(baseUrl, kind, storage).filter(x => x !== id);
  store[key] = { at: Date.now(), models: [id, ...prev].slice(0, MAX_PER_HOST) };
  const keys = Object.keys(store);
  if (keys.length > MAX_HOSTS) {
    keys.sort((a, b) => Number(store[a]?.at || 0) - Number(store[b]?.at || 0));
    for (const old of keys.slice(0, keys.length - MAX_HOSTS)) delete store[old];
  }
  writeRecentStore(storage, store);
}

export function mergeModelCandidates(primary = [], recent = []) {
  const out = [];
  const seen = new Set();
  for (const list of [recent, primary]) {
    for (const item of Array.isArray(list) ? list : []) {
      const id = String(item || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

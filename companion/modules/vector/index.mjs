// Disk-backed Story Vector Index module for long stories (keeps thousands of embeddings off mobile browser memory).
// Stores per-chat vector collections under data/vectors/<scope>.json and computes cosine Top-K similarity server-side.
import { createHttpError } from '../../lib/router.mjs';

function cleanScope(raw) {
  const s = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 72);
  if (!s || s === '.' || s === '..') throw createHttpError(400, '无效的向量空间标识');
  return s;
}

function parseFiniteVector(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const vec = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) return null;
      vec[i] = item;
    } else if (typeof item === 'string' && item.trim() !== '') {
      const n = Number(item);
      if (!Number.isFinite(n)) return null;
      vec[i] = n;
    } else {
      return null;
    }
  }
  return vec;
}

function normOf(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  return Math.sqrt(sum);
}

export function cosineSimilarity(a, b, normA = 0, normB = 0) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return -1;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  const na = normA || normOf(a);
  const nb = normB || normOf(b);
  if (!na || !nb || !Number.isFinite(na) || !Number.isFinite(nb)) return 0;
  const score = dot / (na * nb);
  return Number.isFinite(score) ? score : 0;
}

export async function registerVectorModule(router, ctx) {
  const memCache = new Map(); // scope -> { items: Map<id, {id, vector, norm, meta}>, dim }
  const loadingScopes = new Map(); // scope -> Promise<col>
  const scopeLocks = new Map(); // scope -> Promise<void>

  function withScopeLock(scope, fn) {
    const prev = scopeLocks.get(scope) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tracked = next.finally(() => {
      if (scopeLocks.get(scope) === tracked) scopeLocks.delete(scope);
    });
    scopeLocks.set(scope, tracked);
    return next;
  }

  async function loadScope(scope) {
    if (memCache.has(scope)) return memCache.get(scope);
    if (loadingScopes.has(scope)) return loadingScopes.get(scope);
    const pending = (async () => {
      const saved = await ctx.store.readJson('vectors', scope, { items: [] });
      const map = new Map();
      let dim = 0;
      for (const row of saved?.items || []) {
        if (!row?.id) continue;
        const vec = parseFiniteVector(row.vector);
        if (!vec) continue;
        if (dim && vec.length !== dim) continue;
        dim = vec.length;
        const savedNorm = Number(row.norm);
        map.set(String(row.id), {
          id: String(row.id),
          vector: vec,
          norm: Number.isFinite(savedNorm) && savedNorm > 0 ? savedNorm : normOf(vec),
          meta: row.meta && typeof row.meta === 'object' ? row.meta : {},
        });
      }
      const col = { items: map, dim };
      memCache.set(scope, col);
      if (memCache.size > 12) memCache.delete(memCache.keys().next().value);
      return col;
    })();
    loadingScopes.set(scope, pending);
    try {
      return await pending;
    } finally {
      if (loadingScopes.get(scope) === pending) loadingScopes.delete(scope);
    }
  }

  async function persistScope(scope, col) {
    await ctx.store.writeJson('vectors', scope, {
      updatedAt: Date.now(),
      dim: col.dim,
      items: [...col.items.values()],
    });
  }

  router.get('/stats', async ({ json }) => {
    const scopes = await ctx.store.listKeys('vectors');
    json({ ok: true, scopes, loadedInMemory: memCache.size });
  });

  router.post('/upsert', async ({ readJson, json }) => {
    const body = await readJson(20 * 1024 * 1024);
    const scope = cleanScope(body?.scope);
    const items = Array.isArray(body?.items) ? body.items : [];
    const result = await withScopeLock(scope, async () => {
      const col = await loadScope(scope);
      if (body?.reset === true) {
        col.items.clear();
        col.dim = 0;
      }
      // Process deletions before upserts so clearing a scope allows switching embedding dimensions cleanly.
      if (Array.isArray(body?.removeIds)) {
        for (const id of body.removeIds) col.items.delete(String(id));
        if (col.items.size === 0) col.dim = 0;
      }
      let upserted = 0;
      let skipped = 0;
      for (const raw of items) {
        if (!raw?.id) { skipped++; continue; }
        const vec = parseFiniteVector(raw.vector);
        if (!vec) { skipped++; continue; }
        if (col.dim && vec.length !== col.dim) { skipped++; continue; }
        col.dim = vec.length;
        col.items.set(String(raw.id), {
          id: String(raw.id),
          vector: vec,
          norm: normOf(vec),
          meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
        });
        upserted++;
      }
      if (col.items.size === 0) col.dim = 0;
      await persistScope(scope, col);
      return { ok: true, scope, upserted, skipped, total: col.items.size, dim: col.dim };
    });
    json(result);
  });

  router.post('/query', async ({ readJson, json }) => {
    const body = await readJson(2 * 1024 * 1024);
    const scope = cleanScope(body?.scope);
    const queryVec = parseFiniteVector(body?.vector);
    if (!queryVec) throw createHttpError(400, '缺少有效的检索向量（空向量或含非有限数字）');
    const topK = Math.max(1, Math.min(200, Number(body?.topK) || 20));
    const minScore = Number.isFinite(Number(body?.minScore)) ? Number(body.minScore) : -1;
    const col = await loadScope(scope);
    const qNorm = normOf(queryVec);
    const scored = [];
    for (const item of col.items.values()) {
      if (item.vector.length !== queryVec.length) continue;
      const score = cosineSimilarity(queryVec, item.vector, qNorm, item.norm);
      if (Number.isFinite(score) && score >= minScore) {
        scored.push({ id: item.id, score: Math.round(score * 10000) / 10000, meta: item.meta });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    json({ ok: true, scope, total: col.items.size, hits: scored.slice(0, topK) });
  });

  router.delete('/:scope', async ({ params, json }) => {
    const scope = cleanScope(params.scope);
    await withScopeLock(scope, async () => {
      memCache.delete(scope);
      loadingScopes.delete(scope);
      await ctx.store.deleteJson('vectors', scope);
    });
    json({ ok: true, scope, cleared: true });
  });

  return {
    id: 'vector',
    name: '长篇向量硬盘索引',
    version: '1.0.0',
    mountPath: 'vector',
    capabilities: ['vector', 'vector.disk'],
    dispose() {
      memCache.clear();
      loadingScopes.clear();
      scopeLocks.clear();
    },
  };
}

// Disk-backed Story Vector Index module for long stories (keeps thousands of embeddings off mobile browser memory).
// Stores per-chat vector collections under data/vectors/<scope>.json and computes cosine Top-K similarity server-side.
import { createHttpError } from '../../lib/router.mjs';

function cleanScope(raw) {
  const s = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 72);
  if (!s || s === '.' || s === '..') throw createHttpError(400, '无效的向量空间标识');
  return s;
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
  if (!na || !nb) return 0;
  return dot / (na * nb);
}

export async function registerVectorModule(router, ctx) {
  const memCache = new Map(); // scope -> { items: Map<id, {id, vector, norm, meta}> }

  async function loadScope(scope) {
    if (memCache.has(scope)) return memCache.get(scope);
    const saved = await ctx.store.readJson('vectors', scope, { items: [] });
    const map = new Map();
    for (const row of saved?.items || []) {
      if (row?.id && Array.isArray(row.vector) && row.vector.length) {
        map.set(String(row.id), {
          id: String(row.id),
          vector: row.vector,
          norm: Number(row.norm) || normOf(row.vector),
          meta: row.meta || {},
        });
      }
    }
    const col = { items: map, dim: map.size ? map.values().next().value.vector.length : 0 };
    memCache.set(scope, col);
    if (memCache.size > 12) memCache.delete(memCache.keys().next().value);
    return col;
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
    const col = await loadScope(scope);
    let upserted = 0;
    for (const raw of items) {
      if (!raw?.id || !Array.isArray(raw.vector) || !raw.vector.length) continue;
      const vec = raw.vector.map(Number);
      if (col.dim && vec.length !== col.dim) continue;
      col.dim = vec.length;
      col.items.set(String(raw.id), {
        id: String(raw.id),
        vector: vec,
        norm: normOf(vec),
        meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
      });
      upserted++;
    }
    if (Array.isArray(body?.removeIds)) {
      for (const id of body.removeIds) col.items.delete(String(id));
    }
    await persistScope(scope, col);
    json({ ok: true, scope, upserted, total: col.items.size, dim: col.dim });
  });

  router.post('/query', async ({ readJson, json }) => {
    const body = await readJson(2 * 1024 * 1024);
    const scope = cleanScope(body?.scope);
    const queryVec = Array.isArray(body?.vector) ? body.vector.map(Number) : [];
    if (!queryVec.length) throw createHttpError(400, '缺少检索向量');
    const topK = Math.max(1, Math.min(200, Number(body?.topK) || 20));
    const minScore = Number.isFinite(Number(body?.minScore)) ? Number(body.minScore) : -1;
    const col = await loadScope(scope);
    const qNorm = normOf(queryVec);
    const scored = [];
    for (const item of col.items.values()) {
      if (item.vector.length !== queryVec.length) continue;
      const score = cosineSimilarity(queryVec, item.vector, qNorm, item.norm);
      if (score >= minScore) scored.push({ id: item.id, score: Math.round(score * 10000) / 10000, meta: item.meta });
    }
    scored.sort((a, b) => b.score - a.score);
    json({ ok: true, scope, total: col.items.size, hits: scored.slice(0, topK) });
  });

  router.delete('/:scope', async ({ params, json }) => {
    const scope = cleanScope(params.scope);
    memCache.delete(scope);
    await ctx.store.deleteJson('vectors', scope);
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
    },
  };
}

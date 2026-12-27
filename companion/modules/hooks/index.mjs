// Extensible foundation hooks for future modules:
// - Namespaced persistent storage (/hooks/storage/:ns/:key) physically isolated under data/hooks/
// - Push notification channel registry (/hooks/push/channels) & event dispatch ready for proactive char messages
import path from 'node:path';
import { createHttpError } from '../../lib/router.mjs';
import { createStore } from '../../lib/store.mjs';

const RESERVED_NS = new Set([
  'secrets',
  'system',
  'vectors',
  'push',
  'storage',
  'bilibili',
  'music',
  'books',
  'snapshots',
  'vault',
  'voice',
  'hooks',
]);

export async function registerHooksModule(router, ctx) {
  // Physically isolate generic KV storage under <dataDir>/hooks/ so it can never touch core namespaces.
  const hooksStore = createStore(path.join(ctx.store.root, 'hooks'));

  function assertNs(ns) {
    const clean = String(ns || '').trim();
    if (!clean || RESERVED_NS.has(clean.toLowerCase())) {
      throw createHttpError(403, '该命名空间受系统保护，不可通过通用存储接口访问');
    }
    return clean;
  }

  // Namespaced JSON KV storage (for future games, apps, state persistence)
  router.get('/storage/:ns', async ({ params, json }) => {
    const ns = assertNs(params.ns);
    const keys = await hooksStore.listKeys(ns);
    json({ ok: true, namespace: ns, keys });
  });

  router.get('/storage/:ns/:key', async ({ params, json }) => {
    const ns = assertNs(params.ns);
    const value = await hooksStore.readJson(ns, params.key, null);
    if (value === null) throw createHttpError(404, '未找到该条记录');
    json({ ok: true, namespace: ns, key: params.key, value });
  });

  router.put('/storage/:ns/:key', async ({ params, readJson, json }) => {
    const ns = assertNs(params.ns);
    const body = await readJson(2 * 1024 * 1024);
    const value = Object.prototype.hasOwnProperty.call(body, 'value') ? body.value : body;
    await hooksStore.writeJson(ns, params.key, value);
    ctx.events.emit(`storage.${ns}`, { key: params.key, action: 'put' });
    json({ ok: true, namespace: ns, key: params.key });
  });

  router.delete('/storage/:ns/:key', async ({ params, json }) => {
    const ns = assertNs(params.ns);
    const removed = await hooksStore.deleteJson(ns, params.key);
    ctx.events.emit(`storage.${ns}`, { key: params.key, action: 'delete' });
    json({ ok: true, namespace: ns, key: params.key, removed });
  });

  // Push channel config registry (future proactive char messages / Bark / ntfy / Web Push)
  router.get('/push/channels', async ({ json }) => {
    const saved = await ctx.store.readJson('push', 'channels', { channels: [] });
    json({ ok: true, channels: Array.isArray(saved?.channels) ? saved.channels : [] });
  });

  router.post('/push/test', async ({ readJson, json }) => {
    const body = await readJson().catch(() => ({}));
    const payload = {
      title: String(body?.title || 'ST-iPhonie 伴侣后端').slice(0, 120),
      body: String(body?.body || '测试事件推送成功').slice(0, 500),
    };
    ctx.events.emit('push.notification', payload);
    json({ ok: true, deliveredSse: ctx.events.clientCount(), payload });
  });

  return {
    id: 'hooks',
    name: '扩展底座（存储/事件/推送）',
    version: '1.0.0',
    mountPath: 'hooks',
    capabilities: ['hooks', 'hooks.storage', 'hooks.push'],
  };
}

// Core runtime for ST-iPhonie Companion (hot-reloadable without restarting SillyTavern).
// Registers built-in & future modules, exposes /health, /events (SSE), and /system/* management endpoints.
import path from 'node:path';
import { createRouter } from './lib/router.mjs';
import { createStore } from './lib/store.mjs';
import { createCookieStore } from './lib/cookies.mjs';
import { createEventBus } from './lib/events.mjs';
import { createScheduler } from './lib/scheduler.mjs';
import { createUpdater, readManifest } from './updater.mjs';
import { registerBilibiliModule } from './modules/bilibili/index.mjs';
import { registerMusicModule } from './modules/music/index.mjs';
import { registerProxyModule } from './modules/proxy/index.mjs';
import { registerStorageModule } from './modules/storage/index.mjs';
import { registerTtsModule } from './modules/tts/index.mjs';
import { registerVectorModule } from './modules/vector/index.mjs';
import { registerBooksModule } from './modules/books/index.mjs';
import { registerHooksModule } from './modules/hooks/index.mjs';

export async function createCompanionCore({ pluginRoot, dataDir, reloadCore, fetcher = globalThis.fetch } = {}) {
  const root = path.resolve(pluginRoot);
  const manifest = readManifest(root) || { id: 'st-iphonie-companion', name: 'ST-iPhonie Companion', version: '1.0.0', protocolVersion: 1 };
  const store = createStore(dataDir || path.join(root, 'data'));
  const cookies = createCookieStore(store);
  const events = createEventBus();
  const scheduler = createScheduler();
  const updater = createUpdater({ pluginRoot: root, reloadCore });
  const router = createRouter();

  const capabilities = new Set(['core', 'events', 'updater', 'hot-reload']);
  const modules = [];
  const disposers = [];
  const startedAt = Date.now();

  const shared = {
    pluginRoot: root,
    manifest,
    store,
    cookies,
    events,
    scheduler,
    fetcher,
    addCapabilities: list => {
      for (const c of list || []) if (c) capabilities.add(String(c));
    },
    getModule: id => modules.find(m => m.id === id) || null,
  };

  async function mountModule(registerFn) {
    const modRouter = createRouter();
    const result = await registerFn(modRouter, shared);
    if (!result || !result.id) return;
    router.mount(result.mountPath || result.id, modRouter);
    for (const cap of result.capabilities || [result.id]) capabilities.add(String(cap));
    modules.push({
      id: result.id,
      name: result.name || result.id,
      version: result.version || manifest.version,
      capabilities: result.capabilities || [result.id],
      api: result.api || null,
    });
    if (typeof result.dispose === 'function') disposers.push(result.dispose);
  }

  // Register core feature modules (future AI contributors: drop new module in modules/<name>/ and mount here).
  await mountModule(registerBilibiliModule);
  await mountModule(registerMusicModule);
  await mountModule(registerProxyModule);
  await mountModule(registerStorageModule);
  await mountModule(registerTtsModule);
  await mountModule(registerVectorModule);
  await mountModule(registerBooksModule);
  await mountModule(registerHooksModule);

  // ---------- System & Health Routes ----------
  router.get('/health', async ({ json }) => {
    const updateInfo = await updater.inspect().catch(() => ({}));
    json({
      ok: true,
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      protocolVersion: manifest.protocolVersion || 1,
      node: process.version,
      startedAt,
      uptimeMs: Date.now() - startedAt,
      capabilities: [...capabilities].sort(),
      modules: modules.map(({ id, name, version, capabilities: caps }) => ({ id, name, version, capabilities: caps })),
      update: updateInfo,
      sseClients: events.clientCount(),
      scheduledJobs: scheduler.list().length,
    });
  });

  router.get('/events', ({ req, res, query }) => {
    const topics = query.topics ? String(query.topics).split(',').map(s => s.trim()).filter(Boolean) : null;
    events.attachSse(req, res, topics);
  });

  router.get('/system/update-status', async ({ json }) => {
    json({ ok: true, ...(await updater.inspect()) });
  });

  router.post('/system/update', async ({ readJson, json }) => {
    const body = await readJson().catch(() => ({}));
    const prefer = ['auto', 'git', 'extension'].includes(body?.prefer) ? body.prefer : 'auto';
    const result = await updater.applyUpdate({ prefer });
    events.emit('system.updated', { version: result.version, reloaded: result.reloaded });
    json(result);
  });

  router.post('/system/reload', async ({ json }) => {
    if (typeof reloadCore !== 'function') {
      json({ ok: false, error: '当前运行模式不支持热重载，请重启服务' }, 400);
      return;
    }
    await reloadCore();
    json({ ok: true, reloaded: true, version: readManifest(root)?.version || manifest.version });
  });

  async function dispose() {
    scheduler.dispose();
    events.dispose();
    for (const fn of disposers.splice(0)) {
      try { await fn(); } catch {}
    }
  }

  return {
    manifest,
    capabilities: () => [...capabilities].sort(),
    handle: (req, res, next) => router.handle(req, res, next),
    dispose,
    shared,
  };
}

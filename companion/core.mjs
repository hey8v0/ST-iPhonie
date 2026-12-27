// Core runtime for ST-iPhonie Companion (hot-reloadable without restarting SillyTavern).
// Registers built-in & future modules, exposes /health, /events (SSE), and /system/* management endpoints.
import dns from 'node:dns';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRouter, sendJson } from './lib/router.mjs';
import { createStore } from './lib/store.mjs';
import { createCookieStore } from './lib/cookies.mjs';
import { createEventBus } from './lib/events.mjs';
import { createScheduler } from './lib/scheduler.mjs';

export async function createCompanionCore({ pluginRoot, dataDir, reloadCore, reloadToken = '', fetcher = globalThis.fetch, lookup } = {}) {
  const root = path.resolve(pluginRoot);
  const effectiveLookup = lookup !== undefined ? lookup : (fetcher === globalThis.fetch ? dns.lookup : null);
  const tokenQuery = reloadToken ? `?v=${encodeURIComponent(String(reloadToken))}` : '';
  const importFresh = relPath => import(`${pathToFileURL(path.join(root, relPath)).href}${tokenQuery}`);
  const importRel = (baseUrl, relPath) => {
    const u = new URL(relPath, baseUrl);
    if (tokenQuery) u.search = tokenQuery;
    return import(u.href);
  };

  const { createUpdater, readManifest } = await importFresh('updater.mjs');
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
    lookup: effectiveLookup,
    reloadToken,
    importRel,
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

  // Register core feature modules via cache-busted dynamic imports so hot-reload picks up updated module files!
  const moduleEntries = [
    ['modules/bilibili/index.mjs', 'registerBilibiliModule'],
    ['modules/music/index.mjs', 'registerMusicModule'],
    ['modules/proxy/index.mjs', 'registerProxyModule'],
    ['modules/storage/index.mjs', 'registerStorageModule'],
    ['modules/tts/index.mjs', 'registerTtsModule'],
    ['modules/vector/index.mjs', 'registerVectorModule'],
    ['modules/books/index.mjs', 'registerBooksModule'],
    ['modules/hooks/index.mjs', 'registerHooksModule'],
  ];
  for (const [rel, exportName] of moduleEntries) {
    const mod = await importFresh(rel);
    if (typeof mod?.[exportName] === 'function') {
      await mountModule(mod[exportName]);
    }
  }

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
    handle: (req, res, next) => router.handle(req, res, next || (() => {
      sendJson(res, 404, {
        ok: false,
        code: 404,
        companion: true,
        version: manifest.version,
        error: `当前伴侣后端（v${manifest.version}）缺少接口 ${req.url || ''}，请到「伴侣后端」点一键更新，若刚更新过请重启一次酒馆`,
      });
    })),
    dispose,
    shared,
  };
}

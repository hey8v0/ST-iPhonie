// Thin, stable SillyTavern Server Plugin entry shell for ST-iPhonie Companion.
// Mounts ONCE at SillyTavern startup and delegates every request to the hot-reloadable `core.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url));

function readInfo() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'manifest.json'), 'utf8'));
    return {
      id: m.id || 'st-iphonie-companion',
      name: m.name || 'ST-iPhonie Companion',
      description: m.description || 'ST-iPhonie unified companion server plugin.',
    };
  } catch {
    return {
      id: 'st-iphonie-companion',
      name: 'ST-iPhonie Companion',
      description: 'ST-iPhonie unified companion server plugin.',
    };
  }
}

export const info = readInfo();

let activeCore = null;
let reloadSeq = 0;
let reloading = null;

async function loadCore() {
  if (reloading) return reloading;
  reloading = (async () => {
    const seq = ++reloadSeq;
    const reloadToken = `${seq}-${Date.now()}`;
    const coreUrl = `${pathToFileURL(path.join(PLUGIN_ROOT, 'core.mjs')).href}?v=${reloadToken}`;
    const mod = await import(coreUrl);
    const nextCore = await mod.createCompanionCore({
      pluginRoot: PLUGIN_ROOT,
      reloadCore: () => loadCore(),
      reloadToken,
    });
    const prev = activeCore;
    activeCore = nextCore;
    if (prev) {
      await prev.dispose().catch(() => {});
    }
    return nextCore;
  })();
  try {
    return await reloading;
  } finally {
    reloading = null;
  }
}

export async function init(router) {
  await loadCore();
  router.use((req, res) => {
    if (!activeCore) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'ST-iPhonie 伴侣后端正在启动或重载中' }));
      return;
    }
    Promise.resolve(activeCore.handle(req, res)).catch(err => {
      if (!res.headersSent && !res.writableEnded) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, error: String(err?.message || '内部错误') }));
      }
    });
  });
  console.log(`[ST-iPhonie Companion] Ready (v${activeCore?.manifest?.version || '1.0.0'}) at /api/plugins/${info.id}`);
}

export async function exit() {
  if (activeCore) {
    const prev = activeCore;
    activeCore = null;
    await prev.dispose().catch(() => {});
  }
}

export default { info, init, exit };

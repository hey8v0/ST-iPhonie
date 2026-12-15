#!/usr/bin/env node
// Optional standalone HTTP server runner for Termux / PC / VPS users who cannot edit SillyTavern's plugins/ folder.
// Usage: node standalone.mjs [port]  (default: 3789, binds 127.0.0.1 unless COMPANION_HOST is set)
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Math.max(1, Math.min(65535, Number(process.argv[2] || process.env.COMPANION_PORT || 3789)));
const HOST = process.env.COMPANION_HOST || '127.0.0.1';

let activeCore = null;
let reloadSeq = 0;

async function loadCore() {
  const seq = ++reloadSeq;
  const reloadToken = `${seq}-${Date.now()}`;
  const mod = await import(`${pathToFileURL(path.join(PLUGIN_ROOT, 'core.mjs')).href}?v=${reloadToken}`);
  const next = await mod.createCompanionCore({ pluginRoot: PLUGIN_ROOT, reloadCore: loadCore, reloadToken });
  const prev = activeCore;
  activeCore = next;
  if (prev) await prev.dispose().catch(() => {});
  return next;
}

await loadCore();

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, X-Companion-Token');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
  }
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  // Support both root `/health` and `/api/plugins/st-iphonie-companion/health` prefixes seamlessly.
  const prefix = '/api/plugins/st-iphonie-companion';
  if (req.url && (req.url === prefix || req.url.startsWith(prefix + '/') || req.url.startsWith(prefix + '?'))) {
    req.url = req.url.slice(prefix.length) || '/';
  }
  Promise.resolve(activeCore.handle(req, res)).catch(err => {
    if (!res.headersSent && !res.writableEnded) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: String(err?.message || 'Internal error') }));
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[ST-iPhonie Companion Standalone] Listening on http://${HOST}:${PORT}`);
  console.log(`在 ST-iPhonie「设置 → 伴侣后端 → 独立地址」填写：http://${HOST}:${PORT}`);
});

const shutdown = async () => {
  server.close();
  if (activeCore) await activeCore.dispose().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

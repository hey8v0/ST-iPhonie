#!/usr/bin/env node
// Optional standalone HTTP server runner for Termux / PC / VPS users who cannot edit SillyTavern's plugins/ folder.
// Usage: node standalone.mjs [port]  (default: 3789, binds 127.0.0.1 unless COMPANION_HOST is set)
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createStandaloneHandler,
  loadOrCreateStandaloneToken,
  parseAllowedOrigins,
} from './lib/standalone-auth.mjs';

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Math.max(1, Math.min(65535, Number(process.argv[2] || process.env.COMPANION_PORT || 3789)));
const HOST = process.env.COMPANION_HOST || '127.0.0.1';
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.COMPANION_ALLOWED_ORIGINS);
const AUTH = loadOrCreateStandaloneToken({
  dataDir: path.join(PLUGIN_ROOT, 'data'),
  envToken: process.env.COMPANION_TOKEN,
  bindHost: HOST,
});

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

const handler = createStandaloneHandler({
  getCore: () => activeCore,
  bindHost: HOST,
  allowedOrigins: ALLOWED_ORIGINS,
  requireToken: AUTH.requireToken,
  token: AUTH.token,
});

const server = http.createServer(handler);

server.listen(PORT, HOST, () => {
  console.log(`[ST-iPhonie Companion Standalone] Listening on http://${HOST}:${PORT}`);
  console.log(`在 ST-iPhonie「设置 → 伴侣后端 → 独立地址」填写：http://${HOST}:${PORT}`);
  if (AUTH.requireToken) {
    console.log(`[安全提示] 当前模式已启用访问令牌校验（来源：${AUTH.source === 'env' ? 'COMPANION_TOKEN 环境变量' : AUTH.tokenFile}）`);
    console.log(`[安全提示] 请在 ST-iPhonie「设置 → 伴侣后端 → 独立访问令牌」填入：${AUTH.token}`);
  } else {
    console.log('[安全提示] 当前仅监听本机回环并启用严格 Origin 白名单；如需额外令牌校验，可设置 COMPANION_TOKEN 环境变量。');
  }
});

const shutdown = async () => {
  server.close();
  if (activeCore) await activeCore.dispose().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

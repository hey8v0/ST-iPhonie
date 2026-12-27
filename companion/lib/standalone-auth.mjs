// Standalone HTTP security middleware (Plan C):
// 1. Strict Origin whitelist (loopback, same host, or COMPANION_ALLOWED_ORIGINS) -> blocks cross-site browser requests with 403.
// 2. Automatic / configured access token (X-Companion-Token):
//    - Always required when COMPANION_TOKEN is set.
//    - Auto-generated & persisted under data/secrets/standalone-token.json (mode 0600) when binding non-loopback (e.g. 0.0.0.0 / LAN / VPS).
//    - Optional (off by default) on pure loopback 127.0.0.1/localhost/::1 for frictionless local Termux/PC upgrades.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const COMPANION_PREFIX = '/api/plugins/st-iphonie-companion';

// Read-only browser media/frame/SSE GET routes where HTML tags (<video>, <img>, <iframe>, EventSource) cannot send custom headers.
const QUERY_TOKEN_ALLOWED_PATHS = new Set([
  '/bilibili/stream',
  '/bilibili/image',
  '/bilibili/live/stream',
  '/proxy/image',
  '/proxy/browse',
  '/music/api/v1/music/stream',
  '/events',
]);

export function isLoopbackHost(host) {
  const clean = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!clean) return false;
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '0:0:0:0:0:0:0:1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) return true;
  return false;
}

export function extractHostname(hostHeader) {
  const raw = String(hostHeader || '').trim();
  if (!raw) return '';
  try {
    return new URL(`http://${raw}`).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return raw.replace(/:\d+$/, '').toLowerCase().replace(/^\[|\]$/g, '');
  }
}

export function parseAllowedOrigins(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[\s,]+/)) {
    const s = part.trim();
    if (!s) continue;
    if (s === 'null') {
      out.push('null');
      continue;
    }
    try {
      const u = new URL(s);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        if (!out.includes(u.origin)) out.push(u.origin);
      }
    } catch { /* ignore invalid origin */ }
  }
  return out;
}

export function isOriginAllowed(originHeader, { reqHost = '', bindHost = '', extraOrigins = [] } = {}) {
  const raw = String(originHeader ?? '').trim();
  if (!raw) return true; // Non-CORS / same-origin direct request without Origin header
  if (raw === 'null') {
    return Array.isArray(extraOrigins) && extraOrigins.includes('null');
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (Array.isArray(extraOrigins) && extraOrigins.includes(parsed.origin)) return true;

  const originHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isLoopbackHost(originHost)) return true;

  const reqHostname = extractHostname(reqHost);
  if (reqHostname && originHost === reqHostname) return true;

  const cleanBind = String(bindHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (cleanBind && cleanBind !== '0.0.0.0' && cleanBind !== '::' && cleanBind !== '*' && originHost === cleanBind) {
    return true;
  }
  return false;
}

export function timingSafeEqualStr(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (!sa || !sb) return false;
  const ha = crypto.createHash('sha256').update(sa, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(sb, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb) && Buffer.byteLength(sa, 'utf8') === Buffer.byteLength(sb, 'utf8');
}

export function loadOrCreateStandaloneToken({ dataDir, envToken = '', bindHost = '127.0.0.1' } = {}) {
  const configured = String(envToken || '').trim();
  if (configured) {
    return { requireToken: true, token: configured, source: 'env', tokenFile: '' };
  }
  if (isLoopbackHost(bindHost)) {
    return { requireToken: false, token: '', source: 'none', tokenFile: '' };
  }
  const secretsDir = path.join(path.resolve(dataDir), 'secrets');
  const tokenFile = path.join(secretsDir, 'standalone-token.json');
  try {
    const raw = fs.readFileSync(tokenFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.token === 'string' && parsed.token.trim().length >= 16) {
      return { requireToken: true, token: parsed.token.trim(), source: 'file', tokenFile };
    }
  } catch { /* generate fresh token below */ }

  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(secretsDir, { recursive: true });
  const tmp = `${tokenFile}.tmp.${process.pid}.${crypto.randomUUID()}`;
  const payload = JSON.stringify({ token, createdAt: Date.now() }, null, 2) + '\n';
  try {
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, tokenFile);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
  return { requireToken: true, token, source: 'generated', tokenFile };
}

function sendRawJson(res, status, data) {
  if (res.headersSent || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(data), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(payload.byteLength));
  res.end(payload);
}

export function normalizeStandaloneUrl(rawUrl) {
  const s = String(rawUrl || '/');
  if (s === COMPANION_PREFIX || s.startsWith(COMPANION_PREFIX + '/') || s.startsWith(COMPANION_PREFIX + '?')) {
    return s.slice(COMPANION_PREFIX.length) || '/';
  }
  return s;
}

export function createStandaloneHandler({
  getCore,
  bindHost = '127.0.0.1',
  allowedOrigins = [],
  requireToken = false,
  token = '',
} = {}) {
  return (req, res) => {
    const origin = req.headers?.origin;
    if (origin !== undefined) {
      if (!isOriginAllowed(origin, { reqHost: req.headers?.host, bindHost, extraOrigins: allowedOrigins })) {
        sendRawJson(res, 403, {
          ok: false,
          code: 403,
          error: '来源域名未在允许白名单中，已拒绝跨站访问（如需放行特定域名，请设置 COMPANION_ALLOWED_ORIGINS）',
        });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, X-Companion-Token');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    }

    if (String(req.method || 'GET').toUpperCase() === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    req.url = normalizeStandaloneUrl(req.url);

    if (requireToken) {
      let pathname = '/';
      let queryToken = '';
      try {
        const parsed = new URL(req.url, 'http://companion.local');
        pathname = parsed.pathname.replace(/\/+$/, '') || '/';
        queryToken = parsed.searchParams.get('token') || '';
      } catch {}
      const method = String(req.method || 'GET').toUpperCase();
      const headerToken = String(req.headers?.['x-companion-token'] || '').trim();
      const allowQueryToken = (method === 'GET' || method === 'HEAD') && QUERY_TOKEN_ALLOWED_PATHS.has(pathname);
      const provided = headerToken || (allowQueryToken ? queryToken.trim() : '');
      if (!timingSafeEqualStr(provided, token)) {
        sendRawJson(res, 401, {
          ok: false,
          code: 401,
          authRequired: true,
          error: '独立伴侣后端需要访问令牌，请在小手机「设置 → 伴侣后端 → 独立访问令牌」填写后重试',
        });
        return;
      }
    }

    const core = typeof getCore === 'function' ? getCore() : null;
    if (!core) {
      sendRawJson(res, 503, { ok: false, code: 503, error: '伴侣后端正在启动或重载中' });
      return;
    }

    Promise.resolve(core.handle(req, res)).catch(err => {
      sendRawJson(res, 500, { ok: false, code: 500, error: String(err?.message || 'Internal error') });
    });
  };
}

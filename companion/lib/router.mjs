// Zero-dependency Express-compatible lightweight router for ST-iPhonie Companion.
// Works identically when mounted on SillyTavern's Express plugin router OR raw Node http.createServer.

const MAX_JSON_BYTES = 2 * 1024 * 1024;

export function createHttpError(status, message, details = null) {
  const err = new Error(String(message || 'Request failed'));
  err.status = Number(status) || 500;
  if (details !== null && details !== undefined) err.details = details;
  return err;
}

function compilePattern(pattern) {
  const clean = '/' + String(pattern || '').replace(/^\/+|\/+$/g, '');
  if (clean === '/') return { regex: /^\/$/, keys: [] };
  const keys = [];
  const parts = clean.slice(1).split('/').map(seg => {
    if (seg === '*') {
      keys.push('*');
      return '(.*)';
    }
    if (seg.startsWith(':')) {
      keys.push(seg.slice(1));
      return '([^/]+)';
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  return { regex: new RegExp('^/' + parts.join('/') + '/?$'), keys };
}

export function parseQuery(search) {
  const params = new URLSearchParams(search || '');
  const query = Object.create(null);
  for (const [k, v] of params.entries()) {
    if (k in query) {
      query[k] = Array.isArray(query[k]) ? [...query[k], v] : [query[k], v];
    } else {
      query[k] = v;
    }
  }
  return query;
}

export async function readRawBody(req, maxBytes = MAX_JSON_BYTES) {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  if (Buffer.isBuffer(req.body)) return req.body;
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
    return Buffer.from(JSON.stringify(req.body), 'utf8');
  }
  if (req.readableEnded) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw createHttpError(413, '请求体过大');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req, maxBytes = MAX_JSON_BYTES) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const buf = await readRawBody(req, maxBytes);
  const text = buf.toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw createHttpError(400, '请求体不是有效的 JSON');
  }
}

export function sendJson(res, status, data) {
  if (res.headersSent || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(data), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(payload.byteLength));
  res.end(payload);
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  if (res.headersSent || res.writableEnded) return;
  const payload = Buffer.from(String(text ?? ''), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(payload.byteLength));
  res.end(payload);
}

export function createRouter(prefix = '') {
  const routes = [];
  const basePrefix = prefix ? '/' + String(prefix).replace(/^\/+|\/+$/g, '') : '';

  function add(method, path, handler) {
    const full = basePrefix + (path === '/' ? '' : '/' + String(path).replace(/^\/+/, ''));
    const compiled = compilePattern(full || '/');
    routes.push({ method: method.toUpperCase(), ...compiled, handler });
    return api;
  }

  function mount(subPrefix, subRouter) {
    const subBase = basePrefix + '/' + String(subPrefix).replace(/^\/+|\/+$/g, '');
    for (const r of subRouter._routes) {
      routes.push({
        method: r.method,
        ...compilePattern(subBase + (r.rawPath === '/' ? '' : r.rawPath)),
        rawPath: subBase + (r.rawPath === '/' ? '' : r.rawPath),
        handler: r.handler,
      });
    }
    return api;
  }

  function addWithRaw(method, path, handler) {
    const rawPath = '/' + String(path || '').replace(/^\/+|\/+$/g, '');
    const full = basePrefix + (rawPath === '/' ? '' : rawPath);
    const compiled = compilePattern(full || '/');
    routes.push({ method: method.toUpperCase(), rawPath, ...compiled, handler });
    return api;
  }

  async function handle(req, res, next) {
    const method = String(req.method || 'GET').toUpperCase();
    const rawUrl = String(req.url || '/');
    let parsed;
    try {
      parsed = new URL(rawUrl, 'http://companion.local');
    } catch {
      sendJson(res, 400, { ok: false, error: '无效请求路径' });
      return true;
    }
    const pathname = parsed.pathname || '/';
    const query = parseQuery(parsed.search);

    for (const route of routes) {
      if (route.method !== 'ALL' && route.method !== method && !(route.method === 'GET' && method === 'HEAD')) {
        continue;
      }
      const m = route.regex.exec(pathname);
      if (!m) continue;
      const params = Object.create(null);
      route.keys.forEach((key, idx) => {
        try { params[key] = decodeURIComponent(m[idx + 1] || ''); }
        catch { params[key] = m[idx + 1] || ''; }
      });
      const helper = {
        req,
        res,
        method,
        pathname,
        query,
        params,
        json: (data, status = 200) => sendJson(res, status, data),
        text: (str, status = 200, type) => sendText(res, status, str, type),
        readJson: maxBytes => readJsonBody(req, maxBytes),
        readRaw: maxBytes => readRawBody(req, maxBytes),
      };
      try {
        await route.handler(helper);
      } catch (err) {
        const status = Number(err?.status) || 500;
        const message = String(err?.message || '服务端处理失败').slice(0, 400);
        sendJson(res, status, {
          ok: false,
          code: status,
          msg: message,
          error: message,
          ...(err?.details ? { details: err.details } : {}),
        });
      }
      return true;
    }
    if (typeof next === 'function') {
      next();
      return false;
    }
    sendJson(res, 404, { ok: false, error: `未找到接口: ${method} ${pathname}` });
    return false;
  }

  const api = {
    _routes: routes,
    get: (p, h) => addWithRaw('GET', p, h),
    post: (p, h) => addWithRaw('POST', p, h),
    put: (p, h) => addWithRaw('PUT', p, h),
    delete: (p, h) => addWithRaw('DELETE', p, h),
    all: (p, h) => addWithRaw('ALL', p, h),
    mount,
    handle,
  };
  return api;
}

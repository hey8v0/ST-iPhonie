import {redactSecrets} from './secrets.js';
// Bounded, session-only diagnostics. Never persist keys or binary payloads in a log or backup.
const SECRET = /authorization|cookie|password|secret|api[-_]?key|(?:access|refresh|id)[-_]?token|code[-_]?verifier|csrf|custom_include_headers|^key$|^token$/i;
const MAX_TEXT = 100000, MAX_TOTAL = 4000000;
export class RequestLog {
  constructor({change = () => {}, secrets = () => []} = {}) { this.rows = []; this.total = 0; this.change = change; this.secrets = secrets; }
  clean(value, extra = []) {
    let secrets = []; try { secrets = this.secrets() || []; } catch { /* key storage may be unavailable */ }
    const keys = [...new Set([...secrets.filter(x => typeof x === 'string' && x.length >= 4), ...extra.filter(x => typeof x === 'string' && x)])];
    let remaining = 300000, nodes = 3000;
    const scrub = text => {
      const s = redactSecrets(text, keys);
      const limit = Math.min(MAX_TEXT, remaining); remaining -= Math.min(s.length, limit);
      return s.length > limit ? s.slice(0, limit) + `\n[日志只留前 ${limit} 字；实际发出去的是完整的]` : s;
    };
    const seen = new WeakSet();
    const visit = (v, key = '', depth = 0) => {
      if (--nodes < 0 || remaining <= 0) return '[日志大小已达上限]';
      if (SECRET.test(key)) return '[已隐藏]';
      if (depth > 12) return '[层级过深]';
      if (typeof v === 'function' || typeof v === 'symbol') return '[不可序列化的值]';
      if (typeof v === 'bigint') return String(v);
      if (typeof v === 'string') return /^data:.*;base64,/i.test(v) || (v.length > 2000 && /^[A-Za-z0-9+/=\r\n]+$/.test(v)) ? `[二进制编码，${v.length} 字符]` : scrub(v);
      if (v === null || typeof v !== 'object') return v;
      if (typeof v.arrayBuffer === 'function') return {type: v.type || 'binary', bytes: v.size ?? v.byteLength};
      if (v instanceof Error) return {name: v.name, message: scrub(v.message), stack: scrub(v.stack || '')};
      if (seen.has(v)) return '[循环引用]'; seen.add(v);
      if (Array.isArray(v)) return v.slice(0, 500).map(x => visit(x, '', depth + 1));
      return Object.fromEntries(Object.entries(v).slice(0, 500).map(([k, x]) => [k, visit(x, k, depth + 1)]));
    };
    return visit(value);
  }
  add(source, request, level = 'info', extra) {
    const row = {id: crypto.randomUUID(), at: Date.now(), source, level, state: 'pending', request: this.clean(request, extra)};
    this.rows.push(row); this.measure(row); this.trim(); this.change(); return row.id;
  }
  finish(id, response, error = false, extra) {
    const row = this.rows.find(r => r.id === id); if (!row) return;
    Object.assign(row, {state: error ? 'failed' : 'done', duration: Date.now() - row.at, response: this.clean(response, extra)});
    if (error) row.level = response?.name === 'AbortError' ? 'warn' : 'error';
    this.measure(row); this.trim(); this.change();
  }
  /** How big a row is, worked out when it changes (not the whole log on every change). */
  measure(row) { const size = JSON.stringify(row).length; this.total += size - (this.sizes?.get(row) || 0); (this.sizes ??= new WeakMap()).set(row, size); }
  trim() { while (this.rows.length > 200 || this.rows.length > 1 && this.total > MAX_TOTAL) { const old = this.rows.shift(); this.total -= this.sizes?.get(old) || 0; } }
  list() { return structuredClone(this.rows); }
  clear() { this.rows = []; this.total = 0; this.sizes = new WeakMap(); this.change(); }
  async run(source, request, fn) {
    const id = this.add(source, request);
    try { const result = await fn(); this.finish(id, result); return result; }
    catch (error) { this.finish(id, error, true); throw error; }
  }
  // Append application results to the original transport row, even after HTTP completed.
  annotate(id, fields, failed = false, extra) {
    const row = this.rows.find(r => r.id === id);
    if (!row) return;
    row.response = {...row.response, ...this.clean(fields, extra)};
    if (failed) { row.state = 'failed'; row.level = 'error'; }
    if (!failed && fields.local && fields.persistence === '已保存') { row.state = 'done'; row.level = 'info'; }
    if (row.state === 'pending' && Object.hasOwn(fields, 'answer')) row.state = 'done';
    if (!fields.local && (failed || Object.hasOwn(fields,'answer') || fields.persistence)) row.duration = Date.now() - row.at;
    this.measure(row); this.trim(); this.change();
  }
  fetch(send, source, {trace, extra = [], context, compact = false} = {}) {
    return async (url, init = {}) => {
      let body = init.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch {} }
      if (typeof FormData !== 'undefined' && body instanceof FormData) body = Object.fromEntries(body.entries());
      const headers = typeof Headers !== 'undefined' ? Object.fromEntries(new Headers(init.headers).entries()) : init.headers;
      const attempt = trace ? (trace.attempt = (trace.attempt || 0) + 1) : 1;
      const id = this.add(source, {...context, ...(trace ? {taskId: trace.taskId, kind: trace.kind, attempt,
        retry: attempt > 1 ? trace.retry || '重新请求' : undefined} : {}), url: String(url), method: init.method || 'GET', headers, body}, 'info', extra);
      if (attempt > 1) trace?.onRetry?.();
      if (trace) { trace.id = id; trace.extra = extra; }
      try {
        const response = await send(url, init), type = response.headers?.get?.('content-type') || '';
        this.finish(id, {status: response.status, type, bytes: response.headers?.get?.('content-length') || undefined}, !response.ok, extra);
        if (trace && !response.ok) trace.retry = 'HTTP ' + response.status;
        // Observe what the caller actually consumes. Cloning/teeing adds an unrequested reader that can
        // retain an unread or cancelled response indefinitely. SSE is recorded after assembly by the caller.
        if (!/event-stream/i.test(type)) for (const method of ['json', 'text']) {
          if (typeof response[method] !== 'function') continue;
          const read = response[method].bind(response);
          try { Object.defineProperty(response, method, {configurable: true, value: async (...args) => {
            const result = await read(...args);
            let data = result;
            if (method === 'text') try { data = JSON.parse(result); } catch {}
            const failed = !response.ok || !!data?.error;
            const summary = compact && !failed ? {model: data?.model, usage: data?.usage, count: (data?.data || data?.embeddings || data?.results)?.length} : data;
            this.finish(id, {status: response.status, body: summary}, failed, extra);
            return result;
          }}); } catch { /* frozen custom transports retain status-only logs */ }
        }
        return response;
      } catch (error) { this.finish(id, error, true, extra); throw error; }
    };
  }
}

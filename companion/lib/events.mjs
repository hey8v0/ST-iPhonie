// In-process EventBus + Server-Sent Events (SSE) broadcaster.
// Enables real-time push from future modules (proactive char messages, phone notifications, game rooms, update notices).

export function createEventBus() {
  const listeners = new Map();
  const sseClients = new Set();
  let heartbeat = null;

  function ensureHeartbeat() {
    if (heartbeat || !sseClients.size) return;
    heartbeat = setInterval(() => {
      for (const client of [...sseClients]) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          removeClient(client);
        }
      }
      if (!sseClients.size && heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    }, 25000);
    heartbeat.unref?.();
  }

  function removeClient(client) {
    if (!sseClients.has(client)) return;
    sseClients.delete(client);
    try { client.cleanup?.(); } catch {}
    try { client.res.end(); } catch {}
    if (!sseClients.size && heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  }

  function on(topic, fn) {
    const set = listeners.get(topic) || new Set();
    set.add(fn);
    listeners.set(topic, set);
    return () => {
      set.delete(fn);
      if (!set.size) listeners.delete(topic);
    };
  }

  function emit(topic, payload = {}) {
    const event = { topic: String(topic || 'message'), payload, at: Date.now() };
    const set = listeners.get(event.topic);
    if (set) {
      for (const fn of [...set]) {
        try { fn(event); } catch {}
      }
    }
    const wire = `event: ${event.topic}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of [...sseClients]) {
      if (client.topics && !client.topics.has(event.topic) && !client.topics.has('*')) continue;
      try {
        client.res.write(wire);
      } catch {
        removeClient(client);
      }
    }
  }

  function attachSse(req, res, topics = null) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, at: Date.now() })}\n\n`);

    const client = {
      res,
      topics: Array.isArray(topics) && topics.length ? new Set(topics) : null,
      cleanup: null,
    };
    const onClose = () => removeClient(client);
    client.cleanup = () => {
      res.off?.('close', onClose);
      res.off?.('error', onClose);
    };
    sseClients.add(client);
    ensureHeartbeat();
    // Node 18+: req emits 'close' once the request body ends (immediately for GET), NOT when the client disconnects.
    // Listen on res ('close'/'error') so SSE streams stay alive until the client actually drops or res closes.
    res.on?.('close', onClose);
    res.on?.('error', onClose);
    return () => removeClient(client);
  }

  function dispose() {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    for (const client of [...sseClients]) {
      try { client.cleanup?.(); } catch {}
      try { client.res.end(); } catch {}
    }
    sseClients.clear();
    listeners.clear();
  }

  return { on, emit, attachSse, clientCount: () => sseClients.size, dispose };
}

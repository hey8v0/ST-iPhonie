// Lifecycle-managed background task scheduler.
// All timers registered by modules are automatically cancelled on hot-reload or server shutdown.

export function createScheduler() {
  const jobs = new Map();

  function cancel(id) {
    const job = jobs.get(id);
    if (!job) return false;
    if (job.kind === 'interval') clearInterval(job.handle);
    else clearTimeout(job.handle);
    jobs.delete(id);
    return true;
  }

  function every(id, ms, fn) {
    const key = String(id || '').trim();
    if (!key) throw new Error('Scheduler job requires an id');
    cancel(key);
    let running = false;
    const handle = setInterval(async () => {
      if (running) return;
      running = true;
      try { await fn(); } catch {}
      finally { running = false; }
    }, Math.max(1000, Number(ms) || 60000));
    handle.unref?.();
    jobs.set(key, { id: key, kind: 'interval', ms, handle, createdAt: Date.now() });
    return () => cancel(key);
  }

  function once(id, ms, fn) {
    const key = String(id || '').trim();
    if (!key) throw new Error('Scheduler job requires an id');
    cancel(key);
    const handle = setTimeout(async () => {
      jobs.delete(key);
      try { await fn(); } catch {}
    }, Math.max(0, Number(ms) || 0));
    handle.unref?.();
    jobs.set(key, { id: key, kind: 'timeout', ms, handle, createdAt: Date.now() });
    return () => cancel(key);
  }

  function list() {
    return [...jobs.values()].map(({ id, kind, ms, createdAt }) => ({ id, kind, ms, createdAt }));
  }

  function dispose() {
    for (const id of [...jobs.keys()]) cancel(id);
  }

  return { every, once, cancel, list, dispose };
}

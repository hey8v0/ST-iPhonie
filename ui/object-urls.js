// Bounded LRU object URL cache per app view. Reads share their in-flight promise;
// a read finishing after disposal must not create another browser resource.
export function objectURLs(win, {max = 160} = {}) {
  const urls = new Map(), pending = new Map(), owned = new Set();
  let closed = false;
  const make = value => {
    if (closed || !value) return '';
    if (typeof value === 'string') return value;
    if (typeof win?.URL?.createObjectURL !== 'function') return '';
    const url = win.URL.createObjectURL(value);
    if (url) owned.add(url);
    return url;
  };
  const drop = url => {
    if (!url || !owned.delete(url)) return;
    try { win?.URL?.revokeObjectURL?.(url); } catch {}
  };
  const touch = (id, url) => {
    urls.delete(id);
    urls.set(id, url);
    if (max > 0) {
      while (urls.size > max) {
        const oldestKey = urls.keys().next().value;
        const oldestUrl = urls.get(oldestKey);
        urls.delete(oldestKey);
        drop(oldestUrl);
      }
    }
    return url;
  };
  const clear = () => {
    for (const url of [...owned]) drop(url);
    owned.clear(); urls.clear(); pending.clear();
  };
  return {
    has: id => urls.has(id),
    get(id) {
      if (!urls.has(id)) return undefined;
      const url = urls.get(id);
      urls.delete(id); urls.set(id, url);
      return url;
    },
    keys: () => [...urls.keys()],
    put(id, value) {
      if (closed) return '';
      if (urls.has(id)) return this.get(id);
      return touch(id, make(value));
    },
    track: value => make(value),
    revoke(id) {
      if (!urls.has(id)) return;
      drop(urls.get(id));
      urls.delete(id);
    },
    load(id, read) {
      if (closed) return Promise.resolve('');
      if (urls.has(id)) return Promise.resolve(this.get(id));
      if (pending.has(id)) return pending.get(id);
      const work = Promise.resolve().then(read).then(value => {
        if (closed) return '';
        return touch(id, make(value));
      }).finally(() => pending.delete(id));
      pending.set(id, work);
      return work;
    },
    clear,
    dispose() { closed = true; clear(); },
  };
}

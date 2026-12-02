// One resource per key while an app is open. Reads share their in-flight promise;
// a read finishing after disposal must not create another browser resource.
export function objectURLs(win) {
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
  const clear = () => {
    for (const url of [...owned]) drop(url);
    owned.clear(); urls.clear(); pending.clear();
  };
  return {
    has: id => urls.has(id),
    get: id => urls.get(id),
    keys: () => [...urls.keys()],
    put(id, value) {
      if (closed) return '';
      if (urls.has(id)) return urls.get(id);
      const url = make(value);
      urls.set(id, url);
      return url;
    },
    track: value => make(value),
    revoke(id) {
      if (!urls.has(id)) return;
      drop(urls.get(id));
      urls.delete(id);
    },
    load(id, read) {
      if (closed) return Promise.resolve('');
      if (urls.has(id)) return Promise.resolve(urls.get(id));
      if (pending.has(id)) return pending.get(id);
      const work = Promise.resolve().then(read).then(value => {
        if (closed) return '';
        const url = make(value);
        urls.set(id, url);
        return url;
      }).finally(() => pending.delete(id));
      pending.set(id, work);
      return work;
    },
    clear,
    dispose() { closed = true; clear(); },
  };
}

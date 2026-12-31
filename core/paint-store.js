// 画画的作品, kept in this browser (IndexedDB 'st-iphonie-paint'): a list (name, size, when, a small picture) and,
// apart, each work's layers as PNG pictures — so the list opens quickly however big the works are. The phone (ui/paint.js)
// draws in it; the backend reads it for backups and 保存到酒馆. win: anything with indexedDB.
import {connectionLost, breath, IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from './idb.js';

const DB = 'st-iphonie-paint';
export function paintStore(win, {openTimeoutMs = IDB_OPEN_TIMEOUT_MS, txTimeoutMs = IDB_TX_TIMEOUT_MS} = {}) {
  let activeDb = null, opening = null, closed = false;
  const open = () => {
    if (closed) return Promise.reject(Object.assign(Error('画画的存储已关闭'), {code: 'CLOSED'}));
    if (activeDb) return Promise.resolve(activeDb);
    if (!win?.indexedDB?.open) return Promise.reject(Error('当前环境不支持画画的存储'));
    if (!opening) {
      let abandoned = false;
      const rawOpen = new Promise((resolve, reject) => {
        let req;
        try { req = win.indexedDB.open(DB, 1); } catch (e) { reject(e || Error('打不开画画的存储')); return; }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('works')) db.createObjectStore('works', {keyPath: 'id'});
          if (!db.objectStoreNames.contains('layers')) db.createObjectStore('layers', {keyPath: 'id'});
        };
        req.onsuccess = () => {
          const db = req.result;
          if (abandoned || closed) { try { db.close(); } catch {} reject(Object.assign(Error('画画的存储已关闭'), {code: 'CLOSED'})); return; }
          activeDb = db;
          db.onversionchange = () => { try { db.close(); } catch {} if (activeDb === db) activeDb = null; };
          db.onclose = () => { if (activeDb === db) activeDb = null; };
          resolve(db);
        };
        req.onerror = () => reject(req.error || Error('打不开画画的存储'));
        req.onblocked = () => { abandoned = true; reject(Object.assign(Error('另一个页面占用了画画的存储，请关闭旧页面后重试'), {code: 'STORAGE_BLOCKED'})); };
      });
      const pending = withIdbTimeout(rawOpen, openTimeoutMs, {
        label: '画画的存储',
        onTimeout: () => { abandoned = true; if (opening === pending) opening = null; },
        onLate: db => { try { db?.close?.(); } catch {} },
      }).finally(() => { if (opening === pending) opening = null; });
      opening = pending;
    }
    return opening;
  };
  const tx = async (names, mode, fn, timeoutMs = txTimeoutMs, again = true) => {
    const db = await open();
    try {
      const txHolder = {tx: null};
      const txPromise = new Promise((resolve, reject) => {
        let t;
        const out = {value: undefined};
        try { t = db.transaction(names, mode); txHolder.tx = t; } catch (error) { reject(error); return; }
        t.oncomplete = () => resolve(out.value);
        t.onerror = t.onabort = () => reject(t.error || Error('画画的存储出错了'));
        fn(t, out);
      });
      return await withIdbTimeout(txPromise, timeoutMs, {
        label: '画画的存储',
        onTimeout: () => {
          try { txHolder.tx?.abort?.(); } catch {}
          if (activeDb === db) { try { db.close(); } catch {} activeDb = null; }
        },
      });
    } catch (error) {
      if (closed || !connectionLost(error)) throw error;
      if (activeDb === db) { try { db.close(); } catch {} activeDb = null; }
      if (again) { await breath(); return tx(names, mode, fn, timeoutMs, false); }
      throw error;
    }
  };
  return {
    /** The works, newest first: {id, name, width, height, updatedAt, thumb (Blob)}. */
    list: () => tx(['works'], 'readonly', (t, out) => { const r = t.objectStore('works').getAll(); r.onsuccess = () => { out.value = r.result.sort((a, b) => b.updatedAt - a.updatedAt); }; }),
    /** A work with its layers ({id, name, opacity, visible, blob}), or null. */
    get: id => tx(['works', 'layers'], 'readonly', (t, out) => {
      const w = t.objectStore('works').get(id), l = t.objectStore('layers').get(id);
      l.onsuccess = () => { out.value = w.result ? {...w.result, layers: l.result?.layers || []} : null; };
    }),
    /** Every work with its layers. */
    all: () => tx(['works', 'layers'], 'readonly', (t, out) => {
      const w = t.objectStore('works').getAll(), l = t.objectStore('layers').getAll();
      l.onsuccess = () => { const layers = new Map(l.result.map(row => [row.id, row.layers])); out.value = w.result.map(work => ({...work, layers: layers.get(work.id) || []})); };
    }, Math.max(txTimeoutMs, 60000)),
    /**
     * Puts works back: those with layers whole, the others (the entry only) over what is there. replace: the others go.
     * merge(current entries): makes the list inside the transaction, for 保存到酒馆. skip(entry): an entry left out of all this.
     */
    importWorks: (rows, {replace = false, merge, skip = () => false} = {}) => tx(['works', 'layers'], 'readwrite', (t, out) => {
      const works = t.objectStore('works'), layers = t.objectStore('layers'), read = works.getAll();
      read.onsuccess = () => {
        const current = read.result.filter(entry => !skip(entry)), whole = new Map(rows.filter(row => Array.isArray(row.layers)).map(row => [row.id, row]));
        const list = merge ? merge(current) : replace ? rows : [...current.filter(entry => !rows.some(row => row.id === entry.id)), ...rows];
        const kept = new Set(list.map(row => row.id));
        if (merge || replace) for (const entry of current) if (!kept.has(entry.id)) { works.delete(entry.id); layers.delete(entry.id); }
        for (const row of list) {
          const {layers: own, blob, ...entry} = whole.get(row.id) ? {...row, ...whole.get(row.id)} : row;
          works.put(entry);
          if (own) layers.put({id: row.id, layers: own});
        }
        out.value = list.length;
      };
    }, Math.max(txTimeoutMs, 60000)),
    /** Keeps a work: its entry and its layers. */
    put: work => tx(['works', 'layers'], 'readwrite', t => {
      const {layers, ...fields} = work, entry = {...fields, bytes: layers.reduce((n, layer) => n + (layer.blob?.size || 0), 0)};
      t.objectStore('works').put(entry);
      t.objectStore('layers').put({id: work.id, layers});
    }, Math.max(txTimeoutMs, 30000)),
    rename: (id, name) => tx(['works'], 'readwrite', t => { const s = t.objectStore('works'), r = s.get(id); r.onsuccess = () => { if (r.result) s.put({...r.result, name, updatedAt: Math.max(Date.now(), (r.result.updatedAt || 0) + 1)}); }; }),
    remove: id => tx(['works', 'layers'], 'readwrite', t => { t.objectStore('works').delete(id); t.objectStore('layers').delete(id); }),
    close: async () => { closed = true; const db = activeDb || await opening?.catch(() => null); try { db?.close?.(); } catch {} activeDb = null; opening = null; },
  };
}

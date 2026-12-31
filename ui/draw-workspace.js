/** The last drawing workspace belongs to this browser, like the local painting gallery. */
import {IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from '../core/idb.js';

export function drawWorkspace(win, scope = 'default') {
  let activeDb = null, opening = null, closed = false, savedAt = 0;
  const key = 'st-iphonie-draw-draft:' + scope;
  function open() {
    if (closed || !win?.indexedDB?.open) return Promise.resolve(null);
    if (activeDb) return Promise.resolve(activeDb);
    if (!opening) {
      let abandoned = false;
      const raw = new Promise((resolve, reject) => {
        let request;
        try { request = win.indexedDB.open('st-iphonie-draw-workspace', 1); } catch (e) { reject(e); return; }
        request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('draft')) request.result.createObjectStore('draft'); };
        request.onsuccess = () => {
          const db = request.result;
          if (abandoned || closed) { try { db.close(); } catch {} resolve(null); return; }
          activeDb = db;
          db.onversionchange = () => { try { db.close(); } catch {} if (activeDb === db) activeDb = null; };
          db.onclose = () => { if (activeDb === db) activeDb = null; };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => { abandoned = true; reject(Error('绘图草稿存储被占用')); };
      });
      const pending = withIdbTimeout(raw, IDB_OPEN_TIMEOUT_MS, {
        label: '绘图草稿存储',
        onTimeout: () => { abandoned = true; if (opening === pending) opening = null; },
        onLate: db => { try { db?.close?.(); } catch {} },
      }).finally(() => { if (opening === pending) opening = null; });
      opening = pending;
    }
    return opening;
  }
  async function use(mode, operation) {
    const db = await open();
    if (!db) return null;
    const txHolder = {tx: null};
    const promise = new Promise((resolve, reject) => {
      let transaction, request;
      try {
        transaction = db.transaction('draft', mode);
        txHolder.tx = transaction;
        request = operation(transaction.objectStore('draft'));
      } catch (error) {
        if (activeDb === db) { try { db.close(); } catch {} activeDb = null; }
        reject(error);
        return;
      }
      transaction.oncomplete = () => resolve(request?.result ?? null);
      transaction.onabort = () => reject(transaction.error);
    });
    return withIdbTimeout(promise, IDB_TX_TIMEOUT_MS, {
      label: '绘图草稿存储',
      onTimeout: () => {
        try { txHolder.tx?.abort?.(); } catch {}
        if (activeDb === db) { try { db.close(); } catch {} activeDb = null; }
      },
    });
  }
  return {
    async read() {
      let latest = null;
      try { latest = JSON.parse(win.localStorage.getItem(key) || 'null'); } catch { /* storage may be disabled */ }
      const stored = await use('readonly', store => store.get(scope)).catch(() => null);
      savedAt = Math.max(latest?.savedAt || 0, stored?.savedAt || 0);
      return latest && (latest.savedAt > (stored?.savedAt || 0)) ? {...latest, refs: stored?.refs} : stored;
    },
    write({refs, ...draft}) {
      savedAt = Math.max(Date.now(), savedAt + 1);
      const latest = {...draft, savedAt};
      // Write text and album IDs synchronously so reloading during an IndexedDB write also keeps the latest draft.
      try { win.localStorage.setItem(key, JSON.stringify(latest)); } catch { /* the full draft still goes to IndexedDB */ }
      return use('readwrite', store => store.put({...latest, refs}, scope));
    },
    close: () => { closed = true; if (activeDb) { try { activeDb.close(); } catch {} activeDb = null; } return opening?.then(db => { try { db?.close?.(); } catch {} }, () => {}); }
  };
}

import {sha256Hex} from './hash.js';
import {connectionLost, IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from './idb.js';

// The most it keeps (the oldest go first) when not told: core/storage-budget.js gives the share of this browser.
const MAX_BYTES = 200 * 1024 * 1024;
export async function requestHash(request) {
 // A Fish line is the same audio straight or through a relay: the address is left out, so switching keeps the cache.
 if (request?.engine === 'fish' && typeof request.url === 'string') {
  const {official, headers, viaTavern, ...rest} = request;
  // A take paid for with subscription credits is not the take paid for with the API, so the channel tells them apart:
  // otherwise switching the channel would still play the audio made the other way, and hide what the new channel does.
  // The API's own key is left exactly as it was, so audio already cached for it stays found.
  if (rest.channel === 'api') delete rest.channel;
  request = {...rest, url: 'https://api.fish.audio/compat/v1/audio/speech', body: official?.body ?? request.body};
 }
 return sha256Hex(JSON.stringify(request));
}
// Version 2 keeps each line's size and time in a small store of its own ('meta', no audio in it) and each account's
// total in 'sums'. Version 1 read every cached line, audio and all, to find the oldest whenever a new line was saved:
// with a few thousand lines that took seconds and held up the next line's playback while it ran.
const STORES = ['audio', 'meta', 'sums'];
const metaOf = row => ({id: row.id, key: row.key, scope: row.scope, at: Number.isFinite(row.at) ? row.at : 0, size: row.size || row.blob?.size || 0, metadata: row.metadata || {}});
// An account's {bytes, count}: its sums row, or added up from 'meta' when there is none yet.
function readSum(s, scope, then) {
 const sum = s.sums.get(scope);
 sum.onsuccess = () => {
  if (sum.result) { then(sum.result); return; }
  const rows = s.meta.index('scope').getAll(scope);
  rows.onsuccess = () => then({scope, bytes: rows.result.reduce((n, row) => n + row.size, 0), count: rows.result.length});
 };
}
export class AudioCache {
 constructor(scope, notify = () => {}, factory = globalThis.indexedDB, {limit = async () => MAX_BYTES, keep = () => {}, mirror = null, openTimeoutMs = IDB_OPEN_TIMEOUT_MS, txTimeoutMs = IDB_TX_TIMEOUT_MS} = {}) { Object.assign(this, { scope, notify, factory, limit, keep, mirror, openTimeoutMs, txTimeoutMs, epoch: 0, db: null, failed: false, closed: false, lastOpenError: null, _keys: null, _keysLoad: null }); }
 async room() { try { const n = await this.limit(); return Number.isFinite(n) && n > 0 ? n : MAX_BYTES; } catch { return MAX_BYTES; } }
 async open() {
  if (this.failed || this.closed) return null;
  if (!this.factory?.open) { this.failed = true; if (!this.closed) this.notify('本机无法保存语音缓存；仍可生成和播放'); return null; }
  if (!this.db) {
   let settled = false;
   const rawOpen = new Promise((resolve, reject) => {
    let request;
    try { request = this.factory.open('st-tts-audio-v1', 2); } catch (error) { reject(error); return; }
    const fail = error => { if (!settled) { settled = true; reject(error); } };
    request.onupgradeneeded = event => {
     const db = request.result, tx = request.transaction;
     const audio = db.objectStoreNames.contains('audio') ? tx.objectStore('audio') : db.createObjectStore('audio', { keyPath: 'id' });
     if (db.objectStoreNames.contains('meta')) return;
     const meta = db.createObjectStore('meta', { keyPath: 'id' }), sums = db.createObjectStore('sums', { keyPath: 'scope' });
     meta.createIndex('at', 'at'); meta.createIndex('scope', 'scope');
     if (!event.oldVersion) return;
     // From version 1: every line's size and time, once (the only time the audio itself is read through).
     const totals = new Map(), cursor = audio.openCursor();
     cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c) { for (const [scope, t] of totals) sums.put({scope, ...t}); return; }
      const row = c.value;
      if (typeof row?.scope === 'string' && typeof row.id === 'string') {
       const m = metaOf(row), t = totals.get(m.scope) || {bytes: 0, count: 0};
       meta.put(m); t.bytes += m.size; t.count++; totals.set(m.scope, t);
      }
      c.continue();
     };
    };
    request.onsuccess = () => {
     if (settled || this.closed) { request.result.close(); if (!settled) { settled = true; resolve(null); } return; }
     settled = true; const db = request.result; db.onversionchange = () => db.close(); db.onclose = () => { this.db = null; this._keys = null; this._keysLoad = null; }; resolve(db);
    };
    request.onerror = () => fail(request.error);
    request.onblocked = () => fail(Error('缓存正在被另一个页面使用'));
   });
   const pending = withIdbTimeout(rawOpen, this.openTimeoutMs, {
    label: '语音缓存',
    onTimeout: () => { settled = true; if (this.db === pending) this.db = null; },
    onLate: db => { try { db?.close?.(); } catch {} },
   }).catch(error => {
    this.lastOpenError = error;
    if (error?.code === 'STORAGE_TIMEOUT') {
     // Transient hang: clear in-flight promise so a later call can cleanly retry once IndexedDB recovers.
     if (this.db === pending) this.db = null;
     return null;
    }
    this.failed = true;
    if (!this.closed) this.notify('本机无法保存语音缓存；仍可生成和播放');
    return null;
   });
   this.db = pending;
  }
  return this.db;
 }
 // A dropped connection (iPhone Safari after the page sat in the background) is reopened once; nothing was written.
 // action gets the stores {audio, meta, sums}.
 async transaction(mode, action, again = true) {
  const db = await this.open(); if (!db) return null;
  try {
   let tx;
   const txPromise = new Promise((resolve, reject) => {
    tx = db.transaction(STORES, mode); let value;
    try { value = action(Object.fromEntries(STORES.map(name => [name, tx.objectStore(name)]))); } catch (error) { tx.abort(); reject(error); return; }
    tx.oncomplete = () => resolve(value && typeof value === 'object' && 'onsuccess' in value ? value.result : value);
    tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || Error('缓存操作中止'));
   });
   return await withIdbTimeout(txPromise, this.txTimeoutMs, {
    label: '语音缓存',
    onTimeout: () => {
     try { tx?.abort?.(); } catch {}
     const cur = this.db;
     if (cur) Promise.resolve(cur).then(opened => { if (opened === db) { try { db.close(); } catch {} this.db = null; } }, () => {});
    },
   });
  } catch (error) {
   if (!again || this.closed || !connectionLost(error)) throw error;
   if (await this.db === db) { try { db.close(); } catch {} this.db = null; }
   return this.transaction(mode, action, false);
  }
 }
 id(key) { return this.scope + ':' + key; }
 async _loadKeys() {
  if (this._keys) return this._keys;
  if (this._keysLoad) return this._keysLoad;
  const epoch = this.epoch;
  this._keysLoad = this.transaction('readonly', s => s.meta.index('scope').getAllKeys(this.scope))
   .then(list => {
    const set = new Set(Array.isArray(list) ? list : []);
    if (!this.closed && epoch === this.epoch) this._keys = set;
    return set;
   })
   .catch(() => null)
   .finally(() => { this._keysLoad = null; });
  return this._keysLoad;
 }
 async getRecord(key) { try { return await this.transaction('readonly', s => s.audio.get(this.id(key))) || null; } catch { return null; } }
 async get(key) {
  const row = await this.getRecord(key);
  if (row?.blob instanceof Blob && row.blob.size) return row.blob;
  if (this.mirror?.get) {
   try {
    const recovered = await this.mirror.get(key);
    if (recovered instanceof Blob && recovered.size) {
     this.put(key, recovered, this.epoch, { recoveredFromCompanion: true }, { skipMirror: true }).catch(() => {});
     return recovered;
    }
   } catch { /* mirror offline */ }
  }
  return null;
 }
 async has(key) {
  if (this.failed || this.closed) return false;
  const id = this.id(key);
  if (this._keys) return this._keys.has(id);
  const keys = await this._loadKeys();
  if (keys) return keys.has(id);
  try { return Boolean(await this.transaction('readonly', s => s.meta.getKey(id))); } catch { return false; }
 }
 async put(key, blob, epoch = this.epoch, metadata = {}, { skipMirror = false } = {}) {
  if (epoch !== this.epoch || !(blob instanceof Blob) || !blob.size) return;
  if (!skipMirror && this.mirror?.put) {
   Promise.resolve(this.mirror.put(key, blob, metadata)).catch(() => {});
  }
  const max = await this.room(); this.keep();
  if (blob.size > max) return;
  const evicted = [];
  let saved = false;
  try { await this.transaction('readwrite', s => {
   if (epoch !== this.epoch) return;
   const id = this.id(key), row = { id, key, scope: this.scope, at: Date.now(), size: blob.size, metadata: structuredClone(metadata) };
   readSum(s, this.scope, sum => {
    const was = s.meta.get(id);
    was.onsuccess = () => {
     if (epoch !== this.epoch) return;
     let bytes = sum.bytes - (was.result?.size || 0) + blob.size, count = sum.count + (was.result ? 0 : 1);
     const write = () => { s.audio.put({...row, blob}); s.meta.put(row); s.sums.put({scope: this.scope, bytes, count}); saved = true; };
     if (bytes <= max) { write(); return; }
     // Over the limit: this account's oldest lines go, down to nine tenths of it, so the next ones need no clearing.
     const goal = max * .9, cursor = s.meta.index('at').openCursor();
     cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c || bytes <= goal) { write(); return; }
      const old = c.value;
      if (old.scope === this.scope && old.id !== id) { bytes -= old.size; count--; s.audio.delete(old.id); c.delete(); evicted.push(old.id); }
      c.continue();
     };
    };
   });
  });
  if (saved && this._keys) {
   for (const oldId of evicted) this._keys.delete(oldId);
   this._keys.add(this.id(key));
  }
  } catch { this.notify('语音已生成，但本机缓存未能保存'); }
 }
 async list() {
  const rows = await this.transaction('readonly', s => s.meta.index('scope').getAll(this.scope)).catch(() => null);
  return (rows || []).sort((a,b) => b.at-a.at).map(row => ({key:row.key || row.id.slice(this.scope.length+1),at:row.at,bytes:row.size,metadata:structuredClone(row.metadata || {})}));
 }
 async stats() {
  const out = {count: 0, bytes: 0};
  await this.transaction('readonly', s => readSum(s, this.scope, sum => { out.count = sum.count; out.bytes = sum.bytes; })).catch(() => null);
  return {...out, limit: await this.room(), available: !this.failed && !this.closed};
 }
 async remove(key) {
  this.epoch++; if(!await this.open()) throw Error('无法访问本机语音缓存');
  await this.transaction('readwrite', s => readSum(s, this.scope, sum => {
   const id = this.id(key), was = s.meta.get(id);
   was.onsuccess = () => {
    s.audio.delete(id);
    if (!was.result) return;
    s.meta.delete(id); s.sums.put({scope: this.scope, bytes: Math.max(0, sum.bytes - was.result.size), count: Math.max(0, sum.count - 1)});
   };
  }));
  this._keys?.delete(this.id(key));
 }
 async clear() {
  this.epoch++; if(!await this.open()) throw Error('无法访问本机语音缓存');
  await this.transaction('readwrite', s => {
   const ids = s.meta.index('scope').getAllKeys(this.scope);
   ids.onsuccess = () => { for (const id of ids.result) { s.audio.delete(id); s.meta.delete(id); } s.sums.put({scope: this.scope, bytes: 0, count: 0}); };
  });
  this._keys = new Set();
 }
 async close() {
  if (this.closed) return this.closing;
  this.closed = true; this.epoch++; this._keys = null; this._keysLoad = null;
  this.closing = (async () => { const db = await this.db; db?.close(); this.db = null; })();
  return this.closing;
 }
}

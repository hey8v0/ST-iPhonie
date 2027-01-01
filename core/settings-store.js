// Independent dual-storage for ST-iPhonie settings:
//   1. Browser/WebView IndexedDB (`st-iphonie-settings-v1`), scoped per SillyTavern account with a `'latest'` recovery slot.
//   2. Tavern user folder (`data/<user>/user/files/st-iphonie-settings.json`), via the tavern's file API.
//
// Why:
// - Keeps ST-iPhonie styles, presets, workflows, routes, and settings out of SillyTavern's monolithic `settings.json`,
//   so third-party `settings.json` cleaners and browser cache wipes cannot wipe user configurations.
// - Avoids calling `saveSettingsDebounced()` on every edit once independent persistence is proven active, preventing
//   Android WebView renderer OOM/SIGSEGV crashes when other plugins have bloated `settings.json` to tens of megabytes.
// - Falls back transparently to legacy `extensionSettings.stTtsDialogue` + `saveSettingsDebounced()` when neither
//   IndexedDB nor the tavern file upload endpoint is available.
import {connectionLost, lostError, breath, IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from './idb.js';

export const SETTINGS_FILE = 'st-iphonie-settings.json';
export const SETTINGS_DB = 'st-iphonie-settings-v1';
export const SETTINGS_FORMAT = 1;
const STORE_NAME = 'snapshots';
const LATEST_KEY = 'latest';
const scopeKey = scope => `scope:${String(scope || '').trim()}`;

export function isSettingsStub(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && value.__external === SETTINGS_FILE
    && !Array.isArray(value.routes)
    && !Array.isArray(value.presets),
  );
}

export function isLegacyFullSettings(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && !isSettingsStub(value)
    && (Array.isArray(value.routes) || Array.isArray(value.presets) || Boolean(value.draw) || Boolean(value.connections)),
  );
}

export function settingsStub({savedAt = Date.now(), scope = ''} = {}) {
  const cleanScope = String(scope || '').trim();
  return {
    __external: SETTINGS_FILE,
    format: SETTINGS_FORMAT,
    savedAt: Number.isFinite(Number(savedAt)) ? Number(savedAt) : Date.now(),
    ...(cleanScope ? {scope: cleanScope} : {}),
  };
}

/**
 * Keeps full live settings readable in memory on `ctx.extensionSettings[NAMESPACE]` while serializing
 * only the tiny external pointer stub whenever SillyTavern calls `JSON.stringify(extensionSettings)`.
 */
export function createExternalSettingsView(settings, meta = {}) {
  const view = structuredClone(settings);
  const stub = settingsStub({savedAt: meta.savedAt, scope: meta.scope ?? settings?.scope ?? ''});
  Object.defineProperty(view, 'toJSON', {
    value: () => stub,
    enumerable: false,
    configurable: true,
  });
  return view;
}

export function parseSettingsEnvelope(raw) {
  let doc = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return null;
    try { doc = JSON.parse(raw); } catch { return null; }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  if (doc.app !== 'ST-iPhonie' || doc.kind !== 'settings') return null;
  if (!doc.settings || typeof doc.settings !== 'object' || Array.isArray(doc.settings)) return null;
  if (!Array.isArray(doc.settings.routes) && !Array.isArray(doc.settings.presets)) return null;
  const savedAt = Number(doc.savedAt);
  return {
    app: 'ST-iPhonie',
    kind: 'settings',
    format: Number(doc.format) || SETTINGS_FORMAT,
    savedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : 0,
    scope: String(doc.scope || doc.settings.scope || '').trim(),
    settings: structuredClone(doc.settings),
  };
}

export function buildSettingsEnvelope(settings, {savedAt = Date.now(), migratedFromLegacy = false} = {}) {
  const copy = structuredClone(settings);
  const scope = String(copy?.scope || '').trim();
  return {
    app: 'ST-iPhonie',
    kind: 'settings',
    format: SETTINGS_FORMAT,
    savedAt: Number.isFinite(Number(savedAt)) && Number(savedAt) > 0 ? Number(savedAt) : Date.now(),
    scope,
    ...(migratedFromLegacy ? {migratedFromLegacy: true} : {}),
    settings: copy,
  };
}

const fail = (message, code = 'STORAGE') => Object.assign(new Error(message), {code});

export class SettingsStore {
  #factory; #name; #openTimeoutMs; #txTimeoutMs; #db = null; #opening = null; #closed = false;
  constructor({indexedDB = globalThis.indexedDB, database = SETTINGS_DB, openTimeoutMs = Math.min(2500, IDB_OPEN_TIMEOUT_MS), txTimeoutMs = Math.min(3500, IDB_TX_TIMEOUT_MS)} = {}) {
    this.#factory = indexedDB;
    this.#name = database;
    this.#openTimeoutMs = openTimeoutMs;
    this.#txTimeoutMs = txTimeoutMs;
  }

  async #open() {
    if (this.#closed) throw fail('已关闭', 'CLOSED');
    if (this.#db) return this.#db;
    if (!this.#factory?.open) throw fail('浏览器不支持本地保存', 'STORAGE_UNAVAILABLE');
    if (!this.#opening) {
      let abandoned = false;
      const rawOpen = new Promise((resolve, reject) => {
        let req;
        try { req = this.#factory.open(this.#name, 1); }
        catch { reject(fail('无法打开本地设置库', 'STORAGE_UNAVAILABLE')); return; }
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE_NAME)) {
            req.result.createObjectStore(STORE_NAME, {keyPath: 'key'});
          }
        };
        req.onerror = () => reject(fail('无法打开本地设置库', 'STORAGE_UNAVAILABLE'));
        req.onblocked = () => { abandoned = true; reject(fail('本地设置库被占用', 'STORAGE_BLOCKED')); };
        req.onsuccess = () => {
          if (abandoned || this.#closed) { req.result.close(); reject(fail('已关闭', 'CLOSED')); return; }
          this.#db = req.result;
          const db = this.#db;
          db.onversionchange = () => { db.close(); if (this.#db === db) this.#db = null; };
          db.onclose = () => { if (this.#db === db) this.#db = null; };
          resolve(db);
        };
      });
      const pending = withIdbTimeout(rawOpen, this.#openTimeoutMs, {
        label: '本地设置存储',
        onTimeout: () => { abandoned = true; if (this.#opening === pending) this.#opening = null; },
        onLate: db => { try { db?.close?.(); } catch {} },
      }).finally(() => { if (this.#opening === pending) this.#opening = null; });
      this.#opening = pending;
    }
    return this.#opening;
  }

  async #tx(mode, work, again = true) {
    const db = await this.#open();
    try {
      const txHolder = {tx: null};
      const txPromise = new Promise((resolve, reject) => {
        let tx, result, own;
        try { tx = db.transaction(STORE_NAME, mode); txHolder.tx = tx; }
        catch (error) { reject(this.#closed ? fail('已关闭', 'CLOSED') : lostError(error)); return; }
        const store = tx.objectStore(STORE_NAME);
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(own || (connectionLost(tx.error) ? lostError(tx.error) : fail('保存设置失败', 'STORAGE')));
        work(store, value => { result = value; }, error => { own = error; tx.abort(); });
      });
      return await withIdbTimeout(txPromise, this.#txTimeoutMs, {
        label: '本地设置存储',
        onTimeout: () => {
          try { txHolder.tx?.abort?.(); } catch {}
          if (this.#db === db) { try { db.close(); } catch {} this.#db = null; }
        },
      });
    } catch (error) {
      if (error?.code !== 'STORAGE_LOST' || this.#closed) throw error;
      if (this.#db === db) { try { db.close(); } catch {} this.#db = null; }
      if (again) { await breath(); return this.#tx(mode, work, false); }
      throw error;
    }
  }

  /** Tests whether IndexedDB can be opened on this host. */
  async probe() {
    try { await this.#open(); return true; }
    catch { return false; }
  }

  /** Reads the saved settings envelope for a specific scope, or the `'latest'` slot when scope is unknown. */
  async read(scope = '') {
    try {
      const key = String(scope || '').trim() ? scopeKey(scope) : LATEST_KEY;
      const row = await this.#tx('readonly', (store, done) => {
        const req = store.get(key);
        req.onsuccess = () => done(req.result || null);
      });
      return parseSettingsEnvelope(row?.envelope);
    } catch {
      return null;
    }
  }

  /** Persists the envelope to both the scope-specific key (for multi-account isolation) and `'latest'` (for cleaner recovery). */
  async write(envelope) {
    if (!envelope?.settings) return false;
    try {
      const clean = structuredClone(envelope);
      const scope = String(clean.scope || clean.settings?.scope || '').trim();
      await this.#tx('readwrite', (store, done) => {
        if (scope) store.put({key: scopeKey(scope), savedAt: clean.savedAt, envelope: clean});
        store.put({key: LATEST_KEY, savedAt: clean.savedAt, envelope: clean});
        done(true);
      });
      return true;
    } catch {
      return false;
    }
  }

  close() {
    this.#closed = true;
    if (this.#db) { try { this.#db.close(); } catch {} this.#db = null; }
  }
}

async function bounded(work, ms) {
  if (!(ms > 0)) return work();
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('读取超时'), {code: 'TIMEOUT'})), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Coordinates dual-storage (IndexedDB + tavern `user/files/st-iphonie-settings.json`) with seamless migration from
 * legacy `extensionSettings.stTtsDialogue` and automatic fallback when neither external target is writable.
 */
export function createSettingsPersistence({
  files = null,
  indexedDB = globalThis.indexedDB,
  database = SETTINGS_DB,
  debounceMs = 350,
  readTimeoutMs = 2500,
  writeTimeoutMs = 6000,
  now = () => Date.now(),
  onError = () => {},
} = {}) {
  const store = new SettingsStore({indexedDB, database});
  let externalActive = false;
  let idbReady = false;
  let remoteReady = false;
  let lastSavedAt = 0;
  let remoteTimer = 0;
  let pendingRemote = null;
  let remoteInFlight = null;
  let closed = false;

  const nextSavedAt = () => {
    const t = Math.max(now(), lastSavedAt + 1);
    lastSavedAt = t;
    return t;
  };

  async function readRemote() {
    if (!files?.read) return {envelope: null, reachable: false};
    try {
      const text = await bounded(() => files.read(SETTINGS_FILE), readTimeoutMs);
      if (text === null || text === undefined) return {envelope: null, reachable: true};
      return {envelope: parseSettingsEnvelope(text), reachable: true};
    } catch (error) {
      onError('read-remote', error);
      return {envelope: null, reachable: false};
    }
  }

  async function writeRemoteNow(envelope) {
    if (!files?.write || !envelope?.settings) return false;
    try {
      await bounded(() => files.write(SETTINGS_FILE, JSON.stringify(envelope)), writeTimeoutMs);
      remoteReady = true;
      externalActive = true;
      return true;
    } catch (error) {
      onError('write-remote', error);
      return false;
    }
  }

  async function flushRemote() {
    if (remoteTimer) { clearTimeout(remoteTimer); remoteTimer = 0; }
    while (pendingRemote) {
      const next = pendingRemote;
      pendingRemote = null;
      const run = writeRemoteNow(next);
      remoteInFlight = run;
      const ok = await run;
      if (remoteInFlight === run) remoteInFlight = null;
      if (!ok) return false;
    }
    if (remoteInFlight) return await remoteInFlight;
    return true;
  }

  function scheduleRemote(envelope) {
    if (!files?.write || closed) return;
    pendingRemote = envelope;
    if (remoteTimer) clearTimeout(remoteTimer);
    if (!(debounceMs > 0)) { flushRemote().catch(() => {}); return; }
    remoteTimer = setTimeout(() => {
      remoteTimer = 0;
      flushRemote().catch(() => {});
    }, debounceMs);
    remoteTimer.unref?.();
  }

  /**
   * Loads authoritative settings on startup from:
   *   1. Tavern `user/files/st-iphonie-settings.json`
   *   2. Local IndexedDB (`st-iphonie-settings-v1`)
   *   3. Legacy `ctx.extensionSettings.stTtsDialogue`
   * Returns `{settings, source, externalActive, savedAt, needsMirror}` where `needsMirror` indicates
   * whether the winning copy should be written back to external storage after backend normalization.
   */
  async function load(legacyRaw) {
    const legacyStub = isSettingsStub(legacyRaw) ? legacyRaw : null;
    const legacyFull = isLegacyFullSettings(legacyRaw) ? legacyRaw : null;
    const hintScope = String(legacyStub?.scope || legacyFull?.scope || '').trim();

    const [remoteRes, idbProbed] = await Promise.all([readRemote(), store.probe()]);
    idbReady = idbProbed;
    const remoteEnv = remoteRes.envelope;
    if (remoteEnv) remoteReady = true;

    // Multi-account isolation: if either the tavern folder (always bound to current tavern user) or legacy settings
    // tells us the active scope, read ONLY that scope from IndexedDB. Only fall back to `'latest'` when both remote
    // and legacy were wiped (e.g. cleaner deleted settings.json while offline).
    const targetScope = remoteEnv?.scope || hintScope || '';
    const localEnv = idbReady ? await store.read(targetScope) : null;

    let winner = null;
    let source = 'fresh';
    if (remoteEnv && localEnv) {
      if (localEnv.savedAt > remoteEnv.savedAt) { winner = localEnv; source = 'idb'; }
      else { winner = remoteEnv; source = 'remote'; }
    } else if (remoteEnv) {
      winner = remoteEnv; source = 'remote';
    } else if (localEnv) {
      winner = localEnv; source = 'idb';
    }

    if (winner) {
      lastSavedAt = Math.max(lastSavedAt, winner.savedAt);
      externalActive = true;
      const missingOrStaleLocal = idbReady && (!localEnv || localEnv.savedAt < winner.savedAt);
      const missingOrStaleRemote = Boolean(files?.write) && (!remoteEnv || remoteEnv.savedAt < winner.savedAt);
      if (missingOrStaleLocal) store.write(winner).catch(() => {});
      if (missingOrStaleRemote) scheduleRemote(winner);
      return {
        settings: structuredClone(winner.settings),
        source,
        externalActive: true,
        savedAt: winner.savedAt,
        needsMirror: false,
      };
    }

    if (legacyFull) {
      return {
        settings: structuredClone(legacyFull),
        source: 'legacy',
        externalActive: idbReady,
        savedAt: 0,
        needsMirror: Boolean(idbReady || (files?.write && remoteRes.reachable)),
      };
    }

    return {
      settings: undefined,
      source: 'fresh',
      externalActive: idbReady,
      savedAt: 0,
      needsMirror: Boolean(idbReady || (files?.write && remoteRes.reachable)),
    };
  }

  /**
   * Mirrors normalized settings right after startup (used for first-time migration from `settings.json` or fresh boot).
   * Returns `{ok, savedAt, externalActive}`. Only flips `externalActive = true` when at least one external store
   * actually confirms a write!
   */
  async function mirrorInitial(settings, {migratedFromLegacy = false} = {}) {
    if (closed || !settings) return {ok: false, savedAt: 0, externalActive};
    const envelope = buildSettingsEnvelope(settings, {savedAt: nextSavedAt(), migratedFromLegacy});
    if (idbReady) {
      const idbOk = await store.write(envelope);
      if (idbOk) {
        idbReady = true;
        externalActive = true;
        if (files?.write) scheduleRemote(envelope);
        return {ok: true, savedAt: envelope.savedAt, externalActive: true};
      }
      idbReady = false;
    }
    const remoteOk = files?.write ? await writeRemoteNow(envelope) : false;
    if (remoteOk) { remoteReady = true; externalActive = true; }
    return {ok: remoteOk, savedAt: envelope.savedAt, externalActive};
  }

  /**
   * Saves updated settings to both IndexedDB (immediately) and tavern `user/files/st-iphonie-settings.json` (debounced).
   * If BOTH targets fail, invokes `onFallback(settings)` so the host can persist via legacy `saveSettingsDebounced()`.
   */
  function save(settings, {immediate = false, onFallback = null} = {}) {
    if (closed || !settings) return {savedAt: 0, external: false};
    const envelope = buildSettingsEnvelope(settings, {savedAt: nextSavedAt()});
    const idbAttempt = idbReady || Boolean(indexedDB?.open)
      ? store.write(envelope).catch(() => false)
      : Promise.resolve(false);

    if (immediate) {
      const remoteAttempt = files?.write ? writeRemoteNow(envelope) : Promise.resolve(false);
      Promise.all([idbAttempt, remoteAttempt]).then(([idbOk, remoteOk]) => {
        if (idbOk) idbReady = true;
        if (remoteOk) remoteReady = true;
        if (idbOk || remoteOk) externalActive = true;
        else {
          externalActive = false;
          onFallback?.(settings);
        }
      });
    } else {
      scheduleRemote(envelope);
      idbAttempt.then(async idbOk => {
        if (idbOk) { idbReady = true; externalActive = true; return; }
        idbReady = false;
        // IDB failed on this write: flush remote immediately and fall back to legacy only if remote fails too.
        const remoteOk = files?.write ? await flushRemote() : false;
        if (remoteOk) { remoteReady = true; externalActive = true; return; }
        externalActive = false;
        onFallback?.(settings);
      });
    }
    return {savedAt: envelope.savedAt, external: externalActive};
  }

  async function flush() {
    return await flushRemote();
  }

  async function close() {
    if (closed) return;
    closed = true;
    if (remoteTimer) { clearTimeout(remoteTimer); remoteTimer = 0; }
    await flushRemote().catch(() => {});
    store.close();
  }

  return {
    load,
    mirrorInitial,
    save,
    flush,
    close,
    isExternalActive: () => externalActive,
    status: () => ({externalActive, idbReady, remoteReady, lastSavedAt, file: SETTINGS_FILE}),
  };
}

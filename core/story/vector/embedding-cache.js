import { sha256Hex, sha256Plain } from '../../hash.js';

export async function getEmbeddingCacheKey(space, text) {
    const input = JSON.stringify([space, text]);
    try { return await sha256Hex(input); }
    catch {
        return Array.from(sha256Plain(new TextEncoder().encode(input)), byte => byte.toString(16).padStart(2, '0')).join('');
    }
}

export function createEmbeddingCache(options = {}) {
    const maxEntries = Math.max(1, Number(options.maxEntries || 4096));
    const retryDelayMs = Math.max(0, Number(options.retryDelayMs ?? 30000));
    let indexedDB;
    try { indexedDB = Object.hasOwn(options, 'indexedDB') ? options.indexedDB : globalThis.indexedDB; } catch {}
    let connection = null;
    let writes = 0;
    let unavailableUntil = 0;
    const isUnavailable = () => unavailableUntil > Date.now();
    const markUnavailable = () => {
        unavailableUntil = Date.now() + retryDelayMs;
        connection = null;
    };
    function open() {
        if (!indexedDB || isUnavailable()) return Promise.resolve(null);
        if (!connection) {
            const pending = new Promise(resolve => {
                let settled = false;
                const finish = db => { if (!settled) { settled = true; clearTimeout(timer); resolve(db); } else { try { db?.close(); } catch {} } };
                const timer = setTimeout(() => {
                    if (connection === pending) connection = null;
                    markUnavailable();
                    finish(null);
                }, 1500);
                try {
                    const request = indexedDB.open('bakemono-vector-cache-v1', 1);
                    request.onupgradeneeded = () => {
                        const store = request.result.createObjectStore('embeddings', { keyPath: 'key' });
                        store.createIndex('createdAt', 'createdAt');
                    };
                    request.onsuccess = () => {
                        const db = request.result;
                        db.onversionchange = () => { try { db.close(); } catch {} markUnavailable(); };
                        db.onclose = () => { if (connection === pending) connection = null; };
                        unavailableUntil = 0;
                        finish(db);
                    };
                    request.onerror = request.onblocked = () => {
                        if (connection === pending) connection = null;
                        markUnavailable();
                        finish(null);
                    };
                } catch {
                    if (connection === pending) connection = null;
                    markUnavailable();
                    finish(null);
                }
            });
            connection = pending;
        }
        return connection;
    }
    async function transact(mode, operation) {
        const db = await open();
        if (!db) return null;
        return new Promise(resolve => {
            let result = null, settled = false, tx;
            const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
            const timer = setTimeout(() => {
                markUnavailable();
                try { tx?.abort(); } catch {}
                finish(null);
            }, 1500);
            try {
                tx = db.transaction('embeddings', mode);
                const request = operation(tx.objectStore('embeddings'));
                if (request) request.onsuccess = () => { result = request.result; };
                tx.oncomplete = () => finish(result ?? true);
                tx.onabort = tx.onerror = () => finish(null);
            } catch {
                connection = null;
                finish(null);
            }
        });
    }
    async function get(key) {
        const result = await transact('readonly', store => store.get(key));
        const embedding = result?.embedding;
        return Array.isArray(embedding) && embedding.length && embedding.every(Number.isFinite) ? embedding : null;
    }
    async function put(key, embedding) {
        const result = await transact('readwrite', store => {
            store.put({ key, embedding, createdAt: Date.now() });
            if (++writes % 64 === 0) {
                const count = store.count();
                count.onsuccess = () => {
                    let excess = count.result - maxEntries;
                    if (excess <= 0) return;
                    const cursor = store.index('createdAt').openCursor();
                    cursor.onsuccess = () => {
                        if (cursor.result && excess-- > 0) { cursor.result.delete(); cursor.result.continue(); }
                    };
                };
            }
        });
        return result !== null;
    }
    return { get, put };
}

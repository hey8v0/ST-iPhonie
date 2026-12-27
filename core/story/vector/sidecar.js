// Vector index persistence:
// 1. Writes immediately and silently to local IndexedDB so chat JSONL files stay tiny with zero server upload noise.
// 2. Local hash embeddings never upload to SillyTavern's /api/files/upload (and clean up any legacy uploaded files).
// 3. Remote API embeddings batch/throttle uploads to /api/files/upload (one file per SIDECAR_FLOORS floors) for cross-device
//    reuse, and automatically delete obsolete single-file v1 or unused part files via /api/files/delete.
import { encodeEmbedding, decodeEmbedding, vectorRecordsSignature as signatureOf } from './storage.js';

export const vectorRecordsSignature = records => signatureOf(records);
export const SIDECAR_FLOORS = 200;
export const DEFAULT_REMOTE_MIN_DELTA = 20;
export const DEFAULT_REMOTE_MIN_INTERVAL_MS = 15 * 60 * 1000;

// SillyTavern accepts only letters, digits, '_', '-' and '.' in upload names.
export function vectorSidecarName(chatKey, getHash, part = '') {
    const key = String(chatKey || 'chat');
    return `bakemono-vectors-${getHash(key)}${getHash([...key].reverse().join(''))}${part === '' ? '' : '-' + part}.json`;
}

const partOf = record => String(Math.floor((Number.isFinite(Number(record.messageId)) ? Number(record.messageId) : 0) / SIDECAR_FLOORS));

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
}

function normalizeServerPath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

export function collectRemoteSidecarPaths(pointer) {
    if (!pointer || typeof pointer !== 'object') return [];
    const seen = new Set();
    const add = raw => {
        const normalized = normalizeServerPath(raw);
        if (normalized) seen.add(normalized);
    };
    if (pointer.path) add(pointer.path);
    if (pointer.parts && typeof pointer.parts === 'object') {
        for (const part of Object.values(pointer.parts)) add(part?.path);
    }
    return [...seen];
}

function encodeRecords(records = []) {
    return records.map(record => {
        if (record?.embeddingFormat === 'lexical-v1') {
            const { embedding: _drop, ...rest } = record;
            return rest;
        }
        return {
            ...record,
            embedding: typeof record.embedding === 'string' ? record.embedding : encodeEmbedding(record.embedding),
        };
    });
}

function decodeRecords(records = []) {
    return records.map(record => {
        if (record?.embeddingFormat === 'lexical-v1') {
            const { embedding: _drop, ...rest } = record;
            return rest;
        }
        return {
            ...record,
            embedding: decodeEmbedding(record.embedding),
        };
    });
}

function recordKeyMap(records = []) {
    const map = new Map();
    for (const record of records) {
        if (!record?.id) continue;
        const embTag = record.embeddingFormat === 'lexical-v1' ? 'lex' : (record.embedding?.length || 0);
        map.set(String(record.id), `${record.hash || ''}:${embTag}`);
    }
    return map;
}

function countRecordChanges(records = [], baseline = null) {
    if (!baseline || !baseline.size) return records.length;
    const current = recordKeyMap(records);
    let changes = 0;
    for (const [id, sig] of current) {
        if (baseline.get(id) !== sig) changes++;
    }
    for (const id of baseline.keys()) {
        if (!current.has(id)) changes++;
    }
    return changes;
}

export function createLocalVectorStore(options = {}) {
    const maxChats = Math.max(4, Number(options.maxChats || 64));
    const dbName = String(options.dbName || 'bakemono-vector-sidecar-v1');
    const retryDelayMs = Math.max(0, Number(options.retryDelayMs ?? 30000));
    let indexedDB;
    try { indexedDB = Object.hasOwn(options, 'indexedDB') ? options.indexedDB : globalThis.indexedDB; } catch {}
    let connection = null;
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
                    const request = indexedDB.open(dbName, 1);
                    request.onupgradeneeded = () => {
                        const db = request.result;
                        if (!db.objectStoreNames.contains('snapshots')) {
                            const store = db.createObjectStore('snapshots', { keyPath: 'key' });
                            store.createIndex('updatedAt', 'updatedAt');
                        }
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
            }, 2500);
            try {
                tx = db.transaction('snapshots', mode);
                const request = operation(tx.objectStore('snapshots'));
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
        const cleanKey = String(key || '').trim();
        if (!cleanKey) return null;
        const row = await transact('readonly', store => store.get(cleanKey));
        return row && typeof row === 'object' && Array.isArray(row.records) ? row : null;
    }

    async function put(key, payload) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey) return false;
        const ok = await transact('readwrite', store => {
            store.put({ ...payload, key: cleanKey, updatedAt: Date.now() });
            const count = store.count();
            count.onsuccess = () => {
                let excess = count.result - maxChats;
                if (excess <= 0) return;
                const cursor = store.index('updatedAt').openCursor();
                cursor.onsuccess = () => {
                    if (cursor.result && excess-- > 0) {
                        if (cursor.result.primaryKey !== cleanKey) cursor.result.delete();
                        cursor.result.continue();
                    }
                };
            };
        });
        return ok !== null;
    }

    async function remove(key) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey) return false;
        const ok = await transact('readwrite', store => store.delete(cleanKey));
        return ok !== null;
    }

    return { get, put, remove };
}

export function createVectorSidecar({
    fetchImpl = (...args) => fetch(...args),
    getHeaders = () => ({}),
    getChatKey = () => '',
    getHash,
    warn = () => {},
    indexedDB,
    localStore = null,
    remoteMinDelta = DEFAULT_REMOTE_MIN_DELTA,
    remoteMinIntervalMs = DEFAULT_REMOTE_MIN_INTERVAL_MS,
    now = () => Date.now(),
} = {}) {
    const store = localStore || createLocalVectorStore(indexedDB !== undefined ? { indexedDB } : {});
    const loading = new WeakMap();
    const remoteBaselines = new WeakMap(); // vectorMemory -> Map<recordId, hash:dim>
    const pendingSince = new WeakMap(); // vectorMemory -> timestamp ms of first unsynced remote change
    const confirmedLocal = new Map(); // chatKey -> signature verified present on THIS device's store

    async function upload(name, payload) {
        const response = await fetchImpl('/api/files/upload', {
            method: 'POST',
            headers: { ...getHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, data: toBase64(JSON.stringify(payload)) }),
        });
        if (!response.ok) throw new Error(`向量索引文件没有写入（${response.status}）`);
        const { path } = await response.json();
        if (!path) throw new Error('向量索引文件没有返回位置');
        return String(path);
    }

    async function deletePaths(paths = []) {
        const uniquePaths = [...new Set(paths.map(normalizeServerPath).filter(Boolean))];
        const deletedPaths = [];
        const failedPaths = [];
        for (const path of uniquePaths) {
            try {
                const response = await fetchImpl('/api/files/delete', {
                    method: 'POST',
                    headers: { ...getHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ path }),
                });
                if (response?.ok || response?.status === 404) deletedPaths.push(path);
                else failedPaths.push(path);
            } catch (error) {
                failedPaths.push(path);
                warn('[BakemonoMemory] old vector sidecar file could not be deleted', path, error);
            }
        }
        return { deleted: deletedPaths.length, deletedPaths, failedPaths };
    }

    async function saveLocal(vectorMemory) {
        const records = vectorMemory?.records || [];
        if (!records.length) return { saved: false, changed: false, pointer: null };
        const chatKey = String(vectorMemory.localSidecar?.key || getChatKey() || '').trim();
        if (!chatKey) return { saved: false, changed: false, pointer: null };
        const signature = vectorRecordsSignature(records);
        if (vectorMemory.localSidecar?.signature === signature && vectorMemory.localSidecar?.key === chatKey) {
            if (confirmedLocal.get(chatKey) === signature) {
                return { saved: true, changed: false, pointer: vectorMemory.localSidecar };
            }
            // Verify this device's local store actually holds the matching copy before trusting a pointer from another device.
            try {
                const existing = await store.get(chatKey);
                if (existing && existing.signature === signature && Array.isArray(existing.records)
                    && vectorRecordsSignature(decodeRecords(existing.records)) === signature) {
                    confirmedLocal.set(chatKey, signature);
                    return { saved: true, changed: false, pointer: vectorMemory.localSidecar };
                }
            } catch { /* fall through and write local copy */ }
        }
        const ok = await store.put(chatKey, {
            format: 'bakemono-vectors-local',
            version: 1,
            signature,
            count: records.length,
            records: encodeRecords(records),
        });
        if (!ok) return { saved: false, changed: false, pointer: null };
        if (vectorRecordsSignature(vectorMemory.records || []) !== signature) {
            return { saved: false, changed: false, pointer: null };
        }
        confirmedLocal.set(chatKey, signature);
        const pointerChanged = vectorMemory.localSidecar?.signature !== signature || vectorMemory.localSidecar?.key !== chatKey;
        vectorMemory.localSidecar = {
            key: chatKey,
            signature,
            count: records.length,
            savedAt: new Date(now()).toISOString(),
        };
        return { saved: true, changed: pointerChanged, pointer: vectorMemory.localSidecar };
    }

    function getPendingRemoteStatus(vectorMemory) {
        const records = vectorMemory?.records || [];
        if (!records.length) return { pending: false, changedCount: 0, waitMs: 0 };
        const signature = vectorRecordsSignature(records);
        if (vectorMemory.sidecar?.signature === signature) {
            pendingSince.delete(vectorMemory);
            return { pending: false, changedCount: 0, waitMs: 0 };
        }
        const baseline = remoteBaselines.get(vectorMemory) || null;
        const changedCount = baseline
            ? countRecordChanges(records, baseline)
            : Math.abs(records.length - Number(vectorMemory.sidecar?.count || 0)) || records.length;
        const firstPending = pendingSince.get(vectorMemory) || now();
        if (!pendingSince.has(vectorMemory)) pendingSince.set(vectorMemory, firstPending);
        const elapsed = Math.max(0, now() - firstPending);
        const waitMs = Math.max(0, remoteMinIntervalMs - elapsed);
        return {
            pending: true,
            changedCount,
            due: changedCount >= remoteMinDelta || elapsed >= remoteMinIntervalMs,
            waitMs,
        };
    }

    async function cleanupRemote(vectorMemory) {
        const pointer = vectorMemory?.sidecar;
        const paths = collectRemoteSidecarPaths(pointer);
        const hadPointer = Boolean(pointer);
        if (!paths.length) {
            if (hadPointer) delete vectorMemory.sidecar;
            remoteBaselines.delete(vectorMemory);
            pendingSince.delete(vectorMemory);
            return { removed: 0, failed: 0, changed: hadPointer };
        }
        const { deleted, failedPaths } = await deletePaths(paths);
        if (!failedPaths.length) {
            delete vectorMemory.sidecar;
            remoteBaselines.delete(vectorMemory);
            pendingSince.delete(vectorMemory);
            return { removed: deleted, failed: 0, changed: true };
        }
        // Keep only the paths that failed to delete so a later cleanup pass can retry them.
        const failedSet = new Set(failedPaths);
        const retained = {};
        if (pointer?.parts && typeof pointer.parts === 'object') {
            for (const [key, part] of Object.entries(pointer.parts)) {
                if (failedSet.has(normalizeServerPath(part?.path))) retained[key] = part;
            }
        }
        const retainedSingle = failedSet.has(normalizeServerPath(pointer?.path)) ? pointer.path : '';
        if (Object.keys(retained).length || retainedSingle) {
            vectorMemory.sidecar = {
                ...(pointer || {}),
                ...(retainedSingle ? { path: retainedSingle } : {}),
                ...(Object.keys(retained).length ? { parts: retained } : {}),
            };
            if (!retainedSingle) delete vectorMemory.sidecar.path;
            if (!Object.keys(retained).length) delete vectorMemory.sidecar.parts;
        }
        return { removed: deleted, failed: failedPaths.length, changed: deleted > 0 };
    }

    async function clear(vectorMemory) {
        const localKey = String(vectorMemory?.localSidecar?.key || getChatKey() || '').trim();
        let changed = false;
        if (localKey) {
            confirmedLocal.delete(localKey);
            await store.remove(localKey);
        }
        if (vectorMemory?.localSidecar) {
            delete vectorMemory.localSidecar;
            changed = true;
        }
        const remote = await cleanupRemote(vectorMemory);
        return { removed: remote.removed, failed: remote.failed || 0, changed: changed || remote.changed };
    }

    async function save(vectorMemory, { remoteEnabled = true, forceRemote = false, allowEmptyCleanup = false } = {}) {
        const records = vectorMemory?.records || [];
        if (!records.length) {
            if (allowEmptyCleanup && (vectorMemory?.sidecar || vectorMemory?.localSidecar)) {
                const cleaned = await clear(vectorMemory);
                return { sidecar: null, localSidecar: null, uploaded: false, changed: cleaned.changed, cleanedRemote: cleaned.removed, waitMs: 0 };
            }
            return { sidecar: vectorMemory?.sidecar || null, localSidecar: vectorMemory?.localSidecar || null, uploaded: false, changed: false, cleanedRemote: 0, waitMs: 0 };
        }
        const chatKey = getChatKey();
        if (!chatKey) return { sidecar: null, localSidecar: vectorMemory?.localSidecar || null, uploaded: false, changed: false, cleanedRemote: 0, waitMs: 0 };

        const local = await saveLocal(vectorMemory);

        // Local hash mode: never upload to /api/files/upload; remove any legacy remote sidecar files once local cache is safe.
        if (!remoteEnabled) {
            let cleanedRemote = 0;
            let cleanedChanged = false;
            if (vectorMemory.sidecar && local.saved) {
                const cleaned = await cleanupRemote(vectorMemory);
                cleanedRemote = cleaned.removed;
                cleanedChanged = cleaned.changed;
            }
            return {
                sidecar: vectorMemory.sidecar || null,
                localSidecar: vectorMemory.localSidecar || null,
                uploaded: false,
                changed: local.changed || cleanedChanged,
                cleanedRemote,
                waitMs: 0,
            };
        }

        const signature = vectorRecordsSignature(records);
        if (vectorMemory.sidecar?.signature === signature) {
            if (!remoteBaselines.has(vectorMemory)) remoteBaselines.set(vectorMemory, recordKeyMap(records));
            pendingSince.delete(vectorMemory);
            return { sidecar: vectorMemory.sidecar, localSidecar: vectorMemory.localSidecar || null, uploaded: false, changed: local.changed, cleanedRemote: 0, waitMs: 0 };
        }

        // If local IndexedDB is unavailable, fall back to uploading remotely so embeddings don't bloat the chat JSONL.
        const mustUpload = forceRemote || !local.saved;
        const status = getPendingRemoteStatus(vectorMemory);
        if (!mustUpload && !status.due) {
            return {
                sidecar: vectorMemory.sidecar || null,
                localSidecar: vectorMemory.localSidecar || null,
                uploaded: false,
                changed: local.changed,
                cleanedRemote: 0,
                deferred: true,
                waitMs: status.waitMs,
            };
        }

        const groups = new Map();
        for (const record of records) {
            const key = partOf(record);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(record);
        }
        const previousPointer = vectorMemory.sidecar || null;
        const previous = previousPointer?.parts || {}, parts = {};
        let uploadedCount = 0;
        for (const [key, list] of groups) {
            if (getChatKey() !== chatKey) return { sidecar: null, localSidecar: vectorMemory.localSidecar || null, uploaded: false, changed: local.changed, cleanedRemote: 0, waitMs: 0 };
            const partSignature = vectorRecordsSignature(list);
            if (previous[key]?.signature === partSignature) { parts[key] = previous[key]; continue; }
            const path = await upload(vectorSidecarName(chatKey, getHash, key), {
                format: 'bakemono-vectors',
                version: 2,
                part: key,
                signature: partSignature,
                records: encodeRecords(list),
            });
            parts[key] = { path, signature: partSignature, count: list.length };
            uploadedCount++;
        }
        if (getChatKey() !== chatKey) return { sidecar: null, localSidecar: vectorMemory.localSidecar || null, uploaded: false, changed: local.changed, cleanedRemote: 0, waitMs: 0 };
        if (vectorRecordsSignature(vectorMemory.records || []) !== signature) {
            return { sidecar: null, localSidecar: vectorMemory.localSidecar || null, uploaded: false, changed: local.changed, cleanedRemote: 0, waitMs: 0 };
        }

        // Delete any obsolete v1 single-file or removed/renamed part files no longer referenced by the new pointer.
        const activePaths = new Set(Object.values(parts).map(p => normalizeServerPath(p?.path)).filter(Boolean));
        const obsoletePaths = collectRemoteSidecarPaths(previousPointer).filter(p => !activePaths.has(p));

        vectorMemory.sidecar = { signature, count: records.length, parts, savedAt: new Date(now()).toISOString() };
        remoteBaselines.set(vectorMemory, recordKeyMap(records));
        pendingSince.delete(vectorMemory);

        let cleanedRemote = 0;
        if (obsoletePaths.length) cleanedRemote = (await deletePaths(obsoletePaths)).deleted;

        return {
            sidecar: vectorMemory.sidecar,
            localSidecar: vectorMemory.localSidecar || null,
            uploaded: uploadedCount > 0,
            changed: true,
            cleanedRemote,
            waitMs: 0,
        };
    }

    async function fetchPart(path, signature) {
        const url = '/' + normalizeServerPath(path) + '?v=' + encodeURIComponent(signature);
        const response = await fetchImpl(url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`向量索引文件读取失败（${response.status}）`);
        const payload = await response.json();
        if (payload?.format !== 'bakemono-vectors' || payload.signature !== signature || !Array.isArray(payload.records)) {
            throw new Error('向量索引文件与聊天记录不一致');
        }
        return payload.records;
    }

    // Fills vectorMemory.records from local IndexedDB first, falling back to server sidecar files for cross-device continuity.
    function load(vectorMemory) {
        const localPointer = vectorMemory?.localSidecar;
        const remotePointer = vectorMemory?.sidecar;
        const parts = remotePointer?.parts
            ? Object.values(remotePointer.parts)
            : remotePointer?.path
                ? [{ path: remotePointer.path, signature: remotePointer.signature }]
                : [];
        const hasLocal = Boolean(localPointer?.signature && (localPointer?.key || getChatKey()));
        if ((!hasLocal && !parts.length) || vectorMemory?.records?.length) return Promise.resolve(false);
        if (loading.has(vectorMemory)) return loading.get(vectorMemory);

        const run = (async () => {
            // 1. Try local IndexedDB first (zero HTTP requests, instant).
            if (hasLocal) {
                try {
                    const row = await store.get(localPointer.key || getChatKey());
                    if (row && Array.isArray(row.records) && row.signature === localPointer.signature) {
                        const records = decodeRecords(row.records);
                        if (vectorRecordsSignature(records) === localPointer.signature) {
                            if (vectorMemory.records?.length) return false;
                            vectorMemory.records = records;
                            confirmedLocal.set(localPointer.key || getChatKey(), localPointer.signature);
                            if (remotePointer?.signature === localPointer.signature) {
                                remoteBaselines.set(vectorMemory, recordKeyMap(records));
                            }
                            return true;
                        }
                    }
                } catch (error) {
                    warn('[BakemonoMemory] local vector cache could not be read', error);
                }
            }

            // 2. Fall back to remote server sidecar files (e.g. opened on a second device or legacy save).
            if (parts.length) {
                try {
                    const records = decodeRecords((await Promise.all(parts.map(part => fetchPart(part.path, part.signature)))).flat());
                    if (remotePointer.parts && vectorRecordsSignature(records) !== remotePointer.signature) {
                        throw new Error('向量索引文件不完整');
                    }
                    if (vectorMemory.records?.length) return false;
                    vectorMemory.records = records;
                    remoteBaselines.set(vectorMemory, recordKeyMap(records));
                    // If another device had newer local-only records, mark dirty so only the delta gets re-indexed.
                    if (localPointer?.signature && localPointer.signature !== remotePointer.signature) {
                        vectorMemory.dirty = true;
                        vectorMemory.dirtyReason = '检测到另一台设备的新增片段，正在补齐索引';
                    }
                    // Warm local IndexedDB quietly for faster future reloads on this device.
                    const warmKey = String(localPointer?.key || getChatKey() || '').trim();
                    if (warmKey) {
                        void store.put(warmKey, {
                            format: 'bakemono-vectors-local',
                            version: 1,
                            signature: remotePointer.signature,
                            count: records.length,
                            records: encodeRecords(records),
                        }).catch(() => {});
                    }
                    return true;
                } catch (error) {
                    warn('[BakemonoMemory] vector index file could not be loaded', error);
                }
            }

            // Neither local nor remote could be loaded -> rebuild seamlessly on next pass.
            vectorMemory.dirty = true;
            vectorMemory.dirtyReason = '这台设备读不到向量索引缓存';
            vectorMemory.lastIndexedSignature = '';
            return false;
        })();

        loading.set(vectorMemory, run);
        return run.finally(() => {
            if (loading.get(vectorMemory) === run) loading.delete(vectorMemory);
        });
    }

    return { save, saveLocal, load, cleanupRemote, clear, getPendingRemoteStatus };
}

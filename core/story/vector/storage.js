const fallbackVectorDefaults = {
    embeddingDimensions: 128,
    maxStoredTextChars: 1200,
    perMessageMaxChars: 1600,
};

export function compactEmbedding(values = [], dimensions = fallbackVectorDefaults.embeddingDimensions) {
    const source = Array.isArray(values) ? values.map(Number).filter(Number.isFinite) : [];
    if (!source.length) {
        return [];
    }
    const normalize = vector => {
        const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
        return vector.map(value => Number((value / norm).toFixed(6)));
    };
    return normalize(source);
}

export function encodeEmbedding(values) {
    if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite)) return '';
    const bytes = new Uint8Array(values.length * 4);
    const view = new DataView(bytes.buffer);
    values.forEach((value, index) => view.setFloat32(index * 4, value, true));
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return 'f32:' + btoa(binary);
}

export function decodeEmbedding(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.startsWith('f32:')) return [];
    try {
        const binary = atob(value.slice(4));
        if (!binary.length || binary.length % 4 || binary.length > 65536) return [];
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        const view = new DataView(bytes.buffer);
        const vector = Array.from({ length: bytes.length / 4 }, (_, i) => view.getFloat32(i * 4, true));
        return vector.every(Number.isFinite) ? vector : [];
    } catch { return []; }
}

const hydratedRecordArrays = new WeakMap();

export function hydrateVectorRecords(vectorMemory) {
    const records = vectorMemory?.records;
    if (!Array.isArray(records) || !records.length) return;
    const cached = hydratedRecordArrays.get(records);
    if (cached && cached.len === records.length && cached.first === records[0] && cached.last === records[records.length - 1]) {
        return;
    }
    const startIdx = (cached && records.length > cached.len && cached.first === records[0] && cached.last === records[cached.len - 1])
        ? cached.len
        : 0;
    let allReady = true;
    for (let i = startIdx; i < records.length; i++) {
        const record = records[i];
        if (record?.embeddingFormat === 'lexical-v1') {
            if ('embedding' in record) delete record.embedding;
            continue;
        }
        if (typeof record.embedding !== 'string') continue;
        record.embedding = decodeEmbedding(record.embedding);
        if (!record.embedding.length) {
            vectorMemory.dirty = true;
            vectorMemory.lastIndexedSignature = '';
            allReady = false;
        }
    }
    if (allReady) {
        hydratedRecordArrays.set(records, { len: records.length, first: records[0], last: records[records.length - 1] });
    }
}

// Identifies one set of index records; the chat file's pointer to the index file carries it.
// Self-contained on purpose (this module is also loaded on its own); same FNV-1a as shared/text.js getHash.
function hashText(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index++) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0).toString(16).padStart(8, '0');
}
export function vectorRecordsSignature(records = []) {
    // Order-free, so records read back from several files still match the chat's pointer.
    return hashText((records || []).map(record => {
        const embTag = record?.embeddingFormat === 'lexical-v1' ? 'lex' : (record?.embedding?.length || 0);
        return record?.isFactMilestone
            ? `${record.id}:${record.hash || ''}:${embTag}:${record.messageId ?? ''}:${record.cardRetired ? 1 : 0}:${record.immutable ? 1 : 0}:${record.verified ? 1 : 0}:${record.confidence || ''}`
            : `${record.id}:${record.hash || ''}:${embTag}`;
    }).sort().join('|'));
}

function stripTransientHitFields(hit) {
    if (!hit || typeof hit !== 'object' || !('sceneFallbackVariants' in hit)) return hit;
    const { sceneFallbackVariants: _drop, ...rest } = hit;
    return rest;
}

function stripRecallTracePreview(trace) {
    if (!trace || typeof trace !== 'object' || !('finalPayloadPreview' in trace)) return trace;
    const { finalPayloadPreview: _dropPreview, ...safeTrace } = trace;
    return safeTrace;
}

function stripDisplayRecallPreview(displayRecall) {
    if (!displayRecall || typeof displayRecall !== 'object') return displayRecall;
    const trace = displayRecall.recallTrace;
    if (!trace || typeof trace !== 'object' || !('finalPayloadPreview' in trace)) return displayRecall;
    return { ...displayRecall, recallTrace: stripRecallTracePreview(trace) };
}

export function serializeVectorMemory(vectorMemory) {
    // Records already stored in local IndexedDB or the tavern server sidecar stay out of the chat file.
    const records = vectorMemory?.records || [];
    const currentSignature = records.length ? vectorRecordsSignature(records) : '';
    const hasRemoteMatch = Boolean(vectorMemory?.sidecar?.signature && (!records.length || vectorMemory.sidecar.signature === currentSignature));
    const hasLocalMatch = Boolean(vectorMemory?.localSidecar?.signature && (!records.length || vectorMemory.localSidecar.signature === currentSignature));
    const serializedLastHits = Array.isArray(vectorMemory?.lastHits)
        ? vectorMemory.lastHits.map(stripTransientHitFields)
        : vectorMemory?.lastHits;
    const serializedLastRecallTrace = stripRecallTracePreview(vectorMemory?.lastRecallTrace);
    const serializedLastDisplayRecall = stripDisplayRecallPreview(vectorMemory?.lastDisplayRecall);
    const { lastVerificationNotices: _dropVerifyNotices, ...baseWithoutTransient } = vectorMemory && typeof vectorMemory === 'object' ? vectorMemory : {};
    const sanitizedBase = {
        ...baseWithoutTransient,
        lastHits: serializedLastHits,
        ...(vectorMemory && 'lastRecallTrace' in vectorMemory ? { lastRecallTrace: serializedLastRecallTrace } : {}),
        ...(vectorMemory && 'lastDisplayRecall' in vectorMemory ? { lastDisplayRecall: serializedLastDisplayRecall } : {}),
        embeddingCache: {},
    };
    if (hasRemoteMatch || hasLocalMatch) {
        return { ...sanitizedBase, records: [] };
    }
    return {
        ...sanitizedBase,
        records: records.map(record => {
            if (record?.embeddingFormat === 'lexical-v1') {
                const { embedding: _drop, ...rest } = record;
                return rest;
            }
            return {
                ...record, embedding: typeof record.embedding === 'string' ? record.embedding : encodeEmbedding(record.embedding),
            };
        }),
    };
}

export function getClippedVectorText(value, limit = fallbackVectorDefaults.maxStoredTextChars) {
    const text = String(value || '');
    const max = Math.max(240, Number(limit || fallbackVectorDefaults.maxStoredTextChars));
    return text.length > max ? `${text.slice(0, max)}...` : text;
}

export function slimVectorMemoryForSave(vectorMemory = null, defaults = fallbackVectorDefaults) {
    if (!vectorMemory || typeof vectorMemory !== 'object') {
        return;
    }
    const dimensions = Math.max(32, Number(vectorMemory.embeddingDimensions || defaults.embeddingDimensions));
    const textLimit = Math.max(240, Number(vectorMemory.maxStoredTextChars || defaults.maxStoredTextChars));
    vectorMemory.embeddingCache = {};
    vectorMemory.records = Array.isArray(vectorMemory.records)
        ? vectorMemory.records.map(record => {
            const base = {
                ...record,
                // Summaries are injected from the stored text, so they are kept whole; bodies are re-read from the chat.
                text: record.kind === 'summary' ? record.text : getClippedVectorText(record.text, textLimit),
                matchedText: getClippedVectorText(record.matchedText, Math.min(textLimit, 480)),
            };
            if (record.embeddingFormat === 'lexical-v1') {
                delete base.embedding;
                return base;
            }
            base.embedding = record.embeddingFormat === 'native-v1' ? record.embedding : compactEmbedding(record.embedding, dimensions);
            return base;
        })
        : [];
    const baseHitLimit = Math.max(textLimit, Number(vectorMemory.perMessageMaxChars || defaults.perMessageMaxChars));
    const hitTextLimit = hit => (hit?.isSceneReadback && Array.isArray(hit.sourceFloors) && hit.sourceFloors.length > 1
        ? Math.max(baseHitLimit, Math.min(6400, baseHitLimit * hit.sourceFloors.length))
        : baseHitLimit);
    vectorMemory.lastHits = Array.isArray(vectorMemory.lastHits)
        ? vectorMemory.lastHits.map(hit => ({
            ...hit,
            text: getClippedVectorText(hit.text, hitTextLimit(hit)),
            matchedText: getClippedVectorText(hit.matchedText, Math.min(textLimit, 480)),
        }))
        : [];
    const slimHierDiag = d => (d && typeof d === 'object' ? {
        ...d,
        matchedChapters: Array.isArray(d.matchedChapters) ? d.matchedChapters.slice(0, 5) : [],
        matchedScenes: Array.isArray(d.matchedScenes) ? d.matchedScenes.slice(0, 8) : [],
        candidateFloors: Array.isArray(d.candidateFloors)
            ? d.candidateFloors.slice(0, 8).map(c => ({
                messageId: c.messageId,
                memoryHash: c.memoryHash || '',
                score: c.score,
                grounded: Boolean(c.grounded),
            }))
            : [],
    } : d);
    const slimTemporalDiag = d => (d && typeof d === 'object' ? {
        ...d,
        resolvedStates: Array.isArray(d.resolvedStates) ? d.resolvedStates.slice(0, 6) : [],
    } : d);
    if (vectorMemory.lastHierarchyDiagnostics && typeof vectorMemory.lastHierarchyDiagnostics === 'object') {
        vectorMemory.lastHierarchyDiagnostics = slimHierDiag(vectorMemory.lastHierarchyDiagnostics);
    }
    if (vectorMemory.lastTemporalDiagnostics && typeof vectorMemory.lastTemporalDiagnostics === 'object') {
        vectorMemory.lastTemporalDiagnostics = slimTemporalDiag(vectorMemory.lastTemporalDiagnostics);
    }
    if (vectorMemory.lastRecallTrace && typeof vectorMemory.lastRecallTrace === 'object') {
        vectorMemory.lastRecallTrace = stripRecallTracePreview(vectorMemory.lastRecallTrace);
    }
    delete vectorMemory.lastVerificationNotices;
    if (vectorMemory.lastDisplayRecall && typeof vectorMemory.lastDisplayRecall === 'object') {
        const safeDisplayTrace = vectorMemory.lastDisplayRecall.recallTrace && typeof vectorMemory.lastDisplayRecall.recallTrace === 'object'
            ? stripRecallTracePreview(vectorMemory.lastDisplayRecall.recallTrace)
            : undefined;
        vectorMemory.lastDisplayRecall = {
            ...vectorMemory.lastDisplayRecall,
            ...(vectorMemory.lastDisplayRecall.hierarchyDiagnostics ? { hierarchyDiagnostics: slimHierDiag(vectorMemory.lastDisplayRecall.hierarchyDiagnostics) } : {}),
            ...(vectorMemory.lastDisplayRecall.temporalDiagnostics ? { temporalDiagnostics: slimTemporalDiag(vectorMemory.lastDisplayRecall.temporalDiagnostics) } : {}),
            ...(safeDisplayTrace ? { recallTrace: safeDisplayTrace } : {}),
            hits: Array.isArray(vectorMemory.lastDisplayRecall.hits)
                ? vectorMemory.lastDisplayRecall.hits.map(hit => ({
                    ...hit,
                    text: getClippedVectorText(hit.text, hitTextLimit(hit)),
                    matchedText: getClippedVectorText(hit.matchedText, Math.min(textLimit, 480)),
                }))
                : [],
        };
    }
}

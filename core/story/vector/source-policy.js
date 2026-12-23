// RP state has its own context slot. Old RP-derived vectors are disposable.
export function isRpVectorRecord(record) {
    return String(record?.id || '').startsWith('vec-rp-')
        || String(record?.memoryHash || '').startsWith('rp:')
        || String(record?.summaryType || '').startsWith('rp-');
}

const verifiedCleanArrays = new WeakMap();

export function removeRpVectorCache(vectorMemory) {
    if (!vectorMemory) return false;
    let changed = false;
    for (const key of ['records', 'lastHits', 'lastEmbeddingCandidates', 'lastRerankCandidates']) {
        const items = vectorMemory[key];
        if (!Array.isArray(items) || !items.length) continue;
        const cached = verifiedCleanArrays.get(items);
        if (cached && cached.len === items.length && cached.first === items[0] && cached.last === items[items.length - 1]) {
            continue;
        }
        const scanStart = (cached && items.length > cached.len && cached.first === items[0] && cached.last === items[cached.len - 1])
            ? cached.len
            : 0;
        let hasRp = false;
        for (let i = scanStart; i < items.length; i++) {
            if (isRpVectorRecord(items[i])) { hasRp = true; break; }
        }
        if (!hasRp) {
            verifiedCleanArrays.set(items, { len: items.length, first: items[0], last: items[items.length - 1] });
            continue;
        }
        const filtered = items.filter(item => !isRpVectorRecord(item));
        vectorMemory[key] = filtered;
        if (filtered.length) {
            verifiedCleanArrays.set(filtered, { len: filtered.length, first: filtered[0], last: filtered[filtered.length - 1] });
        }
        if (key === 'lastHits') vectorMemory.estimatedChars = 0;
        changed = true;
    }
    return changed;
}

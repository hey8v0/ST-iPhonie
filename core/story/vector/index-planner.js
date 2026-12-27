// Pure incremental index build planning, record reuse alignment, and local lexical stamping
// extracted from performIndexBuild in vector-memory-service.js (6C).
import { getHash } from '../shared/text.js';
import { getClippedVectorText } from './storage.js';

export function createIndexReuseMatcher({ prevRecords = [], canIncrementalReuse = false, isRemote = false, reusable = new Map(), onReuseRemote = null } = {}) {
    const expectedFormat = isRemote ? 'native-v1' : 'lexical-v1';
    let prevById = null;
    let reusablePopulated = false;
    let prevCursor = 0;
    let reused = 0;
    let dimensions = 0;

    const ensurePrevById = () => {
        if (prevById) return prevById;
        prevById = new Map();
        for (let i = 0; i < prevRecords.length; i++) {
            const prev = prevRecords[i];
            if (!isRemote) {
                if (prev?.embeddingFormat === 'lexical-v1' && canIncrementalReuse && prev.id && !prevById.has(prev.id)) {
                    prevById.set(prev.id, prev);
                }
            } else if (prev?.embeddingFormat === 'native-v1' && prev.embeddingKey && Array.isArray(prev.embedding) && prev.embedding.length) {
                reusable.set(prev.embeddingKey, prev.embedding);
                if (canIncrementalReuse && prev.id && !prevById.has(prev.id)) prevById.set(prev.id, prev);
            }
        }
        reusablePopulated = true;
        return prevById;
    };

    const ensureRemoteReusable = () => {
        if (!isRemote || reusablePopulated) return;
        for (let i = 0; i < prevRecords.length; i++) {
            const prev = prevRecords[i];
            if (prev?.embeddingFormat === 'native-v1' && prev.embeddingKey && Array.isArray(prev.embedding) && prev.embedding.length) {
                reusable.set(prev.embeddingKey, prev.embedding);
            }
        }
        reusablePopulated = true;
    };

    const tryReuseMessageRecord = (id, kind, messageId, title, text, summary, isHidden) => {
        if (!canIncrementalReuse) return null;
        let prev = prevCursor < prevRecords.length ? prevRecords[prevCursor] : null;
        if (prev && prev.id === id) {
            prevCursor++;
        } else {
            prev = ensurePrevById().get(id) || null;
        }
        if (!prev || prev.embeddingFormat !== expectedFormat) return null;
        if (prev.text !== text || (prev.summary || '') !== summary || prev.title !== title
            || prev.kind !== kind || prev.messageId !== messageId || !!prev.isHidden !== isHidden) {
            return null;
        }
        if (isRemote) {
            if (!Array.isArray(prev.embedding) || !prev.embedding.length || !prev.embeddingKey) return null;
            if (dimensions && dimensions !== prev.embedding.length) return null;
            dimensions = prev.embedding.length;
            onReuseRemote?.(prev.embeddingKey, prev.embedding);
        }
        reused++;
        return prev;
    };

    const tryReuseExtraRecord = rec => {
        let prev = null;
        if (canIncrementalReuse) {
            const cand = prevCursor < prevRecords.length ? prevRecords[prevCursor] : null;
            if (cand && cand.id === rec.id) {
                prev = cand;
                prevCursor++;
            } else {
                prev = ensurePrevById().get(rec.id) || null;
            }
        }
        if (!prev
            || prev.embeddingFormat !== expectedFormat
            || prev.text !== rec.text
            || (prev.summary || '') !== (rec.summary || '')
            || prev.title !== rec.title
            || prev.kind !== rec.kind
            || prev.messageId !== rec.messageId
            || !!prev.isHidden !== !!rec.isHidden
            || (prev.milestoneBodyHash || '') !== (rec.milestoneBodyHash || '')
            || !!prev.immutable !== !!rec.immutable
            || !!prev.cardRetired !== !!rec.cardRetired) {
            return null;
        }
        const wrap = base => (rec.isSavedSummary
            ? {
                ...base,
                sourceStart: rec.sourceStart,
                sourceEnd: rec.sourceEnd,
                sourceMessageIds: rec.sourceMessageIds,
                ...(rec.externalImport ? { externalImport: true } : {}),
                ...(rec.carriedOver ? { carriedOver: true } : {}),
            }
            : base);
        if (!isRemote) {
            reused++;
            return wrap(prev);
        }
        if (Array.isArray(prev.embedding) && prev.embedding.length && (!dimensions || dimensions === prev.embedding.length)) {
            dimensions = prev.embedding.length;
            reused++;
            onReuseRemote?.(prev.embeddingKey, prev.embedding);
            return wrap(prev);
        }
        return null;
    };

    return {
        ensureRemoteReusable,
        tryReuseMessageRecord,
        tryReuseExtraRecord,
        getStats: () => ({ reused, dimensions }),
        setDimensions: d => { dimensions = d; },
        addReused: (n = 1) => { reused += n; },
    };
}

export function planMessageIndexRecords({
    sourceList = [],
    matcher,
    isRemote = false,
    summaryMax = 240,
    nowIso = '',
    toPlainPreview,
    finalRecords = [],
    dirtyRecords = [],
    dirtySlots = [],
}) {
    for (let i = 0; i < sourceList.length; i++) {
        const { message, messageId, variantKey, cleanedText, summaryText, msgRecordId, sumRecordId } = sourceList[i];
        const fullText = String(cleanedText || '').trim();
        const summaryContent = String(summaryText || '').trim();
        if (!fullText && !summaryContent) continue;
        const role = message.is_user ? 'user' : message.is_system ? 'hidden' : 'assistant';
        const isHidden = !!message.is_system;
        if (summaryContent) {
            const id = sumRecordId || `vec-${getHash(`${messageId}|${variantKey}|summary|${summaryContent}`)}`;
            const title = `${message.is_user ? '用户摘要' : message.is_system ? '隐藏摘要' : '助手摘要'} #${messageId}`;
            const reusedRec = matcher.tryReuseMessageRecord(id, 'summary', messageId, title, summaryContent, summaryContent, isHidden);
            if (reusedRec) {
                finalRecords.push(reusedRec);
            } else {
                const embedText = isRemote ? summaryContent : getClippedVectorText(summaryContent, summaryMax);
                const rec = {
                    id,
                    kind: 'summary',
                    messageId,
                    chunkIndex: 0,
                    role,
                    isHidden,
                    title,
                    text: summaryContent,
                    summary: summaryContent,
                    preview: toPlainPreview(summaryContent, 180),
                    embedText: String(embedText || ''),
                    createdAt: nowIso,
                };
                dirtySlots.push(finalRecords.length);
                dirtyRecords.push(rec);
                finalRecords.push(rec);
            }
        }
        if (fullText) {
            const id = msgRecordId || `vec-${getHash(`${messageId}|${variantKey}|message|${fullText}`)}`;
            const title = `${message.is_user ? '用户' : message.is_system ? '隐藏楼层' : '助手'} #${messageId}`;
            const reusedRec = matcher.tryReuseMessageRecord(id, 'message', messageId, title, fullText, '', isHidden);
            if (reusedRec) {
                finalRecords.push(reusedRec);
            } else {
                const rec = {
                    id,
                    kind: 'message',
                    messageId,
                    chunkIndex: 0,
                    role,
                    isHidden,
                    title,
                    text: fullText,
                    summary: '',
                    preview: toPlainPreview(fullText, 180),
                    embedText: fullText,
                    createdAt: nowIso,
                };
                dirtySlots.push(finalRecords.length);
                dirtyRecords.push(rec);
                finalRecords.push(rec);
            }
        }
    }
}

export function planExtraIndexRecords({ extraCollected = [], matcher, finalRecords = [], dirtyRecords = [], dirtySlots = [] }) {
    for (let i = 0; i < extraCollected.length; i++) {
        const rec = extraCollected[i];
        const reusedRec = matcher.tryReuseExtraRecord(rec);
        if (reusedRec) {
            finalRecords.push(reusedRec);
        } else {
            dirtySlots.push(finalRecords.length);
            dirtyRecords.push(rec);
            finalRecords.push(rec);
        }
    }
}

export function applyLocalLexicalRecords({ finalRecords, dirtyRecords, dirtySlots, checkCurrent }) {
    for (let di = 0; di < dirtySlots.length; di++) {
        const slot = dirtySlots[di];
        const record = dirtyRecords[di];
        const key = `lex:${getHash(record.embedText || '')}`;
        delete record.embedText;
        delete record.embedding;
        Object.assign(record, { embeddingKey: key, embeddingFormat: 'lexical-v1' });
        finalRecords[slot] = record;
        if (di % 256 === 255) {
            checkCurrent?.();
        }
    }
    if (dirtySlots.length) checkCurrent?.();
}

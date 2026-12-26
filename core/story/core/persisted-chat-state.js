import { serializeVectorMemory, hydrateVectorRecords } from '../vector/storage.js';
import { compactSummaryOverlayForPersist } from '../veins/summary-events.js';

const rebuildableStateKeys = new Set(['blocks', 'scanPreview', 'memoryRecords']);

// Only the serialized save sees a tentative fact or economy update. Readers, injection and
// the recovery journal keep using the last confirmed version while it is in flight.
const factWrites = new WeakMap();
export function stageFactWrite(state, write) {
    factWrites.set(state, write);
    return () => factWrites.delete(state);
}

const economyWrites = new WeakMap();
export function stageEconomyWrite(state, nextEconomyLedger) {
    economyWrites.set(state, nextEconomyLedger);
    return () => economyWrites.delete(state);
}

function compactHistoryEntry(entry, index, keepPromptsFor = 8) {
    if (!entry || typeof entry !== 'object') return entry;
    const compact = { ...entry };
    if (entry.draft && typeof entry.draft === 'object') {
        compact.draft = { ...entry.draft };
        if (index >= keepPromptsFor) compact.draft.prompt = '';
    }
    if (entry.summary && typeof entry.summary === 'object') {
        compact.summary = { ...entry.summary };
        if (compact.draft?.content && compact.summary.content === compact.draft.content) {
            delete compact.summary.content;
        }
    }
    return compact;
}

function compactTaskQueue(tasks, limit = 80) {
    const source = Array.isArray(tasks) ? tasks : [];
    const active = source.filter(task => ['queued', 'running', 'failed', 'partial'].includes(task?.status));
    const completedLimit = Math.max(0, limit - active.length);
    const completed = completedLimit
        ? source.filter(task => !['queued', 'running', 'failed', 'partial'].includes(task?.status)).slice(-completedLimit)
        : [];
    return [...active, ...completed]
        .map(task => task?.status === 'done'
            ? { ...task, prompt: '', blocks: [], rawResult: '' }
            : task);
}

export function buildPersistedChatState(state, options = {}) {
    const historyLimit = Math.max(1, Number(options.historyLimit || 40));
    const keepPromptsFor = Math.max(0, Number(options.keepPromptsFor || 8));
    const taskLimit = Math.max(10, Number(options.taskLimit || 80));
    const snapshot = {};

    for (const [key, value] of Object.entries(state || {})) {
        if (rebuildableStateKeys.has(key)) continue;
        if (key === 'vectorMemory' && value) {
            snapshot.vectorMemory = serializeVectorMemory(value);
            continue;
        }
        if (key === 'summaryOverlay' && value && typeof value === 'object') {
            snapshot.summaryOverlay = compactSummaryOverlayForPersist(value);
            continue;
        }
        if (key === 'injection' && value && typeof value === 'object') {
            snapshot.injection = { ...value };
            delete snapshot.injection.content;
            continue;
        }
        if (key === 'history') {
            snapshot.history = (Array.isArray(value) ? value : [])
                .slice(0, historyLimit)
                .map((entry, index) => compactHistoryEntry(entry, index, keepPromptsFor));
            continue;
        }
        if (key === 'taskQueue') {
            snapshot.taskQueue = compactTaskQueue(value, taskLimit);
            continue;
        }
        snapshot[key] = value;
    }
    const pending = factWrites.get(state);
    if (pending) {
        if (pending.next) snapshot.facts = pending.next;
        if (pending.removeDraft) snapshot.drafts = snapshot.drafts.filter(d => d.id !== pending.removeDraft.id);
        if (pending.addDraft) snapshot.drafts = [pending.addDraft, ...snapshot.drafts];
        if (pending.task) snapshot.taskQueue = snapshot.taskQueue.map(t => t.id === pending.task.id
            ? {...t, status:'done', prompt:'', error:'', metadata:{...t.metadata, phase:'完成', persistence:'已保存'}} : t);
    }
    const pendingEconomy = economyWrites.get(state);
    if (pendingEconomy) {
        snapshot.economyLedger = pendingEconomy;
    }
    return snapshot;
}

export function installCompactStateSerializer(state, options = {}) {
    if (!state || typeof state !== 'object') return state;
    hydrateVectorRecords(state.vectorMemory);
    Object.defineProperty(state, 'toJSON', {
        configurable: true,
        enumerable: false,
        value() {
            return buildPersistedChatState(this, options);
        },
    });
    return state;
}

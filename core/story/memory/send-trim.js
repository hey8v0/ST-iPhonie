/**
 * Which messages are left out of what one request sends. Pure.
 * A floor a valid 阶段 or 多次总结 covers is told by that summary, which goes with every message (or comes back when
 * recalled); its text need not go too, nor the user message that led to it. The latest few visible messages always
 * go, and so does every floor no such summary covers yet.
 */
export const defaultKeepRecent = 4;

// `coveredFloors`: the floors the covered summaries came from. Returns the message ids to leave out, ascending.
export function planSkippedFloors(chat = [], coveredFloors = [], { keepRecent = defaultKeepRecent } = {}) {
    const kept = new Set();
    const keepLimit = Math.max(0, Number(keepRecent) || 0);
    if (keepLimit > 0 && Array.isArray(chat) && chat.length) {
        for (let id = chat.length - 1; id >= 0 && kept.size < keepLimit; id--) {
            const message = chat[id];
            if (message && !message.is_system) kept.add(id);
        }
    }
    const skipped = new Set();
    const seenCovered = new Set();
    for (const floor of coveredFloors || []) {
        if (seenCovered.has(floor)) continue;
        seenCovered.add(floor);
        const message = chat[floor];
        if (!message || message.is_system || kept.has(floor)) continue;
        skipped.add(floor);
        // The user message that led to this reply: the nearest visible message before it, when that is the user's.
        for (let id = floor - 1; id >= 0; id--) {
            const previous = chat[id];
            if (!previous || previous.is_system) continue;
            if (previous.is_user && !kept.has(id)) skipped.add(id);
            break;
        }
    }
    return new Set([...skipped].sort((a, b) => a - b));
}

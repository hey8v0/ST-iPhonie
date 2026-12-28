import {
    buildStructuredMemoryItems, formatStructuredHit, HISTORY_RAW_INTRO,
    XML_HISTORY_RAW_OPEN, XML_HISTORY_RAW_CLOSE,
} from './memory-expression.js';

// The host may send more history than the configured recent window. Only trust
// the unmodified, role-matched suffix of the assembled chat, never the token estimate.
function sentSuffixStart(messages, chat) {
    let floor = chat.length - 1;
    for (let i = messages.length - 1; i >= 0 && floor >= 0; i--) {
        const msg = messages[i];
        if (msg?.role === 'system') continue;
        const source = chat[floor];
        if (!source || source.is_system || typeof source.mes !== 'string' || !source.mes.trim()
            || msg?.role !== (source.is_user ? 'user' : 'assistant')) break;
        const text = source.mes.replace(/\r/g, '');
        if (msg.content !== text && !(source.name && msg.content === source.name + ': ' + text)) break;
        floor--;
    }
    return floor + 1;
}

// Only edit this request's unique, standalone system slot. Leave the registered
// prompt, stored memory and other extensions intact for retries with less history.
export function pruneSentExcerpts({ messages, chat, state, slot, hits, render }) {
    const content = state?.injection?.content;
    const memory = state?.generatedMemory;
    if (!state?.injection?.enabled || !content || !memory || !hits?.length
        || state.vectorMemory?.skipIfAllInContext === false || state.vectorMemory?.contextWindowMessages === 0
        || !Array.isArray(messages) || Object.isFrozen(messages) || !chat?.length || slot?.value !== content
        || Number(slot.role) !== 0 || render(memory) !== content) return;
    const index = messages.findIndex(m => m?.role === 'system' && m.content === content);
    if (index < 0 || messages.some((m, i) => i !== index && m?.content === content)) return;
    const start = sentSuffixStart(messages, chat);
    if (start === chat.length) return;

    let next = memory;
    for (const item of buildStructuredMemoryItems(hits)) {
        if (!item.isVerbatim || !item.rawText) continue;
        const hit = item.hit;
        const floors = hit.sourceFloors?.length ? hit.sourceFloors : [hit.messageId];
        if (!Array.isArray(floors) || !floors.every(id => Number.isInteger(id) && id >= start && id < chat.length)) continue;
        const sources = floors.map(id => chat[id]);
        const scene = sources.map(m => m.name + '：' + m.mes).join('\n');
        if (item.rawText !== scene && !(sources.length === 1 && item.rawText === sources[0].mes)) continue;
        const entry = '\n\n' + formatStructuredHit(item);
        const pos = next.indexOf(entry);
        if (pos < 0 || pos !== next.lastIndexOf(entry)) continue;
        next = next.slice(0, pos) + next.slice(pos + entry.length);
    }
    if (next === memory) return;
    next = next.replace(XML_HISTORY_RAW_OPEN + '\n' + HISTORY_RAW_INTRO + '\n' + XML_HISTORY_RAW_CLOSE, '').trim();
    if (!next && messages.length > 1 && !Object.isSealed(messages)) messages.splice(index, 1);
    else if (!next) return;
    else messages[index] = { ...messages[index], content: render(next) };
}

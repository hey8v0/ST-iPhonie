// Whether the open chat is fully loaded and safe to write.
//
// SillyTavern switches chats in two steps: it points at the new chat, empties `chat` and sets `chat_metadata = {}`,
// then reads the file and replaces both. A save in between writes an empty chat over the file (a tester's chat was
// wiped by a focus event after reopening the tavern). Reloading the same chat empties `chat` but keeps the old
// metadata object, which is just as dangerous. CHAT_CHANGED is only emitted once the file has been read.
//
// So a chat counts as ready when CHAT_CHANGED (or a settled start-up) recorded it, and since then neither the chat id,
// the metadata object (1.13+ may swap it for a copy with the same integrity slug) nor a non-empty chat went away.
// The integrity slug is only extra evidence: SillyTavern 1.12 does not write one.
function fnv1a(text) {
    const source = String(text || '');
    let hash = 2166136261;
    for (let i = 0; i < source.length; i++) {
        hash ^= source.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

export function resolveChatId(context) {
    if (!context || typeof context !== 'object') return '';
    if (typeof context.getCurrentChatId === 'function') {
        try {
            const live = String(context.getCurrentChatId() ?? '').trim();
            if (live) return live;
        } catch { /* fall back to property */ }
    }
    return String(context.chatId ?? context.chat_id ?? '').trim();
}

export function resolveChatScope(context) {
    if (!context || typeof context !== 'object') return '';
    if (context.groupId !== undefined && context.groupId !== null && context.groupId !== '') {
        return `group:${context.groupId}`;
    }
    const charStable = context.characters?.[context.characterId]?.avatar
        || context.character?.avatar
        || context.name2
        || (context.characterId !== undefined && context.characterId !== null ? String(context.characterId) : '');
    return charStable ? `character:${charStable}` : '';
}

function anchorEntry(chat, i) {
    const m = chat?.[i];
    if (!m || typeof m !== 'object') return null;
    return [
        i,
        !!m.is_user,
        String(m.name || '').trim(),
        String(m.send_date || '').trim(),
        String(m.mes || '').slice(0, 160),
    ];
}

/** Stable fingerprint of the first post-greeting turn (floor 1).
 * Two saves of the same character share floor 0 (greeting) but diverge at floor 1;
 * using only floor 1 keeps the anchor invariant as a brand-new chat grows from 2 → 3 → N floors. */
export function computeChatAnchor(chat) {
    if (!Array.isArray(chat) || chat.length < 2) return '';
    const first = anchorEntry(chat, 1);
    return first ? fnv1a(JSON.stringify([first])) : '';
}

/** Legacy 1.0.70–1.0.72 two-floor anchor (floors 1..2) accepted during seamless upgrade so existing saves are never wiped. */
export function computeLegacyTwoFloorAnchor(chat) {
    if (!Array.isArray(chat) || chat.length < 3) return '';
    const sample = [anchorEntry(chat, 1), anchorEntry(chat, 2)].filter(Boolean);
    return sample.length === 2 ? fnv1a(JSON.stringify(sample)) : '';
}

export function anchorMatchesChat(savedAnchor, chat) {
    if (!savedAnchor) return true;
    const current = computeChatAnchor(chat);
    if (!current) return true;
    if (savedAnchor === current) return true;
    const legacy = computeLegacyTwoFloorAnchor(chat);
    return !!(legacy && savedAnchor === legacy);
}

export function createChatGate({ getContext, getMetadata, getChat } = {}) {
    let loaded = null;

    const chatIdOf = context => resolveChatId(context);
    const hasOwner = context => context?.characterId !== undefined && context?.characterId !== null || !!context?.groupId;

    function markLoaded() {
        const context = getContext?.();
        const metadata = getMetadata?.();
        const chatId = chatIdOf(context);
        if (!chatId || !hasOwner(context) || !metadata || typeof metadata !== 'object') {
            loaded = null;
            return false;
        }
        const chat = getChat?.();
        loaded = {
            chatId,
            scope: resolveChatScope(context),
            metadata,
            integrity: String(metadata.integrity || ''),
            anchor: computeChatAnchor(chat),
            hadMessages: (chat?.length || 0) > 0,
        };
        return true;
    }

    // At start-up the chat may already be open, or still loading: only a chat that shows it was read counts.
    function markLoadedIfSettled() {
        const metadata = getMetadata?.();
        if (!metadata?.integrity && !(getChat?.()?.length > 0)) return false;
        return markLoaded();
    }

    function isReady() {
        if (!loaded) return false;
        const context = getContext?.();
        const metadata = getMetadata?.();
        if (!hasOwner(context) || chatIdOf(context) !== loaded.chatId || !metadata || typeof metadata !== 'object') return false;
        const scope = resolveChatScope(context);
        if (loaded.scope && scope && scope !== loaded.scope) return false;
        if (metadata !== loaded.metadata) {
            if (!loaded.integrity || metadata.integrity !== loaded.integrity) return false;
            loaded.metadata = metadata;
        }
        const chat = getChat?.();
        const length = chat?.length || 0;
        if (length > 0) loaded.hadMessages = true;
        else if (loaded.hadMessages) return false;
        const anchor = computeChatAnchor(chat);
        if (anchor) {
            if (!loaded.anchor) loaded.anchor = anchor;
            else if (anchor !== loaded.anchor) return false;
        }
        return true;
    }

    /** True when a previously loaded chat silently changed in place (e.g. a fork/wrapper that omitted CHAT_CHANGED). */
    function detectChatDrift() {
        if (!loaded) return false;
        const context = getContext?.();
        const metadata = getMetadata?.();
        if (!context || !hasOwner(context)) return false;
        const chatId = chatIdOf(context);
        const scope = resolveChatScope(context);
        if (chatId && chatId !== loaded.chatId) return true;
        if (loaded.scope && scope && scope !== loaded.scope) return true;
        if (metadata && metadata !== loaded.metadata && (!loaded.integrity || metadata.integrity !== loaded.integrity)) return true;
        const anchor = computeChatAnchor(getChat?.());
        if (loaded.anchor && anchor && anchor !== loaded.anchor) return true;
        return false;
    }

    // A delayed job remembers the chat it belongs to and checks it again before writing.
    function token() {
        return isReady() ? { chatId: loaded.chatId, scope: loaded.scope, metadata: loaded.metadata, integrity: loaded.integrity, anchor: loaded.anchor } : null;
    }
    function sameAs(previous) {
        if (!previous || !isReady() || loaded.chatId !== previous.chatId) return false;
        if (previous.scope && loaded.scope && loaded.scope !== previous.scope) return false;
        if (previous.anchor && loaded.anchor && loaded.anchor !== previous.anchor) return false;
        return loaded.metadata === previous.metadata || (!!previous.integrity && previous.integrity === loaded.integrity);
    }

    return { markLoaded, markLoadedIfSettled, isReady, detectChatDrift, token, sameAs, forget: () => { loaded = null; } };
}

// The plugin's state lives in chat_metadata. While the chat is not ready, callers get a detached copy instead, so
// nothing is written into the metadata object SillyTavern is about to replace (or save) and every
// `ensureState() !== state` check sees a different chat.
const detached = new WeakMap();
export function detachedChatState(metadata, createState) {
    const key = metadata && typeof metadata === 'object' ? metadata : detachedChatState;
    const created = !detached.has(key);
    if (created) detached.set(key, createState());
    return { state: detached.get(key), created };
}

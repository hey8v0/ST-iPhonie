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
import { stripPostReplyTags } from '../shared/text.js';

function fnv1a(text) {
    const source = String(text || '');
    let hash = 2166136261;
    for (let i = 0; i < source.length; i++) {
        hash ^= source.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

export function normalizeChatId(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    return raw.replace(/\.(?:jsonl|json)$/i, '').trim();
}

export function sameNormalizedChatId(a, b) {
    const left = normalizeChatId(a);
    const right = normalizeChatId(b);
    return Boolean(left && right && left === right);
}

export function resolveChatId(context) {
    if (!context || typeof context !== 'object') return '';
    if (typeof context.getCurrentChatId === 'function') {
        try {
            const live = String(context.getCurrentChatId() ?? '').trim();
            if (live) return live;
        } catch { /* fall back to property */ }
    }
    const direct = String(context.chatId ?? context.chat_id ?? '').trim();
    if (direct) return direct;
    if (context.groupId !== undefined && context.groupId !== null && context.groupId !== '') {
        const groupChat = context.groups?.find?.(g => String(g?.id) === String(context.groupId))?.chat_id;
        if (groupChat) return String(groupChat).trim();
    } else if (context.characterId !== undefined && context.characterId !== null) {
        const charChat = context.characters?.[context.characterId]?.chat ?? context.character?.chat;
        if (charChat) return String(charChat).trim();
    }
    return '';
}

export function hasChatOwner(context) {
    if (!context || typeof context !== 'object') return false;
    return (context.characterId !== undefined && context.characterId !== null && context.characterId !== '')
        || Boolean(context.groupId)
        || Boolean(String(context.name2 || '').trim());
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

function anchorEntry(chat, i, { stripTags = false, stripPunctuation = false } = {}) {
    const m = chat?.[i];
    if (!m || typeof m !== 'object') return null;
    const rawMes = String(m.mes || '');
    let mes = stripTags ? stripPostReplyTags(rawMes).trim() : rawMes;
    if (stripPunctuation) {
        mes = mes.replace(/[\s\p{P}\p{S}]+/gu, '');
    }
    return [
        i,
        !!m.is_user,
        String(m.name || '').trim(),
        String(m.send_date || '').trim(),
        mes.slice(0, 160),
    ];
}

export function floorIdentityAnchor(chat, i = 1) {
    const m = chat?.[i];
    if (!m || typeof m !== 'object') return '';
    const date = String(m.send_date || '').trim();
    if (!date) return '';
    return fnv1a(JSON.stringify([i, !!m.is_user, date]));
}

/** Stable fingerprint of the first post-greeting turn (floor 1).
 * Two saves of the same character share floor 0 (greeting) but diverge at floor 1;
 * using only floor 1 keeps the anchor invariant as a brand-new chat grows from 2 → 3 → N floors. */
export function computeChatAnchor(chat) {
    if (!Array.isArray(chat) || chat.length < 2) return '';
    const first = anchorEntry(chat, 1, { stripTags: true });
    return first ? fnv1a(JSON.stringify([first])) : '';
}

/** Punctuation- and whitespace-insensitive floor-1 fingerprint so minor typo/punctuation edits on floor 1 stay recognized. */
export function computeLooseChatAnchor(chat) {
    if (!Array.isArray(chat) || chat.length < 2) return '';
    const first = anchorEntry(chat, 1, { stripTags: true, stripPunctuation: true });
    return first ? fnv1a(JSON.stringify([first])) : '';
}

function computeRawSingleFloorAnchor(chat) {
    if (!Array.isArray(chat) || chat.length < 2) return '';
    const first = anchorEntry(chat, 1, { stripTags: false });
    return first ? fnv1a(JSON.stringify([first])) : '';
}

/** Legacy 1.0.70–1.0.72 two-floor anchor (floors 1..2) accepted during seamless upgrade so existing saves are never wiped. */
export function computeLegacyTwoFloorAnchor(chat, { stripTags = false } = {}) {
    if (!Array.isArray(chat) || chat.length < 3) return '';
    const sample = [anchorEntry(chat, 1, { stripTags }), anchorEntry(chat, 2, { stripTags })].filter(Boolean);
    return sample.length === 2 ? fnv1a(JSON.stringify(sample)) : '';
}

export function anchorMatchesChat(savedAnchor, chat, { savedLooseAnchor = '', savedFloorIdAnchor = '' } = {}) {
    if (!savedAnchor) return true;
    const current = computeChatAnchor(chat);
    if (!current) return true;
    if (savedAnchor === current) return true;
    const rawSingle = computeRawSingleFloorAnchor(chat);
    if (rawSingle && savedAnchor === rawSingle) return true;
    const legacyRaw = computeLegacyTwoFloorAnchor(chat, { stripTags: false });
    if (legacyRaw && savedAnchor === legacyRaw) return true;
    const legacyStripped = computeLegacyTwoFloorAnchor(chat, { stripTags: true });
    if (legacyStripped && savedAnchor === legacyStripped) return true;
    if (savedLooseAnchor) {
        const curLoose = computeLooseChatAnchor(chat);
        if (curLoose && savedLooseAnchor === curLoose) return true;
    }
    if (savedFloorIdAnchor) {
        const curFloorId = floorIdentityAnchor(chat, 1);
        if (curFloorId && savedFloorIdAnchor === curFloorId) return true;
    }
    return false;
}

export function captureChatOwnership(context, metadata = context?.chatMetadata, chat = context?.chat) {
    const rawChatId = resolveChatId(context);
    const chatId = normalizeChatId(rawChatId);
    const list = Array.isArray(chat) ? chat : [];
    const metaObj = metadata && typeof metadata === 'object' ? metadata : null;
    return {
        hasOwner: hasChatOwner(context),
        rawChatId,
        chatId,
        scope: resolveChatScope(context),
        metadata: metaObj,
        integrity: String(metaObj?.integrity || '').trim(),
        mainChat: normalizeChatId(metaObj?.main_chat),
        anchor: computeChatAnchor(list),
        looseAnchor: computeLooseChatAnchor(list),
        floorIdAnchor: floorIdentityAnchor(list, 1),
        chatLength: list.length,
        hadMessages: list.length > 0,
    };
}

export function redactChatIdentity(ownership) {
    if (!ownership || typeof ownership !== 'object') return { id: 'none', ready: false };
    const sig = fnv1a([
        ownership.scope || '',
        ownership.chatId || '',
        ownership.integrity || '',
        ownership.anchor || '',
    ].join('|'));
    return {
        id: `cid_${sig}`,
        hasChatId: Boolean(ownership.chatId),
        hasIntegrity: Boolean(ownership.integrity),
        hasAnchor: Boolean(ownership.anchor),
        floors: Number(ownership.chatLength || 0),
    };
}

/**
 * Unified same-save continuity & cross-save isolation check shared by Story App and Journal.
 * - Strictly rejects true chat switches and branches (`same: false, uncertain: false`).
 * - Flags mid-reload / uninitialized states as uncertain (`same: false, uncertain: true`).
 * - Preserves continuity across first-time `integrity` initialization (`"" -> uuid`), `.jsonl` chatId suffix normalization,
 *   SillyTavern 1.13+ in-place `chat_metadata` object swaps, character card renames, and floor-1 edits on the same open save.
 */
export function verifySameChatOwnership(previous, context, metadata = context?.chatMetadata, chat = context?.chat) {
    if (!previous || typeof previous !== 'object') {
        return { same: false, uncertain: true, code: 'NO_OWNERSHIP', reason: '缺少原存档身份记录', transition: 'none' };
    }
    const cur = captureChatOwnership(context, metadata, chat);
    if (!cur.hasOwner || !cur.metadata) {
        return { same: false, uncertain: true, code: 'CHAT_NOT_READY', reason: '聊天尚未载入完成', transition: 'none' };
    }
    if (previous.chatId && cur.chatId && previous.chatId !== cur.chatId) {
        return { same: false, uncertain: false, code: 'CHAT_SWITCHED', reason: '当前聊天已切换', transition: 'chat_id_changed' };
    }
    if (!previous.mainChat && cur.mainChat && (!cur.chatId || cur.mainChat !== cur.chatId) && cur.metadata !== previous.metadata) {
        return { same: false, uncertain: false, code: 'CHAT_BRANCHED', reason: '当前聊天已切换到分支存档', transition: 'branched' };
    }
    if (previous.hadMessages && cur.chatLength === 0) {
        return { same: false, uncertain: true, code: 'CHAT_RELOADING', reason: '聊天消息正在重载', transition: 'none' };
    }

    const sameMetadataRef = Boolean(previous.metadata && cur.metadata === previous.metadata);
    const sameStoryObj = Boolean(previous.metadata?.bakemonoMemory && cur.metadata?.bakemonoMemory === previous.metadata.bakemonoMemory);
    const sameIntegrity = Boolean(previous.integrity && cur.integrity && previous.integrity === cur.integrity);
    const integrityInitialized = Boolean(!previous.integrity && cur.integrity);
    const integrityRotated = Boolean(previous.integrity && cur.integrity && previous.integrity !== cur.integrity);
    const sameId = Boolean(previous.chatId && cur.chatId && previous.chatId === cur.chatId);
    const list = Array.isArray(chat) ? chat : [];
    const anchorOk = !previous.anchor || !cur.anchor || anchorMatchesChat(previous.anchor, list, {
        savedLooseAnchor: previous.looseAnchor,
        savedFloorIdAnchor: previous.floorIdAnchor,
    });
    const scopeOk = !previous.scope || !cur.scope || previous.scope === cur.scope;

    // Hosts with optimistic-concurrency storage (e.g. Luker) rotate `chat_metadata.integrity` to a fresh UUID
    // on EVERY successful save of the same open chat. Accept that rotation ONLY when the same chatId, scope,
    // branch identity, and live metadata/floor-1 anchor all confirm continuity; reject all true chat/branch switches.
    const sameMainChat = previous.mainChat === cur.mainChat;
    const sameSaveIntegrityRotation = Boolean(
        integrityRotated
        && sameId
        && scopeOk
        && anchorOk
        && sameMainChat
        && (
            sameMetadataRef
            || sameStoryObj
            || (Boolean(previous.anchor && cur.anchor) && cur.chatLength >= 2)
        )
    );
    if (integrityRotated && !sameSaveIntegrityRotation) {
        return { same: false, uncertain: false, code: 'CHAT_SWITCHED', reason: '当前聊天存档已切换', transition: 'integrity_changed' };
    }

    if (!scopeOk) {
        const cardRenamedSameChat = sameIntegrity || sameMetadataRef || (sameId && previous.anchor && cur.anchor && anchorOk);
        if (!cardRenamedSameChat) {
            return { same: false, uncertain: false, code: 'CHAT_SWITCHED', reason: '角色或群聊已切换', transition: 'scope_changed' };
        }
    }

    if (!anchorOk) {
        const editedFloor1SameChat = sameIntegrity || sameMetadataRef || sameStoryObj
            || Boolean(previous.floorIdAnchor && cur.floorIdAnchor && previous.floorIdAnchor === cur.floorIdAnchor);
        if (!editedFloor1SameChat) {
            return { same: false, uncertain: false, code: 'CHAT_SWITCHED', reason: '首轮对话指纹不匹配，当前聊天已切换', transition: 'anchor_changed' };
        }
    }

    if (previous.chatId && !cur.chatId) {
        if (sameMetadataRef || sameIntegrity || sameStoryObj) {
            return { same: true, uncertain: false, code: 'OK', reason: '', transition: 'chat_id_transient_empty' };
        }
        return { same: false, uncertain: true, code: 'CHAT_NOT_READY', reason: '聊天 ID 暂时未就绪', transition: 'none' };
    }

    if (!previous.chatId && cur.chatId) {
        if (sameMetadataRef || sameIntegrity || sameStoryObj || (previous.anchor && cur.anchor && anchorOk && scopeOk)) {
            return { same: true, uncertain: false, code: 'OK', reason: '', transition: 'chat_id_initialized' };
        }
        return { same: false, uncertain: false, code: 'CHAT_SWITCHED', reason: '当前聊天已切换', transition: 'chat_id_appeared_different' };
    }

    if (!sameMetadataRef) {
        if (sameIntegrity || sameStoryObj) {
            return { same: true, uncertain: false, code: 'OK', reason: '', transition: 'metadata_swapped_same_integrity' };
        }
        if (sameSaveIntegrityRotation) {
            return { same: true, uncertain: false, code: 'OK', reason: '', transition: 'metadata_swapped_integrity_rotated' };
        }
        if (integrityInitialized) {
            const idOrAnchorConfirmed = sameId || (!previous.chatId && !cur.chatId && Boolean(previous.anchor && cur.anchor));
            if (idOrAnchorConfirmed && scopeOk && anchorOk) {
                return { same: true, uncertain: false, code: 'OK', reason: '', transition: 'metadata_swapped_integrity_initialized' };
            }
            return { same: false, uncertain: false, code: 'CHAT_SWITCHED', reason: '当前聊天存档已切换', transition: 'metadata_swapped_foreign' };
        }
        // Both previous.integrity and cur.integrity are empty: require matching chatId/scope and matching floor-1 anchor (or <=1 floor with sameId).
        const idConfirmed = sameId || (!previous.chatId && !cur.chatId && Boolean(previous.anchor && cur.anchor));
        if (idConfirmed && scopeOk && anchorOk && (previous.anchor || (sameId && cur.chatLength <= 1))) {
            return { same: true, uncertain: false, code: 'OK', reason: '', transition: 'metadata_swapped_no_integrity' };
        }
        const uncertain = !cur.anchor && cur.chatLength === 0;
        return {
            same: false,
            uncertain,
            code: uncertain ? 'CHAT_NOT_READY' : 'CHAT_SWITCHED',
            reason: uncertain ? '聊天正在重载' : '当前聊天存档已切换',
            transition: 'metadata_swapped_unverified',
        };
    }

    return {
        same: true,
        uncertain: false,
        code: 'OK',
        reason: '',
        transition: sameSaveIntegrityRotation ? 'integrity_rotated' : integrityInitialized ? 'integrity_initialized' : 'none',
    };
}

export function createChatGate({ getContext, getMetadata, getChat, onSameChatMetadataReplaced = null } = {}) {
    let loaded = null;
    let awaitingNewChatLoad = false;

    const hasStrictOwner = context => (context?.characterId !== undefined && context?.characterId !== null && context?.characterId !== '') || Boolean(context?.groupId);

    function markLoaded() {
        const context = getContext?.();
        const metadata = getMetadata?.();
        const chat = getChat?.();
        const snap = captureChatOwnership(context, metadata, chat);
        const canLoadWithoutChatId = !snap.chatId && snap.hadMessages && Boolean(snap.integrity || snap.anchor);
        if ((!snap.chatId && !canLoadWithoutChatId) || !hasStrictOwner(context) || !snap.metadata) {
            loaded = null;
            return false;
        }
        awaitingNewChatLoad = false;
        loaded = snap;
        return true;
    }

    // At start-up the chat may already be open, or still loading: only a chat that shows it was read counts.
    function markLoadedIfSettled() {
        const metadata = getMetadata?.();
        const chat = getChat?.();
        const hasMessages = (chat?.length || 0) > 0;
        if (hasMessages) awaitingNewChatLoad = false;
        if (awaitingNewChatLoad && !hasMessages) return false;
        if (!metadata?.integrity && !hasMessages) return false;
        // Never overwrite an already-loaded non-empty chat with an empty array during a mid-reload tick!
        if (loaded?.hadMessages && !hasMessages) return false;
        if (loaded && isReady()) return true;
        return markLoaded();
    }

    function isReady() {
        if (!loaded) return false;
        const context = getContext?.();
        if (!hasStrictOwner(context)) return false;
        const metadata = getMetadata?.();
        const chat = getChat?.();
        const verdict = verifySameChatOwnership(loaded, context, metadata, chat);
        if (!verdict.same) return false;

        const prevMeta = loaded.metadata;
        const cur = captureChatOwnership(context, metadata, chat);
        if (cur.chatId) loaded.chatId = cur.chatId;
        if (cur.rawChatId) loaded.rawChatId = cur.rawChatId;
        if (cur.scope) loaded.scope = cur.scope;
        if (cur.integrity) loaded.integrity = cur.integrity;
        if (cur.mainChat) loaded.mainChat = cur.mainChat;
        if (cur.hadMessages) loaded.hadMessages = true;
        if (cur.anchor) {
            loaded.anchor = cur.anchor;
            loaded.looseAnchor = cur.looseAnchor;
            if (cur.floorIdAnchor) loaded.floorIdAnchor = cur.floorIdAnchor;
        }
        if (metadata && metadata !== prevMeta) {
            loaded.metadata = metadata;
            try { onSameChatMetadataReplaced?.(prevMeta, metadata, verdict); } catch (err) {
                console.warn('[ST-iPhonie][Story] metadata swap hook error', err);
            }
        }
        return true;
    }

    /** True when a previously loaded chat genuinely switched in place (never on transient reloads or same-save integrity init). */
    function detectChatDrift() {
        if (!loaded) return false;
        const context = getContext?.();
        if (!context || !hasStrictOwner(context)) return false;
        const verdict = verifySameChatOwnership(loaded, context, getMetadata?.(), getChat?.());
        return !verdict.same && !verdict.uncertain;
    }

    // A delayed job remembers the chat it belongs to and checks it again before writing.
    function token() {
        return isReady() ? { ...loaded } : null;
    }
    function sameAs(previous) {
        if (!previous || !isReady()) return false;
        return verifySameChatOwnership(previous, getContext?.(), getMetadata?.(), getChat?.()).same;
    }

    return {
        markLoaded,
        markLoadedIfSettled,
        isReady,
        detectChatDrift,
        token,
        sameAs,
        currentOwnership: () => (loaded ? { ...loaded } : null),
        markSwitching: () => {
            if (loaded?.hadMessages) awaitingNewChatLoad = true;
            loaded = null;
        },
        forget: () => { loaded = null; awaitingNewChatLoad = false; },
    };
}

// The plugin's state lives in chat_metadata. While the chat is not ready, callers get a detached copy instead, so
// nothing is written into the metadata object SillyTavern is about to replace (or save) and every
// `ensureState() !== state` check sees a different chat.
const detached = new WeakMap();
export function isDetachedChatState(state) {
    return Boolean(state && typeof state === 'object' && state.__detached === true);
}

export function detachedChatState(metadata, createState) {
    const key = metadata && typeof metadata === 'object' ? metadata : detachedChatState;
    const created = !detached.has(key);
    if (created) {
        const draftState = createState();
        if (draftState && typeof draftState === 'object') {
            Object.defineProperty(draftState, '__detached', {
                value: true,
                enumerable: false,
                configurable: true,
            });
        }
        detached.set(key, draftState);
    }
    return { state: detached.get(key), created };
}

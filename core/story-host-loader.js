// Lightweight lifecycle shell for host-story.js so the tavern entry point does not statically parse ~140 story
// modules (~3.8 MiB) on chats where Story Memory is inactive, while preserving:
// - single-flight initialization shared by startup, CHAT_CHANGED, first-generation intercept, UI open, and cross-app recall;
// - immediate synchronous clearing of stale bakemono_* prompts on chat switch or inactive chats;
// - strict epoch guards discarding stale callbacks if the user switches chats while host-story.js is loading;
// - clean retry after transient dynamic-import or initialization failures.

export const STORY_STORAGE_KEY = 'bakemonoMemory';
export const STORY_INJECTION_KEY = 'bakemono_memory';

const PROMPT_NONE = -1;
const PROMPT_ROLE_SYSTEM = 0;

const KNOWN_STORY_PROMPT_KEYS = Object.freeze([
  STORY_INJECTION_KEY,
  `${STORY_INJECTION_KEY}_facts`,
  `${STORY_INJECTION_KEY}_rp`,
  `${STORY_INJECTION_KEY}_rp_state`,
  `${STORY_INJECTION_KEY}_inline_summary`,
  `${STORY_INJECTION_KEY}_inline_table`,
  'bakemono-rp-state-maintenance',
]);

export function isStoryHostConflicted(detectConflict = null) {
  if (typeof detectConflict === 'function') return !!detectConflict();
  return typeof globalThis.bakemonoMemoryRecallInterceptor === 'function';
}

function chatIdentity(ctx) {
  if (!ctx || typeof ctx !== 'object') return '';
  const meta = ctx.chatMetadata || ctx.chat_metadata || null;
  return String(
    (typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : '')
    || ctx.chatId
    || ctx.chat_id
    || meta?.integrity
    || ''
  ).trim();
}

export function hasOpenStoryChat(ctx) {
  if (!ctx || typeof ctx !== 'object') return false;
  const meta = ctx.chatMetadata || ctx.chat_metadata || null;
  if (!meta || typeof meta !== 'object') return false;
  if (chatIdentity(ctx)) return true;
  return Array.isArray(ctx.chat) && ctx.chat.length > 0;
}

/**
 * Pure check without mutating chatMetadata or extensionSettings:
 * true when the open chat already has active bakemonoMemory data OR global auto-activate is enabled
 * (and this chat was not explicitly disabled by the user).
 */
export function shouldLoadStoryHost(ctx, { detectConflict = null } = {}) {
  if (isStoryHostConflicted(detectConflict)) return false;
  if (!hasOpenStoryChat(ctx)) return false;
  const meta = ctx.chatMetadata || ctx.chat_metadata || null;
  const existing = meta?.[STORY_STORAGE_KEY];
  if (existing && typeof existing === 'object') {
    return existing.disabledByUser !== true;
  }
  const ext = ctx.extensionSettings?.[STORY_STORAGE_KEY];
  return ext?.autoActivateNewChats === true;
}

/** Synchronously removes any leftover story prompts so chat switches or inactive chats never leak old prompts. */
export function clearStoryPromptsImmediate(ctx, { detectConflict = null } = {}) {
  if (isStoryHostConflicted(detectConflict)) return;
  if (!ctx || typeof ctx.setExtensionPrompt !== 'function') return;
  const keys = new Set(KNOWN_STORY_PROMPT_KEYS);
  for (const existing of Object.keys(ctx.extensionPrompts || {})) {
    if (existing.startsWith(STORY_INJECTION_KEY)) keys.add(existing);
  }
  for (const key of keys) {
    try {
      ctx.setExtensionPrompt(key, '', PROMPT_NONE, 0, false, PROMPT_ROLE_SYSTEM);
    } catch { /* host not ready */ }
  }
}

export function createStoryHostLoader({
  context,
  backend,
  notice = () => {},
  loadModule = () => import('../host-story.js'),
  detectConflict = null,
  onError = null,
} = {}) {
  const getCtx = () => (typeof context === 'function' ? context() : context) || null;
  let host = null;
  let loadPromise = null;
  let modulePromise = null;
  let disposed = false;
  let chatEpoch = 0;
  let genCancelEpoch = 0;
  let turnSeq = 0;
  let lastError = null;
  let loadCount = 0;
  const pendingTurns = [];
  const pendingStandaloneCaptures = [];
  const terminatedTurnSeqs = new Set();

  const isConflicted = () => isStoryHostConflicted(detectConflict);

  function current() {
    return disposed ? null : host;
  }

  function isActiveCandidate() {
    return !disposed && shouldLoadStoryHost(getCtx(), { detectConflict });
  }

  function clearPendingTurns() {
    pendingTurns.length = 0;
    pendingStandaloneCaptures.length = 0;
    terminatedTurnSeqs.clear();
  }

  function loadHostModule() {
    if (modulePromise) return modulePromise;
    loadCount++;
    let loadedRaw;
    try { loadedRaw = loadModule(); }
    catch (syncErr) { loadedRaw = Promise.reject(syncErr); }
    const p = Promise.resolve(loadedRaw).catch(err => {
      if (modulePromise === p) modulePromise = null;
      throw err;
    });
    modulePromise = p;
    return p;
  }

  function prewarm() {
    if (disposed || host || loadPromise || modulePromise) return;
    if (!isActiveCandidate()) return;
    loadHostModule().catch(() => {});
  }

  function flushPendingTurns(instance) {
    const epoch = chatEpoch;
    const standalone = pendingStandaloneCaptures.splice(0, pendingStandaloneCaptures.length);
    const turns = pendingTurns.splice(0, pendingTurns.length);
    for (const item of standalone) {
      if (disposed || chatEpoch !== epoch) return;
      if (item.epoch === epoch) {
        try { instance[item.method]?.(item.payload); } catch { /* ignore */ }
      }
    }
    for (const turn of turns) {
      if (disposed || chatEpoch !== epoch) return;
      if (turn.epoch !== epoch) continue;
      try { instance.generationStarted?.(...turn.args); } catch { /* ignore */ }
      for (const cap of turn.captures) {
        if (disposed || chatEpoch !== epoch) return;
        try { instance[cap.method]?.(cap.payload); } catch { /* ignore */ }
      }
      if (turn.stopped) {
        try { instance.generationStopped?.(); } catch { /* ignore */ }
      } else if (turn.ended) {
        try { instance.generationEnded?.(); } catch { /* ignore */ }
      }
    }
  }

  function findOpenPendingTurn(epoch) {
    for (let i = pendingTurns.length - 1; i >= 0; i--) {
      const t = pendingTurns[i];
      if (t.epoch === epoch && !t.ended && !t.stopped) return i;
    }
    return -1;
  }

  function queueSyncCapture(method, payload) {
    if (disposed) return;
    if (host) {
      host[method]?.(payload);
      return;
    }
    if (!isActiveCandidate()) return;
    const idx = findOpenPendingTurn(chatEpoch);
    if (idx >= 0) {
      pendingTurns[idx].captures.push({ method, payload });
      return;
    }
    if (loadPromise) {
      pendingStandaloneCaptures.push({ epoch: chatEpoch, method, payload });
    }
  }

  function ensureLoaded({ reason = 'demand' } = {}) {
    if (disposed) return Promise.resolve(null);
    if (host) return Promise.resolve(host);
    if (loadPromise) return loadPromise;

    const startEpoch = chatEpoch;
    const pending = loadHostModule()
      .then(mod => {
        if (disposed) return null;
        const factory = mod?.createStoryHost;
        if (typeof factory !== 'function') {
          throw new Error('剧情模块缺少 createStoryHost 入口');
        }
        const instance = factory({
          context,
          backend,
          notice,
          ...(typeof detectConflict === 'function' ? { detectConflict } : {}),
        });
        if (disposed) {
          instance?.dispose?.();
          return null;
        }
        instance.initialize?.();
        if (chatEpoch !== startEpoch) {
          // A chat switch happened while host-story.js was downloading: bind strictly to the latest chat.
          instance.chatChanged?.();
        }
        host = instance;
        lastError = null;
        flushPendingTurns(instance);
        return host;
      })
      .catch(error => {
        lastError = error;
        clearPendingTurns();
        modulePromise = null;
        if (loadPromise === pending) loadPromise = null;
        try { onError?.(error, reason); } catch { /* ignore */ }
        throw error;
      });

    loadPromise = pending;
    return pending;
  }

  /** Resolves the loaded host ONLY if already loaded or the current chat needs Story Memory; returns null otherwise. */
  async function ensureIfActive(reason = 'active_check') {
    if (disposed) return null;
    if (host) return host;
    if (!isActiveCandidate()) return null;
    try {
      return await ensureLoaded({ reason });
    } catch {
      return null;
    }
  }

  function initialize() {
    if (disposed) return;
    if (host) {
      host.initialize?.();
      return;
    }
    const ctx = getCtx();
    if (!shouldLoadStoryHost(ctx, { detectConflict })) {
      clearStoryPromptsImmediate(ctx, { detectConflict });
      return;
    }
    ensureLoaded({ reason: 'initialize' }).catch(() => {});
  }

  async function intercept(chat, contextSize, abort, type) {
    if (disposed || isConflicted()) return;
    const ctx = getCtx();
    if (!host && !shouldLoadStoryHost(ctx, { detectConflict })) {
      clearStoryPromptsImmediate(ctx, { detectConflict });
      return;
    }
    const genEpoch = chatEpoch;
    const genChatId = chatIdentity(ctx);
    const cancelEpochAtStart = genCancelEpoch;
    const openIdx = !host ? findOpenPendingTurn(chatEpoch) : -1;
    const boundTurn = openIdx >= 0 ? pendingTurns[openIdx] : null;
    const loaded = host || await ensureLoaded({ reason: 'intercept' });
    // Stale task after chat switch, dispose, or stop/end of its bound generation turn exits silently without touching prompts.
    if (disposed || !loaded || chatEpoch !== genEpoch || (boundTurn && genCancelEpoch !== cancelEpochAtStart)) {
      return;
    }
    if (boundTurn && (boundTurn.stopped || boundTurn.ended || terminatedTurnSeqs.has(boundTurn.seq))) {
      return;
    }
    const liveChatId = chatIdentity(getCtx());
    if (genChatId && liveChatId && genChatId !== liveChatId) {
      return;
    }
    return await loaded.intercept(chat, contextSize, abort, type);
  }

  function chatChanged() {
    if (disposed) return;
    chatEpoch++;
    clearPendingTurns();
    const ctx = getCtx();
    clearStoryPromptsImmediate(ctx, { detectConflict });
    if (host) {
      host.chatChanged?.();
      return;
    }
    if (shouldLoadStoryHost(ctx, { detectConflict })) {
      ensureLoaded({ reason: 'chat_changed' }).catch(() => {});
    }
  }

  function chatLoaded() {
    if (disposed) return;
    if (host) {
      host.chatLoaded?.();
      return;
    }
    const ctx = getCtx();
    if (!shouldLoadStoryHost(ctx, { detectConflict })) {
      clearStoryPromptsImmediate(ctx, { detectConflict });
      return;
    }
    ensureLoaded({ reason: 'chat_loaded' }).catch(() => {});
  }

  function forwardIfActive(reason, invoke) {
    if (disposed) return;
    if (host) {
      invoke(host);
      return;
    }
    if (!isActiveCandidate()) return;
    const myEpoch = chatEpoch;
    ensureLoaded({ reason }).then(loaded => {
      if (disposed || !loaded || chatEpoch !== myEpoch) return;
      invoke(loaded);
    }, () => {});
  }

  function fallbackSnapshot() {
    const ctx = getCtx();
    const chatOpen = hasOpenStoryChat(ctx);
    const conflict = isConflicted();
    const ext = ctx?.extensionSettings?.[STORY_STORAGE_KEY];
    const autoActivateNewChats = ext?.autoActivateNewChats === true;
    const meta = ctx?.chatMetadata || ctx?.chat_metadata || null;
    const existing = meta?.[STORY_STORAGE_KEY];
    const hasData = Boolean(existing && typeof existing === 'object');
    const activated = !conflict && chatOpen && hasData && existing.disabledByUser !== true;
    return {
      chatOpen,
      activated,
      conflict,
      loading: Boolean(loadPromise && !host),
      autoActivateNewChats,
      hasExistingData: hasData,
      chatToken: '',
      mode: existing?.workflowMode || 'tagged',
      summaries: { story: [], stage: [], epic: [], counts: { story: 0, stage: 0, epic: 0 } },
      drafts: [],
      queue: { tasks: [], running: false, paused: false },
      facts: { cards: [], conflicts: [], canUndo: false, kinds: [] },
      vector: { enabled: false, indexedCount: 0, lastHits: [] },
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    chatEpoch++;
    clearPendingTurns();
    loadPromise = null;
    modulePromise = null;
    const h = host;
    host = null;
    try { h?.dispose?.(); } catch { /* ignore */ }
  }

  return {
    current,
    isLoaded: () => Boolean(host && !disposed),
    isLoading: () => Boolean(loadPromise && !host && !disposed),
    isActivated: () => (host ? Boolean(host.isActivated?.()) : isActiveCandidate()),
    isConflicted,
    loadCount: () => loadCount,
    lastError: () => lastError,
    chatEpoch: () => chatEpoch,
    prewarm,
    ensureLoaded,
    ensureIfActive,
    initialize,
    intercept,
    chatChanged,
    chatLoaded,
    generationStarted(type, options, dryRun) {
      if (disposed) return;
      if (host) {
        host.generationStarted?.(type, options, dryRun);
        return;
      }
      if (!isActiveCandidate()) return;
      // Drop earlier stale or empty-terminated turns before queuing the new active turn.
      for (let i = pendingTurns.length - 1; i >= 0; i--) {
        const t = pendingTurns[i];
        if (t.epoch !== chatEpoch || ((t.stopped || t.ended) && t.captures.length === 0)) {
          pendingTurns.splice(i, 1);
        }
      }
      pendingTurns.push({ seq: ++turnSeq, epoch: chatEpoch, args: [type, options, dryRun], captures: [], ended: false, stopped: false });
      ensureLoaded({ reason: 'generation_started' }).catch(() => {});
    },
    generationEnded() {
      if (disposed) return;
      if (host) {
        host.generationEnded?.();
        return;
      }
      genCancelEpoch++;
      const idx = findOpenPendingTurn(chatEpoch);
      if (idx >= 0) {
        const turn = pendingTurns[idx];
        turn.ended = true;
        terminatedTurnSeqs.add(turn.seq);
        if (turn.captures.length === 0) pendingTurns.splice(idx, 1);
      }
    },
    generationStopped() {
      if (disposed) return;
      if (host) {
        host.generationStopped?.();
        return;
      }
      genCancelEpoch++;
      const idx = findOpenPendingTurn(chatEpoch);
      if (idx >= 0) {
        const turn = pendingTurns[idx];
        turn.stopped = true;
        terminatedTurnSeqs.add(turn.seq);
        if (turn.captures.length === 0) pendingTurns.splice(idx, 1);
      }
    },
    noteCompletionSettingsReady(payload) {
      queueSyncCapture('noteCompletionSettingsReady', payload);
    },
    scheduleMessageReceived() {
      forwardIfActive('message_received', h => h.scheduleMessageReceived?.());
    },
    async messageSent() {
      if (disposed) return;
      if (host) return await host.messageSent?.();
      if (!isActiveCandidate()) return;
      const myEpoch = chatEpoch;
      const loaded = await ensureLoaded({ reason: 'message_sent' });
      if (disposed || !loaded || chatEpoch !== myEpoch) return;
      return await loaded.messageSent?.();
    },
    messageChanged(event, args) {
      forwardIfActive('message_changed', h => h.messageChanged?.(event, args));
    },
    finalizeChatPrompt(payload) {
      queueSyncCapture('finalizeChatPrompt', payload);
    },
    recordLastPrompt(payload) {
      queueSyncCapture('recordLastPrompt', payload);
    },
    foregroundResume() {
      forwardIfActive('foreground_resume', h => h.foregroundResume?.());
    },
    flushVectorSidecar() {
      return host?.flushVectorSidecar?.() || Promise.resolve();
    },
    fallbackSnapshot,
    dispose,
  };
}

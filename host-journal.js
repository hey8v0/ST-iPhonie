// Tavern-side host for the Journal (手账) RPG HUD app.
// Reads MVU variables + prose status blocks + optional Story facts + VN sprites + Wardrobe wears,
// manages per-chat independent manual/extracted entries, jumps to tavern floors, and injects queued actions once.

import {
  anchorMatchesChat,
  captureChatOwnership,
  computeChatAnchor,
  computeLooseChatAnchor,
  floorIdentityAnchor,
  normalizeChatId,
  resolveChatId,
  resolveChatScope,
  sameNormalizedChatId,
  verifySameChatOwnership,
} from './core/story/core/chat-ready.js';
import { extractMvuFromChat, parseMvuState } from './core/journal/mvu-parser.js';
import {
  JOURNAL_ACTION_MAX,
  emptyManualStore,
  normalizeManualStore,
  buildJournalView,
  isPlaceholderJournalName,
  isNonPersonCardName,
  journalActionPrompt,
  journalChatContext,
  buildJournalExtractPrompt,
  parseJournalExtractReply,
} from './core/journal/model.js';
import {
  CALENDAR_PRESETS,
  defaultCalendarConfig,
  emptyCalendarStore,
  normalizeCalendarStore,
  guessWorldCalendar,
  advanceCalendarDate,
  makeDateKey,
  formatCalendarDate,
  rollOfflineWorldEvents,
  buildCalendarAmbientPrompt,
  buildCalendarSetupPrompt,
  parseCalendarSetupReply,
  buildWorldDicePrompt,
  parseWorldDiceReply,
  buildChronicleByDate,
} from './core/journal/calendar.js';

const META_KEY = 'stIphonieJournal';
const CHAT_SYNC_KEY = 'st-iphonie-journal-chat-sync';
const clip = (s, max = 100) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const normItemKey = s => String(s || '').trim().toLowerCase().replace(/[\s「」『』“”"'·・,，。.、()（）【】[\]]+/g, '');
const normRoleKey = s => String(s || '').trim().toLowerCase().replace(/[\s「」『』“”"'·・•‧,，。.、()（）【】[\]]+/g, '');
const LATIN_ONLY_RE = /^[A-Za-z0-9_.\-\s]+$/;
const ROLE_SEP_RE = /[\s·・•‧\-—_,，/]+/;
const GENERIC_ROLE_TOKEN_RE = /^(?:老师|同学|学长|学姐|学弟|学妹|教授|校长|医生|护士|管家|女仆|侍女|执事|骑士|王子|公主|国王|皇后|陛下|殿下|大人|总裁|老板|经理|秘书|助理|警官|侦探|律师|记者|店主|掌柜|小二|师傅|师父|师兄|师姐|师弟|师妹|前辈|后辈|哥哥|姐姐|弟弟|妹妹|父亲|母亲|爸爸|妈妈|叔叔|阿姨|爷爷|奶奶|先生|小姐|夫人|女士|男士|少年|少女|青年|大叔|路人|村民|士兵|侍卫|黑衣人|陌生人|神秘人|系统|助手|ai|mr|mrs|ms|dr|sir|miss|lady|lord|prof|captain|master)$/i;
const escapeRe = s => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function stripNoiseForRoleScan(raw) {
  return String(raw || '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(thinking|think|reasoning|thought|analysis|script|style|status|statusblock|statusbar)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
}

function tokenMentioned(corpus, token, allowShortLatin = false) {
  const t = String(token || '').trim();
  if (!t || isPlaceholderJournalName(t)) return false;
  if (LATIN_ONLY_RE.test(t)) {
    if (!allowShortLatin && t.length < 3) return false;
    return new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRe(t)}(?![A-Za-z0-9_])`, 'i').test(corpus);
  }
  return t.length >= 2 && corpus.includes(t);
}

export function createJournalHost({
  context,
  settings,
  backend,
  storyHost = () => null,
  vnHost = () => null,
  storyClock = null,
  notice = () => {},
} = {}) {
  const pendingByChat = new Map();
  const memoryManualByChat = new Map();
  const chatSyncMemByScope = new Map();
  let extracting = false;
  let disposed = false;

  const chatSyncStorageKey = () => {
    let scope = '';
    try { scope = String(settings?.()?.scope || '').trim(); } catch { /* ignore */ }
    return scope ? `${CHAT_SYNC_KEY}:${scope}` : CHAT_SYNC_KEY;
  };
  const readChatSyncPref = () => {
    const key = chatSyncStorageKey();
    if (chatSyncMemByScope.has(key)) return chatSyncMemByScope.get(key) === true;
    try {
      const storage = globalThis.localStorage;
      if (storage?.getItem) {
        const raw = storage.getItem(key);
        if (raw === '1' || raw === '0') {
          const val = raw === '1';
          chatSyncMemByScope.set(key, val);
          return val;
        }
        if (key !== CHAT_SYNC_KEY) {
          const legacy = storage.getItem(CHAT_SYNC_KEY);
          if (legacy === '1' || legacy === '0') return legacy === '1';
        }
      }
    } catch { /* ignore */ }
    return false;
  };

  const ctxOf = () => { try { return context?.() || null; } catch { return null; } };
  const userName = () => {
    const c = ctxOf();
    return String(c?.name1 || backend?.userName?.() || '我').trim() || '我';
  };
  const cardName = () => {
    const c = ctxOf();
    if (!c) return '';
    if (c.groupId) return String(c.groups?.find?.(g => g.id === c.groupId)?.name || '').trim();
    return String(c.name2 || c.characters?.[c.characterId]?.name || '').trim();
  };
  const chatKey = (c = ctxOf()) => {
    if (!c) return 'default';
    const liveId = normalizeChatId(resolveChatId(c));
    const scope = resolveChatScope(c) || 'default';
    // Keep the per-chat bucket key invariant across OCC `integrity` rotations (e.g. Luker) when `chatId` is known;
    // true cross-chat isolation is always enforced via `verifySameChatOwnership`.
    if (liveId) return `${scope}|${liveId}`;
    const integrity = String(c.chatMetadata?.integrity || '').trim();
    const anchor = computeChatAnchor(c.chat);
    const suffix = integrity || anchor;
    return suffix ? `${scope}#${suffix}` : scope;
  };

  function adoptSameSaveKeyTransition(prevOwnership, prevKey, nextCtx = ctxOf()) {
    const nextKey = chatKey(nextCtx);
    if (!prevKey || nextKey === prevKey) return nextKey;
    const verdict = verifySameChatOwnership(prevOwnership, nextCtx);
    if (!verdict.same) return nextKey;
    if (pendingByChat.has(prevKey) && !pendingByChat.has(nextKey)) {
      pendingByChat.set(nextKey, pendingByChat.get(prevKey));
      pendingByChat.delete(prevKey);
    }
    if (memoryManualByChat.has(prevKey) && !memoryManualByChat.has(nextKey)) {
      memoryManualByChat.set(nextKey, memoryManualByChat.get(prevKey));
      memoryManualByChat.delete(prevKey);
    }
    return nextKey;
  }

  const emit = (detail = {}) => {
    if (disposed) return;
    try { backend?.emit?.('journal', detail); } catch { /* ignore */ }
  };

  const floorAnchor = (chat, floor) => {
    if (!Array.isArray(chat) || !Number.isInteger(floor) || floor < 0 || floor >= chat.length) return '';
    const m = chat[floor];
    return m && typeof m === 'object' ? computeChatAnchor([null, m]) : '';
  };

  function readMemoryManual(key, c, currentChatId, currentIntegrity, hasHostMeta) {
    const rec = memoryManualByChat.get(key);
    if (!rec) return emptyManualStore();
    if (!hasHostMeta) return normalizeManualStore(rec.store);
    const hasExplicitId = Boolean(currentChatId || currentIntegrity);
    if (hasExplicitId) {
      const idOk = !currentChatId || !rec.ownerChatId || sameNormalizedChatId(currentChatId, rec.ownerChatId);
      const intOk = !currentIntegrity || !rec.ownerIntegrity || currentIntegrity === rec.ownerIntegrity;
      return idOk && intOk ? normalizeManualStore(rec.store) : emptyManualStore();
    }
    // Unsaved chat without chatId or integrity: only reuse memory fallback if still the exact same chatMetadata object.
    return rec.metaRef && rec.metaRef === c.chatMetadata ? normalizeManualStore(rec.store) : emptyManualStore();
  }

  function rememberManual(key, store, c) {
    memoryManualByChat.set(key, {
      store,
      ownerChatId: normalizeChatId(resolveChatId(c)),
      ownerIntegrity: String(c?.chatMetadata?.integrity || '').trim(),
      metaRef: (c && typeof c.chatMetadata === 'object' && c.chatMetadata !== null) ? c.chatMetadata : null,
    });
  }

  function readManualStore() {
    const c = ctxOf(), key = chatKey(c);
    const hasHostMeta = Boolean(c && typeof c.chatMetadata === 'object' && c.chatMetadata !== null);
    const meta = hasHostMeta ? c.chatMetadata[META_KEY] : null;
    const rawMeta = meta && typeof meta === 'object' ? meta : null;
    const currentChatIdNow = normalizeChatId(resolveChatId(c));
    const currentIntegrityNow = String(c?.chatMetadata?.integrity || '').trim();
    const store = rawMeta
      ? normalizeManualStore(rawMeta)
      : readMemoryManual(key, c, currentChatIdNow, currentIntegrityNow, hasHostMeta);
    const chatLen = Array.isArray(c?.chat) ? c.chat.length : 0;
    // Pause sanitization while SillyTavern is mid-reload with an empty chat array so real data is never wiped.
    if (!c || (rawMeta && chatLen === 0)) {
      return store;
    }
    const currentScope = resolveChatScope(c);
    const currentChatId = normalizeChatId(resolveChatId(c));
    const currentIntegrity = String(c?.chatMetadata?.integrity || '').trim();
    const currentAnchor = computeChatAnchor(c?.chat);
    const currentLooseAnchor = computeLooseChatAnchor(c?.chat);
    const currentFloor1Id = floorIdentityAnchor(c?.chat, 1);
    const mainChat = normalizeChatId(c?.chatMetadata?.main_chat);
    const ownerChatId = normalizeChatId(rawMeta?.ownerChatId);
    const ownerIntegrity = String(rawMeta?.ownerIntegrity || '').trim();

    const sameOwnChatId = Boolean(ownerChatId && currentChatId && sameNormalizedChatId(ownerChatId, currentChatId));
    const explicitOwnerMatchesThisSave = Boolean(
      (ownerIntegrity && currentIntegrity && ownerIntegrity === currentIntegrity)
      || sameOwnChatId
    );
    const anchorConfirmed = !rawMeta?.ownerAnchor || !currentAnchor || anchorMatchesChat(rawMeta.ownerAnchor, c?.chat, {
      savedLooseAnchor: rawMeta.ownerLooseAnchor,
      savedFloorIdAnchor: rawMeta.ownerFloorIdAnchor,
    });
    const hasPositiveAnchorMatch = Boolean(rawMeta?.ownerAnchor && currentAnchor && anchorConfirmed);
    const rawScopeMismatch = Boolean(rawMeta?.ownerScope && currentScope && rawMeta.ownerScope !== currentScope);
    // Luker rotates `chat_metadata.integrity` on every save of the same chat: do not misclassify as branch/foreign.
    const integrityRotatedSameChat = Boolean(
      ownerIntegrity && currentIntegrity && ownerIntegrity !== currentIntegrity
      && sameOwnChatId && !rawScopeMismatch && anchorConfirmed
    );
    const explicitOwnerDiffers = Boolean(
      (ownerChatId && currentChatId && !sameNormalizedChatId(ownerChatId, currentChatId))
      || (ownerIntegrity && currentIntegrity && ownerIntegrity !== currentIntegrity && !integrityRotatedSameChat)
    );
    const uncleanedBranchFromParent = Boolean(
      mainChat
      && (!currentChatId || !sameNormalizedChatId(mainChat, currentChatId))
      && !explicitOwnerMatchesThisSave
      && normalizeChatId(rawMeta?.branchCleanedFor) !== (currentChatId || mainChat)
    );
    const isBranchOwnerShift = Boolean(rawMeta && !rawMeta.carriedOver && (explicitOwnerDiffers || uncleanedBranchFromParent));
    const sameConfirmedChat = !isBranchOwnerShift && explicitOwnerMatchesThisSave;

    // Card avatar/display-name updates (`character:夏尔` -> `character:ciel.png`) on the same confirmed chat or matching conversation anchor are never foreign leaks.
    const scopeMismatch = rawScopeMismatch && !sameConfirmedChat && !hasPositiveAnchorMatch;

    const futureFloor = chatLen > 0 && Number.isInteger(store.extractedFloor) && store.extractedFloor >= chatLen;
    const extractedAnchorNow = floorAnchor(c?.chat, store.extractedFloor);
    const anchorMismatch = Boolean(rawMeta?.ownerAnchor && currentAnchor && !anchorConfirmed && !rawMeta.carriedOver && !sameConfirmedChat);
    const extractedAnchorMismatch = Boolean(rawMeta?.extractedFloorAnchor && extractedAnchorNow && rawMeta.extractedFloorAnchor !== extractedAnchorNow && !rawMeta.carriedOver && !sameConfirmedChat);
    const branchNeedsReset = isBranchOwnerShift && store.extractedFloor >= 0 && (futureFloor || !rawMeta.extractedFloorAnchor || extractedAnchorMismatch);

    const foreignChatLeak = Boolean(
      scopeMismatch
      || (rawMeta && !rawMeta.carriedOver && (anchorMismatch || (!mainChat && explicitOwnerDiffers)))
    );

    if (foreignChatLeak || futureFloor || extractedAnchorMismatch || branchNeedsReset) {
      if (foreignChatLeak) {
        Object.assign(store, emptyManualStore());
      } else {
        store.items = store.items.filter(x => x?.from === 'manual');
        store.quests = store.quests.filter(x => x?.from === 'manual');
        store.places = store.places.filter(x => x?.from === 'manual');
        for (const [k, v] of Object.entries(store.notes || {})) {
          if (v?.from !== 'manual') delete store.notes[k];
        }
      }
      store.world = { time: '', weather: '', location: '' };
      store.extractedFloor = -1;
      const stamped = {
        ...store,
        ownerScope: currentScope,
        ownerChatId: currentChatId,
        ownerIntegrity: currentIntegrity,
        ownerAnchor: currentAnchor,
        ownerLooseAnchor: currentLooseAnchor,
        ownerFloorIdAnchor: currentFloor1Id,
        extractedFloorAnchor: '',
        ...(mainChat && (!currentChatId || !sameNormalizedChatId(mainChat, currentChatId)) ? { branchCleanedFor: currentChatId || mainChat } : {}),
      };
      rememberManual(key, store, c);
      if (c && typeof c.chatMetadata === 'object' && c.chatMetadata !== null) {
        c.chatMetadata[META_KEY] = stamped;
        try { (c.saveMetadataDebounced || c.saveMetadata)?.call(c)?.catch?.(() => {}); } catch { /* ignore */ }
      }
    } else if (rawMeta && c && typeof c.chatMetadata === 'object' && c.chatMetadata !== null) {
      // Seamlessly upgrade legacy pre-1.0.74 metadata stamps in memory without touching user or extracted entries.
      const needsUpgradeStamp = (currentChatId && !ownerChatId)
        || (currentIntegrity && !ownerIntegrity)
        || (currentLooseAnchor && !rawMeta.ownerLooseAnchor)
        || (currentFloor1Id && !rawMeta.ownerFloorIdAnchor)
        || (currentAnchor && rawMeta.ownerAnchor && rawMeta.ownerAnchor !== currentAnchor && anchorConfirmed);
      if (needsUpgradeStamp) {
        c.chatMetadata[META_KEY] = {
          ...rawMeta,
          ownerScope: currentScope || rawMeta.ownerScope || '',
          ownerChatId: currentChatId || rawMeta.ownerChatId || '',
          ownerIntegrity: currentIntegrity || rawMeta.ownerIntegrity || '',
          ownerAnchor: currentAnchor || rawMeta.ownerAnchor || '',
          ownerLooseAnchor: currentLooseAnchor || rawMeta.ownerLooseAnchor || '',
          ownerFloorIdAnchor: currentFloor1Id || rawMeta.ownerFloorIdAnchor || '',
        };
      }
    }
    return store;
  }

  function writeManualStore(next) {
    const normalized = normalizeManualStore(next);
    const c = ctxOf(), key = chatKey(c);
    const currentChatId = normalizeChatId(resolveChatId(c));
    const mainChat = normalizeChatId(c?.chatMetadata?.main_chat);
    rememberManual(key, normalized, c);
    if (c && typeof c.chatMetadata === 'object' && c.chatMetadata !== null) {
      c.chatMetadata[META_KEY] = {
        ...normalized,
        ownerScope: resolveChatScope(c),
        ownerChatId: currentChatId,
        ownerIntegrity: String(c?.chatMetadata?.integrity || '').trim(),
        ownerAnchor: computeChatAnchor(c?.chat),
        ownerLooseAnchor: computeLooseChatAnchor(c?.chat),
        ownerFloorIdAnchor: floorIdentityAnchor(c?.chat, 1),
        extractedFloorAnchor: floorAnchor(c?.chat, normalized.extractedFloor),
        ...(mainChat && (!currentChatId || !sameNormalizedChatId(mainChat, currentChatId)) ? { branchCleanedFor: currentChatId || mainChat } : {}),
      };
      try { (c.saveMetadataDebounced || c.saveMetadata)?.call(c)?.catch?.(() => {}); } catch { /* ignore */ }
    }
    return normalized;
  }

  function actionsFor(key = chatKey()) {
    return [...(pendingByChat.get(key) || [])];
  }

  function ensureSameJournalChat(capturedOwnership, prevKey) {
    if (disposed) throw Error('当前聊天已切换，请重试');
    const nowCtx = ctxOf();
    const nowKey = chatKey(nowCtx);
    if (capturedOwnership?.hasOwner) {
      const verdict = verifySameChatOwnership(capturedOwnership, nowCtx);
      if (!verdict.same) {
        throw Error(verdict.uncertain ? '当前聊天正在载入，请稍后重试' : '当前聊天已切换，请重试');
      }
      return adoptSameSaveKeyTransition(capturedOwnership, prevKey, nowCtx);
    }
    if (nowKey !== prevKey) throw Error('当前聊天已切换，请重试');
    return nowKey;
  }

  function liveCardKeyOf(c = ctxOf()) {
    if (!c) return '';
    if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '') {
      return `group:${c.groupId}`;
    }
    const ch = c.characters?.[c.characterId];
    return ch?.avatar && ch.avatar !== 'none' ? `card:${ch.avatar}` : '';
  }

  function currentCardKeys(c = ctxOf()) {
    const keys = new Set();
    const add = v => { const s = String(v || '').trim(); if (s) keys.add(s); };
    const liveKey = liveCardKeyOf(c);
    if (liveKey) add(liveKey);
    const spaceKey = String(backend?.space?.key || '').trim();
    const spaceMatchesLive = !liveKey || !spaceKey || spaceKey === liveKey;
    if (spaceMatchesLive) {
      add(spaceKey);
      add(backend?.space?.save);
      const here = backend?.here?.();
      if (here && !here.pending) {
        add(here.key);
        add(here.save);
      }
    }
    return keys;
  }

  function currentCardMemberNames(c = ctxOf()) {
    const names = new Set();
    const add = raw => {
      const k = normRoleKey(raw);
      if (k && !isPlaceholderJournalName(raw)) names.add(k);
    };
    const isGroup = c?.groupId !== undefined && c?.groupId !== null && c?.groupId !== '';
    if (isGroup) {
      const g = c.groups?.find?.(x => String(x?.id) === String(c.groupId));
      for (const avatar of (g?.members || [])) {
        const ch = c.characters?.find?.(x => x?.avatar === avatar);
        if (ch?.name) add(ch.name);
      }
    } else {
      add(cardName());
    }
    const liveKey = liveCardKeyOf(c);
    const spaceKey = String(backend?.space?.key || '').trim();
    if (!liveKey || !spaceKey || spaceKey === liveKey) {
      for (const m of (backend?.space?.members || [])) add(m);
    }
    return names;
  }

  function scopeRolesForCard(rawRoles, c = ctxOf()) {
    const activeKeys = currentCardKeys(c);
    const memberNorms = currentCardMemberNames(c);
    const roleGroups = Array.isArray(settings?.()?.roleGroups) ? settings().roleGroups : [];
    const groupCardById = new Map();
    for (const g of roleGroups) {
      if (g?.id && g?.card) groupCardById.set(String(g.id), String(g.card).trim());
    }
    const scoped = [];
    const ownRoleNames = new Set();
    for (const r of (Array.isArray(rawRoles) ? rawRoles : [])) {
      const rn = String(r?.name || '').trim();
      if (!rn || isPlaceholderJournalName(rn)) continue;
      const rCards = Array.isArray(r.cards) ? r.cards.map(x => String(x || '').trim()).filter(Boolean) : [];
      const groupCard = r.group ? (groupCardById.get(String(r.group)) || '') : '';
      const ownerKeys = groupCard && !rCards.includes(groupCard) ? [...rCards, groupCard] : rCards;
      const isCardMember = memberNorms.has(normRoleKey(rn));
      const matchesCard = activeKeys.size > 0 && ownerKeys.some(k => activeKeys.has(k));
      // Strictly drop roles explicitly owned by OTHER character cards (unless they are an active group/card member).
      if (activeKeys.size > 0 && ownerKeys.length > 0 && !matchesCard && !isCardMember) continue;
      scoped.push(r);
      if (matchesCard || isCardMember) ownRoleNames.add(normRoleKey(rn));
    }
    return { scoped, ownRoleNames, activeKeys };
  }

  async function snapshot({ includeStory = true } = {}) {
    const c = ctxOf(), key = chatKey(c);
    const capturedOwnership = captureChatOwnership(c);
    const chat = Array.isArray(c?.chat) ? c.chat : [];
    const spacePending = !!backend?.here?.()?.pending;
    const rawRoles = spacePending
      ? []
      : (backend?.rolesHere?.() || backend?.seen?.routes || settings?.()?.routes || []);
    const { scoped: roles, ownRoleNames, activeKeys } = scopeRolesForCard(rawRoles, c);
    let storyFacts = [];
    if (includeStory) {
      try {
        const host = storyHost?.();
        if (typeof host?.getFactCards === 'function') {
          storyFacts = host.getFactCards();
        } else {
          const st = host?.snapshot?.();
          if (st?.activated && Array.isArray(st.facts?.cards)) storyFacts = st.facts.cards;
        }
      } catch { /* Story App optional */ }
    }

    const knownNames = [
      cardName(),
      ...roles.map(r => r?.name).filter(Boolean),
      ...storyFacts.filter(f => f?.kind === 'person').map(f => f.name),
    ].filter(n => n && !isPlaceholderJournalName(n));

    const extracted = extractMvuFromChat(chat, c?.chatMetadata || null);
    const mvu = extracted.current
      ? parseMvuState(extracted.current, extracted.previous, {
        knownNames,
        userName: userName(),
        floor: extracted.floor,
        source: extracted.source,
      })
      : null;

    let wears = [];
    try {
      const w = await backend?.wardrobe?.();
      if (Array.isArray(w?.wears)) {
        wears = activeKeys.size
          ? w.wears.filter(entry => !entry?.space || activeKeys.has(String(entry.space).trim()))
          : w.wears;
      }
    } catch { /* wardrobe optional */ }

    const activeKey = ensureSameJournalChat(capturedOwnership, key);
    const liveCtx = ctxOf();
    const liveChat = Array.isArray(liveCtx?.chat) ? liveCtx.chat : chat;
    const isGroupChat = liveCtx?.groupId !== undefined && liveCtx?.groupId !== null && liveCtx?.groupId !== '';
    const vn = vnHost?.();
    const recentSlice = liveChat.slice(-40);
    const recentCorpus = recentSlice.map(m => stripNoiseForRoleScan(m?.mes || '')).join('\n');
    const chatNames = [];
    const seenChatNames = new Set();
    const pushChatName = raw => {
      const n = String(raw || '').trim();
      if (!n || isPlaceholderJournalName(n) || seenChatNames.has(n)) return;
      seenChatNames.add(n);
      chatNames.push(n);
    };
    const activeCard = cardName();
    const activeCardNorm = normRoleKey(activeCard);
    const isExplicitRole = candidate => {
      const k = normRoleKey(candidate);
      return Boolean(k && roles.some(r => normRoleKey(r?.name) === k));
    };
    const skipSimulatorCardSpeaker = Boolean(!isGroupChat && activeCard && !isExplicitRole(activeCard) && isNonPersonCardName(activeCard));
    for (const msg of recentSlice) {
      if (!msg || msg.is_system || msg.is_user) continue;
      if (!msg.name) continue;
      if (skipSimulatorCardSpeaker && normRoleKey(msg.name) === activeCardNorm) continue;
      if (isNonPersonCardName(msg.name) && !isExplicitRole(msg.name)) continue;
      pushChatName(msg.name);
    }
    for (const r of roles) {
      const rn = String(r?.name || '').trim();
      if (!rn || isPlaceholderJournalName(rn)) continue;
      const inCurrentCard = ownRoleNames.has(normRoleKey(rn));
      if (tokenMentioned(recentCorpus, rn)) {
        pushChatName(rn);
        continue;
      }
      if (!ROLE_SEP_RE.test(rn)) continue;
      const firstToken = rn.split(ROLE_SEP_RE)[0]?.trim() || '';
      if (!firstToken || isPlaceholderJournalName(firstToken) || GENERIC_ROLE_TOKEN_RE.test(firstToken)) continue;
      const minLen = inCurrentCard ? 2 : 3;
      if (!LATIN_ONLY_RE.test(firstToken) && firstToken.length < minLen) continue;
      if (tokenMentioned(recentCorpus, firstToken)) {
        pushChatName(rn);
      }
    }

    const manualStore = readManualStore();
    let economyView = null;
    if (includeStory) {
      try { economyView = storyHost?.()?.getEconomyJournalView?.() || null; } catch { /* optional */ }
    }
    const view = buildJournalView({
      mvu,
      economyView,
      facts: storyFacts,
      manual: manualStore,
      roles,
      wears,
      chatNames,
      userName: userName(),
      cardName: cardName(),
      isGroupChat,
      pendingActions: actionsFor(activeKey),
      totalFloors: liveChat.length,
      spriteOf: name => vn?.bookSprite?.(name) || '',
    });
    for (const ch of (view.characters || [])) {
      const customPid = manualStore.itemPhotos?.[normItemKey(`char_${ch.name}`)] || '';
      if (customPid) ch.customPhotoId = customPid;
    }

    const cardObj = liveCtx?.characters?.[liveCtx?.characterId] || null;
    const cardText = [
      cardName(),
      cardObj?.description || cardObj?.data?.description || '',
      cardObj?.scenario || cardObj?.data?.scenario || '',
    ].filter(Boolean).join('\n');
    const liveTimeText = view.world?.time || storyClock?.latestTime?.() || '';
    const liveWeatherText = view.world?.weather || '';
    const calStored = normalizeCalendarStore(manualStore.calendar);
    let effectiveCal = calStored;
    if (!calStored.configured) {
      const guessed = guessWorldCalendar({
        cardText,
        timeText: liveTimeText,
        weatherText: liveWeatherText,
        recentText: recentCorpus.slice(-1200),
      });
      effectiveCal = normalizeCalendarStore({
        ...calStored,
        config: guessed.config,
        atmosphere: {
          env: calStored.atmosphere.env || guessed.atmosphere.env || liveWeatherText,
          omen: calStored.atmosphere.omen || guessed.atmosphere.omen,
          note: calStored.atmosphere.note || '',
        },
      });
    } else if (!calStored.atmosphere.env && liveWeatherText) {
      effectiveCal = { ...calStored, atmosphere: { ...calStored.atmosphere, env: liveWeatherText } };
    }

    let storySummaries = [];
    if (includeStory) {
      try { storySummaries = storyHost?.()?.getChronicleSummaries?.() || []; } catch { /* optional */ }
    }
    const chronicleByDate = buildChronicleByDate({
      chat: liveChat,
      storySummaries,
      config: effectiveCal.config,
      floorTimeOf: i => storyClock?.floorTime?.(i) || '',
      notesByDate: effectiveCal.notesByDate,
    });
    const ownPlotTitles = new Set((effectiveCal.plotlines || []).map(p => normRoleKey(p.title)));
    const linkedThreads = storyFacts
      .filter(f => f && f.kind === 'thread' && f.name && !ownPlotTitles.has(normRoleKey(f.name)))
      .slice(0, 12)
      .map(f => ({
        id: String(f.id || f.name),
        title: clip(f.name, 70),
        stage: clip(f.fields?.['状态'] || f.status || '剧情线索', 18),
        surface: clip(f.summary || f.fields?.['进展'] || f.fields?.['现状'] || '', 200),
        deadline: clip(f.fields?.['期限'] || '', 40),
        who: clip(f.fields?.['相关人物'] || '', 60),
        from: 'story',
      }));
    const todayKey = makeDateKey(effectiveCal.config);
    const formattedDate = formatCalendarDate(effectiveCal.config, todayKey, { includePeriod: true });
    const shortDate = formatCalendarDate(effectiveCal.config, todayKey, { short: true });
    const countdownLeft = effectiveCal.config.skeleton === 'counter' && effectiveCal.config.countdownDay > 0
      ? effectiveCal.config.countdownDay - effectiveCal.config.day
      : null;

    return {
      ...view,
      calendar: {
        ...effectiveCal,
        guessed: !calStored.configured,
        todayKey,
        formattedDate,
        shortDate,
        countdownLeft,
        chronicleByDate,
        linkedThreads,
      },
      extracting,
      chatSync: readChatSyncPref(),
      chatKey: activeKey,
    };
  }

  function setChatSync(enabled) {
    const val = enabled === true;
    const key = chatSyncStorageKey();
    chatSyncMemByScope.set(key, val);
    try { globalThis.localStorage?.setItem?.(key, val ? '1' : '0'); } catch { /* ignore */ }
    emit({ kind: 'prefs' });
    return val;
  }

  async function chatContextFor(memberNames = [], options = {}) {
    if (!readChatSyncPref() || disposed) return '';
    try {
      const includeStory = options?.includeStory !== false;
      const view = await snapshot({ includeStory });
      let peopleInfo = null;
      try { peopleInfo = storyHost?.()?.getAudiencePeopleInfo?.() || null; } catch { peopleInfo = null; }
      return readChatSyncPref() && !disposed ? journalChatContext(view, memberNames, { ...(peopleInfo || {}), ...(options || {}) }) : '';
    } catch { return ''; }
  }

  function setItemPhoto(itemName, photoId = '') {
    const key = normItemKey(itemName);
    if (!key) throw Error('请先选择物品');
    const store = readManualStore();
    if (photoId) store.itemPhotos[key] = clip(photoId, 80);
    else delete store.itemPhotos[key];
    store.updatedAt = Date.now();
    writeManualStore(store);
    emit({ kind: 'manual' });
    return snapshot();
  }

  function setAction({ kind, label, note = '', remove = false } = {}) {
    const cleanKind = ['item', 'place', 'quest', 'calendar', 'plotline', 'invite', 'timeskip'].includes(kind) ? kind : '';
    const cleanLabel = clip(label, 80);
    if (!cleanKind || !cleanLabel) return actionsFor();
    const key = chatKey();
    const id = `${cleanKind}:${cleanLabel.toLowerCase()}`;
    const current = [...(pendingByChat.get(key) || [])];
    const idx = current.findIndex(a => a.id === id);
    if (remove) {
      if (idx >= 0) current.splice(idx, 1);
    } else if (idx >= 0) {
      current[idx] = { id, kind: cleanKind, label: cleanLabel, note: clip(note, 100), at: Date.now() };
    } else {
      if (current.length >= JOURNAL_ACTION_MAX) current.shift();
      current.push({ id, kind: cleanKind, label: cleanLabel, note: clip(note, 100), at: Date.now() });
    }
    if (current.length) pendingByChat.set(key, current);
    else pendingByChat.delete(key);
    emit({ kind: 'actions' });
    return [...current];
  }

  function clearActions() {
    pendingByChat.delete(chatKey());
    emit({ kind: 'actions' });
    return [];
  }

  /** One-shot action queue + optional ambient world-calendar anchor called by index.js inject(type, options, dryRun). */
  function storyPlan(type = '', dryRun = false) {
    const key = chatKey();
    const out = [];
    const store = readManualStore();
    if (store.calendar && store.calendar.injectMode !== 'off') {
      const calText = buildCalendarAmbientPrompt(store.calendar, { userName: userName() });
      if (calText) out.push({ key: 'sttts.entry.journal-cal', text: calText, position: 1, depth: 1, role: 0 });
    }
    const list = pendingByChat.get(key) || [];
    if (list.length) {
      const text = journalActionPrompt(list, userName());
      if (text) {
        if (type && !['quiet', 'impersonate'].includes(type) && !dryRun) {
          const used = [...list];
          pendingByChat.delete(key);
          const labels = { item: '出示', place: '前往', quest: '推进', calendar: '触发事件', plotline: '推进暗线', invite: '赴约', timeskip: '推进时间' };
          const summary = used.map(a => `${labels[a.kind] || '推进'}「${a.label}」`).join('、');
          try { notice(`手账行动已带进这次正文：${summary}`); } catch { /* ignore */ }
          emit({ kind: 'actions' });
        }
        out.push({ key: 'sttts.entry.journal', text, position: 1, depth: 1, role: 0 });
      }
    }
    return out;
  }

  function saveManual(payload = {}) {
    const store = readManualStore();
    const kind = payload.kind;
    const now = Date.now();
    const id = clip(payload.id || '', 64) || `jm_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    if (kind === 'item') {
      const name = clip(payload.name, 60);
      if (!name) throw Error('请填写物品名称');
      const entry = {
        id,
        name,
        count: Math.max(1, Math.min(9999, Math.round(Number(payload.count) || 1))),
        owner: clip(payload.owner || 'me', 40) || 'me',
        description: clip(payload.description || '', 240),
        from: 'manual',
        at: now,
      };
      const idx = store.items.findIndex(x => x.id === id);
      if (idx >= 0) store.items[idx] = entry; else store.items.unshift(entry);
    } else if (kind === 'quest') {
      const name = clip(payload.name, 80);
      if (!name) throw Error('请填写任务或线索标题');
      const entry = {
        id,
        name,
        status: ['active', 'done', 'failed'].includes(payload.status) ? payload.status : 'active',
        description: clip(payload.description || '', 260),
        deadline: clip(payload.deadline || '', 40),
        participants: String(payload.participants || '').split(/[、,，;；\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 8),
        from: 'manual',
        at: now,
      };
      const idx = store.quests.findIndex(x => x.id === id);
      if (idx >= 0) store.quests[idx] = entry; else store.quests.unshift(entry);
    } else if (kind === 'place') {
      const name = clip(payload.name, 50);
      if (!name) throw Error('请填写地点名称');
      const isCurrent = !!payload.isCurrent;
      if (isCurrent) {
        for (const p of store.places) p.isCurrent = false;
        store.world.location = name;
      }
      const entry = {
        id,
        name,
        description: clip(payload.description || '', 220),
        isCurrent,
        people: String(payload.people || '').split(/[、,，;；\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 8),
        from: 'manual',
        at: now,
      };
      const idx = store.places.findIndex(x => x.id === id);
      if (idx >= 0) store.places[idx] = entry; else store.places.unshift(entry);
    } else if (kind === 'note') {
      const name = clip(payload.name, 40);
      if (!name) throw Error('请填写角色名');
      const nk = normRoleKey(name);
      store.hiddenCharacters = (store.hiddenCharacters || []).filter(h => normRoleKey(h) !== nk);
      store.notes[name] = {
        situation: clip(payload.situation || '', 180),
        attitude: clip(payload.attitude || '', 120),
        goal: clip(payload.goal || '', 140),
        secret: clip(payload.secret || '', 160),
        memo: clip(payload.memo || '', 240),
        from: 'manual',
      };
    } else if (kind === 'restore-character') {
      const name = clip(payload.name || '', 40);
      if (!name || name === '*') {
        store.hiddenCharacters = [];
      } else {
        const nk = normRoleKey(name);
        store.hiddenCharacters = (store.hiddenCharacters || []).filter(h => normRoleKey(h) !== nk);
      }
    } else {
      throw Error('未知的手账记录类型');
    }
    store.updatedAt = now;
    writeManualStore(store);
    emit({ kind: 'manual' });
    return snapshot();
  }

  function deleteManual(kind, id) {
    if (kind === 'reset') {
      const fresh = emptyManualStore();
      fresh.updatedAt = Date.now();
      pendingByChat.delete(chatKey());
      writeManualStore(fresh);
      emit({ kind: 'manual' });
      return snapshot();
    }
    const store = readManualStore();
    if (kind === 'item') store.items = store.items.filter(x => x.id !== id);
    else if (kind === 'quest') store.quests = store.quests.filter(x => x.id !== id);
    else if (kind === 'place') store.places = store.places.filter(x => x.id !== id);
    else if (kind === 'note') delete store.notes[String(id || '')];
    else if (kind === 'character') {
      const name = clip(id || '', 40);
      const nk = normRoleKey(name);
      if (nk) {
        const list = Array.isArray(store.hiddenCharacters) ? [...store.hiddenCharacters] : [];
        if (!list.some(h => normRoleKey(h) === nk)) list.push(name);
        store.hiddenCharacters = list.slice(0, 120);
        for (const k of Object.keys(store.notes || {})) {
          if (normRoleKey(k) === nk) delete store.notes[k];
        }
      }
    }
    store.updatedAt = Date.now();
    writeManualStore(store);
    emit({ kind: 'manual' });
    return snapshot();
  }

  async function extractFromStory() {
    if (extracting) throw Error('正在整理手账，请稍候');
    const c = ctxOf(), key = chatKey(c);
    const capturedOwnership = captureChatOwnership(c);
    const chat = Array.isArray(c?.chat) ? c.chat : [];
    const recent = [];
    for (let i = Math.max(0, chat.length - 10); i < chat.length; i++) {
      const m = chat[i];
      if (!m || m.is_system || m.extra?.isHidden) continue;
      const text = String(m.mes || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      recent.push({ floor: i, speaker: m.is_user ? userName() : String(m.name || cardName() || '角色'), text });
    }
    if (!recent.length) throw Error('当前聊天里还没有可供整理的正文');
    const targetExtractedFloor = chat.length - 1;
    extracting = true;
    emit({ kind: 'extracting', extracting: true });
    try {
      const prompt = buildJournalExtractPrompt({ recentMessages: recent.slice(-8), userName: userName(), cardName: cardName() });
      const answer = await backend.generateText(c, { use: 'journal', prompt, trimNames: false, responseLength: 4096 });
      ensureSameJournalChat(capturedOwnership, key);
      const parsed = parseJournalExtractReply(answer);
      ensureSameJournalChat(capturedOwnership, key);
      const prev = readManualStore();
      // Preserve user-written manual entries while replacing older auto-extracted entries.
      const merged = emptyManualStore();
      merged.updatedAt = Date.now();
      merged.extractedFloor = targetExtractedFloor;
      merged.world = {
        time: parsed.world.time || prev.world.time,
        weather: parsed.world.weather || prev.world.weather,
        location: parsed.world.location || prev.world.location,
      };
      merged.items = [...prev.items.filter(x => x.from === 'manual'), ...parsed.items];
      merged.quests = [...prev.quests.filter(x => x.from === 'manual'), ...parsed.quests];
      merged.places = [...prev.places.filter(x => x.from === 'manual'), ...parsed.places];
      merged.notes = { ...parsed.notes };
      merged.hiddenCharacters = [...(prev.hiddenCharacters || [])];
      merged.itemPhotos = { ...(prev.itemPhotos || {}) };
      merged.calendar = normalizeCalendarStore(prev.calendar);
      if (merged.calendar.aiSyncOnExtract && parsed.world?.weather) {
        merged.calendar.atmosphere.env = clip(parsed.world.weather, 48);
        merged.calendar.updatedAt = Date.now();
      }
      for (const [k, v] of Object.entries(prev.notes)) if (v?.from === 'manual') merged.notes[k] = v;
      writeManualStore(merged);
      notice('已根据最近正文更新手账');
      return snapshot();
    } finally {
      extracting = false;
      emit({ kind: 'extracting', extracting: false });
    }
  }

  function mutateCalendar(mutator) {
    const store = readManualStore();
    const cal = normalizeCalendarStore(store.calendar);
    mutator(cal, store);
    cal.configured = true;
    cal.updatedAt = Date.now();
    store.calendar = normalizeCalendarStore(cal);
    store.updatedAt = Date.now();
    writeManualStore(store);
    emit({ kind: 'calendar' });
    return snapshot();
  }

  function calendarSaveConfig(patch = {}) {
    return mutateCalendar(cal => {
      if (patch.applyPreset && CALENDAR_PRESETS[patch.applyPreset]) {
        const baseCfg = defaultCalendarConfig(patch.applyPreset);
        cal.config = { ...baseCfg, ...(patch.config || {}) };
      } else if (patch.config && typeof patch.config === 'object') {
        cal.config = { ...cal.config, ...patch.config };
      }
      if (['off', 'ambient', 'director'].includes(patch.injectMode)) cal.injectMode = patch.injectMode;
      if (typeof patch.aiSyncOnExtract === 'boolean') cal.aiSyncOnExtract = patch.aiSyncOnExtract;
      if (patch.atmosphere && typeof patch.atmosphere === 'object') {
        cal.atmosphere = { ...cal.atmosphere, ...patch.atmosphere };
      }
    });
  }

  function calendarAdvance({ periods = 0, days = 0, queueToStory = false } = {}) {
    let nextLabel = '';
    const res = mutateCalendar(cal => {
      cal.config = advanceCalendarDate(cal.config, { periods, days });
      const dk = makeDateKey(cal.config);
      nextLabel = formatCalendarDate(cal.config, dk, { includePeriod: true });
    });
    if (nextLabel) {
      try {
        if (storyClock?.setManual && !readManualStore().calendar?.config?.locked) {
          storyClock.setManual(nextLabel, { locked: false });
        }
      } catch { /* ignore */ }
      if (queueToStory) {
        setAction({ kind: 'timeskip', label: nextLabel, note: days ? `快进 ${days} 天` : `推进至下一时段` });
      }
    }
    return res;
  }

  function calendarSaveSchedule(item = {}) {
    const title = clip(item.title, 70);
    if (!title) throw Error('请填写日程标题');
    return mutateCalendar(cal => {
      const id = clip(item.id || '', 64) || `sch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const entry = {
        id,
        dateKey: item.kind === 'routine' ? '' : clip(item.dateKey || makeDateKey(cal.config), 24),
        timeSlot: clip(item.timeSlot || '', 16),
        title,
        who: clip(item.who || '', 40),
        place: clip(item.place || '', 40),
        kind: ['routine', 'event', 'holiday', 'birthday', 'invite'].includes(item.kind) ? item.kind : 'event',
        note: clip(item.note || '', 180),
        repeatAnnual: item.repeatAnnual === true,
        done: item.done === true,
        from: 'manual',
        at: Date.now(),
      };
      const idx = cal.schedules.findIndex(s => s.id === id);
      if (idx >= 0) cal.schedules[idx] = entry; else cal.schedules.unshift(entry);
    });
  }

  function calendarDeleteSchedule(id) {
    return mutateCalendar(cal => { cal.schedules = cal.schedules.filter(s => s.id !== id); });
  }

  function calendarToggleSchedule(id) {
    return mutateCalendar(cal => {
      const hit = cal.schedules.find(s => s.id === id);
      if (hit) hit.done = !hit.done;
    });
  }

  function calendarSavePlotline(item = {}) {
    const title = clip(item.title, 70);
    if (!title) throw Error('请填写暗线标题');
    return mutateCalendar(cal => {
      const id = clip(item.id || '', 64) || `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const existing = cal.plotlines.find(p => p.id === id);
      const entry = {
        id,
        title,
        stage: clip(item.stage || existing?.stage || '草蛇灰线', 18),
        progress: Math.max(0, Math.min(100, Math.round(Number(item.progress ?? existing?.progress ?? 15) || 0))),
        surface: clip(item.surface ?? existing?.surface ?? '', 200),
        truth: clip(item.truth ?? existing?.truth ?? '', 260),
        trigger: clip(item.trigger ?? existing?.trigger ?? '', 160),
        clues: clip(item.clues ?? existing?.clues ?? '', 200),
        deadline: clip(item.deadline ?? existing?.deadline ?? '', 40),
        deadlineDateKey: clip(item.deadlineDateKey ?? existing?.deadlineDateKey ?? '', 24),
        who: clip(item.who ?? existing?.who ?? '', 60),
        revealed: item.revealed ?? existing?.revealed ?? false,
        status: ['active', 'resolved', 'failed'].includes(item.status) ? item.status : (existing?.status || 'active'),
        from: 'manual',
        at: Date.now(),
      };
      const idx = cal.plotlines.findIndex(p => p.id === id);
      if (idx >= 0) cal.plotlines[idx] = entry; else cal.plotlines.unshift(entry);
    });
  }

  function calendarDeletePlotline(id) {
    return mutateCalendar(cal => { cal.plotlines = cal.plotlines.filter(p => p.id !== id); });
  }

  function calendarSaveInvite(item = {}) {
    const title = clip(item.title, 70);
    if (!title) throw Error('请填写邀约主题');
    return mutateCalendar(cal => {
      const id = clip(item.id || '', 64) || `inv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const entry = {
        id,
        from: clip(item.from || (item.direction === 'incoming' ? cardName() : userName()), 40),
        to: clip(item.to || (item.direction === 'incoming' ? userName() : cardName()), 40),
        direction: item.direction === 'incoming' ? 'incoming' : 'outgoing',
        title,
        dateKey: clip(item.dateKey || makeDateKey(cal.config), 24),
        timeSlot: clip(item.timeSlot || cal.config.period || '', 16),
        place: clip(item.place || '', 48),
        note: clip(item.note || '', 180),
        status: ['pending', 'accepted', 'done', 'declined'].includes(item.status) ? item.status : 'pending',
        sentToChat: item.sentToChat === true,
        at: Date.now(),
      };
      const idx = cal.invites.findIndex(x => x.id === id);
      if (idx >= 0) cal.invites[idx] = entry; else cal.invites.unshift(entry);
      const who = entry.direction === 'incoming' ? entry.from : entry.to;
      if (who) {
        backend?.recordLifeEvent?.({
          kind: 'calendar',
          scope: 'direct',
          actors: [who],
          text: `在手账日历与${who}定下了约定「${entry.title.slice(0, 36)}」`,
          dedupKey: `invite:${id}`,
        });
      }
    });
  }

  function calendarUpdateInvite(id, patch = {}) {
    return mutateCalendar(cal => {
      const hit = cal.invites.find(x => x.id === id);
      if (!hit) return;
      if (['pending', 'accepted', 'done', 'declined'].includes(patch.status)) hit.status = patch.status;
      if (typeof patch.sentToChat === 'boolean') hit.sentToChat = patch.sentToChat;
    });
  }

  function calendarDeleteInvite(id) {
    return mutateCalendar(cal => { cal.invites = cal.invites.filter(x => x.id !== id); });
  }

  function calendarSaveDateNote(dateKey, note = '') {
    const dk = clip(dateKey, 24);
    if (!dk) throw Error('请先选择日期');
    return mutateCalendar(cal => {
      const clean = clip(note, 320);
      if (clean) cal.notesByDate[dk] = clean;
      else delete cal.notesByDate[dk];
    });
  }

  async function calendarRollWorldEvents({ useAi = false } = {}) {
    const snap = await snapshot();
    const cal = snap.calendar;
    const charNames = (snap.characters || []).map(c => c.name).filter(Boolean);
    if (!useAi) {
      return rollOfflineWorldEvents({
        preset: cal?.config?.preset || 'modern',
        characters: charNames,
        location: snap.world?.location || '',
        seed: Date.now() + Math.floor(Math.random() * 997),
      });
    }
    const c = ctxOf(), key = chatKey(c);
    const capturedOwnership = captureChatOwnership(c);
    const chat = Array.isArray(c?.chat) ? c.chat : [];
    const recent = chat.slice(-6).filter(m => m && !m.is_system && !m.extra?.isHidden).map((m, i) => ({
      floor: Math.max(0, chat.length - 6) + i,
      speaker: m.is_user ? userName() : String(m.name || cardName() || '角色'),
      text: String(m.mes || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    })).filter(m => m.text);
    const prompt = buildWorldDicePrompt({
      cardName: cardName(),
      dateLabel: cal?.formattedDate || '',
      location: snap.world?.location || '',
      atmosphere: cal?.atmosphere || {},
      characters: charNames,
      plotlines: cal?.plotlines || [],
      recentMessages: recent,
    });
    const answer = await backend.generateText(c, { use: 'journal', prompt, trimNames: false, responseLength: 1024 });
    ensureSameJournalChat(capturedOwnership, key);
    return parseWorldDiceReply(answer);
  }

  async function calendarAiSetup() {
    const c = ctxOf(), key = chatKey(c);
    const capturedOwnership = captureChatOwnership(c);
    const chat = Array.isArray(c?.chat) ? c.chat : [];
    const recent = chat.slice(-6).filter(m => m && !m.is_system && !m.extra?.isHidden).map((m, i) => ({
      floor: Math.max(0, chat.length - 6) + i,
      speaker: m.is_user ? userName() : String(m.name || cardName() || '角色'),
      text: String(m.mes || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    })).filter(m => m.text);
    const cardObj = c?.characters?.[c?.characterId] || null;
    const cardDescription = [
      cardObj?.description || cardObj?.data?.description || '',
      cardObj?.scenario || cardObj?.data?.scenario || '',
    ].filter(Boolean).join('\n');
    const prev = readManualStore();
    const prompt = buildCalendarSetupPrompt({
      cardName: cardName(),
      cardDescription,
      recentMessages: recent,
      userName: userName(),
      currentConfig: prev.calendar?.config || null,
    });
    const answer = await backend.generateText(c, { use: 'journal', prompt, trimNames: false, responseLength: 2048 });
    ensureSameJournalChat(capturedOwnership, key);
    const nextCal = parseCalendarSetupReply(answer, prev.calendar);
    const latest = readManualStore();
    latest.calendar = nextCal;
    latest.updatedAt = Date.now();
    writeManualStore(latest);
    notice('已根据当前世界观生成剧情日历与初始日程');
    emit({ kind: 'calendar' });
    return snapshot();
  }

  function jumpFloor(floor) {
    const idx = Number(floor);
    if (!Number.isInteger(idx) || idx < 0) return false;
    try {
      const el = globalThis.document?.querySelector?.(`#chat .mes[mesid="${idx}"]`);
      if (!el) return false;
      el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      if (typeof el.animate === 'function') {
        el.animate([
          { boxShadow: '0 0 0 0 rgba(58,156,240,0)' },
          { boxShadow: '0 0 0 3px rgba(58,156,240,.65)' },
          { boxShadow: '0 0 0 0 rgba(58,156,240,0)' },
        ], { duration: 1400, easing: 'ease-out' });
      }
      return true;
    } catch { return false; }
  }

  function notifyStoryChanged() {
    emit({ kind: 'story' });
  }

  function chatChanged() {
    for (const [k, rec] of [...memoryManualByChat.entries()]) {
      if (!rec?.ownerChatId && !rec?.ownerIntegrity) memoryManualByChat.delete(k);
    }
    emit({ kind: 'story' });
  }

  function protectedPhotoIds() {
    const out = new Set();
    const collect = obj => {
      if (!obj || typeof obj !== 'object') return;
      for (const pid of Object.values(obj)) if (typeof pid === 'string' && pid.trim()) out.add(pid.trim());
    };
    try { collect(ctxOf()?.chatMetadata?.[META_KEY]?.itemPhotos); } catch { /* ignore */ }
    for (const rec of memoryManualByChat.values()) collect(rec?.store?.itemPhotos);
    return [...out];
  }

  function dispose() {
    disposed = true;
    pendingByChat.clear();
    memoryManualByChat.clear();
  }

  return {
    snapshot,
    setAction,
    clearActions,
    storyPlan,
    saveManual,
    deleteManual,
    setItemPhoto,
    setChatSync,
    chatContextFor,
    extractFromStory,
    calendarSaveConfig,
    calendarAdvance,
    calendarSaveSchedule,
    calendarDeleteSchedule,
    calendarToggleSchedule,
    calendarSavePlotline,
    calendarDeletePlotline,
    calendarSaveInvite,
    calendarUpdateInvite,
    calendarDeleteInvite,
    calendarSaveDateNote,
    calendarRollWorldEvents,
    calendarAiSetup,
    jumpFloor,
    notifyStoryChanged,
    chatChanged,
    protectedPhotoIds,
    dispose,
  };
}

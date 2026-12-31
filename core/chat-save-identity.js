// The phone save belongs to a host chat, not to a metadata object copied into another file.
// Existing library rows are never rewritten. A rename keeps the token; a copy gets a stable new token.
import {sha256Plain} from './hash.js';
import {validChatSave} from './chat.js';
const OWNER = 'stIphonieSaveOwner';
const nameOf = value => value === undefined || value === null || value === '' ? '' : String(value);
const chatNameOf = (cardKey, value) => {
  const s = nameOf(value);
  return String(cardKey || '').startsWith('group:') ? s : s.replace(/\.jsonl$/i, '');
};
const ownerOf = value => value?.version === 1 && typeof value.card === 'string' && typeof value.chat === 'string'
  && (value.integrity === undefined || value.integrity === null || typeof value.integrity === 'string')
  ? {version: 1, card: value.card, chat: chatNameOf(value.card, value.chat), integrity: typeof value.integrity === 'string' ? value.integrity : ''}
  : null;
const tokenOf = seed => 'c-' + Array.from(sha256Plain(new TextEncoder().encode(JSON.stringify(seed))), x => x.toString(16).padStart(2, '0')).join('');
const idOf = (ctx, place) => chatNameOf(place?.key, ctx?.getCurrentChatId?.() ?? ctx?.chatId);
const fingerprint = meta => JSON.stringify([meta.stIphonieSave, meta[OWNER], meta.integrity, meta.main_chat]);

/** readHeader(card, filename) returns just that file's metadata, or null for a verified missing file.
 * Failure must reject; it must never be mistaken for a rename. All late reads are checked against the active visit. */
export function createChatSaveIdentity({context, card, readHeader, readPeers = async () => { throw Error('酒馆暂时不能核对旧聊天归属，请稍后重试'); }, chooseLegacy = async () => null, ready = () => {}, error = () => {}}) {
  let pending = new WeakMap(), failures = new WeakMap();
  const accepted = new WeakMap(), claims = new Map();
  let closed = false, visit = 0;
  function snapshot() {
    const ctx = context(), meta = ctx?.chatMetadata, place = card(), id = idOf(ctx, place);
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || !place?.key || !id) return null;
    return {ctx, meta, card: place, id, integrity: typeof meta.integrity === 'string' ? meta.integrity : '', token: meta.stIphonieSave, mark: fingerprint(meta), visit};
  }
  const current = s => {
    if (closed || visit !== s.visit) return false;
    const now = snapshot();
    return now && now.meta === s.meta && now.id === s.id && now.card.key === s.card.key && now.mark === s.mark;
  };
  const owner = s => ({version: 1, card: s.card.key, chat: s.id, integrity: s.integrity});
  function commit(s, token) {
    if (!current(s)) return '';
    const next = owner(s), old = s.meta[OWNER], oldToken = s.meta.stIphonieSave;
    // Optimistic-concurrency hosts (e.g. Luker) rotate `meta.integrity` on every save of the same chat.
    // Never rewrite `stIphonieSaveOwner` or fire a competing `saveMetadataDebounced()` when only `integrity`
    // rotated on the exact same (card, chat, token), avoiding 409 chat-conflict loops.
    const onlyIntegrityRotated = Boolean(
      oldToken === token
      && old && old.version === 1
      && old.card === next.card
      && old.chat === next.chat
      && old.integrity
      && next.integrity
      && old.integrity !== next.integrity
    );
    if (!onlyIntegrityRotated && (oldToken !== token || JSON.stringify(old) !== JSON.stringify(next))) {
      const saveMeta = s.ctx.saveMetadataDebounced || s.ctx.saveMetadata || s.ctx.saveChatDebounced || s.ctx.saveChat;
      if (typeof saveMeta !== 'function') throw Error('酒馆暂时不能保存聊天标识，请重新打开聊天后重试');
      const hadOwner = Object.hasOwn(s.meta, OWNER), hadToken = Object.hasOwn(s.meta, 'stIphonieSave');
      try { s.meta.stIphonieSave = token; s.meta[OWNER] = next; saveMeta.call(s.ctx); }
      catch (e) { if (hadToken) s.meta.stIphonieSave = oldToken; else delete s.meta.stIphonieSave; if (hadOwner) s.meta[OWNER] = old; else delete s.meta[OWNER]; throw e; }
    }
    accepted.set(s.meta, {mark: fingerprint(s.meta), id: s.id, card: s.card.key, token});
    claims.set(JSON.stringify([s.card.key, token]), onlyIntegrityRotated ? old : next);
    return token;
  }
  const fork = s => tokenOf(['phone-chat-copy-v1', s.card.key, s.token, s.id, s.integrity]);
  async function distinguish(s, previous, branch = false) {
    const header = await readHeader(s.card, previous.chat, s.ctx);
    if (!current(s)) return '';
    // A different file still holding this token proves a copy/branch. A reused name with another token is not its source.
    if (header?.stIphonieSave === s.token) return commit(s, fork(s));
    // If an old branch save was transferred to a new character card (or its parent chat was deleted),
    // verified absence on this card falls back to peer checks on the new card instead of staying pending forever.
    if (branch && header === null) return adoptLegacy(s);
    return commit(s, s.token);
  }
  async function adoptTransferred(s) {
    let peers = null;
    try { peers = await readPeers(s.card, s.ctx, s.id); } catch { peers = null; }
    if (!current(s)) return '';
    if (Array.isArray(peers) && peers.some(p => p && typeof p.chat === 'string' && chatNameOf(s.card.key, p.chat) !== s.id && p.meta?.stIphonieSave === s.token)) {
      return commit(s, fork(s));
    }
    return commit(s, s.token);
  }
  async function adoptLegacy(s) {
    const peers = await readPeers(s.card, s.ctx, s.id);
    if (!current(s)) return '';
    if (!Array.isArray(peers) || peers.some(p => !p || typeof p.chat !== 'string' || !p.meta || typeof p.meta !== 'object')) throw Error('酒馆返回的聊天归属不完整，原手机资料没有改动');
    const aliases = peers.filter(p => chatNameOf(s.card.key, p.chat) !== s.id && p.meta.stIphonieSave === s.token);
    if (!aliases.length) return commit(s, s.token);
    // A persisted owner proves which old file this unbound copy came from. Otherwise legacy ownership is unknowable.
    if (aliases.some(p => { const own = ownerOf(p.meta[OWNER]); return own?.card === s.card.key && own.chat === chatNameOf(s.card.key, p.chat); })) return commit(s, fork(s));
    const choice = await chooseLegacy({chat: s.id, aliases: aliases.map(p => p.chat)});
    if (!current(s)) return '';
    if (choice === 'new') return commit(s, fork(s));
    if (choice === 'keep') return commit(s, s.token); // Explicitly retain legacy shared data; never move or retag it.
    throw Object.assign(Error('旧聊天共用手机资料，尚未确认归属，原资料没有改动'), {code:'CHAT_IDENTITY_CANCELLED'});
  }
  function read() {
    if (closed) return '';
    let s;
    try {
      s = snapshot(); if (!s) return '';
      const got = accepted.get(s.meta);
      if (got?.mark === s.mark && got.id === s.id && got.card === s.card.key) return got.token;
      if (pending.get(s.meta)?.mark === s.mark) return '';
      if (failures.get(s.meta)?.mark === s.mark && Date.now() < failures.get(s.meta).until) return '';
      if (s.token !== undefined && s.token !== '' && !validChatSave(s.token)) throw Error('这份聊天的手机存档标识无效，原资料没有改动');
      if (s.meta[OWNER] !== undefined && s.meta[OWNER] !== null && !ownerOf(s.meta[OWNER])) throw Error('这份聊天的手机归属标记无法识别，原资料没有改动');
      if (!s.token) return commit(s, tokenOf(['phone-chat-v1', s.card.key, s.integrity || globalThis.crypto.randomUUID(), s.id]));
      const persistedOwner = ownerOf(s.meta[OWNER]);
      const cardClaim = claims.get(JSON.stringify([s.card.key, s.token]));
      const previous = persistedOwner || cardClaim;
      if (previous && previous.card === s.card.key && previous.chat !== s.id) {
        // Modern ST creates a fresh integrity UUID for branches and checkpoints, while normal rename retains it.
        if (previous.integrity && s.integrity && previous.integrity !== s.integrity) return commit(s, fork(s));
        start(s, () => distinguish(s, previous)); return '';
      }
      if (persistedOwner && persistedOwner.card !== s.card.key) {
        if (cardClaim && cardClaim.chat !== s.id) return commit(s, fork(s));
        start(s, () => adoptTransferred(s)); return '';
      }
      const mainChat = chatNameOf(s.card.key, s.meta.main_chat);
      if (!previous && mainChat && mainChat !== s.id) {
        start(s, () => distinguish(s, {chat: mainChat}, true)); return '';
      }
      if (!previous) { start(s, () => adoptLegacy(s)); return ''; }
      return commit(s, s.token);
    } catch (e) { if (s) failed(s, e); return ''; }
  }
  function failed(s, e) {
    if (!current(s)) return;
    const last = failures.get(s.meta);
    failures.set(s.meta, {
      mark: s.mark,
      until: e?.code === 'CHAT_IDENTITY_CANCELLED' ? Infinity : Date.now() + 1000,
      message: String(e?.message || '酒馆暂时无法核对聊天归属，请稍后重试'),
      code: String(e?.code || ''),
    });
    if (last?.mark !== s.mark) error(e);
  }
  function start(s, work) {
    const job = Promise.resolve().then(() => current(s) ? work() : '').then(token => { if (token) ready(); }, e => failed(s, e)).finally(() => { if (pending.get(s.meta)?.job === job) pending.delete(s.meta); });
    pending.set(s.meta, {mark: s.mark, job});
  }
  function status() {
    if (closed) return {state: 'idle', error: '', code: '', canRetry: false, canFork: false};
    const s = snapshot();
    if (!s) return {state: 'idle', error: '', code: '', canRetry: false, canFork: false};
    const got = accepted.get(s.meta);
    if (got?.mark === s.mark && got.id === s.id && got.card === s.card.key) return {state: 'ready', error: '', code: '', canRetry: false, canFork: false};
    if (pending.get(s.meta)?.mark === s.mark) return {state: 'pending', error: '', code: '', canRetry: false, canFork: false};
    const fail = failures.get(s.meta);
    const validToken = Boolean(s.token && validChatSave(s.token));
    const validOwner = s.meta[OWNER] === undefined || s.meta[OWNER] === null || Boolean(ownerOf(s.meta[OWNER]));
    if (fail?.mark === s.mark) {
      return {state: 'failed', error: fail.message || '', code: fail.code || '', canRetry: true, canFork: validToken && validOwner};
    }
    return {state: 'pending', error: '', code: '', canRetry: true, canFork: false};
  }
  function retry() {
    if (closed) return '';
    visit++;
    pending = new WeakMap();
    failures = new WeakMap();
    const token = read();
    if (token) ready();
    return token;
  }
  /** Explicitly requested by the user after verification fails or is cancelled: isolates this chat with a fresh token without touching any other save. */
  function forkCurrent() {
    if (closed) return '';
    const before = snapshot();
    if (!before) return '';
    const got = accepted.get(before.meta);
    if (got?.mark === before.mark && got.id === before.id && got.card === before.card.key) return got.token;
    if (!before.token || !validChatSave(before.token)) return '';
    if (before.meta[OWNER] !== undefined && before.meta[OWNER] !== null && !ownerOf(before.meta[OWNER])) return '';
    visit++;
    pending = new WeakMap();
    failures = new WeakMap();
    const fresh = snapshot();
    if (!fresh) return '';
    try {
      const token = commit(fresh, fork(fresh));
      if (token) ready();
      return token;
    } catch (e) {
      failed(fresh, e);
      return '';
    }
  }
  return {read, status, retry, forkCurrent, change() { visit++; pending = new WeakMap(); failures = new WeakMap(); }, close() { closed = true; visit++; }};
}

import {objectURLs} from './object-urls.js';
import {currentDm, chatWindows, currentWindow, groupKey, EDITABLE_KINDS, lastRound, FRIEND_REASON_LIMIT, RECORDING_LIMITS, recordingFormat, REACTIONS, CHAIN_MODES, GAME_LIMITS} from '../core/chats.js';
import {eggOf, playEgg} from './chat-eggs.js';
import {swipeRow, mountSwipeList} from './swipe-list.js';
import {createView, esc, btn, field, input, textArea, select, toggle, heading, groupTitle, avatar, avatarPicture, empty, help, copyText, menu} from './common.js';
import {icon} from './icons.js';
import {fly} from './carry.js';
import {saveFile, downloadAction, shareFile, canShareFiles} from '../download.js';
import {momentsPanel, momentsNew, momentsSeen} from './moments.js';
import {PROFILE_STATUS, BUBBLES, FRAMES, BACKGROUNDS, contactStatus, statusText} from '../core/chat.js';
import {builtinAvatarById, releaseBuiltinAvatar} from '../core/builtin-avatars.js';
import {BOARDS, BOARD_TYPES, cellsOf, cellName, chessStateOf, CHAT_MM_COLORS, quoridorStateOf, quoridorLegalMoves, quoridorCanWall, randomMMCode, formatMMCode} from '../core/board.js';
import {legalMoves as chessLegalMoves, chessPieceSVG, pieceColor, sqToAlg, findKing, pieceNameCN} from '../core/chess.js';
import {NARRATOR} from '../core/narration.js';
import {wornSet} from '../core/bubble-css.js';
import {callSummary} from '../core/call.js';
import {preview, BLESSING, patText, noticeText, seconds} from './chat-preview.js';
import {pendant} from './pendants.js';
import {chatScene, sceneArt, sceneDark, syncMotion} from './chat-scenes.js';
import {PREMIUM, yuan} from '../core/wallet.js';
import {fileTool, fileBody, showFile, filesToMessages} from './chat-files.js';
import {previewBlob} from './thumbs.js';
import {pickerHTML, fillPicker, bindPicker, recentOf, useRecent, pickEmoji} from './emoji-picker.js';
import {popAt} from './msg-pop.js';
import {remindLabel} from '../core/remind.js';
import {petLayer} from './chat-pets.js';
import {eraseBefore} from '../core/text-edit.js';
export {preview};

// Chat app, QQ style: 消息 (conversations, with search, 置顶 and 免打扰), 联系人 (特别关心, friends, groups, profile cards)
// and 动态 (朋友圈, ui/moments.js). Tapping your own avatar opens 我: name, status, signature and 个性装扮 (chat bubble,
// avatar pendant, chat background). Private and group chats have voice messages, manual contacts, and "带进剧情"
// (carry selected messages into the next story reply).
// The + button next to the message box opens the phone features: photos, emoji, red packets, transfers,
// locations, 拍一拍, dice and "let them talk". Long-press (right-click) a message to quote, recall or delete it.
// Sending only puts a message in the chat, so the user can send several in a row. With the box empty, the send button
// turns into 让对方回复 and asks the model. Replies come from the host (api.chatReply); outside the tavern the app still
// stores and shows chats.

// One formatter for every message: making one costs far more than using it.
const CLOCK = new Intl.DateTimeFormat('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false});
const clock = at => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : CLOCK.format(d); };
function stamp(at) {
  const d = new Date(at), now = new Date();
  if (d.toDateString() === now.toDateString()) return clock(at);
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return '昨天';
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
const dayLabel = at => { const s = stamp(at); return s.includes(':') ? '今天' : s; };
// A time between messages a while apart, as phones show it: the day first when it changes (today's just the time).
const GAP = 5 * 60 * 1000;
function timeLabel(m, prev) {
  if (!prev || new Date(prev.at).toDateString() !== new Date(m.at).toDateString()) { const day = dayLabel(m.at); return day === '今天' ? clock(m.at) : `${day} ${clock(m.at)}`; }
  return m.at - prev.at >= GAP ? clock(m.at) : '';
}
// Messages drawn as a centred line instead of a bubble.
const LINE_KINDS = ['system', 'pat', 'notice', 'recall'];
const quotable = m => ['text', 'voice', 'photo', 'location', 'web'].includes(m.kind);
const quoteText = m => m.kind === 'voice' ? m.translation || m.text || '[语音]' : m.kind === 'photo' ? '[图片]' + (m.text ? ' ' + m.text : '') : m.kind === 'sticker' ? '[表情包] ' + m.text : m.kind === 'location' ? '[位置] ' + m.text : m.kind === 'web' ? `[${m.page?.mediaKind === 'video' ? '视频' : '网页'}] ${m.page?.title || m.page?.url || ''}` : m.text;
const lineOf = m => ({role: m.from, emotion: m.emotion || 'calm', text: m.text, translation: m.translation || ''});
const WAVE_HEIGHTS = [6, 12, 18, 10, 16, 22, 14, 8, 16, 20, 12, 7, 14, 10];
// Dice pips on a 3×3 grid, by face.
const PIPS = {1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8]};

export function chatApp(ctx) {
  const dialogs = new Set(), dialog = ctx.dialog;
  ctx = {...ctx, dialog: (...args) => { const d = dialog(...args); dialogs.add(d); d.onClose(() => dialogs.delete(d)); return d; }};
  const {api} = ctx, v = createView(ctx, 'chat');
  const spaceKey = () => { const s = api.phoneSpace?.(); return s?.on ? JSON.stringify([api.readState().chat.partition, s.key, s.save || '', !!s.pending]) : ''; };
  let viewedSpace = spaceKey(), spaceTurn = 0;
  // 备注: what the user calls a contact, shown in the chat app only (the models keep using the real name).
  const remarks = () => api.readState().chat.remarks || {};
  /** What a person's avatar and 备注 are kept under: their name, or a key of their own when another card has someone of that name. */
  const ownKey = name => ctx.routeFor?.(name)?.ownKey || name;
  const shown = name => name === 'me' ? name : remarks()[ownKey(name)] || name;
  /** In a group (0.9.36): someone's 群昵称 when they have one, else their name (备注 first); 'me' is the user. */
  const groupName = (who, t = thread) => who === 'me' ? t?.nicks?.me || myName() : t?.nicks?.[who] || shown(who);
  const you = who => who === 'me' ? '你' : shown(who);
  const myNamesIn = t => [myName(), t?.nicks?.me, api.userName?.()].filter(Boolean);
  // mode: list (the tabs) · thread · profile (a contact's card) · me (the user's card and 个性装扮) · contact-edit
  // selecting: the messages picked (null when not picking); pickFor: what for, 'bring' (带进剧情) or 'delete' (多选删除).
  // hits: what the search found in the messages ({q, found}, ui/chat.js findHits); jump: the message to show when the thread is drawn.
  let hits = null, hitTimer = 0, hitTurn = 0, jump = null, knownThreads = [], listEmpty = false;
  let mode = 'list', tab = 'msgs', search = '', searching = false, profileOf = '', threadId = null, thread = null, selecting = null, pickFor = 'bring', contactDraft = null, epoch = 0, stick = false;
  let unreadTotal = 0, freshMoments = 0;
  let panel = null, quote = null, chessPick = null, quoridorTool = 'move';
  const mmDrafts = new Map();
  let dockBoard = {thread: null, mid: null, open: false};
  const distanceFromEnd = list => list.scrollHeight - list.scrollTop - list.clientHeight;
  let sizedList = null, listHeight = 0;
  const listResize = typeof ctx.win.ResizeObserver === 'function' ? new ctx.win.ResizeObserver(([{target}]) => {
    if (target !== sizedList || !target.isConnected) return;
    const height = target.clientHeight;
    if (!height || height === listHeight) return;
    // Compare with the previous viewport height. After the keyboard shrinks it, the same
    // scroll position already appears to be far from the end.
    if (listHeight) {
      const end = target.scrollHeight;
      if (end - target.scrollTop - listHeight <= 2) target.scrollTop = end;
    }
    listHeight = height;
  }) : null;
  function watchMessageList(list) {
    if (!listResize || list === sizedList) return;
    listResize.disconnect();
    sizedList = list;
    listHeight = list?.clientHeight ?? 0;
    if (list) listResize.observe(list);
  }
  const drafts = new Map(), live = typeof api.chatReply === 'function';
  // 草稿: what was typed and not sent stays with its chat in this browser, over a reload or the phone closed and opened.
  const scope = api.getState().scope || 'local', draftKey = id => `st-iphonie-chat-draft:${scope}:${id}`;
  function draftOf(id) {
    if (!drafts.has(id)) { let saved = ''; try { saved = ctx.win.localStorage.getItem(draftKey(id)) || ''; } catch { /* this visit only */ } drafts.set(id, saved); }
    return drafts.get(id);
  }
  function keepDraft(id, text) {
    drafts.set(id, text);
    try { if (text) ctx.win.localStorage.setItem(draftKey(id), text); else ctx.win.localStorage.removeItem(draftKey(id)); } catch { /* this visit only */ }
  }
  // failed: why a chat's last reply did not come (shown under it until the next try); unseen: messages come while the
  // chat was scrolled up; unreadMark: where the unread ones began when the chat was opened ({id, count, show}).
  const failed = new Map(), searchStatuses = new Map();
  let unseen = 0, tailId = null, unreadMark = null, farUp = false, poppedReact = null;
  const haptic = (ms = 12) => { try { if (ctx.win.navigator?.userActivation?.hasBeenActive !== false) ctx.win.navigator?.vibrate?.(ms); } catch { /* unsupported */ } };
  const photoURLs = objectURLs(ctx.win), bubbleURLs = objectURLs(ctx.win), photoSizes = new Map(), recalled = new Map(), transcribed = new Set();
  // peeked: contacts' recalls the user has peeked at (here only: they are never told).
  const peeked = new Set();
  let press = null, pressedAt = 0;
  const voiceText = () => api.readState().chat.voiceText || {mode: 'translation', auto: false};
  /** 转文字 for a voice message: the translation, the original line, or both (original first). */
  function transcriptHTML(m) {
    if (m.recording || m.voiceDuration) return `<span class="v-text">${esc(m.text || '没有转写文字')}</span>`;
    // The engine's own marks ([sigh], <whisper>…</whisper>, (laughing), <#0.5#>) are for the voice, not for reading.
    const mode = voiceText().mode, original = String(m.text || '').replace(/\[[^\]]*\]|<[^>]*>|\((?:[a-z][a-z\s'-]*)\)/gi, '').replace(/\s{2,}/g, ' ').trim(), translation = m.translation || '';
    if (mode === 'original' || !translation) return `<span class="v-text">${esc(original)}</span>`;
    if (mode === 'both' && original && original !== translation) return `<span class="v-text both"><span class="v-orig">${esc(original)}</span><span>${esc(translation)}</span></span>`;
    return `<span class="v-text">${esc(translation)}</span>`;
  }

  // ---------- 宠物 (0.9.36): they live in the chats (ui/chat-pets.js) ----------
  const pets = () => api.getState().chat.pets || {list: [], show: true};
  const petsLayer = petLayer({win: ctx.win, doc: ctx.doc, pets, onCard: id => { commerceSheets().then(m => m.petCard(id)).catch(e => ctx.notify(e.message, {error: true})); }});
  const baseDispose = v.dispose.bind(v);
  v.dispose = () => { petsLayer.detach(); baseDispose(); };
  // Lazy cold-path sheet loaders so opening Chat only parses the hot messaging surface.
  let _stickerSheets = null, _commerceSheets = null, _extraSheets = null, _bubblesMod = null;
  const bubblesMod = () => (_bubblesMod ||= import('./chat-bubbles.js'));
  const stickerSheets = () => (_stickerSheets ||= import('./chat-stickers-sheets.js').then(m => m.createStickerSheets({
    ctx, api, ownKey, shown, stickerImg, paintStickers, bubbleURL, syncPanel, isPanelStickers: () => panel === 'stickers'
  })));
  const commerceSheets = () => (_commerceSheets ||= import('./chat-commerce-sheets.js').then(m => m.createCommerceSheets({
    ctx, api, sheet, value, ownKey, shown, you, engine, profile, pets, bubbleSets, bubbleLook, render,
    getThread: () => thread, getThreadId: () => threadId, setStick: on => { stick = on; }
  })));
  const extraSheets = () => (_extraSheets ||= import('./chat-extra-sheets.js').then(m => m.createExtraSheets({
    ctx, api, v, sheet, value, shown, groupName, myName, profile, voiceText, threadAvatar, stamp, post, render, open,
    setSelecting: next => { selecting = next; }, pickedMessages, chatTitle, messageMenu, voiceTextSheet, callsSheet,
    bringSheet, setPace, avatarSheet, bubbleURL, getThread: () => thread, getThreadId: () => threadId,
    getMode: () => mode, getKnownThreads: () => knownThreads,
    setSettingsPaint: (fn, expected) => { if (fn !== null || settingsPaint === expected) settingsPaint = fn; }
  })));

  // ---------- The user (我) ----------
  const profile = () => api.readState().chat.profile;
  const myName = () => profile().name || api.userName?.() || '我';
  let switchTimer = 0;
  const myAvatar = size => `<span class="me-av" data-frame="${esc(profile().frame)}" style="--s:${size}px">${avatar(myName(), 'none', size, 'me')}${pendant(profile().frame)}</span>`;
  const statusLine = () => { const p = profile(); return `<i class="qq-dot" data-status="${p.status}"></i>${esc(PROFILE_STATUS[p.status])}${p.statusText ? ' · ' + esc(p.statusText) : ''}`; };
  const starred = () => api.getState().chat.starred || [];
  /** A contact's one line: a manual contact's persona, or where a role comes from. */
  const signatureOf = c => c.source === 'manual' ? (c.persona || '还没有写人设').split('\n')[0].slice(0, 40) : c.voice ? '角色 · 能发语音消息' : '角色 · 还没有配音';
  /** 状态和签名 (0.9.35): how a contact shows now — what they set themselves, else a guess by the time and their last message. */
  const statusOf = (name, threads = knownThreads) => { const dm = currentDm(threads || [], name); return contactStatus(api.getState().chat.statusOf?.[ownKey(name)], {lastAt: dm?.last?.from === name ? dm.last.at : 0}); };
  const statusDot = st => `<i class="qq-dot" data-status="${esc(st.status)}"></i>${esc(statusText(st))}`;
  /** A contact's line in 联系人: their status, and their signature (a manual contact's persona when they set none). */
  const contactLine = (c, threads) => { const st = statusOf(c.name, threads), sig = st.signature || (c.source === 'manual' ? signatureOf(c) : ''); return statusDot(st) + (sig ? ' · ' + esc(sig) : ''); };
  const moments = momentsPanel(ctx, {v, frame: html => frame(html), me: () => ({name: myName(), avatar: myAvatar}), visible: () => ctx.visible?.('chat') !== false && mode === 'list' && tab === 'moments'});
  /** A tab page with the tab bar under it. */
  function frame(html) {
    const tabs = [['msgs', '消息', 'chat'], ['contacts', '联系人', 'person'], ['moments', '动态', 'moments']];
    // data-page: which tab the page is, so only the page switched to rises in (0.9.34: the one left used to do it first,
    // in place, while the new one was still being read — a flash before every switch).
    return `<div class="qq-page" data-page="${tab}">${html}</div><nav class="qq-tabs" aria-label="聊天">${tabs.map(([k, l, g]) => `<button type="button" data-action="tab" data-tab="${k}" aria-pressed="${tab === k}"><span class="qq-tab-ico">${icon(g)}${k === 'msgs' && unreadTotal ? `<b class="badge">${unreadTotal > 99 ? '99+' : unreadTotal}</b>` : k === 'moments' && freshMoments && tab !== 'moments' ? '<b class="qq-dot-new" aria-label="有新动态"></b>' : ''}</span><span>${l}</span></button>`).join('')}</nav>`;
  }
  async function counts() {
    const ticket = epoch, unread = await api.chatUnread().catch(() => 0);
    const fresh = momentsNew(await api.listMoments().catch(() => []), momentsSeen(ctx.win));
    if (!v.disposed && ticket === epoch) { unreadTotal = unread; freshMoments = fresh; }
  }

  const engine = name => ctx.engineOf(name);
  const groupAvatar = (members, size, fallbackName = '') => {
    const picks = members.length
      ? members.slice(0, 3).map(m => `<i data-engine="${engine(m)}">${esc(m.slice(0, 1))}</i>`)
      : [...String(fallbackName || '氛围群')].slice(0, 3).map(ch => `<i data-engine="none">${esc(ch)}</i>`);
    return `<span class="group-av" style="--s:${size}px">${picks.join('')}</span>`;
  };
  // A group's own picture when chosen ('g:' + window), else an automatic style-matched built-in group avatar
  // (or member-initial mosaic when defaultAvatars is off or 'text' was explicitly chosen).
  const threadAvatar = (t, size = 48) => {
    if (t.type !== 'group') return avatar(t.members[0], engine(t.members[0]), size);
    const gKey = 'g:' + groupKey(t);
    const chosen = api.getState().chat.avatars?.[gKey];
    const useBuiltin = api.getState().chat.defaultAvatars !== false;
    if (chosen?.kind === 'text' || (!chosen && !useBuiltin)) return groupAvatar(t.members, size, t.name);
    const hint = [t.name, t.scene || '', t.watch ? '旁观' : '', t.crowd ? '氛围' : ''].filter(Boolean).join(' ');
    return avatar(t.name, 'none', size, gKey, {kind: 'group', hint});
  };
  const pendingBring = () => api.chatPendingBring?.() || null;
  const typing = () => !!threadId && !!api.chatTyping?.(threadId);
  // A reply comes in like on a phone: its messages are stored at once (memory, unread counts and other devices see
  // them all), but the open chat shows the contact's new ones one by one, each after a typing bubble that lasts
  // about as long as typing it would — a short one pops up quickly, a long one keeps the dots going a while.
  const pace = {thread: null, seen: new Set(), hidden: new Set(), queue: [], timer: 0, fresh: null, instant: false};
  const AT_ONCE = ['system', 'recall', 'notice', 'pat'];
  function typeTime(m, first) {
    const len = [...String(m.text || '')].length;
    const ms = m.kind === 'text' ? 420 + len * 55 : m.kind === 'voice' ? 1300 : 800;
    // The first one: the model already took its time writing the reply.
    return Math.round(Math.min(first ? 1100 : 3000, Math.max(first ? 250 : 500, ms)));
  }
  function track(list) {
    if (pace.thread !== threadId) {
      ctx.win.clearTimeout(pace.timer);
      Object.assign(pace, {thread: threadId, seen: new Set(list.map(m => m.id)), hidden: new Set(), queue: [], timer: 0, fresh: null});
      return;
    }
    const on = api.getState().chat.pace !== false;
    for (const m of list) {
      if (pace.seen.has(m.id)) continue;
      pace.seen.add(m.id);
      if (on && !pace.instant && m.from !== 'me' && !AT_ONCE.includes(m.kind)) { pace.hidden.add(m.id); pace.queue.push(m); }
    }
    // Messages deleted while waiting (清空、重新回复) are not waited for.
    const ids = new Set(list.map(m => m.id));
    pace.queue = pace.queue.filter(m => ids.has(m.id));
    for (const id of pace.hidden) if (!ids.has(id)) pace.hidden.delete(id);
    if (pace.queue.length && !pace.timer) nextReveal(true);
  }
  function nextReveal(first) {
    const m = pace.queue[0];
    pace.timer = ctx.win.setTimeout(() => {
      pace.timer = 0;
      if (pace.queue[0] !== m) return;
      pace.queue.shift();
      pace.hidden.delete(m.id);
      pace.fresh = m.id;
      if (pace.queue.length) nextReveal(false);
      if (mode === 'thread' && threadId === pace.thread) render();
    }, typeTime(m, first));
  }
  /**
   * 带进剧情: 这一次 (pick messages for the next story reply, once) or 一直带着 (the story always knows this chat: its
   * memory and whatever is not written up yet). Both can be on; what is picked goes in word for word as well.
   */
  async function bringSheet({over = false, onClose = () => render(), beforePick = () => {}} = {}) {
    const {storyLinkSheet} = await import('./story-phone.js');
    return storyLinkSheet(ctx, {over, onClose, threadId: mode === 'thread' ? threadId : '', onPick: () => {
      beforePick(); selecting = new Set(); pickFor = 'bring'; panel = null; render();
    }});
  }
  /** The 带进剧情 count; a choice already waiting is replaced by the new one (only one goes into the story). */
  const pickedLabel = n => { const before = pickFor === 'bring' && pendingBring(); return `已选 ${n} 条${before ? `（会替换之前选的 ${before.count} 条）` : ''}`; };

  // ---------- 消息 ----------
  function convRow(t, me) {
    const last = t.last, line = last && LINE_KINDS.includes(last.kind);
    const who = line || !last ? '' : last.from === 'me' ? '我：' : t.type === 'group' ? shown(last.from) + '：' : '';
    const atMe = t.type === 'group' && t.unread && last && last.from !== 'me' && myNamesIn(t).some(name => String(last.text || '').includes('@' + name)) ? '<em class="at-me">[有人@我]</em>' : '';
    const badge = t.unread ? `<span class="badge${t.muted ? ' muted' : ''}">${t.unread > 99 ? '99+' : t.unread}</span>` : '';
    const spark = t.type === 'dm' && t.streak >= 3 ? `<span class="spark" title="聊天火花：连续 ${t.streak} 天">${icon('flame')}${t.streak}</span>` : '';
    // A chat with words typed and not sent shows them, as phones do.
    const typed = draftOf(t.id).trim(), pvLine = typed ? `<em class="draft-mark">[草稿]</em>${esc(typed)}` : `${atMe}${esc(who + preview(last, you))}`;
    const groupTag = t.type === 'group' ? (t.watch && t.crowd ? '旁观·氛围' : t.watch ? '旁观' : t.crowd ? '氛围' : '群') : '';
    const row = `<button class="conv${t.pinned ? ' pinned' : ''}" data-action="open" data-id="${esc(t.id)}" data-conv="${esc(t.id)}">${threadAvatar(t, 50)}<span class="grow"><span class="conv-top"><strong>${esc(t.type === 'group' ? t.name : shown(t.members[0] || t.name))}</strong>${t.type === 'group' ? `<span class="tag-s">${groupTag}</span>` : t.label ? `<span class="tag-s">${esc(t.label)}</span>` : ''}${t.type !== 'group' && t.blocked ? '<span class="tag-s tag-blocked">已拉黑</span>' : ''}${spark}<span class="conv-time">${last ? stamp(last.at) : ''}</span></span><span class="conv-bot"><span class="pv">${pvLine}</span>${t.muted ? `<span class="mute-ico" aria-label="免打扰">${icon('mute')}</span>` : ''}${badge}</span></span></button>`;
    const actions = [
      {key:'pin', label:t.pinned?'取消置顶':'置顶', icon:'pin'},
      {key:'mute', label:t.muted?'取消免打扰':'免打扰', icon:'mute'},
      ...(t.unread?[{key:'read', label:'标为已读', icon:'check'}]:[]),
      {key:'delete', label:'删除聊天', icon:'trash', danger:true}
    ];
    return swipeRow(t.id,row,actions,{label:t.name});
  }
  /** The messages found, under what the list found by name. */
  function hitsHTML({hits: list, total}) {
    const rows = list.map(h => {
      const t = knownThreads.find(x => x.id === h.thread);
      if (!t) return '';
      const who = h.from === 'me' ? '我：' : t.type === 'group' ? shown(h.from) + '：' : '';
      return `<button class="conv conv-hit" data-action="open-hit" data-id="${esc(t.id)}" data-mid="${esc(h.id)}">${threadAvatar(t, 42)}<span class="grow"><span class="conv-top"><strong>${esc(t.type === 'group' ? t.name : shown(t.members[0] || t.name))}</strong>${t.label ? `<span class="tag-s">${esc(t.label)}</span>` : ''}<span class="conv-time">${stamp(h.at)}</span></span><span class="conv-bot"><span class="pv">${esc(who + h.before)}<mark>${esc(h.hit)}</mark>${esc(h.after)}</span></span></span></button>`;
    }).join('');
    if (rows) return groupTitle(total > list.length ? `聊天记录 · ${total} 条，这里是最新的 ${list.length} 条` : `聊天记录 · ${total} 条`) + `<div class="conv-list qq-list">${rows}</div>`;
    return listEmpty ? `<p class="hint">没有找到「${esc(search)}」</p>` : '';
  }
  /** Looks through the messages a moment after the typing stops, and fills in the place kept for it in the list. */
  function findHits(q) {
    ctx.win.clearTimeout(hitTimer);
    const turn = ++hitTurn;
    hitTimer = ctx.win.setTimeout(async () => {
      const found = await api.searchChatMessages(q).catch(() => ({hits: [], total: 0}));
      if (v.disposed || turn !== hitTurn) return;
      hits = {q, found};
      const box = v.root.querySelector('[data-chat-hits]');
      if (box) box.innerHTML = hitsHTML(found);
    }, 220);
  }
  async function renderMessages(ticket) {
    const [threads] = await Promise.all([api.listThreads(), counts()]);
    if (v.disposed || ticket !== epoch) return;
    knownThreads = threads;
    const q = search.trim().toLowerCase(), me = myName();
    // A chat with someone the user deleted is put away until they are added back.
    const away = new Set(threads.filter(t => t.type === 'dm' && t.friend?.by === 'me').map(t => t.members[0]));
    // 聊天窗口: a contact's (or a group's) other chats stay out of the list (a search finds them too); their unread
    // count goes on the one in use.
    const inUse = t => currentWindow(threads, t)?.id === t.id;
    const unreadOf = t => chatWindows(threads, t).reduce((n, x) => n + (x.unread || 0), 0);
    const rows = threads.filter(t => !(t.type === 'dm' && t.friend?.by === 'me')).filter(t => q ? [t.name, t.label, ...t.members, ...t.members.map(shown), preview(t.last, you)].some(x => String(x || '').toLowerCase().includes(q)) : inUse(t)).map(t => ({...t, unread: q ? t.unread : unreadOf(t)}));
    const people = q ? api.chatContacts().filter(c => [c.name, shown(c.name)].some(name => name.toLowerCase().includes(q)) && !away.has(c.name) && !threads.some(t => t.type === 'dm' && t.members[0] === c.name)) : [];
    const bring = pendingBring();
    const cardAway = !q ? [...new Set((api.phoneSpace?.()?.members || []).filter(n => away.has(n) && stillHere(n)))] : [];
    listEmpty = !rows.length && !people.length;
    const known = hits?.q === q;
    v.draw(frame(`<header class="qq-top"><button type="button" class="qq-me" data-action="me" aria-label="我的资料和个性装扮">${myAvatar(42)}<span class="qq-me-text"><strong>${esc(me)}</strong><small>${statusLine()}</small></span></button>${btn('plus-menu', icon('add'), 'round-button', 'aria-label="发起聊天、添加联系人"')}</header>
      <label class="qq-search">${icon('search')}<input data-field="chat-search" type="search" value="${esc(search)}" placeholder="搜索聊天和联系人" aria-label="搜索" autocomplete="off"></label>`
      + (bring ? `<div class="banner bring-banner">${icon('book')}<span>和${esc(bring.name)}的 ${bring.count} 条消息会带进下一次正文</span>${btn('cancel-bring', '取消', 'chip-button')}</div>` : '')
      + (cardAway.length ? `<div class="banner">${icon('person')}<span>已将 ${esc(cardAway.map(shown).join('、'))} 删好友（在「新的朋友」可加回）</span>${btn('new-friends', '去处理', 'chip-button')}</div>` : '')
      + (live ? '' : '<div class="banner">' + icon('alert') + '<span>在酒馆里打开小手机时，联系人才会回复。</span></div>')
      + (rows.length ? `<div class="conv-list qq-list" data-conversations>${rows.map(t => convRow(t, me)).join('')}</div>` : q ? '' : empty('还没有聊天', '点右上角的加号，和角色私聊，或者拉一个群。联系人来自角色 App，也可以手动添加。', 'chat'))
      + (people.length ? groupTitle('联系人') + `<div class="group">${people.map(c => `<button class="list-row" data-action="dm-open" data-name="${esc(c.name)}">${avatar(c.name, c.engine, 40)}<span><strong>${esc(shown(c.name))}</strong><small>发消息</small></span>${icon('next')}</button>`).join('')}</div>` : '')
      + (q ? `<div data-chat-hits>${known ? hitsHTML(hits.found) : ''}</div>` : '')));
    const list=v.root.querySelector('[data-conversations]');
    if(list)conversationSwipe=mountSwipeList(list,{ctx,leftOnly:true,onAction:(action,id)=>changeConversation(action,id).catch(error=>ctx.notify(error.message))});
    if (q) findHits(q);
    else { hitTurn++; ctx.win.clearTimeout(hitTimer); }
    if (searching) { const box = v.root.querySelector('[data-field=chat-search]'); box?.focus({preventScroll: true}); box?.setSelectionRange?.(box.value.length, box.value.length); }
  }

  // ---------- 联系人 ----------
  async function renderContactsTab(ticket) {
    const [threads] = await Promise.all([api.listThreads(), counts()]);
    if (v.disposed || ticket !== epoch) return;
    const cut = threads.filter(t => t.type === 'dm' && t.friend?.by === 'me' && stillHere(t.members[0])), away = new Set(cut.map(t => t.members[0]));
    const contacts = api.chatContacts().filter(c => !away.has(c.name)), stars = starred(), groups = threads.filter(t => t.type === 'group' && currentWindow(threads, t)?.id === t.id);
    const blockedAsks = threads.filter(t => t.type === 'dm' && friendApplicationVisible(t) && t.friend?.by !== 'me' && stillHere(t.members[0]));
    const asks = cut.reduce((n, t) => n + (t.friend.requests?.length || t.blocked?.requests?.length ? 1 : 0), 0) + blockedAsks.filter(t => t.blocked.requests?.length).length;
    const row = c => `<button class="list-row" data-action="profile" data-name="${esc(c.name)}">${avatar(c.name, c.engine, 42)}<span><strong>${esc(shown(c.name))}</strong><small>${contactLine(c, threads)}</small></span>${stars.includes(c.name) ? '<span class="star-mark" aria-label="特别关心">★</span>' : icon('next')}</button>`;
    const special = contacts.filter(c => stars.includes(c.name));
    v.draw(frame(heading('联系人', btn('contact-add', icon('add'), 'round-button', 'aria-label="添加联系人"'), 'Contacts')
      + (cut.length || blockedAsks.length ? `<div class="group"><button class="list-row" data-action="new-friends"><i class="friend-ico" aria-hidden="true">${icon('person')}</i><span><strong>新的朋友</strong><small>${asks ? `${asks} 个好友申请` : cut.length ? `删掉的好友（${cut.length}）可以在这里加回来` : '查看申请处理记录'}</small></span>${asks ? `<b class="badge friend-badge">${asks}</b>` : icon('next')}</button></div>` : '')
      + (special.length ? groupTitle('特别关心') + `<div class="group">${special.map(row).join('')}</div>` : '')
      + groupTitle(`好友 · ${contacts.length}`, help('角色 App 里的角色会自动出现在这里。开了「按角色卡分开」时，只有这张卡的角色、在这张卡的剧情里说过话或被提到的角色，以及在这张卡里加的联系人；别的角色点右上角的「＋」加进来。剧情之外的人（同学、店员、网友……）也在「＋」里手动添加，写上人设就能聊。'))
      + (contacts.length ? `<div class="group">${contacts.map(row).join('')}</div>` : '<p class="hint">还没有好友。</p>')
      + (groups.length ? groupTitle(`群聊 · ${groups.length}`) + `<div class="group">${groups.map(t => `<button class="list-row" data-action="open" data-id="${esc(t.id)}">${threadAvatar(t, 42)}<span><strong>${esc(t.name)}</strong><small>${t.members.length} 人${t.watch ? ' · 旁观' : ''}</small></span>${icon('next')}</button>`).join('')}</div>` : '')));
  }
  /** ＋ in 联系人: a role from the 角色 App that is not here yet, or someone outside the story by hand. */
  function addContact() {
    const here = new Set(api.chatContacts().map(c => c.name)), roles = (api.rolesHere?.() || api.getState().routes).filter(r => r.name?.trim() && r.name !== NARRATOR && !here.has(r.name));
    const d = ctx.dialog('添加联系人', `<div class="pick-list">
      ${roles.map(r => `<button class="list-row" data-add-role="${esc(r.name)}">${avatar(r.name, r.voice ? r.engine : 'none', 36)}<span><strong>${esc(r.name)}</strong><small>角色 App 里的角色${r.voice ? ' · 能发语音' : ''}</small></span>${icon('add')}</button>`).join('')}
      <button class="list-row" data-add-role="">${icon('edit')}<span><strong>手动添加</strong><small>剧情之外的人（同学、店员、网友……），写上人设就能聊</small></span></button></div>
      ${roles.length ? '' : '<p class="hint">角色 App 里的角色都已经在联系人里了。</p>'}`);
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-add-role]');
      if (!b) return;
      d.close();
      const name = b.dataset.addRole;
      if (!name) { contactDraft = {name: '', persona: ''}; mode = 'contact-edit'; render(); return; }
      try { api.addRoleContact(name); ctx.notify(`已添加 ${name}`); render(); } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }
  function renderContactForm() {
    v.draw(heading(contactDraft.id ? '编辑联系人' : '新联系人', '', 'Contact')
      + `<div class="group pad">${field('名字', input('contact-name', contactDraft.name, 'text', 'maxlength="40"'))}${field('人设', textArea('contact-persona', contactDraft.persona, 'rows="6" placeholder="性格、身份、和你的关系、说话习惯……"'), '写给模型看的资料。第一行也是资料卡上的签名。角色 App 里的角色会自动读取酒馆角色卡，不用在这里填。')}</div>
      <div class="savebar">${btn('contact-cancel', '取消', 'secondary')}${btn('contact-save', '保存', 'primary')}</div>
      ${contactDraft.id ? `<div class="actions">${btn('contact-delete', '删除联系人', 'danger')}</div>` : ''}`);
  }
  /** A contact's card: send a message, see their posts, 特别关心, 黑名单. */
  async function renderProfile(ticket) {
    const threads = await api.listThreads();
    if (v.disposed || ticket !== epoch) return;
    const c = api.chatContacts().find(x => x.name === profileOf) || api.chatContacts(true).find(x => x.name === profileOf);
    if (!c) { mode = 'list'; return render(); }
    const dm = currentDm(threads, c.name), blocked = !!dm?.blocked;
    const star = starred().includes(c.name), manual = c.source === 'manual' && api.getState().chat.contacts.find(x => x.name === c.name);
    v.draw(`<div class="qq-card" data-engine="${c.engine}"><span class="qq-card-cover" aria-hidden="true"></span>${avatar(c.name, c.engine, 84)}<h2>${esc(shown(c.name))}</h2>${shown(c.name) !== c.name ? `<p class="qq-card-real">昵称：${esc(c.name)}</p>` : ''}<p class="qq-card-status">${statusDot(statusOf(c.name, threads))}</p><p>${esc(statusOf(c.name, threads).signature || signatureOf(c))}</p>
        <div class="qq-card-tags"><span class="chip">${c.source === 'role' ? '角色' : '手动联系人'}</span>${c.voice ? '<span class="chip">能发语音</span>' : ''}${star ? '<span class="chip">★ 特别关心</span>' : ''}</div></div>
      <div class="actions">${btn('profile-chat', icon('chat') + '发消息', 'primary')}${api.callDial && !blocked ? btn('profile-call', icon('phone') + '打电话', 'secondary') : ''}${btn('profile-moments', icon('moments') + 'TA 的动态', 'secondary')}</div>
      <div class="group">${btn('remark', `${icon('edit')}<span><strong>设置备注</strong><small>${esc(remarks()[ownKey(c.name)] || '只有你看得到，聊天里显示这个名字')}</small></span>`, 'list-row')}${btn('avatar-pick', `${icon('image')}<span><strong>换头像</strong><small>${esc(avatarState(c.name))}</small></span>`, 'list-row', `data-key="${esc(c.name)}"`)}${btn('star', `${icon('star', star)}<span><strong>${star ? '取消特别关心' : '设为特别关心'}</strong><small>${star ? '现在排在联系人最上面' : 'TA 会排在联系人最上面'}</small></span>`, 'list-row')}${btn('person-look', `${icon('chat')}<span><strong>聊天装扮</strong><small>${esc(lookLine(c.name))}</small></span>`, 'list-row')}${btn('letters', `${icon('mail')}<span><strong>信件</strong><small>写给 TA 的信和 TA 的回信</small></span>`, 'list-row')}${c.source === 'role' ? btn('role-stickers', `${icon('smile')}<span><strong>专属表情包</strong><small>${ownStickers(c.name).length ? `${ownStickers(c.name).length} 个，聊天时 TA 自己会发` : '画一套，或者从相册里挑'}</small></span>`, 'list-row') : ''}${manual ? `<button class="list-row" data-action="contact-edit" data-id="${esc(manual.id)}">${icon('edit')}<span><strong>编辑资料和人设</strong></span></button>` : ''}</div>
      <div class="actions">${blocked ? btn('unblock', '移出黑名单', 'secondary', `data-id="${esc(dm.id)}"`) : btn('block', '加入黑名单', 'secondary')}${btn('unfriend', '删除好友', 'danger')}</div>`);
    listeningOf(c.name).then(song => { const box = v.root.querySelector('.qq-card'); if (!song || !box || profileOf !== c.name || mode !== 'profile') return; box.insertAdjacentHTML('beforeend', `<button type="button" class="qq-listening" data-action="play-song" data-title="${esc(song.title)}" data-artist="${esc(song.artist)}">${icon('music')}<span>最近在听：${esc(song.title)}${song.artist ? ' - ' + esc(song.artist) : ''}</span></button>`); }).catch(() => {});
  }
  // 0.9.49: someone deleted in the 角色 App (or a contact removed) is gone from 新的朋友 too; their old chat stays as it was.
  const stillHere = name => (api.chatContacts?.(true) || []).some(c => c.name === name);
  const friendRows = new Map();
  const recentRefusal = t => [t.friend, t.blocked].filter(x => x?.refused && Date.now() - x.refused < 2 * 86400000).sort((a, b) => b.refused - a.refused)[0];
  const friendApplicationVisible = t => !!(t.blocked?.requests?.length || t.blocked && recentRefusal(t));
  /** 新的朋友: contacts the user deleted, and 好友申请 from them or from someone blocked. */
  async function renderFriends(ticket) {
    const threads = await api.listThreads();
    if (v.disposed || ticket !== epoch) return;
    const cut = threads.filter(t => t.type === 'dm' && t.friend?.by === 'me' && stillHere(t.members[0])), blocked = threads.filter(t => t.type === 'dm' && friendApplicationVisible(t) && t.friend?.by !== 'me' && stillHere(t.members[0]));
    if (!cut.length && !blocked.length) { mode = 'list'; tab = 'contacts'; return render(); }
    friendRows.clear();
    const row = t => {
      const name = t.members[0], asks = [...(t.friend?.by === 'me' ? t.friend.requests || [] : []), ...(t.blocked?.requests || [])].sort((a, b) => a.at - b.at);
      const last = asks.at(-1), refusal = recentRefusal(t), state = t.blocked ? '已拉黑' : '已删除';
      friendRows.set(t.id, {name, expected:last && {...last, count:asks.length}});
      const tools = asks.length ? btn('friend-no', '拒绝', 'chip-button', `data-id="${esc(t.id)}" aria-label="拒绝 ${esc(name)} 的好友申请"`) + btn('friend-yes', '通过', 'chip-button', `data-id="${esc(t.id)}" aria-label="通过 ${esc(name)} 的好友申请"`)
        : t.friend?.by === 'me' && !t.blocked ? btn('refriend', '添加', 'chip-button', `data-id="${esc(t.id)}" aria-label="把 ${esc(name)} 加回好友"`) : '';
      // The 验证消息 on a line of its own under the row: next to two buttons it had room for a word or two.
      return `<div class="list-row friend-row">${avatar(name, engine(name), 42)}<span><strong>${esc(shown(name))}</strong><small>${state} · ${asks.length > 1 ? `${asks.length} 条好友申请` : asks.length ? '好友申请' : refusal ? '申请已拒绝' : '还没有发来申请'}</small></span>${tools}${t.friend?.by === 'me' && !asks.length ? btn('friend-more', icon('more'), 'round-button', `data-id="${esc(t.id)}" aria-label="${esc(name)}的更多操作"`) : ''}${last ? `<p class="friend-ask">「${esc(last.text)}」</p>` : refusal?.reason ? `<p class="friend-ask">拒绝留言：${esc(refusal.reason)}</p>` : ''}</div>`;
    };
    v.draw(heading('新的朋友', help('这里可以处理好友申请，或者把删掉的好友加回来。要从列表彻底移除角色，可在该条目的更多菜单进入角色管理。'), 'New Friends')
      + `<div class="group">${[...cut, ...blocked].map(row).join('')}</div>`);
  }
  /** 最近在听: the last song this contact shared in your private chat. */
  async function listeningOf(name) {
    const t = currentDm(await api.listThreads(), name);
    if (!t) return null;
    return (await api.getThread(t.id))?.messages.findLast(m => m.kind === 'song' && m.from === name)?.song || null;
  }
  /** The looks of one kind (气泡, 挂件, 背景): the free ones, then the shop's (one not bought yet shows its price). */
  function decoChips(key, list, value) {
    const w = api.wallet();
    // 自定义气泡: one more tile, the set worn (or how many there are) under it.
    const worn = key === 'bubble' ? bubbleSets().find(s => s.id === wornSet(value)) : null, custom = key !== 'bubble' ? ''
      : `<button type="button" class="deco custom-deco" data-action="me-custom" aria-pressed="${!!worn}"><span class="deco-sample" aria-hidden="true">${icon('edit')}</span><span>自定义</span><small class="deco-note">${worn ? esc(worn.name) : bubbleSets().length ? `${bubbleSets().length} 套` : '自己写 CSS'}</small></button>`;
    return `<div class="deco-row">${[...Object.entries(list).map(([k, l]) => [k, l, null]), ...Object.entries(PREMIUM[key] || {}).map(([k, [l, price]]) => [k, l, price])].map(([k, l, price]) => { const owned = price === null || w.owned.includes(key + ':' + k); return `<button type="button" class="deco${price === null ? '' : ' premium'}" data-action="${owned ? 'me-set' : 'me-buy'}" data-key="${key}" data-value="${k}" data-name="${esc(l)}" data-price="${price ?? 0}" data-${key}="${k}" aria-pressed="${value === k}"><span class="deco-sample" aria-hidden="true">${key === 'frame' ? `<span class="me-av" data-frame="${esc(k)}" style="--s:36px"><span class="avatar none" style="--s:36px"></span>${pendant(k)}</span>` : key === 'background' ? sceneArt(k) : ''}</span><span>${l}</span>${price === null ? '' : `<small class="deco-price">${owned ? '已拥有' : '¥' + price}</small>`}</button>`; }).join('')}${custom}</div>`;
  }
  const bubbleSets = () => api.getState().chat.bubbleSets || [];
  /** What the previews of 自定义气泡 look like: this chat's background and avatars. */
  function bubbleLook() {
    const p = profile(), bg = p.backgroundPhoto ? 'none' : p.background;
    return {bg, scene: chatScene(bg), me: myAvatar(34), them: avatar('TA', 'none', 34)};
  }
  /** Whose set is whose in a chat: mine (the user's bubbles here) and theirs(name); '' for none (the built-in looks). */
  function bubbleSetsFor(t) {
    const list = bubbleSets(), has = id => id && list.some(s => s.id === id) ? id : '', of = api.getState().chat.bubbleOf || {};
    const worn = has(wornSet(profile().bubble)), own = name => has(of[ownKey(name)]);
    return {mine: (t.type !== 'group' && own(t.members[0])) || worn, theirs: name => own(name) || worn};
  }
  const DECOS = {bubble: ['聊天气泡', BUBBLES], frame: ['头像挂件', FRAMES], background: ['聊天背景', BACKGROUNDS]};
  const decoName = key => { const p = profile(), [, list] = DECOS[key]; if (key === 'background' && p.backgroundPhoto) return '相册里的照片'; if (key === 'bubble' && wornSet(p.bubble)) return bubbleSets().find(s => s.id === wornSet(p.bubble))?.name || '默认'; return list[p[key]] || PREMIUM[key]?.[p[key]]?.[0] || p[key]; };
  /** 我: the card (tap the picture to change it), name and signature, and one row each for the rest. */
  function renderMe() {
    const p = profile(), w = api.wallet();
    v.draw(heading('我', '', 'Me')
      + `<div class="qq-card me" data-bubble="${esc(p.bubble)}"><span class="qq-card-cover" aria-hidden="true"></span><button type="button" class="me-pic" data-action="avatar-pick" data-key="me" aria-label="换头像（${esc(avatarState('me'))}）">${myAvatar(84)}<span class="me-pic-edit" aria-hidden="true">${icon('image')}</span></button><h2>${esc(myName())}</h2><p>${esc(p.signature || '还没有个性签名')}</p><div class="qq-card-tags"><span class="chip">${statusLine()}</span></div></div>`
      + `<div class="group pad">${field('名字', input('me-name', p.name, 'text', `maxlength="40" placeholder="${esc(api.userName?.() || '我')}（跟随酒馆里的用户名）"`))}${field('个性签名', input('me-signature', p.signature, 'text', 'maxlength="80" placeholder="写一句话"'))}</div>
        <div class="group"><button class="list-row" data-action="me-status"><span><strong>状态</strong><small>${statusLine()}</small></span>${icon('next')}</button></div>`
      + groupTitle('钱包与商城')
      + `<div class="group"><button class="list-row" data-action="me-wallet">${icon('wallet')}<span><strong>钱包</strong><small>零钱 ¥${esc(yuan(w.balance))} · 明细和收到的礼物</small></span>${icon('next')}</button><button class="list-row" data-action="me-shop">${icon('shop')}<span><strong>商城</strong><small>更好看的气泡、挂件、背景，送给角色的礼物</small></span>${icon('next')}</button></div>`
      + groupTitle('个性装扮')
      + `<div class="group">${Object.entries(DECOS).map(([key, [label]]) => `<button class="list-row" data-action="me-deco" data-key="${key}"><span><strong>${label}</strong><small>${esc(decoName(key))}</small></span>${icon('next')}</button>`).join('')}${toggle('me-eggs', '关键词彩蛋', p.eggs !== false, '消息里有「生日快乐」「晚安」「想你」「新年快乐」这类话时，聊天里飘过一阵小表情，两秒左右就没了。只在消息刚发出、刚收到时有，系统开了「减少动态效果」就不飘。')}</div>`
      + groupTitle('宠物')
      + `<div class="group"><button class="list-row" data-action="me-pets">${icon('paw')}<span><strong>我的宠物</strong><small>${esc(petsLine())}</small></span>${icon('next')}</button></div>`
      + groupTitle('聊天')
      // 0.9.36: every switch of how the chats go is in one sheet (also from a chat's 「⋯」).
      + `<div class="group"><button class="list-row" data-action="me-chat-settings">${icon('sliders')}<span><strong>聊天设置</strong><small>${esc(settingsLine())}</small></span>${icon('next')}</button></div>`);
  }
  /** 状态: the five, and a few words of one's own. */
  function statusSheet() {
    const draw = () => { const p = profile(); return `<div class="deco-row">${Object.entries(PROFILE_STATUS).map(([k, l]) => `<button type="button" class="status-chip" data-action="me-set" data-key="status" data-value="${k}" aria-pressed="${p.status === k}"><i class="qq-dot" data-status="${k}"></i>${l}</button>`).join('')}</div>
      ${field('自定义状态', input('me-statusText', p.statusText, 'text', 'maxlength="20" placeholder="例如：摸鱼中、在听歌"'))}`; };
    const d = ctx.dialog('状态', draw());
    d.body.addEventListener('click', e => { const b = e.target.closest('[data-action=me-set]'); if (!b) return; api.saveChatOptions({profile: {status: b.dataset.value}}); d.body.innerHTML = draw(); render(); });
    d.body.addEventListener('change', e => { if (e.target.dataset.field !== 'me-statusText') return; try { api.saveChatOptions({profile: {statusText: e.target.value}}); render(); } catch (error) { ctx.notify(error.message, {error: true}); } });
  }
  /** 个性装扮 of one kind in a sheet: tap to put one on, buy one from the shop; the background can be a photo. */
  function decoSheet(key) {
    const [label, list] = DECOS[key];
    const draw = () => { const p = profile(); return decoChips(key, list, p[key]) + (key === 'background' ? `<div class="actions">${btn('me-bg-photo', icon('image') + (p.backgroundPhoto ? '换一张照片当背景' : '用相册里的照片当背景'), 'secondary')}${p.backgroundPhoto ? btn('me-bg-clear', '不用照片', 'text-button') : ''}</div>` : ''); };
    const d = ctx.dialog(label, draw());
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      const action = b.dataset.action;
      try {
        if (action === 'me-set') { api.saveChatOptions({profile: {[key]: b.dataset.value}}); d.body.innerHTML = draw(); render(); }
        if (action === 'me-buy') {
          const left = api.wallet().balance, price = Number(b.dataset.price);
          if (!await ctx.confirm(`买下「${b.dataset.name}」？`, `¥${price}，零钱还有 ¥${yuan(left)}。买下以后一直能用。`)) return;
          api.buyDecoration(key, b.dataset.value); api.saveChatOptions({profile: {[key]: b.dataset.value}});
          render(); ctx.notify('买下并换上了');
        }
        if (action === 'me-bg-photo') { d.close(); await pickBackground(); }
        if (action === 'me-custom') { d.close(); const {bubbleSetsSheet} = await bubblesMod(); bubbleSetsSheet(ctx, api, {look: bubbleLook(), changed: () => render()}); }
        if (action === 'me-bg-clear') { api.saveChatOptions({profile: {backgroundPhoto: ''}}); d.body.innerHTML = draw(); render(); }
      } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }

  // ---------- Thread ----------
  function bodyHTML(m) {
    const mid = `data-mid="${esc(m.id)}"`;
    switch (m.kind) {
      case 'voice': return `<button class="voice-msg" data-action="voice" ${mid} data-state="${m.voiceDuration ? 'ready' : 'ungenerated'}" aria-label="${m.voiceDuration ? '查看仿语音文字' : `播放 ${esc(m.from)} 的语音`}"><span class="v-ico">${icon(m.voiceDuration ? 'book' : 'play', true)}</span><span class="v-wave">${WAVE_HEIGHTS.map(h => `<i style="height:${h}px"></i>`).join('')}</span><span class="v-sec">${seconds(m)}″</span></button>${voiceText().auto || transcribed.has(m.id) ? transcriptHTML(m) : ''}`;
      case 'photo': return m.photoId
        ? `<button class="chat-photo" data-action="photo" ${mid}${photoSizes.has(m.photoId) ? ` style="${photoSizes.get(m.photoId)}"` : ''} aria-label="查看照片"><img data-chat-photo="${esc(m.photoId)}"${bubbleURLs.get(m.photoId) ? ` src="${esc(bubbleURLs.get(m.photoId))}"` : ''} alt="${esc(m.text || '照片')}"></button>`
        : `<button class="chat-photo described" data-action="message" ${mid}><span class="ph-art">${icon('image')}</span><span class="ph-cap">${esc(m.text)}</span></button>${photoNote(m)}`;
      case 'file': return fileBody(m, mid);
      // A sticker: the picture without a bubble; its name when the picture cannot be loaded.
      case 'sticker': return `<button class="chat-sticker${!m.photoId && !m.url ? ' broken' : ''}" data-action="sticker" ${mid} aria-label="表情包：${esc(m.text)}" data-name="[${esc(m.text)}]">${m.photoId ? `<img data-sticker-photo="${esc(m.photoId)}"${photoURLs.get(m.photoId) ? ` src="${esc(photoURLs.get(m.photoId))}"` : ''} alt="${esc(m.text)}" draggable="false">` : m.url ? `<img src="${esc(m.url)}" alt="${esc(m.text)}" loading="lazy" referrerpolicy="no-referrer" draggable="false">` : ''}</button>`;
      // 合并转发: the record as a card, its first lines on it; a tap opens all of it.
      case 'forward': return `<button class="fwd-card" data-action="forward-open" ${mid}><strong>${esc(m.title)}</strong><span class="fwd-lines">${(m.items || []).slice(0, 4).map(i => `<span>${esc(i.from)}：${esc(i.text)}</span>`).join('')}</span><small>聊天记录 · ${(m.items || []).length} 条</small></button>`;
      case 'redpacket': {
        const opened = m.state === 'opened';
        return `<button class="packet${opened ? ' done' : ''}" data-action="packet" ${mid}><span class="pk-main"><span class="pk-ico" aria-hidden="true"></span><span class="pk-text"><strong>${esc(m.text || BLESSING)}</strong>${opened ? `<small>${m.openedBy === 'me' ? '你已领取' : esc(you(m.openedBy)) + ' 已领取'}</small>` : ''}</span></span><span class="pk-foot">红包</span></button>`;
      }
      case 'transfer': {
        const state = {sent: m.from === 'me' ? '等对方收款' : '请收款', accepted: '已收款', returned: '已退还'}[m.state] || '';
        return `<button class="packet transfer${m.state !== 'sent' ? ' done' : ''}" data-action="transfer" ${mid}><span class="pk-main"><span class="pk-ico" aria-hidden="true">${icon(m.state === 'returned' ? 'undo' : m.state === 'accepted' ? 'check' : 'swap')}</span><span class="pk-text"><strong>¥${esc(m.amount)}</strong><small>${esc(m.text || state)}</small></span></span><span class="pk-foot">转账${m.text ? ' · ' + esc(state) : ''}</span></button>`;
      }
      case 'gift': {
        const g = m.gift || {}, mine = m.from === 'me';
        const state = m.state === 'accepted' ? (mine ? '对方已收下' : '你已收下') : m.state === 'returned' ? (mine ? '对方退还了' : '你退还了') : mine ? '等对方收下' : '点开收下';
        return `<button class="gift-card${m.state !== 'sent' ? ' done' : ''}" data-action="gift" ${mid}><span class="gc-main"><span class="gc-emoji" aria-hidden="true">${esc(g.emoji || '🎁')}</span><span class="gc-text"><strong>${esc(g.name)}</strong><small>${esc(m.text || state)}</small></span></span><span class="gc-foot">礼物${m.text ? ' · ' + esc(state) : ''}</span></button>`;
      }
      case 'location': return `<button class="loc-card" data-action="message" ${mid}><span class="loc-text"><strong>${esc(m.text)}</strong>${m.detail ? `<small>${esc(m.detail)}</small>` : ''}</span><span class="loc-map" aria-hidden="true">${icon('pin')}</span></button>`;
      case 'dice': {
        const fresh = Date.now() - m.at < 1500;
        return `<button class="dice-msg${fresh ? ' rolling' : ''}" data-action="message" ${mid} data-face="${esc(m.text)}" aria-label="骰子 ${esc(m.text)} 点">${Array.from({length: 9}, (_, i) => `<i${PIPS[m.text]?.includes(i) ? ' class="on"' : ''}></i>`).join('')}</button>`;
      }
      case 'song': return `<button class="song-card" data-action="song" ${mid} aria-label="播放 ${esc(m.song?.title || '')}"><span class="sg-disc" aria-hidden="true">${icon('music')}</span><span class="sg-text"><strong>${esc(m.song?.title || '')}</strong><small>${esc(m.song?.artist || '')}</small>${m.text ? `<em>${esc(m.text)}</em>` : ''}</span><span class="sg-play" aria-hidden="true">${icon(m.song?.draft ? 'edit' : 'play', !m.song?.draft)}</span></button>`;
      case 'game': return gameHTML(m);
      // 慢递信件 (0.9.36): an envelope — the user's says where it is; one that came is sealed until it is opened.
      case 'letter': {
        const l = m.letter || {}, mine = m.from === 'me', there = l.arriveAt <= Date.now();
        const sub = mine ? (there ? (l.answered ? '已送到 · TA 写了回信' : '已送到') : `在路上 · ${remindLabel(l.arriveAt)} 寄到`) : l.opened ? String(l.text || '').replace(/\s+/g, ' ').slice(0, 24) : '点开拆信';
        return `<button class="letter-card${mine ? ' sent' : l.opened ? ' opened' : ' sealed'}" data-action="letter-open" ${mid}><span class="lc-env" aria-hidden="true"><i></i></span><span class="lc-text"><strong>${mine ? `寄给${esc(shown(thread.members[0]))}的信` : `${esc(shown(m.from))}的来信`}</strong><small>${esc(sub)}</small></span></button>`;
      }
      // 论坛 × 聊天 (0.9.35): a forum post as a card; a tap opens it on the forum.
      case 'post': return `<button class="share-card post-card" data-action="post-open" ${mid}><span class="share-kind">${icon('bubble')}论坛帖子</span><strong>${esc(m.post?.title || '（没有标题）')}</strong>${m.post?.text ? `<small>${esc(m.post.text.slice(0, 80))}</small>` : ''}${m.post?.author ? `<em>${esc(m.post.author === 'me' ? '我' : shown(m.post.author))}</em>` : ''}</button>${m.post?.note ? `<span class="chat-bubble share-note">${esc(m.post.note)}</span>` : ''}`;
      // 绘本 × 聊天 (0.9.40): a picture book as a card (its cover when it was drawn); a tap opens it in the 绘本 App.
      case 'book': return `<button class="share-card book-card" data-action="book-open" ${mid}>${m.book?.coverId ? `<img data-chat-photo="${esc(m.book.coverId)}"${bubbleURLs.get(m.book.coverId) ? ` src="${esc(bubbleURLs.get(m.book.coverId))}"` : ''} alt="">` : `<span class="book-ico" aria-hidden="true">${icon('book')}</span>`}<span class="share-text"><span class="share-kind">${icon('book')}绘本</span><strong>《${esc(m.book?.title || '')}》</strong>${m.book?.subtitle ? `<small>${esc(m.book.subtitle)}</small>` : ''}<em>${m.book?.spreads || 0} 个跨页</em></span></button>`;
      // 衣柜 × 聊天 (0.9.35): clothes shown, with a picture of one of the pieces when there is one.
      case 'outfit': return `<button class="share-card outfit-card" data-action="outfit-open" ${mid}>${m.outfit?.photoId ? `<img data-chat-photo="${esc(m.outfit.photoId)}"${bubbleURLs.get(m.outfit.photoId) ? ` src="${esc(bubbleURLs.get(m.outfit.photoId))}"` : ''} alt="">` : `<span class="outfit-ico" aria-hidden="true">${icon('hanger')}</span>`}<span class="share-text"><span class="share-kind">${icon('hanger')}穿搭</span><strong>${esc(m.outfit?.name || '')}</strong><small>${esc(String(m.outfit?.text || '').slice(0, 90))}</small></span></button>`;
      case 'web': {
        const p = m.page || {}, pic = p.coverId || p.screenshotId || '', isVideo = p.mediaKind === 'video';
        const badge = `${p.site || '网页'}${isVideo ? ' · 视频' : p.source === 'search' ? ' · 搜索引用' : ''}`;
        return `<button class="share-card web-card" data-action="web-open" ${mid}>${pic ? `<img data-chat-photo="${esc(pic)}"${bubbleURLs.get(pic) ? ` src="${esc(bubbleURLs.get(pic))}"` : ''} alt="">` : `<span class="web-ico" aria-hidden="true">${icon(isVideo ? 'play' : 'browser')}</span>`}<span class="share-text"><span class="share-kind">${icon(isVideo ? 'play' : 'browser')}${esc(badge)}</span><strong>${esc(p.title || p.url || '网页链接')}</strong>${p.summary ? `<small>${esc(p.summary.slice(0, 96))}</small>` : p.selection ? `<small>「${esc(p.selection.slice(0, 88))}」</small>` : `<small>${esc(p.url || '')}</small>`}</span></button>${p.note ? `<span class="chat-bubble share-note">${esc(p.note)}</span>` : ''}`;
      }
      case 'call': return `<button class="call-msg${m.state === 'answered' ? '' : ' missed'}" data-action="call-log" ${mid}>${icon('phone', true)}<span>${esc(callSummary(m))}</span></button>`;
      default: return `<button class="chat-bubble" data-action="message" ${mid}>${atHTML(m.text)}</button>`;
    }
  }
  /** A group's 「@名字」 marked (0.9.36); the user's own name marked as the user's. */
  function atHTML(text) {
    const t = esc(text);
    if (thread?.type !== 'group' || !t.includes('@')) return t;
    // The user by the phone's name, the group's nickname, or the tavern's name (the one the model is told).
    const mine = myNamesIn(thread), names =[...new Set([...thread.members, ...Object.values(thread.nicks || {}), ...mine])].filter(Boolean).sort((a, b) => b.length - a.length);
    const re = new RegExp(`@(${names.map(n => esc(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
    return t.replace(re, (all, name) => `<span class="at${mine.map(esc).includes(name) ? ' at-me' : ''}">${all}</span>`);
  }
  /** Typing 「@」 in a group: who to @ — their name goes in right after it. */
  function atPicker(el, e) {
    if (thread?.type !== 'group' || thread.watch || !['@', '＠'].includes(e?.data) || e.inputType === 'insertFromPaste') return;
    const at = el.selectionStart;
    if (e.data === '＠') { el.value = el.value.slice(0, at - 1) + '@' + el.value.slice(at); el.setSelectionRange(at, at); keepDraft(threadId, el.value); }
    const d = sheet('@ 谁', `<div class="pick-list">${thread.members.map(n => `<button type="button" class="list-row" data-action="at-pick" data-name="${esc(n)}">${avatar(n, engine(n), 32)}<span><strong>${esc(groupName(n))}</strong>${thread.nicks?.[n] ? `<small>${esc(n)}</small>` : ''}</span></button>`).join('')}</div>`, {
      'at-pick': btnEl => {
        d.close();
        const box = v.root.querySelector('[data-field=draft]'), name = groupName(btnEl.dataset.name);
        if (!box) return;
        box.value = box.value.slice(0, at) + name + ' ' + box.value.slice(at);
        keepDraft(threadId, box.value); syncSend();
        box.focus({preventScroll: true}); box.setSelectionRange(at + name.length + 1, at + name.length + 1);
      }
    });
  }
  /** 群公告 folded away (×) until a new one comes: kept in this browser by the notice's time. */
  const noticeKey = t => `st-iphonie-notice-hidden:${scope}:${t.id}`;
  const noticeHidden = t => { try { return ctx.win.localStorage.getItem(noticeKey(t)) === String(t.notice?.at || 0); } catch { return false; } };
  function lineHTML(m) {
    const mid = `data-mid="${esc(m.id)}"`;
    // 「N 条消息会带进下一次正文」is the line under the chat while a choice waits; older versions also wrote it in as a note.
    if (m.kind === 'system') return /^\d+ 条消息会带进下一次正文$/.test(m.text || '') ? '' : `<div class="sys">${icon('book')}${esc(m.text)}</div>`;
    if (m.kind === 'pat') return `<div class="note-line" ${mid}>${esc(patText(m, you))}</div>`;
    if (m.kind === 'notice') return `<div class="note-line" ${mid}>${/红包/.test(m.text) ? '<span class="pk-dot" aria-hidden="true"></span>' : ''}${esc(noticeText(m, you))}</div>`;
    const again = m.from === 'me' && recalled.has(m.id) ? btn('re-edit', '重新编辑', 'text-button', mid) : '';
    if (m.said && m.from !== 'me') {
      const open = peeked.has(m.id);
      return `<div class="note-line recall-note" ${mid}>${m.id === pace.fresh ? `<span class="recall-ghost" aria-hidden="true">${esc(m.said)}</span>` : ''}<button type="button" class="recall-peek" data-action="peek" ${mid} aria-expanded="${open}" title="点一下偷看">${esc(you(m.from))} 撤回了一条消息${icon('eye')}</button>${open ? `<span class="recall-said">「${esc(m.said)}」</span>` : ''}</div>`;
    }
    return `<div class="note-line" ${mid}>${esc(you(m.from))} 撤回了一条消息${again}</div>`;
  }
  // The 自定义气泡 of the chat being drawn (bubbleSetsFor).
  let bsets = {mine: '', theirs: () => ''};
  // 带进剧情 picks, like forwarding several messages in QQ: the picked ones sit between 从这里开始 and 到这里结束.
  // Dragging a bar takes in every message it passes (one untapped inside stays out); tapping a message toggles it.
  let edges = {};
  const rangeBar = edge => `<div class="range-bar" data-edge="${edge}" role="slider" aria-label="${edge === 'start' ? '拖动改起点' : '拖动改终点'}"><i></i><span>${edge === 'start' ? '从这里开始' : '到这里结束'}</span><i></i></div>`;
  function pickEdges() {
    const ids = thread.messages.filter(m => !LINE_KINDS.includes(m.kind) && selecting?.has(m.id)).map(m => m.id);
    return {first: ids[0], last: ids.at(-1)};
  }
  /** Under a contact's described photo: drawing it now, or 画出来 (it was not free, or it failed). */
  function photoNote(m) {
    // A photo described without tags can be drawn too: its words are turned into tags first (host-chat.js drawPhoto).
    if (!api.chatDrawPhoto || !(m.imageTags || m.text?.trim())) return '';
    if (m.imageState === 'waiting') return '<span class="ph-note">正在画……</span>';
    if (!api.drawReady?.()) return '';
    return `<button type="button" class="ph-note ph-draw" data-action="photo-draw" data-mid="${esc(m.id)}">${esc(m.imageState === 'failed' && m.imageNote ? m.imageNote + ' · ' : '')}画出来</button>`;
  }
  const openWebTraces = new Set();
  function searchTraceHTML(trace, mid = '') {
    if (!trace) return '';
    const readCount = trace.readCount || (trace.pages || []).filter(p => p.status === 'read').length;
    const pageCount = (trace.pages || []).length;
    const label = trace.state === 'cancelled' ? '联网搜索已停止'
      : trace.state === 'failed' ? '联网搜索未成功'
      : trace.state === 'limited' ? '联网搜索受限'
      : trace.state === 'empty' || (!readCount && !pageCount) ? '已搜索 · 未找到匹配网页'
      : readCount ? `已搜索 · 阅读了 ${readCount} 个网页`
      : `已搜索 · 找到 ${pageCount} 条结果`;
    const queries = (trace.queries || []).length ? `<div class="chat-web-trace-queries">搜索：${esc(trace.queries.join(' · '))}</div>` : '';
    const pages = (trace.pages || []).map(p => `<button type="button" class="chat-web-trace-link" data-action="web-trace-open" data-url="${esc(p.url)}" data-title="${esc(p.title || p.site || p.url)}">${esc((p.status === 'read' ? '已读 · ' : '') + (p.title || p.site || p.url))}</button>`).join('');
    const err = trace.error && ['failed', 'limited', 'partial'].includes(trace.state) ? `<div class="chat-web-trace-queries">${esc(trace.error)}</div>` : '';
    const isOpen = mid && openWebTraces.has(mid);
    return `<details class="chat-web-trace" data-mid="${esc(mid)}"${mid ? ` data-group="web-trace-${esc(mid)}"` : ''}${isOpen ? ' open' : ''}><summary>${icon('search')}<span>${esc(label)}</span></summary><div class="chat-web-trace-body">${queries}${pages}${err}</div></details>`;
  }
  function sameCluster(a, b) {
    if (!a || !b || LINE_KINDS.includes(a.kind) || LINE_KINDS.includes(b.kind)) return false;
    if (a.from !== b.from || a.reactions?.length) return false;
    if (timeLabel(b, a)) return false;
    return Math.abs((b.at || 0) - (a.at || 0)) <= 120000;
  }
  function messageHTML(m, i, list) {
    const prev = i <= drawn.from ? null : list[i - 1], next = i + 1 < list.length ? list[i + 1] : null;
    const when = timeLabel(m, prev), day = when ? `<div class="day">${esc(when)}</div>` : '';
    if (LINE_KINDS.includes(m.kind)) return day + lineHTML(m);
    const me = m.from === 'me', group = thread.type === 'group', picked = selecting?.has(m.id);
    const joinPrev = !selecting && sameCluster(prev, m), joinNext = !selecting && sameCluster(m, next);
    const grp = joinPrev && joinNext ? 'mid' : joinPrev ? 'last' : joinNext ? 'first' : '';
    const quoted = m.quote ? `<span class="m-quote">${esc(you(m.quote.from))}：${esc(m.quote.text)}</span>` : '';
    const bset = me ? bsets.mine : bsets.theirs(m.from);
    return day + (picked && m.id === edges.first ? rangeBar('start') : '') + `<div class="msg${me ? ' me' : ''}${m.id === pace.fresh ? ' fresh' : ''}" data-engine="${me ? 'none' : engine(m.from)}" data-kind="${m.kind}" data-mid="${esc(m.id)}"${grp ? ` data-grp="${grp}"` : ''}${bset ? ` data-bset="${esc(bset)}"` : ''}${picked ? ' data-picked' : ''}>${selecting ? '<span class="pick" aria-hidden="true"></span>' : ''}${me ? `<span class="me-side">${myAvatar(34)}</span>` : `<span class="pat-target" data-pat="${esc(m.from)}" title="双击拍一拍">${avatar(m.from, engine(m.from), 34)}</span>`}<div class="m-body">${group && !me ? `<span class="m-name">${esc(groupName(m.from))}</span>` : ''}${!me && m.searchTrace ? searchTraceHTML(m.searchTrace, m.id) : ''}${bodyHTML(m)}${quoted}${reactsHTML(m)}</div></div>` + (picked && m.id === edges.last ? rangeBar('end') : '');
  }
  /** 消息回应 under a message: each emoji once, how many put it, the user's own marked; a tap puts the user's on or off. */
  function reactsHTML(m) {
    if (!m.reactions?.length) return '';
    const by = new Map();
    for (const r of m.reactions) by.set(r.emoji, [...(by.get(r.emoji) || []), r.from]);
    const popHit = poppedReact && poppedReact.mid === m.id && Date.now() - poppedReact.at < 1200 ? poppedReact.emoji : '';
    return `<span class="m-reacts">${[...by].map(([emoji, who]) => `<button type="button" class="m-react${who.includes('me') ? ' mine' : ''}${who.includes('me') && popHit === emoji ? ' just-popped' : ''}" data-action="react-chip" data-mid="${esc(m.id)}" data-emoji="${esc(emoji)}" title="${esc(who.map(n => n === 'me' ? myName() : shown(n)).join('、'))}" aria-label="${esc(emoji)} ${who.length}">${emoji}${who.length > 1 ? `<small>${who.length}</small>` : ''}</button>`).join('')}</span>`;
  }
  function toolsHTML() {
    const group = thread.type === 'group';
    const tools = [['photo', 'image', '照片'], ['recording', 'mic', '语音'], ['emoji', 'smile', '表情'], ['redpacket', 'packet', '红包'], ...(group ? [] : [['transfer', 'swap', '转账'], ['gift', 'gift', '礼物']]),
      ['file', 'file', '文件'], ['location', 'pin', '位置'], ['song', 'music', '分享歌'], ['write', 'edit', '写首歌'], ['pat', 'hand', '拍一拍'], ['dice', 'dice', '骰子'], ...(group ? [['game', 'games', '群游戏']] : [['play', 'games', '小游戏'], ['letter', 'mail', '写信']]), ['draw', 'wand', '生成配图']];
    const tabs = `<div class="emoji-tabs" role="tablist">${[['emoji', '表情'], ['kao', '颜文字'], ['stickers', '表情包']].map(([k, t]) => `<button type="button" role="tab" data-action="panel-${k}" aria-selected="${panel === k}">${t}</button>`).join('')}</div>`;
    if (panel === 'stickers') {
      const list = api.getState().chat.stickers || [];
      return `<div class="chat-panel emoji-panel" role="group" aria-label="表情包">${tabs}
        ${list.length ? `<div class="sticker-grid">${list.slice().reverse().map(s => `<button type="button" class="sticker-cell" data-action="sticker-send" data-name="${esc(s.name)}" aria-label="发表情包：${esc(s.name)}" title="${esc(s.name)}">${stickerImg(s)}<small>${esc(s.name)}</small></button>`).join('')}</div>`
          : '<p class="hint sticker-empty">还没有表情包。点「管理」，从图片导入，或者粘贴「名字+图片网址」；对方也会从里面挑着发。</p>'}
        <div class="panel-foot">${btn('panel-tools', icon('back') + '更多功能', 'text-button')}${btn('stickers-manage', icon('sliders') + '管理', 'text-button')}</div></div>`;
    }
    // 0.9.47: the whole emoji set and the 颜文字 by category, recent first; a tap types it in (several in a row is fine).
    if (panel === 'emoji' || panel === 'kao') return `<div class="chat-panel emoji-panel" role="group" aria-label="${panel === 'kao' ? '颜文字' : '表情'}">${tabs}
      ${pickerHTML(panel, {recent: recentOf(ctx.win.localStorage, panel)})}
      <div class="panel-foot">${btn('panel-tools', icon('back') + '更多功能', 'text-button')}${btn('emoji-del', icon('backspace'), 'round-button', 'aria-label="删除一个字"')}</div></div>`;
    // Pages of 8 (two rows), swiped sideways like WeChat's; the dots show the page and switch it on a tap.
    const pages = [];
    for (let i = 0; i < tools.length; i += 8) pages.push(tools.slice(i, i + 8));
    const page = list => `<div class="tool-grid">${list.map(([action, glyph, label]) => action === 'file' ? fileTool() :
      `<button class="tool" data-action="tool-${action}"><span class="tool-ico" data-tool="${action}">${icon(glyph)}</span><span>${label}</span></button>`).join('')}</div>`;
    return `<div class="chat-panel" role="group" aria-label="更多功能"><div class="tool-pages">${pages.map(page).join('')}</div>${pages.length > 1
      ? `<div class="tool-dots">${pages.map((_, i) => `<button type="button" data-action="tool-page" data-page="${i}" aria-label="第 ${i + 1} 页" aria-current="${i === 0}"></button>`).join('')}</div>` : ''}</div>`;
  }
  /** 旁观群 (0.9.35): no box to write in — the user is not in the group; they can be asked to talk a little. */
  function watchBarHTML() {
    const busy = typing();
    return `<div class="watch-bar" role="status">${icon('eye')}<span>你不在这个群里，只能看</span>${live ? btn('watch-talk', busy ? '正在聊…' : '让他们聊几句', 'chip-button', busy ? 'disabled' : '') : ''}</div>`;
  }
  function composerHTML() {
    const group = thread.type === 'group';
    return `<div class="composer-wrap">
      ${quote ? `<div class="quote-bar"><span>回复 ${esc(you(quote.from))}：${esc(quote.text)}</span>${btn('quote-off', icon('close'), 'round-button', 'aria-label="取消引用"')}</div>` : ''}
      <div class="composer">${btn('panel', icon('add'), 'round-button plus', `aria-label="更多功能" aria-expanded="${!!panel}"`)}<input class="field-in" data-field="draft" value="${esc(draftOf(threadId))}" placeholder="${group ? '发到群聊…' : '发消息…'}" enterkeyhint="send" autocomplete="off" aria-label="消息">${sendButton()}</div>
      ${panel ? toolsHTML() : ''}</div>`;
  }
  // Only the latest messages are drawn: a chat is drawn again for every message that comes and every time the typing
  // dots come or go, and a long one drawn whole took a second or more each time on a phone (a thread keeps up to 1000).
  // Scrolling up to the top draws the next earlier ones above, where they were.
  const SHOWN = 60;
  let drawn = {thread: null, count: SHOWN, from: 0, first: null}, older = null;
  function showOlder() {
    const msgs = v.root.querySelector('.msgs');
    if (older || !msgs || !drawn.from) return;
    older = {fromBottom: msgs.scrollHeight - msgs.scrollTop};
    drawn.count += SHOWN;
    render();
  }
  /** again: only the typing dots came or went, nothing in the chat changed: drawn from the chat as it was read.
   *  reading: reads of the chat on their way (a drawing from the chat in hand would come before them and stand in
   *  their place, without what they were bringing). */
  let reading = 0;
  async function renderThread(ticket, again = false) {
    let loaded = thread;
    if (!again || thread?.id !== threadId) { reading++; try { loaded = await api.getThread(threadId); } finally { reading--; } }
    if (v.disposed || ticket !== epoch) return;
    thread = loaded;
    if (!thread) { mode = 'list'; threadId = null; older = null; return render(); }
    if (drawn.thread !== threadId) {
      drawn = {thread: threadId, count: SHOWN, from: 0, first: null};
      // A chat opened: where its unread messages begin (a note offers to go up there when they are not on the screen).
      unseen = 0; farUp = false; tailId = null; unreadMark = null;
      let left = thread.unread || 0;
      for (let k = thread.messages.length - 1; k >= 0 && left > 0; k--) {
        const m = thread.messages[k];
        if (m.from !== 'me' && !['system', 'notice', 'recall'].includes(m.kind) && !--left) unreadMark = {id: m.id, count: thread.unread, show: false, checked: false};
      }
    }
    if (thread.unread) api.markThreadRead(threadId).catch(() => {});
    const group = thread.type === 'group', contacts = api.chatContacts(true);
    const voiced = thread.members.filter(n => contacts.find(c => c.name === n)?.voice).length;
    // 旁观群 / 氛围大群: describe member roster & mode concisely.
    const sub = group
      ? (thread.crowd && thread.watch
        ? `${thread.members.length ? `${thread.members.length} 位熟人 · ` : ''}旁观氛围群`
        : thread.crowd
          ? `${thread.members.length ? `${thread.members.length} 位熟人 · ` : ''}氛围大群`
          : thread.watch
            ? `${thread.members.length} 人 · 你不在群里`
            : `${thread.members.length} 人 · ${voiced} 人能发语音`)
      : '';
    const dmStatus = group ? null : contactStatus(api.getState().chat.statusOf?.[ownKey(thread.members[0])], {lastAt: thread.messages.findLast(m => m.from === thread.members[0])?.at || 0});
    const bring = pendingBring(), scroller = v.root.querySelector('.msgs'), atBottom = !scroller || distanceFromEnd(scroller) < 80;
    const focused = ctx.doc.activeElement?.dataset?.field === 'draft' && v.root.contains(ctx.doc.activeElement);
    track(thread.messages);
    const list = thread.messages.filter(m => !pace.hidden.has(m.id)), waiting = pace.queue[0];
    // Who the typing bubble is for: the next message waiting to show, or the contact while the reply is written.
    const typer = typing() || waiting ? (waiting?.from || (group ? '' : thread.members[0])) : null;
    edges = selecting?.size ? pickEdges() : {};
    // While picking, the first picked one is drawn too (到最早 picks back to the very first message).
    const firstPicked = edges.first ? list.findIndex(m => m.id === edges.first) : -1;
    // At the bottom: the latest ones. Scrolled up: the same first message stays first, so one coming in does not move
    // what is being read.
    const kept = older || atBottom || stick ? -1 : list.findIndex(m => m.id === drawn.first);
    if ((atBottom || stick) && !older) drawn.count = SHOWN;
    drawn.from = kept >= 0 ? kept : Math.max(0, list.length - drawn.count);
    if (firstPicked >= 0 && firstPicked < drawn.from) drawn.from = firstPicked;
    // Come from a search (or the unread note): from a little before that message.
    const target = jump ? list.findIndex(m => m.id === jump) : -1;
    if (target >= 0 && target - 5 < drawn.from) drawn.from = Math.max(0, target - 5);
    drawn.count = list.length - drawn.from; drawn.first = list[drawn.from]?.id ?? null;
    // 新消息 that come while the chat is scrolled up wait below: counted for the note that takes the chat down to them.
    const tail = list.at(-1)?.id ?? null;
    if (tailId && tail !== tailId && !atBottom && !stick) {
      const from = list.findIndex(m => m.id === tailId);
      if (from >= 0) unseen += list.slice(from + 1).filter(m => m.from !== 'me' && !LINE_KINDS.includes(m.kind)).length;
    }
    if (atBottom || stick) { unseen = 0; farUp = false; }
    tailId = tail;
    // 重新回复的版本: under the last round, while it is the last thing in the chat and nothing is being written.
    const alts = thread.alts, round = alts ? lastRound(thread.messages) : null;
    const versions = alts?.versions?.length > 1 && round.after === alts.after && round.round.length && typer === null && !selecting ? alts : null;
    const why = typer === null ? failed.get(threadId) : '';
    bsets = bubbleSetsFor(thread);
    const custom = !!bsets.mine || thread.members.some(n => bsets.theirs(n));
    if (custom) bubblesMod().then(({syncBubbleCss}) => { if (!v.disposed) syncBubbleCss(ctx.doc, bubbleSets()); }).catch(() => {});
    const rowsWanted = [];
    if (drawn.from) rowsWanted.push({key: 'older', html: `<button type="button" class="chat-older" data-action="older">${icon('back')}更早的 ${drawn.from} 条消息</button>`});
    if (list.length) list.slice(drawn.from).forEach((m, j) => rowsWanted.push({key: 'm:' + m.id, html: messageHTML(m, drawn.from + j, list)}));
    else rowsWanted.push({key: 'empty', html: `<p class="chat-empty">${thread.watch ? (live ? `${thread.scene ? esc(thread.scene) + ' · ' : ''}群里还没人说话，点下面的「让他们聊几句」。` : '在酒馆里打开小手机时，他们才会聊。') : thread.crowd && live ? `${thread.scene ? esc(thread.scene) + ' · ' : ''}这是氛围大群，发消息或点右下角气泡就能让群友们聊起来。` : live ? '发几条消息都行，发完点右下角的气泡按钮让对方回复；输入框空着时发送键就会变成它。也可以直接点它，让对方先开口。' : '在酒馆里打开小手机时，联系人才会回复。'}</p>`});
    if (versions) rowsWanted.push({key: 'versions', html: `<div class="chat-versions" role="group" aria-label="这一轮回复的版本">${btn('version', '‹', 'icon-button', `data-to="${versions.shown - 1}" aria-label="上一个版本" ${versions.shown > 0 ? '' : 'disabled'}`)}<span>${versions.shown + 1} / ${versions.versions.length}</span>${btn('version', '›', 'icon-button', `data-to="${versions.shown + 1}" aria-label="下一个版本" ${versions.shown < versions.versions.length - 1 ? '' : 'disabled'}`)}</div>`});
    if (bring?.threadId === threadId) rowsWanted.push({key: 'bring', html: `<div class="sys">${icon('book')}${bring.count} 条消息会带进下一次正文 ${btn('cancel-bring', '取消', 'text-button')}</div>`});
    if (why) rowsWanted.push({key: 'failed', html: `<div class="sys chat-failed" role="alert">${icon('alert')}<span>没回复成功：${esc(why)}</span><small>点右下角的气泡再试一次</small></div>`});
    if (typer !== null) {
      const liveSearch = typing() ? searchStatuses.get(threadId) || '' : '';
      rowsWanted.push({key: 'typing', html: `<div class="msg typing-row" data-engine="${typer ? engine(typer) : 'none'}">${avatar(typer || '…', typer ? engine(typer) : 'none', 34)}<div class="m-body">${liveSearch ? `<span class="m-name chat-search-live">${icon('search')}${esc(liveSearch)}</span>` : ''}<div class="chat-bubble typing" aria-label="${esc(liveSearch || '对方正在输入')}"><i></i><i></i><i></i></div></div></div>`});
    }
    const look = profile();
    // 每个人的聊天背景: a private chat with someone who has one shows theirs.
    const own = group ? '' : api.getState().chat.bgOf?.[ownKey(thread.members[0])] || '', ownPhoto = own.startsWith('photo:') ? own.slice(6) : '';
    const bgPhoto = own ? ownPhoto : look.backgroundPhoto;
    const bg = bgPhoto ? 'photo' : own || look.background, scene = chatScene(bg);
    drawThread(`<div class="chat-thread${selecting ? ' selecting' : ''}" data-thread="${esc(threadId)}" data-bubble="${esc(bsets.mine ? 'custom' : look.bubble)}" data-bg="${esc(bg)}"${custom ? ' data-bsets' : ''}${scene ? ` data-scene data-tone="${sceneDark(bg) ? 'dark' : 'light'}"` : ''}>
      <div class="th-head" data-engine="${group ? 'none' : engine(thread.members[0])}">${threadAvatar(thread, 38)}<div class="th-title"><strong>${esc(group ? thread.name : shown(thread.members[0] || thread.name))}</strong><small>${dmStatus ? statusDot(dmStatus) + (voiced ? '' : ' · 只发文字') : esc(sub)}</small></div>
        ${btn('bring', selecting ? '取消' : icon('book') + `<span class="bring-label">${thread.story ? '一直带着' : '带进剧情'}</span>`, 'chip-button', selecting ? '' : `aria-label="带进剧情" title="${thread.story ? '正文一直记得这段聊天' : '带进剧情'}"${thread.story ? ' data-on' : ''}`)}${!group && api.callDial && !thread.blocked ? btn('call', icon('phone'), 'round-button call-go', 'aria-label="语音通话"') : ''}${btn('thread-menu', icon('more'), 'round-button', 'aria-label="更多"')}</div>
      ${group && thread.notice && !noticeHidden(thread) ? `<div class="group-notice"><button type="button" class="gn-main" data-action="notice-open">${icon('bell')}<span class="gn-text">${esc(thread.notice.text)}</span></button>${btn('notice-hide', icon('close'), 'icon-button', 'aria-label="收起群公告"')}</div>` : ''}
      ${!selecting ? boardDockHTML() : ''}
      <div class="msgs-wrap" data-bg="${esc(bg)}">${scene}<div class="msgs" role="log" aria-live="polite" data-keep-scroll="msgs-${esc(threadId)}"></div>${jumpChips()}</div>
      ${!group && thread.friend ? `<div class="friend-cut" role="status">${icon('alert')}<span>${thread.friend.by === 'me' ? `你已删除了${esc(thread.members[0])}` : `${esc(thread.members[0])}已把你从好友里删除了`}</span>${thread.friend.by === 'me' ? btn('refriend', '加回好友', 'chip-button', `data-id="${esc(thread.id)}"`) : btn('ask-friend', '发送好友申请', 'chip-button')}</div>` : ''}
      ${!group && thread.blocked ? `<div class="friend-cut is-blocked" role="status">${icon('alert')}<span>你已把${esc(shown(thread.members[0]))}拉黑${thread.blocked.held?.length ? ` · 拦截了 ${thread.blocked.held.length} 条` : ''}</span>${thread.blocked.held?.length ? btn('held', '拦截记录', 'chip-button') : ''}${btn('unblock', '移出黑名单', 'chip-button', `data-id="${esc(thread.id)}"`)}</div>` : ''}
      ${selecting
        ? (pickFor === 'delete'
          ? `<div class="select-bar chat-pick-bar pick-delete" role="toolbar" aria-label="选中的消息"><div class="select-head"><span>${selecting.size ? pickedLabel(selecting.size) : '点一条消息开始，再拖上下的条条多选'}</span><span class="pick-ends">${btn('pick-up', '到最早', 'text-button', selecting.size ? '' : 'disabled')}${btn('pick-down', '到最新', 'text-button', selecting.size ? '' : 'disabled')}</span></div>`
            + `<div class="select-acts">${[['forward-go', 'share', '转发', ''], ['image-go', 'image', '长图', ''], ['delete-go', 'trash', '删除', ' select-danger']].map(([action, ic, label, more]) => `<button type="button" class="select-act${more}" data-action="${action}"${selecting.size ? '' : ' disabled'}>${icon(ic)}<span>${label}</span></button>`).join('')}</div></div>`
          : `<div class="bring-bar"><span>${selecting.size ? pickedLabel(selecting.size) : '点一条消息开始，再拖上下的条条多选'}</span>${btn('bring-go', '带进下一次正文', 'primary', selecting.size ? '' : 'disabled')}</div>`)
        : !group && thread.blocked ? '' : thread.watch ? watchBarHTML() : composerHTML()}
    </div>`, rowsWanted);
    const msgs = v.root.querySelector('.msgs');
    watchMessageList(msgs);
    if (scene) syncMotion(v.root, ctx.win);
    // The 表情 panel drawn with the page: its categories and the sections not drawn yet (0.9.47).
    const composer = v.root.querySelector('.composer-wrap');
    if (composer?.querySelector('.ep')) { bindPicker(composer, ctx.win); fillPicker(composer, ctx.win); }
    const found = target >= 0 ? [...msgs.querySelectorAll('.msg[data-mid]')].find(el => el.dataset.mid === jump) : null;
    if (found) { msgs.scrollTop += found.getBoundingClientRect().top - msgs.getBoundingClientRect().top - msgs.clientHeight / 3; found.classList.remove('msg-found'); void found.offsetWidth; found.classList.add('msg-found'); }
    else if (older) msgs.scrollTop = msgs.scrollHeight - older.fromBottom;
    else if (atBottom || stick) { msgs.dataset.fastScrollSkipUntil = String(Date.now() + 140); msgs.scrollTop = msgs.scrollHeight; }
    stick = false; older = null; jump = null;
    pace.fresh = null;
    // Opened with unread messages above what shows: the note that goes up to where they begin.
    if (unreadMark && !unreadMark.checked) {
      unreadMark.checked = true;
      const first = [...msgs.querySelectorAll('.msg[data-mid]')].find(el => el.dataset.mid === unreadMark.id);
      if (!first || first.getBoundingClientRect().top < msgs.getBoundingClientRect().top - 4) { unreadMark.show = true; syncChips(); }
    }
    if (focused) v.root.querySelector('[data-field=draft]')?.focus({preventScroll: true});
    paintVoices();
    paintPhotos();
    if (bgPhoto) photoURL(bgPhoto).then(url => { const box = v.root.querySelector('.msgs'); if (box && url) box.style.backgroundImage = `url("${url}")`; });
    eggs(list);
    // 宠物: after the chat is drawn (the layer stays in .msgs-wrap when it is drawn again); where they were is kept by chat.
    petsLayer.attach(v.root.querySelector('.msgs-wrap'), v.root.querySelector('.msgs'), {key: threadId, box: () => v.root.querySelector('[data-field=draft]')});
  }
  // 关键词彩蛋: the messages shown since this chat was opened, the first one that calls for an egg plays it.
  let eggSeen = {thread: null, ids: new Set()};
  function eggs(list) {
    if (eggSeen.thread !== threadId) { eggSeen = {thread: threadId, ids: new Set(list.map(m => m.id))}; return; }
    const fresh = list.filter(m => !eggSeen.ids.has(m.id));
    for (const m of fresh) eggSeen.ids.add(m.id);
    // New messages attract a nearby companion, including the user's own bubbles.
    const latest = fresh.findLast(m => !LINE_KINDS.includes(m.kind)), shownThread = threadId;
    if (latest) ctx.win.setTimeout(() => {
      if (mode !== 'thread' || threadId !== shownThread || v.disposed) return;
      petsLayer.arrived([...v.root.querySelectorAll('.msg[data-mid]')].find(el => el.dataset.mid === latest.id), ['redpacket', 'gift', 'transfer'].includes(latest.kind), {mine: latest.from === 'me', picture: ['photo', 'sticker'].includes(latest.kind)});
    }, 120);
    if (!fresh.length || profile().eggs === false) return;
    const egg = fresh.map(m => eggOf(m.kind === 'voice' ? m.translation || m.text : m.kind === 'text' ? m.text : '')).find(Boolean);
    if (egg) { playEgg(v.root.querySelector('.msgs-wrap'), egg, ctx.win); petsLayer.cheer(); }
  }
  /** The notes over the messages: 新消息 / 回到底部 below (while scrolled up) and where the unread ones began (when opened). */
  function jumpChips() {
    return (unseen ? `<button type="button" class="chat-jump chat-jump-new" data-action="jump-new">${icon('down')}<span>回到底部 · ${unseen} 条新消息</span></button>`
      : farUp ? `<button type="button" class="chat-jump chat-jump-bottom" data-action="jump-bottom" aria-label="回到底部">${icon('down')}<span>回到底部</span></button>` : '')
      + (unreadMark?.show ? `<button type="button" class="chat-jump chat-jump-unread" data-action="jump-unread">${icon('up')}<span>${unreadMark.count} 条未读</span></button>` : '');
  }
  function syncChips() {
    const wrap = v.root.querySelector('.msgs-wrap');
    if (!wrap) return;
    for (const chip of wrap.querySelectorAll(':scope > .chat-jump')) chip.remove();
    wrap.insertAdjacentHTML('beforeend', jumpChips());
  }
  // A chat is drawn again often: each message of a reply as it shows, the typing dots coming and going. Its rows stay as
  // drawn (rows: key → {html, nodes}): a message that did not change keeps its nodes (its picture, its voice bar), and
  // only new or changed rows are made. The box of messages stays, scrolled where it was, and so does the message box
  // (a new one would put the caret at the start and break off a word the input method is still putting together).
  // Drawing all of it anew each time took about 150 ms (2026-11-05, 60 messages, jsdom).
  const rowCache = new Map();
  function placeRows(box, wanted) {
    const next = new Map(), nodes = [];
    for (const {key, html} of wanted) {
      let row = rowCache.get(key);
      if (!row || row.html !== html) { const t = ctx.doc.createElement('template'); t.innerHTML = html; row = {html, nodes: [...t.content.childNodes]}; }
      next.set(key, row); nodes.push(...row.nodes);
    }
    // In order, moving only what is out of place; what is no longer wanted goes.
    let at = box.firstChild;
    for (const node of nodes) { if (node === at) { at = at.nextSibling; continue; } box.insertBefore(node, at); }
    while (at) { const after = at.nextSibling; at.remove(); at = after; }
    rowCache.clear();
    for (const [key, row] of next) rowCache.set(key, row);
    // The last six messages are the ones whose decorated bubbles move (phone.css), marked on the rows themselves: with
    // :nth-last-child() the browser restyled every message whenever a row came or went at the end.
    const recent = new Set();
    for (let el = box.lastElementChild; el && recent.size < 6; el = el.previousElementSibling) if (el.classList.contains('msg')) recent.add(el);
    for (const el of box.querySelectorAll(':scope > .msg[data-recent]')) if (!recent.has(el)) el.removeAttribute('data-recent');
    for (const el of recent) if (!el.hasAttribute('data-recent')) el.setAttribute('data-recent', '');
  }
  function drawThread(html, wanted) {
    const old = v.root.querySelector('.chat-thread'), box = old?.querySelector('[data-field=draft]');
    const template = ctx.doc.createElement('template');
    template.innerHTML = html;
    const fresh = template.content.querySelector('.chat-thread'), freshBox = fresh?.querySelector('[data-field=draft]');
    const oldWrap = old?.querySelector(':scope > .msgs-wrap'), freshWrap = fresh?.querySelector(':scope > .msgs-wrap');
    const inner = new Map([...v.root.querySelectorAll('[data-keep-scroll]')].map(el => [el.dataset.keepScroll, {top: el.scrollTop, left: el.scrollLeft}]));
    // Another chat, another page, or another scene behind the messages: drawn whole.
    if (!old || old.dataset.thread !== fresh.dataset.thread || old.parentElement !== v.root || !oldWrap || !freshWrap || oldWrap.dataset.bg !== freshWrap.dataset.bg) {
      rowCache.clear();
      v.draw(html);
      placeRows(v.root.querySelector('.msgs'), wanted);
      for (const el of v.root.querySelectorAll('[data-keep-scroll]')) {
        const pos = inner.get(el.dataset.keepScroll);
        if (pos) { el.scrollTop = pos.top; el.scrollLeft = pos.left; }
      }
      return;
    }
    const y = v.root.scrollTop;
    for (const name of old.getAttributeNames()) if (!fresh.hasAttribute(name)) old.removeAttribute(name);
    for (const name of fresh.getAttributeNames()) old.setAttribute(name, fresh.getAttribute(name));
    for (const chip of oldWrap.querySelectorAll(':scope > .chat-jump')) chip.remove();
    for (const chip of [...freshWrap.querySelectorAll(':scope > .chat-jump')]) oldWrap.append(chip);
    const pairs = new Map([[freshWrap, oldWrap]]);
    if (box && freshBox) {
      // From the box outwards: each level gets the new children around the one that holds the box.
      const keep = [box.parentElement, box.parentElement?.parentElement], put = [freshBox.parentElement, freshBox.parentElement?.parentElement];
      if (keep[1]?.parentElement === old && put[1]?.parentElement === fresh) {
        around(keep[1], keep[0], put[1], put[0]);
        around(keep[0], box, put[0], freshBox);
        pairs.set(put[1], keep[1]);
        const text = draftOf(threadId);
        if (box.value !== text) box.value = text;
      }
    }
    keepAround(old, fresh, pairs);
    placeRows(oldWrap.querySelector('.msgs'), wanted);
    for (const el of old.querySelectorAll('[data-keep-scroll]')) {
      const pos = inner.get(el.dataset.keepScroll);
      if (pos) { el.scrollTop = pos.top; el.scrollLeft = pos.left; }
    }
    v.root.scrollTop = y;
  }
  /** `parent` takes `from`'s children, except that `keep` stays where it is, in the place of `instead`. */
  function around(parent, keep, from, instead) {
    for (const node of [...parent.childNodes]) if (node !== keep) node.remove();
    let after = false;
    for (const node of [...from.childNodes]) {
      if (node === instead) { after = true; continue; }
      if (after) parent.append(node); else keep.before(node);
    }
  }
  /** `parent` takes `from`'s children; the ones kept (pairs: the new one → the one kept, in the same order in both) stay
   *  where they are, never taken out and put back (a box of messages would lose its scroll). */
  function keepAround(parent, from, pairs) {
    const kept = new Set(pairs.values());
    for (const node of [...parent.childNodes]) if (!kept.has(node)) node.remove();
    let anchor = parent.firstChild;
    for (const node of [...from.childNodes]) {
      const stay = pairs.get(node);
      if (stay) { anchor = stay.nextSibling; continue; }
      parent.insertBefore(node, anchor);
    }
  }
  // Opens or closes the + panel in place, so the message box keeps its text and focus.
  function syncPanel() {
    const wrap = v.root.querySelector('.composer-wrap');
    if (!wrap) return;
    const msgs = v.root.querySelector('.msgs'), atBottom = msgs && distanceFromEnd(msgs) < 80;
    const old = wrap.querySelector('.chat-panel');
    old?.remove();
    if (panel) {
      wrap.insertAdjacentHTML('beforeend', toolsHTML());
      if (!old) wrap.querySelector('.chat-panel').classList.add('enter');
      bindPicker(wrap, ctx.win); fillPicker(wrap, ctx.win); paintStickers(wrap);
    }
    wrap.querySelector('[data-action=panel]')?.setAttribute('aria-expanded', String(!!panel));
    if (msgs && atBottom) { msgs.dataset.fastScrollSkipUntil = String(Date.now() + 140); msgs.scrollTop = msgs.scrollHeight; }
  }
  let playingRecording = null, playTurn = 0, recordingSheet = null;
  function stopRecordingPlayback() {
    playTurn++;
    const playing = playingRecording;
    if (!playing) return;
    playingRecording = null;
    playing.audio.pause();
    ctx.win.URL.revokeObjectURL(playing.url);
    refreshRecording(playing.mid);
  }
  function refreshRecording(mid) {
    for (const el of v.root.querySelectorAll('.voice-msg[data-mid]')) if (el.dataset.mid === mid) paintRecording(el);
  }
  function paintRecording(el) {
    const on = playingRecording?.mid === el.dataset.mid;
    el.dataset.state = on ? 'playing' : 'ready';
    el.querySelector('.v-ico').innerHTML = icon(on ? 'pause' : 'play', true);
  }
  async function recordedFile(id, message) {
    const blob = await api.getChatRecording?.(id, message.recording.id);
    if (!blob) throw Error('这段语音的原录音不在当前设备上');
    return {blob, name:'录音-' + message.recording.id + '.' + recordingFormat(blob.type)};
  }
  async function playRecording(message) {
    const repeated = playingRecording?.mid === message.id;
    stopRecordingPlayback();
    if (repeated) return;
    const ticket = playTurn, id = threadId;
    const {blob} = await recordedFile(id, message);
    if (ticket !== playTurn || id !== threadId || v.disposed) return;
    api.stop?.();
    const url = ctx.win.URL.createObjectURL(blob), audio = new ctx.win.Audio(url);
    playingRecording = {mid:message.id, audio, url};
    audio.onended = () => { if (playingRecording?.audio === audio) stopRecordingPlayback(); };
    audio.onerror = () => {
      if (playingRecording?.audio !== audio) return;
      stopRecordingPlayback();
      ctx.notify('这段录音无法播放', {error:true});
    };
    refreshRecording(message.id);
    try { await audio.play(); }
    catch (error) {
      if (playingRecording?.audio !== audio) return;
      stopRecordingPlayback();
      if (error.name !== 'NotAllowedError') throw error;
      const player = ctx.dialog('播放语音', '<div class="chat-record"><audio controls aria-label="播放原录音"></audio></div>');
      const source = ctx.win.URL.createObjectURL(blob), control = player.body.querySelector('audio');
      control.src = source;
      player.onClose(() => { control.pause(); ctx.win.URL.revokeObjectURL(source); });
    }
  }
  async function openVoiceOptions() {
    const id = threadId, turn = spaceTurn, quoted = quote;
    const current = () => mode === 'thread' && threadId === id && spaceTurn === turn && !v.disposed;
    panel = null;
    syncPanel();
    const choice = await menu(ctx, '发语音', [
      api.sendChatRecording && {key:'record', icon:'mic', label:'录音', note:'录下原声，可转写成文字'},
      {key:'written', icon:'edit', label:'仿语音', note:'填写说了什么和说了几秒'}
    ]);
    if (!current() || !choice) return;
    const sent = () => {
      if (!current()) return;
      if (quote === quoted) quote = null;
      petsLayer.sent();
    };
    if (choice === 'written') {
      const d = sheet('发仿语音', `${field('说了什么', textArea('voice-text', '', 'rows="4" maxlength="4000" placeholder="输入要说的话"'))}
        ${field('说了几秒', input('voice-seconds', '', 'number', `min="1" max="${RECORDING_LIMITS.seconds}" step="1" inputmode="numeric" placeholder="例如 8"`))}
        <div class="actions">${btn('send-written-voice', '发送', 'primary')}</div>`, {
        'send-written-voice': async button => {
          if (button.disabled || !d.live) return;
          if (!current()) { d.close(); return; }
          const text = value(d, 'voice-text'), voiceDuration = Number(value(d, 'voice-seconds'));
          if (!text) throw Error('先写下说了什么');
          if (!Number.isInteger(voiceDuration) || voiceDuration < 1 || voiceDuration > RECORDING_LIMITS.seconds) throw Error('请填写 1 到 60 秒的整数');
          button.disabled = true;
          try {
            await post([{from:'me', kind:'voice', text, voiceDuration, ...(quoted ? {quote:quoted} : {})}], {onSaved:sent});
            d.close();
            if (current()) render();
          } finally { button.disabled = false; }
        }
      });
      return;
    }
    stopRecordingPlayback();
    api.stop?.();
    const {recordChatMessage} = await import('./chat-recording.js');
    if (!current()) return;
    const d = recordChatMessage(ctx, {send: async value => {
      if (!current()) throw Error('聊天已切换，请重新打开录音');
      await post([{from:'me', kind:'voice'}], {
        save: target => api.sendChatRecording(target, {...value, quote:quoted}),
        onSaved: sent
      });
      if (current()) render();
    }});
    if (!d) return;
    recordingSheet = d;
    d.onClose(() => { if (recordingSheet === d) recordingSheet = null; });
  }
  async function paintVoices() {
    const status = api.status(), msgs = thread?.messages;
    if (!msgs?.length) return;
    const nodes = [...v.root.querySelectorAll('.voice-msg[data-mid]')];
    if (!nodes.length) return;
    const byId = new Map(msgs.map(x => [x.id, x]));
    await Promise.all(nodes.map(async el => {
      const m = byId.get(el.dataset.mid);
      if (!m || m.voiceDuration) return;
      if (m.recording) { paintRecording(el); return; }
      const on = ['playing', 'paused', 'generating'].includes(status.phase) && status.line?.text === m.text && status.line?.role === m.from;
      const state = on ? (status.phase === 'generating' ? 'generating' : 'playing') : await api.lineState(lineOf(m));
      if (!el.isConnected) return;
      el.dataset.state = state;
      el.querySelector('.v-ico').innerHTML = state === 'generating' ? icon('spin') : icon(state === 'playing' ? 'pause' : 'play', true);
    }));
  }
  async function photoViewer(message, img) {
    const id = threadId, mid = message.id;
    const versions = [];
    for (const photoId of [...new Set([...(message.imageVersions || []), message.photoId].filter(Boolean))]) {
      const photo = await api.getPhoto(photoId);
      if (photo) versions.push({photoId, photo, src: await photoURL(photoId)});
    }
    if (v.disposed || threadId !== id || !versions.length) return;
    const [{openImageViewer}, {viewerHeart}, {replacePicture}, {editTags}, {pictureInputs, photoTags, photoPicture}] = await Promise.all([
      import('../image-viewer.js'), import('./photo-heart.js'), import('./replace-picture.js'), import('../host-ask.js'), import('../core/draw.js')
    ]);
    if (v.disposed || threadId !== id) return;
    const current = async () => (await api.getThread(id))?.messages.find(m => m.id === mid);
    const request = m => {
      const names = [...api.getState().routes.map(r => r.name), api.userName?.() || myName()];
      const tags = photoTags({text: m.text, tags: m.imageTags, owner: m.from, names});
      return {...pictureInputs(api.getState(), photoPicture(api.getState(), {text: m.text, tags: m.imageTags, owner: m.from, names})), tag: tags};
    };
    const draw = async tags => {
      const m = await current(); if (!m) throw Error('这条消息已不存在');
      const paid = api.drawQuote?.().free === false, ask = api.paidPrompt?.();
      if (paid && ask && !await ctx.confirm(ask.title, ask.text)) return false;
      if (tags !== undefined) await api.updateChatMessage(id, mid, {imageTags: tags});
      await api.chatDrawPhoto(id, mid, paid);
    };
    const rewrite = async () => {
      const m = await current(); if (!m) throw Error('这条消息已不存在');
      const tags = await editTags({doc: ctx.doc, text: m.imageTags || '', ask: (text, mode, wish) => api.tagText ? api.tagText(text, mode, wish) : Promise.reject(Error('看中文和改要在酒馆里用')),
        about: '这张照片用的英文 tag。改了以后重画也用它；之前画的几版还在，可以左右滑着比。'});
      if (!tags?.trim()) return false;
      await draw(tags.trim());
    };
    let viewer;
    const safe = fn => async i => { viewer?.close(); try { return await fn(i); } catch (error) { ctx.notify(error.message, {error: true}); return false; } };
    const heart = await viewerHeart(api, i => versions[i].photoId, ctx.notify);
    if (v.disposed || threadId !== id) return;
    viewer = openImageViewer({doc: ctx.doc, from: img, caption: message.text || '',
      gallery: {items: versions.map(v => ({src: v.src, alt: message.text || '', info: v.photo.info})), index: Math.max(0, versions.findIndex(v => v.photoId === message.photoId)),
        onIndex: i => api.updateChatMessage(id, mid, {photoId: versions[i].photoId}).catch(error => ctx.notify(error.message))},
      actions: [heart, downloadAction(ctx.doc, i => ({source: versions[i].photo.blob, name: versions[i].photo.name}), ctx.notify),
        ...(message.imageTags && api.chatDrawPhoto ? [
          {label: '重画', run: safe(() => draw())},
          {label: '改提示词再画', run: safe(rewrite)},
          {label: '在绘图中打开', run: safe(async i => { const m = await current(); if (m) ctx.openDraw({...request(m), seed: Number(versions[i].photo.info?.find(row => row[0] === '种子')?.[1])}); })}
        ] : []),
        {label: '删除这版', danger: true, run: safe(async i => { if (!await ctx.confirm('删除这版图片？')) return false; await api.deletePhoto(versions[i].photoId); })},
        {label: '消息选项', run: safe(() => messageMenu(message))},
        replacePicture(ctx,api,()=>viewer.close(),async photoId=>{
          const m=await current();
          if(!m || threadId!==id) throw Error('会话已变化');
          await api.updateChatMessage(id,mid,{photoId,imageState:'done',imageVersions:[...new Set([...(m.imageVersions||[]),m.photoId,photoId].filter(Boolean))]});
        })]});
  }

  // Album photos sent in the chat; each picture is read once and kept while the app is open. A bubble shows the photo's
  // middle-sized picture once one was made (ui/thumbs.js); the viewer, downloads and the chat background the photo itself.
  const photoURL = id => photoURLs.load(id, async () => (await api.getPhoto(id))?.blob);
  const bubbleURL = id => bubbleURLs.load(id, async () => (await previewBlob(api, id)) || await photoURL(id));
  /** Stickers that are photos of the album: the picture itself (a GIF keeps moving), wherever they are drawn. */
  function paintStickers(root = v.root) {
    for (const img of root.querySelectorAll('img[data-sticker-photo]:not([src])')) photoURL(img.dataset.stickerPhoto).then(url => { if (url && img.isConnected) img.src = url; }).catch(() => {});
  }
  async function paintPhotos() {
    paintStickers();
    const imgs = [...v.root.querySelectorAll('img[data-chat-photo]')];
    await Promise.all(imgs.map(async img => {
      const id = img.dataset.chatPhoto, cached = bubbleURLs.get(id);
      if (cached && img.getAttribute('src') === cached) return;
      const url = cached || await bubbleURL(id);
      if (!img.isConnected) return;
      if (!url) { img.closest('.chat-photo')?.classList.add('missing'); return; }
      if (img.getAttribute('src') === url) return;
      img.addEventListener('load', () => { if (img.offsetWidth && img.offsetHeight) photoSizes.set(id, `width:${img.offsetWidth}px;height:${img.offsetHeight}px`); }, {once: true});
      img.src = url;
    }));
  }

  // Leaving a list (消息 or 联系人) for a chat, a profile or a form remembers where it was; coming back to the same tab puts it there again.
  let conversationSwipe = null;
  let shownMode = 'list', left = null;
  function render(again = false) {
    if (v.disposed) return;
    syncSpace();
    conversationSwipe?.dispose();conversationSwipe=null;
    const ticket = ++epoch;
    if (api.phoneSpace?.().pending) { watchMessageList(null); v.root.classList.remove('chat-mode', 'qq-mode'); return v.draw(empty('正在等待酒馆聊天', '聊天标识尚未就绪，暂不显示其他聊天的内容。加载完成后会自动跟随；若仍未恢复，请重新打开这段酒馆聊天。', 'chat')); }
    if (shownMode === 'list' && mode !== 'list') left = {tab, top: v.root.scrollTop};
    const back = shownMode !== 'list' && mode === 'list' && left?.tab === tab ? left.top : null;
    shownMode = mode;
    v.root.classList.toggle('chat-mode', mode === 'thread');
    v.root.classList.toggle('qq-mode', mode === 'list');
    if (mode !== 'thread') { watchMessageList(null); petsLayer.detach(); }
    if (mode === 'thread') return renderThread(ticket, again);
    if (mode === 'profile') return renderProfile(ticket);
    if (mode === 'me') return renderMe();
    if (mode === 'contact-edit') return renderContactForm();
    if (mode === 'friends') return renderFriends(ticket);
    const done = tab === 'contacts' ? renderContactsTab(ticket) : tab === 'moments' ? counts().then(() => { if (ticket === epoch) return moments.render(); }) : renderMessages(ticket);
    return back === null ? done : Promise.resolve(done).then(() => { if (ticket === epoch) v.root.scrollTop = back; });
  }
  /** at: a message to show in it (from a search), not the latest. */
  function open(id, at = null) {
    if (id !== threadId) { recordingSheet?.close(); stopRecordingPlayback(); dockBoard = {thread: id, mid: null, open: false}; chessPick = null; quoridorTool = 'move'; }
    threadId = id; mode = 'thread'; selecting = null; stick = !at; jump = at; panel = null; quote = null; drawn.thread = null;
    return render();
  }

  // ---------- Sending ----------
  /** Puts the user's messages in the chat. Nothing goes to the model until the user asks for a reply. */
  async function post(messages, {onSaved = () => {}, save = (id, items) => api.appendChat(id, items, {read:true})} = {}) {
    stick = true;
    failed.delete(threadId);
    const asked = asks, id = threadId, turn = spaceTurn;
    await save(id, messages);
    onSaved();
    // 自动回复: the user's own words (not a letter, which takes its time) set the clock going — unless a reply was asked
    // for by hand while they were being kept, or the tavern switched to another phone meanwhile.
    if (turn === spaceTurn && asked === asks && messages.some(m => m.from === 'me' && !['system', 'letter'].includes(m.kind)) && !thread?.watch) scheduleAuto(id);
  }
  // ---------- 自动回复 (0.9.36, off unless turned on in 聊天设置) ----------
  // A few seconds after the user's last message — and no typing since — the other side answers by itself. Asking for a
  // reply by hand (the bubble, a game) takes its place.
  const autoWait = () => Number(ctx.win.__stAutoReplyMs) > 0 ? Number(ctx.win.__stAutoReplyMs) : 4000;
  let autoTimer = 0, autoFor = null, asks = 0;
  function scheduleAuto(id) {
    if (!live || api.getState().chat.autoReply !== true || !id) return;
    ctx.win.clearTimeout(autoTimer);
    autoFor = id;
    autoTimer = ctx.win.setTimeout(() => { const target = autoFor; autoFor = null; if (target && api.getState().chat.autoReply === true && !api.chatTyping?.(target)) requestReply(target); }, autoWait());
  }
  /** Typing again: the reply waits for the user to stop. */
  const holdAuto = () => { if (autoFor) scheduleAuto(autoFor); };
  const sendingMessages = new Set();
  async function send() {
    const id = threadId;
    if (sendingMessages.has(id)) return;
    const el = v.root.querySelector('[data-field=draft]'), raw = el?.value || '', text = raw.trim();
    if (!text) { if (live && el) requestReply(); return; }
    const q = quote;
    sendingMessages.add(id);
    try {
      await post([{from: 'me', kind: 'text', text, ...(q ? {quote: q} : {})}], {onSaved: () => {
        if (draftOf(id) === raw) keepDraft(id, '');
        if (threadId === id) {
          if (el.value === raw) el.value = '';
          if (quote === q) quote = null;
          petsLayer.sent(); syncSend();
        }
      }});
    } finally { sendingMessages.delete(id); }
  }
  /** Paper plane while there is text; 让对方回复 when the box is empty; 停止 while the reply is being written. */
  const sendButton = () => {
    const empty = !(draftOf(threadId)).trim(), group = thread?.type === 'group';
    if (empty && live && typing() && api.chatCancel) return btn('stop-reply', icon('stop'), 'round-button send stop', 'aria-label="停止回复" title="停止回复"');
    return empty
      ? btn('send', icon('bubble'), 'round-button send ask', `aria-label="让${group ? '群里' : '对方'}回复" title="让${group ? '群里' : '对方'}回复" ${live ? '' : 'disabled'}`)
      : btn('send', icon('send'), 'round-button send', 'aria-label="发送" title="发送"');
  };
  function syncSend() {
    const old = v.root.querySelector('.composer .send');
    if (!old) return;
    const next = sendButton();
    if (old.outerHTML === next) return;
    old.insertAdjacentHTML('afterend', next);
    old.remove();
  }
  function requestReply(id = threadId, again = false) {
    if (!live || !id) return;
    asks++;
    if (autoFor === id) { ctx.win.clearTimeout(autoTimer); autoFor = null; }
    failed.delete(id);
    const job = again ? api.chatReroll(id) : api.chatReply(id);
    if (mode === 'thread' && id === threadId) render();
    // 停止 is no failure; one that failed says why under the chat (the bubble asks again), or in a note when elsewhere.
    job.catch(error => {
      if (error?.name === 'AbortError' || v.disposed) return;
      failed.set(id, error?.message || '回复没有完成');
      if (mode === 'thread' && id === threadId) render(); else ctx.notify(error?.message || '回复没有完成');
    });
  }
  /** Runs a sheet's buttons: `handlers[action](button)`; errors become notices. */
  function sheet(title, html, handlers, options = {}) {
    const d = ctx.dialog(title, html, options);
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-action]');
      if (!b || !handlers[b.dataset.action]) return;
      e.preventDefault();
      ctx.win.Promise.resolve().then(() => handlers[b.dataset.action](b)).catch(error => ctx.notify(error.message));
    });
    return d;
  }
  const value = (d, key) => d.body.querySelector(`[data-field=${key}]`)?.value.trim() || '';
  const amountOf = text => {
    const n = Math.round(Number(String(text).replace(/[¥￥,，\s元]/g, '')) * 100) / 100;
    if (!Number.isFinite(n) || n < 0.01 || n > 200000) throw Error('请填写 0.01 到 200000 之间的金额');
    return n.toFixed(2);
  };

  async function sendPhoto() {
    const id=threadId, space=spaceTurn;
    const current=()=>!v.disposed && mode==='thread' && threadId===id && spaceTurn===space;
    const {pickReplacement} = await import('./replacement-album.js');
    if (!current()) return;
    const selected=await pickReplacement(ctx,api,{title:'发送照片',accept:'image/png,image/jpeg,image/webp,image/avif,image/gif'});
    if(!selected || !current())return;
    const photo=typeof selected==='string'?await api.getPhoto(selected):selected;
    if(!photo || !current())return;
    const blob=photo.blob || photo;
    const url=ctx.win.URL.createObjectURL(blob);
    const d=sheet('发送照片','<img class="chat-send-preview" alt="选好的照片" src="'+esc(url)+'">'
      +field('照片说明',input('caption','','text','maxlength="200" placeholder="给这张照片配句话…"'))
      +'<div class="actions">'+btn('photo-send',icon('send')+'发送','primary')+'</div>',{
      'photo-send':async b=>{
        if(b.disabled || !current())return;
        b.disabled=true;
        try{
          const caption=value(d,'caption');
          const photoId=typeof selected==='string'?selected:(await api.addPhoto({name:selected.name,blob})).id;
          if(!current())return;
          await post([{from:'me',kind:'photo',photoId,text:caption}]);d.close();
        }finally{b.disabled=false;}
      }
    });
    d.onClose(()=>ctx.win.URL.revokeObjectURL(url));
  }
  function sendPacket() {
    const d = sheet('发红包', `<div class="packet-sheet">${field('金额', input('amount', '6.66', 'text', 'inputmode="decimal" maxlength="9"'))}${field('祝福语', input('blessing', '', 'text', `maxlength="40" placeholder="${BLESSING}"`))}</div>
      <div class="actions">${btn('packet-send', '塞钱进红包', 'primary packet-go')}</div>`, {
      'packet-send': async () => {
        const amount = amountOf(value(d, 'amount')), text = value(d, 'blessing') || BLESSING;
        // Paid from the wallet; too little left says so and the sheet stays open.
        await api.sendPaid(threadId, {kind: 'redpacket', amount, text});
        d.close();
        stick = true;
      }
    });
  }
  function sendTransfer() {
    const d = sheet(`转账给${thread.members[0]}`, `${field('金额', input('amount', '', 'text', 'inputmode="decimal" maxlength="9" placeholder="0.00"'))}${field('备注', input('note', '', 'text', 'maxlength="40" placeholder="可以不填"'))}
      <div class="actions">${btn('transfer-send', '转账', 'primary')}</div>`, {
      'transfer-send': async () => {
        const amount = amountOf(value(d, 'amount')), text = value(d, 'note');
        await api.sendPaid(threadId, {kind: 'transfer', amount, text});
        d.close();
        stick = true;
      }
    });
  }
  function sendLocation() {
    const d = sheet('发送位置', `${field('地点', input('place', '', 'text', 'maxlength="100" placeholder="比如：学校后门的便利店"'))}${field('详细地址', input('detail', '', 'text', 'maxlength="200" placeholder="可以不填"'))}
      <div class="actions">${btn('location-send', icon('pin') + '发送', 'primary')}</div>`, {
      'location-send': async () => {
        const text = value(d, 'place');
        if (!text) throw Error('请填写地点');
        const detail = value(d, 'detail');
        d.close();
        await post([{from: 'me', kind: 'location', text, detail}]);
      }
    });
  }
  async function shareSong() { return (await extraSheets()).shareSong(); }
  /** A song written in a chat: played once it has been sung, else its page, to read and sing. False when its draft has gone. */
  async function openWritten(song) {
    const draft = await api.getSongDraft?.(song.draft).catch(() => null);
    if (!draft) return false;
    const made = draft.songs.length ? (await api.listSongs().catch(() => [])).find(s => s.id === draft.songs.at(-1)) : null;
    if (made) { api.musicPlayList?.([made], 0, 'library').catch(error => ctx.notify(error.message, {error: true})); return true; }
    ctx.showSongDraft?.(song.draft);
    return true;
  }
  /** Someone in the chat writes a song: the text model writes it as them, and a card comes from them. It is sung from its page, and only then costs anything. */
  function writeSong() {
    const group = thread.type === 'group', remembered = api.getState().music.writing, id = threadId;
    const d = sheet('写首歌', `${group ? field('谁写', `<span class="select"><select data-field="who" aria-label="谁写">${thread.members.map(n => `<option value="${esc(n)}">${esc(shown(n))}</option>`).join('')}</select></span>`) : ''}
      ${field('写什么', textArea('about', '', 'rows="3" maxlength="2000" placeholder="比如：写写我们第一次见面那天。不填就让 TA 自己想"'))}
      ${field('语言', input('language', remembered.language, 'text', 'maxlength="200"'))}
      ${field('曲风', input('genre', remembered.genre, 'text', 'maxlength="200" placeholder="可以不填，TA 自己定"'))}
      <div class="actions">${btn('song-write', icon('send') + '让 TA 写', 'primary')}</div>
      <p class="hint">会调用一次文字模型。写好以后是一张歌卡，点开能看歌词、唱出来。</p>`, {
      'song-write': () => {
        if (!api.songWriteFor) throw Error('要在酒馆里打开小手机，才能让 TA 写');
        const form = {...remembered, who: group ? value(d, 'who') : thread.members[0], about: value(d, 'about'), language: value(d, 'language'), genre: value(d, 'genre')};
        d.close();
        ctx.notify(`${shown(form.who)}在写了，写好了会发过来`);
        api.songWriteFor(id, form).catch(error => ctx.notify(error.message, {error: true}));
      }
    });
  }
  // 拍一拍后缀 (0.9.36): theirs goes with the pat.
  const pat = name => { const suffix = api.getState().chat.patOf?.[ownKey(name)] || ''; return post([{from: 'me', kind: 'pat', target: name, ...(suffix ? {suffix} : {})}]); };
  function choosePat() {
    if (thread.type !== 'group') return pat(thread.members[0]);
    const d = sheet('拍一拍', `<div class="pick-list">${thread.members.map(n => `<button class="list-row" data-action="pat-one" data-name="${esc(n)}">${avatar(n, engine(n), 36)}<span><strong>${esc(n)}</strong></span>${icon('hand')}</button>`).join('')}</div>`, {
      'pat-one': async b => { d.close(); await pat(b.dataset.name); }
    });
  }
  const rollDice = () => post([{from: 'me', kind: 'dice', text: String(1 + Math.floor(Math.random() * 6))}]);

  function boardIconName(type) {
    if (type === 'chess') return 'crown';
    if (type === 'ttt' || type === 'infinitettt') return 'grid';
    if (type === 'mastermind') return 'arcmastermind';
    if (type === 'quoridor') return 'arcquoridor';
    if (type === 'hex') return 'archex';
    return 'board';
  }
  function boardShortState(g) {
    if (g.winner === 'draw') return '平局';
    if (g.resigned) return g.resigned === 'me' ? '你认输' : '对方认输';
    if (g.winner) return g.winner === 'me' ? '你赢了' : '对方赢';
    if (g.type === 'mastermind') return g.first === 'me' ? `猜 ${g.moves.length}/7` : `TA猜 ${g.moves.length}/7`;
    if (g.turn === 'me') return g.inCheck ? '被将军' : '轮到你';
    return '在想…';
  }
  function boardDockHTML() {
    if (!thread || thread.type !== 'dm') return '';
    const openBoards = thread.messages.filter(m => m.kind === 'game' && BOARD_TYPES.includes(m.game?.type) && m.game.open);
    if (dockBoard.thread !== threadId) dockBoard = {thread: threadId, mid: null, open: false};
    const dockedMsg = dockBoard.mid ? thread.messages.find(m => m.id === dockBoard.mid && m.kind === 'game' && BOARD_TYPES.includes(m.game?.type)) : null;
    if (dockBoard.open && !dockedMsg) { dockBoard.open = false; dockBoard.mid = null; }
    const pills = [...openBoards];
    if (dockBoard.open && dockedMsg && !dockedMsg.game.open) pills.push(dockedMsg);
    if (!pills.length) return '';
    const pillsHTML = pills.map(bm => {
      const g = bm.game;
      const active = dockBoard.open && dockBoard.mid === bm.id;
      const myTurn = g.open && g.turn === 'me' && !typing();
      return `<button type="button" class="board-dock-pill${active ? ' is-active' : ''}${myTurn ? ' is-turn' : ''}" data-action="board-dock-toggle" data-mid="${esc(bm.id)}" aria-expanded="${active}" aria-pressed="${active}">${icon(boardIconName(g.type))}<span class="bdp-name">${esc(BOARDS[g.type].name)}</span><small class="bdp-state">${esc(boardShortState(g))}</small></button>`;
    }).join('');
    return `<div class="chat-board-dock${dockBoard.open ? ' is-open' : ''}">
      <div class="chat-board-bar" role="region" aria-label="进行中的棋局"><div class="chat-board-pills" data-hscroll>${pillsHTML}</div>${dockBoard.open ? `<button type="button" class="board-dock-close" data-action="board-dock-close" aria-label="收起棋盘" title="收起棋盘">${icon('up')}</button>` : ''}</div>
      ${dockBoard.open && dockedMsg ? `<div class="chat-board-stage">${gameHTML(dockedMsg, {dock: true})}</div>` : ''}
    </div>`;
  }
  // ---------- 群游戏 (0.9.34): cards in a group chat; the members play by the 群游戏 block of 系统提示词 ----------
  function gameHTML(m, {dock = false} = {}) {
    const g = m.game, mid = `data-mid="${esc(m.id)}"`, name = n => n === 'me' ? myName() : shown(n);
    // 小游戏对战 (0.9.35+): the board; the user's cells/pieces can be tapped on the user's turn.
    if (BOARD_TYPES.includes(g.type)) {
      const isDockedHere = !dock && dockBoard.open && dockBoard.thread === threadId && dockBoard.mid === m.id;
      const mine = g.open && g.turn === 'me' && !typing();
      if (isDockedHere) {
        const sub = g.type === 'chess' && g.lastMove?.san ? `上步 ${g.lastMove.san}` : g.type === 'reversi' && g.counts ? `你 ${g.counts.me} : ${g.counts.them} ${name(g.them)}` : boardShortState(g);
        return `<div class="cg-card game-board-docked" data-board="${esc(g.type)}"><span class="game-kind">${icon(boardIconName(g.type))}<span>${esc(BOARDS[g.type].name)}</span><em class="board-meta">${esc(sub)}</em></span><span class="cg-foot"><span>已在顶部展开对弈</span>${btn('board-dock-close', '收起回这里', 'text-button', mid)}</span></div>`;
      }
      if (g.type === 'chess') {
        const st = chessStateOf(g), myColor = g.first === 'me' ? 'w' : 'b', flipped = myColor === 'b';
        const allMoves = mine ? chessLegalMoves(st) : [];
        const pickedFrom = mine && chessPick?.mid === m.id ? chessPick.from : -1;
        const targets = new Set(pickedFrom >= 0 ? allMoves.filter(mv => mv.from === pickedFrom).map(mv => mv.to) : []);
        const checkedKing = st.inCheck ? findKing(st.board, st.turn) : -1;
        const sideTag = myColor === 'w' ? '你执白' : '你执黑';
        const state = g.winner === 'draw' ? (g.reason === 'stalemate' ? '逼和平局' : '平局')
          : g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了`
          : g.winner ? (g.winner === 'me' ? (g.reason === 'checkmate' ? '将死 · 你赢了' : '你赢了') : (g.reason === 'checkmate' ? `将死 · ${name(g.winner)}赢了` : `${name(g.winner)}赢了`))
          : g.turn === 'me' ? (g.inCheck ? '被将军 · 轮到你' : `${sideTag} · 轮到你`)
          : `${name(g.them)}在想……`;
        const squares = [];
        for (let vr = 0; vr < 8; vr++) for (let vc = 0; vc < 8; vc++) {
          const r = flipped ? 7 - vr : vr, c = flipped ? 7 - vc : vc, sq = (r << 3) | c;
          const p = st.board[sq], isTarget = targets.has(sq), isOwn = !!p && pieceColor(p) === myColor;
          const isLast = !!(g.lastMove && (sq === g.lastMove.from || sq === g.lastMove.to));
          const rankLbl = vc === 0 ? `<i class="ch-r" aria-hidden="true">${8 - r}</i>` : '';
          const fileLbl = vr === 7 ? `<i class="ch-f" aria-hidden="true">${'abcdefgh'[c]}</i>` : '';
          const enabled = mine && (isTarget || isOwn || sq === pickedFrom);
          const label = `${sqToAlg(sq)}${p ? ` ${pieceColor(p) === 'w' ? '白' : '黑'}${pieceNameCN(p)}` : ''}`;
          squares.push(`<button type="button" class="board-cell ch-sq" data-action="chess-sq" ${mid} data-sq="${sq}" data-tone="${(r + c) & 1 ? 'd' : 'l'}"${sq === pickedFrom ? ' data-picked' : ''}${isTarget ? (p ? ' data-target="cap"' : ' data-target="move"') : ''}${isLast ? ' data-last' : ''}${sq === checkedKing ? ' data-check' : ''} aria-label="${esc(label)}"${enabled ? '' : ' disabled'}>${rankLbl}${fileLbl}${p ? chessPieceSVG(p) : ''}</button>`);
        }
        return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="chess">${dock ? '' : `<span class="game-kind">${icon('crown')}国际象棋<em class="board-meta">${g.lastMove?.san ? esc(`上步 ${g.lastMove.san}`) : esc(sideTag)}</em></span>`}`
          + `<div class="board-grid" style="--n:8" role="group" aria-label="国际象棋棋盘">${squares.join('')}</div>`
          + `<span class="cg-foot"><span>${esc(state)}${dock && g.lastMove?.san ? ` · ${esc(g.lastMove.san)}` : ''}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
      }
      if (g.type === 'connect4') {
        const cells = cellsOf(g), last = g.moves.at(-1)?.at, line = new Set(g.line || []), legalCols = new Set(g.legalCols || []);
        const mark = who => who === g.first ? 'x' : 'o';
        const state = g.winner === 'draw' ? '平局' : g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? '轮到你落子' : `${name(g.them)}在想……`;
        const gridHTML = cells.map((who, i) => {
          const c = i % 7, canDrop = mine && legalCols.has(c);
          return `<button type="button" class="board-cell c4-sq" data-action="c4-col" ${mid} data-col="${c}"${who ? ` data-mark="${mark(who)}"` : ''}${i === last ? ' data-last' : ''}${line.has(i) ? ' data-win' : ''} aria-label="第 ${c + 1} 列${who ? ' ' + esc(who === 'me' ? '你的子' : name(who) + '的子') : ''}"${canDrop ? '' : ' disabled'}></button>`;
        }).join('');
        return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="connect4">${dock ? '' : `<span class="game-kind">${icon('board')}四子棋<em class="board-meta">${g.first === 'me' ? '你执红先手' : '你执黄后手'}</em></span>`}`
          + `<div class="board-grid c4-chat-grid" role="group" aria-label="四子棋棋盘">${gridHTML}</div>`
          + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
      }
      if (g.type === 'hex') {
        const n = BOARDS.hex.size, cells = cellsOf(g), last = g.moves.at(-1)?.at, line = new Set(g.line || []);
        const state = g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? (g.first === 'me' ? '轮到你（红·上下）' : '轮到你（蓝·左右）') : `${name(g.them)}在想……`;
        const R = 16, W_H = Math.sqrt(3) * R, H_S = 1.5 * R, px = 20, py = 18;
        const pos = (r, c) => ({x: px + (c + r * 0.5) * W_H + W_H / 2, y: py + r * H_S + R});
        const vbW = Math.ceil(px * 2 + (n + (n - 1) * 0.5) * W_H), vbH = Math.ceil(py * 2 + (n - 1) * H_S + R * 2);
        const poly = (cx, cy, rad) => Array.from({length: 6}, (_, k) => {
          const a = (Math.PI / 180) * (60 * k - 30);
          return `${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`;
        }).join(' ');
        const tl = pos(0, 0), tr = pos(0, n - 1), bl = pos(n - 1, 0), br = pos(n - 1, n - 1);
        const parts = [
          `<line x1="${(tl.x - R * 0.7).toFixed(1)}" y1="${(tl.y - R * 1.15).toFixed(1)}" x2="${(tr.x + R * 0.5).toFixed(1)}" y2="${(tr.y - R * 1.15).toFixed(1)}" class="chx-edge-r"/>`,
          `<line x1="${(bl.x - R * 0.5).toFixed(1)}" y1="${(bl.y + R * 1.15).toFixed(1)}" x2="${(br.x + R * 0.7).toFixed(1)}" y2="${(br.y + R * 1.15).toFixed(1)}" class="chx-edge-r"/>`,
          `<line x1="${(tl.x - R * 1.1).toFixed(1)}" y1="${(tl.y - R * 0.4).toFixed(1)}" x2="${(bl.x - R * 1.1).toFixed(1)}" y2="${(bl.y + R * 0.5).toFixed(1)}" class="chx-edge-b"/>`,
          `<line x1="${(tr.x + R * 1.1).toFixed(1)}" y1="${(tr.y - R * 0.5).toFixed(1)}" x2="${(br.x + R * 1.1).toFixed(1)}" y2="${(br.y + R * 0.4).toFixed(1)}" class="chx-edge-b"/>`,
        ];
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
          const i = r * n + c, who = cells[i], {x, y} = pos(r, c);
          const canTap = mine && !who, isWin = line.has(i);
          parts.push(`<polygon points="${poly(x, y, R - 1.1)}" class="chx-cell${canTap ? ' is-open' : ''}${isWin ? ' is-win' : ''}"${canTap ? ` data-action="board-cell" ${mid} data-at="${i}"` : ''} role="button" aria-label="${cellName(i, n)}"/>`);
          if (who) {
            const pCls = who === g.first ? 'is-r' : 'is-b';
            parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(R * 0.56).toFixed(1)}" class="chx-stone ${pCls}${isWin ? ' is-win' : ''}"/>`);
            if (i === last) parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" class="chx-last"/>`);
          }
        }
        return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="hex">${dock ? '' : `<span class="game-kind">${icon('archex')}蜂巢连棋<em class="board-meta">${g.first === 'me' ? '红·上下' : '蓝·左右'}</em></span>`}`
          + `<div class="board-grid chx-wrap"><svg class="chx-svg" viewBox="0 0 ${vbW} ${vbH}" role="group" aria-label="蜂巢连棋棋盘">${parts.join('')}</svg></div>`
          + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
      }
      if (g.type === 'quoridor') {
        const st = g.qState || quoridorStateOf(g), n = st.size;
        const mySide = g.first === 'me' ? 1 : 2, myWalls = mySide === 1 ? st.p1.walls : st.p2.walls;
        const legal = mine ? quoridorLegalMoves(st, mySide) : [];
        const legalSet = new Set(legal.map(x => `${x.r},${x.c}`));
        const state = g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? (mySide === 1 ? '轮到你（向上冲线）' : '轮到你（向下冲线）') : `${name(g.them)}在想……`;
        const CELL = 32, GAP = 8, PAD = 10, STEP = CELL + GAP, W = PAD * 2 + n * CELL + (n - 1) * GAP;
        const parts = [
          `<rect x="${PAD}" y="2" width="${W - PAD * 2}" height="5" rx="2.5" class="cqr-g1"/>`,
          `<rect x="${PAD}" y="${W - 7}" width="${W - PAD * 2}" height="5" rx="2.5" class="cqr-g2"/>`,
        ];
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
          const x = PAD + c * STEP, y = PAD + r * STEP;
          const isLeg = mine && quoridorTool === 'move' && legalSet.has(`${r},${c}`);
          const act = cellName(r * n + c, n);
          parts.push(`<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="5" class="cqr-cell${r === 0 ? ' is-g1' : r === n - 1 ? ' is-g2' : ''}${isLeg ? ' is-leg' : ''}"${isLeg ? ` data-action="qr-act" ${mid} data-act="${act}"` : ''}/>`);
          if (isLeg) parts.push(`<circle cx="${x + CELL / 2}" cy="${y + CELL / 2}" r="5.5" class="cqr-dot"/>`);
        }
        for (const w of st.walls) {
          const [o, rc] = w.split(':'), [wr, wc] = rc.split(',').map(Number);
          if (o === 'H') parts.push(`<rect x="${PAD + wc * STEP}" y="${PAD + wr * STEP + CELL + 1}" width="${CELL * 2 + GAP}" height="${GAP - 2}" rx="3" class="cqr-wall"/>`);
          else parts.push(`<rect x="${PAD + wc * STEP + CELL + 1}" y="${PAD + wr * STEP}" width="${GAP - 2}" height="${CELL * 2 + GAP}" rx="3" class="cqr-wall"/>`);
        }
        if (mine && (quoridorTool === 'H' || quoridorTool === 'V') && myWalls > 0) {
          for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
            if (!quoridorCanWall(st, quoridorTool, r, c, mySide)) continue;
            const cx = PAD + c * STEP + CELL + GAP / 2, cy = PAD + r * STEP + CELL + GAP / 2;
            const act = `${quoridorTool}:${'ABCDEFG'[r]}${c + 1}`;
            parts.push(`<circle cx="${cx}" cy="${cy}" r="11" class="cqr-jhit" data-action="qr-act" ${mid} data-act="${act}"/>`);
            parts.push(`<circle cx="${cx}" cy="${cy}" r="3.6" class="cqr-jdot"/>`);
          }
        }
        const p1x = PAD + st.p1.c * STEP + CELL / 2, p1y = PAD + st.p1.r * STEP + CELL / 2;
        const p2x = PAD + st.p2.c * STEP + CELL / 2, p2y = PAD + st.p2.r * STEP + CELL / 2;
        parts.push(`<circle cx="${p2x}" cy="${p2y}" r="11" class="cqr-p2"/>`);
        parts.push(`<circle cx="${p1x}" cy="${p1y}" r="11" class="cqr-p1"/>`);
        const toolBar = mine
          ? `<div class="cqr-tools"><button type="button" data-action="qr-tool" data-tool="move" aria-pressed="${quoridorTool === 'move'}">走子</button><button type="button" data-action="qr-tool" data-tool="H" aria-pressed="${quoridorTool === 'H'}"${myWalls <= 0 ? ' disabled' : ''}>横墙(${myWalls})</button><button type="button" data-action="qr-tool" data-tool="V" aria-pressed="${quoridorTool === 'V'}"${myWalls <= 0 ? ' disabled' : ''}>竖墙</button></div>`
          : '';
        return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="quoridor">${dock ? '' : `<span class="game-kind">${icon('arcquoridor')}步步为营<em class="board-meta">墙 ${st.p1.walls}:${st.p2.walls}</em></span>`}`
          + `<div class="board-grid cqr-wrap"><svg class="cqr-svg" viewBox="0 0 ${W} ${W}" role="group" aria-label="步步为营 7×7 棋盘">${parts.join('')}</svg></div>${toolBar}`
          + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
      }
      if (g.type === 'mastermind') {
        const meGuessing = g.first === 'me';
        const showSecret = !g.open || !meGuessing;
        const draft = mmDrafts.get(m.id) || [-1, -1, -1, -1];
        const peg = (cid, {secretHidden = false, pos = -1} = {}) => {
          const col = cid >= 0 ? CHAT_MM_COLORS[cid] : null;
          const st = col ? ` style="--cmm-c:${col.hex};--cmm-g:${col.glow}"` : '';
          const inner = secretHidden ? '?' : col ? col.sym : '';
          if (pos >= 0) return `<button type="button" class="cmm-peg${col ? ' is-lit' : ''}" data-action="cmm-slot" ${mid} data-pos="${pos}"${st}>${inner}</button>`;
          return `<span class="cmm-peg${col ? ' is-lit' : ''}${secretHidden ? ' is-sec' : ''}"${st}>${inner}</span>`;
        };
        const clues = (ex, mi) => `<span class="cmm-clues">${Array.from({length: 4}, (_, k) => `<i class="${k < ex ? 'is-ex' : k < ex + mi ? 'is-mi' : ''}"></i>`).join('')}</span>`;
        const secRow = `<div class="cmm-sec"><span>${showSecret ? (meGuessing ? '密码揭晓' : '你的密码') : `${esc(name(g.them))}藏着`}</span><div class="cmm-pegs">${Array.from({length: 4}, (_, k) => peg(showSecret ? g.secret[k] : -1, {secretHidden: !showSecret})).join('')}</div></div>`;
        const rows = [];
        for (let r = 0; r < 7; r++) {
          const past = g.moves[r];
          const isCur = mine && meGuessing && r === g.moves.length;
          const pHtml = Array.from({length: 4}, (_, c) => past ? peg(past.code[c]) : isCur ? peg(draft[c], {pos: c}) : peg(-1)).join('');
          rows.push(`<div class="cmm-row${isCur ? ' is-cur' : ''}"><div class="cmm-pegs">${pHtml}</div>${past ? clues(past.exact, past.misplaced) : clues(0, 0)}</div>`);
        }
        const palette = mine && meGuessing
          ? `<div class="cmm-pal">${CHAT_MM_COLORS.map(c => `<button type="button" class="cmm-sw${draft.includes(c.id) ? ' is-used' : ''}" data-action="cmm-pick" ${mid} data-col="${c.id}" style="--cmm-c:${c.hex};--cmm-g:${c.glow}">${c.name}</button>`).join('')}<button type="button" class="cmm-sw cmm-clr" data-action="cmm-clear" ${mid}>清</button><button type="button" class="cmm-go" data-action="cmm-submit" ${mid}${draft.every(v => v >= 0) ? '' : ' disabled'}>确认</button></div>`
          : '';
        const state = g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了`
          : g.winner ? (g.winner === 'me' ? (meGuessing ? `你 ${g.moves.length} 步破译了！` : `你守住了密码！`) : (meGuessing ? `${name(g.them)}守住了密码` : `${name(g.them)} ${g.moves.length} 步破译了！`))
          : meGuessing ? (dock ? `第 ${g.moves.length + 1}/7 次 · 绿=全对 白=位错` : `第 ${g.moves.length + 1}/7 次`) : `等 ${name(g.them)} 破译 (${g.moves.length}/7)`;
        const askBtn = g.open && !meGuessing && !typing() ? btn('cmm-ask', '让TA猜', 'text-button', mid) : '';
        return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="mastermind">${dock ? '' : `<span class="game-kind">${icon('arcmastermind')}超级密码机<em class="board-meta">${g.moves.length}/7</em></span>`}`
          + `<div class="cmm-body">${secRow}<div class="cmm-rows">${rows.join('')}</div>${palette}</div>`
          + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${askBtn}${!dock && g.open ? btn('board-dock-open', '置顶玩', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
      }
      const size = BOARDS[g.type].size, cells = cellsOf(g), last = g.moves.at(-1)?.at, line = new Set(g.line || []), mark = who => who === g.first ? 'x' : 'o';
      const legalSet = g.type === 'reversi' ? new Set(g.legal || []) : null;
      const fadingSet = g.type === 'infinitettt' && g.fading ? new Set([g.fading.me, g.fading[g.them]].filter(x => x >= 0)) : null;
      const state = g.winner === 'draw' ? '平局' : g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? '轮到你了' : `${name(g.them)}在想……`;
      const meta = g.type === 'reversi' && g.counts ? `你 ${g.counts.me} : ${g.counts.them} ${name(g.them)}` : g.type === 'infinitettt' ? '每人限3子' : '';
      return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="${esc(g.type)}">${dock ? '' : `<span class="game-kind">${icon(boardIconName(g.type))}${BOARDS[g.type].name}${meta ? `<em class="board-meta">${esc(meta)}</em>` : ''}</span>`}`
        + `<div class="board-grid" style="--n:${size}" role="group" aria-label="${BOARDS[g.type].name}的棋盘">${cells.map((who, i) => {
          const canTap = mine && (legalSet ? legalSet.has(i) : !who);
          const fading = fadingSet?.has(i);
          return `<button type="button" class="board-cell" data-action="board-cell" ${mid} data-at="${i}"${who ? ` data-mark="${mark(who)}"` : ''}${legalSet && canTap ? ' data-legal' : ''}${fading ? ' data-fading' : ''}${i === last ? ' data-last' : ''}${line.has(i) ? ' data-win' : ''} aria-label="${cellName(i, size)}${who ? ' ' + esc(who === 'me' ? '你的' : name(who) + '的') : ''}${fading ? ' 将消' : ''}"${canTap ? '' : ' disabled'}>${fading ? '<em class="ittt-tag">将消</em>' : ''}</button>`;
        }).join('')}</div>`
        + `<span class="cg-foot"><span>${esc(state)}${dock && meta ? ` · ${esc(meta)}` : ''}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
    }
    if (g.type === 'vote') {
      const total = g.votes.length, mine = g.votes.find(x => x.from === 'me')?.option;
      return `<div class="cg-card game-vote"><span class="game-kind">${icon('vote')}投票</span><strong class="cg-title">${esc(g.question)}</strong><div class="vote-opts">${g.options.map((o, i) => {
        const who = g.votes.filter(x => x.option === i), pct = total ? Math.round(who.length / total * 100) : 0;
        return `<button type="button" class="vote-opt" data-action="game-vote" ${mid} data-i="${i}" aria-pressed="${mine === i}"${g.open ? '' : ' disabled'} title="${esc(who.map(x => name(x.from) + (x.why ? '：' + x.why : '')).join('\n'))}"><i style="width:${pct}%"></i><span>${esc(o)}</span><small>${who.length} 票</small>${who.length ? `<em>${esc(who.map(x => name(x.from)).join('、'))}</em>` : ''}</button>`;
      }).join('')}</div><span class="cg-foot">${total} 人投了${g.open ? '' : ' · 投票结束了'}${g.open ? btn('game-end', '结束投票', 'text-button', mid) : ''}</span></div>`;
    }
    if (g.type === 'truth') {
      // Just started (by its time, so the very first drawing of it already turns): the wheel turns once.
      const turning = m.from === 'me' && Date.now() - (m.at || 0) < 1500, pool = g.pool.slice(0, 10);
      return `<div class="cg-card game-truth${turning ? ' spinning' : ''}"><span class="game-kind">${icon('dice')}真心话大冒险</span><span class="truth-wheel" aria-hidden="true" style="--n:${pool.length}">${pool.map((n, i) => `<i style="--i:${i}"${n === g.target ? ' class="hit"' : ''}>${esc(name(n).slice(0, 1))}</i>`).join('')}</span>`
        + `<strong class="cg-title">转到了 ${esc(g.target === 'me' ? '你' : name(g.target))}${g.choice ? `：${g.choice}` : ''}</strong>`
        + (g.target === 'me' && !g.choice ? `<span class="game-acts">${btn('game-choice', '真心话', 'chip-button', `${mid} data-choice="真心话"`)}${btn('game-choice', '大冒险', 'chip-button', `${mid} data-choice="大冒险"`)}</span>` : '')
        + `<span class="cg-foot">${btn('game-again', '再转一次', 'text-button', mid)}</span></div>`;
    }
    const shownEntries = g.entries.slice(-10), cut = g.entries.length - shownEntries.length;
    return `<div class="cg-card game-chain"><span class="game-kind">${icon('chain')}${CHAIN_MODES[g.mode]}</span>${cut ? `<small class="chain-more">前面还有 ${cut} 句</small>` : ''}<ol class="chain-list">${shownEntries.map(e => `<li><b>${esc(name(e.from))}</b><span>${esc(e.text)}</span></li>`).join('')}</ol>`
      + (g.loser ? `<span class="cg-foot">${esc(g.loser === 'me' ? '你' : name(g.loser))}认输了</span>` : '')
      + (g.open ? `<span class="game-acts">${btn('game-chain', '接一句', 'chip-button', mid)}${btn('game-end', '结束', 'text-button', mid)}</span>` : g.loser ? '' : '<span class="cg-foot">接龙结束了</span>') + '</div>';
  }
  /** 群游戏 from the + panel: which one. A card goes into the group and the group is asked to play (when it can answer). */
  function gameSheet() {
    const d = sheet('群游戏', `<div class="pick-list game-pick">
      <button type="button" class="list-row" data-action="g-vote">${icon('vote')}<span><strong>投票</strong><small>一个问题，几个选项</small></span></button>
      <button type="button" class="list-row" data-action="g-truth">${icon('dice')}<span><strong>真心话大冒险</strong><small>转盘抽一个人，也可能是你</small></span></button>
      <button type="button" class="list-row" data-action="g-chain">${icon('chain')}<span><strong>接龙</strong><small>成语接龙或故事接龙</small></span></button></div>`, {
      'g-vote': () => { d.close(); voteSheet(); },
      'g-truth': async () => { d.close(); await spin(); },
      'g-chain': () => { d.close(); chainSheet(); }
    });
  }
  async function startGame(game) {
    await post([{from: 'me', kind: 'game', game}]);
    requestReply();
  }
  function voteSheet() {
    let count = 2;
    const optionsHTML = () => Array.from({length: count}, (_, i) => input('vote-opt-' + i, '', 'text', `maxlength="${GAME_LIMITS.option}" placeholder="选项 ${i + 1}" data-vote-opt`)).join('');
    const d = sheet('发起投票', `${field('问题', input('vote-q', '', 'text', `maxlength="${GAME_LIMITS.question}" placeholder="比如：周末去哪玩？"`))}
      <div class="field"><span>选项</span><div class="vote-inputs" data-vote-inputs>${optionsHTML()}</div></div>
      <div class="actions">${btn('vote-more', icon('add') + '再加一个选项', 'text-button')}${btn('vote-go', '发起', 'primary')}</div>`, {
      'vote-more': () => {
        if (count >= GAME_LIMITS.options) { ctx.notify(`最多 ${GAME_LIMITS.options} 个选项`); return; }
        const box = d.body.querySelector('[data-vote-inputs]'), kept = [...box.querySelectorAll('input')].map(x => x.value);
        count++; box.innerHTML = optionsHTML();
        [...box.querySelectorAll('input')].forEach((x, i) => { x.value = kept[i] || ''; });
        box.querySelectorAll('input')[count - 1]?.focus();
      },
      'vote-go': async () => {
        const question = value(d, 'vote-q'), options = [...d.body.querySelectorAll('[data-vote-opt]')].map(x => x.value.trim()).filter(Boolean);
        if (!question) { ctx.notify('先写下要投什么'); return; }
        if (new Set(options).size < 2) { ctx.notify('至少两个不一样的选项'); return; }
        d.close();
        await startGame({type: 'vote', question, options: [...new Set(options)], votes: [], open: true});
      }
    });
  }
  /** 真心话大冒险: the wheel lands on someone of the group, the user too. */
  async function spin() {
    if (thread?.type !== 'group') return;
    const pool = [...thread.members, 'me'], target = pool[Math.floor(Math.random() * pool.length)];
    await post([{from: 'me', kind: 'game', game: {type: 'truth', pool, target, choice: ''}}]);
    requestReply();
  }
  function chainSheet() {
    let mode = 'idiom';
    const d = sheet('接龙', `<div class="segmented" role="group" aria-label="怎么接">${Object.entries(CHAIN_MODES).map(([k, t]) => `<button type="button" data-chain-mode="${k}" aria-pressed="${k === mode}">${t}</button>`).join('')}</div>
      ${field('第一句', input('chain-first', '', 'text', `maxlength="${GAME_LIMITS.entry}" placeholder="比如：一马当先"`))}
      <div class="actions">${btn('chain-go', '开始', 'primary')}</div>`, {
      'chain-go': async () => {
        const first = value(d, 'chain-first');
        if (!first) { ctx.notify(mode === 'idiom' ? '先写一个成语' : '先写故事的第一句'); return; }
        d.close();
        await startGame({type: 'chain', mode, entries: [{from: 'me', text: first}], open: true});
      }
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-chain-mode]');
      if (!b) return;
      mode = b.dataset.chainMode;
      for (const x of d.body.querySelectorAll('[data-chain-mode]')) x.setAttribute('aria-pressed', String(x === b));
      d.body.querySelector('[data-field=chain-first]').placeholder = mode === 'idiom' ? '比如：一马当先' : '比如：那天放学，雨下得特别大';
    });
  }
  /** 接一句: the user's line on the 接龙, then the group goes on. */
  function chainLine(m) {
    const g = m.game, last = g.entries.at(-1);
    const d = sheet('接一句', `<p class="help-copy">接到：${esc(last.from === 'me' ? myName() : shown(last.from))}：${esc(last.text)}</p>${field(CHAIN_MODES[g.mode], input('chain-next', '', 'text', `maxlength="${GAME_LIMITS.entry}"`))}<div class="actions">${btn('chain-next-go', '接上', 'primary')}</div>`, {
      'chain-next-go': async () => {
        const text = value(d, 'chain-next');
        if (!text) return;
        d.close();
        await api.updateChatMessage(threadId, m.id, {game: {entries: [...g.entries, {from: 'me', text}]}});
        requestReply();
      }
    });
  }

  /** 小游戏对战 (0.9.35+): 9 two-player games in private chat with the contact, and who goes first. */
  function playSheet() {
    if (thread?.type !== 'dm') return;
    const them = thread.members[0];
    let first = 'me';
    const d = sheet('小游戏', `<div class="segmented" role="group" aria-label="谁先下">${[['me', '我先'], ['them', `${shown(them)}先`]].map(([k, t]) => `<button type="button" data-play-first="${k}" aria-pressed="${k === first}">${esc(t)}</button>`).join('')}</div>
      <div class="pick-list game-pick">
      <button type="button" class="list-row" data-action="p-mastermind">${icon('arcmastermind')}<span><strong>超级密码机</strong><small>6色4位 LED 破译 · 猜 TA 密码或让 TA 猜你设的</small></span></button>
      <button type="button" class="list-row" data-action="p-quoridor">${icon('arcquoridor')}<span><strong>步步为营</strong><small>7×7 筑墙迷宫竞速，每人 5 面木墙</small></span></button>
      <button type="button" class="list-row" data-action="p-hex">${icon('archex')}<span><strong>蜂巢连棋</strong><small>7×7 六边形连通博弈，绝无平局</small></span></button>
      <button type="button" class="list-row" data-action="p-connect4">${icon('board')}<span><strong>四子棋</strong><small>6×7 重力落子，四子连线即胜</small></span></button>
      <button type="button" class="list-row" data-action="p-infinitettt">${icon('grid')}<span><strong>无限三子棋</strong><small>每人限留 3 颗子，永不平局</small></span></button>
      <button type="button" class="list-row" data-action="p-chess">${icon('crown')}<span><strong>国际象棋</strong><small>标准 8×8 棋盘，完整规则对弈</small></span></button>
      <button type="button" class="list-row" data-action="p-reversi">${icon('board')}<span><strong>黑白棋</strong><small>夹住对方棋子翻转，终局子多者胜</small></span></button>
      <button type="button" class="list-row" data-action="p-gomoku">${icon('board')}<span><strong>五子棋</strong><small>九路棋盘，五个连成一线就赢</small></span></button>
      <button type="button" class="list-row" data-action="p-ttt">${icon('grid')}<span><strong>井字棋</strong><small>三个连成一线就赢</small></span></button></div>`, {
      'p-mastermind': async () => {
        d.close();
        if (first === 'me') await startBoard('mastermind', 'me', {secret: randomMMCode()});
        else mastermindSecretSheet(them);
      },
      'p-quoridor': async () => { d.close(); await startBoard('quoridor', first === 'me' ? 'me' : them); },
      'p-hex': async () => { d.close(); await startBoard('hex', first === 'me' ? 'me' : them); },
      'p-connect4': async () => { d.close(); await startBoard('connect4', first === 'me' ? 'me' : them); },
      'p-infinitettt': async () => { d.close(); await startBoard('infinitettt', first === 'me' ? 'me' : them); },
      'p-chess': async () => { d.close(); await startBoard('chess', first === 'me' ? 'me' : them); },
      'p-reversi': async () => { d.close(); await startBoard('reversi', first === 'me' ? 'me' : them); },
      'p-gomoku': async () => { d.close(); await startBoard('gomoku', first === 'me' ? 'me' : them); },
      'p-ttt': async () => { d.close(); await startBoard('ttt', first === 'me' ? 'me' : them); }
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-play-first]');
      if (!b) return;
      first = b.dataset.playFirst;
      for (const x of d.body.querySelectorAll('[data-play-first]')) x.setAttribute('aria-pressed', String(x === b));
    });
  }
  function mastermindSecretSheet(them) {
    let pick = [-1, -1, -1, -1];
    const renderBody = () => `<p class="help-copy">挑 4 种不重复颜色作为秘密密码，让 ${esc(shown(them))} 在 7 次内破译！</p>
      <div class="cmm-setup-slots">${pick.map((cid, i) => {
        const col = cid >= 0 ? CHAT_MM_COLORS[cid] : null;
        return `<button type="button" class="cmm-peg${col ? ' is-lit' : ''}" data-ms-slot="${i}"${col ? ` style="--cmm-c:${col.hex};--cmm-g:${col.glow}"` : ''}>${col ? col.sym : i + 1}</button>`;
      }).join('')}</div>
      <div class="cmm-pal">${CHAT_MM_COLORS.map(c => `<button type="button" class="cmm-sw${pick.includes(c.id) ? ' is-used' : ''}" data-ms-col="${c.id}" style="--cmm-c:${c.hex};--cmm-g:${c.glow}">${c.name}</button>`).join('')}<button type="button" class="cmm-sw cmm-clr" data-ms-rand="1">随机</button></div>
      <div class="actions">${btn('ms-go', '锁定并开始', 'primary', pick.every(v => v >= 0) ? '' : 'disabled')}</div>`;
    const d = sheet('设定密码', renderBody(), {
      'ms-go': async () => {
        if (!pick.every(v => v >= 0)) return;
        d.close();
        await startBoard('mastermind', them, {secret: pick.slice()});
      }
    });
    d.body.addEventListener('click', e => {
      const cBtn = e.target.closest('[data-ms-col]');
      if (cBtn) {
        const cid = Number(cBtn.dataset.msCol);
        const dup = pick.indexOf(cid);
        if (dup >= 0) pick[dup] = -1;
        else { const empty = pick.indexOf(-1); if (empty >= 0) pick[empty] = cid; }
        d.body.innerHTML = renderBody();
        return;
      }
      const sBtn = e.target.closest('[data-ms-slot]');
      if (sBtn) { pick[Number(sBtn.dataset.msSlot)] = -1; d.body.innerHTML = renderBody(); return; }
      if (e.target.closest('[data-ms-rand]')) { pick = randomMMCode(); d.body.innerHTML = renderBody(); }
    });
  }
  async function startBoard(type, first, extra = {}) {
    if (thread?.type !== 'dm') return;
    chessPick = null;
    quoridorTool = 'move';
    const tid = threadId;
    let createdId = null;
    await post([{from: 'me', kind: 'game', game: {type, them: thread.members[0], first, moves: [], ...extra}}], {
      save: async (id, items) => {
        const saved = await api.appendChat(id, items, {read: true});
        const added = saved?.messages?.findLast?.(m => m.kind === 'game' && m.game?.type === type);
        if (added?.id) {
          createdId = added.id;
          dockBoard = {thread: tid, mid: createdId, open: true};
        }
        return saved;
      },
    });
    if (createdId && threadId === tid) render();
    if (first !== 'me') requestReply();
  }
  // ---------- 慢递信件 / 穿搭 / 网页 / 装扮 / 表情包 / 红包 / 礼物 / 钱包 / 商城 / 合并转发 / 长图 (lazy-loaded) ----------
  const backgroundName = v => !v ? '' : v.startsWith('photo:') ? '相册照片' : BACKGROUNDS[v] || PREMIUM.background?.[v]?.[0] || v;
  function lookLine(name) {
    const chat = api.getState().chat, key = ownKey(name), set = bubbleSets().find(s => s.id === chat.bubbleOf?.[key]), bg = backgroundName(chat.bgOf?.[key]);
    return set || bg ? [set && `气泡：${set.name}`, bg && `背景：${bg}`].filter(Boolean).join(' · ') : '跟我的一样';
  }
  const ownStickers = name => api.getState().chat.roleStickers?.[ownKey(name)] || [];
  const stickerImg = s => s.photoId ? `<img data-sticker-photo="${esc(s.photoId)}"${photoURLs.get(s.photoId) ? ` src="${esc(photoURLs.get(s.photoId))}"` : ''} alt="" draggable="false">` : `<img src="${esc(s.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" draggable="false">`;
  const letterSheet = () => extraSheets().then(m => m.letterSheet());
  const letterView = (m, opts) => extraSheets().then(x => x.letterView(m, opts));
  const lettersSheet = name => extraSheets().then(x => x.lettersSheet(name));
  const outfitSheet = m => extraSheets().then(x => x.outfitSheet(m));
  const webSheet = m => extraSheets().then(x => x.webSheet(m));
  const personLookSheet = name => commerceSheets().then(x => x.personLookSheet(name));
  const manageStickers = () => stickerSheets().then(x => x.manageStickers());
  const roleStickersSheet = name => stickerSheets().then(x => x.roleStickersSheet(name));
  const openPacket = m => commerceSheets().then(x => x.openPacket(m));
  const openTransfer = m => commerceSheets().then(x => x.openTransfer(m));
  const sendGift = () => commerceSheets().then(x => x.sendGift());
  const openGift = m => commerceSheets().then(x => x.openGift(m));
  const openWallet = () => commerceSheets().then(x => x.openWallet());
  const openShop = start => commerceSheets().then(x => x.openShop(start));
  const pickedMessages = () => thread.messages.filter(m => selecting?.has(m.id) && !LINE_KINDS.includes(m.kind));
  const chatTitle = t => t.type === 'group' ? `群聊「${t.name}」` : `${myName()}和${shown(t.members[0])}`;
  const forwardPicked = () => extraSheets().then(x => x.forwardPicked());
  const forwardSheet = m => extraSheets().then(x => x.forwardSheet(m));
  const longImage = () => extraSheets().then(x => x.longImage());

  function insertText(text) {
    const el = v.root.querySelector('[data-field=draft]');
    if (!el) return;
    const start = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? el.value.length;
    el.value = el.value.slice(0, start) + text + el.value.slice(end);
    el.selectionStart = el.selectionEnd = start + text.length;
    keepDraft(threadId, el.value);
    syncSend();
  }
  function deleteChar() {
    const el = v.root.querySelector('[data-field=draft]');
    if (!el?.value) return;
    const erased = eraseBefore(el.value, el.selectionStart, el.selectionEnd, ctx.win.Intl?.Segmenter);
    el.value = erased.text;
    el.setSelectionRange(erased.caret, erased.caret);
    keepDraft(threadId, el.value);
    syncSend();
  }

  // ---------- Menus ----------
  function messageMenu(m) {
    const contact = m.from !== 'me', last = contact && thread.messages.at(-1)?.id === m.id;
    const copyable = ['text', 'voice', 'location', 'photo', 'web'].includes(m.kind) && (m.kind === 'web' ? m.page?.url : quoteText(m));
    const canRecall = !contact && !['redpacket', 'transfer', 'gift'].includes(m.kind);
    const id = threadId, voice = m.kind === 'voice', hasAudio = voice && !m.voiceDuration, open = voice && (voiceText().auto || transcribed.has(m.id));
    const mine = m.reactions?.find(r => r.from === 'me')?.emoji || '';
    // 0.9.47: like QQ — 回应 in a row (the six from 聊天设置 → 常用回应, then 「＋」 for any emoji), the actions as small
    // icons with a word under each, in a dark card pointing at the bubble.
    const audioFile = () => m.recording ? recordedFile(id, m) : api.audioFile({line:lineOf(m)});
    const quick = api.getState().chat.quickReactions || REACTIONS;
    const items = [
      copyable && ['copy', 'copy', '复制'], quotable(m) && !thread.watch && ['quote', 'reply', '引用'],
      voice && ['transcribe', 'book', open ? '收起文字' : '转文字'], hasAudio && ['download', 'download', '下载'],
      hasAudio && !m.recording && ctx.routeFor(m.from)?.voice && ['retake', 'refresh', '重新配音'], hasAudio && canShareFiles(ctx.win) && ['share', 'share', '分享'],
      EDITABLE_KINDS.includes(m.kind) && ['edit', 'edit', '编辑'], ['pick-delete', 'check', '多选'], canRecall && ['recall', 'undo', '撤回'],
      last && live && !thread.watch && ['reroll', 'refresh', '重新回复'], ['delete', 'trash', '删除', 'danger']].filter(Boolean);
    const d = sheet('消息', `${thread.watch ? '' : `<div class="react-row" role="group" aria-label="回应">${quick.map(e => `<button type="button" data-action="react" data-emoji="${esc(e)}" aria-pressed="${mine === e}" aria-label="回应 ${esc(e)}">${esc(e)}</button>`).join('')}<button type="button" class="react-more" data-action="react-more" aria-label="更多表情">${icon('add')}</button></div>`}
      <div class="mp-grid" role="group" aria-label="操作">${items.map(([key, glyph, label, tone]) => `<button type="button" class="mp-item${tone ? ' ' + tone : ''}" data-action="${key}"><span class="mp-ico">${icon(glyph)}</span><span class="mp-label">${label}</span></button>`).join('')}</div>`, {
      react: async b => { d.close(); await api.updateChatMessage(threadId, m.id, {react: {from: 'me', emoji: b.dataset.emoji}}); },
      'react-more': async () => {
        d.close();
        const emoji = await pickEmoji(ctx, {title: '回应'});
        if (emoji) await api.updateChatMessage(threadId, m.id, {react: {from: 'me', emoji}});
      },
      transcribe: () => {
        d.close();
        if (open && voiceText().auto) { ctx.notify('语音自动转文字开着，可以在右上角「⋯ → 语音消息」里关掉'); return; }
        if (open) transcribed.delete(m.id); else transcribed.add(m.id);
        render();
      },
      download: async () => { d.close(); const {blob, name} = await audioFile(); ctx.notify('已下载 ' + await saveFile(ctx.doc, blob, name)); },
      // 重新配音: this message's audio made anew (and played), the rest of the reply as it was.
      retake: async () => { d.close(); await api.retakeVoice(lineOf(m)); },
      share: async () => { d.close(); const {blob, name} = await audioFile(); await shareFile(ctx.doc, blob, name); },
      quote: () => { d.close(); quote = {from: m.from, text: quoteText(m).slice(0, 200)}; panel = null; render(); },
      edit: () => { d.close(); editMessage(m); },
      copy: async () => { d.close(); ctx.notify(await copyText(ctx.win, m.kind === 'voice' ? m.text : m.kind === 'web' ? m.page?.url || quoteText(m) : quoteText(m)) ? '已复制' : '这个浏览器不让复制，可以长按文字手动复制'); },
      recall: async () => {
        const id = threadId;
        if (!await ctx.confirm('撤回这条消息？', '原消息会换成一条撤回提示。', {over: true}) || !d.live || threadId !== id) return;
        d.close();
        if (m.kind === 'text') recalled.set(m.id, m.text);
        await api.updateChatMessage(id, m.id, {recall: true});
      },
      delete: async () => {
        const id = threadId;
        if (!await ctx.confirm('删除这条消息？', '这条消息会从当前聊天记录中移除。', {over: true}) || !d.live || threadId !== id) return;
        d.close(); await api.deleteChatMessages(id, [m.id]);
      },
      // Picking like 带进剧情: this one first, then tap others or drag the bars (到最早 / 到最新 take in all on that side).
      'pick-delete': () => { d.close(); selecting = new Set(LINE_KINDS.includes(m.kind) ? [] : [m.id]); pickFor = 'delete'; panel = null; quote = null; render(); },
      reroll: async () => { d.close(); await reroll(); }
    });
    // Over the bubble when it is on the page (not when opened from another sheet: a letter, a forwarded record…).
    const row = [...v.root.querySelectorAll('.msg[data-mid]')].find(el => el.dataset.mid === m.id);
    popAt(d, row?.querySelector('.m-body > :not(.m-name):not(.m-reacts):not(.chat-web-trace)') || row?.querySelector('.m-body'), {win: ctx.win, reduced: ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches});
  }
  /** A message's words, the user's or a contact's: what the chat reads from here on. */
  function editMessage(m) {
    const voice = m.kind === 'voice', photo = m.kind === 'photo', web = m.kind === 'web';
    const d = sheet(web ? '编辑网页附言' : photo ? '编辑图片说明' : m.recording ? '编辑转写' : '编辑消息', `${field(web ? '附言' : m.recording ? '转写文字' : voice ? '说的话' : photo ? '图片说明' : '内容', textArea('edit-text', web ? m.page?.note || '' : m.text, `rows="${voice || web ? 3 : 6}" maxlength="${web ? 400 : 4000}"`))}
      ${voice && !m.recording && !m.voiceDuration ? field('译文', textArea('edit-translation', m.translation || '', 'rows="3" maxlength="4000"'), '改了说的话，下次播放会重新配音。') : ''}
      <div class="actions">${btn('edit-save', '保存', 'primary')}</div>`, {
      'edit-save': async () => {
        const text = value(d, 'edit-text');
        if (!text && !photo && !web && !m.recording) { ctx.notify('消息不能是空的'); return; }
        await api.updateChatMessage(threadId, m.id, {text, ...(voice && !m.voiceDuration ? {translation: value(d, 'edit-translation')} : {})});
        d.close();
        ctx.notify('改好了');
      }
    });
  }
  // 重新回复这一轮: the host asks again and puts the new round in the old one's place only when it came (the old one stays
  // among the versions). A host without it: the contacts' latest messages go first, as before.
  async function reroll() {
    if (api.chatReroll) return requestReply(threadId, true);
    const list = thread.messages, cut = list.findLastIndex(m => m.from === 'me' && m.kind !== 'system');
    const drop = list.slice(cut + 1).filter(m => m.from !== 'me').map(m => m.id);
    if (drop.length) {
      const id = threadId;
      if (!await ctx.confirm('重新回复这一轮？', '当前这一轮的旧回复会先从聊天记录中删除。') || threadId !== id || v.disposed) return;
      await api.deleteChatMessages(id, drop);
      if (threadId !== id || v.disposed) return;
    }
    requestReply();
  }
  /** 发起私聊: one row per contact; 发起群聊 / 拉一个旁观群 (group): pick members (or enable 氛围大群 for 0–1 named contacts). */
  function newChat(group = false, watch = false) {
    const contacts = api.chatContacts();
    const defaultCrowd = group && contacts.length < 2;
    const d = ctx.dialog(watch ? '拉一个旁观群' : group ? '发起群聊' : '发起私聊', !group && !contacts.length
      ? `<p class="help-copy">还没有联系人。在角色 App 里新增角色，或者手动添加一个联系人。</p><div class="actions">${btn('manage-contacts', icon('add') + '添加联系人', 'primary')}</div>`
      : group
      ? `${contacts.length ? `<div class="pick-list">${contacts.map(c => `<label class="setting-row"><span>${avatar(c.name, c.engine, 28)}${esc(shown(c.name))}</span><input class="switch" type="checkbox" data-member="${esc(c.name)}" aria-label="拉 ${esc(c.name)} 进群"></label>`).join('')}</div>` : '<p class="hint">当前还没有联系人；打开下方「氛围大群」可直接创建班级、部门或路人背景群。</p>'}
        <div class="group pad">${toggle('group-crowd', '氛围大群', defaultCrowd, '允许未建卡的老师、班长、同学、同事等路人直接发言，可少于 2 位联系人甚至只填群名；不污染角色库。')}</div>
        ${field('群名', input('group-name', '', 'text', 'maxlength="40" placeholder="普通群可不填，氛围群请填群名"'))}
        ${field('群背景设定', textArea('group-scene', '', 'rows="2" maxlength="300" placeholder="可选，如：大一三班，有辅导员、班长和普通同学"'))}
        <div class="actions">${btn('create-group', icon('group') + '建群', 'primary')}</div>`
      : `<div class="pick-list">${contacts.map(c => `<button class="list-row" data-new-dm="${esc(c.name)}">${avatar(c.name, c.engine, 36)}<span><strong>${esc(shown(c.name))}</strong><small>${c.source === 'role' ? (c.voice ? '角色 · 能发语音' : '角色 · 只发文字') : '手动联系人'}</small></span>${icon('next')}</button>`).join('')}</div>`);
    d.body.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      ctx.win.Promise.resolve().then(async () => {
        if (b.dataset.newDm) {
          const existing = currentDm(await api.listThreads(), b.dataset.newDm);
          const t = existing || await api.createThread({type: 'dm', members: [b.dataset.newDm]});
          d.close(); open(t.id);
        }
        if (b.dataset.action === 'create-group') {
          const members = [...d.body.querySelectorAll('[data-member]:checked')].map(x => x.dataset.member);
          const crowd = !!d.body.querySelector('[data-field=group-crowd]')?.checked;
          const scene = String(d.body.querySelector('[data-field=group-scene]')?.value || '').trim();
          const t = await api.createThread({type: 'group', members, name: d.body.querySelector('[data-field=group-name]').value, ...(watch ? {watch: true} : {}), ...(crowd ? {crowd: true} : {}), ...(scene ? {scene} : {})});
          d.close(); open(t.id);
          if (watch) requestReply(t.id);
        }
        if (b.dataset.action === 'manage-contacts') { d.close(); mode = 'list'; tab = 'contacts'; contactDraft = null; render(); }
      }).catch(error => ctx.notify(error.message));
    });
  }

  /** AI 按想法建群: natural-language group request matched against existing contacts, char card, user persona, and world info. */
  async function openAiGroupDialog() {
    if (!api.groupSuggestRun) {
      ctx.notify('请在酒馆里打开小手机后使用 AI 建群', {error: true});
      return;
    }
    let controller = null, sourceInfo = null, groupList = [], newRoleList = [], stats = null, running = false;
    let savedWish = '', sourceChecks = {char: true, user: true, books: null};
    const d = ctx.dialog('AI 按想法建群', '<p class="hint">正在读取当前人设、世界书和联系人…</p>');
    d.onClose(() => { controller?.abort(); controller = null; });

    function sourceSummary() {
      if (!sourceInfo) return '使用当前联系人';
      const parts = [];
      if (sourceInfo.hasCharCard && sourceChecks.char) parts.push(sourceInfo.cardName || '角色卡');
      if (sourceInfo.hasUserPersona && sourceChecks.user) parts.push('用户人设');
      const bookCount = (sourceChecks.books || []).length;
      if (bookCount) parts.push(`${bookCount} 本世界书`);
      return parts.length ? `参考来源：${parts.join('、')}` : '仅参考当前联系人';
    }

    function renderAsk(errorMsg = '') {
      if (!d.live) return;
      d.body.scrollTop = 0;
      const src = sourceInfo;
      const row = (fieldName, title, sub, checked, disabled = false, value = '') =>
        `<label class="ai-group-src-row${disabled ? ' is-disabled' : ''}"><input type="checkbox" data-ai-src="${esc(fieldName)}"${value ? ` value="${esc(value)}"` : ''}${checked && !disabled ? ' checked' : ''}${disabled ? ' disabled' : ''}><span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span></label>`;
      const srcBody = src ? `<div class="group ai-group-src-group">
        ${row('char', `当前角色卡${src.cardName ? `（${src.cardName}）` : ''}`, src.hasCharCard ? `约 ${src.cardChars} 字` : '暂无角色卡内容', sourceChecks.char, !src.hasCharCard)}
        ${row('user', `用户人设${src.userName ? `（${src.userName}）` : ''}`, src.hasUserPersona ? `约 ${src.userChars} 字` : '暂无用户人设内容', sourceChecks.user, !src.hasUserPersona)}
        ${(src.books || []).map(b => row('book', b.name, `${(b.from || []).join(' / ') || '世界书'} · ${b.entryCount} 条`, (sourceChecks.books || []).includes(b.name), false, b.name)).join('')}
      </div>` : '';
      const examples = [
        ['自动推荐一批群', ''],
        ['主角的旁观小群', '帮我建一个主角和身边亲友/损友的旁观群（我不在群里）'],
        ['班级/部门氛围群', '结合设定建一个日常班级群或公司部门氛围大群，平时由老师/同事和同学发通知、闲聊'],
      ];
      d.body.innerHTML = `<div class="ai-group-wrap">
        ${field('你想建什么群？', textArea('ai-group-wish', savedWish, 'rows="3" maxlength="500" placeholder="例如：我希望建一个我、主角和发小在一起的群；也可以留空，让 AI 直接按人设和世界书推荐几个群"'))}
        <div class="ai-group-presets">${examples.map(([label, text], i) => `<button type="button" class="chip-button" data-ai-example="${i}" data-example-text="${esc(text)}">${esc(label)}</button>`).join('')}</div>
        ${src ? `<details class="ai-group-sources"><summary><span data-ai-src-summary>${esc(sourceSummary())}</span></summary>${srcBody}</details>` : ''}
        ${errorMsg ? `<p class="error-copy" role="alert">${esc(errorMsg)}</p>` : ''}
        <p class="hint">会调用 1 次当前文字模型，匹配已有联系人并生成预览；资料里有未建卡的具名人物时也会列出供你勾选，确认后再建群。</p>
        <div class="actions">${btn('run-ai-group', icon('wand') + '生成群聊方案', 'primary', running ? 'disabled' : '')}</div>
      </div>`;
    }

    function updateCommitButton() {
      const gCount = [...d.body.querySelectorAll('[data-ai-group]:checked')].length;
      const b = d.body.querySelector('[data-action=commit-ai-group]');
      if (!b) return;
      b.disabled = gCount === 0;
      b.innerHTML = `${icon('check')}${gCount ? `创建选中的群聊（${gCount}）` : '请先勾选群聊'}`;
    }

    function renderPreview() {
      if (!d.live) return;
      d.body.scrollTop = 0;
      const freshGroups = groupList.filter(g => !g.exists).length;
      if (!groupList.length) {
        d.body.innerHTML = `<div class="ai-group-wrap">
          <p class="hint">这次没有匹配出可创建的群聊方案，可以换种说法再试一次。</p>
          <div class="actions">${btn('back-ai-group', '修改想法', 'secondary')}</div>
        </div>`;
        return;
      }
      const groupRows = groupList.map((g, i) => `<label class="ai-group-item${g.exists ? ' is-existing' : ''}">
        <input type="checkbox" data-ai-group="${i}"${g.exists ? ' disabled' : ' checked'}>
        <span class="ai-group-main">
          <span class="ai-group-head">
            <strong>${esc(g.name)}</strong>
            <span class="auto-chip">${g.watch ? '旁观群' : '你在群里'}</span>
            ${g.crowd ? '<span class="auto-chip">氛围大群</span>' : ''}
            ${g.exists ? '<span class="chip">已有同名群</span>' : ''}
          </span>
          <small class="ai-group-sub">${g.members?.length ? `成员：${esc(g.members.join('、'))}` : '仅背景群友（老师/同学/路人自然发言）'}</small>
          ${g.scene ? `<span class="ai-group-desc">${esc(g.scene)}</span>` : ''}
          ${g.reason ? `<small class="ai-group-sub">${esc(g.reason)}</small>` : ''}
        </span>
      </label>`).join('');
      const roleRows = newRoleList.map((r, i) => `<label class="ai-group-item">
        <input type="checkbox" data-ai-role="${i}" checked>
        <span class="ai-group-main">
          <span class="ai-group-head">
            <strong>${esc(r.name)}</strong>
            ${r.relation ? `<span class="auto-chip">${esc(r.relation)}</span>` : ''}
            ${r.gender ? `<span class="auto-chip">${esc(r.gender)}</span>` : ''}
          </span>
          ${r.persona ? `<span class="ai-group-desc">${esc(r.persona)}</span>` : ''}
        </span>
      </label>`).join('');
      d.body.innerHTML = `<div class="ai-group-wrap">
        <div class="ai-group-bar">
          <span class="ai-group-summary">匹配到 ${groupList.length} 个群聊${freshGroups !== groupList.length ? ` · ${freshGroups} 个可新建` : ''}</span>
        </div>
        ${stats?.truncated ? '<p class="hint">资料较长，已按上限截取主要内容参与匹配。</p>' : ''}
        <div class="group ai-group-list">${groupRows}</div>
        ${newRoleList.length ? `<div class="ai-group-bar"><span class="ai-group-summary">顺带补充角色卡（${newRoleList.length} 位）</span></div>
        <div class="group ai-group-list ai-group-roles-list">${roleRows}</div>` : ''}
        <div class="actions">
          ${btn('back-ai-group', '修改想法', 'secondary')}
          ${btn('commit-ai-group', `${icon('check')}${freshGroups ? `创建选中的群聊（${freshGroups}）` : '请先勾选群聊'}`, 'primary', freshGroups === 0 ? 'disabled' : '')}
        </div>
      </div>`;
    }

    d.body.addEventListener('change', e => {
      if (e.target.matches('[data-ai-src]')) {
        sourceChecks = {
          char: !!d.body.querySelector('[data-ai-src=char]:checked'),
          user: !!d.body.querySelector('[data-ai-src=user]:checked'),
          books: [...d.body.querySelectorAll('[data-ai-src=book]:checked')].map(x => x.value),
        };
        const sumEl = d.body.querySelector('[data-ai-src-summary]');
        if (sumEl) sumEl.textContent = sourceSummary();
      }
      if (e.target.matches('[data-ai-group]')) updateCommitButton();
    });
    d.body.addEventListener('click', async e => {
      const ex = e.target.closest('[data-ai-example]');
      if (ex) {
        const box = d.body.querySelector('[data-field=ai-group-wish]');
        if (box) { box.value = ex.dataset.exampleText || ''; savedWish = box.value; box.focus(); }
        return;
      }
      const b = e.target.closest('[data-action]');
      if (!b || b.disabled) return;
      const action = b.dataset.action;
      if (action === 'back-ai-group') { renderAsk(); return; }
      if (action === 'run-ai-group') {
        savedWish = String(d.body.querySelector('[data-field=ai-group-wish]')?.value || '').trim();
        running = true;
        controller = new ctx.win.AbortController();
        b.disabled = true;
        b.textContent = '正在匹配人设与群聊…';
        try {
          const result = await api.groupSuggestRun({
            wish: savedWish,
            includeChar: sourceChecks.char,
            includeUser: sourceChecks.user,
            books: sourceChecks.books || [],
            signal: controller.signal,
          });
          if (!d.live || v.disposed) return;
          groupList = Array.isArray(result?.groups) ? result.groups : [];
          newRoleList = Array.isArray(result?.newRoles) ? result.newRoles : [];
          stats = result?.stats || null;
          running = false;
          controller = null;
          renderPreview();
        } catch (error) {
          running = false;
          controller = null;
          if (!d.live || error?.name === 'AbortError') return;
          renderAsk(error?.message || '生成群聊方案失败，请稍后重试');
        }
        return;
      }
      if (action === 'commit-ai-group') {
        const gIndices = [...d.body.querySelectorAll('[data-ai-group]:checked')].map(x => Number(x.dataset.aiGroup)).filter(Number.isInteger);
        if (!gIndices.length) return;
        const rIndices = new Set([...d.body.querySelectorAll('[data-ai-role]:checked')].map(x => Number(x.dataset.aiRole)).filter(Number.isInteger));
        for (const gi of gIndices) {
          const g = groupList[gi];
          if (!g || g.exists) continue;
          for (const memberName of g.members || []) {
            const idx = newRoleList.findIndex(r => r.name === memberName);
            if (idx >= 0) rIndices.add(idx);
          }
        }
        let rolesAdded = 0;
        for (const ri of rIndices) {
          const r = newRoleList[ri];
          if (!r) continue;
          try {
            if (typeof api.saveRoute === 'function') {
              api.saveRoute({name: r.name, aliases: r.aliases || [], persona: r.persona || ''});
            } else if (typeof api.saveContact === 'function') {
              api.saveContact({name: r.name, persona: r.persona || ''});
            }
            rolesAdded++;
          } catch { /* already exists */ }
        }
        const created = [];
        for (const gi of gIndices) {
          const g = groupList[gi];
          if (!g || g.exists) continue;
          try {
            const t = await api.createThread({
              type: 'group',
              name: g.name,
              members: Array.isArray(g.members) ? g.members : [],
              watch: g.watch === true,
              crowd: g.crowd === true,
              scene: g.scene || '',
            });
            created.push(t);
          } catch { /* skip invalid */ }
        }
        d.close();
        if (!created.length) {
          ctx.notify('没有新建群聊（所选群可能已存在）');
          return;
        }
        if (created.length === 1) {
          open(created[0].id);
          ctx.notify(rolesAdded ? `已建群「${created[0].name}」并补充 ${rolesAdded} 个角色` : `已建群「${created[0].name}」`);
        } else {
          render();
          ctx.notify(`已创建 ${created.length} 个群聊${rolesAdded ? `并补充 ${rolesAdded} 个角色` : ''}`, {tap: () => open(created[0].id)});
        }
      }
    });

    try {
      sourceInfo = api.roleExtractSources ? await api.roleExtractSources() : null;
      if (sourceInfo) {
        sourceChecks = {
          char: sourceInfo.hasCharCard,
          user: sourceInfo.hasUserPersona,
          books: (sourceInfo.books || []).filter(b => b.defaultChecked).map(b => b.name),
        };
      }
      renderAsk();
    } catch {
      sourceInfo = null;
      renderAsk();
    }
  }
  /**
   * 聊天窗口 with one contact or one group, like the tavern's chats: each its own messages and memory. A tap opens one
   * (and makes it the one in use: the list shows it, replies and calls go to it); 新开 starts an empty one; each can be
   * renamed or deleted. Deleting a contact's last one leaves the contact, without a chat; a group's last one, the group.
   */
  async function windowsSheet(base) {
    const group = base.type === 'group', name = base.members[0];
    const d = ctx.dialog(group ? `「${base.name}」的聊天窗口` : `和${shown(name)}的聊天窗口`, '<p class="hint">正在读取……</p>', {add: '新开一个窗口'});
    let swipe = null;
    const paint = async () => {
      const list = chatWindows(await api.listThreads(), base);
      if (!d.live) return;
      const when = at => at ? new Date(at).toLocaleString('zh-CN', {hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : '';
      // A tap opens one; swiped left 改名 / 删除.
      d.body.innerHTML = `<div class="pick-list" data-window-list>${list.map((t, i) => swipeRow(t.id, `<div class="list-row">${icon(i === 0 ? 'check' : 'chat')}<span><strong>${esc(t.label || (t.last ? preview(t.last) : '空的窗口'))}</strong><small>${i === 0 ? '正在用 · ' : ''}${t.count} 条${t.last ? ' · ' + when(t.last.at) : ''}</small></span></div>`,
        [{key: 'rename', label: '改名', icon: 'edit'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}], {label: t.label || ''})).join('')}</div>`;
      swipe?.dispose();
      swipe = mountSwipeList(d.body.querySelector('[data-window-list]'), {ctx,
        onTap: id => run(async () => { d.close(); await api.updateThread(id, {open: true}); open(id); }),
        onAction: (key, id) => run(() => key === 'rename' ? rename(id) : drop(id))});
    };
    const run = task => ctx.win.Promise.resolve().then(task).catch(error => ctx.notify(error.message, {error: true}));
    const rename = async id => {
      const t = (await api.listThreads()).find(x => x.id === id);
      const r = ctx.dialog('窗口的名字', `${field('名字', input('window-label', t?.label || '', 'text', 'maxlength="40" placeholder="比如：第二周目、平行世界"'))}<div class="actions">${btn('window-label-save', '保存', 'primary')}</div>`);
      r.body.addEventListener('click', async ev => { if (!ev.target.closest('[data-action=window-label-save]')) return; await api.updateThread(id, {label: r.body.querySelector('[data-field=window-label]').value}); r.close(); render(); windowsSheet(base); });
    };
    const drop = async id => {
      const last = chatWindows(await api.listThreads(), base).length <= 1;
      if (!await ctx.confirm(last && group ? '删除这个群聊？' : '删除这个聊天窗口？', last && group ? '这是群里最后一个窗口，删掉后这个群就没有了。' : '这个窗口里的聊天记录和记忆会删掉，别的窗口不受影响。')) return windowsSheet(base);
      // Whether it was open is read first: a redraw after the delete leaves a missing chat for the list.
      const wasOpen = id === threadId;
      await api.deleteThread(id);
      const next = currentWindow(await api.listThreads(), base);
      if (!next && group) forgetGroupAvatar(base);
      if (wasOpen) { if (next) open(next.id); else { mode = 'list'; threadId = null; render(); } }
      else render();
      if (next) windowsSheet(base);
    };
    d.onClose(() => swipe?.dispose());
    // 「＋」 works at once, also before the list is read.
    d.overlay.addEventListener('click', e => {
      if (!e.target.closest('[data-sheet-add]')) return;
      run(async () => {
        d.close();
        const now = chatWindows(await api.listThreads(), base)[0] || base;
        const t = await api.createThread(group ? {type: 'group', members: now.members, name: now.name, windowOf: groupKey(base), ...(now.watch ? {watch: true} : {}), ...(now.crowd ? {crowd: true} : {}), ...(now.scene ? {scene: now.scene} : {})} : {type: 'dm', members: [name]});
        open(t.id); ctx.notify('新开了一个聊天窗口');
      });
    });
    await paint();
  }
  /** Options for voice messages in every chat: what 转文字 shows, and whether it happens by itself. */
  /** options: {over} — on top of the sheet open now (聊天设置), which comes back when this one shuts. */
  function voiceTextSheet(options = {}) {
    const draw = () => {
      const o = voiceText();
      return `<p class="help-copy">语音消息平时只显示语音条，长按（电脑上右键）选「转文字」才显示文字。</p>
        <div class="field"><span>转文字显示</span><div class="segmented" style="margin:0">${[['translation', '中文译文'], ['original', '原文'], ['both', '原文和译文']].map(([k, l]) => `<button data-action="vt-mode" data-mode="${k}" aria-pressed="${o.mode === k}">${l}</button>`).join('')}</div></div>
        <div class="setting-row"><span>新旧语音都自动转文字</span><input class="switch" type="checkbox" data-field="vt-auto" aria-label="语音自动转文字" ${o.auto ? 'checked' : ''}></div>`;
    };
    const d = sheet('语音消息', `<div class="vt-body">${draw()}</div>`, {
      'vt-mode': b => { api.saveChatOptions({voiceText: {mode: b.dataset.mode}}); d.body.querySelector('.vt-body').innerHTML = draw(); render(); }
    }, options);
    d.body.addEventListener('change', e => {
      if (!e.target.matches('[data-field=vt-auto]')) return;
      try { api.saveChatOptions({voiceText: {auto: e.target.checked}}); render(); } catch (error) { ctx.notify(error.message); }
    });
  }
  /** Where an avatar comes from, in words. */
  function avatarState(key) {
    const chat = api.getState().chat || {};
    const chosen = chat.avatars?.[ownKey(key)];
    if (chosen?.kind === 'photo') return '用的是相册里的照片';
    if (chosen?.kind === 'builtin') {
      const item = builtinAvatarById(chosen.avatarId);
      return item ? `用的是内置头像 · ${item.name}` : '用的是内置头像';
    }
    if (chosen?.kind === 'text') return '只显示文字';
    if (avatarPicture(key)) return key === 'me' ? '用的是酒馆里当前人设的头像' : '用的是酒馆角色卡的头像';
    return chat.defaultAvatars !== false ? '用的是内置默认头像（点此更换）' : '只显示文字（酒馆里没有这个头像）';
  }
  /** Picks an avatar for the user ('me'), a contact, or a group: built-in library, album photo, device image, tavern default, or plain text/mosaic. */
  async function avatarSheet(key, {title = '', reset = '用酒馆的头像', textLabel = '只显示文字'} = {}) {
    const who = key === 'me' ? '我' : key, store = ownKey(key);
    const cur = api.getState().chat.avatars?.[store];
    const {pickReplacement} = await import('./replacement-album.js');
    const selected = await pickReplacement(ctx, api, {
      title: title || `${who}的头像`, accept: 'image/*',
      selected: cur?.kind === 'photo' ? cur.photoId : '',
      selectedBuiltin: cur?.kind === 'builtin' ? cur.avatarId : '',
      builtinAvatars: true,
      actions: [{value:'tavern', label:reset}, {value:'text', label:textLabel}]
    });
    if (!selected) return;
    let value;
    if (typeof selected === 'string') value = {kind:'photo', photoId:selected};
    else if (selected.builtinId) value = {kind:'builtin', avatarId:selected.builtinId};
    else if (selected.action) value = selected.action === 'text' ? {kind:'text'} : null;
    else {
      if (!/^image\//.test(selected.type)) { ctx.notify('请选择图片文件'); return; }
      const photo = await api.addPhoto({name:selected.name, blob:selected});
      value = {kind:'photo', photoId:photo.id};
    }
    api.saveChatOptions({avatars: {[store]:value}});
    ctx.notify('头像已换好');
  }
  /** 来电 options: characters calling by themselves (off by default), and how long a call rings. */
  function callsSheet(options = {}) {
    const o = () => api.getState().calls;
    const draw = () => `<div class="setting-row"><span>角色自己打来${help('角色可以给你打语音电话：接通后用 TA 的音色说话，你打字回。打开这里后，每隔几条正文回复，角色可能会自己打来；不打开时，聊天里角色偶尔也会直接打过来（聊天预设的「打电话」规则）。每句话都要调用一次模型并生成语音。')}</span><input class="switch" type="checkbox" data-field="call-auto" aria-label="角色自己打来" ${o().auto ? 'checked' : ''}></div>
      <div class="field"><span>每几条正文回复可能打来一次</span><input data-field="call-every" type="number" min="1" max="100" value="${o().every}"></div>
      <div class="field"><span>每天最多</span><input data-field="call-dailyMax" type="number" min="1" max="10" value="${o().dailyMax}"></div>
      <div class="field"><span>响铃多久算未接（秒）</span><input data-field="call-ring" type="number" min="15" max="60" value="${o().ring}"></div>
      <div class="setting-row"><span class="switch-label">通话声音像听筒${help('打开时，通话里的声音过一遍电话的窄频，像从听筒里传出来；关掉就是原本的声音，和语音缓存里的一样。')}</span><input class="switch" type="checkbox" data-field="call-effect" aria-label="通话声音像听筒" ${o().effect !== false ? 'checked' : ''}></div>`;
    const d = sheet('来电', `<div class="calls-body">${draw()}</div>`, {}, options);
    d.body.addEventListener('change', e => {
      const key = e.target.dataset.field?.replace(/^call-/, '');
      if (!key) return;
      try { api.saveCalls({[key]: key === 'auto' || key === 'effect' ? e.target.checked : Number(e.target.value)}); d.body.querySelector('.calls-body').innerHTML = draw(); } catch (error) { ctx.notify(error.message); }
    });
  }
  // ---------- Decorative companions & 聊天设置 & 群设置 & 通话记录 (lazy-loaded) ----------
  function petsLine() { return pets().list.map(x => x.name).join('、') || '还没有宠物，领养一只吧'; }
  const petsSheet = () => commerceSheets().then(x => x.petsSheet());
  let settingsPaint = null;
  const settingsLine = () => { const c = api.getState().chat; return `自动回复${c.autoReply === true ? '开' : '关'} · 逐条显示${c.pace !== false ? '开' : '关'} · 语音、来电、正文和手机`; };
  function setPace(on) {
    api.saveChatOptions({pace: on});
    if (!on) { ctx.win.clearTimeout(pace.timer); pace.timer = 0; pace.queue = []; pace.hidden.clear(); render(); }
  }
  const chatSettingsSheet = () => extraSheets().then(x => x.chatSettingsSheet());
  const groupSettingsSheet = () => extraSheets().then(x => x.groupSettingsSheet());
  const noticeSheet = (base, editing = false) => extraSheets().then(x => x.noticeSheet(base, editing));
  const callLog = m => extraSheets().then(x => x.callLog(m));
  async function changeConversation(action,id){
    const t=(await api.listThreads()).find(row=>row.id===id);
    if(!t)return;
    if(action==='pin')await api.updateThread(id,{pinned:!t.pinned});
    if(action==='mute')await api.updateThread(id,{muted:!t.muted});
    if(action==='read')await api.markThreadRead(id);
    if(action==='delete'){
      if(!await ctx.confirm('删除这段聊天？','聊天记录会一起删除，联系人不受影响。'))return;
      await api.deleteThread(id);
      if(t.type==='group' && !currentWindow(await api.listThreads(),t))forgetGroupAvatar(t);
    }
    await render();
  }
  function plusMenu() {
    const canMulti = api.chatContacts().length > 1;
    const d = ctx.dialog('发起', `<div class="pick-list">
      <button class="list-row" data-menu="chat">${icon('chat')}<span><strong>发起私聊</strong></span></button>
      <button class="list-row" data-menu="group">${icon('group')}<span><strong>发起群聊</strong>${canMulti ? '' : '<small>支持氛围大群，可不选联系人</small>'}</span></button>
      ${canMulti ? `<button class="list-row" data-menu="watch">${icon('eye')}<span><strong>拉一个旁观群</strong><small>你不在群里，只看他们聊</small></span></button>` : ''}
      ${api.groupSuggestRun ? `<button class="list-row" data-menu="ai-group">${icon('wand')}<span><strong>AI 按想法建群</strong><small>说一句想法，自动按人设和世界书匹配建群</small></span></button>` : ''}
      <button class="list-row" data-menu="contact">${icon('person')}<span><strong>添加联系人</strong><small>剧情之外的人，写上人设就能聊</small></span></button></div>`);
    d.body.addEventListener('click', e => {
      const action = e.target.closest('[data-menu]')?.dataset.menu;
      if (!action) return;
      d.close();
      if (action === 'chat' || action === 'group' || action === 'watch') newChat(action !== 'chat', action === 'watch');
      if (action === 'ai-group') openAiGroupDialog();
      if (action === 'contact') { contactDraft = {name: '', persona: ''}; mode = 'contact-edit'; render(); }
    });
  }
  async function pickBackground() {
    const {pickReplacement} = await import('./replacement-album.js');
    const id = await pickReplacement(ctx, api, {title:'选一张聊天背景', device:false});
    if (!id) return;
    api.saveChatOptions({profile: {backgroundPhoto: id}});
    render();
  }
  /** A group's own picture goes with its last window. */
  function forgetGroupAvatar(t) {
    const gKey = 'g:' + groupKey(t);
    releaseBuiltinAvatar(gKey, api.phoneSpace?.()?.key || 'default');
    if (api.getState().chat.avatars?.[gKey]) api.saveChatOptions({avatars: {[gKey]: null}});
  }
  async function openDm(name) {
    const turn = spaceTurn, existing = currentDm(await api.listThreads(), name);
    if (v.disposed || turn !== spaceTurn) return;
    const t = existing || await api.createThread({type: 'dm', members: [name]});
    if (!v.disposed && turn === spaceTurn) open(t.id);
  }
  function threadMenu() {
    const group = thread.type === 'group';
    const d = ctx.dialog(thread.name, `<div class="pick-list">
      ${live && !thread.watch ? `<button class="list-row" data-menu="reroll">${icon('refresh')}<span><strong>重新回复最后一轮</strong></span></button>` : ''}
      ${group ? `<button class="list-row" data-menu="group-settings">${icon('group')}<span><strong>群设置</strong><small>群名、群头像、群公告、我在本群的昵称</small></span></button>` : ''}
      <button class="list-row" data-menu="windows">${icon('layers')}<span><strong>聊天窗口</strong><small>${group ? '这个群' : '和' + esc(shown(thread.members[0]))}开好几个聊天，切换、新开、删除</small></span></button>
      <button class="list-row" data-menu="memory">${icon('book')}<span><strong>记忆</strong><small>更早的聊天整理成的摘要和总结，可以改</small></span></button>
      <button class="list-row" data-menu="chat-settings">${icon('sliders')}<span><strong>聊天设置</strong><small>${esc(settingsLine())}</small></span></button>
</div>`);
    d.body.addEventListener('click', e => {
      const action = e.target.closest('[data-menu]')?.dataset.menu;
      if (!action) return;
      d.close();
      ctx.win.Promise.resolve().then(async () => {
        if (action === 'reroll') await reroll();
        if (action === 'group-settings') groupSettingsSheet();
        if (action === 'chat-settings') chatSettingsSheet();
        if (action === 'rename') {
          const r = ctx.dialog('改群名', `${field('群名', input('rename', thread.name, 'text', 'maxlength="40"'))}<div class="actions">${btn('rename-save', '保存', 'primary')}</div>`);
          // The group's name is every window's.
          const base = thread;
          r.body.addEventListener('click', ev => { if (ev.target.closest('[data-action=rename-save]')) { const name = r.body.querySelector('[data-field=rename]').value; r.close(); api.listThreads().then(list => Promise.all(chatWindows(list, base).map(t => api.updateThread(t.id, {name})))).catch(err => ctx.notify(err.message)); } });
        }
        if (action === 'voice-text') voiceTextSheet();
        if (action === 'group-avatar') await avatarSheet('g:' + groupKey(thread), {title: `${thread.name} 的群头像`, reset: '自动搭配内置头像', textLabel: '用成员拼的头像'});
        if (action === 'pace') { const on = api.getState().chat.pace === false; setPace(on); ctx.notify(on ? '对方的消息会一条条出来' : '对方的消息会一次全显示'); }
        if (action === 'memory') { const {memorySheet} = await import('./chat-memory.js'); memorySheet(ctx, {threadId, title: thread.name}); }
        if (action === 'windows') await windowsSheet(thread);
      }).catch(error => ctx.notify(error.message));
    });
  }

  v.on('input', '[data-field=draft]', (el, e) => { keepDraft(threadId, el.value); syncSend(); holdAuto(); atPicker(el, e); if (el.value.trim()) petsLayer.typing(true); });
  // The + panel's page dots follow the swipe (scroll does not bubble: heard on the way down); a chat scrolled up near
  // its top draws its earlier messages.
  let scrollRaf = 0;
  v.root.addEventListener('scroll', e => {
    const box = e.target;
    if (box.classList?.contains('msgs')) {
      if (box.scrollTop < 240) showOlder();
      const dist = distanceFromEnd(box);
      if (unseen && dist < 80) { unseen = 0; farUp = false; syncChips(); }
      else {
        const nextFar = dist > 260;
        if (nextFar !== farUp && !unseen) { farUp = nextFar; syncChips(); }
      }
      if (unreadMark?.show && !scrollRaf) {
        scrollRaf = ctx.win.requestAnimationFrame(() => {
          scrollRaf = 0;
          if (!unreadMark?.show || !box.isConnected) return;
          let first = unreadMark._el;
          if (!first || !box.contains(first) || first.dataset.mid !== unreadMark.id) {
            first = unreadMark._el = [...box.querySelectorAll('.msg[data-mid]')].find(el => el.dataset.mid === unreadMark.id) || null;
          }
          if (first && first.getBoundingClientRect().top >= box.getBoundingClientRect().top - 4) { unreadMark.show = false; unreadMark._el = null; box.parentElement?.querySelector('.chat-jump-unread')?.remove(); }
        });
      }
    }
    if (!box.classList?.contains('tool-pages')) return;
    const at = Math.round(box.scrollLeft / Math.max(1, box.clientWidth));
    for (const dot of box.parentElement.querySelectorAll('[data-action=tool-page]')) dot.setAttribute('aria-current', String(Number(dot.dataset.page) === at));
  }, {capture: true, passive: true});
  // While the input method is still putting a word together, the list waits for the word.
  v.on('input', '[data-field=chat-search]', (el, e) => { search = el.value; searching = true; if (!e.isComposing) render(); });
  v.on('compositionend', '[data-field=chat-search]', el => { search = el.value; searching = true; render(); });
  v.on('focusout', '[data-field=chat-search]', () => { searching = false; });
  // 文件: pictures are sent as photos, documents by their words (ui/chat-files.js).
  v.on('change', '[data-chat-files]', async el => {
    const files = [...(el.files || [])];
    el.value = '';
    if (!files.length) return;
    panel = null; syncPanel();
    try {
      const {messages, cut} = await filesToMessages(api, files);
      if (messages.length) await post(messages);
      if (cut.length) ctx.notify(`${cut.join('、')} 太长，只发了前面一部分`);
    } catch (error) { ctx.notify(error.message); }
  });
  v.on('change', '[data-field^=me-]', el => {
    const key = el.dataset.field.slice(3);
    try { api.saveChatOptions({profile: {[key]: el.type === 'checkbox' ? el.checked : el.value}}); render(); } catch (error) { ctx.notify(error.message, {error: true}); }
  });
  v.on('keydown', '[data-field=draft]', (el, e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); return send(); } });
  // Typing closes the + panel, like a phone keyboard replacing it.
  v.on('focusin', '[data-field=draft]', () => { if (panel) { panel = null; syncPanel(); } });
  v.on('pointerdown', '.range-bar', (bar, e) => {
    if (!selecting || e.button > 0) return;
    e.preventDefault();
    const box = v.root.querySelector('.msgs'), edge = bar.dataset.edge, win = ctx.win;
    const rows = [...box.querySelectorAll('.msg[data-mid]')], ids = rows.map(r => r.dataset.mid);
    const base = new Set(selecting), at = ids.map((id, i) => base.has(id) ? i : -1).filter(i => i >= 0);
    if (!at.length) return;
    const lo = at[0], hi = at.at(-1);
    let picked = base, y = e.clientY, raf = 0;
    try { bar.setPointerCapture(e.pointerId); } catch { /* an old browser: the bar still follows inside the list */ }
    bar.classList.add('dragging');
    // The message under the finger: the nearest by its middle.
    const nearest = () => { let best = 0, gap = Infinity; rows.forEach((r, i) => { const b = r.getBoundingClientRect(), d = Math.abs((b.top + b.bottom) / 2 - y); if (d < gap) { gap = d; best = i; } }); return best; };
    function apply() {
      const i = nearest(), from = edge === 'start' ? Math.min(i, hi) : lo, to = edge === 'end' ? Math.max(i, lo) : hi;
      // The span before the drag keeps its choices; what the bar newly passes is taken in.
      picked = new Set(ids.filter((id, k) => k >= from && k <= to && (k < lo || k > hi || base.has(id))));
      rows.forEach((r, k) => r.toggleAttribute('data-picked', picked.has(ids[k])));
      const first = rows.find((r, k) => picked.has(ids[k])), last = [...rows].reverse().find((r, k) => picked.has(ids[rows.length - 1 - k]));
      const start = box.querySelector('.range-bar[data-edge=start]'), end = box.querySelector('.range-bar[data-edge=end]');
      if (first && start) first.before(start);
      if (last && end) last.after(end);
      const label = v.root.querySelector('.bring-bar span, .select-head > span:first-child');
      if (label) label.textContent = pickedLabel(picked.size);
    }
    // Near the top or bottom edge the list scrolls on its own, so a long stretch can be taken in one drag.
    function scroll() {
      const b = box.getBoundingClientRect(), speed = y < b.top + 48 ? -Math.ceil((b.top + 48 - y) / 4) : y > b.bottom - 48 ? Math.ceil((y - b.bottom + 48) / 4) : 0;
      if (speed) { box.scrollTop += speed; apply(); }
      raf = win.requestAnimationFrame(scroll);
    }
    const move = ev => { y = ev.clientY; apply(); };
    const up = () => {
      win.cancelAnimationFrame(raf);
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
      selecting = picked;
      // The drag marked and moved rows on the page itself: drawn anew from what is picked, not kept as they were drawn.
      rowCache.clear();
      render();
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
    raf = win.requestAnimationFrame(scroll);
  });
  v.root.addEventListener('toggle', e => {
    const det = e.target;
    if (!det?.classList?.contains?.('chat-web-trace') || !det.dataset?.mid) return;
    if (det.open) openWebTraces.add(det.dataset.mid); else openWebTraces.delete(det.dataset.mid);
  }, true);
  v.on('click', '.chat-thread.selecting .msg[data-mid]', el => {
    if (!selecting) return;
    const id = el.dataset.mid;
    if (selecting.has(id)) selecting.delete(id); else selecting.add(id);
    render();
  });
  // Double-tap an avatar to 拍一拍; double-tap a bubble for instant quick-reaction (❤️) with spring pop!
  let lastBubbleTap = null, lastBubbleReactAt = 0;
  async function quickReactBubble(row) {
    if (!row || selecting || thread?.watch) return;
    if (Date.now() - lastBubbleReactAt < 320 || Date.now() - swipedAt < 350 || Date.now() - pressedAt < 450) return;
    const mid = row.dataset.mid, m = thread?.messages.find(x => x.id === mid);
    if (!m || LINE_KINDS.includes(m.kind)) return;
    lastBubbleReactAt = Date.now();
    const emoji = (api.getState().chat.quickReactions || REACTIONS)[0] || '❤️';
    const had = m.reactions?.find(r => r.from === 'me')?.emoji === emoji;
    haptic(10);
    const body = row.querySelector('.m-body');
    if (body && !had) {
      const pop = ctx.doc.createElement('span');
      pop.className = 'chat-dbl-pop';
      pop.setAttribute('aria-hidden', 'true');
      pop.textContent = emoji;
      body.append(pop);
      ctx.win.setTimeout(() => pop.remove(), 680);
    }
    poppedReact = had ? null : {mid, emoji, at: Date.now()};
    await api.updateChatMessage(threadId, mid, {react: {from: 'me', emoji}});
  }
  v.on('dblclick', '[data-pat]', el => { if (!selecting) return pat(el.dataset.pat); });
  v.on('dblclick', '.msg[data-mid] .chat-bubble', (el, e) => {
    if (e.target.closest?.('a, summary, .chat-web-trace, .m-react')) return;
    quickReactBubble(el.closest('.msg[data-mid]'));
  });
  // Long-press works the same on phones that do not send contextmenu (iOS): hold a message for half a second.
  v.on('pointerdown', '.msg[data-mid] .m-body', (el, e) => {
    if (selecting || e.button > 0 || e.target.closest?.('summary, .chat-web-trace')) return;
    const id = el.closest('.msg').dataset.mid;
    ctx.win.clearTimeout(press?.timer);
    press = {x: e.clientX, y: e.clientY, timer: ctx.win.setTimeout(() => {
      press = null;
      const m = thread?.messages.find(x => x.id === id);
      if (m) { pressedAt = Date.now(); messageMenu(m); }
    }, 480)};
  });
  const cancelPress = (el, e) => {
    if (!press || (e.type === 'pointermove' && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10)) return;
    ctx.win.clearTimeout(press.timer);
    press = null;
  };
  for (const type of ['pointermove', 'pointerup', 'pointercancel']) v.on(type, '*', cancelPress);
  // 左滑引用 (0.9.49, like QQ): drag a bubble to the left and it follows with a 引用 arrow coming in; let go past the
  // mark and the message is quoted under the box. Up and down stays the list's scroll (touch-action: pan-y on bubbles).
  let swipe = null, swipedAt = 0;
  // The click a swipe ends with is not a tap (it would play a voice message or open a picture).
  v.root.addEventListener('click', e => { if (Date.now() - swipedAt < 350 && e.target.closest?.('.msg[data-mid]')) { e.preventDefault(); e.stopPropagation(); } }, true);
  v.on('pointerdown', '.msg[data-mid] .m-body', (el, e) => {
    if (selecting || e.button > 0 || thread?.watch || e.target.closest?.('summary, .chat-web-trace')) return;
    swipe = {row: el.closest('.msg'), x: e.clientX, y: e.clientY, dx: 0, on: false, ready: false, target: e.target};
  });
  v.on('pointermove', '*', (el, e) => {
    if (!swipe) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; }
      if (dx > -10 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      swipe.on = true; swipe.row.dataset.swiping = '';
    }
    // Follows the finger to 64 px, then only a little more (rubber band).
    const pull = Math.min(0, dx), shown = pull > -64 ? pull : -64 + (pull + 64) * .25;
    const ready = pull <= -52;
    if (ready && !swipe.ready) haptic(12);
    swipe.ready = ready;
    swipe.dx = pull;
    swipe.row.style.setProperty('--swipe', `${shown}px`);
    swipe.row.style.setProperty('--swipe-p', String(Math.min(1, -pull / 52)));
    swipe.row.toggleAttribute('data-swipe-ready', ready);
  });
  const endSwipe = (el, e) => {
    if (!swipe) return;
    const {row, dx, on, x, y, target} = swipe;
    swipe = null;
    if (!on) {
      // Touch/pointer fast double-tap detection on bubbles (instant response on mobile where dblclick lags).
      if (e?.type === 'pointerup' && target?.closest?.('.chat-bubble') && !target.closest?.('a, summary, .chat-web-trace, .m-react') && Math.hypot((e.clientX ?? x) - x, (e.clientY ?? y) - y) < 14) {
        const now = Date.now(), mid = row?.dataset?.mid;
        if (lastBubbleTap && lastBubbleTap.mid === mid && now - lastBubbleTap.at < 280 && Math.hypot(x - lastBubbleTap.x, y - lastBubbleTap.y) < 28) {
          lastBubbleTap = null;
          quickReactBubble(row);
        } else {
          lastBubbleTap = {mid, at: now, x, y};
        }
      }
      return;
    }
    row.removeAttribute('data-swiping'); row.removeAttribute('data-swipe-ready');
    row.style.removeProperty('--swipe'); row.style.removeProperty('--swipe-p');
    pressedAt = swipedAt = Date.now();
    const m = dx <= -52 && thread?.messages.find(x => x.id === row.dataset.mid);
    if (m && quotable(m)) { quote = {from: m.from, text: quoteText(m).slice(0, 200)}; panel = null; render(); v.root.querySelector('[data-field=draft]')?.focus({preventScroll: true}); }
  };
  v.on('pointerup', '*', endSwipe);
  v.on('pointercancel', '*', endSwipe);
  v.on('contextmenu', '.msg[data-mid]', (el, e) => {
    if (Date.now() - pressedAt < 1000) { e.preventDefault(); return; }
    if (selecting) return;
    const m = thread?.messages.find(x => x.id === el.dataset.mid);
    if (m) { e.preventDefault(); messageMenu(m); }
  });
  // A sticker whose picture cannot be loaded (a dead link, a site that refuses) shows its name instead.
  v.root.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.closest?.('.chat-sticker, .sticker-cell')?.classList.add('broken'); }, true);
  v.on('click', '[data-action]', async el => {
    const action = el.dataset.action;
    if (mode === 'list' && tab === 'moments' && await moments.click(el)) return;
    // The click that ends a long-press on a conversation only opened its menu.
    // The click that ends a long-press only closes the press, it does not play or open anything.
    if (Date.now() - pressedAt < 700 && el.closest('.msg')) return;
    if (selecting && el.closest('.msg[data-mid]') && !['bring', 'pick-up', 'pick-down'].includes(action)) return;
    const find = () => thread.messages.find(x => x.id === el.dataset.mid);
    switch (action) {
      case 'tab': {
        if (tab !== el.dataset.tab) { v.root.dataset.switching = el.dataset.tab; ctx.win.clearTimeout(switchTimer); switchTimer = ctx.win.setTimeout(() => delete v.root.dataset.switching, 420); }
        // The tab lights up at once; the page follows when it is read.
        for (const b of v.root.querySelectorAll('.qq-tabs [data-tab]')) b.setAttribute('aria-pressed', String(b === el));
        tab = el.dataset.tab; search = ''; if (tab === 'moments') moments.only(''); else moments.closeDock?.(); v.root.scrollTop = 0; render(); break;
      }
      case 'open-hit': await open(el.dataset.id, el.dataset.mid); break;
      case 'open': {
        // The contact's picture in the list flies up to the top of the chat (ui/carry.js).
        const from = el.firstElementChild?.getBoundingClientRect();
        Promise.resolve(open(el.dataset.id)).then(() => fly(ctx.win, v.root.querySelector('.th-head')?.firstElementChild, from, {duration: 360, easing: 'soft'}));
        break;
      }
      case 'new-chat': newChat(); break;
      case 'plus-menu': plusMenu(); break;
      case 'me': mode = 'me'; render(); break;
      case 'me-set': api.saveChatOptions({profile: {[el.dataset.key]: el.dataset.value}}); render(); break;
      case 'me-buy': {
        const left = api.wallet().balance, price = Number(el.dataset.price);
        if (!await ctx.confirm(`买下「${el.dataset.name}」？`, `¥${price}，零钱还有 ¥${yuan(left)}。买下以后一直能用。`)) break;
        api.buyDecoration(el.dataset.key, el.dataset.value);
        api.saveChatOptions({profile: {[el.dataset.key]: el.dataset.value}});
        render(); ctx.notify('买下并换上了');
        break;
      }
      case 'me-status': statusSheet(); break;
      case 'me-deco': decoSheet(el.dataset.key); break;
      case 'me-wallet': openWallet(); break;
      case 'me-shop': openShop(); break;
      case 'me-bg-photo': await pickBackground(); break;
      case 'me-bg-clear': api.saveChatOptions({profile: {backgroundPhoto: ''}}); render(); break;
      case 'me-chat-settings': chatSettingsSheet(); break;
      case 'me-pets': petsSheet(); break;
      case 'me-voice': voiceTextSheet(); break;
      case 'me-calls': callsSheet(); break;
      case 'avatar-pick': await avatarSheet(el.dataset.key); break;
      case 'call': await api.callDial(thread.members[0]); break;
      case 'profile-call': await api.callDial(profileOf); break;
      case 'call-log': { const m = find(); if (m) callLog(m); break; }
      case 'me-presets': ctx.open('presets'); ctx.showPresetKind?.('chat'); break;
      case 'dm-open': await openDm(el.dataset.name); break;
      case 'profile': profileOf = el.dataset.name; mode = 'profile'; render(); break;
      case 'profile-chat': await openDm(profileOf); break;
      case 'song': { const m = thread?.messages.find(x => x.id === el.dataset.mid); if (m?.song?.draft && await openWritten(m.song)) break; if (m?.song) { ctx.notify(`正在找「${m.song.title}」……`); api.musicPlay?.({...m.song, from: 'share'}).catch(error => ctx.notify(error.message, {error: true})); } break; }
      case 'play-song': api.musicPlay?.({title: el.dataset.title, artist: el.dataset.artist, from: 'share'}).catch(error => ctx.notify(error.message, {error: true})); break;
      case 'unfriend': {
        const name = profileOf;
        const syncNote = api.getState().chat.syncFriends !== false ? '「正文和手机」开着好友关系同步时，也会把已删好友的状态写进正文提示词。' : '';
        if (!await ctx.confirm(`删除好友「${name}」？`, `和 TA 的聊天会从消息列表收起来（记录还在），TA 也不在好友列表里了。之后 TA 给你发的消息会变成好友申请，可在「新的朋友」加回。${syncNote}要彻底移除角色，请到角色 App。`)) break;
        try { await api.unfriend(name); ctx.notify(`已删除好友 ${name}`); mode = 'list'; tab = 'contacts'; render(); }
        catch (error) { ctx.notify(error.message, {error: true}); }
        break;
      }
      case 'new-friends': mode = 'friends'; render(); break;
      case 'remark': {
        const name = profileOf, d = ctx.dialog('设置备注', `<div class="group pad">${field('备注', input('remark', remarks()[ownKey(name)] || '', 'text', `maxlength="20" placeholder="${esc(name)}"`), '只改你这边显示的名字（聊天列表、聊天、联系人）；角色那边还是用 TA 的名字，不会知道你给 TA 起了什么备注。空着就是不用备注。')}
          <div class="actions">${btn('remark-save', '保存', 'primary')}</div></div>`);
        d.body.addEventListener('click', e => {
          if (!e.target.closest('[data-action=remark-save]')) return;
          const value = d.body.querySelector('[data-field=remark]').value.trim();
          try { api.saveChatOptions({remarks: {[ownKey(name)]: value || null}}); d.close(); ctx.notify(value ? `备注改成「${value}」` : '不用备注了'); render(); } catch (error) { ctx.notify(error.message, {error: true}); }
        });
        break;
      }
      case 'block': {
        const name = profileOf;
        if (!name || !await ctx.confirm(`把「${name}」加入黑名单？`, 'TA 发来的消息和电话都会被拦截（拦截记录里能看），朋友圈互相看不到；TA 只能发好友申请，在「联系人 → 新的朋友」里通过或拒绝。和 TA 的聊天记录还在。')) break;
        try { await api.blockContact(name); ctx.notify(`已把 ${name} 加入黑名单`); render(); }
        catch (error) { ctx.notify(error.message, {error: true}); }
        break;
      }
      case 'unblock': {
        const id = el.dataset.id || threadId;
        if (!id || !await ctx.confirm('移出黑名单？', '之后 TA 的消息和电话又能收到了；拦截记录会清掉。')) break;
        try { await api.unblockContact(id); ctx.notify('已移出黑名单'); render(); }
        catch (error) { ctx.notify(error.message, {error: true}); }
        break;
      }
      // 拦截记录: what a blocked contact sent, newest first; it never went into the chat.
      case 'held': {
        const list = thread?.blocked?.held || [];
        ctx.dialog(`拦截记录 · ${shown(thread?.members[0] || '')}`, list.length ? `<ol class="held-list">${list.slice().reverse().map(h => `<li><time>${esc(stamp(h.at))}</time><span>${esc(h.text)}</span></li>`).join('')}</ol><p class="hint">拉黑期间 TA 发来的，没有送进聊天。移出黑名单后这些记录会清掉。</p>` : '<p class="hint">还没有拦截到什么。</p>');
        break;
      }
      case 'friend-more': {
        const turn = spaceTurn, name = friendRows.get(el.dataset.id)?.name;
        if (!name) break;
        const route = ctx.routeFor(name);
        if (await menu(ctx, name, [{key:'manage', icon:'person', label:route ? '前往角色管理' : '管理联系人'}]) !== 'manage' || turn !== spaceTurn) break;
        if (route) ctx.open('roles', route.id);
        else {
          const contact = api.getState().chat.contacts.find(c => c.name === name);
          if (!contact) { ctx.open('roles'); break; }
          contactDraft = {...contact};
          mode = 'contact-edit';
          render();
        }
        break;
      }
      case 'friend-yes': case 'friend-no': {
        const id = el.dataset.id, entry = friendRows.get(id);
        if (!entry?.expected) break;
        if (action === 'friend-yes') {
          const t = await api.answerFriendRequest(id, true, {expected:entry.expected});
          ctx.notify(`已通过 ${t.members[0]} 的好友申请`);
          open(t.id);
          break;
        }
        const turn = spaceTurn;
        const d = ctx.dialog('拒绝好友申请', `${field('拒绝留言（选填）', textArea('reason', '', `rows="3" maxlength="${FRIEND_REASON_LIMIT}" placeholder="写一句话给 ${esc(shown(entry.name))}"`))}
          <div class="actions">${btn('cancel', '取消', 'secondary')}${btn('confirm', '确认拒绝', 'primary')}</div>`);
        d.body.addEventListener('click', async e => {
          const button = e.target.closest('[data-action]');
          if (button?.dataset.action === 'cancel') { d.close(); return; }
          if (button?.dataset.action !== 'confirm' || button.disabled) return;
          if (turn !== spaceTurn) { d.close(); return; }
          button.disabled = true;
          try {
            await api.answerFriendRequest(id, false, {reason:d.body.querySelector('[data-field=reason]').value, expected:entry.expected});
            d.close();
            ctx.notify(`已拒绝 ${entry.name} 的好友申请`);
            if (turn === spaceTurn && mode === 'friends') await render();
          } catch (error) { ctx.notify(error.message, {error: true}); button.disabled = false; }
        });
        break;
      }
      case 'refriend': {
        try { const t = await api.refriend(el.dataset.id); ctx.notify(`已把 ${t.members[0]} 加回好友`); if (mode === 'thread') render(); else open(t.id); }
        catch (error) { ctx.notify(error.message, {error: true}); }
        break;
      }
      case 'ask-friend': {
        if (!live) { ctx.notify('在酒馆里打开小手机时才能发好友申请'); break; }
        const id = threadId, name = thread?.members[0] || '';
        const d = ctx.dialog('发送好友申请', `<div class="group pad">${field('验证消息', input('ask-text', `我是${myName()}`, 'text', 'maxlength="100"'), `${esc(name)}会按 TA 的性格和你们现在的关系决定通不通过。`)}</div><div class="actions">${btn('ask-go', '发送', 'primary')}</div>`);
        d.body.addEventListener('click', e => {
          if (!e.target.closest('[data-action=ask-go]')) return;
          const text = d.body.querySelector('[data-field=ask-text]')?.value.trim() || '';
          d.close();
          const job = api.chatAskFriend(id, text);
          if (mode === 'thread' && threadId === id) render();
          job.then(r => ctx.notify(r.accepted ? `${name}通过了你的好友申请` : `${name}没有通过你的好友申请`)).catch(error => ctx.notify(error.message, {error: true}));
        });
        break;
      }
      case 'profile-moments': mode = 'list'; tab = 'moments'; moments.only(profileOf); render(); break;
      case 'star': {
        const list = starred(), on = !list.includes(profileOf);
        api.saveChatOptions({starred: on ? [...list, profileOf] : list.filter(n => n !== profileOf)});
        ctx.notify(on ? `已把 ${profileOf} 设为特别关心` : '已取消特别关心');
        render();
        break;
      }
      case 'role-stickers': roleStickersSheet(profileOf); break;
      // 聊天气泡 of this person: a set of 自定义气泡, or as the user's.
      case 'person-look': personLookSheet(profileOf); break;
      case 'send': await send(); break;
      case 'stop-reply': api.chatCancel?.(threadId); break;
      // Another version of the last round: it shows at once (no typing dots for words already written).
      case 'version': {
        if (typing() || pace.queue.length) break;
        pace.instant = true;
        try { await api.chatShowVersion(threadId, Number(el.dataset.to)); await render(); } finally { pace.instant = false; }
        break;
      }
      case 'jump-new': unseen = 0; farUp = false; stick = true; render(); break;
      case 'jump-bottom': {
        farUp = false; syncChips();
        const box = v.root.querySelector('.msgs');
        if (box) {
          const reduced = ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          if (!reduced && typeof box.scrollTo === 'function') box.scrollTo({top: box.scrollHeight, behavior: 'smooth'});
          else box.scrollTop = box.scrollHeight;
        }
        break;
      }
      case 'jump-unread': { const id = unreadMark?.id; if (unreadMark) unreadMark.show = false; jump = id || null; render(); break; }
      case 'panel': panel = panel ? null : 'tools'; syncPanel(); break;
      case 'panel-tools': panel = 'tools'; syncPanel(); break;
      case 'tool-recording': await openVoiceOptions(); break;
      case 'tool-emoji': case 'panel-emoji': panel = 'emoji'; syncPanel(); break;
      case 'panel-stickers': panel = 'stickers'; syncPanel(); break;
      case 'sticker-send': {
        const s = (api.getState().chat.stickers || []).find(x => x.name === el.dataset.name);
        if (s) await post([{from: 'me', kind: 'sticker', text: s.name, ...(s.photoId ? {photoId: s.photoId} : {url: s.url})}]);
        break;
      }
      case 'stickers-manage': manageStickers(); break;
      case 'sticker': {
        const m = find(), img = el.querySelector('img');
        if (!m || !img?.src || el.classList.contains('broken')) { if (m) messageMenu(m); break; }
        const {openImageViewer} = await import('../image-viewer.js');
        openImageViewer({doc: ctx.doc, src: img.src, alt: m.text, from: img, caption: m.text, actions: [{label: '消息选项', run: () => messageMenu(m)}]});
        break;
      }
      case 'emoji-pick': insertText(el.dataset.emoji); useRecent(ctx.win.localStorage, el.dataset.kind || 'emoji', el.dataset.emoji); break;
      case 'panel-kao': panel = 'kao'; syncPanel(); break;
      case 'emoji-del': deleteChar(); break;
      case 'tool-photo': panel = null; syncPanel(); await sendPhoto(); break;
      case 'tool-draw': {
        panel = null; syncPanel();
        const id = threadId, space = spaceTurn;
        const {chatPictureSheet} = await import('./chat-draw.js');
        if (v.disposed || mode !== 'thread' || threadId !== id || spaceTurn !== space) break;
        chatPictureSheet(ctx, {
          name: myName(),
          current: () => !v.disposed && mode === 'thread' && threadId === id && spaceTurn === space && !thread?.watch && !thread?.blocked,
          send: (photoId, text) => post([{from: 'me', kind: 'photo', photoId, text}]),
        });
        break;
      }
      case 'tool-redpacket': panel = null; syncPanel(); sendPacket(); break;
      case 'tool-transfer': panel = null; syncPanel(); sendTransfer(); break;
      case 'tool-gift': panel = null; syncPanel(); sendGift(); break;
      case 'tool-location': panel = null; syncPanel(); sendLocation(); break;
      case 'tool-song': panel = null; syncPanel(); await shareSong(); break;
      case 'tool-write': panel = null; syncPanel(); writeSong(); break;
      case 'tool-page': { const box = el.closest('.chat-panel')?.querySelector('.tool-pages'); box?.scrollTo({left: Number(el.dataset.page) * box.clientWidth, behavior: 'smooth'}); break; }
      case 'tool-pat': panel = null; syncPanel(); await choosePat(); break;
      case 'tool-dice': panel = null; syncPanel(); await rollDice(); break;
      case 'tool-game': panel = null; syncPanel(); gameSheet(); break;
      case 'tool-play': panel = null; syncPanel(); playSheet(); break;
      case 'tool-letter': panel = null; syncPanel(); letterSheet(); break;
      case 'letter-open': { const m = find(); if (m?.kind === 'letter') await letterView(m); break; }
      case 'letters': await lettersSheet(profileOf); break;
      // 消息回应 chips: the user's own on or off.
      case 'react-chip': {
        haptic(8);
        poppedReact = {mid: el.dataset.mid, emoji: el.dataset.emoji, at: Date.now()};
        await api.updateChatMessage(threadId, el.dataset.mid, {react: {from: 'me', emoji: el.dataset.emoji}});
        break;
      }
      // A contact's recall: peeked at here (they never know).
      case 'peek': { const id = el.dataset.mid; if (peeked.has(id)) peeked.delete(id); else peeked.add(id); render(); break; }
      case 'game-vote': {
        const m = find(), g = m?.game;
        if (!g?.open) break;
        const i = Number(el.dataset.i), mine = g.votes.find(x => x.from === 'me')?.option;
        await api.updateChatMessage(threadId, m.id, {game: {votes: [...g.votes.filter(x => x.from !== 'me'), ...(mine === i ? [] : [{from: 'me', option: i}])]}});
        break;
      }
      case 'game-end': { const m = find(); if (m?.game?.open) await api.updateChatMessage(threadId, m.id, {game: {open: false}}); break; }
      case 'game-choice': {
        const m = find();
        if (!m || m.game?.choice) break;
        await api.updateChatMessage(threadId, m.id, {game: {choice: el.dataset.choice}});
        await post([{from: 'me', kind: 'text', text: `我选${el.dataset.choice}！`}]);
        requestReply();
        break;
      }
      case 'game-again': await spin(); break;
      case 'game-chain': { const m = find(); if (m?.game?.open) chainLine(m); break; }
      // 群公告 (0.9.36): read it; fold it away until a new one comes.
      case 'notice-open': if (thread?.notice) noticeSheet(thread); break;
      case 'notice-hide': { try { ctx.win.localStorage.setItem(noticeKey(thread), String(thread.notice?.at || 0)); } catch { /* shown again next time */ } render(); break; }
      // 小游戏对战 (0.9.35+): the user's move, then the other one answers (and moves).
      case 'board-cell': {
        const m = find(), g = m?.game, at = Number(el.dataset.at);
        if (!g?.open || g.turn !== 'me' || typing()) break;
        if (g.type === 'reversi' ? !(g.legal || []).includes(at) : cellsOf(g)[at]) break;
        await api.updateChatMessage(threadId, m.id, {game: {moves: [...g.moves, {by: 'me', at}]}});
        requestReply();
        break;
      }
      case 'c4-col': {
        const m = find(), g = m?.game, col = Number(el.dataset.col);
        if (!g?.open || g.type !== 'connect4' || g.turn !== 'me' || typing()) break;
        if (!(g.legalCols || []).includes(col)) break;
        await api.updateChatMessage(threadId, m.id, {game: {moves: [...g.moves, {by: 'me', col}]}});
        requestReply();
        break;
      }
      case 'qr-tool': {
        quoridorTool = el.dataset.tool || 'move';
        render();
        break;
      }
      case 'qr-act': {
        const m = find(), g = m?.game, act = String(el.dataset.act || '').trim();
        if (!g?.open || g.type !== 'quoridor' || g.turn !== 'me' || typing() || !act) break;
        quoridorTool = 'move';
        await api.updateChatMessage(threadId, m.id, {game: {moves: [...g.moves, {by: 'me', act}]}});
        requestReply();
        break;
      }
      case 'cmm-pick': {
        const m = find(), g = m?.game, col = Number(el.dataset.col);
        if (!g?.open || g.type !== 'mastermind' || g.first !== 'me' || typing()) break;
        const cur = (mmDrafts.get(m.id) || [-1, -1, -1, -1]).slice();
        const dup = cur.indexOf(col);
        if (dup >= 0) cur[dup] = -1;
        else { const emp = cur.indexOf(-1); if (emp >= 0) cur[emp] = col; }
        mmDrafts.set(m.id, cur);
        render();
        break;
      }
      case 'cmm-slot': {
        const m = find(), g = m?.game, pos = Number(el.dataset.pos);
        if (!g?.open || g.type !== 'mastermind' || g.first !== 'me' || typing()) break;
        const cur = (mmDrafts.get(m.id) || [-1, -1, -1, -1]).slice();
        if (pos >= 0 && pos < 4) cur[pos] = -1;
        mmDrafts.set(m.id, cur);
        render();
        break;
      }
      case 'cmm-clear': {
        const m = find();
        if (m) { mmDrafts.set(m.id, [-1, -1, -1, -1]); render(); }
        break;
      }
      case 'cmm-submit': {
        const m = find(), g = m?.game;
        if (!g?.open || g.type !== 'mastermind' || g.first !== 'me' || typing()) break;
        const cur = mmDrafts.get(m.id) || [-1, -1, -1, -1];
        if (!cur.every(v => v >= 0) || new Set(cur).size !== 4) break;
        mmDrafts.delete(m.id);
        await api.updateChatMessage(threadId, m.id, {game: {moves: [...g.moves, {by: 'me', code: cur}]}});
        requestReply();
        break;
      }
      case 'cmm-ask': {
        const m = find(), g = m?.game;
        if (g?.open && g.type === 'mastermind' && g.turn === g.them && !typing()) requestReply();
        break;
      }
      case 'chess-sq': {
        const m = find(), g = m?.game, sq = Number(el.dataset.sq);
        if (!g?.open || g.type !== 'chess' || g.turn !== 'me' || typing()) break;
        const st = chessStateOf(g), myColor = g.first === 'me' ? 'w' : 'b', moves = chessLegalMoves(st);
        const commitChess = async uci => {
          chessPick = null;
          await api.updateChatMessage(threadId, m.id, {game: {moves: [...g.moves, {by: 'me', uci}]}});
          requestReply();
        };
        if (chessPick?.mid === m.id) {
          if (sq === chessPick.from) { chessPick = null; render(); break; }
          const cands = moves.filter(mv => mv.from === chessPick.from && mv.to === sq);
          if (cands.length === 1) { await commitChess(cands[0].uci); break; }
          if (cands.length > 1) {
            const labels = {q: '后', r: '车', b: '象', n: '马'};
            const d = sheet('兵升变', `<div class="chess-promo-pick">${cands.map(mv => {
              const p = myColor === 'w' ? mv.promo.toUpperCase() : mv.promo;
              return `<button type="button" class="chess-promo-btn" data-promo="${mv.uci}">${chessPieceSVG(p)}<span>${labels[mv.promo] || mv.promo}</span></button>`;
            }).join('')}</div>`);
            d.body.addEventListener('click', async ev => {
              const btnEl = ev.target.closest('[data-promo]');
              if (!btnEl) return;
              d.close();
              await commitChess(btnEl.dataset.promo);
            });
            break;
          }
        }
        if (st.board[sq] && pieceColor(st.board[sq]) === myColor) {
          chessPick = {mid: m.id, from: sq};
          render();
        }
        break;
      }
      case 'board-dock-toggle': {
        const mid = el.dataset.mid;
        if (!mid) break;
        if (dockBoard.open && dockBoard.thread === threadId && dockBoard.mid === mid) {
          dockBoard = {thread: threadId, mid, open: false};
        } else {
          dockBoard = {thread: threadId, mid, open: true};
          stick = true;
        }
        chessPick = null;
        render();
        break;
      }
      case 'board-dock-open': {
        const mid = el.dataset.mid;
        if (!mid) break;
        dockBoard = {thread: threadId, mid, open: true};
        stick = true;
        chessPick = null;
        render();
        break;
      }
      case 'board-dock-close': {
        dockBoard = {thread: threadId, mid: dockBoard.mid, open: false};
        chessPick = null;
        render();
        break;
      }
      case 'board-resign': { const m = find(); if (m?.game?.open && await ctx.confirm('认输？', '这一盘算你输。')) { chessPick = null; await api.updateChatMessage(threadId, m.id, {game: {resigned: 'me'}}); requestReply(); } break; }
      case 'board-again': {
        const g = find()?.game;
        if (!g || !BOARD_TYPES.includes(g.type)) break;
        const nextFirst = g.first === 'me' ? g.them : 'me';
        if (g.type === 'mastermind') {
          if (nextFirst === 'me') await startBoard('mastermind', 'me', {secret: randomMMCode()});
          else mastermindSecretSheet(g.them);
        } else {
          await startBoard(g.type, nextFirst);
        }
        break;
      }
      case 'post-open': { const m = find(); if (m?.post?.id) ctx.openForumPost?.(m.post.id); else if (m) messageMenu(m); break; }
      case 'outfit-open': { const m = find(); if (m) outfitSheet(m); break; }
      case 'web-open': { const m = find(); if (m) webSheet(m); break; }
      case 'web-trace-open': { if (el.dataset.url) ctx.openBrowser?.(el.dataset.url, el.dataset.title || ''); break; }
      case 'book-open': { const m = find(); if (m?.book?.id) ctx.openBook?.(m.book.id); else if (m) messageMenu(m); break; }
      case 'watch-talk': requestReply(); break;
      case 'quote-off': quote = null; render(); break;
      case 're-edit': {
        const text = recalled.get(el.dataset.mid) || '';
        recalled.delete(el.dataset.mid);
        keepDraft(threadId, draftOf(threadId) + text);
        render();
        break;
      }
      case 'message': { const m = find(); if (m) messageMenu(m); break; }
      case 'photo': {
        const m = find(), img = el.querySelector('img');
        if (!m || !img?.src) break;
        await photoViewer(m, img);
        break;
      }
      case 'file': { const m = find(); if (m) showFile(ctx, m); break; }
      case 'packet': { const m = find(); if (m) openPacket(m); break; }
      case 'transfer': { const m = find(); if (m) openTransfer(m); break; }
      case 'gift': { const m = find(); if (m) openGift(m); break; }
      case 'voice': {
        const m = find();
        if (!m) break;
        if (m.voiceDuration) {
          if (voiceText().auto) break;
          if (transcribed.has(m.id)) transcribed.delete(m.id); else transcribed.add(m.id);
          render();
          break;
        }
        if (m.recording) { await playRecording(m); break; }
        stopRecordingPlayback();
        if (!ctx.routeFor(m.from)?.voice) { ctx.notify(`${m.from} 还没有配音`); break; }
        if (el.dataset.state === 'playing') { api.stop(); break; }
        await api.speak(lineOf(m));
        break;
      }
      case 'thread-menu': threadMenu(); break;
      case 'photo-draw': {
        const m = thread.messages.find(x => x.id === el.dataset.mid);
        const paid = /Anlas|花钱/.test(m?.imageNote || '') || api.drawQuote?.().free === false, ask = api.paidPrompt?.();
        if (paid && ask && !await ctx.confirm(ask.title, ask.text)) break;
        api.chatDrawPhoto(threadId, el.dataset.mid, paid).catch(error => ctx.notify(error.message, {error: true}));
        break;
      }
      case 'bring': if (selecting) { selecting = null; render(); } else bringSheet(); break;
      case 'bring-go': {
        const count = selecting.size;
        if (!live) throw Error('在酒馆里打开小手机时才能带进剧情');
        const done = await api.chatBring(threadId, [...selecting]);
        selecting = null;
        ctx.notify(`下一次正文会带上这 ${count} 条消息${done?.replaced ? `（之前选的 ${done.replaced} 条不带了）` : ''}${count > 60 ? '。选得比较多，模型可能抓不住重点，挑关键的几段效果更好；想让正文一直记得手机里聊过的事，可以打开「正文和手机 → 这段聊天 → 一直带着」' : ''}`);
        render();
        break;
      }
      case 'cancel-bring': await api.chatCancelBring?.(); ctx.notify('已取消，这次不带聊天进正文'); render(); break;
      case 'older': showOlder(); break;
      case 'pick-up': case 'pick-down': {
        // Everything from the picked ones to the first (or the latest) message.
        const ids = thread.messages.filter(m => !LINE_KINDS.includes(m.kind)).map(m => m.id), at = ids.map((id, i) => selecting.has(id) ? i : -1).filter(i => i >= 0);
        if (!at.length) break;
        const [from, to] = action === 'pick-up' ? [0, at.at(-1)] : [at[0], ids.length - 1];
        selecting = new Set(ids.slice(from, to + 1));
        render();
        break;
      }
      case 'forward-go': await forwardPicked(); break;
      case 'image-go': await v.busy(el, longImage); break;
      case 'forward-open': { const m = find(); if (m) forwardSheet(m); break; }
      case 'delete-go': {
        const picked = thread.messages.map((m, i) => selecting.has(m.id) ? i : -1).filter(i => i >= 0);
        if (!picked.length) break;
        // The notes between them (拍一拍, 撤回, system lines) go with them.
        const ids = thread.messages.filter((m, i) => selecting.has(m.id) || (LINE_KINDS.includes(m.kind) && i > picked[0] && i < picked.at(-1))).map(m => m.id);
        if (!await ctx.confirm(`删除这 ${selecting.size} 条消息？`, '删掉后聊天记录里就没有了，TA 之后也不会再看到这些。')) break;
        await api.deleteChatMessages(threadId, ids);
        selecting = null;
        ctx.notify(`删除了 ${ids.length} 条消息`);
        render();
        break;
      }
      case 'contact-add': addContact(); break;
      case 'contact-edit': contactDraft = structuredClone(api.getState().chat.contacts.find(c => c.id === el.dataset.id)); mode = 'contact-edit'; render(); break;
      case 'contact-cancel': contactDraft = null; mode = 'list'; render(); break;
      case 'contact-save': {
        contactDraft.name = v.root.querySelector('[data-field=contact-name]').value;
        contactDraft.persona = v.root.querySelector('[data-field=contact-persona]').value;
        api.saveContact(contactDraft);
        contactDraft = null;
        mode = 'list';
        ctx.notify('联系人已保存');
        render();
        break;
      }
      case 'contact-delete':
        if (await ctx.confirm('删除这个联系人？', '和 TA 的聊天记录会保留。')) { api.deleteContact(contactDraft.id); contactDraft = null; mode = 'list'; render(); }
        break;
    }
  });

  v.back = () => {
    if (mode === 'thread' && panel) { panel = null; syncPanel(); return true; }
    if (mode === 'thread' && selecting) { selecting = null; render(); return true; }
    if (mode !== 'list') {
      stopRecordingPlayback();
      // From a chat: its picture flies back down into its row.
      const was = mode === 'thread' ? threadId : null, from = was ? v.root.querySelector('.th-head')?.firstElementChild?.getBoundingClientRect() : null;
      mode = 'list'; threadId = null; selecting = null; quote = null; contactDraft = null;
      Promise.resolve(render()).then(() => { if (from) fly(ctx.win, v.root.querySelector(`.conv[data-conv="${was}"]`)?.firstElementChild, from, {duration: 320, easing: 'bounce'}); });
      return true;
    }
    if (tab !== 'msgs') { tab = 'msgs'; render(); return true; }
    return false;
  };
  // A space event is not an ordinary redraw: close the previous phone synchronously and invalidate every pending drawing.
  function syncSpace() {
    const key = spaceKey();
    if (viewedSpace === key) return false;
    viewedSpace = key; spaceTurn++; epoch++; hitTurn++;
    recordingSheet?.close();
    stopRecordingPlayback();
    ctx.win.clearTimeout(hitTimer); ctx.win.clearTimeout(pace.timer); ctx.win.clearTimeout(autoTimer);
    autoFor = null; pace.thread = null; pace.queue = []; pace.hidden.clear(); pace.timer = 0;
    mode = 'list'; tab = 'msgs'; threadId = thread = null; selecting = quote = panel = contactDraft = null;
    search = ''; searching = false; hits = jump = null; knownThreads = []; unreadTotal = freshMoments = 0;
    drawn.thread = null; older = unreadMark = null; unseen = 0; farUp = false; poppedReact = null; left = null; rowCache.clear(); searchStatuses.clear(); photoURLs.clear(); bubbleURLs.clear(); petsLayer.detach(); moments.dispose(); moments.only('');
    watchMessageList(null); v.root.classList.remove('chat-mode'); v.draw('');
    for (const d of [...dialogs]) d.close();
    return true;
  }
  const stopSpace = api.subscribe?.(event => {
    if (!v.disposed && ['space', 'partition', 'settings'].includes(event.type) && syncSpace()) Promise.resolve(render()).catch(error => ctx.notify(error.message));
  });
  v.leave = () => { recordingSheet?.close(); stopRecordingPlayback(); petsLayer.detach(); };
  v.refresh = () => render();
  v.onAvatars = () => render();
  v.openThread = open;
  /** The chat on screen (null on the lists). */
  v.showing = () => mode === 'thread' ? threadId : null;
  v.onChat = event => {
    if (event.threadId) {
      if (event.searchStatus) searchStatuses.set(event.threadId, event.searchStatus);
      else if (event.typing === false || event.incoming) searchStatuses.delete(event.threadId);
    }
    settingsPaint?.();
    if (mode === 'list' && tab !== 'moments') return event.typing !== undefined && !event.incoming ? undefined : render();
    if (mode === 'thread' && (!event.threadId || event.threadId === threadId)) {
      // The typing dots alone: drawn from the chat in hand, unless a read is on its way (it draws them too).
      const dots = event.typing !== undefined && !event.incoming && event.threadId === threadId;
      if (dots && reading) return;
      return render(dots);
    }
  };
  v.onPlayback = () => { if (mode === 'thread') paintVoices(); };
  v.onMoments = () => { if (mode === 'list') render(); };
  /** 动态, from the tavern page's 动态小窗. */
  v.showMoments = () => { mode = 'list'; tab = 'moments'; threadId = null; search = ''; moments.only(''); v.root.scrollTop = 0; render(); };
  const dispose = v.dispose;
  v.dispose = () => { watchMessageList(null); recordingSheet?.close(); stopRecordingPlayback(); conversationSwipe?.dispose(); stopSpace?.(); ctx.win.clearTimeout(hitTimer); ctx.win.clearTimeout(autoTimer); ctx.win.clearTimeout(pace.timer); moments.dispose(); photoURLs.dispose(); bubbleURLs.dispose(); dispose(); };
  render();
  return v;
}

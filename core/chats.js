// Phone chat history, kept in this browser (IndexedDB) and scoped to the tavern account like the other local data.
// Thread: {id, type:'dm'|'group', name, members:[name], unread, createdAt, updatedAt, messages:[Message]}
// Message: {id, from:'me'|name, kind, text, at, quote?:{from,text}} plus, by kind:
//   voice: translation, emotion · photo: photoId? (none when a contact describes a photo in words), imageTags? (to draw
//         it), imageState?: 'waiting'|'done'|'failed', imageNote?
//   redpacket: amount, state:'sent'|'opened', openedBy? · transfer: amount, state:'sent'|'accepted'|'returned'
//   location: text = place, detail = address · pat: target (who was patted) · dice: text = 1..6
//   notice: text = what `from` did, with {对方} standing for `target` · recall: a withdrawn message · system: app notes
//   gift: gift:{name, emoji, price}, state:'sent'|'accepted'|'returned', openedBy? (a present; price 0 when a character sends it)
//   call: dir:'in'|'out' (from is who called), state:'answered'|'missed'|'declined'|'cancelled', duration (seconds),
//         lines:[{from, text, translation, emotion}] what was said, voicemail:[{text, translation, emotion}] a missed call's message
// list() returns threads without their messages, plus the last message for previews, pinned threads first.
// A thread can be pinned (置顶) or muted (免打扰: its unread messages do not count toward the app's badge).
// friend (删好友, private chats only): {by:'me'|'them', at, requests:[{text, at}]} — by 'me': the user deleted the contact
// (the chat is put away; what the contact sends meanwhile waits as 好友申请 in requests); by 'them': the contact deleted
// the user (the user's messages are refused until a 好友申请 is accepted). refused: when the user last turned down a 好友申请.
// blocked (黑名单, private chats only): {at, held:[{kind, text, at}], requests:[{text, at}], refused} — the user blocked the
// contact: what they send meanwhile is held (拦截记录, never in the chat), a 好友申请 waits in requests; the chat stays.
// streak (聊天火花): days in a row, up to today or yesterday, on which both the user and the other side wrote.
// alts (重新回复的几个版本, the last round only): {after: the user's message the round answers ('' at the start), versions:
// [[Message]], shown: which one is in messages}. Any message added after it, or that message deleted, ends them.
// watch (旁观群, group chats only, 0.9.35): the user is not in the group — its members talk among themselves and the user
// only looks on (nothing can be sent there). Made by the user, or by a contact (「[建群]」 without the user).
//   post (0.9.35): a forum post shared — post:{id ('' when it is not on the forum), title, author, text}
//   outfit (0.9.35): clothes from the 衣柜 shown — outfit:{name, text, owner ('me' or whose 衣柜), photoId?}
//   letter (0.9.36, 慢递信件): letter:{text, arriveAt (when it reaches the other side), opened, answered}
//   pat: suffix (0.9.36, 拍一拍后缀) — the patted one's own words after it, as they were then.
// notice (0.9.36, groups): 群公告 {text, by, at}; nicks: 群昵称 {name ('me' the user): nickname}.
// post (0.9.36, private chats): letters on their way to the user — [{id, from, text, sentAt, arriveAt}], put in the chat
// as a letter when they arrive.
import {connectionLost, lostError, breath, IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from './idb.js';
import {cleanBoard, BOARDS, BOARD_TYPES} from './board.js';
import {normalizeWebPage, normalizeSearchTrace} from './web-share.js';

export const CHAT_STORE_LIMITS = Object.freeze({messages: 100000, hotMessages: 1000, archiveChunk: 500, text: 4000, members: 20, fileText: 30000, versions: 10, held: 50});
export const MUTE_DURATIONS = Object.freeze({'600000': '10 分钟', '3600000': '1 小时', '43200000': '12 小时', '86400000': '1 天', '0': '解除'});
export const cleanSilenced = (value, members) => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {}).filter(([n, until]) => members.includes(n) && Number.isFinite(until) && until > 0));
export const canGroupSpeak = (thread, name, now = Date.now()) => thread.type !== 'group' || (!thread.left && (name === 'me' || ((thread.crowd === true ? Boolean(String(name || '').trim()) : thread.members.includes(name)) && !(thread.silenced?.[name] > now))));
/** A chat's last round: the contacts' messages after the user's last one (after: that message's id, '' at the start). */
export function lastRound(messages) {
  const list = Array.isArray(messages) ? messages : [], at = list.findLastIndex(m => m.from === 'me' && m.kind !== 'system');
  return {after: at >= 0 ? String(list[at].id) : '', round: list.slice(at + 1).filter(m => m.from !== 'me')};
}
const KINDS = ['text', 'voice', 'photo', 'sticker', 'system', 'redpacket', 'transfer', 'location', 'pat', 'dice', 'notice', 'recall', 'call', 'gift', 'song', 'file', 'forward', 'game', 'post', 'outfit', 'book', 'letter', 'web'];
/** 消息回应 (0.9.34): the emoji one can put on a message, one each person (the user's and the contacts'). */
export const REACTIONS = Object.freeze(['❤️', '😂', '👍', '😮', '😢', '🎉']);
const EMOJI = /\p{Extended_Pictographic}/u;
/** One emoji (with its joiners and skin tones), or '' when the text holds none. */
export const oneEmoji = value => {
  const text = String(value ?? '').trim();
  if (!EMOJI.test(text)) return '';
  const seg = globalThis.Intl?.Segmenter ? [...new Intl.Segmenter('zh', {granularity: 'grapheme'}).segment(text)].map(s => s.segment) : [...text];
  return (seg.find(s => EMOJI.test(s)) || '').slice(0, 16);
};
/** A message's reactions: [{from, emoji}], one a person (the last counts), at most 20. */
export function cleanReactions(list) {
  const by = new Map();
  for (const r of Array.isArray(list) ? list : []) { const from = clip(r?.from, 40).trim(), emoji = oneEmoji(r?.emoji); if (from && emoji) { by.delete(from); by.set(from, emoji); } }
  return [...by].slice(-20).map(([from, emoji]) => ({from, emoji}));
}
// 群游戏 (0.9.34): a card in a group chat, its state kept with it.
//   vote:  {type, question, options [2–6], votes [{from, option (index), why}], open}
//   truth: {type, pool [names, 'me' the user], target, choice '' | '真心话' | '大冒险'}
//   chain: {type, mode 'idiom' | 'story', entries [{from, text}], open, loser}
// 小游戏对战 (0.9.35, private chats): 井字棋 'ttt' and 五子棋 'gomoku' (core/board.js) — {type, them, first, moves [{by, at}],
// resigned} kept, turn, winner, line and open worked out from them.
export const GAME_LIMITS = Object.freeze({options: 6, option: 30, question: 80, why: 60, entries: 60, entry: 120, pool: 30});
export const CHAIN_MODES = Object.freeze({idiom: '成语接龙', story: '故事接龙'});
export function cleanGame(g) {
  const type = String(g?.type || '');
  if (BOARD_TYPES.includes(type)) return cleanBoard(g, fail);
  if (type === 'vote') {
    const options = (Array.isArray(g.options) ? g.options : []).map(o => clip(o, GAME_LIMITS.option).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, GAME_LIMITS.options);
    const question = clip(g.question, GAME_LIMITS.question).replace(/\s+/g, ' ').trim();
    if (!question) throw fail('投票要有一个问题');
    if (options.length < 2) throw fail('投票至少要两个选项');
    const by = new Map();
    for (const v of Array.isArray(g.votes) ? g.votes : []) { const from = clip(v?.from, 40).trim(), option = Math.round(Number(v?.option)); if (from && option >= 0 && option < options.length) { by.delete(from); by.set(from, {from, option, why: clip(v.why, GAME_LIMITS.why).trim()}); } }
    return {type, question, options, votes: [...by.values()], open: g.open !== false};
  }
  if (type === 'truth') {
    const pool = [...new Set((Array.isArray(g.pool) ? g.pool : []).map(n => clip(n, 40).trim()).filter(Boolean))].slice(0, GAME_LIMITS.pool);
    const target = clip(g.target, 40).trim();
    if (!pool.length || !pool.includes(target)) throw fail('转盘没有转到人');
    return {type, pool, target, choice: ['真心话', '大冒险'].includes(g.choice) ? g.choice : ''};
  }
  if (type === 'chain') {
    const entries = (Array.isArray(g.entries) ? g.entries : []).map(e => ({from: clip(e?.from, 40).trim(), text: clip(e?.text, GAME_LIMITS.entry).replace(/\s+/g, ' ').trim()})).filter(e => e.from && e.text).slice(0, GAME_LIMITS.entries);
    if (!entries.length) throw fail('接龙要有第一句');
    return {type, mode: g.mode === 'story' ? 'story' : 'idiom', entries, open: g.open !== false && entries.length < GAME_LIMITS.entries, loser: clip(g.loser, 40).trim()};
  }
  throw fail('不认识的群游戏');
}
/** What a game card is called (its text, for previews and search). */
export function gameTitle(g) {
  if (g.type === 'vote') return `投票：${g.question}`;
  if (g.type === 'truth') return `真心话大冒险：转到了${g.target === 'me' ? '你' : g.target}`;
  if (BOARD_TYPES.includes(g.type)) return `${BOARDS[g.type].name}：${g.winner === 'draw' ? '平局' : g.winner === 'me' ? '你赢了' : g.winner ? `${g.winner}赢了` : g.turn === 'me' ? '轮到你' : `轮到${g.them}`}`;
  return `${CHAIN_MODES[g.mode]}：${g.entries[0]?.text || ''}`;
}
/** 合并转发 (0.9.33): at most this many messages in one record, each this long. */
export const FORWARD_LIMITS = Object.freeze({items: 80, text: 500, title: 60});
/** A forum post or clothes shown in a chat (0.9.35): how long each part may be. note: what the one who shared it said. */
export const SHARE_LIMITS = Object.freeze({title: 60, text: 600, note: 200});
/** 慢递信件 (0.9.36): how long a letter may be; 群公告 and 群昵称. */
export const LETTER_LIMITS = Object.freeze({text: 3000, post: 10});
export const GROUP_LIMITS = Object.freeze({notice: 300, nick: 16, scene: 300});
const timeOf = v => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0;
/** A group's 群公告, checked; null when there is none. */
export function cleanNotice(n) {
  const text = clip(n?.text, GROUP_LIMITS.notice).trim();
  return text ? {text, by: clip(n.by, 40).trim() || 'me', at: timeOf(n.at)} : null;
}
/** A group's 群昵称: {name: nickname}, the empty ones and the same as the name left out. */
export function cleanNicks(value) {
  const out = {};
  for (const [who, nick] of Object.entries(value && typeof value === 'object' ? value : {}).slice(0, 40)) {
    const name = clip(who, 40).trim(), n = clip(nick, GROUP_LIMITS.nick).replace(/\s+/g, ' ').trim();
    if (name && n && n !== name) out[name] = n;
  }
  return out;
}
/** Letters on their way to the user (a private chat's post), checked. */
export function cleanPost(list) {
  return (Array.isArray(list) ? list : []).filter(l => l && String(l.text ?? '').trim()).slice(0, LETTER_LIMITS.post)
    .map(l => ({id: clip(l.id, 64) || Math.random().toString(36).slice(2, 10), from: clip(l.from, 40).trim(), text: clip(l.text, LETTER_LIMITS.text).trim(), sentAt: timeOf(l.sentAt), arriveAt: timeOf(l.arriveAt)}))
    .filter(l => l.from);
}
const CALL_STATES = ['answered', 'missed', 'declined', 'cancelled'];
const spoken = (list, max, withFrom) => (Array.isArray(list) ? list : []).slice(-max).filter(l => l && String(l.text || l.translation || '').trim()).map(l => ({...(withFrom ? {from: clip(l.from, 40).trim() || 'me'} : {}), text: clip(l.text || l.translation, 1000), translation: clip(l.translation || l.text, 1000), emotion: clip(l.emotion || 'calm', 100), ...(Number.isFinite(l.at) && l.at > 0 ? {at: l.at} : {})}));
const STATES = {redpacket: ['sent', 'opened'], transfer: ['sent', 'accepted', 'returned'], gift: ['sent', 'accepted', 'returned']};
/** The messages that can be edited: their words; a photo keeps its picture. */
export const EDITABLE_KINDS = Object.freeze(['text', 'voice', 'photo', 'web']);
const requestsOf = list => (Array.isArray(list) ? list : []).filter(r => r && String(r.text || '').trim()).slice(-10).map(r => ({text: clip(r.text, 300).trim(), at: Number.isFinite(r.at) ? r.at : 0}));
export const FRIEND_REASON_LIMIT = 200;
export const RECORDING_LIMITS = Object.freeze({seconds: 60, bytes: 2 * 1024 * 1024});
const RECORDING_FORMATS = new Map([['audio/webm', 'webm'], ['audio/mp4', 'm4a'], ['audio/ogg', 'ogg'], ['audio/wav', 'wav']]);
export const recordingFormat = type => RECORDING_FORMATS.get(String(type || '').split(';')[0].toLowerCase()) || '';
const refusedOf = ({refused, reason}) => Number.isFinite(refused) && refused > 0
  ? {refused, ...(String(reason || '').trim() ? {reason: clip(reason, FRIEND_REASON_LIMIT).trim()} : {})} : {};
/** A private chat's 删好友 state, checked; null when there is none. */
export function cleanFriend(f) {
  if (!f || typeof f !== 'object' || !['me', 'them'].includes(f.by)) return null;
  return {by: f.by, at: Number.isFinite(f.at) ? f.at : 0, requests: requestsOf(f.requests), ...refusedOf(f)};
}
/** A private chat's 黑名单 state, checked; null when there is none. */
export function cleanBlocked(b) {
  if (!b || typeof b !== 'object') return null;
  const held = (Array.isArray(b.held) ? b.held : []).filter(h => h && String(h.text || '').trim()).slice(-CHAT_STORE_LIMITS.held)
    .map(h => ({kind: clip(h.kind, 20).trim() || 'text', text: clip(h.text, 500).trim(), at: Number.isFinite(h.at) ? h.at : 0}));
  return {at: Number.isFinite(b.at) ? b.at : 0, held, requests: requestsOf(b.requests), ...refusedOf(b)};
}
/** The words a search looks through in a message. */
export function messageWords(m) {
  switch (m?.kind) {
    case 'text': case 'photo': case 'sticker': case 'redpacket': case 'transfer': return m.text || '';
    case 'voice': return [m.text, m.translation].filter(Boolean).join(' ');
    case 'location': return [m.text, m.detail].filter(Boolean).join(' ');
    case 'gift': return m.gift?.name || '';
    case 'song': return [m.song?.title, m.song?.artist].filter(Boolean).join(' ');
    case 'file': return m.name || '';
    case 'call': return [...(m.lines || []), ...(m.voicemail || [])].map(l => l.translation || l.text || '').join(' ');
    case 'forward': return [m.title, ...(m.items || []).map(i => i.text)].filter(Boolean).join(' ');
    case 'game': return [m.text, ...(m.game?.options || []), ...(m.game?.entries || []).map(e => e.text)].filter(Boolean).join(' ');
    case 'post': return [m.post?.title, m.post?.author, m.post?.text, m.post?.note].filter(Boolean).join(' ');
    case 'outfit': return [m.outfit?.name, m.outfit?.text, m.outfit?.note].filter(Boolean).join(' ');
    case 'web': return [m.page?.title, m.page?.site, m.page?.note, m.page?.summary].filter(Boolean).join(' ');
    case 'book': return [m.book?.title, m.book?.subtitle].filter(Boolean).join(' ');
    case 'letter': return m.letter?.text || '';
    default: return '';
  }
}
/**
 * The messages whose words hold what is asked, in any case, the newest first: {hits: [{thread, id, from, at, before,
 * hit, after}] (at most limit, with the words around the find), total}.
 */
export function searchThreads(threads, query, {limit = 60, around = 16, tail = 44} = {}) {
  const q = String(query ?? '').trim().toLowerCase(), found = [];
  if (!q) return {hits: [], total: 0};
  for (const t of threads) for (const m of t.messages || []) {
    const words = messageWords(m), at = words.toLowerCase().indexOf(q);
    if (at >= 0) found.push({t, m, words, at});
  }
  found.sort((a, b) => b.m.at - a.m.at);
  return {total: found.length, hits: found.slice(0, limit).map(({t, m, words, at}) => {
    const from = Math.max(0, at - around), end = at + q.length;
    return {thread: t.id, id: m.id, from: m.from, at: m.at, ...(m.storyTime ? {storyTime: m.storyTime} : {}), before: (from ? '…' : '') + words.slice(from, at), hit: words.slice(at, end), after: words.slice(end, end + tail)};
  })};
}
/**
 * A message as one line of a forwarded record (合并转发): its words, and what it is when it is not words alone. The one
 * who sent it is the record's from, not part of this.
 */
export function forwardLine(m) {
  switch (m?.kind) {
    case 'voice': return `[语音] ${m.translation || m.text || ''}`;
    case 'photo': return `[图片]${m.text ? ' ' + m.text : ''}`;
    case 'sticker': return `[表情包] ${m.text || ''}`;
    case 'redpacket': return `[红包] ${m.text || '恭喜发财，大吉大利'}`;
    case 'transfer': return `[转账 ¥${m.amount}]${m.text ? ' ' + m.text : ''}`;
    case 'gift': return `[礼物] ${m.gift?.name || ''}${m.text ? ' ' + m.text : ''}`;
    case 'location': return `[位置] ${m.text || ''}${m.detail ? '（' + m.detail + '）' : ''}`;
    case 'song': return `[音乐] ${m.song?.title || ''}${m.song?.artist ? ' - ' + m.song.artist : ''}${m.text ? ' ' + m.text : ''}`;
    case 'file': return `[文件] ${m.name || ''}`;
    case 'dice': return `[骰子] ${m.text} 点`;
    case 'call': return '[语音通话]';
    case 'forward': return `[聊天记录] ${m.title || ''}`;
    case 'game': return `[${BOARD_TYPES.includes(m.game?.type) ? '小游戏' : '群游戏'}] ${m.text || ''}`;
    case 'post': return `[帖子] ${m.post?.title || String(m.post?.text || '').slice(0, 30)}${m.post?.note ? ' ' + m.post.note : ''}`;
    case 'outfit': return `[穿搭] ${m.outfit?.name || ''}${m.outfit?.note ? ' ' + m.outfit.note : ''}`;
    case 'web': return `[${m.page?.mediaKind === 'video' ? '视频' : '网页'}] ${m.page?.title || m.page?.site || ''}${m.page?.note ? ' ' + m.page.note : ''}`;
    case 'book': return `[绘本] ${m.book?.title || ''}`;
    case 'letter': return `[信] ${String(m.letter?.text || '').slice(0, 60)}`;
    default: return m?.text || '';
  }
}
/** Money as a string with two decimals, 0.01 to 200000; null when the value is not an amount. */
export function money(value) {
  const n = Math.round(Number(String(value ?? '').replace(/[¥￥,，\s元]/g, '')) * 100) / 100;
  return Number.isFinite(n) && n >= 0.01 && n <= 200000 ? n.toFixed(2) : null;
}
const received = (row, key) => !!key && (row.phoneReceipts || []).includes(key);
const receive = (row, key) => { if (key) row.phoneReceipts = [...(row.phoneReceipts || []), String(key).slice(0, 600)].slice(-500); };
const fail = (message, code = 'INVALID') => Object.assign(new Error(message), {code});
const clip = (value, max) => String(value ?? '').slice(0, max);

function cleanMessage(m, id, at) {
  if (!m || typeof m !== 'object') throw fail('消息格式无效');
  const kind = KINDS.includes(m.kind) ? m.kind : 'text';
  const from = clip(m.from, 40).trim();
  if (!from) throw fail('消息缺少发送人');
  const out = {id, from, kind, text: clip(m.text, CHAT_STORE_LIMITS.text), at};
  if (Number.isFinite(m.updatedAt) && m.updatedAt > 0) out.updatedAt = m.updatedAt;
  if (kind === 'voice') {
    out.translation = clip(m.translation, CHAT_STORE_LIMITS.text);
    out.emotion = clip(m.emotion, 100);
    if (from === 'me' && /^[\w-]{1,80}$/.test(m.recording?.id || '')) {
      out.recording = {id:m.recording.id, duration:Math.min(RECORDING_LIMITS.seconds, Math.max(1, Math.ceil(Number(m.recording.duration) || 1)))};
    } else if (from === 'me' && m.voiceDuration !== undefined) {
      if (!Number.isInteger(m.voiceDuration) || m.voiceDuration < 1 || m.voiceDuration > RECORDING_LIMITS.seconds) throw fail('请填写 1 到 60 秒的整数');
      out.voiceDuration = m.voiceDuration;
    }
  }
  if (kind === 'photo' && m.photoId) out.photoId = clip(m.photoId, 512);
  if (kind === 'photo' && m.imageTags) out.imageTags = clip(m.imageTags, 6000);
  if (kind === 'photo' && Array.isArray(m.imageVersions)) out.imageVersions = [...new Set(m.imageVersions.filter(x => typeof x === 'string' && x).map(x => clip(x, 512)))].slice(-100);
  if (kind === 'photo' && ['waiting', 'done', 'failed'].includes(m.imageState)) out.imageState = m.imageState;
  if (kind === 'photo' && m.imageNote) out.imageNote = clip(m.imageNote, 200);
  if (kind === 'gift') {
    const g = m.gift && typeof m.gift === 'object' ? m.gift : {};
    out.gift = {name: clip(g.name, 20).trim(), emoji: [...clip(g.emoji, 16).trim()].slice(0, 2).join('') || '🎁', price: Math.max(0, Math.min(99999, Math.round(Number(g.price) * 100) / 100 || 0))};
    if (!out.gift.name) throw fail('礼物缺少名字');
  }
  if (STATES[kind]) {
    if (kind !== 'gift') { out.amount = money(m.amount); if (!out.amount) throw fail('金额无效'); }
    out.state = STATES[kind].includes(m.state) ? m.state : 'sent';
    if (m.openedBy) out.openedBy = clip(m.openedBy, 40);
  }
  if (kind === 'location') out.detail = clip(m.detail, 200);
  // A document the user sent: its name and the words in it (what the contact reads); the file itself is not kept.
  if (kind === 'file') {
    out.name = clip(m.name, 120).trim(); out.size = Math.max(0, Math.round(Number(m.size) || 0)); out.fileText = clip(m.fileText, CHAT_STORE_LIMITS.fileText);
    if (!out.name) throw fail('文件缺少名字');
    if (!out.fileText.trim()) throw fail('文件里没有能读的文字');
  }
  // A song shared: what it is (played from the 歌单 or the user's music sources when tapped).
  if (kind === 'song') { const s = m.song && typeof m.song === 'object' ? m.song : {}; out.song = {title: clip(s.title, 120).trim(), artist: clip(s.artist, 120).trim(), ...(s.draft ? {draft: clip(s.draft, 200)} : {})}; if (!out.song.title) throw fail('歌曲缺少名字'); }
  // A sticker keeps its address, so it still shows after it leaves the collection; a role's own (表情包 drawn for them,
  // 0.9.33) is a photo of the album.
  if (kind === 'sticker') { out.text = clip(m.text, 20); out.url = /^https?:\/\//i.test(String(m.url || '')) ? clip(m.url, 2000) : ''; if (m.photoId) out.photoId = clip(m.photoId, 512); }
  // 合并转发: a record of messages from another chat — its title and the lines, each who said it and what.
  if (kind === 'forward') {
    out.title = clip(m.title, FORWARD_LIMITS.title).trim() || '聊天记录';
    out.items = (Array.isArray(m.items) ? m.items : []).filter(i => i && String(i.text ?? '').trim()).slice(0, FORWARD_LIMITS.items).map(i => ({from: clip(i.from, 40).trim() || '？', text: clip(i.text, FORWARD_LIMITS.text).trim()}));
    if (!out.items.length) throw fail('转发的聊天记录是空的');
    out.text = out.title;
  }
  if (kind === 'pat' || kind === 'notice') out.target = clip(m.target, 40).trim() || 'me';
  // 拍一拍后缀: the patted one's own words, kept with the pat as they were.
  if (kind === 'pat' && String(m.suffix ?? '').trim()) out.suffix = clip(m.suffix, 20).trim();
  // 慢递信件: the words, when it reaches the other side, opened (a letter that came), answered (a letter of the user's).
  if (kind === 'letter') {
    const l = m.letter && typeof m.letter === 'object' ? m.letter : {};
    out.letter = {text: clip(l.text, LETTER_LIMITS.text).trim(), arriveAt: timeOf(l.arriveAt), opened: l.opened === true, answered: l.answered === true};
    if (!out.letter.text) throw fail('信是空的');
    out.text = out.letter.text.slice(0, 30);
  }
  if (kind === 'dice') out.text = String(Math.min(6, Math.max(1, Math.round(Number(m.text)) || 1)));
  // A contact's recall keeps what they said (said): the user may peek at it; what they are told is that it was not seen.
  if (kind === 'recall') { out.text = ''; if (from !== 'me' && String(m.said ?? '').trim()) out.said = clip(m.said, 1000).trim(); }
  if (kind === 'game') { out.game = cleanGame(m.game); out.text = gameTitle(out.game); }
  // 论坛 × 聊天: a post shared (its id links back to it on the forum while it is there).
  if (kind === 'post') {
    const s = m.post && typeof m.post === 'object' ? m.post : {};
    out.post = {id: clip(s.id, 512).trim(), title: clip(s.title, SHARE_LIMITS.title).trim(), author: clip(s.author, 40).trim(), text: clip(s.text, SHARE_LIMITS.text).trim(), ...(String(s.note ?? '').trim() ? {note: clip(s.note, SHARE_LIMITS.note).trim()} : {})};
    if (!out.post.title && !out.post.text) throw fail('分享的帖子是空的');
    out.text = out.post.title || out.post.text.slice(0, 30);
  }
  // 衣柜 × 聊天: clothes shown (whose 衣柜 they are from: 'me', or the one they were put together for).
  if (kind === 'outfit') {
    const s = m.outfit && typeof m.outfit === 'object' ? m.outfit : {};
    out.outfit = {name: clip(s.name, 40).trim() || '一身衣服', text: clip(s.text, SHARE_LIMITS.text).trim(), owner: clip(s.owner, 80).trim() || 'me', ...(s.photoId ? {photoId: clip(s.photoId, 512)} : {}), ...(String(s.note ?? '').trim() ? {note: clip(s.note, SHARE_LIMITS.note).trim()} : {})};
    if (!out.outfit.text) throw fail('这身衣服还没有描述');
    out.text = out.outfit.name;
  }
  if (kind === 'web') {
    out.page = normalizeWebPage(m.page);
    if (!out.page) throw fail('网页网址无效');
    out.text = out.page.note || out.page.title || out.page.site;
  }
  // 绘本 × 聊天 (0.9.40): a picture book sent to be read (its words go with it; its id opens it in the 绘本 App while it is there).
  if (kind === 'book') {
    const s = m.book && typeof m.book === 'object' ? m.book : {};
    out.book = {id: clip(s.id, 80).trim(), title: clip(s.title, 40).trim(), subtitle: clip(s.subtitle, 60).trim(), theme: clip(s.theme, 20).trim(), spreads: Math.max(0, Math.min(999, Math.round(Number(s.spreads) || 0))), coverId: clip(s.coverId, 512).trim(), text: clip(s.text, 3000).trim()};
    if (!out.book.title) throw fail('分享的绘本是空的');
    out.text = `《${out.book.title}》`;
  }
  // 消息回应: the emoji people put on it.
  if (Array.isArray(m.reactions) && !['system', 'notice', 'pat', 'recall'].includes(kind)) { const reactions = cleanReactions(m.reactions); if (reactions.length) out.reactions = reactions; }
  if (kind === 'call') {
    out.dir = m.dir === 'out' ? 'out' : 'in';
    out.state = CALL_STATES.includes(m.state) ? m.state : 'missed';
    out.duration = Math.max(0, Math.min(86400, Math.round(Number(m.duration) || 0)));
    out.lines = spoken(m.lines, 80, true);
    out.voicemail = spoken(m.voicemail, 4, false);
  }
  if (m.readingPage && kind === 'photo') out.readingPage = clip(m.readingPage, 300);
  if (m.quote?.text && ['text', 'voice'].includes(kind)) out.quote = {from: clip(m.quote.from, 40), text: clip(m.quote.text, 200)};
  // Sent by a story reply (正文联动手机): which reply (chat|message) and which version of it.
  if (typeof m.story === 'string' && m.story) { out.story = clip(m.story, 300); out.storyVer = clip(m.storyVer, 40); }
  if (Number.isInteger(m.storyFloor) && m.storyFloor >= 0) out.storyFloor = m.storyFloor;
  if (typeof m.storyTime === 'string' && m.storyTime.trim()) out.storyTime = clip(m.storyTime.trim(), 48);
  if (out.story && out.kind === 'text' && typeof m.storyReceipt === 'string' && m.storyReceipt.startsWith('phone:')) out.storyReceipt = clip(m.storyReceipt,600);
  if (m.searchTrace && from !== 'me') {
    const trace = normalizeSearchTrace(m.searchTrace);
    if (trace) out.searchTrace = trace;
  }
  const textless = ['photo', 'system', 'redpacket', 'transfer', 'pat', 'dice', 'recall', 'call', 'gift', 'file'];
  if (!out.recording && !textless.includes(kind) && !out.text.trim()) throw fail('消息内容为空');
  return out;
}
/** A chat's 重新回复 versions, checked (a message that does not hold is left out); null when fewer than two are left. */
function cleanAlts(a, makeId) {
  if (!a || typeof a !== 'object' || !Array.isArray(a.versions)) return null;
  const versions = a.versions.slice(-CHAT_STORE_LIMITS.versions).map(list => (Array.isArray(list) ? list : []).slice(0, 100).flatMap(m => {
    try { return [cleanMessage(m, clip(m?.id || makeId(), 512), Number.isFinite(m?.at) ? m.at : 0)]; } catch { return []; }
  }));
  if (versions.length < 2) return null;
  return {after: clip(a.after, 512), versions, shown: Math.max(0, Math.min(versions.length - 1, Math.round(Number(a.shown)) || 0))};
}

// Private lookup keys: one-time backfill on schema upgrade, then maintained with every thread write.
// JSON tuple keys keep accounts and arbitrary photo/story IDs distinct without delimiter assumptions.
function msgPhotoIds(m) {
  const out = [];
  if (!m || typeof m !== 'object') return out;
  if (m.kind === 'web') {
    for (const id of [m.page?.coverId, m.page?.screenshotId]) if (typeof id === 'string' && id) out.push(id);
  } else if (m.kind === 'photo') {
    for (const id of [m.photoId, ...(Array.isArray(m.imageVersions) ? m.imageVersions : [])]) if (typeof id === 'string' && id) out.push(id);
  } else if (m.kind === 'sticker') {
    if (typeof m.photoId === 'string' && m.photoId) out.push(m.photoId);
  } else if (m.kind === 'outfit') {
    if (typeof m.outfit?.photoId === 'string' && m.outfit.photoId) out.push(m.outfit.photoId);
  } else if (m.kind === 'book') {
    if (typeof m.book?.coverId === 'string' && m.book.coverId) out.push(m.book.coverId);
  }
  return out;
}
function utcDayOf(at) {
  const d = new Date(at);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}
function indexedThread(row) {
  const photos = new Set(), stories = new Set();
  for (const list of [row.messages, ...(Array.isArray(row.alts?.versions) ? row.alts.versions : [])]) for (const m of Array.isArray(list) ? list : []) {
    for (const id of msgPhotoIds(m)) photos.add(id);
  }
  for (const m of Array.isArray(row.messages) ? row.messages : []) if (typeof m?.story === 'string' && m.story) stories.add(m.story);
  for (const id of Array.isArray(row._archivedPhotoRefs) ? row._archivedPhotoRefs : []) if (typeof id === 'string' && id) photos.add(id);
  for (const st of Array.isArray(row._archivedStoryRefs) ? row._archivedStoryRefs : []) if (typeof st === 'string' && st) stories.add(st);
  row._photoRefs = [...photos].map(id => JSON.stringify([row.scope, id]));
  row._storyRefs = [...stories].map(id => JSON.stringify([row.scope, id]));
  return row;
}
function collectMessageMeta(messages, {recSet, photoSet, storySet, mineDays, theirsDays, lastRef}) {
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m?.recording?.id) recSet.add(m.recording.id);
    for (const id of msgPhotoIds(m)) photoSet.add(id);
    if (typeof m?.story === 'string' && m.story) storySet.add(m.story);
    if (m?.kind !== 'system' && lastRef) lastRef.value = m;
    if (mineDays && theirsDays && !['system', 'notice', 'recall'].includes(m?.kind) && Number.isFinite(m?.at)) {
      (m.from === 'me' ? mineDays : theirsDays).add(utcDayOf(m.at));
    }
  }
}
function recomputeArchiveMeta(row, chunks) {
  const recSet = new Set(), photoSet = new Set(), storySet = new Set();
  const mineDays = new Set(), theirsDays = new Set();
  const lastRef = {value: null};
  let count = 0, maxSeq = -1;
  for (const ch of chunks) {
    if (!Array.isArray(ch?.messages) || !ch.messages.length) continue;
    count += ch.messages.length;
    if (Number.isInteger(ch.seq) && ch.seq > maxSeq) maxSeq = ch.seq;
    collectMessageMeta(ch.messages, {recSet, photoSet, storySet, mineDays, theirsDays, lastRef});
  }
  if (count > 0) {
    row._archivedCount = count;
    row._archiveSeq = Math.max(Number.isInteger(row._archiveSeq) ? row._archiveSeq : 0, maxSeq + 1);
    if (recSet.size) row._archivedRecordings = [...recSet]; else delete row._archivedRecordings;
    if (photoSet.size) row._archivedPhotoRefs = [...photoSet]; else delete row._archivedPhotoRefs;
    if (storySet.size) row._archivedStoryRefs = [...storySet]; else delete row._archivedStoryRefs;
    if (lastRef.value) row._archivedLast = structuredClone(lastRef.value); else delete row._archivedLast;
    const mDays = [...mineDays].sort((a, b) => b - a).slice(0, 60);
    const tDays = [...theirsDays].sort((a, b) => b - a).slice(0, 60);
    if (mDays.length || tDays.length) row._archivedStreakDays = {mine: mDays, theirs: tDays}; else delete row._archivedStreakDays;
  } else {
    delete row._archivedCount;
    delete row._archiveSeq;
    delete row._archivedRecordings;
    delete row._archivedPhotoRefs;
    delete row._archivedStoryRefs;
    delete row._archivedLast;
    delete row._archivedStreakDays;
  }
}
function stripInternal(row) {
  const {scope, _photoRefs, _storyRefs, _archivedCount, _archiveSeq, _archivedRecordings, _archivedPhotoRefs, _archivedStoryRefs, _archivedLast, _archivedStreakDays, ...rest} = row;
  return rest;
}

// Where the pages of a browser see that one of them wrote (a page with no storage of its own: only itself).
const pageStorage = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const REVISIONS = new Map();

export class ChatStore {
  #scope; #factory; #now; #id; #storage; #openTimeoutMs; #txTimeoutMs; #db = null; #opening = null; #closed = false; #madeAt = 0;
  // What the list shows of each thread, id → summary. Reading it from the store means reading every message of every chat, and the
  // phone asks for the list on every change of the settings; so it is kept, and follows the writes. #revision: what another page's
  // write would change. #day: a streak depends on the date. #writes: a read that overlapped a write is not kept.
  #summaries = null; #revision = ''; #day = ''; #writes = 0; #writing = new Set();
  constructor(scope, {indexedDB = globalThis.indexedDB, now = Date.now, id = () => globalThis.crypto.randomUUID(), storage = pageStorage(), openTimeoutMs = IDB_OPEN_TIMEOUT_MS, txTimeoutMs = IDB_TX_TIMEOUT_MS} = {}) {
    this.#scope = String(scope); this.#factory = indexedDB; this.#now = now; this.#id = id; this.#storage = storage;
    this.#openTimeoutMs = openTimeoutMs; this.#txTimeoutMs = txTimeoutMs;
  }
  #revisionNow(next) {
    const key = 'st-iphonie-chats-rev:' + this.#scope;
    try { if (this.#storage) { if (next) this.#storage.setItem(key, next); return this.#storage.getItem(key) || ''; } } catch { /* as if there were none */ }
    if (next) REVISIONS.set(key, next);
    return REVISIONS.get(key) || '';
  }
  /** A write has gone through: the summaries follow it (change, for one thread), or go; the other pages are told. */
  #wrote(change) {
    const kept = this.#summaries && this.#revisionNow() === this.#revision;
    this.#writes++;
    const next = this.#revisionNow(this.#now().toString(36) + Math.random().toString(36).slice(2, 8));
    if (kept && change) { change(this.#summaries); this.#revision = next; }
    else this.#summaries = null;
  }
  async #open() {
    if (this.#closed) throw fail('聊天记录已关闭', 'CLOSED');
    if (this.#db) return this.#db;
    if (!this.#factory?.open) throw fail('浏览器不支持本地保存聊天记录，请检查存储权限', 'STORAGE_UNAVAILABLE');
    if (!this.#opening) {
      let abandoned = false;
      const rawOpen = new Promise((resolve, reject) => {
        let req;
        try { req = this.#factory.open('st-iphonie-chats-v1', 4); } catch { reject(fail('无法打开聊天记录，请检查浏览器的存储权限', 'STORAGE_UNAVAILABLE')); return; }
        req.onupgradeneeded = event => {
          const store = req.result.objectStoreNames.contains('threads') ? req.transaction.objectStore('threads') : req.result.createObjectStore('threads', {keyPath: ['scope', 'id']});
          if (!store.indexNames.contains('scope')) store.createIndex('scope', 'scope');
          if (!store.indexNames.contains('photo-refs')) store.createIndex('photo-refs', '_photoRefs', {multiEntry: true});
          if (!store.indexNames.contains('story-refs')) store.createIndex('story-refs', '_storyRefs', {multiEntry: true});
          if (!req.result.objectStoreNames.contains('recordings')) req.result.createObjectStore('recordings', {keyPath:['scope', 'thread', 'id']});
          if (!req.result.objectStoreNames.contains('archives')) {
            const arch = req.result.createObjectStore('archives', {keyPath: ['scope', 'thread', 'seq']});
            arch.createIndex('thread', ['scope', 'thread']);
            arch.createIndex('scope', 'scope');
          }
          if (event.oldVersion >= 2) return;
          const cursor = store.openCursor();
          cursor.onsuccess = () => { const row = cursor.result; if (row) { row.update(indexedThread(row.value)); row.continue(); } };
        };
        req.onerror = () => reject(fail('无法打开聊天记录，请检查浏览器的存储权限', 'STORAGE_UNAVAILABLE'));
        req.onblocked = () => { abandoned = true; reject(fail('另一个页面占用了聊天记录，请关闭旧页面后重试', 'STORAGE_BLOCKED')); };
        req.onsuccess = () => {
          if (abandoned || this.#closed) { req.result.close(); reject(fail('聊天记录已关闭', 'CLOSED')); return; }
          this.#db = req.result;
          const db = this.#db;
          db.onversionchange = () => { db.close(); this.#summaries = null; if (this.#db === db) this.#db = null; };
          db.onclose = () => { if (this.#db === db) this.#db = null; };
          resolve(db);
        };
      });
      const pending = withIdbTimeout(rawOpen, this.#openTimeoutMs, {
        label: '聊天记录存储',
        onTimeout: () => { abandoned = true; if (this.#opening === pending) this.#opening = null; },
        onLate: db => { try { db?.close?.(); } catch {} },
      }).finally(() => { if (this.#opening === pending) this.#opening = null; });
      this.#opening = pending;
    }
    return this.#opening;
  }
  #tx(mode, work, stores = false, timeoutMs = this.#txTimeoutMs) {
    const job = this.#run(mode, work, stores, true, timeoutMs);
    if (mode === 'readwrite') { this.#writing.add(job); const over = () => this.#writing.delete(job); job.then(over, over); }
    return job;
  }
  // A dropped connection (iPhone Safari after the page sat in the background) is reopened once; nothing was written.
  async #run(mode, work, stores, again = true, timeoutMs = this.#txTimeoutMs) {
    const db = await this.#open();
    const want = Array.isArray(stores) ? stores : stores === true ? ['threads', 'recordings', 'archives'] : ['threads'];
    try {
      const txHolder = {tx: null};
      const txPromise = new Promise((resolve, reject) => {
        let tx, result, own, change = null;
        try { tx = db.transaction(want, mode); txHolder.tx = tx; } catch (error) { reject(this.#closed ? fail('聊天记录已关闭', 'CLOSED') : lostError(error)); return; }
        const store = want.includes('threads') ? tx.objectStore('threads') : null;
        const recordings = want.includes('recordings') ? tx.objectStore('recordings') : null;
        const archives = want.includes('archives') ? tx.objectStore('archives') : null;
        tx.oncomplete = () => { if (mode === 'readwrite') this.#wrote(change); resolve(result); };
        tx.onabort = () => reject(own || (connectionLost(tx.error) ? lostError(tx.error) : fail(tx.error?.name === 'QuotaExceededError' ? '设备存储空间不足，聊天没有保存' : '聊天记录没有保存，请重试', 'STORAGE')));
        work(store, value => { result = value; }, error => { own = error; tx.abort(); }, fn => { change = fn; }, recordings, archives);
      });
      return await withIdbTimeout(txPromise, timeoutMs, {
        label: '聊天记录存储',
        onTimeout: () => {
          try { txHolder.tx?.abort?.(); } catch {}
          if (this.#db === db) { try { db.close(); } catch {} this.#db = null; }
        },
      });
    } catch (error) {
      if (error?.code !== 'STORAGE_LOST' || this.#closed) throw error;
      if (this.#db === db) { try { db.close(); } catch {} this.#db = null; }
      if (again) { await breath(); return this.#run(mode, work, stores, false, timeoutMs); }
      throw error;
    }
  }
  #get(store, id, then) {
    const req = store.get([this.#scope, String(id)]);
    req.onsuccess = () => then(req.result || null);
  }
  #readArchives(archives, threadId, then) {
    if (!archives) { then([]); return; }
    const req = archives.index('thread').getAll([this.#scope, String(threadId)]);
    req.onsuccess = () => then((req.result || []).sort((a, b) => (a.seq || 0) - (b.seq || 0)));
  }
  #deleteArchives(archives, threadId, then) {
    if (!archives) { then?.(); return; }
    const req = archives.index('thread').getAllKeys([this.#scope, String(threadId)]);
    req.onsuccess = () => {
      for (const key of req.result || []) archives.delete(key);
      then?.();
    };
  }
  #spillArchives(row, archives) {
    if (!archives || !Array.isArray(row.messages) || row.messages.length <= CHAT_STORE_LIMITS.hotMessages) return;
    let seq = Number.isInteger(row._archiveSeq) ? row._archiveSeq : 0;
    let archivedCount = Number.isInteger(row._archivedCount) ? row._archivedCount : 0;
    const recSet = new Set(row._archivedRecordings || []);
    const photoSet = new Set(row._archivedPhotoRefs || []);
    const storySet = new Set(row._archivedStoryRefs || []);
    const mineDays = new Set(row._archivedStreakDays?.mine || []);
    const theirsDays = new Set(row._archivedStreakDays?.theirs || []);
    const lastRef = {value: row._archivedLast || null};
    while (row.messages.length > CHAT_STORE_LIMITS.hotMessages) {
      const chunk = row.messages.splice(0, CHAT_STORE_LIMITS.archiveChunk);
      collectMessageMeta(chunk, {recSet, photoSet, storySet, mineDays, theirsDays, lastRef});
      archives.put({scope: this.#scope, thread: row.id, seq, messages: chunk});
      seq++;
      archivedCount += chunk.length;
    }
    row._archiveSeq = seq;
    row._archivedCount = archivedCount;
    if (recSet.size) row._archivedRecordings = [...recSet]; else delete row._archivedRecordings;
    if (photoSet.size) row._archivedPhotoRefs = [...photoSet]; else delete row._archivedPhotoRefs;
    if (storySet.size) row._archivedStoryRefs = [...storySet]; else delete row._archivedStoryRefs;
    if (lastRef.value) row._archivedLast = structuredClone(lastRef.value); else delete row._archivedLast;
    const mDays = [...mineDays].sort((a, b) => b - a).slice(0, 60);
    const tDays = [...theirsDays].sort((a, b) => b - a).slice(0, 60);
    if (mDays.length || tDays.length) row._archivedStreakDays = {mine: mDays, theirs: tDays}; else delete row._archivedStreakDays;
  }
  #public(row, allMessages = null) {
    if (!row) return null;
    const rest = stripInternal(row);
    if (Array.isArray(allMessages)) rest.messages = allMessages;
    return structuredClone({pinned: false, muted: false, ...rest});
  }
  #meta(row) {
    if (!row) return null;
    const {messages, alts, readMessages, ...rest} = stripInternal(row);
    const all = Array.isArray(messages) ? messages : [];
    const archived = Number.isInteger(row._archivedCount) ? row._archivedCount : 0;
    const out = structuredClone({pinned: false, muted: false, ...rest});
    out.totalMessages = archived + all.length;
    out.lastMessageId = all.length ? all[all.length - 1].id : null;
    out.partial = true;
    return out;
  }
  #canServeHotWindow(row, options = {}) {
    const archived = Number.isInteger(row?._archivedCount) ? row._archivedCount : 0;
    if (!archived) return true;
    const hot = Array.isArray(row.messages) ? row.messages : [];
    const limit = Math.max(1, Math.min(CHAT_STORE_LIMITS.messages, Math.round(Number(options?.limit) || 60)));
    if (Number.isInteger(options?.startIndex) && options.startIndex >= 0) return options.startIndex >= archived;
    if (options?.aroundId) {
      const idx = hot.findIndex(m => m.id === String(options.aroundId));
      const before = Math.min(5, Math.floor(limit / 4));
      return idx >= before && (idx + limit < hot.length || hot.length >= limit);
    }
    if (options?.beforeId) {
      const idx = hot.findIndex(m => m.id === String(options.beforeId));
      return idx >= limit;
    }
    if (options?.afterId) {
      return hot.findIndex(m => m.id === String(options.afterId)) >= 0;
    }
    if (options?.startId) {
      return hot.findIndex(m => m.id === String(options.startId)) >= 0;
    }
    if (options?.fromId) {
      const idx = hot.findIndex(m => m.id === String(options.fromId));
      return idx >= 0 && hot.length >= limit;
    }
    return hot.length >= limit;
  }
  #window(row, options = {}, fullMessages = null) {
    if (!row) return null;
    const hotOnly = fullMessages === null && Number.isInteger(row._archivedCount) && row._archivedCount > 0;
    const offset = hotOnly ? row._archivedCount : 0;
    const all = Array.isArray(fullMessages) ? fullMessages : (Array.isArray(row.messages) ? row.messages : []);
    const localTotal = all.length;
    const total = offset + localTotal;
    const limit = Math.max(1, Math.min(CHAT_STORE_LIMITS.messages, Math.round(Number(options?.limit) || 60)));
    let localStart = Math.max(0, localTotal - limit), localEnd = localTotal;
    if (Number.isInteger(options?.startIndex) && options.startIndex >= 0) {
      localStart = Math.max(0, Math.min(localTotal, options.startIndex - offset));
      localEnd = Math.min(localTotal, localStart + limit);
    } else if (options?.beforeId) {
      const idx = all.findIndex(m => m.id === String(options.beforeId));
      if (idx >= 0) { localEnd = idx; localStart = Math.max(0, localEnd - limit); }
      else { localStart = 0; localEnd = 0; }
    } else if (options?.afterId) {
      const idx = all.findIndex(m => m.id === String(options.afterId));
      if (idx >= 0) { localStart = Math.min(localTotal, idx + 1); localEnd = Math.min(localTotal, localStart + limit); }
      else { localEnd = localTotal; localStart = Math.max(0, localTotal - limit); }
    } else if (options?.aroundId) {
      const idx = all.findIndex(m => m.id === String(options.aroundId));
      if (idx >= 0) {
        const before = Math.min(5, Math.floor(limit / 4));
        localStart = Math.max(0, idx - before);
        localEnd = Math.min(localTotal, localStart + limit);
        if (localEnd === localTotal) localStart = Math.max(0, localTotal - limit);
      }
    } else if (options?.startId) {
      // Refresh an existing historical slice without adding the search context a second time.
      const idx = all.findIndex(m => m.id === String(options.startId));
      const fallback = Number.isInteger(options.fallbackStart) ? Math.max(0, options.fallbackStart - offset) : localStart;
      localStart = idx >= 0 ? idx : Math.max(0, Math.min(fallback, localStart));
      localEnd = Math.min(localTotal, localStart + limit);
    } else if (options?.fromId) {
      const idx = all.findIndex(m => m.id === String(options.fromId));
      localEnd = localTotal;
      localStart = idx >= 0 ? Math.min(idx, Math.max(0, localTotal - limit)) : Math.max(0, localTotal - limit);
    }
    const start = offset + localStart, end = offset + localEnd;
    const lastMessageId = localTotal ? all[localTotal - 1].id : null;
    let lastContactAt = 0;
    if (row.type !== 'group' && row.members?.[0]) {
      const who = row.members[0];
      for (let k = localTotal - 1; k >= 0; k--) {
        if (all[k].from === who) { lastContactAt = all[k].at || 0; break; }
      }
    }
    let unreadAnchorId = null;
    if (row.unread > 0) {
      let left = row.unread;
      for (let k = localTotal - 1; k >= 0 && left > 0; k--) {
        const m = all[k];
        if (m.from !== 'me' && !['system', 'notice', 'recall'].includes(m.kind) && !--left) unreadAnchorId = m.id;
      }
    }
    const openBoards = [];
    for (let k = 0; k < localTotal; k++) {
      if (k >= localStart && k < localEnd) continue;
      const m = all[k];
      if (m.kind === 'game' && BOARD_TYPES.includes(m.game?.type) && m.game.open) openBoards.push(m);
    }
    const {messages, alts, readMessages, ...meta} = stripInternal(row);
    const out = structuredClone({pinned: false, muted: false, ...meta});
    out.messages = structuredClone(all.slice(localStart, localEnd));
    if (alts && end === total) {
      out.alts = structuredClone(alts);
      out.lastRoundAfter = lastRound(all).after;
    }
    out.totalMessages = total;
    out.windowStart = start;
    out.windowEnd = end;
    out.hasOlder = start > 0;
    out.olderCount = start;
    out.hasNewer = end < total;
    out.newerCount = total - end;
    out.lastMessageId = lastMessageId;
    out.lastContactAt = lastContactAt;
    out.unreadAnchorId = unreadAnchorId;
    if (openBoards.length) out.openBoards = structuredClone(openBoards);
    out.partial = start > 0 || end < total;
    return out;
  }
  #summary(row) {
    const {messages, alts, blocked, ...rest} = stripInternal(row);
    const archived = Number.isInteger(row._archivedCount) ? row._archivedCount : 0;
    const hotLast = messages.filter(m => m.kind !== 'system').at(-1) || null;
    // A blocked chat's 拦截记录 stays out of the list: only how much there is.
    return structuredClone({pinned: false, muted: false, ...rest, ...(blocked ? {blocked: {at: blocked.at, requests: blocked.requests, count: blocked.held.length, ...refusedOf(blocked)}} : {}), count: archived + messages.length, last: hotLast || row._archivedLast || null, streak: this.#streak(messages, row._archivedStreakDays)});
  }
  #streak(messages, archivedDays = null) {
    const mine = new Set(Array.isArray(archivedDays?.mine) ? archivedDays.mine : []);
    const theirs = new Set(Array.isArray(archivedDays?.theirs) ? archivedDays.theirs : []);
    for (const m of messages) if (!['system', 'notice', 'recall'].includes(m.kind)) (m.from === 'me' ? mine : theirs).add(utcDayOf(m.at));
    const both = [...mine].filter(d => theirs.has(d)).sort((a, b) => b - a);
    const today = utcDayOf(this.#now()), DAY = 86400000;
    if (!both.length || today - both[0] > DAY) return 0;
    let n = 1;
    while (n < both.length && both[n - 1] - both[n] <= DAY + 3600000 && both[n - 1] - both[n] >= DAY - 3600000) n++;
    return n;
  }

  async list() {
    // What was asked to be written before this is in the answer, as when every list came from the store.
    while (this.#writing.size) await Promise.allSettled([...this.#writing]);
    const day = new Date(this.#now()).toDateString();
    if (!this.#summaries || this.#day !== day || this.#revision !== this.#revisionNow()) {
      this.#summaries = null;
      const writes = this.#writes, revision = this.#revisionNow();
      const rows = await this.#tx('readonly', (store, done) => { const req = store.index('scope').getAll(this.#scope); req.onsuccess = () => done(req.result); });
      const summaries = new Map(rows.map(row => [row.id, this.#summary(row)]));
      if (writes !== this.#writes) return this.#ordered(summaries);
      this.#summaries = summaries; this.#revision = revision; this.#day = day;
    }
    return this.#ordered(this.#summaries);
  }
  /** Pinned first, then the latest; each caller gets a copy of its own. */
  #ordered(summaries) {
    return [...summaries.values()].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(t => structuredClone(t));
  }
  async get(id) {
    return this.#tx('readonly', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (!row || !row._archivedCount) { done(this.#public(row)); return; }
      this.#readArchives(archives, row.id, chunks => {
        const all = [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])];
        done(this.#public(row, all));
      });
    }), ['threads', 'archives']);
  }
  async getMeta(id) {
    return this.#tx('readonly', (store, done) => this.#get(store, id, row => done(this.#meta(row))));
  }
  async getWindow(id, options = {}) {
    return this.#tx('readonly', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (!row || this.#canServeHotWindow(row, options)) { done(this.#window(row, options)); return; }
      this.#readArchives(archives, row.id, chunks => {
        const all = [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])];
        done(this.#window(row, options, all));
      });
    }), ['threads', 'archives']);
  }
  async create({type = 'dm', name = '', members = [], space = '', save = '', windowOf = '', watch = false, crowd = false, scene = ''} = {}) {
    const isGroup = type === 'group', isCrowd = isGroup && crowd === true;
    const list = [...new Set((Array.isArray(members) ? members : []).map(m => clip(m, 40).trim()).filter(Boolean))];
    const cleanName = clip(name, 40).trim();
    const cleanScene = isGroup ? clip(scene, GROUP_LIMITS.scene).trim() : '';
    if (!isCrowd && !list.length) throw fail('请选择聊天对象');
    if (isCrowd && !cleanName) throw fail('氛围群请填写群名');
    if (list.length > CHAT_STORE_LIMITS.members) throw fail('群聊最多 20 人');
    if (isGroup && !isCrowd && list.length < 2) throw fail('群聊至少要选两个人');
    // Later than the one before, even in the same millisecond: the window started last is the one in use (openedLast).
    const now = this.#madeAt = Math.max(this.#now(), this.#madeAt + 1), row = {scope: this.#scope, id: this.#id(), type: isGroup ? 'group' : 'dm', name: cleanName || (isGroup ? list.join('、').slice(0, 40) : list[0]), members: isGroup ? list : [list[0]], unread: 0, createdAt: now, updatedAt: now, messages: [], ...(space ? {space: clip(space, 300)} : {}), ...(save ? {save: clip(save, 400)} : {}), ...(isGroup && windowOf ? {windowOf: clip(windowOf, 512)} : {}), ...(isGroup && watch === true ? {watch: true} : {}), ...(isCrowd ? {crowd: true} : {}), ...(cleanScene ? {scene: cleanScene} : {})};
    await this.#tx('readwrite', (store, done, abort, after) => { store.put(indexedThread(row)); after(list => list.set(row.id, this.#summary(row))); done(); });
    return this.#public(row);
  }
  async #change(id, change, receiptOnly = false) {
    return this.#tx('readwrite', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (!row) { abort(fail('这段聊天已不存在', 'MISSING')); return; }
      const before = this.#recordingIds(row);
      try { change(row, recordings, archives); } catch (error) { abort(error); return; }
      this.#spillArchives(row, archives);
      if (before.size) {
        const kept = this.#recordingIds(row);
        for (const recording of before) if (!kept.has(recording)) recordings.delete([this.#scope, row.id, recording]);
      }
      store.put(indexedThread(row));
      after(list => list.set(row.id, this.#summary(row)));
      if (receiptOnly || !row._archivedCount) { done(receiptOnly ? {id: row.id, unread: row.unread} : this.#public(row)); return; }
      this.#readArchives(archives, row.id, chunks => {
        const all = [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])];
        done(this.#public(row, all));
      });
    }), true);
  }
  #recordingIds(row) {
    const ids = new Set();
    for (const messages of [row.messages, ...(row.alts?.versions || [])]) {
      for (const message of messages) if (message.recording) ids.add(message.recording.id);
    }
    for (const rid of Array.isArray(row._archivedRecordings) ? row._archivedRecordings : []) ids.add(rid);
    return ids;
  }
  async update(id, {name, members, pinned, muted, friend, blocked, befriended, story, open, label, notice, nicks, post, manage, crowd, scene, left, receipt = ''} = {}) {
    return this.#change(id, row => {
      if (received(row, receipt)) return;
      receive(row, receipt);
      if (manage) {
        if (row.type !== 'group') throw fail('只有群聊才能管理成员');
        const chosen = [...new Set((manage.names || []).map(n => clip(n, 40).trim()).filter(Boolean))];
        const by = clip(manage.by || 'me', 40).trim() || 'me';
        if (row.watch && (by === 'me' || !['invite', 'leave'].includes(manage.action))) throw fail('旁观群不能管理成员');
        const now = this.#now(), notes = [];
        if (manage.action === 'invite') {
          const added = chosen.filter(n => n !== 'me' && !row.members.includes(n));
          if (row.members.length + added.length > CHAT_STORE_LIMITS.members) throw fail('群成员已达到上限');
          row.members.push(...added);
          notes.push(...added.map(n => by === 'me' ? `你邀请 ${n} 加入了群聊` : `${by} 邀请 ${n} 加入了群聊`));
        } else if (manage.action === 'remove') {
          const removed = chosen.filter(n => row.members.includes(n));
          if (!row.crowd && row.members.length - removed.length < 1) throw fail('群里至少保留一位联系人');
          row.members = row.members.filter(n => !removed.includes(n));
          notes.push(...removed.map(n => `${n} 被移出了群聊`));
          for (const n of removed) { if (row.nicks) delete row.nicks[n]; }
        } else if (manage.action === 'leave') {
          if (by === 'me') {
            if (row.watch) throw fail('旁观群里你本来就不在群里');
            row.left = true;
            notes.push('你退出了群聊');
          } else {
            if (!row.members.includes(by)) return;
            if (!row.crowd && row.members.length <= 1) throw fail('群里至少保留一位联系人');
            row.members = row.members.filter(n => n !== by);
            if (row.nicks) delete row.nicks[by];
            notes.push(`${by} 退出了群聊`);
          }
        } else if (manage.action === 'rejoin') {
          if (row.watch) throw fail('旁观群无法加入');
          delete row.left;
          notes.push('你重新加入了群聊');
        } else if (manage.action === 'silence') {
          if (!Object.hasOwn(MUTE_DURATIONS, manage.duration)) throw fail('请选择禁言时长');
          row.silenced = {...row.silenced};
          for (const n of chosen.filter(n => row.members.includes(n))) {
            if (Number(manage.duration)) row.silenced[n] = now + Number(manage.duration); else delete row.silenced[n];
            notes.push(Number(manage.duration) ? `${n} 被禁言 ${MUTE_DURATIONS[manage.duration]}` : `${n} 的禁言解除了`);
          }
        } else throw fail('群管理操作无效');
        row.silenced = cleanSilenced(row.silenced, row.members);
        row.messages.push(...notes.map((text, i) => cleanMessage({from: by === 'me' ? 'me' : by, kind: 'notice', text}, this.#id(), now + i)));
        row.updatedAt = now;
      }
      if (left !== undefined && row.type === 'group') { if (left === true && !row.watch) row.left = true; else delete row.left; }
      // 群公告 (null takes it away) and 群昵称 (merged; an empty one taken away), groups only.
      if (notice !== undefined && row.type === 'group') { const n = cleanNotice(notice); if (n) row.notice = n; else delete row.notice; }
      if (crowd !== undefined && row.type === 'group') { if (crowd === true) row.crowd = true; else delete row.crowd; }
      if (scene !== undefined && row.type === 'group') { const s = clip(scene, GROUP_LIMITS.scene).trim(); if (s) row.scene = s; else delete row.scene; }
      if (nicks !== undefined && row.type === 'group') {
        const merged = {...row.nicks};
        for (const [who, nick] of Object.entries(nicks && typeof nicks === 'object' ? nicks : {})) { if (nick) merged[who] = nick; else delete merged[who]; }
        const kept = cleanNicks(merged);
        if (Object.keys(kept).length) row.nicks = kept; else delete row.nicks;
      }
      // Letters on their way (private chats): the list as it is now.
      if (post !== undefined && row.type === 'dm') { const kept = cleanPost(post); if (kept.length) row.post = kept; else delete row.post; }
      // 聊天窗口: a private chat can have several; the one opened last is the one the list shows and replies go to.
      if (open === true) row.openedAt = this.#now();
      if (label !== undefined) { const text = clip(label, 40).trim(); if (text) row.label = text; else delete row.label; }
      // 一直带着: the story always knows this chat (its memory and what is not written up yet).
      if (story !== undefined) { if (story === true) row.story = true; else delete row.story; }
      if (friend !== undefined && row.type === 'dm') { const f = cleanFriend(friend); if (f) row.friend = f; else delete row.friend; }
      if (blocked !== undefined && row.type === 'dm') { const b = cleanBlocked(blocked); if (b) row.blocked = b; else delete row.blocked; }
      // befriended: when the user last took them back (a 好友申请 passed, or 添加), told to the story for a while.
      if (befriended !== undefined && row.type === 'dm') { if (Number.isFinite(befriended) && befriended > 0) row.befriended = befriended; else delete row.befriended; }
      if (pinned !== undefined) row.pinned = pinned === true;
      if (muted !== undefined) row.muted = muted === true;
      if (name !== undefined) row.name = clip(name, 40).trim() || row.name;
      if (members !== undefined && row.type === 'group') {
        const list = [...new Set(members.map(m => clip(m, 40).trim()).filter(Boolean))];
        if (!row.crowd && list.length < 1) throw fail('群聊至少要保留一位联系人');
        row.members = list.slice(0, CHAT_STORE_LIMITS.members);
        row.silenced = cleanSilenced(row.silenced, row.members);
      }
      if (name !== undefined || members !== undefined) row.updatedAt = this.#now();
    });
  }
  /** Keep a generated letter and its answered marker in the same transaction (including archived chunks); a full mailbox leaves both alone. */
  async queueLetterReply(id, messageId, letter) {
    return this.#tx('readwrite', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (!row) { abort(fail('这段聊天已不存在', 'MISSING')); return; }
      const replyWithFull = () => {
        if (!row._archivedCount) { done(this.#public(row)); return; }
        this.#readArchives(archives, row.id, chunks => {
          done(this.#public(row, [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])]));
        });
      };
      const apply = (original, hitChunk = null) => {
        if (!original || !original.letter || original.letter.answered || (row.post || []).length >= LETTER_LIMITS.post) {
          replyWithFull();
          return;
        }
        let post;
        try {
          post = cleanPost([...(row.post || []), letter]);
          if (!post.some(l => l.id === letter.id)) throw fail('回信没有保存，请稍后重试');
        } catch (error) { abort(error); return; }
        const now = this.#now();
        row.post = post;
        original.letter.answered = true;
        original.updatedAt = row.updatedAt = now;
        if (hitChunk) archives.put(hitChunk);
        store.put(indexedThread(row));
        after(list => list.set(row.id, this.#summary(row)));
        replyWithFull();
      };
      const hot = (row.messages || []).find(m => m.id === messageId && m.from === 'me' && m.kind === 'letter');
      if (hot || !row._archivedCount) { apply(hot); return; }
      this.#readArchives(archives, row.id, chunks => {
        let hit = null, hitChunk = null;
        for (let i = chunks.length - 1; i >= 0; i--) {
          const found = (chunks[i].messages || []).find(m => m.id === messageId && m.from === 'me' && m.kind === 'letter');
          if (found) { hit = found; hitChunk = chunks[i]; break; }
        }
        apply(hit, hitChunk);
      });
    }), ['threads', 'archives']);
  }
  /** Explicit recovery of previously delivered story text. The receipt and missing copy are checked together across hot + archived messages. */
  async restoreStoryText(id, message, receipt, occurrence) {
    let added = false;
    await this.#tx('readwrite', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (!row || !received(row, receipt) || row.blocked || row.friend || !canGroupSpeak(row, message.from)) { done(false); return; }
      const matchesCopy = m => m.story === message.story && m.kind === 'text' && m.from === message.from && m.text === message.text;
      const finish = archivedCopies => {
        const copies = [...archivedCopies, ...row.messages.filter(matchesCopy)];
        if (copies.some(m => m.storyReceipt === receipt) || copies.length > occurrence) { done(false); return; }
        const now = this.#now();
        row.messages.push(cleanMessage({...message, storyReceipt: receipt}, this.#id(), now));
        row.unread++; row.updatedAt = now; added = true;
        this.#spillArchives(row, archives);
        store.put(indexedThread(row));
        after(list => list.set(row.id, this.#summary(row)));
        done(true);
      };
      const hasArchStory = row._archivedCount > 0 && Array.isArray(row._archivedStoryRefs) && row._archivedStoryRefs.includes(message.story);
      if (!hasArchStory) { finish([]); return; }
      this.#readArchives(archives, row.id, chunks => {
        const archCopies = [];
        for (const ch of chunks) for (const m of ch.messages || []) if (matchesCopy(m)) archCopies.push(m);
        finish(archCopies);
      });
    }), ['threads', 'archives']);
    return added;
  }
  async saveRecording(threadId, {id, duration, text = '', quote, blob, storyFloor, storyTime} = {}) {
    if (!/^[\w-]{1,80}$/.test(id || '') || !blob?.size || blob.size > RECORDING_LIMITS.bytes || !recordingFormat(blob.type)) throw fail('录音为空、过大或格式不受支持');
    return this.#change(threadId, (row, recordings) => {
      const receipt = 'recording:' + id;
      if (received(row, receipt) || this.#recordingIds(row).has(id)) return;
      if (row.blocked || row.friend || row.watch || !canGroupSpeak(row, 'me', this.#now())) throw fail('这段聊天现在不能发送语音');
      this.#append(row, [{from:'me', kind:'voice', text, quote, recording:{id, duration}, ...(Number.isInteger(storyFloor) ? {storyFloor} : {}), ...(storyTime ? {storyTime} : {})}], {read:true, receipt});
      recordings.put({scope:this.#scope, thread:row.id, id, blob});
    });
  }
  async getRecording(threadId, id) {
    return this.#tx('readonly', (store, done, abort, after, recordings) => this.#get(store, threadId, row => {
      if (!row || !this.#recordingIds(row).has(id)) { done(null); return; }
      const request = recordings.get([this.#scope, row.id, id]);
      request.onsuccess = () => done(request.result?.blob || null);
    }), true);
  }
  /** Answer the displayed application and save its record together. */
  async answerFriendRequest(id, accept, {reason = '', expected} = {}) {
    return this.#change(id, row => {
      const cut = row.friend?.by === 'me', blocked = row.blocked;
      if (row.type !== 'dm' || (!cut && !blocked)) throw fail('TA 已经是你的好友了');
      const requests = [...(cut ? row.friend.requests : []), ...(blocked?.requests || [])].sort((a, b) => a.at - b.at);
      const last = requests.at(-1);
      if (!last || (expected && (last.at !== expected.at || last.text !== expected.text || requests.length !== expected.count))) throw fail('好友申请已更新，请刷新后重试');
      const now = this.#now(), name = row.members[0];
      const note = clip(reason, FRIEND_REASON_LIMIT).trim();
      const messages = accept
        ? [{from:'me', kind:'system', text:`你通过了${name}的好友申请，现在可以开始聊天了`}, ...requests.map(r => ({from:name, kind:'text', text:r.text}))]
        : [{from:'me', kind:'system', text:`你拒绝了${name}的好友申请${note ? '。拒绝理由：' + note : ''}`}];
      this.#append(row, messages, {read:true});
      if (accept) {
        delete row.friend;
        delete row.blocked;
        row.befriended = now;
      } else {
        if (cut) row.friend = cleanFriend({...row.friend, requests:[], refused:now, reason:note});
        if (blocked) row.blocked = cleanBlocked({...blocked, requests:[], refused:now, reason:note});
      }
    });
  }
  /** Adds messages. Replies count as unread unless `read` is set (the chat is open on screen). */
  async append(id, messages, {read = false, receipt = ''} = {}) {
    return this.#change(id, row => this.#append(row, messages, {read, receipt}));
  }
  #append(row, messages, {read = false, receipt = ''} = {}) {
    const now = this.#now();
    if (received(row, receipt)) return;
    receive(row, receipt);
    const added = messages.filter(m => m.kind === 'system' || canGroupSpeak(row, m.from, now)).map((m, i) => cleanMessage(m, this.#id(), now + i));
    row.messages.push(...added);
    // Anything coming after the last round ends its versions (it is no longer the last).
    if (added.some(m => m.kind !== 'system')) delete row.alts;
    if (!read) row.unread += added.filter(m => m.from !== 'me' && !['system', 'notice', 'recall'].includes(m.kind)).length;
    else row.readMessages = [...new Set([...(row.readMessages || []), ...added.map(m => m.id)])].slice(-CHAT_STORE_LIMITS.hotMessages);
    row.updatedAt = now;
    return added;
  }
  /**
   * 重新回复 came back: the chat's last round (the contacts' messages after the user's last one) gives way to these
   * messages and stays among the round's versions (at most CHAT_STORE_LIMITS.versions), to be shown again. after: the
   * user's message the round answered when it was asked; a chat that moved on since is not changed.
   */
  async replaceRound(id, after, messages, {read = false} = {}) {
    return this.#change(id, row => {
      const last = lastRound(row.messages);
      if (last.after !== String(after ?? '')) throw fail('这段聊天已经变了，这次重新回复没有写入', 'CHANGED');
      const now = this.#now(), added = messages.filter(m => canGroupSpeak(row, m.from, now)).map((m, i) => cleanMessage(m, this.#id(), now + i)), old = new Set(last.round.map(m => m.id));
      // The versions so far (the one showing as it is now: edited, drawn, some deleted), or the round being replaced.
      const kept = row.alts?.after === last.after ? row.alts.versions.map((list, i) => i === row.alts.shown ? last.round : list) : last.round.length ? [last.round] : [];
      const versions = [...kept, added].slice(-CHAT_STORE_LIMITS.versions);
      row.messages = [...row.messages.filter(m => !old.has(m.id)), ...added];
      if (versions.length > 1) row.alts = structuredClone({after: last.after, versions, shown: versions.length - 1}); else delete row.alts;
      if (!read) row.unread += added.filter(m => m.from !== 'me' && !['system', 'notice', 'recall'].includes(m.kind)).length;
      else row.readMessages = [...new Set([...(row.readMessages || []), ...added.map(m => m.id)])].slice(-CHAT_STORE_LIMITS.hotMessages);
      row.updatedAt = now;
    });
  }
  /**
   * Another version of the last round shows. Its messages come back with new ids (the ones they had were deleted from
   * the chat, maybe on another device too); the round that showed goes back among the versions as it is now.
   */
  async showRound(id, index) {
    return this.#change(id, row => {
      const alts = row.alts, last = lastRound(row.messages);
      if (!alts || alts.after !== last.after || !alts.versions[index]) throw fail('这一轮的回复版本已经不在了', 'MISSING');
      if (index === alts.shown) return;
      const old = new Set(last.round.map(m => m.id)), back = alts.versions[index].map(m => ({...structuredClone(m), id: this.#id()}));
      alts.versions[alts.shown] = structuredClone(last.round);
      alts.versions[index] = back;
      alts.shown = index;
      row.messages = [...row.messages.filter(m => !old.has(m.id)), ...structuredClone(back)];
      row.updatedAt = Math.max(this.#now(), (row.updatedAt || 0) + 1);
    });
  }
  /**
   * Changes one message: {state, openedBy} for a red packet or transfer, {text, translation} to edit its words, or
   * {recall: true} to withdraw it (the message keeps its place and sender and loses its content).
   */
  /** Global photo deletion repairs references across this account, independently
   * of the currently displayed chat partition. Never creates/deletes messages. */
  async forgetPhotos(ids) {
    const gone = new Set(ids); if (!gone.size) return [];
    const scrubList = list => {
      let touched = false;
      for (const m of list || []) {
        if (m.kind === 'web' && m.page && (gone.has(m.page.coverId) || gone.has(m.page.screenshotId))) {
          if (gone.has(m.page.coverId)) m.page.coverId = '';
          if (gone.has(m.page.screenshotId)) m.page.screenshotId = '';
          m.updatedAt = Math.max(this.#now(), (m.updatedAt || m.at || 0) + 1);
          touched = true;
          continue;
        }
        if (m.kind === 'sticker' && gone.has(m.photoId)) {
          delete m.photoId;
          m.imageNote = '图片已清理';
          m.updatedAt = Math.max(this.#now(), (m.updatedAt || m.at || 0) + 1);
          touched = true;
          continue;
        }
        if (m.kind === 'outfit' && m.outfit && gone.has(m.outfit.photoId)) {
          m.outfit.photoId = '';
          m.updatedAt = Math.max(this.#now(), (m.updatedAt || m.at || 0) + 1);
          touched = true;
          continue;
        }
        if (m.kind === 'book' && m.book && gone.has(m.book.coverId)) {
          m.book.coverId = '';
          m.updatedAt = Math.max(this.#now(), (m.updatedAt || m.at || 0) + 1);
          touched = true;
          continue;
        }
        if (m.kind !== 'photo' || ![m.photoId, ...(m.imageVersions || [])].some(id => gone.has(id))) continue;
        const imageVersions = [...new Set([...(m.imageVersions || []), m.photoId].filter(id => id && !gone.has(id)))];
        const photoId = gone.has(m.photoId) ? imageVersions.at(-1) || '' : m.photoId;
        Object.assign(m, {imageVersions, imageState: photoId ? 'done' : 'failed', updatedAt: Math.max(this.#now(), (m.updatedAt || m.at || 0) + 1)});
        if (photoId) { m.photoId = photoId; delete m.imageNote; }
        else { delete m.photoId; m.imageNote = '图片已清理'; }
        touched = true;
      }
      return touched;
    };
    return this.#tx('readwrite', (store, done, abort, after, recordings, archives) => {
      const keys = new Map(), changed = [], summaries = new Map(); let scans = gone.size;
      after(list => { for (const [id, summary] of summaries) list.set(id, summary); });
      const read = () => {
        let pending = keys.size; if (!pending) { done(changed); return; }
        const finishOne = () => { if (!--pending) done(changed); };
        for (const key of keys.values()) {
          const req = store.get(key);
          req.onsuccess = () => {
            const row = req.result;
            if (!row) { finishOne(); return; }
            let touched = false;
            for (const messages of [row.messages, ...(Array.isArray(row.alts?.versions) ? row.alts.versions : [])]) {
              if (scrubList(messages)) touched = true;
            }
            const hasArchivedHit = Array.isArray(row._archivedPhotoRefs) && row._archivedPhotoRefs.some(id => gone.has(id));
            if (!hasArchivedHit) {
              if (touched) { store.put(indexedThread(row)); changed.push(row.id); summaries.set(row.id, this.#summary(row)); }
              finishOne();
              return;
            }
            this.#readArchives(archives, row.id, chunks => {
              let archTouched = false;
              for (const ch of chunks) {
                if (scrubList(ch.messages)) { archives.put(ch); archTouched = true; }
              }
              if (archTouched) { recomputeArchiveMeta(row, chunks); touched = true; }
              if (touched) { store.put(indexedThread(row)); changed.push(row.id); summaries.set(row.id, this.#summary(row)); }
              finishOne();
            });
          };
        }
      };
      for (const id of gone) {
        const req = store.index('photo-refs').getAllKeys(JSON.stringify([this.#scope, id]));
        req.onsuccess = () => { for (const key of req.result) keys.set(JSON.stringify(key), key); if (!--scans) read(); };
      }
    }, ['threads', 'archives']);
  }
  /** Only full threads containing messages from this story reply, scoped to this account. */
  async forStory(story) {
    return this.#tx('readonly', (store, done, abort, after, recordings, archives) => {
      const req = store.index('story-refs').getAll(JSON.stringify([this.#scope, story]));
      req.onsuccess = () => {
        const rows = req.result || [];
        if (!rows.some(r => r._archivedCount)) { done(rows.map(row => this.#public(row))); return; }
        const out = new Array(rows.length);
        let left = rows.length;
        rows.forEach((row, i) => {
          if (!row._archivedCount) { out[i] = this.#public(row); if (!--left) done(out); return; }
          this.#readArchives(archives, row.id, chunks => {
            out[i] = this.#public(row, [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])]);
            if (!--left) done(out);
          });
        });
      };
    }, ['threads', 'archives']);
  }

  #applyMessagePatch(m, patch) {
    m.updatedAt = Math.max(this.#now(), (m.updatedAt || m.at || 0) + 1);
    if (patch.recall) {
      for (const key of Object.keys(m)) if (!['id', 'from', 'at', 'updatedAt'].includes(key)) delete m[key];
      Object.assign(m, {kind: 'recall', text: ''});
      return;
    }
    // 消息回应: {react: {from, emoji}} — the same again takes it off, another emoji takes the place of theirs.
    if (patch.react) {
      if (['system', 'notice', 'pat', 'recall'].includes(m.kind)) throw fail('这条消息不能回应');
      const from = clip(patch.react.from, 40).trim(), emoji = oneEmoji(patch.react.emoji), had = (m.reactions || []).find(r => r.from === from);
      if (!from) throw fail('不知道是谁回应的');
      const rest = (m.reactions || []).filter(r => r.from !== from);
      m.reactions = cleanReactions(emoji && had?.emoji !== emoji ? [...rest, {from, emoji}] : rest);
      if (!m.reactions.length) delete m.reactions;
      return;
    }
    // 慢递信件: opened, answered.
    if (patch.letter) {
      if (m.kind !== 'letter') throw fail('这条消息不是信');
      if (patch.letter.opened !== undefined) m.letter.opened = patch.letter.opened === true;
      if (patch.letter.answered !== undefined) m.letter.answered = patch.letter.answered === true;
      return;
    }
    // 群游戏: its state (a vote, a pick, a line of the chain), checked as a whole.
    if (patch.game) {
      if (m.kind !== 'game') throw fail('这条消息不是群游戏');
      m.game = cleanGame({...m.game, ...patch.game, type: m.game.type});
      m.text = gameTitle(m.game);
      return;
    }
    if ('text' in patch) {
      if (!EDITABLE_KINDS.includes(m.kind)) throw fail('这条消息不能编辑');
      const text = clip(patch.text, CHAT_STORE_LIMITS.text).trim();
      if (m.kind === 'web') {
        m.page.note = text.slice(0, 400);
        m.text = m.page.note || m.page.title || m.page.site;
        return;
      }
      if (!text && m.kind !== 'photo' && !m.recording) throw fail('消息不能是空的');
      m.text = text;
      if (m.kind === 'voice' && 'translation' in patch) m.translation = clip(patch.translation, CHAT_STORE_LIMITS.text).trim();
      return;
    }
    // A contact's photo: its drawing (photoId '' takes the picture away again).
    if (m.kind === 'photo' && ['photoId', 'imageState', 'imageNote', 'imageTags', 'imageVersions'].some(k => k in patch)) {
      if ('imageTags' in patch) m.imageTags = clip(patch.imageTags, 6000);
      if ('imageVersions' in patch) m.imageVersions = [...new Set((Array.isArray(patch.imageVersions) ? patch.imageVersions : []).filter(x => typeof x === 'string' && x).map(x => clip(x, 512)))].slice(-100);
      if ('photoId' in patch) { if (patch.photoId) m.photoId = clip(patch.photoId, 512); else delete m.photoId; }
      if ('imageState' in patch) { if (['waiting', 'done', 'failed'].includes(patch.imageState)) m.imageState = patch.imageState; else delete m.imageState; }
      if ('imageNote' in patch) { if (patch.imageNote) m.imageNote = clip(patch.imageNote, 200); else delete m.imageNote; }
      return;
    }
    if (!STATES[m.kind]) throw fail('这条消息不能修改');
    if (patch.state !== undefined) {
      if (!STATES[m.kind].includes(patch.state)) throw fail('状态无效');
      m.state = patch.state;
    }
    if (patch.openedBy !== undefined) m.openedBy = clip(patch.openedBy, 40);
  }
  async updateMessage(id, messageId, patch = {}) {
    return this.#tx('readwrite', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (!row) { abort(fail('这段聊天已不存在', 'MISSING')); return; }
      const before = this.#recordingIds(row);
      const hotHit = row.messages.find(x => x.id === messageId);
      const finish = chunks => {
        if (before.size) {
          const kept = this.#recordingIds(row);
          for (const recording of before) if (!kept.has(recording)) recordings.delete([this.#scope, row.id, recording]);
        }
        store.put(indexedThread(row));
        after(list => list.set(row.id, this.#summary(row)));
        if (chunks) {
          done(this.#public(row, [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])]));
        } else if (row._archivedCount) {
          this.#readArchives(archives, row.id, cs => done(this.#public(row, [...cs.flatMap(ch => ch.messages || []), ...(row.messages || [])])));
        } else {
          done(this.#public(row));
        }
      };
      if (hotHit) {
        try { this.#applyMessagePatch(hotHit, patch); } catch (error) { abort(error); return; }
        finish(null);
        return;
      }
      if (!row._archivedCount) { abort(fail('这条消息已不存在', 'MISSING')); return; }
      this.#readArchives(archives, row.id, chunks => {
        let hitChunk = null, hitMsg = null;
        for (const ch of chunks) {
          const found = (ch.messages || []).find(x => x.id === messageId);
          if (found) { hitChunk = ch; hitMsg = found; break; }
        }
        if (!hitMsg) { abort(fail('这条消息已不存在', 'MISSING')); return; }
        try { this.#applyMessagePatch(hitMsg, patch); } catch (error) { abort(error); return; }
        archives.put(hitChunk);
        recomputeArchiveMeta(row, chunks);
        finish(chunks);
      });
    }), true);
  }
  /** A 好友申请 from a contact the user deleted or blocked: kept with the chat until the user answers it. */
  async addRequest(id, texts, receipt = '') {
    return this.#change(id, row => {
      if (received(row, receipt)) return;
      receive(row, receipt);
      const now = this.#now(), list = (Array.isArray(texts) ? texts : [texts]).map(t => clip(t, 300).trim()).filter(Boolean), add = old => [...old, ...list.map((text, i) => ({text, at: now + i}))];
      if (row.blocked) row.blocked = cleanBlocked({...row.blocked, requests: add(row.blocked.requests)});
      else if (row.friend?.by === 'me') row.friend = cleanFriend({...row.friend, requests: add(row.friend.requests)});
      else throw fail('TA 还是你的好友');
      row.updatedAt = now;
    });
  }
  /** What a blocked contact sends: kept as 拦截记录 (not in the chat, not unread). */
  async hold(id, items, receipt = '') {
    return this.#change(id, row => {
      if (received(row, receipt)) return;
      receive(row, receipt);
      if (!row.blocked) throw fail('TA 不在黑名单里');
      const now = this.#now(), list = (Array.isArray(items) ? items : [items]).filter(Boolean).map((h, i) => ({kind: h.kind || 'text', text: h.text, at: now + i}));
      row.blocked = cleanBlocked({...row.blocked, held: [...row.blocked.held, ...list]});
    });
  }
  async removeMessages(id, ids, {withdrawn = false} = {}) {
    const drop = new Set(ids);
    return this.#tx('readwrite', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (!row) { abort(fail('这段聊天已不存在', 'MISSING')); return; }
      const before = this.#recordingIds(row);
      const removedHot = new Set();
      if (withdrawn && row.phoneReceipts) {
        const retract = new Set(row.messages.filter(m => drop.has(m.id) && m.kind === 'text').map(m => m.storyReceipt).filter(Boolean));
        row.phoneReceipts = row.phoneReceipts.filter(key => !retract.has(key));
      }
      row.messages = row.messages.filter(m => {
        if (drop.has(m.id)) { removedHot.add(m.id); return false; }
        return true;
      });
      if (row.alts && lastRound(row.messages).after !== row.alts.after) delete row.alts;
      const finish = chunks => {
        if (before.size) {
          const kept = this.#recordingIds(row);
          for (const recording of before) if (!kept.has(recording)) recordings.delete([this.#scope, row.id, recording]);
        }
        store.put(indexedThread(row));
        after(list => list.set(row.id, this.#summary(row)));
        if (chunks) done(this.#public(row, [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])]));
        else if (row._archivedCount) this.#readArchives(archives, row.id, cs => done(this.#public(row, [...cs.flatMap(ch => ch.messages || []), ...(row.messages || [])])));
        else done(this.#public(row));
      };
      const remaining = [...drop].some(x => !removedHot.has(x));
      if (!row._archivedCount || !remaining) { finish(null); return; }
      this.#readArchives(archives, row.id, chunks => {
        const keptChunks = [];
        const retract = new Set();
        for (const ch of chunks) {
          const prevLen = (ch.messages || []).length;
          const nextMsgs = (ch.messages || []).filter(m => {
            if (drop.has(m.id)) {
              if (withdrawn && m.kind === 'text' && m.storyReceipt) retract.add(m.storyReceipt);
              return false;
            }
            return true;
          });
          if (nextMsgs.length !== prevLen) {
            if (nextMsgs.length) { ch.messages = nextMsgs; archives.put(ch); keptChunks.push(ch); }
            else archives.delete([this.#scope, row.id, ch.seq]);
          } else if (nextMsgs.length) {
            keptChunks.push(ch);
          }
        }
        if (retract.size && row.phoneReceipts) row.phoneReceipts = row.phoneReceipts.filter(key => !retract.has(key));
        recomputeArchiveMeta(row, keptChunks);
        finish(keptChunks);
      });
    }), true);
  }
  async markRead(id, options = {}) {
    const hasUpTo = !!(options && typeof options === 'object' && Object.hasOwn(options, 'upTo'));
    const upTo = hasUpTo ? options.upTo : undefined;
    return this.#change(id, row => {
      if (!hasUpTo) {
        row.unread = 0;
        row.readMessages = row.messages.map(m => m.id);
        return;
      }
      if (upTo === null) {
        if (!row.messages.length) { row.unread = 0; row.readMessages = []; }
        return;
      }
      const key = String(upTo || '');
      if (!key) return;
      const at = row.messages.findIndex(m => m.id === key);
      if (at < 0) return;
      const readSet = new Set(row.readMessages || []);
      for (let i = 0; i <= at; i++) readSet.add(row.messages[i].id);
      row.readMessages = row.messages.filter(m => readSet.has(m.id)).map(m => m.id);
      let newerUnread = 0;
      for (let i = at + 1; i < row.messages.length; i++) {
        const m = row.messages[i];
        if (m.from !== 'me' && !['system', 'notice', 'recall'].includes(m.kind) && !readSet.has(m.id)) newerUnread++;
      }
      row.unread = newerUnread;
    }, options?.receiptOnly === true);
  }
  async remove(id) {
    return this.#tx('readwrite', (store, done, abort, after, recordings, archives) => this.#get(store, id, row => {
      if (row) for (const recording of this.#recordingIds(row)) recordings.delete([this.#scope, row.id, recording]);
      this.#deleteArchives(archives, id, () => {
        store.delete([this.#scope, String(id)]);
        after(list => list.delete(String(id)));
        done(true);
      });
    }), true);
  }
  async unread() {
    return (await this.list()).reduce((n, t) => n + (t.muted ? 0 : t.unread), 0);
  }
  /** Every voice recording blob belonging to this scope, for backup and sync. */
  async exportRecordings() {
    const scopeRange = typeof globalThis.IDBKeyRange?.bound === 'function'
      ? globalThis.IDBKeyRange.bound([this.#scope, '', ''], [this.#scope, '\uffff', '\uffff'])
      : undefined;
    return this.#tx('readonly', (store, done, abort, after, recordings) => {
      const req = scopeRange ? recordings.getAll(scopeRange) : recordings.getAll();
      req.onsuccess = () => {
        const out = [];
        for (const r of req.result || []) {
          if (r?.scope !== this.#scope || !r.thread || !r.id || !r.blob?.size) continue;
          const mime = r.blob.type || 'audio/webm';
          out.push({
            id: `${r.thread}/${r.id}`,
            thread: String(r.thread),
            recordingId: String(r.id),
            type: mime,
            mime,
            size: r.blob.size,
            blob: r.blob,
          });
        }
        done(out);
      };
    }, ['recordings'], Math.max(this.#txTimeoutMs, 60000));
  }
  /** Restores voice recording blobs into this scope's recordings store. */
  async importRecordings(rows, {replace = false, merge} = {}) {
    const cleanRow = r => {
      if (!r || typeof r !== 'object' || !(r.blob && typeof r.blob.arrayBuffer === 'function' && r.blob.size > 0 && r.blob.size <= RECORDING_LIMITS.bytes)) return null;
      let thread = typeof r.thread === 'string' ? clip(r.thread, 512) : '';
      let recordingId = typeof r.recordingId === 'string' ? clip(r.recordingId, 80) : '';
      if ((!thread || !recordingId) && typeof r.id === 'string' && r.id.includes('/')) {
        const idx = r.id.indexOf('/');
        thread ||= clip(r.id.slice(0, idx), 512);
        recordingId ||= clip(r.id.slice(idx + 1), 80);
      }
      if (!thread || !/^[\w-]{1,80}$/.test(recordingId)) return null;
      const mime = r.blob.type || r.mime || r.type || 'audio/webm';
      if (!recordingFormat(mime)) return null;
      const blob = r.blob.type ? r.blob : r.blob.slice(0, r.blob.size, mime);
      return {id: `${thread}/${recordingId}`, thread, recordingId, type: mime, mime, size: blob.size, blob};
    };
    const prepared = Array.isArray(rows) ? rows.map(cleanRow).filter(Boolean) : [];
    const scopeRange = typeof globalThis.IDBKeyRange?.bound === 'function'
      ? globalThis.IDBKeyRange.bound([this.#scope, '', ''], [this.#scope, '\uffff', '\uffff'])
      : undefined;
    return this.#tx('readwrite', (store, done, abort, after, recordings) => {
      if (!replace && !merge) {
        for (const r of prepared) recordings.put({scope: this.#scope, thread: r.thread, id: r.recordingId, blob: r.blob});
        done(prepared.length);
        return;
      }
      const req = scopeRange ? recordings.getAll(scopeRange) : recordings.getAll();
      req.onsuccess = () => {
        const existing = (req.result || []).filter(r => r?.scope === this.#scope && r.thread && r.id && r.blob?.size);
        const existingPublic = existing.map(r => ({
          id: `${r.thread}/${r.id}`,
          thread: String(r.thread),
          recordingId: String(r.id),
          type: r.blob.type || 'audio/webm',
          mime: r.blob.type || 'audio/webm',
          size: r.blob.size,
          blob: r.blob,
        }));
        const nextList = merge ? merge(existingPublic).map(cleanRow).filter(Boolean) : prepared;
        const nextKeys = new Set(nextList.map(r => r.id));
        if (replace) {
          for (const old of existing) {
            if (!nextKeys.has(`${old.thread}/${old.id}`)) recordings.delete([this.#scope, old.thread, old.id]);
          }
        }
        for (const r of nextList) recordings.put({scope: this.#scope, thread: r.thread, id: r.recordingId, blob: r.blob});
        done(nextList.length);
      };
    }, ['recordings'], Math.max(this.#txTimeoutMs, 60000));
  }
  /** Every thread with its full messages (including archived chunks), for a backup or search. */
  async exportThreads() {
    return this.#tx('readonly', (store, done, abort, after, recordings, archives) => {
      const req = store.index('scope').getAll(this.#scope);
      req.onsuccess = () => {
        const rows = req.result || [];
        if (!rows.some(r => r._archivedCount)) { done(rows.map(row => this.#public(row))); return; }
        const areq = archives.index('scope').getAll(this.#scope);
        areq.onsuccess = () => {
          const byThread = new Map();
          for (const ch of areq.result || []) {
            if (!byThread.has(ch.thread)) byThread.set(ch.thread, []);
            byThread.get(ch.thread).push(ch);
          }
          done(rows.map(row => {
            const chunks = byThread.get(row.id);
            if (!chunks?.length) return this.#public(row);
            chunks.sort((a, b) => (a.seq || 0) - (b.seq || 0));
            return this.#public(row, [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])]);
          }));
        };
      };
    }, ['threads', 'archives'], Math.max(this.#txTimeoutMs, 60000));
  }
  /** Puts backup threads back with their ids, checked like new ones, in one transaction. replace: other threads go. */
  checkImport(threads) { this.#prepareThreads(threads); }
  #prepareThreads(threads) {
    if (!Array.isArray(threads)) throw fail('备份里的聊天记录无效');
    const now = this.#now();
    return threads.map(t => {
      if (!t || typeof t !== 'object' || !t.id) throw fail('备份里的聊天记录无效');
      if (t.partial === true) throw fail('不能用部分聊天窗口覆盖完整历史记录');
      const isGroup = t.type === 'group', isCrowd = isGroup && t.crowd === true;
      const members = [...new Set((Array.isArray(t.members) ? t.members : []).map(m => clip(m, 40).trim()).filter(Boolean))].slice(0, CHAT_STORE_LIMITS.members);
      const cleanName = clip(t.name, 40).trim();
      const cleanScene = isGroup && typeof t.scene === 'string' ? clip(t.scene, GROUP_LIMITS.scene).trim() : '';
      if (!isCrowd && !members.length) throw fail('备份里有一段聊天没有聊天对象');
      if (isCrowd && !cleanName && !members.length) throw fail('备份里有一段氛围群缺少群名');
      const messages = (Array.isArray(t.messages) ? t.messages : []).slice(-CHAT_STORE_LIMITS.messages).map(m => cleanMessage(m, clip(m?.id || this.#id(), 512), Number.isFinite(m?.at) ? m.at : now));
      const row = {scope: this.#scope, id: clip(t.id, 512), type: isGroup ? 'group' : 'dm', name: cleanName || members.join('、').slice(0, 40), members: isGroup ? members : [members[0]], pinned: t.pinned === true, muted: t.muted === true, ...(t.story === true ? {story: true} : {}), ...(Number.isFinite(t.openedAt) ? {openedAt: t.openedAt} : {}), ...(typeof t.label === 'string' && t.label.trim() ? {label: clip(t.label, 40).trim()} : {}), ...(isGroup && t.windowOf ? {windowOf: clip(t.windowOf, 512)} : {}), ...(isGroup ? {silenced: cleanSilenced(t.silenced, members)} : {}), ...(isGroup && t.watch === true ? {watch: true} : {}), ...(isGroup && t.left === true && t.watch !== true ? {left: true} : {}), ...(isCrowd ? {crowd: true} : {}), ...(cleanScene ? {scene: cleanScene} : {}), ...(isGroup && cleanNotice(t.notice) ? {notice: cleanNotice(t.notice)} : {}), ...(isGroup && Object.keys(cleanNicks(t.nicks)).length ? {nicks: cleanNicks(t.nicks)} : {}), ...(!isGroup && cleanPost(t.post).length ? {post: cleanPost(t.post)} : {}),
        unread: Math.max(0, Math.min(CHAT_STORE_LIMITS.messages, Math.round(Number(t.unread)) || 0)), createdAt: Number.isFinite(t.createdAt) ? t.createdAt : now, updatedAt: Number.isFinite(t.updatedAt) ? t.updatedAt : now, messages, ...(t.space ? {space: clip(t.space, 300)} : {}), ...(t.save ? {save: clip(t.save, 400)} : {}), ...(!isGroup && cleanFriend(t.friend) ? {friend: cleanFriend(t.friend)} : {}), ...(!isGroup && cleanBlocked(t.blocked) ? {blocked: cleanBlocked(t.blocked)} : {}), ...(!isGroup && Number.isFinite(t.befriended) && t.befriended > 0 ? {befriended: t.befriended} : {})};
      if (Array.isArray(t.readMessages)) row.readMessages = messages.filter(m => t.readMessages.includes(m.id)).map(m => m.id);
      if (Array.isArray(t.phoneReceipts)) row.phoneReceipts = [...new Set(t.phoneReceipts.filter(k => typeof k === 'string' && k).map(k => clip(k, 600)))].slice(-500);
      // 重新回复的版本 come along with a backup or a sync, while they still belong to the chat's last round.
      const alts = cleanAlts(t.alts, () => this.#id());
      if (alts && lastRound(messages).after === alts.after) row.alts = alts;
      return row;
    });
  }
  async importThreads(threads, {replace = false, merge} = {}) {
    const prepare = values => this.#prepareThreads(values);
    const rows = prepare(threads);
    return this.#tx('readwrite', (store, done, abort, after, recordings, archives) => {
      const discardLost = (old, next) => {
        const kept = next ? this.#recordingIds(next) : new Set();
        for (const recording of this.#recordingIds(old)) if (!kept.has(recording)) recordings.delete([this.#scope, old.id, recording]);
      };
      const putWithArchives = row => {
        this.#spillArchives(row, archives);
        store.put(indexedThread(row));
      };
      if (!replace) {
        let pending = rows.length;
        if (!pending) { done(0); return; }
        for (const row of rows) this.#get(store, row.id, old => {
          this.#deleteArchives(archives, row.id, () => {
            if (old) discardLost(old, row);
            putWithArchives(row);
            if (!--pending) done(rows.length);
          });
        });
        return;
      }
      const req = store.index('scope').getAll(this.#scope);
      req.onsuccess = () => {
        const existingRows = req.result || [];
        const applyReplace = fullExisting => {
          try {
            const incoming = merge ? prepare(merge(fullExisting)) : rows;
            const next = new Map(incoming.map(row => [row.id, row]));
            const clearAll = archives.index('scope').getAllKeys(this.#scope);
            clearAll.onsuccess = () => {
              for (const key of clearAll.result || []) archives.delete(key);
              for (const row of existingRows) {
                discardLost(row, next.get(row.id));
                if (!next.has(row.id)) store.delete([this.#scope, row.id]);
              }
              for (const row of next.values()) putWithArchives(row);
              done(next.size);
            };
          } catch (error) { abort(error); }
        };
        if (!merge || !existingRows.some(r => r._archivedCount)) {
          applyReplace(existingRows.map(row => this.#public(row)));
          return;
        }
        const areq = archives.index('scope').getAll(this.#scope);
        areq.onsuccess = () => {
          const byThread = new Map();
          for (const ch of areq.result || []) {
            if (!byThread.has(ch.thread)) byThread.set(ch.thread, []);
            byThread.get(ch.thread).push(ch);
          }
          applyReplace(existingRows.map(row => {
            const chunks = byThread.get(row.id);
            if (!chunks?.length) return this.#public(row);
            chunks.sort((a, b) => (a.seq || 0) - (b.seq || 0));
            return this.#public(row, [...chunks.flatMap(ch => ch.messages || []), ...(row.messages || [])]);
          }));
        };
      };
    }, true, Math.max(this.#txTimeoutMs, 60000));
  }
  close() { this.#closed = true; this.#summaries = null; this.#db?.close(); this.#db = null; }
}

// ---------- 聊天窗口 ----------
export { dmWindows, currentDm, groupKey, chatWindows, currentWindow } from './chat-windows.js';


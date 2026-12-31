// 保存到酒馆: the phone's own data (see SYNC_PARTS) kept as files in the tavern user's folder, so another browser or device
// of the same tavern account sees the same phone, and clearing a browser loses nothing.
// Settings already live in the tavern; encrypted keys optionally sync in st-iphonie-keys.json (core/key-vault.js);
// the voice cache stays local (a voice can be made again).
//
// Files (in data/<user>/user/files, written with the tavern's /api/files/upload):
//   st-iphonie-sync.json        {app, kind:'sync', format, savedAt, device, deviceName, parts:{part:{hash, count}}}
//   st-iphonie-keys.json        optional password-encrypted key vault (core/key-vault.js)
//   st-iphonie-chats.json       chat threads          st-iphonie-moments.json   朋友圈 posts
//   st-iphonie-notes.json       notes                 st-iphonie-photos.json    album index (no pictures)
//   st-iphonie-memories.json    complete chat books   st-iphonie-assistant.json assistant threads with memory: book | null
//   st-iphonie-forum.json, -peek, -music, -sounds, -paint, -ledger, -looks, -albums, -games, -wardrobe, -theater, -books, -vibes, -favorites, -references, -bookshelf, -phone  the same way
//   st-iphonie-p-<id>.<ext>     one file per picture, written once (a picture never changes); a photo made smaller by
//                               压缩旧图 is another picture, st-iphonie-p-<id>-c<when>.<ext>, and wins over the original
//   st-iphonie-m-, -s-, -v-, -f-, -r-<id>   a song, a sound, a vibe, a saved voice, a reference voice: one file each, like
//                               the pictures; a part's JSON lists them without the file (FILES)
//   st-iphonie-b-<id>.bin       a bookshelf original book file (when bookshelfFiles is enabled and within size cap)
//   st-iphonie-w-<id>-<when>.json   a work of 画画: its layers, a new file each time it was saved
//   st-iphonie-t-<id>-<when>.zip    a 主题 (core/looks.js), a new file each time it was saved
//
// A sync reads the tavern's copy first. A part changed only there is taken as it is (so deletions carry over); a part
// changed on both sides is merged item by item (the newer item wins, messages and comments are joined); then what
// changed here is written back. Each device remembers the hashes of the last copy it saw.
// What was deleted (a chat, a message, a post, a comment, a note, a photo) is remembered for a while, here and in the
// manifest, so a merge does not bring it back from a copy that still has it.
import {sha256Hex} from './hash.js';
import {KEY_VAULT_FILE} from './key-vault.js';

export const SYNC_FORMAT = 3;
export const SYNC_PARTS = Object.freeze({chats: '聊天记录', recordings: '语音录音', moments: '朋友圈', notes: '备忘录', photos: '相册', memories: '聊天记忆', assistant: '助手会话与记忆', forum: '论坛', peek: '查手机', books: '绘本', vibes: 'Vibe', favorites: '收藏的语音', references: '参考音频', music: '音乐', sounds: '音效', paint: '画画的作品', ledger: '账本', looks: '我的主题', albums: '相册的分类', games: '大游戏存档', wardrobe: '衣柜', theater: '小剧场', bookshelf: '书架'});
export const OPTIONAL_SYNC_PARTS = Object.freeze({phone: '当前手机外观'});
export const MANIFEST = 'st-iphonie-sync.json';
export const partFile = part => `st-iphonie-${part}.json`;
const EXT = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif'};
const packedAt = row => Number.isFinite(row?.packed?.at) ? row.packed.at : 0;
export const photoFile = row => `st-iphonie-p-${String(row.id).replace(/[^a-zA-Z0-9_-]/g, '_')}${packedAt(row) ? '-c' + packedAt(row).toString(36) : ''}.${EXT[row.type] || 'png'}`;
const plain = id => String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
const shortKeyHash = text => {
  const s = String(text || '');
  let h1 = 0x811c9dc5, h2 = 0x9e3779b1;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + (h2 >>> 16).toString(16).padStart(4, '0');
};
const SOUND_EXT = {'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/ogg': 'ogg'};
const voiceFile = letter => row => `st-iphonie-${letter}-${plain(row.id)}.${SOUND_EXT[row.mime || row.type] || 'bin'}`;
/** The file a row of a part has in the tavern, or null when it has none (a song from a music source, a 歌单). */
export const FILES = Object.freeze({
  photos: photoFile,
  recordings: row => {
    const tid = plain(row.thread || '').replace(/^_+|_+$/g, '').slice(0, 14) || 't';
    const rid = plain(row.recordingId || row.id || '').replace(/^_+|_+$/g, '').slice(0, 18) || 'r';
    const tag = shortKeyHash(`${row.thread || ''}/${row.recordingId || row.id || ''}`);
    return `st-iphonie-rec-${tid}-${rid}-${tag}.${SOUND_EXT[row.mime || row.type] || 'bin'}`;
  },
  music: row => row.kind === 'song' && row.origin !== 'source' ? voiceFile('m')(row) : null,
  sounds: voiceFile('s'),
  favorites: voiceFile('f'),
  references: voiceFile('r'),
  // A vibe's file changes as strengths are encoded for it: its time tells them apart.
  vibes: row => `st-iphonie-v-${plain(row.id)}-${(Number(row.updatedAt) || 0).toString(36)}.bin`,
  paint: row => `st-iphonie-w-${plain(row.id)}-${(Number(row.updatedAt) || 0).toString(36)}.json`,
  // A new name changes its row, not its file: made is when the file was written.
  looks: row => `st-iphonie-t-${plain(row.id)}-${(Number(row.made) || 0).toString(36)}.zip`,
  // Bookshelf original file (raw binary, synced when bookshelfFiles is on and within size cap).
  bookshelf: row => row.fileSynced ? `st-iphonie-b-${plain(row.id)}.bin` : null,
});

export function defaultSync() { return {enabled: false, bookshelfFiles: true, phoneAppearance: false, keyVault: false, hintDismissed: false}; }
export function normalizeSync(value) {
  return {
    enabled: value?.enabled === true,
    bookshelfFiles: value?.bookshelfFiles !== false,
    phoneAppearance: value?.phoneAppearance === true,
    keyVault: value?.keyVault === true,
    hintDismissed: value?.hintDismissed === true,
  };
}

const byId = list => [...list].sort((a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
const wholePart = part => part === 'memories' || part === 'assistant' || part === 'phone';
// Key order must not decide ties or keep equal books from converging after a store validates them.
const stableValue = value => Array.isArray(value) ? value.map(stableValue) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])])) : value;
const stableText = value => JSON.stringify(stableValue(value));
const rowTime = row => Number.isFinite(row.updatedAt) ? row.updatedAt : Number.isFinite(row.lastRead) ? row.lastRead : Number.isFinite(row.at) ? row.at : 0;
const newerWhole = (a, b) => rowTime(b) > rowTime(a) || (rowTime(b) === rowTime(a) && stableText(b) > stableText(a)) ? b : a;
/** The JSON that is compared and written for a part: items in id order, the album without its pictures. */
export function canonical(part, items) {
  if (part === 'photos') return byId(items.map(({id, name, type, size, createdAt, updatedAt, packed, info}) => ({id, name, type, size, createdAt, updatedAt, ...(packed ? {packed} : {}), ...(info ? {info} : {})})));
  if (wholePart(part)) return byId(items).map(stableValue);
  // The files are apart; a work's list has its small picture in its file too.
  if (part in FILES) return byId(items.map(({blob, thumb, layers, cover, ...row}) => row)).map(part === 'bookshelf' ? stableValue : row => row);
  return byId(items);
}
function readPart(text, part) {
  try { const rows = JSON.parse(text); if (!Array.isArray(rows)) throw Error(); return rows; }
  catch { throw Error(`酒馆里的 ${partFile(part)} 内容损坏，这次未完成同步；请先备份本机资料，再检查酒馆中的这份文件；不要反复重试`); }
}
export async function hashText(text) { return sha256Hex(text); }

const GONE_DAYS = 90, GONE_MAX = 3000;
const REMADE = new Set(['recordings', 'forum', 'peek', 'books', 'vibes', 'favorites', 'references', 'music', 'sounds', 'paint', 'ledger', 'looks', 'games', 'wardrobe', 'bookshelf', 'phone']);
/**
 * Deletions: {part: {key: at}}. The key is the item's id, or `itemId/childId` for a chat message or a post comment.
 * Joins several lists, keeps the last GONE_DAYS days and at most GONE_MAX keys a part (the newest).
 */
export function joinGone(lists, now = Date.now()) {
  const out = {}, since = now - GONE_DAYS * 864e5;
  for (const list of lists) for (const [part, keys] of Object.entries(list && typeof list === 'object' ? list : {})) {
    if (!(part in SYNC_PARTS) && !(part in OPTIONAL_SYNC_PARTS)) continue;
    if (!keys || typeof keys !== 'object') continue;
    for (const [key, at] of Object.entries(keys)) if (Number.isFinite(at) && at > since) (out[part] ||= {})[key] = Math.max(out[part][key] || 0, at);
  }
  for (const part of Object.keys(out)) {
    const keys = Object.entries(out[part]);
    if (keys.length > GONE_MAX) out[part] = Object.fromEntries(keys.sort((a, b) => b[1] - a[1]).slice(0, GONE_MAX));
  }
  return out;
}
/** A part's items without what was deleted. */
export function prune(part, items, gone = {}, revived = {}) {
  const has = key => Object.hasOwn(gone, key);
  const restoredKey = key => Math.max(revived[key] || 0, revived[key.split('/')[0]] || 0) > (gone[key] || 0);
  // Only an explicit backup restore can supersede an assistant deletion. Ordinary edits cannot revive old copies.
  const restored = x => restoredKey(String(x.id)) || (part === 'assistant' && Number.isFinite(x.restoredAt) && x.restoredAt > gone[String(x.id)]);
  // Here an id can come again (the same person's phone looked at again, today's 账本 after clearing it): what was made
  // after it was deleted is a new one, and only an older copy stays deleted.
  const remade = x => REMADE.has(part) && rowTime(x) > gone[String(x.id)];
  return items.filter(x => !has(String(x.id)) || restored(x) || remade(x)).map(x =>
    part === 'chats' && Array.isArray(x.messages) && x.messages.some(m => has(`${x.id}/${m.id}`)) ? {...x, messages: x.messages.filter(m => !has(`${x.id}/${m.id}`) || restoredKey(`${x.id}/${m.id}`))}
    : part === 'moments' && Array.isArray(x.comments) && x.comments.some(c => has(`${x.id}/${c.id}`)) ? {...x, comments: x.comments.filter(c => !has(`${x.id}/${c.id}`) || restoredKey(`${x.id}/${c.id}`))}
    : part === 'forum' && Array.isArray(x.replies) && x.replies.some(r => has(`${x.id}/${r.id}`)) ? {...x, replies: x.replies.filter(r => !has(`${x.id}/${r.id}`) || restoredKey(`${x.id}/${r.id}`))}
    : x);
}
const newer = (a, b, time) => (time(b) || 0) > (time(a) || 0) ? b : a;
const union = (a = [], b = [], key = x => x.id) => { const map = new Map(); for (const x of [...a, ...b]) map.set(key(x), x); return [...map.values()]; };
function mergeMessages(local = [], remote = []) {
  const messages = new Map(local.map(m => [m.id, m]));
  for (const incoming of remote) {
    const here = messages.get(incoming.id);
    if (!here) { messages.set(incoming.id, incoming); continue; }
    // Recall is irreversible, including messages saved before message versions existed.
    if ((here.kind === 'recall') !== (incoming.kind === 'recall')) { messages.set(here.id, here.kind === 'recall' ? here : incoming); continue; }
    const a = here.updatedAt || here.at || 0, b = incoming.updatedAt || incoming.at || 0;
    // Stable ties let two devices converge even when their clocks have the same millisecond.
    if (b > a || (b === a && JSON.stringify(incoming) > JSON.stringify(here))) messages.set(incoming.id, incoming);
  }
  return [...messages.values()].sort((a, b) => a.at - b.at);
}

/** Replays changes since the network snapshot over its result, inside the store's write transaction. */
function rebase(part, before, incoming, current) {
  const old = new Map(before.map(row => [row.id, row])), latest = new Map(current.map(row => [row.id, row]));
  const result = new Map(incoming.map(row => [row.id, row]));
  for (const id of old.keys()) if (!latest.has(id)) result.delete(id);
  for (const row of current) {
    const previous = old.get(row.id);
    if (!previous) { result.set(row.id, row); continue; }
    if (wholePart(part)) {
      // A book is one graph; an assistant's messages and book describe one revision. Never mix their fields.
      if (stableText(row) !== stableText(previous)) result.set(row.id, row);
      continue;
    }
    if (JSON.stringify(row) === JSON.stringify(previous)) continue;
    const merged = { ...(result.get(row.id) || row) };
    for (const key of new Set([...Object.keys(previous), ...Object.keys(row)])) {
      if (JSON.stringify(row[key]) === JSON.stringify(previous[key])) continue;
      if ((part === 'chats' && key === 'messages') || (part === 'moments' && key === 'comments') || (part === 'forum' && key === 'replies')) merged[key] = rebase('', previous[key] || [], merged[key] || [], row[key] || []).sort((a, b) => a.at - b.at);
      else if (part === 'chats' && key === 'phoneReceipts') merged[key] = [...new Set([...(merged[key] || []), ...(row[key] || [])])].slice(-500);
      else if (Object.hasOwn(row, key)) merged[key] = row[key];
      else delete merged[key];
    }
    result.set(row.id, merged);
  }
  return [...result.values()];
}
/** Both sides changed a part: joins them item by item; what either side deleted stays deleted. */
export function mergePart(part, local, remote, gone = {}, revived = {}) {
  local = prune(part, local, gone, revived); remote = prune(part, remote, gone, revived);
  const mine = new Map(local.map(x => [x.id, x])), out = [];
  for (const theirs of remote) {
    const here = mine.get(theirs.id);
    mine.delete(theirs.id);
    if (!here) { out.push(theirs); continue; }
    if (part === 'chats') {
      const base = newer(here, theirs, t => t.updatedAt);
      const messages = mergeMessages(here.messages, theirs.messages);
      const incoming = row => (row.messages || []).filter(m => m.from !== 'me' && !['system', 'notice', 'recall'].includes(m.kind));
      const read = new Set([here, theirs].flatMap(row => [...(row.readMessages || []), ...incoming(row).slice(0, Math.max(0, incoming(row).length - (row.unread || 0))).map(m => m.id)]));
      out.push({...base, ...((here.phoneReceipts || theirs.phoneReceipts) ? {phoneReceipts: [...new Set([...(here.phoneReceipts || []), ...(theirs.phoneReceipts || [])])].slice(-500)} : {}), messages, readMessages: messages.filter(m => read.has(m.id)).map(m => m.id), unread: incoming({messages}).filter(m => !read.has(m.id)).length});
    } else if (part === 'moments') {
      const image = (theirs.imageUpdatedAt || 0) > (here.imageUpdatedAt || 0) ? theirs : (here.imageUpdatedAt || 0) > (theirs.imageUpdatedAt || 0) ? here : null;
      const visWinner = (theirs.visibilityUpdatedAt || 0) > (here.visibilityUpdatedAt || 0) ? theirs : (here.visibilityUpdatedAt || 0) > (theirs.visibilityUpdatedAt || 0) ? here : null;
      const row = {...here, ...theirs, likes: [...new Set([...(here.likes || []), ...(theirs.likes || [])])], comments: union(here.comments, theirs.comments).sort((a, b) => a.at - b.at), photoId: theirs.photoId || here.photoId};
      if (image) for (const key of ['photoId','imageVersions','imageRemoved','imageState','imageNote','imageTags','imageUpdatedAt']) { if (Object.hasOwn(image, key)) row[key] = image[key]; else delete row[key]; }
      if (visWinner) {
        if (Object.hasOwn(visWinner, 'visibility')) row.visibility = visWinner.visibility; else delete row.visibility;
        if (Object.hasOwn(visWinner, 'visibilityUpdatedAt')) row.visibilityUpdatedAt = visWinner.visibilityUpdatedAt;
      }
      out.push(row);
    } else if (wholePart(part)) out.push(newerWhole(here, theirs));
    else if (part === 'notes') out.push(newer(here, theirs, n => n.updatedAt));
    // a photo made smaller (压缩旧图) on one side is smaller on both; otherwise this side's copy is the same picture
    else if (part === 'photos') out.push(packedAt(theirs) > packedAt(here) ? theirs : here);
    // A heart given on either side stays (the rare heart taken away on one side at the same time comes back: better than one lost).
    else if (part === 'albums') { const base = newer(here, theirs, rowTime), other = base === here ? theirs : here; out.push({...base, photos: [...new Set([...(base.photos || []), ...(other.photos || [])])]}); }
    else if (part === 'forum' && here.kind === 'forum') out.push({...here, ...theirs, likes: Math.max(here.likes || 0, theirs.likes || 0), heat: Math.max(here.heat || 0, theirs.heat || 0), liked: here.liked || theirs.liked, replies: union(here.replies, theirs.replies).sort((a, b) => a.at - b.at)});
    else if (part in SYNC_PARTS) out.push(newer(here, theirs, rowTime));
    else out.push(here);
  }
  return [...out, ...mine.values()];
}

/**
 * Runs one sync. stores: {read(part) → items (those with files: rows with blobs), write(part, items, {replace, merge}), fileBlob(part, row)}
 * write must run the synchronous merge(currentRows) callback inside the same transaction as its replacement.
 * files: {read(name, {blob}) → text | Blob | null, write(name, text | Blob), remove(name)}; memory: {hashes, savedAt}.
 * Returns {memory, pulled:[parts], pushed:[parts], merged:[parts], savedAt, remote}.
 */
export async function runSync({stores, files, memory = {}, readGone = () => memory.gone, readRestores = () => memory.restores, onRevived = () => {}, onPartApplied = () => {}, device = '', deviceName = '', now = () => Date.now(), parts = Object.keys(SYNC_PARTS)}) {
  const blobOf = (part, row) => stores.fileBlob ? stores.fileBlob(part, row) : stores.photoBlob(row);
  const hashes = {...(memory.hashes || {})}, pulled = [], pushed = [], merged = [];
  let gone = joinGone([memory.gone], now());
  let manifest = null;
  const raw = await files.read(MANIFEST);
  if (raw) {
    try { manifest = JSON.parse(raw); } catch { throw Error('酒馆里的同步文件读不出来（st-iphonie-sync.json），可以在酒馆的数据文件夹里删掉它再试'); }
    if (manifest?.app !== 'ST-iPhonie' || manifest.kind !== 'sync') throw Error('酒馆里的 st-iphonie-sync.json 不是小手机的同步文件');
    if (manifest.format > SYNC_FORMAT) throw Error('酒馆里的数据来自更新版本的插件，请先在这台设备上更新插件');
  }
  const remoteParts = manifest?.parts || {}, next = {};
  gone = joinGone([gone, manifest?.gone], now());
  // Restores are explicit operations, not ordinary row edits. Rebase their local tokens above the remote deletion
  // clocks on the next sync, including a remote deletion this device had not seen when the backup was imported.
  const localRevived = joinGone([memory.revived], now()), remoteRevived = joinGone([manifest?.revived], now());
  const localGone = joinGone([readGone()], now());
  gone = joinGone([gone, localGone], now());
  const appliedRestores = structuredClone(Object.fromEntries(Object.entries(readRestores() || {}).filter(([part]) => parts.includes(part))));
  for (const [part, keys] of Object.entries(appliedRestores)) {
    if (!Object.hasOwn(SYNC_PARTS, part) && !Object.hasOwn(OPTIONAL_SYNC_PARTS, part)) continue;
    for (const [id, token] of Object.entries(keys)) {
      if (!Number.isFinite(token)) continue;
      const deletions = Object.entries(gone[part] || {}).filter(([key]) => key === id || key.startsWith(id + '/'));
      const at = Math.max(now(), token, (remoteRevived[part]?.[id] || 0) + 1, ...deletions.map(([, n]) => n + 1));
      (localRevived[part] ||= {})[id] = at;
      // A child deleted locally AFTER the restore must still be deleted after the clock rebase.
      for (const [key, deleted] of Object.entries(localGone[part] || {})) if (key.startsWith(id + '/') && deleted > token) (gone[part] ||= {})[key] = Math.max(deleted, at + 1);
    }
  }
  const revived = joinGone([localRevived, remoteRevived], now());
  onRevived(localRevived, gone, revived);
  for (const part of parts) {
    gone = joinGone([gone, readGone()], now());
    let items = await stores.read(part);
    let text = JSON.stringify(canonical(part, items)), hash = await hashText(text);
    const remoteHash = remoteParts[part]?.hash, base = hashes[part];
    let result = prune(part, items, gone[part], revived[part]), changedHere = false, fromRemote = false;
    const remoteRestored = Object.entries(remoteRevived[part] || {}).some(([id, at]) => at > (localRevived[part]?.[id] || 0));
    if (remoteHash && remoteHash !== hash && (remoteHash !== base || remoteRestored)) {
      const body = await files.read(partFile(part));
      if (body === null) throw Error(`酒馆里少了 ${partFile(part)}，这次先不同步`);
      const theirs = readPart(body, part);
      changedHere = base !== undefined ? hash !== base : items.length > 0;
      if (Object.entries(localRevived[part] || {}).some(([id, at]) => at > (remoteRevived[part]?.[id] || 0))) changedHere = true;
      fromRemote = true;
      result = changedHere ? mergePart(part, items, theirs, gone[part], revived[part]) : prune(part, theirs, gone[part], revived[part]);
      // A newly restored snapshot wins over the older revision as a whole. Once both devices have that version,
      // ordinary chat/comment merging resumes; stale edits cannot replace restored fields on their first pull.
      const rows = new Map(result.map(row => [String(row.id), row]));
      for (const [side, own, other] of [[items, localRevived, remoteRevived], [theirs, remoteRevived, localRevived]])
        for (const row of side) if ((own[part]?.[row.id] || 0) > (other[part]?.[row.id] || 0)) {
          const [kept] = prune(part, [row], gone[part], revived[part]);
          if (kept) rows.set(String(row.id), kept);
        }
      result = [...rows.values()];
      if (part === 'photos') {
        const have = new Map(items.map(r => [r.id, r]));
        result = await Promise.all(result.map(async row => {
          const mine = have.get(row.id);
          if (mine && packedAt(mine) >= packedAt(row)) return mine;
          // theirs is new here, or was made smaller there: its picture (what was drawn with stays from here)
          const blob = await files.read(photoFile(row), {blob: true});
          return blob ? {...mine, ...row, blob: blob.slice(0, blob.size, EXT[row.type] ? row.type : blob.type)} : mine || null;
        }));
        result = result.filter(row => row?.blob);
      } else if (FILES[part]) {
        const have = new Map(items.map(r => [r.id, r])), fileOf = FILES[part], out = [];
        for (const row of result) {
          const mine = have.get(row.id), name = fileOf(row);
          // no file of its own, or the same one as here (and we already hold the blob)
          if (!name || (mine && fileOf(mine) === name && (part !== 'bookshelf' || mine.blob))) { out.push({...mine, ...row}); continue; }
          const blob = await files.read(name, {blob: true});
          if (blob) {
            const mime = part === 'bookshelf' ? (row.fileMime || blob.type) : (row.mime || row.type || blob.type);
            out.push({...mine, ...row, blob: blob.slice(0, blob.size, mime)});
          } else if (mine) out.push(mine);
          else if (part === 'bookshelf') out.push({...row, fileSynced: false});
        }
        result = out;
      }
    }
    if (fromRemote || JSON.stringify(canonical(part, result)) !== text) {
      const before = items;
      await stores.write(part, result, {replace: true, merge: current => {
        gone = joinGone([gone, readGone()], now());
        if (JSON.stringify(canonical(part, current)) !== text) changedHere = true;
        return prune(part, rebase(part, before, result, current), gone[part], revived[part]);
      }});
      if (fromRemote) (changedHere ? merged : pulled).push(part);
      items = await stores.read(part);
      text = JSON.stringify(canonical(part, items));
      hash = await hashText(text);
    }
    // Remember applied versions per part, even if a later part/network write fails. Merely seeing the manifest must
    // not mark all its restores as applied to rows that have not been read yet.
    onPartApplied(part, revived[part] || {});
    if (hash !== remoteHash) {
      const fileOf = FILES[part], obsolete = [];
      if (fileOf) {
        // The files first: a list in the tavern never names one that is not there.
        const theirs = new Set((remoteHash ? readPart(await files.read(partFile(part)) || '[]', part) : []).map(fileOf).filter(Boolean));
        const mine = new Set(items.map(fileOf).filter(Boolean));
        for (const row of items) { const name = fileOf(row); if (name && !theirs.has(name)) await files.write(name, await blobOf(part, row)); }
        for (const name of theirs) if (!mine.has(name)) obsolete.push(name);
      }
      await files.write(partFile(part), text);
      for (const name of obsolete) await files.remove(name).catch(() => {});
      pushed.push(part);
    }
    next[part] = {hash, count: items.length};
    hashes[part] = hash;
  }
  const told = Object.entries(gone).some(([part, keys]) => Object.entries(keys).some(([key, at]) => at > (manifest?.gone?.[part]?.[key] || 0)))
    || Object.entries(revived).some(([part, keys]) => Object.entries(keys).some(([key, at]) => at > (manifest?.revived?.[part]?.[key] || 0)));
  let remote = manifest ? {savedAt: manifest.savedAt, deviceName: manifest.deviceName || '', device: manifest.device || ''} : null;
  if (pushed.length || !manifest || told || manifest.format !== SYNC_FORMAT) {
    remote = {savedAt: now(), deviceName, device};
    await files.write(MANIFEST, JSON.stringify({app: 'ST-iPhonie', kind: 'sync', format: SYNC_FORMAT, ...remote, parts: {...remoteParts, ...next}, gone, revived}));
  }
  // The tavern's copy is now what this device holds.
  const restores = {};
  for (const [part, keys] of Object.entries(readRestores() || {})) for (const [id, at] of Object.entries(keys))
    if (at !== appliedRestores[part]?.[id]) (restores[part] ||= {})[id] = at;
  const appliedRevived = joinGone([localRevived, Object.fromEntries(parts.map(part => [part, revived[part]]))], now());
  return {memory: {hashes, savedAt: remote.savedAt, gone, revived: appliedRevived, restores}, pulled, pushed, merged, savedAt: remote.savedAt, remote};
}

/**
 * Deletes the phone's copy in the tavern: every picture, every part and the manifest (last, so a failed run can be
 * done again). Returns how many files it removed (0 when there was no copy). What is on this device stays.
 */
export async function removeSync(files) {
  const raw = await files.read(MANIFEST);
  const vault = await files.read(KEY_VAULT_FILE).catch(() => null);
  if (raw === null && vault === null) return 0;
  let parts = [];
  const own = [];
  if (raw !== null) {
    try { parts = Object.keys(JSON.parse(raw)?.parts || {}); } catch { /* Known lists below still identify this app's files. */ }
    for (const [part, fileOf] of Object.entries(FILES)) {
      const text = await files.read(partFile(part));
      if (text !== null) own.push(...readPart(text, part).map(fileOf).filter(Boolean));
    }
  }
  // Removing a file that is not there counts as removed.
  const names = [
    ...own,
    ...(raw !== null ? [...new Set([...Object.keys(SYNC_PARTS), ...Object.keys(OPTIONAL_SYNC_PARTS), ...parts])].map(partFile) : []),
    ...(vault !== null ? [KEY_VAULT_FILE] : []),
    ...(raw !== null ? [MANIFEST] : []),
  ];
  for (const name of names) await files.remove(name);
  return names.length;
}

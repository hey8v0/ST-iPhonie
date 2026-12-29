// Pure chat-window selection helpers extracted from core/chats.js.
// Leaf module: zero IDB or board/web-share imports so lightweight UI views (e.g. ui/journal.js)
// can resolve a contact's active DM window without pulling the full chat store.

const openedLast = (a, b) => Math.max(b.openedAt || 0, b.createdAt || 0) - Math.max(a.openedAt || 0, a.createdAt || 0);

/** A contact's private chats (聊天窗口), the one in use first: the one opened (or started) last. */
export function dmWindows(threads, name) {
  return (threads || []).filter(t => t.type === 'dm' && t.members.length === 1 && t.members[0] === name).sort(openedLast);
}

/** The private chat with a contact that is in use, or undefined. */
export const currentDm = (threads, name) => dmWindows(threads, name)[0];

/** Which group a group chat is a window of: the first one's id (windowOf), kept when that one is deleted. */
export const groupKey = t => t.windowOf || t.id;

/** The 聊天窗口 a chat belongs with, the one in use first: a contact's private chats, or one group's windows. */
export function chatWindows(threads, thread) {
  if (thread?.type !== 'group') return dmWindows(threads, thread?.members?.[0]);
  const key = groupKey(thread);
  return (threads || []).filter(t => t.type === 'group' && groupKey(t) === key).sort(openedLast);
}

/** The window in use among a chat's windows, or undefined. */
export const currentWindow = (threads, thread) => chatWindows(threads, thread)[0];

import {promptText} from './prompt-rules.js';
import {currentDm} from './chats.js';

export const readingThreadsKey = (companion, contactId) => 'readingThreads:' + JSON.stringify([contactId || '', companion]);

/** Recent text from the selected co-reading window of each book, for this exact contact. */
export function coReadingHistory(books, contact, user, limit) {
  if (!contact?.name || !(limit > 0)) return '';
  const key = readingThreadsKey(contact.name, contact.id);
  const rows = [];
  for (const book of books) {
    const state = book.settings?.[key];
    if (!Array.isArray(state?.rooms)) continue;
    const room = state.rooms.find(r => r?.id === state.active) || state.rooms[0];
    if (!Array.isArray(room?.messages)) continue;
    const recent = [];
    for (let i = room.messages.length - 1; i >= 0 && recent.length < limit; i--) {
      const m = room.messages[i];
      if (!m || !['me', 'ta'].includes(m.from) || m.photoId || typeof m.text !== 'string' || /^\[图片\]/.test(m.text)) continue;
      const text = m.text.trim().slice(0, 600);
      if (text) recent.push({at: Number(m.at) || 0, text, speaker: m.from === 'me' ? user : contact.name,
        title: String(book.title || '共读').replace(/\s+/g, ' ').slice(0, 100)});
    }
    rows.push(...recent.reverse());
  }
  rows.sort((a, b) => a.at - b.at);
  let remaining = 4000;
  const lines = [];
  for (const {title, text, speaker} of rows.slice(-limit).reverse()) {
    const line = `《${title}》 ${speaker}：${text.replace(/\r?\n/g, '\n  ')}`;
    if (line.length + 1 > remaining) break;
    remaining -= line.length + 1;
    lines.push(line);
  }
  return lines.reverse().join('\n');
}

export function readingSources(settings = {}) {
  return {userPersona:settings.withUserPersona !== false, persona: settings.withPersona !== false, lore: settings.withLore === true,
    story: settings.withStory === true, history: settings.withHistory === true};
}

// Only the visible excerpt crosses into chat. Never pass the book reader, archive, or later chapters.
export function readingContext(book, {chapter = 0, page = 1, text = '', annotation = false} = {}, prompts = {}) {
  return promptText(prompts, 'reading-together', 'rule', {'书名': String(book.title).slice(0, 100), '章节': String(book.chapters[chapter]?.title || '').slice(0, 100), '页码': page, '当前页': String(text).slice(0, 2200), '批注': annotation ? '这次只说一句简短的吐槽或感想，不超过四十字。' : '像在手机私聊里一样回应对方对这一页说的话。'});
}
export async function readingSend(api, book, visible, text, {blob = null, annotation = false, quote = ''} = {}) {
  if (!book.companion) throw Error('先选一个一起看书的人');
  const sources = readingSources(book.settings);
  if (annotation) return api.readingNote({sources, companion: book.companion, reading: readingContext(book, {...visible, annotation: true}, api.readState().promptRules), blob});
  const thread = currentDm(await api.listThreads(), book.companion) || await api.createThread({type: 'dm', members: [book.companion]});
  const context = readingContext(book, {...visible, annotation}, api.readState().promptRules);
  const messages = [{from: 'me', kind: 'text', text: String(text || '').trim() || '这一页你有什么感想？', ...(quote ? {quote: {from: `《${book.title}》`, text: String(quote).slice(0, 200)}} : {})}];
  const pageKey = JSON.stringify([book.id || book.title, visible.chapter, visible.para || 0]);
  const previous = blob ? await api.getThread(thread.id) : null;
  if (blob && !previous?.messages.some(m => m.readingPage === pageKey)) {
    const photo = await api.addPhoto({blob, name: `《${book.title}》第 ${visible.page} 页`});
    messages.unshift({from: 'me', kind: 'photo', readingPage: pageKey, photoId: typeof photo === 'string' ? photo : photo.id});
  }
  await api.appendChat(thread.id, messages, {read: true});
  await api.chatReply(thread.id, {reading: context, sources, pageKey: blob ? pageKey : ''});
  return api.getThread(thread.id);
}

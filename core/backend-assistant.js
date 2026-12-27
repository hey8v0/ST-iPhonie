// 助手会话与记忆 in the backend (core/backend.js): assistant settings, threads, messages, variants,
// branching/forking, editing, deletion, and thread-scoped memory books/vectors. Methods of TTSBackend
// kept in a module of their own (installAssistant puts them on its prototype).
import { ASSISTANT_LIMITS, ASSISTANT_IMAGE_SLOT, normalizeAssistant, validateAssistantPatch, assistantId, assistantMessage, assistantMeta, assistantThoughts, assistantClip, assistantFirstTitle, assertAssistantThread, assistantSummary } from './assistant.js';
import { bookId, emptyBook, cleanBook, pruneBook } from './memory.js';

const clone = value => structuredClone(value);

class AssistantMethods {
    /** Assistant settings never contain chat history or the tavern's assembled request context. */
    saveAssistant(patch) {
        validateAssistantPatch(patch);
        const next = this.getState();
        const proposed = { ...next.assistant, ...clone(patch) };
        if (proposed.activePreset !== 'companion' && !proposed.presets.some(p => p.id === proposed.activePreset)) throw Error('请选择存在的助手预设');
        next.assistant = normalizeAssistant(proposed);
        const result = this.save(next).assistant;
        this.emit('assistant', { settings: true });
        return result;
    }
    /** Assistant conversations belong to this account, independently of the open story/card. With a query: only those
     *  whose title or words have it (any case); one found in the words has match, the words around the first place. */
    async assistantThreads(query = '') {
        this.assertOpen();
        const rows = await this.apps.list('assistant'), wanted = typeof query === 'string' ? query.trim().toLowerCase() : '';
        if (!wanted) return rows.map(assistantSummary);
        const found = [];
        for (const thread of rows) {
            if (String(thread.title || '').toLowerCase().includes(wanted)) { found.push(assistantSummary(thread)); continue; }
            for (const m of thread.messages || []) {
                const words = (m.role === 'assistant' ? assistantThoughts(m.text, m.meta?.reasoningFormat).text : String(m.text || '')).replaceAll(ASSISTANT_IMAGE_SLOT, ' ');
                const at = words.toLowerCase().indexOf(wanted);
                if (at < 0) continue;
                const from = Math.max(0, at - 16);
                found.push({...assistantSummary(thread), match: (from ? '…' : '') + words.slice(from, at + wanted.length + 40).replace(/\s+/g, ' ').trim()});
                break;
            }
        }
        return found;
    }
    async assistantThread(id) {
        this.assertOpen();
        const thread = await this.apps.get(assistantId(id));
        return thread?.kind === 'assistant' ? assertAssistantThread(thread) : null;
    }
    // Assistant books share the conversation's database so edits and summary commits can
    // check the same revision in one transaction. Chat books keep their existing database.
    async assistantMemoryData(id, vector = false) {
        this.assertOpen(); assistantId(id);
        const key = vector ? 'vec:' + id : bookId(id), rows = await this.apps.getMany([id, key]);
        const thread = rows.get(id), doc = rows.get(key);
        if (thread?.kind !== 'assistant' || !doc || doc.memoryRevision !== (thread.memoryRevision || 0)) return vector ? null : emptyBook(id);
        return doc;
    }
    assistantMemoryBook(id) { return this.assistantMemoryData(id); }
    assistantMemoryVectors(id) { return this.assistantMemoryData(id, true); }
    async assistantMemoryChange(id, change, name = '', expectedRevision, expectedMemoryRevision) {
        this.assertOpen(); assistantId(id);
        const key = bookId(id);
        const saved = await this.apps.changeRelated(id, [key], (thread, docs) => {
            assertAssistantThread(thread);
            if ((expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) || (expectedMemoryRevision !== undefined && (thread.memoryRevision || 0) !== expectedMemoryRevision)) throw Error('助手会话或记忆已变化，这次整理没有写入');
            const old = docs.get(key), current = old?.memoryRevision === (thread.memoryRevision || 0) ? old : emptyBook(id, name);
            const next = {...cleanBook(change(clone(current))), memoryRevision: thread.memoryRevision || 0};
            next.threadId = id; next.id = key;
            thread.at = thread.updatedAt = Math.max(Date.now(), (thread.updatedAt || 0) + 1);
            docs.set(key, next); return next;
        });
        this.emit('memory', {threadId: id, persisted: true});
        return saved;
    }
    async assistantMemorySaveVectors(id, doc, expectedRevision, expectedMemoryRevision) {
        this.assertOpen(); assistantId(id);
        const key = 'vec:' + id;
        return this.apps.changeRelated(id, [key], (thread, docs) => {
            assertAssistantThread(thread);
            if ((expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) || (expectedMemoryRevision !== undefined && (thread.memoryRevision || 0) !== expectedMemoryRevision)) throw Error('助手会话或记忆已变化，检索缓存没有写入');
            const next = {...clone(doc), id: key, kind: 'vectors', threadId: id, at: Date.now(), memoryRevision: thread.memoryRevision || 0};
            docs.set(key, next); return next;
        });
    }
    async assistantMemoryRevise(id, change = null) {
        this.assertOpen(); assistantId(id);
        const key = bookId(id), vector = 'vec:' + id;
        const saved = await this.apps.changeRelated(id, [key, vector], (thread, docs) => {
            assertAssistantThread(thread);
            const old = docs.get(key), current = old?.memoryRevision === (thread.memoryRevision || 0) ? old : emptyBook(id, thread.title);
            const next = change ? cleanBook(change(clone(current))) : null;
            thread.memoryRevision = (thread.memoryRevision || 0) + 1;
            thread.at = thread.updatedAt = Math.max(Date.now(), (thread.updatedAt || 0) + 1);
            if (next) { next.threadId = id; next.id = key; next.memoryRevision = thread.memoryRevision; }
            docs.set(key, next); docs.set(vector, null);
            return next || emptyBook(id, thread.title);
        });
        this.emit('memory', {threadId: id, reset: true, persisted: true}); return saved;
    }
    assistantMemoryForget(id) { return this.assistantMemoryRevise(id).then(() => {}); }
    async newAssistantThread() {
        this.assertOpen();
        const now = Date.now(), thread = { id: 'assistant:' + crypto.randomUUID(), kind: 'assistant', title: '新对话', createdAt: now, updatedAt: now, at: now, messages: [] };
        const [saved] = await this.apps.put([thread]);
        this.emit('assistant', { threadId: saved.id, persisted: true });
        return saved;
    }
    async appendAssistantMessage(id, value, expectedLastId, expectedRevision) {
        this.assertOpen();
        if (expectedLastId != null && (typeof expectedLastId !== 'string' || !expectedLastId.trim() || expectedLastId.length > 200)) throw Error('助手消息定位无效');
        const message = assistantMessage(value);
        const saved = await this.apps.change(assistantId(id), thread => {
            assertAssistantThread(thread);
            if (expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) throw Error('助手会话已变化，这次回复没有写入');
            // Check and append share the same IndexedDB readwrite transaction, including across tabs.
            if (expectedLastId != null && thread.messages.at(-1)?.id !== expectedLastId) throw Error('助手会话已变化，这次回复没有写入');
            if (thread.messages.length >= ASSISTANT_LIMITS.messages) throw Error('这条助手会话已达到 500 条消息，请新建对话后继续');
            const now = Math.max(Date.now(), Number(thread.updatedAt || thread.at) + 1);
            message.at = now;
            if (message.role === 'user' && !thread.titleEdited && !thread.messages.some(item => item.role === 'user')) thread.title = assistantFirstTitle(message);
            thread.messages.push(message);
            thread.revision = (thread.revision || 0) + 1;
            thread.at = thread.updatedAt = now;
        });
        this.emit('assistant', { threadId: saved.id, persisted: true });
        return saved;
    }
    async mutateAssistantThread(id, mutate, {history = true, changedMessage = ''} = {}) {
        this.assertOpen();
        const saved = await this.apps.changeRelated(assistantId(id), [bookId(id), 'vec:' + id], (thread, docs) => {
            assertAssistantThread(thread);
            const before = history ? clone(thread.messages) : [];
            mutate(thread);
            if (history) {
                thread.revision = (thread.revision || 0) + 1;
                const old = docs.get(bookId(id)), revision = thread.memoryRevision || 0;
                const time = m => m.variants?.[0]?.at ?? m.at;
                const changed = before.filter(m => { const now = thread.messages.find(n => n.id === m.id); return !now || JSON.stringify([m.role, m.text, m.attachments]) !== JSON.stringify([now.role, now.text, now.attachments]); }).map(time);
                thread.memoryRevision = revision + 1;
                const left = thread.messages.map(m => ({id: m.id, at: time(m), from: m.role === 'user' ? 'me' : '助手', kind: 'text', text: m.text || '【附件】'}));
                const onlyLast = changedMessage && before.at(-1)?.id === changedMessage;
                docs.set(bookId(id), onlyLast && old?.memoryRevision === revision ? {...pruneBook(old, changed, left), memoryRevision: thread.memoryRevision} : null);
                docs.set('vec:' + id, null);
            }
            thread.at = thread.updatedAt = Math.max(Date.now(), Number(thread.updatedAt || thread.at) + 1);
            return thread;
        });
        this.emit('assistant', { threadId: saved.id, persisted: true, ...(history ? {memoryReset: true} : {}) }); return saved;
    }
    async renameAssistantThread(id, title) {
        if (typeof title !== 'string' || !title.trim() || title.trim().length > ASSISTANT_LIMITS.title) throw Error('会话名字请填写 1–80 个字符');
        return this.mutateAssistantThread(id, thread => { thread.title = title.trim(); thread.titleEdited = true; }, {history: false});
    }
    /** A message's words changed. A reply's thinking is kept apart (in meta.reasoning) and expectedText is its words as
     *  shown; a reply with a picture keeps its words. */
    async editAssistantMessage(id, messageId, text, expectedText) {
        const maxLen = Math.max(ASSISTANT_LIMITS.reply, ASSISTANT_LIMITS.text);
        if (typeof text !== 'string' || text.length > maxLen) throw Error(`消息格式无效或超过 ${maxLen} 字符`);
        return this.mutateAssistantThread(id, thread => {
            const message = thread.messages.find(m => m.id === messageId);
            if (!message) throw Error('这条消息已经不在了');
            if (message.role === 'user') {
                if (text.length > ASSISTANT_LIMITS.text) throw Error(`消息格式无效或超过 ${ASSISTANT_LIMITS.text} 字符`);
                if (expectedText !== undefined && message.text !== expectedText) throw Error('这条消息已经被修改，请重新打开编辑');
                if (!text.trim() && !message.attachments?.length) throw Error('消息不能为空');
                message.text = text.trim(); message.editedAt = Date.now();
                return;
            }
            if (message.meta?.image) throw Error('带图片的回复不能编辑');
            const parts = assistantThoughts(message.text, message.meta?.reasoningFormat);
            if (expectedText !== undefined && parts.text.trim() !== expectedText.trim()) throw Error('这条回复已经变了，请重新打开编辑');
            if (!text.trim()) throw Error('回复不能为空');
            const reasoning = [message.meta?.reasoning?.trim(), parts.reasoning.trim()].filter(Boolean).filter((value, i, all) => all.indexOf(value) === i).join('\n\n');
            const meta = assistantMeta({...message.meta, reasoning});
            message.text = text.trim(); message.meta = meta; message.editedAt = Date.now();
            const shown = message.selected || 0;
            if (Array.isArray(message.variants) && message.variants[shown]) message.variants[shown] = {...message.variants[shown], text: message.text, meta};
        });
    }
    /** 从这里新开: a new conversation with this one's messages up to that one (words, files and pictures as they are). */
    async forkAssistantThread(id, messageId) {
        const source = await this.assistantThread(id);
        if (!source) throw Error('这条助手会话已经不在了');
        const index = source.messages.findIndex(m => m.id === messageId);
        if (index < 0) throw Error('这条消息已经不在了');
        const now = Date.now(), title = assistantClip(source.title || '新对话', ASSISTANT_LIMITS.title - 4) + '（分叉）';
        const thread = { id: 'assistant:' + crypto.randomUUID(), kind: 'assistant', title, titleEdited: true, createdAt: now, updatedAt: now, at: now, messages: clone(source.messages.slice(0, index + 1)) };
        const [saved] = await this.apps.put([thread]);
        this.emit('assistant', { threadId: saved.id, persisted: true });
        return saved;
    }
    /** 接着写: the last reply's words and details, now that more was written after it. */
    async continueAssistantMessage(id, messageId, value, expectedRevision) {
        const result = assistantMessage({ ...value, role: 'assistant' });
        return this.mutateAssistantThread(id, thread => {
            if (expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) throw Error('助手会话已变化，这次回复没有写入');
            const message = thread.messages.at(-1);
            if (message?.id !== messageId || message.role !== 'assistant') throw Error('这条回复已经不是最后一条了');
            message.text = result.text;
            if (result.meta) message.meta = result.meta; else delete message.meta;
            const shown = message.selected || 0;
            if (Array.isArray(message.variants) && message.variants[shown]) message.variants[shown] = { text: result.text, at: message.at, ...(result.meta ? { meta: result.meta } : {}) };
        }, {changedMessage: messageId});
    }
    /** A title the model wrote: put on only while the conversation still has the one it started with (not renamed). */
    async autoTitleAssistantThread(id, title, expectedTitle) {
        const next = assistantClip(String(title || '').replace(/\s+/g, ' ').trim(), ASSISTANT_LIMITS.title);
        if (!next) return null;
        const thread = await this.assistantThread(id);
        if (!thread || thread.titleEdited || thread.title !== expectedTitle || thread.title === next) return thread;
        return this.mutateAssistantThread(id, row => { if (!row.titleEdited && row.title === expectedTitle) row.title = next; }, { history: false });
    }
    async deleteAssistantMessage(id, messageId) {
        return this.mutateAssistantThread(id, thread => {
            const index = thread.messages.findIndex(m => m.id === messageId);
            if (index < 0) throw Error('这条消息已经不在了');
            thread.messages.splice(index, 1);
        });
    }
    async selectAssistantVariant(id, messageId, selected) {
        return this.mutateAssistantThread(id, thread => {
            const message = thread.messages.find(m => m.id === messageId), variants = message?.variants;
            if (message?.role !== 'assistant' || !Array.isArray(variants) || !Number.isInteger(selected) || !variants[selected]) throw Error('这个回复版本已经不在了');
            message.selected = selected;
            message.text = variants[selected].text; message.meta = variants[selected].meta; message.at = variants[selected].at;
        }, {changedMessage: messageId});
    }
    async addAssistantVariant(id, messageId, value, expectedRevision) {
        const result = assistantMessage({...value, role: 'assistant'});
        return this.mutateAssistantThread(id, thread => {
            if ((thread.revision || 0) !== expectedRevision) throw Error('助手会话已变化，这次回复没有写入');
            const message = thread.messages.find(m => m.id === messageId);
            if (message?.role !== 'assistant') throw Error('这条回复已经不在了');
            const variants = message.variants || [{text: message.text, at: message.at, ...(message.meta ? {meta: message.meta} : {})}];
            if (variants.length >= ASSISTANT_LIMITS.variants) throw Error('这条消息已有 20 个回复版本');
            variants.push({text: result.text, at: result.at, meta: result.meta});
            message.variants = variants; message.selected = variants.length - 1;
            message.text = result.text; message.meta = result.meta; message.at = result.at;
        }, {changedMessage: messageId});
    }
    async clearAssistantThread(id) {
        return this.mutateAssistantThread(id, thread => {
            thread.messages = [];
            thread.titleEdited = false;
            thread.title = '新对话';
        });
    }
    async deleteAssistantThread(id) {
        this.assertOpen();
        const threadId = assistantId(id), thread = await this.apps.get(threadId);
        if (!thread) return false;
        assertAssistantThread(thread);
        await this.apps.removeMany([threadId, bookId(threadId), 'vec:' + threadId]);
        this.noteGone('assistant', [threadId], Math.max(thread.restoredAt || 0, thread.updatedAt || 0));
        this.emit('assistant', { threadId, deleted: true, persisted: true });
        return true;
    }
}

export function installAssistant(Backend) {
    for (const key of Object.getOwnPropertyNames(AssistantMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(AssistantMethods.prototype, key));
    }
}

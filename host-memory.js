// 记忆, tavern side: writes up the older messages of each phone chat in layers after replies (core/memory.js), and
// gives the chat, call, 查手机, 朋友圈 and (when switched on) story requests what a chat remembers: the written-up
// layers and the older messages that match what is being talked about now. Writing uses the 文字模型 and costs one
// request per summary; searching is local unless a 向量模型 is set up.
import {embedSpaceKey} from './core/embed.js';
import {currentDm} from './core/chats.js';
import {nextBatch, nextMerge, addNode, buildMemoryRequest, parseMemory, memoryText, chunks, recall, recallText, textKey, transcript, roots, storyMemoryText, filterStoryLinesForAudience, filterExactMessagesForAudience, scopeExactMessagesForAudience, STORY_DELIVERY_STATUS, unwritten, STORY_MEMORY} from './core/memory.js';
import {activeChatPreset, messageLine, timeSyncMode} from './core/chat.js';
import {formatPhoneTranscriptForStory, storyRangeOfMessages} from './core/prompt-time.js';

// How many requests one go may make: after a reply only a little (a long backlog is caught up over several replies),
// when the user asks for it more.
const AUTO_STEPS = 2, MANUAL_STEPS = 12;

export function createMemoryHost({context, settings, backend, notice = () => {}, storyHost = null, ensureStoryHost = null, storyClock = null}) {
  const busy = new Map(), status = new Map(), vectorRuns = new Map();
  let storyText = '', storyTimer = 0, storyRun = 0, storyError = '', storyDone = Promise.resolve(), storyFor = null, storyFinish = null, closed = false;
  // Which card and active chat save the story memory is for (so switching saves on the same card invalidates cache immediately).
  const cardKey = () => { const ctx = context(); return ctx ? `${ctx.groupId || ''}|${ctx.name2 || ''}` : ''; };
  const spaceIdentity = () => {
    const here = backend.here?.();
    if (here?.pending) return 'pending';
    return here?.key || backend.saveKey?.() || backend.cardKey?.() || '';
  };
  const currentTimeMode = () => timeSyncMode(settings());
  const timeOn = () => currentTimeMode() === 'real';
  const currentStoryFloor = () => {
    if (storyClock?.floor) return storyClock.floor();
    const chat = context()?.chat;
    return Array.isArray(chat) && chat.length ? chat.length - 1 : -1;
  };
  const currentStoryTime = () => String(storyClock?.latestTime?.() || '').trim();
  const storyKey = () => JSON.stringify([cardKey(), spaceIdentity(), currentTimeMode(), currentStoryFloor(), currentStoryTime()]);
  const userName = () => context()?.name1 || '我';
  const options = () => activeChatPreset(settings().chat).memory;
  const windowSize = () => activeChatPreset(settings().chat).history;
  const who = thread => thread.type === 'group' ? thread.name : thread.members[0] || thread.name;
  const note = (threadId, patch) => { status.set(threadId, {...status.get(threadId), ...patch}); backend.emit('memory', {threadId}); };

  /** Writes up what is due in one chat: batches of older messages, then merges. force: 立即整理. */
  function tidy(threadId, {force = false} = {}) {
    if (busy.has(threadId)) return busy.get(threadId);
    const job = (async () => {
      const o = options();
      if (!o.enabled && !force) return 0;
      let steps = 0, written = 0;
      note(threadId, {busy: true, error: ''});
      try {
        while (steps < (force ? MANUAL_STEPS : AUTO_STEPS) && !closed) {
          const thread = await backend.chats.get(threadId);
          if (!thread) return written;
          const book = await backend.memoryBook(threadId), name = who(thread), user = userName(), group = thread.type === 'group';
          const batch = nextBatch(thread, book, {window: windowSize(), batch: o.batch, force: force && !written});
          const merge = batch.length ? null : nextMerge(book, {stage: o.stage, epic: o.epic});
          if (!batch.length && !merge) break;
          steps++;
          const prompt = buildMemoryRequest(batch.length ? {prompts: settings().promptRules, level: 0, messages: batch, user, who: name, group} : {prompts: settings().promptRules, level: merge.level, nodes: merge.nodes, user, who: name, group});
          const text = parseMemory(await backend.generateText(context(), {use: 'memory', prompt, trimNames: false}));
          await backend.memoryChange(threadId, current => batch.length
            ? addNode(current, {level: 0, text, from: batch[0].at, to: batch.at(-1).at, count: batch.length, ...storyRangeOfMessages(batch)}, {through: batch.at(-1)})
            // The nodes merged may have been deleted or merged meanwhile: only those still open are covered.
            : addNode(current, {level: merge.level, text, covers: merge.nodes.map(n => n.id).filter(id => roots(current).some(r => r.id === id))}), name, book);
          written++;
        }
        note(threadId, {busy: false, error: '', at: Date.now()});
        if (written) refreshStory();
        return written;
      } catch (error) {
        note(threadId, {busy: false, error: error.message});
        if (force) throw error;
        return written;
      }
    })().finally(() => busy.delete(threadId));
    busy.set(threadId, job);
    return job;
  }
  /** After a reply (or a call) in a chat: write up in the background; failures are kept for the 记忆 page. */
  function after(threadId) { if (options().enabled) tidy(threadId).catch(() => {}); }

  /** Vectors of the pieces and of the query, when a 向量模型 is set up; null otherwise (or when it fails: local only). */
  async function vectors(threadId, pieces, query) {
    const run = (vectorRuns.get(threadId) || 0) + 1; vectorRuns.set(threadId, run);
    const current = () => !closed && vectorRuns.get(threadId) === run;
    if (!backend.embedReady()) { if (status.get(threadId)?.vectorError) note(threadId, {vectorError: ''}); return null; }
    try {
      const model = embedSpaceKey(settings().embed || {});
      const saved = await backend.memoryVectors(threadId);
      const items = saved?.model === model && !status.get(threadId)?.vectorDimensionChanged ? {...saved.items} : {};
      const missing = [...new Set(pieces.map(p => textKey(p.text)))].filter(key => !items[key]), texts = new Map(pieces.map(p => [textKey(p.text), p.text]));
      if (missing.length) {
        const made = await backend.embed(missing.map(key => texts.get(key)));
        missing.forEach((key, i) => { items[key] = made[i]; });
        // Only the pieces there still are.
        const keep = new Set(pieces.map(p => textKey(p.text)));
        for (const key of Object.keys(items)) if (!keep.has(key)) delete items[key];
        if (!current() || embedSpaceKey(settings().embed) !== model) return null;
      }
      const [q] = await backend.embed([query]);
      if (!current() || embedSpaceKey(settings().embed) !== model) return null;
      if (!q?.length || Object.values(items).some(vector => vector?.length !== q.length)) {
        // Refresh the whole cached space on the next recall if the provider changed its output dimensions.
        note(threadId, {vectorDimensionChanged: true});
        throw Error('向量维度已变化，下次召回会刷新向量。');
      }
      if (missing.length) await backend.memorySaveVectors(threadId, { model, items });
      if (status.get(threadId)?.vectorError) note(threadId, {vectorError: '', vectorDimensionChanged: false});
      return new Map([...Object.entries(items), ['query', q]]);
    } catch (error) {
      if (current()) note(threadId, {vectorError: error.message});
      return null;
    }
  }

  /**
   * What a chat remembers, for a request: the written-up layers and, when `query` (the latest messages) is given, the
   * older messages that match it. thread: the chat (with messages). Returns {text, used} — '' when memory is off.
   */
  async function contextFor(thread, {query = '', cap, recallCount, record = true, currentStoryFloor: storyFloor = -1} = {}) {
    const o = options();
    if (!o.enabled || !thread) return {text: '', used: null};
    const name = who(thread), book = await backend.memoryBook(thread.id);
    let found = [];
    const limit = recallCount ?? o.recall;
    if (limit && String(query).trim()) {
      const pieces = chunks(thread, {window: windowSize(), user: userName(), timestamps: timeOn()});
      if (pieces.length) found = recall(pieces, query, {limit, vectors: await vectors(thread.id, pieces, query)});
    }
    const timestamps = timeOn();
    const kept = memoryText(book, {who: thread.type === 'group' ? `群聊「${name}」` : `和${name}`, timestamps, currentStoryFloor: storyFloor, ...(cap ? {cap} : {})});
    const text = [kept, recallText(found, {who: thread.type === 'group' ? '群里' : `和${name}`, messages: thread.messages, user: userName(), timestamps})].filter(Boolean).join('\n\n');
    const used = {at: Date.now(), nodes: roots(book).length, recalled: found.map(p => ({from: p.from, to: p.to, score: p.score, text: p.text.slice(0, 300)})), vector: found.some(p => p.semantic !== null)};
    if (record) note(thread.id, {used});
    return {text, used};
  }
  /** The private chat with someone (their memory is what 查手机 and 朋友圈 can draw on). */
  async function privateChat(name) {
    const thread = currentDm(await backend.threads(), name);
    return thread ? backend.chats.get(thread.id) : null;
  }
  /** The memory of private chats with these people, for 查手机 and 朋友圈 (written-up layers only, kept short). */
  async function aboutPeople(names, {cap = 2500} = {}) {
    if (!options().enabled) return '';
    const parts = [];
    for (const name of names) {
      const thread = await privateChat(name);
      if (!thread) continue;
      const {text} = await contextFor(thread, {cap: Math.max(600, Math.floor(cap / Math.max(1, names.length))), recallCount: 0, record: false});
      if (text) parts.push(text);
    }
    return parts.join('\n\n');
  }

  // 正文: the phone chats with the people of the open card (their memory and the last messages), ready before inject()
  // asks, since the story's prompt is put together without waiting.
  function refreshStory(delay = 300) {
    if (closed) return;
    clearTimeout(storyTimer); storyFinish?.();
    const key = storyKey(), mode = currentTimeMode(), curFloor = currentStoryFloor(), curTime = currentStoryTime();
    const formatRecent = list => mode === 'real'
      ? transcript(list, userName(), {timestamps: true})
      : formatPhoneTranscriptForStory(list, userName(), {mode, currentFloor: curFloor, currentStoryTime: curTime, lineFn: messageLine});
    if (storyFor !== key) storyText = '';
    storyFor = key;
    // Only the latest run writes: an older one still reading (for the card open before) would put back its answer.
    const run = ++storyRun, put = text => { if (!closed && run === storyRun && key === storyKey()) storyText = text; };
    let finish;
    storyDone = new Promise(resolve => { finish = resolve; });
    storyFinish = finish;
    storyTimer = setTimeout(async () => {
      storyTimer = 0;
      try {
        const o = options(), ctx = context();
        if (!ctx || backend.here?.()?.pending) { put(''); return; }
        if (o.story) await moveOldSwitch(ctx);
        // 一直带着: the chats (of the card open now) the user marked, each with its written-up memory and every message
        // not written up yet, so nothing in between is missed; too many of those: the newest, and a write-up now.
        // Only the chats of the card open now: made in it, or with one of its characters.
        const key = backend.cardKey?.() || '', names = cardNames(ctx);
        const marked = (await backend.threads()).filter(t => t.story && ((key && t.space === key) || t.members.some(n => names.has(n))));
        const parts = [], user = userName(), budget = Math.max(1200, Math.floor(6000 / Math.max(1, marked.length)));
        for (const row of marked) {
          const thread = await backend.chats.get(row.id);
          if (!thread) continue;
          const name = who(thread), group = thread.type === 'group';
          const {text} = await contextFor(thread, {cap: budget, recallCount: 0, record: false, currentStoryFloor: curFloor});
          const fresh = unwritten(thread, o.enabled ? await backend.memoryBook(thread.id) : null).filter(m => m.kind !== 'system');
          const kept = [];
          for (let i = fresh.length - 1, size = 0; i >= 0; i--) {
            const line = formatRecent([fresh[i]]);
            if (kept.length && size + line.length > budget) break;
            kept.unshift(fresh[i]); size += line.length;
          }
          // (Not forced: forcing here wrote a summary of whatever few messages there were before every story reply,
          // so the book filled with 4- and 8-message 摘要 whatever 「每次整理多少条」 said. 0.9.46.)
          if (o.enabled && kept.length < fresh.length) tidy(thread.id).catch(() => {});
          const recent = kept.length ? `【${user}和${group ? `群聊「${name}」` : name}在手机上${text ? '后来' : ''}的聊天${kept.length < fresh.length ? `（最近 ${kept.length} 条）` : ''}】\n${formatRecent(kept)}` : '';
          if (text || recent) parts.push([text, recent].filter(Boolean).join('\n'));
        }
        const nowNote = curTime && (mode === 'story' || curFloor >= 4) ? `；当前正文时间：${curTime}` : '';
        put(parts.length ? `【小手机】（${user}和角色们在手机上聊过的事，角色都记得；剧情里自然提起就好，不用复述${nowNote}。注意区分先后时间：早于当前正文日期或更早轮次的手机聊天属于之前/昨天的往事，已经买完、做完或见过的事按过往已完成处理，不要当成今天刚发生）\n${parts.join('\n\n')}` : '');
        if (run === storyRun) storyError = '';
      } catch (error) { put(''); if (run === storyRun) storyError = error.message; }
      finally { finish(); if (storyFinish === finish) storyFinish = null; }
    }, delay);
    storyTimer.unref?.();
  }
  /** The characters of the card open now (the character, or the group's members). */
  function cardNames(ctx) {
    const names = new Set([ctx.name2].filter(Boolean));
    if (ctx.groupId) for (const member of ctx.groups?.find(g => g.id === ctx.groupId)?.members || []) { const n = ctx.characters?.find(c => c.avatar === member)?.name; if (n) names.add(n); }
    return names;
  }
  /**
   * Before 0.7.52 one switch (预设 → 聊天 → 记忆「正文也带上」) brought the open card's private chats; now each chat
   * has its own (带进剧情 → 一直带着). Those chats are marked once and the old switch is put off.
   */
  async function moveOldSwitch(ctx) {
    for (const name of cardNames(ctx)) {
      const thread = await privateChat(name);
      if (thread && !thread.story) await backend.chatMutate(thread.id, () => backend.chats.update(thread.id, {story: true})).catch(() => {});
    }
    const preset = activeChatPreset(settings().chat);
    try { backend.saveChatPreset({...preset, memory: {...preset.memory, story: false}}); } catch { /* tried again next time */ }
  }
  /** Waits (a little) for the story memory being worked out, so a story request right after changing cards has it. */
  async function storyReady(limit = 1500) {
    if (closed) return;
    // Replacing a scheduled run settles its old waiters; they follow the current run within the same deadline.
    if (storyFor !== storyKey()) refreshStory(0);
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), limit); timer.unref?.(); });
    try {
      while (!closed) {
        const run = storyRun, pending = storyDone;
        if (!await Promise.race([pending.then(() => true), timeout])) return;
        if (run === storyRun) return;
      }
    } finally { clearTimeout(timer); }
  }
  /** Prompt entries for inject(): the phone memory for the story, placed like 带进剧情. */
  function storyPlan() {
    if (closed || !storyText || storyFor !== storyKey()) return [];
    const i = activeChatPreset(settings().chat).injection, inChat = i.position === 'in_chat';
    return [{key: 'sttts.entry.memory', text: storyText, position: {in_chat: 1, in_prompt: 0, before_prompt: 2}[i.position], depth: inChat ? i.depth : 0, role: inChat ? {system: 0, user: 1, assistant: 2}[i.role] : 0}];
  }
  // The phone's chats change: worked out again (the tavern side calls refreshStory once the phone's data is open, and
  // when the open card or the settings change).
  const unsubscribe = backend.subscribe?.(event => {
    if (event.type === 'settings' || event.type === 'space' || event.type === 'partition') {
      if (storyFor !== storyKey()) { storyText = ''; refreshStory(0); }
    }
    else if (event.type === 'chat' && !event.typing || event.type === 'memory' && event.reset) refreshStory();
  });

  function audiencePeopleInfo() {
    let info = null;
    try { info = typeof storyHost === 'function' ? storyHost()?.getAudiencePeopleInfo?.() : storyHost?.getAudiencePeopleInfo?.(); } catch { info = null; }
    const contactNames = (backend?.contacts?.() || []).map(c => c?.name).filter(Boolean);
    const knownPeople = [...new Set([...(info?.knownPeople || []), ...contactNames])];
    return {
      knownPeople,
      aliasesByName: info?.aliasesByName || new Map(),
      homonymNames: info?.homonymNames || new Set(),
      boundNames: info?.boundNames || new Set(),
    };
  }

  /**
   * Unified cross-App story memory delivery with explicit status discrimination:
   * - `ok`: valid audience-scoped content returned
   * - `empty`: projection/filtering succeeded and legitimately yielded no deliverable content
   * - `unavailable`: story mode off, storyHost missing/inactive, or chat/save identity mismatch
   * - `error`: projection or filtering threw an exception
   * Under any restricted audience, `bakemono_memory` and `bakemono_memory_facts` are STRICTLY fail-closed:
   * empty / unavailable / error NEVER fall back to reading raw omniscient extensionPrompts!
   */
  function storyMemoryResult(audience = null, {cap = 4000, ignoreStoryMode = false, onlyBakemono = false} = {}) {
    if (!ignoreStoryMode && activeChatPreset(settings().chat).storyMode === 'off') {
      return {status: STORY_DELIVERY_STATUS.UNAVAILABLE, text: '', reason: 'story_mode_off', sources: []};
    }
    const keys = Array.isArray(options().storyKeys) ? options().storyKeys : [];
    const prompts = context()?.extensionPrompts;
    if (!audience || audience.mode === 'omniscient') {
      const omniKeys = onlyBakemono ? keys.filter(k => k === 'bakemono_memory' || k === 'bakemono_memory_facts') : keys;
      const text = storyMemoryText(prompts, omniKeys, cap);
      return {
        status: text ? STORY_DELIVERY_STATUS.OK : STORY_DELIVERY_STATUS.EMPTY,
        text,
        reason: text ? '' : 'empty_prompts',
        sources: omniKeys.map(key => ({key, status: text ? STORY_DELIVERY_STATUS.OK : STORY_DELIVERY_STATUS.EMPTY})),
      };
    }
    const peopleInfo = audiencePeopleInfo();
    const parts = [];
    const sourceStatuses = [];
    const activeStoryHost = typeof storyHost === 'function' ? storyHost() : storyHost;
    const wantsBakemono = onlyBakemono || keys.includes('bakemono_memory') || keys.includes('bakemono_memory_facts');
    const otherKeys = onlyBakemono ? [] : keys.filter(k => k !== 'bakemono_memory' && k !== 'bakemono_memory_facts');

    if (wantsBakemono) {
      let bakRes;
      if (typeof activeStoryHost?.getStoryMemoryResultForAudience === 'function') {
        try {
          const got = activeStoryHost.getStoryMemoryResultForAudience(audience, {cap});
          bakRes = got && typeof got === 'object'
            ? {status: got.status || STORY_DELIVERY_STATUS.ERROR, text: String(got.text || ''), reason: String(got.reason || '')}
            : {status: STORY_DELIVERY_STATUS.ERROR, text: '', reason: 'invalid_projection_result'};
        } catch (error) {
          bakRes = {status: STORY_DELIVERY_STATUS.ERROR, text: '', reason: String(error?.message || 'projection_error')};
        }
      } else if (typeof activeStoryHost?.getStoryMemoryForAudience === 'function') {
        try {
          const gotText = String(activeStoryHost.getStoryMemoryForAudience(audience, {cap}) || '').trim();
          bakRes = gotText
            ? {status: STORY_DELIVERY_STATUS.OK, text: gotText, reason: ''}
            : {status: STORY_DELIVERY_STATUS.EMPTY, text: '', reason: 'filtered_empty'};
        } catch (error) {
          bakRes = {status: STORY_DELIVERY_STATUS.ERROR, text: '', reason: String(error?.message || 'projection_error')};
        }
      } else {
        bakRes = {status: STORY_DELIVERY_STATUS.UNAVAILABLE, text: '', reason: 'story_host_unavailable'};
      }
      sourceStatuses.push({key: 'bakemono_memory', status: bakRes.status, reason: bakRes.reason, chars: bakRes.text.length});
      if (bakRes.status === STORY_DELIVERY_STATUS.OK && bakRes.text.trim()) {
        parts.push(bakRes.text.trim());
      }
    }

    if (otherKeys.length) {
      for (const key of otherKeys) {
        const rawVal = String(prompts?.[key]?.value || '').trim();
        if (!rawVal) {
          sourceStatuses.push({key, status: STORY_DELIVERY_STATUS.UNAVAILABLE, reason: 'empty_slot', chars: 0});
          continue;
        }
        try {
          const filtered = storyMemoryText(prompts, [key], cap, {audience, ...peopleInfo});
          if (filtered) {
            parts.push(filtered);
            sourceStatuses.push({key, status: STORY_DELIVERY_STATUS.OK, reason: '', chars: filtered.length});
          } else {
            sourceStatuses.push({key, status: STORY_DELIVERY_STATUS.EMPTY, reason: 'filtered_empty', chars: 0});
          }
        } catch (error) {
          sourceStatuses.push({key, status: STORY_DELIVERY_STATUS.ERROR, reason: String(error?.message || 'third_party_filter_error'), chars: 0});
        }
      }
    }

    const joined = parts.join('\n\n').trim();
    const text = joined.length > cap ? '……' + joined.slice(-cap) : joined;
    if (text) {
      return {status: STORY_DELIVERY_STATUS.OK, text, reason: '', sources: sourceStatuses};
    }
    const errSrc = sourceStatuses.find(s => s.status === STORY_DELIVERY_STATUS.ERROR);
    if (errSrc) return {status: STORY_DELIVERY_STATUS.ERROR, text: '', reason: errSrc.reason || 'filter_error', sources: sourceStatuses};
    const emptySrc = sourceStatuses.find(s => s.status === STORY_DELIVERY_STATUS.EMPTY);
    if (emptySrc) return {status: STORY_DELIVERY_STATUS.EMPTY, text: '', reason: emptySrc.reason || 'filtered_empty', sources: sourceStatuses};
    const unavailSrc = sourceStatuses.find(s => s.status === STORY_DELIVERY_STATUS.UNAVAILABLE);
    return {status: STORY_DELIVERY_STATUS.UNAVAILABLE, text: '', reason: unavailSrc?.reason || 'no_sources', sources: sourceStatuses};
  }

  /** 更早的剧情: what the picked memory plugins put into the tavern's extension prompts, scoped to the target audience. */
  function storyMemory(audience = null, optionsArg = {}) {
    const res = storyMemoryResult(audience, optionsArg);
    return res.status === STORY_DELIVERY_STATUS.OK ? res.text : '';
  }
  function filterStoryLines(lines, audience = null) {
    if (!audience || audience.mode === 'omniscient') return lines;
    try {
      return filterStoryLinesForAudience(lines, audience, audiencePeopleInfo());
    } catch {
      return [];
    }
  }
  function deliverExactForAudience(exact, audience = null, {cap = 4000} = {}) {
    if (!exact || !exact.available) {
      return {
        status: STORY_DELIVERY_STATUS.UNAVAILABLE,
        available: false,
        messages: [],
        reason: exact?.reason || 'exact_unavailable',
        filteredOutCount: 0,
        bakemonoReplaced: false,
      };
    }
    const msgs = Array.isArray(exact.messages) ? exact.messages : [];
    if (!audience || audience.mode === 'omniscient') {
      return {
        status: msgs.length ? STORY_DELIVERY_STATUS.OK : STORY_DELIVERY_STATUS.EMPTY,
        available: true,
        messages: msgs,
        reason: msgs.length ? '' : 'empty_exact',
        filteredOutCount: 0,
        bakemonoReplaced: false,
      };
    }
    try {
      const scoped = scopeExactMessagesForAudience(msgs, audience, {
        peopleInfo: audiencePeopleInfo(),
        prompts: context()?.extensionPrompts,
        keptPresetTexts: exact.keptPresetTexts || [],
        bakemonoProjection: () => storyMemoryResult(audience, {cap, ignoreStoryMode: true, onlyBakemono: true}),
      });
      return {available: true, ...scoped};
    } catch (error) {
      return {
        status: STORY_DELIVERY_STATUS.ERROR,
        available: true,
        messages: [],
        reason: String(error?.message || 'exact_delivery_error'),
        filteredOutCount: msgs.length,
        bakemonoReplaced: false,
      };
    }
  }
  function filterExactMessages(messages, audience = null, optionsArg = {}) {
    if (!audience || audience.mode === 'omniscient') return messages;
    return deliverExactForAudience({available: true, messages}, audience, optionsArg).messages;
  }
  /** Every extension prompt there is now (not the phone's own), for picking which hold story memory. */
  function storySources() {
    const prompts = context()?.extensionPrompts || {}, picked = new Set(options().storyKeys);
    const found = Object.entries(prompts).filter(([key, p]) => !key.startsWith('sttts.') && typeof p?.value === 'string' && p.value.trim())
      .map(([key, p]) => ({key, name: STORY_MEMORY[key] || '', chars: p.value.trim().length, text: p.value, position: p.position, depth: p.depth, role: p.role, preview: p.value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 90), picked: picked.has(key)}));
    // Picked keys that have nothing in them right now are listed too, so they can be unpicked.
    for (const key of picked) if (!found.some(x => x.key === key)) found.push({key, name: STORY_MEMORY[key] || '', chars: 0, preview: '', picked: true});
    return found;
  }

  async function ensureStoryReady() {
    if (closed || typeof ensureStoryHost !== 'function') return null;
    try { return await ensureStoryHost(); } catch { return null; }
  }
  return {
    storyMemory, storyMemoryResult, storySources, filterStoryLines, filterExactMessages, deliverExactForAudience, ensureStoryReady,
    tidy, after, contextFor, aboutPeople, storyPlan, storyReady, refreshStory,
    status: threadId => ({...status.get(threadId), busy: busy.has(threadId), ...(storyError ? {storyError} : {})}),
    close() { closed = true; ++storyRun; clearTimeout(storyTimer); storyFinish?.(); storyFinish = null; unsubscribe?.(); }
  };
}

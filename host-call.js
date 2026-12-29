// 来电, tavern side. One call at a time: it rings (the contact calling, or the user dialing), is answered, and each turn
// the contact's words are generated with the tavern's connected model (generateRaw) and read aloud with the contact's
// own voice through the normal player. A missed call gets a short voice message. When the call ends it is kept in
// the private chat with that contact. Nothing is written into the story.
import {currentDm} from './core/chats.js';
import {buildCallRequest, parseCallReply, CALL_LIMITS} from './core/call.js';
import {chatContacts, activeChatPreset, messageLine, scanTurns, cleanTagged, timeSyncMode} from './core/chat.js';
import {detectStoryAdvancement} from './core/prompt-time.js';
import {worldInfoFor, loreOptions} from './host-lore.js';
import {readStoryLines, readStoryExact} from './story-exact.js';
import {filterStoryLinesForAudience, filterExactMessagesForAudience} from './core/memory.js';
import {modelRules} from './core/state.js';

const DAY_KEY = 'st-iphonie-calls-day';
const today = () => new Date().toLocaleDateString('en-CA');

// timing (tests only): ring(), pick() give milliseconds instead of settings().calls.ring and a few random rings.
export function createCallHost({context, settings, backend, notice, ringing = () => {}, timing = {}, memory = null, journal = null, storyClock = null, exactReader = readStoryExact}) {
  let call = null, since = 0, ringTimer = 0, pickTimer = 0, seq = 0;

  const currentStoryFloor = () => {
    const chat = context()?.chat;
    return Array.isArray(chat) && chat.length ? chat.length - 1 : -1;
  };
  const currentStoryTime = () => String(storyClock?.latestTime?.() || '').trim();

  const userName = () => context()?.name1 || '我';
  const userPersona = () => String(context()?.powerUserSettings?.persona_description || '').slice(0, 1500);
  function card(name) {
    const c = context()?.characters?.find(ch => ch?.name === name);
    if (!c) return '';
    return [c.description, c.personality && '性格：' + c.personality].filter(Boolean).join('\n')
      .replaceAll('{{char}}', name).replaceAll('{{user}}', userName()).slice(0, 2000);
  }
  function contactOf(name) {
    const s = settings(), c = chatContacts(s).find(x => x.name === name);
    if (!c) throw Error(`联系人里没有「${name}」`);
    return {name, persona: c.persona || '', card: c.persona ? '' : card(name), voice: c.voice && s.general.voiceEnabled !== false, language: c.language || s.general.defaultLanguage};
  }
  /** What the phone shows: a copy without timers. */
  const snapshot = () => call && structuredClone({id: call.id, name: call.name, dir: call.dir, state: call.state, since: call.since, answeredAt: call.answeredAt,
    lines: call.lines, thinking: call.thinking, speaking: call.speaking, voiced: call.voiced, error: call.error, ended: call.ended || null, auto: call.auto});
  const emit = () => backend.emit('call', {call: snapshot()});
  // Each of the contact's lines shows where it is, as the story's waves do: heard 'pending' (not played yet),
  // 'generating', 'playing', 'played'. `playing` holds the lines being read now, in queue order.
  let playing = null;
  backend.subscribe?.(e => {
    if (e?.type !== 'playback' || !playing || !call) return;
    let changed = false;
    playing.forEach((line, k) => {
      const next = k < e.index ? 'played' : k === e.index ? (e.phase === 'generating' ? 'generating' : ['playing', 'paused'].includes(e.phase) ? 'playing' : line.heard) : line.heard === 'played' ? 'played' : 'pending';
      if (next !== line.heard) { line.heard = next; changed = true; }
    });
    if (changed) emit();
  });
  /** Reads lines aloud through the phone's earpiece (or as made, with 通话声音像听筒 off); their marks follow the player. */
  async function speak(c, lines) {
    const id = c.id, effect = settings().calls?.effect === false ? '' : 'phone';
    playing = lines;
    c.speaking = true; emit();
    try { await backend.player.start(lines.map(l => ({role: c.name, emotion: l.emotion, text: l.text, translation: l.translation, effect})), () => live(id), null, {ahead: true}); } catch { /* the words are on screen */ }
    // Read to the end (not stopped): every line was heard.
    if (playing === lines && /^播放完成/.test(backend.player.snapshot?.().message || '') && live(id)) for (const l of lines) l.heard = 'played';
    if (playing === lines) playing = null;
    if (call?.id === id) { c.speaking = false; emit(); }
  }
  const live = id => call?.id === id && call.state !== 'ended';

  async function dmThread(name) {
    const existing = currentDm(await backend.threads(), name);
    return existing || backend.chats.create({type: 'dm', members: [name], space: backend.here()?.card || backend.spaceKey(), ...(backend.saveKey() ? {save: backend.saveKey()} : {})});
  }
  /** Keeps the finished call in the private chat. A missed incoming call counts as unread. */
  async function keep(c, voicemail = []) {
    const thread = await dmThread(c.name);
    const duration = c.answeredAt ? Math.round((c.endedAt - c.answeredAt) / 1000) : 0;
    const message = {from: c.dir === 'in' ? c.name : 'me', kind: 'call', dir: c.dir, state: c.ended.state, duration, lines: c.lines, voicemail,
      ...(Number.isInteger(c.storyFloor) && c.storyFloor >= 0 ? {storyFloor: c.storyFloor} : {}),
      ...(c.storyTime ? {storyTime: c.storyTime} : {})};
    const saved = await backend.chatMutate(thread.id, () => backend.chats.append(thread.id, [message], {read: !(c.dir === 'in' && c.ended.state === 'missed')}));
    memory?.after(thread.id);
    return saved;
  }

  function start(name, dir, {reason = '', auto = false} = {}) {
    if (call && call.state !== 'ended') throw Error(call.name === name ? `正在和${name}通话` : `正在和${call.name}通话，先挂断再打`);
    const contact = contactOf(name);
    clearTimeout(ringTimer); clearTimeout(pickTimer);
    call = {id: ++seq, name, dir, state: 'ringing', since: Date.now(), answeredAt: 0, lines: [], thinking: false, speaking: false, voiced: contact.voice, error: '', reason, auto, contact, storyFloor: currentStoryFloor(), storyTime: currentStoryTime()};
    return call;
  }

  /** The contact calls the user. Rings for settings().calls.ring seconds; unanswered, it becomes a missed call. */
  function ring(name, options = {}) {
    const c = start(name, 'in', options), id = c.id;
    ringTimer = setTimeout(() => { if (live(id) && call.state === 'ringing') end('missed').catch(() => {}); }, timing.ring?.() ?? settings().calls.ring * 1000);
    emit();
    ringing(name, options);
    return snapshot();
  }
  /** The user calls a contact, who picks up after a few rings. */
  function dial(name) {
    const c = start(name, 'out'), id = c.id;
    pickTimer = setTimeout(() => { if (live(id) && call.state === 'ringing') connect('outgoing'); }, timing.pick?.() ?? 2500 + Math.round(Math.random() * 2500));
    emit();
    return snapshot();
  }
  function answer() {
    if (!call || call.state !== 'ringing' || call.dir !== 'in') throw Error('现在没有来电');
    clearTimeout(ringTimer);
    connect('incoming');
    return snapshot();
  }
  function connect(mode) {
    call.state = 'talking';
    call.answeredAt = Date.now();
    emit();
    turn(mode).catch(() => {});
  }
  function decline() {
    if (!call || call.state !== 'ringing') throw Error('现在没有来电');
    return end(call.dir === 'in' ? 'declined' : 'cancelled');
  }
  function hangup() {
    if (!call || call.state === 'ended') return Promise.resolve(null);
    if (call.state === 'ringing') return end(call.dir === 'in' ? 'declined' : 'cancelled');
    return end('answered');
  }
  /**
   * What the user says. Like the chat app, saying only puts the words in the call, so the user can say several things
   * in a row; the contact answers when the user asks with reply().
   */
  function say(text) {
    const words = String(text || '').trim().slice(0, 1000);
    if (!words) throw Error('先说点什么');
    if (!call || call.state !== 'talking') throw Error('通话已经结束了');
    if (call.speaking) backend.player.stop('你插话了');
    call.lines.push({from: 'me', text: words, translation: words, emotion: 'calm', at: Date.now()});
    if (call.lines.length > CALL_LIMITS.lines) call.lines = call.lines.slice(-CALL_LIMITS.lines);
    emit();
    return Promise.resolve(snapshot());
  }
  /** The contact answers everything said so far (or, when the user said nothing, goes on talking). */
  function reply() {
    if (!call || call.state !== 'talking') throw Error('通话已经结束了');
    if (call.thinking) throw Error(`${call.name}还在想，等一下`);
    if (call.speaking) backend.player.stop('你插话了');
    return turn('reply');
  }
  /** Asks again after a failed turn. */
  function retry() {
    if (!call || call.state !== 'talking' || call.thinking || !call.failedMode) return Promise.resolve();
    return turn(call.failedMode);
  }

  async function ask(mode, c) {
    const ctx = context();
    const s = settings(), preset = activeChatPreset(s.chat), user = userName(), thread = currentDm(await backend.threads(), c.name);
    const fullThread = thread ? await backend.chats.get(thread.id) : null;
    const nonSysHistory = (fullThread?.messages || []).filter(m => m.kind !== 'system');
    const history = nonSysHistory.slice(-CALL_LIMITS.history);
    const voiceFormat = backend.voiceFormat();
    const callAudience = {mode: 'character', character: c.name, characters: [c.name], app: 'call'};
    await memory?.ensureStoryReady?.();
    const callPeopleFallback = {knownPeople: (backend.contacts?.() || []).map(x => x?.name).filter(Boolean)};
    const scopeLines = lines => (memory?.filterStoryLines ? memory.filterStoryLines(lines, callAudience) : filterStoryLinesForAudience(lines, callAudience, callPeopleFallback));
    const exact = preset.storyMode === 'exact'
      ? await exactReader(context, preset, {audience: callAudience, filterAdded: scopeLines})
      : null;
    if (exact && !exact.available) backend.reportDiagnostic?.('正文读取', {message: exact.reason + '，已改用跟着酒馆'}, 'warn');
    const exactActive = Boolean(exact?.available);
    const floorTime = storyClock?.floorTime;
    const story = exactActive ? [] : await readStoryLines(ctx.chat || [], preset, user, s.narration, {meta: true, floorTime});
    let recentAfterChat = [];
    if (nonSysHistory.length && preset.storyMode !== 'off' && (preset.storyMode !== 'recent' || preset.context > 0)) {
      const {advanced, takeCount} = detectStoryAdvancement(nonSysHistory, ctx.chat || [], {skipTrailingUser: false, defaultTake: preset.context || 2});
      if (advanced) {
        if (story.length) {
          recentAfterChat = story.slice(-takeCount);
        } else if (exactActive && Array.isArray(ctx?.chat) && ctx.chat.length) {
          recentAfterChat = (await readStoryLines(
            ctx.chat.filter(m => !m?.extra?.isHidden),
            {...preset, storyMode: 'tavern', context: takeCount, storyEach: 900, storyTotal: 1800},
            user,
            s.narration,
            {meta: true, floorTime},
          )).slice(-takeCount);
        }
      }
    }
    const scopedStory = scopeLines(story);
    const scopedRecentAfterChat = scopeLines(recentAfterChat);
    const scopedExact = exactActive
      ? (memory?.deliverExactForAudience
        ? memory.deliverExactForAudience(exact, callAudience).messages
        : (memory?.filterExactMessages ? memory.filterExactMessages(exact.messages, callAudience) : filterExactMessagesForAudience(exact.messages, callAudience, callPeopleFallback, {prompts: ctx?.extensionPrompts, keptPresetTexts: exact.keptPresetTexts || []})))
      : [];
    const lore = preset.lore === false ? '' : await worldInfoFor(context, {...loreOptions(preset), ...(exactActive ? {excludeText: scopedExact.map(m => m.content).join('\n\n'), onlyBooks: preset.loreExtraBooks || []} : {}), report: (...args) => backend.reportDiagnostic?.(...args), persona: userPersona(), characters: c.contact.persona || c.contact.card || '',
      // (By turns, the chat before and what was said on the call: the tavern's 扫描深度 covers whole turns.)
      texts: [...scopedStory.map(r => `${r.name}: ${r.text}`), ...scanTurns([...history.map(m => ({me: m.from === 'me', text: messageLine(m, user)})),
        ...c.lines.map(l => ({me: l.from === 'me', text: `${l.from === 'me' ? user : c.name}: ${l.translation || l.text}`}))])],
      // (Who is calling and why, however deep the tavern scans.)
      always: [c.name, c.reason]});
    // 记忆: looked up on the call's first turn (with why the call was made and the last chat) and kept for the call.
    if (c.memory === undefined && memory && fullThread) {
      c.memory = (await memory.contextFor(fullThread, {query: [c.reason, ...history.slice(-4).map(m => messageLine(m, user))].filter(Boolean).join('\n')}).catch(() => ({text: ''}))).text;
    }
    let journalNote = '';
    if (journal?.chatContextFor) {
      try { journalNote = await journal.chatContextFor([c.name], {mode: 'character'}); } catch { /* optional */ }
    }
    const lifeNote = backend.lifeMemoryContext?.({audience: 'call', members: [c.name]}) || '';
    const momentNote = await backend.momentsContextFor?.({audience: 'call', members: [c.name], user, max: 3}).catch(() => '') || '';
    const combinedJournal = [journalNote, lifeNote, momentNote].filter(Boolean).join('\n\n');
    const timeMode = timeSyncMode(s);
    const storyTime = currentStoryTime() || c.storyTime || '';
    const prompt = buildCallRequest({exact: scopedExact, exactActive, prompts: s.promptRules, preset, mode, contact: c.contact, lines: c.lines, history, story: exactActive ? [] : scopedStory, recentAfterChat: scopedRecentAfterChat, journal: combinedJournal, user, userPersona: userPersona(),
      voiceFormat, voiceRules: c.voiced ? modelRules(s, [c.name]) : '', reason: c.reason, lore, memory: c.memory || '', earlier: exactActive ? '' : (memory?.storyMemory(callAudience) || ''), timeMode, storyTime});
    const text = cleanTagged(await backend.generateText(ctx, {use: 'call', prompt, trimNames: false}), preset.cleanTags);
    return parseCallReply(text, {name: c.name, user, voiceFormat, voiced: c.voiced});
  }

  /** One turn of the contact: generate, show, read aloud; hangs up afterwards when the contact wanted to. */
  async function turn(mode) {
    const c = call, id = c.id;
    c.thinking = true; c.error = ''; c.failedMode = null;
    emit();
    let found;
    try {
      found = await ask(mode, c);
      if (!found.lines.length && !found.hangup) throw Error(`没听清${c.name}说什么`);
    } catch (error) {
      if (!live(id)) return;
      c.thinking = false; c.failedMode = mode; c.error = error.message || '这次没有收到通话回复';
      emit();
      return;
    }
    if (!live(id)) return;
    c.thinking = false;
    const spokenAt = Date.now();
    const lines = found.lines.map(l => ({from: c.name, ...l, at: spokenAt, ...(c.voiced ? {heard: 'pending'} : {})}));
    c.lines.push(...lines);
    if (c.lines.length > CALL_LIMITS.lines) c.lines = c.lines.slice(-CALL_LIMITS.lines);
    if (c.voiced && lines.length) await speak(c, lines);
    else emit();
    if (found.hangup && live(id)) {
      // A short pause after the last words, like a real hang-up.
      await new Promise(resolve => setTimeout(resolve, timing.hang?.() ?? (c.voiced ? 600 : 1800)));
      if (live(id)) await end('answered', {by: c.name});
    }
  }

  async function end(state, {by = 'me'} = {}) {
    const c = call;
    if (!c || c.state === 'ended') return null;
    clearTimeout(ringTimer); clearTimeout(pickTimer);
    if (c.speaking) backend.player.stop('通话已结束');
    c.state = 'ended'; c.speaking = false; c.thinking = false; c.endedAt = Date.now();
    c.ended = {state, by, duration: c.answeredAt ? Math.round((c.endedAt - c.answeredAt) / 1000) : 0};
    emit();
    let voicemail = [];
    if (state === 'missed' && c.dir === 'in') {
      notice(`${c.name} 的未接来电`);
      try { voicemail = (await ask('voicemail', c)).lines.slice(0, 3); } catch { /* a missed call without a message */ }
    }
    try { await keep(c, voicemail); } catch (error) { notice('通话记录没有存上：' + error.message); }
    return snapshot();
  }

  /** Counts finished story replies; every `every` of them a character may call, at most `dailyMax` a day. */
  async function storyReplied() {
    const o = settings().calls;
    if (!o.auto) { since = 0; return; }
    if (++since < o.every || (call && call.state !== 'ended')) return;
    since = 0;
    let day = {day: today(), n: 0};
    try { const saved = JSON.parse(localStorage.getItem(DAY_KEY) || 'null'); if (saved?.day === day.day) day = saved; } catch { /* no storage: count this session only */ }
    if (day.n >= o.dailyMax) return;
    const callers = backend.contacts().filter(c => c.source === 'role' && c.voice), now = context()?.name2;
    const name = callers.find(c => c.name === now)?.name || callers[Math.floor(Math.random() * callers.length)]?.name;
    if (!name) return;
    try {
      ring(name, {auto: true});
      day.n++;
      try { localStorage.setItem(DAY_KEY, JSON.stringify(day)); } catch { /* counted for this session */ }
    } catch { /* a call already going on */ }
  }

  function dispose() { clearTimeout(ringTimer); clearTimeout(pickTimer); if (call?.speaking) backend.player.stop(); call = null; }

  /** A line of the contact's tapped again: read once more (not while the contact is thinking or speaking). */
  async function replay(index) {
    const c = call, line = c?.lines[index];
    if (!c || c.state !== 'talking' || !c.voiced || c.thinking || c.speaking || !line || line.from === 'me') return;
    await speak(c, [line]);
  }

  return {ring, dial, answer, decline, hangup, say, reply, retry, replay, storyReplied, dispose, status: snapshot};
}

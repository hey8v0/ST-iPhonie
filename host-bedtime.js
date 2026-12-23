// The host owns audio resources; the reading view stops them on exit.
import {bedtimeRequest, parseBedtime, createBedtimePlayer} from './core/bedtime.js';
import {filterExactMessagesForAudience} from './core/memory.js';
import {worldInfoFor, loreOptions} from './host-lore.js';
import {activeChatPreset} from './core/chat.js';
import {modelRules} from './core/state.js';
import {roleVolume} from './core/routes.js';
import {soundNames} from './core/sounds.js';
import {openBook as openReadingBook} from './core/bookshelf.js';
import {createSoundHost} from './host-sounds.js';
import {createMusicHost} from './host-music.js';

// Tiny valid 1-sample silent WAV used to unlock the persistent <audio> element synchronously inside the tap gesture,
// so iOS Safari / Android Chrome keep playback alive across screen-off, lock-screen, and tab switches.
const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

export function createBedtimeHost({
  context,
  settings,
  backend,
  doc = globalThis.document,
  lore = worldInfoFor,
  storyContext,
  memory = null,
  soundFactory = createSoundHost,
  musicFactory = createMusicHost,
  AudioClass = globalThis.Audio,
  mediaSession = globalThis.navigator?.mediaSession,
  audioSession = globalThis.navigator?.audioSession,
}) {
  let playTurn = 0, revealed = -1;
  let busy = false, sound = null, music = null, level = 1, voiceVolume = 1, closed = false, playbackRole = null;
  let voiceEl = null, voiceUrl = '', voiceAbort = null, voiceUnlocked = false, currentBook = null, prefetched = null, mediaPaused = false, resumeWaiter = null;
  const lowSettings = () => ({...settings(), sounds: {...settings().sounds, enabled: true, generate: false, ambienceVolume: .12 * level, sfxVolume: .25 * level}, music: {...settings().music, volume: .12 * level, mode: 'one'}});
  const emit = status => backend.emit('bedtime', {...status, index: revealed});
  const canUseMediaEl = () => typeof AudioClass === 'function' && typeof URL?.createObjectURL === 'function' && typeof backend.player?.make === 'function';

  function revokeVoiceUrl() {
    if (voiceUrl && voiceUrl.startsWith('blob:')) {
      try { URL.revokeObjectURL(voiceUrl); } catch {}
    }
    voiceUrl = '';
  }

  function ensureVoiceEl() {
    if (!voiceEl && canUseMediaEl()) {
      voiceEl = new AudioClass();
      voiceEl.preload = 'auto';
      try { voiceEl.playsInline = true; } catch {}
    }
    return voiceEl;
  }

  function primeBackgroundAudio() {
    try { if (audioSession && audioSession.type === 'auto') audioSession.type = 'playback'; } catch {}
    const el = ensureVoiceEl();
    if (!el || voiceUnlocked) return;
    voiceUnlocked = true;
    try {
      el.src = SILENT_WAV;
      el.volume = 0;
      const p = el.play?.();
      if (p?.then) p.then(() => { if (el.src === SILENT_WAV) el.pause?.(); }, () => { voiceUnlocked = false; });
    } catch { voiceUnlocked = false; }
  }

  function syncMediaSession(active, book = null, role = null) {
    if (!mediaSession) return;
    try {
      if (!active) {
        mediaSession.playbackState = 'none';
        for (const action of ['play', 'pause', 'stop']) {
          try { mediaSession.setActionHandler?.(action, null); } catch {}
        }
        return;
      }
      if (typeof globalThis.MediaMetadata === 'function' && book) {
        mediaSession.metadata = new globalThis.MediaMetadata({
          title: book.title || '睡前故事',
          artist: role?.name ? `${role.name} · 睡前故事` : 'ST-iPhonie 睡前故事',
        });
      }
      mediaSession.playbackState = mediaPaused ? 'paused' : 'playing';
      mediaSession.setActionHandler?.('pause', () => {
        mediaPaused = true;
        try { voiceEl?.pause?.(); } catch {}
        try { mediaSession.playbackState = 'paused'; } catch {}
      });
      mediaSession.setActionHandler?.('play', () => {
        mediaPaused = false;
        const wake = resumeWaiter;
        resumeWaiter = null;
        if (wake) wake();
        else try { voiceEl?.play?.().catch?.(() => {}); } catch {}
        try { mediaSession.playbackState = 'playing'; } catch {}
      });
      mediaSession.setActionHandler?.('stop', () => stop());
    } catch {}
  }

  function prefetchNextSay(fromIndex, signal) {
    if (!currentBook?.bedtime?.steps || !playbackRole || typeof backend.player?.make !== 'function') return;
    const steps = currentBook.bedtime.steps;
    for (let i = fromIndex + 1; i < steps.length; i++) {
      if (steps[i]?.kind !== 'say') continue;
      if (prefetched?.index === i) return;
      const s = {...settings(), routes: [playbackRole]};
      const step = steps[i];
      const promise = backend.player.make({...step, role: playbackRole.name}, playbackRole, s, signal).catch(() => null);
      prefetched = {index: i, promise};
      return;
    }
  }

  async function playBlobOnElement(blob, signal, onStart) {
    const el = ensureVoiceEl();
    if (!el) throw Error('当前环境不支持后台音频播放');
    revokeVoiceUrl();
    voiceUrl = URL.createObjectURL(blob);
    el.src = voiceUrl;
    el.volume = Math.min(1, Math.max(0, voiceVolume * roleVolume(playbackRole) * level));
    return new Promise((resolve, reject) => {
      let settled = false, started = false;
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
        el.removeEventListener?.('ended', onEnded);
        el.removeEventListener?.('error', onError);
        el.removeEventListener?.('playing', onPlaying);
      };
      const done = err => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err); else resolve();
      };
      const onPlaying = () => {
        if (started) return;
        started = true;
        onStart?.();
      };
      const onEnded = () => done();
      const onError = () => done(Error('故事音频播放失败'));
      const onAbort = () => {
        try { el.pause?.(); } catch {}
        done(new DOMException('已停止', 'AbortError'));
      };
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, {once: true});
      el.addEventListener?.('playing', onPlaying);
      el.addEventListener?.('ended', onEnded);
      el.addEventListener?.('error', onError);
      const startPlay = () => {
        try {
          const res = el.play?.();
          if (res?.then) {
            res.then(() => { onPlaying(); }, err => {
              if (signal.aborted) { done(new DOMException('已停止', 'AbortError')); return; }
              done(err || Error('音频播放被浏览器拦截，请回到页面再点一次播放'));
            });
          } else {
            onPlaying();
          }
        } catch (err) { done(err); }
      };
      if (!mediaPaused) {
        startPlay();
      } else {
        // Respect lock-screen pause between lines until resumed or aborted.
        resumeWaiter = () => {
          if (settled || signal.aborted) return;
          startPlay();
        };
      }
    });
  }

  const player = createBedtimePlayer({
    read: async line => {
      const now = player.status();
      if (canUseMediaEl()) {
        const ctrl = voiceAbort = new AbortController();
        const s = {...settings(), routes: [playbackRole]};
        let made = null;
        if (prefetched?.index === now.index) {
          const hit = prefetched;
          prefetched = null;
          made = await hit.promise;
        }
        if (ctrl.signal.aborted || closed) return;
        if (!made?.blob) {
          made = await backend.player.make({...line, role: playbackRole.name}, playbackRole, s, ctrl.signal);
        }
        if (ctrl.signal.aborted || closed) return;
        if (!made?.blob) throw Error('故事声音生成失败');
        prefetchNextSay(now.index, ctrl.signal);
        try {
          await playBlobOnElement(made.blob, ctrl.signal, () => {
            const cur = player.status();
            revealed = cur.index;
            emit(cur);
          });
        } catch (err) {
          if (err?.name === 'AbortError' || ctrl.signal.aborted) return;
          throw err;
        } finally {
          if (voiceAbort === ctrl) voiceAbort = null;
        }
        return;
      }
      await backend.player.start([{...line, role: playbackRole.name}], () => !closed, {...settings(), routes: [playbackRole]}, {
        onStart() { const cur = player.status(); revealed = cur.index; emit(cur); },
      });
      if (backend.player.phase === 'error') throw Error(backend.player.message || '故事播放失败');
    },
    cue: step => sound?.cue(step),
    gain: value => {
      level = value;
      if (voiceEl) voiceEl.volume = Math.min(1, Math.max(0, voiceVolume * roleVolume(playbackRole) * value));
      backend.player.sink?.setVolume?.(voiceVolume * value);
      sound?.refresh();
      music?.level?.();
    },
    stopAudio: () => {
      mediaPaused = false;
      resumeWaiter = null;
      prefetched = null;
      currentBook = null;
      voiceAbort?.abort();
      voiceAbort = null;
      if (voiceEl) { try { voiceEl.pause?.(); } catch {} }
      revokeVoiceUrl();
      syncMediaSession(false);
      backend.player.stop();
      sound?.close(); sound = null;
      music?.close(); music = null;
    },
    onChange: emit,
  });
  function stop() { playTurn++; if (player.status().playing) player.stop(); }
  const roles = () => settings().routes.filter(r => r.name !== '旁白' && r.voice);
  function narrator(book) {
    const all = backend.settings?.routes || settings().routes;
    const matches = all.filter(r => book.bedtime.roleId ? r.id === book.bedtime.roleId : r.name === book.bedtime.role);
    if (matches.length > 1) throw Error('有多个同名讲述者，请在角色 App 确认原故事的讲述者');
    if (!matches[0]?.voice) throw Error('讲述者的声音已移除，请先在角色 App 选好声音');
    return matches[0];
  }
  async function source(id, chapter = 0) {
    const row = await backend.bookshelf.get(id), file = await backend.bookshelf.files.get(id);
    if (!row || !file?.blob || row.type === 'comic') throw Error('请选择书架里的文字书');
    const opened = await openReadingBook(file.blob, row.name || row.title, doc?.defaultView?.DOMParser || globalThis.DOMParser);
    const index = Math.max(0, Math.min(opened.chapters.length - 1, Number(chapter) || 0)), part = await opened.chapter(index);
    return {title: row.title, chapter: index, chapters: opened.chapters.map(c => c.title), paragraphs: part.text.split(/\n\s*\n|\n/).filter(x => x.trim())};
  }
  async function create(form = {}) {
    if (busy) throw Error('故事正在写，请稍等');
    const role = roles().find(r => r.name === form.role);
    if (!role) throw Error('先在角色 App 为讲故事的人选好声音');
    busy = true; emit({busy: true});
    try {
      const s = structuredClone(settings()), sounds = soundNames(await backend.listSounds()), format = backend.voiceFormat(), rules = modelRules(s);
      const ctx = context(), preset = activeChatPreset(s.chat);
      const chat = ctx.chat, chatId = ctx.getCurrentChatId?.();
      let reference = '';
      if (!form.sourceId && form.plot === 'story') {
        if (ctx.streamingProcessor && !ctx.streamingProcessor.isFinished) throw Error('请等正文生成结束再开始故事');
        const snapshot = await storyContext(ctx, {settings:s});
        const bedtimeAudience = {mode: 'character', character: role.name, characters: [role.name], app: 'bedtime'};
        const rawMessages = Array.isArray(snapshot?.messages) ? snapshot.messages : [];
        const keptPresetTexts = Array.isArray(snapshot?.keptPresetTexts) ? snapshot.keptPresetTexts : [];
        const scopedMessages = memory?.deliverExactForAudience
          ? memory.deliverExactForAudience({available: true, messages: rawMessages, keptPresetTexts}, bedtimeAudience).messages
          : filterExactMessagesForAudience(rawMessages, bedtimeAudience, {knownPeople: (backend.contacts?.() || []).map(c => c?.name).filter(Boolean)}, {prompts: ctx?.extensionPrompts, keptPresetTexts});
        reference = scopedMessages.map(m => typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.filter(p=>p.type==='text').map(p=>p.text).join(' ') : '')).filter(Boolean).join('\n\n');
        if (!reference.trim() && !rawMessages.length) throw Error('没有可用的正文文字，请先生成一条正文或选择独立故事');
        if (reference.trim()) reference = '【正文参考资料，仅参考人物、记忆和情节】\n' + reference;
      } else if (!form.sourceId && form.world !== false) {
        const world = await lore(() => ctx, {...loreOptions(preset), texts:[], extraBooks:[...new Set([...(preset.loreExtraBooks || []), ...(form.extraBooks || [])])], skipBooks:form.skipBooks || [], skipEntries:form.skipEntries || [], strictFilter:true,
          always: [role.name, form.kind, form.wish], characters: role.persona || ''});
        if (world) reference = '【世界书】\n' + world;
      }
      if (context().chat !== chat || context().getCurrentChatId?.() !== chatId) throw Error('聊天已切换，请重新开始');
      const request = original => bedtimeRequest({settings: s, role, kind: form.kind, minutes: form.minutes, wish: String(form.wish || '').slice(0, 500), format, rules, sounds, original, reference});
      let steps = [], title = '', position = {};
      const ask = async original => {
        const text = await backend.generateText(ctx, {use: 'book', prompt: request(original), trimNames: false, responseLength: original ? 8192 : Number(form.minutes) === 15 ? 16000 : 8192});
        if (closed) throw Error('睡前故事已关闭');
        return {text, steps: parseBedtime(text, {format, role: role.name, sounds, original})};
      };
      if (form.sourceId) {
        const part = await source(form.sourceId, form.chapter), start = Math.max(0, Math.trunc(Number(form.paragraph) || 0));
        const paragraphs = part.paragraphs.slice(start);
        if (!paragraphs.length) throw Error('这个起点后面没有文字');
        // Annotate a bounded listening session paragraph by paragraph; every saved character is checked.
        let count = 0; const target = ([3, 8, 15].includes(Number(form.minutes)) ? Number(form.minutes) : 3) * 180;
        for (const original of paragraphs) { steps.push(...(await ask(original)).steps); count += original.length; if (count >= target) break; }
        title = part.title; position = {sourceId: form.sourceId, chapter: part.chapter, paragraph: start};
      } else {
        const got = await ask(''); steps = got.steps;
        title = got.text.match(/<title>([^<]+)<\/title>/)?.[1] || `${role.name}的睡前故事`;
      }
      const book = await backend.library.saveBook({id: 'b-' + crypto.randomUUID(), title, author: role.name, spreads: [], bedtime: {role: role.name, roleId: role.id, kind: form.kind, minutes: form.minutes, steps, ...position}});
      backend.emit('library', {collection: 'books'}); return book;
    } finally { busy = false; emit({busy: false}); }
  }
  let mix = {song: '', effects: true}, mixRevision = 0;
  async function adjust(options) {
    const turn = ++mixRevision;
    mix = {...mix, ...options};
    if (!player.status().playing) return;
    if (!mix.effects) { sound?.close(); sound = null; }
    if ('song' in options) { music?.close(); music = null; }
    if (mix.effects && !sound) {
      const own = sound = soundFactory({context, settings: lowSettings, backend, doc});
      await own.unlock();
      if (own === sound) await own.reload();
    }
    if (turn !== mixRevision || !player.status().playing || music || !mix.song) return;
    const track = (await backend.listSongs()).find(s => s.id === mix.song);
    if (track && turn === mixRevision && player.status().playing) {
      music = musicFactory({context, settings: lowSettings, backend, doc});
      await music.play({...track, bg: true});
    }
  }
  async function play(id, {timer = 0, song = '', effects = true} = {}) {
    const turn = ++playTurn;
    // Unlock the persistent <audio> element synchronously inside the user tap gesture before any await,
    // so mobile browsers keep background / screen-off playback alive.
    primeBackgroundAudio();
    const book = await backend.library.getBook(id);
    if (closed || turn !== playTurn) return;
    if (!book?.bedtime?.steps.length) throw Error('这个故事没有可播放的台词');
    const role = narrator(book);
    if (!player.status().playing) voiceVolume = backend.player.sink?.getVolume?.() ?? 1;
    player.stop();
    revealed = -1; playbackRole = role; currentBook = book; mediaPaused = false;
    syncMediaSession(true, book, role);
    return player.play(book, timer, () => adjust({song, effects}));
  }
  async function audio(id) {
    const book = await backend.library.getBook(id);
    if (!book?.bedtime?.steps.length) throw Error('这个故事没有可下载的台词');
    const role = narrator(book), s = {...settings(), routes: [role]}, clips = [];
    for (const step of book.bedtime.steps) {
      if (step.kind !== 'say') continue;
      const made = await backend.player.make({...step, role: role.name}, role, s, new AbortController().signal);
      if (!made?.blob) throw Error('故事声音未能完整导出，请重试');
      clips.push(made.blob);
    }
    return clips;
  }
  return {create, roles, source, play, adjust, audio, stop, status: () => ({...player.status(), index:revealed, busy}), close() { closed = true; stop(); }};
}

import { buildRequest } from './providers.js';
import { TTSParameters, playbackRateFor } from './parameters.js';
import { findRoute, roleVolume } from './routes.js';
import { requestHash } from './cache.js';
import { effectChain, lineEffect } from './voice-fx.js';
import { audioKind, unpacked, mp3FromFrame, undecodable } from './audio-bytes.js';
import { mouthShape } from './model-files.js';
import { joinAudio } from './audio-join.js';

// A refusal because the line is too long (自己的接口 shaped like OpenAI's, ElevenLabs), not a reference audio. A 413 is
// not one: that is a request too big, most often for the reference audio it carries, and cutting the line would not help.
const LONG_CODES = new Set(['input_too_long', 'text_too_long', 'max_character_limit_exceeded']);
const tooLong = error => !!error && (LONG_CODES.has(error.code)
  || /too long|太长|过长/i.test(String(error.message || '')) && !/参考|reference|prompt/i.test(String(error.message || '')));
/** A line cut in two near its middle: at a sentence end, else at a comma, else at a space; null when it cannot be. */
export function halves(text) {
  const t = String(text ?? '').trim();
  if (t.length < 8) return null;
  for (const marks of [/[。！？!?…；;.]+["”’」』）)]*/g, /[，,、：:]+/g, /\s+/g]) {
    let best = -1;
    for (const m of t.matchAll(marks)) { const at = m.index + m[0].length; if (at < t.length && (best < 0 || Math.abs(at - t.length / 2) < Math.abs(best - t.length / 2))) best = at; }
    const parts = best > 0 ? [t.slice(0, best).trim(), t.slice(best).trim()] : null;
    if (parts?.every(p => /[\p{L}\p{N}]/u.test(p))) return parts;
  }
  return null;
}
export { audioKind, mp3FromFrame } from './audio-bytes.js';

const stopped = () => new DOMException('已停止', 'AbortError');
const FISH_FREE_MAX_CONCURRENCY = 5;
const isRateLimitError = error => Boolean(error && (error.status === 429 || /\b429\b|请求太频繁|too many requests|rate limit/i.test(String(error.message || ''))));

const copyLine = line => line ? { role: '', text: '', translation: '', emotion: '', ...structuredClone(line) } : null;
function volumeValue(value) {
 const volume = Number(value);
 if (!Number.isFinite(volume)) throw new TypeError('音量必须是有效数字');
 return Math.min(1, Math.max(0, volume));
}

export class BrowserAudio {
 constructor() {
  this.context = null;
  this.analyser = null;
  this.gain = null;
  this.source = null;
  this.media = null;
  this.mediaDirectVolume = false;
  this.mediaLineGain = 1;
  this.finish = null;
  this.volume = 1;
  this.playEpoch = 0;
  this.pausedByUser = false;
  this.decoded = new Map();
  this.decodeBytes = 0;
 }
 unlock() {
  this.pausedByUser=false;
  this.context ??= new AudioContext();
  if (!this.analyser) {
   this.gain = this.context.createGain();
   this.gain.gain.value = this.volume;
   this.analyser = this.context.createAnalyser();
   this.analyser.fftSize = 128;
   this.analyser.smoothingTimeConstant = .72;
   // A finer one for the 视觉小说 models' lips (the vowels need more than the wave's five bars).
   this.lips = this.context.createAnalyser();
   this.lips.fftSize = 1024;
   this.lips.smoothingTimeConstant = .45;
   this.gain.connect(this.lips);
   this.lips.connect(this.analyser);
   this.analyser.connect(this.context.destination);
  }
  return this.context.resume();
 }
 /** Decode ahead without resuming the audio device or playing any sound. Bounded PCM cache. */
 async warm(blob) {
  this.context ??= new AudioContext();
  const ctx = this.context;
  let entry = this.decoded.get(blob);
  if (entry) return entry.job;
  entry = {bytes: 0, job: null};
  // decodeAudioData takes the bytes away, so each try gets its own copy; a refused MP3 is tried again from its first whole frame.
  entry.job = blob.arrayBuffer().then(async raw => {
   let bytes = new Uint8Array(raw);
   bytes = await unpacked(bytes) || bytes;
   try { return await ctx.decodeAudioData(bytes.slice().buffer); }
   catch (error) {
    const cut = audioKind(bytes) === 'mp3' ? mp3FromFrame(bytes) : null;
    if (cut) try { return await ctx.decodeAudioData(cut.slice().buffer); } catch { /* said below */ }
    throw Object.assign(Error(undecodable(bytes)), {code: 'UNDECODABLE', cause: error});
   }
  }).then(buffer => {
   if (ctx !== this.context || this.decoded.get(blob) !== entry) return buffer;
   entry.bytes = (buffer.length || 0) * (buffer.numberOfChannels || 1) * 4;
   this.decodeBytes += entry.bytes;
   while (this.decodeBytes > 32 * 1024 * 1024 || this.decoded.size > 24) {
    const [old, row] = this.decoded.entries().next().value;
    this.decoded.delete(old); this.decodeBytes -= row.bytes;
   }
   return buffer;
  }).catch(error => { if (this.decoded.get(blob) === entry) this.decoded.delete(blob); throw error; });
  this.decoded.set(blob, entry);
  return entry.job;
 }
 setVolume(value) {
  this.volume = volumeValue(value);
  if (this.gain) {
   const parameter = this.gain.gain;
   if (parameter.setTargetAtTime) parameter.setTargetAtTime(this.volume, this.context.currentTime, .015);
   else parameter.value = this.volume;
  }
  if (this.media && this.mediaDirectVolume) {
   try { this.media.volume = Math.min(1, Math.max(0, this.volume * this.mediaLineGain)); } catch {}
  }
  return this.volume;
 }
 getVolume() { return this.volume; }
 /** Pitch-preserving HTMLAudioElement playback routed through Web Audio when local playbackRate !== 1. */
 #playWithMedia(blob, signal, epoch, ctx, { effect, lineMultiplier, rate, onStart }) {
  return new Promise((resolve, reject) => {
   const url = URL.createObjectURL(blob);
   const el = new Audio(url);
   el.preload = 'auto';
   el.preservesPitch = true;
   if ('mozPreservesPitch' in el) el.mozPreservesPitch = true;
   if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = true;
   el.defaultPlaybackRate = rate;
   el.playbackRate = rate;
   let mediaSource = null, fx = null, lineGain = null, direct = false, settled = false;
   const finish = error => {
    if (settled) return;
    settled = true;
    signal.removeEventListener('abort', abort);
    el.onended = null;
    el.onerror = null;
    try { el.pause(); } catch {}
    try { el.removeAttribute?.('src'); el.load?.(); } catch {}
    try { URL.revokeObjectURL(url); } catch {}
    if (mediaSource) try { mediaSource.disconnect(); } catch {}
    if (lineGain) try { lineGain.disconnect(); } catch {}
    if (fx) { if (error) fx.dispose(); else setTimeout(() => fx.dispose(), fx.tail * 1000 + 200); }
    if (this.media === el) { this.media = null; this.mediaDirectVolume = false; this.mediaLineGain = 1; }
    if (this.finish === finish) this.finish = null;
    if (error) reject(error); else resolve();
   };
   const abort = () => finish(stopped());
   try {
    if (typeof ctx.createMediaElementSource === 'function') {
     try {
      mediaSource = ctx.createMediaElementSource(el);
      fx = effectChain(ctx, effect, this.gain);
      lineGain = Math.abs(lineMultiplier - 1) > 0.001 && typeof ctx.createGain === 'function' ? ctx.createGain() : null;
      const target = fx ? fx.input : this.gain;
      if (lineGain) {
       lineGain.gain.value = lineMultiplier;
       mediaSource.connect(lineGain);
       lineGain.connect(target);
      } else {
       mediaSource.connect(target);
      }
     } catch {
      if (mediaSource) try { mediaSource.disconnect(); } catch {}
      if (lineGain) try { lineGain.disconnect(); } catch {}
      if (fx) try { fx.dispose(); } catch {}
      mediaSource = null; lineGain = null; fx = null; direct = true;
     }
    } else {
     direct = true;
    }
    if (direct) el.volume = Math.min(1, Math.max(0, this.volume * lineMultiplier));
    this.media = el;
    this.mediaDirectVolume = direct;
    this.mediaLineGain = lineMultiplier;
    this.finish = finish;
    el.onended = () => finish();
    el.onerror = () => finish(Object.assign(Error('media_playback_failed'), { code: 'MEDIA_FALLBACK' }));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted || epoch !== this.playEpoch || ctx !== this.context) { abort(); return; }
    Promise.resolve(el.play()).then(() => {
     if (settled) return;
     el.playbackRate = rate;
     onStart?.();
    }, err => {
     if (settled) return;
     if (err?.name === 'AbortError' || signal.aborted) finish(stopped());
     else finish(Object.assign(Error(err?.message || 'media_playback_failed'), { code: err?.name === 'NotAllowedError' ? 'AUTOPLAY_BLOCKED' : 'MEDIA_FALLBACK', cause: err }));
    });
   } catch (error) { finish(error); }
  });
 }
 /** effect: 'phone' | 'inner' | '' (core/voice-fx.js), put between the line and the volume; gain: per-character multiplier (0.2–2); playbackRate: local speed (0.5–2). */
 async play(blob, signal = new AbortController().signal, { effect = '', gain = 1, playbackRate = 1, onStart } = {}) {
  signal.throwIfAborted();
  const ctx = this.context;
  if (!ctx || ctx.state !== 'running') throw Error('请再点一次播放，允许浏览器开启声音');
  this.stop();
  const epoch = this.playEpoch;
  const check = () => {
   signal.throwIfAborted();
   if (epoch !== this.playEpoch || ctx !== this.context) throw stopped();
  };
  const lineMultiplier = Number.isFinite(Number(gain)) ? Math.min(2.5, Math.max(0, Number(gain))) : 1;
  const rate = Number.isFinite(Number(playbackRate)) ? Math.min(2, Math.max(0.5, Number(playbackRate))) : 1;
  const useLocalRate = Math.abs(rate - 1) > 0.005;
  if (useLocalRate && typeof Audio === 'function' && typeof URL?.createObjectURL === 'function') {
   if(ctx.state!=='running'&&!this.pausedByUser){let timer;try{await Promise.race([ctx.resume(),new Promise(resolve=>{timer=setTimeout(resolve,2000);})]);}catch{}finally{clearTimeout(timer);}check();if(ctx.state!=='running')throw Error('音频设备已暂停或被系统打断，请回到页面再点一次播放');}
   try {
    return await this.#playWithMedia(blob, signal, epoch, ctx, { effect, lineMultiplier, rate, onStart });
   } catch (error) {
    if (error?.name === 'AbortError' || signal.aborted || epoch !== this.playEpoch || ctx !== this.context) throw error;
    if (error?.code === 'AUTOPLAY_BLOCKED') throw Error('请再点一次播放，允许浏览器开启声音');
    // Quirky/wrapped container that HTMLAudioElement refused: fall back to Web Audio decode below.
   }
  }
  let buffer;
  try {
   buffer = await this.warm(blob);
  } catch (error) {
   check();
   throw error?.code === 'UNDECODABLE' ? error : Error('浏览器无法播放此音频格式，请在引擎配置改选 MP3 或 WAV');
  }
  check();
  if(ctx.state!=='running'&&!this.pausedByUser){let timer;try{await Promise.race([ctx.resume(),new Promise(resolve=>{timer=setTimeout(resolve,2000);})]);}catch{}finally{clearTimeout(timer);}check();if(ctx.state!=='running')throw Error('音频设备已暂停或被系统打断，请回到页面再点一次播放');}
  return new Promise((resolve, reject) => {
   const source = ctx.createBufferSource(), fx = effectChain(ctx, effect, this.gain);
   const lineGain = Math.abs(lineMultiplier - 1) > 0.001 && typeof ctx.createGain === 'function' ? ctx.createGain() : null;
   let settled = false;
   const finish = error => {
    if (settled) return;
    settled = true;
    signal.removeEventListener('abort', abort);
    source.onended = null;
    try { source.disconnect(); } catch {}
    if (lineGain) try { lineGain.disconnect(); } catch {}
    // An echo rings on a little after the line; stopped, it stops with it.
    if (fx) { if (error) fx.dispose(); else setTimeout(() => fx.dispose(), fx.tail * 1000 + 200); }
    if (this.source === source) this.source = null;
    if (this.finish === finish) this.finish = null;
    if (error) reject(error); else resolve();
   };
   const abort = () => {
    source.onended = null;
    try { source.stop(); } catch {}
    finish(stopped());
   };
   try {
    source.buffer = buffer;
    if (useLocalRate && source.playbackRate) source.playbackRate.value = rate;
    const target = fx ? fx.input : this.gain;
    if (lineGain) {
     lineGain.gain.value = lineMultiplier;
     source.connect(lineGain);
     lineGain.connect(target);
    } else {
     source.connect(target);
    }
    this.source = source;
    this.finish = finish;
    source.onended = () => finish();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else { source.start(); onStart?.(); }
   } catch (error) { finish(error); }
  });
 }
 /** How loud the voice is now, 0–1: the last 21 ms of sound in decibels against the loudest of late, so the line's
  *  loudest syllables fill the wave and one 26 dB quieter leaves it empty, whether the voice or the volume is loud or
  *  quiet. It rises in a hundredth of a second or two and falls in a few, like a meter. 0 before anything played. */
 loudness(now = performance.now()) {
  if (!this.analyser || !this.lips) return 0;
  const m = this.meter ??= { at: now, level: 0, peak: -30, wave: new Float32Array(this.lips.fftSize), trail: [] };
  // Several waves read it in one frame (the floating ball, the story's wave, the phone): the first reading counts.
  if (m.trail.length && now - m.at < 8) return m.level;
  this.lips.getFloatTimeDomainData(m.wave);
  let sum = 0;
  for (const v of m.wave) sum += v * v;
  const db = 10 * Math.log10(sum / m.wave.length + 1e-10), dt = Math.min(.1, Math.max(0, now - m.at) / 1000);
  // The loudest of late sinks 4 dB a second once the voice drops, never below −42 dB, so a pause stays a pause.
  m.peak = Math.max(db, -42, m.peak - 4 * dt);
  const target = db < -66 ? 0 : Math.min(1, Math.max(0, (db - m.peak + 26) / 26));
  m.level += (target - m.level) * (1 - Math.exp(-dt / (target > m.level ? .018 : .07)));
  m.at = now;
  m.trail.push([now, m.level]);
  while (m.trail.length > 2 && now - m.trail[1][0] > 100) m.trail.shift();
  return m.level;
 }
 /** The wave's five bars, 0–1, from how loud the voice is: the middle bar is the voice now, the bars beside it what it
  *  was 35 and 70 ms before, so each syllable runs out from the middle. [] before anything played. */
 levels(now = performance.now()) {
  if (!this.analyser || !this.lips) return [];
  this.loudness(now);
  const trail = this.meter.trail;
  const then = ago => { for (let i = trail.length - 1; i > 0; i--) if (now - trail[i][0] >= ago) return trail[i][1]; return trail[0][1]; };
  return [.74, .9, 1, .9, .74].map((gain, i) => gain * then(Math.abs(i - 2) * 35));
 }
 /** The mouth for the sound playing now (core/model-files.js mouthShape), null before anything played. */
 mouth() {
  if (!this.lips) return null;
  const count = this.lips.frequencyBinCount;
  const data = this._lipData?.length === count ? this._lipData : (this._lipData = new Uint8Array(count));
  this.lips.getByteFrequencyData(data);
  const shape = mouthShape(data, this.context.sampleRate / this.lips.fftSize, this.lipPeak ?? .6);
  // The loudest of late, falling back slowly: the next lines open as wide whether the voice is quiet or loud.
  this.lipPeak = Math.max(.3, shape.loud, (this.lipPeak ?? .6) * .997);
  return shape;
 }
 pause() { this.pausedByUser=true; try { this.media?.pause(); } catch {} return this.context?.suspend(); }
 resume() { this.pausedByUser=false; const r = this.context?.resume(); if (this.media && this.media.paused) { try { Promise.resolve(this.media.play?.()).catch(() => {}); } catch {} } return r; }
 stop() {
  this.playEpoch++;
  if (this.source) {
   this.source.onended = null;
   try { this.source.stop(); } catch {}
  }
  if (this.media) {
   this.media.onended = null;
   this.media.onerror = null;
   try { this.media.pause(); } catch {}
  }
  this.finish?.(stopped());
 }
 close() {
  this.stop();
  const context = this.context;
  this.gain?.disconnect();
  this.analyser?.disconnect();
  this.context = this.analyser = this.gain = this.lips = this.meter = this._lipData = null;
  this.decoded.clear(); this.decodeBytes = 0;
  return context?.close();
 }
}

export class DialoguePlayer {
 /** speech: the browser's voice for a 旁白 read with 系统朗读 (core/narration.js browserSpeech), or null. */
 constructor({ settings, providers, cache, sink = new BrowserAudio(), change = () => {}, unknown = () => {}, prepared = () => {}, speech = null, voiced = () => {} }) {
  this.voiced = voiced;
  Object.assign(this, { settings, providers, cache, sink, change, unknown, prepared, speech });
  this.epoch = 0;
  this.phase = 'idle';
  this.message = '';
  this.queue = [];
  this.index = 0;
  this.pending = null;
  this.skipped = [];
  this.controller = null;
  this.valid = () => true;
  this.played = new Set();
  // Lines being made now, by request key: playing a line that 提前生成 is still making waits for it, not pays twice.
  this.making = new Map();
  this.aheadWindow = new Map();
  this.fishFreeWindow = FISH_FREE_MAX_CONCURRENCY;
  this.readyAudio = new Map();
  this.readyBytes = 0;
  this.volume = volumeValue(sink.getVolume?.() ?? 1);
  this.clearMetadata();
 }
 clearMetadata() {
  this.engine = '';
  this.speaker = '';
  this.line = null;
  this.source = 'dialogue';
  this.requestKey = null;
 }
 snapshot() {
  return { phase: this.phase, message: this.message, stepwise: !!this.stepwise, boundary: !!this.boundary, index: this.index, total: this.queue.length,
   engine: this.engine, speaker: this.speaker, line: copyLine(this.line), source: this.source,
   requestKey: this.requestKey, volume: this.getVolume() };
 }
 setVolume(value) {
  this.volume = volumeValue(value);
  this.sink.setVolume?.(this.volume);
  this.change(this.snapshot());
  return this.volume;
 }
 getVolume() { return this.volume; }
 /** The cache key a line's audio has with its speaker's current voice settings, or null without a speaker. */
 async lineKey(line) {
  const s = this.settings(), route = findRoute(s.routes, line.role);
  if (!route) return null;
  return (await this.requestOf(line, route, s)).key;
 }
 async lineState(line) {
  try {
   const s = this.settings(), key = await this.lineKey(line);
   if (!key) return 'ungenerated';
   if (this.played.has(key)) return 'played';
   return s.general.cacheEnabled && await this.cache.has(key) ? 'ready' : 'ungenerated';
  } catch { return 'ungenerated'; }
 }
 emit(phase, message) {
  this.phase = phase;
  this.message = message;
  this.change(this.snapshot());
 }
 stop(message = '已停止') {
  this.epoch++;
  this.ahead = null;
  this.aheadWindow?.clear();
  this.controller?.abort();
  this.controller = null;
  this.sink.stop();
  this.speech?.stop();
  this.queue = [];
  this.index = 0;
  this.pending = null;
  this.settingsOverride = null;
  this.onFailure = null;
  this.resumePhase = null;
  this.stepwise = false; this.boundary = false;
  this.skipped = [];
  this.wake?.();
  this.wake = null;
  this.clearMetadata();
  this.emit('idle', message);
 }
 /** ahead: while a line plays, the next one is already being made (a call: no pause between its sentences). */
 start(lines, valid = () => true, settingsOverride = null, {ahead = false, stepwise = false, onStart, startAt = 0, onFailure} = {}) {
  this.stop();
  this.settingsOverride = settingsOverride;
  this.lookahead = ahead;
  this.onLineStart = onStart;
  this.stepwise = stepwise;
  if (!lines.length) return;
  this.valid = valid;
  this.queue = lines.map(copyLine);
  this.index = startAt;
  this.onFailure = onFailure;
  this.controller = new AbortController();
  this.line = this.queue[this.index];
  this.speaker = this.line.role || '';
  this.emit('generating', '准备播放');
  return this.unlockAndRun();
 }
 current(epoch) { return epoch === this.epoch && !this.controller?.signal.aborted; }
 canContinue(epoch) {
  if (!this.current(epoch)) return false;
  if (this.valid()) return true;
  this.stop('消息已变化，请重新播放');
  return false;
 }
 async waitForResume(epoch) {
  if (!this.canContinue(epoch)) return false;
  if (this.phase === 'paused') await new Promise(resolve => { this.wake = resolve; });
  return this.canContinue(epoch);
 }
 /**
  * A line's audio from its engine. A line the service refuses as too long (some take 30 seconds a line, and a 旁白
  * piece may run longer) is said in two parts cut at a sentence end, those again if need be, and the parts joined.
  */
 async say(engine, connection, route, line, request, signal, depth = 0) {
  try { return await this.providers.synthesize(request, signal); }
  catch (error) {
   const parts = depth < 4 && tooLong(error) ? halves(line.text) : null;
   if (!parts) throw error;
   const audio = [];
   for (const text of parts) { const part = { ...line, text }; audio.push(await this.say(engine, connection, route, part, this.buildVoiceRequest(engine, connection, route, part), signal, depth + 1)); }
   return joinAudio(audio);
  }
 }
 buildVoiceRequest(engine, connection, route, line, pronunciation = this.settings?.()?.pronunciation) {
  // Which way this Fish line is paid for: the channel the user chose, or (for a connection saved before the choice
  // existed) the subscription while it is connected. Every entry — 正式配音, 试听, 提前生成, a role following the
  // engine or naming its own model — is built here, so they all agree.
  const channel = engine === 'fish' ? TTSParameters.fishChannel(connection, !!this.providers.fishMcp?.status().connected) : '';
  return buildRequest(engine, connection, route, line, this.providers.references, {fishSubscription: channel === 'subscription', channel, pronunciation});
 }
 /** What a line asks its engine with its speaker's voice settings now, and the cache key of that (make() and retake()). */
 async requestOf(line, route, s) {
  const effective = { ...structuredClone(route), language: route.language || s.general.defaultLanguage, model: route.model || s.connections[route.engine].model };
  const request = this.buildVoiceRequest(route.engine, s.connections[route.engine], effective, line, s?.pronunciation);
  return { effective, request, key: await requestHash(request) };
 }
 /**
  * 重新配音: the audio kept for a line (the cache, and the copies kept at hand) is let go, so that playing it again makes a
  * new take. An engine may still say it the same way (some always do).
  */
 async retake(line) {
  const s = this.settings(), route = findRoute(s.routes, line?.role);
  if (!route) throw Error(`「${line?.role || ''}」还没有在角色 App 里`);
  const { key } = await this.requestOf(line, route, s), kept = this.readyAudio.get(key);
  if (kept) { this.readyAudio.delete(key); this.readyBytes -= kept.size; }
  this.played.delete(key);
  if (s.general.cacheEnabled) await this.cache.remove(key);
  return key;
 }
 /** A line's audio: from the cache, or made and kept. found(fromCache, key) is told before any making starts. */
 async make(line, route, s, signal, found = () => {}, still = () => !signal.aborted) {
  const made = await this.requestOf(line, route, s), { effective, key } = made;
  let { request } = made;
  if (!still()) return null;
  const cacheEpoch = this.cache.epoch;
  if (this.readyEpoch !== cacheEpoch || !s.general.cacheEnabled) { this.readyAudio.clear(); this.readyBytes = 0; this.readyEpoch = cacheEpoch; }
  let blob = s.general.cacheEnabled ? this.readyAudio.get(key) || await this.cache.get(key) : null;
  if (!still()) return null;
  const fromCache = !!blob;
  found(fromCache, key);
  if (!blob) {
   // Someone else making the same line (提前生成, or the line ahead): its sound, unless that was given up.
   // A request given up (stopped, the reply changed) is not waited for: it may never answer.
   const shared = this.making.get(key);
   if (shared && !shared.signal?.aborted) blob = await Promise.race([shared.job, new Promise(resolve => { shared.signal?.addEventListener('abort', () => resolve(null), { once: true }); signal?.addEventListener('abort', () => resolve(null), { once: true }); })]).catch(() => null);
   if (!still()) return null;
   if (!blob) {
    const job = (async () => {
     // Cached audio never waits for a network catalog refresh.
     if (route.engine === 'fish' && TTSParameters.fishNative({ ...s.connections.fish, model: effective.model })) {
      await this.providers.fishCatalog?.();
      if (!still()) return null;
      request = this.buildVoiceRequest(route.engine, s.connections[route.engine], effective, line, s?.pronunciation);
     }
     const audio = await this.say(route.engine, s.connections[route.engine], effective, line, request, signal);
     // Made anew, not from the cache: what the 账本 counts.
     this.voiced(route.engine, line.text);
     return audio;
    })(), entry = { job, signal };
    this.making.set(key, entry);
    const done = () => { if (this.making.get(key) === entry) this.making.delete(key); };
    job.catch(() => {}).finally(done);
    signal?.addEventListener('abort', done, { once: true });
    blob = await job;
   }
   if (!still()) return null;
   if (this.settings().general.cacheEnabled) await this.cache.put(key, blob, cacheEpoch, {
    line: copyLine(line), route: { name: effective.name, engine: effective.engine, model: effective.model, voice: effective.voice }, requestKey: key
   });
  }
  if (s.general.cacheEnabled && this.cache.epoch === cacheEpoch && !this.readyAudio.has(key) && blob.size <= 16 * 1024 * 1024) {
   this.readyAudio.set(key, blob); this.readyBytes += blob.size;
   while (this.readyBytes > 16 * 1024 * 1024 || this.readyAudio.size > 24) { const [old, value] = this.readyAudio.entries().next().value; this.readyAudio.delete(old); this.readyBytes -= value.size; }
  }
  return { key, blob, fromCache, effective, request };
 }
 isFishFreeLine(route, s) {
  if (!route || route.engine !== 'fish') return false;
  const conn = s?.connections?.fish;
  const model = route.model || conn?.model || '';
  if (!TTSParameters.isFishFreeModel(model)) return false;
  return TTSParameters.fishChannel(conn, !!this.providers.fishMcp?.status().connected) !== 'subscription';
 }
 noteFishFreeRateLimit() {
  this.fishFreeWindow = Math.max(1, this.fishFreeWindow > 3 ? 3 : this.fishFreeWindow - 1);
 }
 /**
  * 提前生成: makes these lines and keeps them in the cache, plays nothing. Lines nobody has a voice
  * for are left out. Fish Free lines run in a sliding concurrent pool (up to 5, with 429 backoff) while
  * other engines stay sequential. Stops when `signal` is aborted or valid() turns false; a failure ends
  * it (thrown). Returns how many were made (not counting ones already in the cache).
  */
 async prepare(lines, { valid = () => true, signal, each = () => {}, progress = () => {} } = {}) {
  let made = 0, ready = 0, skipped = 0;
  const eligible = [];
  for (const line of lines || []) {
   const s = this.settings();
   if (signal?.aborted || !valid() || !s.general.cacheEnabled) return made;
   if (line.narration) continue;
   const route = findRoute(s.routes, line.role);
   if (!route?.voice?.trim() && !(route?.engine === 'fish' && s.connections.fish.params.references.length) && !(route?.engine === 'mini' && s.connections.mini.params.timbre_weights.length)) {
    progress({ready, skipped: ++skipped});
    continue;
   }
   eligible.push({ line, fishFree: this.isFishFreeLine(route, s) });
  }
  if (!eligible.length) return made;
  const maxFishWorkers = Math.max(1, Math.min(FISH_FREE_MAX_CONCURRENCY, this.fishFreeWindow));
  const hasFishFree = maxFishWorkers > 1 && eligible.some(item => item.fishFree);
  if (!hasFishFree) {
   for (const { line } of eligible) {
    const s = this.settings();
    if (signal?.aborted || !valid() || !s.general.cacheEnabled) break;
    const route = findRoute(s.routes, line.role);
    if (!route?.voice?.trim() && !(route?.engine === 'fish' && s.connections.fish.params.references.length) && !(route?.engine === 'mini' && s.connections.mini.params.timbre_weights.length)) { progress({ready, skipped: ++skipped}); continue; }
    const done = await this.make(line, route, s, signal || new AbortController().signal, () => {}, () => !signal?.aborted && valid());
    if (!done) break;
    try { await this.sink.warm?.(done.blob); } catch { /* Playback reports unsupported audio when requested. */ }
    if (signal?.aborted || !valid()) break;
    if (!done.fromCache) { made++; each(line); }
    progress({ready: ++ready, skipped});
   }
   return made;
  }

  const batchControl = new AbortController();
  const onParentAbort = () => batchControl.abort();
  if (signal?.aborted) batchControl.abort();
  else signal?.addEventListener('abort', onParentAbort, { once: true });
  let cursor = 0, firstError = null, activeWorkers = 0, nonFreeLock = Promise.resolve();
  const runOne = async ({ line, fishFree }) => {
   const s = this.settings();
   if (batchControl.signal.aborted || !valid() || !s.general.cacheEnabled) return;
   const route = findRoute(s.routes, line.role);
   if (!route?.voice?.trim() && !(route?.engine === 'fish' && s.connections.fish.params.references.length) && !(route?.engine === 'mini' && s.connections.mini.params.timbre_weights.length)) {
    progress({ready, skipped: ++skipped});
    return;
   }
   const exec = async () => {
    const done = await this.make(line, route, s, batchControl.signal, () => {}, () => !batchControl.signal.aborted && valid());
    if (!done) return;
    try { await this.sink.warm?.(done.blob); } catch { /* Playback reports unsupported audio when requested. */ }
    if (batchControl.signal.aborted || !valid()) return;
    if (!done.fromCache) { made++; each(line); }
    progress({ready: ++ready, skipped});
   };
   try {
    if (fishFree) {
     await exec();
    } else {
     const prev = nonFreeLock;
     let release;
     nonFreeLock = new Promise(resolve => { release = resolve; });
     await prev;
     try { await exec(); } finally { release(); }
    }
   } catch (error) {
    if (fishFree && isRateLimitError(error)) this.noteFishFreeRateLimit();
    if (!firstError && !batchControl.signal.aborted) {
     firstError = error;
     batchControl.abort();
    }
   }
  };
  const worker = async () => {
   let counted = true;
   const leave = () => { if (counted) { counted = false; activeWorkers--; } };
   try {
    while (!batchControl.signal.aborted && valid()) {
     const limit = Math.max(1, Math.min(FISH_FREE_MAX_CONCURRENCY, this.fishFreeWindow));
     if (activeWorkers > limit) { leave(); return; }
     const item = eligible[cursor++];
     if (!item) { leave(); return; }
     await runOne(item);
    }
   } finally { leave(); }
  };
  try {
   const count = Math.min(maxFishWorkers, Math.max(1, this.fishFreeWindow), eligible.length);
   const pool = [];
   for (let i = 0; i < count; i++) {
    activeWorkers++;
    pool.push(worker());
   }
   await Promise.all(pool);
  } finally {
   signal?.removeEventListener('abort', onParentAbort);
  }
  if (firstError) throw firstError;
  return made;
 }
 /** Starts making the line at `index` now; null when there is nothing to make. */
 makeAhead(index, signal) {
  const line = this.queue[index], s = this.settingsOverride || this.settings();
  if (!line || (line.narration && s.narration?.voice !== 'role')) return null;
  const route = findRoute(s.routes, line.role);
  if (!route?.voice?.trim() && !(route?.engine === 'fish' && s.connections.fish.params.references.length) && !(route?.engine === 'mini' && s.connections.mini.params.timbre_weights.length)) return null;
  const fishFree = this.isFishFreeLine(route, s);
  const made = this.make(line, route, s, signal, () => {}, () => !signal.aborted && this.valid());
  made.catch(error => { if (fishFree && isRateLimitError(error)) this.noteFishFreeRateLimit(); });
  made.then(value => value && this.sink.warm?.(value.blob)).catch(() => {});
  return { index, made, fishFree };
 }
 /**
  * Fills the sliding lookahead window starting at `startIndex`.
  * Standard engines keep a single lookahead slot; Fish Free fills up to `maxAhead` concurrent slots
  * (default 4 alongside the currently generating line, or 5 while playing) so ~23s latency overlaps cleanly.
  */
 fillLookahead(startIndex, signal, { maxAhead = 1, onlyFishFree = false } = {}) {
  if (!this.lookahead || signal?.aborted) return;
  for (const idx of [...this.aheadWindow.keys()]) {
   if (idx < startIndex) this.aheadWindow.delete(idx);
  }
  const s = this.settingsOverride || this.settings();
  const limit = Math.max(1, maxAhead);
  for (let idx = startIndex; idx < this.queue.length && this.aheadWindow.size < limit; idx++) {
   if (this.aheadWindow.has(idx)) continue;
   const line = this.queue[idx];
   if (!line || (line.narration && s.narration?.voice !== 'role')) continue;
   const route = findRoute(s.routes, line.role);
   if (!route?.voice?.trim() && !(route?.engine === 'fish' && s.connections.fish.params.references.length) && !(route?.engine === 'mini' && s.connections.mini.params.timbre_weights.length)) continue;
   const fishFree = this.isFishFreeLine(route, s);
   if (onlyFishFree && !fishFree) break;
   if (this.aheadWindow.size > 0 && !fishFree) break;
   const entry = this.makeAhead(idx, signal);
   if (entry) this.aheadWindow.set(idx, entry);
   if (!fishFree) break;
  }
 }
 async finishedLine(epoch) {
  if (!this.canContinue(epoch)) return false;
  if (this.stepwise && this.index + 1 < this.queue.length) {
   this.boundary = true; this.resumePhase = 'generating';
   this.emit('paused', '等待下一句');
   if (!await this.waitForResume(epoch)) return false;
   this.boundary = false;
  }
  this.index++; return true;
 }
 async run(epoch) {
  const signal = this.controller.signal;
  try {
   while (this.index < this.queue.length) {
    if (!this.canContinue(epoch)) return;
    const s = this.settingsOverride || this.settings(), line = this.queue[this.index];
    // 旁白 with 系统朗读: the browser says it, nothing is made or kept. Without one, the story goes on to the next line.
    if (line.narration && s.narration?.voice !== 'role') {
     this.line = line; this.speaker = line.role; this.engine = 'system'; this.requestKey = null; this.pending = null;
     if (!this.speech) { if (!this.skipped.includes('旁白（这个浏览器不能系统朗读）')) this.skipped.push('旁白（这个浏览器不能系统朗读）'); this.index++; continue; }
     if (!await this.waitForResume(epoch)) return;
     for (let said = false; !said;) {
      this.emit('playing', '正在朗读 · ' + line.role);
      try { await this.speech.speak(line.text, { voice: s.narration.systemVoice, rate: s.narration.rate, volume: this.volume }, signal); said = true; }
      catch (error) {
       if (error?.name !== 'AbortError' || !this.current(epoch)) throw error;
       // Paused (see toggle): this piece again on resuming. 整篇朗读 turned off under it (dropNarration): on with the lines.
       if (this.phase !== 'paused') { said = true; continue; }
       if (!await this.waitForResume(epoch)) return;
      }
     }
     if (!this.canContinue(epoch)) return;
     if (!await this.finishedLine(epoch)) return;
     continue;
    }
    const route = findRoute(s.routes, line.role);
    this.line = line;
    this.speaker = line.role;
    this.engine = route?.engine || '';
    this.requestKey = null;
    if (!route?.voice?.trim() && !(route?.engine === 'fish' && s.connections.fish.params.references.length) && !(route?.engine === 'mini' && s.connections.mini.params.timbre_weights.length)) {
     // Playing a whole reply goes on past speakers without a voice, so a story with more people than voices still plays
     // through; a single line stops and asks for a voice.
     if (this.queue.length > 1) {
      if (line.role && !this.skipped.includes(line.role)) this.skipped.push(line.role);
      this.index++;
      continue;
     }
     this.pending = line.role;
     this.emit('waiting', '等待为 ' + line.role + ' 选择音色');
     this.unknown(line.role);
     return;
    }
    this.pending = null;
    const isCurrentFishFree = this.isFishFreeLine(route, s);
    // Fish Free has ~23s fixed latency per line: kick off up to (fishFreeWindow - 1) lookahead lines
    // concurrently right alongside the current line so total concurrency stays <= 5 and lines 2..5 finish together.
    if (this.lookahead && isCurrentFishFree && this.fishFreeWindow > 1) {
     this.fillLookahead(this.index + 1, signal, { maxAhead: this.fishFreeWindow - 1, onlyFishFree: true });
    }
    // Made while the line before played (ahead): ready now. A failed one is tried again here, where its error shows.
    const slot = this.aheadWindow.get(this.index) || (this.ahead?.index === this.index ? this.ahead : null);
    this.aheadWindow.delete(this.index);
    this.ahead = null;
    const early = slot ? await slot.made.catch(() => null) : null;
    if (!this.canContinue(epoch)) return;
    let made;
    try {
     made = early || await this.make(line, route, s, signal, (fromCache, key) => {
      if (!this.canContinue(epoch)) return;
      this.requestKey = key;
      this.emit(this.phase === 'paused' ? 'paused' : 'generating', (fromCache ? '读取缓存 · ' : '正在生成 · ') + line.role);
     }, () => this.canContinue(epoch));
    } catch (error) {
     if (isCurrentFishFree && isRateLimitError(error)) this.noteFishFreeRateLimit();
     throw error;
    }
    if (!made || !this.canContinue(epoch)) return;
    const { key, blob, fromCache, effective, request } = made;
    this.requestKey = key;
    await this.prepared({ key, blob, line: copyLine(line), route: structuredClone(effective), request: structuredClone(request), fromCache });
    if (this.lookahead) {
     this.fillLookahead(this.index + 1, signal, { maxAhead: isCurrentFishFree ? this.fishFreeWindow : 1 });
    }
    if (!await this.waitForResume(epoch)) return;
    this.emit('playing', '正在播放 · ' + line.role + (fromCache ? ' · 缓存' : ''));
    const fishSubscription = route.engine === 'fish' && TTSParameters.fishChannel(s.connections.fish, !!this.providers.fishMcp?.status().connected) === 'subscription';
    const rate = playbackRateFor(effective, s.connections[route.engine], { fishSubscription });
    await this.sink.play(blob, signal, { effect: lineEffect(line), gain: roleVolume(route), playbackRate: rate, onStart: this.onLineStart });
    if (!this.canContinue(epoch)) return;
    this.played.add(key);
    if (!await this.finishedLine(epoch)) return;
   }
   this.complete();
  } catch (error) { this.fail(epoch, signal, error); }
 }
 complete() {
  const skipped = this.skipped || [];
  this.queue = [];
  this.index = 0;
  this.pending = null;
  this.skipped = [];
  this.emit('idle', skipped.length ? `播放完成 · 跳过了还没选音色的${skipped.join('、')}` : '播放完成');
 }
 fail(epoch, signal, error) {
  if (!this.current(epoch) || signal.aborted) return;
  this.controller?.abort();
  this.aheadWindow?.clear();
  if (this.valid()) this.onFailure?.(this.index, this.queue);
  this.onFailure = null;
  this.queue = [];
  this.index = 0;
  this.pending = null;
  this.emit('error', error.message || '播放失败，请手动重试');
 }
 async playBlob(blob, metadata = {}) {
  this.stop();
  if (!(blob instanceof Blob) || !blob.size) throw Error('没有可播放的音频');
  const line = copyLine(metadata.line || { role: metadata.role || metadata.speaker || '', text: metadata.text || '', translation: metadata.translation || '', emotion: metadata.emotion || '' });
  this.valid = () => true;
  this.queue = [line];
  this.line = line;
  this.speaker = metadata.speaker || line.role || '';
  this.engine = metadata.engine || metadata.route?.engine || '';
  this.source = 'favorite';
  this.requestKey = metadata.requestKey || metadata.key || null;
  this.controller = new AbortController();
  const epoch = this.epoch, signal = this.controller.signal;
  this.emit('generating', '准备播放收藏');
  try {
   await this.sink.unlock();
   if (!this.canContinue(epoch) || !await this.waitForResume(epoch)) return;
   this.emit('playing', '正在播放 · ' + (this.speaker || '收藏音频'));
   await this.sink.play(blob, signal, { effect: lineEffect(line) });
   if (!this.canContinue(epoch)) return;
   if (this.requestKey) this.played.add(this.requestKey);
   this.complete();
  } catch (error) { this.fail(epoch, signal, error); }
 }
 toggle() {
  if (['playing', 'generating'].includes(this.phase)) {
   this.resumePhase = this.phase;
   const epoch = this.epoch;
   // Many phones cannot hold the browser's speech: asked to, it just goes on talking. It is cut, and that piece said again on resuming.
   if (this.line?.narration && this.engine === 'system') this.speech?.stop(); else this.speech?.pause();
   Promise.resolve(this.sink.pause()).catch(error => { if (this.current(epoch)) this.emit('error', error.message || '暂停失败'); });
   this.emit('paused', '已暂停');
  } else if (this.phase === 'paused') {
   const epoch = this.epoch;
   return Promise.resolve(this.sink.resume()).then(() => {
    if (!this.current(epoch) || this.phase !== 'paused') return;
    this.speech?.resume();
    this.emit(this.resumePhase === 'generating' ? 'generating' : 'playing', this.resumePhase === 'generating' ? '继续生成' : '继续播放');
    this.wake?.();
    this.wake = null;
   }).catch(error => { if (this.current(epoch)) this.emit('error', error.message || '请再次点击以开启声音'); });
  }
 }
 /** 整篇朗读 turned off part way through a reply: the lines go on, the story between them does not. */
 dropNarration() {
  if (!this.queue.some(line => line.narration)) return;
  const current = this.queue[this.index];
  this.queue = [...this.queue.slice(0, this.index + 1), ...this.queue.slice(this.index + 1).filter(line => !line.narration)];
  if (current?.narration && this.engine === 'system' && this.phase === 'playing') this.speech?.stop();
 }
 async unlockAndRun() {
  const epoch = this.epoch;
  try {
   await this.sink.unlock();
   if (this.current(epoch)) await this.run(epoch);
  } catch (error) { if (this.current(epoch)) this.emit('error', error.message || '请再次点击以开启声音'); }
 }
 continuePending() {
  if (this.phase !== 'waiting') return;
  this.emit('generating', '准备继续播放');
  return this.unlockAndRun();
 }
 close() { this.stop(); this.readyAudio.clear(); this.readyBytes = 0; return this.sink.close?.(); }
}

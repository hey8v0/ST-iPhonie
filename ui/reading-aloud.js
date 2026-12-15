// Novel Read-Aloud / Audiobook Player for ST-iPhonie Bookshelf.
// Supports:
//   1. Companion free Edge-TTS neural voices (zero cost, unlimited, server-side speed)
//   2. ST-iPhonie configured Role / Narration TTS engines (with AudioCache, Companion disk mirror, Ledger & paid-cost confirm)
//   3. Browser speechSynthesis fallback (zero dependencies)
//   4. Optional zero-LLM Dual-Voice / Cast mode (reusing core/book-theater.js dialogue/speaker parser)
//   5. Persistent unlocked <audio> element + 1-segment lookahead + MediaSession lock-screen controls + sleep timer.
import { esc, field, select, toggle, btn, menu } from './common.js';
import { icon } from './icons.js';
import { parseBookBeats } from '../core/book-theater.js';
import { NARRATOR } from '../core/narration.js';

const PREF_KEY = 'st-iphonie-reading-aloud-v1';

export const DEFAULT_EDGE_VOICES = Object.freeze([
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓（中文女声 · 温暖自然）' },
  { id: 'zh-CN-YunxiNeural', name: '云希（中文男声 · 阳光青年）' },
  { id: 'zh-CN-YunjianNeural', name: '云健（中文男声 · 沉稳解说）' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊（中文女声 · 活泼少女）' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏（中文男声 · 少年）' },
  { id: 'zh-CN-YunyangNeural', name: '云扬（中文男声 · 播音）' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北（东北女声）' },
  { id: 'zh-HK-HiuMaanNeural', name: '晓曼（粤语女声）' },
  { id: 'zh-TW-HsiaoChenNeural', name: '晓臻（台湾女声）' },
  { id: 'ja-JP-NanamiNeural', name: 'Nanami（日语女声）' },
  { id: 'ja-JP-KeitaNeural', name: 'Keita（日语男声）' },
  { id: 'en-US-AriaNeural', name: 'Aria（英语女声）' },
  { id: 'en-US-GuyNeural', name: 'Guy（英语男声）' },
]);

const ENGINE_LABELS = {
  fish: 'Fish Audio',
  mini: 'MiniMax',
  eleven: 'ElevenLabs',
  doubao: '豆包语音',
  mimo: 'MiMo',
  custom: '自定义接口',
  edge: '免费 Edge-TTS',
  system: '系统朗读',
};

const SPEEDS = [
  ['0.75', '0.75× 偏慢'],
  ['0.9', '0.9× 舒缓'],
  ['1', '1.0× 正常'],
  ['1.15', '1.15× 轻快'],
  ['1.3', '1.3× 较快'],
  ['1.5', '1.5× 快速'],
  ['1.75', '1.75× 极速'],
];

/** Splits a long paragraph into smooth spoken chunks at sentence boundaries. */
export function splitSpeechText(raw, maxLen = 170) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const out = [];
  let rest = clean;
  while (rest.length > maxLen) {
    const window = rest.slice(0, maxLen);
    let cut = -1;
    for (const re of [/[。！？!?…；;][”’」』）)]*/g, /[，,、：:]/g, /\s+/g]) {
      for (const m of window.matchAll(re)) {
        const idx = m.index + m[0].length;
        if (idx >= Math.floor(maxLen * 0.35)) cut = idx;
      }
      if (cut > 0) break;
    }
    if (cut <= 0) cut = maxLen;
    const part = rest.slice(0, cut).trim();
    if (part) out.push(part);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Turns chapter paragraphs into playable speech segments.
 * When `dualVoice` is enabled, uses book-theater's zero-LLM dialogue/speaker parser to separate narration vs character lines.
 */
export function buildAloudSegments(paras = [], { dualVoice = false, chapterTitle = '' } = {}) {
  const cleanParas = (Array.isArray(paras) ? paras : []).map(p => String(p || '').replace(/\s+/g, ' ').trim());
  const segments = [];
  let cast = [];

  if (dualVoice) {
    const nonEmpty = [];
    const indexMap = [];
    cleanParas.forEach((p, idx) => {
      if (!p || !/[\p{L}\p{N}]/u.test(p)) return;
      nonEmpty.push(p);
      indexMap.push(idx);
    });
    const beats = parseBookBeats(nonEmpty, { chapterTitle, startPara: 0 });
    cast = Array.isArray(beats.cast) ? beats.cast : [];
    for (const b of beats) {
      const origPara = indexMap[b.paraIndex] ?? b.paraIndex ?? 0;
      const isDialogue = b.kind === 'dialogue' || b.kind === 'thought';
      const spoken = String(b.text || '').replace(/^[「『“"]|[」』”"]$/g, '').trim();
      if (!spoken || !/[\p{L}\p{N}]/u.test(spoken)) continue;
      // Merge consecutive short narration chunks within the same paragraph so pacing stays natural
      const prev = segments.at(-1);
      if (!isDialogue && prev && prev.kind === 'narration' && prev.paraIndex === origPara && prev.text.length + spoken.length <= 150) {
        prev.text += (/[。！？!?…]$/.test(prev.text) ? '' : ' ') + spoken;
        continue;
      }
      for (const piece of splitSpeechText(spoken, 165)) {
        segments.push({
          text: piece,
          kind: isDialogue ? 'dialogue' : 'narration',
          speaker: isDialogue ? String(b.speaker || '') : '',
          paraIndex: origPara,
          emotion: String(b.feel || 'calm'),
        });
      }
    }
  } else {
    cleanParas.forEach((p, idx) => {
      if (!p || !/[\p{L}\p{N}]/u.test(p)) return;
      for (const piece of splitSpeechText(p, 170)) {
        segments.push({ text: piece, kind: 'narration', speaker: '', paraIndex: idx, emotion: 'calm' });
      }
    });
  }

  segments.cast = cast;
  return segments;
}

function isLocalCustomUrl(url) {
  return /^https?:\/\/(?:127\.|localhost|0\.0\.0\.0|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\])/i.test(String(url || '').trim());
}

export function createReadingAloud({
  ctx,
  getBook,
  getChapterState, // () => { chapterIndex, chapterTitle, paras, startPara }
  loadNextChapter, // async (nextIndex) => { chapterIndex, chapterTitle, paras } | null
  onFocusPara,     // (paraIndex) => void
  onClose,         // () => void
}) {
  const { api, win, doc } = ctx;
  const isJsdom = () => /jsdom/i.test(String(win?.navigator?.userAgent || ''));

  let prefs = {
    voice: '',
    dualVoice: false,
    dialogueVoice: '',
    speed: 1,
    autoNextChapter: true,
    castVoices: {}, // speakerName -> voiceId
  };
  try {
    const saved = JSON.parse(win.localStorage.getItem(PREF_KEY) || '{}');
    if (saved && typeof saved === 'object') prefs = { ...prefs, ...saved, castVoices: { ...(saved.castVoices || {}) } };
  } catch { /* ignore */ }
  const savePrefs = () => {
    try { win.localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
  };

  let barEl = null;
  let audioEl = null;
  let currentBlobUrl = '';
  let disposed = false;
  let active = false;
  let playing = false;
  let userPaused = false;
  let runToken = 0;
  let segments = [];
  let segIndex = 0;
  let chapterIdx = 0;
  let chapterTitle = '';
  let edgeAvailable = false;
  let edgeVoices = [...DEFAULT_EDGE_VOICES];
  let paidConfirmedFor = '';
  let sleepUntil = 0;       // timestamp ms, 0 = off
  let sleepAtChapterEnd = false;
  let sleepTickTimer = null;
  let lastBlurAt = 0;
  let resumeTimers = [];
  const prefetchCache = new Map(); // cacheKey -> Promise<{ blob, ... }>

  const clearResumeTimers = () => { for (const id of resumeTimers.splice(0)) clearTimeout(id); };

  function clearPrefetch() {
    prefetchCache.clear();
  }

  function revokeCurrentUrl() {
    if (currentBlobUrl) {
      try { win.URL?.revokeObjectURL?.(currentBlobUrl); } catch {}
      currentBlobUrl = '';
    }
  }

  function ensureAudio() {
    if (audioEl) return audioEl;
    const el = doc.createElement('audio');
    el.preload = 'auto';
    el.hidden = true;
    el.addEventListener('pause', () => {
      if (disposed || !active || el.ended) return;
      if ((doc.hidden || Date.now() - lastBlurAt < 700) && !userPaused) {
        clearResumeTimers();
        const delays = isJsdom() ? [0] : [100, 420, 1200];
        delays.forEach(d => {
          resumeTimers.push(setTimeout(() => {
            if (!disposed && active && !userPaused && el.paused && el.getAttribute('src')) {
              try { Promise.resolve(el.play?.()).catch(() => {}); } catch {}
            }
          }, d));
        });
      }
    });
    el.addEventListener('play', () => {
      clearResumeTimers();
      if (!disposed && active) updateMediaSession();
    });
    audioEl = el;
    return el;
  }

  function stopAudioNow() {
    clearResumeTimers();
    try { win.speechSynthesis?.cancel?.(); } catch {}
    if (audioEl) {
      audioEl.onended = null;
      audioEl.onerror = null;
      try { if (!audioEl.paused) audioEl.pause(); } catch {}
    }
    revokeCurrentUrl();
  }

  async function detectVoices() {
    const h = await api.companionHealth?.({ force: false }).catch(() => null);
    edgeAvailable = Boolean(h?.connected && h.capabilities?.includes('tts'));
    if (edgeAvailable) {
      const res = await api.companionRequest?.('/tts/voices').catch(() => null);
      if (Array.isArray(res?.voices) && res.voices.length) edgeVoices = res.voices;
    }
    if (!prefs.voice) {
      prefs.voice = edgeAvailable ? 'edge:zh-CN-XiaoxiaoNeural' : 'system';
      savePrefs();
    } else if (prefs.voice.startsWith('edge:') && !edgeAvailable) {
      // Keep preference in storage, but fall back cleanly if companion is offline
    }
    if (!prefs.dialogueVoice) {
      prefs.dialogueVoice = edgeAvailable ? 'edge:zh-CN-YunxiNeural' : prefs.voice;
    }
  }

  function listVoiceOptions() {
    const s = api.getState?.() || {};
    const routes = (api.rolesHere?.() || s.routes || []).filter(r => {
      if (!r?.name) return false;
      return Boolean(
        r.voice?.trim()
        || (r.engine === 'fish' && s.connections?.fish?.params?.references?.length)
        || (r.engine === 'mini' && s.connections?.mini?.params?.timbre_weights?.length),
      );
    });
    const customLocal = isLocalCustomUrl(s.connections?.custom?.params?.url);
    const out = [];
    if (edgeAvailable) {
      for (const v of edgeVoices) {
        out.push({ id: `edge:${v.id}`, label: `免费 Edge · ${v.name}`, short: v.name.split('（')[0], paid: false, group: '免费 · 伴侣 Edge-TTS' });
      }
    }
    // Narration route
    const narRoute = routes.find(r => r.name === NARRATOR);
    if (s.narration?.voice === 'role' && narRoute) {
      const eng = ENGINE_LABELS[narRoute.engine] || narRoute.engine;
      const paid = !(narRoute.engine === 'custom' && customLocal);
      out.push({ id: 'narration', label: `旁白音色（${eng}${paid ? ' · 按字计费' : ' · 本地'}）`, short: `旁白·${eng}`, paid, group: '已配好的角色与旁白' });
    }
    for (const r of routes) {
      if (r.name === NARRATOR) continue;
      const eng = ENGINE_LABELS[r.engine] || r.engine;
      const paid = !(r.engine === 'custom' && customLocal);
      out.push({ id: `role:${r.name}`, label: `角色 · ${r.name}（${eng}${paid ? ' · 按字计费' : ' · 本地'}）`, short: r.name, paid, group: '已配好的角色与旁白' });
    }
    out.push({ id: 'system', label: '浏览器系统朗读（免费兜底）', short: '系统朗读', paid: false, group: '系统内置' });
    return out;
  }

  function resolveVoiceForSegment(seg) {
    let vid = prefs.voice || (edgeAvailable ? 'edge:zh-CN-XiaoxiaoNeural' : 'system');
    if (prefs.dualVoice && seg.kind === 'dialogue') {
      if (seg.speaker && prefs.castVoices?.[seg.speaker]) {
        vid = prefs.castVoices[seg.speaker];
      } else if (prefs.dialogueVoice) {
        vid = prefs.dialogueVoice;
      }
    }
    if (vid.startsWith('edge:') && !edgeAvailable) vid = 'system';
    return vid;
  }

  function voiceShortLabel(vid) {
    if (vid === 'system') return '系统朗读';
    if (vid === 'narration') return '旁白';
    if (vid.startsWith('role:')) return vid.slice(5);
    if (vid.startsWith('edge:')) {
      const id = vid.slice(5);
      const found = edgeVoices.find(v => v.id === id);
      return found ? found.name.split('（')[0] : id;
    }
    return '朗读';
  }

  function checkPaidVoices() {
    const opts = listVoiceOptions();
    const ids = new Set([prefs.voice]);
    if (prefs.dualVoice) {
      if (prefs.dialogueVoice) ids.add(prefs.dialogueVoice);
      for (const v of Object.values(prefs.castVoices || {})) if (v) ids.add(v);
    }
    return [...ids].map(id => opts.find(o => o.id === id)).filter(o => o?.paid);
  }

  async function confirmPaidIfNeeded() {
    const paid = checkPaidVoices();
    if (!paid.length) return true;
    const sig = paid.map(p => p.id).sort().join('|');
    if (paidConfirmedFor === sig) return true;
    const names = paid.map(p => p.label).join('、');
    const ok = await ctx.confirm(
      '确认使用付费语音引擎听书？',
      `当前选用了 ${names}，朗读小说会按字数消耗语音接口额度。\n\n· 已读段落会自动缓存，重听不重复扣费\n· 后台最多只预载 1 段，避免多余消耗\n· 随时可在听书设置里换回「免费 Edge-TTS」或设定时停止`,
      { ok: '继续朗读', cancel: '去换免费音色' },
    );
    if (!ok) {
      openSettings();
      return false;
    }
    paidConfirmedFor = sig;
    return true;
  }

  function fetchSegmentAudio(seg) {
    const vid = resolveVoiceForSegment(seg);
    if (vid === 'system') {
      return Promise.resolve({ blob: null, useSystemSpeech: true, rate: Number(prefs.speed) || 1, engine: 'system', free: true });
    }
    const key = `${vid}|${prefs.speed}|${seg.emotion}|${seg.text}`;
    if (prefetchCache.has(key)) return prefetchCache.get(key);
    const input = vid.startsWith('edge:')
      ? { text: seg.text, edgeVoice: vid.slice(5), speed: Number(prefs.speed) || 1 }
      : vid === 'narration'
        ? { text: seg.text, narration: true, emotion: seg.emotion, speed: Number(prefs.speed) || 1 }
        : { text: seg.text, role: vid.slice(5), emotion: seg.emotion, speed: Number(prefs.speed) || 1 };
    const job = api.synthesizeBookSpeech(input).catch(err => {
      prefetchCache.delete(key);
      throw err;
    });
    prefetchCache.set(key, job);
    while (prefetchCache.size > 6) {
      const oldest = prefetchCache.keys().next().value;
      prefetchCache.delete(oldest);
    }
    return job;
  }

  function playSystemSpeech(text, { voiceName = '', rate = 1 } = {}, token) {
    return new Promise((resolve, reject) => {
      const synth = win.speechSynthesis;
      if (!synth || typeof win.SpeechSynthesisUtterance !== 'function') {
        reject(Error('当前浏览器不支持系统朗读，请连接伴侣后端使用免费 Edge-TTS 或选择角色音色'));
        return;
      }
      try { synth.cancel(); } catch {}
      const u = new win.SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      u.rate = Math.max(0.5, Math.min(2, Number(rate) || 1));
      if (voiceName) {
        const match = (synth.getVoices?.() || []).find(v => v.name === voiceName || v.voiceURI === voiceName);
        if (match) u.voice = match;
      }
      u.onend = () => resolve(token === runToken);
      u.onerror = ev => {
        if (token !== runToken || ev?.error === 'canceled' || ev?.error === 'interrupted') resolve(false);
        else reject(Error('系统朗读失败，可切换到伴侣免费 Edge-TTS'));
      };
      synth.speak(u);
    });
  }

  function playBlob(blob, { speed = 1, engine = '' } = {}, token) {
    return new Promise((resolve, reject) => {
      if (disposed || token !== runToken) { resolve(false); return; }
      const el = ensureAudio();
      revokeCurrentUrl();
      if (!el.isConnected && barEl?.parentElement) barEl.parentElement.appendChild(el);
      const url = win.URL?.createObjectURL?.(blob);
      if (!url) { reject(Error('无法创建音频播放地址')); return; }
      currentBlobUrl = url;
      el.onended = () => { el.onended = null; el.onerror = null; resolve(token === runToken); };
      el.onerror = () => { el.onended = null; el.onerror = null; if (token !== runToken) resolve(false); else reject(Error('音频解码播放失败')); };
      el.src = url;
      // Edge-TTS applies speed cleanly server-side; other engines apply HTMLAudio playbackRate
      el.playbackRate = engine === 'edge' ? 1 : Math.max(0.5, Math.min(2, Number(speed) || 1));
      try {
        const p = el.play?.();
        if (p?.catch) p.catch(() => { if (token === runToken && isJsdom()) resolve(true); });
      } catch {
        if (isJsdom()) resolve(true);
      }
    });
  }

  function updateMediaSession() {
    const ms = win.navigator?.mediaSession;
    const book = getBook?.();
    if (!ms || !book || !active) return;
    try {
      const seg = segments[segIndex];
      const speakerNote = seg?.speaker ? `${seg.speaker} · ` : '';
      if (typeof win.MediaMetadata === 'function') {
        ms.metadata = new win.MediaMetadata({
          title: book.title || '听书',
          artist: `${speakerNote}${chapterTitle || '正文'}`,
          album: 'ST-iPhonie 书架听书',
        });
      }
      ms.playbackState = playing ? 'playing' : 'paused';
      ms.setActionHandler('play', () => resume());
      ms.setActionHandler('pause', () => pause());
      ms.setActionHandler('nexttrack', () => jumpSegment(1));
      ms.setActionHandler('previoustrack', () => jumpSegment(-1));
    } catch { /* unsupported */ }
  }

  function formatSleepBadge() {
    if (sleepAtChapterEnd) return '本章停';
    if (!sleepUntil) return '';
    const leftSec = Math.max(0, Math.ceil((sleepUntil - Date.now()) / 1000));
    const m = Math.floor(leftSec / 60), s = leftSec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function paintBar(statusText = '') {
    if (!barEl) return;
    const seg = segments[segIndex];
    const toggleBtn = barEl.querySelector('[data-aloud="toggle"]');
    if (toggleBtn) {
      toggleBtn.innerHTML = icon(playing ? 'pause' : 'play');
      toggleBtn.setAttribute('aria-label', playing ? '暂停朗读' : '继续朗读');
    }
    const st = barEl.querySelector('[data-aloud-status]');
    if (st) {
      if (statusText) st.textContent = statusText;
      else if (playing && seg) st.textContent = seg.speaker ? `${seg.speaker}：${seg.text.slice(0, 18)}` : seg.text.slice(0, 22);
      else st.textContent = '已暂停听书';
    }
    const sub = barEl.querySelector('[data-aloud-sub]');
    if (sub) {
      const vid = seg ? resolveVoiceForSegment(seg) : prefs.voice;
      const modeTag = prefs.dualVoice ? '分声线 · ' : '';
      sub.textContent = `${modeTag}${voiceShortLabel(vid)} · ${prefs.speed}× · ${segIndex + 1}/${Math.max(1, segments.length)}`;
    }
    const tm = barEl.querySelector('[data-aloud-timer]');
    if (tm) tm.textContent = formatSleepBadge();
    barEl.querySelector('[data-aloud="timer"]')?.classList.toggle('is-on', Boolean(sleepUntil || sleepAtChapterEnd));
  }

  function ensureSleepTicker() {
    clearInterval(sleepTickTimer);
    if (!sleepUntil) { paintBar(); return; }
    sleepTickTimer = setInterval(() => {
      if (disposed || !active) { clearInterval(sleepTickTimer); return; }
      if (Date.now() >= sleepUntil) {
        sleepUntil = 0;
        clearInterval(sleepTickTimer);
        pause('定时已到，已暂停听书');
        ctx.notify('定时已到，已为你暂停听书');
        return;
      }
      paintBar();
    }, 1000);
  }

  async function runLoop(token) {
    while (!disposed && active && token === runToken) {
      if (segIndex >= segments.length) {
        if (sleepAtChapterEnd) {
          sleepAtChapterEnd = false;
          pause('本章已读完，已按定时暂停');
          ctx.notify('本章已读完，已为你暂停听书');
          return;
        }
        if (prefs.autoNextChapter && typeof loadNextChapter === 'function') {
          paintBar('正在加载下一章…');
          const next = await loadNextChapter(chapterIdx + 1).catch(() => null);
          if (disposed || !active || token !== runToken) return;
          if (next && next.paras?.length) {
            chapterIdx = next.chapterIndex;
            chapterTitle = next.chapterTitle || '';
            segments = buildAloudSegments(next.paras, { dualVoice: prefs.dualVoice, chapterTitle });
            segIndex = 0;
            clearPrefetch();
            if (segments.length) continue;
          }
        }
        pause('本书已全部听完');
        ctx.notify('已经听完最后一章啦');
        return;
      }

      const seg = segments[segIndex];
      onFocusPara?.(seg.paraIndex);
      paintBar(`正在准备 · ${voiceShortLabel(resolveVoiceForSegment(seg))}…`);
      updateMediaSession();

      let res;
      try {
        res = await fetchSegmentAudio(seg);
      } catch (err) {
        if (disposed || !active || token !== runToken) return;
        pause('语音准备失败');
        ctx.notify(err?.message || '朗读合成失败，请检查音色设置', { error: true });
        return;
      }
      if (disposed || !active || token !== runToken) return;

      // Prefetch strictly 1 upcoming segment for seamless gapless playback without wasting credits
      if (segIndex + 1 < segments.length) {
        fetchSegmentAudio(segments[segIndex + 1]).catch(() => {});
      }

      paintBar();
      let ok = false;
      try {
        if (res.useSystemSpeech || !res.blob) {
          ok = await playSystemSpeech(seg.text, { voiceName: res.systemVoice, rate: res.rate || prefs.speed }, token);
        } else {
          ok = await playBlob(res.blob, { speed: prefs.speed, engine: res.engine }, token);
        }
      } catch (err) {
        if (disposed || !active || token !== runToken) return;
        pause('播放中断');
        ctx.notify(err?.message || '音频播放失败', { error: true });
        return;
      }
      if (!ok || disposed || !active || token !== runToken) return;

      if (sleepUntil && Date.now() >= sleepUntil) {
        sleepUntil = 0;
        clearInterval(sleepTickTimer);
        pause('定时已到，已暂停听书');
        ctx.notify('定时已到，已为你暂停听书');
        return;
      }
      segIndex += 1;
    }
  }

  function pause(statusNote = '已暂停听书') {
    userPaused = true;
    playing = false;
    runToken += 1;
    stopAudioNow();
    paintBar(statusNote);
    updateMediaSession();
  }

  async function resume() {
    if (!active || disposed) return;
    if (!await confirmPaidIfNeeded()) return;
    userPaused = false;
    playing = true;
    const token = ++runToken;
    paintBar();
    runLoop(token);
  }

  function jumpSegment(delta) {
    if (!active || !segments.length) return;
    const target = Math.max(0, Math.min(segments.length - 1, segIndex + delta));
    segIndex = target;
    onFocusPara?.(segments[segIndex].paraIndex);
    if (playing) {
      stopAudioNow();
      const token = ++runToken;
      runLoop(token);
    } else {
      paintBar('已切换段落');
    }
  }

  function jumpToPara(paraIndex) {
    if (!active || !segments.length) return;
    const found = segments.findIndex(s => s.paraIndex >= paraIndex);
    segIndex = found >= 0 ? found : 0;
    onFocusPara?.(segments[segIndex].paraIndex);
    if (playing) {
      stopAudioNow();
      const token = ++runToken;
      runLoop(token);
    } else {
      resume();
    }
  }

  async function pickSleepTimer() {
    const picked = await menu(ctx, '定时停止听书', [
      { key: '0', label: '关闭定时', icon: 'close', note: !sleepUntil && !sleepAtChapterEnd ? '当前' : '' },
      { key: 'chapter', label: '读完本章后停止', icon: 'book', note: sleepAtChapterEnd ? '当前' : '' },
      { key: '15', label: '15 分钟后停止', icon: 'clock' },
      { key: '30', label: '30 分钟后停止', icon: 'clock' },
      { key: '60', label: '60 分钟后停止', icon: 'clock' },
    ]);
    if (!picked) return;
    if (picked === '0') { sleepUntil = 0; sleepAtChapterEnd = false; clearInterval(sleepTickTimer); ctx.notify('已关闭定时'); }
    else if (picked === 'chapter') { sleepUntil = 0; sleepAtChapterEnd = true; clearInterval(sleepTickTimer); ctx.notify('将在本章读完后自动暂停'); }
    else {
      const mins = Number(picked) || 15;
      sleepAtChapterEnd = false;
      sleepUntil = Date.now() + mins * 60 * 1000;
      ensureSleepTicker();
      ctx.notify(`已设 ${mins} 分钟后暂停听书`);
    }
    paintBar();
  }

  function openSettings() {
    const opts = listVoiceOptions();
    const d = ctx.dialog('听书配音设置', '', { over: true });
    const voiceSelectOptions = opts.map(o => [o.id, o.label]);
    const render = () => {
      if (!d.live) return;
      const curVoice = opts.some(o => o.id === prefs.voice) ? prefs.voice : 'system';
      const curDlg = opts.some(o => o.id === prefs.dialogueVoice) ? prefs.dialogueVoice : curVoice;
      const castList = (segments.cast || []).slice(0, 8);
      const castHtml = prefs.dualVoice && castList.length
        ? `<div class="bs-aloud-cast"><p class="hint" style="margin:6px 0 4px">本章识别到的说话人（可单独指派音色，留空走对白默认声线）：</p>${castList.map(name => field(name, select(`cast:${name}`, prefs.castVoices?.[name] || '', [['', '跟随对白默认'], ...voiceSelectOptions]))).join('')}</div>`
        : '';
      d.body.innerHTML = `<div class="bs-options">
        ${!edgeAvailable ? '<p class="hint" style="margin:0">提示：连接伴侣后端后可免费解锁 13 款自然神经语音（Edge-TTS，无限听不计费）；现在也可直接使用已配好的角色音色或系统朗读。</p>' : '<p class="hint" style="margin:0">已连伴侣后端：选择「免费 Edge」音色即可免费无限听书，也可切换成你给自家角色配好的专属音色。</p>'}
        ${field(prefs.dualVoice ? '旁白声线' : '朗读声线', select('aloud-voice', curVoice, voiceSelectOptions))}
        ${toggle('aloud-dual', '旁白 + 对白分声线（有声剧模式）', prefs.dualVoice, '本地智能区分旁白与引号里的对话，零文字模型消耗')}
        ${prefs.dualVoice ? field('对白默认声线', select('aloud-dlg', curDlg, voiceSelectOptions)) : ''}
        ${castHtml}
        ${field('朗读语速', select('aloud-speed', String(prefs.speed || 1), SPEEDS))}
        ${toggle('aloud-autonext', '读完本章自动续播下一章', prefs.autoNextChapter)}
        <div class="actions" style="justify-content:flex-start">${btn('aloud-apply', '应用并继续听', 'primary')}</div>
      </div>`;
    };
    render();
    d.body.addEventListener('change', e => {
      const f = e.target.dataset?.field;
      if (!f) return;
      if (f === 'aloud-voice') { prefs.voice = e.target.value; paidConfirmedFor = ''; }
      else if (f === 'aloud-dual') { prefs.dualVoice = e.target.checked; render(); }
      else if (f === 'aloud-dlg') { prefs.dialogueVoice = e.target.value; paidConfirmedFor = ''; }
      else if (f === 'aloud-speed') prefs.speed = Number(e.target.value) || 1;
      else if (f === 'aloud-autonext') prefs.autoNextChapter = e.target.checked;
      else if (f.startsWith('cast:')) {
        const who = f.slice(5);
        prefs.castVoices = { ...(prefs.castVoices || {}) };
        if (e.target.value) prefs.castVoices[who] = e.target.value;
        else delete prefs.castVoices[who];
        paidConfirmedFor = '';
      }
      savePrefs();
    });
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=aloud-apply]')) return;
      d.close();
      if (!active) return;
      // Rebuild segments from current paragraph when toggling dualVoice / changing voice
      const curPara = segments[segIndex]?.paraIndex ?? 0;
      const ch = getChapterState?.();
      if (ch?.paras) {
        segments = buildAloudSegments(ch.paras, { dualVoice: prefs.dualVoice, chapterTitle: ch.chapterTitle || chapterTitle });
        const found = segments.findIndex(s => s.paraIndex >= curPara);
        segIndex = found >= 0 ? found : 0;
      }
      clearPrefetch();
      stopAudioNow();
      resume();
    });
  }

  function mountBar(hostReaderEl) {
    barEl?.remove();
    barEl = doc.createElement('div');
    barEl.className = 'bs-aloud-bar';
    barEl.setAttribute('role', 'region');
    barEl.setAttribute('aria-label', '小说听书控制条');
    barEl.innerHTML = `
      <button type="button" data-aloud="prev" aria-label="上一段" title="上一段">${icon('prev')}</button>
      <button type="button" class="is-main" data-aloud="toggle" aria-label="暂停朗读" title="播放/暂停">${icon('pause')}</button>
      <button type="button" data-aloud="next" aria-label="下一段" title="下一段">${icon('skip')}</button>
      <button type="button" class="bs-aloud-meta" data-aloud="meta" aria-label="切换听书音色与设置">
        <strong data-aloud-status>正在准备听书…</strong>
        <small data-aloud-sub></small>
      </button>
      <button type="button" data-aloud="timer" aria-label="定时停止" title="定时停止">${icon('clock')}<span data-aloud-timer></span></button>
      <button type="button" data-aloud="settings" aria-label="听书设置" title="音色与语速">${icon('sliders')}</button>
      <button type="button" data-aloud="close" aria-label="关闭听书" title="关闭听书">${icon('close')}</button>`;
    barEl.addEventListener('click', e => {
      e.stopPropagation();
      const act = e.target.closest('[data-aloud]')?.dataset.aloud;
      if (!act) return;
      if (act === 'prev') jumpSegment(-1);
      else if (act === 'next') jumpSegment(1);
      else if (act === 'toggle') { if (playing) pause(); else resume(); }
      else if (act === 'timer') pickSleepTimer();
      else if (act === 'settings' || act === 'meta') openSettings();
      else if (act === 'close') stop();
    });
    hostReaderEl.appendChild(barEl);
    hostReaderEl.classList.add('has-aloud');
  }

  const onBlur = () => { lastBlurAt = Date.now(); };
  const onVis = () => {
    if (disposed || !active || userPaused || !audioEl) return;
    if (!doc.hidden && playing && audioEl.paused && audioEl.getAttribute('src')) {
      try { Promise.resolve(audioEl.play?.()).catch(() => {}); } catch {}
    }
  };
  win?.addEventListener?.('blur', onBlur);
  doc?.addEventListener?.('visibilitychange', onVis);

  async function start(hostReaderEl, startParaOverride = null) {
    if (disposed || !hostReaderEl) return;
    // Touch and mount the persistent <audio> element synchronously inside the user gesture so mobile browsers allow autoplay after async fetches.
    const el = ensureAudio();
    if (!el.isConnected) hostReaderEl.appendChild(el);
    await detectVoices();
    const ch = getChapterState?.();
    if (!ch || !ch.paras?.length) {
      ctx.notify('这一章没有可朗读的文字', { error: true });
      return;
    }
    chapterIdx = ch.chapterIndex || 0;
    chapterTitle = ch.chapterTitle || '';
    segments = buildAloudSegments(ch.paras, { dualVoice: prefs.dualVoice, chapterTitle });
    if (!segments.length) {
      ctx.notify('这一章没有可朗读的文字', { error: true });
      return;
    }
    const targetPara = Number.isInteger(startParaOverride) ? startParaOverride : (ch.startPara || 0);
    const idx = segments.findIndex(s => s.paraIndex >= targetPara);
    segIndex = idx >= 0 ? idx : 0;
    active = true;
    clearPrefetch();
    mountBar(hostReaderEl);
    if (!await confirmPaidIfNeeded()) {
      paintBar('请选择免费音色或点击播放');
      return;
    }
    userPaused = false;
    playing = true;
    const token = ++runToken;
    paintBar();
    runLoop(token);
  }

  function reattachBar(hostReaderEl) {
    if (!active || !hostReaderEl) return;
    mountBar(hostReaderEl);
    paintBar();
  }

  function syncChapter(hostReaderEl, { chapterIndex: nextIdx, chapterTitle: nextTitle, paras, startPara = 0 }) {
    if (!active || !hostReaderEl) return;
    chapterIdx = nextIdx;
    chapterTitle = nextTitle || '';
    segments = buildAloudSegments(paras || [], { dualVoice: prefs.dualVoice, chapterTitle });
    const found = segments.findIndex(s => s.paraIndex >= startPara);
    segIndex = found >= 0 ? found : 0;
    clearPrefetch();
    mountBar(hostReaderEl);
    if (playing) {
      stopAudioNow();
      const token = ++runToken;
      runLoop(token);
    } else {
      paintBar();
    }
  }

  function stop({ silent = false } = {}) {
    active = false;
    playing = false;
    userPaused = true;
    runToken += 1;
    sleepUntil = 0;
    sleepAtChapterEnd = false;
    clearInterval(sleepTickTimer);
    clearPrefetch();
    stopAudioNow();
    barEl?.parentElement?.classList.remove('has-aloud');
    barEl?.remove();
    barEl = null;
    if (!silent) onClose?.();
  }

  function dispose() {
    disposed = true;
    win?.removeEventListener?.('blur', onBlur);
    doc?.removeEventListener?.('visibilitychange', onVis);
    stop({ silent: true });
    if (audioEl) {
      try { audioEl.removeAttribute('src'); audioEl.remove(); } catch {}
      audioEl = null;
    }
  }

  return {
    start,
    stop,
    pause,
    resume,
    jumpToPara,
    reattachBar,
    syncChapter,
    openSettings,
    dispose,
    isActive: () => active,
    isPlaying: () => playing,
  };
}

// One voice session per reader, shared by audiobook and theater.
import { field, select, toggle, btn } from './common.js';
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
  breeze: 'Breeze Blue',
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

export function isLocalCustomUrl(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && /^(?:localhost|0\.0\.0\.0|(?:127|10)\.\d+\.\d+\.\d+|(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+|\[::1\])$/i.test(u.hostname);
  } catch { return false; }
}

export function createVoiceEngine({ ctx }) {
  const { api, win, doc } = ctx;
  const isJsdom = () => /jsdom/i.test(String(win?.navigator?.userAgent || ''));

  let prefs = {
    voice: '',
    dualVoice: false,
    dialogueVoice: '',
    speed: 1,
    dialogueSpeed: 0, // 0 = follow narration speed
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

  let audioEl = null;
  let currentBlobUrl = '';
  let disposed = false;
  let edgeAvailable = false;
  let edgeVoices = [...DEFAULT_EDGE_VOICES];
  const approvals = new Set();
  let authorized = new Set();
  let wantPlaying = false, cancelPlayback = null, cancelSystem = null;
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
      if (disposed || !wantPlaying || el.ended) return;
      if (doc.hidden || Date.now() - lastBlurAt < 700) {
        clearResumeTimers();
        const delays = isJsdom() ? [0] : [100, 420, 1200];
        delays.forEach(d => {
          resumeTimers.push(setTimeout(() => {
            if (!disposed && wantPlaying && el.paused && el.getAttribute('src')) {
              try { Promise.resolve(el.play?.()).catch(() => {}); } catch {}
            }
          }, d));
        });
      }
    });
    el.addEventListener('play', () => {
      clearResumeTimers();
    });
    audioEl = el;
    return el;
  }

  function stop() {
    wantPlaying = false;
    clearResumeTimers();
    cancelSystem?.();
    cancelPlayback?.();
    if (audioEl) {
      try { if (!audioEl.paused) audioEl.pause(); } catch {}
      audioEl.removeAttribute('src');
    }
    revokeCurrentUrl();
  }

  function unlock(host) {
    if (disposed || !host) return;
    const el = ensureAudio();
    if (el.parentElement !== host) host.appendChild(el);
    if (isJsdom() || wantPlaying || el.hasAttribute('src')) return;
    // Short silent PCM WAV played synchronously on the activating gesture.
    el.src = 'data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQgAAACAgICAgICAgA==';
    try { Promise.resolve(el.play()).catch(() => {}); } catch {}
  }

  let detecting;
  function detectVoices() {
    detecting ??= refreshVoices().finally(() => { detecting = null; });
    return detecting;
  }

  let listed = false;
  async function refreshVoices() {
    const h = await api.companionHealth?.({ force: false }).catch(() => null);
    edgeAvailable = Boolean(h?.connected && h.capabilities?.includes('tts'));
    if (edgeAvailable && !listed) {
      const res = await api.companionRequest?.('/tts/voices').catch(() => null);
      if (Array.isArray(res?.voices) && res.voices.length) {
        edgeVoices = res.voices;
        listed = true;
      }
    }
    if (!prefs.voice) {
      prefs.voice = edgeAvailable ? 'edge:zh-CN-XiaoxiaoNeural' : 'system';
      savePrefs();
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

  function resolveVoiceForSegment(seg, { dual = prefs.dualVoice } = {}) {
    let vid = prefs.voice || (edgeAvailable ? 'edge:zh-CN-XiaoxiaoNeural' : 'system');
    if (dual && seg.kind === 'dialogue') {
      if (seg.speaker && Object.hasOwn(prefs.castVoices, seg.speaker) && prefs.castVoices[seg.speaker]) {
        vid = prefs.castVoices[seg.speaker];
      } else if (prefs.dialogueVoice) {
        vid = prefs.dialogueVoice;
      }
    }
    if (vid.startsWith('edge:') && !edgeAvailable) vid = 'system';
    return vid;
  }

  function resolveSpeedForSegment(seg, { dual = prefs.dualVoice } = {}) {
    const base = Number(prefs.speed) || 1;
    if (dual && seg?.kind === 'dialogue') {
      const dlg = Number(prefs.dialogueSpeed);
      if (Number.isFinite(dlg) && dlg > 0) return Math.max(0.5, Math.min(2, dlg));
    }
    return Math.max(0.5, Math.min(2, base));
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

  function selectedVoices(dual) {
    const opts = listVoiceOptions();
    const ids = new Set([prefs.voice]);
    if (dual) {
      if (prefs.dialogueVoice) ids.add(prefs.dialogueVoice);
      for (const v of Object.values(prefs.castVoices || {})) if (v) ids.add(v);
    }
    return [...ids].map(id => opts.find(o => o.id === id)).filter(Boolean);
  }

  async function confirmPaid({ dual = prefs.dualVoice, onCancel } = {}) {
    const selected = selectedVoices(dual);
    const paid = selected.filter(o => o.paid);
    authorized = new Set(selected.filter(o => !o.paid).map(o => o.id));
    if (!paid.length) return true;
    const sig = JSON.stringify(paid.map(p => p.label).sort());
    if (approvals.has(sig)) {
      for (const option of paid) authorized.add(option.id);
      return true;
    }
    const names = paid.map(p => p.label).join('、');
    const ok = await ctx.confirm(
      '确认使用付费语音引擎？',
      `当前选用了 ${names}，按字数消耗语音额度。播放时最多预载下一句，跳过也可能产生费用。已缓存的语音会优先复用。`,
      { ok: '继续朗读', cancel: onCancel ? '去换免费音色' : '取消' },
    );
    if (!ok || disposed) {
      if (!disposed) onCancel?.();
      return false;
    }
    for (const option of paid) authorized.add(option.id);
    approvals.add(sig);
    return true;
  }

  async function fetchSegmentAudio(seg, options) {
    const vid = resolveVoiceForSegment(seg, options);
    const speed = resolveSpeedForSegment(seg, options);
    if (vid === 'system') {
      return Promise.resolve({ blob: null, useSystemSpeech: true, rate: speed, engine: 'system', free: true });
    }
    if (!vid.startsWith('edge:') && !authorized.has(vid)) {
      throw Error('当前角色音色不可用，请重新选择配音声线');
    }
    const key = `${vid}|${speed}|${seg.emotion}|${seg.text}`;
    if (prefetchCache.has(key)) return prefetchCache.get(key);
    const input = vid.startsWith('edge:')
      ? { text: seg.text, edgeVoice: vid.slice(5), speed }
      : vid === 'narration'
        ? { text: seg.text, narration: true, emotion: seg.emotion, speed }
        : { text: seg.text, role: vid.slice(5), emotion: seg.emotion, speed };
    const job = api.synthesizeBookSpeech(input).then(res => (res && typeof res === 'object' ? { ...res, rate: speed } : res)).catch(err => {
      if (prefetchCache.get(key) === job) prefetchCache.delete(key);
      throw err;
    });
    prefetchCache.set(key, job);
    while (prefetchCache.size > 6) {
      const oldest = prefetchCache.keys().next().value;
      prefetchCache.delete(oldest);
    }
    return job;
  }

  function play(res, seg, { isCurrent = () => true, onStart } = {}) {
    if (disposed || !isCurrent()) return Promise.resolve(false);
    stop();
    const speed = Math.max(0.5, Math.min(2, Number(res?.rate || resolveSpeedForSegment(seg)) || 1));
    const estimate = Math.max(0.5, [...seg.text].length / (5 * speed));
    return new Promise((resolve, reject) => {
      let started = false, cleanup = () => {};
      const current = () => cancelPlayback === cancel && !disposed && isCurrent();
      function start(seconds) {
        if (started || !current()) return;
        started = true;
        onStart?.(Number.isFinite(seconds) && seconds > 0 ? seconds : estimate);
      }
      function finish(error, done = true) {
        if (cancelPlayback !== cancel) return;
        const valid = current();
        cancelPlayback = cancelSystem = null;
        wantPlaying = false;
        clearResumeTimers();
        cleanup();
        revokeCurrentUrl();
        if (valid && error) reject(error);
        else resolve(valid && done);
      }
      const cancel = () => finish(null, false);
      cancelPlayback = cancel;
      wantPlaying = true;
      try {
        if (res.useSystemSpeech || !res.blob) {
          const synth = win.speechSynthesis;
          if (!synth || !win.SpeechSynthesisUtterance) throw Error('当前浏览器不支持系统朗读，请连接伴侣后端或选择角色音色');
          const u = new win.SpeechSynthesisUtterance(seg.text);
          u.lang = 'zh-CN';
          u.rate = speed;
          if (res.systemVoice) u.voice = synth.getVoices?.().find(v => v.name === res.systemVoice || v.voiceURI === res.systemVoice) || null;
          u.onstart = () => start(estimate);
          u.onend = () => finish();
          u.onerror = () => finish(Error('系统朗读中断，请检查语音设置'));
          cleanup = () => { u.onstart = u.onend = u.onerror = null; };
          cancelSystem = () => { cancel(); try { synth.cancel(); } catch {} };
          synth.speak(u);
          return;
        }
        const el = ensureAudio();
        const url = win.URL?.createObjectURL?.(res.blob);
        if (!url) throw Error('无法创建音频播放地址');
        currentBlobUrl = url;
        cleanup = () => { el.onplaying = el.onended = el.onerror = null; };
        el.onended = () => finish();
        el.onerror = () => finish(Error('音频解码播放失败'));
        el.onplaying = () => start(el.duration / el.playbackRate);
        el.src = url;
        el.playbackRate = res.engine === 'edge' ? 1 : speed;
        Promise.resolve(el.play()).then(() => start(el.duration / el.playbackRate),
          () => finish(Error('播放被中断，请点按后重试')));
      } catch (err) { finish(err); }
    });
  }

  function openSettings({ cast = [], showDualToggle = true, showAutoNext = true, onApply } = {}) {
    const draft = { ...prefs, castVoices: { ...prefs.castVoices } };
    const opts = listVoiceOptions();
    const d = ctx.dialog(showDualToggle ? '听书配音设置' : '配音声线', '', { over: true });
    const voiceSelectOptions = opts.map(o => [o.id, o.label]);
    const available = id => opts.some(o => o.id === id);
    if (!available(draft.voice)) draft.voice = 'system';
    if (!available(draft.dialogueVoice)) draft.dialogueVoice = draft.voice;
    for (const name of cast) if (!available(draft.castVoices[name])) delete draft.castVoices[name];
    const render = () => {
      if (!d.live) return;
      const dual = !showDualToggle || draft.dualVoice;
      const castList = cast;
      const castHtml = dual && castList.length
        ? `<div class="bs-aloud-cast"><p class="hint" style="margin:6px 0 4px">本章识别到的说话人（可单独指派音色，留空走对白默认声线）：</p>${castList.map(name => field(name, select(`cast:${name}`, draft.castVoices?.[name] || '', [['', '跟随对白默认'], ...voiceSelectOptions]))).join('')}</div>`
        : '';
      d.body.innerHTML = `<div class="bs-options">
        ${!edgeAvailable ? '<p class="hint" style="margin:0">提示：连接伴侣后端后可免费解锁 13 款自然神经语音（Edge-TTS，无限听不计费）；现在也可直接使用已配好的角色音色或系统朗读。</p>' : '<p class="hint" style="margin:0">已连伴侣后端：选择「免费 Edge」音色即可免费无限听书，也可切换成你给自家角色配好的专属音色。</p>'}
        ${field(dual ? '旁白声线' : '朗读声线', select('aloud-voice', draft.voice, voiceSelectOptions))}
        ${showDualToggle ? toggle('aloud-dual', '旁白 + 对白分声线（有声剧模式）', draft.dualVoice, '本地智能区分旁白与引号里的对话，零文字模型消耗') : ''}
        ${dual ? field('对白默认声线', select('aloud-dlg', draft.dialogueVoice, voiceSelectOptions)) : ''}
        ${castHtml}
        ${field(dual ? '旁白语速' : '朗读语速', select('aloud-speed', String(draft.speed || 1), SPEEDS))}
        ${dual ? field('对白语速', select('aloud-dlg-speed', String(Number(draft.dialogueSpeed) > 0 ? draft.dialogueSpeed : 0), [['0', '跟随旁白'], ...SPEEDS])) : ''}
        ${showAutoNext ? toggle('aloud-autonext', '读完本章自动续播下一章', draft.autoNextChapter) : ''}
        <div class="actions" style="justify-content:flex-start">${btn('aloud-apply', showDualToggle ? '应用并继续听' : '应用', 'primary')}</div>
      </div>`;
    };
    render();
    d.body.addEventListener('change', e => {
      const f = e.target.dataset?.field;
      if (!f) return;
      if (f === 'aloud-voice') { draft.voice = e.target.value; }
      else if (f === 'aloud-dual') { draft.dualVoice = e.target.checked; render(); }
      else if (f === 'aloud-dlg') { draft.dialogueVoice = e.target.value; }
      else if (f === 'aloud-speed') draft.speed = Number(e.target.value) || 1;
      else if (f === 'aloud-dlg-speed') draft.dialogueSpeed = Number(e.target.value) || 0;
      else if (f === 'aloud-autonext') draft.autoNextChapter = e.target.checked;
      else if (f.startsWith('cast:')) {
        const who = f.slice(5);
        if (e.target.value) draft.castVoices[who] = e.target.value;
        else delete draft.castVoices[who];
      }
    });
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=aloud-apply]')) return;
      if (disposed) return;
      authorized.clear();
      Object.assign(prefs, draft);
      savePrefs();
      clearPrefetch();
      d.close();
      onApply?.();
    });
  }

  const onBlur = () => { lastBlurAt = Date.now(); };
  const onVis = () => {
    if (disposed || !wantPlaying || !audioEl) return;
    if (!doc.hidden && audioEl.paused && audioEl.getAttribute('src')) {
      try { Promise.resolve(audioEl.play?.()).catch(() => {}); } catch {}
    }
  };
  win?.addEventListener?.('blur', onBlur);
  doc?.addEventListener?.('visibilitychange', onVis);

  function dispose() {
    disposed = true;
    win?.removeEventListener?.('blur', onBlur);
    doc?.removeEventListener?.('visibilitychange', onVis);
    stop();
    clearPrefetch();
    audioEl?.remove();
    audioEl = null;
  }

  return {
    prefs, savePrefs, detect: detectVoices, listOptions: listVoiceOptions,
    resolve: resolveVoiceForSegment, resolveSpeed: resolveSpeedForSegment, label: voiceShortLabel, confirmPaid,
    fetch: fetchSegmentAudio, clearCache: clearPrefetch, play, stop, unlock,
    openSettings, dispose, notify: (...args) => ctx.notify(...args),
  };
}

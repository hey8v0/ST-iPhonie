// Novel Read-Aloud / Audiobook Player for ST-iPhonie Bookshelf.
// Supports:
//   1. Companion free Edge-TTS neural voices (zero cost, unlimited, server-side speed)
//   2. ST-iPhonie configured Role / Narration TTS engines (with AudioCache, Companion disk mirror, Ledger & paid-cost confirm)
//   3. Browser speechSynthesis fallback (zero dependencies)
//   4. Optional zero-LLM Dual-Voice / Cast mode (reusing core/book-theater.js dialogue/speaker parser)
//   5. Persistent unlocked <audio> element + 1-segment lookahead + MediaSession lock-screen controls + sleep timer.
import { menu } from './common.js';
import { icon } from './icons.js';
import { parseBookBeats } from '../core/book-theater.js';
import { createVoiceEngine } from './reading-voice.js';
export { DEFAULT_EDGE_VOICES } from './reading-voice.js';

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

export function createReadingAloud({
  ctx, voice = null,
  getBook,
  getChapterState, // () => { chapterIndex, chapterTitle, paras, startPara }
  loadNextChapter, // async (nextIndex) => { chapterIndex, chapterTitle, paras } | null
  onFocusPara,     // (paraIndex) => void
  onClose,         // () => void
}) {
  const { win, doc } = ctx;
  const engine = voice || createVoiceEngine({ ctx });
  const { prefs, resolve: resolveVoiceForSegment, label: voiceShortLabel, fetch: fetchSegmentAudio, stop: stopAudioNow } = engine;
  const confirmPaidIfNeeded = () => engine.confirmPaid({ onCancel: openSettings });
  let barEl = null;
  let disposed = false;
  let active = false;
  let playing = false;
  let runToken = 0;
  let segments = [];
  let segIndex = 0;
  let chapterIdx = 0;
  let chapterTitle = '';
  let sleepUntil = 0;       // timestamp ms, 0 = off
  let sleepAtChapterEnd = false;
  let sleepTickTimer = null;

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
      const spd = engine.resolveSpeed ? engine.resolveSpeed(seg) : (Number(prefs.speed) || 1);
      const modeTag = prefs.dualVoice ? '分声线 · ' : '';
      sub.textContent = `${modeTag}${voiceShortLabel(vid)} · ${spd}× · ${segIndex + 1}/${Math.max(1, segments.length)}`;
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
        ok = await engine.play(res, seg, { isCurrent: () => token === runToken && active });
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
    playing = false;
    runToken += 1;
    stopAudioNow();
    paintBar(statusNote);
    updateMediaSession();
  }

  async function resume() {
    if (!active || disposed || playing) return;
    const before = runToken;
    if (!await confirmPaidIfNeeded() || before !== runToken || !active) return;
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
    engine.openSettings({ cast: segments.cast, onApply() {
      if (!active) return;
      // Rebuild segments from current paragraph when toggling dualVoice / changing voice
      const curPara = segments[segIndex]?.paraIndex ?? 0;
      const ch = getChapterState?.();
      if (ch?.paras) {
        segments = buildAloudSegments(ch.paras, { dualVoice: prefs.dualVoice, chapterTitle: ch.chapterTitle || chapterTitle });
        const found = segments.findIndex(s => s.paraIndex >= curPara);
        segIndex = found >= 0 ? found : 0;
      }
      pause();
      resume();
    } });
  }

  function mountBar(hostReaderEl) {
    barEl?.remove();
    engine.unlock(hostReaderEl);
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

  async function start(hostReaderEl, startParaOverride = null) {
    if (disposed || !hostReaderEl) return;
    const opening = ++runToken;
    engine.unlock(hostReaderEl);
    await engine.detect();
    if (disposed || opening !== runToken) return;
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
    mountBar(hostReaderEl);
    if (!await confirmPaidIfNeeded()) {
      paintBar('请选择免费音色或点击播放');
      return;
    }
    if (!active || opening !== runToken) return;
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
    const ms = win.navigator?.mediaSession;
    if (active && ms) {
      try {
        for (const action of ['play', 'pause', 'nexttrack', 'previoustrack']) ms.setActionHandler(action, null);
        ms.playbackState = 'none';
      } catch { /* unsupported */ }
    }
    active = false;
    playing = false;
    runToken += 1;
    sleepUntil = 0;
    sleepAtChapterEnd = false;
    clearInterval(sleepTickTimer);
    stopAudioNow();
    barEl?.parentElement?.classList.remove('has-aloud');
    barEl?.remove();
    barEl = null;
    if (!silent) onClose?.();
  }

  function dispose() {
    disposed = true;
    stop({ silent: true });
    if (!voice) engine.dispose();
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
    currentPara: () => segments[segIndex]?.paraIndex ?? segments.at(-1)?.paraIndex ?? 0,
    isActive: () => active,
    isPlaying: () => playing,
  };
}

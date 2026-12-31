import { createBiliFullscreen } from './core/bili-fullscreen.js';
// ST-iPhonie Original Floating PiP Card & Dynamic Audio Capsule on outer SillyTavern page.
// Draggable anywhere on screen, inherits ST-iPhonie's own theme palette (no third-party pink clone look),
// collapses to compact PiP or Dynamic Capsule so SillyTavern RP stays completely unobstructed.
import { companionBiliImage, companionBiliStream, isSameOriginCompanion, biliWatchingPrompt, formatDurationSec, formatPlayCount } from './core/companion.js';

const PROMPT_KEY = 'stTtsBiliWatch';
const DANMAKU_LANES = 5;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const HUD_PATHS = {
  prev: 'M6 5v14M19 5 9 12l10 7z',
  skip: 'M18 5v14M5 5l10 7-10 7z',
  play: 'M7 4.5v15l12.5-7.5z',
  pause: 'M8 5v14M16 5v14',
  bubble: 'M4 5h16v11H11l-5 4v-4H4zM8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01',
  expand: 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7',
  close: 'm6 6 12 12M6 18 18 6',
};
function hudIcon(k) {
  return `<svg class="st-bili-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${HUD_PATHS[k] || HUD_PATHS.play}"/></svg>`;
}

export function createHostBiliPlayer({ context, settings, backend, notice = () => {}, openPhone = () => {}, doc = globalThis.document, win = globalThis.window }) {
  let root = null;
  let mediaEl = null;
  let sharedAudioEl = null;
  let danmakuLayer = null;
  let danmakuList = [];
  let danmakuCursor = 0;
  let danmakuLastSec = -1;
  let laneBusyUntil = new Array(DANMAKU_LANES).fill(0);
  let duckTimer = null;
  let stallTimer = null;
  let hudTimer = null;
  let wakeLock = null;
  let userPaused = false;
  let scrubbing = false;
  let lastBlurAt = 0;
  let bgAudioActive = false;
  let bgAudioSeek = 0;
  let bgAudioFallback = false;
  let audioFallbackMode = false;
  let resumeTimers = [];
  let queueLoadingMore = false;
  let queueGen = 0;
  let disposed = false;
  let commentsState = { items: [], total: 0, page: 1, nextCursor: '', guestLimited: false, sort: 'hot', loading: false, hasMore: false, loadedKey: '' };

  const state = {
    open: false,
    docked: true,
    minimized: false, // audio-only Dynamic Capsule
    pipOnly: false,   // video-only pure-picture mini PiP (no header/footer text!)
    pseudoFs: false,
    landscapeFs: false,
    drawerOpen: false, // compact floating PiP by default; user taps "详情与讨论" to expand drawer!
    audioOnly: false,
    danmaku: true,
    autoNext: true,
    chatTogether: false,
    playing: false,
    currentTime: 0,
    duration: 0,
    pageIndex: 0,
    subTab: 'info', // 'info' | 'comments' | 'related'
    pos: { x: null, y: null },
    video: null,
    queue: [],
    queueIndex: -1,
    queueTotal: 0,
    queueLabel: '',
    queueFolderId: '',
    queuePage: 1,
    queueHasMore: false,
    queueShuffled: false,
  };

  const cfg = () => settings()?.companion || {};
  const queueDisplayTotal = () => Math.max(state.queue.length, state.queueTotal || 0);
  const isDark = () => {
    const t = settings()?.theme || 'system';
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return Boolean(win?.matchMedia?.('(prefers-color-scheme: dark)').matches);
  };

  const isJsdom = () => /jsdom/i.test(String(win?.navigator?.userAgent || ''));
  const safePlay = el => { try { Promise.resolve(el?.play?.()).catch(() => {}); } catch {} };
  const clearResumeTimers = () => { for (const id of resumeTimers.splice(0)) clearTimeout(id); };
  const activePlaybackEl = () => (bgAudioActive && sharedAudioEl ? sharedAudioEl : mediaEl);
  const safeStop = (el, { preserveAudioEl = false } = {}) => {
    clearTimeout(stallTimer); stallTimer = null;
    clearResumeTimers();
    if (!preserveAudioEl) {
      userPaused = true;
      releaseWakeLock();
    }
    try {
      if (el && !el.paused) el.pause?.();
      if (!(preserveAudioEl && el === sharedAudioEl)) {
        el?.removeAttribute?.('src');
        if (el && !isJsdom() && typeof el.load === 'function') el.load();
      }
    } catch {}
  };

  async function acquireWakeLock() {
    if (isJsdom() || wakeLock || state.audioOnly || doc?.hidden) return;
    try {
      if (win?.navigator?.wakeLock?.request) {
        wakeLock = await win.navigator.wakeLock.request('screen');
        wakeLock?.addEventListener?.('release', () => { wakeLock = null; });
      }
    } catch { wakeLock = null; }
  }
  function releaseWakeLock() {
    try { wakeLock?.release?.().catch?.(() => {}); } catch {}
    wakeLock = null;
  }

  function showVideoHud(autoHide = true) {
    if (!root) return;
    const wrap = root.querySelector('.st-bili-video-wrap');
    if (wrap) wrap.classList.add('is-hud-on');
    if (state.pipOnly) root.classList.add('show-hud');
    clearTimeout(hudTimer);
    hudTimer = null;
    if (autoHide && mediaEl && !mediaEl.paused && !scrubbing) {
      hudTimer = setTimeout(() => {
        if (!disposed && !scrubbing && mediaEl && !mediaEl.paused) {
          root?.classList.remove('show-hud');
          root?.querySelector('.st-bili-video-wrap')?.classList.remove('is-hud-on');
        }
      }, 3200);
    }
  }

  function syncHudPlayState() {
    if (!root) return;
    const el = activePlaybackEl();
    const playing = Boolean(el && !el.paused);
    const ico = hudIcon(playing ? 'pause' : 'play');
    root.querySelectorAll('[data-bili-act="hud-toggle-play"]').forEach(b => {
      b.innerHTML = ico;
      b.setAttribute('aria-label', playing ? '暂停' : '播放');
    });
    if (!playing) showVideoHud(false);
    else showVideoHud(true);
  }

  function syncHudTime(el = mediaEl) {
    if (!root || scrubbing || !el || state.audioOnly) return;
    const cur = Number(el.currentTime) || 0;
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : (Number(state.video?.duration) || 0);
    const timeEl = root.querySelector('[data-bili-time]');
    if (timeEl) timeEl.textContent = `${formatDurationSec(cur)} / ${formatDurationSec(dur)}`;
    const scrubEl = root.querySelector('[data-bili-scrub]');
    if (scrubEl && dur > 0) scrubEl.value = String(Math.max(0, Math.min(1000, Math.round((cur / dur) * 1000))));
  }

  const fullscreen = createBiliFullscreen({
    win, doc, showHud: showVideoHud, getFrame: () => root?.querySelector('.st-bili-video-wrap'),
    onFallback(on, landscape) {
      state.pseudoFs = on;
      state.landscapeFs = landscape;
      paintShell();
    },
  });

  function syncPrompt() {
    const text = biliWatchingPrompt(state);
    backend.biliWatching = state.open && state.chatTogether && state.video ? {
      title: state.video.title,
      author: state.video.author,
      bvid: state.video.bvid,
      audioOnly: state.audioOnly,
      prompt: text,
    } : null;
    if (backend.biliWatching?.title) {
      backend.recordLifeEvent?.({
        kind: 'bilibili',
        scope: 'public',
        text: `在 B 站一起看视频：《${String(backend.biliWatching.title).slice(0, 36)}》`,
        dedupKey: `bili:${backend.biliWatching.bvid || backend.biliWatching.title}`,
      });
    }
    try {
      const ctx = context?.();
      if (ctx?.setExtensionPrompt) ctx.setExtensionPrompt(PROMPT_KEY, text, 1, 0, false, 0);
    } catch { /* optional */ }
  }

  function snapshot() {
    return {
      open: state.open,
      docked: state.docked,
      minimized: state.minimized,
      pipOnly: state.pipOnly,
      audioOnly: state.audioOnly,
      danmaku: state.danmaku,
      autoNext: state.autoNext,
      chatTogether: state.chatTogether,
      playing: state.playing,
      currentTime: Math.floor(state.currentTime || 0),
      duration: Math.floor(state.duration || 0),
      pageIndex: state.pageIndex,
      queueLength: state.queue.length,
      queueIndex: state.queueIndex,
      video: state.video ? structuredClone(state.video) : null,
    };
  }

  function emitState() {
    syncPrompt();
    backend.emit?.('bili', { player: snapshot() });
  }

  const hostMediaTickets = new Map();
  function mediaAuth(routePath) {
    const c = cfg();
    if (isSameOriginCompanion(c)) return null;
    const rec = hostMediaTickets.get(routePath);
    if (rec && rec.exp > Date.now() + 15_000) return { ticket: rec.ticket };
    return backend?.companionToken ? { token: backend.companionToken } : null;
  }
  function warmHostMediaTickets() {
    const c = cfg();
    if (isSameOriginCompanion(c) || typeof backend?.companionRequest !== 'function') {
      hostMediaTickets.clear();
      return;
    }
    for (const routePath of ['/bilibili/image', '/bilibili/stream']) {
      const prev = hostMediaTickets.get(routePath);
      if (prev && prev.exp > Date.now() + 45_000) continue;
      backend.companionRequest('/proxy/ticket', { method: 'POST', body: { path: routePath }, timeoutMs: 4000 })
        .then(res => {
          if (typeof res?.ticket === 'string' && res.ticket) {
            hostMediaTickets.set(routePath, { ticket: res.ticket, exp: Date.now() + Math.min(Number(res.expiresIn) || 240_000, 270_000) });
          }
        }).catch(() => {});
    }
  }
  function hostImgSrc(raw) {
    return raw ? companionBiliImage(cfg(), raw, mediaAuth('/bilibili/image')) : '';
  }

  function updateMediaSession() {
    const ms = win?.navigator?.mediaSession;
    if (!ms || !state.video) return;
    try {
      const cover = state.video.cover ? hostImgSrc(state.video.cover) : '';
      if (typeof win.MediaMetadata === 'function') {
        ms.metadata = new win.MediaMetadata({
          title: state.video.title || '放映室',
          artist: state.video.author || '哔哩哔哩',
          album: state.queueLabel ? `收藏夹 · ${state.queueLabel}` : (state.audioOnly ? 'ST-iPhonie 纯音听' : 'ST-iPhonie 放映室'),
          ...(cover ? { artwork: [{ src: cover }] } : {}),
        });
      }
      ms.playbackState = state.playing ? 'playing' : 'paused';
      ms.setActionHandler('play', () => { userPaused = false; safePlay(activePlaybackEl()); });
      ms.setActionHandler('pause', () => { userPaused = true; try { const t = activePlaybackEl(); if (t && !t.paused) t.pause(); } catch {} });
      ms.setActionHandler('nexttrack', () => playNext(true));
      ms.setActionHandler('previoustrack', () => playPrev());
      ms.setActionHandler('seekto', details => {
        const t = activePlaybackEl();
        if (t && Number.isFinite(details?.seekTime)) {
          try { t.currentTime = details.seekTime; } catch {}
        }
      });
    } catch { /* unsupported */ }
  }

  function buildHostStreamSrc(mode) {
    if (!state.video) return '';
    const page = currentPage();
    return companionBiliStream(cfg(), {
      bvid: state.video.bvid, aid: state.video.aid, cid: page.cid || state.video.cid, mode,
      ...(mediaAuth('/bilibili/stream') || {}),
    });
  }

  function ensureSharedAudio() {
    if (sharedAudioEl) return sharedAudioEl;
    const el = doc.createElement('audio');
    el.className = 'st-bili-audio-el';
    el.preload = 'metadata';
    el.addEventListener('loadedmetadata', () => {
      if (disposed) return;
      clearTimeout(stallTimer); stallTimer = null;
      state.duration = Number(el.duration) || state.video?.duration || 0;
      const seekSec = bgAudioActive ? bgAudioSeek : Number(el.dataset.pendingSeek || 0);
      if (bgAudioActive) bgAudioSeek = 0;
      delete el.dataset.pendingSeek;
      if (seekSec > 1 && (!state.duration || seekSec < state.duration - 1)) {
        try { el.currentTime = seekSec; } catch {}
      }
      if (!userPaused && state.open) safePlay(el);
      updateMediaSession();
      emitState();
    });
    el.addEventListener('canplay', () => { clearTimeout(stallTimer); stallTimer = null; });
    el.addEventListener('play', () => {
      if (disposed || !state.open) return;
      if (!state.audioOnly && !bgAudioActive) return;
      clearResumeTimers();
      userPaused = false;
      state.playing = true;
      updateMiniBar();
      updateMediaSession();
      emitState();
    });
    el.addEventListener('pause', () => {
      if (disposed || !state.open || el.ended) return;
      if (!state.audioOnly && !bgAudioActive) return;
      if ((doc?.hidden || Date.now() - lastBlurAt < 700) && !userPaused) {
        scheduleBgResume(el);
        return;
      }
      userPaused = true;
      state.playing = false;
      updateMiniBar();
      updateMediaSession();
      emitState();
    });
    el.addEventListener('timeupdate', () => {
      if (disposed || !state.open) return;
      if (!state.audioOnly && !bgAudioActive) return;
      state.currentTime = Number(el.currentTime) || 0;
      state.duration = Number(el.duration) || state.duration;
      try {
        if (win?.navigator?.mediaSession?.setPositionState && Number.isFinite(el.duration) && el.duration > 0) {
          win.navigator.mediaSession.setPositionState({ duration: el.duration, playbackRate: el.playbackRate || 1, position: Math.min(el.duration, state.currentTime) });
        }
      } catch {}
    });
    el.addEventListener('ended', () => {
      if (disposed || !state.open) return;
      if (!state.audioOnly && !bgAudioActive) return;
      state.playing = false;
      if (state.autoNext) playNext(false);
      else emitState();
    });
    el.addEventListener('error', () => {
      clearTimeout(stallTimer); stallTimer = null;
      if (disposed || !state.open || !el.getAttribute('src')) return;
      if (bgAudioActive && !bgAudioFallback) {
        bgAudioFallback = true;
        bgAudioSeek = Number(el.currentTime) || bgAudioSeek || 0;
        el.src = buildHostStreamSrc('audio_mp4');
        safePlay(el);
        return;
      }
      if (state.audioOnly && !audioFallbackMode) {
        audioFallbackMode = true;
        const cur = Number(el.currentTime) || Number(el.dataset.pendingSeek || 0);
        const chip = root?.querySelector('.st-bili-chip');
        if (chip) chip.textContent = '纯音听 · 兼容流';
        el.dataset.pendingSeek = String(cur);
        el.src = buildHostStreamSrc('audio_mp4');
        safePlay(el);
        return;
      }
      if (state.audioOnly) notice('音频流加载失败，可稍后重试或切回画面');
    });
    sharedAudioEl = el;
    return el;
  }

  function teardownBgAudio({ syncToVideo = false } = {}) {
    if (!bgAudioActive) return;
    bgAudioActive = false;
    bgAudioFallback = false;
    const el = sharedAudioEl;
    if (!el) return;
    const cur = Number(el.currentTime) || 0;
    const shouldResume = !userPaused && state.open;
    try {
      if (!el.paused) el.pause();
      el.removeAttribute('src');
      if (!isJsdom() && typeof el.load === 'function') el.load();
      el.remove();
    } catch {}
    if (syncToVideo && !state.audioOnly && mediaEl) {
      if (cur > 0.5 && (!mediaEl.duration || cur < mediaEl.duration - 0.5)) {
        try { mediaEl.currentTime = cur; } catch {}
      }
      if (shouldResume) safePlay(mediaEl);
      syncHudPlayState();
    }
    updateMediaSession();
  }

  function handoffVideoToBgAudio(seekSec = null) {
    if (disposed || !state.open || state.audioOnly || !state.video || !doc?.hidden || userPaused || bgAudioActive) return;
    bgAudioActive = true;
    bgAudioFallback = false;
    bgAudioSeek = Number.isFinite(seekSec) ? seekSec : (Number(mediaEl?.currentTime) || state.currentTime || 0);
    const el = ensureSharedAudio();
    el.controls = false;
    el.hidden = true;
    if (!el.isConnected && root) root.appendChild(el);
    el.src = buildHostStreamSrc('audio');
    safePlay(el);
    updateMediaSession();
  }

  function scheduleBgResume(el, { allowVideoHandoff = false } = {}) {
    clearResumeTimers();
    const delays = isJsdom() ? [0] : [100, 420, 1200];
    delays.forEach((delay, idx) => {
      const tid = setTimeout(() => {
        if (disposed || !state.open || userPaused || !state.video) return;
        const curTarget = activePlaybackEl();
        if (bgAudioActive && sharedAudioEl) {
          if (sharedAudioEl.paused) safePlay(sharedAudioEl);
          return;
        }
        if (curTarget !== el || !el.paused) return;
        if (allowVideoHandoff && idx >= 1 && doc?.hidden && !state.audioOnly) {
          handoffVideoToBgAudio();
          return;
        }
        safePlay(el);
      }, delay);
      resumeTimers.push(tid);
    });
  }

  const onBlur = () => { lastBlurAt = Date.now(); };

  const onVisibility = () => {
    if (disposed || !state.open || !state.video) return;
    if (doc.hidden) {
      releaseWakeLock();
      if (userPaused) return;
      if (state.audioOnly && sharedAudioEl?.paused) {
        scheduleBgResume(sharedAudioEl);
      } else if (!state.audioOnly && mediaEl) {
        if (mediaEl.paused) scheduleBgResume(mediaEl, { allowVideoHandoff: true });
        else {
          const tid = setTimeout(() => {
            if (!disposed && state.open && doc.hidden && !userPaused && !state.audioOnly && mediaEl?.paused && !bgAudioActive) {
              handoffVideoToBgAudio();
            }
          }, isJsdom() ? 0 : 450);
          resumeTimers.push(tid);
        }
      }
    } else {
      clearResumeTimers();
      if (bgAudioActive) {
        teardownBgAudio({ syncToVideo: true });
      } else if (!userPaused && mediaEl && mediaEl.paused && !mediaEl.ended) {
        safePlay(mediaEl);
      }
    }
  };
  const onKeyDown = e => {
    if (e.key === 'Escape' && state.pseudoFs) fullscreen.exit();
  };
  const onSound = () => {
    const t = activePlaybackEl();
    if (!t || !state.open || !state.playing) return;
    t.volume = 0.25;
    clearTimeout(duckTimer);
    duckTimer = setTimeout(() => { if (t) t.volume = 1; }, 3200);
  };
  doc?.addEventListener?.('sttts-sound', onSound);
  doc?.addEventListener?.('visibilitychange', onVisibility);
  win?.addEventListener?.('keydown', onKeyDown);
  win?.addEventListener?.('blur', onBlur);

  function clearDanmakuDom() {
    if (danmakuLayer) danmakuLayer.innerHTML = '';
    laneBusyUntil.fill(0);
    danmakuCursor = 0;
    danmakuLastSec = -1;
  }

  function spawnDanmaku(item) {
    if (!danmakuLayer || !state.danmaku || state.audioOnly || state.minimized) return;
    const reduced = Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const now = Date.now();
    let lane = laneBusyUntil.findIndex(t => t <= now);
    if (lane < 0) lane = Math.floor(Math.random() * DANMAKU_LANES);
    laneBusyUntil[lane] = now + 2200;
    const span = doc.createElement('span');
    span.className = 'st-bili-dm-item' + (reduced ? ' is-static' : '');
    span.textContent = item.text;
    span.style.top = `${8 + lane * 17}%`;
    span.style.color = item.color || '#ffffff';
    danmakuLayer.appendChild(span);
    setTimeout(() => span.remove(), reduced ? 3200 : 7200);
  }

  function tickDanmaku(sec) {
    if (!state.danmaku || state.audioOnly || !danmakuList.length) return;
    if (danmakuLastSec < 0 || sec < danmakuLastSec - 1 || sec > danmakuLastSec + 3) {
      danmakuCursor = danmakuList.findIndex(d => d.time >= sec);
      if (danmakuCursor < 0) danmakuCursor = danmakuList.length;
    }
    danmakuLastSec = sec;
    let emitted = 0;
    while (danmakuCursor < danmakuList.length && danmakuList[danmakuCursor].time <= sec && emitted < 4) {
      spawnDanmaku(danmakuList[danmakuCursor++]);
      emitted++;
    }
  }

  async function loadDanmaku(cid) {
    danmakuList = []; clearDanmakuDom();
    if (!cid) return;
    try {
      const res = await backend.companionRequest('/bilibili/danmaku', { params: { cid } });
      danmakuList = Array.isArray(res?.items) ? res.items : [];
    } catch { danmakuList = []; }
  }

  async function loadComments({ sort = commentsState.sort, page = 1 } = {}) {
    if (!state.video?.bvid && !state.video?.aid) return;
    const key = `${state.video.bvid || state.video.aid}:${sort}`;
    if (page === 1 && commentsState.loadedKey === key && commentsState.items.length) return;
    commentsState.loading = true;
    commentsState.sort = sort;
    paintSubPanel();
    try {
      const cursor = page === 1 ? '' : (commentsState.nextCursor || '');
      const res = await backend.companionRequest('/bilibili/comments', {
        params: { bvid: state.video.bvid || '', aid: state.video.aid || '', sort, page, ...(cursor ? { cursor } : {}) },
      });
      const items = Array.isArray(res?.items) ? res.items : [];
      commentsState = {
        items: page === 1 ? items : [...commentsState.items, ...items],
        total: Number(res?.total || items.length),
        page,
        nextCursor: String(res?.nextCursor || ''),
        guestLimited: Boolean(res?.guestLimited),
        sort,
        hasMore: Boolean(res?.hasMore),
        loading: false,
        loadedKey: key,
      };
    } catch (err) {
      commentsState.loading = false;
      commentsState.error = err.message || '评论加载失败';
    }
    paintSubPanel();
  }

  async function loadSubReplies(idx) {
    const item = commentsState.items[idx];
    if (!item || !item.rpid || item._subLoading || !state.video) return;
    const nextPage = (item._subPage || 0) + 1;
    item._subLoading = true;
    paintSubPanel();
    try {
      const res = await backend.companionRequest('/bilibili/comments/replies', {
        params: { bvid: state.video.bvid || '', aid: state.video.aid || '', rpid: item.rpid, page: nextPage },
      });
      const got = Array.isArray(res?.items) ? res.items : [];
      item.subReplies = nextPage === 1 ? got : [...(item.subReplies || []), ...got];
      item._subPage = nextPage;
      item._subHasMore = Boolean(res?.hasMore);
      item._subTotal = Number(res?.total || item.replyCount || item.subReplies.length);
    } catch (err) {
      notice(err.message || '读取楼中楼回复失败');
    } finally {
      item._subLoading = false;
      paintSubPanel();
    }
  }

  function currentPage() {
    const pages = state.video?.pages || [];
    return pages[state.pageIndex] || { page: 1, cid: state.video?.cid || 0, part: state.video?.title || '' };
  }

  function mountMedia(seekSec = 0, autoPlay = true, { audioFallback = false } = {}) {
    if (!root || !state.video) return;
    fullscreen.exit();
    const stage = root.querySelector('[data-bili-stage]');
    if (!stage) return;
    const page = currentPage();
    const streamMode = state.audioOnly ? (audioFallback ? 'audio_mp4' : 'audio') : 'video';
    const src = buildHostStreamSrc(streamMode);
    audioFallbackMode = Boolean(audioFallback);
    userPaused = !autoPlay;

    if (mediaEl) {
      const prev = mediaEl;
      mediaEl = null;
      safeStop(prev, { preserveAudioEl: state.audioOnly || bgAudioActive });
    }
    const cover = state.video.cover ? hostImgSrc(state.video.cover) : '';
    if (state.audioOnly) {
      teardownBgAudio({ syncToVideo: false });
      stage.innerHTML = `<div class="st-bili-audio-box">
        ${cover ? `<img class="st-bili-audio-cover" src="${esc(cover)}" alt="">` : ''}
        <div class="st-bili-audio-meta">
          <span class="st-bili-chip">${audioFallback ? '纯音听 · 兼容流' : '纯音听'}</span>
          <strong>${esc(state.video.title || '')}</strong>
          <small>${esc(state.video.author || '')}${state.video.pages?.length > 1 ? ` · P${page.page} ${esc(page.part)}` : ''}</small>
        </div>
        <div class="st-bili-audio-nav">
          <button type="button" class="st-bili-audio-nav-btn" data-bili-act="prev" title="上一条" aria-label="上一条">${hudIcon('prev')}</button>
          <button type="button" class="st-bili-audio-nav-btn" data-bili-act="next" title="下一条" aria-label="下一条">${hudIcon('skip')}</button>
        </div>
      </div>`;
      const el = ensureSharedAudio();
      el.hidden = false;
      el.controls = true;
      el.className = 'st-bili-audio-el';
      el.dataset.pendingSeek = String(seekSec || 0);
      stage.appendChild(el);
      mediaEl = el;
      danmakuLayer = null;
      if (!audioFallback && !isJsdom()) {
        stallTimer = setTimeout(() => {
          if (!disposed && mediaEl === el && state.audioOnly && !audioFallbackMode && Number(el.readyState) === 0) {
            audioFallbackMode = true;
            const chip = root?.querySelector('.st-bili-chip');
            if (chip) chip.textContent = '纯音听 · 兼容流';
            el.src = buildHostStreamSrc('audio_mp4');
            if (!userPaused && state.open) safePlay(el);
          }
        }, 6500);
      }
      el.src = src;
      if (autoPlay) safePlay(el);
      updateMediaSession();
      return;
    }

    stage.innerHTML = `<div class="st-bili-video-wrap is-hud-on" data-bili-video-drag>
      <div data-bili-plane>
      <video class="st-bili-video-el" playsinline webkit-playsinline preload="metadata"${cover ? ` poster="${esc(cover)}"` : ''} src="${esc(src)}"></video>
      <div class="st-bili-dm-layer" data-bili-dm${state.danmaku ? '' : ' hidden'}></div>
      <div class="st-bili-vid-hud">
        <div class="st-bili-hud-top">
          <span class="st-bili-hud-title">${esc(state.video.title || '')}</span>
          <div class="st-bili-pip-hud">
            <button type="button" class="st-bili-hud-btn" data-bili-act="expand" title="展开控制栏" aria-label="展开控制栏">${hudIcon('expand')}</button>
            <button type="button" class="st-bili-hud-btn" data-bili-act="close" title="关闭" aria-label="关闭">${hudIcon('close')}</button>
          </div>
          <button type="button" class="st-bili-fs-exit" data-bili-act="rotate-fs" data-bili-rotate>切竖屏</button>
          <button type="button" class="st-bili-fs-exit" data-bili-act="exit-fs" aria-label="退出全屏">退出全屏</button>
        </div>
        <button type="button" class="st-bili-hud-center" data-bili-act="hud-toggle-play" aria-label="${autoPlay ? '暂停' : '播放'}">${hudIcon(autoPlay ? 'pause' : 'play')}</button>
        <div class="st-bili-hud-bottom">
          <input type="range" class="st-bili-hud-scrub" data-bili-scrub min="0" max="1000" value="0" aria-label="播放进度">
          <div class="st-bili-hud-row">
            <div class="st-bili-hud-left">
              <button type="button" class="st-bili-hud-icon" data-bili-act="prev" title="上一条" aria-label="上一条">${hudIcon('prev')}</button>
              <button type="button" class="st-bili-hud-icon" data-bili-act="hud-toggle-play" title="播放/暂停" aria-label="${autoPlay ? '暂停' : '播放'}">${hudIcon(autoPlay ? 'pause' : 'play')}</button>
              <button type="button" class="st-bili-hud-icon" data-bili-act="next" title="下一条" aria-label="下一条">${hudIcon('skip')}</button>
              <span class="st-bili-hud-time" data-bili-time>0:00 / ${formatDurationSec(state.video.duration || 0)}</span>
            </div>
            <div class="st-bili-hud-right">
              <button type="button" class="st-bili-hud-icon st-bili-hud-pill${state.danmaku ? ' is-on' : ''}" data-bili-act="toggle-dm" title="弹幕开关" aria-label="弹幕开关">${hudIcon('bubble')}<span>弹幕</span></button>
              <button type="button" class="st-bili-hud-icon" data-bili-act="fullscreen" title="全屏" aria-label="全屏">${hudIcon('expand')}</button>
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>`;
    mediaEl = stage.querySelector('video');
    danmakuLayer = stage.querySelector('[data-bili-dm]');
    const scrubEl = stage.querySelector('[data-bili-scrub]');
    const activeEl = mediaEl;
    if (!activeEl) return;

    if (scrubEl) {
      const applyScrub = () => {
        const dur = Number.isFinite(activeEl.duration) && activeEl.duration > 0 ? activeEl.duration : (Number(state.video?.duration) || 0);
        if (dur > 0) {
          const t = (Number(scrubEl.value) / 1000) * dur;
          const timeEl = root?.querySelector('[data-bili-time]');
          if (timeEl) timeEl.textContent = `${formatDurationSec(t)} / ${formatDurationSec(dur)}`;
          try { activeEl.currentTime = t; } catch {}
        }
      };
      scrubEl.addEventListener('pointerdown', () => { scrubbing = true; showVideoHud(false); });
      scrubEl.addEventListener('input', () => { scrubbing = true; applyScrub(); });
      scrubEl.addEventListener('change', () => { applyScrub(); scrubbing = false; showVideoHud(true); });
      scrubEl.addEventListener('pointerup', () => { scrubbing = false; showVideoHud(true); });
    }

    if (doc?.hidden && autoPlay) {
      bgAudioActive = false;
      handoffVideoToBgAudio(seekSec);
      loadDanmaku(page.cid || state.video.cid);
      return;
    }

    activeEl.addEventListener('loadedmetadata', () => {
      if (activeEl !== mediaEl) return;
      state.duration = Number(activeEl.duration) || state.video?.duration || 0;
      if (seekSec > 1 && (!state.duration || seekSec < state.duration - 1)) {
        try { activeEl.currentTime = seekSec; } catch {}
      }
      syncHudTime(activeEl);
      if (autoPlay && !bgAudioActive) { userPaused = false; safePlay(activeEl); }
      updateMediaSession();
      emitState();
    }, { once: true });

    activeEl.addEventListener('play', () => {
      if (activeEl !== mediaEl) return;
      clearResumeTimers();
      userPaused = false;
      state.playing = true;
      acquireWakeLock();
      updateMiniBar();
      syncHudPlayState();
      updateMediaSession();
      emitState();
    });
    activeEl.addEventListener('pause', () => {
      if (activeEl !== mediaEl || bgAudioActive) return;
      if ((doc?.hidden || Date.now() - lastBlurAt < 700) && !userPaused && state.open && !activeEl.ended) {
        scheduleBgResume(activeEl, { allowVideoHandoff: true });
        return;
      }
      if (!activeEl.ended) userPaused = true;
      state.playing = false;
      releaseWakeLock();
      updateMiniBar();
      syncHudPlayState();
      updateMediaSession();
      emitState();
    });
    activeEl.addEventListener('timeupdate', () => {
      if (activeEl !== mediaEl) return;
      state.currentTime = Number(activeEl.currentTime) || 0;
      state.duration = Number(activeEl.duration) || state.duration;
      tickDanmaku(state.currentTime);
      syncHudTime(activeEl);
      try {
        if (win?.navigator?.mediaSession?.setPositionState && Number.isFinite(activeEl.duration) && activeEl.duration > 0) {
          win.navigator.mediaSession.setPositionState({ duration: activeEl.duration, playbackRate: activeEl.playbackRate || 1, position: Math.min(activeEl.duration, state.currentTime) });
        }
      } catch {}
    });
    activeEl.addEventListener('ended', () => {
      if (activeEl !== mediaEl || bgAudioActive) return;
      state.playing = false;
      if (state.autoNext) playNext(false);
      else emitState();
    });
    activeEl.addEventListener('error', () => {
      if (disposed || activeEl !== mediaEl || !activeEl.getAttribute('src')) return;
      notice('媒体流加载失败，可切到「纯音听」重试');
    });
    if (autoPlay) { userPaused = false; safePlay(activeEl); }
    loadDanmaku(page.cid || state.video.cid);
    syncHudPlayState();
    updateMediaSession();
  }

  function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  async function fetchMoreFolderQueue(gen = queueGen) {
    if (!state.queueHasMore || !state.queueFolderId || queueLoadingMore || gen !== queueGen) return false;
    queueLoadingMore = true;
    try {
      const nextPage = state.queuePage + 1;
      const res = await backend.companionRequest('/bilibili/favorites/list', {
        params: { media_id: state.queueFolderId, page: nextPage, ps: 20 },
      });
      if (disposed || gen !== queueGen) return false;
      const more = Array.isArray(res?.items) ? res.items : [];
      const seen = new Set(state.queue.map(x => x.bvid || String(x.aid)));
      const fresh = more.filter(x => { const k = x.bvid || String(x.aid); return k && !seen.has(k); });
      if (fresh.length) {
        if (state.queueShuffled && state.queueIndex >= 0 && state.queueIndex + 1 < state.queue.length) {
          const head = state.queue.slice(0, state.queueIndex + 1);
          const tail = shuffleInPlace([...state.queue.slice(state.queueIndex + 1), ...fresh]);
          state.queue = [...head, ...tail];
        } else {
          state.queue = [...state.queue, ...(state.queueShuffled ? shuffleInPlace([...fresh]) : fresh)];
        }
      }
      state.queuePage = nextPage;
      if (res?.info?.count) state.queueTotal = Math.max(state.queueTotal, Number(res.info.count) || 0);
      state.queueTotal = Math.max(state.queueTotal, state.queue.length);
      state.queueHasMore = Boolean(res?.hasMore) && more.length > 0;
      paintShell();
      return fresh.length > 0;
    } catch {
      return false;
    } finally {
      queueLoadingMore = false;
    }
  }

  async function hydrateFolderQueue(gen = queueGen, maxPages = 25) {
    let loaded = 0;
    while (!disposed && state.open && gen === queueGen && state.queueHasMore && state.queueFolderId && loaded < maxPages) {
      if (!isJsdom() && loaded > 0) await new Promise(r => setTimeout(r, 160));
      if (disposed || !state.open || gen !== queueGen || !state.queueHasMore) break;
      const ok = await fetchMoreFolderQueue(gen);
      if (!ok) break;
      loaded += 1;
    }
  }

  async function playVideo(videoOrId, { pageIndex = 0, seekSec = 0, autoPlay = true } = {}) {
    let detail = videoOrId;
    if (!detail?.pages || !detail.pages.length) {
      try {
        const res = await backend.companionRequest('/bilibili/video', { params: { bvid: detail?.bvid || '', aid: detail?.aid || '' } });
        if (res?.video) detail = res.video;
      } catch (err) { notice(err.message || '加载视频详情失败'); return; }
    }
    state.video = detail;
    state.pageIndex = Math.max(0, Math.min(pageIndex, Math.max(0, (detail.pages?.length || 1) - 1)));
    state.currentTime = seekSec;
    state.duration = Number(detail.duration) || 0;
    commentsState = { items: [], total: 0, page: 1, nextCursor: '', guestLimited: false, sort: commentsState.sort || 'hot', loading: false, hasMore: false, loadedKey: '' };
    ensureDom();
    paintShell();
    mountMedia(seekSec, autoPlay);
    if (state.drawerOpen && state.subTab === 'comments') loadComments({ page: 1 });
    emitState();
  }

  async function playNext(manual = false) {
    if (!state.video) return;
    const pages = state.video.pages || [];
    if (state.pageIndex + 1 < pages.length) {
      state.pageIndex += 1;
      paintShell();
      mountMedia(0, true);
      emitState();
      return;
    }
    if (state.queue.length > 0) {
      if (state.queueIndex + 1 >= state.queue.length && state.queueHasMore && state.queueFolderId) {
        await fetchMoreFolderQueue();
      }
      if (state.queueIndex + 1 < state.queue.length) {
        state.queueIndex += 1;
        await playVideo(state.queue[state.queueIndex], { pageIndex: 0, seekSec: 0, autoPlay: true });
        return;
      }
      if (manual && state.queue.length > 1) {
        state.queueIndex = 0;
        await playVideo(state.queue[0], { pageIndex: 0, seekSec: 0, autoPlay: true });
        return;
      }
      notice(`收藏夹「${state.queueLabel || '当前队列'}」已全部播完`);
      return;
    }
    const nextRel = (state.video.related || []).find(r => r.bvid && r.bvid !== state.video.bvid);
    if (nextRel) playVideo(nextRel, { pageIndex: 0, seekSec: 0, autoPlay: true });
  }

  async function playPrev() {
    if (!state.video) return;
    if (state.pageIndex > 0) {
      state.pageIndex -= 1;
      paintShell();
      mountMedia(0, true);
      emitState();
      return;
    }
    if (state.queue.length > 0) {
      if (state.queueIndex > 0) {
        state.queueIndex -= 1;
        await playVideo(state.queue[state.queueIndex], { pageIndex: 0, seekSec: 0, autoPlay: true });
      } else if (state.queue.length > 1) {
        state.queueIndex = state.queue.length - 1;
        await playVideo(state.queue[state.queueIndex], { pageIndex: 0, seekSec: 0, autoPlay: true });
      }
    }
  }

  function updateMiniBar() {
    if (!root) return;
    const toggleBtn = root.querySelector('[data-bili-act=mini-toggle]');
    if (toggleBtn) toggleBtn.textContent = state.playing ? '暂停' : '播放';
    root.classList.toggle('is-playing', state.playing);
  }

  function paintSubPanel() {
    if (!root || !state.video) return;
    const panel = root.querySelector('[data-bili-sub]');
    if (!panel) return;
    const v = state.video;
    if (state.subTab === 'comments') {
      const c = commentsState;
      const listHtml = c.loading && !c.items.length
        ? '<p class="st-bili-hint">正在载入讨论…</p>'
        : !c.items.length
          ? `<p class="st-bili-hint">${esc(c.error || '暂无评论')}</p>`
          : c.items.map((r, idx) => {
              const subs = r.subReplies || [];
              const totalSub = Number(r._subTotal || r.replyCount || subs.length);
              const canExpandSub = Boolean(r.rpid && (r._subHasMore || (!r._subPage && totalSub > subs.length)));
              const subBtnLabel = r._subLoading ? '加载回复中…' : r._subPage ? `更多回复 (${subs.length}/${totalSub})` : `展开全部 ${totalSub} 条回复`;
              return `<div class="st-bili-cmt">
                <div class="st-bili-cmt-head">
                  <strong>${esc(r.author)}</strong>
                  ${r.level ? `<span class="st-bili-lvl">Lv${r.level}</span>` : ''}
                  ${r.pinned ? '<span class="st-bili-pin">置顶</span>' : ''}
                  <span class="st-bili-likes">${formatPlayCount(r.likes)} 赞</span>
                </div>
                <p>${esc(r.content)}</p>
                ${(subs.length || canExpandSub) ? `<div class="st-bili-sub-cmts">${subs.map(sr => `<div><b>${esc(sr.author)}：</b>${esc(sr.content)}</div>`).join('')}${canExpandSub ? `<button type="button" class="st-bili-sub-more" data-bili-act="cmt-sub" data-idx="${idx}"${r._subLoading ? ' disabled' : ''}>${esc(subBtnLabel)}</button>` : ''}</div>` : ''}
              </div>`;
            }).join('')
            + (c.hasMore ? `<button type="button" class="st-bili-more-btn" data-bili-act="cmt-more"${c.loading ? ' disabled' : ''}>${c.loading ? '加载中…' : '查看更多评论'}</button>` : '')
            + (c.guestLimited ? '<p class="st-bili-hint">B 站游客模式仅显示前 3 条，回手机扫码登录可查看全部评论</p>' : '');
      panel.innerHTML = `<div class="st-bili-cmt-bar">
        <span>${formatPlayCount(c.total || 0)} 条讨论</span>
        <div class="st-bili-sort">
          <button type="button" class="${c.sort === 'hot' ? 'is-on' : ''}" data-bili-act="cmt-sort" data-val="hot">热评</button>
          <button type="button" class="${c.sort === 'time' ? 'is-on' : ''}" data-bili-act="cmt-sort" data-val="time">最新</button>
        </div>
      </div>${listHtml}`;
      return;
    }

    if (state.subTab === 'related') {
      const totalQ = queueDisplayTotal();
      const qHtml = state.queue.length
        ? `<div class="st-bili-sec-title">收藏夹连播 · ${esc(state.queueLabel || '队列')}（${state.queueIndex + 1}/${totalQ}）</div>
          <div class="st-bili-rel-list" style="margin-bottom:8px">${state.queue.map((q, qi) => `<button type="button" class="st-bili-rel-row${qi === state.queueIndex ? ' is-current' : ''}" data-bili-act="pick-queue" data-idx="${qi}">
            <strong>${qi === state.queueIndex ? '▶ ' : `${qi + 1}. `}${esc(q.title)}</strong>
            <small>${esc(q.author || '')}${q.duration ? ` · ${formatDurationSec(q.duration)}` : ''}</small>
          </button>`).join('')}</div>`
          + (state.queueHasMore ? `<button type="button" class="st-bili-more-btn" data-bili-act="queue-more"${queueLoadingMore ? ' disabled' : ''}>${queueLoadingMore ? '正在载入更多收藏…' : '加载剩余收藏'}</button>` : '')
        : '';
      const rel = v.related || [];
      const relHtml = rel.length
        ? `${state.queue.length ? '<div class="st-bili-sec-title">相关推荐</div>' : ''}<div class="st-bili-rel-list">${rel.slice(0, 10).map((r, i) => `<button type="button" class="st-bili-rel-row" data-bili-act="pick-rel" data-idx="${i}">
            <strong>${esc(r.title)}</strong>
            <small>${esc(r.author || '')} · ${formatPlayCount(r.views)} · ${formatDurationSec(r.duration)}</small>
          </button>`).join('')}</div>`
        : (state.queue.length ? '' : '<p class="st-bili-hint">暂无相关推荐</p>');
      panel.innerHTML = qHtml + relHtml;
      return;
    }

    const pagesHtml = (v.pages || []).length > 1
      ? `<div class="st-bili-sec-title">选集（${v.pages.length}）</div>
        <div class="st-bili-pages">${v.pages.map((p, i) => `<button type="button" class="st-bili-page-btn${i === state.pageIndex ? ' is-on' : ''}" data-bili-act="pick-page" data-idx="${i}">P${p.page} ${esc(p.part)}</button>`).join('')}</div>`
      : '';
    panel.innerHTML = `<div class="st-bili-info-box">
      <h3>${esc(v.title || '')}</h3>
      <div class="st-bili-stats">${esc(v.author || '')} · ${formatPlayCount(v.views)} 播放 · ${formatPlayCount(v.likes)} 赞</div>
      ${pagesHtml}
      ${v.desc ? `<p class="st-bili-desc">${esc(v.desc)}</p>` : ''}
    </div>`;
  }

  function resizePicture(width, left, top) {
    const vw = win.innerWidth, vh = win.innerHeight;
    const limit = Math.min(vw - 16, (vh - 16) * 16 / 9);
    const size = Math.max(1, Math.min(limit, Math.max(188, width)));
    root.style.setProperty('--pip-width', Math.round(size) + 'px');
    state.pos = {
      x: Math.round(Math.max(6, Math.min(vw - size - 8, left))),
      y: Math.round(Math.max(6, Math.min(vh - size * 9 / 16 - 8, top))),
    };
    root.style.left = state.pos.x + 'px';
    root.style.top = state.pos.y + 'px';
    root.style.transform = 'none';
  }

  function clampPosition() {
    if (!root || state.pos.x === null || state.pos.y === null) return;
    const vw = win?.innerWidth || 400;
    const vh = win?.innerHeight || 700;
    const rect = root.getBoundingClientRect();
    const w = rect.width || (state.minimized ? 340 : 360);
    const left = Math.max(6, Math.min(Math.max(6, vw - w - 6), state.pos.x));
    const top = Math.max(6, Math.min(vh - (state.pipOnly ? rect.height + 6 : 68), state.pos.y));
    state.pos = { x: Math.round(left), y: Math.round(top) };
    root.style.left = `${state.pos.x}px`;
    root.style.top = `${state.pos.y}px`;
    root.style.transform = 'none';
  }

  function paintShell() {
    if (!root) return;
    root.dataset.theme = isDark() ? 'dark' : 'light';
    root.hidden = !state.open;
    root.classList.toggle('is-mini', state.minimized && !state.pseudoFs);
    root.classList.toggle('is-pip-only', state.pipOnly && !state.audioOnly && !state.minimized && !state.pseudoFs);
    root.classList.toggle('is-pseudo-fs', state.pseudoFs);
    root.classList.toggle('is-landscape-fs', state.pseudoFs && state.landscapeFs);
    root.classList.toggle('has-drawer', state.drawerOpen && !state.minimized && !state.pipOnly && !state.pseudoFs);
    if (!state.pseudoFs) clampPosition();

    const v = state.video || {};
    const titleEl = root.querySelector('[data-bili-title]');
    if (titleEl) titleEl.textContent = v.title || '放映室';
    const miniTitle = root.querySelector('[data-bili-mini-title]');
    if (miniTitle) miniTitle.textContent = v.title || '放映室';
    const miniSub = root.querySelector('[data-bili-mini-sub]');
    const qNote = state.queue.length ? ` · ${state.queueIndex + 1}/${queueDisplayTotal()}` : '';
    if (miniSub) miniSub.textContent = `${state.audioOnly ? '纯音听' : '浮窗中'}${qNote}${state.chatTogether ? ' · 陪聊' : ''}`;
    const miniCover = root.querySelector('[data-bili-mini-cover]');
    if (miniCover) {
      const src = v.cover ? hostImgSrc(v.cover) : '';
      miniCover.hidden = !src;
      if (src) miniCover.src = src;
    }
    const minBtn = root.querySelector('[data-bili-act="minimize"]');
    if (minBtn) minBtn.title = state.audioOnly ? '缩为灵动胶囊' : '缩成纯画面小窗';
    const relTab = root.querySelector('[data-bili-act="tab-related"]');
    if (relTab) relTab.textContent = state.queue.length ? `连播 ${state.queueIndex + 1}/${queueDisplayTotal()}` : '接下来看';

    const setOn = (act, on) => root.querySelectorAll(`[data-bili-act="${act}"]`).forEach(el => el.classList.toggle('is-on', Boolean(on)));
    setOn('toggle-dm', state.danmaku);
    setOn('toggle-audio', state.audioOnly);
    setOn('toggle-chat', state.chatTogether);
    setOn('toggle-drawer', state.drawerOpen);
    setOn('tab-info', state.subTab === 'info');
    setOn('tab-comments', state.subTab === 'comments');
    setOn('tab-related', state.subTab === 'related');

    const drawerEl = root.querySelector('[data-bili-drawer]');
    if (drawerEl) drawerEl.hidden = !state.drawerOpen;
    updateMiniBar();
    if (state.drawerOpen) paintSubPanel();
  }

  function handleResize() {
    if (root && state.open && !fullscreen.active) clampPosition();
  }

  function ensureDom() {
    if (root || !doc?.body) return;
    root = doc.createElement('section');
    root.className = 'st-bili-dock';
    root.setAttribute('aria-label', 'ST-iPhonie 放映室浮窗');
    root.hidden = true;
    root.innerHTML = `
      <div class="st-bili-capsule" data-bili-drag>
        <img class="st-bili-cap-cover" data-bili-mini-cover alt="" hidden>
        <div class="st-bili-cap-text">
          <strong data-bili-mini-title>放映室</strong>
          <small data-bili-mini-sub>纯音听</small>
        </div>
        <button type="button" class="st-bili-cap-btn" data-bili-act="mini-toggle">播放</button>
        <button type="button" class="st-bili-cap-btn" data-bili-act="next">下一条</button>
        <button type="button" class="st-bili-cap-btn" data-bili-act="expand">展开</button>
        <button type="button" class="st-bili-cap-btn" data-bili-act="close" aria-label="关闭">✕</button>
      </div>
      <div class="st-bili-pip-card">
        <header class="st-bili-head" data-bili-drag>
          <span class="st-bili-dot" aria-hidden="true"></span>
          <span class="st-bili-title" data-bili-title>放映室</span>
          <button type="button" class="st-bili-hbtn" data-bili-act="to-phone" title="回到小手机放映室">手机</button>
          <button type="button" class="st-bili-hbtn" data-bili-act="minimize" title="缩为灵动胶囊">—</button>
          <button type="button" class="st-bili-hbtn" data-bili-act="close" title="关闭">✕</button>
        </header>
        <div class="st-bili-stage" data-bili-stage></div>
        <button type="button" class="st-bili-grip" data-bili-resize title="左右拖动调整大小" aria-label="调整浮窗大小"></button>
        <div class="st-bili-deck">
          <button type="button" class="st-bili-pill" data-bili-act="toggle-audio">纯音听</button>
          <button type="button" class="st-bili-pill" data-bili-act="toggle-chat">陪聊感知</button>
          <button type="button" class="st-bili-pill st-bili-pill-end" data-bili-act="toggle-drawer">选集与讨论</button>
        </div>
        <div class="st-bili-drawer" data-bili-drawer hidden>
          <div class="st-bili-tabs">
            <button type="button" class="st-bili-tab is-on" data-bili-act="tab-info">详情与选集</button>
            <button type="button" class="st-bili-tab" data-bili-act="tab-comments">讨论区</button>
            <button type="button" class="st-bili-tab" data-bili-act="tab-related">接下来看</button>
          </div>
          <div class="st-bili-sub" data-bili-sub></div>
        </div>
      </div>`;

    win.addEventListener('resize', handleResize);
    root.querySelector('[data-bili-resize]').addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const rect = root.getBoundingClientRect();
      resizePicture(rect.width + (e.key === 'ArrowRight' ? 24 : -24), rect.left, rect.top);
    });
    let dragged = false;
    root.addEventListener('click', e => {
      if (dragged && e.detail) { dragged = false; return; }
      const btn = e.target.closest('[data-bili-act]');
      if (!btn) {
        const wrap = e.target.closest('.st-bili-video-wrap');
        if (wrap && !e.target.closest('button, input')) {
          if (wrap.classList.contains('is-hud-on') && mediaEl && !mediaEl.paused) {
            wrap.classList.remove('is-hud-on');
            root.classList.remove('show-hud');
            clearTimeout(hudTimer); hudTimer = null;
          } else {
            showVideoHud(true);
          }
        }
        return;
      }
      const act = btn.dataset.biliAct;
      if (act === 'close') close();
      else if (act === 'minimize') {
        if (state.audioOnly) {
          state.minimized = true;
          state.pipOnly = false;
        } else {
          // Video mode: shrink to pure floating video picture only (no header/footer text!)
          state.pipOnly = true;
          state.minimized = false;
          state.drawerOpen = false;
        }
        paintShell();
        if (state.pipOnly) showVideoHud(true);
        emitState();
      } else if (act === 'expand') {
        state.minimized = false;
        state.pipOnly = false;
        paintShell();
        emitState();
      } else if (act === 'fullscreen') { fullscreen.toggle(); showVideoHud(true); }
      else if (act === 'rotate-fs') fullscreen.rotate();
      else if (act === 'exit-fs') fullscreen.exit();
      else if (act === 'to-phone') {
        if (state.audioOnly) { state.minimized = true; state.pipOnly = false; }
        else { state.pipOnly = true; state.minimized = false; state.drawerOpen = false; }
        paintShell(); openPhone('browser'); emitState();
      } else if (act === 'mini-toggle' || act === 'hud-toggle-play') {
        const targetEl = activePlaybackEl();
        if (!targetEl) return;
        if (targetEl.paused) { userPaused = false; safePlay(targetEl); }
        else { userPaused = true; try { targetEl.pause(); } catch {} }
        syncHudPlayState();
      } else if (act === 'toggle-dm') {
        state.danmaku = !state.danmaku;
        backend.saveCompanion?.({ biliDanmaku: state.danmaku });
        if (danmakuLayer) danmakuLayer.hidden = !state.danmaku;
        if (!state.danmaku) clearDanmakuDom();
        paintShell(); showVideoHud(true); emitState();
      } else if (act === 'toggle-audio') {
        const curEl = activePlaybackEl();
        const cur = Number(curEl?.currentTime) || state.currentTime || 0;
        const wasPlaying = curEl ? !curEl.paused : true;
        state.audioOnly = !state.audioOnly;
        if (state.audioOnly) state.pipOnly = false;
        backend.saveCompanion?.({ biliAudioOnly: state.audioOnly });
        paintShell(); mountMedia(cur, wasPlaying); emitState();
      } else if (act === 'toggle-chat') {
        state.chatTogether = !state.chatTogether;
        backend.saveCompanion?.({ biliChatTogether: state.chatTogether });
        paintShell(); emitState();
        notice(state.chatTogether ? '已开启陪聊感知：角色将知道你正在看/听这个视频' : '已关闭陪聊感知');
      } else if (act === 'toggle-drawer') {
        state.drawerOpen = !state.drawerOpen;
        paintShell();
        if (state.drawerOpen && state.subTab === 'comments') loadComments({ page: 1 });
      } else if (act === 'prev') playPrev();
      else if (act === 'next') playNext(true);
      else if (act === 'queue-more') hydrateFolderQueue(queueGen, 25);
      else if (act === 'tab-info' || act === 'tab-comments' || act === 'tab-related') {
        state.subTab = act.slice(4);
        paintShell();
        if (state.subTab === 'comments') loadComments({ page: 1 });
      } else if (act === 'cmt-sort') loadComments({ sort: btn.dataset.val === 'time' ? 'time' : 'hot', page: 1 });
      else if (act === 'cmt-more') loadComments({ sort: commentsState.sort, page: commentsState.page + 1 });
      else if (act === 'cmt-sub') loadSubReplies(Number(btn.dataset.idx));
      else if (act === 'pick-page') { state.pageIndex = Number(btn.dataset.idx) || 0; paintShell(); mountMedia(0, true); emitState(); }
      else if (act === 'pick-queue') {
        const qi = Number(btn.dataset.idx);
        if (Number.isInteger(qi) && state.queue[qi]) {
          state.queueIndex = qi;
          playVideo(state.queue[qi], { pageIndex: 0, seekSec: 0, autoPlay: true });
        }
      } else if (act === 'pick-rel') {
        const item = state.video?.related?.[Number(btn.dataset.idx)];
        if (item) {
          queueGen += 1;
          state.queue = []; state.queueIndex = -1; state.queueTotal = 0; state.queueLabel = ''; state.queueFolderId = ''; state.queueHasMore = false; state.queueShuffled = false;
          playVideo(item, { pageIndex: 0, seekSec: 0, autoPlay: true });
        }
      }
    });

    // One pointer moves the window, the side grip or a second pointer resizes it.
    const points = new Map();
    let anchor = null;
    const distance = () => {
      const [a, b] = points.values();
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    root.addEventListener('pointerdown', e => {
      if (!points.size) dragged = false;
      if (fullscreen.active || e.button > 0 || points.size >= 2) return;
      const grip = e.target.closest('[data-bili-resize]');
      const handle = e.target.closest('[data-bili-drag]') || (state.pipOnly && e.target.closest('[data-bili-video-drag]'));
      if (!grip && (!handle || e.target.closest('button,input'))) return;
      if (points.size && !state.pipOnly) return;
      points.set(e.pointerId, {x: e.clientX, y: e.clientY});
      e.target.setPointerCapture?.(e.pointerId);
      anchor = {rect: root.getBoundingClientRect(), x: e.clientX, y: e.clientY,
        resizing: Boolean(grip), pinch: points.size === 2 ? distance() : 0};
    });
    root.addEventListener('pointermove', e => {
      if (!anchor || !points.has(e.pointerId) || fullscreen.active) return;
      const {rect, x, y, resizing, pinch} = anchor;
      const dx = e.clientX - x, dy = e.clientY - y;
      points.set(e.pointerId, {x: e.clientX, y: e.clientY});
      if (!dragged && Math.hypot(dx, dy) < 4 && !pinch) return;
      dragged = true;
      if (resizing || pinch) {
        const delta = pinch ? distance() - pinch : dx;
        resizePicture(rect.width + delta, rect.left - (pinch ? delta / 2 : 0), rect.top - (pinch ? delta * 9 / 32 : 0));
      } else {
        const left = Math.max(6, Math.min(win.innerWidth - rect.width - 6, rect.left + dx));
        const height = state.pipOnly ? rect.height : Math.min(rect.height, 80);
        const top = Math.max(6, Math.min(win.innerHeight - height - 6, rect.top + dy));
        state.pos = {x: Math.round(left), y: Math.round(top)};
        root.style.left = state.pos.x + 'px';
        root.style.top = state.pos.y + 'px';
        root.style.transform = 'none';
      }
    });
    const release = e => {
      if (!points.delete(e.pointerId)) return;
      anchor = null;
    };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(name, release);

    doc.body.appendChild(root);
  }

  function open(payload = {}) {
    if (disposed) return null;
    warmHostMediaTickets();
    const saved = cfg();
    state.open = true;
    state.docked = true;
    state.audioOnly = typeof payload.audioOnly === 'boolean' ? payload.audioOnly : Boolean(saved.biliAudioOnly);
    state.minimized = payload.minimized === true;
    state.pipOnly = payload.pipOnly === true && !state.audioOnly;
    state.pseudoFs = false;
    state.landscapeFs = false;
    state.danmaku = typeof payload.danmaku === 'boolean' ? payload.danmaku : saved.biliDanmaku !== false;
    state.autoNext = typeof payload.autoNext === 'boolean' ? payload.autoNext : saved.biliAutoNext !== false;
    state.chatTogether = typeof payload.chatTogether === 'boolean' ? payload.chatTogether : Boolean(saved.biliChatTogether);
    if (Array.isArray(payload.queue)) {
      queueGen += 1;
      state.queue = payload.queue.map(q => ({ ...q }));
      state.queueIndex = Number.isInteger(payload.queueIndex) ? payload.queueIndex : 0;
      state.queueTotal = Math.max(Number(payload.queueTotal) || 0, state.queue.length);
      state.queueLabel = String(payload.queueLabel || '');
      state.queueFolderId = String(payload.queueFolderId || '');
      state.queuePage = Math.max(1, Number(payload.queuePage) || 1);
      state.queueHasMore = Boolean(payload.queueHasMore);
      state.queueShuffled = Boolean(payload.queueShuffled);
    }
    if (payload.video) {
      playVideo(payload.video, {
        pageIndex: Number(payload.pageIndex) || 0,
        seekSec: Number(payload.currentTime) || 0,
        autoPlay: payload.autoPlay !== false,
      });
    } else if (state.video) {
      ensureDom(); paintShell(); emitState();
    }
    if (state.queueHasMore && state.queueFolderId) {
      hydrateFolderQueue(queueGen, 25);
    }
    if (state.minimized) notice('已缩为灵动纯音胶囊，可拖动到屏幕边角继续听');
    return snapshot();
  }

  function close() {
    fullscreen.exit();
    queueGen += 1;
    state.open = false;
    state.playing = false;
    state.pipOnly = false;
    teardownBgAudio({ syncToVideo: false });
    if (mediaEl) { const prev = mediaEl; mediaEl = null; safeStop(prev); }
    clearDanmakuDom();
    if (root) root.hidden = true;
    emitState();
    return snapshot();
  }

  function control(action, value) {
    if (action === 'close') return close();
    if (action === 'mini') {
      if (state.audioOnly) { state.minimized = true; state.pipOnly = false; }
      else { state.pipOnly = true; state.minimized = false; state.drawerOpen = false; }
      paintShell(); emitState(); return snapshot();
    }
    if (action === 'expand' || action === 'dock') { state.minimized = false; state.pipOnly = false; state.open = Boolean(state.video); paintShell(); emitState(); return snapshot(); }
    if (action === 'fullscreen') { fullscreen.toggle(); return snapshot(); }
    if (action === 'play') { userPaused = false; safePlay(activePlaybackEl()); return snapshot(); }
    if (action === 'pause') { userPaused = true; try { const t = activePlaybackEl(); if (t && !t.paused) t.pause(); } catch {} return snapshot(); }
    if (action === 'toggle') { const t = activePlaybackEl(); if (t) { if (t.paused) { userPaused = false; safePlay(t); } else { userPaused = true; try { t.pause(); } catch {} } } return snapshot(); }
    if (action === 'next') { playNext(true); return snapshot(); }
    if (action === 'prev') { playPrev(); return snapshot(); }
    if (action === 'chatTogether') { state.chatTogether = Boolean(value); paintShell(); emitState(); return snapshot(); }
    return snapshot();
  }

  function dispose() {
    disposed = true;
    queueGen += 1;
    clearTimeout(duckTimer);
    clearTimeout(stallTimer);
    clearTimeout(hudTimer);
    clearResumeTimers();
    releaseWakeLock();
    doc?.removeEventListener?.('sttts-sound', onSound);
    doc?.removeEventListener?.('visibilitychange', onVisibility);
    win?.removeEventListener?.('resize', handleResize);
    win?.removeEventListener?.('keydown', onKeyDown);
    win?.removeEventListener?.('blur', onBlur);
    close();
    if (sharedAudioEl) {
      try { sharedAudioEl.pause?.(); sharedAudioEl.removeAttribute('src'); sharedAudioEl.remove(); } catch {}
      sharedAudioEl = null;
    }
    root?.remove();
    root = null;
  }

  return { open, close, control, state: snapshot, dispose };
}

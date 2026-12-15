// ST-iPhonie Original Pocket Theater ("放映室 · B 站") inside Browser App.
// Distinct ST-iPhonie visual language: theme-native palette, featured hero + 2-column magazine grid,
// inset cinema player with segmented [画面 | 纯音听] deck, 3-tab [详情与选集 | 讨论区 | 接下来看],
// Bangumi & Live channels, optional 1080P HD mux, and handoff to ST-iPhonie's draggable PiP / Dynamic Capsule host player.
import { btn, esc, field, menu, textArea } from './common.js';
import { icon } from './icons.js';
import { qrMatrix, qrSvg } from '../core/qr.js';
import { saveFile } from '../download.js';
import { companionBiliImage, companionBiliStream, formatDurationSec, formatPlayCount } from '../core/companion.js';
import { openCompanionSheet } from './companion-settings.js';
import { openShareWebSheet } from './web-share.js';

const CHANNELS = Object.freeze([
  ['recommend', '推荐'],
  ['popular', '热门'],
  ['ranking', '排行'],
  ['bangumi', '番剧'],
  ['live', '直播'],
  ['favorites', '收藏'],
]);

export function createBrowserBilibili({ ctx, container, onExit }) {
  const { api, doc } = ctx;
  let disposed = false;
  let health = null;
  let auth = { loggedIn: false, user: null };
  let viewMode = 'feed'; // 'feed' | 'video' | 'live'
  let activeTab = 'recommend';
  let searchQuery = '';
  let feedItems = [];
  let feedPage = 1;
  let feedHasMore = false;
  let feedLoading = false;
  let feedError = '';
  let favFolders = [];
  let activeFolderId = '';
  // Whole-folder / playlist continuous playback queue
  let queue = [];
  let queueIndex = -1;
  let queueLabel = '';
  let queueFolderId = '';
  let queuePage = 1;
  let queueHasMore = false;
  let queueLoadingMore = false;
  let userPaused = false;
  let pseudoFs = false;

  let video = null;
  let liveRoom = null;
  let pageIndex = 0;
  let subTab = 'info'; // 'info' | 'comments' | 'related'
  let comments = { items: [], total: 0, page: 1, nextCursor: '', guestLimited: false, sort: 'hot', hasMore: false, loading: false, error: '' };
  let stallTimer = null;
  let danmakuItems = [];
  let dmCursor = 0;
  let dmLastSec = -1;
  let dmLanes = [0, 0, 0, 0, 0];
  let mediaEl = null;
  let dmLayer = null;
  let audioOnly = Boolean(api.getState().companion?.biliAudioOnly);
  let danmakuOn = api.getState().companion?.biliDanmaku !== false;
  let autoNext = api.getState().companion?.biliAutoNext !== false;
  let chatTogether = Boolean(api.getState().companion?.biliChatTogether);
  let preferHd = false;

  const cfg = () => api.getState().companion || {};
  const imgSrc = raw => raw ? companionBiliImage(cfg(), raw) : '';
  const has1080p = () => Boolean(health?.capabilities?.includes('bilibili.1080p'));

  const win = ctx.win || globalThis.window;
  const isJsdom = () => /jsdom/i.test(String(win?.navigator?.userAgent || ''));
  const isMobileLike = () => Boolean((win?.innerWidth || 999) <= 900 || win?.matchMedia?.('(pointer: coarse)')?.matches);

  function exitPhoneFullscreen() {
    pseudoFs = false;
    container.querySelector('.bili-cinema-frame')?.classList.remove('is-pseudo-fs', 'is-landscape-fs');
    try {
      if (doc.fullscreenElement) doc.exitFullscreen?.().catch?.(() => {});
    } catch {}
    try { win?.screen?.orientation?.unlock?.(); } catch {}
  }

  async function togglePhoneFullscreen() {
    const frame = container.querySelector('.bili-cinema-frame');
    const vid = frame?.querySelector('video');
    if (!frame || !vid) return;
    const inNativeFs = Boolean(doc.fullscreenElement);
    if (inNativeFs || pseudoFs) {
      exitPhoneFullscreen();
      return;
    }
    const mobile = isMobileLike();
    // iOS Safari native video fullscreen (auto-supports landscape rotation)
    if (!frame.requestFullscreen && typeof vid.webkitEnterFullscreen === 'function') {
      try { vid.webkitEnterFullscreen(); return; } catch {}
    }
    if (typeof frame.requestFullscreen === 'function') {
      try {
        await frame.requestFullscreen();
        if (mobile) win?.screen?.orientation?.lock?.('landscape')?.catch?.(() => {});
        return;
      } catch {
        // Fall through to CSS landscape/full pseudo-fullscreen when iframe/WebView blocks Fullscreen API
      }
    }
    pseudoFs = true;
    frame.classList.add('is-pseudo-fs');
    if (mobile && (win?.innerHeight || 0) > (win?.innerWidth || 0)) {
      frame.classList.add('is-landscape-fs');
    }
  }

  function updatePhoneMediaSession() {
    const ms = win?.navigator?.mediaSession;
    if (!ms || !video) return;
    try {
      const cover = video.cover ? imgSrc(video.cover) : '';
      if (typeof win.MediaMetadata === 'function') {
        ms.metadata = new win.MediaMetadata({
          title: video.title || '放映室',
          artist: video.author || '哔哩哔哩',
          album: queueLabel ? `收藏夹 · ${queueLabel}` : (audioOnly ? '纯音听' : '哔哩哔哩'),
          ...(cover ? { artwork: [{ src: cover }] } : {}),
        });
      }
      ms.playbackState = mediaEl && !mediaEl.paused ? 'playing' : 'paused';
      ms.setActionHandler('play', () => { userPaused = false; try { Promise.resolve(mediaEl?.play?.()).catch(() => {}); } catch {} });
      ms.setActionHandler('pause', () => { userPaused = true; try { mediaEl?.pause?.(); } catch {} });
      ms.setActionHandler('nexttrack', () => playNextInPhone(true));
      ms.setActionHandler('previoustrack', () => playPrevInPhone());
      ms.setActionHandler('seekto', details => {
        if (mediaEl && Number.isFinite(details?.seekTime)) {
          try { mediaEl.currentTime = details.seekTime; } catch {}
        }
      });
    } catch {}
  }

  function onVisibilityChange() {
    if (disposed || !mediaEl || !doc.hidden) return;
    if (!userPaused && mediaEl.paused) {
      setTimeout(() => {
        if (!disposed && mediaEl && !userPaused && mediaEl.paused) {
          try { Promise.resolve(mediaEl.play?.()).catch(() => {}); } catch {}
        }
      }, 90);
    }
  }
  function onFullscreenChange() {
    if (!doc.fullscreenElement) {
      try { win?.screen?.orientation?.unlock?.(); } catch {}
    }
  }
  doc.addEventListener?.('visibilitychange', onVisibilityChange);
  doc.addEventListener?.('fullscreenchange', onFullscreenChange);

  function stopMedia() {
    exitPhoneFullscreen();
    clearTimeout(stallTimer); stallTimer = null;
    userPaused = true;
    if (mediaEl) {
      const el = mediaEl;
      mediaEl = null;
      try {
        if (!el.paused) el.pause?.();
        el.removeAttribute('src');
        if (!isJsdom() && typeof el.load === 'function') el.load();
      } catch {}
    }
    dmLayer = null;
    dmCursor = 0;
    dmLastSec = -1;
  }

  async function ensureHealth(force = false) {
    health = await api.companionHealth({ force }).catch(err => ({ connected: false, error: err.message, capabilities: [] }));
    if (health?.connected && health.capabilities?.includes('bilibili')) {
      const a = await api.companionRequest('/bilibili/auth/status').catch(() => null);
      if (a && !disposed) auth = { loggedIn: Boolean(a.loggedIn), user: a.user || null };
    }
    return health;
  }

  async function loadFeed({ reset = true } = {}) {
    if (!health?.connected) { paint(); return; }
    if (reset) { feedPage = 1; feedItems = []; feedError = ''; }
    feedLoading = true;
    paint();
    try {
      let res;
      if (searchQuery.trim()) {
        res = await api.companionRequest('/bilibili/search', { params: { q: searchQuery.trim(), page: feedPage } });
        if (res.directVideo && reset) {
          feedLoading = false;
          await openVideo(res.directVideo);
          return;
        }
      } else if (activeTab === 'favorites') {
        if (!auth.loggedIn) {
          feedLoading = false; feedItems = []; feedHasMore = false; paint(); return;
        }
        if (!favFolders.length || reset) {
          const fRes = await api.companionRequest('/bilibili/favorites/folders');
          favFolders = Array.isArray(fRes?.folders) ? fRes.folders : [];
          if (!activeFolderId || !favFolders.some(f => f.id === activeFolderId)) activeFolderId = favFolders[0]?.id || '';
        }
        if (!activeFolderId) {
          feedLoading = false; feedItems = []; feedHasMore = false; paint(); return;
        }
        res = await api.companionRequest('/bilibili/favorites/list', { params: { media_id: activeFolderId, page: feedPage, ps: 20 } });
      } else if (activeTab === 'bangumi') {
        res = await api.companionRequest('/bilibili/bangumi/list', { params: { page: feedPage } });
      } else if (activeTab === 'live') {
        res = await api.companionRequest('/bilibili/live/list', { params: { page: feedPage } });
      } else {
        res = await api.companionRequest('/bilibili/feed', { params: { tab: activeTab, page: feedPage } });
      }
      if (disposed) return;
      const list = Array.isArray(res?.items) ? res.items : [];
      feedItems = reset ? list : [...feedItems, ...list];
      feedHasMore = Boolean(res?.hasMore) || activeTab === 'recommend';
      feedError = '';
    } catch (err) {
      if (!disposed) feedError = err.message || '加载失败';
    } finally {
      if (!disposed) { feedLoading = false; paint(); }
    }
  }

  async function loadComments({ sort = comments.sort, page = 1 } = {}) {
    if (!video) return;
    comments.loading = true;
    comments.sort = sort;
    paintVideoSub();
    try {
      const cursor = page === 1 ? '' : (comments.nextCursor || '');
      const res = await api.companionRequest('/bilibili/comments', {
        params: { bvid: video.bvid || '', aid: video.aid || '', sort, page, ...(cursor ? { cursor } : {}) },
      });
      if (disposed) return;
      const items = Array.isArray(res?.items) ? res.items : [];
      comments = {
        items: page === 1 ? items : [...comments.items, ...items],
        total: Number(res?.total || items.length),
        page,
        nextCursor: String(res?.nextCursor || ''),
        guestLimited: Boolean(res?.guestLimited),
        sort,
        hasMore: Boolean(res?.hasMore),
        loading: false,
        error: '',
      };
    } catch (err) {
      if (!disposed) { comments.loading = false; comments.error = err.message || '加载评论失败'; }
    }
    if (!disposed) paintVideoSub();
  }

  async function loadSubReplies(idx) {
    const item = comments.items[idx];
    if (!item || !item.rpid || item._subLoading || !video) return;
    const nextPage = (item._subPage || 0) + 1;
    item._subLoading = true;
    paintVideoSub();
    try {
      const res = await api.companionRequest('/bilibili/comments/replies', {
        params: { bvid: video.bvid || '', aid: video.aid || '', rpid: item.rpid, page: nextPage },
      });
      if (disposed) return;
      const got = Array.isArray(res?.items) ? res.items : [];
      item.subReplies = nextPage === 1 ? got : [...(item.subReplies || []), ...got];
      item._subPage = nextPage;
      item._subHasMore = Boolean(res?.hasMore);
      item._subTotal = Number(res?.total || item.replyCount || item.subReplies.length);
    } catch (err) {
      if (!disposed) ctx.notify(err.message || '读取楼中楼回复失败', { error: true });
    } finally {
      item._subLoading = false;
      if (!disposed) paintVideoSub();
    }
  }

  async function loadDanmaku(cid) {
    danmakuItems = []; dmCursor = 0; dmLastSec = -1;
    if (!cid) return;
    try {
      const res = await api.companionRequest('/bilibili/danmaku', { params: { cid } });
      if (!disposed) danmakuItems = Array.isArray(res?.items) ? res.items : [];
    } catch { /* optional */ }
  }

  function spawnDanmaku(item) {
    if (!dmLayer || !danmakuOn || audioOnly) return;
    const now = Date.now();
    let lane = dmLanes.findIndex(t => t <= now);
    if (lane < 0) lane = Math.floor(Math.random() * dmLanes.length);
    dmLanes[lane] = now + 2200;
    const el = doc.createElement('span');
    el.className = 'bili-dm-item';
    el.textContent = item.text;
    el.style.top = `${8 + lane * 17}%`;
    el.style.color = item.color || '#ffffff';
    dmLayer.appendChild(el);
    setTimeout(() => el.remove(), 7000);
  }

  function tickDanmaku(sec) {
    if (!danmakuOn || audioOnly || !danmakuItems.length) return;
    if (dmLastSec < 0 || sec < dmLastSec - 1 || sec > dmLastSec + 3) {
      dmCursor = danmakuItems.findIndex(d => d.time >= sec);
      if (dmCursor < 0) dmCursor = danmakuItems.length;
    }
    dmLastSec = sec;
    let count = 0;
    while (dmCursor < danmakuItems.length && danmakuItems[dmCursor].time <= sec && count < 4) {
      spawnDanmaku(danmakuItems[dmCursor++]);
      count++;
    }
  }

  function mountInPhoneMedia(seekSec = 0, autoPlay = true, { audioFallback = false } = {}) {
    stopMedia();
    const stage = container.querySelector('[data-bili-phone-stage]');
    if (!stage || !video) return;
    const p = (video.pages || [])[pageIndex] || { page: 1, cid: video.cid || 0, part: '', epId: video.epId || 0 };
    const streamMode = audioOnly
      ? (audioFallback ? 'audio_mp4' : 'audio')
      : (preferHd && has1080p() ? 'hd' : 'video');
    const src = video.kind === 'bangumi' && p.epId
      ? companionBiliStream(cfg(), { bvid: p.bvid || video.bvid, cid: p.cid || video.cid, mode: streamMode, qn: preferHd ? 80 : 64 })
      : companionBiliStream(cfg(), { bvid: video.bvid, aid: video.aid, cid: p.cid || video.cid, mode: streamMode, qn: preferHd ? 80 : 64 });
    const cover = imgSrc(video.cover);
    if (audioOnly) {
      stage.innerHTML = `<div class="bili-deck-audio">
        <div class="bili-vinyl-thumb">${cover ? `<img src="${esc(cover)}" alt="">` : icon('music')}</div>
        <div class="bili-deck-audio-info">
          <span class="bili-tag-chip">${audioFallback ? '纯音听 · 兼容音频流' : '纯音听 · 省流音频轨'}</span>
          <strong>${esc(video.title || '')}</strong>
          <small>${esc(video.author || '')}${video.pages?.length > 1 ? ` · P${p.page} ${esc(p.part)}` : ''}</small>
        </div>
      </div><audio class="bili-audio-el" controls preload="metadata" src="${esc(src)}"></audio>`;
      mediaEl = stage.querySelector('audio');
    } else {
      stage.innerHTML = `<div class="bili-cinema-frame">
        <video class="bili-video-el" controls playsinline webkit-playsinline preload="metadata"${cover ? ` poster="${esc(cover)}"` : ''} src="${esc(src)}"></video>
        <div class="bili-dm-layer" data-bili-dm-layer${danmakuOn ? '' : ' hidden'}></div>
        <button type="button" class="bili-fs-exit" data-bili="exit-fs" aria-label="退出全屏">退出全屏</button>
      </div>`;
      mediaEl = stage.querySelector('video');
      dmLayer = stage.querySelector('[data-bili-dm-layer]');
    }
    const activeEl = mediaEl;
    if (!activeEl) return;
    userPaused = !autoPlay;
    const clearStall = () => { clearTimeout(stallTimer); stallTimer = null; };
    const tryAudioFallback = () => {
      if (disposed || activeEl !== mediaEl || !audioOnly || audioFallback) return false;
      clearStall();
      mountInPhoneMedia(seekSec, autoPlay, { audioFallback: true });
      return true;
    };
    if (audioOnly && !audioFallback && !isJsdom()) {
      // If mobile WebView stalls parsing DASH .m4s at 0:00/0:00, auto-switch to progressive MP4 audio stream
      stallTimer = setTimeout(() => {
        if (!disposed && activeEl === mediaEl && Number(activeEl.readyState) === 0) tryAudioFallback();
      }, 6500);
    }
    activeEl.addEventListener('loadedmetadata', () => {
      clearStall();
      if (activeEl !== mediaEl) return;
      if (seekSec > 1 && (!activeEl.duration || seekSec < activeEl.duration - 1)) {
        try { activeEl.currentTime = seekSec; } catch {}
      }
      if (autoPlay) { userPaused = false; try { Promise.resolve(activeEl.play?.()).catch(() => {}); } catch {} }
      updatePhoneMediaSession();
    }, { once: true });
    activeEl.addEventListener('canplay', clearStall, { once: true });
    activeEl.addEventListener('play', () => {
      if (activeEl !== mediaEl) return;
      userPaused = false;
      updatePhoneMediaSession();
    });
    activeEl.addEventListener('pause', () => {
      if (activeEl !== mediaEl) return;
      if (doc.hidden && !userPaused) {
        setTimeout(() => {
          if (!disposed && activeEl === mediaEl && !userPaused && activeEl.paused) {
            try { Promise.resolve(activeEl.play?.()).catch(() => {}); } catch {}
          }
        }, 80);
        return;
      }
      if (!activeEl.ended) userPaused = true;
      updatePhoneMediaSession();
    });
    activeEl.addEventListener('timeupdate', () => {
      if (activeEl !== mediaEl) return;
      tickDanmaku(Number(activeEl?.currentTime) || 0);
      try {
        if (win?.navigator?.mediaSession?.setPositionState && Number.isFinite(activeEl.duration) && activeEl.duration > 0) {
          win.navigator.mediaSession.setPositionState({ duration: activeEl.duration, playbackRate: activeEl.playbackRate || 1, position: Math.min(activeEl.duration, Number(activeEl.currentTime) || 0) });
        }
      } catch {}
    });
    activeEl.addEventListener('ended', () => { if (activeEl === mediaEl && autoNext) playNextInPhone(false); });
    activeEl.addEventListener('error', () => {
      clearStall();
      if (disposed || activeEl !== mediaEl || !activeEl.getAttribute('src')) return;
      if (tryAudioFallback()) return;
      ctx.notify(audioOnly ? '音频流加载失败，可稍后重试或切回「画面」' : '媒体流加载失败，可切「纯音听」或关闭 1080P 再试', { error: true });
    });
    loadDanmaku(p.cid || video.cid);
    updatePhoneMediaSession();
  }

  function compactQueueItem(it) {
    return {
      bvid: it?.bvid || '',
      aid: Number(it?.aid) || 0,
      cid: Number(it?.cid) || 0,
      title: String(it?.title || ''),
      author: String(it?.author || ''),
      cover: String(it?.cover || ''),
      duration: Number(it?.duration) || 0,
    };
  }

  async function fetchMoreFolderQueue() {
    if (!queueHasMore || !queueFolderId || queueLoadingMore) return false;
    queueLoadingMore = true;
    try {
      const nextPage = queuePage + 1;
      const res = await api.companionRequest('/bilibili/favorites/list', {
        params: { media_id: queueFolderId, page: nextPage, ps: 20 },
      });
      if (disposed) return false;
      const more = Array.isArray(res?.items) ? res.items.map(compactQueueItem) : [];
      const seen = new Set(queue.map(x => x.bvid || String(x.aid)));
      const fresh = more.filter(x => { const k = x.bvid || String(x.aid); return k && !seen.has(k); });
      if (fresh.length) queue = [...queue, ...fresh];
      queuePage = nextPage;
      queueHasMore = Boolean(res?.hasMore) && more.length > 0;
      return fresh.length > 0;
    } catch {
      return false;
    } finally {
      queueLoadingMore = false;
    }
  }

  async function playNextInPhone(manual = false) {
    if (!video) return;
    if (pageIndex + 1 < (video.pages || []).length) {
      pageIndex += 1;
      paint();
      mountInPhoneMedia(0, true);
      return;
    }
    if (queue.length > 0) {
      if (queueIndex + 1 >= queue.length && queueHasMore && queueFolderId) {
        await fetchMoreFolderQueue();
      }
      if (queueIndex + 1 < queue.length) {
        queueIndex += 1;
        await openVideo(queue[queueIndex], { keepQueue: true });
        return;
      }
      if (manual && queue.length > 1) {
        queueIndex = 0;
        await openVideo(queue[0], { keepQueue: true });
        return;
      }
      ctx.notify(`收藏夹「${queueLabel || '当前列表'}」已全部播完`);
      return;
    }
    const rel = (video.related || []).find(r => r.bvid && r.bvid !== video.bvid);
    if (rel) openVideo(rel);
  }

  async function playPrevInPhone() {
    if (!video) return;
    if (pageIndex > 0) {
      pageIndex -= 1;
      paint();
      mountInPhoneMedia(0, true);
      return;
    }
    if (queue.length > 0 && queueIndex > 0) {
      queueIndex -= 1;
      await openVideo(queue[queueIndex], { keepQueue: true });
    }
  }

  function startFavoriteQueue({ audio = false, shuffle = false, startIndex = 0 } = {}) {
    if (!feedItems.length) { ctx.notify('当前收藏夹里没有可播放的视频', { error: true }); return; }
    let list = feedItems.map(compactQueueItem);
    let idx = Math.max(0, Math.min(startIndex, list.length - 1));
    if (shuffle && list.length > 1) {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      idx = 0;
    }
    const folder = favFolders.find(f => f.id === activeFolderId);
    queue = list;
    queueIndex = idx;
    queueLabel = folder?.title || '收藏夹';
    queueFolderId = activeFolderId || '';
    queuePage = feedPage;
    queueHasMore = Boolean(feedHasMore) && !shuffle;
    autoNext = true;
    audioOnly = Boolean(audio);
    api.saveCompanion({ biliAutoNext: true, biliAudioOnly: audioOnly });
    openVideo(queue[queueIndex], { keepQueue: true });
  }

  async function openVideo(itemOrTarget, { keepQueue = false } = {}) {
    stopMedia();
    liveRoom = null;
    if (!keepQueue) {
      queue = [];
      queueIndex = -1;
      queueLabel = '';
      queueFolderId = '';
      queuePage = 1;
      queueHasMore = false;
    }
    if (itemOrTarget?.kind === 'live' && itemOrTarget.roomId) {
      return openLive(itemOrTarget);
    }
    viewMode = 'video';
    video = typeof itemOrTarget === 'object' ? { ...itemOrTarget } : { bvid: String(itemOrTarget || '') };
    pageIndex = 0;
    subTab = 'info';
    comments = { items: [], total: 0, page: 1, nextCursor: '', guestLimited: false, sort: 'hot', hasMore: false, loading: false, error: '' };
    paint();
    try {
      if (video.kind === 'bangumi' && video.seasonId) {
        const res = await api.companionRequest('/bilibili/bangumi/detail', { params: { season_id: video.seasonId } });
        if (disposed) return;
        if (res?.season) video = res.season;
      } else {
        const res = await api.companionRequest('/bilibili/video', { params: { bvid: video.bvid || '', aid: video.aid || '' } });
        if (disposed) return;
        if (res?.video) video = res.video;
      }
      paint();
      mountInPhoneMedia(0, true);
      loadComments({ sort: comments.sort, page: 1 });
    } catch (err) {
      if (!disposed) {
        ctx.notify(err.message || '无法加载该视频', { error: true });
        viewMode = 'feed';
        paint();
      }
    }
  }

  async function openLive(item) {
    stopMedia();
    viewMode = 'live';
    liveRoom = { ...item };
    paint();
    try {
      const res = await api.companionRequest('/bilibili/live/play', { params: { room_id: item.roomId } });
      if (disposed) return;
      liveRoom = { ...liveRoom, ...(res?.room || {}), streamUrl: res?.streamUrl || '', streamType: res?.streamType || 'hls' };
      paint();
    } catch (err) {
      if (!disposed) {
        ctx.notify(err.message || '加载直播间失败', { error: true });
        viewMode = 'feed';
        paint();
      }
    }
  }

  function popOutToHost({ minimized = false } = {}) {
    if (!video) return;
    if (typeof api.biliDock !== 'function') {
      ctx.notify('当前环境不支持酒馆浮窗，请在酒馆页面内使用', { error: true });
      return;
    }
    const curTime = Number(mediaEl?.currentTime) || 0;
    const wasPlaying = mediaEl ? !mediaEl.paused : true;
    stopMedia();
    api.biliDock({
      video,
      pageIndex,
      currentTime: curTime,
      audioOnly,
      danmaku: danmakuOn,
      autoNext,
      chatTogether,
      autoPlay: wasPlaying,
      minimized,
      queue: queue.length ? queue.map(compactQueueItem) : [],
      queueIndex,
      queueLabel,
      queueFolderId,
      queuePage,
      queueHasMore,
    });
    ctx.notify(minimized ? '已切到灵动纯音胶囊，收起小手机继续聊吧' : '已弹出悬浮小窗陪看，可自由拖动到任意角落边看边 RP');
  }

  async function openMorePlayerMenu() {
    if (!video) return;
    const picked = await menu(ctx, '放映控制', [
      { key: 'auto', label: autoNext ? '关闭自动连播' : '开启自动连播', icon: 'repeat', note: autoNext ? '播完自动切下一集或相关视频' : '当前仅播这一集' },
      has1080p() && !audioOnly && { key: 'hd', label: preferHd ? '切回 720P 流畅直播' : '启用 1080P 混流高清', icon: 'wand', note: '由本机 ffmpeg 零转码混流' },
      { key: 'mini', label: '缩为灵动纯音胶囊', icon: 'music', note: '最小占位悬浮在酒馆边角继续听' },
      { key: 'share', label: '分享给角色一起聊', icon: 'share', note: '发卡片到私聊或群聊' },
    ]);
    if (picked === 'auto') {
      autoNext = !autoNext;
      api.saveCompanion({ biliAutoNext: autoNext });
      ctx.notify(autoNext ? '已开启自动连播' : '已关闭自动连播');
    } else if (picked === 'hd') {
      const cur = Number(mediaEl?.currentTime) || 0;
      const playing = mediaEl ? !mediaEl.paused : true;
      preferHd = !preferHd;
      mountInPhoneMedia(cur, playing);
      ctx.notify(preferHd ? '已切到 1080P 高清流' : '已切回 720P 流畅流');
    } else if (picked === 'mini') {
      audioOnly = true;
      api.saveCompanion({ biliAudioOnly: true });
      popOutToHost({ minimized: true });
      paint();
    } else if (picked === 'share') {
      openShareWebSheet(ctx, {
        url: `https://www.bilibili.com/video/${video.bvid || 'av' + video.aid}`,
        title: video.title,
        site: '哔哩哔哩',
        author: video.author,
        summary: video.desc || '',
        cover: video.cover || '',
        mediaKind: 'video',
      });
    }
  }

  function openLoginDialog() {
    const d = ctx.dialog(auth.loggedIn ? 'B 站账号' : '登录哔哩哔哩', '', { over: true });
    let pollTimer = null;
    let qrUrl = '';
    let qrKey = '';
    let qrNote = '正在申请登录二维码…';
    const stopPoll = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
    d.onClose(() => stopPoll());

    function renderDialog() {
      if (!d.live) return;
      if (auth.loggedIn && auth.user) {
        d.body.innerHTML = `<div class="group pad">
          <div style="display:flex;align-items:center;gap:12px">
            ${auth.user.face ? `<img src="${esc(imgSrc(auth.user.face))}" alt="" style="width:48px;height:48px;border-radius:50%;object-fit:cover">` : ''}
            <div>
              <strong>${esc(auth.user.name)}</strong>
              <p class="hint" style="margin:2px 0 0">Lv${auth.user.level || 0}${auth.user.vip ? ' · ' + esc(auth.user.vipLabel || '大会员') : ''} · 凭证仅保存在本机伴侣后端</p>
            </div>
          </div>
          <div class="actions" style="margin-top:12px;justify-content:flex-start">${btn('bili-logout', '退出登录', 'secondary small')}</div>
        </div>`;
        return;
      }
      const qrSrc = qrUrl ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qrSvg(qrUrl, { label: 'B 站登录二维码' })) : '';
      d.body.innerHTML = `<div class="group pad" style="text-align:center">
        <div class="go-qr" style="margin-bottom:6px">${qrSrc
          ? `<img src="${esc(qrSrc)}" alt="B 站登录二维码" style="width:196px;height:196px;image-rendering:pixelated;border-radius:12px;background:#fff;padding:6px;box-sizing:border-box">`
          : '<div style="width:196px;height:196px;border-radius:12px;background:var(--card2);display:grid;place-items:center;color:var(--ink2);font-size:13px">加载中…</div>'}</div>
        <p class="hint" style="margin:4px 0 8px" data-bili-qr-note>${esc(qrNote)}</p>
        <div class="actions" style="justify-content:center;flex-wrap:wrap">
          ${qrUrl ? btn('bili-qr-save', icon('download') + '存成图片', 'secondary small') : ''}
          ${btn('bili-qr-refresh', icon('refresh') + '刷新二维码', 'secondary small')}
        </div>
        <p class="hint" style="margin:6px 0 0">单台手机可点「存成图片」，再到哔哩哔哩 App 扫一扫里选相册图片登录。</p>
      </div>
      <details class="tool-fold" style="margin-top:10px">
        <summary>不方便扫码？手动粘贴 Cookie（含获取教程）</summary>
        <div class="group pad" style="margin-top:6px">
          ${field('B 站 Cookie（含 SESSDATA）', textArea('bili-manual-cookie', '', 'rows="3" placeholder="整段粘贴即可，例如 SESSDATA=...; bili_jct=...; DedeUserID=..."'))}
          <p class="hint" style="margin:6px 0 8px;line-height:1.6"><strong>怎么获取：</strong><br>· <strong>电脑：</strong>浏览器打开 <code>bilibili.com</code> 并登录 → 按 <code>F12</code> 打开开发者工具 → 切到「网络 / Network」并刷新 → 点第一个请求 → 在右侧「请求标头」里找到 <code>Cookie</code>，复制整段贴进来。<br>· <strong>手机：</strong>用 Via / Alook / Kiwi 浏览器登录 <code>m.bilibili.com</code> → 在工具箱或地址栏脚本里复制当前站点 Cookie。<br>· 凭证仅保存在本机伴侣后端，小手机不上传也不显示。</p>
          <div class="actions" style="justify-content:flex-start">${btn('bili-cookie-save', '保存并验证登录', 'primary small')}</div>
        </div>
      </details>`;
    }

    async function startQr() {
      stopPoll(); qrUrl = ''; qrNote = '正在申请登录二维码…'; renderDialog();
      try {
        const res = await api.companionRequest('/bilibili/auth/qr', { method: 'POST' });
        if (!d.live) return;
        qrUrl = res.url || ''; qrKey = res.qrcodeKey || ''; qrNote = '打开哔哩哔哩 App 扫一扫登录';
        renderDialog();
        pollTimer = setInterval(async () => {
          if (!d.live || !qrKey) return stopPoll();
          try {
            const p = await api.companionRequest('/bilibili/auth/qr/poll', { params: { key: qrKey } });
            if (!d.live) return;
            qrNote = p.message || qrNote;
            if (p.status === 'success') {
              stopPoll(); auth = { loggedIn: true, user: p.user || null };
              ctx.notify(`已登录 B 站：${auth.user?.name || ''}`); d.close(); favFolders = []; loadFeed({ reset: true });
            } else if (p.status === 'expired') { stopPoll(); renderDialog(); }
            else { const pEl = d.body.querySelector('[data-bili-qr-note]'); if (pEl) pEl.textContent = qrNote; }
          } catch { /* retry */ }
        }, 2000);
      } catch (err) { qrNote = err.message || '申请二维码失败'; renderDialog(); }
    }

    d.body.addEventListener('click', async e => {
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (act === 'bili-qr-refresh') startQr();
      else if (act === 'bili-qr-save' && qrUrl) {
        try {
          const { size, dark } = qrMatrix(qrUrl), scale = 10, full = (size + 8) * scale;
          const canvas = doc.createElement('canvas');
          canvas.width = canvas.height = full;
          const g = canvas.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, full, full);
          g.fillStyle = '#000';
          for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (dark[y][x]) g.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
          const blob = await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(Error('生成二维码图片失败')), 'image/png'));
          ctx.notify('存好了：' + await saveFile(doc, blob, 'B站登录二维码'));
        } catch (err) { ctx.notify(err.message || '保存图片失败', { error: true }); }
      }
      else if (act === 'bili-logout') {
        await api.companionRequest('/bilibili/auth/logout', { method: 'POST' });
        auth = { loggedIn: false, user: null }; favFolders = []; activeFolderId = '';
        d.close(); ctx.notify('已退出 B 站登录'); paint();
      } else if (act === 'bili-cookie-save') {
        const raw = d.body.querySelector('[data-field=bili-manual-cookie]')?.value.trim() || '';
        if (!raw) { ctx.notify('请先粘贴 Cookie', { error: true }); return; }
        try {
          const res = await api.companionRequest('/bilibili/auth/cookie', { method: 'POST', body: { cookie: raw } });
          if (res.loggedIn) { auth = { loggedIn: true, user: res.user || null }; ctx.notify(`已登录 B 站：${auth.user?.name || ''}`); d.close(); favFolders = []; loadFeed({ reset: true }); }
          else ctx.notify('Cookie 未通过 B 站校验，请确认包含有效的 SESSDATA', { error: true });
        } catch (err) { ctx.notify(err.message || '保存失败', { error: true }); }
      }
    });
    renderDialog();
    if (!auth.loggedIn) startQr();
  }

  function paintVideoSub() {
    const box = container.querySelector('[data-bili-phone-sub]');
    if (!box || !video) return;
    if (subTab === 'comments') {
      const c = comments;
      const listHtml = c.loading && !c.items.length
        ? '<p class="hint" style="padding:14px 4px">正在加载讨论区…</p>'
        : !c.items.length
          ? `<p class="hint" style="padding:14px 4px">${esc(c.error || '暂时没有评论')}</p>`
          : `<div class="bili-cmt-cards">${c.items.map((r, idx) => {
              const subs = r.subReplies || [];
              const totalSub = Number(r._subTotal || r.replyCount || subs.length);
              const canExpandSub = Boolean(r.rpid && (r._subHasMore || (!r._subPage && totalSub > subs.length)));
              const subBtnLabel = r._subLoading ? '正在加载回复…' : r._subPage ? `查看更多回复（已显示 ${subs.length}/${totalSub}）` : `展开全部 ${totalSub} 条回复`;
              return `<article class="bili-cmt-card">
                <div class="bili-cmt-head">
                  <strong>${esc(r.author)}</strong>
                  ${r.level ? `<span class="plate">Lv${r.level}</span>` : ''}
                  ${r.pinned ? '<span class="plate">置顶</span>' : ''}
                  <span class="bili-cmt-like">${formatPlayCount(r.likes)} 赞</span>
                </div>
                <p>${esc(r.content)}</p>
                ${(subs.length || canExpandSub) ? `<div class="bili-cmt-sub">${subs.map(sr => `<div><b>${esc(sr.author)}：</b>${esc(sr.content)}</div>`).join('')}${canExpandSub ? `<button type="button" class="bili-cmt-expand" data-bili="sub-replies" data-idx="${idx}"${r._subLoading ? ' disabled' : ''}>${esc(subBtnLabel)}</button>` : ''}</div>` : ''}
              </article>`;
            }).join('')}</div>`
            + (c.hasMore ? `<div style="margin-top:10px">${btn('bili-cmt-more', c.loading ? '加载中…' : '查看更多评论', 'secondary small', c.loading ? 'disabled' : '')}</div>` : '')
            + (c.guestLimited ? `<div class="bili-cmt-guest-bar"><span>B 站游客模式仅显示前 3 条评论，登录后可查看全部讨论与楼中楼</span>${btn('bili-login', '登录 B 站', 'primary small')}</div>` : '');
      box.innerHTML = `<div class="bili-cmt-bar">
        <span>${formatPlayCount(c.total)} 条讨论</span>
        <div class="bili-seg-mini">
          <button type="button" class="${c.sort === 'hot' ? 'is-on' : ''}" data-bili="cmt-sort" data-val="hot">热评</button>
          <button type="button" class="${c.sort === 'time' ? 'is-on' : ''}" data-bili="cmt-sort" data-val="time">最新</button>
        </div>
      </div>${listHtml}`;
      return;
    }

    if (subTab === 'related') {
      const qHtml = queue.length
        ? `<div class="bili-sec-head"><span>收藏夹连播 · ${esc(queueLabel || '队列')}</span><small>${queueIndex + 1} / ${queue.length}${queueHasMore ? '+' : ''}</small></div>
          <div class="bili-rel-list" style="margin-bottom:12px">${queue.map((q, qi) => `<button type="button" class="bili-rel-card${qi === queueIndex ? ' is-current' : ''}" data-bili="pick-queue" data-idx="${qi}">
            ${q.cover ? `<img src="${esc(imgSrc(q.cover))}" alt="" loading="lazy">` : ''}
            <div><strong>${qi === queueIndex ? '▶ ' : `${qi + 1}. `}${esc(q.title)}</strong><small>${esc(q.author || '')}${q.duration ? ` · ${formatDurationSec(q.duration)}` : ''}</small></div>
          </button>`).join('')}</div>`
        : '';
      const rel = video.related || [];
      const relHtml = rel.length
        ? `${queue.length ? '<div class="bili-sec-head"><span>相关推荐</span></div>' : ''}<div class="bili-rel-list">${rel.slice(0, 14).map((r, i) => `<button type="button" class="bili-rel-card" data-bili="pick-rel" data-idx="${i}">
            ${r.cover ? `<img src="${esc(imgSrc(r.cover))}" alt="" loading="lazy">` : ''}
            <div><strong>${esc(r.title)}</strong><small>${esc(r.author || '')} · ${formatPlayCount(r.views)} · ${formatDurationSec(r.duration)}</small></div>
          </button>`).join('')}</div>`
        : (queue.length ? '' : '<p class="hint" style="padding:14px 4px">暂无相关推荐</p>');
      box.innerHTML = qHtml + relHtml;
      return;
    }

    const pagesHtml = (video.pages || []).length > 1
      ? `<div class="bili-sec-head"><span>选集</span><small>共 ${video.pages.length} 集</small></div>
        <div class="bili-ep-rail">${video.pages.map((p, i) => `<button type="button" class="bili-ep-chip${i === pageIndex ? ' is-on' : ''}" data-bili="pick-page" data-idx="${i}"><b>P${p.page}</b><span>${esc(p.part)}</span></button>`).join('')}</div>`
      : '';
    box.innerHTML = `<div class="bili-editorial-card">
      <h2 class="bili-v-title">${esc(video.title || '')}</h2>
      <div class="bili-v-meta">
        <span class="plate">${esc(video.author || '哔哩哔哩')}</span>
        <span>${formatPlayCount(video.views)} 播放</span>
        ${video.likes ? `<span>${formatPlayCount(video.likes)} 赞</span>` : ''}
        ${video.danmaku ? `<span>${formatPlayCount(video.danmaku)} 弹幕</span>` : ''}
      </div>
      ${pagesHtml}
      ${video.desc ? `<p class="bili-v-desc">${esc(video.desc)}</p>` : ''}
    </div>`;
  }

  function paint() {
    if (disposed) return;
    const hostSnap = api.biliState?.();

    if (!health) {
      container.innerHTML = `<div class="bili-shell"><div class="bili-top">
        <button type="button" class="browser-icon" data-bili="exit" aria-label="返回浏览器">${icon('back')}</button>
        <strong class="bili-brand">放映室 · B 站</strong>
      </div><div class="browser-reader"><p class="hint">正在连接伴侣后端…</p></div></div>`;
      return;
    }

    if (!health.connected || !health.capabilities?.includes('bilibili')) {
      container.innerHTML = `<div class="bili-shell"><div class="bili-top">
        <button type="button" class="browser-icon" data-bili="exit" aria-label="返回浏览器">${icon('back')}</button>
        <strong class="bili-brand">放映室 · B 站</strong>
      </div>
      <div class="browser-reader">
        <div class="browser-empty-card">
          <p><strong>连接「ST-iPhonie 伴侣后端」后解锁完整放映室</strong></p>
          <p style="margin-top:6px">${esc(health.error || '支持 B 站登录、收藏夹、番剧与直播、纯音听、浮窗边看边 RP 与 7 平台音乐源。零 npm 依赖，一个文件夹即可安装。')}</p>
          <div class="browser-inline-actions">
            ${btn('bili-open-setup', icon('chain') + '查看安装与连接', 'primary small')}
            ${btn('bili-retry-health', icon('refresh') + '重新检测', 'secondary small')}
          </div>
        </div>
      </div></div>`;
      return;
    }

    if (viewMode === 'live' && liveRoom) {
      const cover = imgSrc(liveRoom.cover);
      const streamProxy = liveRoom.streamUrl
        ? `/api/plugins/st-iphonie-companion/bilibili/live/stream?url=${encodeURIComponent(liveRoom.streamUrl)}`
        : '';
      container.innerHTML = `<div class="bili-shell">
        <div class="bili-top">
          <button type="button" class="browser-icon" data-bili="back-feed" aria-label="返回">${icon('back')}</button>
          <span class="bili-top-title">直播 · ${esc(liveRoom.title || '')}</span>
          <button type="button" class="browser-icon" data-bili="exit" aria-label="关闭">${icon('close')}</button>
        </div>
        <div class="bili-scroll" style="padding:10px 12px 24px">
          <div class="bili-cinema-frame">
            ${streamProxy
              ? `<video class="bili-video-el" controls playsinline webkit-playsinline autoplay${cover ? ` poster="${esc(cover)}"` : ''} src="${esc(streamProxy)}"></video>`
              : `<div style="display:grid;place-items:center;height:100%;color:#ddd;font-size:13px;padding:12px;text-align:center">正在拉取直播流…（非 Safari 浏览器若不支持 HLS，可点下方外部打开）</div>`}
          </div>
          <div class="bili-editorial-card" style="margin-top:10px">
            <h2 class="bili-v-title">${esc(liveRoom.title || '')}</h2>
            <div class="bili-v-meta">
              <span class="plate">LIVE</span>
              <span>主播：${esc(liveRoom.author || '')}</span>
              ${liveRoom.online ? `<span>${formatPlayCount(liveRoom.online)} 人气</span>` : ''}
            </div>
            <div class="browser-inline-actions">
              <a class="secondary small" href="https://live.bilibili.com/${esc(String(liveRoom.roomId || ''))}" target="_blank" rel="noopener noreferrer">${icon('share')}外部浏览器打开</a>
            </div>
          </div>
        </div>
      </div>`;
      return;
    }

    if (viewMode === 'video' && video) {
      container.innerHTML = `<div class="bili-shell">
        <div class="bili-top">
          <button type="button" class="browser-icon" data-bili="back-feed" aria-label="返回放映室">${icon('back')}</button>
          <span class="bili-top-title">${esc(video.title || '正在载入…')}</span>
          <button type="button" class="browser-icon" data-bili="more-player" aria-label="放映选项">${icon('more')}</button>
        </div>
        <div class="bili-scroll">
          <div class="bili-theater-wrap" data-bili-phone-stage>
            <p class="hint" style="padding:24px 12px;text-align:center">正在载入画面…</p>
          </div>
          <div class="bili-control-deck">
            <div class="bili-mode-seg" role="group" aria-label="播放模式">
              <button type="button" class="${!audioOnly ? 'is-on' : ''}" data-bili="mode-video">${icon('play')}<span>画面</span></button>
              <button type="button" class="${audioOnly ? 'is-on' : ''}" data-bili="mode-audio">${icon('music')}<span>纯音听</span></button>
            </div>
            <div class="bili-deck-tools">
              <button type="button" class="bili-tool-btn is-primary" data-bili="dock-rp" title="弹出浮窗边看边RP">${icon('expand')}<span>浮窗陪看</span></button>
              <button type="button" class="bili-tool-btn" data-bili="toggle-fs" title="全屏（手机端自动横屏）"${audioOnly ? ' hidden' : ''}><span>全屏</span></button>
              <button type="button" class="bili-tool-btn${chatTogether ? ' is-on' : ''}" data-bili="toggle-chat" title="让角色知道你在看什么">${icon('chat')}<span>陪聊${chatTogether ? '·开' : ''}</span></button>
              <button type="button" class="bili-tool-btn${danmakuOn ? ' is-on' : ''}" data-bili="toggle-dm" aria-label="弹幕开关">${icon('bubble')}<span>弹幕</span></button>
              <button type="button" class="bili-tool-btn" data-bili="next-video" aria-label="下一条">${icon('skip')}</button>
            </div>
          </div>
          <div class="bili-seg-tabs" role="tablist">
            <button type="button" class="bili-seg-tab${subTab === 'info' ? ' is-on' : ''}" data-bili="sub-info">详情与选集</button>
            <button type="button" class="bili-seg-tab${subTab === 'comments' ? ' is-on' : ''}" data-bili="sub-comments">讨论区${comments.total ? ` ${formatPlayCount(comments.total)}` : ''}</button>
            <button type="button" class="bili-seg-tab${subTab === 'related' ? ' is-on' : ''}" data-bili="sub-related">${queue.length ? `连播 ${queueIndex + 1}/${queue.length}` : '接下来看'}</button>
          </div>
          <div class="bili-phone-sub" data-bili-phone-sub></div>
        </div>
      </div>`;
      paintVideoSub();
      return;
    }

    const avatarHtml = auth.loggedIn && auth.user?.face
      ? `<img class="bili-avatar" src="${esc(imgSrc(auth.user.face))}" alt="${esc(auth.user.name || '已登录')}">`
      : `<span class="bili-login-chip">${icon('person')}</span>`;

    const folderBar = activeTab === 'favorites' && !searchQuery.trim() && auth.loggedIn && favFolders.length
      ? `<div class="bili-folder-bar">${favFolders.map(f => `<button type="button" class="bili-folder-pill${f.id === activeFolderId ? ' is-on' : ''}" data-bili="pick-folder" data-id="${esc(f.id)}">${esc(f.title)} · ${f.count}</button>`).join('')}</div>`
        + (feedItems.length ? `<div class="bili-fav-actions">
            <button type="button" class="bili-fav-play is-primary" data-bili="fav-play-all">${icon('play')}<span>顺序连看（${feedItems.length}${feedHasMore ? '+' : ''}）</span></button>
            <button type="button" class="bili-fav-play" data-bili="fav-audio-all">${icon('music')}<span>纯音连听</span></button>
            <button type="button" class="bili-fav-play" data-bili="fav-shuffle-all">${icon('shuffle')}<span>随机</span></button>
          </div>` : '')
      : '';

    let listHtml = '';
    if (activeTab === 'favorites' && !searchQuery.trim() && !auth.loggedIn) {
      listHtml = `<div class="browser-empty-card" style="margin:12px">
        <p><strong>登录 B 站账号即可同步你的收藏夹</strong></p>
        <p style="margin-top:6px">登录凭证仅保存在本机伴侣后端，不上传任何外部服务。</p>
        <div class="browser-inline-actions">${btn('bili-login', icon('person') + '扫码 / Cookie 登录', 'primary small')}</div>
      </div>`;
    } else if (feedLoading && !feedItems.length) {
      listHtml = '<p class="hint" style="padding:24px;text-align:center">正在载入片单…</p>';
    } else if (feedError && !feedItems.length) {
      listHtml = `<div class="browser-empty-card" style="margin:12px">
        <p>${esc(feedError)}</p>
        <div class="browser-inline-actions">${btn('bili-refresh', icon('refresh') + '重试', 'primary small')}</div>
      </div>`;
    } else if (!feedItems.length) {
      listHtml = '<p class="hint" style="padding:24px;text-align:center">暂时没有内容</p>';
    } else {
      const [hero, ...rest] = feedItems;
      const showHero = !searchQuery.trim() && activeTab !== 'live' && hero;
      const heroHtml = showHero ? `<article class="bili-hero-card" data-bili="open-video" data-idx="0">
        <div class="bili-hero-cover">
          ${hero.cover ? `<img src="${esc(imgSrc(hero.cover))}" alt="">` : ''}
          <span class="bili-badge-tl">${hero.kind === 'bangumi' ? esc(hero.badge || '番剧') : '精选'}</span>
          <span class="bili-badge-br">${hero.duration ? formatDurationSec(hero.duration) : (hero.indexShow ? esc(hero.indexShow) : '')}</span>
        </div>
        <div class="bili-hero-body">
          <strong>${esc(hero.title)}</strong>
          <small>${esc(hero.author || hero.indexShow || '')}${hero.views ? ` · ${formatPlayCount(hero.views)} 播放` : ''}</small>
        </div>
      </article>` : '';

      const gridItems = showHero ? rest.map((it, idx) => [it, idx + 1]) : feedItems.map((it, idx) => [it, idx]);
      const gridHtml = gridItems.length ? `<div class="bili-poster-grid">${gridItems.map(([it, idx]) => `<article class="bili-card" data-bili="open-video" data-idx="${idx}">
        <div class="bili-card-cover">
          ${it.cover ? `<img src="${esc(imgSrc(it.cover))}" alt="" loading="lazy">` : ''}
          ${it.kind === 'live' ? '<span class="bili-live-dot">LIVE</span>' : ''}
          <span class="bili-card-stat">${it.kind === 'live' ? formatPlayCount(it.online || 0) : formatPlayCount(it.views || 0)}</span>
          ${it.duration ? `<span class="bili-card-dur">${formatDurationSec(it.duration)}</span>` : (it.indexShow ? `<span class="bili-card-dur">${esc(it.indexShow.slice(0, 10))}</span>` : '')}
        </div>
        <div class="bili-card-body">
          <strong>${esc(it.title)}</strong>
          <small>${esc(it.author || it.badge || '哔哩哔哩')}</small>
        </div>
      </article>`).join('')}</div>` : '';

      listHtml = `<div class="bili-feed-wrap">${heroHtml}${gridHtml}</div>`
        + (feedHasMore ? `<div style="padding:8px 12px 22px;text-align:center">${btn('bili-more', feedLoading ? '加载中…' : '加载更多', 'secondary small', feedLoading ? 'disabled' : '')}</div>` : '');
    }

    container.innerHTML = `<div class="bili-shell">
      <div class="bili-top">
        <button type="button" class="browser-icon" data-bili="exit" aria-label="返回浏览器">${icon('back')}</button>
        <form class="bili-search-form" data-bili-search>
          <input type="search" value="${esc(searchQuery)}" placeholder="搜视频、番剧或贴 BV 号" aria-label="搜索 B 站视频或 BV 号">
          <button type="submit" class="browser-icon" aria-label="搜索">${icon('search')}</button>
        </form>
        <button type="button" class="browser-icon bili-avatar-btn" data-bili="login" aria-label="${auth.loggedIn ? 'B站账号' : '登录B站'}" title="${auth.loggedIn ? esc(auth.user?.name || '已登录') : '登录 B 站'}">${avatarHtml}</button>
        <button type="button" class="browser-icon" data-bili="refresh" aria-label="刷新">${icon('refresh')}</button>
      </div>
      ${hostSnap?.open && hostSnap.video ? `<div class="bili-now-capsule">
        <span class="bili-now-dot" aria-hidden="true"></span>
        <span>正在浮窗${hostSnap.audioOnly ? '听' : '播'} · ${esc(hostSnap.video.title || '')}</span>
        <button type="button" class="browser-mini-link" data-bili="expand-host">切出</button>
      </div>` : ''}
      <nav class="bili-channel-rail" aria-label="频道">
        ${CHANNELS.map(([k, label]) => `<button type="button" class="bili-ch-btn${!searchQuery.trim() && activeTab === k ? ' is-on' : ''}" data-bili="tab" data-tab="${k}">${label}</button>`).join('')}
        ${searchQuery.trim() ? `<button type="button" class="bili-ch-btn is-on" data-bili="clear-search">「${esc(searchQuery.slice(0, 7))}」✕</button>` : ''}
      </nav>
      ${folderBar}
      <div class="bili-scroll">${listHtml}</div>
    </div>`;
  }

  function onClick(e) {
    const act = e.target.closest('[data-bili]')?.dataset.bili || e.target.closest('[data-action]')?.dataset.action;
    if (!act) return;
    const target = e.target.closest('[data-bili], [data-action]');
    if (act === 'exit') { stopMedia(); onExit?.(); }
    else if (act === 'bili-open-setup') {
      openCompanionSheet(ctx, { over: true, onChanged: h => { health = h; if (h?.connected) ensureHealth(true).then(() => loadFeed({ reset: true })); else paint(); } });
    } else if (act === 'bili-retry-health') { ensureHealth(true).then(() => loadFeed({ reset: true })); }
    else if (act === 'login' || act === 'bili-login') openLoginDialog();
    else if (act === 'refresh' || act === 'bili-refresh') loadFeed({ reset: true });
    else if (act === 'tab') { searchQuery = ''; activeTab = target.dataset.tab || 'recommend'; loadFeed({ reset: true }); }
    else if (act === 'clear-search') { searchQuery = ''; loadFeed({ reset: true }); }
    else if (act === 'pick-folder') { activeFolderId = target.dataset.id || ''; loadFeed({ reset: true }); }
    else if (act === 'bili-more') { feedPage += 1; loadFeed({ reset: false }); }
    else if (act === 'open-video') {
      const idx = Number(target.dataset.idx);
      const item = feedItems[idx];
      if (!item) return;
      if (activeTab === 'favorites' && !searchQuery.trim() && auth.loggedIn && feedItems.length > 1) {
        startFavoriteQueue({ audio: audioOnly, shuffle: false, startIndex: idx });
      } else {
        openVideo(item);
      }
    }
    else if (act === 'fav-play-all') startFavoriteQueue({ audio: false, shuffle: false, startIndex: 0 });
    else if (act === 'fav-audio-all') startFavoriteQueue({ audio: true, shuffle: false, startIndex: 0 });
    else if (act === 'fav-shuffle-all') startFavoriteQueue({ audio: audioOnly, shuffle: true, startIndex: 0 });
    else if (act === 'toggle-fs') togglePhoneFullscreen();
    else if (act === 'exit-fs') exitPhoneFullscreen();
    else if (act === 'back-feed') { stopMedia(); liveRoom = null; viewMode = 'feed'; paint(); }
    else if (act === 'expand-host') api.biliControl?.('expand');
    else if (act === 'more-player') openMorePlayerMenu();
    else if (act === 'mode-video' || act === 'mode-audio') {
      const nextAudio = act === 'mode-audio';
      if (nextAudio === audioOnly) return;
      const cur = Number(mediaEl?.currentTime) || 0;
      const wasPlaying = mediaEl ? !mediaEl.paused : true;
      audioOnly = nextAudio;
      api.saveCompanion({ biliAudioOnly: audioOnly });
      container.querySelector('[data-bili="mode-video"]')?.classList.toggle('is-on', !audioOnly);
      container.querySelector('[data-bili="mode-audio"]')?.classList.toggle('is-on', audioOnly);
      container.querySelector('[data-bili="toggle-fs"]')?.toggleAttribute('hidden', audioOnly);
      mountInPhoneMedia(cur, wasPlaying);
    } else if (act === 'toggle-dm') {
      danmakuOn = !danmakuOn;
      api.saveCompanion({ biliDanmaku: danmakuOn });
      if (dmLayer) { dmLayer.hidden = !danmakuOn; if (!danmakuOn) dmLayer.innerHTML = ''; }
      target.classList.toggle('is-on', danmakuOn);
    } else if (act === 'toggle-chat') {
      chatTogether = !chatTogether;
      api.saveCompanion({ biliChatTogether: chatTogether });
      target.classList.toggle('is-on', chatTogether);
      const sp = target.querySelector('span');
      if (sp) sp.textContent = chatTogether ? '陪聊·开' : '陪聊';
      api.biliControl?.('chatTogether', chatTogether);
      ctx.notify(chatTogether ? '已开启陪聊感知：弹出浮窗后角色将知道你在看/听什么' : '已关闭陪聊感知');
    } else if (act === 'next-video') playNextInPhone(true);
    else if (act === 'dock-rp') popOutToHost({ minimized: false });
    else if (act === 'sub-info' || act === 'sub-comments' || act === 'sub-related') {
      subTab = act.slice(4);
      for (const k of ['info', 'comments', 'related']) {
        container.querySelector(`[data-bili="sub-${k}"]`)?.classList.toggle('is-on', subTab === k);
      }
      paintVideoSub();
      if (subTab === 'comments' && !comments.items.length) loadComments({ page: 1 });
    } else if (act === 'cmt-sort') {
      loadComments({ sort: target.dataset.val === 'time' ? 'time' : 'hot', page: 1 });
    } else if (act === 'bili-cmt-more') {
      loadComments({ sort: comments.sort, page: comments.page + 1 });
    } else if (act === 'sub-replies') {
      loadSubReplies(Number(target.dataset.idx));
    } else if (act === 'pick-page') {
      pageIndex = Number(target.dataset.idx) || 0;
      paintVideoSub();
      mountInPhoneMedia(0, true);
    } else if (act === 'pick-queue') {
      const qi = Number(target.dataset.idx);
      if (Number.isInteger(qi) && queue[qi]) { queueIndex = qi; openVideo(queue[qi], { keepQueue: true }); }
    } else if (act === 'pick-rel') {
      const item = video?.related?.[Number(target.dataset.idx)];
      if (item) openVideo(item);
    }
  }

  function onSubmit(e) {
    const form = e.target.closest('[data-bili-search]');
    if (!form) return;
    e.preventDefault();
    searchQuery = form.querySelector('input')?.value.trim() || '';
    loadFeed({ reset: true });
  }

  container.addEventListener('click', onClick);
  container.addEventListener('submit', onSubmit);

  return {
    async start(initialTarget = null) {
      paint();
      await ensureHealth(false);
      if (disposed) return;
      if (health?.connected && health.capabilities?.includes('bilibili')) {
        if (initialTarget?.bvid || initialTarget?.aid) await openVideo(initialTarget);
        else if (initialTarget?.query) { searchQuery = initialTarget.query; await loadFeed({ reset: true }); }
        else await loadFeed({ reset: true });
      } else {
        paint();
      }
    },
    back() {
      if (viewMode === 'video' || viewMode === 'live') {
        stopMedia(); liveRoom = null; viewMode = 'feed'; paint(); return true;
      }
      stopMedia(); onExit?.(); return true;
    },
    dispose() {
      disposed = true;
      doc.removeEventListener?.('visibilitychange', onVisibilityChange);
      doc.removeEventListener?.('fullscreenchange', onFullscreenChange);
      stopMedia();
      container.removeEventListener('click', onClick);
      container.removeEventListener('submit', onSubmit);
    },
  };
}

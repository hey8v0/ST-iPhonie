// ST-iPhonie Original Floating PiP Card & Dynamic Audio Capsule on outer SillyTavern page.
// Draggable anywhere on screen, inherits ST-iPhonie's own theme palette (no third-party pink clone look),
// collapses to compact PiP or Dynamic Capsule so SillyTavern RP stays completely unobstructed.
import { companionBiliImage, companionBiliStream, biliWatchingPrompt, formatDurationSec, formatPlayCount } from './core/companion.js';

const PROMPT_KEY = 'stTtsBiliWatch';
const DANMAKU_LANES = 5;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function createHostBiliPlayer({ context, settings, backend, notice = () => {}, openPhone = () => {}, doc = globalThis.document, win = globalThis.window }) {
  let root = null;
  let mediaEl = null;
  let danmakuLayer = null;
  let danmakuList = [];
  let danmakuCursor = 0;
  let danmakuLastSec = -1;
  let laneBusyUntil = new Array(DANMAKU_LANES).fill(0);
  let duckTimer = null;
  let stallTimer = null;
  let disposed = false;
  let commentsState = { items: [], total: 0, page: 1, nextCursor: '', guestLimited: false, sort: 'hot', loading: false, hasMore: false, loadedKey: '' };

  const state = {
    open: false,
    docked: true,
    minimized: false,
    drawerOpen: false, // compact floating PiP by default; user taps "详情/讨论" to expand drawer!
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
  };

  const cfg = () => settings()?.companion || {};
  const isDark = () => {
    const t = settings()?.theme || 'system';
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return Boolean(win?.matchMedia?.('(prefers-color-scheme: dark)').matches);
  };

  const isJsdom = () => /jsdom/i.test(String(win?.navigator?.userAgent || ''));
  const safePlay = el => { try { Promise.resolve(el?.play?.()).catch(() => {}); } catch {} };
  const safeStop = el => {
    clearTimeout(stallTimer); stallTimer = null;
    try {
      if (el && !el.paused) el.pause?.();
      el?.removeAttribute?.('src');
      if (el && !isJsdom() && typeof el.load === 'function') el.load();
    } catch {}
  };

  function syncPrompt() {
    const text = biliWatchingPrompt(state);
    backend.biliWatching = state.open && state.chatTogether && state.video ? {
      title: state.video.title,
      author: state.video.author,
      bvid: state.video.bvid,
      audioOnly: state.audioOnly,
      prompt: text,
    } : null;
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
      audioOnly: state.audioOnly,
      danmaku: state.danmaku,
      autoNext: state.autoNext,
      chatTogether: state.chatTogether,
      playing: state.playing,
      currentTime: Math.floor(state.currentTime || 0),
      duration: Math.floor(state.duration || 0),
      pageIndex: state.pageIndex,
      video: state.video ? structuredClone(state.video) : null,
    };
  }

  function emitState() {
    syncPrompt();
    backend.emit?.('bili', { player: snapshot() });
  }

  function updateMediaSession() {
    const ms = win?.navigator?.mediaSession;
    if (!ms || !state.video) return;
    try {
      const cover = state.video.cover ? companionBiliImage(cfg(), state.video.cover) : '';
      if (typeof win.MediaMetadata === 'function') {
        ms.metadata = new win.MediaMetadata({
          title: state.video.title || '放映室',
          artist: state.video.author || '哔哩哔哩',
          album: state.audioOnly ? 'ST-iPhonie 纯音听' : 'ST-iPhonie 放映室',
          ...(cover ? { artwork: [{ src: cover }] } : {}),
        });
      }
      ms.setActionHandler('play', () => safePlay(mediaEl));
      ms.setActionHandler('pause', () => { try { if (mediaEl && !mediaEl.paused) mediaEl.pause(); } catch {} });
      ms.setActionHandler('nexttrack', () => playNext());
    } catch { /* unsupported */ }
  }

  const onSound = () => {
    if (!mediaEl || !state.open || !state.playing) return;
    mediaEl.volume = 0.25;
    clearTimeout(duckTimer);
    duckTimer = setTimeout(() => { if (mediaEl) mediaEl.volume = 1; }, 3200);
  };
  doc?.addEventListener?.('sttts-sound', onSound);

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
    const stage = root.querySelector('[data-bili-stage]');
    if (!stage) return;
    const page = currentPage();
    const streamMode = state.audioOnly ? (audioFallback ? 'audio_mp4' : 'audio') : 'video';
    const src = companionBiliStream(cfg(), {
      bvid: state.video.bvid, aid: state.video.aid, cid: page.cid || state.video.cid,
      mode: streamMode,
    });

    if (mediaEl) { const prev = mediaEl; mediaEl = null; safeStop(prev); }
    const cover = state.video.cover ? companionBiliImage(cfg(), state.video.cover) : '';
    if (state.audioOnly) {
      stage.innerHTML = `<div class="st-bili-audio-box">
        ${cover ? `<img class="st-bili-audio-cover" src="${esc(cover)}" alt="">` : ''}
        <div class="st-bili-audio-meta">
          <span class="st-bili-chip">${audioFallback ? '纯音听 · 兼容流' : '纯音听'}</span>
          <strong>${esc(state.video.title || '')}</strong>
          <small>${esc(state.video.author || '')}${state.video.pages?.length > 1 ? ` · P${page.page} ${esc(page.part)}` : ''}</small>
        </div>
      </div>
      <audio class="st-bili-audio-el" controls preload="metadata" src="${esc(src)}"></audio>`;
      mediaEl = stage.querySelector('audio');
      danmakuLayer = null;
    } else {
      stage.innerHTML = `<div class="st-bili-video-wrap">
        <video class="st-bili-video-el" controls playsinline webkit-playsinline preload="metadata"${cover ? ` poster="${esc(cover)}"` : ''} src="${esc(src)}"></video>
        <div class="st-bili-dm-layer" data-bili-dm${state.danmaku ? '' : ' hidden'}></div>
      </div>`;
      mediaEl = stage.querySelector('video');
      danmakuLayer = stage.querySelector('[data-bili-dm]');
    }

    const activeEl = mediaEl;
    if (!activeEl) return;
    const clearStall = () => { clearTimeout(stallTimer); stallTimer = null; };
    const tryAudioFallback = () => {
      if (disposed || activeEl !== mediaEl || !state.audioOnly || audioFallback) return false;
      clearStall();
      mountMedia(seekSec, autoPlay, { audioFallback: true });
      return true;
    };
    if (state.audioOnly && !audioFallback && !isJsdom()) {
      stallTimer = setTimeout(() => {
        if (!disposed && activeEl === mediaEl && Number(activeEl.readyState) === 0) tryAudioFallback();
      }, 6500);
    }

    activeEl.addEventListener('loadedmetadata', () => {
      clearStall();
      if (activeEl !== mediaEl) return;
      state.duration = Number(activeEl.duration) || state.video?.duration || 0;
      if (seekSec > 1 && (!state.duration || seekSec < state.duration - 1)) {
        try { activeEl.currentTime = seekSec; } catch {}
      }
      if (autoPlay) safePlay(activeEl);
      updateMediaSession();
      emitState();
    }, { once: true });
    activeEl.addEventListener('canplay', clearStall, { once: true });

    activeEl.addEventListener('play', () => { if (activeEl === mediaEl) { state.playing = true; updateMiniBar(); emitState(); } });
    activeEl.addEventListener('pause', () => { if (activeEl === mediaEl) { state.playing = false; updateMiniBar(); emitState(); } });
    activeEl.addEventListener('timeupdate', () => {
      if (activeEl !== mediaEl) return;
      state.currentTime = Number(activeEl.currentTime) || 0;
      state.duration = Number(activeEl.duration) || state.duration;
      tickDanmaku(state.currentTime);
    });
    activeEl.addEventListener('ended', () => {
      if (activeEl !== mediaEl) return;
      state.playing = false;
      if (state.autoNext) playNext();
      else emitState();
    });
    activeEl.addEventListener('error', () => {
      clearStall();
      if (disposed || activeEl !== mediaEl || !activeEl.getAttribute('src')) return;
      if (tryAudioFallback()) return;
      notice(state.audioOnly ? '音频流加载失败，可稍后重试或切回画面' : '媒体流加载失败，可切到「纯音听」重试');
    });
    if (autoPlay) safePlay(activeEl);
    loadDanmaku(page.cid || state.video.cid);
    updateMediaSession();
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

  function playNext() {
    if (!state.video) return;
    const pages = state.video.pages || [];
    if (state.pageIndex + 1 < pages.length) {
      state.pageIndex += 1;
      paintShell();
      mountMedia(0, true);
      emitState();
      return;
    }
    const nextRel = (state.video.related || []).find(r => r.bvid && r.bvid !== state.video.bvid);
    if (nextRel) playVideo(nextRel, { pageIndex: 0, seekSec: 0, autoPlay: true });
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
      const rel = v.related || [];
      panel.innerHTML = rel.length
        ? `<div class="st-bili-rel-list">${rel.slice(0, 10).map((r, i) => `<button type="button" class="st-bili-rel-row" data-bili-act="pick-rel" data-idx="${i}">
            <strong>${esc(r.title)}</strong>
            <small>${esc(r.author || '')} · ${formatPlayCount(r.views)} · ${formatDurationSec(r.duration)}</small>
          </button>`).join('')}</div>`
        : '<p class="st-bili-hint">暂无相关推荐</p>';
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

  function clampPosition() {
    if (!root || state.pos.x === null || state.pos.y === null) return;
    const vw = win?.innerWidth || 400;
    const vh = win?.innerHeight || 700;
    const rect = root.getBoundingClientRect();
    const w = rect.width || (state.minimized ? 340 : 360);
    const left = Math.max(6, Math.min(Math.max(6, vw - w - 6), state.pos.x));
    const top = Math.max(6, Math.min(Math.max(6, vh - 68), state.pos.y));
    state.pos = { x: Math.round(left), y: Math.round(top) };
    root.style.left = `${state.pos.x}px`;
    root.style.top = `${state.pos.y}px`;
    root.style.transform = 'none';
  }

  function paintShell() {
    if (!root) return;
    root.dataset.theme = isDark() ? 'dark' : 'light';
    root.hidden = !state.open;
    root.classList.toggle('is-mini', state.minimized);
    root.classList.toggle('has-drawer', state.drawerOpen && !state.minimized);
    clampPosition();

    const v = state.video || {};
    const titleEl = root.querySelector('[data-bili-title]');
    if (titleEl) titleEl.textContent = v.title || '放映室';
    const miniTitle = root.querySelector('[data-bili-mini-title]');
    if (miniTitle) miniTitle.textContent = v.title || '放映室';
    const miniSub = root.querySelector('[data-bili-mini-sub]');
    if (miniSub) miniSub.textContent = `${state.audioOnly ? '纯音听' : '浮窗中'}${state.chatTogether ? ' · 陪聊感知' : ''}`;
    const miniCover = root.querySelector('[data-bili-mini-cover]');
    if (miniCover) {
      const src = v.cover ? companionBiliImage(cfg(), v.cover) : '';
      miniCover.hidden = !src;
      if (src) miniCover.src = src;
    }

    const setOn = (act, on) => root.querySelector(`[data-bili-act="${act}"]`)?.classList.toggle('is-on', Boolean(on));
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
        <div class="st-bili-deck">
          <button type="button" class="st-bili-pill" data-bili-act="toggle-audio">纯音听</button>
          <button type="button" class="st-bili-pill" data-bili-act="toggle-chat">陪聊感知</button>
          <button type="button" class="st-bili-pill" data-bili-act="toggle-dm">弹幕</button>
          <button type="button" class="st-bili-pill" data-bili-act="next">下一条</button>
          <button type="button" class="st-bili-pill" data-bili-act="toggle-drawer">选集与讨论</button>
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

    root.addEventListener('click', e => {
      const btn = e.target.closest('[data-bili-act]');
      if (!btn) return;
      const act = btn.dataset.biliAct;
      if (act === 'close') close();
      else if (act === 'minimize') { state.minimized = true; paintShell(); emitState(); }
      else if (act === 'expand') { state.minimized = false; paintShell(); emitState(); }
      else if (act === 'to-phone') { state.minimized = true; paintShell(); openPhone('browser'); emitState(); }
      else if (act === 'mini-toggle') {
        if (!mediaEl) return;
        if (mediaEl.paused) safePlay(mediaEl);
        else try { mediaEl.pause(); } catch {}
      } else if (act === 'toggle-dm') {
        state.danmaku = !state.danmaku;
        backend.saveCompanion?.({ biliDanmaku: state.danmaku });
        if (danmakuLayer) danmakuLayer.hidden = !state.danmaku;
        if (!state.danmaku) clearDanmakuDom();
        paintShell(); emitState();
      } else if (act === 'toggle-audio') {
        const cur = Number(mediaEl?.currentTime) || state.currentTime || 0;
        const wasPlaying = !mediaEl?.paused;
        state.audioOnly = !state.audioOnly;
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
      } else if (act === 'next') playNext();
      else if (act === 'tab-info' || act === 'tab-comments' || act === 'tab-related') {
        state.subTab = act.slice(4);
        paintShell();
        if (state.subTab === 'comments') loadComments({ page: 1 });
      } else if (act === 'cmt-sort') loadComments({ sort: btn.dataset.val === 'time' ? 'time' : 'hot', page: 1 });
      else if (act === 'cmt-more') loadComments({ sort: commentsState.sort, page: commentsState.page + 1 });
      else if (act === 'cmt-sub') loadSubReplies(Number(btn.dataset.idx));
      else if (act === 'pick-page') { state.pageIndex = Number(btn.dataset.idx) || 0; paintShell(); mountMedia(0, true); emitState(); }
      else if (act === 'pick-rel') { const item = state.video?.related?.[Number(btn.dataset.idx)]; if (item) playVideo(item, { pageIndex: 0, seekSec: 0, autoPlay: true }); }
    });

    // Free-drag positioning for both PiP Card header and Dynamic Capsule
    root.addEventListener('pointerdown', e => {
      const handle = e.target.closest('[data-bili-drag]');
      if (!handle || e.target.closest('button')) return;
      const rect = root.getBoundingClientRect();
      const ox = e.clientX - rect.left;
      const oy = e.clientY - rect.top;
      let moved = false;
      const onMove = ev => {
        moved = true;
        const vw = win?.innerWidth || 400;
        const vh = win?.innerHeight || 700;
        const left = Math.max(6, Math.min(vw - rect.width - 6, ev.clientX - ox));
        const top = Math.max(6, Math.min(vh - Math.min(rect.height, 80) - 6, ev.clientY - oy));
        state.pos = { x: Math.round(left), y: Math.round(top) };
        root.style.left = `${state.pos.x}px`;
        root.style.top = `${state.pos.y}px`;
        root.style.transform = 'none';
      };
      const onUp = () => {
        win.removeEventListener('pointermove', onMove);
        win.removeEventListener('pointerup', onUp);
        win.removeEventListener('pointercancel', onUp);
        if (moved) root.dataset.dragged = '1';
      };
      win.addEventListener('pointermove', onMove);
      win.addEventListener('pointerup', onUp);
      win.addEventListener('pointercancel', onUp);
    });

    doc.body.appendChild(root);
  }

  function open(payload = {}) {
    if (disposed) return null;
    const saved = cfg();
    state.open = true;
    state.docked = true;
    state.minimized = payload.minimized === true;
    state.audioOnly = typeof payload.audioOnly === 'boolean' ? payload.audioOnly : Boolean(saved.biliAudioOnly);
    state.danmaku = typeof payload.danmaku === 'boolean' ? payload.danmaku : saved.biliDanmaku !== false;
    state.autoNext = typeof payload.autoNext === 'boolean' ? payload.autoNext : saved.biliAutoNext !== false;
    state.chatTogether = typeof payload.chatTogether === 'boolean' ? payload.chatTogether : Boolean(saved.biliChatTogether);
    if (payload.video) {
      playVideo(payload.video, {
        pageIndex: Number(payload.pageIndex) || 0,
        seekSec: Number(payload.currentTime) || 0,
        autoPlay: payload.autoPlay !== false,
      });
    } else if (state.video) {
      ensureDom(); paintShell(); emitState();
    }
    if (state.minimized) notice('已缩为灵动纯音胶囊，可拖动到屏幕边角继续听');
    return snapshot();
  }

  function close() {
    state.open = false;
    state.playing = false;
    if (mediaEl) { const prev = mediaEl; mediaEl = null; safeStop(prev); }
    clearDanmakuDom();
    if (root) root.hidden = true;
    emitState();
    return snapshot();
  }

  function control(action, value) {
    if (action === 'close') return close();
    if (action === 'mini') { state.minimized = true; paintShell(); emitState(); return snapshot(); }
    if (action === 'expand' || action === 'dock') { state.minimized = false; state.open = Boolean(state.video); paintShell(); emitState(); return snapshot(); }
    if (action === 'play') { safePlay(mediaEl); return snapshot(); }
    if (action === 'pause') { try { if (mediaEl && !mediaEl.paused) mediaEl.pause(); } catch {} return snapshot(); }
    if (action === 'toggle') { if (mediaEl) { if (mediaEl.paused) safePlay(mediaEl); else try { mediaEl.pause(); } catch {} } return snapshot(); }
    if (action === 'next') { playNext(); return snapshot(); }
    if (action === 'chatTogether') { state.chatTogether = Boolean(value); paintShell(); emitState(); return snapshot(); }
    return snapshot();
  }

  function dispose() {
    disposed = true;
    clearTimeout(duckTimer);
    doc?.removeEventListener?.('sttts-sound', onSound);
    close();
    root?.remove();
    root = null;
  }

  return { open, close, control, state: snapshot, dispose };
}

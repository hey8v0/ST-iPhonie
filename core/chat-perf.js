// Long-chat (1,000–3,000 floors) & heavy-beautification performance helpers:
// 1. Viewport lazy decoration via IntersectionObserver so full-chat redraws only touch visible floors + buffer.
// 2. Noise-filtered MutationObserver target extraction so beautification overlays never trigger full-chat redraws.
// 3. Passive Long-Task monitoring + on-demand DOM/beautification lag checkup for 设置 → 自检.

export const DEFAULT_VIEWPORT_BUFFER_SCREENS = 1.5;
export const DEFAULT_IMMEDIATE_FLOOR_CAP = 18;
export const DEFAULT_TAIL_FLOOR_KEEP = 4;

/**
 * Classifies #chat MutationObserver records into:
 * - { mode: 'none', ids: null } — pure beautification/animation/unowned churn (including fake .mes without mesid); skip work.
 * - { mode: 'ids', ids: Set<number> } — scoped in-floor updates (streaming chunks, edits, single-floor beautification); redraw only those floor IDs.
 * - { mode: 'full', ids: null } — chat-level .mes[mesid] structural change (new/deleted/loaded messages); delegate to viewport lazy decorator so short chats refresh all floors and long chats only touch visible + buffer + tail.
 */
export function collectChangedFloorIds(records, {
  drawnIn,
  ours,
  legacy = false,
  redrawn = () => false,
  picMesRedrawn = () => false,
} = {}) {
  const list = Array.isArray(records) ? records : [];
  if (!list.length) return { mode: 'none', ids: null };

  const ids = new Set();
  let sawRelevant = false;

  const hasRealMesNode = node => {
    if (!node || node.nodeType !== 1) return false;
    if (node.matches?.('.mes[mesid]')) {
      const id = Number(node.getAttribute('mesid'));
      return Number.isInteger(id);
    }
    const nested = node.querySelectorAll?.('.mes[mesid]');
    return Boolean(nested?.length);
  };

  for (const r of list) {
    const added = [...(r.addedNodes || [])];
    const removed = [...(r.removedNodes || [])];
    const touched = added.length || removed.length;
    const hitOwn = touched && (added.some(ours) || removed.some(ours));
    const hitRedraw = legacy ? redrawn(r.target) : picMesRedrawn(r);
    if (!hitOwn && !hitRedraw) continue;

    sawRelevant = true;
    const floorId = drawnIn(r);
    if (floorId != null) {
      const n = Number(floorId);
      if (Number.isInteger(n)) ids.add(n);
      continue;
    }
    // Mutation landed outside a .mes (e.g. directly on #chat):
    // ignore non-.mes[mesid] beautification wrappers/placeholders; real .mes[mesid] structural
    // changes (new/deleted/loaded floors) hand off to mode:'full' so viewportDecorator bounds work.
    if (hitRedraw || added.some(hasRealMesNode) || removed.some(hasRealMesNode)) {
      return { mode: 'full', ids: null };
    }
  }

  if (!sawRelevant) return { mode: 'none', ids: null };
  if (ids.size > 0) return { mode: 'ids', ids };
  return { mode: 'none', ids: null };
}

/**
 * Viewport-scoped lazy floor decorator for #chat.
 * On small chats or headless DOM environments without real layout geometry, returns all elements immediately.
 * On long rendered chats (> immediateCap floors), decorates visible floors ± bufferScreens + newest tail immediately,
 * and hands off-screen floors to a single shared IntersectionObserver.
 */
export function createViewportDecorator({
  doc,
  win = doc?.defaultView || globalThis,
  scrollerOf = () => doc?.querySelector?.('#chat') || null,
  bufferScreens = DEFAULT_VIEWPORT_BUFFER_SCREENS,
  immediateCap = DEFAULT_IMMEDIATE_FLOOR_CAP,
  tailKeep = DEFAULT_TAIL_FLOOR_KEEP,
  onReveal = () => {},
} = {}) {
  let observer = null;
  let observedRoot = null;
  const pendingIds = new Set();
  const idToElement = new Map();

  function ensureObserver(root) {
    const IO = win?.IntersectionObserver || globalThis.IntersectionObserver;
    if (typeof IO !== 'function') return null;
    if (observer && observedRoot === root) return observer;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    observedRoot = root || null;
    const pct = Math.max(50, Math.round((Number(bufferScreens) || DEFAULT_VIEWPORT_BUFFER_SCREENS) * 100));
    try {
      observer = new IO(entries => {
        const revealed = new Set();
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          const id = Number(el?.getAttribute?.('mesid'));
          observer?.unobserve?.(el);
          if (Number.isInteger(id)) {
            pendingIds.delete(id);
            if (idToElement.get(id) === el) idToElement.delete(id);
            revealed.add(id);
          }
        }
        if (revealed.size) onReveal(revealed);
      }, {
        root: observedRoot,
        rootMargin: `${pct}% 0px ${pct}% 0px`,
        threshold: 0,
      });
    } catch {
      observer = null;
      observedRoot = null;
    }
    return observer;
  }

  function clearObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    observedRoot = null;
    pendingIds.clear();
    idToElement.clear();
  }

  function hasRealGeometry(elements) {
    // Headless DOM test harnesses (JSDOM / HappyDOM) return 0-height rects for all elements.
    const sampleStep = Math.max(1, Math.floor(elements.length / 8));
    for (let i = 0; i < elements.length; i += sampleStep) {
      const r = elements[i]?.getBoundingClientRect?.();
      if (r && (r.height > 0 || r.width > 0)) return true;
    }
    const last = elements[elements.length - 1]?.getBoundingClientRect?.();
    return Boolean(last && (last.height > 0 || last.width > 0));
  }

  /**
   * Splits full `#chat .mes[mesid]` list into `{ immediate, deferred }`.
   * Deferred elements are registered with the IntersectionObserver automatically.
   */
  function partition(elements) {
    const list = Array.from(elements || []);
    if (list.length <= immediateCap) {
      clearObserver();
      return { immediate: list, deferred: [] };
    }
    const IO = win?.IntersectionObserver || globalThis.IntersectionObserver;
    if (typeof IO !== 'function' || !hasRealGeometry(list)) {
      clearObserver();
      return { immediate: list, deferred: [] };
    }

    const scroller = scrollerOf();
    const scrollerRect = scroller?.getBoundingClientRect?.();
    const useScrollerRoot = Boolean(
      scroller
      && scrollerRect
      && scrollerRect.height > 0
      && scroller.scrollHeight > scroller.clientHeight + 8,
    );
    const viewTop = useScrollerRoot ? scrollerRect.top : 0;
    const viewBottom = useScrollerRoot ? scrollerRect.bottom : (Number(win?.innerHeight) || 800);
    const viewHeight = Math.max(300, viewBottom - viewTop);
    const margin = viewHeight * (Number(bufferScreens) || DEFAULT_VIEWPORT_BUFFER_SCREENS);
    const lo = viewTop - margin;
    const hi = viewBottom + margin;

    const tailStart = Math.max(0, list.length - Math.max(1, Number(tailKeep) || DEFAULT_TAIL_FLOOR_KEEP));
    const immediate = [];
    const deferred = [];

    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (i >= tailStart) {
        immediate.push(el);
        continue;
      }
      const r = el.getBoundingClientRect?.();
      if (!r || (r.bottom >= lo && r.top <= hi)) {
        immediate.push(el);
      } else {
        deferred.push(el);
      }
    }

    // Re-sync observer strictly to the deferred off-screen set.
    clearObserver();
    if (deferred.length) {
      const obs = ensureObserver(useScrollerRoot ? scroller : null);
      if (!obs) return { immediate: list, deferred: [] };
      for (const el of deferred) {
        const id = Number(el.getAttribute?.('mesid'));
        if (Number.isInteger(id)) {
          pendingIds.add(id);
          idToElement.set(id, el);
        }
        obs.observe(el);
      }
    }
    return { immediate, deferred };
  }

  function markDecorated(ids) {
    if (!ids || !pendingIds.size) return;
    for (const raw of ids) {
      const id = Number(raw);
      if (!pendingIds.has(id)) continue;
      pendingIds.delete(id);
      const el = idToElement.get(id);
      if (el) {
        observer?.unobserve?.(el);
        idToElement.delete(id);
      }
    }
  }

  return {
    partition,
    markDecorated,
    pendingCount: () => pendingIds.size,
    reset: clearObserver,
    dispose: clearObserver,
  };
}

/**
 * Passive PerformanceObserver tracking browser Long Tasks (> 50 ms main-thread blocks).
 * Keeps a rolling 5-minute window of up to 40 samples; safe no-op where unsupported.
 */
export function createLongTaskMonitor(win = globalThis.window) {
  const entries = [];
  let obs = null;
  const WINDOW_MS = 5 * 60 * 1000;
  const MAX_SAMPLES = 40;

  const prune = now => {
    const cutoff = now - WINDOW_MS;
    while (entries.length && entries[0].at < cutoff) entries.shift();
  };

  try {
    const PO = win?.PerformanceObserver;
    if (typeof PO === 'function') {
      const supported = Array.isArray(PO.supportedEntryTypes) ? PO.supportedEntryTypes.includes('longtask') : true;
      if (supported) {
        obs = new PO(list => {
          const now = Date.now();
          for (const item of list.getEntries()) {
            const ms = Math.round(Number(item?.duration) || 0);
            if (ms < 50) continue;
            entries.push({ at: now, ms });
            if (entries.length > MAX_SAMPLES) entries.shift();
          }
          prune(now);
        });
        obs.observe({ entryTypes: ['longtask'] });
      }
    }
  } catch {
    obs = null;
  }

  return {
    snapshot() {
      prune(Date.now());
      if (!entries.length) return { count: 0, worstMs: 0, avgMs: 0, supported: Boolean(obs) };
      let worstMs = 0;
      let sum = 0;
      for (const e of entries) {
        if (e.ms > worstMs) worstMs = e.ms;
        sum += e.ms;
      }
      return {
        count: entries.length,
        worstMs,
        avgMs: Math.round(sum / entries.length),
        supported: Boolean(obs),
      };
    },
    dispose() {
      try { obs?.disconnect?.(); } catch {}
      obs = null;
      entries.length = 0;
    },
  };
}

/**
 * Schedules a non-urgent check on idle time to avoid forcing synchronous layout during scroll or streaming.
 */
export function scheduleIdleTask(win, fn, timeoutMs = 600) {
  const ric = win?.requestIdleCallback;
  if (typeof ric === 'function') {
    const id = ric(() => fn(), { timeout: timeoutMs });
    return () => { try { win.cancelIdleCallback?.(id); } catch {} };
  }
  const id = setTimeout(fn, 180);
  return () => clearTimeout(id);
}

/**
 * Pure performance & lag-checkup grader (usable both in browser and Node unit tests).
 */
export function evaluateChatPerf(raw = {}) {
  const totalFloors = Math.max(0, Number(raw.totalFloors) || 0);
  const renderedFloors = Math.max(0, Number(raw.renderedFloors) || 0);
  const domNodes = Math.max(0, Number(raw.domNodes) || 0);
  const iframes = Math.max(0, Number(raw.iframes) || 0);
  const thRenders = Math.max(0, Number(raw.thRenders) || 0);
  const inlineBase64Images = Math.max(0, Number(raw.inlineBase64Images) || 0);
  const totalImages = Math.max(0, Number(raw.totalImages) || 0);
  const backdropBlurCount = Math.max(0, Number(raw.backdropBlurCount) || 0);
  const lazyPending = Math.max(0, Number(raw.lazyPending) || 0);
  const longTaskCount = Math.max(0, Number(raw.longTaskCount) || 0);
  const worstLongTaskMs = Math.max(0, Number(raw.worstLongTaskMs) || 0);
  const mobile = Boolean(raw.mobile);

  let pressure = 0;
  const bottlenecks = [];

  if (renderedFloors >= 100) {
    pressure += 35;
    bottlenecks.push({
      level: 'warn',
      label: `酒馆一次渲染了 ${renderedFloors} 层楼`,
      detail: `同屏 DOM 节点达 ${domNodes.toLocaleString()} 个。在酒馆「用户设置 → 聊天显示数量」调到 20–50 层，滑动会立刻丝滑很多（不影响模型记忆）。`,
    });
  } else if (renderedFloors >= 60) {
    pressure += 18;
    bottlenecks.push({
      level: 'info',
      label: `当前页面渲染了 ${renderedFloors} 层楼`,
      detail: `DOM 节点约 ${domNodes.toLocaleString()} 个；手机端建议控制在 20–50 层以内。`,
    });
  }

  if (domNodes >= 15000) pressure += 25;
  else if (domNodes >= 7000) pressure += 12;

  const embeddedCount = Math.max(iframes, thRenders);
  if (embeddedCount >= 8) {
    pressure += 30;
    bottlenecks.push({
      level: 'warn',
      label: `聊天区同时挂着 ${embeddedCount} 个前端内嵌页`,
      detail: `检测到 ${iframes} 个 iframe 与 ${thRenders} 个前端美化块；多块内嵌页叠在长聊天上极易吃满手机内存和帧率，建议调小酒馆显示楼层数，或仅在最近几楼保留前端渲染。`,
    });
  } else if (embeddedCount >= 3) {
    pressure += 12;
  }

  if (backdropBlurCount >= 8) {
    pressure += mobile ? 24 : 14;
    bottlenecks.push({
      level: mobile ? 'warn' : 'info',
      label: `检测到 ${backdropBlurCount} 处毛玻璃 / 重滤镜层`,
      detail: '酒馆美化叠加多层 backdrop-filter 毛玻璃在手机端最容易掉帧；如果觉得整页发卡，可尝试关闭美化主题的模糊/动态特效，或在小手机「设置 → 正文 → 更多」里隐藏正文点击按钮减负。',
    });
  }

  if (inlineBase64Images >= 4) {
    pressure += 20;
    bottlenecks.push({
      level: 'warn',
      label: `正文里嵌了 ${inlineBase64Images} 张超大内联原图`,
      detail: '大体积 Base64 图片会拖慢楼层排版与内存回收；可在酒馆调小显示楼层数，或定期清理未收藏的绘图缓存。',
    });
  }

  if (worstLongTaskMs >= 250 || longTaskCount >= 8) {
    pressure += 25;
    bottlenecks.push({
      level: 'warn',
      label: `近 5 分钟捕捉到 ${longTaskCount} 次主线程卡顿`,
      detail: `单次最长阻塞约 ${worstLongTaskMs} ms；通常由同屏渲染楼层过多、重美化 CSS/正则或前端小剧场重绘引发。`,
    });
  } else if (longTaskCount >= 3) {
    pressure += 10;
  }

  if (totalFloors >= 1000 && renderedFloors < 100) {
    bottlenecks.push({
      level: 'info',
      label: `超长存档（共 ${totalFloors} 楼）`,
      detail: '当前仅渲染了最近部分楼层，基础浏览压力可控；如需进一步轻装续聊，可用「剧情 → 右上角 ⋯ → 带着记忆开启新窗口」。',
    });
  }

  const grade = pressure >= 55 ? 'heavy' : pressure >= 25 ? 'moderate' : 'smooth';
  const gradeLabel = grade === 'heavy' ? '负载偏重' : grade === 'moderate' ? '轻微负载' : '流畅';

  return {
    totalFloors,
    renderedFloors,
    domNodes,
    iframes,
    thRenders,
    inlineBase64Images,
    totalImages,
    backdropBlurCount,
    lazyPending,
    longTaskCount,
    worstLongTaskMs,
    pressure,
    grade,
    gradeLabel,
    bottlenecks,
  };
}

/**
 * Inspects live #chat DOM in bounded time (< 5 ms) and produces the lag-checkup summary.
 */
export function measureChatPerf({ doc, win = doc?.defaultView || globalThis, chat = [], lazyPending = 0, longTasks = null } = {}) {
  const chatEl = doc?.querySelector?.('#chat') || null;
  const mesEls = chatEl ? chatEl.querySelectorAll('.mes[mesid]') : [];
  const domNodes = chatEl ? chatEl.getElementsByTagName('*').length : 0;
  const iframes = chatEl ? chatEl.querySelectorAll('iframe').length : 0;
  const thRenders = chatEl ? chatEl.querySelectorAll('.TH-render').length : 0;
  const imgEls = chatEl ? chatEl.querySelectorAll('img') : [];
  let inlineBase64Images = 0;
  for (let i = 0; i < imgEls.length && i < 200; i++) {
    const src = imgEls[i]?.getAttribute?.('src') || '';
    if (src.startsWith('data:image/') && src.length > 150000) inlineBase64Images++;
  }

  // Bounded sample for backdrop-filter layers so checking never itself causes a frame drop.
  let backdropBlurCount = 0;
  const getCS = win?.getComputedStyle;
  if (typeof getCS === 'function') {
    const candidates = [];
    for (const sel of ['#sheld', '#chat', '#top-bar', '#form_sheld', '#bg1']) {
      const el = doc?.querySelector?.(sel);
      if (el) candidates.push(el);
    }
    const tailMes = Array.from(mesEls).slice(-14);
    for (const mes of tailMes) {
      candidates.push(mes);
      const block = mes.querySelector?.('.mes_block');
      if (block) candidates.push(block);
      const text = mes.querySelector?.('.mes_text');
      if (text) candidates.push(text);
    }
    for (let i = 0; i < candidates.length && i < 56; i++) {
      try {
        const cs = getCS(candidates[i]);
        const bf = cs?.backdropFilter || cs?.webkitBackdropFilter || '';
        if (bf && bf !== 'none') backdropBlurCount++;
      } catch {
        break;
      }
    }
  }

  const ua = win?.navigator?.userAgent || '';
  const mobile = /Mobi|Android|iPhone|iPad/i.test(ua);

  return evaluateChatPerf({
    totalFloors: Array.isArray(chat) ? chat.length : 0,
    renderedFloors: mesEls.length,
    domNodes,
    iframes,
    thRenders,
    inlineBase64Images,
    totalImages: imgEls.length,
    backdropBlurCount,
    lazyPending,
    longTaskCount: longTasks?.count || 0,
    worstLongTaskMs: longTasks?.worstMs || 0,
    mobile,
  });
}

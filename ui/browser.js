// Via-inspired Phone Browser App: unified across desktop & mobile, out-of-the-box real search,
// anti-blank-screen Smart Reader, audio-capable video embeds, multi-tab management, bookmarks,
// immersive auto-hiding toolbars, and one-tap webpage/video sharing to characters.
import {btn, copyText, createView, esc, field, heading, input, menu, toggle} from './common.js';
import {icon} from './icons.js';
import {mountSwipeList, swipeRow} from './swipe-list.js';
import {detectMediaEmbed} from '../core/web-client.js';
import {companionEndpoint, isSameOriginCompanion, extractBiliTarget} from '../core/companion.js';
import {publicWebUrl, sanitizeShareUrl} from '../core/web-share.js';
import {createReaderLifecycle, highlightInReader, renderDocumentView, renderSearchView} from './browser-reader.js';
import {createBrowserBilibili} from './browser-bilibili.js';
import {openShareWebSheet, openWebSearchSettings} from './web-share.js';

function webAddress(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function localHost(host) {
  return /^(?:localhost|.*\.(?:local|lan|home|localhost)|(?:127|10)\.\d+\.\d+\.\d+|(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+|\[::1\])$/i.test(host);
}

export function browserTarget(value, tavernHome) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const authority = text.replace(/^\/\//, '').split(/[/?#]/, 1)[0].toLowerCase();
  const ownHost = Boolean(tavernHome && authority === tavernHome.host);
  const domain = ownHost || /^(?:localhost|\[::1\]|\d{1,3}(?:\.\d{1,3}){3}|[^\s/:?#]+\.[a-z\d-]{2,})(?::\d+)?(?:[/?#].*)?$/iu.test(text);
  if (domain || /^[a-z][a-z\d+.-]*:/i.test(text) || text.startsWith('//')) {
    const host = authority.replace(/:\d+$/, '');
    const scheme = ownHost ? tavernHome.protocol : localHost(host) && !authority.endsWith(':443') ? 'http:' : 'https:';
    const address = text.startsWith('//') ? scheme + text : domain ? scheme + '//' + text : text;
    const url = webAddress(address);
    return url ? {url: url.href} : null;
  }
  const url = new URL('https://www.bing.com/search');
  url.searchParams.set('q', text);
  return {url: url.href, query: text};
}

const MAX_RECENT = 40;
const MAX_BOOKMARKS = 100;
const MAX_QUICK_SITES = 16;
const MAX_TABS = 16;
const TERMUX_VIEW = 'http://127.0.0.1:6089/vnc.html?autoconnect=1&resize=scale';
const ACTION_REMOVE = {key: 'delete', label: '删除', icon: 'trash', danger: true};
const ACTION_EDIT = {key: 'edit', label: '改名', icon: 'edit'};
const DEFAULT_QUICK_SITES = Object.freeze([
  {url: 'https://zh.wikipedia.org/', title: '维基百科', site: 'zh.wikipedia.org', icon: ''},
  {url: 'https://m.baidu.com/', title: '百度', site: 'm.baidu.com', icon: ''},
  {url: 'https://www.zhihu.com/', title: '知乎', site: 'zhihu.com', icon: ''},
  {url: 'https://m.douban.com/', title: '豆瓣', site: 'm.douban.com', icon: ''},
  {url: 'https://github.com/', title: 'GitHub', site: 'github.com', icon: ''},
  {url: 'https://www.xiaohongshu.com/', title: '小红书', site: 'xiaohongshu.com', icon: ''},
]);

function currentTavernHome(win) {
  try {
    if (win.parent === win || !win.parent.SillyTavern?.getContext) return null;
    const home = webAddress(win.parent.location.href);
    if (!home || home.origin !== win.location.origin || !/(?:\/|\/index\.html)$/.test(home.pathname)) return null;
    home.search = '';
    home.hash = '';
    return home;
  } catch {
    return null;
  }
}

function siteIconHtml(iconData) {
  const src = String(iconData || '');
  const safe = (src.length <= 4096 && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i.test(src))
    || Boolean(publicWebUrl(src, {publicOnly: true}));
  return `<span class="browser-site-ico" aria-hidden="true">${safe ? `<img src="${esc(src)}" alt="" loading="lazy">` : icon('browser')}</span>`;
}

function normalizeStoredSite(item) {
  if (typeof item === 'string') {
    const u = webAddress(item);
    return u && u.href !== TERMUX_VIEW ? {url: u.href, title: u.hostname.replace(/^www\./i, ''), site: u.hostname.replace(/^www\./i, ''), icon: ''} : null;
  }
  if (!item || typeof item !== 'object') return null;
  const u = webAddress(item.url);
  if (!u || u.href === TERMUX_VIEW) return null;
  const host = u.hostname.replace(/^www\./i, '');
  return {
    url: u.href,
    title: String(item.title || '').trim().slice(0, 140) || host,
    site: String(item.site || '').trim().slice(0, 80) || host,
    icon: String(item.icon || '').trim().slice(0, 4096),
  };
}

function quickBadgeHtml(item) {
  const src = String(item?.icon || '');
  const safe = (src.length <= 4096 && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i.test(src))
    || Boolean(publicWebUrl(src, {publicOnly: true}));
  if (safe) return `<span class="browser-quick-ico" aria-hidden="true"><img src="${esc(src)}" alt="" loading="lazy"></span>`;
  const label = String(item?.title || item?.site || '').trim();
  const mark = label ? ([...label][0] || '').toUpperCase() : '';
  return `<span class="browser-quick-ico" aria-hidden="true">${mark ? esc(mark) : icon('browser')}</span>`;
}

function createBlankTab(entry = null, mode = 'smart') {
  return {
    id: crypto.randomUUID(),
    entries: entry ? [entry] : [],
    index: entry ? 0 : -1,
    mode: mode === 'embed' || mode === 'proxy' ? mode : 'smart', // 'smart' | 'proxy' | 'embed'
    desktop: false,
    cache: null, // cached parsed doc or search result for current entry
  };
}

export function browserApp(ctx) {
  const {win, doc, api} = ctx;
  const view = createView(ctx, 'browser');
  const root = view.root;
  const tavernHome = currentTavernHome(win);
  const localAndroid = /Android/i.test(win.navigator?.userAgent || '')
    && ['localhost', '127.0.0.1', '[::1]'].includes(win.location.hostname)
    && win.location.origin !== new URL(TERMUX_VIEW).origin;

  const scopeKey = 'stip-browser:' + api.getState().scope;
  const legacyRecentKey = 'stip-browser-recent:' + api.getState().scope;

  const readJson = (key, fallback) => {
    try { return JSON.parse(win.localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
  };
  const writeJson = (key, val) => {
    try { win.localStorage.setItem(key, JSON.stringify(val)); } catch {}
  };

  let recent = readJson(legacyRecentKey, []).map(normalizeStoredSite).filter(Boolean).slice(0, MAX_RECENT);
  let bookmarks = readJson(scopeKey + ':bookmarks', []).map(normalizeStoredSite).filter(Boolean).slice(0, MAX_BOOKMARKS);
  const rawQuick = readJson(scopeKey + ':quickSites', null);
  let quickSites = Array.isArray(rawQuick)
    ? rawQuick.map(normalizeStoredSite).filter(Boolean).slice(0, MAX_QUICK_SITES)
    : DEFAULT_QUICK_SITES.map(x => ({...x}));
  let prefs = {autoHide: true, showTermux: false, preferProxy: false, ...readJson(scopeKey + ':prefs', {})};

  const savedSession = readJson(scopeKey + ':session', null);
  let tabs = [];
  let activeTabId = '';
  let onHome = true;

  if (Array.isArray(savedSession?.tabs) && savedSession.tabs.length) {
    for (const rawTab of savedSession.tabs.slice(0, MAX_TABS)) {
      const entries = (Array.isArray(rawTab?.entries) ? rawTab.entries : []).filter(e => e && (e.query || webAddress(e.url)));
      if (!entries.length) continue;
      const idx = Math.max(0, Math.min(entries.length - 1, Number(rawTab.index) || 0));
      tabs.push({
        id: String(rawTab.id || crypto.randomUUID()),
        entries,
        index: idx,
        mode: rawTab.mode === 'embed' || rawTab.mode === 'proxy' ? rawTab.mode : 'smart',
        desktop: rawTab.desktop === true,
        cache: null,
      });
    }
    if (tabs.length) {
      activeTabId = tabs.some(t => t.id === savedSession.activeTabId) ? savedSession.activeTabId : tabs[0].id;
      onHome = savedSession.onHome !== false;
    }
  }

  let loadingAbort = null;
  let loadSeq = 0;
  let immersive = false;
  let full = false;
  let landscape = false;
  let fullGeneration = 0;
  let homeRecentSwipe = null;
  let homeBookmarkSwipe = null;
  let homeScroll = 0;
  let displayedEntry = null;
  let lastScrollTop = 0;
  let lastImmersiveToggle = 0;
  let biliMode = null;
  let activeProxyFrame = null;
  let companionSnap = null;
  const hasBrowseProxy = () => Boolean(companionSnap?.connected && companionSnap.capabilities?.includes('proxy.browse'));
  const readerLifecycle = createReaderLifecycle(win);
  const healthReady = api.companionHealth?.().then(h => {
    companionSnap = h;
    if (!view.disposed && onHome && !biliMode) renderHome();
  }).catch(() => {});

  view.draw(`
    <div class="browser-home-heading" hidden>${heading('浏览器', '', 'Browser')}</div>
    <div class="browser-toolbar">
      <form class="browser-address">
        <label class="browser-address-field">
          <span data-address-icon>${icon('search')}</span>
          <input type="text" enterkeyhint="go" inputmode="url" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="网址或搜索词" placeholder="搜索或输入网址">
          <button type="button" class="browser-clear" data-action="clear-input" aria-label="清空输入" hidden>${icon('close')}</button>
        </label>
        ${btn('top-action', icon('more'), 'browser-icon', 'aria-label="更多操作" title="更多"')}
      </form>
      <div class="browser-find-bar" data-find-bar hidden>
        <input type="search" data-find-input placeholder="在页面中查找…" aria-label="在页面中查找">
        <span class="browser-find-count" data-find-count></span>
        ${btn('close-find', icon('close'), 'browser-icon', 'aria-label="关闭查找"')}
      </div>
    </div>
    <div class="browser-progress" aria-hidden="true" hidden><i></i></div>
    <div class="browser-content" data-browser-content></div>
    <div class="browser-status" role="status" hidden></div>
    <nav class="browser-bottom" aria-label="浏览导航">
      ${btn('back', icon('back'), 'browser-icon', 'aria-label="后退" title="后退"')}
      ${btn('forward', icon('next'), 'browser-icon', 'aria-label="前进" title="前进"')}
      ${btn('home', icon('home'), 'browser-icon', 'aria-label="浏览器首页" title="浏览器首页"')}
      ${btn('tabs', '<span class="browser-tab-badge" data-tab-count>1</span>', 'browser-icon', 'aria-label="标签页" title="标签页"')}
      ${btn('more-browser', icon('more'), 'browser-icon', 'aria-label="浏览器菜单" title="更多"')}
    </nav>
    <button type="button" class="browser-restore-pill" data-action="restore-bars" aria-label="显示工具栏" hidden>${icon('up')}<span>工具栏</span></button>
  `);

  const form = root.querySelector('.browser-address');
  const homeHeading = root.querySelector('.browser-home-heading');
  const address = form.querySelector('input');
  const addressIcon = root.querySelector('[data-address-icon]');
  const clearBtn = root.querySelector('[data-action=clear-input]');
  const topBtn = root.querySelector('[data-action=top-action]');
  const findBar = root.querySelector('[data-find-bar]');
  const findInput = root.querySelector('[data-find-input]');
  const findCount = root.querySelector('[data-find-count]');
  const progress = root.querySelector('.browser-progress');
  const content = root.querySelector('[data-browser-content]');
  const statusEl = root.querySelector('.browser-status');
  const restorePill = root.querySelector('[data-action=restore-bars]');
  const control = name => root.querySelector(`[data-action=${name}]`);

  const activeTab = () => tabs.find(t => t.id === activeTabId) || null;
  const activeEntry = () => {
    const t = activeTab();
    return t && t.index >= 0 ? t.entries[t.index] || null : null;
  };

  function persistSession() {
    writeJson(scopeKey + ':session', {
      onHome,
      activeTabId,
      tabs: tabs.map(t => ({
        id: t.id,
        entries: t.entries.slice(-20).map(e => ({url: e.url, ...(e.query ? {query: e.query} : {}), ...(e.title ? {title: e.title} : {}), ...(e.site ? {site: e.site} : {})})),
        index: Math.min(t.index, 19),
        mode: t.mode,
        desktop: t.desktop,
      })),
    });
  }

  function saveRecentItem(item) {
    const norm = normalizeStoredSite(item);
    if (!norm) return;
    recent = [norm, ...recent.filter(r => r.url !== norm.url)].slice(0, MAX_RECENT);
    writeJson(legacyRecentKey, recent);
  }

  function saveBookmarks() {
    writeJson(scopeKey + ':bookmarks', bookmarks);
  }

  function saveQuickSites() {
    writeJson(scopeKey + ':quickSites', quickSites);
  }

  function savePrefs() {
    writeJson(scopeKey + ':prefs', prefs);
  }

  function isBookmarked(url) {
    return Boolean(url && bookmarks.some(b => b.url === url));
  }

  function setStatus(msg = '', actions = []) {
    if (!msg && !actions.length) {
      statusEl.innerHTML = '';
      statusEl.hidden = true;
      return;
    }
    statusEl.innerHTML = `<span class="browser-status-text">${esc(msg)}</span>${actions.length
      ? `<span class="browser-status-actions">${actions.map(a => a.href
        ? `<a class="browser-status-btn" href="${esc(a.href)}" target="_blank" rel="noopener noreferrer">${esc(a.label)}</a>`
        : `<button type="button" class="browser-status-btn${a.primary ? ' is-primary' : ''}" data-status-act="${esc(a.key)}">${esc(a.label)}</button>`).join('')}</span>`
      : ''}`;
    statusEl.hidden = false;
  }

  function onProxyMessage(e) {
    if (view.disposed || !activeProxyFrame || e.source !== activeProxyFrame.contentWindow) return;
    const data = e.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'stip-browse-meta') {
      const entry = activeEntry();
      const title = String(data.title || '').trim().slice(0, 140);
      if (entry && title && entry.title !== title) {
        entry.title = title;
        saveRecentItem({url: entry.url, title: entry.title, site: entry.site, icon: entry.icon || ''});
        syncChrome();
        persistSession();
      }
      return;
    }
    if (data.type === 'stip-browse-nav') {
      const next = webAddress(data.url);
      if (!next) return;
      const biliHit = extractBiliTarget(next.href);
      if (biliHit && !biliHit.home && companionSnap?.connected && companionSnap.capabilities?.includes('bilibili')) {
        enterBiliMode(biliHit);
        return;
      }
      navigateInTab({url: next.href, title: String(data.title || '').trim().slice(0, 140)}, {mode: 'proxy'});
    }
  }
  win.addEventListener('message', onProxyMessage);

  function setImmersive(on) {
    if (on && onHome) return;
    if (immersive === on) return;
    immersive = on;
    lastImmersiveToggle = Date.now();
    root.toggleAttribute('data-immersive', !onHome && immersive);
    restorePill.hidden = onHome || !immersive;
  }

  function setFull(on, videoMode = false) {
    full = on;
    root.toggleAttribute('data-full', on);
    doc.documentElement.toggleAttribute('data-browser-full', on);
    if (on) setImmersive(true);
    else {
      landscape = false;
      root.removeAttribute('data-landscape');
      try { win.screen?.orientation?.unlock?.(); } catch {}
      if (doc.fullscreenElement === root) doc.exitFullscreen?.().catch(() => {});
      setImmersive(false);
    }
    try { api.panelFull?.(on); } catch {}
    if (on && videoMode && win.matchMedia?.('(pointer: coarse)').matches) {
      Promise.resolve(root.requestFullscreen?.()).then(() => win.screen?.orientation?.lock?.('landscape'))
        .catch(() => {
          if (win.innerWidth < win.innerHeight) {
            landscape = true;
            root.setAttribute('data-landscape', '');
          }
        });
    } else if (on) {
      root.requestFullscreen?.().catch(() => {});
    }
  }

  function onFullscreenChange() {
    if (doc.fullscreenElement === root) root.dataset.nativeFull = '';
    else if (root.hasAttribute('data-native-full')) {
      root.removeAttribute('data-native-full');
      if (full) setFull(false);
    }
  }
  doc.addEventListener('fullscreenchange', onFullscreenChange);

  // Immersive auto-hide on scroll inside .browser-content
  content.addEventListener('scroll', () => {
    if (onHome || !prefs.autoHide || doc.activeElement === address || !findBar.hidden) return;
    const now = Date.now();
    const y = content.scrollTop;
    const dy = y - lastScrollTop;
    lastScrollTop = y;
    const maxScroll = content.scrollHeight - content.clientHeight;
    if (maxScroll < 120 || now - lastImmersiveToggle < 280) return;
    if (dy > 32 && y > 48 && !immersive) setImmersive(true);
    else if ((dy < -24 || y <= 8) && immersive && !full) setImmersive(false);
  }, {passive: true});

  function syncChrome() {
    const tab = activeTab();
    const entry = activeEntry();
    const loading = Boolean(loadingAbort);
    root.toggleAttribute('data-start', onHome);
    homeHeading.hidden = !onHome;
    if (onHome && immersive) setImmersive(false);
    restorePill.hidden = onHome || !immersive;
    progress.hidden = !loading;

    if (doc.activeElement !== address) {
      if (onHome || !entry) address.value = '';
      else if (entry.query) address.value = entry.query;
      else if (localHost(new URL(entry.url).hostname)) address.value = entry.url;
      else address.value = entry.title || entry.site || entry.url || '';
    }
    clearBtn.hidden = doc.activeElement !== address || !address.value;
    addressIcon.innerHTML = icon(onHome || entry?.query ? 'search' : 'browser');

    if (onHome) {
      topBtn.innerHTML = icon('more');
      topBtn.setAttribute('aria-label', '浏览器菜单');
      topBtn.title = '更多';
    } else if (loading) {
      topBtn.innerHTML = icon('close');
      topBtn.setAttribute('aria-label', '停止加载');
      topBtn.title = '停止加载';
    } else {
      topBtn.innerHTML = icon('refresh');
      topBtn.setAttribute('aria-label', '刷新页面');
      topBtn.title = '刷新';
    }

    const badge = root.querySelector('[data-tab-count]');
    const count = tabs.length || 1;
    if (badge) badge.textContent = count > 99 ? '99+' : String(count);
    control('tabs').setAttribute('aria-label', `${tabs.length} 个标签页`);
    control('back').disabled = !tab;
    control('forward').disabled = !tab || tab.index >= tab.entries.length - 1;
  }

  address.addEventListener('focus', () => {
    const entry = activeEntry();
    if (!onHome && entry) {
      address.value = entry.query || entry.url || '';
      try { address.select(); } catch {}
    }
    clearBtn.hidden = !address.value;
  });
  address.addEventListener('input', () => {
    clearBtn.hidden = !address.value;
  });
  address.addEventListener('blur', () => {
    win.setTimeout(() => { if (!view.disposed) syncChrome(); }, 120);
  });

  function disposeHomeSwipes() {
    homeRecentSwipe?.dispose(); homeRecentSwipe = null;
    homeBookmarkSwipe?.dispose(); homeBookmarkSwipe = null;
  }

  function rememberScroll() {
    if (displayedEntry) displayedEntry.scrollTop = content.scrollTop;
    if (content.firstElementChild?.classList.contains('browser-home-wrap')) homeScroll = content.scrollTop;
    displayedEntry = null;
  }

  function restoreScroll(entry) {
    displayedEntry = entry;
    content.scrollTop = entry.scrollTop || 0;
    lastScrollTop = content.scrollTop;
  }

  function exitBiliMode() {
    if (!biliMode) return;
    biliMode.dispose();
    biliMode = null;
    root.removeAttribute('data-bili-mode');
    onHome = true;
    renderHome();
  }

  function enterBiliMode(initialTarget = null) {
    if (loadingAbort) { loadSeq++; loadingAbort.abort(); loadingAbort = null; }
    activeProxyFrame = null;
    disposeHomeSwipes();
    readerLifecycle.dispose();
    if (biliMode) { biliMode.dispose(); biliMode = null; }
    findBar.hidden = true;
    setStatus('');
    onHome = false;
    root.setAttribute('data-bili-mode', '');
    content.innerHTML = '';
    biliMode = createBrowserBilibili({ ctx, container: content, onExit: exitBiliMode });
    biliMode.start(initialTarget);
  }

  function renderHome() {
    rememberScroll();
    if (loadingAbort) { loadSeq++; loadingAbort.abort(); loadingAbort = null; }
    activeProxyFrame = null;
    disposeHomeSwipes();
    biliMode?.dispose();
    biliMode = null;
    readerLifecycle.dispose();
    findBar.hidden = true;
    setStatus('');
    syncChrome();

    const current = activeTab();
    const curEntry = activeEntry();
    const resumeHtml = current && curEntry
      ? `<div class="browser-resume-bar">
          <div>
            <strong>继续浏览（${tabs.length} 个标签页）</strong>
            <small>${esc(curEntry.title || curEntry.query || curEntry.url)}</small>
          </div>
          ${btn('resume-tab', '继续', 'primary small')}
        </div>`
      : '';

    const termuxHtml = localAndroid && prefs.showTermux
      ? `<div class="browser-resume-bar">
          <div>
            <strong>本机 Termux Firefox</strong>
            <small>可选连接本机 6089 端口远程画面</small>
          </div>
          ${btn('open-termux', '连接', 'secondary small')}
        </div>`
      : '';

    const bmRows = bookmarks.map((b, i) => swipeRow(String(i),
      `<button type="button" class="browser-site-row" data-bookmark="${i}">${siteIconHtml(b.icon)}<span class="browser-site-text"><strong>${esc(b.title)}</strong><small>${esc(b.site)}</small></span></button>`,
      [ACTION_EDIT, ACTION_REMOVE], {label: b.title})).join('');

    const recRows = recent.map((r, i) => swipeRow(String(i),
      `<button type="button" class="browser-site-row" data-recent="${i}">${siteIconHtml(r.icon)}<span class="browser-site-text"><strong>${esc(r.title)}</strong><small>${esc(r.site)}</small></span></button>`,
      [ACTION_REMOVE], {label: r.title})).join('');

    const quickTilesHtml = quickSites.map((q, i) => `<button type="button" class="browser-quick-tile" data-quick-site="${i}" title="${esc(q.url)}">
      ${quickBadgeHtml(q)}
      <span class="browser-quick-name">${esc(q.title)}</span>
    </button>`).join('') + (quickSites.length < MAX_QUICK_SITES
      ? `<button type="button" class="browser-quick-tile is-add" data-action="add-quick" aria-label="添加快捷网站">
          <span class="browser-quick-ico" aria-hidden="true">${icon('add')}</span>
          <span class="browser-quick-name">添加</span>
        </button>`
      : '');

    const biliReady = Boolean(companionSnap?.connected && companionSnap.capabilities?.includes('bilibili'));
    const hostBili = api.biliState?.();
    const biliEntryHtml = `<div class="browser-bili-banner">
      <div class="browser-bili-banner-main">
        <span class="browser-bili-badge" aria-hidden="true">${icon('play')}</span>
        <div>
          <strong>哔哩哔哩</strong>
          <small>${hostBili?.open && hostBili.video
            ? `悬浮窗正在${hostBili.audioOnly ? '听' : '看'}：${esc(hostBili.video.title || '')}`
            : biliReady
              ? '伴侣已连接 · 登录、收藏夹、视频与仅音频、边看边 RP'
              : '登录看视频、收藏夹与边看边 RP（需伴侣后端）'}</small>
        </div>
      </div>
      ${btn('open-bili', hostBili?.open ? '打开' : '进入', 'primary small')}
    </div>`;

    content.innerHTML = `<div class="browser-home-wrap">
      ${biliEntryHtml}
      ${resumeHtml}
      ${termuxHtml}
      <section>
        <div class="browser-section-head">
          <h2>快捷网站</h2>
          <button type="button" class="browser-mini-link" data-action="manage-quick">管理</button>
        </div>
        <div class="browser-quick-grid" data-home-quick>${quickTilesHtml}</div>
      </section>
      ${bookmarks.length ? `<section>
        <div class="browser-section-head"><h2>书签收藏</h2></div>
        <div class="group" data-home-bookmarks>${bmRows}</div>
      </section>` : ''}
      <section>
        <div class="browser-section-head">
          <h2>最近打开</h2>
          ${recent.length ? `<button type="button" class="browser-mini-link" data-action="clear-recent">清空</button>` : ''}
        </div>
        ${recent.length
          ? `<div class="group" data-home-recent>${recRows}</div>`
          : `<p class="browser-empty-hint">在上方输入想查的关键词或网址，回车即可浏览网页、看视频或把内容分享给角色。</p>`}
      </section>
    </div>`;
    content.scrollTop = homeScroll;

    const bmList = content.querySelector('[data-home-bookmarks]');
    if (bmList) {
      const dropBm = async ids => {
        const gone = new Set(ids.map(id => bookmarks[Number(id)]).filter(Boolean));
        if (!gone.size || !await ctx.confirm(`删除 ${gone.size} 条书签？`, '这些网页会从收藏里移除。') || view.disposed) return;
        bookmarks = bookmarks.filter(item => !gone.has(item));
        saveBookmarks();
        if (onHome) renderHome();
      };
      homeBookmarkSwipe = mountSwipeList(bmList, {
        ctx,
        bulk: [{...ACTION_REMOVE, label: '删除所选'}],
        onAction: (key, id) => {
          const idx = Number(id), item = bookmarks[idx];
          if (!item) return;
          if (key === 'delete') return dropBm([idx]);
          else if (key === 'edit') editBookmarkDialog(idx);
        },
        onBulk: (_k, ids) => dropBm(ids),
      });
    }

    const recList = content.querySelector('[data-home-recent]');
    if (recList) {
      const dropRec = async ids => {
        const gone = new Set(ids.map(id => recent[Number(id)]).filter(Boolean));
        if (!gone.size || !await ctx.confirm(`删除 ${gone.size} 条浏览记录？`, '这些网页会从「最近打开」移除。') || view.disposed) return;
        recent = recent.filter(item => !gone.has(item));
        writeJson(legacyRecentKey, recent);
        if (onHome) renderHome();
      };
      homeRecentSwipe = mountSwipeList(recList, {
        ctx,
        bulk: [{...ACTION_REMOVE, label: '删除所选'}],
        onAction: (_k, id) => dropRec([id]),
        onBulk: (_k, ids) => dropRec(ids),
      });
    }
  }

  function editBookmarkDialog(index) {
    const item = bookmarks[index];
    if (!item) return;
    const d = ctx.dialog('编辑书签', `<div class="group pad">
      ${field('名称', input('bm-title', item.title, 'text', 'maxlength="120"'))}
      ${field('网址', input('bm-url', item.url, 'url', 'autocomplete="off"'))}
    </div><div class="actions">${btn('bm-save', '保存', 'primary')}</div>`);
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=bm-save]')) return;
      const nextUrl = webAddress(d.body.querySelector('[data-field=bm-url]')?.value.trim() || '');
      if (!nextUrl) { ctx.notify('请输入有效的 HTTP / HTTPS 网址', {error: true}); return; }
      const nextTitle = d.body.querySelector('[data-field=bm-title]')?.value.trim() || nextUrl.hostname;
      bookmarks[index] = {...item, url: nextUrl.href, title: nextTitle.slice(0, 120), site: nextUrl.hostname.replace(/^www\./i, '')};
      saveBookmarks();
      d.close();
      if (onHome) renderHome();
    });
  }

  function editQuickSiteDialog(index = -1, {onSaved} = {}) {
    const existing = index >= 0 ? quickSites[index] : null;
    const d = ctx.dialog(existing ? '编辑快捷网站' : '添加快捷网站', `<div class="group pad">
      ${field('名称', input('qs-title', existing?.title || '', 'text', 'maxlength="40" placeholder="例如：豆瓣"'))}
      ${field('网址', input('qs-url', existing?.url || '', 'url', 'autocomplete="off" placeholder="https://example.com"'))}
    </div><div class="actions">${btn('qs-save', '保存', 'primary')}</div>`, {over: Boolean(onSaved)});
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=qs-save]')) return;
      const rawUrl = d.body.querySelector('[data-field=qs-url]')?.value.trim() || '';
      const parsed = browserTarget(rawUrl, tavernHome);
      const nextUrl = parsed && !parsed.query ? webAddress(parsed.url) : null;
      if (!nextUrl) { ctx.notify('请输入有效的网址（如 example.com 或 http://...）', {error: true}); return; }
      const host = nextUrl.hostname.replace(/^www\./i, '');
      const nextTitle = (d.body.querySelector('[data-field=qs-title]')?.value.trim() || host).slice(0, 40);
      const item = {url: nextUrl.href, title: nextTitle, site: host, icon: existing?.icon || ''};
      if (index >= 0) quickSites[index] = item;
      else quickSites = [...quickSites.filter(q => q.url !== item.url), item].slice(0, MAX_QUICK_SITES);
      saveQuickSites();
      d.close();
      if (onHome) renderHome();
      onSaved?.();
    });
  }

  function openQuickSitesManager() {
    const d = ctx.dialog('管理快捷网站', '');
    const paint = () => {
      if (!d.live) return;
      d.body.innerHTML = `${quickSites.length
        ? `<div class="group">${quickSites.map((q, i) => `<div class="browser-quick-manage-row">
            <div><strong>${esc(q.title)}</strong><small>${esc(q.url)}</small></div>
            <span class="browser-quick-manage-acts">
              ${btn('qs-edit', '编辑', 'secondary small', `data-qs-idx="${i}"`)}
              ${btn('qs-del', '删除', 'secondary small', `data-qs-idx="${i}"`)}
            </span>
          </div>`).join('')}</div>`
        : `<p class="hint">当前没有快捷网站，可添加常用网址或恢复默认。</p>`}
      <div class="actions" style="margin-top:12px">
        ${quickSites.length < MAX_QUICK_SITES ? btn('qs-add', '添加网站', 'primary') : ''}
        ${btn('qs-reset', '恢复默认', 'secondary')}
      </div>`;
    };
    paint();
    d.body.addEventListener('click', e => {
      const addBtn = e.target.closest('[data-action=qs-add]');
      if (addBtn) { editQuickSiteDialog(-1, {onSaved: paint}); return; }
      const resetBtn = e.target.closest('[data-action=qs-reset]');
      if (resetBtn) {
        quickSites = DEFAULT_QUICK_SITES.map(x => ({...x}));
        saveQuickSites();
        if (onHome) renderHome();
        paint();
        ctx.notify('已恢复默认快捷网站');
        return;
      }
      const editBtn = e.target.closest('[data-action=qs-edit]');
      if (editBtn) { editQuickSiteDialog(Number(editBtn.dataset.qsIdx), {onSaved: paint}); return; }
      const delBtn = e.target.closest('[data-action=qs-del]');
      if (delBtn) {
        const idx = Number(delBtn.dataset.qsIdx);
        if (quickSites[idx]) {
          quickSites.splice(idx, 1);
          saveQuickSites();
          if (onHome) renderHome();
          paint();
        }
      }
    });
  }

  async function mountProxyFrame(entry, tab) {
    readerLifecycle.dispose();
    const navSeq = loadSeq;
    const compCfg = api.getState().companion;
    let ticket = '';
    if (!isSameOriginCompanion(compCfg) && typeof api.companionRequest === 'function') {
      try {
        const issued = await api.companionRequest('/proxy/ticket', {
          method: 'POST',
          body: {path: '/proxy/browse', url: entry.url},
          timeoutMs: 6000,
        });
        if (issued?.ticket) ticket = String(issued.ticket);
      } catch { /* fallback if companion does not require token */ }
    }
    // Abort stale frame mount if user switched tabs, navigated, returned home, or exited proxy mode while awaiting ticket.
    if (view.disposed || onHome || navSeq !== loadSeq || tab !== activeTab() || tab.entries?.[tab.index] !== entry || tab.mode !== 'proxy') return;
    const proxyUrl = companionEndpoint(compCfg, '/proxy/browse', {
      url: entry.url,
      desktop: tab.desktop ? '1' : '0',
      ...(ticket ? {ticket} : {}),
    });
    const iframe = doc.createElement('iframe');
    iframe.title = entry.title || '伴侣原网页';
    iframe.referrerPolicy = 'no-referrer';
    // Strict opaque sandbox: NEVER add allow-same-origin or allow-top-navigation for third-party proxied HTML!
    iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
    iframe.setAttribute('allow', "fullscreen *; autoplay; camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'");
    iframe.allowFullscreen = true;
    iframe.dataset.stipProxy = '';
    iframe.src = proxyUrl;
    activeProxyFrame = iframe;
    content.replaceChildren(iframe);
    setStatus('伴侣原网页', [
      {key: 'to-smart', label: '智能阅读'},
      {key: 'open-ext', label: '外部打开', href: entry.url},
    ]);
  }

  function mountEmbedFrame(url, {allowSameOrigin = false} = {}) {
    readerLifecycle.dispose();
    activeProxyFrame = null;
    const iframe = doc.createElement('iframe');
    iframe.title = '正在浏览的网页';
    iframe.referrerPolicy = 'no-referrer';
    const perms = ['allow-scripts', 'allow-forms', 'allow-popups'];
    const target = new URL(url);
    const sameOrigin = target.origin === win.location.origin;
    const isProxyRoute = target.pathname.includes('/proxy/browse');
    const isTavernPage = (tavernHome && target.href === tavernHome.href)
      || (sameOrigin && !isProxyRoute && /(?:\/|\/index\.html)$/.test(target.pathname));
    if (isTavernPage) {
      iframe.dataset.stipTavern = '';
      target.searchParams.set('stip-view', 'tavern');
    }
    if (!isProxyRoute && (allowSameOrigin || isTavernPage || (sameOrigin && localHost(target.hostname)) || !sameOrigin)) {
      perms.push('allow-same-origin');
    }
    iframe.setAttribute('sandbox', perms.join(' '));
    iframe.setAttribute('allow', "fullscreen *; autoplay; camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'");
    iframe.allowFullscreen = true;
    iframe.src = target.href;
    content.replaceChildren(iframe);
    if (localHost(target.hostname)) {
      if (target.protocol === 'https:' && target.port) {
        setStatus('本地 HTTPS 可能证书不匹配', [
          {key: 'to-http', label: '改用 HTTP', primary: true},
          {key: 'open-ext', label: '外部打开', href: target.href},
        ]);
      } else if (target.protocol === 'http:' && win.location.protocol === 'https:') {
        setStatus('HTTPS 酒馆可能阻止内嵌 HTTP', [
          {key: 'open-ext', label: '外部打开', href: target.href},
        ]);
      } else {
        setStatus('本地直连', [
          {key: 'open-ext', label: '外部打开', href: target.href},
        ]);
      }
    } else {
      setStatus('原始内嵌 · 若白屏可切换模式', [
        ...(hasBrowseProxy() ? [{key: 'to-proxy', label: '伴侣原网页', primary: true}] : []),
        {key: 'to-smart', label: '智能阅读'},
        {key: 'open-ext', label: '外部打开', href: target.href},
      ]);
    }
  }

  async function loadActiveTab({forceRefresh = false} = {}) {
    const seq = ++loadSeq;
    loadingAbort?.abort();
    loadingAbort = null;
    activeProxyFrame = null;
    disposeHomeSwipes();
    biliMode?.dispose();
    biliMode = null;
    readerLifecycle.dispose();

    const tab = activeTab();
    const entry = activeEntry();
    if (onHome || !tab || !entry) {
      onHome = true;
      renderHome();
      persistSession();
      return;
    }

    setStatus('');
    rememberScroll();
    content.scrollTop = 0;
    lastScrollTop = 0;

    // 1. Local Tavern or optional Termux view -> direct iframe
    if ((tavernHome && entry.url === tavernHome.href) || (localAndroid && entry.url === TERMUX_VIEW)) {
      syncChrome();
      mountEmbedFrame(entry.url, {allowSameOrigin: true});
      persistSession();
      return;
    }

    // 2. Local or same-origin services stay direct (never bypass sandbox for /proxy/browse). Public sites can opt into raw embed mode.
    const parsedEntryUrl = !entry.query ? new URL(entry.url) : null;
    const isLocalEntry = Boolean(parsedEntryUrl && (
      localHost(parsedEntryUrl.hostname)
      || (parsedEntryUrl.origin === win.location.origin && !parsedEntryUrl.pathname.includes('/proxy/browse'))
    ));
    if (isLocalEntry || (!entry.query && tab.mode === 'embed')) {
      syncChrome();
      mountEmbedFrame(entry.url);
      persistSession();
      return;
    }

    // 2b. Companion Web Browse Proxy mode (full original webpage via companion, bypassing X-Frame-Options)
    if (!entry.query && tab.mode === 'proxy') {
      if (!companionSnap) await healthReady;
      if (seq !== loadSeq || view.disposed) return;
      if (hasBrowseProxy()) {
        syncChrome();
        mountProxyFrame(entry, tab);
        persistSession();
        return;
      }
      tab.mode = 'smart';
    }

    // 3. Cached result on Back/Forward navigation without network re-fetch
    if (!forceRefresh && tab.cache && tab.cache.forIndex === tab.index) {
      syncChrome();
      if (tab.cache.kind === 'search') {
        renderSearchView(content, tab.cache.data, {
          onOpen: (url, title) => navigateInTab({url, title}),
          onNewTab: (url, title) => { openInNewTab({url, title}, {background: true}); ctx.notify('已在后台新建标签页'); },
        });
      } else if (tab.cache.kind === 'doc') {
        renderDocumentView(ctx, content, tab.cache.data, {
          lifecycle: readerLifecycle,
          desktop: tab.desktop,
          onNavigate: url => navigateInTab({url}),
          onNewTab: url => { openInNewTab({url}, {background: true}); ctx.notify('已在后台新建标签页'); },
          onShare: () => shareCurrentPage(),
          onSwitchEmbed: () => { tab.mode = hasBrowseProxy() ? 'proxy' : 'embed'; loadActiveTab(); },
          onFullVideo: () => setFull(true, true),
        });
      }
      restoreScroll(entry);
      persistSession();
      return;
    }

    // 4. Live Search or Smart Webpage Fetch
    const controller = new AbortController();
    loadingAbort = controller;
    syncChrome();
    content.innerHTML = `<div class="browser-reader"><p class="hint">${esc(entry.query ? `正在搜索「${entry.query}」…` : '正在读取网页内容…')}</p></div>`;

    try {
      await healthReady;
      if (seq !== loadSeq || view.disposed || controller.signal.aborted) return;
      if (!entry.query && prefs.preferProxy && tab.mode === 'smart' && hasBrowseProxy() && !detectMediaEmbed(entry.url)) {
        loadingAbort = null;
        tab.mode = 'proxy';
        syncChrome();
        mountProxyFrame(entry, tab);
        persistSession();
        return;
      }
      if (entry.query) {
        const data = await api.searchWeb(entry.query, {signal: controller.signal});
        if (seq !== loadSeq || view.disposed) return;
        loadingAbort = null;
        entry.title = `${entry.query} - 搜索`;
        entry.site = '搜索';
        tab.cache = {forIndex: tab.index, kind: 'search', data};
        syncChrome();
        renderSearchView(content, data, {
          onOpen: (url, title) => navigateInTab({url, title}),
          onNewTab: (url, title) => { openInNewTab({url, title}, {background: true}); ctx.notify('已在后台新建标签页'); },
        });
        restoreScroll(entry);
        persistSession();
        return;
      }

      // Video URL fast-path: even if metadata fetch fails, we can still play the video embed!
      const mediaHint = detectMediaEmbed(entry.url);
      let parsed = null;
      try {
        parsed = await api.visitWeb(entry.url, {signal: controller.signal, withTranscript: Boolean(mediaHint?.kind === 'youtube')});
      } catch (fetchErr) {
        if (controller.signal.aborted) throw fetchErr;
        if (mediaHint) {
          parsed = {
            url: entry.url,
            title: entry.title || `${mediaHint.siteName} 视频 (${mediaHint.videoId})`,
            site: mediaHint.siteName,
            author: '',
            summary: '',
            cover: '',
            icon: '',
            media: mediaHint,
            mediaKind: 'video',
            blocks: [],
            plainText: '',
          };
        } else {
          throw fetchErr;
        }
      }

      if (seq !== loadSeq || view.disposed) return;
      loadingAbort = null;
      entry.title = parsed.title || entry.title || new URL(entry.url).hostname;
      entry.site = parsed.site || new URL(entry.url).hostname.replace(/^www\./i, '');
      entry.icon = parsed.icon || '';
      tab.cache = {forIndex: tab.index, kind: 'doc', data: parsed};
      saveRecentItem({url: parsed.url || entry.url, title: entry.title, site: entry.site, icon: entry.icon});
      syncChrome();
      renderDocumentView(ctx, content, parsed, {
        lifecycle: readerLifecycle,
        desktop: tab.desktop,
        onNavigate: url => navigateInTab({url}),
        onNewTab: url => { openInNewTab({url}, {background: true}); ctx.notify('已在后台新建标签页'); },
        onShare: () => shareCurrentPage(),
        onSwitchEmbed: () => { tab.mode = hasBrowseProxy() ? 'proxy' : 'embed'; loadActiveTab(); },
        onFullVideo: () => setFull(true, true),
      });
      restoreScroll(entry);
      persistSession();
    } catch (error) {
      if (seq !== loadSeq || view.disposed) return;
      loadingAbort = null;
      syncChrome();
      if (controller.signal.aborted) {
        setStatus('已停止加载');
        return;
      }
      const proxyAvail = !entry.query && hasBrowseProxy();
      content.innerHTML = `<div class="browser-reader">
        <div class="browser-empty-card">
          <p><strong>未能直接读取该页面</strong></p>
          <p style="margin-top:6px">${esc(error.message || '目标网站限制了内置访问。')}</p>
          <div class="browser-inline-actions">
            ${proxyAvail ? btn('err-proxy', '伴侣原网页打开', 'primary small') : ''}
            ${btn('err-retry', icon('refresh') + '重试', proxyAvail ? 'secondary small' : 'primary small')}
            ${!entry.query ? btn('err-embed', '尝试直连内嵌', 'secondary small') : ''}
            <a class="secondary small" href="${esc(entry.url)}" target="_blank" rel="noopener noreferrer">${icon('share')}外部浏览器打开</a>
          </div>
        </div>
      </div>`;
      content.onclick = e => {
        if (e.target.closest('[data-action=err-proxy]')) { tab.mode = 'proxy'; loadActiveTab(); }
        else if (e.target.closest('[data-action=err-retry]')) loadActiveTab({forceRefresh: true});
        else if (e.target.closest('[data-action=err-embed]')) { tab.mode = 'embed'; loadActiveTab(); }
      };
    }
  }

  function navigateInTab(rawEntry, {mode = null} = {}) {
    const entry = {
      url: rawEntry.url,
      ...(rawEntry.query ? {query: rawEntry.query} : {}),
      title: rawEntry.title || rawEntry.query || new URL(rawEntry.url).hostname.replace(/^www\./i, ''),
      site: new URL(rawEntry.url).hostname.replace(/^www\./i, ''),
    };
    const nextMode = mode || 'smart';
    let tab = activeTab();
    if (!tab) {
      tab = createBlankTab(entry, nextMode);
      tabs.push(tab);
      activeTabId = tab.id;
    } else {
      const cur = activeEntry();
      if (!cur || cur.url !== entry.url || cur.query !== entry.query) {
        tab.entries.splice(tab.index + 1, Infinity, entry);
        if (tab.entries.length > 25) tab.entries.shift();
        tab.index = tab.entries.length - 1;
      }
      tab.mode = nextMode;
      tab.cache = null;
    }
    onHome = false;
    if (!entry.query && entry.url !== TERMUX_VIEW) saveRecentItem(entry);
    loadActiveTab({forceRefresh: true});
  }

  function openInNewTab(rawEntry, {background = false} = {}) {
    const entry = rawEntry ? {
      url: rawEntry.url,
      ...(rawEntry.query ? {query: rawEntry.query} : {}),
      title: rawEntry.title || rawEntry.query || new URL(rawEntry.url).hostname.replace(/^www\./i, ''),
      site: new URL(rawEntry.url).hostname.replace(/^www\./i, ''),
    } : null;
    if (tabs.length >= MAX_TABS) tabs.shift();
    const tab = createBlankTab(entry);
    tabs.push(tab);
    if (!background) {
      activeTabId = tab.id;
      onHome = !entry;
      if (entry) loadActiveTab({forceRefresh: true});
      else renderHome();
    } else {
      syncChrome();
      persistSession();
    }
  }

  function currentPagePayload() {
    const tab = activeTab();
    const entry = activeEntry();
    if (!tab || !entry) return null;
    let selection = '';
    try { selection = String(win.getSelection?.() || '').trim().slice(0, 600); } catch {}
    if (tab.cache?.kind === 'doc' && tab.cache.forIndex === tab.index) {
      return {...tab.cache.data, selection};
    }
    return {
      url: entry.url,
      title: entry.title || entry.query || '',
      site: entry.site || '',
      summary: '',
      plainText: '',
      selection,
    };
  }

  async function shareCurrentPage() {
    const info = currentPagePayload();
    if (!info?.url || info.url === TERMUX_VIEW) {
      ctx.notify('请先打开一个要分享的网页或视频', {error: true});
      return;
    }
    await openShareWebSheet(ctx, info);
  }

  function toggleBookmarkCurrent() {
    const info = currentPagePayload();
    if (!info?.url || info.url === TERMUX_VIEW) return;
    const clean = sanitizeShareUrl(info.url);
    if (!clean) return;
    const idx = bookmarks.findIndex(b => b.url === clean);
    if (idx >= 0) {
      bookmarks.splice(idx, 1);
      saveBookmarks();
      ctx.notify('已取消收藏');
    } else {
      const host = new URL(clean).hostname.replace(/^www\./i, '');
      bookmarks.unshift({
        url: clean,
        title: (info.title || host).slice(0, 120),
        site: info.site || host,
        icon: info.icon || '',
      });
      bookmarks = bookmarks.slice(0, MAX_BOOKMARKS);
      saveBookmarks();
      ctx.notify('已加入书签收藏');
    }
  }

  function openTabsSheet() {
    const renderTabsHtml = () => {
      if (!tabs.length) return '<p class="hint">当前没有打开的标签页。</p>';
      return `<div class="browser-tabs-list">${tabs.map(t => {
        const e = t.entries[t.index] || {title: '新标签页', site: '空白页'};
        const active = !onHome && t.id === activeTabId;
        return `<div class="browser-tab-item${active ? ' is-active' : ''}">
          <button type="button" class="browser-tab-pick" data-tab-pick="${esc(t.id)}">
            ${siteIconHtml(e.icon)}
            <span class="browser-site-text">
              <strong>${esc(e.title || e.query || '新标签页')}</strong>
              <small>${esc(e.site || e.url || '')}</small>
            </span>
          </button>
          <button type="button" class="browser-icon browser-tab-close" data-tab-close="${esc(t.id)}" aria-label="关闭标签页">${icon('close')}</button>
        </div>`;
      }).join('')}</div>
      ${tabs.length > 1 ? `<div class="actions" style="margin-top:12px">${btn('tabs-close-all', icon('trash') + '关闭全部标签页', 'danger')}</div>` : ''}`;
    };

    const d = ctx.dialog(`标签页 · ${tabs.length}`, `<div data-tabs-box>${renderTabsHtml()}</div>`, {add: '新建标签页'});
    d.overlay.addEventListener('click', e => {
      if (!e.target.closest('[data-sheet-add]')) return;
      d.close();
      onHome = true;
      renderHome();
      win.setTimeout(() => address.focus(), 60);
    });
    d.body.addEventListener('click', async e => {
      const pick = e.target.closest('[data-tab-pick]');
      if (pick) {
        activeTabId = pick.dataset.tabPick;
        const t = activeTab();
        d.close();
        if (t && t.index >= 0) { onHome = false; loadActiveTab(); }
        else { onHome = true; renderHome(); }
        return;
      }
      const closeBtn = e.target.closest('[data-tab-close]');
      if (closeBtn) {
        const id = closeBtn.dataset.tabClose;
        tabs = tabs.filter(t => t.id !== id);
        if (!tabs.length) {
          activeTabId = '';
          onHome = true;
          d.close();
          renderHome();
          persistSession();
          return;
        }
        if (activeTabId === id) activeTabId = tabs.at(-1).id;
        d.body.querySelector('[data-tabs-box]').innerHTML = renderTabsHtml();
        syncChrome();
        if (!onHome) loadActiveTab();
        persistSession();
        return;
      }
      if (e.target.closest('[data-action=tabs-close-all]')) {
        if (!await ctx.confirm('关闭全部标签页？', `将关闭当前打开的 ${tabs.length} 个标签页并返回首页。`, {over: true})) return;
        tabs = [];
        activeTabId = '';
        onHome = true;
        d.close();
        renderHome();
        persistSession();
      }
    });
  }

  function openBrowserSettingsSheet() {
    const d = ctx.dialog('浏览器设置', '');
    const paint = () => {
      if (!d.live) return;
      d.body.innerHTML = `<div class="group pad">
        ${toggle('br-autohide', '滚动时自动收起工具栏', prefs.autoHide !== false, '向下阅读网页时自动隐藏顶部地址栏和底部导航栏，向上滑动立即恢复。')}
        ${toggle('br-prefer-proxy', '优先用伴侣原网页打开网页', prefs.preferProxy === true, '连接伴侣后端后，打开公开网站优先直接显示原网页排版；未连接伴侣时自动回到智能阅读。')}
        ${localAndroid ? toggle('br-termux', '在首页显示本机 Termux Firefox 入口', prefs.showTermux === true, '供已在 Termux 启动本机 6089 远程画面的进阶场景连接使用；平时无需开启。') : ''}
        <button type="button" class="list-row" data-action="br-web-search">
          ${icon('browser')}
          <span><strong>角色联网搜索设置</strong><small>设置私聊/群聊中角色是否可主动联网查资料</small></span>
          ${icon('next')}
        </button>
      </div>`;
    };
    paint();
    d.body.addEventListener('change', e => {
      const f = e.target.dataset.field;
      if (f === 'br-autohide') { prefs.autoHide = e.target.checked; savePrefs(); }
      if (f === 'br-prefer-proxy') { prefs.preferProxy = e.target.checked; savePrefs(); }
      if (f === 'br-termux') { prefs.showTermux = e.target.checked; savePrefs(); if (onHome) renderHome(); }
    });
    d.body.addEventListener('click', e => {
      if (e.target.closest('[data-action=br-web-search]')) {
        openWebSearchSettings(ctx, {over: true});
      }
    });
  }

  function openHistoryAndBookmarksSheet(tab = 'bookmarks') {
    let kind = tab;
    const d = ctx.dialog('书签与历史', '');
    const paint = () => {
      if (!d.live) return;
      const list = kind === 'bookmarks' ? bookmarks : recent;
      d.body.innerHTML = `<div class="segmented" style="margin-bottom:10px">
        <button type="button" data-kind="bookmarks" aria-pressed="${kind === 'bookmarks'}">书签（${bookmarks.length}）</button>
        <button type="button" data-kind="recent" aria-pressed="${kind === 'recent'}">历史（${recent.length}）</button>
      </div>
      ${list.length
        ? `<div class="group">${list.map((item, i) => `<button type="button" class="browser-site-row" data-pick-idx="${i}">${siteIconHtml(item.icon)}<span class="browser-site-text"><strong>${esc(item.title)}</strong><small>${esc(item.site)}</small></span></button>`).join('')}</div>`
        : `<p class="hint">${kind === 'bookmarks' ? '还没有收藏书签。浏览网页时点「⋯ → 加入书签」即可收藏。' : '还没有浏览记录。'}</p>`}`;
    };
    paint();
    d.body.addEventListener('click', e => {
      const kBtn = e.target.closest('[data-kind]');
      if (kBtn) { kind = kBtn.dataset.kind; paint(); return; }
      const pick = e.target.closest('[data-pick-idx]');
      if (pick) {
        const item = (kind === 'bookmarks' ? bookmarks : recent)[Number(pick.dataset.pickIdx)];
        if (item) { d.close(); navigateInTab(item); }
      }
    });
  }

  async function showHomeMoreMenu() {
    const picked = await menu(ctx, '浏览器', [
      {key: 'new-tab', label: '新建标签页', icon: 'add'},
      {key: 'bookmarks', label: '书签与历史', icon: 'bookmark'},
      {key: 'web-search', label: '角色联网搜索', icon: 'search', note: '设置聊天时角色如何查资料'},
      {key: 'settings', label: '浏览器设置', icon: 'settings'},
    ]);
    if (picked === 'new-tab') address.focus();
    else if (picked === 'bookmarks') openHistoryAndBookmarksSheet('bookmarks');
    else if (picked === 'web-search') openWebSearchSettings(ctx);
    else if (picked === 'settings') openBrowserSettingsSheet();
  }

  async function showPageMoreMenu() {
    const tab = activeTab();
    const entry = activeEntry();
    if (!tab || !entry) return showHomeMoreMenu();
    const cleanUrl = sanitizeShareUrl(entry.url);
    const starred = isBookmarked(cleanUrl);
    const target = new URL(entry.url);
    const local = localHost(target.hostname);
    const isFrame = local || tab.mode === 'embed' || tab.mode === 'proxy';
    const proxyReady = !local && !entry.query && entry.url !== TERMUX_VIEW && hasBrowseProxy();
    const picked = await menu(ctx, entry.title || '网页菜单', [
      !entry.query && entry.url !== TERMUX_VIEW && {key: 'share', label: '分享给角色', icon: 'share', note: '发到私聊或群聊一起看'},
      !entry.query && cleanUrl && {key: 'bookmark', label: starred ? '取消书签收藏' : '加入书签收藏', icon: 'bookmark'},
      {key: 'refresh', label: '刷新页面', icon: 'refresh'},
      local && target.protocol === 'https:' && target.port && {key: 'use-http', label: '改用 HTTP 打开', note: '仅适用于可信的本地 HTTP 服务', icon: 'browser'},
      proxyReady && tab.mode !== 'proxy' && {
        key: 'mode-proxy',
        label: '切换伴侣原网页视图',
        icon: 'browser',
        note: '绕过网站禁止嵌入限制，保留原站排版',
      },
      !local && !entry.query && entry.url !== TERMUX_VIEW && tab.mode !== 'smart' && {
        key: 'mode-smart',
        label: '切换智能阅读视图',
        icon: 'eye',
        note: '防白屏提取正文与视频',
      },
      !local && !entry.query && entry.url !== TERMUX_VIEW && tab.mode !== 'embed' && {
        key: 'mode-embed',
        label: '尝试直连内嵌网页',
        icon: 'eye',
        note: '直接用 iframe 嵌入原网页',
      },
      !isFrame && {key: 'find', label: '页内查找', icon: 'search'},
      !entry.query && (!isFrame || tab.mode === 'proxy') && {
        key: 'desktop',
        label: tab.desktop ? '切换手机版排版' : (tab.mode === 'proxy' ? '切换电脑版页面' : '切换宽版阅读排版'),
        icon: 'board',
      },
      {key: 'immersive', label: immersive ? '显示工具栏' : '隐藏工具栏（沉浸）', icon: 'expand'},
      {key: 'fullscreen', label: full ? '退出全屏' : '全屏浏览', icon: 'expand'},
      {key: 'bookmarks', label: '书签与历史', icon: 'clock'},
      entry.url && entry.url !== TERMUX_VIEW && {key: 'copy', label: '复制网页链接', icon: 'copy'},
      entry.url && entry.url !== TERMUX_VIEW && {key: 'external', label: '外部浏览器打开', icon: 'share'},
      {key: 'settings', label: '浏览器设置', icon: 'settings'},
    ]);
    switch (picked) {
      case 'share': await shareCurrentPage(); break;
      case 'bookmark': toggleBookmarkCurrent(); break;
      case 'refresh': await loadActiveTab({forceRefresh: true}); break;
      case 'use-http': target.protocol = 'http:'; navigateInTab({url: target.href}); break;
      case 'mode-proxy': tab.mode = 'proxy'; await loadActiveTab(); break;
      case 'mode-smart': tab.mode = 'smart'; await loadActiveTab(); break;
      case 'mode-embed': tab.mode = 'embed'; await loadActiveTab(); break;
      case 'find':
        findBar.hidden = false;
        findInput.value = '';
        findCount.textContent = '';
        findInput.focus();
        break;
      case 'desktop': tab.desktop = !tab.desktop; await loadActiveTab(); break;
      case 'immersive': setImmersive(!immersive); break;
      case 'fullscreen': setFull(!full, Boolean(tab.cache?.data?.media)); break;
      case 'bookmarks': openHistoryAndBookmarksSheet('bookmarks'); break;
      case 'copy': ctx.notify(await copyText(win, entry.url) ? '链接已复制' : '复制失败，请手动复制'); break;
      case 'external': win.open?.(entry.url, '_blank', 'noopener,noreferrer'); break;
      case 'settings': openBrowserSettingsSheet(); break;
    }
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    const biliHit = extractBiliTarget(address.value);
    if (biliHit && companionSnap?.connected && companionSnap.capabilities?.includes('bilibili')) {
      address.blur();
      enterBiliMode(biliHit);
      return;
    }
    const target = browserTarget(address.value, tavernHome);
    if (!target) {
      if (address.value.trim()) ctx.notify('请输入有效的网址或搜索词', {error: true});
      return;
    }
    address.blur();
    navigateInTab(target);
  });

  findInput.addEventListener('input', () => {
    const count = highlightInReader(content, findInput.value);
    findCount.textContent = findInput.value.trim() ? `${count} 处` : '';
  });

  function back() {
    if (biliMode) return biliMode.back();
    if (full) { setFull(false); return true; }
    if (!findBar.hidden) {
      findBar.hidden = true;
      highlightInReader(content, '');
      return true;
    }
    if (homeRecentSwipe?.chosen) { homeRecentSwipe.done(); return true; }
    if (homeBookmarkSwipe?.chosen) { homeBookmarkSwipe.done(); return true; }
    if (onHome) return false;
    if (immersive) setImmersive(false);
    const tab = activeTab();
    if (tab && tab.index > 0) {
      tab.index--;
      tab.cache = null;
      loadActiveTab();
      return true;
    }
    onHome = true;
    renderHome();
    persistSession();
    return true;
  }

  view.on('click', '[data-quick-site]', el => {
    const item = quickSites[Number(el.dataset.quickSite)];
    if (item) navigateInTab(item);
  });

  view.on('click', '[data-status-act]', el => {
    const tab = activeTab();
    const entry = activeEntry();
    if (!tab || !entry) return;
    switch (el.dataset.statusAct) {
      case 'to-http': {
        try {
          const u = new URL(entry.url);
          u.protocol = 'http:';
          navigateInTab({url: u.href});
        } catch {}
        break;
      }
      case 'to-proxy':
        tab.mode = 'proxy';
        loadActiveTab();
        break;
      case 'to-smart':
        tab.mode = 'smart';
        loadActiveTab();
        break;
      case 'to-embed':
        tab.mode = 'embed';
        loadActiveTab();
        break;
    }
  });

  view.on('click', '[data-recent]', el => {
    const item = recent[Number(el.dataset.recent)];
    if (item) navigateInTab(item);
  });

  view.on('click', '[data-bookmark]', el => {
    const item = bookmarks[Number(el.dataset.bookmark)];
    if (item) navigateInTab(item);
  });

  view.on('click', '[data-action]', async el => {
    switch (el.dataset.action) {
      case 'add-quick':
        editQuickSiteDialog(-1);
        break;
      case 'manage-quick':
        openQuickSitesManager();
        break;
      case 'clear-input':
        address.value = '';
        clearBtn.hidden = true;
        address.focus();
        break;
      case 'top-action':
        if (onHome) showHomeMoreMenu(el);
        else if (loadingAbort) { loadingAbort.abort(); loadingAbort = null; syncChrome(); }
        else loadActiveTab({forceRefresh: true});
        break;
      case 'close-find':
        findBar.hidden = true;
        highlightInReader(content, '');
        break;
      case 'open-bili':
        enterBiliMode();
        break;
      case 'resume-tab':
        if (activeTab()) { onHome = false; loadActiveTab(); }
        break;
      case 'open-termux':
        if (localAndroid) navigateInTab({url: TERMUX_VIEW, title: '本机 Firefox'});
        break;
      case 'clear-recent':
        if (await ctx.confirm('清空最近打开记录？', '书签收藏不会受影响。')) {
          recent = [];
          writeJson(legacyRecentKey, []);
          renderHome();
        }
        break;
      case 'back':
        back();
        break;
      case 'forward': {
        const tab = activeTab();
        if (tab && tab.index < tab.entries.length - 1) {
          tab.index++;
          tab.cache = null;
          loadActiveTab();
        }
        break;
      }
      case 'home':
        loadingAbort?.abort();
        loadingAbort = null;
        onHome = true;
        renderHome();
        persistSession();
        break;
      case 'tabs':
        openTabsSheet();
        break;
      case 'more-browser':
        showPageMoreMenu(el);
        break;
      case 'restore-bars':
        if (full) setFull(false);
        else setImmersive(false);
        break;
    }
  });

  view.openUrl = (url, title = '') => {
    const valid = webAddress(url);
    if (!valid) return;
    const existing = tabs.find(t => t.entries[t.index]?.url === valid.href);
    if (existing) {
      activeTabId = existing.id;
      onHome = false;
      loadActiveTab();
      return;
    }
    openInNewTab({url: valid.href, title}, {background: false});
  };

  view.back = back;
  view.leave = () => {
    fullGeneration++;
    if (full) setFull(false);
    if (immersive) setImmersive(false);
    biliMode?.exitFullscreen?.();
  };
  const baseDispose = view.dispose;
  view.dispose = () => {
    view.leave();
    loadingAbort?.abort();
    loadingAbort = null;
    activeProxyFrame = null;
    win.removeEventListener('message', onProxyMessage);
    doc.removeEventListener('fullscreenchange', onFullscreenChange);
    disposeHomeSwipes();
    biliMode?.dispose();
    biliMode = null;
    readerLifecycle.dispose();
    content.replaceChildren();
    baseDispose();
  };

  if (onHome || !activeTab()) renderHome();
  else loadActiveTab();

  return view;
}

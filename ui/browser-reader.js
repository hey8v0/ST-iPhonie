// Renders search result lists, Smart Reader pages, and audio-capable video embeds inside the Phone Browser.
import {btn, esc} from './common.js';
import {icon} from './icons.js';

export function createReaderLifecycle(win) {
  const urls = new Set();
  return {
    track(blob) {
      if (!blob || typeof win?.URL?.createObjectURL !== 'function') return '';
      const u = win.URL.createObjectURL(blob);
      urls.add(u);
      return u;
    },
    dispose() {
      for (const u of urls) {
        try { win?.URL?.revokeObjectURL?.(u); } catch {}
      }
      urls.clear();
    },
  };
}

function renderRuns(runs = []) {
  return runs.map(run => {
    const body = esc(run.text || '').replace(/\n/g, '<br>');
    if (!run.href) return body;
    return `<a href="${esc(run.href)}" data-reader-link="${esc(run.href)}">${body}</a>`;
  }).join('');
}

export function renderSearchView(container, searchData, {onOpen, onNewTab, onExternalUrl} = {}) {
  const {query = '', source = '', results = []} = searchData || {};
  const externalSearch = 'https://www.bing.com/search?q=' + encodeURIComponent(query);
  if (!results.length) {
    container.innerHTML = `<div class="browser-reader browser-search-view">
      <div class="browser-search-head">
        <span>搜索：<strong>${esc(query)}</strong></span>
      </div>
      <div class="browser-empty-card">
        <p>暂时没有搜到公开网页结果，可能受到网络或搜索引擎频率限制。</p>
        <div class="browser-inline-actions">
          <a class="secondary" href="${esc(externalSearch)}" target="_blank" rel="noopener noreferrer">${icon('share')}用系统浏览器搜索</a>
        </div>
      </div>
    </div>`;
    return;
  }

  const cards = results.map((item, idx) => `<article class="browser-result-card">
    <button type="button" class="browser-result-main" data-result-index="${idx}">
      <span class="browser-result-site">${icon('browser')}<span>${esc(item.site || '')}</span></span>
      <strong class="browser-result-title">${esc(item.title || item.url)}</strong>
      ${item.summary ? `<p class="browser-result-snippet">${esc(item.summary)}</p>` : ''}
    </button>
    <button type="button" class="browser-icon browser-result-tab" data-result-newtab="${idx}" aria-label="在新标签页打开" title="在新标签页打开">${icon('add')}</button>
  </article>`).join('');

  container.innerHTML = `<div class="browser-reader browser-search-view">
    <div class="browser-search-head">
      <span>「${esc(query)}」的搜索结果 · ${results.length} 条${source && source !== 'auto' ? `（${esc(source)}）` : ''}</span>
      <a class="browser-mini-link" href="${esc(externalSearch)}" target="_blank" rel="noopener noreferrer">外部搜索</a>
    </div>
    <div class="browser-result-list">${cards}</div>
  </div>`;

  container.onclick = e => {
    const newTabBtn = e.target.closest('[data-result-newtab]');
    if (newTabBtn) {
      const item = results[Number(newTabBtn.dataset.resultNewtab)];
      if (item) onNewTab?.(item.url, item.title);
      return;
    }
    const mainBtn = e.target.closest('[data-result-index]');
    if (mainBtn) {
      const item = results[Number(mainBtn.dataset.resultIndex)];
      if (item) onOpen?.(item.url, item.title);
      return;
    }
    const ext = e.target.closest('a[target="_blank"]');
    if (ext) onExternalUrl?.(ext.href);
  };
}

export function renderDocumentView(ctx, container, parsedDoc, {
  lifecycle,
  desktop = false,
  onNavigate,
  onNewTab,
  onShare,
  onSwitchEmbed,
  onFullVideo,
} = {}) {
  const {url, title, site, author, summary, cover, media, blocks = []} = parsedDoc;
  const isVideo = !!media;

  let bodyHtml = '';
  if (isVideo) {
    bodyHtml = `<div class="browser-video-stage">
      <div class="browser-video-frame-wrap">
        <iframe src="${esc(media.embedUrl)}" title="${esc(title)}" referrerpolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          allow="fullscreen *; autoplay" allowfullscreen></iframe>
      </div>
      <div class="browser-video-meta">
        <div class="browser-doc-byline">
          <span class="plate">${esc(site)}</span>
          ${author ? `<span>${esc(author)}</span>` : ''}
        </div>
        <h1 class="browser-doc-title">${esc(title)}</h1>
        ${summary ? `<p class="browser-video-desc">${esc(summary)}</p>` : ''}
        <div class="browser-inline-actions">
          ${btn('reader-share', icon('share') + '分享给角色', 'primary small')}
          ${btn('reader-video-full', icon('expand') + '全屏观看', 'secondary small')}
          <a class="secondary small" href="${esc(url)}" target="_blank" rel="noopener noreferrer">外部打开</a>
        </div>
      </div>
    </div>`;
  } else {
    const firstImg = blocks.find(b => b.type === 'img')?.src || '';
    const showCover = cover && cover !== firstImg;
    const contentBlocks = [];
    let listItems = [];
    const flushList = () => {
      if (!listItems.length) return;
      contentBlocks.push(`<ul>${listItems.join('')}</ul>`);
      listItems = [];
    };
    for (const block of blocks) {
      if (block.type === 'li') {
        listItems.push(`<li>${renderRuns(block.runs)}</li>`);
        continue;
      }
      flushList();
      if (block.type === 'h2') contentBlocks.push(`<h2>${esc(block.text)}</h2>`);
      else if (block.type === 'h3') contentBlocks.push(`<h3>${esc(block.text)}</h3>`);
      else if (block.type === 'quote') contentBlocks.push(`<blockquote>${esc(block.text)}</blockquote>`);
      else if (block.type === 'pre') contentBlocks.push(`<pre><code>${esc(block.text)}</code></pre>`);
      else if (block.type === 'img') {
        contentBlocks.push(`<figure class="browser-doc-figure"><img src="${esc(block.src)}" data-remote-src="${esc(block.src)}" alt="${esc(block.alt || '')}" loading="lazy">${block.alt ? `<figcaption>${esc(block.alt)}</figcaption>` : ''}</figure>`);
      } else if (block.type === 'p') {
        contentBlocks.push(`<p>${renderRuns(block.runs)}</p>`);
      }
    }
    flushList();

    const emptyNotice = !contentBlocks.length && !summary
      ? `<div class="browser-empty-card">
          <p>这个页面主要由动态脚本渲染，阅读视图未提取到静态正文。</p>
          <div class="browser-inline-actions">
            ${btn('reader-embed', '切换内嵌原网页', 'secondary small')}
            <a class="secondary small" href="${esc(url)}" target="_blank" rel="noopener noreferrer">外部浏览器打开</a>
          </div>
        </div>`
      : '';

    bodyHtml = `<article class="browser-article${desktop ? ' is-desktop' : ''}">
      <header class="browser-doc-head">
        <div class="browser-doc-byline">
          <span class="plate">${esc(site)}</span>
          ${author ? `<span>${esc(author)}</span>` : ''}
          <span class="browser-doc-tools">
            <button type="button" class="browser-mini-link" data-action="reader-embed">看原网页</button>
            <button type="button" class="browser-mini-link" data-action="reader-share">分享给角色</button>
          </span>
        </div>
        <h1 class="browser-doc-title">${esc(title)}</h1>
        ${summary && !contentBlocks.length ? `<p class="browser-doc-lead">${esc(summary)}</p>` : ''}
      </header>
      ${showCover ? `<figure class="browser-doc-figure"><img src="${esc(cover)}" data-remote-src="${esc(cover)}" alt="" loading="lazy"></figure>` : ''}
      <div class="browser-doc-body" data-reader-body>${contentBlocks.join('')}${emptyNotice}</div>
    </article>`;
  }

  container.innerHTML = `<div class="browser-reader">${bodyHtml}</div>`;

  // Hotlink-protected image fallback via SillyTavern's /api/search/visit (html: false).
  for (const img of container.querySelectorAll('img[data-remote-src]')) {
    img.addEventListener('error', async () => {
      if (img.dataset.retried) {
        img.closest('.browser-doc-figure')?.setAttribute('hidden', '');
        return;
      }
      img.dataset.retried = '1';
      const blob = await ctx.api.webAsset?.(img.dataset.remoteSrc).catch(() => null);
      if (!blob || !img.isConnected) {
        img.closest('.browser-doc-figure')?.setAttribute('hidden', '');
        return;
      }
      const objUrl = lifecycle?.track(blob);
      if (objUrl) img.src = objUrl;
    }, {once: true});
  }

  container.onclick = e => {
    const act = e.target.closest('[data-action]')?.dataset.action;
    if (act === 'reader-share') { e.preventDefault(); onShare?.(); return; }
    if (act === 'reader-embed') { e.preventDefault(); onSwitchEmbed?.(); return; }
    if (act === 'reader-video-full') { e.preventDefault(); onFullVideo?.(); return; }
    const link = e.target.closest('a[data-reader-link]');
    if (link) {
      e.preventDefault();
      const href = link.dataset.readerLink;
      if (!href) return;
      if (e.ctrlKey || e.metaKey) onNewTab?.(href);
      else onNavigate?.(href);
    }
  };
}

export function highlightInReader(container, keyword) {
  const root = container.querySelector('.browser-reader');
  if (!root) return 0;
  for (const old of root.querySelectorAll('mark.browser-find-hit')) {
    old.replaceWith(old.textContent || '');
  }
  root.normalize?.();
  const needle = String(keyword ?? '').trim().toLowerCase();
  if (!needle) return 0;
  let hits = 0;
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) {
    const p = node.parentElement;
    if (p && !p.closest('script,style,button')) textNodes.push(node);
  }
  for (const tNode of textNodes) {
    const val = tNode.nodeValue || '';
    const lower = val.toLowerCase();
    let idx = lower.indexOf(needle);
    if (idx < 0) continue;
    const frag = doc.createDocumentFragment();
    let last = 0;
    while (idx >= 0) {
      if (idx > last) frag.append(val.slice(last, idx));
      const mark = doc.createElement('mark');
      mark.className = 'browser-find-hit';
      mark.textContent = val.slice(idx, idx + needle.length);
      frag.append(mark);
      hits++;
      last = idx + needle.length;
      idx = lower.indexOf(needle, last);
    }
    if (last < val.length) frag.append(val.slice(last));
    tNode.replaceWith(frag);
  }
  const first = root.querySelector('mark.browser-find-hit');
  first?.scrollIntoView?.({block: 'center', behavior: 'smooth'});
  return hits;
}

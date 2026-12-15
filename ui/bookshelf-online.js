// Bookshelf Online Library & OPDS Catalog sheet powered by ST-iPhonie Companion.
// Built-in legal public-domain catalogs (Project Gutenberg & Chinese Wikisource) + generic OPDS 1.2/2.0 (Calibre-Web, Komga, Kavita, NAS).
import { btn, esc, field, input, toggle } from './common.js';
import { icon } from './icons.js';
import { openCompanionSheet } from './companion-settings.js';

const OPDS_KEY = 'stip-bookshelf-opds-url';

export function openOnlineBooksSheet(ctx, { onImportFile }) {
  const { api, win } = ctx;
  const d = ctx.dialog('在线书库 · 公版与 OPDS', '');
  let tab = 'public'; // 'public' | 'opds'
  let health = null;
  let query = '';
  let items = [];
  let opdsUrl = '';
  try { opdsUrl = win.localStorage.getItem(OPDS_KEY) || ''; } catch {}
  let opdsBooks = [];
  let opdsNav = [];
  let allowLocal = false;
  let busy = false;
  let note = '';

  function paint() {
    if (!d.live) return;
    if (!health) {
      d.body.innerHTML = '<div class="group pad"><p class="hint">正在连接伴侣后端…</p></div>';
      return;
    }
    if (!health.connected || !health.capabilities?.includes('books')) {
      d.body.innerHTML = `<div class="group pad">
        <p class="hint" style="margin:0 0 10px">在线书库需要安装可选的「伴侣后端」来抓取公版名著或连接你的 OPDS / Calibre / Komga 书库。</p>
        <div class="actions" style="justify-content:flex-start">
          ${btn('ob-setup', icon('chain') + '查看伴侣后端安装', 'primary small')}
          ${btn('ob-retry', icon('refresh') + '重新检测', 'secondary small')}
        </div>
      </div>`;
      return;
    }

    const seg = `<div class="segmented" style="margin:0 0 10px" role="tablist">
      <button type="button" data-action="ob-tab" data-tab="public" aria-pressed="${tab === 'public'}">公版免费书库</button>
      <button type="button" data-action="ob-tab" data-tab="opds" aria-pressed="${tab === 'opds'}">OPDS / 自建书源</button>
    </div>`;

    if (tab === 'public') {
      const listHtml = busy
        ? '<p class="hint" style="padding:12px 4px">正在搜索公版书库…</p>'
        : note
          ? `<p class="hint" style="padding:12px 4px">${esc(note)}</p>`
          : items.map((b, i) => `<div class="list-row" style="align-items:flex-start;gap:10px">
              <div style="flex:1;min-width:0">
                <strong style="display:block;font-size:14px">${esc(b.title)}</strong>
                <small style="display:block;color:var(--ink2);margin-top:2px">${esc(b.author || '未知')} · ${esc(b.sourceLabel || '')}</small>
                ${b.summary ? `<small style="display:block;color:var(--ink2);margin-top:2px">${esc(b.summary.slice(0, 90))}</small>` : ''}
              </div>
              <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">
                ${(b.formats || []).slice(0, 2).map((f, fi) => btn('ob-dl', `导入 ${f.ext.toUpperCase()}`, 'primary small', `data-i="${i}" data-fi="${fi}"`)).join('')}
              </div>
            </div>`).join('');

      d.body.innerHTML = seg + `<div class="group pad">
        <form data-ob-search style="display:flex;gap:6px;align-items:center">
          <input type="search" data-field="ob-q" value="${esc(query)}" placeholder="搜公版书（如 红楼梦、Sherlock Holmes、Pride）" style="flex:1;min-width:0;min-height:38px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:var(--card2);color:var(--ink)">
          <button type="submit" class="primary small" data-action="ob-go"${busy ? ' disabled' : ''}>${icon('search')}${busy ? '搜索中…' : '搜索'}</button>
        </form>
        <p class="hint" style="margin:6px 0 0">内置 Project Gutenberg（英文/多语种 EPUB）与中文维基文库（公版古籍/经典 TXT），下载后直接导入书架并可与角色共读。</p>
      </div>
      ${items.length || busy || note ? `<div class="group" style="margin-top:10px">${listHtml}</div>` : ''}`;
      return;
    }

    const navHtml = opdsNav.length
      ? `<div class="group" style="margin-top:10px">${opdsNav.map((n, i) => `<button type="button" class="list-row" data-action="ob-opds-nav" data-i="${i}"><span><strong>${esc(n.title)}</strong><small>分类目录</small></span>${icon('next')}</button>`).join('')}</div>`
      : '';
    const bookHtml = opdsBooks.length
      ? `<div class="group" style="margin-top:10px">${opdsBooks.map((b, i) => `<div class="list-row" style="align-items:flex-start;gap:10px">
          <div style="flex:1;min-width:0">
            <strong style="display:block;font-size:14px">${esc(b.title)}</strong>
            <small style="display:block;color:var(--ink2);margin-top:2px">${esc(b.author || 'OPDS')}</small>
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap">
            ${(b.formats || []).slice(0, 2).map((f, fi) => btn('ob-opds-dl', `导入 ${f.ext.toUpperCase()}`, 'primary small', `data-i="${i}" data-fi="${fi}"`)).join('')}
          </div>
        </div>`).join('')}</div>`
      : '';

    d.body.innerHTML = seg + `<div class="group pad">
      ${field('OPDS 书库地址（支持 Calibre-Web / Komga / Kavita / 标准 OPDS 1.2/2.0）', input('ob-opds-url', opdsUrl, 'url', 'placeholder="例如 https://standardebooks.org/feeds/opds 或 http://192.168.1.5:8083/opds"'))}
      ${toggle('ob-local', '允许访问局域网 / 本机自建书库', allowLocal, '访问局域网或本机运行的 NAS、Calibre-Web、Komga、Kavita 等 OPDS 书库时打开。')}
      <div class="actions" style="justify-content:flex-start;margin-top:8px">
        ${btn('ob-opds-load', busy ? '读取中…' : '读取书库目录', 'primary small', busy ? 'disabled' : '')}
        ${btn('ob-opds-sample', '试用 Standard Ebooks', 'secondary small')}
      </div>
      ${note ? `<p class="hint" style="margin:8px 0 0">${esc(note)}</p>` : ''}
    </div>${navHtml}${bookHtml}`;
  }

  async function doSearch() {
    if (busy) return;
    const raw = d.body.querySelector('[data-field=ob-q]')?.value;
    if (typeof raw === 'string') query = raw;
    if (!query.trim()) { ctx.notify('请先输入书名或作者', { error: true }); return; }
    busy = true; note = ''; items = []; paint();
    try {
      const res = await api.companionRequest('/books/search', { params: { q: query.trim() }, timeoutMs: 20000 });
      items = Array.isArray(res?.items) ? res.items : [];
      const errs = Array.isArray(res?.errors) ? res.errors : [];
      if (!items.length) {
        note = errs.length >= 2
          ? '暂时连不上海外公版书库（网络超时或受限），可切换到「OPDS / 自建书源」接入本地 Calibre / Komga。'
          : '没有找到匹配的公版书籍，可以换个关键词或在 OPDS 页接入自己的书库。';
      }
    } catch (err) {
      note = err.message || '搜索失败';
    } finally { busy = false; paint(); }
  }

  async function loadOpds(targetUrl) {
    const u = String(targetUrl || '').trim();
    if (!u) { ctx.notify('请先填写 OPDS 地址', { error: true }); return; }
    opdsUrl = u;
    try { win.localStorage.setItem(OPDS_KEY, u); } catch {}
    busy = true; note = ''; paint();
    try {
      const res = await api.companionRequest('/books/opds', { method: 'POST', body: { url: u, allowLocal } });
      opdsBooks = Array.isArray(res?.books) ? res.books : [];
      opdsNav = Array.isArray(res?.nav) ? res.nav : [];
      if (!opdsBooks.length && !opdsNav.length) note = '未在该 OPDS 目录下解析出书籍或子目录。';
    } catch (err) {
      note = err.message || '读取 OPDS 失败';
    } finally { busy = false; paint(); }
  }

  async function downloadAndImport(book, fmt, localOk = false) {
    ctx.notify(`正在下载《${book.title}》…`);
    try {
      const blob = await api.companionRequest('/books/download', {
        method: 'POST',
        body: { url: fmt.url, kind: fmt.kind || '', allowLocal: localOk },
        responseType: 'blob',
        timeoutMs: 35000,
      });
      const safeTitle = String(book.title || 'book').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
      const ext = fmt.ext || 'epub';
      const file = new win.File([blob], `${safeTitle}.${ext}`, { type: fmt.mime || blob.type || 'application/octet-stream' });
      d.close();
      await onImportFile(file);
    } catch (err) {
      ctx.notify(err.message || '下载书籍失败', { error: true });
    }
  }

  d.body.addEventListener('submit', e => {
    if (!e.target.closest('[data-ob-search]')) return;
    e.preventDefault();
    query = d.body.querySelector('[data-field=ob-q]')?.value || '';
    doSearch();
  });

  d.body.addEventListener('change', e => {
    if (e.target.dataset.field === 'ob-local') allowLocal = e.target.checked;
  });

  d.body.addEventListener('click', async e => {
    const btnEl = e.target.closest('[data-action]');
    if (!btnEl) return;
    const act = btnEl.dataset.action;
    if (act === 'ob-setup') openCompanionSheet(ctx, { over: true, onChanged: h => { health = h; paint(); } });
    else if (act === 'ob-go') { e.preventDefault(); await doSearch(); }
    else if (act === 'ob-retry') { health = await api.companionHealth({ force: true }).catch(() => ({ connected: false })); paint(); }
    else if (act === 'ob-tab') { tab = btnEl.dataset.tab || 'public'; note = ''; paint(); }
    else if (act === 'ob-dl') {
      const b = items[Number(btnEl.dataset.i)];
      const f = b?.formats?.[Number(btnEl.dataset.fi)];
      if (b && f) await downloadAndImport(b, f, false);
    } else if (act === 'ob-opds-load') {
      const u = d.body.querySelector('[data-field=ob-opds-url]')?.value || opdsUrl;
      await loadOpds(u);
    } else if (act === 'ob-opds-sample') {
      await loadOpds('https://standardebooks.org/feeds/opds');
    } else if (act === 'ob-opds-nav') {
      const n = opdsNav[Number(btnEl.dataset.i)];
      if (n?.url) await loadOpds(n.url);
    } else if (act === 'ob-opds-dl') {
      const b = opdsBooks[Number(btnEl.dataset.i)];
      const f = b?.formats?.[Number(btnEl.dataset.fi)];
      if (b && f) await downloadAndImport(b, f, allowLocal);
    }
  });

  paint();
  api.companionHealth({ force: false }).then(h => { health = h; paint(); }).catch(() => { health = { connected: false }; paint(); });
  return d;
}

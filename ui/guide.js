// Interactive in-phone tutorial & reference center (设置 → 关于 → 使用指南).
// Lazy-loaded on demand so phone startup stays completely unaffected.

import {esc, heading, groupTitle, help} from './common.js';
import {icon, glyph} from './icons.js';
import {GUIDE_TABS, QUICK_PATHS, APP_CATALOG, GESTURE_TIPS, FAQ_ITEMS} from './guide-data.js';

const STYLE_HREF = 'guide.css';

function ensureStyle(doc) {
  if (!doc?.head) return;
  if (doc.head.querySelector(`link[data-app-style="${STYLE_HREF}"]`)) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = STYLE_HREF;
  link.dataset.appStyle = STYLE_HREF;
  const before = doc.head.querySelector('link[href="skins.css"]');
  if (before) doc.head.insertBefore(link, before);
  else doc.head.append(link);
}

const norm = s => String(s || '').trim().toLowerCase();

function matchQuery(q, fields) {
  if (!q) return true;
  const parts = q.split(/\s+/).filter(Boolean);
  const hay = fields.filter(Boolean).join(' ').toLowerCase();
  return parts.every(p => hay.includes(p));
}

function actionPills(actions = []) {
  if (!actions?.length) return '';
  return `<div class="guide-actions">${actions.map(a => a.selfCheck
    ? `<button type="button" class="guide-go" data-action="guide-check">${icon('check')}<span>${esc(a.label)}</span></button>`
    : `<button type="button" class="guide-go" data-action="guide-open" data-target="${esc(a.app)}"><span>${esc(a.label)}</span>${icon('next')}</button>`
  ).join('')}</div>`;
}

function renderRouteCard(r) {
  return `<article class="guide-route">
    <div class="guide-route-top">
      <span class="guide-badge-ico" aria-hidden="true">${icon(r.icon)}</span>
      <div class="guide-route-head">
        <span class="guide-eyebrow">${esc(r.badge)}</span>
        <strong>${esc(r.title)}</strong>
      </div>
    </div>
    <p class="guide-summary">${esc(r.summary)}</p>
    <ol class="guide-steps">${r.steps.map((st, idx) => `<li><span class="guide-step-num">${idx + 1}</span><span>${esc(st)}</span></li>`).join('')}</ol>
    ${actionPills(r.actions)}
  </article>`;
}

function renderAppRow(item, openByDefault = false) {
  return `<details class="guide-acc"${openByDefault ? ' open' : ''}>
    <summary>
      <span class="guide-acc-ico guide-app-glyph" aria-hidden="true">${glyph(item.app)}</span>
      <span class="guide-acc-title"><strong>${esc(item.name)}</strong><small>${esc(item.tagline)}</small></span>
      <span class="guide-acc-chev" aria-hidden="true">${icon('next')}</span>
    </summary>
    <div class="guide-acc-body">
      <p>${esc(item.how)}</p>
      ${item.tip ? `<div class="guide-tip-box"><strong>小技巧</strong>${esc(item.tip)}</div>` : ''}
      ${actionPills([{label: `打开${item.name}`, app: item.app}])}
    </div>
  </details>`;
}

function renderTipCard(t) {
  return `<article class="guide-tip-card">
    <div class="guide-tip-head">
      <span class="guide-acc-ico" aria-hidden="true">${icon(t.icon)}</span>
      <strong>${esc(t.title)}</strong>
    </div>
    <p>${esc(t.body)}</p>
    ${t.tag ? `<span class="guide-tag">${esc(t.tag)}</span>` : ''}
  </article>`;
}

function renderFaqRow(f, openByDefault = false) {
  return `<details class="guide-acc"${openByDefault ? ' open' : ''}>
    <summary>
      <span class="guide-faq-q">${esc(f.q)}</span>
      <span class="guide-acc-chev" aria-hidden="true">${icon('next')}</span>
    </summary>
    <div class="guide-faq-body">
      <p>${esc(f.a)}</p>
      ${actionPills(f.actions)}
    </div>
  </details>`;
}

export function guidePage({ctx, v, onSelfCheck}) {
  let left = true, tab = 'start', query = '';
  const live = fn => (...args) => { if (!left) return fn(...args); };

  function renderBody() {
    const q = norm(query);
    if (q) {
      const routes = QUICK_PATHS.filter(r => matchQuery(q, [r.badge, r.title, r.summary, r.keywords, ...r.steps]));
      const apps = APP_CATALOG.flatMap(g => g.items.filter(it => matchQuery(q, [g.group, it.name, it.tagline, it.how, it.tip])));
      const tips = GESTURE_TIPS.filter(t => matchQuery(q, [t.title, t.body, t.tag]));
      const faqs = FAQ_ITEMS.filter(f => matchQuery(q, [f.q, f.a, f.keywords]));
      const total = routes.length + apps.length + tips.length + faqs.length;
      if (!total) {
        return `<div class="guide-empty">
          <strong>没有找到「${esc(query.trim())}」相关内容</strong>
          <small>试试搜：配音、生图、ComfyUI、文字剧场、视觉小说、分支、串档、快捷键。</small>
          ${actionPills([{label: '清空搜索', app: '__clear__'}, {label: '运行一键自检', selfCheck: true}])}
        </div>`;
      }
      return `<div class="guide-search-meta"><span>共找到 <strong>${total}</strong> 条相关说明</span></div>`
        + (routes.length ? groupTitle('起步路线') + `<div class="guide-stack">${routes.map(renderRouteCard).join('')}</div>` : '')
        + (apps.length ? groupTitle('功能图鉴') + `<div class="guide-acc-list">${apps.map(it => renderAppRow(it, apps.length <= 3)).join('')}</div>` : '')
        + (tips.length ? groupTitle('手势与技巧') + `<div class="guide-stack">${tips.map(renderTipCard).join('')}</div>` : '')
        + (faqs.length ? groupTitle('排障与兼容') + `<div class="guide-acc-list">${faqs.map(f => renderFaqRow(f, faqs.length <= 3)).join('')}</div>` : '');
    }

    if (tab === 'start') {
      return `<div class="guide-stack">${QUICK_PATHS.map(renderRouteCard).join('')}</div>`;
    }
    if (tab === 'apps') {
      return APP_CATALOG.map(g => groupTitle(g.group)
        + `<p class="guide-group-note">${esc(g.desc)}</p>`
        + `<div class="guide-acc-list">${g.items.map(it => renderAppRow(it, false)).join('')}</div>`
      ).join('');
    }
    if (tab === 'tips') {
      return `<div class="guide-stack">${GESTURE_TIPS.map(renderTipCard).join('')}</div>`;
    }
    return `<div class="guide-acc-list">${FAQ_ITEMS.map((f, idx) => renderFaqRow(f, idx === 0)).join('')}</div>`;
  }

  function render({focusSearch = false, caret = null} = {}) {
    ensureStyle(ctx.doc);
    const totalApps = APP_CATALOG.reduce((n, g) => n + g.items.length, 0);
    v.draw(heading('使用指南', help('这里收纳了小手机的新手起步路线、全部 App 功能速查、隐藏手势与多酒馆排障。\n\n在任意卡片点「打开 XX」后，顶部会保留返回胶囊，试完一步即可回到指南接着看。'), 'Guide')
      + `<div class="guide-hero">
          <span class="guide-hero-ico" aria-hidden="true">${icon('book')}</span>
          <div class="guide-hero-copy">
            <strong>ST-iPhonie 随身说明书</strong>
            <small>收录 4 条上手路线 · ${totalApps} 个功能模块 · 手势与排障速查</small>
          </div>
        </div>`
      + `<div class="guide-search">
          <span class="guide-search-ico" aria-hidden="true">${icon('search')}</span>
          <input type="search" data-guide-search value="${esc(query)}" placeholder="搜功能、手势或问题（如：配音、文字剧场、分支）" aria-label="搜索使用指南">
          ${query ? `<button type="button" class="guide-search-clear" data-action="guide-clear" aria-label="清空搜索">${icon('close')}</button>` : ''}
        </div>`
      + (!norm(query) ? `<div class="guide-tabs" role="tablist" aria-label="指南分类">${GUIDE_TABS.map(t => `<button type="button" class="guide-tab" data-action="guide-tab" data-tab="${t.id}" aria-pressed="${tab === t.id}">${esc(t.label)}</button>`).join('')}</div>` : '')
      + `<div data-guide-body>${renderBody()}</div>`
      + `<div class="guide-foot">
          <div class="guide-foot-copy">
            <strong>拿不准哪里没配好？</strong>
            <small>一键检查酒馆版本、分支、密钥与最近一条回复</small>
          </div>
          <button type="button" class="guide-go" data-action="guide-check">${icon('check')}<span>去自检</span></button>
        </div>`);
    if (focusSearch) {
      const inp = v.root.querySelector('[data-guide-search]');
      if (inp) {
        inp.focus({preventScroll: true});
        if (caret != null) try { inp.setSelectionRange(caret, caret); } catch {}
      }
    }
  }

  v.on('input', '[data-guide-search]', live(el => {
    const prevEmpty = !norm(query);
    query = el.value;
    const nowEmpty = !norm(query);
    if (prevEmpty !== nowEmpty) {
      render({focusSearch: true, caret: el.selectionStart});
      return;
    }
    const body = v.root.querySelector('[data-guide-body]');
    if (body) body.innerHTML = renderBody();
  }));

  v.on('click', '[data-action^=guide-]', live(el => {
    switch (el.dataset.action) {
      case 'guide-tab':
        tab = el.dataset.tab || 'start';
        render();
        break;
      case 'guide-clear':
        query = '';
        render({focusSearch: true});
        break;
      case 'guide-check':
        onSelfCheck?.();
        break;
      case 'guide-open': {
        const target = el.dataset.target;
        if (target === '__clear__') { query = ''; render({focusSearch: true}); break; }
        if (target) ctx.open(target, undefined, null, {returnTo: {app: 'settings', label: '使用指南'}});
        break;
      }
    }
  }));

  return {
    async start() { left = false; render(); },
    render() { if (!left) render(); },
    leave() { left = true; },
  };
}

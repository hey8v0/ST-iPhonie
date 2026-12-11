// Interactive in-phone tutorial & per-app handbook center (设置 → 关于 → 使用指南).
// Lazy-loaded on demand so phone startup stays completely unaffected.

import {esc, heading, groupTitle, help} from './common.js';
import {icon, glyph} from './icons.js';
import {GUIDE_TABS, QUICK_PATHS, APP_CATALOG, APP_BY_ID, GESTURE_TIPS, FAQ_ITEMS} from './guide-data.js';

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

function appSearchFields(groupName, it) {
  const out = [groupName, it.name, it.tagline, it.badge, it.how, it.tip, it.overview, it.keywords];
  if (it.highlights) out.push(...it.highlights);
  for (const sg of it.setupGroups || []) out.push(sg.title, sg.note, ...(sg.steps || []));
  for (const sec of it.sections || []) out.push(sec.title, ...(sec.bullets || []));
  for (const pf of it.pitfalls || []) out.push(pf.q, pf.a);
  return out;
}

function actionPills(actions = []) {
  if (!actions?.length) return '';
  return `<div class="guide-actions">${actions.map(a => {
    if (a.selfCheck) {
      return `<button type="button" class="guide-go" data-action="guide-check">${icon('check')}<span>${esc(a.label)}</span></button>`;
    }
    if (a.detail) {
      return `<button type="button" class="guide-go guide-go-primary" data-action="guide-detail" data-target="${esc(a.detail)}">${icon('book')}<span>${esc(a.label)}</span>${icon('next')}</button>`;
    }
    if (a.app === '__clear__') {
      return `<button type="button" class="guide-go" data-action="guide-clear"><span>${esc(a.label)}</span></button>`;
    }
    if (a.app === 'settings') {
      return `<button type="button" class="guide-go" data-action="guide-settings"><span>${esc(a.label)}</span>${icon('next')}</button>`;
    }
    return `<button type="button" class="guide-go" data-action="guide-open" data-target="${esc(a.app)}"><span>${esc(a.label)}</span>${icon('next')}</button>`;
  }).join('')}</div>`;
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
  const openBtn = item.app === 'settings'
    ? {label: '回到设置主页', app: 'settings'}
    : {label: `打开${item.name}`, app: item.app};
  return `<details class="guide-acc"${openByDefault ? ' open' : ''}>
    <summary>
      <span class="guide-acc-ico guide-app-glyph" aria-hidden="true">${glyph(item.app)}</span>
      <span class="guide-acc-title"><strong>${esc(item.name)}</strong><small>${esc(item.tagline)}</small></span>
      <span class="guide-acc-chev" aria-hidden="true">${icon('next')}</span>
    </summary>
    <div class="guide-acc-body">
      <p>${esc(item.how)}</p>
      ${item.tip ? `<div class="guide-tip-box"><strong>小技巧</strong>${esc(item.tip)}</div>` : ''}
      ${actionPills([{label: '查看完整板块', detail: item.app}, openBtn])}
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

function renderAppDetail(item, backLabel) {
  const launchAction = item.app === 'settings'
    ? {label: '回到设置主页', app: 'settings'}
    : {label: `打开${item.name}`, app: item.app};
  const topBtn = item.app === 'settings'
    ? `<button type="button" class="guide-go" data-action="guide-check">${icon('check')}<span>去自检</span></button>`
    : `<button type="button" class="guide-go guide-go-primary" data-action="guide-open" data-target="${esc(item.app)}"><span>打开${esc(item.name)}</span>${icon('next')}</button>`;
  const highlights = (item.highlights || []).length
    ? `<div class="guide-card-sec"><h3 class="guide-sec-title">核心亮点</h3><ul class="guide-bullets">${item.highlights.map(h => `<li>${esc(h)}</li>`).join('')}</ul></div>`
    : '';
  const setup = (item.setupGroups || []).map(g => `<article class="guide-route">
    <div class="guide-setup-head">
      <strong>${esc(g.title)}</strong>
      ${g.note ? `<small>${esc(g.note)}</small>` : ''}
    </div>
    <ol class="guide-steps">${(g.steps || []).map((st, idx) => `<li><span class="guide-step-num">${idx + 1}</span><span>${esc(st)}</span></li>`).join('')}</ol>
  </article>`).join('');
  const sections = (item.sections || []).map(sec => `<div class="guide-card-sec">
    <h3 class="guide-sec-title">${esc(sec.title)}</h3>
    <ul class="guide-bullets">${(sec.bullets || []).map(b => `<li>${esc(b)}</li>`).join('')}</ul>
  </div>`).join('');
  const pitfalls = (item.pitfalls || []).length
    ? groupTitle('常见坑与排障') + `<div class="guide-acc-list">${item.pitfalls.map((p, idx) => `<details class="guide-acc"${idx === 0 ? ' open' : ''}>
        <summary><span class="guide-faq-q">${esc(p.q)}</span><span class="guide-acc-chev" aria-hidden="true">${icon('next')}</span></summary>
        <div class="guide-faq-body"><p>${esc(p.a)}</p></div>
      </details>`).join('')}</div>`
    : '';
  const relatedApps = (item.related || []).map(id => APP_BY_ID[id]).filter(Boolean);
  const related = relatedApps.length
    ? groupTitle('关联 App 板块') + `<div class="guide-related">${relatedApps.map(r => `<button type="button" class="guide-rel-chip" data-action="guide-detail" data-target="${esc(r.app)}"><span class="guide-rel-ico" aria-hidden="true">${glyph(r.app)}</span><span>${esc(r.name)}</span>${icon('next')}</button>`).join('')}</div>`
    : '';

  return heading(item.name, topBtn, '使用板块 · Handbook')
    + `<div class="guide-detail-nav">
        <button type="button" class="guide-back-chip" data-action="guide-detail-back">${icon('back')}<span>${esc(backLabel)}</span></button>
        ${item.badge ? `<span class="guide-tag">${esc(item.badge)}</span>` : ''}
      </div>`
    + `<section class="guide-detail-hero">
        <div class="guide-detail-top">
          <span class="guide-detail-glyph" aria-hidden="true">${glyph(item.app)}</span>
          <div class="guide-detail-head">
            <strong>${esc(item.name)}</strong>
            <small>${esc(item.tagline)}</small>
          </div>
        </div>
        ${item.overview ? `<p class="guide-summary">${esc(item.overview)}</p>` : ''}
        ${item.tip ? `<div class="guide-tip-box"><strong>一句话秘诀</strong>${esc(item.tip)}</div>` : ''}
      </section>`
    + highlights
    + (setup ? groupTitle('怎么配 · 手把手步骤') + `<div class="guide-stack">${setup}</div>` : '')
    + (sections ? groupTitle('进阶玩法与细节') + `<div class="guide-stack">${sections}</div>` : '')
    + pitfalls
    + related
    + `<div class="guide-foot">
        <div class="guide-foot-copy">
          <strong>看完马上试试？</strong>
          <small>打开后顶部会保留返回胶囊，试完一步随时回来</small>
        </div>
        ${actionPills([launchAction])}
      </div>`;
}

export function guidePage({ctx, v, onSelfCheck, onExitSettings}) {
  let left = true, tab = 'start', query = '', detailStack = [], savedScroll = 0;
  const live = fn => (...args) => { if (!left) return fn(...args); };
  const currentDetail = () => detailStack.length ? APP_BY_ID[detailStack[detailStack.length - 1]] || null : null;

  function renderBody() {
    const q = norm(query);
    if (q) {
      const routes = QUICK_PATHS.filter(r => matchQuery(q, [r.badge, r.title, r.summary, r.keywords, ...r.steps]));
      const apps = APP_CATALOG.flatMap(g => g.items.filter(it => matchQuery(q, appSearchFields(g.group, it))));
      const tips = GESTURE_TIPS.filter(t => matchQuery(q, [t.title, t.body, t.tag]));
      const faqs = FAQ_ITEMS.filter(f => matchQuery(q, [f.q, f.a, f.keywords]));
      const total = routes.length + apps.length + tips.length + faqs.length;
      if (!total) {
        return `<div class="guide-empty">
          <strong>没有找到「${esc(query.trim())}」相关内容</strong>
          <small>试试搜：音乐、音源、Go Music、剧情、PPR、配音、豆包、ComfyUI、文字剧场、帖子配图、划句收录。</small>
          ${actionPills([{label: '清空搜索', app: '__clear__'}, {label: '运行一键自检', selfCheck: true}])}
        </div>`;
      }
      return `<div class="guide-search-meta"><span>共找到 <strong>${total}</strong> 条相关说明</span></div>`
        + (apps.length ? groupTitle('App 详细板块') + `<div class="guide-acc-list">${apps.map(it => renderAppRow(it, apps.length <= 3)).join('')}</div>` : '')
        + (routes.length ? groupTitle('起步路线') + `<div class="guide-stack">${routes.map(renderRouteCard).join('')}</div>` : '')
        + (faqs.length ? groupTitle('排障与兼容') + `<div class="guide-acc-list">${faqs.map(f => renderFaqRow(f, faqs.length <= 3)).join('')}</div>` : '')
        + (tips.length ? groupTitle('手势与技巧') + `<div class="guide-stack">${tips.map(renderTipCard).join('')}</div>` : '');
    }

    if (tab === 'start') {
      return `<div class="guide-stack">${QUICK_PATHS.map(renderRouteCard).join('')}</div>`;
    }
    if (tab === 'apps') {
      return `<p class="guide-catalog-lead">每个 App 都做了独立的详细板块：展开先看速览，点「查看完整板块」看手把手配置步骤、进阶玩法与常见排障。</p>`
        + APP_CATALOG.map(g => groupTitle(g.group)
          + `<p class="guide-group-note">${esc(g.desc)}</p>`
          + `<div class="guide-acc-list">${g.items.map(it => renderAppRow(it, false)).join('')}</div>`
        ).join('');
    }
    if (tab === 'tips') {
      return `<div class="guide-stack">${GESTURE_TIPS.map(renderTipCard).join('')}</div>`;
    }
    return `<div class="guide-acc-list">${FAQ_ITEMS.map((f, idx) => renderFaqRow(f, idx === 0)).join('')}</div>`;
  }

  function render({focusSearch = false, caret = null, restoreScroll = false} = {}) {
    ensureStyle(ctx.doc);
    const detail = currentDetail();
    if (detail) {
      const prevId = detailStack.length > 1 ? detailStack[detailStack.length - 2] : '';
      const backLabel = prevId && APP_BY_ID[prevId] ? `返回${APP_BY_ID[prevId].name}` : '返回使用指南';
      v.draw(renderAppDetail(detail, backLabel));
      v.root.scrollTop = 0;
      return;
    }

    const totalApps = APP_CATALOG.reduce((n, g) => n + g.items.length, 0);
    v.draw(heading('使用指南', help('这里收纳了 5 条新手起步路线、全部 28 个 App 独立详细板块、隐藏手势与高频排障。\n\n在任意卡片点「查看完整板块」看手把手教程；点「打开 XX」直接实操，顶部保留返回胶囊，试完一步随时回来接着看。'), 'Guide')
      + `<div class="guide-hero">
          <span class="guide-hero-ico" aria-hidden="true">${icon('book')}</span>
          <div class="guide-hero-copy">
            <strong>ST-iPhonie 随身说明书</strong>
            <small>${QUICK_PATHS.length} 条上手路线 · ${totalApps} 个 App 独立详细板块 · 全文检索</small>
          </div>
        </div>`
      + `<div class="guide-search">
          <span class="guide-search-ico" aria-hidden="true">${icon('search')}</span>
          <input type="search" data-guide-search value="${esc(query)}" placeholder="搜 App、配置或报错（如：音源、剧情、豆包、文字剧场）" aria-label="搜索使用指南">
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

    if (restoreScroll && savedScroll > 0) v.root.scrollTop = savedScroll;
    if (focusSearch) {
      const inp = v.root.querySelector('[data-guide-search]');
      if (inp) {
        inp.focus({preventScroll: true});
        if (caret != null) try { inp.setSelectionRange(caret, caret); } catch {}
      }
    }
  }

  function openDetail(appId) {
    if (!APP_BY_ID[appId]) return;
    if (!detailStack.length) savedScroll = v.root.scrollTop || 0;
    if (detailStack[detailStack.length - 1] !== appId) detailStack.push(appId);
    render();
  }

  function stepBack() {
    if (!detailStack.length) return false;
    detailStack.pop();
    render({restoreScroll: !detailStack.length});
    return true;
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
      case 'guide-settings':
        detailStack = [];
        onExitSettings?.();
        break;
      case 'guide-detail':
        openDetail(el.dataset.target);
        break;
      case 'guide-detail-back':
        stepBack();
        break;
      case 'guide-open': {
        const target = el.dataset.target;
        if (target === '__clear__') { query = ''; render({focusSearch: true}); break; }
        if (target === 'settings') { detailStack = []; onExitSettings?.(); break; }
        if (target) ctx.open(target, undefined, null, {returnTo: {app: 'settings', label: '使用指南'}});
        break;
      }
    }
  }));

  return {
    async start() { left = false; render(); },
    render() { if (!left) render(); },
    back() { return !left && stepBack(); },
    pagePath() { return detailStack.length ? ['guide', detailStack[detailStack.length - 1]] : ['guide']; },
    leave() { left = true; detailStack = []; savedScroll = 0; },
  };
}

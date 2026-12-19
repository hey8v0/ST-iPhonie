import {activeStyle, styleIdFor, styleTree, pickRandomStyle} from './core/draw.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const norm = s => String(s ?? '').normalize('NFKC').toLocaleLowerCase();

const BACK_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';
const CHEV_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const DICE_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="9" cy="9" r="1" fill="currentColor"/><circle cx="15" cy="9" r="1" fill="currentColor"/><circle cx="9" cy="15" r="1" fill="currentColor"/><circle cx="15" cy="15" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/></svg>';

/**
 * Compact style switcher shared by the story image viewer's overflow menu and the floor tools popover.
 * Supports style groups, search, one-tap random roll, and an optional "auto-random per story image" toggle.
 */
export function buildStylePicker({doc = document, getDraw, onPick, onBack, onRedraw = null, onToggleRandom = null, onRoll = null, theme = 'menu'}) {
  const wrap = doc.createElement('div');
  wrap.className = `sttts-sp sttts-sp-${theme}`;
  const openGroups = new Set();
  let query = '', initialized = false;

  const currentDraw = () => getDraw?.() || {styles: [], styleGroups: [], engine: 'nai', activeStyle: '', randomStyle: false};
  const currentId = d => styleIdFor(d) || activeStyle(d)?.id || '';

  function ensureActiveGroupOpen(d) {
    if (initialized) return;
    initialized = true;
    const active = currentId(d);
    for (const entry of styleTree(d)) {
      if (entry.group && (entry.group.open || entry.styles.some(s => s.id === active))) {
        openGroups.add(entry.group.id);
      }
    }
  }

  const head = doc.createElement('div');
  head.className = 'sttts-sp-head';
  head.innerHTML = `<button type="button" class="sttts-sp-back" data-sp="back" aria-label="返回">${BACK_SVG}<span>返回</span></button><strong class="sttts-sp-title">切换画风</strong><button type="button" class="sttts-sp-roll" data-sp="roll" aria-label="随机抽一个画风" hidden>${DICE_SVG}<span>随一个</span></button>`;
  wrap.append(head);

  const searchBox = doc.createElement('div');
  searchBox.className = 'sttts-sp-search';
  const input = doc.createElement('input');
  input.type = 'search';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = '搜索画风名或画师串…';
  input.setAttribute('aria-label', '搜索画风名或画师串');
  searchBox.append(input);
  wrap.append(searchBox);

  const randomRow = doc.createElement('button');
  randomRow.type = 'button';
  randomRow.className = 'sttts-sp-random';
  randomRow.dataset.sp = 'random-toggle';
  randomRow.setAttribute('role', 'switch');
  randomRow.setAttribute('aria-checked', 'false');
  randomRow.hidden = true;
  wrap.append(randomRow);

  const list = doc.createElement('div');
  list.className = 'sttts-sp-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '画风列表');
  wrap.append(list);

  let foot = null, redrawBtn = null;
  if (typeof onRedraw === 'function') {
    foot = doc.createElement('div');
    foot.className = 'sttts-sp-foot';
    redrawBtn = doc.createElement('button');
    redrawBtn.type = 'button';
    redrawBtn.className = 'sttts-sp-redraw';
    redrawBtn.dataset.sp = 'redraw';
    foot.append(redrawBtn);
    wrap.append(foot);
  }

  const rollBtn = head.querySelector('[data-sp="roll"]');

  function rowHTML(s, using, isRandomMode) {
    const on = !isRandomMode && s.id === using;
    const artist = String(s.artist || '').trim();
    const cover = s.cover?.thumb ? `<span class="sttts-sp-thumb"><img src="${esc(s.cover.thumb)}" alt="" loading="lazy" decoding="async" draggable="false"></span>` : '';
    return `<button type="button" class="sttts-sp-row${on ? ' is-active' : ''}" role="option" aria-selected="${on}" data-sp-style="${esc(s.id)}">${cover}<span class="sttts-sp-text"><span class="sttts-sp-name">${esc(s.name)}</span><small class="sttts-sp-artist">${esc(artist || '无画师串')}</small></span>${on ? `<span class="sttts-sp-mark" aria-label="当前使用">${CHECK_SVG}<span>当前</span></span>` : ''}</button>`;
  }

  function paint() {
    const d = currentDraw();
    ensureActiveGroupOpen(d);
    const using = currentId(d);
    const styles = Array.isArray(d.styles) ? d.styles : [];
    const active = activeStyle(d);
    const isRandom = d.randomStyle === true && styles.length >= 2;
    const q = norm(query).trim();

    searchBox.hidden = styles.length <= 6 && !query;
    rollBtn.hidden = styles.length < 2;

    const showRandom = styles.length >= 2 && typeof onToggleRandom === 'function' && !q;
    randomRow.hidden = !showRandom;
    if (showRandom) {
      randomRow.classList.toggle('is-on', isRandom);
      randomRow.setAttribute('aria-checked', String(isRandom));
      randomRow.innerHTML = `<span class="sttts-sp-random-ic">${DICE_SVG}</span><span class="sttts-sp-text"><span class="sttts-sp-name">每次生图随机换画风</span><small class="sttts-sp-artist">从 ${styles.length} 个画风里随机挑，不连重</small></span><span class="sttts-sp-pill" aria-hidden="true"><i></i></span>`;
    }

    if (redrawBtn) {
      redrawBtn.innerHTML = isRandom
        ? '<span class="sttts-sp-redraw-affix">随机换个画风重画</span>'
        : active
          ? `<span class="sttts-sp-redraw-affix">用「</span><span class="sttts-sp-redraw-name">${esc(active.name)}</span><span class="sttts-sp-redraw-affix">」重画</span>`
          : '<span class="sttts-sp-redraw-affix">用当前画风重画</span>';
    }

    if (q) {
      const flat = styleTree(d).flatMap(e => e.style ? [e.style] : e.styles);
      const hits = flat.filter(s => norm(`${s.name} ${s.artist || ''}`).includes(q));
      list.innerHTML = hits.length
        ? hits.map(s => rowHTML(s, using, isRandom)).join('')
        : '<p class="sttts-sp-empty">没有匹配的画风或画师串</p>';
      return;
    }

    const html = [];
    for (const entry of styleTree(d)) {
      if (entry.style) {
        html.push(rowHTML(entry.style, using, isRandom));
      } else if (entry.group) {
        const g = entry.group, expanded = openGroups.has(g.id), hasOn = !isRandom && entry.styles.some(s => s.id === using);
        html.push(`<div class="sttts-sp-group${expanded ? ' is-open' : ''}">`
          + `<button type="button" class="sttts-sp-group-head" data-sp-group="${esc(g.id)}" aria-expanded="${expanded}">`
          + `<span class="sttts-sp-chev">${CHEV_SVG}</span><span class="sttts-sp-group-name">${esc(g.name)}</span>`
          + `<small class="sttts-sp-group-meta">${entry.styles.length}${hasOn ? ' · 当前' : ''}</small></button>`
          + (expanded ? `<div class="sttts-sp-group-body">${entry.styles.map(s => rowHTML(s, using, isRandom)).join('')}</div>` : '')
          + '</div>');
      }
    }
    list.innerHTML = html.join('') || '<p class="sttts-sp-empty">还没有可切换的画风</p>';
  }

  list.addEventListener('error', e => {
    if (e.target?.tagName === 'IMG') e.target.closest('.sttts-sp-thumb')?.remove();
  }, true);

  input.addEventListener('input', () => { query = input.value; paint(); });
  input.addEventListener('keydown', e => {
    if (e.key !== 'Escape') e.stopPropagation();
  });

  wrap.addEventListener('click', async e => {
    const btn = e.target.closest('button');
    if (!btn || !wrap.contains(btn)) return;
    e.preventDefault();
    e.stopPropagation();
    if (btn.dataset.sp === 'back') { onBack?.(); return; }
    if (btn.dataset.sp === 'redraw') { onRedraw?.(); return; }
    if (btn.dataset.sp === 'random-toggle') {
      const d = currentDraw();
      const nextOn = !(d.randomStyle === true);
      const keepOpen = await onToggleRandom?.(nextOn);
      if (keepOpen !== false && wrap.isConnected) paint();
      return;
    }
    if (btn.dataset.sp === 'roll') {
      const d = currentDraw();
      const picked = pickRandomStyle(d, {avoidId: currentId(d)});
      if (!picked) return;
      if (picked.group) openGroups.add(picked.group);
      const handler = typeof onRoll === 'function' ? onRoll : onPick;
      const keepOpen = await handler?.(picked);
      if (keepOpen !== false && wrap.isConnected) {
        paint();
        list.querySelector(`[data-sp-style="${picked.id}"]`)?.scrollIntoView?.({block: 'nearest'});
      }
      return;
    }
    if (btn.dataset.spGroup) {
      const gid = btn.dataset.spGroup;
      if (openGroups.has(gid)) openGroups.delete(gid); else openGroups.add(gid);
      paint();
      return;
    }
    if (btn.dataset.spStyle) {
      const d = currentDraw();
      const target = (d.styles || []).find(s => s.id === btn.dataset.spStyle);
      if (!target) return;
      const keepOpen = await onPick?.(target);
      if (keepOpen !== false && wrap.isConnected) paint();
    }
  });

  paint();
  return {el: wrap, paint, focus: () => (searchBox.hidden ? list.querySelector('.sttts-sp-row.is-active, .sttts-sp-row') || head.querySelector('.sttts-sp-back') : input)?.focus?.({preventScroll: true})};
}

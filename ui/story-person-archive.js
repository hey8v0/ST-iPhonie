/**
 * Pure presentation & interactive helpers for Story App — Person Archive V3
 * (人物档案袋 · 胶带头像 · 经历时间线 · 邮票关联卡 · 活页资料 · 信纸阅读 · 纪念插画选图器).
 *
 * Design guarantees:
 * - Zero LLM requests, zero token overhead, zero network fetches.
 * - Reuses existing Story summary/fact/dossier/avatar bridges; never fabricates records.
 * - All SVG art is rendered via static reusable `<symbol>` definitions with `aria-hidden="true"`.
 */

import { avatarPicture, esc } from './common.js';
import { icon } from './icons.js';
import {
  SOUVENIR_CATALOG,
  SOUVENIR_CATALOG_VERSION,
  SOUVENIR_CATEGORIES,
  ensureSouvenirSymbols,
  renderSouvenirSvg,
} from '../core/story/shared/souvenir-art-catalog.js';
import { matchSouvenirMotif } from '../core/story/shared/souvenir-art-matcher.js';

const motifCache = new Map();
const MOTIF_CACHE_MAX = 600;

function cacheSet(key, val) {
  if (motifCache.size >= MOTIF_CACHE_MAX) {
    const firstKey = motifCache.keys().next().value;
    if (firstKey !== undefined) motifCache.delete(firstKey);
  }
  motifCache.set(key, val);
  return val;
}

function normNameKey(val) {
  return String(val || '').trim().toLowerCase();
}

export function padArchiveOrder(n) {
  const num = Math.max(1, Math.round(Number(n) || 1));
  return num < 10 ? `0${num}` : String(num);
}

/**
 * Strictly resolves an explicitly bound avatar for a person card.
 * - Never allocates a random built-in avatar.
 * - Never auto-binds when homonym ambiguity exists across person cards.
 * - Respects user's explicit `text` avatar preference if configured.
 * - Falls back cleanly to first usable character monogram or generic person icon.
 */
export function resolvePersonBoundAvatar(card, { allCards = [], api = null } = {}) {
  const name = String(card?.name || '').trim();
  const chars = Array.from(name);
  const firstChar = chars.find(ch => /[\p{L}\p{N}]/u.test(ch)) || '';
  const fallback = { url: '', initial: firstChar, ambiguous: false };
  if (!name) return fallback;

  // Homonym ambiguity guard: if >1 person cards share the same normalized name, never guess avatar.
  const normSelf = normNameKey(name);
  const sameNamePersons = (allCards || []).filter(c => c && c.kind === 'person' && normNameKey(c.name) === normSelf);
  if (sameNamePersons.length > 1) {
    return { url: '', initial: firstChar, ambiguous: true };
  }

  // Respect explicit text-only avatar choice in phone chat state.
  try {
    const chosen = api?.getState?.()?.chat?.avatars?.[name];
    if (chosen?.kind === 'text') return fallback;
  } catch { /* ignore */ }

  // 1. Phone's explicitly bound avatar map (tavern character card or user-selected photo).
  let url = String(avatarPicture(name) || '').trim();

  // 2. Direct fallback to tavern character card avatar map if phone hasn't synced yet.
  if (!url && typeof api?.tavernAvatars === 'function') {
    try {
      const tav = api.tavernAvatars();
      const hit = tav?.characters?.[name];
      if (hit && typeof hit === 'string') url = hit.trim();
    } catch { /* ignore */ }
  }

  return { url, initial: firstChar, ambiguous: false };
}

export function renderMonogramHTML(initial = '') {
  if (initial) return `<div class="story-v3-monogram" aria-hidden="true">${esc(initial)}</div>`;
  return `<div class="story-v3-monogram is-icon" aria-hidden="true">${icon('person')}</div>`;
}

export function renderPortraitMediaHTML(avatarInfo = {}) {
  if (avatarInfo.url) {
    return `<img src="${esc(avatarInfo.url)}" alt="" data-v3-avatar-img data-v3-initial="${esc(avatarInfo.initial || '')}" draggable="false">`;
  }
  return renderMonogramHTML(avatarInfo.initial || '');
}

/**
 * Attaches safe image load-failure fallbacks onto any V3 avatar `<img>` inside `container`.
 * Broken or empty images cleanly degrade to the character monogram / generic person icon.
 */
export function bindV3AvatarFallbacks(container) {
  if (!container) return;
  const swapToFallback = img => {
    if (!img || !img.isConnected) return;
    const parent = img.parentElement;
    if (!parent) return;
    const initial = String(img.dataset.v3Initial || '');
    const wrap = container.ownerDocument.createElement('div');
    wrap.innerHTML = renderMonogramHTML(initial);
    const node = wrap.firstElementChild;
    if (node) img.replaceWith(node);
  };
  for (const img of container.querySelectorAll('img[data-v3-avatar-img]')) {
    if (img.dataset.v3FallbackBound) continue;
    img.dataset.v3FallbackBound = '1';
    img.addEventListener('error', () => swapToFallback(img), { once: true });
    if (img.complete && img.naturalWidth === 0) swapToFallback(img);
  }
}

export function isSummaryBookmarked(snap, sceneOrRow) {
  if (!snap?.archiveView?.bookmarks || !sceneOrRow) return false;
  const map = snap.archiveView.bookmarks;
  const key = String(sceneOrRow.summaryKey || sceneOrRow.key || '');
  const hash = String(sceneOrRow.summaryHash || sceneOrRow.hash || '');
  if (key && map[key] && (!hash || map[key].summaryHash === hash)) return true;
  if (!hash) return false;
  return Object.values(map).some(ent => ent && ent.summaryHash === hash);
}

export function getSummaryMotifOverride(snap, sceneOrRow) {
  const overrides = snap?.archiveView?.motifOverrides;
  if (!overrides || !sceneOrRow) return '';
  const key = String(sceneOrRow.summaryKey || sceneOrRow.key || '');
  const hash = String(sceneOrRow.summaryHash || sceneOrRow.hash || '');
  const direct = key ? overrides[`summary:${key}`] : null;
  if (direct && (!hash || direct.summaryHash === hash)) return String(direct.motifId || '');
  if (hash) {
    const byHash = Object.values(overrides).find(ent => ent && ent.summaryHash === hash);
    if (byHash) return String(byHash.motifId || '');
  }
  return '';
}

export function getCardMotifOverride(snap, cardId) {
  const overrides = snap?.archiveView?.motifOverrides;
  if (!overrides || !cardId) return '';
  return String(overrides[`card:${cardId}`]?.motifId || '');
}

export function resolveSceneSouvenir(snap, scene = {}) {
  const manualOverride = getSummaryMotifOverride(snap, scene);
  const stableKey = String(scene.summaryKey || scene.key || scene.summaryHash || scene.hash || '');
  const title = String(scene.title || '');
  const location = String(scene.location || '');
  const body = String(scene.body || scene.excerpt || '');
  const cacheKey = `s|v${SOUVENIR_CATALOG_VERSION}|${stableKey}|${manualOverride}|${title}|${location}|${body.slice(0, 180)}|${body.length}`;
  if (motifCache.has(cacheKey)) return motifCache.get(cacheKey);
  return cacheSet(cacheKey, matchSouvenirMotif({
    mode: 'scene',
    stableKey,
    manualOverride,
    title,
    body,
    location,
  }));
}

export function resolveLinkSouvenir(snap, link = {}) {
  const manualOverride = getCardMotifOverride(snap, link.cardId);
  const stableKey = String(link.cardId || link.target || '');
  const title = String(link.target || '');
  const body = String(link.summaryText || '');
  const cardKind = String(link.kind || '');
  const isPromise = Boolean(link.isPromise);
  const cacheKey = `c|v${SOUVENIR_CATALOG_VERSION}|${stableKey}|${manualOverride}|${cardKind}|${isPromise ? 1 : 0}|${title}|${body.slice(0, 120)}`;
  if (motifCache.has(cacheKey)) return motifCache.get(cacheKey);
  return cacheSet(cacheKey, matchSouvenirMotif({
    mode: 'card',
    stableKey,
    manualOverride,
    title,
    body,
    keyItems: cardKind === 'item' ? [title] : [],
    cardKind,
    isPromise,
  }));
}

export function formatFloorRef(scene) {
  if (!scene) return '';
  if (Number.isInteger(scene.floor) && scene.floor >= 0) return `第 ${scene.floor} 楼`;
  if (scene.range) return String(scene.range);
  return '查看记录';
}

/**
 * Renders the confirmed V3 Person Folder block (slanted tab, stacked paper,
 * halftone dots, tilted taped portrait, name/alias/situation, and optional earliest/latest record index).
 */
export function renderPersonFolderHTML(card, dossier, {
  avatarInfo,
  compact = false,
  showIndex = true,
  listMode = false,
  statusPills = '',
  extraMeta = '',
} = {}) {
  const orderLabel = padArchiveOrder(dossier?.personOrder || 1);
  const aliases = Array.isArray(card?.aliases) ? card.aliases.filter(Boolean) : [];
  const blurb = String(
    card?.fields?.处境 || card?.fields?.目标 || card?.fields?.性格 || card?.fields?.心境 || ''
  ).trim();
  const earliest = showIndex ? (dossier?.earliestScene || null) : null;
  const latest = showIndex ? (dossier?.latestScene || null) : null;

  const indexRow = (earliest || latest) ? `<div class="story-v3-index">
    ${earliest ? `<button type="button" class="story-v3-idx-btn" data-v3-open-scene="${esc(earliest.summaryHash)}"><span>最早记录</span><strong>${esc(formatFloorRef(earliest))}</strong>${icon('next')}</button>` : '<span></span>'}
    ${earliest && latest ? '<i aria-hidden="true"></i>' : ''}
    ${latest ? `<button type="button" class="story-v3-idx-btn" data-v3-open-scene="${esc(latest.summaryHash)}"><span>最近记录</span><strong>${esc(formatFloorRef(latest))}</strong>${icon('next')}</button>` : '<span></span>'}
  </div>` : '';

  return `<div class="story-v3-folder${compact ? ' is-compact' : ''}${listMode ? ' is-list-card' : ''}">
    <span class="story-v3-tabtop" aria-hidden="true">人物档案　/　${esc(orderLabel)}</span>
    ${statusPills ? `<span class="story-v3-folder-badges">${statusPills}</span>` : ''}
    <div class="story-v3-archive">
      <div class="story-v3-archive-row">
        <div class="story-v3-portrait">${renderPortraitMediaHTML(avatarInfo)}</div>
        <div class="story-v3-identity">
          <h2>${esc(card?.name || '未命名人物')}${aliases.length ? `<span class="story-v3-alias">又名 ${esc(aliases.join('、'))}</span>` : ''}</h2>
          ${blurb ? `<p>${esc(blurb)}</p>` : (listMode ? '<p class="story-v3-muted-p">点击打开人物档案与经历</p>' : '')}
          ${extraMeta}
        </div>
      </div>
      ${indexRow}
    </div>
  </div>`;
}

/**
 * Renders the V3 Person Peek Bottom Sheet content (folder + at most 1 clickable latest scene + expand CTA).
 */
export function renderPersonPeekHTML(card, dossier, { avatarInfo, prevBackLabel = '' } = {}) {
  const latest = dossier?.latestScene || null;
  const metaTail = latest
    ? [latest.roleTag, latest.location].filter(Boolean).join(' · ')
    : '';
  const previewHtml = latest ? `<button type="button" class="story-v3-preview" data-v3-open-scene="${esc(latest.summaryHash)}">
    <span class="story-v3-preview-top">
      <strong>最近一幕</strong>
      <small>${esc(metaTail || formatFloorRef(latest))}${icon('next')}</small>
    </span>
    <h3>${esc(latest.title || '剧情记录')}</h3>
    ${latest.excerpt ? `<p>${esc(latest.excerpt)}</p>` : ''}
  </button>` : '';

  return `<div class="story-v3-peek-wrap story-v3-scope">
    <div class="story-v3-drag" aria-hidden="true"></div>
    <div class="story-v3-peek-head">
      ${prevBackLabel
        ? `<button type="button" class="story-v3-peek-back" data-v3-peek-back>${icon('back')}<span>${esc(prevBackLabel)}</span></button>`
        : '<span class="story-v3-peek-kicker">人物速览</span>'}
      <div class="story-v3-peek-acts">
        <button type="button" class="nav-button" data-v3-card-more data-sheet-more="true" aria-label="卡片操作">${icon('more')}</button>
        <button type="button" class="nav-button" data-sheet-close aria-label="关闭">${icon('close')}</button>
      </div>
    </div>
    <div class="story-v3-peek-pad">
      ${renderPersonFolderHTML(card, dossier, { avatarInfo, compact: true })}
      ${previewHtml}
      <button type="button" class="story-v3-expand-btn" data-v3-expand-full>
        <span>展开人物档案</span>${icon('up')}
      </button>
    </div>
  </div>`;
}

const ROLE_GROUP_ORDER = ['共同在场', '独自在场', '在场后离开', '仅被提及', '远程联系', '回忆提及', '计划提及'];

export function computePersonTimelineState(snap, dossier, uiState = {}) {
  const allScenes = Array.isArray(dossier?.allPersonScenes) ? dossier.allPersonScenes : [];
  const structured = Boolean(dossier?.hasRoleDistinction);
  const groupsMap = new Map();

  if (structured) {
    for (const sc of allScenes) {
      const tag = sc.roleTag || '相关记录';
      if (!groupsMap.has(tag)) groupsMap.set(tag, []);
      groupsMap.get(tag).push(sc);
    }
  } else if (allScenes.length) {
    groupsMap.set('相关记录', [...allScenes]);
  }

  const groups = [...groupsMap.entries()]
    .map(([label, items]) => ({ label, count: items.length, items }))
    .sort((a, b) => {
      const ia = ROLE_GROUP_ORDER.indexOf(a.label);
      const ib = ROLE_GROUP_ORDER.indexOf(b.label);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return b.count - a.count;
    });

  const favScenes = allScenes.filter(sc => isSummaryBookmarked(snap, sc));
  const favOnly = Boolean(uiState.favOnly && favScenes.length > 0);
  const defaultFilter = groups[0]?.label || '';
  const activeFilter = !favOnly && groups.some(g => g.label === uiState.roleFilter)
    ? uiState.roleFilter
    : defaultFilter;

  let rows = favOnly
    ? [...favScenes]
    : [...(groups.find(g => g.label === activeFilter)?.items || [])];

  // Default newest-first (`sortAsc: false`); toggle reverses cleanly without mutating dossier.
  rows.sort((a, b) => {
    const fa = a.floor ?? -1;
    const fb = b.floor ?? -1;
    return uiState.sortAsc ? (fa - fb) : (fb - fa);
  });

  const pageSize = Math.max(10, Number(uiState.pageSize || 20));
  const visibleRows = rows.slice(0, pageSize);

  return {
    structured,
    groups,
    favScenes,
    favOnly,
    activeFilter,
    rows,
    visibleRows,
    hasMore: rows.length > visibleRows.length,
  };
}

/**
 * Renders the full Person Archive V3 page (`经历 / 关联 / 资料` with loose-leaf, postage stamps,
 * timeline with diamond nodes, save-scoped stars, pure-local SVG souvenirs, and inline quick-edit).
 */
export function renderFullPersonArchiveHTML({
  snap,
  card,
  dossier,
  uiState,
  avatarInfo,
  confPillHTML,
  hasJournalBridge = false,
  doc = null,
} = {}) {
  const links = Array.isArray(dossier?.linkedCards) ? dossier.linkedCards : [];
  const hasLinks = links.length > 0;
  const activeTab = (uiState.tab === 'links' && !hasLinks) ? 'timeline' : (uiState.tab || 'timeline');
  const usedMotifIds = [];

  let bodyHtml = '';
  let visibleScopedHashes = [];

  if (activeTab === 'timeline') {
    const tl = computePersonTimelineState(snap, dossier, uiState);
    visibleScopedHashes = tl.rows.map(r => r.summaryHash).filter(Boolean);

    const filterControls = tl.groups.length > 1
      ? tl.groups.map(g => `<button type="button" class="story-v3-tool-btn${!tl.favOnly && tl.activeFilter === g.label ? ' is-active' : ''}" data-v3-role-filter="${esc(g.label)}" aria-pressed="${!tl.favOnly && tl.activeFilter === g.label}">${esc(g.label)} ${g.count}</button>`).join('')
      : `<strong class="story-v3-tool-heading">${esc(tl.structured ? (tl.groups[0]?.label || '相关记录') : '相关记录')} · ${tl.rows.length}</strong>`;

    const favChip = tl.favScenes.length > 0
      ? `<button type="button" class="story-v3-tool-btn is-fav${tl.favOnly ? ' is-active' : ''}" data-v3-toggle-fav aria-pressed="${tl.favOnly}" aria-label="只看已收藏的记录">${icon('star')}<span>${tl.favScenes.length}</span></button>`
      : '';

    const noteBanner = !tl.structured && dossier?.roleDistinctionNote
      ? `<div class="story-v3-note">${esc(dossier.roleDistinctionNote)}</div>`
      : '';

    const momentsHtml = tl.visibleRows.length ? `<div class="story-v3-timeline">
      ${tl.visibleRows.map(sc => {
        const motif = resolveSceneSouvenir(snap, sc);
        if (!motif.hidden && motif.motifId) usedMotifIds.push(motif.motifId);
        const kept = isSummaryBookmarked(snap, sc);
        const dateLineLeft = sc.time ? `<span>${esc(sc.time)}</span>` : '<span></span>';
        const dateLineRight = (Number.isInteger(sc.floor) && sc.floor >= 0)
          ? `<small>第 ${sc.floor} 楼</small>`
          : (sc.range ? `<small>${esc(sc.range)}</small>` : '');
        const hasFooterLeft = Boolean(sc.location || tl.favOnly);
        const footerLeft = sc.location
          ? `${icon('pin')}<span>${esc(sc.location)}</span>`
          : (tl.favOnly && sc.roleTag ? `<span>${esc(sc.roleTag)}</span>` : '');
        return `<article class="story-v3-moment" data-v3-moment-hash="${esc(sc.summaryHash)}">
          ${(sc.time || dateLineRight) ? `<div class="story-v3-date">${dateLineLeft}${dateLineRight}</div>` : ''}
          <div class="story-v3-slip">
            <button type="button" class="story-v3-event-btn" data-v3-open-scene="${esc(sc.summaryHash)}">
              <div class="story-v3-copy${motif.hidden ? ' is-no-art' : ''}">
                <h3>${esc(sc.title || '剧情记录')}</h3>
                ${sc.excerpt ? `<p>${esc(sc.excerpt)}</p>` : ''}
              </div>
              <footer class="story-v3-slip-foot${hasFooterLeft ? '' : ' is-minimal'}">${footerLeft}<span class="story-v3-foot-go">${icon('next')}</span></footer>
            </button>
            ${!motif.hidden ? renderSouvenirSvg(motif.motifId, { className: 'story-v3-slip-art', useSprite: Boolean(doc) }) : ''}
            <button type="button" class="story-v3-mark${kept ? ' is-kept' : ''}" data-v3-toggle-mark="${esc(sc.summaryHash)}" aria-pressed="${kept}" aria-label="${kept ? '移除书签' : '收藏这一幕'}">${icon('star')}</button>
          </div>
        </article>`;
      }).join('')}
    </div>` : `<div class="story-v3-empty">
      <p>${tl.favOnly ? '当前没有已收藏的剧情记录。' : '还没有与该人物直接关联的剧情记录。'}</p>
    </div>`;

    const loadMoreBtn = tl.hasMore
      ? `<button type="button" class="story-v3-load-more" data-v3-load-more>显示更多记录（已显示 ${tl.visibleRows.length} / 共 ${tl.rows.length} 幕）</button>`
      : '';

    bodyHtml = `<div class="story-v3-tools">${filterControls}${favChip}</div>
      ${noteBanner}
      ${momentsHtml}
      ${loadMoreBtn}`;
  } else if (activeTab === 'links') {
    const KIND_LABELS = {
      person: '人物',
      relationship: '关系',
      place: '地点',
      item: '物品',
      thread: '线索',
      rule: '设定',
      note: '便签',
    };
    const cardsHtml = links.map(lc => {
      const motif = resolveLinkSouvenir(snap, lc);
      if (!motif.hidden && motif.motifId) usedMotifIds.push(motif.motifId);
      const kindText = lc.kindLabel || KIND_LABELS[lc.kind] || '档案';
      return `<button type="button" class="story-v3-stamp-card" ${lc.cardId ? `data-v3-open-link="${esc(lc.cardId)}"` : 'disabled'}>
        ${!motif.hidden ? `<div class="story-v3-postage">${renderSouvenirSvg(motif.motifId, { className: 'story-v3-stamp-art', useSprite: Boolean(doc) })}</div>` : ''}
        <div class="story-v3-reltext">
          <div class="story-v3-relmeta">
            <span>${esc(kindText)}</span><i aria-hidden="true"></i><span>${esc(lc.rel || '关联')}</span>
            ${lc.status ? `<span class="story-v3-chip is-warm">${esc(lc.status)}</span>` : ''}
          </div>
          <h3>${esc(lc.target)}</h3>
          ${lc.summaryText ? `<p>${esc(lc.summaryText)}</p>` : ''}
        </div>
        ${lc.cardId ? `<span class="story-v3-stamp-go">${icon('next')}</span>` : ''}
      </button>`;
    }).join('');
    bodyHtml = `<div class="story-v3-stamp-list">${cardsHtml}</div>
      <div class="story-v3-tiny">来自已有档案中的可靠关联</div>`;
  } else {
    // 资料 (Loose-leaf paper with binder holes, red margin, non-empty fields only, icon-only pencil quick-edit)
    const kinds = snap?.facts?.kinds || [];
    const meta = kinds.find(k => k.id === card.kind);
    const fieldOrder = meta?.fields || Object.keys(card.fields || {});
    const locked = new Set(card.userFields || []);
    const entries = fieldOrder
      .map(key => [key, String(card.fields?.[key] || '').trim()])
      .filter(([, val]) => val);

    const injOn = snap?.settings?.injection?.enabled !== false;
    const statusChips = [
      card.pinned ? '<span class="story-pill solid">置顶常驻</span>' : '',
      injOn && card.sentInjected ? '<span class="story-pill accent">上轮已发</span>' : (injOn && card.plannedInjected ? '<span class="story-pill accent">预计下轮带入</span>' : ''),
      confPillHTML ? confPillHTML(card.confidence, { showFact: true }) : '',
      card.status === 'retired' ? '<span class="story-pill">已结束</span>' : '',
    ].filter(Boolean).join('');

    const paperContent = entries.length ? entries.map(([key, val]) => {
      const fEv = card.fieldEvidence?.[key];
      const fConf = (fEv?.stale && !locked.has(key)) ? 'guess' : (card.fieldConfidence?.[key] || '');
      const isEditingThis = uiState.editingField === key;
      const evNote = fEv?.note && fEv.note !== fEv.quote ? `（${fEv.note}）` : '';
      const evStale = fEv?.stale && !locked.has(key) ? ' · 原文已变，待复核' : '';
      const evFloorLabel = Number.isInteger(fEv?.floor)
        ? `（第 ${fEv.floor} 楼）`
        : (Number.isInteger(fEv?.sourceFloor) ? `（前情第 ${fEv.sourceFloor} 楼）` : '');
      const evLabel = `依据${evFloorLabel}：${fEv?.quote || ''}${evNote}${evStale}`;
      const evHtml = fEv?.quote
        ? (Number.isInteger(fEv.floor)
          ? `<button type="button" class="story-field-evidence is-clickable" data-v3-jump-floor="${fEv.floor}" data-v3-jump-quote="${esc(fEv.quote)}" title="查看第 ${fEv.floor} 楼原文">${icon('book')}<span>${esc(evLabel)}</span></button>`
          : `<div class="story-field-evidence">${icon('book')}<span>${esc(evLabel)}</span></div>`)
        : '';

      const isLocked = locked.has(key);
      const lockHtml = isEditingThis
        ? `<button type="button" class="story-field-lock-btn${isLocked ? ' is-locked' : ''}" data-v3-lock-toggle="${esc(key)}" data-orig-locked="${isLocked ? '1' : '0'}" data-locked="${isLocked ? '1' : '0'}" aria-pressed="${isLocked ? 'true' : 'false'}" title="${isLocked ? '已锁定，AI 整理不会覆盖（点击解锁）' : '未锁定，AI 可继续更新（点击锁定）'}" aria-label="${isLocked ? '已锁定，点击解锁' : '未锁定，点击锁定'}">${icon(isLocked ? 'lock' : 'unlock')}</button>`
        : (isLocked
          ? `<span class="story-field-lock-badge" title="已锁定，AI 整理不会覆盖（点击文字进入编辑后可解锁）" aria-label="已锁定">${icon('lock')}</span>`
          : '');

      return `<div class="story-v3-rule${isEditingThis ? ' is-editing' : ''}"${isEditingThis ? ' data-inline-edit-scope' : ''}>
        <div class="story-v3-rule-head">
          <small>${esc(key)}</small>
          <span class="story-fact-block-badges">
            ${confPillHTML ? confPillHTML(fConf, { showFact: true }) : ''}
            ${lockHtml}
          </span>
        </div>
        ${isEditingThis ? `<div class="story-quick-edit-box" data-inline-edit-box>
          <textarea class="story-draft-textarea story-quick-edit-area" data-v3-edit-input data-orig-val="${esc(val)}" rows="3" aria-label="编辑${esc(key)}">${esc(val)}</textarea>
          <div class="story-quick-edit-acts" data-v3-edit-acts hidden>
            <button type="button" class="secondary" data-v3-edit-cancel="${esc(key)}">取消</button>
            <button type="button" class="primary" data-v3-edit-save="${esc(key)}">保存</button>
          </div>
        </div>` : `<div class="story-inline-edit-trigger" role="button" tabindex="0" data-v3-quick-edit="${esc(key)}" aria-label="点击修改${esc(key)}" title="点击文字可直接修改"><p>${esc(val)}</p></div>`}
        ${evHtml}
      </div>`;
    }).join('') : `<div class="story-v3-rule">
      <p class="story-v3-empty-field">这张人物卡片还没有记录字段内容，可点右上角「⋯ → 编辑卡片」补充。</p>
    </div>`;

    const epistemicHtml = dossier?.epistemic?.length ? `<details class="story-details story-vein-details story-v3-epistemic" data-v3-dossier-section="epistemic">
      <summary>人物认知与信息差（${dossier.epistemic.length} 条）</summary>
      <div class="story-details-body">
        ${dossier.epistemic.map(ep => {
          const pillTone = ep.tone === 'known' ? 'accent' : (ep.tone === 'warn' || ep.tone === 'partial' ? 'warn' : '');
          return `<div class="story-epistemic-row">
            <span class="story-pill ${pillTone}">${esc(ep.status)}</span>
            <div class="story-epistemic-body">
              <span class="story-epistemic-text">${esc(ep.text)}</span>
              ${ep.hiddenPart ? `<span class="story-epistemic-hidden">未知部分：${esc(ep.hiddenPart)}</span>` : ''}
            </div>
            ${ep.summaryHash ? `<button type="button" class="story-inline-link" data-v3-open-scene="${esc(ep.summaryHash)}">${Number.isInteger(ep.floor) ? `#${ep.floor}` : '来源'} ›</button>` : (Number.isInteger(ep.floor) ? `<button type="button" class="story-inline-link" data-v3-jump-floor="${ep.floor}">#${ep.floor} ›</button>` : '')}
          </div>`;
        }).join('')}
      </div>
    </details>` : '';

    const journalHtml = hasJournalBridge ? `<div class="story-journal-bridge">
      <span>立绘、好感度与穿着保存在「手账」</span>
      <button type="button" class="text-button" data-v3-open-journal>去手账 ↗</button>
    </div>` : '';

    bodyHtml = `${statusChips ? `<div class="story-fact-tags story-v3-info-tags">${statusChips}</div>` : ''}
      ${card.triggers?.length ? `<div class="story-v3-note"><strong>触发词</strong>：${esc(card.triggers.join('、'))}</div>` : ''}
      <div class="story-v3-paper">${paperContent}</div>
      ${epistemicHtml}
      ${journalHtml}
      ${card.evidenceFloors?.length ? `<div class="story-v3-tiny">来源楼层：第 ${esc(card.evidenceFloors.slice(-8).join('、'))} 楼</div>` : ''}`;
  }

  if (doc && usedMotifIds.length) ensureSouvenirSymbols(doc, usedMotifIds);

  const navItems = [
    ['timeline', '经历', 'book'],
    ...(hasLinks ? [['links', '关联', 'chain']] : []),
    ['info', '资料', 'person'],
  ];

  return {
    visibleScopedHashes,
    html: `<section class="story-v3-full story-v3-scope" aria-label="${esc(card.name)} 人物档案">
      <header class="story-v3-full-head">
        <button type="button" class="story-v3-back-pill" data-v3-full-back aria-label="返回上一页">${icon('back')}<span>返回</span></button>
        <div class="story-v3-full-head-title">
          <strong>${esc(card.name)}</strong>
          <small>人物档案</small>
        </div>
        <button type="button" class="nav-button" data-v3-card-more aria-label="卡片操作">${icon('more')}</button>
      </header>
      ${renderPersonFolderHTML(card, dossier, { avatarInfo, compact: false })}
      <nav class="story-v3-nav" role="tablist" aria-label="人物档案分区">
        ${navItems.map(([id, label, glyph]) => `<button type="button" role="tab" class="${activeTab === id ? 'is-on' : ''}" data-v3-tab="${id}" aria-selected="${activeTab === id}" aria-pressed="${activeTab === id}">${icon(glyph)}<span>${label}</span></button>`).join('')}
      </nav>
      <div class="story-v3-panel" data-v3-panel="${activeTab}">${bodyHtml}</div>
      <div class="story-v3-foot-links">
        <button type="button" class="text-button" data-v3-back-to-list>${icon('back')}<span>返回档案列表</span></button>
      </div>
    </section>`,
  };
}

/**
 * Renders the V3 Motif Picker Dialog body (search, 8 category tabs, auto/hide controls,
 * and responsive SVG catalog grid).
 */
export function renderMotifPickerHTML({
  currentMotif = null,
  selectedCategory = 'all',
  searchQuery = '',
  doc = null,
} = {}) {
  const q = String(searchQuery || '').trim().toLowerCase();
  const catMap = new Map(SOUVENIR_CATEGORIES.map(c => [c.id, c.label]));
  const items = SOUVENIR_CATALOG.filter(item => {
    if (selectedCategory !== 'all' && item.category !== selectedCategory) return false;
    if (!q) return true;
    const catLabel = catMap.get(item.category) || '';
    return item.label.toLowerCase().includes(q)
      || item.id.toLowerCase().includes(q)
      || catLabel.toLowerCase().includes(q)
      || (item.phrases || []).some(p => p.toLowerCase().includes(q));
  });

  if (doc && items.length) ensureSouvenirSymbols(doc, items.map(x => x.id));

  const isManual = currentMotif?.source === 'manual';
  const isHidden = Boolean(currentMotif?.hidden);
  const statusText = isHidden
    ? '当前已隐藏本条插画'
    : (isManual
      ? `当前已手动指定：${currentMotif.label || currentMotif.motifId}`
      : `当前为自动匹配：${currentMotif?.label || '中性装饰'}${currentMotif?.reason ? `（${currentMotif.reason}）` : ''}`);

  return `<div class="story-v3-motif-picker story-v3-scope">
    <div class="story-v3-picker-status">
      <span>${esc(statusText)}</span>
      <div class="story-v3-picker-quick">
        <button type="button" class="secondary" data-v3-pick-motif="" ${!isManual && !isHidden ? 'disabled' : ''}>恢复自动</button>
        <button type="button" class="secondary" data-v3-pick-motif="none" ${isHidden ? 'disabled' : ''}>隐藏插画</button>
      </div>
    </div>
    <div class="story-v3-picker-search">
      <input type="search" class="search" data-v3-picker-search aria-label="搜索纪念插画" placeholder="搜插画名称，如 磁带、竹笛、飞船…" value="${esc(searchQuery)}">
    </div>
    <div class="story-v3-picker-cats" role="group" aria-label="插画分类">
      <button type="button" class="story-v3-cat-btn${selectedCategory === 'all' ? ' is-active' : ''}" data-v3-picker-cat="all" aria-pressed="${selectedCategory === 'all'}">全部 ${SOUVENIR_CATALOG.length}</button>
      ${SOUVENIR_CATEGORIES.map(c => `<button type="button" class="story-v3-cat-btn${selectedCategory === c.id ? ' is-active' : ''}" data-v3-picker-cat="${esc(c.id)}" aria-pressed="${selectedCategory === c.id}">${esc(c.label)} ${c.count}</button>`).join('')}
    </div>
    ${items.length ? `<div class="story-v3-picker-grid">
      ${items.map(item => {
        const picked = !isHidden && currentMotif?.motifId === item.id;
        return `<button type="button" class="story-v3-picker-tile${picked ? ' is-picked' : ''}" data-v3-pick-motif="${esc(item.id)}" aria-pressed="${picked}">
          ${renderSouvenirSvg(item.id, { className: 'story-v3-picker-svg', useSprite: Boolean(doc) })}
          <span>${esc(item.label)}</span>
        </button>`;
      }).join('')}
    </div>` : '<div class="story-v3-empty"><p>没有找到匹配的纪念插画，换个词试试。</p></div>'}
  </div>`;
}

/**
 * Pure presentation helpers for Story App — Unified Archival Stationery Cards
 * & Full-Page Entity Archives (人物拟文件夹列表 · 关系双人邮票卡 · 地点明信片 ·
 * 物品标本挂牌 · 线索案卷条 · 设定活页卡 · 胶带便签纸).
 *
 * Design guarantees:
 * - Zero LLM requests, zero token overhead, zero network fetches.
 * - Shares V3 `.story-v3-scope` semantic tokens so Light, Dark, Fresh, Aero,
 *   and custom themes stay harmonious without hardcoded page colors.
 * - Reuses existing grounded dossier, souvenir SVG catalog, and bound avatars.
 */

import { esc } from './common.js';
import { icon } from './icons.js';
import { resolvePlaceHierarchy } from '../core/story/facts/model.js';
import { ensureSouvenirSymbols, renderSouvenirSvg } from '../core/story/shared/souvenir-art-catalog.js';
import {
  formatFloorRef,
  padArchiveOrder,
  renderMonogramHTML,
  renderPersonFolderHTML,
  renderPortraitMediaHTML,
  resolveLinkSouvenir,
  resolvePersonBoundAvatar,
  resolveSceneSouvenir,
} from './story-person-archive.js';

const ENTITY_KIND_META = {
  person: { serial: '人物档案', subtitle: '人物档案', logTab: '经历', logIcon: 'book' },
  relationship: { serial: '关系档案', subtitle: '关系档案', logTab: '演进', logIcon: 'chain' },
  place: { serial: '地点档案', subtitle: '地点档案', logTab: '场次', logIcon: 'pin' },
  item: { serial: '物品档案', subtitle: '物品档案', logTab: '流转', logIcon: 'bag' },
  thread: { serial: '线索案卷', subtitle: '线索档案', logTab: '进展', logIcon: 'compass' },
  rule: { serial: '世界设定', subtitle: '设定档案', logTab: '场次', logIcon: 'book' },
  note: { serial: '剧情便签', subtitle: '剧情便签', logTab: '场次', logIcon: 'edit' },
};

const splitMilestones = raw => String(raw || '').split(/[；;]+/).map(s => s.trim()).filter(Boolean);

function parseRelationPair(card) {
  const raw = String(card?.fields?.双方 || card?.name || '').trim();
  const parts = raw.split(/\s*(?:与|和|跟|&|×|↔|⇄|—|–|-|\/|、)\s*/).map(s => s.trim()).filter(Boolean);
  return parts.length >= 2 ? [parts[0], parts.slice(1).join(' / ')] : null;
}

function findPersonCardByName(name, allCards = []) {
  const target = String(name || '').trim().toLowerCase();
  if (!target) return null;
  const persons = (allCards || []).filter(c => c && c.kind === 'person');
  const exact = persons.filter(c => String(c.name || '').trim().toLowerCase() === target);
  if (exact.length === 1) return exact[0];
  const aliasHits = persons.filter(c => (c.aliases || []).some(a => String(a || '').trim().toLowerCase() === target));
  return aliasHits.length === 1 ? aliasHits[0] : null;
}

function renderMiniActorSeal(name, allCards, api) {
  const person = findPersonCardByName(name, allCards);
  if (person) {
    const av = resolvePersonBoundAvatar(person, { allCards, api });
    if (av.url) {
      return `<span class="story-ent-seal-av">${renderPortraitMediaHTML(av)}</span>`;
    }
    return `<span class="story-ent-seal-av is-mono">${renderMonogramHTML(av.initial)}</span>`;
  }
  const initial = Array.from(String(name || '?').trim()).find(ch => /[\p{L}\p{N}]/u.test(ch)) || '?';
  return `<span class="story-ent-seal-av is-mono">${renderMonogramHTML(initial)}</span>`;
}

function resolveCardSouvenir(snap, card) {
  const summaryText = Object.values(card?.fields || {}).filter(Boolean).join(' ');
  const isPromise = card?.kind === 'thread' && /约|誓|承|诺|答应|说好|不见不散/.test(`${card?.name || ''} ${summaryText}`);
  return resolveLinkSouvenir(snap, {
    cardId: card?.id || '',
    target: card?.name || '',
    kind: card?.kind || '',
    summaryText,
    isPromise,
  });
}

function renderSouvenirThumb(souvenir, usedMotifIds, className = 'story-ent-art') {
  const motifId = souvenir?.motifId || souvenir?.id;
  if (!souvenir || souvenir.hidden || !motifId) return '';
  usedMotifIds.push(motifId);
  return renderSouvenirSvg(motifId, { className, tone: souvenir.tone || 'tone0' });
}

function earliestLatestFromScenes(scenes = []) {
  const valid = (scenes || []).filter(sc => sc && sc.summaryHash);
  if (!valid.length) return { earliest: null, latest: null };
  const sorted = [...valid].sort((a, b) => (Number(a.floor) || 0) - (Number(b.floor) || 0));
  return {
    earliest: sorted[0] || null,
    latest: sorted[sorted.length - 1] || null,
  };
}

/**
 * Renders one tactile stationery list card for the Archive (`档案`) tab.
 * - `person` renders directly as the V3 manila folder (compact, without earliest/latest strip).
 * - Other 6 kinds render as cohesive archival stationery cards matching V3.
 */
export function renderArchiveListCardHTML(card, {
  allCards = [],
  placeCards = [],
  snap = null,
  api = null,
  orderNum = 1,
  statusPills = '',
  teaser = null,
  usedMotifIds = [],
} = {}) {
  const f = card?.fields || {};
  const serial = padArchiveOrder(orderNum);
  const footerSummary = teaser?.summary ? `<span class="story-ent-foot-note">${esc(teaser.summary)}</span>` : '';

  // 1. 人物：直接拟文件夹（红框样式：页签 + 胶带照片 + 名字 + 简介，紧凑无底部记录条）
  if (card.kind === 'person') {
    const avatarInfo = resolvePersonBoundAvatar(card, { allCards, api });
    const mood = String(f.心境 || '').trim();
    const situation = String(f.处境 || '').trim();
    const extraMeta = (mood && situation && mood !== situation)
      ? `<div class="story-v3-list-mood"><strong>心境</strong><span>${esc(mood)}</span></div>`
      : '';
    return `<button type="button" class="story-ent-list-btn is-person-folder" data-fact-kind="person" data-action="open-fact" data-id="${esc(card.id)}">
      ${renderPersonFolderHTML(card, { personOrder: orderNum }, {
        avatarInfo,
        compact: true,
        showIndex: false,
        listMode: true,
        statusPills,
        extraMeta,
      })}
    </button>`;
  }

  // 2. 关系：双人邮票牵线卡
  if (card.kind === 'relationship') {
    const pair = parseRelationPair(card);
    const baseRel = String(f.基础关系 || '').trim();
    const currentRel = String(f.当前关系 || '').trim();
    const attitude = String(f.态度 || '').trim();
    const milestones = splitMilestones(f.经历);
    return `<button type="button" class="story-ent-card is-relationship" data-fact-kind="relationship" data-action="open-fact" data-id="${esc(card.id)}">
      <span class="story-ent-kicker-row">
        <span class="story-ent-serial">${icon('chain')}<span>关系档案 / ${esc(serial)}</span></span>
        ${baseRel ? `<span class="story-ent-stamp-mini">${esc(baseRel)}</span>` : ''}
        ${statusPills}
      </span>
      ${pair ? `<span class="story-ent-rel-bridge">
        <span class="story-ent-actor-chip">${renderMiniActorSeal(pair[0], allCards, api)}<strong>${esc(pair[0])}</strong></span>
        <span class="story-ent-thread-line" aria-hidden="true"><i></i>${icon('chain')}<i></i></span>
        <span class="story-ent-actor-chip">${renderMiniActorSeal(pair[1], allCards, api)}<strong>${esc(pair[1])}</strong></span>
      </span>` : `<strong class="story-ent-title">${esc(card.name)}</strong>`}
      ${currentRel ? `<span class="story-ent-rel-badge">${esc(currentRel)}</span>` : ''}
      ${attitude ? `<p class="story-ent-body">${esc(attitude)}</p>` : (!currentRel && !milestones.length ? '<p class="story-ent-body is-muted">点击查看或补充双方关系变化</p>' : '')}
      ${milestones.length ? `<span class="story-ent-milestone-bar"><strong>经历 · ${milestones.length}</strong><span>${esc(milestones.at(-1))}</span></span>` : ''}
      ${footerSummary ? `<span class="story-ent-foot">${footerSummary}<span class="story-ent-go">${icon('next')}</span></span>` : ''}
    </button>`;
  }

  // 3. 地点：地标明信片 / 邮戳卡
  if (card.kind === 'place') {
    const placeInfo = resolvePlaceHierarchy(card, placeCards);
    const desc = String(f.描述 || '').trim();
    const regulars = String(f.常在此处 || '').trim();
    const souvenir = resolveCardSouvenir(snap, card);
    const artHtml = renderSouvenirThumb(souvenir, usedMotifIds, 'story-ent-postmark-art');
    return `<button type="button" class="story-ent-card is-place" data-fact-kind="place" data-action="open-fact" data-id="${esc(card.id)}">
      <span class="story-ent-place-main">
        <span class="story-ent-kicker-row">
          <span class="story-ent-serial">${icon('pin')}<span>地点明信片 / ${esc(serial)}</span></span>
          ${statusPills}
        </span>
        ${placeInfo?.parentPathText ? `<span class="story-ent-crumb">${esc(placeInfo.parentPathText)}</span>` : ''}
        <strong class="story-ent-title">${esc(card.name)}</strong>
        ${desc ? `<p class="story-ent-body">${esc(desc)}</p>` : (!regulars ? '<p class="story-ent-body is-muted">点击查看该地点的故事场次与风貌</p>' : '')}
        ${regulars ? `<span class="story-ent-meta-line">常在此处 · ${esc(regulars)}</span>` : ''}
        ${footerSummary ? `<span class="story-ent-foot">${footerSummary}<span class="story-ent-go">${icon('next')}</span></span>` : ''}
      </span>
      <span class="story-ent-postmark" aria-hidden="true">
        ${artHtml || icon('pin')}
        <small>POST</small>
      </span>
    </button>`;
  }

  // 4. 物品：实物标本挂牌卡
  if (card.kind === 'item') {
    const holder = String(f.持有者 || '').trim();
    const detail = [f.描述, f.意义].map(v => String(v || '').trim()).filter(Boolean).join(' · ');
    const souvenir = resolveCardSouvenir(snap, card);
    const artHtml = renderSouvenirThumb(souvenir, usedMotifIds, 'story-ent-tag-art');
    return `<button type="button" class="story-ent-card is-item" data-fact-kind="item" data-action="open-fact" data-id="${esc(card.id)}">
      <span class="story-ent-tag-hole" aria-hidden="true"></span>
      <span class="story-ent-tag-body">
        <span class="story-ent-kicker-row">
          <span class="story-ent-serial">${icon('bag')}<span>物品标本 / ${esc(serial)}</span></span>
          ${holder ? `<span class="story-ent-holder-stamp">持有 · ${esc(holder)}</span>` : ''}
          ${statusPills}
        </span>
        <strong class="story-ent-title">${esc(card.name)}</strong>
        <p class="story-ent-body${detail ? '' : ' is-muted'}">${esc(detail || '点击查看来历、流转记录与意义')}</p>
        ${footerSummary ? `<span class="story-ent-foot">${footerSummary}<span class="story-ent-go">${icon('next')}</span></span>` : ''}
      </span>
      ${artHtml ? `<span class="story-ent-tag-stamp" aria-hidden="true">${artHtml}</span>` : ''}
    </button>`;
  }

  // 5. 线索：案卷图钉追踪卡
  if (card.kind === 'thread') {
    const stateText = String(f.状态 || '').trim();
    const isDone = /已了|失效|完成|结束|放弃|作废|取消/.test(stateText) || card.status === 'retired';
    const deadline = String(f.期限 || '').trim();
    const bodyText = [f.内容, f.参与者 ? `牵涉：${f.参与者}` : ''].map(v => String(v || '').trim()).filter(Boolean).join(' · ');
    return `<button type="button" class="story-ent-card is-thread${isDone ? ' is-done' : ''}" data-fact-kind="thread" data-action="open-fact" data-id="${esc(card.id)}">
      <span class="story-ent-kicker-row">
        <span class="story-ent-pin-dot${isDone ? ' is-done' : ''}" aria-hidden="true"></span>
        <span class="story-ent-serial">线索案卷 / ${esc(serial)}</span>
        <span class="story-ent-case-stamp${isDone ? ' is-done' : ''}">${esc(stateText || (isDone ? '已归档' : '追踪中'))}</span>
        ${deadline ? `<span class="story-ent-stamp-mini">限 · ${esc(deadline)}</span>` : ''}
        ${statusPills}
      </span>
      <strong class="story-ent-title">${esc(card.name)}</strong>
      <p class="story-ent-body${bodyText ? '' : ' is-muted'}">${esc(bodyText || '点击查看线索起因、进展与结果')}</p>
      ${footerSummary ? `<span class="story-ent-foot">${footerSummary}<span class="story-ent-go">${icon('next')}</span></span>` : ''}
    </button>`;
  }

  // 6. 设定：活页索引卡
  if (card.kind === 'rule') {
    const scope = String(f.影响范围 || '').trim();
    const bodyText = String(f.说明 || '').trim();
    return `<button type="button" class="story-ent-card is-rule" data-fact-kind="rule" data-action="open-fact" data-id="${esc(card.id)}">
      <span class="story-ent-kicker-row">
        <span class="story-ent-serial">${icon('book')}<span>世界设定 / ${esc(serial)}</span></span>
        ${scope ? `<span class="story-ent-stamp-mini">${esc(scope)}</span>` : ''}
        ${statusPills}
      </span>
      <strong class="story-ent-title">${esc(card.name)}</strong>
      <p class="story-ent-body${bodyText ? '' : ' is-muted'}">${esc(bodyText || '点击查看或补充世界观规则说明')}</p>
      ${footerSummary ? `<span class="story-ent-foot">${footerSummary}<span class="story-ent-go">${icon('next')}</span></span>` : ''}
    </button>`;
  }

  // 7. 便签：胶带手写便签纸
  const noteBody = String(f.内容 || '').trim()
    || Object.entries(f).filter(([, val]) => String(val || '').trim()).map(([k, val]) => `${k}：${String(val).trim()}`).join(' · ');
  return `<button type="button" class="story-ent-card is-note" data-fact-kind="${esc(card.kind || 'note')}" data-action="open-fact" data-id="${esc(card.id)}">
    <span class="story-ent-tape" aria-hidden="true"></span>
    <span class="story-ent-kicker-row">
      <span class="story-ent-serial">${icon('edit')}<span>剧情便签 / ${esc(serial)}</span></span>
      ${statusPills}
    </span>
    <strong class="story-ent-title">${esc(card.name)}</strong>
    <p class="story-ent-body${noteBody ? '' : ' is-muted'}">${esc(noteBody || '点击查看或补充便签内容')}</p>
    ${footerSummary ? `<span class="story-ent-foot">${footerSummary}<span class="story-ent-go">${icon('next')}</span></span>` : ''}
  </button>`;
}

/** Checks whether a non-person card has primary narrative log/timeline content for its first tab. */
export function entityHasPrimaryLog(card, dossier, placeCards = []) {
  if (!card || !dossier) return false;
  if (dossier.linkedCards?.length) return true;
  if (card.kind === 'relationship') return Boolean(dossier.evolution?.length || dossier.relatedScenes?.length);
  if (card.kind === 'place') {
    const childPlaces = (placeCards || []).filter(other => other.id !== card.id && resolvePlaceHierarchy(other, placeCards).ancestors.at(-1) === card.name);
    return Boolean(dossier.placeEvents?.length || dossier.placeMentionedEvents?.length || childPlaces.length);
  }
  if (card.kind === 'item') return Boolean(dossier.transfers?.length || dossier.relatedScenes?.length);
  if (card.kind === 'thread') return Boolean(dossier.progress?.length || dossier.participantCards?.length || dossier.relatedScenes?.length);
  return Boolean(dossier.relatedScenes?.length);
}

/**
 * Renders the Full-Page Entity Archive for all non-person kinds (relationship, place, item, thread, rule, note).
 * Follows the exact topbar + hero + tabs + timeline / loose-leaf binder paper pattern of Person Archive V3.
 */
export function renderFullEntityArchiveHTML({
  snap,
  card,
  dossier,
  uiState = {},
  allCards = [],
  placeCards = [],
  api = null,
  orderNum = 1,
  confPillHTML = null,
  doc = null,
} = {}) {
  const usedMotifIds = [];
  const meta = ENTITY_KIND_META[card?.kind] || ENTITY_KIND_META.note;
  const serial = padArchiveOrder(orderNum);
  const f = card?.fields || {};
  const childPlaces = card.kind === 'place'
    ? (placeCards || []).filter(other => other.id !== card.id && resolvePlaceHierarchy(other, placeCards).ancestors.at(-1) === card.name)
    : [];
  const placeInfo = card.kind === 'place' ? resolvePlaceHierarchy(card, placeCards) : null;
  const hasLog = entityHasPrimaryLog(card, dossier, placeCards);
  const activeTab = (uiState.tab === 'log' && hasLog) ? 'log' : (uiState.tab === 'info' ? 'info' : (hasLog ? 'log' : 'info'));

  const injOn = snap?.settings?.injection?.enabled !== false;
  const statusChips = [
    card.pinned ? '<span class="story-pill solid">置顶常驻</span>' : '',
    injOn && card.sentInjected ? '<span class="story-pill accent">上轮已发</span>' : (injOn && card.plannedInjected ? '<span class="story-pill accent">预计下轮带入</span>' : ''),
    confPillHTML ? confPillHTML(card.confidence, { showFact: true }) : '',
    card.status === 'retired' ? '<span class="story-pill">已结束</span>' : '',
  ].filter(Boolean).join('');

  // Collect scene pool for earliest/latest quick index on hero
  const heroScenePool = card.kind === 'place'
    ? [...(dossier?.placeEvents || []), ...(dossier?.placeOverflowEvents || [])]
    : [...(dossier?.relatedScenes || [])];
  const { earliest, latest } = earliestLatestFromScenes(heroScenePool);
  const indexRow = (earliest || latest) ? `<div class="story-v3-index">
    ${earliest ? `<button type="button" class="story-v3-idx-btn" data-ent-open-scene="${esc(earliest.summaryHash)}"><span>最早记录</span><strong>${esc(formatFloorRef(earliest))}</strong>${icon('next')}</button>` : '<span></span>'}
    ${earliest && latest ? '<i aria-hidden="true"></i>' : ''}
    ${latest ? `<button type="button" class="story-v3-idx-btn" data-ent-open-scene="${esc(latest.summaryHash)}"><span>最近记录</span><strong>${esc(formatFloorRef(latest))}</strong>${icon('next')}</button>` : '<span></span>'}
  </div>` : '';

  const souvenir = resolveCardSouvenir(snap, card);
  const heroArtHtml = renderSouvenirThumb(souvenir, usedMotifIds, 'story-ent-hero-art');

  // --- Kind-specific Tactile Stationery Hero ---
  let heroHtml = '';
  if (card.kind === 'relationship') {
    const pair = parseRelationPair(card);
    const baseRel = String(f.基础关系 || '').trim();
    const currentRel = String(f.当前关系 || '').trim();
    const attitude = String(f.态度 || '').trim();
    const actorBtn = name => {
      const target = findPersonCardByName(name, allCards);
      const inner = `${renderMiniActorSeal(name, allCards, api)}<strong>${esc(name)}</strong>`;
      return target
        ? `<button type="button" class="story-ent-hero-actor is-link" data-ent-jump-card="${esc(target.id)}">${inner}</button>`
        : `<span class="story-ent-hero-actor">${inner}</span>`;
    };
    heroHtml = `<div class="story-ent-hero is-relationship">
      <div class="story-ent-hero-top">
        <span class="story-ent-serial">${icon('chain')}<span>${esc(meta.serial)} / ${esc(serial)}</span></span>
        ${baseRel ? `<span class="story-ent-stamp-mini">${esc(baseRel)}</span>` : ''}
      </div>
      ${pair ? `<div class="story-ent-hero-pair">
        ${actorBtn(pair[0])}
        <span class="story-ent-thread-line is-hero" aria-hidden="true"><i></i>${icon('chain')}<i></i></span>
        ${actorBtn(pair[1])}
      </div>` : `<h2 class="story-ent-hero-title">${esc(card.name)}</h2>`}
      <div class="story-ent-hero-split">
        <div class="story-ent-hero-copy">
          ${currentRel ? `<div class="story-ent-rel-badge is-lg">${esc(currentRel)}</div>` : ''}
          ${attitude ? `<p>${esc(attitude)}</p>` : ''}
        </div>
        ${heroArtHtml ? `<div class="story-v3-postage story-ent-hero-postage" aria-hidden="true">${heroArtHtml}</div>` : ''}
      </div>
      ${indexRow}
    </div>`;
  } else if (card.kind === 'place') {
    const desc = String(f.描述 || '').trim();
    const regulars = String(f.常在此处 || '').trim();
    const parentChainBtns = (placeInfo?.ancestors || []).map(ancName => {
      const ancCard = (placeCards || []).find(p => p.name === ancName);
      return ancCard
        ? `<button type="button" class="story-ent-crumb-btn" data-ent-jump-card="${esc(ancCard.id)}">${esc(ancName)}</button>`
        : `<span>${esc(ancName)}</span>`;
    });
    heroHtml = `<div class="story-ent-hero is-place">
      <div class="story-ent-hero-top">
        <span class="story-ent-serial">${icon('pin')}<span>地点明信片 / ${esc(serial)}</span></span>
        <span class="story-ent-stamp-mini">${Number(dossier?.placeEventsTotal || 0)} 幕发生于此</span>
      </div>
      ${parentChainBtns.length ? `<div class="story-ent-crumb-bar">${parentChainBtns.join('<i aria-hidden="true">›</i>')}</div>` : ''}
      <div class="story-ent-hero-split">
        <div class="story-ent-hero-copy">
          <h2 class="story-ent-hero-title">${esc(card.name)}</h2>
          ${desc ? `<p>${esc(desc)}</p>` : ''}
          ${regulars ? `<div class="story-ent-meta-line">常在此处 · ${esc(regulars)}</div>` : ''}
        </div>
        <div class="story-ent-postmark is-hero" aria-hidden="true">
          ${heroArtHtml || icon('pin')}
          <small>PLACE</small>
        </div>
      </div>
      ${indexRow}
    </div>`;
  } else if (card.kind === 'item') {
    const holder = String(f.持有者 || '').trim();
    const holderPerson = holder ? findPersonCardByName(holder, allCards) : null;
    const desc = String(f.描述 || f.意义 || '').trim();
    heroHtml = `<div class="story-ent-hero is-item">
      <span class="story-ent-tag-hole is-hero" aria-hidden="true"></span>
      <div class="story-ent-hero-top">
        <span class="story-ent-serial">${icon('bag')}<span>物品标本 / ${esc(serial)}</span></span>
        ${holder ? (holderPerson
          ? `<button type="button" class="story-ent-holder-stamp is-link" data-ent-jump-card="${esc(holderPerson.id)}">持有 · ${esc(holder)} ›</button>`
          : `<span class="story-ent-holder-stamp">持有 · ${esc(holder)}</span>`) : ''}
      </div>
      <div class="story-ent-hero-split">
        <div class="story-ent-hero-copy">
          <h2 class="story-ent-hero-title">${esc(card.name)}</h2>
          ${desc ? `<p>${esc(desc)}</p>` : ''}
        </div>
        ${heroArtHtml ? `<div class="story-v3-postage story-ent-hero-postage" aria-hidden="true">${heroArtHtml}</div>` : ''}
      </div>
      ${indexRow}
    </div>`;
  } else if (card.kind === 'thread') {
    const stateText = String(f.状态 || '').trim();
    const isDone = /已了|失效|完成|结束|放弃|作废|取消/.test(stateText) || card.status === 'retired';
    const deadline = String(f.期限 || '').trim();
    const body = String(f.内容 || '').trim();
    heroHtml = `<div class="story-ent-hero is-thread${isDone ? ' is-done' : ''}">
      <div class="story-ent-hero-top">
        <span class="story-ent-serial"><span class="story-ent-pin-dot${isDone ? ' is-done' : ''}" aria-hidden="true"></span><span>线索案卷 / ${esc(serial)}</span></span>
        <span class="story-ent-case-stamp${isDone ? ' is-done' : ''}">${esc(stateText || (isDone ? '已归档' : '追踪中'))}</span>
      </div>
      <div class="story-ent-hero-split">
        <div class="story-ent-hero-copy">
          <h2 class="story-ent-hero-title">${esc(card.name)}</h2>
          ${deadline ? `<div class="story-ent-meta-line">期限 · ${esc(deadline)}</div>` : ''}
          ${body ? `<p>${esc(body)}</p>` : ''}
        </div>
        ${heroArtHtml ? `<div class="story-v3-postage story-ent-hero-postage" aria-hidden="true">${heroArtHtml}</div>` : ''}
      </div>
      ${indexRow}
    </div>`;
  } else if (card.kind === 'rule') {
    const scope = String(f.影响范围 || '').trim();
    const desc = String(f.说明 || '').trim();
    heroHtml = `<div class="story-ent-hero is-rule">
      <div class="story-ent-hero-top">
        <span class="story-ent-serial">${icon('book')}<span>世界设定 / ${esc(serial)}</span></span>
        ${scope ? `<span class="story-ent-stamp-mini">${esc(scope)}</span>` : ''}
      </div>
      <div class="story-ent-hero-split">
        <div class="story-ent-hero-copy">
          <h2 class="story-ent-hero-title">${esc(card.name)}</h2>
          ${desc ? `<p>${esc(desc)}</p>` : ''}
        </div>
        ${heroArtHtml ? `<div class="story-v3-postage story-ent-hero-postage" aria-hidden="true">${heroArtHtml}</div>` : ''}
      </div>
      ${indexRow}
    </div>`;
  } else {
    const desc = String(f.内容 || '').trim();
    heroHtml = `<div class="story-ent-hero is-note">
      <span class="story-ent-tape" aria-hidden="true"></span>
      <div class="story-ent-hero-top">
        <span class="story-ent-serial">${icon('edit')}<span>剧情便签 / ${esc(serial)}</span></span>
      </div>
      <h2 class="story-ent-hero-title">${esc(card.name)}</h2>
      ${desc ? `<p class="story-ent-hero-note-p">${esc(desc)}</p>` : ''}
      ${indexRow}
    </div>`;
  }

  // Helper: render V3-style scene slips (with souvenir SVG art)
  const renderSceneSlips = (scenes = [], emptyText = '') => {
    if (!scenes.length) return emptyText ? `<div class="story-v3-empty">${esc(emptyText)}</div>` : '';
    return `<div class="story-v3-timeline">${scenes.map(sc => {
      const sv = resolveSceneSouvenir(snap, sc);
      const svMotif = sv?.motifId || sv?.id;
      const artHtml = sv && !sv.hidden && svMotif
        ? (usedMotifIds.push(svMotif), renderSouvenirSvg(svMotif, { className: 'story-v3-slip-art', tone: sv.tone || 'tone0' }))
        : '';
      const hasLocation = Boolean(sc.location);
      const headLeft = sc.time || sc.roleTag || formatFloorRef(sc);
      const headRight = sc.time ? formatFloorRef(sc) : (sc.range || '');
      const jumpAttr = sc.summaryHash
        ? `data-ent-open-scene="${esc(sc.summaryHash)}"`
        : (Number.isInteger(sc.floor) ? `data-ent-jump-floor="${sc.floor}"` : 'disabled');
      return `<article class="story-v3-moment">
        <div class="story-v3-date">
          <span>${esc(headLeft)}</span>
          ${headRight && headRight !== headLeft ? `<small>${esc(headRight)}</small>` : ''}
        </div>
        <div class="story-v3-slip">
          <button type="button" class="story-v3-event-btn" ${jumpAttr}>
            <div class="story-v3-copy${artHtml ? '' : ' is-no-art'}">
              <h3>${esc(sc.title || '剧情记录')}</h3>
              ${sc.excerpt ? `<p>${esc(sc.excerpt)}</p>` : ''}
            </div>
            ${artHtml}
            <div class="story-v3-slip-foot${!hasLocation && !sc.roleTag ? ' is-minimal' : ''}">
              ${hasLocation ? `${icon('pin')}<span>${esc(sc.location)}</span>` : (sc.roleTag ? `<span>${esc(sc.roleTag)}</span>` : '')}
              <span class="story-v3-foot-go">${icon('next')}</span>
            </div>
          </button>
        </div>
      </article>`;
    }).join('')}</div>`;
  };

  // Helper: render timeline milestones / evolution / transfers / progress
  const renderEventSteps = (items = [], { badgeKey = 'stage', titleKey = 'text', descKey = 'excerpt', currentKey = '' } = {}) => {
    if (!items.length) return '';
    return `<div class="story-v3-timeline">${items.map(it => {
      const isCur = Boolean(currentKey && it[currentKey]);
      const floorText = Number.isInteger(it.floor) ? `第 ${it.floor} 楼` : '';
      const jumpAttr = it.summaryHash
        ? `data-ent-open-scene="${esc(it.summaryHash)}"`
        : (Number.isInteger(it.floor) ? `data-ent-jump-floor="${it.floor}" data-ent-jump-quote="${esc(it[descKey] || '')}"` : '');
      const tagOpen = jumpAttr ? `<button type="button" class="story-ent-step-btn" ${jumpAttr}>` : '<div class="story-ent-step-btn is-static">';
      const tagClose = jumpAttr ? '</button>' : '</div>';
      return `<article class="story-v3-moment${isCur ? ' is-current' : ''}">
        <div class="story-v3-date">
          <span>${esc(it[badgeKey] || '记录')}</span>
          ${floorText ? `<small>${esc(floorText)}</small>` : ''}
        </div>
        <div class="story-v3-slip story-ent-step-slip${isCur ? ' is-current' : ''}">
          ${tagOpen}
            <div class="story-ent-step-copy">
              <strong>${esc(it[titleKey] || '')}</strong>
              ${it[descKey] ? `<p>${esc(it[descKey])}</p>` : ''}
            </div>
            ${jumpAttr ? `<span class="story-v3-foot-go">${icon('next')}</span>` : ''}
          ${tagClose}
        </div>
      </article>`;
    }).join('')}</div>`;
  };

  // --- Build Tab Body ---
  let bodyHtml = '';
  if (activeTab === 'log') {
    const sections = [];
    if (card.kind === 'relationship') {
      if (dossier?.evolution?.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>关系演进轨迹</strong><small>${dossier.evolution.length} 个节点</small></div>
          ${renderEventSteps(dossier.evolution, { badgeKey: 'stage', titleKey: 'text', descKey: 'excerpt' })}`);
      }
      if (dossier?.relatedScenes?.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>相关剧情场次</strong><small>${dossier.relatedScenes.length} 幕</small></div>
          ${renderSceneSlips(dossier.relatedScenes)}`);
      }
    } else if (card.kind === 'place') {
      if (childPlaces.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>下级子地点</strong><small>${childPlaces.length} 处</small></div>
          <div class="story-ent-subplaces">${childPlaces.map(ch => `<button type="button" class="story-ent-subplace-chip" data-ent-jump-card="${esc(ch.id)}">${icon('pin')}<span>${esc(ch.name)}</span>${icon('next')}</button>`).join('')}</div>`);
      }
      const previewEvents = dossier?.placeEvents || [];
      const overflowEvents = dossier?.placeOverflowEvents || [];
      const totalEvents = Number(dossier?.placeEventsTotal ?? previewEvents.length);
      const expanded = Boolean(uiState.placeEventsExpanded);
      const shownEvents = expanded ? [...previewEvents, ...overflowEvents] : previewEvents;
      const remain = Math.max(0, totalEvents - shownEvents.length);
      if (shownEvents.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>曾在此发生的故事</strong><small>共 ${totalEvents} 幕</small></div>
          ${renderSceneSlips(shownEvents)}
          ${remain > 0 ? `<button type="button" class="story-v3-load-more" data-ent-expand-events>展开其余 ${remain} 幕</button>` : ''}`);
      }
      if (dossier?.placeMentionedEvents?.length) {
        sections.push(`<details class="story-details story-vein-details" data-ent-section="mentioned">
          <summary>仅被提及 / 计划前往（${dossier.placeMentionedEvents.length} 幕）</summary>
          <div class="story-details-body">${renderSceneSlips(dossier.placeMentionedEvents)}</div>
        </details>`);
      }
    } else if (card.kind === 'item') {
      if (dossier?.transfers?.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>来历与流转履历</strong><small>${dossier.transfers.length} 条</small></div>
          ${renderEventSteps(dossier.transfers, { badgeKey: 'label', titleKey: 'holder', descKey: 'note', currentKey: 'current' })}`);
      }
      if (dossier?.relatedScenes?.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>相关剧情场次</strong><small>${dossier.relatedScenes.length} 幕</small></div>
          ${renderSceneSlips(dossier.relatedScenes)}`);
      }
    } else if (card.kind === 'thread') {
      if (dossier?.progress?.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>线索进展轨迹</strong><small>${dossier.progress.length} 条</small></div>
          ${renderEventSteps(dossier.progress, { badgeKey: 'tag', titleKey: 'text', descKey: 'excerpt' })}`);
      }
      if (dossier?.participantCards?.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>牵涉人物</strong><small>${dossier.participantCards.length} 位</small></div>
          <div class="story-ent-subplaces">${dossier.participantCards.map(p => p.cardId
            ? `<button type="button" class="story-ent-subplace-chip" data-ent-jump-card="${esc(p.cardId)}">${icon('person')}<span>${esc(p.name)}</span>${icon('next')}</button>`
            : `<span class="story-ent-subplace-chip">${icon('person')}<span>${esc(p.name)}</span></span>`).join('')}</div>`);
      }
      if (dossier?.relatedScenes?.length) {
        sections.push(`<div class="story-ent-sec-head"><strong>相关剧情场次</strong><small>${dossier.relatedScenes.length} 幕</small></div>
          ${renderSceneSlips(dossier.relatedScenes)}`);
      }
    } else if (dossier?.relatedScenes?.length) {
      sections.push(`<div class="story-ent-sec-head"><strong>相关剧情场次</strong><small>${dossier.relatedScenes.length} 幕</small></div>
        ${renderSceneSlips(dossier.relatedScenes)}`);
    }

    if (dossier?.linkedCards?.length) {
      const stampCards = dossier.linkedCards.map(lc => {
        const sv = resolveLinkSouvenir(snap, lc);
        const svMotif = sv?.motifId || sv?.id;
        const art = sv && !sv.hidden && svMotif
          ? (usedMotifIds.push(svMotif), renderSouvenirSvg(svMotif, { className: 'story-v3-stamp-art', tone: sv.tone || 'tone0' }))
          : '';
        return `<button type="button" class="story-v3-stamp-card" ${lc.cardId ? `data-ent-jump-card="${esc(lc.cardId)}"` : 'disabled'}>
          <div class="story-v3-postage" aria-hidden="true">${art || icon('book')}</div>
          <div class="story-v3-reltext">
            <div class="story-v3-relmeta">
              <span>${esc(lc.rel || lc.kindLabel || '关联')}</span>
              ${lc.status ? `<i></i><span class="story-v3-chip">${esc(lc.status)}</span>` : ''}
            </div>
            <h3>${esc(lc.target)}</h3>
            ${lc.summaryText ? `<p>${esc(lc.summaryText)}</p>` : ''}
          </div>
          ${lc.cardId ? `<span class="story-v3-stamp-go">${icon('next')}</span>` : ''}
        </button>`;
      }).join('');
      sections.push(`<div class="story-ent-sec-head"><strong>相关档案</strong><small>${dossier.linkedCards.length} 项</small></div>
        <div class="story-v3-stamp-list">${stampCards}</div>`);
    }

    bodyHtml = sections.join('') || '<div class="story-v3-empty">暂时还没有关联的剧情场次记录，可切到「资料」查看或补充内容。</div>';
  } else {
    // 资料：活页纸（或便签纸）展示字段 + 铅笔图标速改并锁定 + 依据跳楼
    const kinds = snap?.facts?.kinds || [];
    const kindDef = kinds.find(k => k.id === card.kind);
    const fieldOrder = kindDef?.fields || Object.keys(card.fields || {});
    const locked = new Set(card.userFields || []);
    const entries = fieldOrder
      .map(key => [key, String(card.fields?.[key] || '').trim()])
      .filter(([, val]) => val);

    const paperContent = entries.length ? entries.map(([key, val]) => {
      const fEv = card.fieldEvidence?.[key];
      const fConf = (fEv?.stale && !locked.has(key)) ? 'guess' : (card.fieldConfidence?.[key] || '');
      const isEditingThis = uiState.editingField === key;
      const milestones = card.kind === 'relationship' && key === '经历' ? splitMilestones(val) : [];
      const evNote = fEv?.note && fEv.note !== fEv.quote ? `（${fEv.note}）` : '';
      const evStale = fEv?.stale && !locked.has(key) ? ' · 原文已变，待复核' : '';
      const evFloorLabel = Number.isInteger(fEv?.floor)
        ? `（第 ${fEv.floor} 楼）`
        : (Number.isInteger(fEv?.sourceFloor) ? `（前情第 ${fEv.sourceFloor} 楼）` : '');
      const evLabel = `依据${evFloorLabel}：${fEv?.quote || ''}${evNote}${evStale}`;
      const evHtml = fEv?.quote
        ? (Number.isInteger(fEv.floor)
          ? `<button type="button" class="story-field-evidence is-clickable" data-ent-jump-floor="${fEv.floor}" data-ent-jump-quote="${esc(fEv.quote)}" title="查看第 ${fEv.floor} 楼原文">${icon('book')}<span>${esc(evLabel)}</span></button>`
          : `<div class="story-field-evidence">${icon('book')}<span>${esc(evLabel)}</span></div>`)
        : '';

      const isLocked = locked.has(key);
      const lockHtml = isEditingThis
        ? `<button type="button" class="story-field-lock-btn${isLocked ? ' is-locked' : ''}" data-ent-lock-toggle="${esc(key)}" data-orig-locked="${isLocked ? '1' : '0'}" data-locked="${isLocked ? '1' : '0'}" aria-pressed="${isLocked ? 'true' : 'false'}" title="${isLocked ? '已锁定，AI 整理不会覆盖（点击解锁）' : '未锁定，AI 可继续更新（点击锁定）'}" aria-label="${isLocked ? '已锁定，点击解锁' : '未锁定，点击锁定'}">${icon(isLocked ? 'lock' : 'unlock')}</button>`
        : (isLocked
          ? `<span class="story-field-lock-badge" title="已锁定，AI 整理不会覆盖（点击文字进入编辑后可解锁）" aria-label="已锁定">${icon('lock')}</span>`
          : '');

      const valHtml = isEditingThis
        ? `<div class="story-quick-edit-box" data-inline-edit-box>
            <textarea class="story-draft-textarea story-quick-edit-area" data-ent-edit-input data-orig-val="${esc(val)}" rows="3" aria-label="编辑${esc(key)}">${esc(val)}</textarea>
            <div class="story-quick-edit-acts" data-ent-edit-acts hidden>
              <button type="button" class="secondary" data-ent-edit-cancel="${esc(key)}">取消</button>
              <button type="button" class="primary" data-ent-edit-save="${esc(key)}">保存</button>
            </div>
          </div>`
        : `<div class="story-inline-edit-trigger" role="button" tabindex="0" data-ent-quick-edit="${esc(key)}" aria-label="点击修改${esc(key)}" title="点击文字可直接修改">${milestones.length > 1
          ? `<ul class="story-milestone-list">${milestones.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`
          : `<p>${esc(val)}</p>`}</div>`;

      return `<div class="story-v3-rule${isEditingThis ? ' is-editing' : ''}"${isEditingThis ? ' data-inline-edit-scope' : ''}>
        <div class="story-v3-rule-head">
          <small>${esc(key)}</small>
          <span class="story-fact-block-badges">
            ${confPillHTML ? confPillHTML(fConf, { showFact: true }) : ''}
            ${lockHtml}
          </span>
        </div>
        ${valHtml}
        ${evHtml}
      </div>`;
    }).join('') : `<div class="story-v3-rule">
      <p class="story-v3-empty-field">这张档案还没有记录字段内容，可点右上角「⋯ → 编辑卡片」补充。</p>
    </div>`;

    const metaNotes = [
      card.aliases?.length ? `<div class="story-v3-note"><strong>别名</strong>：${esc(card.aliases.join('、'))}</div>` : '',
      card.triggers?.length ? `<div class="story-v3-note"><strong>触发词</strong>：${esc(card.triggers.join('、'))}</div>` : '',
    ].filter(Boolean).join('');

    bodyHtml = `${statusChips ? `<div class="story-fact-tags story-v3-info-tags">${statusChips}</div>` : ''}
      ${metaNotes}
      <div class="${card.kind === 'note' ? 'story-ent-note-paper' : 'story-v3-paper'}">${paperContent}</div>
      ${card.evidenceFloors?.length ? `<div class="story-v3-tiny">来源楼层：第 ${esc(card.evidenceFloors.slice(-8).join('、'))} 楼</div>` : ''}`;
  }

  if (doc && usedMotifIds.length) ensureSouvenirSymbols(doc, usedMotifIds);

  const navHtml = hasLog ? `<nav class="story-v3-nav" role="tablist" aria-label="${esc(meta.subtitle)}分区">
    <button type="button" role="tab" aria-selected="${activeTab === 'log'}" class="${activeTab === 'log' ? 'is-on' : ''}" data-ent-tab="log">${icon(meta.logIcon)}<span>${esc(meta.logTab)}</span></button>
    <button type="button" role="tab" aria-selected="${activeTab === 'info'}" class="${activeTab === 'info' ? 'is-on' : ''}" data-ent-tab="info">${icon('book')}<span>资料</span></button>
  </nav>` : '<div class="story-ent-spacer"></div>';

  return {
    usedMotifIds,
    activeTab,
    html: `<section class="story-v3-full story-ent-full story-v3-scope" data-entity-kind="${esc(card.kind)}" aria-label="${esc(card.name)} ${esc(meta.subtitle)}">
      <header class="story-v3-full-head">
        <button type="button" class="story-v3-back-pill" data-ent-full-back aria-label="返回上一页">${icon('back')}<span>返回</span></button>
        <div class="story-v3-full-head-title">
          <strong>${esc(card.name)}</strong>
          <small>${esc(meta.subtitle)}</small>
        </div>
        <button type="button" class="nav-button" data-ent-card-more data-sheet-more="true" aria-label="卡片操作">${icon('more')}</button>
      </header>
      ${heroHtml}
      ${navHtml}
      <div class="story-v3-body">${bodyHtml}</div>
    </section>`,
  };
}

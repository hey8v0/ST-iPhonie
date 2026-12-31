// Summary Detail Letter Sheet extracted from ui/story.js.
// Receives explicit read-only getters & action callbacks, keeping routing & state ownership in storyApp.
import { copyText, esc, menu } from './common.js';
import { icon } from './icons.js';
import { getSummaryLevelMeta } from '../core/story/summary/levels.js';
import { parseSummaryReadableMeta } from '../core/story/shared/archive-view.js';
import { ensureSouvenirSymbols, renderSouvenirSvg } from '../core/story/shared/souvenir-art-catalog.js';
import {
  bindV3AvatarFallbacks,
  isSummaryBookmarked,
  renderPortraitMediaHTML,
  resolvePersonBoundAvatar,
  resolveSceneSouvenir,
} from './story-person-archive.js';

export function openSummaryDetailSheet(hash, {
  backStack = [],
  restoreScrollTop = null,
  openVeinSections = null,
  rawMode = false,
  personContext = null,
  scopedHashes = null,
} = {}, deps) {
  const {
    ctx,
    view,
    nextFrame,
    getSnap,
    getPersonArchive,
    openSheet,
    openMotifPickerDialog,
    openSummaryEditor,
    openFloorExcerptDialog,
    openPersonFull,
    openFactPreview,
    popBackRecord,
    findCardByNameLoose,
    renderSummaryVeinsSections,
    toggleBookmarkForSummaryRow,
    refresh,
    render,
  } = deps;

  const findSummaryItem = h => {
    const snap = getSnap();
    const all = [...(snap?.summaries?.epic || []), ...(snap?.summaries?.stage || []), ...(snap?.summaries?.story || [])];
    return { all, item: all.find(r => r.hash === h) || null };
  };
  const { item: initItem } = findSummaryItem(hash);
  if (!initItem) return;

  const prevRecord = backStack.length ? backStack[backStack.length - 1] : null;
  const prevBackLabel = prevRecord
    ? (prevRecord.kind === 'person-full'
      ? `返回人物档案：${prevRecord.title || '原人物'}`
      : prevRecord.kind === 'person-peek'
        ? `返回速览：${prevRecord.title || '原人物'}`
        : prevRecord.kind === 'fact'
          ? `返回档案：${prevRecord.title || '原卡片'}`
          : `返回原记录：${prevRecord.title || '上一条摘要'}`)
    : '';

  let curRawMode = Boolean(rawMode);

  const buildDetailView = () => {
    const snap = getSnap();
    const { all, item } = findSummaryItem(hash);
    if (!item) return null;
    const lvl = Math.max(0, Number(item.level ?? 0));
    const lvlMeta = getSummaryLevelMeta(lvl);
    const parentItems = (item.parentHashes || []).map(h => all.find(r => r.hash === h)).filter(Boolean);
    const childItems = (item.childHashes || []).map(h => all.find(r => r.hash === h)).filter(Boolean);
    const parsedMeta = parseSummaryReadableMeta(item);
    const rawReadable = String(item.content || '').trim() || item.plain || '（空内容）';
    const displayBody = curRawMode ? rawReadable : parsedMeta.cleanBody;
    const veins = typeof ctx.api.storyGetSummaryVeins === 'function' ? ctx.api.storyGetSummaryVeins(hash) : null;

    // Strictly navigate within current visible scoped list when provided (never jump to invalid/out-of-scope records!).
    let earlierItem = null;
    let laterItem = null;
    if (Array.isArray(scopedHashes) && scopedHashes.length > 0) {
      const validScoped = scopedHashes
        .map(h => all.find(r => r && r.hash === h && r.valid !== false))
        .filter(Boolean)
        .sort((a, b) => Number(a.sourceStart ?? a.sourceEnd ?? 0) - Number(b.sourceStart ?? b.sourceEnd ?? 0));
      const curIdx = validScoped.findIndex(r => r.hash === hash);
      if (curIdx >= 0) {
        earlierItem = curIdx > 0 ? validScoped[curIdx - 1] : null;
        laterItem = curIdx < validScoped.length - 1 ? validScoped[curIdx + 1] : null;
      }
    } else {
      const samePool = (item.kind === 'story' ? (snap?.summaries?.story || []) : item.kind === 'stage' ? (snap?.summaries?.stage || []) : (snap?.summaries?.epic || []))
        .filter(r => r && r.hash && r.valid !== false)
        .slice()
        .sort((a, b) => Number(a.sourceStart ?? a.sourceEnd ?? 0) - Number(b.sourceStart ?? b.sourceEnd ?? 0));
      const curPoolIdx = samePool.findIndex(r => r.hash === hash);
      earlierItem = curPoolIdx > 0 ? samePool[curPoolIdx - 1] : null;
      laterItem = curPoolIdx >= 0 && curPoolIdx < samePool.length - 1 ? samePool[curPoolIdx + 1] : null;
    }

    const anchorFloor = Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.length
      ? Number(item.sourceMessageIds[item.sourceMessageIds.length - 1])
      : (Number.isInteger(Number(item.sourceEnd)) && Number(item.sourceEnd) >= 0 ? Number(item.sourceEnd) : null);

    const motif = resolveSceneSouvenir(snap, {
      summaryKey: item.key || item.hash,
      summaryHash: item.hash,
      title: parsedMeta.cleanTitle,
      location: parsedMeta.location,
      body: parsedMeta.cleanBody,
      excerpt: parsedMeta.excerpt,
    });
    if (!motif.hidden && motif.motifId) ensureSouvenirSymbols(ctx.doc, [motif.motifId]);
    const bookmarked = isSummaryBookmarked(snap, item);

    const locCard = parsedMeta.location ? findCardByNameLoose('place', parsedMeta.location) : null;
    const peopleChips = parsedMeta.participants.slice(0, 8).map(p => {
      const hitCard = findCardByNameLoose('person', p.name);
      const roleNote = p.role === 'mentioned' ? ' · 提及' : (p.role === 'remote' ? ' · 远程' : '');
      return hitCard
        ? `<button type="button" class="story-subplace-chip is-arch-link" data-jump-card="${esc(hitCard.id)}">${icon('person')}<span>${esc(p.name)}${esc(roleNote)}</span></button>`
        : `<span class="story-pill">${esc(p.name)}${esc(roleNote)}</span>`;
    }).join('');

    const ctxPersonCard = personContext?.cardId
      ? (snap?.facts?.cards || []).find(c => c.id === personContext.cardId && c.kind === 'person')
      : null;
    const ctxAvatar = ctxPersonCard
      ? resolvePersonBoundAvatar(ctxPersonCard, { allCards: snap?.facts?.cards || [], api: ctx.api })
      : null;
    const signatureHtml = ctxPersonCard ? `<div class="story-v3-signature">
        <button type="button" class="story-v3-sign-btn" data-v3-letter-person="${esc(ctxPersonCard.id)}">
          <span class="story-v3-sign-av">${renderPortraitMediaHTML(ctxAvatar)}</span>
          <strong>${esc(ctxPersonCard.name)}</strong>
          ${icon('next')}
        </button>
        ${personContext.roleTag ? `<small>${esc(personContext.roleTag)}</small>` : ''}
      </div>` : '';

    const metaSublineParts = [
      parsedMeta.time ? `<span>${esc(parsedMeta.time)}</span>` : '',
      parsedMeta.location ? (locCard
        ? `<button type="button" class="story-v3-loc-inline" data-jump-card="${esc(locCard.id)}">${icon('pin')}<span>${esc(parsedMeta.location)}</span></button>`
        : `<span class="story-v3-loc-inline">${icon('pin')}<span>${esc(parsedMeta.location)}</span></span>`) : '',
    ].filter(Boolean);

    const navBarHtml = (earlierItem || laterItem || !item.fromFloor) ? `<div class="story-reader-nav">
        <button type="button" class="secondary story-reader-step" ${earlierItem ? `data-step-summary="${esc(earlierItem.hash)}"` : 'disabled'}>${icon('back')}<span>上一幕</span></button>
        ${!item.fromFloor ? `<button type="button" class="secondary story-reader-edit" data-inline-summary-edit>${icon('edit')}<span>编辑</span></button>` : ''}
        <button type="button" class="secondary story-reader-step" ${laterItem ? `data-step-summary="${esc(laterItem.hash)}"` : 'disabled'}><span>下一幕</span>${icon('next')}</button>
      </div>` : '';

    const headerStamp = [
      `${lvlMeta.badge} · ${item.kindLabel || lvlMeta.label}`,
      item.range || (Number.isInteger(anchorFloor) ? `第 ${anchorFloor} 楼` : ''),
    ].filter(Boolean).join('　/　');

    return {
      item,
      parsedMeta,
      rawReadable,
      motif,
      html: `<div class="story-sheet-stack story-v3-scope">
          ${prevRecord ? `<button type="button" class="story-vein-back" data-vein-back>${icon('back')}<span>${esc(prevBackLabel)}</span></button>` : ''}
          <article class="story-v3-letter">
            <div class="story-v3-letter-top">
              <div class="story-v3-letter-stamp">
                <small>${esc(headerStamp)}</small>
                ${item.externalImport ? '<span class="story-pill accent">外部导入</span>' : ''}
                ${item.covered ? '<span class="story-pill">已并入上级</span>' : ''}
              </div>
              ${item.valid !== false && typeof ctx.api.storyToggleArchiveBookmark === 'function'
                ? `<button type="button" class="story-v3-mark${bookmarked ? ' is-kept' : ''}" data-v3-letter-mark aria-pressed="${bookmarked}" aria-label="${bookmarked ? '移除书签' : '收藏这一幕'}">${icon('star')}</button>`
                : ''}
            </div>
            ${!motif.hidden ? `<div class="story-v3-drawing">${renderSouvenirSvg(motif.motifId, { className: 'story-v3-letter-art', useSprite: true })}</div>` : ''}
            <h3 class="story-v3-letter-title">${esc(parsedMeta.cleanTitle || item.title || item.kindLabel)}</h3>
            ${metaSublineParts.length ? `<div class="story-v3-letter-sub">${metaSublineParts.join('<i aria-hidden="true">·</i>')}</div>` : ''}
            ${parsedMeta.hasRawMarkup ? `<div class="story-v3-letter-mode"><div class="story-mini-seg story-read-mode-seg" role="group" aria-label="摘要阅读格式">
              <button type="button" data-summary-raw-mode="clean" aria-pressed="${!curRawMode}">洁净阅读</button>
              <button type="button" data-summary-raw-mode="raw" aria-pressed="${curRawMode}">原始标签</button>
            </div></div>` : ''}
            ${item.valid === false && item.statusReason ? `<p class="story-inline-warn">${esc(item.statusReason)}</p>` : ''}
            <div class="story-summary-body story-v3-letter-body${curRawMode ? ' is-raw' : ''}">${esc(displayBody)}</div>
            ${signatureHtml}
          </article>
          ${parentItems.length ? `<div class="story-fact-block">
            <div class="story-fact-block-label"><span>所属上级总结</span></div>
            <div class="story-subplace-chips">${parentItems.map(p => `<button type="button" class="story-subplace-chip" data-jump-summary="${esc(p.hash)}">${icon('layers')}<span>${esc(getSummaryLevelMeta(p.level ?? 0).badge)} · ${esc(parseSummaryReadableMeta(p).cleanTitle)}</span></button>`).join('')}</div>
          </div>` : ''}
          ${peopleChips ? `<div class="story-fact-block">
            <div class="story-fact-block-label"><span>本幕人物（点人物直达档案）</span></div>
            <div class="story-subplace-chips">${peopleChips}</div>
          </div>` : ''}
          ${Number.isInteger(anchorFloor) && typeof ctx.api.storyGetFloor === 'function' ? `<button type="button" class="story-subplace-chip story-floor-jump-bar" data-jump-floor="${anchorFloor}">${icon('file')}<span>查看第 ${anchorFloor} 楼正文原文</span></button>` : ''}
          ${renderSummaryVeinsSections(veins)}
          ${childItems.length ? `<div class="story-fact-block">
            <div class="story-fact-block-label"><span>由以下 ${childItems.length} 段下级总结压缩而来</span></div>
            <div class="story-subplace-chips">${childItems.map(ch => `<button type="button" class="story-subplace-chip" data-jump-summary="${esc(ch.hash)}">${icon('branch')}<span>${esc(getSummaryLevelMeta(ch.level ?? 0).badge)} · ${esc(parseSummaryReadableMeta(ch).cleanTitle)}${ch.range ? `（${esc(ch.range)}）` : ''}</span></button>`).join('')}</div>
          </div>` : ''}
          ${navBarHtml}
        </div>`,
    };
  };

  let built = buildDetailView();
  if (!built) return;

  const kindNameOf = item => {
    const raw = String(item?.kindLabel || '').trim();
    if (raw) return raw;
    return getSummaryLevelMeta(Math.max(0, Number(item?.level ?? 0))).label || '剧情摘要';
  };
  const isHigherSummaryOf = item => Math.max(0, Number(item?.level ?? 0)) > 0 || item?.kind === 'stage' || item?.kind === 'epic';
  const initKindName = kindNameOf(built.item);

  const d = openSheet(built.parsedMeta.cleanTitle || built.item.title || initKindName, built.html, [], {
    headerMoreLabel: `${initKindName}操作`,
    headerMore: async previewDialog => {
      const latest = buildDetailView() || built;
      const kindName = kindNameOf(latest.item);
      const isHigherSummary = isHigherSummaryOf(latest.item);
      const motifNote = latest.motif.hidden
        ? '当前已隐藏 · 点此自选或恢复自动'
        : (latest.motif.source === 'manual' ? `已自选：${latest.motif.label}` : `自动匹配：${latest.motif.label}`);
      const choice = await menu(ctx, `${latest.parsedMeta.cleanTitle || latest.item.title || kindName} · 操作`, [
        ...(latest.item.valid !== false && typeof ctx.api.storySetArchiveMotif === 'function'
          ? [{ key: 'motif', icon: 'paint', label: '更换纪念插画', note: motifNote }]
          : []),
        ...(!latest.item.fromFloor ? [{ key: 'edit', icon: 'edit', label: `编辑${kindName}`, note: `修改这条${kindName}的正文内容` }] : []),
        { key: 'copy', icon: 'copy', label: '复制正文', note: '复制到剪贴板' },
        ...(!latest.item.fromFloor ? [{
          key: 'delete',
          icon: 'trash',
          label: `删除${kindName}`,
          note: isHigherSummary ? '仅删除这条总结，不影响下级摘要和正文' : '从已保存记忆中移除，不影响聊天正文',
          danger: true,
        }] : []),
      ], { over: true });
      if (!choice) return;
      if (choice === 'motif') {
        openMotifPickerDialog({
          targetKey: `summary:${latest.item.key || latest.item.hash}`,
          summaryRow: latest.item,
          currentMotif: latest.motif,
          onApplied: () => {
            if (!previewDialog.live) return;
            const curScroll = previewDialog.body.scrollTop;
            const openSecs = captureOpenVeinSections();
            const next = buildDetailView();
            if (next) {
              built = next;
              previewDialog.setContent(next.html);
              bindV3AvatarFallbacks(previewDialog.overlay);
              for (const sec of openSecs) {
                const el = previewDialog.body.querySelector(`details[data-vein-section="${sec}"]`);
                if (el) el.open = true;
              }
              previewDialog.body.scrollTop = curScroll;
            }
          },
        });
      } else if (choice === 'edit') {
        previewDialog.close();
        openSummaryEditor(latest.item);
      } else if (choice === 'copy') {
        await copyText(ctx.win, curRawMode ? latest.rawReadable : latest.parsedMeta.cleanBody);
        ctx.notify(`已复制${kindName}内容`);
      } else if (choice === 'delete') {
        const confirmText = isHigherSummary
          ? `仅删除这条${kindName}，不会删掉底层的普通剧情摘要或聊天正文，之后可以随时重新总结。`
          : '删除后会从已保存记忆中移除，不影响聊天正文，可在需要时重新补写。';
        if (!await ctx.confirm(`删除这条${kindName}？`, confirmText, { over: true }) || !previewDialog.live) return;
        await ctx.api.storyDeleteSummary({ hash });
        ctx.notify(`已删除${kindName}`);
        previewDialog.close();
        refresh();
      }
    },
  });
  if (d.body?.closest?.('.sheet')) d.body.closest('.sheet').classList.add('story-detail-sheet');
  bindV3AvatarFallbacks(d.overlay);

  // Clicking backdrop / close / Esc when opened from Person Archive restores exact scroll & focus cleanly.
  let closedByNavigation = false;
  d.onClose(() => {
    if (closedByNavigation) return;
    const personArchive = getPersonArchive();
    if (prevRecord?.kind === 'person-full' && personArchive?.cardId === prevRecord.cardId) {
      if (Number.isFinite(prevRecord.scrollTop)) view.root.scrollTop = prevRecord.scrollTop;
      if (prevRecord.focusSelector) {
        nextFrame(() => {
          const el = view.root.querySelector(prevRecord.focusSelector);
          if (el) el.focus({ preventScroll: true });
        });
      }
    }
  });

  if (Array.isArray(openVeinSections) && openVeinSections.length) {
    for (const sec of openVeinSections) {
      const el = d.body.querySelector(`details[data-vein-section="${sec}"]`);
      if (el) el.open = true;
    }
  }
  if (Number.isFinite(restoreScrollTop) && restoreScrollTop > 0) {
    nextFrame(() => { try { d.body.scrollTop = restoreScrollTop; } catch {} });
  }
  const captureOpenVeinSections = () => [...d.body.querySelectorAll('details[data-vein-section]')].filter(el => el.open).map(el => el.dataset.veinSection).filter(Boolean);
  const redrawDetailInPlace = ({ focusSelector = '' } = {}) => {
    const curScroll = d.body.scrollTop;
    const openSecs = captureOpenVeinSections();
    const next = buildDetailView();
    if (!next) return;
    built = next;
    d.setContent(next.html);
    bindV3AvatarFallbacks(d.overlay);
    for (const sec of openSecs) {
      const el = d.body.querySelector(`details[data-vein-section="${sec}"]`);
      if (el) el.open = true;
    }
    d.body.scrollTop = curScroll;
    if (focusSelector) {
      const el = d.body.querySelector(focusSelector);
      if (el) el.focus({ preventScroll: true });
    }
  };

  d.body.addEventListener('click', async e => {
    const snap = getSnap();
    const backBtn = e.target.closest('[data-vein-back]');
    if (backBtn && prevRecord) {
      closedByNavigation = true;
      d.close();
      popBackRecord(backStack);
      return;
    }
    const markBtn = e.target.closest('[data-v3-letter-mark]');
    if (markBtn) {
      await toggleBookmarkForSummaryRow(built.item);
      redrawDetailInPlace({ focusSelector: '[data-v3-letter-mark]' });
      if (getPersonArchive()) render();
      return;
    }
    const letterPersonBtn = e.target.closest('[data-v3-letter-person]');
    if (letterPersonBtn) {
      const targetId = letterPersonBtn.dataset.v3LetterPerson;
      // Loop guard: if we came straight from this person's full archive, pop back cleanly!
      if (prevRecord?.kind === 'person-full' && prevRecord.cardId === targetId) {
        closedByNavigation = true;
        d.close();
        popBackRecord(backStack);
        return;
      }
      const targetCard = (snap?.facts?.cards || []).find(c => c.id === targetId && c.kind === 'person');
      if (targetCard) {
        closedByNavigation = true;
        const nextStack = prevRecord?.kind === 'person-peek' && prevRecord.cardId === targetId
          ? backStack.slice(0, -1)
          : [...backStack, { kind: 'summary', hash, title: built.parsedMeta.cleanTitle || built.item.title || built.item.kindLabel, scrollTop: d.body.scrollTop, openVeinSections: captureOpenVeinSections(), rawMode: curRawMode, personContext, scopedHashes }];
        d.close();
        openPersonFull(targetCard, { openedFromPeek: prevRecord?.kind === 'person-peek' && prevRecord.cardId === targetId, backStack: nextStack });
      }
      return;
    }
    const modeBtn = e.target.closest('[data-summary-raw-mode]');
    if (modeBtn) {
      const nextRaw = modeBtn.dataset.summaryRawMode === 'raw';
      if (nextRaw !== curRawMode) {
        curRawMode = nextRaw;
        const bodyEl = d.body.querySelector('.story-summary-body');
        if (bodyEl) {
          bodyEl.textContent = curRawMode ? built.rawReadable : built.parsedMeta.cleanBody;
          bodyEl.classList.toggle('is-raw', curRawMode);
        }
        for (const b of d.body.querySelectorAll('[data-summary-raw-mode]')) {
          b.setAttribute('aria-pressed', String((b.dataset.summaryRawMode === 'raw') === curRawMode));
        }
      }
      return;
    }
    const stepBtn = e.target.closest('[data-step-summary]');
    if (stepBtn && stepBtn.dataset.stepSummary) {
      closedByNavigation = true;
      d.close();
      openSummaryDetailSheet(stepBtn.dataset.stepSummary, { backStack, rawMode: curRawMode, personContext, scopedHashes }, deps);
      return;
    }
    if (e.target.closest('[data-inline-summary-edit]') && !built.item.fromFloor) {
      closedByNavigation = true;
      d.close();
      openSummaryEditor(built.item);
      return;
    }
    const cardJump = e.target.closest('[data-jump-card]');
    if (cardJump) {
      const target = (snap?.facts?.cards || []).find(c => c.id === cardJump.dataset.jumpCard);
      if (target) {
        // Circular-jump guard: if jumping back to the exact card on top of backStack, pop cleanly!
        if ((prevRecord?.kind === 'person-full' || prevRecord?.kind === 'person-peek' || prevRecord?.kind === 'entity-full') && prevRecord.cardId === target.id) {
          closedByNavigation = true;
          d.close();
          popBackRecord(backStack);
          return;
        }
        closedByNavigation = true;
        const nextStack = [...backStack, { kind: 'summary', hash, title: built.parsedMeta.cleanTitle || built.item.title || built.item.kindLabel, scrollTop: d.body.scrollTop, openVeinSections: captureOpenVeinSections(), rawMode: curRawMode, personContext, scopedHashes }];
        d.close();
        openFactPreview(target, { backStack: nextStack });
      }
      return;
    }
    const floorJump = e.target.closest('[data-jump-floor]');
    if (floorJump) {
      const fl = Number(floorJump.dataset.jumpFloor);
      if (Number.isInteger(fl)) openFloorExcerptDialog(fl, '', { over: true });
      return;
    }
    const rejectBtn = e.target.closest('[data-vein-reject]');
    if (rejectBtn && typeof ctx.api.storyRejectVeinLink === 'function') {
      const linkId = rejectBtn.dataset.veinReject;
      const ok = await ctx.confirm('解除这条剧情关联？', '解除后该关联不会在后续自动恢复，原摘要内容保持不变。', { over: true });
      if (!ok || !d.live) return;
      const res = await ctx.api.storyRejectVeinLink(linkId, { reason: '用户手动解除关联' });
      if (res?.ok) {
        ctx.notify('已解除关联并记录偏好');
        redrawDetailInPlace();
      }
      return;
    }
    const correctBtn = e.target.closest('[data-vein-correct]');
    if (correctBtn && typeof ctx.api.storyCorrectVeinLink === 'function') {
      const linkId = correctBtn.dataset.veinCorrect;
      const nextType = await menu(ctx, '确认或更正脉络类型', [
        { key: 'confirm', icon: 'check', label: '标为「已证实」', note: '保留原类型并确认可靠' },
        { key: 'continuation', icon: 'branch', label: '改为「延续」' },
        { key: 'causal', icon: 'branch', label: '改为「因果」' },
        { key: 'correction', icon: 'edit', label: '改为「纠正」' },
        { key: 'plan_fulfilled', icon: 'check', label: '改为「计划兑现」' },
        { key: 'plan_cancelled', icon: 'close', label: '改为「计划取消」' },
        { key: 'epistemic_shift', icon: 'info', label: '改为「认知变化」' },
      ], { over: true });
      if (!nextType) return;
      const patch = nextType === 'confirm' ? { status: 'confirmed' } : { type: nextType, status: 'confirmed' };
      const res = await ctx.api.storyCorrectVeinLink(linkId, patch);
      if (res?.ok) {
        ctx.notify('已更新剧情脉络');
        redrawDetailInPlace();
      }
      return;
    }
    const jump = e.target.closest('[data-jump-summary]');
    if (!jump) return;
    closedByNavigation = true;
    const nextStack = [...backStack, { kind: 'summary', hash, title: built.parsedMeta.cleanTitle || built.item.title || built.item.kindLabel, scrollTop: d.body.scrollTop, openVeinSections: captureOpenVeinSections(), rawMode: curRawMode, personContext, scopedHashes }];
    d.close();
    openSummaryDetailSheet(jump.dataset.jumpSummary, { backStack: nextStack }, deps);
  });
}

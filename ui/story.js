import { showStorySettings } from './story-preferences.js';
import { btn, copyText, createView, empty, esc, field, groupTitle, heading, help, input, menu, select, textArea, toggle } from './common.js';
import { icon } from './icons.js';
import { buildPlaceTree, resolvePlaceHierarchy } from '../core/story/facts/model.js';
import { buildSummaryTree, getSummaryLevelMeta } from '../core/story/summary/levels.js';
import { createStoryDialogs } from './story-dialogs.js';
import { buildLocalDiagnosticReport } from '../core/story/adaptive/diagnostic-report.js';
import { buildCardDossier, buildCardStoryTeaser, buildHumanHitReason, formatSearchHitReadableText, parseSummaryReadableMeta } from '../core/story/shared/archive-view.js';
import { ensureSouvenirSymbols, renderSouvenirSvg } from '../core/story/shared/souvenir-art-catalog.js';
import {
  bindV3AvatarFallbacks,
  isSummaryBookmarked,
  renderFullPersonArchiveHTML,
  renderMotifPickerHTML,
  renderPersonPeekHTML,
  renderPortraitMediaHTML,
  resolveLinkSouvenir,
  resolvePersonBoundAvatar,
  resolveSceneSouvenir,
} from './story-person-archive.js';
import {
  entityHasPrimaryLog,
  renderArchiveListCardHTML,
  renderFullEntityArchiveHTML,
} from './story-entity-archive.js';
import { saveFile } from '../download.js';
import { openContextXrayDialog } from './context-xray.js';
import {
  HIERARCHY_MODE_LABELS,
  renderSummaryTimelineHTML as renderSummaryTimelinePure,
  renderSummaryTreeHTML as renderSummaryTreePure,
  renderHitBreakdown,
  renderGraphPath,
  renderHierarchyPath,
  renderAdaptiveDiagnosticsBox,
  renderTemporalDiagnosticsBox,
  renderHierarchyDiagnosticsBox,
  recallLabel,
  recallReport,
} from './story-summary-views.js';
import { openEconomyLedgerSheet as openEconomyLedgerDialog } from './story-economy-sheet.js';
import { openSummaryDetailSheet } from './story-summary-detail.js';

export { formatSearchHitReadableText };

const KIND_ICON = {
  person: 'person',
  relationship: 'chain',
  place: 'pin',
  item: 'bag',
  thread: 'compass',
  rule: 'book',
  note: 'edit',
};

const MODES = [
  { id: 'tagged', name: '自带摘要块', badge: '推荐', desc: '直接读取角色卡或预设自带的 <bakemono> / 自定义摘要块，读取不调用模型。阶段总结和事实整理按设置运行，可能另有请求。' },
  { id: 'auto', name: '省心全自动', badge: '每轮调模型', desc: '角色卡没有自带摘要块时用：每轮回复后自动调一次模型写摘要并保存，自动保存阶段和上层总结，更新事实卡并精简已总结的旧楼。' },
  { id: 'manual', name: '纯手动整理', badge: '零后台', desc: '平时不自动发请求，只在你点扫描、总结或整理按钮时才处理，完全可控。' },
];

const MODE_LABELS = { auto: '后台生成摘要', inline: '随文生成摘要', tagged: '自带摘要块', manual: '纯手动整理' };
const SUMMARY_LEVELS = [
  ['all', '全部'],
  ['story', '剧情摘要'],
  ['stage', '阶段总结'],
  ['epic', '多次总结'],
];

const formatTime = value => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const formatCharCount = value => {
  const n = Math.max(0, Math.round(Number(value) || 0));
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')} 万字`;
  return `${n.toLocaleString()} 字`;
};

export function storyApp(ctx) {
  const view = createView(ctx, 'story');
  const nextFrame = fn => (typeof ctx.win?.requestAnimationFrame === 'function' ? ctx.win.requestAnimationFrame(fn) : setTimeout(fn, 0));
  let tab = 'overview';
  let pickedMode = 'tagged';
  let summaryFilter = 'all';
  let summaryOrder = 'desc';
  let summaryQuery = '';
  let summaryBatchMode = false;
  let summarySelected = new Set();
  let lastSummaryChatKey = '';
  let factKind = 'all';
  let factQuery = '';
  let placeViewMode = 'tree';
  let vectorQuery = '';
  let vectorSearchHits = null;
  const cssEsc = v => (typeof ctx.win?.CSS?.escape === 'function'
    ? ctx.win.CSS.escape(String(v))
    : (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(String(v))
      : String(v).replace(/["\\]/g, '\\$&')));
  let confirmingInlineDiscard = false;
  async function discardInlineEdit(mode, prevField = '') {
    const target = mode === 'v3' ? personArchive : entityArchive;
    if (!target?.editingField) return true;
    const fieldName = prevField || target.editingField;
    if (getInlineEditInfo(mode).dirty) {
      if (confirmingInlineDiscard) return false;
      confirmingInlineDiscard = true;
      let ok = false;
      try {
        ok = await ctx.confirm('放弃未保存的编辑内容？', `字段「${fieldName}」还有未保存的修改。`, { over: true });
      } finally {
        confirmingInlineDiscard = false;
      }
      if (!ok || view.disposed) return false;
    }
    const curTarget = mode === 'v3' ? personArchive : entityArchive;
    if (!curTarget?.editingField) return true;
    curTarget.editingField = null;
    const restoreObj = {
      scrollTop: view.root.scrollTop,
      focusSelector: fieldName ? `[data-${mode}-quick-edit="${cssEsc(fieldName)}"]` : '',
    };
    if (mode === 'v3') personArchivePendingRestore = restoreObj;
    else entityArchivePendingRestore = restoreObj;
    render();
    return true;
  }
  let vectorSearchReport = null;
  let proDiagOpen = false;
  let snap = null;
  let memorySheet = null;
  let activePeekSheet = null;
  let personArchive = null;
  let lastPersonArchiveScopedHashes = [];
  let personArchivePendingRestore = null;
  let entityArchive = null;
  let entityArchivePendingRestore = null;
  let lastStageKey = '';
  // What each search box last showed, so typing only touches the list when it really changes.
  const lastResults = { summary: '', facts: '' };
  const searchFields = '[data-field="summary-search"],[data-field="fact-search"],[data-field="vector-query"]';
  let composing = false, refreshWaiting = false, resultsFade = null;
  function formatVectorIndexStatus(s) {
    const v = s?.vector || {};
    const providerTag = v.effectiveProvider === 'phone'
      ? '小手机向量模型'
      : v.effectiveProvider === 'custom-openai'
        ? '自定义嵌入接口'
        : '本地轻量检索';
    return v.indexing
      ? `正在建索引：${v.progress?.done || 0} / ${v.progress?.total || 0}`
      : v.enabled
        ? `已索引 ${v.indexedCount || 0} 段 · 覆盖 ${v.sourceCount || 0} 楼 · ${providerTag}${v.dirty ? '（待刷新）' : ''}`
        : `自动联想已关 · 可直接本地免费搜摘要、档案与楼层`;
  }
  function patchVectorStatus(s) {
    const statusEl = view.root.querySelector('[data-story-index-status]');
    if (!statusEl) return false;
    const text = formatVectorIndexStatus(s);
    if (statusEl.textContent !== text) statusEl.textContent = text;
    const v = s?.vector || {};
    const lock = Boolean(s?.busy || v.indexing);
    for (const sel of ['[data-action="vector-index"]', '[data-action="vector-rebuild"]', '[data-action="vector-rebuild-hierarchy"]']) {
      const btnEl = view.root.querySelector(sel);
      if (btnEl && btnEl.disabled !== lock) btnEl.disabled = lock;
    }
    return true;
  }
  /**
   * A search typed into: only the list under the box is drawn again, so the box itself — its text, its cursor and the
   * input method's candidates — is never taken away. The list comes in as a whole with one very light fade.
   */
  function patchResults(kind) {
    const s = snap || loadSnapshot();
    const box = view.root.querySelector(`[data-story-results="${kind}"]`);
    if (!box) { render(); return; }
    const html = kind === 'summary' ? summaryListHTML(s) : factsListHTML(s);
    if (html === lastResults[kind]) return;
    lastResults[kind] = html;
    const hadEmpty = !!box.querySelector('.empty');
    box.innerHTML = html;
    if (kind === 'facts') bindV3AvatarFallbacks(box);
    if (!hadEmpty) for (const el of box.querySelectorAll('.empty')) el.setAttribute('data-empty-enter', '');
    if (!resultsFade && typeof box.animate === 'function' && !ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      resultsFade = box.animate([{opacity: .88}, {opacity: 1}], {duration: 160, easing: 'cubic-bezier(.23,1,.32,1)'});
      const release = () => { resultsFade = null; };
      resultsFade.finished.then(release, release);
    }
  }

  function loadSnapshot() {
    try {
      snap = ctx.api.storySnapshot ? ctx.api.storySnapshot() : { chatOpen: false, activated: false };
    } catch (error) {
      snap = { chatOpen: false, activated: false, error: error?.message || String(error) };
    }
    return snap;
  }

  function refresh() {
    loadSnapshot();
    if (memorySheet && (!memorySheet.dialog.live || memorySheet.chatToken !== snap.chatToken || !snap.activated)) {
      if (memorySheet.dialog.live) {
        memorySheet.dialog.close();
        ctx.notify('聊天已切换，已关闭原聊天的操作窗口。');
      }
      memorySheet = null;
    }
    if (activePeekSheet && (!activePeekSheet.dialog.live || activePeekSheet.chatToken !== snap.chatToken || !snap.activated)) {
      if (activePeekSheet.dialog.live) activePeekSheet.dialog.close();
      activePeekSheet = null;
    }
    if (personArchive && (personArchive.chatToken !== snap.chatToken || !snap.activated || snap.conflict || !snap.chatOpen)) {
      personArchive = null;
      lastPersonArchiveScopedHashes = [];
      personArchivePendingRestore = null;
    }
    if (entityArchive && (entityArchive.chatToken !== snap.chatToken || !snap.activated || snap.conflict || !snap.chatOpen)) {
      entityArchive = null;
      entityArchivePendingRestore = null;
    }
    if (personArchive?.editingField) {
      const stillLive = (snap?.facts?.cards || []).some(c => c.id === personArchive.cardId && c.kind === 'person');
      if (stillLive && view.root.querySelector('[data-v3-edit-input]')) {
        refreshWaiting = true;
        return;
      }
    }
    if (entityArchive?.editingField) {
      const stillLive = (snap?.facts?.cards || []).some(c => c.id === entityArchive.cardId && c.kind !== 'person');
      if (stillLive && view.root.querySelector('[data-ent-edit-input]')) {
        refreshWaiting = true;
        return;
      }
    }
    const focused = ctx.doc.activeElement;
    if (!personArchive && !entityArchive && view.root.contains(focused) && focused.matches(searchFields)) {
      refreshWaiting = true;
      if (!composing && snap.chatOpen && snap.activated && !snap.conflict) {
        if (tab === 'vector') patchVectorStatus(snap);
        else patchResults(tab);
      }
      return;
    }
    if (!personArchive && !entityArchive && tab === 'vector' && snap.chatOpen && snap.activated && !snap.conflict && snap.vector?.indexing && patchVectorStatus(snap)) {
      return;
    }
    render();
  }

  view.pagePath = () => personArchive ? ['person', personArchive.cardId] : (entityArchive ? ['entity', entityArchive.cardId] : []);
  view.back = () => {
    if (entityArchive) {
      if (entityArchive.editingField) {
        discardInlineEdit('ent', entityArchive.editingField);
        return true;
      }
      const current = entityArchive;
      const prevStack = Array.isArray(current.backStack) ? current.backStack : [];
      if (prevStack.length > 0) {
        entityArchive = null;
        entityArchivePendingRestore = null;
        render();
        popBackRecord(prevStack);
        return true;
      }
      const originId = current.cardId;
      entityArchive = null;
      entityArchivePendingRestore = null;
      render();
      nextFrame(() => {
        const el = view.root.querySelector(`[data-action="open-fact"][data-id="${cssEsc(originId)}"]`);
        if (el) el.focus({ preventScroll: true });
      });
      return true;
    }
    if (!personArchive) return false;
    if (personArchive.editingField) {
      discardInlineEdit('v3', personArchive.editingField);
      return true;
    }
    const current = personArchive;
    const prevStack = Array.isArray(current.backStack) ? current.backStack : [];
    if (prevStack.length > 0) {
      personArchive = null;
      lastPersonArchiveScopedHashes = [];
      render();
      popBackRecord(prevStack);
      return true;
    }
    const originId = current.cardId;
    const shouldReopenPeek = Boolean(current.openedFromPeek);
    personArchive = null;
    lastPersonArchiveScopedHashes = [];
    personArchivePendingRestore = null;
    render();
    if (shouldReopenPeek) {
      const card = (snap?.facts?.cards || []).find(c => c.id === originId && c.kind === 'person');
      if (card) {
        openPersonPeek(card, { originFocusCardId: originId });
        return true;
      }
    }
    nextFrame(() => {
      const el = view.root.querySelector(`[data-action="open-fact"][data-id="${cssEsc(originId)}"]`);
      if (el) el.focus({ preventScroll: true });
    });
    return true;
  };

  const unsubscribe = ctx.api.subscribe?.(event => {
    if (event?.type === 'story' || event?.type === 'space' || event?.type === 'settings') {
      if (!view.disposed) refresh();
    }
  });

  const origDispose = view.dispose;
  view.dispose = () => {
    try { unsubscribe?.(); } catch {}
    origDispose();
  };
  view.refresh = refresh;

  function primaryRecommendationAction(s) {
    const ov = s.overview || {};
    const total = Math.max(0, Number(ov.assistantFloors || 0));
    const covered = Math.max(0, Number(ov.coveredFloors || 0));
    const coverageNote = total > 0 ? `楼层摘要已覆盖 ${covered}/${total} 楼` : '当前聊天还没有助手正文';
    if (s.drafts?.length) {
      return {
        action: 'open-drafts',
        label: `去审核草稿（${s.drafts.length}）`,
        guide: `有 ${s.drafts.length} 条生成草稿等待确认，审核后才会写入正式记忆。`,
      };
    }
    if (s.facts?.conflicts?.length) {
      return {
        action: 'open-conflicts',
        label: `确认记录变化（${s.facts.conflicts.length}）`,
        guide: `有 ${s.facts.conflicts.length} 处剧情记录和之前不一样，点进去一键确认就行。`,
      };
    }
    if (ov.missingFloors > 0) {
      return {
        action: 'open-backfill',
        label: `补写缺失摘要（${ov.missingFloors} 楼）`,
        guide: `${coverageNote}，还有 ${ov.missingFloors} 楼正文缺少摘要；补齐后记忆更连贯。`,
      };
    }
    const interval = s.settings?.automation?.floorInterval || 10;
    if (ov.unsummarizedStoryCount >= interval) {
      return {
        action: 'gen-stage',
        label: `生成阶段总结（${ov.unsummarizedStoryCount} 条）`,
        guide: `${coverageNote}；已累计 ${ov.unsummarizedStoryCount} 条剧情摘要，达到阶段归档阈值，可合并成阶段总结以压缩上下文。`,
      };
    }
    if (s.facts?.enabled && s.facts.pendingCount > 0) {
      const stageBit = ov.unsummarizedStoryCount > 0 ? `（另累计 ${ov.unsummarizedStoryCount} 条摘要待汇总阶段）` : '';
      return {
        action: 'consolidate-facts',
        label: `整理档案（${s.facts.pendingCount} 条）`,
        guide: `${coverageNote}；有 ${s.facts.pendingCount} 条新摘要可按需提炼为人物与线索档案${stageBit}，不整理也能正常继续聊天。`,
      };
    }
    if (ov.unsummarizedStoryCount > 0) {
      return {
        action: 'gen-stage',
        label: `整理阶段总结（${ov.unsummarizedStoryCount} 条）`,
        guide: `${coverageNote}；当前累计 ${ov.unsummarizedStoryCount} 条未合并摘要，可按需提前整理为阶段总结，或继续聊天等待自动累计。`,
      };
    }
    if (!s.settings?.injection?.enabled) {
      return {
        action: 'scan',
        label: '扫描正文',
        guide: `${coverageNote}；当前已关闭记忆注入，已保存的摘要与档案仍保留在本地，不会发送给模型。`,
      };
    }
    return {
      action: 'scan',
      label: '立即扫描当前聊天',
      guide: total > 0 ? `${coverageNote}，阶段总结与档案均已同步，可继续正常对话。` : '发一条消息或点下方扫描即可开始建立剧情记录。',
    };
  }

  function renderHeader(s) {
    const infoText = '「剧情」是当前聊天的故事档案馆与记忆剪辑台：概览掌握故事近况，总结翻阅章节与时间线，档案记录人物经历、关系演变与物品流转，记忆透视 AI 记住了什么与本轮想起了什么。数据保存在酒馆聊天元数据中，老聊天自动无损接管，新聊天默认不启用、不增加任何提示词。';
    const actions = `${help(infoText)}${s?.activated ? `<button type="button" class="round-button" data-action="more" aria-label="更多操作">${icon('more')}</button>` : ''}`;
    return heading('剧情', actions, s?.chatName ? `Story · ${s.chatName}` : 'Story');
  }

  function renderConflict() {
    return `<div class="story-alert" role="alert">
      <div class="story-alert-head"><strong>${icon('alert')}<span>检测到独立版「剧情剪辑台」正在运行</span></strong><span class="story-pill">已自动退让</span></div>
      <p>为了避免同时注入两份重复记忆或互相覆盖存档，小手机内置的「剧情」已暂时切换为安全停用状态。</p>
      <p>请在酒馆「扩展管理」里关闭或卸载独立的 BakemonoMemory 插件，然后刷新页面，即可在这里无缝接管所有老聊天记录。</p>
    </div>`;
  }

  function formatCapsuleCounts(cap) {
    if (!cap) return '';
    const parts = [];
    if (cap.summaryCount > 0) parts.push(`${cap.summaryCount} 段总结`);
    if (cap.factCount > 0) parts.push(`${cap.factCount} 张事实卡`);
    if (cap.hasJournal) {
      const jTotal = Number(cap.journalItemCount || 0) + Number(cap.journalQuestCount || 0) + Number(cap.journalPlaceCount || 0);
      parts.push(jTotal > 0 ? `手账 ${jTotal} 项` : '含手账');
    }
    return parts.join(' · ') || '记忆快照';
  }

  function renderCarryCapsuleBanner(s, { onboarding = false } = {}) {
    const cap = s?.carryCapsule;
    if (!cap || cap.isSameChat) return '';
    if (!onboarding && cap.targetExisting?.hasMemory) return '';
    const tagText = cap.crossStage ? '跨阶段' : (cap.isSameCard ? '同卡换窗' : '跨卡');
    return `<section class="story-banner story-capsule-banner" aria-label="待承接前情记忆胶囊">
      <div class="story-banner-head">
        <strong>${icon('branch')}<span>有待承接的前情记忆</span></strong>
        <span class="story-pill accent">${esc(tagText)}</span>
      </div>
      <p>来自「<strong>${esc(cap.sourceCardName || '原角色卡')}</strong>」· ${esc(formatCapsuleCounts(cap))}。承接不会改动当前角色卡的开场白与正文。</p>
      <div class="story-banner-acts">
        ${btn('open-apply-capsule', onboarding ? '承接记忆并开启' : '承接前情记忆', 'primary', s.busy ? 'disabled' : '')}
        ${btn('clear-capsule', '清除胶囊', 'secondary', s.busy ? 'disabled' : '')}
      </div>
    </section>`;
  }

  function renderOnboarding(s) {
    const capsuleHtml = renderCarryCapsuleBanner(s, { onboarding: true });
    const resumeNote = s.hasExistingData
      ? '<p>检测到这个聊天保留着之前的剧情记忆数据，重新启用后会完整恢复。</p>'
      : `<p>当前聊天（${s.messageCount || 0} 条可见消息）尚未启用剧情记忆，零额外提示词。</p>`;
    const autoOpenPrefHtml = `<div class="group story-onboarding-pref">
      ${toggle('onboardingAutoOpen', '以后新开聊天也自动开启', !!s.autoActivateNewChats, '开启后，换新角色卡或新开存档会自动沿用这套配置；在单个聊天里手动停用不会再被自动打开。')}
    </div>`;
    const modeCardsHtml = `<div class="story-mode-list" role="radiogroup" aria-label="记忆运行模式">
      ${MODES.map(m => `<button type="button" class="story-mode-card" data-action="pick-mode" data-value="${m.id}" aria-pressed="${pickedMode === m.id}">
        <span class="story-mode-top"><strong>${esc(m.name)}</strong><span class="story-pill ${pickedMode === m.id ? 'solid' : 'accent'}">${esc(m.badge)}</span></span>
        <small>${esc(m.desc)}</small>
      </button>`).join('')}
    </div>
    <div class="story-hero-acts">
      ${btn('activate', `按「${MODE_LABELS[pickedMode] || '自带摘要块'}」启用`, s.hasGlobalConfig ? 'secondary' : 'primary')}
    </div>`;

    if (s.hasGlobalConfig) {
      const presetHint = s.presets?.activeName ? `将直接复用全局配置「${esc(s.presets.activeName)}」，无需重新设置。` : '将直接复用已保存的全局配置，无需重新设置。';
      return `<div class="story-stage">
        ${capsuleHtml}
        <div class="story-hero">
          <div class="story-hero-head"><strong>为当前聊天开启剧情记忆</strong><span class="story-pill" title="${esc(s.chatName || '当前聊天')}">${esc(s.chatName || '当前聊天')}</span></div>
          ${resumeNote}
          <p>${presetHint}</p>
          ${autoOpenPrefHtml}
          <div class="story-hero-acts">
            ${btn('activate-global', '按全局配置一键启用', 'primary')}
          </div>
          <details class="story-details" data-group="onboarding-modes">
            <summary>或单独选一套运行模式</summary>
            <div class="story-details-body">${modeCardsHtml}</div>
          </details>
        </div>
      </div>`;
    }

    return `<div class="story-stage">
      ${capsuleHtml}
      <div class="story-hero">
        <div class="story-hero-head"><strong>为当前聊天开启剧情记忆</strong><span class="story-pill" title="${esc(s.chatName || '当前聊天')}">${esc(s.chatName || '当前聊天')}</span></div>
        ${resumeNote}
        ${autoOpenPrefHtml}
        ${modeCardsHtml}
      </div>
    </div>`;
  }

  function renderTabs(s) {
    const draftsBadge = s.drafts?.length ? `<span class="story-tab-badge">${s.drafts.length}</span>` : '';
    const conflictBadge = s.facts?.conflicts?.length ? `<span class="story-tab-badge">${s.facts.conflicts.length}</span>` : '';
    const tabs = [
      ['overview', '概览', 'story', ''],
      ['summary', '总结', 'layers', draftsBadge],
      ['facts', '档案', 'book', conflictBadge],
      ['vector', '记忆', 'star', ''],
    ];
    return `<div class="segmented story-tabs story-console-tabs" role="tablist" aria-label="剧情工作区">
      ${tabs.map(([id, label, glyph, badge]) => `<button type="button" role="tab" data-action="tab" data-value="${id}" aria-pressed="${tab === id}" aria-selected="${tab === id}">${icon(glyph)}<span>${label}</span>${badge}</button>`).join('')}
    </div>`;
  }

  function renderStageAutomationCard(s) {
    const sa = s.overview?.stageAutomation;
    if (!sa || typeof sa !== 'object') return '';
    const isChars = sa.triggerType === 'chars';
    const unit = isChars ? '字' : '条';
    const current = Math.max(0, Number(sa.current || 0));
    const threshold = Math.max(1, Number(sa.threshold || (isChars ? 12000 : 10)));
    const pct = Math.min(100, Math.round((current / threshold) * 100));
    const modeMap = {
      remind: '仅提醒（不自动生成）',
      draft: '自动生成草稿',
      commit: '自动总结并保存',
      commit_hide: '自动保存并隐藏旧楼',
    };
    const modeText = sa.enabled ? (modeMap[sa.mode] || '自动生成草稿') : '已关闭';
    const badgeMap = {
      off: ['已关闭', ''],
      running: ['正在生成', 'accent'],
      draft: ['待保存草稿', 'warn'],
      failed: ['上次失败', 'warn'],
      paused: ['队列已暂停', 'warn'],
      queued: ['已排队', 'accent'],
      invalid: ['材料待检查', 'warn'],
      gap: ['等待补齐摘要', 'warn'],
      holding: ['等下轮回复', 'accent'],
      waiting: [sa.title || '累计中', ''],
      busy: ['等待中', 'accent'],
      remind: ['仅提醒模式', 'warn'],
      ready: ['已就绪', 'solid'],
    };
    const [badgeText, badgeTone] = badgeMap[sa.code] || [sa.title || '状态正常', ''];

    let countValHtml;
    if (sa.thresholdMet) {
      countValHtml = `<span class="story-auto-val is-ok">${icon('check')}<span>已满足</span></span>`;
    } else if (sa.holdingByOpenFloor && sa.openFloor != null) {
      countValHtml = `<span class="story-auto-val is-note">${icon('clock')}<span>第 ${sa.openFloor} 楼待稳定</span></span>`;
    } else {
      const remain = Math.max(1, threshold - current).toLocaleString();
      countValHtml = `<span class="story-auto-val">${icon('clock')}<span>还差 ${remain} ${unit}</span></span>`;
    }

    const batchGaps = Array.isArray(sa.batchGaps) ? sa.batchGaps : [];
    const allMissing = Array.isArray(sa.allMissingFloors) ? sa.allMissingFloors : [];
    let continuityHtml;
    if (batchGaps.length) {
      const gapList = batchGaps.slice(0, 3).map(f => `第${f}楼`).join('、') + (batchGaps.length > 3 ? `等${batchGaps.length}楼` : '');
      continuityHtml = `<span class="story-auto-val is-danger">${icon('alert')}<span>${esc(gapList)}缺失</span></span>`;
    } else if (sa.invalidCount > 0) {
      continuityHtml = `<span class="story-auto-val is-danger">${icon('alert')}<span>${sa.invalidCount} 条异常摘要</span></span>`;
    } else if (allMissing.length) {
      const missList = allMissing.slice(0, 3).map(f => `第${f}楼`).join('、') + (allMissing.length > 3 ? `等${allMissing.length}楼` : '');
      continuityHtml = `<span class="story-auto-val is-note">${icon('clock')}<span>本批连续（${esc(missList)}待补）</span></span>`;
    } else {
      continuityHtml = `<span class="story-auto-val is-ok">${icon('check')}<span>连续完整</span></span>`;
    }

    let actsHtml = '';
    if (sa.code === 'remind') {
      actsHtml = `<div class="story-auto-acts">
        ${btn('gen-stage', '立即生成阶段总结', 'secondary', s.busy ? 'disabled' : '')}
        ${btn('enable-auto-stage-draft', '改为自动生成草稿', 'secondary', s.busy ? 'disabled' : '')}
      </div>`;
    } else if (sa.code === 'gap') {
      actsHtml = `<div class="story-auto-acts">${btn('open-backfill', '补写缺失摘要', 'secondary', s.busy ? 'disabled' : '')}</div>`;
    } else if (sa.code === 'off') {
      actsHtml = `<div class="story-auto-acts">${btn('open-settings', '去设置开启', 'secondary', s.busy ? 'disabled' : '')}</div>`;
    } else if (['draft', 'failed', 'paused', 'queued'].includes(sa.code)) {
      actsHtml = `<div class="story-auto-acts">${btn('open-drafts', sa.code === 'draft' ? '查看草稿' : '查看任务队列', 'secondary')}</div>`;
    } else if (sa.code === 'invalid') {
      actsHtml = `<div class="story-auto-acts"><button type="button" class="secondary" data-action="tab" data-value="summary">去总结页检查</button></div>`;
    }

    const needsAttention = ['running', 'draft', 'failed', 'paused', 'queued', 'invalid', 'gap', 'remind'].includes(sa.code);

    return `<details class="story-auto-card story-auto-fold" data-auto-code="${esc(sa.code)}" aria-label="自动阶段总结状态"${needsAttention ? ' open' : ''}>
      <summary class="story-auto-summary">
        <span class="story-auto-head">
          <strong>${icon('layers')}<span>自动归档进度 · ${current.toLocaleString()}/${threshold.toLocaleString()} ${unit}</span></strong>
          <span class="story-pill ${badgeTone}">${esc(badgeText)}</span>
        </span>
      </summary>
      <div class="story-auto-body">
        <div class="story-auto-meter">
          <div class="story-auto-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
        </div>
        <div class="story-auto-rows">
          <div class="story-auto-row"><span>数量条件</span>${countValHtml}</div>
          <div class="story-auto-row"><span>触发方式</span><span class="story-auto-val ${sa.code === 'remind' ? 'is-note' : ''}">${esc(modeText)}</span></div>
          <div class="story-auto-row"><span>摘要连续性</span>${continuityHtml}</div>
        </div>
        ${sa.hint ? `<p class="story-auto-hint">${esc(sa.hint)}</p>` : ''}
        ${actsHtml}
      </div>
    </details>`;
  }

  function renderOverviewTab(s) {
    const ov = s.overview || {};
    const total = Math.max(0, Number(ov.assistantFloors || 0));
    const covered = Math.max(0, Number(ov.coveredFloors || 0));
    const pct = total > 0 ? Math.min(100, Math.round((covered / total) * 100)) : 0;
    const primary = primaryRecommendationAction(s);
    const activeSections = (ov.sections || []).filter(sec => sec.chars > 0);
    const totalSecTokens = Math.max(1, activeSections.reduce((sum, sec) => sum + (Number(sec.tokens) || 0), 0));
    const modeLabel = MODE_LABELS[s.mode] || '自定义模式';
    const latestStage = [...(s.summaries?.stage || []), ...(s.summaries?.epic || [])]
      .filter(r => r && r.valid !== false)
      .sort((a, b) => Number(b.sourceEnd ?? 0) - Number(a.sourceEnd ?? 0))[0] || null;
    const latestStory = (s.summaries?.story || [])
      .filter(r => r && r.valid !== false)
      .sort((a, b) => Number(b.sourceEnd ?? 0) - Number(a.sourceEnd ?? 0))[0] || null;
    const latestTime = latestStory ? parseSummaryReadableMeta(latestStory).time : '';
    const sceneNowHtml = renderSceneSlateHTML(s.facts || {}, {
      volumeTitle: latestStage ? parseSummaryReadableMeta(latestStage).cleanTitle : '',
      volumeHash: latestStage?.hash || '',
      storyTime: latestTime,
    });

    return `<div class="story-stage">
      ${renderCarryCapsuleBanner(s, { onboarding: false })}
      <div class="story-hero story-slate">
        <div class="story-slate-bar" aria-hidden="true">
          <span class="story-slate-tag"><i class="story-rec-dot"></i>剧情总览</span>
          <span class="story-slate-take">${s.syncing ? '同步中' : `覆盖率 ${pct}%`}</span>
        </div>
        <div class="story-hero-head">
          <strong>${esc(s.syncing ? '正在同步当前存档状态…' : (ov.health?.title || '剧情记忆运行中'))}</strong>
          <button type="button" class="story-pill accent story-pill-btn" data-action="open-settings" title="切换模式或调整设置" ${s.syncing ? 'disabled' : ''}>${esc(modeLabel)}</button>
        </div>
        <div class="story-metrics">
          <div class="story-metric"><span class="story-metric-ico">${icon('layers')}</span><b>${covered}/${total}</b><small>已覆盖楼层</small></div>
          <div class="story-metric"><span class="story-metric-ico">${icon('wave')}</span><b>${(ov.totalTokens || 0).toLocaleString()}</b><small>预计字数/预算</small></div>
          <div class="story-metric"><span class="story-metric-ico">${icon('book')}</span><b>${(s.facts?.cards || []).filter(c => c.status === 'active').length}</b><small>活跃档案</small></div>
        </div>
        <div class="story-film-wrap">
          <div class="story-progress story-film-track" aria-label="楼层摘要覆盖率"><i style="width:${pct}%"></i></div>
        </div>
        <div class="story-hero-acts">
          ${btn(primary.action, esc(primary.label), 'primary', s.busy ? 'disabled' : '')}
          ${primary.action !== 'scan' ? btn('scan', '扫描正文', 'secondary', s.busy ? 'disabled' : '') : ''}
        </div>
      </div>

      ${sceneNowHtml}
      ${renderStageAutomationCard(s)}

      ${(() => {
        const mb = ov.memoryBudget;
        const budgetPill = mb?.exceeded
          ? `<span class="story-pill warn" title="核心记忆与模板超出总预算 ${Number(mb.limit || 0).toLocaleString()} 字">超出预算</span>`
          : mb?.trimmed
            ? `<span class="story-pill" title="已按总预算 ${Number(mb.limit || 0).toLocaleString()} 字省略更早记忆">已按预算精简</span>`
            : '';
        return groupTitle('预计下轮注入内容', `<span class="story-group-pills">
          ${budgetPill}
          <button type="button" class="story-pill story-pill-btn ${s.archive?.sendTrimSkipCovered ? 'accent' : ''}" data-action="open-archive" title="管理发送精简与楼层收纳">${s.archive?.sendTrimSkipCovered ? '精简已开' : '精简未开'}${s.archive?.hiddenCount ? ` · 藏${s.archive.hiddenCount}楼` : ''}</button>
          <span class="story-pill ${s.settings?.injection?.enabled ? 'accent' : ''}">${s.settings?.injection?.enabled ? '注入已开' : '注入已关'}</span>
        </span>`);
      })()}
      <div class="group story-track-rack">
        ${ov.memoryBudget?.exceeded ? `<div class="setting-row"><span class="switch-label">当前核心记忆与模板共 ${Number(ov.memoryBudget.renderedChars || 0).toLocaleString()} 字，已超过总预算上限 ${Number(ov.memoryBudget.limit || 0).toLocaleString()} 字（事实卡与时间层优先保留未强裁）。</span></div>` : ''}
        ${activeSections.length ? activeSections.map((sec, idx) => {
          const share = Math.max(8, Math.min(100, Math.round(((Number(sec.tokens) || 0) / totalSecTokens) * 100)));
          return `<button type="button" class="story-section-row" data-action="preview-section" data-key="${esc(sec.key)}" data-track-idx="${idx % 4}">
            <span class="story-section-head">
              <strong>${esc(sec.label)}</strong>
              <span class="story-section-right"><span class="story-section-val">≈ ${sec.tokens.toLocaleString()} tok</span>${icon('next')}</span>
            </span>
            <span class="story-track-bar" aria-hidden="true"><i style="width:${share}%"></i></span>
            <p class="story-section-preview">${esc(sec.preview || sec.text.slice(0, 96).replace(/\s+/g, ' '))}</p>
          </button>`;
        }).join('') : '<div class="setting-row"><span class="switch-label">当前还没有可注入的记忆内容</span></div>'}
        <div class="story-overview-links">
          <button type="button" class="text-button" data-action="tab" data-value="vector">去「记忆」页查看回忆 ›</button>
          <button type="button" class="text-button" data-action="open-inspector">提示词检查器 ›</button>
          ${typeof ctx.api.storyEconomyInspector === 'function' ? (() => {
            let ecoPending = 0;
            let hasLedgerData = false;
            try {
              const eco = ctx.api.storyEconomyInspector();
              ecoPending = (eco?.pending || []).length;
              hasLedgerData = Boolean(
                ecoPending > 0
                || (eco?.wallets || []).length
                || (eco?.items || []).length
                || (eco?.quests || []).length
                || (eco?.actors || []).length
                || (eco?.clocks || []).length
                || (eco?.templates || []).length
                || (eco?.customEntities || []).length
                || (eco?.locks || []).length
                || (eco?.recentChanges || []).length
                || (eco?.unsettled || []).length
                || Object.keys(eco?.bindings || {}).length
              );
            } catch {}
            return hasLedgerData
              ? `<button type="button" class="text-button" data-action="open-economy-ledger">RPG 状态账本${ecoPending ? `（${ecoPending} 待核实）` : ''} ›</button>`
              : '';
          })() : ''}
        </div>
      </div>
    </div>`;
  }

  /** The summaries shown: the level filter, what is typed, and the order chosen. */
  function summaryRows(s) {
    const allRows = [
      ...(s.summaries?.epic || []),
      ...(s.summaries?.stage || []),
      ...(s.summaries?.story || []),
    ];
    const counts = {
      all: allRows.length,
      story: (s.summaries?.story || []).length,
      stage: (s.summaries?.stage || []).length,
      epic: (s.summaries?.epic || []).length,
    };
    const needle = summaryQuery.trim().toLowerCase();
    const matchLevel = row => {
      if (summaryFilter === 'all') return true;
      if (summaryFilter.startsWith('L')) return Number(row.level ?? 0) === Number(summaryFilter.slice(1));
      return row.kind === summaryFilter;
    };
    const filtered = allRows.filter(row => {
      if (!matchLevel(row)) return false;
      if (!needle) return true;
      const meta = parseSummaryReadableMeta(row);
      const peopleText = meta.participants.map(p => p.name).join(' ');
      return `${meta.cleanTitle} ${meta.cleanBody} ${meta.time} ${meta.location} ${peopleText} ${row.title} ${row.plain} ${row.range} ${row.kindLabel} L${row.level ?? 0}`.toLowerCase().includes(needle);
    });
    const orderSign = summaryOrder === 'asc' ? 1 : -1;
    const sorted = [...filtered].sort((a, b) => {
      const endDiff = Number(a.sourceEnd ?? a.sourceStart ?? 0) - Number(b.sourceEnd ?? b.sourceStart ?? 0);
      if (endDiff !== 0) return endDiff * orderSign;
      const startDiff = Number(a.sourceStart ?? 0) - Number(b.sourceStart ?? 0);
      if (startDiff !== 0) return startDiff * orderSign;
      return String(a.updatedAt || a.createdAt || '').localeCompare(String(b.updatedAt || b.createdAt || '')) * orderSign;
    });
    return { allRows, counts, sorted };
  }

  /** The list of summaries (or what to do when none match): the only part of the page a search redraws. */
  function summaryListHTML(s) {
    const { sorted } = summaryRows(s);
    if (summaryFilter === 'all') {
      return renderSummaryTreePure(s.summaries || {}, sorted, {
        order: summaryOrder,
        query: summaryQuery,
        batchMode: summaryBatchMode,
        selectedHashes: summarySelected,
        formatTime,
      });
    }
    return renderSummaryTimelinePure(sorted, {
      query: summaryQuery,
      batchMode: summaryBatchMode,
      selectedHashes: summarySelected,
    });
  }

  function renderSummaryTab(s) {
    const drafts = s.drafts || [];
    const queue = s.queue || {};
    const banner = (drafts.length || queue.activeCount || queue.failedCount) ? `<div class="story-banner">
      <div class="story-banner-head">
        <strong>${icon('edit')}<span>${drafts.length ? `有 ${drafts.length} 条待确认草稿` : queue.activeCount ? `队列处理中（${queue.activeCount} 项）` : `有 ${queue.failedCount} 项失败任务`}</span></strong>
        ${queue.paused ? '<span class="story-pill">已暂停</span>' : queue.running ? '<span class="story-pill solid">运行中</span>' : ''}
      </div>
      <p>${drafts.length ? '审核后才会写入正式记忆，可逐条编辑、重生成或一键全部应用。' : '可在队列窗口查看进度、重试或清空已完成项。'}</p>
      <div class="story-banner-acts">
        ${btn('open-drafts', drafts.length ? `审核草稿（${drafts.length}）` : '查看队列', 'primary')}
        ${drafts.length ? btn('apply-all-drafts', '全部应用', 'secondary', s.busy ? 'disabled' : '') : ''}
        ${queue.running ? btn('queue-pause', '暂停', 'secondary') : queue.paused ? btn('queue-resume', '继续', 'secondary') : ''}
      </div>
    </div>` : '';

    const curChatKey = String(s.chatToken || s.chatName || '');
    if (curChatKey !== lastSummaryChatKey) {
      lastSummaryChatKey = curChatKey;
      summaryBatchMode = false;
      summarySelected = new Set();
    }
    const { counts, sorted } = summaryRows(s);
    const allSavedHashes = [...new Set([
      ...(s.summaries?.epic || []),
      ...(s.summaries?.stage || []),
      ...(s.summaries?.story || []),
    ].filter(r => !r.fromFloor && r.hash).map(r => r.hash))];
    const allSavedSet = new Set(allSavedHashes);
    summarySelected = new Set([...summarySelected].filter(h => allSavedSet.has(h)));
    const visibleSelectableCount = sorted.filter(r => !r.fromFloor && r.hash).length;
    const list = summaryListHTML(s);
    lastResults.summary = list;

    const toolNoticeCount = drafts.length + (queue.failedCount || 0) + (s.overview?.missingFloors > 0 ? 1 : 0);
    const levelFilterHtml = `<div class="story-filters" role="group" aria-label="摘要层级筛选">
      ${SUMMARY_LEVELS.map(([id, label]) => `<button type="button" class="story-filter" data-action="summary-filter" data-value="${id}" aria-pressed="${summaryFilter === id}">${esc(label)} ${counts[id] || 0}</button>`).join('')}
    </div>`;
    const batchBarHtml = summaryBatchMode ? `<div class="story-batch-bar" role="toolbar" aria-label="批量删除摘要">
      <div class="story-batch-meta"><strong>已选 ${summarySelected.size} / ${visibleSelectableCount || allSavedHashes.length} 条</strong><span>点条目勾选；正文内嵌标签需在原楼层清理</span></div>
      <div class="story-batch-acts">
        <button type="button" class="secondary story-batch-btn" data-action="summary-batch-all">全选</button>
        <button type="button" class="secondary story-batch-btn" data-action="summary-batch-invert">反选</button>
        <button type="button" class="secondary story-batch-btn" data-action="summary-batch-after">选某楼之后</button>
        <button type="button" class="secondary story-batch-btn" data-action="summary-batch-done">完成</button>
        <button type="button" class="primary story-batch-btn is-danger" data-action="summary-batch-delete"${summarySelected.size ? '' : ' disabled'}>删除所选（${summarySelected.size}）</button>
      </div>
    </div>` : '';

    return `<div class="story-stage">
      ${banner}

      <div class="story-search-row">
        <input type="search" class="search" data-field="summary-search" aria-label="搜索剧情总结：支持章节标题、人物、地点、正文与楼层" placeholder="搜章节、人物或地点" value="${esc(summaryQuery)}">
        <button type="button" class="secondary story-tool-btn" data-action="summary-tools" ${s.busy ? 'disabled' : ''}>${icon('wand')}<span>整理</span>${toolNoticeCount > 0 ? `<span class="story-tab-badge">${toolNoticeCount}</span>` : ''}</button>
      </div>

      ${levelFilterHtml}
      ${batchBarHtml}

      <div class="story-results" data-story-results="summary">${list}</div>
    </div>`;
  }
  /** Renders arbitrary-depth recursive Place Atlas Tree (大地点 → 中地点 → 小地点 → …). */
  function renderPlaceTreeHTML(allPlaceCards, filteredPlaceCards) {
    const keepIds = new Set(filteredPlaceCards.map(c => c.id));
    const tree = buildPlaceTree(allPlaceCards);
    const prune = nodes => nodes.map(node => {
      const children = prune(node.children || []);
      const selfKeep = node.card && keepIds.has(node.card.id);
      if (!selfKeep && !children.length) return null;
      return { ...node, children };
    }).filter(Boolean);
    const visibleRoots = prune(tree);
    if (!visibleRoots.length) return empty('还没有匹配的地点卡片', '点「新建卡片」创建大地点，或在任意地点上点「＋」逐层挂载子地点。', 'pin');

    const renderNode = node => {
      const depthTier = Math.min(4, node.depth);
      const card = node.card;
      const desc = card ? String(card.fields?.描述 || card.fields?.常在此处 || '').trim() : '';
      const childCount = node.children.length;
      const rowMain = card
        ? `<button type="button" class="story-place-btn" data-action="open-fact" data-id="${esc(card.id)}">
            <span class="story-place-pin" data-depth="${depthTier}">${icon('pin')}</span>
            <span class="story-place-info">
              <span class="story-place-title-row">
                <strong>${esc(card.name)}</strong>
                ${childCount ? `<span class="story-pill">${childCount} 处下级</span>` : ''}
                ${card.pinned ? '<span class="story-pill solid">置顶</span>' : (snap?.settings?.injection?.enabled ? (card.sentInjected ? '<span class="story-pill accent">上轮已发</span>' : (card.plannedInjected ? '<span class="story-pill accent">预计带入</span>' : '')) : '')}
                ${card.status === 'retired' ? '<span class="story-pill">已结束</span>' : ''}
              </span>
              ${desc ? `<small>${esc(desc)}</small>` : ''}
            </span>
          </button>`
        : `<button type="button" class="story-place-btn is-virtual" data-action="create-virtual-place" data-place-name="${esc(node.name)}" data-parent-path="${esc(node.path.slice(0, -1).join(' → '))}">
            <span class="story-place-pin is-virtual" data-depth="${depthTier}">${icon('pin')}</span>
            <span class="story-place-info">
              <span class="story-place-title-row">
                <strong>${esc(node.name)}</strong>
                <span class="story-pill">层级分组 · ${childCount} 处</span>
              </span>
              <small>点击为「${esc(node.name)}」补充地点说明卡</small>
            </span>
          </button>`;
      const addChildBtn = `<button type="button" class="story-place-add" data-action="new-child-place" data-parent-path="${esc(node.path.join(' → '))}" aria-label="在${esc(node.name)}下新建子地点" title="在「${esc(node.name)}」下新建子地点">${icon('plus')}</button>`;

      if (childCount > 0) {
        return `<details class="story-place-branch" data-depth="${depthTier}" open>
          <summary class="story-place-head">
            <span class="story-place-caret" aria-hidden="true">${icon('chevron')}</span>
            ${rowMain}
            ${addChildBtn}
          </summary>
          <div class="story-place-children">${node.children.map(renderNode).join('')}</div>
        </details>`;
      }
      return `<div class="story-place-leaf" data-depth="${depthTier}">
        <span class="story-place-dot" aria-hidden="true"></span>
        ${rowMain}
        ${addChildBtn}
      </div>`;
    };

    return `<div class="story-list story-place-tree" data-story-place-tree>${visibleRoots.map(renderNode).join('')}</div>`;
  }

  const CONF_LABEL = { fact: '实锤', claim: '自述', guess: '推测' };
  const confPillHTML = (level, { showFact = false } = {}) => {
    if (!level || (!showFact && level === 'fact')) return '';
    const label = CONF_LABEL[level];
    if (!label) return '';
    return `<span class="story-conf-badge is-${esc(level)}">${esc(label)}</span>`;
  };

  /** Renders a fact card using the unified tactile archival stationery archetypes. */
  function renderFactCardHTML(card, placeCards, snapCtx = null, { orderNum = 1, usedMotifIds = [] } = {}) {
    const confPill = confPillHTML(card.confidence, { showFact: false });
    const injOn = (snapCtx || snap)?.settings?.injection?.enabled !== false;
    const injBadge = !injOn
      ? ''
      : (card.sentInjected
        ? '<span class="story-pill accent">上轮已发</span>'
        : (card.plannedInjected ? '<span class="story-pill accent">预计带入</span>' : ''));
    const statusPills = `${card.pinned ? '<span class="story-pill solid">置顶</span>' : injBadge}${confPill}${card.status === 'retired' ? '<span class="story-pill">已结束</span>' : ''}`;
    const allCards = snapCtx?.facts?.cards || placeCards || [];
    const teaser = buildCardStoryTeaser(card, {
      allCards,
      summaries: snapCtx?.summaries || {},
      epistemicByPerson: snapCtx?.facts?.epistemicByPerson || null,
    });
    return renderArchiveListCardHTML(card, {
      allCards,
      placeCards,
      snap: snapCtx || snap,
      api: ctx.api,
      orderNum,
      statusPills,
      teaser,
      usedMotifIds,
    });
  }

  /** Computes 1-based display order per card kind across the full archive. */
  function cardKindOrderMap(cards = []) {
    const counts = new Map();
    const map = new Map();
    for (const c of cards || []) {
      if (!c?.id) continue;
      const k = c.kind || 'note';
      const next = (counts.get(k) || 0) + 1;
      counts.set(k, next);
      map.set(c.id, next);
    }
    return map;
  }

  /** The fact cards the kind filter and what is typed leave: the list itself, as the page draws it. */
  function factsListHTML(s) {
    const cards = s.facts?.cards || [];
    const placeCards = cards.filter(c => c.kind === 'place');
    const orderMap = cardKindOrderMap(cards);
    const needle = factQuery.trim().toLowerCase();
    const filtered = cards.filter(card => {
      if (factKind !== 'all' && card.kind !== factKind) return false;
      if (!needle) return true;
      const fieldsText = Object.values(card.fields || {}).join(' ');
      const placePath = card.kind === 'place' ? resolvePlaceHierarchy(card, placeCards).pathText : '';
      return `${card.name} ${(card.aliases || []).join(' ')} ${fieldsText} ${placePath}`.toLowerCase().includes(needle);
    });
    if (factKind === 'place' && placeViewMode === 'tree') {
      return renderPlaceTreeHTML(placeCards, filtered);
    }
    const usedMotifIds = [];
    const html = filtered.length ? `<div class="story-list story-ent-list">
        ${filtered.map(card => renderFactCardHTML(card, placeCards, s, { orderNum: orderMap.get(card.id) || 1, usedMotifIds })).join('')}
      </div>` : empty('还没有档案卡片', '点右上「维护 → 整理剧情档案」从已有摘要里自动提炼，或点「手动新建档案卡」补充人物、地点、物品与线索。', 'person');
    if (ctx.doc && usedMotifIds.length) ensureSouvenirSymbols(ctx.doc, usedMotifIds);
    return html;
  }

  /** Renders the upgraded Live Scene / Story-Now Monitor Slate (shown on Overview). */
  function renderSceneSlateHTML(f, { volumeTitle = '', volumeHash = '', storyTime = '' } = {}) {
    const cards = f.cards || [];
    const sceneLoc = f.sceneFrame?.locationPath || f.sceneFrame?.location || '';
    const presentNames = Array.isArray(f.sceneFrame?.presentNames) ? f.sceneFrame.presentNames.filter(Boolean) : [];
    const mainline = String(f.reflection?.mainline || '').trim();
    if (!sceneLoc && !presentNames.length && !mainline && !volumeTitle) return '';

    const findCardByName = (kind, rawName) => {
      const target = String(rawName || '').trim().toLowerCase();
      if (!target) return null;
      return cards.find(c => c.kind === kind && (
        String(c.name || '').trim().toLowerCase() === target
        || (c.aliases || []).some(a => String(a || '').trim().toLowerCase() === target)
      )) || null;
    };

    const locSegments = sceneLoc ? sceneLoc.split(/\s*[›→>\/]\s*/).map(s => s.trim()).filter(Boolean) : [];
    const matchedPlace = locSegments.length ? findCardByName('place', locSegments.at(-1)) : null;

    const volumeRow = (volumeTitle || storyTime) ? `<div class="story-scene-vol">
      ${volumeTitle ? (volumeHash
        ? `<button type="button" class="story-scene-vol-btn" data-action="open-summary" data-hash="${esc(volumeHash)}">${icon('layers')}<span>${esc(volumeTitle)}</span></button>`
        : `<span class="story-scene-vol-text">${icon('layers')}<span>${esc(volumeTitle)}</span></span>`) : '<span></span>'}
      ${storyTime ? `<span class="story-pill">${esc(storyTime)}</span>` : ''}
    </div>` : '';

    const locRow = locSegments.length ? `<div class="story-scene-row">
      <span class="story-scene-ico is-place" aria-hidden="true">${icon('pin')}</span>
      <div class="story-scene-val">
        <span class="story-scene-label">当前地点</span>
        ${matchedPlace
          ? `<button type="button" class="story-scene-loc-btn" data-action="open-fact" data-id="${esc(matchedPlace.id)}">${locSegments.map((seg, idx) => `${idx > 0 ? '<i class="story-scene-sep" aria-hidden="true">›</i>' : ''}<span>${esc(seg)}</span>`).join('')}</button>`
          : `<span class="story-scene-loc-text">${locSegments.map((seg, idx) => `${idx > 0 ? '<i class="story-scene-sep" aria-hidden="true">›</i>' : ''}<span>${esc(seg)}</span>`).join('')}</span>`}
      </div>
    </div>` : '';

    const castRow = presentNames.length ? `<div class="story-scene-row">
      <span class="story-scene-ico is-person" aria-hidden="true">${icon('person')}</span>
      <div class="story-scene-val">
        <span class="story-scene-label">在场人物</span>
        <div class="story-scene-cast">${presentNames.map(name => {
          const hit = findCardByName('person', name);
          const initial = Array.from(String(name))[0] || '?';
          return hit
            ? `<button type="button" class="story-scene-chip is-link" data-action="open-fact" data-id="${esc(hit.id)}"><i aria-hidden="true">${esc(initial)}</i><span>${esc(name)}</span></button>`
            : `<span class="story-scene-chip"><i aria-hidden="true">${esc(initial)}</i><span>${esc(name)}</span></span>`;
        }).join('')}</div>
      </div>
    </div>` : '';

    const plotRow = mainline ? `<div class="story-scene-plot">
      <span class="story-scene-label">${icon('story')}<span>主线脉络</span></span>
      <p>${esc(mainline)}</p>
    </div>` : '';

    return `<section class="story-scene-slate" aria-label="故事近况">
      <div class="story-scene-slate-head">
        <span class="story-scene-kicker"><i class="story-rec-dot" aria-hidden="true"></i>当前现场 · 故事近况</span>
        ${presentNames.length ? `<span class="story-pill accent">${presentNames.length} 人在场</span>` : ''}
      </div>
      ${volumeRow}
      ${locRow}
      ${castRow}
      ${plotRow}
    </section>`;
  }

  function renderFactsTab(s) {
    const f = s.facts || {};
    const conflicts = f.conflicts || [];
    const banner = conflicts.length ? `<div class="story-banner">
      <div class="story-banner-head"><strong>${icon('alert')}<span>有 ${conflicts.length} 处剧情记录有变化，待你确认</span></strong></div>
      <p>新剧情和以前记的不太一致，插件没有擅自改掉。点进去可以逐条选，也能一键全部按新剧情更新。</p>
      <div class="story-banner-acts">${btn('open-conflicts', `去确认（${conflicts.length}）`, 'primary')}</div>
    </div>` : '';

    const cards = f.cards || [];
    const kinds = [{ id: 'all', label: '全部' }, ...(f.kinds || [])];
    const list = factsListHTML(s);
    lastResults.facts = list;
    const maintBadgeCount = Number(f.pendingCount || 0) + conflicts.length;

    return `<div class="story-stage">
      ${banner}

      <div class="story-search-row">
        <input type="search" class="search" data-field="fact-search" aria-label="搜索故事档案：支持人物、关系、物品、地点、线索、别名与备注" placeholder="${factKind === 'place' ? '搜地点或层级路径' : '搜人物、地点或物品'}" value="${esc(factQuery)}">
        ${factKind === 'place' ? `<button type="button" class="secondary story-sort-btn" data-action="place-view-toggle" aria-pressed="${placeViewMode === 'tree'}" title="切换层级树与平铺视图">${icon(placeViewMode === 'tree' ? 'branch' : 'grid')}<span>${placeViewMode === 'tree' ? '树状' : '平铺'}</span></button>` : ''}
        <button type="button" class="secondary story-tool-btn" data-action="archive-tools" ${s.busy ? 'disabled' : ''}>${icon('sliders')}<span>维护</span>${maintBadgeCount > 0 ? `<span class="story-tab-badge">${maintBadgeCount}</span>` : ''}</button>
      </div>

      <div class="story-filters" role="group" aria-label="档案分类筛选">
        ${kinds.map(k => {
          const count = k.id === 'all' ? cards.length : cards.filter(c => c.kind === k.id).length;
          return `<button type="button" class="story-filter" data-kind="${esc(k.id)}" data-action="fact-kind" data-value="${esc(k.id)}" aria-pressed="${factKind === k.id}">${k.id !== 'all' ? icon(KIND_ICON[k.id] || 'book') : ''}<span>${esc(k.label)} ${count}</span></button>`;
        }).join('')}
      </div>

      <div class="story-results story-v3-scope" data-story-results="facts">${list}</div>
    </div>`;
  }

  function renderVectorTab(s) {
    const v = s.vector || {};
    const providerTag = v.effectiveProvider === 'phone'
      ? '小手机向量模型'
      : v.effectiveProvider === 'custom-openai'
        ? '自定义嵌入接口'
        : '本地轻量检索';

    const hits = vectorSearchHits !== null ? vectorSearchHits : (v.lastRecallHits || []);
    const showingSearch = vectorSearchHits !== null;
    const report = showingSearch ? vectorSearchReport || {} : v;
    const statusSub = formatVectorIndexStatus(s);

    const hasDiagTelemetry = Boolean(
      report.recallDiagnostics || report.lastRecallSkippedReason || (!showingSearch && v.lastRecallReused)
      || report.lastRewriteIntent || (!showingSearch && v.graphFunnel?.graphHitCount > 0)
      || report.hierarchyDiagnostics?.enabled || report.temporalDiagnostics?.enabled
      || report.adaptiveDiagnostics?.enabled || report.recallTimings
      || (!showingSearch && v.lastInjectedMemoryText)
    );

    const showRecallSection = showingSearch || v.enabled;
    const hitsSectionHtml = showRecallSection ? `${groupTitle(
        showingSearch
          ? (report.localDirectSearch ? `本地直搜结果（${hits.length}）` : `搜索结果（${hits.length}）`)
          : `本轮相关前情（${hits.length}）`,
        showingSearch
          ? `<button type="button" class="text-button" data-action="vector-clear-search">回到本轮回忆</button>`
          : (v.enabled && !v.lastRecallSkippedReason && hits.length ? `<span class="story-pill accent">正在影响正文</span>` : '')
      )}

      ${hits.length ? `<div class="story-list">
        ${hits.map((hit, idx) => {
          const cleanTitle = formatSearchHitReadableText(hit.title || `楼层 #${hit.messageId}`, { singleLine: true }) || `楼层 #${hit.messageId}`;
          const cleanPreview = formatSearchHitReadableText(hit.preview || hit.text || '');
          const reasonText = buildHumanHitReason(hit);
          return `<button type="button" class="story-card story-mem-hit-card" data-action="open-hit" data-index="${idx}">
            <span class="story-card-head">
              <span class="story-pill accent">${esc(recallLabel(hit))}</span>
              ${hit.temporalTag && !hit.isDerivedStateChain ? `<span class="story-pill">${esc(hit.temporalTag)}</span>` : ''}
              ${Number.isInteger(Number(hit.messageId)) && Number(hit.messageId) >= 0 ? `<span class="story-frame-code">#${hit.messageId}</span>` : ''}
              <span class="story-card-title story-hit-title">${esc(cleanTitle)}</span>
            </span>
            ${reasonText ? `<span class="story-hit-reason">${icon('star')}<span>${esc(reasonText)}</span></span>` : ''}
            <p class="story-card-body">${esc(cleanPreview)}</p>
            ${renderGraphPath(hit)}
          </button>`;
        }).join('')}
      </div>` : empty(
        showingSearch ? '没有找到匹配的旧剧情' : (report.lastRecallSkippedReason ? '本轮没有额外带入旧剧情' : '还没有本轮回忆记录'),
        showingSearch ? '换个人名、地点、物品或楼层号（如 #12）试试。' : (report.lastRecallSkippedReason || '下次在酒馆发消息时会自动按当下话题翻找相关前情，也可以直接用上方搜索框核对。'),
        'search'
      )}` : '';

    return `<div class="story-stage">
      <div class="story-search-row">
        <input type="search" class="search" data-field="vector-query" aria-label="搜索旧剧情：本地免费搜已保存摘要、档案、历程与正文楼层" placeholder="搜人物、物品或 #楼层" value="${esc(vectorQuery)}">
        ${btn('vector-search', '搜索', 'primary', s.busy ? 'disabled' : '')}
      </div>

      ${hitsSectionHtml}

      <details class="story-details story-pro-diag" data-pro-diag${proDiagOpen ? ' open' : ''}>
        <summary>专业检索诊断与索引维护（高级）</summary>
        <div class="story-details-body">
          <div class="story-scene-box">
            <div><strong>索引状态</strong>：<span data-story-index-status>${esc(statusSub)}</span></div>
            ${v.lastIndexError ? `<div style="color:var(--danger,#c43b52)"><strong>上次异常</strong>：${esc(v.lastIndexError)}</div>` : ''}
          </div>
          <div class="story-action-bar">
            <button type="button" class="primary" data-action="vector-index" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('refresh')}<span>更新索引</span></button>
            <button type="button" class="secondary" data-action="vector-rebuild" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('layers')}<span>重建索引</span></button>
            ${v.hierarchyRecallEnabled ? `<button type="button" class="secondary" data-action="vector-rebuild-hierarchy" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('branch')}<span>重建目录索引</span></button>` : ''}
            <button type="button" class="secondary" data-action="vector-export-diag">${icon('download')}<span>导出诊断</span></button>
          </div>
          ${v.hierarchyRecallEnabled || v.hierarchyStats?.ready ? `<div class="story-scene-box">
            <div><strong>目录索引</strong>：${v.hierarchyStats?.ready ? `长篇 ${v.hierarchyStats.epicCount || 0} · 阶段 ${v.hierarchyStats.stageCount || 0} · 场景 ${v.hierarchyStats.sceneCount || 0}${v.hierarchyStats.independentCount ? ` · 独立来源 ${v.hierarchyStats.independentCount}` : ''}（${HIERARCHY_MODE_LABELS[v.hierarchyStats.lastBuildMode] || '就绪'} · ${Number(v.hierarchyStats.lastBuildMs || 0)} ms）` : '已启用智能增强 · 首次召回或点击上方按钮即可增量构建（0 模型请求）'}</div>
          </div>` : ''}
          ${hasDiagTelemetry ? `<div class="story-scene-box">
            ${!showingSearch && v.lastRecallReused ? `<div><strong>本次复用</strong>：输入与前情未变化，已直接复用上次召回（未重复请求模型）</div>` : ''}
            ${report.lastRewriteIntent ? `<div><strong>检索意图</strong>　${esc(report.lastRewriteIntent)}</div>` : ''}
            ${recallReport(report, hits, showingSearch)}
            ${renderAdaptiveDiagnosticsBox(report.adaptiveDiagnostics, report.recallTimings || report.timings)}
            ${renderHierarchyDiagnosticsBox(report.hierarchyDiagnostics)}
            ${renderTemporalDiagnosticsBox(report.temporalDiagnostics)}
            ${!showingSearch && v.graphFunnel?.graphHitCount > 0 ? `<div><strong>图谱漏斗</strong>：命中 ${v.graphFunnel.graphHitCount} 段 → 候选 ${v.graphFunnel.candidateKeptCount} 段 → 归并 ${v.graphFunnel.groupKeptCount} 组 → 注入 ${v.graphFunnel.injectedCount} 组（组注入率 ${Math.round((v.graphFunnel.groupInjectionRate ?? v.graphFunnel.injectionRate ?? 0) * 100)}%${v.graphFunnel.pprExclusiveInjectedCount ? `，图谱独有 ${v.graphFunnel.pprExclusiveInjectedCount} 组${v.graphFunnel.apiRerankActive ? '(精排前)' : ''}` : ''}${v.graphFunnel.droppedByLimitCount ? `，名额已满 ${v.graphFunnel.droppedByLimitCount} 组` : ''}${v.graphFunnel.droppedByBudgetCount ? `，预算裁掉 ${v.graphFunnel.droppedByBudgetCount} 组` : ''}）· ${v.graphFunnel.pprMs} ms</div>` : ''}
            ${!showingSearch && v.lastInjectedMemoryText ? `<details class="story-query-details"><summary>查看最终注入模型的记忆文本（${v.lastInjectedMemoryText.length} 字）</summary><pre class="story-diag-pre" style="white-space:pre-wrap;word-break:break-word;margin:6px 0 0;font-size:12px;max-height:180px;overflow:auto">${esc(v.lastInjectedMemoryText)}</pre></details>` : ''}
            ${report.lastRecallSkippedReason ? `<div><strong>召回状态</strong>：${esc(report.lastRecallSkippedReason)}</div>` : ''}
          </div>` : '<p class="story-preset-note">发一次带自动召回的对话或执行搜索后，这里会保留完整的通道贡献、耗时与送出明细。</p>'}
        </div>
      </details>
    </div>`;
  }

  function loadCardDossier(targetCard) {
    if (!targetCard) return null;
    const allCards = snap?.facts?.cards || [];
    return (typeof ctx.api.storyGetCardDossier === 'function' ? ctx.api.storyGetCardDossier(targetCard.id) : null)
      || buildCardDossier(targetCard, {
        summaries: snap?.summaries || {},
        allCards,
        cardHistory: typeof ctx.api.storyFactCardHistory === 'function' ? (ctx.api.storyFactCardHistory(targetCard.id) || []) : [],
        userName: snap?.facts?.userName || '',
      });
  }

  function render() {
    refreshWaiting = false;
    composing = false;
    const s = snap || loadSnapshot();
    if (personArchive && s.activated && !s.conflict && s.chatOpen) {
      const liveCard = (s.facts?.cards || []).find(c => c.id === personArchive.cardId && c.kind === 'person');
      if (liveCard) {
        const dossier = loadCardDossier(liveCard);
        const avatarInfo = resolvePersonBoundAvatar(liveCard, { allCards: s.facts?.cards || [], api: ctx.api });
        const openDetails = [...view.root.querySelectorAll('details[data-v3-dossier-section]')].filter(el => el.open).map(el => el.dataset.v3DossierSection);
        const rendered = renderFullPersonArchiveHTML({
          snap: s,
          card: liveCard,
          dossier,
          uiState: personArchive,
          avatarInfo,
          confPillHTML,
          hasJournalBridge: typeof ctx.open === 'function',
          doc: ctx.doc,
        });
        lastPersonArchiveScopedHashes = rendered.visibleScopedHashes || [];
        lastStageKey = `person:${liveCard.id}`;
        const pending = personArchivePendingRestore;
        personArchivePendingRestore = null;
        view.draw(rendered.html, rootEl => {
          bindV3AvatarFallbacks(rootEl);
          for (const sec of openDetails) {
            const det = rootEl.querySelector(`details[data-v3-dossier-section="${sec}"]`);
            if (det) det.open = true;
          }
        });
        if (pending) {
          if (Number.isFinite(pending.scrollTop)) {
            view.root.scrollTop = pending.scrollTop;
          }
          if (pending.focusSelector) {
            const target = view.root.querySelector(pending.focusSelector);
            if (target) target.focus({ preventScroll: true });
          }
        }
        return;
      }
      personArchive = null;
      lastPersonArchiveScopedHashes = [];
    }
    if (entityArchive && s.activated && !s.conflict && s.chatOpen) {
      const allCards = s.facts?.cards || [];
      const liveCard = allCards.find(c => c.id === entityArchive.cardId && c.kind !== 'person');
      if (liveCard) {
        const placeCards = allCards.filter(c => c.kind === 'place');
        const dossier = loadCardDossier(liveCard);
        const orderMap = cardKindOrderMap(allCards);
        const openDetails = [...view.root.querySelectorAll('details[data-ent-section]')].filter(el => el.open).map(el => el.dataset.entSection);
        const rendered = renderFullEntityArchiveHTML({
          snap: s,
          card: liveCard,
          dossier,
          uiState: entityArchive,
          allCards,
          placeCards,
          api: ctx.api,
          orderNum: orderMap.get(liveCard.id) || 1,
          confPillHTML,
          doc: ctx.doc,
        });
        entityArchive.tab = rendered.activeTab;
        lastStageKey = `entity:${liveCard.id}`;
        const pending = entityArchivePendingRestore;
        entityArchivePendingRestore = null;
        view.draw(rendered.html, rootEl => {
          bindV3AvatarFallbacks(rootEl);
          for (const sec of openDetails) {
            const det = rootEl.querySelector(`details[data-ent-section="${sec}"]`);
            if (det) det.open = true;
          }
        });
        if (pending) {
          if (Number.isFinite(pending.scrollTop)) view.root.scrollTop = pending.scrollTop;
          if (pending.focusSelector) {
            const target = view.root.querySelector(pending.focusSelector);
            if (target) target.focus({ preventScroll: true });
          }
        }
        return;
      }
      entityArchive = null;
      entityArchivePendingRestore = null;
    }
    const stageKey = s.conflict ? 'conflict' : !s.chatOpen ? 'closed' : !s.activated ? 'onboarding' : tab;
    const entering = stageKey !== lastStageKey;
    lastStageKey = stageKey;
    let body = '';
    if (s.conflict) {
      body = renderConflict();
    } else if (!s.chatOpen) {
      body = empty('还没有打开聊天', '先在酒馆里打开一个角色或群聊，再回来管理它的剧情记忆。', 'story');
    } else if (!s.activated) {
      body = renderOnboarding(s);
    } else {
      body = `${renderTabs(s)}${tab === 'summary' ? renderSummaryTab(s) : tab === 'facts' ? renderFactsTab(s) : tab === 'vector' ? renderVectorTab(s) : renderOverviewTab(s)}`;
    }
    if (entering) body = body.replace('class="story-stage"', 'class="story-stage is-entering"');
    view.draw(`${renderHeader(s)}${body}`, rootEl => {
      if (tab === 'facts') bindV3AvatarFallbacks(rootEl);
    });
  }

  // ---- Dialogs ----

  function openSheet(title, contentHtml, actions = [], options = {}) {
    const actionsHtml = actions.length
      ? `<div class="actions">${actions.map((a, i) => `<button type="button" class="${a.style || 'secondary'}" data-sheet-act="${i}" ${a.disabled ? 'disabled' : ''}>${esc(a.label)}</button>`).join('')}</div>`
      : '';
    const d = ctx.dialog(title, `<div data-sheet-content>${contentHtml}</div>${actionsHtml}`, options.dialogOptions || {});
    if (typeof options.headerMore === 'function') {
      const closeBtn = d.overlay.querySelector('[data-sheet-close]');
      if (closeBtn) {
        const moreBtn = ctx.doc.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'nav-button story-sheet-more';
        moreBtn.dataset.sheetMore = 'true';
        moreBtn.setAttribute('aria-label', options.headerMoreLabel || '更多操作');
        moreBtn.innerHTML = icon('more');
        moreBtn.addEventListener('click', async e => {
          e.preventDefault();
          try { await options.headerMore(d); } catch (error) { ctx.notify(error?.message || String(error), { error: true }); }
        });
        closeBtn.before(moreBtn);
      }
    }
    d.setContent = nextHtml => {
      const slot = d.body.querySelector('[data-sheet-content]');
      if (slot) slot.innerHTML = nextHtml;
    };
    d.setActionLabel = (index, label, disabled = false) => {
      const btnEl = d.body.querySelector(`[data-sheet-act="${index}"]`);
      if (!btnEl) return;
      btnEl.textContent = label;
      btnEl.disabled = !!disabled;
    };
    d.body.addEventListener('click', async e => {
      const actBtn = e.target.closest('[data-sheet-act]');
      if (!actBtn) return;
      const item = actions[Number(actBtn.dataset.sheetAct)];
      if (!item?.onClick) return;
      try {
        await item.onClick(d, actBtn);
      } catch (error) {
        ctx.notify(error?.message || String(error), { error: true });
      }
    });
    return d;
  }

  function openSectionPreview(key) {
    const sec = (snap?.overview?.sections || []).find(item => item.key === key);
    if (!sec) return;
    openSheet(`${sec.label}（约 ${sec.tokens} 预算值）`, `<div class="story-sheet-stack">
      <pre class="story-code-box">${esc(sec.text)}</pre>
    </div>`, [
      { label: '复制内容', style: 'primary', onClick: async () => { await copyText(ctx.win, sec.text); ctx.notify('已复制'); } },
      { label: '关闭', style: 'secondary', onClick: d => d.close() },
    ]);
  }

  function openPromptInspector() {
    const data = ctx.api.storyInspectPrompt();
    openContextXrayDialog(ctx, { initialData: data });
  }

  function openEconomyLedgerSheet() {
    openEconomyLedgerDialog({ ctx, openSheet, openFloorExcerptDialog, refresh });
  }

  const storyDialogs = createStoryDialogs({
    ctx, view, getSnap: () => snap, loadSnapshot, refresh, openSheet, openSettingsDialog,
    formatCapsuleCounts, formatCharCount, setMemorySheet: v => { memorySheet = v; },
  });
  const openGenerationDialog = kind => storyDialogs.openGenerationDialog(kind);
  const openArchiveDialog = () => storyDialogs.openArchiveDialog();
  const openImportExternalDialog = () => storyDialogs.openImportExternalDialog();
  const openBackfillDialog = () => storyDialogs.openBackfillDialog();
  const openCarryOverDialog = () => storyDialogs.openCarryOverDialog();
  const openApplyCapsuleDialog = () => storyDialogs.openApplyCapsuleDialog();
  function humanizeQuarantineItem(q = {}) {
    const code = String(q.code || '');
    const title = String(q.summary || '').replace(/fieldConfidence|reflectionEvidence|resolveConflicts|causes|relations/gi, '附加信息').trim() || '有一条内容格式异常';
    const byCode = {
      conflict_readonly_metadata_field: '提到了不支持修改的系统记录项，已跳过',
      unknown_top_key: '多写了系统不认识的栏目，已跳过',
      invalid_evidence_floor: '标错了出处楼层号，已跳过',
      conflicting_reflection_evidence: '主线出处前后写冲突了，已跳过',
      dependent_reflection_evidence: '对应的主线总结因出处冲突已暂缓',
      conflicting_conflict_says: '同一处变化写了两种不同说法，已跳过',
      retire_revive_conflict: '同时写了结束和恢复，已跳过',
      dependent_failed_merge: '因合并目标不存在，相关改动已暂缓',
      merge_status_conflict: '合并与结束状态互相冲突，已跳过',
      dependent_failed_resolve: '相关记录变化核对未通过，已暂缓',
    };
    const reason = byCode[code] || String(q.reason || '格式不太规范，已跳过').replace(/\b(fieldConfidence|reflectionEvidence|resolveConflicts|causes|relations|target|rel|verdict)\b/gi, '格式');
    return { title, reason };
  }

  function openDraftsDialog() {
    const renderBody = () => {
      const s = loadSnapshot();
      const drafts = s.drafts || [];
      const tasks = s.queue?.tasks || [];
      const pausedBanner = s.queue?.paused ? `<div class="story-scene-box">
        <div><strong>任务队列已暂停</strong>：可核对下方提示后点击继续处理。</div>
        <div class="story-draft-acts" style="margin-top:8px"><button type="button" class="primary" data-queue-resume="1">继续运行队列</button></div>
      </div>` : '';
      return `<div class="story-sheet-stack">
        ${pausedBanner}
        ${drafts.length ? drafts.map(dr => {
          const hasQ = Boolean(dr.isFacts && dr.factsQuarantined?.length);
          const qItems = hasQ ? dr.factsQuarantined.slice(0, 8).map(humanizeQuarantineItem) : [];
          return `<div class="story-draft-card" data-draft-id="${esc(dr.id)}">
          <div class="story-card-head">
            <span class="story-pill accent">${esc(dr.kindLabel)}</span>
            <span class="story-card-title">${esc(dr.title)}</span>
            ${dr.range ? `<span class="story-pill">${esc(dr.range)}</span>` : ''}
          </div>
          ${dr.isFacts && dr.factsPreviewSummary ? `<div class="story-draft-summary">本次会保存：<strong>${esc(dr.factsPreviewSummary)}</strong></div>` : ''}
          ${hasQ ? `<div class="story-draft-quarantine"><strong>有 ${dr.factsQuarantined.length} 处没看懂，已自动跳过</strong><p class="story-draft-qnote">其余正常记忆都整理好了，直接点下方「保存有效记录」就行，不用自己改数据。</p><ul>${qItems.map(q => `<li><strong>${esc(q.title)}</strong>：${esc(q.reason)}</li>`).join('')}</ul></div>` : ''}
          ${dr.inputError ? `<p style="margin:0;font-size:12px;color:var(--danger,#c43b52)">${esc(dr.inputError)}</p>` : ''}
          ${dr.isFacts
            ? `<div class="story-draft-acts">
                ${hasQ
                  ? `<button type="button" class="primary" data-draft-act="applyValid">保存有效记录</button>`
                  : `<button type="button" class="primary" data-draft-act="apply">确认保存</button>`}
                <button type="button" class="danger" data-draft-act="discard">放弃整理</button>
              </div>
              <details class="story-draft-raw">
                <summary>查看或修改原始数据（高级）${dr.factsRepairs?.length ? ` · 已自动修正 ${dr.factsRepairs.length} 处格式` : ''}</summary>
                <div class="story-draft-raw-body">
                  <textarea class="story-draft-textarea" data-draft-text rows="6" aria-label="编辑草稿原始数据">${esc(dr.content)}</textarea>
                  <div class="story-draft-acts">
                    <button type="button" class="secondary" data-draft-act="reparse">重新核对</button>
                    <button type="button" class="secondary" data-draft-act="apply">按修改后保存</button>
                  </div>
                </div>
              </details>`
            : `<textarea class="story-draft-textarea" data-draft-text rows="6" aria-label="编辑草稿内容">${esc(dr.content)}</textarea>
              <div class="story-draft-acts">
                <button type="button" class="primary" data-draft-act="apply">保存应用</button>
                <button type="button" class="secondary" data-draft-act="regenerate">重生成</button>
                <button type="button" class="danger" data-draft-act="discard">丢弃</button>
              </div>`}
        </div>`;
        }).join('') : '<div class="story-scene-box"><div>当前没有待确认草稿。</div></div>'}
        ${tasks.length ? `${groupTitle('任务队列')}<div class="story-list">${tasks.slice(-8).reverse().map(t => `<div class="story-draft-card" data-task-id="${esc(t.id)}">
          <div class="story-card-head">
            <span class="story-pill ${t.status === 'running' ? 'solid' : ''}">${esc(({running:t.phase || '处理中',queued:'排队中',done:'已完成',partial:'部分完成',failed:'失败',cancelled:'已取消'})[t.status] || t.status)}</span>
            <span class="story-card-title">${esc(t.label)}</span>
          </div>
          ${t.error ? `<p style="margin:0;font-size:12px;color:var(--danger,#c43b52)">${esc(t.error)}</p>` : ''}
          <div class="story-draft-acts">
          ${t.canReparse ? '<button type="button" class="secondary" data-task-act="reparse">本地重新解析</button>' : ''}
          ${['failed','partial'].includes(t.status) ? '<button type="button" class="secondary" data-task-act="retry">重新请求模型</button>' : ''}
            <button type="button" class="secondary" data-task-act="remove">移除</button>
          </div>
        </div>`).join('')}</div>` : ''}
      </div>`;
    };
    const hasPartialDraft = Boolean(snap?.drafts?.some(dr => dr.isFacts && dr.factsQuarantined?.length));
    const d = openSheet('草稿审核与任务队列', renderBody(), [
      ...(snap?.drafts?.length ? [{ label: hasPartialDraft ? '全部保存有效记录' : '全部保存', style: 'primary', onClick: async sheet => {
        const res = await ctx.api.storyReviewDraft({ action: hasPartialDraft ? 'applyAllValid' : 'applyAll' });
        snap = res || loadSnapshot();
        const rv = res?.reviewResult;
        const left = rv ? rv.remainingCount : (snap?.drafts?.length || 0);
        if (left > 0 || rv?.partial) {
          ctx.notify(`已保存 ${rv?.committedCount || 0} 条，还有 ${left} 条未保存（已保留在列表里）`, { error: true });
          sheet.setContent(renderBody());
        } else if ((rv?.committedCount || 0) > 0) {
          ctx.notify('已保存全部有效记录');
          sheet.close();
        } else {
          sheet.setContent(renderBody());
        }
        render();
      } }] : []),
      ...(snap?.queue?.tasks?.length ? [{ label: '清已完成', style: 'secondary', onClick: async sheet => { if (!await ctx.confirm('清理已完成任务？', '已完成的任务会从队列移除，已保存的剧情记忆会保留。', {over: true}) || !sheet.live) return; await ctx.api.storyQueueAction({ action: 'clearFinished' }); sheet.setContent(renderBody()); refresh(); } }] : []),
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
    d.body.addEventListener('click', async e => {
      if (e.target.closest('[data-queue-resume]')) {
        try {
          await ctx.api.storyQueueAction({ action: 'resume' });
          ctx.notify('任务队列已继续');
          d.setContent(renderBody());
          refresh();
        } catch (error) { ctx.notify(error.message, { error: true }); }
        return;
      }
      const draftBtn = e.target.closest('[data-draft-act]');
      if (draftBtn) {
        const card = draftBtn.closest('[data-draft-id]');
        const id = card?.dataset.draftId;
        const content = card?.querySelector('[data-draft-text]')?.value;
        try {
          const action = draftBtn.dataset.draftAct;
          if (action === 'discard' && !await ctx.confirm('放弃这份整理草稿？', '这次整理的内容会丢弃，之前已保存的记忆不受影响。', {over: true})) return;
          if (action === 'regenerate' && !await ctx.confirm('重新生成这份草稿？', '生成完成后会换掉当前草稿和这次修改。', {over: true})) return;
          if (!d.live) return;
          const res = await ctx.api.storyReviewDraft({ id, action, content: action === 'applyValid' ? undefined : content });
          snap = res || loadSnapshot();
          if (action === 'apply' || action === 'applyValid') {
            if (res?.reviewResult?.ok && res?.reviewResult?.committedCount > 0) {
              ctx.notify(action === 'applyValid' ? '已保存有效记录，异常项已跳过' : '已保存到长期记忆');
            }
          } else if (action === 'reparse') {
            if (res?.reviewResult?.ok) {
              const qCount = res.reviewResult.quarantined?.length || 0;
              ctx.notify(qCount ? `核对完成：仍有 ${qCount} 处格式异常` : '核对通过，可以直接保存');
            } else {
              ctx.notify(res?.reviewResult?.error || '核对未通过，请检查原始数据格式', { error: true });
            }
          } else {
            ctx.notify(action === 'regenerate' ? '草稿已重新生成' : '已放弃这份草稿');
          }
          d.setContent(renderBody());
          render();
        } catch (error) {
          loadSnapshot();
          if (d.live) d.setContent(renderBody());
          render();
          ctx.notify(error.message, { error: true });
        }
        return;
      }
      const taskBtn = e.target.closest('[data-task-act]');
      if (taskBtn) {
        const taskId = taskBtn.closest('[data-task-id]')?.dataset.taskId;
        try {
          const action = taskBtn.dataset.taskAct;
          if (action === 'retry' && (!await ctx.confirm('重新请求模型？','将重新发送这批材料，可能产生费用。',{over:true}) || !d.live)) return;
          if (action === 'remove' && (!await ctx.confirm('移除这条任务？', '这条任务会从队列移除，已保存的剧情记忆会保留。', {over: true}) || !d.live)) return;
          await ctx.api.storyQueueAction({ action, taskId });
          loadSnapshot();
          d.setContent(renderBody());
          refresh();
        } catch (error) { ctx.notify(error.message, { error: true }); }
      }
    });
  }

  function renderSummaryVeinsSections(veins) {
    if (!veins?.enabled || !veins?.found) return '';
    const parts = [];
    const events = Array.isArray(veins.events) ? veins.events : [];
    const causes = Array.isArray(veins.causes) ? veins.causes : [];
    const followUps = Array.isArray(veins.followUps) ? veins.followUps : [];
    const participants = Array.isArray(veins.participants) ? veins.participants : [];
    const verifyHints = Array.isArray(veins.verificationHints) ? veins.verificationHints : [];

    // 1. 本楼事件 (default collapsed; simplified for 1 event; omitted if empty)
    if (events.length === 1) {
      const ev = events[0];
      const metaBits = [ev.time, ev.location, ev.floors?.length > 1 ? `跨 ${ev.floors.length} 楼` : ''].filter(Boolean);
      parts.push(`<details class="story-details story-vein-details" data-vein-section="events">
        <summary>本楼事件（单事件）</summary>
        <div class="story-details-body">
          <div class="story-vein-card">
            <div class="story-vein-card-head">
              <strong class="story-vein-title">${esc(ev.title || '本楼事件')}</strong>
              ${metaBits.length ? `<span class="story-pill">${esc(metaBits.join(' · '))}</span>` : ''}
            </div>
            ${ev.snippet ? `<p class="story-vein-text">${esc(ev.snippet)}</p>` : ''}
            ${ev.floors?.length ? `<div class="story-subplace-chips">${ev.floors.map(fl => `<button type="button" class="story-subplace-chip" data-jump-floor="${fl}">${icon('file')}<span>第 ${fl} 楼原文</span></button>`).join('')}</div>` : ''}
          </div>
        </div>
      </details>`);
    } else if (events.length >= 2) {
      parts.push(`<details class="story-details story-vein-details" data-vein-section="events">
        <summary>本楼事件（${events.length} 件）</summary>
        <div class="story-details-body">
          ${events.map((ev, idx) => `<div class="story-vein-card">
            <div class="story-vein-card-head">
              <span class="story-pill accent">事件 ${idx + 1}</span>
              <strong class="story-vein-title">${esc(ev.title || `事件 ${idx + 1}`)}</strong>
              ${ev.floors?.length > 1 ? `<span class="story-pill">跨 ${ev.floors.length} 楼</span>` : ''}
            </div>
            ${ev.snippet ? `<p class="story-vein-text">${esc(ev.snippet)}</p>` : ''}
            ${ev.floors?.length ? `<div class="story-subplace-chips">${ev.floors.map(fl => `<button type="button" class="story-subplace-chip" data-jump-floor="${fl}">${icon('file')}<span>第 ${fl} 楼原文</span></button>`).join('')}</div>` : ''}
          </div>`).join('')}
        </div>
      </details>`);
    }

    // 2. 剧情脉络 (default collapsed; causes & followUps; confirmed vs tentative; jump, return, correct & dismiss; omitted if empty)
    if (causes.length || followUps.length) {
      const renderLinkItem = link => `<div class="story-vein-card" data-vein-link-id="${esc(link.linkId)}">
        <div class="story-vein-card-head">
          <span class="story-pill accent">${esc(link.label || '关联')}</span>
          <span class="story-conf-badge ${link.status === 'confirmed' ? 'is-fact' : 'is-guess'}">${esc(link.statusLabel || (link.status === 'confirmed' ? '已证实' : '待确认'))}</span>
          ${link.peerFloor != null ? `<span class="story-frame-code">第 ${link.peerFloor} 楼</span>` : ''}
        </div>
        <div class="story-vein-peer-title">${esc(link.peerTitle || '关联摘要')}</div>
        ${link.evidence ? `<p class="story-vein-text">${esc(link.evidence)}</p>` : ''}
        <div class="story-vein-actions">
          ${link.peerSummaryHash ? `<button type="button" class="story-subplace-chip" data-jump-summary="${esc(link.peerSummaryHash)}">${icon('branch')}<span>查看摘要</span></button>` : ''}
          ${link.peerFloor != null ? `<button type="button" class="story-subplace-chip" data-jump-floor="${link.peerFloor}">${icon('file')}<span>跳转原文</span></button>` : ''}
          <button type="button" class="story-subplace-chip" data-vein-correct="${esc(link.linkId)}">${icon('edit')}<span>更正</span></button>
          <button type="button" class="story-subplace-chip is-danger" data-vein-reject="${esc(link.linkId)}">${icon('close')}<span>解除关联</span></button>
        </div>
      </div>`;
      const countsLabel = [causes.length ? `前因 ${causes.length}` : '', followUps.length ? `后续 ${followUps.length}` : ''].filter(Boolean).join(' · ');
      parts.push(`<details class="story-details story-vein-details" data-vein-section="veins">
        <summary>剧情脉络（${esc(countsLabel)}）</summary>
        <div class="story-details-body">
          ${causes.length ? `<div class="story-vein-group"><div class="story-vein-group-label">前因</div>${causes.map(renderLinkItem).join('')}</div>` : ''}
          ${followUps.length ? `<div class="story-vein-group"><div class="story-vein-group-label">后续</div>${followUps.map(renderLinkItem).join('')}</div>` : ''}
        </div>
      </details>`);
    }

    // 3. 记忆信息 (default collapsed; omitted if no info)
    const sourceKindLabels = {
      inline: '正文自带摘要', generic: '普通剧情摘要', manual: '手写摘要',
      legacy: '旧档兼容摘要', missing: '无摘要本地补位', external_import: '外部导入', branch_inherited: '分支继承',
    };
    const roleLabels = {
      present: '在场',
      mentioned: '提及',
      remote: '远程',
      departed: '离场',
      flashback: '回忆',
      planned: '计划到来',
      uncertain: '待确认',
    };
    const hasMeta = Boolean(veins.time || veins.location || participants.length || verifyHints.length || veins.derivedBy);
    if (hasMeta) {
      parts.push(`<details class="story-details story-vein-details" data-vein-section="meta">
        <summary>记忆信息</summary>
        <div class="story-details-body">
          <div class="story-vein-meta-grid">
            <div><small>来源类型</small><span>${esc(sourceKindLabels[veins.sourceKind] || '剧情摘要')}</span></div>
            <div><small>结构来源</small><span>${esc(veins.derivedBy === 'llm' ? '整理顺带增强' : '本地零请求派生')}</span></div>
            ${veins.time ? `<div><small>剧情时间</small><span>${esc(veins.time)}</span></div>` : ''}
            ${veins.location ? `<div><small>地点</small><span>${esc(veins.location)}</span></div>` : ''}
          </div>
          ${participants.length ? `<div class="story-vein-group"><div class="story-vein-group-label">涉及人物</div><div class="story-subplace-chips">${participants.map(p => `<span class="story-pill">${esc(p.name)}${p.role ? ` · ${esc(roleLabels[p.role] || p.role)}` : ''}</span>`).join('')}</div></div>` : ''}
          ${verifyHints.length ? `<div class="story-vein-group"><div class="story-vein-group-label">核验提示（不覆盖原摘要）</div>${verifyHints.map(h => `<div class="story-vein-hint">${esc(h.kind === 'conflict' ? '疑似冲突' : '疑似遗漏')}：${esc(h.note)}</div>`).join('')}</div>` : ''}
        </div>
      </details>`);
    }
    return parts.join('');
  }

  function findCardByNameLoose(kind, rawName) {
    const target = String(rawName || '').trim().toLowerCase();
    if (!target) return null;
    const cards = snap?.facts?.cards || [];
    return cards.find(c => (!kind || c.kind === kind) && (
      String(c.name || '').trim().toLowerCase() === target
      || (c.aliases || []).some(a => String(a || '').trim().toLowerCase() === target)
    )) || null;
  }

  function findSummaryByFloor(floorNum) {
    if (!Number.isInteger(floorNum) || floorNum < 0) return null;
    const storyList = (snap?.summaries?.story || []).filter(r => r && r.valid !== false);
    const stageList = (snap?.summaries?.stage || []).filter(r => r && r.valid !== false);
    for (const pool of [storyList, stageList]) {
      const hit = pool.find(r => (
        Array.isArray(r.sourceMessageIds) && r.sourceMessageIds.map(Number).includes(floorNum)
      ) || (Number(r.sourceStart) <= floorNum && floorNum <= Number(r.sourceEnd)));
      if (hit) return hit;
    }
    return null;
  }

  function popBackRecord(backStack) {
    if (!Array.isArray(backStack) || !backStack.length) return;
    const prev = backStack[backStack.length - 1];
    const rest = backStack.slice(0, -1);
    if (prev.kind === 'person-full') {
      const target = (snap?.facts?.cards || []).find(c => c.id === prev.cardId && c.kind === 'person');
      if (target) {
        openPersonFull(target, {
          tab: prev.tab || 'timeline',
          roleFilter: prev.roleFilter || '',
          favOnly: Boolean(prev.favOnly),
          sortAsc: Boolean(prev.sortAsc),
          pageSize: Number(prev.pageSize || 20),
          openedFromPeek: Boolean(prev.openedFromPeek),
          backStack: Array.isArray(prev.parentBackStack) ? prev.parentBackStack : rest,
          restoreScrollTop: prev.scrollTop,
          restoreFocusSelector: prev.focusSelector || '',
        });
      }
      return;
    }
    if (prev.kind === 'entity-full') {
      const target = (snap?.facts?.cards || []).find(c => c.id === prev.cardId && c.kind !== 'person');
      if (target) {
        openEntityFull(target, {
          tab: prev.tab || '',
          placeEventsExpanded: Boolean(prev.placeEventsExpanded),
          backStack: Array.isArray(prev.parentBackStack) ? prev.parentBackStack : rest,
          restoreScrollTop: prev.scrollTop,
          restoreFocusSelector: prev.focusSelector || '',
        });
      }
      return;
    }
    if (prev.kind === 'person-peek') {
      const target = (snap?.facts?.cards || []).find(c => c.id === prev.cardId && c.kind === 'person');
      if (target) {
        openPersonPeek(target, { backStack: rest });
      }
      return;
    }
    if (prev.kind === 'fact') {
      const target = (snap?.facts?.cards || []).find(c => c.id === prev.cardId);
      if (target) {
        openFactPreview(target, {
          backStack: rest,
          restoreScrollTop: prev.scrollTop,
          personSceneTab: prev.personSceneTab || 'shared',
        });
      }
      return;
    }
    if (prev.hash) {
      openSummaryDetail(prev.hash, {
        backStack: rest,
        restoreScrollTop: prev.scrollTop,
        openVeinSections: prev.openVeinSections || null,
        rawMode: !!prev.rawMode,
        personContext: prev.personContext || null,
        scopedHashes: prev.scopedHashes || null,
      });
    }
  }

  function openMotifPickerDialog({
    targetKey = '',
    summaryRow = null,
    card = null,
    currentMotif = null,
    onApplied = null,
  } = {}) {
    let selectedCategory = 'all';
    let searchQuery = '';
    const renderBody = () => renderMotifPickerHTML({
      currentMotif,
      selectedCategory,
      searchQuery,
      doc: ctx.doc,
    });
    const d = openSheet('选择纪念插画', renderBody(), [
      { label: '关闭', style: 'secondary', onClick: sh => sh.close() },
    ], { dialogOptions: { over: true } });

    const redrawPicker = (refocusSearch = false) => {
      const curScroll = d.body.scrollTop;
      d.setContent(renderBody());
      d.body.scrollTop = curScroll;
      if (refocusSearch) {
        const el = d.body.querySelector('[data-v3-picker-search]');
        if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(el.value.length, el.value.length); } catch {} }
      }
    };

    d.body.addEventListener('input', e => {
      if (e.target.matches('[data-v3-picker-search]')) {
        searchQuery = e.target.value;
        redrawPicker(true);
      }
    });
    d.body.addEventListener('click', async e => {
      const catBtn = e.target.closest('[data-v3-picker-cat]');
      if (catBtn) {
        selectedCategory = catBtn.dataset.v3PickerCat || 'all';
        redrawPicker(false);
        return;
      }
      const pickBtn = e.target.closest('[data-v3-pick-motif]');
      if (!pickBtn || pickBtn.disabled) return;
      const motifId = String(pickBtn.dataset.v3PickMotif ?? '');
      if (typeof ctx.api.storySetArchiveMotif !== 'function') {
        ctx.notify('当前环境暂不支持保存插画设置', { error: true });
        return;
      }
      try {
        const payload = card
          ? { targetKey: targetKey || `card:${card.id}`, cardId: card.id, motifId }
          : {
            targetKey: targetKey || `summary:${summaryRow?.key || summaryRow?.hash || ''}`,
            summaryKey: summaryRow?.key || summaryRow?.hash || '',
            summaryHash: summaryRow?.hash || '',
            sourceRevision: summaryRow?.sourceRevision || '',
            swipeVariant: summaryRow?.swipeVariant || '',
            sourceFloors: summaryRow?.sourceMessageIds || [],
            motifId,
          };
        const res = await ctx.api.storySetArchiveMotif(payload);
        if (res?.snapshot) snap = res.snapshot;
        else loadSnapshot();
        ctx.notify(motifId === 'none' ? '已隐藏本条纪念插画' : (!motifId ? '已恢复自动匹配插画' : '已更新纪念插画'));
        d.close();
        if (typeof onApplied === 'function') onApplied();
        render();
      } catch (error) {
        ctx.notify(error?.message || String(error), { error: true });
      }
    });
  }

  async function toggleBookmarkForSummaryRow(row) {
    if (!row || typeof ctx.api.storyToggleArchiveBookmark !== 'function') {
      ctx.notify('当前环境暂不支持书签收藏', { error: true });
      return null;
    }
    const res = await ctx.api.storyToggleArchiveBookmark({
      summaryKey: row.key || row.summaryKey || row.hash,
      summaryHash: row.hash || row.summaryHash,
      sourceRevision: row.sourceRevision || '',
      swipeVariant: row.swipeVariant || '',
      sourceFloors: row.sourceMessageIds || row.sourceFloors || [],
    });
    if (res?.snapshot) snap = res.snapshot;
    else loadSnapshot();
    ctx.notify(res?.bookmarked ? '已收藏这一幕' : '已取消收藏');
    return res;
  }

  async function openCardActionsMenu(card, { over = true, onAfterEdit = null, onAfterChange = null, onAfterDelete = null } = {}) {
    if (!card) return;
    const allCards = snap?.facts?.cards || [];
    const allPlaceCards = allCards.filter(c => c.kind === 'place');
    const placeInfo = card.kind === 'place' ? resolvePlaceHierarchy(card, allPlaceCards) : null;
    const choice = await menu(ctx, `${card.name} · 操作`, [
      { key: 'edit', icon: 'edit', label: '编辑卡片', note: '修改名称、别名、字段或合并重复卡' },
      ...(card.kind !== 'person' && typeof ctx.api.storySetArchiveMotif === 'function' ? [{ key: 'motif', icon: 'paint', label: '更换纪念插画', note: '为这张关联卡指定图案、恢复自动或隐藏' }] : []),
      ...(card.kind === 'place' ? [{ key: 'add-child', icon: 'plus', label: '新建下级子地点', note: `在「${card.name}」下继续细分地点层级` }] : []),
      { key: 'pin', icon: 'tack', label: card.pinned ? '取消置顶' : '置顶常驻', note: card.pinned ? '恢复按剧情相关性自动带入' : '每轮对话都强制注入这张卡片' },
      { key: 'history', icon: 'clock', label: '查看变化经过', note: '浏览这张卡片历次修改记录' },
      { key: 'status', icon: 'check', label: card.status === 'retired' ? '恢复为活跃' : '标记为已结束', note: card.status === 'retired' ? '重新参与剧情注入' : '归档保留，不再优先占用注入预算' },
      { key: 'delete', icon: 'trash', label: '删除卡片', note: '从档案卡片列表中移除', danger: true },
    ], { over });
    if (!choice) return;
    if (choice === 'edit') {
      if (typeof onAfterEdit === 'function') onAfterEdit();
      openFactEditor(card);
    } else if (choice === 'motif') {
      const curMotif = resolveLinkSouvenir(snap, {
        cardId: card.id,
        target: card.name,
        kind: card.kind,
        summaryText: Object.values(card.fields || {}).filter(Boolean).join(' '),
      });
      openMotifPickerDialog({
        targetKey: `card:${card.id}`,
        card,
        currentMotif: curMotif,
        onApplied: () => { if (typeof onAfterChange === 'function') onAfterChange(); },
      });
    } else if (choice === 'add-child') {
      if (typeof onAfterEdit === 'function') onAfterEdit();
      openFactEditor(null, { kind: 'place', parentPath: placeInfo?.chain?.join(' → ') || card.name });
    } else if (choice === 'pin') {
      await ctx.api.storySaveFactCard({ id: card.id, pinned: !card.pinned });
      ctx.notify(card.pinned ? '已取消置顶' : '已置顶常驻');
      refresh();
      if (typeof onAfterChange === 'function') onAfterChange();
    } else if (choice === 'history') {
      openCardHistory(card);
    } else if (choice === 'status') {
      const nextStatus = card.status === 'retired' ? 'active' : 'retired';
      await ctx.api.storySaveFactCard({ id: card.id, status: nextStatus });
      ctx.notify(nextStatus === 'retired' ? '已标记为已结束' : '已恢复为活跃');
      refresh();
      if (typeof onAfterChange === 'function') onAfterChange();
    } else if (choice === 'delete') {
      if (!await ctx.confirm(`删除「${card.name}」？`, '删除后可在「维护 → 变化与撤回」中查看记录。', { over: true })) return;
      await ctx.api.storyDeleteFactCard(card.id);
      ctx.notify('卡片已删除');
      if (typeof onAfterDelete === 'function') onAfterDelete();
      refresh();
    }
  }

  function openPersonFull(card, {
    tab: initialTab = 'timeline',
    roleFilter = '',
    favOnly = false,
    sortAsc = false,
    pageSize = 20,
    openedFromPeek = false,
    backStack = [],
    restoreScrollTop = 0,
    restoreFocusSelector = '',
  } = {}) {
    if (!card || card.kind !== 'person') return;
    if (activePeekSheet?.dialog?.live) {
      activePeekSheet.dialog.close();
      activePeekSheet = null;
    }
    entityArchive = null;
    entityArchivePendingRestore = null;
    tab = 'facts';
    personArchive = {
      cardId: card.id,
      chatToken: snap?.chatToken || '',
      tab: initialTab,
      roleFilter,
      favOnly,
      sortAsc,
      pageSize: Math.max(20, Number(pageSize) || 20),
      editingField: null,
      openedFromPeek: Boolean(openedFromPeek),
      backStack: Array.isArray(backStack) ? [...backStack] : [],
    };
    personArchivePendingRestore = {
      scrollTop: Number.isFinite(restoreScrollTop) ? restoreScrollTop : 0,
      focusSelector: restoreFocusSelector || '',
    };
    render();
  }

  function openEntityFull(card, {
    tab: initialTab = '',
    placeEventsExpanded = false,
    editingField = null,
    backStack = [],
    restoreScrollTop = 0,
    restoreFocusSelector = '',
  } = {}) {
    if (!card || card.kind === 'person') return;
    if (activePeekSheet?.dialog?.live) {
      activePeekSheet.dialog.close();
      activePeekSheet = null;
    }
    personArchive = null;
    lastPersonArchiveScopedHashes = [];
    personArchivePendingRestore = null;
    tab = 'facts';
    const allCards = snap?.facts?.cards || [];
    const placeCards = allCards.filter(c => c.kind === 'place');
    const dossier = loadCardDossier(card);
    const hasLog = entityHasPrimaryLog(card, dossier, placeCards);
    const resolvedTab = initialTab || (hasLog ? 'log' : 'info');
    entityArchive = {
      cardId: card.id,
      chatToken: snap?.chatToken || '',
      tab: resolvedTab,
      placeEventsExpanded: Boolean(placeEventsExpanded),
      editingField,
      backStack: Array.isArray(backStack) ? [...backStack] : [],
    };
    entityArchivePendingRestore = {
      scrollTop: Number.isFinite(restoreScrollTop) ? restoreScrollTop : 0,
      focusSelector: restoreFocusSelector || '',
    };
    render();
  }

  function openPersonPeek(initialCard, { backStack = [], originFocusCardId = '' } = {}) {
    let card = initialCard;
    if (!card || card.kind !== 'person') return;
    const prevRecord = backStack.length ? backStack[backStack.length - 1] : null;
    const prevBackLabel = prevRecord
      ? (prevRecord.kind === 'summary' ? `返回：${prevRecord.title || '原摘要'}` : `返回：${prevRecord.title || '原档案'}`)
      : '';
    const dossier = loadCardDossier(card);
    const avatarInfo = resolvePersonBoundAvatar(card, { allCards: snap?.facts?.cards || [], api: ctx.api });
    const d = ctx.dialog(`${card.name} · 人物速览`, renderPersonPeekHTML(card, dossier, { avatarInfo, prevBackLabel }));
    const sheetEl = d.overlay?.querySelector?.('.sheet');
    if (sheetEl) sheetEl.classList.add('story-v3-peek-sheet', 'story-v3-scope');
    bindV3AvatarFallbacks(d.overlay);
    activePeekSheet = { dialog: d, chatToken: snap?.chatToken || '', cardId: card.id };
    d.onClose(() => {
      if (activePeekSheet?.dialog === d) activePeekSheet = null;
      if (originFocusCardId && !personArchive) {
        nextFrame(() => {
          const el = view.root.querySelector(`[data-action="open-fact"][data-id="${cssEsc(originFocusCardId)}"]`);
          if (el) el.focus({ preventScroll: true });
        });
      }
    });

    const expandToFull = () => {
      if (!d.live) return;
      d.close();
      openPersonFull(card, { openedFromPeek: true, backStack });
    };

    // Swipe up on drag handle / peek header / folder -> smoothly expand to full Person Archive.
    // Swipe down -> close peek. Does NOT hijack scrollable lists or phone horizontal gestures.
    let swipeState = null;
    const onPointerDown = e => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target.closest('button, a, input, textarea')) return;
      if (!e.target.closest('.story-v3-drag, .story-v3-peek-head, .story-v3-folder')) return;
      swipeState = { id: e.pointerId, x: e.clientX, y: e.clientY, lifted: false };
    };
    const onPointerMove = e => {
      if (!swipeState || e.pointerId !== swipeState.id) return;
      const dx = e.clientX - swipeState.x;
      const dy = e.clientY - swipeState.y;
      if (dy < -12 && Math.abs(dy) > Math.abs(dx)) {
        swipeState.lifted = true;
        if (sheetEl) sheetEl.style.transform = `translateY(${Math.max(-28, dy * 0.35)}px)`;
        e.stopPropagation();
      }
    };
    const onPointerEnd = e => {
      if (!swipeState || e.pointerId !== swipeState.id) return;
      const dx = e.clientX - swipeState.x;
      const dy = e.clientY - swipeState.y;
      swipeState = null;
      if (sheetEl) sheetEl.style.transform = '';
      if (Math.abs(dy) > Math.abs(dx)) {
        if (dy < -32) expandToFull();
        else if (dy > 48 && d.live) d.close();
      }
    };
    d.body.addEventListener('pointerdown', onPointerDown);
    d.body.addEventListener('pointermove', onPointerMove);
    d.body.addEventListener('pointerup', onPointerEnd);
    d.body.addEventListener('pointercancel', () => {
      swipeState = null;
      if (sheetEl) sheetEl.style.transform = '';
    });

    d.body.addEventListener('click', async e => {
      if (e.target.closest('[data-v3-peek-back]') && prevRecord) {
        d.close();
        popBackRecord(backStack);
        return;
      }
      if (e.target.closest('[data-v3-expand-full]')) {
        expandToFull();
        return;
      }
      if (e.target.closest('[data-v3-card-more]')) {
        await openCardActionsMenu(card, {
          over: true,
          onAfterEdit: () => d.close(),
          onAfterDelete: () => d.close(),
          onAfterChange: () => {
            if (!d.live) return;
            const fresh = (snap?.facts?.cards || []).find(c => c.id === card.id);
            if (fresh) {
              card = fresh;
              const freshDossier = loadCardDossier(card);
              const freshAvatar = resolvePersonBoundAvatar(card, { allCards: snap?.facts?.cards || [], api: ctx.api });
              d.body.innerHTML = renderPersonPeekHTML(card, freshDossier, { avatarInfo: freshAvatar, prevBackLabel });
              bindV3AvatarFallbacks(d.overlay);
            }
          },
        });
        return;
      }
      const sceneBtn = e.target.closest('[data-v3-open-scene]');
      if (sceneBtn && sceneBtn.dataset.v3OpenScene) {
        const targetHash = sceneBtn.dataset.v3OpenScene;
        const allScenes = dossier?.allPersonScenes || [];
        const matchedSc = allScenes.find(x => x.summaryHash === targetHash);
        const scopedHashes = allScenes.map(x => x.summaryHash).filter(Boolean);
        const nextStack = [...backStack, { kind: 'person-peek', cardId: card.id, title: card.name }];
        d.close();
        openSummaryDetail(targetHash, {
          backStack: nextStack,
          personContext: { cardId: card.id, name: card.name, roleTag: matchedSc?.roleTag || '' },
          scopedHashes,
        });
      }
    });
  }

  function openSummaryDetail(hash, opts = {}) {
    return openSummaryDetailSheet(hash, opts, {
      ctx,
      view,
      nextFrame,
      getSnap: () => snap,
      getPersonArchive: () => personArchive,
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
    });
  }

  function openSummaryEditor(item) {
    let saved = false;
    const origText = String(item.content ?? '');
    const d = openSheet(`编辑 · ${item.title || item.kindLabel}`, `<div class="story-sheet-stack">
      <div class="story-card-meta">
        <span class="story-pill accent">${esc(item.kindLabel)}</span>
        ${item.range ? `<span>${esc(item.range)}</span>` : ''}
      </div>
      ${field('摘要正文', textArea('summaryText', item.content, 'rows="10"'))}
    </div>`, [
      { label: '保存修改', style: 'primary', onClick: async sheet => {
        const text = sheet.body.querySelector('[data-field="summaryText"]')?.value ?? '';
        await ctx.api.storyEditSummary({ hash: item.hash, content: text });
        saved = true;
        ctx.notify('摘要已保存');
        sheet.close();
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => (sheet.requestClose ? sheet.requestClose(null) : sheet.close()) },
    ], {
      dialogOptions: {
        beforeClose: async () => {
          if (saved) return true;
          const cur = d.body.querySelector('[data-field="summaryText"]')?.value ?? '';
          if (cur === origText) return true;
          return await ctx.confirm('放弃未保存的摘要修改？', '关闭后本次编辑的内容将不会保存。', { over: true });
        },
      },
    });
  }

  function openFloorExcerptDialog(floorNum, quoteText = '', { over = false } = {}) {
    const data = typeof ctx.api.storyGetFloor === 'function' ? ctx.api.storyGetFloor(floorNum) : null;
    if (!data) {
      ctx.notify(`未能读取第 ${floorNum} 楼原文，可能已被删除或尚未载入`);
      return;
    }
    const rawText = String(data.text || '').trim();
    let bodyHtml = `<p class="story-floor-body">${esc(rawText || '（该楼正文为空）')}</p>`;
    if (quoteText && rawText.includes(quoteText)) {
      const pos = rawText.indexOf(quoteText);
      bodyHtml = `<p class="story-floor-body">${esc(rawText.slice(0, pos))}<mark class="story-floor-mark">${esc(quoteText)}</mark>${esc(rawText.slice(pos + quoteText.length))}</p>`;
    }
    const floorHtml = `<div class="story-sheet-stack">
      <div class="story-fact-tags">
        <span class="story-pill accent">第 ${floorNum} 楼</span>
        <span class="story-pill">${esc(data.name || (data.isUser ? '你' : '角色'))}</span>
        ${data.hidden ? '<span class="story-pill">已隐藏</span>' : ''}
      </div>
      <div class="story-scene-box">${bodyHtml}</div>
    </div>`;
    openSheet(`第 ${floorNum} 楼原文`, floorHtml, [
      ...(typeof ctx.api.storyScrollFloor === 'function' ? [{
        label: '定位到正文',
        primary: true,
        onClick: d => {
          const ok = ctx.api.storyScrollFloor(floorNum);
          if (!ok) ctx.notify('该楼层当前未在酒馆页面展开');
          else { ctx.notify(`已定位到第 ${floorNum} 楼`); d.close(); }
        },
      }] : []),
      { label: '关闭', onClick: d => d.close() },
    ], { dialogOptions: { over } });
  }

  function openFactPreview(initialCard, { backStack = [], restoreScrollTop = null, restoreFocusSelector = '', tab: initialTab = '', editingField: initialEditingField = null } = {}) {
    if (initialCard?.kind === 'person') {
      openPersonFull(initialCard, {
        tab: initialTab || 'timeline',
        backStack,
        restoreScrollTop: Number.isFinite(restoreScrollTop) ? restoreScrollTop : 0,
        restoreFocusSelector,
      });
      return;
    }
    if (initialCard) {
      openEntityFull(initialCard, {
        tab: initialTab,
        editingField: initialEditingField,
        backStack,
        restoreScrollTop: Number.isFinite(restoreScrollTop) ? restoreScrollTop : 0,
        restoreFocusSelector,
      });
    }
  }

  function openFactEditor(existingCard = null, preset = null) {
    const kinds = snap?.facts?.kinds || [];
    let currentKind = existingCard?.kind || preset?.kind || (factKind !== 'all' ? factKind : 'person');
    const getKindMeta = id => kinds.find(k => k.id === id) || kinds[0] || { id: 'person', label: '人物', fields: ['处境'], hints: {} };

    const buildForm = () => {
      const meta = getKindMeta(currentKind);
      const locked = new Set(existingCard?.userFields || []);
      const otherCards = (snap?.facts?.cards || []).filter(c => c.id !== existingCard?.id && c.kind === currentKind);
      const allPlaces = (snap?.facts?.cards || []).filter(c => c.kind === 'place' && c.id !== existingCard?.id);
      const initialName = existingCard?.name || preset?.name || '';
      const fieldValue = k => existingCard?.fields?.[k] ?? (currentKind === 'place' && k === '所属' ? (preset?.parentPath || '') : '');
      return `<div class="story-sheet-stack">
        ${!existingCard ? field('卡片类型', select('cardKind', currentKind, kinds.map(k => [k.id, k.label]))) : ''}
        ${field('名称', input('cardName', initialName, 'text', 'placeholder="输入名字或标题"'))}
        ${currentKind === 'place' && allPlaces.length ? field('快捷选择已有上级地点（可选）', select('pickParentPlace', '', [['', '顶级大地点 / 手动填写多层路径…'], ...allPlaces.map(p => {
          const chain = resolvePlaceHierarchy(p, allPlaces).chain.join(' → ');
          return [chain || p.name, chain || p.name];
        })])) : ''}
        ${field('别名（顿号或逗号分隔）', input('cardAliases', (existingCard?.aliases || []).join('、'), 'text', 'placeholder="小名、称号或外号"'))}
        ${field('触发词（提到这些词时自动带入）', input('cardTriggers', (existingCard?.triggers || []).join('、'), 'text', 'placeholder="可选"'))}
        ${currentKind !== 'note' ? field('跨卡关联（格式 关系:卡名，顿号分隔，用于图谱联想）', input('cardRelations', (existingCard?.relations || []).map(r => `${r.rel || '关联'}:${r.target}`).join('、'), 'text', 'placeholder="例如：持有:青玉佩、签署:封锁令"')) : ''}
        ${currentKind !== 'note' ? field('整体置信度（可选）', select('cardConfidence', existingCard?.confidence || '', [['', '默认（按字段判断）'], ['fact', '实锤（明确事实）'], ['claim', '自述（人物说法/传闻）'], ['guess', '推测（尚待核实）']])) : ''}
        ${(meta.fields || []).map(k => {
          const hint = meta.hints?.[k] || '';
          const isLocked = locked.has(k);
          const lockBtn = `<button type="button" class="story-field-lock-btn${isLocked ? ' is-locked' : ''}" data-editor-field-lock="${esc(k)}" data-locked="${isLocked ? '1' : '0'}" aria-pressed="${isLocked ? 'true' : 'false'}" title="${isLocked ? '已锁定，AI 整理不会覆盖（点击解锁）' : '未锁定，AI 可继续更新（点击锁定）'}" aria-label="${esc(k)}${isLocked ? '已锁定，点击解锁' : '未锁定，点击锁定'}">${icon(isLocked ? 'lock' : 'unlock')}</button>`;
          return `<div class="field"><span class="story-editor-field-head"><span>${esc(k)}</span>${lockBtn}</span><textarea data-fact-field="${esc(k)}" aria-label="${esc(k)}" rows="2" placeholder="${esc(hint)}">${esc(fieldValue(k))}</textarea></div>`;
        }).join('')}
        <div class="group">
          ${toggle('cardPinned', '置顶常驻（每轮必注入）', !!existingCard?.pinned)}
          ${toggle('cardEnded', '标记为已结束（不再优先注入）', existingCard?.status === 'retired')}
        </div>
        ${existingCard && otherCards.length ? `<div class="group">
          ${field('合并到另一张同类型卡片', select('mergeTarget', '', [['', '选择目标卡片…'], ...otherCards.map(c => [c.id, c.name])]))}
          <div style="padding:0 0 8px">${btn('merge-card', '确认合并并移除当前卡', 'secondary')}</div>
        </div>` : ''}
      </div>`;
    };

    let dirty = false;
    const d = openSheet(existingCard ? `编辑 · ${existingCard.name}` : preset?.parentPath ? '新建下级地点' : '新建事实卡片', buildForm(), [
      { label: '保存', style: 'primary', onClick: async sheet => {
        const name = String(sheet.body.querySelector('[data-field="cardName"]')?.value || '').trim();
        if (!name) { ctx.notify('请填写卡片名称', { error: true }); return; }
        const split = val => String(val || '').split(/[、,，/]+/).map(s => s.trim()).filter(Boolean);
        const fields = {};
        for (const el of sheet.body.querySelectorAll('[data-fact-field]')) {
          fields[el.dataset.factField] = el.value;
        }
        const fieldLocks = {};
        for (const el of sheet.body.querySelectorAll('[data-editor-field-lock]')) {
          fieldLocks[el.dataset.editorFieldLock] = el.dataset.locked === '1';
        }
        const relInput = sheet.body.querySelector('[data-field="cardRelations"]');
        const relations = relInput ? split(relInput.value) : undefined;
        const confInput = sheet.body.querySelector('[data-field="cardConfidence"]');
        const confidence = confInput ? confInput.value : undefined;
        await ctx.api.storySaveFactCard({
          ...(existingCard?.id ? { id: existingCard.id } : {}),
          kind: currentKind,
          name,
          aliases: split(sheet.body.querySelector('[data-field="cardAliases"]')?.value),
          triggers: split(sheet.body.querySelector('[data-field="cardTriggers"]')?.value),
          ...(relations !== undefined ? { relations } : {}),
          ...(confidence !== undefined ? { confidence } : {}),
          fields,
          fieldLocks,
          lockChangedFields: false,
          pinned: !!sheet.body.querySelector('[data-field="cardPinned"]')?.checked,
          status: sheet.body.querySelector('[data-field="cardEnded"]')?.checked ? 'retired' : 'active',
        });
        dirty = false;
        ctx.notify('事实卡片已保存');
        sheet.close();
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => (sheet.requestClose ? sheet.requestClose(null) : sheet.close()) },
    ], {
      dialogOptions: {
        beforeClose: async () => {
          if (!dirty) return true;
          return await ctx.confirm('放弃未保存的卡片修改？', '关闭后本次填写或修改的内容将不会保存。', { over: true });
        },
      },
    });
    d.body.addEventListener('input', () => { dirty = true; });
    d.body.addEventListener('change', e => {
      if (e.target.matches('[data-field="cardKind"]')) {
        dirty = true;
        currentKind = e.target.value;
        d.setContent(buildForm());
      } else if (e.target.matches('[data-field="pickParentPlace"]')) {
        const parentInput = d.body.querySelector('[data-fact-field="所属"]');
        if (parentInput && e.target.value) { parentInput.value = e.target.value; dirty = true; }
      } else if (!e.target.matches('[data-field="mergeTarget"]')) {
        dirty = true;
      }
    });
    d.body.addEventListener('click', async e => {
      const lockBtn = e.target.closest('[data-editor-field-lock]');
      if (lockBtn) {
        e.preventDefault();
        dirty = true;
        const nextLocked = lockBtn.dataset.locked !== '1';
        const fieldKey = lockBtn.dataset.editorFieldLock || '';
        lockBtn.dataset.locked = nextLocked ? '1' : '0';
        lockBtn.setAttribute('aria-pressed', nextLocked ? 'true' : 'false');
        lockBtn.classList.toggle('is-locked', nextLocked);
        lockBtn.title = nextLocked ? '已锁定，AI 整理不会覆盖（点击解锁）' : '未锁定，AI 可继续更新（点击锁定）';
        lockBtn.setAttribute('aria-label', `${fieldKey}${nextLocked ? '已锁定，点击解锁' : '未锁定，点击锁定'}`);
        lockBtn.innerHTML = icon(nextLocked ? 'lock' : 'unlock');
        return;
      }
      if (e.target.closest('[data-action="merge-card"]')) {
        const targetId = d.body.querySelector('[data-field="mergeTarget"]')?.value;
        if (!targetId) { ctx.notify('请先选择要合并进去的目标卡片', { error: true }); return; }
        await ctx.api.storyMergeFactCards(targetId, existingCard.id);
        dirty = false;
        ctx.notify('已合并卡片');
        d.close();
        refresh();
      }
    });
  }

  function openCardHistory(card) {
    const list = ctx.api.storyFactCardHistory(card.id) || [];
    const archived = Array.isArray(card.milestones) ? card.milestones : [];
    const archivedHtml = archived.length ? `<div class="story-draft-card">
      <div class="story-card-head"><strong>已归档历程（按需召回）</strong><span class="story-pill accent">${archived.length} 条</span></div>
      ${archived.map(ms => {
        const isVerifiedProse = ms.excerptSource === 'prose' || (!ms.excerptSource && ms.verified === true);
        const excerptLabel = isVerifiedProse ? '原文' : '整理说法（待核对）';
        return `<div style="padding:6px 0;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:4px">
        <div class="story-card-meta">
          <span class="story-pill">${esc(ms.field || '历程')}</span>
          ${Number.isInteger(ms.floor) ? `<span class="story-pill">第 ${ms.floor} 楼</span>` : (Number.isInteger(ms.sourceFloor) ? `<span class="story-pill">前情第 ${ms.sourceFloor} 楼</span>` : '')}
          ${ms.immutable ? '<span class="story-pill accent">只读封存</span>' : ''}
          ${ms.stale ? '<span class="story-pill">原文已变·待复核</span>' : ''}
          ${!ms.immutable && ms.confidence === 'guess' ? '<span class="story-pill">推测</span>' : ''}
          ${!ms.immutable && ms.confidence === 'claim' ? '<span class="story-pill">自述</span>' : ''}
        </div>
        <p style="margin:0;font-size:12.5px;color:var(--ink)">${esc(ms.text || '')}</p>
        ${ms.excerpt ? (Number.isInteger(ms.floor)
          ? `<button type="button" class="story-field-evidence is-clickable" data-jump-floor="${ms.floor}" data-jump-quote="${esc(ms.excerpt)}">${icon('book')}<span>${excerptLabel}：${esc(ms.excerpt)}</span></button>`
          : `<div class="story-field-evidence">${icon('book')}<span>${excerptLabel}：${esc(ms.excerpt)}</span></div>`) : ''}
      </div>`;
      }).join('')}
    </div>` : '';
    const historyHtml = list.map(entry => `<div class="story-draft-card">
      <div class="story-card-head"><strong>${esc(entry.label || entry.kind || '变更')}</strong><span class="story-pill">${esc(formatTime(entry.at))}</span></div>
      ${(entry.changes || []).map(ch => `<p style="margin:0;font-size:12.5px;color:var(--ink2)">${esc(ch.summary || ch.field || ch.op || '')}</p>`).join('')}
    </div>`).join('');
    const historySheet = openSheet(`经过 · ${card.name}`, (archivedHtml || historyHtml) ? `<div class="story-sheet-stack">${archivedHtml}${historyHtml}</div>` : '<div class="story-scene-box"><div>这张卡片还没有历史变更记录。</div></div>', [
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ], { dialogOptions: { over: true } });
    historySheet.body.addEventListener('click', e => {
      const floorBtn = e.target.closest('[data-jump-floor]');
      if (!floorBtn) return;
      openFloorExcerptDialog(Number(floorBtn.dataset.jumpFloor), String(floorBtn.dataset.jumpQuote || '').trim(), { over: true });
    });
  }

  function openConflictsDialog() {
    const renderBody = () => {
      const s = loadSnapshot();
      const list = s?.facts?.conflicts || [];
      const autoPrefer = !!s?.facts?.settings?.autoPreferNewer;
      const autoPrefRow = `<div class="story-conflict-pref"><label class="setting-row"><span><strong>以后普通变化自动按新剧情更新</strong><small>人物身份或你手动锁过的记录仍会留给你确认</small></span><input class="switch" type="checkbox" data-conflict-auto-prefer ${autoPrefer ? 'checked' : ''} aria-label="以后普通变化自动按新剧情更新"></label></div>`;
      if (!list.length) return `<div class="story-sheet-stack"><div class="story-scene-box"><div>所有记录变化都已处理完毕。</div></div>${autoPrefRow}</div>`;
      const batchBar = list.length > 1
        ? `<div class="story-conflict-batch"><button type="button" class="primary" data-conflict-batch="accept">全部按新剧情更新（${list.length}）</button><button type="button" class="secondary" data-conflict-batch="keep">全部保持原样</button></div>`
        : '';
      return `<div class="story-sheet-stack">
        <p class="story-conflict-lead">新剧情和以前记的不太一致，选你认可的那条就行。</p>
        ${batchBar}
        ${list.map(c => `<div class="story-conflict-card" data-conflict-id="${esc(c.id)}">
          <div class="story-card-head"><strong>${esc(c.name)}</strong><span class="story-pill accent">${esc(c.field)}</span></div>
          <div class="story-conflict-diff">
            <div><small>以前记的是</small>${esc(c.had || c.current || '（空）')}</div>
            <div><small>新剧情里是</small>${esc(c.says || c.proposed || '（空）')}</div>
          </div>
          <div class="story-conflict-acts">
            <button type="button" class="primary" data-conflict-choice="accept">用新剧情</button>
            <button type="button" class="secondary" data-conflict-choice="keep">保持原样</button>
          </div>
        </div>`).join('')}
        ${autoPrefRow}
      </div>`;
    };
    const d = openSheet('确认剧情记录变化', renderBody(), [
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
    d.body.addEventListener('change', async e => {
      const box = e.target.closest('[data-conflict-auto-prefer]');
      if (!box) return;
      try {
        await ctx.api.storySaveSettings({ facts: { autoPreferNewer: box.checked } });
        ctx.notify(box.checked ? '已开启：以后普通变化会自动按新剧情更新' : '已关闭自动更新，变化时会再询问你');
        refresh();
      } catch (error) { ctx.notify(error.message, { error: true }); }
    });
    d.body.addEventListener('click', async e => {
      const batchEl = e.target.closest('[data-conflict-batch]');
      if (batchEl) {
        const choice = batchEl.dataset.conflictBatch;
        if (ctx.api.storyResolveAllFactConflicts) {
          await ctx.api.storyResolveAllFactConflicts(choice);
        } else {
          for (const item of loadSnapshot()?.facts?.conflicts || []) {
            await ctx.api.storyResolveFactConflict(item.id, choice);
          }
        }
        ctx.notify(choice === 'accept' ? '已全部按新剧情更新' : '已全部保持原样');
        d.setContent(renderBody());
        refresh();
        return;
      }
      const btnEl = e.target.closest('[data-conflict-choice]');
      if (!btnEl) return;
      const id = btnEl.closest('[data-conflict-id]')?.dataset.conflictId;
      await ctx.api.storyResolveFactConflict(id, btnEl.dataset.conflictChoice);
      ctx.notify(btnEl.dataset.conflictChoice === 'accept' ? '已按新剧情更新' : '已保持原样');
      d.setContent(renderBody());
      refresh();
    });
  }

  function openFactsHistoryDialog() {
    const history = snap?.facts?.history || [];
    const triggerTitle = h => h.label || ({ deep: '深度对账', deep_manual: '深度对账', facts: '整理事实', manual: '整理事实', review: '审阅应用', user: '手动编辑', import: '旧档导入' }[h.trigger] || h.kind || '事实更新');
    openSheet('事实变化与撤回', history.length ? `<div class="story-sheet-stack">${history.slice(0, 20).map(h => {
      const resolvedCount = Array.isArray(h.resolvedConflicts) ? h.resolvedConflicts.length : 0;
      const summaryLine = [
        `涉及 ${(h.changes || []).length} 处改动`,
        resolvedCount ? `自动裁决 ${resolvedCount} 处冲突` : '',
        h.undone ? '已撤回' : '',
      ].filter(Boolean).join(' · ');
      return `<div class="story-draft-card">
        <div class="story-card-head"><strong>${esc(triggerTitle(h))}</strong><span class="story-pill">${esc(formatTime(h.at))}</span></div>
        <p style="margin:0;font-size:12.5px;color:var(--ink2)">${esc(summaryLine)}</p>
      </div>`;
    }).join('')}</div>` : '<div class="story-scene-box"><div>还没有整理历史记录。</div></div>', [
      ...(snap?.facts?.canUndo ? [{ label: '撤回上一次整理', style: 'danger', onClick: async sheet => { await ctx.api.storyUndoFacts(); ctx.notify('已撤回上一次事实整理'); sheet.close(); refresh(); } }] : []),
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
  }

  function openSettingsDialog() {
    showStorySettings({ctx,snap,openSheet,refresh,openArchiveDialog,openSavePresetDialog,openImportConfigDialog,
      openVector: () => { tab = 'vector'; render(); },
    });
  }

  function openSavePresetDialog(beforeSave, onSaved) {
    openSheet('存为新配置预设', `<div class="story-sheet-stack">
      ${field('预设名称', input('newPresetName', '', 'text', 'placeholder="例如：长篇古风全自动"'))}
      <p class="story-preset-note">保存后会将当前设置应用到使用全局配置的聊天，并保留一份具名预设。</p>
    </div>`, [
      { label: '保存预设', style: 'primary', onClick: async sheet => {
        const name = String(sheet.body.querySelector('[data-field="newPresetName"]')?.value || '').trim();
        if (!name) { ctx.notify('请填写预设名称', { error: true }); return; }
        if (typeof beforeSave === 'function' && (await beforeSave()) === false) return;
        await ctx.api.storySavePreset({ name, asGlobal: true });
        ctx.notify(`已保存预设「${name}」`);
        sheet.close();
        onSaved?.();
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ], { dialogOptions: { over: true } });
  }

  function openImportConfigDialog(onSaved) {
    openSheet('导入配置 JSON', `<div class="story-sheet-stack">
      ${field('粘贴之前导出的配置 JSON', textArea('importJson', '', 'rows="8" placeholder="{ ... }"'))}
    </div>`, [
      { label: '导入并生效', style: 'primary', onClick: async sheet => {
        const text = sheet.body.querySelector('[data-field="importJson"]')?.value || '';
        if (!await ctx.confirm('导入并替换当前剧情配置？', '导入的设置会应用到使用全局配置的聊天。已有剧情记忆会保留。', {over: true}) || !sheet.live) return;
        await ctx.api.storyImportConfig(text);
        ctx.notify('配置已导入并同步为全局配置');
        sheet.close();
        onSaved?.();
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ], { dialogOptions: { over: true } });
  }

  // ---- View Event Bindings ----

  view.on('click', '[data-action="pick-mode"]', el => {
    pickedMode = el.dataset.value || 'auto';
    render();
  });

  view.on('change', '[data-field="onboardingAutoOpen"]', async el => {
    const enabled = !!el.checked;
    try {
      await ctx.api.storySaveSettings({ autoActivateNewChats: enabled });
      if (snap) snap.autoActivateNewChats = enabled;
      ctx.notify(enabled ? '已开启：以后新开聊天将自动启用剧情记忆' : '已关闭：新开聊天保持手动启用');
    } catch (error) {
      ctx.notify(error?.message || String(error), { error: true });
    }
  });

  view.on('click', '[data-action="activate-global"]', async el => {
    await view.busy(el, async () => {
      const autoOpenEl = view.root.querySelector('[data-field="onboardingAutoOpen"]');
      const payload = autoOpenEl ? { mode: 'global', autoActivateNewChats: !!autoOpenEl.checked } : 'global';
      await ctx.api.storyActivate(payload);
      ctx.notify('已按全局通用配置开启「剧情」');
      refresh();
    });
  });

  view.on('click', '[data-action="activate"]', async el => {
    await view.busy(el, async () => {
      const autoOpenEl = view.root.querySelector('[data-field="onboardingAutoOpen"]');
      const payload = autoOpenEl ? { mode: pickedMode, autoActivateNewChats: !!autoOpenEl.checked } : pickedMode;
      await ctx.api.storyActivate(payload);
      ctx.notify(`已开启「${MODE_LABELS[pickedMode] || '剧情记忆'}」`);
      refresh();
    });
  });

  view.on('click', '[data-action="tab"]', el => {
    tab = el.dataset.value || 'overview';
    render();
  });

  view.on('click', '[data-action="more"]', async () => {
    const cap = snap?.carryCapsule;
    const capShort = cap ? [cap.summaryCount ? `${cap.summaryCount}总结` : '', cap.factCount ? `${cap.factCount}卡` : '', cap.hasJournal ? '手账' : ''].filter(Boolean).join('/') : '';
    const items = [
      ...(cap && !cap.isSameChat ? [{ key: 'apply-capsule', icon: 'import', label: '承接前情记忆胶囊', note: `来自「${cap.sourceCardName}」${capShort ? ` · ${capShort}` : ''}` }] : []),
      { key: 'import-external', icon: 'import', label: '导入外部记忆', note: '粘贴别的记忆库/世界书/表格，本地直接入库' },
      { key: 'carry-over', icon: 'branch', label: '带着记忆开启新窗口 / 跨卡', note: '本卡重开新窗，或打包带去其他角色卡' },
      { key: 'settings', icon: 'sliders', label: '模式与设置', note: '配置预设、模型拉取与全聊天通用设置' },
      { key: 'inspector', icon: 'eye', label: '提示词检查器', note: '核对世界书命中、各模块占比与上一轮原文' },
      { key: 'archive', icon: 'layers', label: '发送精简与楼层收纳', note: '省 token 与隐藏已总结楼层' },
      { key: 'disable', icon: 'stop', label: '在当前聊天停用', note: '保留数据但停止注入与后台任务', danger: true },
    ];
    const choice = await menu(ctx, '剧情 · 更多', items);
    if (choice === 'apply-capsule') openApplyCapsuleDialog();
    else if (choice === 'import-external') openImportExternalDialog();
    else if (choice === 'carry-over') openCarryOverDialog();
    else if (choice === 'settings') openSettingsDialog();
    else if (choice === 'inspector') openPromptInspector();
    else if (choice === 'archive') openArchiveDialog();
    else if (choice === 'disable') {
      if (!await ctx.confirm('在当前聊天停用「剧情」？', '停用后不再向本聊天注入提示词或自动总结，已有数据会保留。')) return;
      await ctx.api.storyDisable();
      ctx.notify('已在当前聊天停用「剧情」');
      refresh();
    }
  });

  view.on('click', '[data-action="open-apply-capsule"]', () => openApplyCapsuleDialog());
  view.on('click', '[data-action="clear-capsule"]', async () => {
    if (!await ctx.confirm('清除暂存的前情记忆胶囊？', '清除后只移除暂存包，原聊天记录不受影响。')) return;
    await ctx.api.storyClearCarryOver();
    ctx.notify('已清除前情记忆胶囊');
    refresh();
  });

  view.on('click', '[data-action="scan"]', async el => {
    await view.busy(el, async () => {
      const result = await ctx.api.storyScan();
      const { counts, sorted } = summaryRows(result);
      if (counts.all && !sorted.length) { summaryFilter = 'all'; summaryQuery = ''; }
      const matches = result.scanMatchCount;
      const rules = result.settings?.scanRules;
      if (matches === 0 && rules?.mode !== 'full') ctx.notify(`未找到匹配的摘要标签 · ${rules?.includeTags || 'bakemono'}`);
      else if (matches === 0) ctx.notify('未找到符合全文扫描规则的片段');
      else ctx.notify(Number.isInteger(matches) ? `已扫描到 ${matches} 个片段` : '已完成正文扫描');
      refresh();
    });
  });

  view.on('click', '[data-action="gen-stage"]', () => openGenerationDialog('stage'));
  view.on('click', '[data-action="gen-epic"]', () => openGenerationDialog('epic'));
  view.on('click', '[data-action="enable-auto-stage-draft"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storySaveSettings({
        automation: { enabled: true, autoSummary: true, mode: 'draft', autoCommit: false },
      });
      ctx.notify('已改为「自动生成草稿」（需审核后保存）');
      refresh();
    });
  });

  view.on('click', '[data-action="open-backfill"]', () => openBackfillDialog());
  view.on('click', '[data-action="open-drafts"]', () => openDraftsDialog());
  view.on('click', '[data-action="open-conflicts"]', () => openConflictsDialog());
  view.on('click', '[data-action="open-archive"]', () => openArchiveDialog());
  view.on('click', '[data-action="open-inspector"]', () => openPromptInspector());
  view.on('click', '[data-action="open-economy-ledger"]', () => openEconomyLedgerSheet());
  view.on('click', '[data-action="open-settings"]', () => openSettingsDialog());
  view.on('click', '[data-action="preview-section"]', el => openSectionPreview(el.dataset.key));

  view.on('click', '[data-action="apply-all-drafts"]', async el => {
    await view.busy(el, async () => {
      const res = await ctx.api.storyReviewDraft({ action: 'applyAll' });
      snap = res || loadSnapshot();
      const rv = res?.reviewResult;
      const left = rv ? rv.remainingCount : (snap?.drafts?.length || 0);
      if (left > 0 || rv?.partial) {
        ctx.notify(`已保存 ${rv?.committedCount || 0} 条，剩余 ${left} 条未通过核验（草稿已保留）`, { error: true });
      } else if ((rv?.committedCount || 0) > 0) {
        ctx.notify('已应用全部草稿');
      }
      render();
    });
  });

  view.on('click', '[data-action="queue-pause"]', async () => { await ctx.api.storyQueueAction({ action: 'pause' }); refresh(); });
  view.on('click', '[data-action="queue-resume"]', async () => { await ctx.api.storyQueueAction({ action: 'resume' }); refresh(); });

  async function openSummaryToolsMenu() {
    const s = snap || loadSnapshot();
    const missing = Number(s?.overview?.missingFloors || 0);
    const draftsCount = (s?.drafts || []).length;
    const savedCount = [
      ...(s?.summaries?.epic || []),
      ...(s?.summaries?.stage || []),
      ...(s?.summaries?.story || []),
    ].filter(r => !r.fromFloor && r.hash).length;
    const choice = await menu(ctx, '总结 · 整理', [
      { key: 'gen-stage', icon: 'layers', label: '生成阶段总结', note: '把散幕摘要整理成章节卷' },
      { key: 'gen-epic', icon: 'book', label: '生成多次 / 再总结', note: '把多卷阶段总结继续向上合并' },
      { key: 'open-backfill', icon: 'wand', label: missing > 0 ? `补写旧聊天（缺 ${missing} 楼）` : '补写旧聊天', note: '批量补齐缺失楼层的摘要' },
      { key: 'open-drafts', icon: 'edit', label: draftsCount > 0 ? `草稿与任务队列（${draftsCount}）` : '草稿与任务队列', note: '查看待审核草稿与后台队列状态' },
      { key: 'import-external', icon: 'import', label: '导入外部记忆', note: '粘贴别处记忆或世界书，本地直接入库' },
      ...(savedCount > 0 ? [{ key: 'batch-delete', icon: 'trash', label: '批量多选删除', note: '勾选多条已保存摘要，或一键选中某楼之后的全部' }] : []),
      ...(s?.canUndoSummary ? [{ key: 'undo-summary', icon: 'undo', label: '撤回上一次总结保存', note: '恢复到上一次保存前的总结状态' }] : []),
    ]);
    if (!choice) return;
    if (choice === 'gen-stage') openGenerationDialog('stage');
    else if (choice === 'gen-epic') openGenerationDialog('epic');
    else if (choice === 'open-backfill') openBackfillDialog();
    else if (choice === 'open-drafts') openDraftsDialog();
    else if (choice === 'import-external') openImportExternalDialog();
    else if (choice === 'batch-delete') {
      summaryBatchMode = true;
      summarySelected = new Set();
      render();
    }
    else if (choice === 'undo-summary') {
      await ctx.api.storyUndoSummary();
      ctx.notify('已撤回上一次总结保存');
      refresh();
    }
  }

  async function openFactCheckDialog() {
    const { diagnostic: d } = await ctx.api.storyConsolidateFacts({ inspect: true });
    if (!d || view.disposed) return;
    const recent = loadSnapshot().facts?.recent;
    const labels = {
      total: '识别到', valid: '有效', integrated: '已整理', unprocessed: '未整理', revised: '内容已修改',
      backfill: '旧楼补写', latest: '最新楼暂缓', invalid: '来源失效', task: '任务占用', draft: '草稿占用',
      empty: '正文为空', duplicate: '重复', ready: '可整理',
    };
    const stats = recent?.stats;
    const details = d.rows.map(row => '<div>' + (row.floor == null ? '楼层未知' : '第 ' + row.floor + ' 楼')
      + ' · ' + labels[row.reason] + ' · ' + esc(row.hash) + '</div>').join('');
    openSheet('整理详情', `<div class="story-sheet-stack story-fact-report">
      <strong>普通整理 · ${esc(d.message || ('当前可整理 ' + d.counts.ready + ' 条摘要'))}</strong>
      <div>批量摘要进度 · ${d.cursor >= 0 ? '第 ' + d.cursor + ' 楼' : '尚未整理'}<br>上次整理 · ${d.lastRunAt ? esc(new Date(d.lastRunAt).toLocaleString()) : '暂无'}</div>
      ${recent ? '<div>' + (recent.deep ? '最近一次深度对账' : '最近一次普通整理') + '<br>' + esc(recent.message) + (recent.briefCount ? '<br>共 ' + recent.included + ' 张，其中 ' + recent.briefCount + ' 张仅提供简表' : '')
        + (stats && recent.completed ? '<br>新增 ' + stats.added + ' · 修改 ' + stats.edited + ' · 合并 ' + stats.merged + ' · 退场 ' + stats.retired : '')
        + (recent.parse?.recovery?.length ? '<br>本地修复 · ' + esc(recent.parse.recovery.join('、')) : '')
        + (recent.quarantined ? '<br>隔离存疑 · ' + recent.quarantined + ' 项（在草稿中审核）' : '') + '</div>' : ''}
      <div class="story-fact-counts">${Object.entries(labels).map(([key, label]) => '<span>' + label + ' ' + (d.counts[key] || 0) + '</span>').join('')}</div>
      ${details ? '<details><summary>逐条查看材料</summary>' + details + '</details>' : ''}
    </div>`, [
      { label: '请求日志', onClick: sheet => { sheet.close(); ctx.open('logs', undefined, null, { returnTo: { app: 'story', label: '剧情' } }); } },
      { label: '关闭', onClick: sheet => sheet.close() },
    ]);
  }

  async function openArchiveToolsMenu() {
    const s = snap || loadSnapshot();
    const f = s?.facts || {};
    const cards = f.cards || [];
    const statusNote = f.recent
      ? `${f.recent.deep ? '深度对账' : '普通整理'} · ${f.recent.message}`
      : (f.eligibility?.message || `当前有 ${f.pendingCount || 0} 条摘要可整理`);
    const choice = await menu(ctx, '档案 · 维护', [
      { key: 'consolidate-facts', icon: 'wand', label: f.pendingCount ? `整理剧情档案（${f.pendingCount}）` : '整理剧情档案', note: statusNote },
      { key: 'new-fact', icon: 'plus', label: '新建档案卡', note: '手动添加人物、关系、物品、地点、线索或便签' },
      ...(cards.length ? [{ key: 'deep-facts', icon: 'layers', label: '全卷深度对账', note: '通盘核对阶段总结与档案卡片' }] : []),
      { key: 'open-facts-history', icon: 'undo', label: '变化与撤回', note: '查看整理历史并支持撤回上一次整理' },
      { key: 'fact-check', icon: 'eye', label: '整理详情', note: '核对摘要整理进度与逐条材料状态' },
      { key: 'open-drafts', icon: 'edit', label: '任务与草稿', note: '审阅待确认草案或查看后台队列' },
    ]);
    if (!choice) return;
    if (choice === 'consolidate-facts' || choice === 'deep-facts') {
      const { operation } = await ctx.api.storyConsolidateFacts({ deep: choice === 'deep-facts' });
      ctx.notify(operation?.message || '请查看任务与草稿', { error: operation?.status === 'failed' });
      refresh();
    } else if (choice === 'new-fact') openFactEditor(null);
    else if (choice === 'open-facts-history') openFactsHistoryDialog();
    else if (choice === 'fact-check') await openFactCheckDialog();
    else if (choice === 'open-drafts') openDraftsDialog();
  }

  function openPlannedInjectionSheet() {
    const s = snap || loadSnapshot();
    const secs = (s?.overview?.sections || []).filter(sec => sec.chars > 0);
    const totalTok = Number(s?.overview?.totalTokens || 0);
    const body = secs.length
      ? `<div class="story-sheet-stack">
          <div class="story-scene-box"><div>下一次在酒馆发送消息时，小手机预计向模型拼入以下 <strong>${secs.length}</strong> 块记忆（合计约 <strong>${totalTok.toLocaleString()} tok</strong>）。点击任一块可查看完整预览。</div></div>
          <div class="group story-track-rack">${secs.map(sec => `<button type="button" class="story-section-row" data-planned-sec="${esc(sec.key)}">
            <span class="story-section-head"><strong>${esc(sec.label)}</strong><span class="story-section-right"><span class="story-section-val">≈ ${sec.tokens.toLocaleString()} tok</span>${icon('next')}</span></span>
            <p class="story-section-preview">${esc(sec.preview || sec.text.slice(0, 96))}</p>
          </button>`).join('')}</div>
        </div>`
      : '<div class="story-scene-box"><div>当前没有预计注入的记忆内容。</div></div>';
    const d = openSheet('预计下轮注入内容', body, [
      { label: '打开提示词检查器', style: 'primary', onClick: sh => { sh.close(); openPromptInspector(); } },
      { label: '关闭', style: 'secondary', onClick: sh => sh.close() },
    ]);
    d.body.addEventListener('click', e => {
      const btnEl = e.target.closest('[data-planned-sec]');
      if (!btnEl) return;
      d.close();
      openSectionPreview(btnEl.dataset.plannedSec);
    });
  }

  function runClientLocalSearchFallback(query) {
    const cleanQ = String(query || '').trim();
    if (!cleanQ) return { query: '', hits: [], localDirectSearch: true };
    const low = cleanQ.toLowerCase();
    const s = snap || loadSnapshot();
    const out = [];
    const allSums = [...(s?.summaries?.story || []), ...(s?.summaries?.stage || []), ...(s?.summaries?.epic || [])]
      .filter(r => r && r.valid !== false);
    for (const row of allSums) {
      const meta = parseSummaryReadableMeta(row);
      const hay = `${meta.cleanTitle} ${meta.cleanBody} ${meta.location} ${meta.time} ${row.range || ''}`.toLowerCase();
      if (!hay.includes(low)) continue;
      const fl = Number.isInteger(Number(row.sourceEnd)) ? Number(row.sourceEnd) : (Number.isInteger(Number(row.sourceStart)) ? Number(row.sourceStart) : -1);
      out.push({
        id: `local:sum:${row.hash}`,
        title: meta.cleanTitle,
        messageId: fl,
        score: 0.85,
        preview: meta.excerpt.slice(0, 220),
        text: meta.cleanBody,
        summaryHash: row.hash,
        matchedKeywords: [cleanQ],
        decisionReason: '本地档案直搜（0 费用）',
        recallTier: row.kind === 'story' ? 'summary' : 'event',
        localDirectSearch: true,
      });
    }
    for (const card of (s?.facts?.cards || [])) {
      const body = Object.entries(card.fields || {}).filter(([, v]) => String(v || '').trim()).map(([k, v]) => `${k}：${v}`).join('\n');
      if (!`${card.name} ${(card.aliases || []).join(' ')} ${body}`.toLowerCase().includes(low)) continue;
      const evFl = (card.evidenceFloors || card.floors || []).map(Number).filter(n => Number.isInteger(n) && n >= 0);
      out.push({
        id: `local:card:${card.id}`,
        title: `${card.kindLabel || card.kind} · ${card.name}`,
        messageId: evFl.length ? Math.max(...evFl) : -1,
        score: 0.8,
        preview: formatSearchHitReadableText(body || card.name, { singleLine: true }).slice(0, 220),
        text: body || card.name,
        cardId: card.id,
        isFactMilestone: true,
        matchedKeywords: [cleanQ],
        decisionReason: '本地档案直搜（0 费用）',
        recallTier: 'fact',
        localDirectSearch: true,
      });
    }
    return { query: cleanQ, hits: out.slice(0, 12), localDirectSearch: true };
  }

  async function executeMemorySearch() {
    const q = String(vectorQuery || '').trim();
    if (!q) {
      vectorSearchHits = null;
      vectorSearchReport = null;
      render();
      return;
    }
    const s = snap || loadSnapshot();
    let res;
    if (s?.vector?.enabled && typeof ctx.api.storyVectorSearch === 'function') {
      res = await ctx.api.storyVectorSearch(q);
    } else if (typeof ctx.api.storyLocalSearch === 'function') {
      res = await ctx.api.storyLocalSearch(q);
    } else {
      res = runClientLocalSearchFallback(q);
    }
    vectorSearchHits = res?.hits || [];
    vectorSearchReport = res || { query: q, hits: [] };
    render();
  }

  view.on('click', '[data-action="summary-tools"]', () => openSummaryToolsMenu());
  view.on('click', '[data-action="summary-filter"]', el => { summaryFilter = el.dataset.value || 'all'; render(); });
  function searchInput(el) {
    if (el.dataset.field === 'summary-search') { summaryQuery = el.value; patchResults('summary'); }
    else if (el.dataset.field === 'fact-search') { factQuery = el.value; patchResults('facts'); }
    else if (el.dataset.field === 'vector-query') { vectorQuery = el.value; }
  }
  view.on('compositionstart', searchFields, () => { composing = true; });
  view.on('compositionend', searchFields, el => { composing = false; searchInput(el); });
  view.on('input', searchFields, (el, event) => { if (!composing && !event.isComposing) searchInput(el); });
  view.on('focusout', searchFields, () => {
    composing = false;
    if (refreshWaiting) ctx.win.setTimeout(() => {
      if (refreshWaiting && !view.disposed && !ctx.doc.activeElement?.matches(searchFields)) render();
    });
  });
  function collectBranchSelectableHashes(s, targetHash) {
    if (summaryFilter !== 'all') return [targetHash];
    const tree = buildSummaryTree(s?.summaries || {}, { order: summaryOrder });
    const out = [];
    const collect = node => {
      if (!node?.row?.fromFloor && node?.row?.hash) out.push(node.row.hash);
      for (const ch of node?.children || []) collect(ch);
    };
    const find = nodes => {
      for (const n of nodes || []) {
        if (n.row?.hash === targetHash) { collect(n); return true; }
        if (find(n.children)) return true;
      }
      return false;
    };
    find(tree.roots);
    return out.length ? out : [targetHash];
  }

  function selectSummariesAfterFloor(s, floorNum) {
    const picked = new Set(summarySelected);
    const tree = buildSummaryTree(s?.summaries || {}, { order: summaryOrder });
    const rowAfter = row => {
      if (!row || row.fromFloor || !row.hash) return false;
      const end = Math.max(Number(row.sourceEnd ?? -1), Number(row.sourceStart ?? -1));
      return Number.isFinite(end) && end > floorNum;
    };
    const walk = node => {
      const children = node.children || [];
      let allKidsAfter = true;
      for (const ch of children) {
        if (!walk(ch)) allKidsAfter = false;
      }
      const selfAfter = rowAfter(node.row) && (children.length === 0 || allKidsAfter);
      if (selfAfter && !node.row.fromFloor && node.row.hash) picked.add(node.row.hash);
      return children.length > 0 ? (allKidsAfter && rowAfter(node.row)) : rowAfter(node.row);
    };
    for (const root of tree.roots || []) walk(root);
    return picked;
  }

  view.on('click', '[data-action="open-summary"]', (el, e) => {
    if (el.closest('summary')) { e?.preventDefault?.(); e?.stopPropagation?.(); }
    if (summaryBatchMode) {
      if (el.dataset.selectable !== '1') {
        ctx.notify('正文内嵌标签摘要不能在此删除，请回原楼层清理');
        return;
      }
      const hash = el.dataset.hash;
      const s = loadSnapshot();
      const groupHashes = collectBranchSelectableHashes(s, hash);
      const shouldAdd = !summarySelected.has(hash);
      for (const h of groupHashes) {
        if (shouldAdd) summarySelected.add(h);
        else summarySelected.delete(h);
      }
      render();
      return;
    }
    openSummaryDetail(el.dataset.hash);
  });
  view.on('click', '[data-action="summary-batch-all"]', () => {
    const s = loadSnapshot();
    const { sorted } = summaryRows(s);
    for (const r of sorted) if (!r.fromFloor && r.hash) summarySelected.add(r.hash);
    render();
  });
  view.on('click', '[data-action="summary-batch-invert"]', () => {
    const s = loadSnapshot();
    const { sorted } = summaryRows(s);
    for (const r of sorted) {
      if (r.fromFloor || !r.hash) continue;
      if (summarySelected.has(r.hash)) summarySelected.delete(r.hash);
      else summarySelected.add(r.hash);
    }
    render();
  });
  view.on('click', '[data-action="summary-batch-after"]', () => {
    const s = loadSnapshot();
    const total = Number(s?.overview?.totalFloors || 0);
    openSheet('选中某楼之后的摘要', `<div class="story-sheet-stack">
      <p class="hint">输入楼层号 N，自动勾选结束楼层大于 N 的已保存摘要（父级总结只有在整个子树都在 N 楼之后时才会被勾选）。</p>
      ${field('保留到第几楼（不含该楼之后）', input('batchAfterFloor', '', 'number', `min="0" max="${Math.max(0, total)}" step="1" placeholder="例如：340"`))}
    </div>`, [
      { label: '勾选', style: 'primary', onClick: dlg => {
        const raw = String(dlg.body.querySelector('[data-field="batchAfterFloor"]')?.value ?? '').trim();
        const n = Number(raw);
        if (raw === '' || !Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
          ctx.notify('请填写有效的非负整数楼层号', { error: true });
          return;
        }
        const before = summarySelected.size;
        summarySelected = selectSummariesAfterFloor(loadSnapshot(), n);
        dlg.close();
        render();
        ctx.notify(`已选中 ${summarySelected.size} 条（新增 ${Math.max(0, summarySelected.size - before)} 条）`);
      } },
      { label: '取消', style: 'secondary', onClick: dlg => dlg.close() },
    ]);
  });
  view.on('click', '[data-action="summary-batch-done"]', () => {
    summaryBatchMode = false;
    summarySelected = new Set();
    render();
  });
  view.on('click', '[data-action="summary-batch-delete"]', async el => {
    const hashes = [...summarySelected];
    if (!hashes.length) return;
    if (!await ctx.confirm(`删除选中的 ${hashes.length} 条已保存摘要？`, '删除后会更新摘要树和注入内容（不会删除聊天正文），删除后也可通过「撤回上一次总结保存」或提示撤回。', { over: true })) return;
    await view.busy(el, async () => {
      const res = await ctx.api.storyDeleteSummary({ hashes });
      const br = res?.batchResult || {};
      const deletedCount = Number(br.deleted ?? hashes.length);
      const skippedCount = Array.isArray(br.skippedDependents) ? br.skippedDependents.length : 0;
      if (skippedCount > 0) {
        summarySelected = new Set(br.skippedDependents.map(x => x.hash));
        ctx.notify(`已删除 ${deletedCount} 条摘要；${skippedCount} 条仍被未选中的上层总结引用，已保留勾选`);
      } else {
        summaryBatchMode = false;
        summarySelected = new Set();
        ctx.notify(`已批量删除 ${deletedCount} 条摘要`);
      }
      refresh();
    });
  });
  view.on('click', '[data-action="undo-summary"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyUndoSummary();
      ctx.notify('已撤回上一次总结保存');
      refresh();
    });
  });

  view.on('click', '[data-action="archive-tools"]', () => openArchiveToolsMenu());
  view.on('click', '[data-action="fact-kind"]', el => { factKind = el.dataset.value || 'all'; render(); });
  view.on('click', '[data-action="place-view-toggle"]', () => { placeViewMode = placeViewMode === 'tree' ? 'flat' : 'tree'; render(); });
  view.on('click', '[data-action="new-fact"]', () => openFactEditor(null));
  view.on('click', '[data-action="new-child-place"]', (el, e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    openFactEditor(null, { kind: 'place', parentPath: el.dataset.parentPath || '' });
  });
  view.on('click', '[data-action="create-virtual-place"]', (el, e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    openFactEditor(null, { kind: 'place', name: el.dataset.placeName || '', parentPath: el.dataset.parentPath || '' });
  });
  view.on('click', '[data-action="open-fact"]', (el, e) => {
    if (el.closest('summary')) { e?.preventDefault?.(); e?.stopPropagation?.(); }
    const card = (snap?.facts?.cards || []).find(c => c.id === el.dataset.id);
    if (card) openFactPreview(card);
  });

  // ---- Person Archive V3 Full Subpage Interactions ----
  view.on('click', '[data-v3-full-back]', () => { view.back(); });
  view.on('click', '[data-v3-back-to-list]', async () => {
    if (personArchive?.editingField && !(await discardInlineEdit('v3', personArchive.editingField))) return;
    if (!personArchive) return;
    const prevId = personArchive.cardId || '';
    personArchive = null;
    lastPersonArchiveScopedHashes = [];
    personArchivePendingRestore = null;
    render();
    if (prevId) {
      nextFrame(() => {
        const el = view.root.querySelector(`[data-action="open-fact"][data-id="${cssEsc(prevId)}"]`);
        if (el) el.focus({ preventScroll: true });
      });
    }
  });
  view.on('click', '[data-v3-card-more]', async () => {
    if (!personArchive) return;
    const card = (snap?.facts?.cards || []).find(c => c.id === personArchive.cardId);
    if (!card) return;
    await openCardActionsMenu(card, {
      over: false,
      onAfterDelete: () => {
        personArchive = null;
        lastPersonArchiveScopedHashes = [];
      },
      onAfterChange: () => {
        if (personArchive) {
          personArchivePendingRestore = { scrollTop: view.root.scrollTop };
          render();
        }
      },
    });
  });
  view.on('click', '[data-v3-tab]', async el => {
    if (!personArchive) return;
    const nextTab = el.dataset.v3Tab || 'timeline';
    if (nextTab === personArchive.tab) return;
    if (personArchive.editingField && !(await discardInlineEdit('v3', personArchive.editingField))) return;
    if (!personArchive) return;
    personArchive.tab = nextTab;
    personArchive.editingField = null;
    personArchivePendingRestore = {
      scrollTop: Math.min(view.root.scrollTop, 160),
      focusSelector: `[data-v3-tab="${cssEsc(nextTab)}"]`,
    };
    render();
  });
  view.on('click', '[data-v3-role-filter]', el => {
    if (!personArchive) return;
    const label = el.dataset.v3RoleFilter || '';
    personArchive.favOnly = false;
    personArchive.roleFilter = label;
    personArchive.pageSize = 20;
    personArchivePendingRestore = {
      scrollTop: view.root.scrollTop,
      focusSelector: `[data-v3-role-filter="${cssEsc(label)}"]`,
    };
    render();
  });
  view.on('click', '[data-v3-toggle-fav]', () => {
    if (!personArchive) return;
    personArchive.favOnly = !personArchive.favOnly;
    personArchive.pageSize = 20;
    personArchivePendingRestore = {
      scrollTop: view.root.scrollTop,
      focusSelector: '[data-v3-toggle-fav]',
    };
    render();
  });
  view.on('click', '[data-v3-toggle-sort]', () => {
    if (!personArchive) return;
    personArchive.sortAsc = !personArchive.sortAsc;
    personArchivePendingRestore = {
      scrollTop: view.root.scrollTop,
      focusSelector: '[data-v3-toggle-sort]',
    };
    render();
  });
  view.on('click', '[data-v3-load-more]', () => {
    if (!personArchive) return;
    personArchive.pageSize = Math.max(20, Number(personArchive.pageSize || 20)) + 20;
    personArchivePendingRestore = { scrollTop: view.root.scrollTop };
    render();
  });
  view.on('click', '[data-v3-toggle-mark]', async (el, e) => {
    e?.stopPropagation?.();
    if (!personArchive) return;
    const targetHash = el.dataset.v3ToggleMark;
    const all = [...(snap?.summaries?.story || []), ...(snap?.summaries?.stage || []), ...(snap?.summaries?.epic || [])];
    const row = all.find(r => r && r.hash === targetHash);
    if (!row) return;
    const curScroll = view.root.scrollTop;
    await toggleBookmarkForSummaryRow(row);
    personArchivePendingRestore = {
      scrollTop: curScroll,
      focusSelector: `[data-v3-toggle-mark="${cssEsc(targetHash)}"]`,
    };
    render();
  });
  view.on('click', '[data-v3-open-scene]', async el => {
    if (!personArchive) return;
    if (personArchive.editingField && !(await discardInlineEdit('v3', personArchive.editingField))) return;
    if (!personArchive) return;
    const targetHash = el.dataset.v3OpenScene;
    if (!targetHash) return;
    const card = (snap?.facts?.cards || []).find(c => c.id === personArchive.cardId);
    const dossier = card ? loadCardDossier(card) : null;
    const matchedSc = (dossier?.allPersonScenes || []).find(x => x.summaryHash === targetHash);
    const scoped = lastPersonArchiveScopedHashes.length
      ? [...lastPersonArchiveScopedHashes]
      : (dossier?.allPersonScenes || []).map(x => x.summaryHash).filter(Boolean);
    const savedState = {
      kind: 'person-full',
      cardId: personArchive.cardId,
      title: card?.name || '人物档案',
      tab: personArchive.tab,
      roleFilter: personArchive.roleFilter,
      favOnly: personArchive.favOnly,
      sortAsc: personArchive.sortAsc,
      pageSize: personArchive.pageSize,
      openedFromPeek: personArchive.openedFromPeek,
      parentBackStack: personArchive.backStack,
      scrollTop: view.root.scrollTop,
      focusSelector: `[data-v3-open-scene="${cssEsc(targetHash)}"]`,
    };
    openSummaryDetail(targetHash, {
      backStack: [savedState],
      personContext: card ? { cardId: card.id, name: card.name, roleTag: matchedSc?.roleTag || '' } : null,
      scopedHashes: scoped,
    });
  });
  view.on('click', '[data-v3-open-link]', async el => {
    if (!personArchive) return;
    if (personArchive.editingField && !(await discardInlineEdit('v3', personArchive.editingField))) return;
    if (!personArchive) return;
    const targetId = el.dataset.v3OpenLink;
    if (!targetId) return;
    const target = (snap?.facts?.cards || []).find(c => c.id === targetId);
    if (!target) return;
    const curCard = (snap?.facts?.cards || []).find(c => c.id === personArchive.cardId);
    const savedState = {
      kind: 'person-full',
      cardId: personArchive.cardId,
      title: curCard?.name || '人物档案',
      tab: personArchive.tab,
      roleFilter: personArchive.roleFilter,
      favOnly: personArchive.favOnly,
      sortAsc: personArchive.sortAsc,
      pageSize: personArchive.pageSize,
      openedFromPeek: personArchive.openedFromPeek,
      parentBackStack: personArchive.backStack,
      scrollTop: view.root.scrollTop,
      focusSelector: `[data-v3-open-link="${cssEsc(targetId)}"]`,
    };
    if (target.kind === 'person') {
      if (target.id === personArchive.cardId) return;
      openPersonFull(target, { backStack: [savedState] });
    } else {
      openFactPreview(target, { backStack: [savedState] });
    }
  });
  const getInlineEditInfo = mode => {
    const inputEl = view.root.querySelector(`[data-${mode}-edit-input]`);
    const lockBtn = view.root.querySelector(`[data-${mode}-lock-toggle]`);
    const acts = view.root.querySelector(`[data-${mode}-edit-acts]`);
    const textChanged = Boolean(inputEl) && String(inputEl.value ?? '').trim() !== String(inputEl.dataset.origVal ?? '').trim();
    const origLocked = lockBtn ? lockBtn.dataset.origLocked === '1' : false;
    const curLocked = lockBtn ? lockBtn.dataset.locked === '1' : false;
    const lockChanged = Boolean(lockBtn) && curLocked !== origLocked;
    return {
      inputEl,
      lockBtn,
      acts,
      textChanged,
      lockChanged,
      origLocked,
      curLocked,
      dirty: textChanged || lockChanged,
    };
  };
  const syncInlineEditDirty = mode => {
    const info = getInlineEditInfo(mode);
    if (info.acts) info.acts.hidden = !info.dirty;
    return info.dirty;
  };
  const toggleInlineLockBtn = (el, mode) => {
    const nextLocked = el.dataset.locked !== '1';
    el.dataset.locked = nextLocked ? '1' : '0';
    el.setAttribute('aria-pressed', nextLocked ? 'true' : 'false');
    el.classList.toggle('is-locked', nextLocked);
    el.title = nextLocked ? '已锁定，AI 整理不会覆盖（点击解锁）' : '未锁定，AI 可继续更新（点击锁定）';
    el.setAttribute('aria-label', nextLocked ? '已锁定，点击解锁' : '未锁定，点击锁定');
    el.innerHTML = icon(nextLocked ? 'lock' : 'unlock');
    syncInlineEditDirty(mode);
  };
  const inlineSaveToast = (fieldKey, { textChanged, lockChanged, actualLocked }) => {
    if (textChanged && lockChanged) return actualLocked ? `已保存并锁定「${fieldKey}」` : `已保存并解锁「${fieldKey}」`;
    if (textChanged) return `已保存「${fieldKey}」`;
    if (lockChanged) return actualLocked ? `已锁定「${fieldKey}」` : `已解锁「${fieldKey}」`;
    return `「${fieldKey}」未改动`;
  };
  const closeInlineEditIfClean = () => {
    if (personArchive?.editingField) {
      if (!getInlineEditInfo('v3').dirty) {
        personArchive.editingField = null;
        personArchivePendingRestore = { scrollTop: view.root.scrollTop };
        render();
        return true;
      }
    }
    if (entityArchive?.editingField) {
      if (!getInlineEditInfo('ent').dirty) {
        entityArchive.editingField = null;
        entityArchivePendingRestore = { scrollTop: view.root.scrollTop };
        render();
        return true;
      }
    }
    return false;
  };

  view.on('click', '[data-v3-quick-edit]', async (el, e) => {
    e?.stopPropagation?.();
    if (!personArchive) return;
    const nextField = el.dataset.v3QuickEdit || null;
    if (personArchive.editingField && personArchive.editingField !== nextField && !(await discardInlineEdit('v3', personArchive.editingField))) return;
    if (!personArchive) return;
    personArchive.editingField = nextField;
    personArchivePendingRestore = {
      scrollTop: view.root.scrollTop,
      focusSelector: '[data-v3-edit-input]',
    };
    render();
  });
  view.on('keydown', '[data-v3-quick-edit]', (el, e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.click();
    }
  });
  view.on('input', '[data-v3-edit-input]', () => {
    syncInlineEditDirty('v3');
  });
  view.on('mousedown', '[data-v3-lock-toggle]', (el, e) => {
    e?.preventDefault?.();
  });
  view.on('click', '[data-v3-lock-toggle]', (el, e) => {
    e?.stopPropagation?.();
    if (!personArchive) return;
    toggleInlineLockBtn(el, 'v3');
  });
  view.on('focusout', '[data-v3-edit-input],[data-v3-lock-toggle]', () => {
    if (getInlineEditInfo('v3').dirty) return;
    ctx.win.setTimeout(() => {
      if (!personArchive?.editingField) return;
      const scope = view.root.querySelector('[data-inline-edit-scope]');
      if (scope && scope.contains(ctx.doc.activeElement)) return;
      closeInlineEditIfClean();
    }, 0);
  });
  view.on('click', '[data-v3-edit-cancel]', el => {
    if (!personArchive) return;
    discardInlineEdit('v3', el.dataset.v3EditCancel || personArchive.editingField || '');
  });
  view.on('keydown', '[data-v3-edit-input],[data-v3-lock-toggle]', (el, e) => {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if (e.key === 'Escape' && personArchive?.editingField) {
      e.preventDefault();
      e.stopPropagation();
      discardInlineEdit('v3', personArchive.editingField);
    }
  });
  view.on('click', '[data-v3-edit-save]', async el => {
    if (!personArchive) return;
    const fieldKey = el.dataset.v3EditSave;
    const card = (snap?.facts?.cards || []).find(c => c.id === personArchive.cardId);
    if (!card || !fieldKey) return;
    const info = getInlineEditInfo('v3');
    const nextVal = String(info.inputEl?.value ?? '');
    const curScroll = view.root.scrollTop;
    if (!info.dirty) {
      personArchive.editingField = null;
      ctx.notify(`「${fieldKey}」未改动`);
      personArchivePendingRestore = {
        scrollTop: curScroll,
        focusSelector: `[data-v3-quick-edit="${cssEsc(fieldKey)}"]`,
      };
      render();
      return;
    }
    el.disabled = true;
    try {
      const actualLocked = Boolean(nextVal.trim()) && info.curLocked;
      // Single-field patch: NEVER auto-locks edited text unless the lock toggle is on.
      await ctx.api.storySaveFactCard({
        id: card.id,
        ...(info.textChanged ? { fields: { [fieldKey]: nextVal } } : {}),
        fieldLocks: { [fieldKey]: info.curLocked },
        lockChangedFields: false,
      });
      loadSnapshot();
      personArchive.editingField = null;
      ctx.notify(inlineSaveToast(fieldKey, { textChanged: info.textChanged, lockChanged: info.lockChanged, actualLocked }));
      personArchivePendingRestore = {
        scrollTop: curScroll,
        focusSelector: `[data-v3-quick-edit="${cssEsc(fieldKey)}"]`,
      };
      render();
    } catch (error) {
      el.disabled = false;
      ctx.notify(error?.message || `保存「${fieldKey}」失败，请重试`, { error: true });
    }
  });
  view.on('click', '[data-v3-jump-floor]', el => {
    const fl = Number(el.dataset.v3JumpFloor);
    if (Number.isInteger(fl)) openFloorExcerptDialog(fl, String(el.dataset.v3JumpQuote || '').trim(), { over: false });
  });
  view.on('click', '[data-v3-open-journal]', () => {
    if (typeof ctx.open === 'function') ctx.open('journal');
  });

  // ---- Non-Person Entity Archive Full Subpage Interactions ----
  view.on('click', '[data-ent-full-back]', () => { view.back(); });
  view.on('click', '[data-ent-card-more]', async () => {
    if (!entityArchive) return;
    const card = (snap?.facts?.cards || []).find(c => c.id === entityArchive.cardId);
    if (!card) return;
    await openCardActionsMenu(card, {
      over: false,
      onAfterDelete: () => {
        entityArchive = null;
        entityArchivePendingRestore = null;
      },
      onAfterChange: () => {
        if (entityArchive) {
          entityArchivePendingRestore = { scrollTop: view.root.scrollTop };
          render();
        }
      },
    });
  });
  view.on('click', '[data-ent-tab]', async el => {
    if (!entityArchive) return;
    const nextTab = el.dataset.entTab || 'info';
    if (nextTab === entityArchive.tab) return;
    if (entityArchive.editingField && !(await discardInlineEdit('ent', entityArchive.editingField))) return;
    if (!entityArchive) return;
    entityArchive.tab = nextTab;
    entityArchive.editingField = null;
    entityArchivePendingRestore = {
      scrollTop: Math.min(view.root.scrollTop, 160),
      focusSelector: `[data-ent-tab="${cssEsc(nextTab)}"]`,
    };
    render();
  });
  view.on('click', '[data-ent-expand-events]', () => {
    if (!entityArchive) return;
    entityArchive.placeEventsExpanded = true;
    entityArchivePendingRestore = { scrollTop: view.root.scrollTop };
    render();
  });
  view.on('click', '[data-ent-open-scene]', async el => {
    if (!entityArchive) return;
    if (entityArchive.editingField && !(await discardInlineEdit('ent', entityArchive.editingField))) return;
    if (!entityArchive) return;
    const targetHash = el.dataset.entOpenScene;
    if (!targetHash) return;
    const card = (snap?.facts?.cards || []).find(c => c.id === entityArchive.cardId);
    const savedState = {
      kind: 'entity-full',
      cardId: entityArchive.cardId,
      title: card?.name || '故事档案',
      tab: entityArchive.tab,
      placeEventsExpanded: entityArchive.placeEventsExpanded,
      parentBackStack: entityArchive.backStack,
      scrollTop: view.root.scrollTop,
      focusSelector: `[data-ent-open-scene="${cssEsc(targetHash)}"]`,
    };
    openSummaryDetail(targetHash, { backStack: [savedState] });
  });
  view.on('click', '[data-ent-jump-card]', async el => {
    if (!entityArchive) return;
    if (entityArchive.editingField && !(await discardInlineEdit('ent', entityArchive.editingField))) return;
    if (!entityArchive) return;
    const targetId = el.dataset.entJumpCard;
    if (!targetId || targetId === entityArchive.cardId) return;
    const target = (snap?.facts?.cards || []).find(c => c.id === targetId);
    if (!target) return;
    const curCard = (snap?.facts?.cards || []).find(c => c.id === entityArchive.cardId);
    const savedState = {
      kind: 'entity-full',
      cardId: entityArchive.cardId,
      title: curCard?.name || '故事档案',
      tab: entityArchive.tab,
      placeEventsExpanded: entityArchive.placeEventsExpanded,
      parentBackStack: entityArchive.backStack,
      scrollTop: view.root.scrollTop,
      focusSelector: `[data-ent-jump-card="${cssEsc(targetId)}"]`,
    };
    openFactPreview(target, { backStack: [savedState] });
  });
  view.on('click', '[data-ent-quick-edit]', async (el, e) => {
    e?.stopPropagation?.();
    if (!entityArchive) return;
    const nextField = el.dataset.entQuickEdit || null;
    if (entityArchive.editingField && entityArchive.editingField !== nextField && !(await discardInlineEdit('ent', entityArchive.editingField))) return;
    if (!entityArchive) return;
    entityArchive.editingField = nextField;
    entityArchivePendingRestore = {
      scrollTop: view.root.scrollTop,
      focusSelector: '[data-ent-edit-input]',
    };
    render();
  });
  view.on('keydown', '[data-ent-quick-edit]', (el, e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.click();
    }
  });
  view.on('input', '[data-ent-edit-input]', () => {
    syncInlineEditDirty('ent');
  });
  view.on('mousedown', '[data-ent-lock-toggle]', (el, e) => {
    e?.preventDefault?.();
  });
  view.on('click', '[data-ent-lock-toggle]', (el, e) => {
    e?.stopPropagation?.();
    if (!entityArchive) return;
    toggleInlineLockBtn(el, 'ent');
  });
  view.on('focusout', '[data-ent-edit-input],[data-ent-lock-toggle]', () => {
    if (getInlineEditInfo('ent').dirty) return;
    ctx.win.setTimeout(() => {
      if (!entityArchive?.editingField) return;
      const scope = view.root.querySelector('[data-inline-edit-scope]');
      if (scope && scope.contains(ctx.doc.activeElement)) return;
      closeInlineEditIfClean();
    }, 0);
  });
  view.root.addEventListener('click', e => {
    if (!personArchive?.editingField && !entityArchive?.editingField) return;
    if (e.target.closest?.('[data-inline-edit-scope],[data-inline-edit-box],[data-v3-quick-edit],[data-ent-quick-edit]')) return;
    closeInlineEditIfClean();
  });
  view.on('click', '[data-ent-edit-cancel]', el => {
    if (!entityArchive) return;
    discardInlineEdit('ent', el.dataset.entEditCancel || entityArchive.editingField || '');
  });
  view.on('keydown', '[data-ent-edit-input],[data-ent-lock-toggle]', (el, e) => {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if (e.key === 'Escape' && entityArchive?.editingField) {
      e.preventDefault();
      e.stopPropagation();
      discardInlineEdit('ent', entityArchive.editingField);
    }
  });
  view.on('click', '[data-ent-edit-save]', async el => {
    if (!entityArchive) return;
    const fieldKey = el.dataset.entEditSave;
    const card = (snap?.facts?.cards || []).find(c => c.id === entityArchive.cardId);
    if (!card || !fieldKey) return;
    const info = getInlineEditInfo('ent');
    const nextVal = String(info.inputEl?.value ?? '');
    const curScroll = view.root.scrollTop;
    if (!info.dirty) {
      entityArchive.editingField = null;
      ctx.notify(`「${fieldKey}」未改动`);
      entityArchivePendingRestore = {
        scrollTop: curScroll,
        focusSelector: `[data-ent-quick-edit="${cssEsc(fieldKey)}"]`,
      };
      render();
      return;
    }
    el.disabled = true;
    try {
      const actualLocked = Boolean(nextVal.trim()) && info.curLocked;
      await ctx.api.storySaveFactCard({
        id: card.id,
        ...(info.textChanged ? { fields: { [fieldKey]: nextVal } } : {}),
        fieldLocks: { [fieldKey]: info.curLocked },
        lockChangedFields: false,
      });
      loadSnapshot();
      entityArchive.editingField = null;
      ctx.notify(inlineSaveToast(fieldKey, { textChanged: info.textChanged, lockChanged: info.lockChanged, actualLocked }));
      entityArchivePendingRestore = {
        scrollTop: curScroll,
        focusSelector: `[data-ent-quick-edit="${cssEsc(fieldKey)}"]`,
      };
      render();
    } catch (error) {
      el.disabled = false;
      ctx.notify(error?.message || `保存「${fieldKey}」失败，请重试`, { error: true });
    }
  });
  view.on('click', '[data-ent-jump-floor]', el => {
    const fl = Number(el.dataset.entJumpFloor);
    if (Number.isInteger(fl)) openFloorExcerptDialog(fl, String(el.dataset.entJumpQuote || '').trim(), { over: false });
  });
  view.on('click', '[data-action="open-facts-history"]', () => openFactsHistoryDialog());
  view.on('click', '[data-action="fact-check"]', async el => {
    await view.busy(el, () => openFactCheckDialog());
  });
  for (const action of ['consolidate-facts','deep-facts']) {
    view.on('click', '[data-action="' + action + '"]', async el => {
      await view.busy(el, async () => {
        const {operation} = await ctx.api.storyConsolidateFacts({deep:action === 'deep-facts'});
        ctx.notify(operation?.message || '请查看任务与草稿', {error:operation?.status === 'failed'});
        refresh();
      });
    });
  }

  view.on('click', '[data-action="open-planned-injection"]', () => openPlannedInjectionSheet());
  view.on('toggle', '[data-pro-diag]', el => { proDiagOpen = !!el.open; });

  view.on('change', '[data-field="vector-enabled"]', async el => {
    const enabled = !!el.checked;
    await ctx.api.storySaveSettings({ vector: { enabled } });
    ctx.notify(enabled ? '已开启自动联想旧剧情' : '已关闭自动联想（下方仍可本地直搜）');
    refresh();
  });

  view.on('click', '[data-action="vector-index"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyVectorIndex({ rebuild: false });
      vectorSearchHits = vectorSearchReport = null;
      ctx.notify('向量索引已更新');
      refresh();
    });
  });
  view.on('click', '[data-action="vector-rebuild"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyVectorIndex({ rebuild: true });
      vectorSearchHits = vectorSearchReport = null;
      ctx.notify('向量索引已重建');
      refresh();
    });
  });
  view.on('click', '[data-action="vector-rebuild-hierarchy"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyVectorIndex({ rebuild: true, hierarchyOnly: true });
      vectorSearchHits = vectorSearchReport = null;
      ctx.notify('目录索引已安全重建');
      refresh();
    });
  });
  view.on('click', '[data-action="vector-export-diag"]', () => {
    const currentSnap = loadSnapshot();
    const buildJson = sheet => {
      const includePrivateProse = !!sheet.body.querySelector('[data-field="diagIncludeProse"]')?.checked;
      return JSON.stringify(buildLocalDiagnosticReport({ snapshot: currentSnap, includePrivateProse }), null, 2);
    };
    openSheet('导出本地诊断报告', `<div class="story-sheet-stack">
      <p style="margin:0;font-size:13px;color:var(--ink2);line-height:1.5">报告仅在你的设备上本地生成 JSON，<strong>绝不自动上传</strong>。API 密钥、授权头、接口地址与敏感凭据在任何情况下都会被自动移除。</p>
      <div class="group">${toggle('diagIncludeProse', '包含正文、查询句与最终注入原文（默认脱敏）', false, '默认仅导出意图、需求等级、通道贡献、预算与分段耗时；勾选后才会附带具体剧情正文。')}</div>
    </div>`, [
      {
        label: '下载 JSON 报告',
        style: 'primary',
        onClick: async sheet => {
          const text = buildJson(sheet);
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          await saveFile(ctx.doc, new ctx.win.Blob([text], { type: 'application/json' }), `ST-iPhonie-剧情诊断-${stamp}.json`);
          ctx.notify('诊断报告已保存到本地');
          sheet.close();
        },
      },
      {
        label: '复制 JSON',
        style: 'secondary',
        onClick: async sheet => {
          const text = buildJson(sheet);
          if (!await copyText(ctx.win, text)) throw Error('复制失败');
          ctx.notify('诊断 JSON 已复制');
          sheet.close();
        },
      },
      { label: '取消', onClick: sheet => sheet.close() },
    ]);
  });
  view.on('keydown', '[data-field="vector-query"]', async (el, e) => {
    if (e.key === 'Enter' && !composing && !e.isComposing) {
      e.preventDefault();
      await executeMemorySearch();
    }
  });
  view.on('click', '[data-action="vector-search"]', async el => {
    await view.busy(el, () => executeMemorySearch());
  });
  view.on('click', '[data-action="vector-clear-search"]', () => { vectorSearchHits = null; vectorSearchReport = null; render(); });
  view.on('click', '[data-action="open-hit"]', el => {
    const list = vectorSearchHits !== null ? vectorSearchHits : (snap?.vector?.lastRecallHits || []);
    const hit = list[Number(el.dataset.index)];
    if (!hit) return;
    const cleanTitle = formatSearchHitReadableText(hit.title || `楼层 #${hit.messageId}`, { singleLine: true }) || `楼层 #${hit.messageId}`;
    const cleanMain = formatSearchHitReadableText(hit.text || hit.preview || '');
    const cleanCompanion = hit.companionSummary ? formatSearchHitReadableText(hit.companionSummary) : '';
    const reasonText = buildHumanHitReason(hit);
    const linkedSummary = hit.summaryHash
      ? [...(snap?.summaries?.story || []), ...(snap?.summaries?.stage || []), ...(snap?.summaries?.epic || [])].find(r => r.hash === hit.summaryHash)
      : (Number.isInteger(Number(hit.messageId)) && Number(hit.messageId) >= 0 ? findSummaryByFloor(Number(hit.messageId)) : null);
    const linkedCard = hit.cardId ? (snap?.facts?.cards || []).find(c => c.id === hit.cardId) : null;
    const hasFloor = Number.isInteger(Number(hit.messageId)) && Number(hit.messageId) >= 0 && typeof ctx.api.storyGetFloor === 'function';
    const breakdownHtml = renderHitBreakdown(hit);
    const hierDetailHtml = renderHierarchyPath(hit, { detail: true });
    const graphDetailHtml = renderGraphPath(hit, { detail: true });
    const hasProMeta = Boolean(breakdownHtml || hierDetailHtml || graphDetailHtml || hit.decisionReason || hit.score);

    const actions = [];
    if (linkedCard) {
      actions.push({ label: '打开档案卡', style: 'primary', onClick: sh => { sh.close(); openFactPreview(linkedCard); } });
    } else if (linkedSummary) {
      actions.push({ label: '查看该幕总结', style: 'primary', onClick: sh => { sh.close(); openSummaryDetail(linkedSummary.hash); } });
    }
    if (hasFloor) {
      actions.push({ label: `第 ${hit.messageId} 楼原文`, style: actions.length ? 'secondary' : 'primary', onClick: () => openFloorExcerptDialog(Number(hit.messageId), '', { over: true }) });
    }
    actions.push({ label: '复制', style: 'secondary', onClick: async () => { await copyText(ctx.win, cleanMain); ctx.notify('已复制'); } });

    openSheet(cleanTitle, `<div class="story-sheet-stack">
      <div class="story-card-meta">
        <span class="story-pill accent">${esc(recallLabel(hit))}</span>
        ${hit.temporalTag ? `<span class="story-pill">${esc(hit.temporalTag)}</span>` : ''}
        ${Number.isInteger(Number(hit.messageId)) && Number(hit.messageId) >= 0 ? `<span class="story-frame-code">第 ${hit.messageId} 楼</span>` : ''}
      </div>
      ${reasonText ? `<span class="story-hit-reason">${icon('star')}<span>${esc(reasonText)}</span></span>` : ''}
      ${hit.temporalNote ? `<div class="story-scene-box"><strong>状态说明</strong>：${esc(hit.temporalNote)}</div>` : ''}
      <strong>${esc(recallLabel(hit))}${hit.budgetFallbackFromFull ? ' · 正文超出预算' : ''}</strong>
      <pre class="story-code-box">${esc(cleanMain)}</pre>
      ${cleanCompanion ? `<strong>同楼摘要 · 仅供对照</strong><pre class="story-code-box">${esc(cleanCompanion)}</pre>` : ''}
      ${hasProMeta ? `<details class="story-details story-vein-details">
        <summary>评分、路径与来源明细（高级）</summary>
        <div class="story-details-body">
          <div class="story-card-meta">
            <span class="story-pill accent">综合分 ${Number(hit.score || 0).toFixed(3)}</span>
            ${hit.decisionReason ? `<span>${esc(hit.decisionReason)}</span>` : ''}
          </div>
          ${breakdownHtml}
          ${hierDetailHtml}
          ${graphDetailHtml}
        </div>
      </details>` : ''}
    </div>`, actions);
  });

  refresh();
  return view;
}

import { showStorySettings } from './story-preferences.js';
import { btn, copyText, createView, empty, esc, field, groupTitle, heading, help, input, menu, select, textArea, toggle } from './common.js';
import { icon } from './icons.js';
import { buildPlaceTree, resolvePlaceHierarchy } from '../core/story/facts/model.js';
import { buildSummaryTree, getSummaryLevelMeta, isActiveSummary } from '../core/story/summary/levels.js';
import { parseExternalMemoryInput } from '../core/story/features/external-memory-import.js';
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
import { saveFile } from '../download.js';
import { openContextXrayDialog } from './context-xray.js';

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
  let summaryViewMode = 'chapters'; // 'chapters' | 'timeline' | 'tree'
  let summaryQuery = '';
  const expandedVolumes = new Set();
  let factKind = 'all';
  let factQuery = '';
  let placeViewMode = 'tree';
  let vectorQuery = '';
  let vectorSearchHits = null;
  let vectorSearchReport = null;
  let proDiagOpen = false;
  let snap = null;
  let memorySheet = null;
  let activePeekSheet = null;
  let personArchive = null;
  let lastPersonArchiveScopedHashes = [];
  let personArchivePendingRestore = null;
  let lastStageKey = '';
  // What each search box last showed, so typing only touches the list when it really changes.
  const lastResults = { summary: '', facts: '' };
  const searchFields = '[data-field="summary-search"],[data-field="fact-search"]';
  let composing = false, refreshWaiting = false, resultsFade = null;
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
    const focused = ctx.doc.activeElement;
    if (!personArchive && view.root.contains(focused) && focused.matches(searchFields)) {
      refreshWaiting = true;
      if (!composing && snap.chatOpen && snap.activated && !snap.conflict) patchResults(tab);
      return;
    }
    render();
  }

  view.pagePath = () => personArchive ? ['person', personArchive.cardId] : [];
  view.back = () => {
    if (!personArchive) return false;
    if (personArchive.editingField) {
      const prevField = personArchive.editingField;
      personArchive.editingField = null;
      personArchivePendingRestore = {
        scrollTop: view.root.scrollTop,
        focusSelector: `[data-v3-quick-edit="${prevField}"]`,
      };
      render();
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
      const el = view.root.querySelector(`[data-action="open-fact"][data-id="${originId}"]`);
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
        label: `裁决档案冲突（${s.facts.conflicts.length}）`,
        guide: `发现 ${s.facts.conflicts.length} 处档案信息分歧，确认后再继续自动更新。`,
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
    const guideText = s.syncing
      ? '正在同步当前存档状态，已有记忆已受保护…'
      : (primary.guide || ov.health?.copy || s.status || '记忆已准备就绪，随新剧情自动更新。');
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
          <span class="story-slate-tag"><i class="story-rec-dot"></i>SCENE · 剧情剪辑台</span>
          <span class="story-slate-take">${s.syncing ? 'SYNC · 同步中' : `COVER ${pct}%`}</span>
        </div>
        <div class="story-hero-head">
          <strong>${esc(s.syncing ? '正在同步当前存档状态…' : (ov.health?.title || '剧情记忆运行中'))}</strong>
          <button type="button" class="story-pill accent story-pill-btn" data-action="open-settings" title="切换模式或调整设置" ${s.syncing ? 'disabled' : ''}>${esc(modeLabel)}</button>
        </div>
        <div class="story-metrics">
          <div class="story-metric"><span class="story-metric-ico">${icon('layers')}</span><b>${covered}/${total}</b><small>已覆盖楼层</small></div>
          <div class="story-metric"><span class="story-metric-ico">${icon('wave')}</span><b>${(ov.totalTokens || 0).toLocaleString()}</b><small>预计 token</small></div>
          <div class="story-metric"><span class="story-metric-ico">${icon('book')}</span><b>${(s.facts?.cards || []).filter(c => c.status === 'active').length}</b><small>活跃档案</small></div>
        </div>
        <div class="story-film-wrap">
          <div class="story-progress story-film-track" aria-label="楼层摘要覆盖率"><i style="width:${pct}%"></i></div>
        </div>
        <p>${esc(guideText)}</p>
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
          <button type="button" class="text-button" data-action="tab" data-value="vector">去「记忆」页查看回忆与四层透视 ›</button>
          <button type="button" class="text-button" data-action="open-inspector">提示词检查器 ›</button>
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

  function renderReadableSceneRowHTML(row, { compact = false, showActiveBadge = false } = {}) {
    const meta = parseSummaryReadableMeta(row);
    const lvl = Math.max(0, Number(row.level ?? 0));
    const lvlTier = Math.min(4, lvl);
    const lvlMeta = getSummaryLevelMeta(lvl);
    const presentNames = meta.participants.filter(p => !p.role || p.role === 'present').slice(0, 4);
    return `<button type="button" class="${compact ? 'story-chapter-scene' : 'story-card story-reel-card'}" data-reel-kind="${esc(row.kind)}" data-level="${lvlTier}" data-action="open-summary" data-hash="${esc(row.hash)}">
      <span class="story-card-head">
        ${row.range ? `<span class="story-frame-code">${esc(row.range)}</span>` : `<span class="story-lvl-badge" data-level="${lvlTier}">${esc(lvlMeta.badge)}</span>`}
        ${meta.time ? `<span class="story-meta-chip">${esc(meta.time)}</span>` : ''}
        ${meta.location ? `<span class="story-meta-chip is-loc">${icon('pin')}<span>${esc(meta.location)}</span></span>` : ''}
        ${row.externalImport ? '<span class="story-pill accent">外部导入</span>' : ''}
        ${row.valid === false ? '<span class="story-pill warn">已失效</span>' : (showActiveBadge && isActiveSummary(row) ? '<span class="story-pill accent">当前活跃</span>' : '')}
      </span>
      <span class="story-chapter-scene-title">${esc(meta.cleanTitle)}</span>
      <p class="story-card-body">${esc(meta.excerpt || '（空内容）')}</p>
      ${presentNames.length ? `<span class="story-chapter-tags">${presentNames.map(p => `<span class="story-meta-chip">${esc(p.name)}</span>`).join('')}</span>` : ''}
    </button>`;
  }

  /** Renders Storybook Chapters view (default): Volumes/Stages as chapter covers with nested clean scenes + standalone active scenes. */
  function renderSummaryChaptersHTML(s, filteredRows) {
    const tree = buildSummaryTree(s.summaries || {}, { order: summaryOrder });
    const needle = summaryQuery.trim().toLowerCase();
    const keepHashes = new Set(filteredRows.map(r => r.hash));
    const prune = nodes => nodes.map(node => {
      const children = prune(node.children || []);
      const selfKeep = keepHashes.has(node.row.hash);
      if (!selfKeep && !children.length) return null;
      return { ...node, children, matchedSelf: selfKeep };
    }).filter(Boolean);
    const visibleRoots = prune(tree.roots);
    if (!visibleRoots.length) {
      return empty('还没有匹配的剧情记录', needle ? '换个关键词试试，或清空搜索查看全部。' : '点「整理 → 扫描正文」读取已有标签，或用「补写旧聊天」批量补齐。', 'book');
    }

    const collectLeafScenes = node => {
      const out = [];
      for (const ch of node.children || []) {
        if (ch.level === 0 || !ch.children?.length) out.push(ch.row);
        else out.push(...collectLeafScenes(ch));
      }
      return out;
    };

    const blocks = [];
    const standalone = [];

    for (const root of visibleRoots) {
      if (root.level >= 1) {
        const row = root.row;
        const meta = parseSummaryReadableMeta(row);
        const lvlTier = Math.min(4, root.level);
        const lvlMeta = root.meta || getSummaryLevelMeta(root.level);
        const scenes = collectLeafScenes(root);
        const isExpanded = Boolean(needle) || expandedVolumes.has(row.hash);
        const cap = 6;
        const visibleScenes = isExpanded ? scenes : scenes.slice(0, cap);
        const hiddenCount = Math.max(0, scenes.length - visibleScenes.length);
        blocks.push(`<article class="story-chapter-book" data-level="${lvlTier}" data-volume-hash="${esc(row.hash)}">
          <button type="button" class="story-chapter-cover" data-action="open-summary" data-hash="${esc(row.hash)}">
            <span class="story-chapter-kicker">
              <span class="story-lvl-badge" data-level="${lvlTier}">${esc(row.kindLabel || lvlMeta.label)}</span>
              ${row.range ? `<span class="story-frame-code">${esc(row.range)}</span>` : ''}
              ${scenes.length ? `<span class="story-pill">${scenes.length} 幕</span>` : ''}
            </span>
            <strong class="story-chapter-title">${esc(meta.cleanTitle)}</strong>
            <p class="story-chapter-blurb">${esc(meta.excerpt || '（空内容）')}</p>
          </button>
          ${visibleScenes.length ? `<div class="story-chapter-scenes">
            ${visibleScenes.map(sc => renderReadableSceneRowHTML(sc, { compact: true })).join('')}
            ${hiddenCount > 0 ? `<button type="button" class="story-chapter-more" data-action="expand-volume" data-hash="${esc(row.hash)}">展开本卷其余 ${hiddenCount} 幕</button>` : ''}
          </div>` : ''}
        </article>`);
      } else {
        standalone.push(root.row);
      }
    }

    const standaloneHtml = standalone.length
      ? `<div class="story-list story-reel-list">
          ${blocks.length ? '<div class="story-chapter-section-label">近期场次与独立记录</div>' : ''}
          ${standalone.map(row => renderReadableSceneRowHTML(row, { compact: false, showActiveBadge: false })).join('')}
        </div>`
      : '';

    const orderedHtml = summaryOrder === 'desc'
      ? `${standaloneHtml}${blocks.length ? `<div class="story-list story-chapter-stack">${blocks.join('')}</div>` : ''}`
      : `${blocks.length ? `<div class="story-list story-chapter-stack">${blocks.join('')}</div>` : ''}${standaloneHtml}`;

    return `<div class="story-chapters-wrap" data-story-summary-chapters>${orderedHtml}</div>`;
  }

  /** Renders Vertical Story Timeline view. */
  function renderSummaryTimelineHTML(s, sortedRows) {
    if (!sortedRows.length) {
      return empty('还没有匹配的剧情记录', summaryQuery ? '换个关键词试试，或切回「全部」查看。' : '点「整理 → 扫描正文」读取已有标签，或用「补写旧聊天」批量补齐。', 'book');
    }
    return `<div class="story-timeline" data-story-summary-timeline>
      ${sortedRows.map(row => {
        const meta = parseSummaryReadableMeta(row);
        const lvl = Math.max(0, Number(row.level ?? 0));
        const lvlTier = Math.min(4, lvl);
        const lvlMeta = getSummaryLevelMeta(lvl);
        return `<button type="button" class="story-card story-tl-item${lvl >= 1 ? ' is-milestone' : ''}" data-level="${lvlTier}" data-action="open-summary" data-hash="${esc(row.hash)}">
          <span class="story-card-head">
            <span class="story-lvl-badge" data-level="${lvlTier}">${esc(row.kindLabel || lvlMeta.label)}</span>
            ${row.range ? `<span class="story-frame-code">${esc(row.range)}</span>` : ''}
            ${meta.time ? `<span class="story-meta-chip">${esc(meta.time)}</span>` : ''}
            ${meta.location ? `<span class="story-meta-chip is-loc">${icon('pin')}<span>${esc(meta.location)}</span></span>` : ''}
          </span>
          <span class="story-chapter-scene-title">${esc(meta.cleanTitle)}</span>
          <p class="story-card-body">${esc(meta.excerpt || '（空内容）')}</p>
        </button>`;
      }).join('')}
    </div>`;
  }

  /** Renders arbitrary-depth Summary Tree (L0 → L1 → L2 → L3 → L4+…), collapsed by default. */
  function renderSummaryTreeHTML(s, filteredRows) {
    const tree = buildSummaryTree(s.summaries || {}, { order: summaryOrder });
    const needle = summaryQuery.trim().toLowerCase();
    const keepHashes = new Set(filteredRows.map(r => r.hash));
    const prune = nodes => nodes.map(node => {
      const children = prune(node.children || []);
      const selfKeep = keepHashes.has(node.row.hash);
      if (!selfKeep && !children.length) return null;
      return { ...node, children, matchedSelf: selfKeep };
    }).filter(Boolean);
    const visibleRoots = prune(tree.roots);
    if (!visibleRoots.length) {
      return empty('还没有匹配的摘要', needle ? '换个关键词试试，或切回「全部」查看。' : '点「整理 → 扫描正文」读取已有标签，或用「补写旧聊天」批量补齐。', 'book');
    }

    const renderNode = node => {
      const row = node.row;
      const meta = parseSummaryReadableMeta(row);
      const lvl = Math.max(0, Number(node.level || 0));
      const lvlTier = Math.min(4, lvl);
      const depthTier = Math.min(4, node.depth);
      const lvlMeta = node.meta || getSummaryLevelMeta(lvl);
      const childCount = node.children.length;
      const hasChildren = childCount > 0;
      // Default collapsed so long archives stay compact and scannable; auto-expand only when searching.
      const openByDefault = Boolean(needle);
      const countBadge = hasChildren
        ? `<span class="story-pill">${childCount} 段下级${node.descendantCount > childCount ? ` · 共${node.descendantCount}` : ''}</span>`
        : (row.valid === false ? '<span class="story-pill warn">已失效</span>' : (row.externalImport ? '<span class="story-pill accent">外部导入</span>' : ''));
      const cardBtn = `<button type="button" class="story-sum-btn" data-action="open-summary" data-hash="${esc(row.hash)}">
        <span class="story-sum-head">
          <span class="story-lvl-badge" data-level="${lvlTier}">${esc(lvlMeta.badge)} · ${esc(row.kindLabel || lvlMeta.label)}</span>
          <strong class="story-sum-title">${esc(meta.cleanTitle)}</strong>
          ${countBadge}
        </span>
        <span class="story-sum-excerpt">${esc(meta.excerpt || '（空内容）')}</span>
        <span class="story-sum-meta">
          ${row.range ? `<span class="story-frame-code">${esc(row.range)}</span>` : ''}
          ${meta.time ? `<span>${esc(meta.time)}</span>` : ''}
          ${row.updatedAt || row.createdAt ? `<span>${esc(formatTime(row.updatedAt || row.createdAt))}</span>` : ''}
        </span>
      </button>`;

      if (hasChildren) {
        return `<details class="story-card story-sum-branch" data-level="${lvlTier}" data-depth="${depthTier}"${openByDefault ? ' open' : ''}>
          <summary class="story-sum-summary">
            <span class="story-sum-caret" aria-hidden="true">${icon('chevron')}</span>
            ${cardBtn}
          </summary>
          <div class="story-sum-children">${node.children.map(renderNode).join('')}</div>
        </details>`;
      }
      return `<div class="story-card story-sum-leaf" data-level="${lvlTier}" data-depth="${depthTier}">
        <span class="story-sum-dot" data-level="${lvlTier}" aria-hidden="true"></span>
        ${cardBtn}
      </div>`;
    };

    return `<div class="story-list story-sum-tree" data-story-summary-tree>${visibleRoots.map(renderNode).join('')}</div>`;
  }

  /** The list of summaries (or what to do when none match): the only part of the page a search redraws. */
  function summaryListHTML(s) {
    const { sorted } = summaryRows(s);
    if (summaryViewMode === 'chapters' && summaryFilter === 'all') {
      return renderSummaryChaptersHTML(s, sorted);
    }
    if (summaryViewMode === 'tree' && summaryFilter === 'all') {
      return renderSummaryTreeHTML(s, sorted);
    }
    return renderSummaryTimelineHTML(s, sorted);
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

    const { allRows, counts } = summaryRows(s);
    const treeMeta = buildSummaryTree(s.summaries || {}, { order: summaryOrder });
    const isDesc = summaryOrder === 'desc';
    const list = summaryListHTML(s);
    lastResults.summary = list;

    const toolNoticeCount = drafts.length + (queue.failedCount || 0) + (s.overview?.missingFloors > 0 ? 1 : 0);
    const showQuickJump = allRows.length >= 6 || treeMeta.levels.length >= 2;
    const ladderHtml = summaryViewMode === 'tree' && treeMeta.levels.length ? `<div class="story-ladder" aria-label="摘要树层级结构">
      <div class="story-ladder-head">
        <span class="story-ladder-kicker">${icon('branch')}<span>摘要压缩树 · 最高 ${esc(getSummaryLevelMeta(treeMeta.maxLevel).badge)}</span></span>
        <span class="story-ladder-hint">默认折叠 · 点节点展开</span>
      </div>
      <div class="story-ladder-chain">
        ${treeMeta.levels.map((lv, idx) => `${idx > 0 ? '<span class="story-ladder-arrow" aria-hidden="true">›</span>' : ''}<button type="button" class="story-ladder-node" data-level="${Math.min(4, lv.level)}" data-action="summary-filter" data-value="${summaryFilter === `L${lv.level}` ? 'all' : `L${lv.level}`}" aria-pressed="${summaryFilter === `L${lv.level}`}">
          <b>${esc(lv.badge)}</b><span>${esc(lv.short)} ${lv.count}</span>
        </button>`).join('')}
      </div>
    </div>` : '';

    const levelFilterHtml = summaryViewMode !== 'chapters' ? `<div class="story-filters" role="group" aria-label="摘要层级筛选">
      ${SUMMARY_LEVELS.map(([id, label]) => `<button type="button" class="story-filter" data-action="summary-filter" data-value="${id}" aria-pressed="${summaryFilter === id}">${esc(label)} ${counts[id] || 0}</button>`).join('')}
    </div>` : '';

    return `<div class="story-stage">
      ${banner}

      <div class="story-search-row">
        <input type="search" class="search" data-field="summary-search" aria-label="搜索剧情总结：支持章节标题、人物、地点、正文与楼层" placeholder="搜章节、人物或地点" value="${esc(summaryQuery)}">
        <button type="button" class="secondary story-tool-btn" data-action="summary-tools" ${s.busy ? 'disabled' : ''}>${icon('wand')}<span>整理</span>${toolNoticeCount > 0 ? `<span class="story-tab-badge">${toolNoticeCount}</span>` : ''}</button>
      </div>

      <div class="story-view-toolbar">
        <div class="story-mini-seg" role="group" aria-label="总结阅读方式">
          <button type="button" data-action="summary-view" data-value="chapters" aria-pressed="${summaryViewMode === 'chapters'}">章节读本</button>
          <button type="button" data-action="summary-view" data-value="timeline" aria-pressed="${summaryViewMode === 'timeline'}">时间线</button>
          <button type="button" data-action="summary-view" data-value="tree" aria-pressed="${summaryViewMode === 'tree'}">摘要树</button>
        </div>
        <div class="story-view-toolbar-acts">
          ${showQuickJump ? `<button type="button" class="secondary story-sort-btn" data-action="summary-jump" title="长篇快跳：直达卷章或楼层">${icon('compass')}<span>快跳</span></button>` : ''}
          <button type="button" class="secondary story-sort-btn" data-action="summary-sort" aria-pressed="${isDesc}" aria-label="切换摘要排序：当前${isDesc ? '最新在前' : '最早在前'}" title="切换最新在前 / 最早在前">${icon(isDesc ? 'down' : 'up')}<span>${isDesc ? '最新' : '最早'}</span></button>
        </div>
      </div>

      ${ladderHtml}
      ${levelFilterHtml}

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

  /** Splits a relationship's pair text ("夏尔 与 塞巴斯蒂安" / "A — B") into two clean actor chips. */
  function parseRelationPair(card) {
    const raw = String(card.fields?.双方 || card.name || '').trim();
    const parts = raw.split(/\s*(?:与|和|跟|&|×|↔|⇄|—|–|-|\/|、)\s*/).map(s => s.trim()).filter(Boolean);
    return parts.length >= 2 ? [parts[0], parts.slice(1).join(' / ')] : null;
  }

  const CONF_LABEL = { fact: '实锤', claim: '自述', guess: '推测' };
  const confPillHTML = (level, { showFact = false } = {}) => {
    if (!level || (!showFact && level === 'fact')) return '';
    const label = CONF_LABEL[level];
    if (!label) return '';
    return `<span class="story-conf-badge is-${esc(level)}">${esc(label)}</span>`;
  };
  const splitMilestones = raw => String(raw || '').split(/[；;]+/).map(s => s.trim()).filter(Boolean);

  /** Renders a fact card with a distinct visual archetype per kind + grounded story-depth footer. */
  function renderFactCardHTML(card, placeCards, snapCtx = null) {
    const f = card.fields || {};
    const confPill = confPillHTML(card.confidence, { showFact: false });
    const injOn = (snapCtx || snap)?.settings?.injection?.enabled !== false;
    const injBadge = !injOn
      ? ''
      : (card.sentInjected
        ? '<span class="story-pill accent">上轮已发</span>'
        : (card.plannedInjected ? '<span class="story-pill accent">预计带入</span>' : ''));
    const statusPills = `${card.pinned ? '<span class="story-pill solid">置顶</span>' : injBadge}${confPill}${card.status === 'retired' ? '<span class="story-pill">已结束</span>' : ''}`;
    const teaser = buildCardStoryTeaser(card, {
      allCards: snapCtx?.facts?.cards || placeCards || [],
      summaries: snapCtx?.summaries || {},
      epistemicByPerson: snapCtx?.facts?.epistemicByPerson || null,
    });
    const footerParts = [];
    if (teaser.summary) footerParts.push(teaser.summary);
    if (card.aliases?.length) footerParts.push(`别名：${card.aliases.slice(0, 2).join(' / ')}`);
    if (card.userFields?.length) footerParts.push(`锁定 ${card.userFields.length} 项`);
    const footerMeta = footerParts.length ? `<span class="story-dossier-foot">
      <span>${esc(footerParts.join(' · '))}</span>
      <span class="story-dossier-foot-act">${esc(teaser.action)} ›</span>
    </span>` : '';

    if (card.kind === 'person') {
      const initial = Array.from(String(card.name || '?').trim())[0] || '?';
      const situation = String(f.处境 || '').trim();
      const mood = String(f.心境 || '').trim();
      const extra = ['目标', '认知', '性格', '持有', '外貌']
        .map(k => (String(f[k] || '').trim() ? `${k}：${String(f[k]).trim()}` : ''))
        .filter(Boolean).slice(0, 2).join(' · ');
      return `<button type="button" class="story-card story-dossier-card is-person" data-fact-kind="person" data-action="open-fact" data-id="${esc(card.id)}">
        <span class="story-person-layout">
          <span class="story-person-avatar" aria-hidden="true">${esc(initial)}</span>
          <span class="story-person-main">
            <span class="story-card-head">
              <span class="story-card-title">${esc(card.name)}</span>
              <span class="story-kind-badge" data-kind="person">${icon('person')}<span>${esc(card.kindLabel)}</span></span>
              ${statusPills}
            </span>
            ${situation ? `<span class="story-person-status"><i aria-hidden="true"></i><span>${esc(situation)}</span></span>` : ''}
            ${mood ? `<span class="story-person-mood"><strong>心境</strong><span>${esc(mood)}</span></span>` : ''}
            ${extra ? `<p class="story-card-body">${esc(extra)}</p>` : (!situation && !mood ? '<p class="story-card-body">（点击查看或补充人物档案）</p>' : '')}
            ${footerMeta}
          </span>
        </span>
      </button>`;
    }

    if (card.kind === 'relationship') {
      const pair = parseRelationPair(card);
      const currentRel = String(f.当前关系 || '').trim();
      const baseRel = String(f.基础关系 || '').trim();
      const attitude = String(f.态度 || '').trim();
      const milestones = splitMilestones(f.经历);
      return `<button type="button" class="story-card story-dossier-card is-relationship" data-fact-kind="relationship" data-action="open-fact" data-id="${esc(card.id)}">
        <span class="story-card-head">
          <span class="story-kind-badge" data-kind="relationship">${icon('chain')}<span>${esc(card.kindLabel)}</span></span>
          ${baseRel ? `<span class="story-rel-base">${esc(baseRel)}</span>` : ''}
          ${statusPills}
        </span>
        ${pair ? `<span class="story-rel-pair">
          <span class="story-rel-actor">${esc(pair[0])}</span>
          <span class="story-rel-link" aria-hidden="true">${icon('chain')}</span>
          <span class="story-rel-actor">${esc(pair[1])}</span>
        </span>` : `<span class="story-card-title">${esc(card.name)}</span>`}
        ${currentRel ? `<span class="story-rel-state">${esc(currentRel)}</span>` : ''}
        ${attitude ? `<p class="story-card-body">${esc(attitude)}</p>` : (!currentRel && !milestones.length ? '<p class="story-card-body">（点击补充双方态度与关系变化）</p>' : '')}
        ${milestones.length ? `<span class="story-rel-milestone-preview"><strong>经历 · ${milestones.length}</strong><span>${esc(milestones.at(-1))}</span></span>` : ''}
        ${footerMeta}
      </button>`;
    }

    if (card.kind === 'place') {
      const placeInfo = resolvePlaceHierarchy(card, placeCards);
      const desc = String(f.描述 || '').trim();
      const regulars = String(f.常在此处 || '').trim();
      return `<button type="button" class="story-card story-dossier-card is-place" data-fact-kind="place" data-action="open-fact" data-id="${esc(card.id)}">
        <span class="story-slot-layout">
          <span class="story-place-tile" aria-hidden="true">${icon('pin')}</span>
          <span class="story-slot-main">
            <span class="story-card-head">
              <span class="story-card-title">${esc(card.name)}</span>
              <span class="story-kind-badge" data-kind="place">${icon('pin')}<span>${esc(card.kindLabel)}</span></span>
              ${statusPills}
            </span>
            ${placeInfo?.parentPathText ? `<span class="story-place-crumb">${icon('pin')}<span>${esc(placeInfo.parentPathText)}</span></span>` : ''}
            ${desc ? `<p class="story-card-body">${esc(desc)}</p>` : ''}
            ${regulars ? `<span class="story-card-meta"><span>常在此处：${esc(regulars)}</span></span>` : ''}
            ${footerMeta}
          </span>
        </span>
      </button>`;
    }

    if (card.kind === 'item') {
      const holder = String(f.持有者 || '').trim();
      const detail = [f.描述, f.意义].map(v => String(v || '').trim()).filter(Boolean).join(' · ');
      return `<button type="button" class="story-card story-dossier-card is-item" data-fact-kind="item" data-action="open-fact" data-id="${esc(card.id)}">
        <span class="story-slot-layout">
          <span class="story-item-slot" aria-hidden="true">${icon('bag')}</span>
          <span class="story-slot-main">
            <span class="story-card-head">
              <span class="story-card-title">${esc(card.name)}</span>
              <span class="story-kind-badge" data-kind="item">${icon('bag')}<span>${esc(card.kindLabel)}</span></span>
              ${statusPills}
            </span>
            ${holder ? `<span class="story-item-holder">持有 · ${esc(holder)}</span>` : ''}
            <p class="story-card-body">${esc(detail || '（点击补充物品特征与剧情意义）')}</p>
            ${footerMeta}
          </span>
        </span>
      </button>`;
    }

    if (card.kind === 'thread') {
      const stateText = String(f.状态 || '').trim();
      const isDone = /已了|失效|完成|结束|放弃|作废|取消/.test(stateText) || card.status === 'retired';
      const deadline = String(f.期限 || '').trim();
      const bodyText = [f.内容, f.参与者 ? `牵涉：${f.参与者}` : ''].map(v => String(v || '').trim()).filter(Boolean).join(' · ');
      return `<button type="button" class="story-card story-dossier-card is-thread${isDone ? ' is-done' : ''}" data-fact-kind="thread" data-action="open-fact" data-id="${esc(card.id)}">
        <span class="story-card-head">
          <span class="story-thread-led${isDone ? ' is-done' : ''}" aria-hidden="true"></span>
          <span class="story-card-title">${esc(card.name)}</span>
          <span class="story-kind-badge" data-kind="thread">${icon('compass')}<span>${esc(stateText || card.kindLabel)}</span></span>
          ${deadline ? `<span class="story-pill">限 · ${esc(deadline)}</span>` : ''}
          ${statusPills}
        </span>
        <p class="story-card-body">${esc(bodyText || '（点击补充线索起因、进展与结果）')}</p>
        ${footerMeta}
      </button>`;
    }

    if (card.kind === 'rule') {
      const scope = String(f.影响范围 || '').trim();
      const bodyText = String(f.说明 || '').trim();
      return `<button type="button" class="story-card story-dossier-card is-rule" data-fact-kind="rule" data-action="open-fact" data-id="${esc(card.id)}">
        <span class="story-card-head">
          <span class="story-kind-badge" data-kind="rule">${icon('book')}<span>${esc(card.kindLabel)}</span></span>
          <span class="story-card-title">${esc(card.name)}</span>
          ${scope ? `<span class="story-pill">${esc(scope)}</span>` : ''}
          ${statusPills}
        </span>
        <p class="story-card-body">${esc(bodyText || '（点击补充世界观规则说明）')}</p>
        ${footerMeta}
      </button>`;
    }

    const noteBody = String(f.内容 || '').trim() || Object.entries(f).filter(([, val]) => String(val || '').trim()).map(([k, val]) => `${k}：${String(val).trim()}`).join(' · ');
    return `<button type="button" class="story-card story-dossier-card is-note" data-fact-kind="${esc(card.kind)}" data-action="open-fact" data-id="${esc(card.id)}">
      <span class="story-card-head">
        <span class="story-kind-badge" data-kind="${esc(card.kind)}">${icon(KIND_ICON[card.kind] || 'edit')}<span>${esc(card.kindLabel)}</span></span>
        <span class="story-card-title">${esc(card.name)}</span>
        ${statusPills}
      </span>
      <p class="story-card-body">${esc(noteBody || '（点击查看或补充便签内容）')}</p>
      ${footerMeta}
    </button>`;
  }

  /** The fact cards the kind filter and what is typed leave: the list itself, as the page draws it. */
  function factsListHTML(s) {
    const cards = s.facts?.cards || [];
    const placeCards = cards.filter(c => c.kind === 'place');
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
    return filtered.length ? `<div class="story-list">
        ${filtered.map(card => renderFactCardHTML(card, placeCards, s)).join('')}
      </div>` : empty('还没有档案卡片', '点右上「维护 → 整理剧情档案」从已有摘要里自动提炼，或点「手动新建档案卡」补充人物、地点、物品与线索。', 'person');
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
        <span class="story-scene-kicker"><i class="story-rec-dot" aria-hidden="true"></i>LIVE SCENE · 故事近况</span>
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
      <div class="story-banner-head"><strong>${icon('alert')}<span>有 ${conflicts.length} 条档案冲突待你裁决</span></strong></div>
      <p>新剧情与之前记录的说法不一致，插件没有擅自覆盖。点这里决定采用新剧情还是保留现状。</p>
      <div class="story-banner-acts">${btn('open-conflicts', `处理冲突（${conflicts.length}）`, 'primary')}</div>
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

      <div class="story-results" data-story-results="facts">${list}</div>
    </div>`;
  }

  function renderHitBreakdown(hit) {
    const bits = [];
    const sim = Number(hit?.similarity || 0);
    const lex = Number(hit?.lexicalScore || 0);
    const graph = Number(hit?.graphScore || 0);
    const hier = Number(hit?.hierarchyScore || 0);
    if (sim > 0) bits.push(`<span class="story-score-chip">向量 ${sim.toFixed(2)}</span>`);
    if (lex > 0) bits.push(`<span class="story-score-chip">词法 ${lex.toFixed(2)}</span>`);
    if (graph > 0) bits.push(`<span class="story-score-chip is-graph" title="图谱分是本轮候选排序的加分">图谱 +${graph.toFixed(2)}</span>`);
    if (hier > 0) bits.push(`<span class="story-score-chip is-graph" title="层级目录检索定位得分">${hit?.hierarchyExclusive ? '目录独有' : '目录'} ${hier.toFixed(2)}</span>`);
    return bits.length ? `<span class="story-score-chips">${bits.join('')}</span>` : '';
  }

  function renderGraphPath(hit, { detail = false } = {}) {
    const pathText = String(hit?.graphPathText || '').trim();
    if (!pathText) return '';
    const hops = Number(hit?.graphHops || 0);
    const prefix = detail && hops > 1 ? `${hops} 跳联想` : '联想路径';
    return `<span class="story-graph-path${detail ? ' is-detail' : ''}">${icon('branch')}<span><strong>${prefix}</strong>：${esc(pathText)}</span></span>`;
  }

  function renderHierarchyPath(hit, { detail = false } = {}) {
    const pathText = String(hit?.hierarchyPathText || '').trim();
    if (!pathText) return '';
    const reason = String(hit?.hierarchyReason || '').trim();
    const floorTag = Number.isInteger(Number(hit?.messageId)) && Number(hit.messageId) >= 0 ? ` · 来源 #${hit.messageId}` : '';
    const extra = detail && reason ? `（${reason}${floorTag}）` : (detail && floorTag ? `（${floorTag.slice(3)}）` : '');
    return `<span class="story-graph-path${detail ? ' is-detail' : ''}">${icon('layers')}<span><strong>${hit?.hierarchyExclusive ? '目录独有定位' : '目录位置'}</strong>：${esc(pathText)}${esc(extra)}</span></span>`;
  }

  const HIERARCHY_MODE_LABELS = {
    cached: '缓存复用',
    incremental_append: '增量追加',
    incremental_edit: '局部更新',
    incremental_truncate: '回退裁剪',
    incremental_meta: '摘要联动',
    full_build: '首次构建',
    safe_rebuild: '安全重建',
  };

  const HIERARCHY_FILTER_LABELS = {
    summary_invalid: '摘要已失效',
    summary_missing: '摘要缺失',
    scene_all_out_of_scope_or_recent: '近窗或越界场景',
    floor_in_recent_window: '近窗楼层',
    stage_diversity_cap: '阶段多样上限',
    weak_ungrounded_floor: '弱关联楼层',
    empty_floor: '空楼层',
  };

  const TEMPORAL_INTENT_LABELS = {
    current_state: '询问当前状态',
    origin_state: '追溯初始状态',
    intermediate_state: '中间状态变化',
    historical_time: '指定历史时段',
    state_transition: '状态演进轨迹',
    cause: '追溯变更起因',
    comparison: '前后状态对比',
    who_knows_what: '角色认知核查',
    fact_correction: '真伪冲突核实',
    normal_rp: '常规剧情衔接',
    general: '常规剧情衔接',
  };

  function renderAdaptiveDiagnosticsBox(diag, timings) {
    if (!diag?.enabled && !timings) return '';
    const rows = [];
    if (diag?.enabled) {
      const intentLabel = TEMPORAL_INTENT_LABELS[diag.intent] || diag.intent || '常规剧情衔接';
      const needTag = `${diag.needLabel || diag.needLevel || '未知'}（${Math.round(Number(diag.needScore || 0) * 100)}%）`;
      rows.push(`<div><strong>自适应调度</strong>：${esc(intentLabel)} · ${esc(needTag)}${diag.shouldRecall === false ? ' · 本轮 0 额外历史' : ''}</div>`);
      if (diag.primaryClues?.length || diag.weakClues?.length) {
        const clueParts = [];
        if (diag.primaryClues?.length) clueParts.push(`主线索 ${diag.primaryClues.slice(0, 5).join('、')}`);
        if (diag.weakClues?.length) clueParts.push(`弱线索 ${diag.weakClues.slice(0, 3).join('、')}`);
        rows.push(`<div><strong>查询线索</strong>：${esc(clueParts.join(' · '))}</div>`);
      }
      const ti = diag.topicInheritance;
      if (ti && (ti.inherited || ti.topicSwitched || ti.earlierUserDetached)) {
        const tiParts = [];
        if (ti.inherited) tiParts.push(`继承上文「${ti.triggerPhrase || '衔接'}」→ ${ti.inheritedEntities?.length ? ti.inheritedEntities.join('、') : '近期话题'}`);
        if (ti.topicSwitched) tiParts.push(`检测到话题切换（${ti.topicSwitchReason || '新主题'}），已隔离旧上下文`);
        if (ti.earlierUserDetached) tiParts.push('已剥离无关前序用户消息');
        rows.push(`<div><strong>多轮话题</strong>：${esc(tiParts.join('；'))}</div>`);
      }
      if (diag.falsePremise?.detected) {
        rows.push(`<div><strong>前提核验</strong>：${esc(diag.falsePremise.reason || '检测到无依据查询前提')}（降权 ${Number(diag.falsePremise.downgradedCount || 0)} 条）</div>`);
      }
      if (diag.turnDedupe?.dedupedCount || diag.turnDedupe?.bypassedCount) {
        rows.push(`<div><strong>连续去重</strong>：降权重复 ${Number(diag.turnDedupe.dedupedCount || 0)} 条 · 触发重召回 ${Number(diag.turnDedupe.bypassedCount || 0)} 条</div>`);
      }
      if (diag.budget) {
        const b = diag.budget;
        const hardCap = Number(b.hardLimits?.capChars || 0);
        const actualChars = Number(diag.actualInjectedChars || 0);
        rows.push(`<div><strong>动态预算</strong>：实注 ${actualChars} 字 / 上限 ${hardCap ? `${hardCap} 字` : '不限'}（${esc(b.granularityMode || 'standard')} · 比例 ${Math.round(Number(b.budgetRatio ?? 1) * 100)}%${b.distinctClusters ? ` · 独立事件簇 ${b.distinctClusters}` : ''}）</div>`);
      }
      const cc = diag.channelContributions;
      if (cc) {
        const activeCh = [
          cc.bm25 ? `BM25 ${cc.bm25}` : '',
          cc.vector ? `向量 ${cc.vector}` : '',
          cc.ppr ? `PPR ${cc.ppr}` : '',
          cc.hierarchy ? `目录 ${cc.hierarchy}` : '',
          cc.temporal ? `时序 ${cc.temporal}` : '',
          cc.stateChain ? `状态链 ${cc.stateChain}` : '',
          cc.sceneReadback ? `场景回读 ${cc.sceneReadback}` : '',
        ].filter(Boolean);
        if (activeCh.length) rows.push(`<div><strong>通道贡献</strong>：${esc(activeCh.join(' · '))}</div>`);
      }
      if (diag.droppedCandidates?.length) {
        rows.push(`<details class="story-query-details"><summary>候选淘汰原因（${diag.droppedCandidates.length} 条）</summary><ol>${diag.droppedCandidates.slice(0, 6).map(d => `<li>${esc(d.title || (d.floor != null ? `楼层 #${d.floor}` : '候选'))}：${esc(d.reason || '未入选')}</li>`).join('')}</ol></details>`);
      }
    }
    if (timings && Number(timings.totalMs) >= 0) {
      const segs = [
        ['作用域', timings.scopeValidityMs],
        ['索引', timings.indexCheckMs],
        ['词法', timings.bm25Ms],
        ['图谱', timings.pprMs],
        ['目录', timings.hierarchyMs],
        ['时序', timings.temporalMs],
        ['调度', timings.planAndSceneMs],
      ].filter(([, ms]) => Number(ms) > 0).map(([k, ms]) => `${k} ${ms}ms`);
      rows.push(`<div><strong>分段耗时</strong>：总计 ${Number(timings.totalMs || 0)} ms${segs.length ? `（${esc(segs.join(' / '))}）` : ''}</div>`);
    }
    return rows.join('');
  }

  function renderTemporalDiagnosticsBox(diag) {
    if (!diag || !diag.enabled) return '';
    const intentLabel = TEMPORAL_INTENT_LABELS[diag.primaryIntent] || diag.primaryIntent || '常规剧情衔接';
    const notes = [];
    if (diag.transitionChainCount) notes.push(`演进链 ${diag.transitionChainCount}`);
    if (diag.resolvedConflictCount) notes.push(`已消解冲突 ${diag.resolvedConflictCount}`);
    if (diag.suppressedRumorCount) notes.push(`压制反驳谣言 ${diag.suppressedRumorCount}`);
    if (diag.openDisputeCount) notes.push(`保留争议 ${diag.openDisputeCount}`);
    if (diag.perspectiveFilteredCount) notes.push(`视角过滤 ${diag.perspectiveFilteredCount}`);
    if (diag.injectedTaggedCount) notes.push(`来源标注 ${diag.injectedTaggedCount}`);
    const states = Array.isArray(diag.resolvedStates) ? diag.resolvedStates : [];
    const stateSummary = states.length
      ? states.slice(0, 3).map(st => `${st.entity}→${st.currentValue || '未决'}${Number.isInteger(st.currentFloor) ? `(#${st.currentFloor})` : ''}`).join('；')
      : '';
    return `<div><strong>时序与冲突消解</strong>：${esc(intentLabel)} · ${Number(diag.elapsedMs || 0)} ms${notes.length ? ` · ${esc(notes.join(' · '))}` : ''}</div>
      ${stateSummary ? `<div><strong>当前演进状态</strong>：${esc(stateSummary)}</div>` : ''}`;
  }

  function renderHierarchyDiagnosticsBox(diag) {
    if (!diag || !diag.enabled) return '';
    const chapters = Array.isArray(diag.matchedChapters) ? diag.matchedChapters : [];
    const scenes = Array.isArray(diag.matchedScenes) ? diag.matchedScenes : [];
    const chSummary = chapters.length
      ? chapters.slice(0, 3).map(c => `「${c.title}」`).join('、')
      : '';
    const scSummary = scenes.length
      ? scenes.slice(0, 3).map(sc => sc.startFloor >= 0 ? `「${sc.title}」` : `独立「${sc.title}」`).join('、')
      : '';
    const injected = Number(diag.actualInjectedCount ?? diag.plannedInjectedCount ?? 0);
    const exclusive = Number(diag.actualExclusiveInjectedCount ?? diag.plannedExclusiveInjectedCount ?? 0);
    const modeLabel = HIERARCHY_MODE_LABELS[diag.buildMode] || diag.buildMode || '就绪';
    const filterNotes = [];
    if (diag.filteredOutCount > 0 && diag.filteredReasons && typeof diag.filteredReasons === 'object') {
      const topReasons = Object.entries(diag.filteredReasons)
        .filter(([, cnt]) => cnt > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, cnt]) => `${HIERARCHY_FILTER_LABELS[k] || k} ${cnt}`);
      if (topReasons.length) filterNotes.push(`过滤 ${diag.filteredOutCount}（${topReasons.join('、')}）`);
    }
    if (diag.droppedByLimitCount) filterNotes.push(`名额已满 ${diag.droppedByLimitCount} 组`);
    if (diag.budgetDroppedHierarchyCount || diag.droppedByBudgetCount) {
      filterNotes.push(`预算裁掉 ${Number(diag.budgetDroppedHierarchyCount || diag.droppedByBudgetCount)} 组`);
    }
    if (diag.skipReason && !scenes.length) {
      filterNotes.push(diag.skipReason === 'no_grounded_topic' ? '本轮无明确主题线索' : '本轮未命中有效目录节点');
    }
    return `<div><strong>目录检索</strong>：${esc(modeLabel)} ${Number(diag.buildMs || 0)} ms · 检索 ${Number(diag.searchMs || 0)} ms · 命中 ${chapters.length} 篇章 / ${scenes.length} 场景 → 注入 ${injected} 组${exclusive ? `（目录独有贡献 ${exclusive} 组）` : ''}${filterNotes.length ? ` · ${esc(filterNotes.join('，'))}` : ''}</div>
      ${chSummary ? `<div><strong>命中篇章</strong>：${esc(chSummary)}</div>` : ''}
      ${scSummary ? `<div><strong>定位场景</strong>：${esc(scSummary)}</div>` : ''}`;
  }

  const recallLabel = hit => hit.isDerivedStateChain ? '状态链摘要'
    : (hit.cardId || hit.recallTier === 'fact') ? '档案'
    : hit.isFactMilestone ? '里程碑'
    : hit.recallTier === 'full' ? '正文'
    : hit.recallTier === 'event' ? '阶段总结' : '摘要';

  function recallReport(report, hits, searching) {
    const info = report?.recallDiagnostics;
    if (!info) return '';
    const counts = new Map();
    for (const hit of hits) counts.set(recallLabel(hit), (counts.get(recallLabel(hit)) || 0) + 1);
    const tiers = [...counts].map(([name, count]) => `${name} ${count}`).join(' · ');
    const queries = info.queries || [];
    const fullWithSummaryCount = hits.filter(hit => hit.companionSummary).length;
    const notes = [];
    if (fullWithSummaryCount > 0) {
      notes.push(`已有 ${fullWithSummaryCount} 条正文附带同楼摘要（不重复单独注入；点开卡片可对照）。`);
    }
    if (!searching && info.ordinarySummaries) notes.push(`普通剧情摘要另带入 ${info.ordinarySummaries} 条，不计入向量召回（直接进入长期记忆区）。`);
    if (!searching && info.omittedOrdinarySummaries) notes.push(`另有 ${info.omittedOrdinarySummaries} 条普通剧情摘要超出记忆预算，已转入按需检索池。`);
    if (!counts.has('摘要')) {
      const remainingSumCandidates = Math.max(0, Number(info.candidates || 0) - fullWithSummaryCount);
      if (remainingSumCandidates > 0) {
        notes.push(`另有 ${remainingSumCandidates} 组楼层摘要进入候选（共索引 ${info.indexedSummaries || 0} 条），本轮因条数/分数竞争未单独入选。`);
      } else if (!fullWithSummaryCount) {
        if (info.indexedSummaries) notes.push(`本轮命中的旧楼未匹配到可单独带入的摘要（索引池共 ${info.indexedSummaries} 条楼层摘要）。`);
        else if (info.indexedSummaries === 0 && !info.ordinarySummaries) notes.push('本轮检索范围内没有可单独召回的楼层摘要。可到「总结」查看已保存的摘要。');
      }
    }
    if (!searching && info.selected > hits.length) notes.push(`有 ${info.selected - hits.length} 条未能放入本轮记忆预算。`);
    if (info.ranking) notes.push(info.ranking);
    const trace = !searching ? info.deliveryTrace : null;
    const traceHtml = trace && trace.counts ? (() => {
      const c = trace.counts;
      const dropped = (trace.vectorHits || []).filter(v => v.status !== 'sent');
      const sentDirect = (trace.summaries || []).filter(s => s.status === 'direct');
      return `<details class="story-query-details"><summary>送出与淘汰明细（直注 ${c.directSummaries || 0} · 召回 ${c.sentVectorHits || 0}${c.dedupedDirectHits || c.dedupedHybridHits ? ` · 去重 ${(c.dedupedDirectHits || 0) + (c.dedupedHybridHits || 0)}` : ''}${c.droppedVectorHits ? ` · 淘汰 ${c.droppedVectorHits}` : ''}）</summary>
        <div class="story-vein-diag-list">
          ${sentDirect.length ? `<div class="story-vein-diag-sec"><strong>直接注入摘要（${sentDirect.length}）</strong>${sentDirect.slice(0, 6).map(s => `<div>${esc(s.title || s.type)}${s.floor != null ? ` · 第 ${s.floor} 楼` : ''} — ${esc(s.reason)}</div>`).join('')}</div>` : ''}
          ${dropped.length ? `<div class="story-vein-diag-sec"><strong>未选中 / 去重说明（${dropped.length}）</strong>${dropped.slice(0, 8).map(v => `<div>${esc(v.title || v.id)}${v.floor != null ? ` · 第 ${v.floor} 楼` : ''} — ${esc(v.reason)}</div>`).join('')}</div>` : ''}
        </div>
      </details>`;
    })() : '';
    return `<div><strong>${searching ? '试搜命中' : '本轮带入'}</strong>　${esc(tiers || '0 条')}</div>
      ${notes.map(note => `<div>${esc(note)}</div>`).join('')}
      ${traceHtml}
      ${queries.length ? `<details class="story-query-details"><summary>${esc(info.rewrite)} · 查看 ${queries.length} 条检索句</summary>
      <ol>${queries.map(text => `<li>${esc(text)}</li>`).join('')}</ol></details>` : ''}`;
  }

  function renderVectorTab(s) {
    const v = s.vector || {};
    const ov = s.overview || {};
    const providerTag = v.effectiveProvider === 'phone'
      ? '小手机向量模型'
      : v.effectiveProvider === 'custom-openai'
        ? '自定义嵌入接口'
        : '本地轻量检索';

    const hits = vectorSearchHits !== null ? vectorSearchHits : (v.lastRecallHits || []);
    const showingSearch = vectorSearchHits !== null;
    const report = showingSearch ? vectorSearchReport || {} : v;
    const activeSumCount = (s.summaries?.story?.length || 0) + (s.summaries?.stage?.length || 0) + (s.summaries?.epic?.length || 0);
    const activeCardCount = (s.facts?.cards || []).filter(c => c.status === 'active').length;
    const statusSub = v.indexing
      ? `正在建索引：${v.progress?.done || 0} / ${v.progress?.total || 0}`
      : v.enabled
        ? `已索引 ${v.indexedCount || 0} 段 · 覆盖 ${v.sourceCount || 0} 楼 · ${providerTag}${v.dirty ? '（待刷新）' : ''}`
        : `自动联想已关 · 可直接本地免费搜摘要、档案与楼层`;

    const hasDiagTelemetry = Boolean(
      report.recallDiagnostics || report.lastRecallSkippedReason || (!showingSearch && v.lastRecallReused)
      || report.lastRewriteIntent || (!showingSearch && v.graphFunnel?.graphHitCount > 0)
      || report.hierarchyDiagnostics?.enabled || report.temporalDiagnostics?.enabled
      || report.adaptiveDiagnostics?.enabled || report.recallTimings
      || (!showingSearch && v.lastInjectedMemoryText)
    );

    const recallLayerSub = v.enabled
      ? (v.lastRecallReused ? '已复用上次回忆' : (v.lastRecallHits?.length ? '已进入本轮上下文' : (v.lastRecallSkippedReason ? '本轮无需翻找' : '等待下轮触发')))
      : '上方可免费本地直搜';

    const promptSource = ov.lastPromptSource || (ov.lastPromptAvailable ? 'captured' : 'none');
    const lastSendTitle = promptSource === 'captured'
      ? '已捕获实发请求'
      : (promptSource === 'itemized' ? '仅有历史简录' : '尚无实发记录');
    const lastSendSub = promptSource === 'captured'
      ? (ov.lastPromptChangedSinceSend
        ? '发包后有新改动 · 核对 ›'
        : (ov.lastPromptMessageCount ? `已抓 ${ov.lastPromptMessageCount} 段发包原文 ›` : '核对上次实际发包 ›'))
      : (promptSource === 'itemized'
        ? '酒馆简录，未抓实发全包 ›'
        : '发一条消息后捕获，看槽位 ›');

    const injEnabled = s.settings?.injection?.enabled !== false;
    const fourLayersHtml = `${groupTitle('记忆四层透视', `<button type="button" class="text-button" data-action="open-inspector">提示词检查器 ›</button>`)}
      <div class="story-layer-grid" aria-label="记忆四层状态区分">
        <button type="button" class="story-layer-tile" data-action="tab" data-value="summary">
          <small>① 已保存记忆</small>
          <strong>${activeSumCount} 段总结 · ${activeCardCount} 档案</strong>
          <span>覆盖 ${ov.coveredFloors || 0}/${ov.assistantFloors || 0} 楼 ›</span>
        </button>
        <button type="button" class="story-layer-tile" data-action="open-planned-injection">
          <small>② 预计下轮带入</small>
          <strong>${injEnabled ? `≈ ${(ov.totalTokens || 0).toLocaleString()} tok` : '注入已关闭'}</strong>
          <span>${injEnabled ? '已选入当前注入槽位 ›' : '已保存记忆不自动带入 ›'}</span>
        </button>
        <button type="button" class="story-layer-tile" data-action="open-inspector">
          <small>③ 上次实际发送</small>
          <strong>${esc(lastSendTitle)}</strong>
          <span>${esc(lastSendSub)}</span>
        </button>
        <button type="button" class="story-layer-tile" data-action="vector-clear-search">
          <small>④ 本轮召回内容</small>
          <strong>${v.enabled ? `${(v.lastRecallHits || []).length} 段回忆` : '未启用'}</strong>
          <span>${esc(recallLayerSub)}</span>
        </button>
      </div>`;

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
      <div class="group">
        ${toggle('vector-enabled', '自动联想旧剧情', v.enabled, '发消息前自动检索相关旧剧情并注入上下文。')}
        <div class="setting-row">
          <span class="switch-label story-mem-status-line"><small>${esc(statusSub)}</small></span>
        </div>
        ${v.lastIndexError ? `<div class="setting-row"><span class="switch-label" style="color:var(--danger,#c43b52)">${esc(v.lastIndexError)}</span></div>` : ''}
      </div>

      <div class="story-search-row">
        <input type="search" class="search" data-field="vector-query" aria-label="搜索旧剧情：本地免费搜已保存摘要、档案、历程与正文楼层" placeholder="搜人物、物品或 #楼层" value="${esc(vectorQuery)}">
        ${btn('vector-search', '搜索', 'primary', s.busy ? 'disabled' : '')}
      </div>

      ${hitsSectionHtml}
      ${fourLayersHtml}

      <details class="story-details story-pro-diag" data-pro-diag${proDiagOpen ? ' open' : ''}>
        <summary>专业检索诊断与索引维护（高级）</summary>
        <div class="story-details-body">
          <div class="story-action-bar">
            <button type="button" class="primary" data-action="vector-index" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('refresh')}<span>更新索引</span></button>
            <button type="button" class="secondary" data-action="vector-rebuild" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('layers')}<span>重建索引</span></button>
            ${v.hierarchyRecallEnabled ? `<button type="button" class="secondary" data-action="vector-rebuild-hierarchy" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('branch')}<span>重建目录索引</span></button>` : ''}
            <button type="button" class="secondary" data-action="vector-export-diag">${icon('download')}<span>导出诊断</span></button>
          </div>
          ${v.hierarchyRecallEnabled || v.hierarchyStats?.ready ? `<div class="story-scene-box">
            <div><strong>目录索引</strong>：${v.hierarchyStats?.ready ? `长篇 ${v.hierarchyStats.epicCount || 0} · 阶段 ${v.hierarchyStats.stageCount || 0} · 场景 ${v.hierarchyStats.sceneCount || 0}${v.hierarchyStats.independentCount ? ` · 独立来源 ${v.hierarchyStats.independentCount}` : ''}（${HIERARCHY_MODE_LABELS[v.hierarchyStats.lastBuildMode] || '就绪'} · ${Number(v.hierarchyStats.lastBuildMs || 0)} ms）` : '已启用实验开关 · 首次召回或点击上方按钮即可增量构建（0 模型请求）'}</div>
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
    view.draw(`${renderHeader(s)}${body}`);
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
    openSheet(`${sec.label}（约 ${sec.tokens} tokens）`, `<div class="story-sheet-stack">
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

  function openGenerationDialog(kind = 'stage') {
    const isEpic = kind === 'epic';
    const title = isEpic ? '整理成多次总结' : '整理成阶段总结';
    const initial = ctx.api.storyPreviewGeneration
      ? ctx.api.storyPreviewGeneration({ kind })
      : null;
    if (!initial) {
      ctx.api.storyGenerate({ kind }).then(() => { ctx.notify('总结任务已触发'); refresh(); });
      return;
    }
    const cfg = {
      mode: initial.config?.mode || 'all',
      count: Number(initial.config?.count || (isEpic ? 5 : 10)),
      range: String(initial.config?.range || ''),
      batch: !!initial.config?.batch,
      includeCovered: !!initial.config?.includeCovered,
      validOnly: initial.config?.validOnly !== false,
      sourceMode: initial.config?.sourceMode || 'auto',
    };

    let latestPreview = initial;
    const computePreview = () => {
      latestPreview = ctx.api.storyPreviewGeneration({ kind, targetConfig: cfg });
      return latestPreview;
    };

    const renderBody = () => {
      const pv = computePreview();
      const warnLines = [];
      if (pv.gaps?.length) warnLines.push(`所选范围中存在 ${pv.gaps.length} 个未摘要楼层（如第 ${pv.gaps.slice(0, 6).join('、')} 楼），建议先补写再总结。`);
      if (pv.tooLong > 0) warnLines.push(`单次材料约 ${pv.tooLong.toLocaleString()} 字超出推荐长度，建议改用「分批」生成。`);

      return `<div class="story-sheet-stack">
        <div class="story-gen-summary">
          <strong>${pv.count ? `${pv.count} 条材料${pv.range ? ` · ${esc(pv.range)}` : ''} · 约 ${pv.textLength.toLocaleString()} 字` : '当前条件下没有可总结的材料'}</strong>
          <small>${pv.count ? `预计总结写到约 ${pv.targetChars.toLocaleString()} 字内 · 共 ${pv.requests} 次请求` : '可切换上方来源或勾选「重新整理（含已并入上级）」后再试。'}</small>
        </div>
        ${warnLines.length ? `<div class="story-gen-warn">${warnLines.map(w => `<div>${esc(w)}</div>`).join('')}</div>` : ''}

        ${isEpic ? `<div class="story-gen-group">
          ${groupTitle('总结来源（可逐级往上再总结）')}
          <div class="segmented" role="group" aria-label="多次总结来源">
            ${[
              ['auto', '自动'],
              ['stage', `阶段总结 ${pv.sourceCounts?.stage ?? 0}`],
              ['epic', `多次再总结 ${pv.sourceCounts?.epic ?? 0}`],
            ].map(([val, lbl]) => `<button type="button" data-gen-source="${val}" aria-pressed="${cfg.sourceMode === val}">${esc(lbl)}</button>`).join('')}
          </div>
        </div>` : ''}

        <div class="story-gen-group">
          ${groupTitle('用哪些材料')}
          <label class="story-gen-option${cfg.mode === 'all' ? ' is-picked' : ''}">
            <input type="radio" name="storyGenMode" value="all" ${cfg.mode === 'all' ? 'checked' : ''}>
            <span>全部没整理的</span>
            <span class="story-pill">${pv.availableTotal} 条</span>
          </label>
          <label class="story-gen-option${cfg.mode === 'oldest' ? ' is-picked' : ''}">
            <input type="radio" name="storyGenMode" value="oldest" ${cfg.mode === 'oldest' ? 'checked' : ''}>
            <span>最早的几条</span>
            <input type="number" class="story-gen-inline" data-field="genCount" min="1" max="200" value="${esc(cfg.count)}" aria-label="最早条数">
          </label>
          <label class="story-gen-option${cfg.mode === 'range' ? ' is-picked' : ''}">
            <input type="radio" name="storyGenMode" value="range" ${cfg.mode === 'range' ? 'checked' : ''}>
            <span>指定楼层</span>
            <input type="text" class="story-gen-inline-wide" data-field="genRange" value="${esc(cfg.range)}" placeholder="0-20, 35-50" aria-label="指定楼层范围">
          </label>
        </div>

        <div class="story-gen-group">
          ${groupTitle('生成几章')}
          <label class="story-gen-option${!cfg.batch ? ' is-picked' : ''}">
            <input type="radio" name="storyGenBatch" value="single" ${!cfg.batch ? 'checked' : ''}>
            <span>合成一章</span>
          </label>
          <label class="story-gen-option${cfg.batch ? ' is-picked' : ''}">
            <input type="radio" name="storyGenBatch" value="batch" ${cfg.batch ? 'checked' : ''}>
            <span>分批，每章用</span>
            <input type="number" class="story-gen-inline" data-field="genBatchCount" min="1" max="200" value="${esc(cfg.count)}" aria-label="每批条数">
          </label>
        </div>

        <details class="story-details" data-gen-details="samples">
          <summary>看材料开头（前 ${pv.samples?.length || 0} 条）</summary>
          <div class="story-details-body">
            ${pv.samples?.length ? pv.samples.map(sp => `<div class="story-gen-sample"><b>${esc(sp.where || '摘要')}</b><div>${esc(sp.text)}</div></div>`).join('') : '<div class="story-scene-box"><div>暂无预览样本。</div></div>'}
          </div>
        </details>

        <details class="story-details" data-gen-details="more">
          <summary>更多选项（重新整理 · 有效材料）</summary>
          <div class="story-details-body">
            ${toggle('genIncludeCovered', '重新整理（包含已并入上级的材料）', cfg.includeCovered)}
            ${toggle('genValidOnly', '只选当前有效材料', cfg.validOnly)}
          </div>
        </details>

        <p class="story-gen-note">生成完成后会先放入待确认草稿，核对无误即可一键应用到长期记忆。</p>
      </div>`;
    };

    const actionLabel = () => latestPreview.count > 0 ? `生成（${latestPreview.requests} 次请求）` : '暂无可生成材料';
    const d = openSheet(title, renderBody(), [
      {
        label: actionLabel(),
        style: 'primary',
        disabled: latestPreview.count <= 0,
        onClick: async sheet => {
          if (latestPreview.count <= 0) return;
          sheet.close();
          await ctx.api.storyGenerate({ kind, targetConfig: { ...cfg } });
          ctx.notify(`${isEpic ? '多次总结' : '阶段总结'}任务已完成`);
          refresh();
        },
      },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ]);

    const redraw = (refocusSelector = '') => {
      const opened = [...d.body.querySelectorAll('details[open]')].map(el => el.dataset.genDetails);
      d.setContent(renderBody());
      for (const el of d.body.querySelectorAll('details[data-gen-details]')) {
        if (opened.includes(el.dataset.genDetails)) el.open = true;
      }
      d.setActionLabel(0, actionLabel(), latestPreview.count <= 0);
      if (refocusSelector) {
        const el = d.body.querySelector(refocusSelector);
        if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch {} }
      }
    };

    d.body.addEventListener('click', e => {
      const srcBtn = e.target.closest('[data-gen-source]');
      if (srcBtn) {
        cfg.sourceMode = srcBtn.dataset.genSource;
        redraw();
      }
    });
    d.body.addEventListener('change', e => {
      if (e.target.name === 'storyGenMode') { cfg.mode = e.target.value; redraw(); }
      else if (e.target.name === 'storyGenBatch') { cfg.batch = e.target.value === 'batch'; redraw(); }
      else if (e.target.matches('[data-field="genIncludeCovered"]')) { cfg.includeCovered = !!e.target.checked; redraw(); }
      else if (e.target.matches('[data-field="genValidOnly"]')) { cfg.validOnly = !!e.target.checked; redraw(); }
    });
    d.body.addEventListener('input', e => {
      if (e.target.matches('[data-field="genCount"]')) {
        cfg.mode = 'oldest';
        cfg.count = Math.max(1, Number(e.target.value || 1));
        redraw('[data-field="genCount"]');
      } else if (e.target.matches('[data-field="genBatchCount"]')) {
        cfg.batch = true;
        cfg.count = Math.max(1, Number(e.target.value || 1));
        redraw('[data-field="genBatchCount"]');
      } else if (e.target.matches('[data-field="genRange"]')) {
        cfg.mode = 'range';
        cfg.range = e.target.value;
        redraw('[data-field="genRange"]');
      }
    });
  }

  function openArchiveDialog() {
    const a = snap?.archive || {};
    const auto = snap?.settings?.automation || {};
    const policyText = a.autoHideEnabled
      ? `永远只留最近 ${a.preserveRecent ?? 10} 楼（隐藏助手）`
      : auto.hideOnCommit
        ? `阶段总结保存时隐藏已总结旧楼（多留最近 ${auto.autoHidePreserveRecent ?? 2} 楼）`
        : a.sendTrimSkipCovered
          ? `不隐藏聊天框（发给模型时自动跳过已总结旧楼，留最近 ${a.sendTrimKeepRecent ?? 10} 楼原文）`
          : '未开启自动隐藏或发送精简（可手动操作）';
    const d = openSheet('楼层收纳工具', `<div class="story-sheet-stack">
      <div class="story-scene-box">
        <div><strong>总楼层</strong>：${a.totalMessages || 0} 楼 · <strong>已写进总结</strong>：${a.coveredCount || 0} 楼 · <strong>当前已隐藏</strong>：${a.hiddenCount || 0} 楼</div>
        <div><strong>自动策略</strong>：${esc(policyText)}</div>
      </div>
      <div class="story-action-bar">
        <button type="button" class="secondary" data-arch="hideCovered">隐藏已总结旧楼</button>
        <button type="button" class="secondary" data-arch="restoreAll">恢复全部隐藏</button>
      </div>
      <div class="group pad">
        ${field('手动立刻只留最近几楼（含你和 AI）', input('preserveRecent', a.preserveRecent ?? 10, 'number', 'min="2" max="200"'), '只立刻执行一次，按酒馆总楼层计算；如需长期自动保持，请点下方「去设置切换策略」。')}
        ${field('按楼层号隐藏（如 1-20, 25）', input('hideRange', '', 'text', 'placeholder="例如 1-20, 25"'))}
        <div class="story-action-bar">
          <button type="button" class="secondary" data-arch="hideBeforeRecent">立刻只留最近楼</button>
          <button type="button" class="secondary" data-arch="rangeHide">隐藏指定范围</button>
        </div>
      </div>
    </div>`, [
      { label: '去设置切换策略', style: 'primary', onClick: sheet => {
        sheet.close();
        openSettingsDialog();
      } },
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
    d.body.addEventListener('click', async e => {
      const btnEl = e.target.closest('[data-arch]');
      if (!btnEl) return;
      const action = btnEl.dataset.arch;
      const preserveRecent = Number(d.body.querySelector('[data-field="preserveRecent"]')?.value || 10);
      const range = String(d.body.querySelector('[data-field="hideRange"]')?.value || '').trim();
      try {
        if (action.startsWith('hide') || action === 'rangeHide') {
          if (!await ctx.confirm('隐藏酒馆消息？','此操作会修改酒馆楼层状态。未总结的楼层也可能从模型上下文中消失，可在这里恢复。',{over:true})) return;
        }
        const beforeHidden = Number(a.hiddenCount || 0);
        const nextSnap = await ctx.api.storyHideFloors({ action, preserveRecent, range });
        const afterHidden = Number(nextSnap?.archive?.hiddenCount ?? beforeHidden);
        if (action === 'hideCovered') {
          const delta = Math.max(0, afterHidden - beforeHidden);
          ctx.notify(delta > 0 ? `已隐藏 ${delta} 个已总结旧楼` : '没有可隐藏的新增已总结旧楼（请先保存阶段总结，或已在保留范围内）');
        } else if (action === 'restoreAll') {
          const delta = Math.max(0, beforeHidden - afterHidden);
          ctx.notify(delta > 0 ? `已恢复 ${delta} 个隐藏楼层` : '当前没有可恢复的隐藏楼层');
        } else {
          ctx.notify('楼层状态已更新');
        }
        d.close();
        refresh();
      } catch (error) {
        ctx.notify(error.message, { error: true });
      }
    });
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
        ${drafts.length ? drafts.map(dr => `<div class="story-draft-card" data-draft-id="${esc(dr.id)}">
          <div class="story-card-head">
            <span class="story-pill accent">${esc(dr.kindLabel)}</span>
            <span class="story-card-title">${esc(dr.title)}</span>
            ${dr.range ? `<span class="story-pill">${esc(dr.range)}</span>` : ''}
          </div>
          ${dr.isFacts && dr.factsPreviewSummary ? `<div class="story-draft-summary">有效改动：<strong>${esc(dr.factsPreviewSummary)}</strong></div>` : ''}
          ${dr.isFacts && dr.factsRepairs?.length ? `<details class="story-draft-audit"><summary>已自动修复 ${dr.factsRepairs.length} 处格式问题</summary><ul>${dr.factsRepairs.slice(0, 12).map(r => `<li><code>${esc(r.path || '$')}</code> · ${esc(r.reason || `${r.from || ''} → ${r.to || ''}`)}</li>`).join('')}</ul></details>` : ''}
          ${dr.isFacts && dr.factsQuarantined?.length ? `<div class="story-draft-quarantine"><strong>已隔离 ${dr.factsQuarantined.length} 条存疑操作（未自动写入）</strong><ul>${dr.factsQuarantined.slice(0, 12).map(q => `<li><strong>${esc(q.summary || q.path || '存疑项')}</strong>：${esc(q.reason || '需人工核对')}</li>`).join('')}</ul></div>` : ''}
          ${dr.inputError ? `<p style="margin:0;font-size:12px;color:var(--danger,#c43b52)">${esc(dr.inputError)}</p>` : ''}
          <textarea class="story-draft-textarea" data-draft-text rows="6" aria-label="编辑草稿内容">${esc(dr.content)}</textarea>
          <div class="story-draft-acts">
            ${dr.isFacts && dr.factsQuarantined?.length
              ? `<button type="button" class="primary" data-draft-act="applyValid">仅应用有效部分</button>
                 <button type="button" class="secondary" data-draft-act="reparse">重新核对</button>
                 <button type="button" class="secondary" data-draft-act="apply">保存应用</button>`
              : `<button type="button" class="primary" data-draft-act="apply">保存应用</button>
                 ${dr.isFacts ? '<button type="button" class="secondary" data-draft-act="reparse">重新核对</button>' : '<button type="button" class="secondary" data-draft-act="regenerate">重生成</button>'}`}
            <button type="button" class="danger" data-draft-act="discard">丢弃</button>
          </div>
        </div>`).join('') : '<div class="story-scene-box"><div>当前没有待确认草稿。</div></div>'}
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
    const d = openSheet('草稿审核与任务队列', renderBody(), [
      ...(snap?.drafts?.length ? [{ label: '全部应用', style: 'primary', onClick: async sheet => {
        const res = await ctx.api.storyReviewDraft({ action: 'applyAll' });
        snap = res || loadSnapshot();
        const rv = res?.reviewResult;
        const left = rv ? rv.remainingCount : (snap?.drafts?.length || 0);
        if (left > 0 || rv?.partial) {
          ctx.notify(`已保存 ${rv?.committedCount || 0} 条，剩余 ${left} 条未通过核验（草稿已保留）`, { error: true });
          sheet.setContent(renderBody());
        } else if ((rv?.committedCount || 0) > 0) {
          ctx.notify('已应用全部草稿');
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
          if (action === 'discard' && !await ctx.confirm('丢弃这份剧情草稿？', '草稿和这次手动修改的内容都会移除。', {over: true})) return;
          if (action === 'regenerate' && !await ctx.confirm('重新生成这份草稿？', '生成完成后会换掉当前草稿和这次修改。', {over: true})) return;
          if (action === 'applyValid' && !await ctx.confirm('仅应用有效部分？', '将写入已通过核验的有效改动，并跳过草稿中列出的存疑操作；来源进度会按本次结果推进。', {over: true})) return;
          if (!d.live) return;
          const res = await ctx.api.storyReviewDraft({ id, action, content });
          snap = res || loadSnapshot();
          if (action === 'apply' || action === 'applyValid') {
            if (res?.reviewResult?.ok && res?.reviewResult?.committedCount > 0) {
              ctx.notify(action === 'applyValid' ? '已应用有效部分并跳过存疑项' : '草稿已保存到长期记忆');
            }
          } else if (action === 'reparse') {
            if (res?.reviewResult?.ok) {
              const qCount = res.reviewResult.quarantined?.length || 0;
              ctx.notify(qCount ? `本地核对完成：仍有 ${qCount} 条存疑项` : '本地核对通过，可以直接保存应用');
            } else {
              ctx.notify(res?.reviewResult?.error || '本地核对未通过，请检查 JSON 内容', { error: true });
            }
          } else {
            ctx.notify(action === 'regenerate' ? '草稿已重新生成' : '操作已完成');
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

  function openImportExternalDialog() {
    const chatToken = snap.chatToken;
    let fileTicket = 0;
    let parsedPreview = { format: 'text', formatLabel: '纯文本', truncated: false, chunks: [], totalChars: 0 };
    let titleTouched = false;
    let running = false;

    const previewHtml = () => {
      if (parsedPreview.error) return `<span class="story-bf-err">${esc(parsedPreview.error)}</span>`;
      if (!parsedPreview.chunks.length) {
        return '支持别的记忆插件导出的总结、Markdown 表格、世界书 JSON 或纯文本，<strong>0 API 消耗</strong>直接写入剧情记忆。';
      }
      return `已识别 <strong>${esc(parsedPreview.formatLabel)}</strong> · 将拆成 <strong>${parsedPreview.chunks.length}</strong> 条摘要（约 ${esc(formatCharCount(parsedPreview.totalChars))}）· <strong>0 API 入库</strong>`;
    };

    const d = openSheet('导入外部记忆', `<div class="story-sheet-stack">
      <div class="story-ext-toolbar">
        <button type="button" class="secondary story-ext-pick-btn" data-ext-pick>${icon('import')}<span>从文件读取（txt/md/json/csv）</span></button>
        <input type="file" accept=".txt,.md,.json,.csv,text/*,application/json" data-ext-file hidden>
      </div>
      ${field('粘贴外部记忆内容（任意格式均可）', textArea('extText', '', 'rows="6" placeholder="把别的记忆库总结、世界书 JSON、表格或纯文本直接粘在这里…"'))}
      <div class="story-live-preview" data-ext-preview>${previewHtml()}</div>
      <div class="story-bf-grid">
        ${field('记忆标题', input('extTitle', '外部导入记忆', 'text', 'maxlength="40" placeholder="例如：前 1800 楼记忆"'))}
        ${field('覆盖楼层（可选）', input('extRange', '', 'text', 'placeholder="例如 1-1800"'))}
      </div>
      ${field('切分方式', select('extSplit', 'auto', [
        ['auto', '自动按章节与字数拆分（推荐）'],
        ['single', '合并为 1 条完整记忆'],
      ]))}
      ${toggle('extConsolidate', '提炼新增记忆的事实卡（消耗 API）', false, '仅提炼本次新增的记忆。内容较多时会分批调用文字模型。')}
    </div>`, [
      { label: '导入记忆', style: 'primary', disabled: true, onClick: async sheet => {
        if (running) return;
        const text = sheet.body.querySelector('[data-field="extText"]')?.value || '';
        const title = sheet.body.querySelector('[data-field="extTitle"]')?.value || '';
        const range = sheet.body.querySelector('[data-field="extRange"]')?.value || '';
        const splitMode = sheet.body.querySelector('[data-field="extSplit"]')?.value || 'auto';
        const consolidateFacts = Boolean(sheet.body.querySelector('[data-field="extConsolidate"]')?.checked);
        if (!text.trim()) { ctx.notify('请先粘贴或选择要导入的记忆内容', { error: true }); return; }
        if (consolidateFacts) {
          const ok = await ctx.confirm(
            '导入并提炼事实卡片？',
            `记忆免费入库。本次预览共 ${parsedPreview.chunks.length} 条，仅提炼新增记忆，可能分多次调用文字模型并产生费用。`,
            { over: true },
          );
          if (!ok || !sheet.live) return;
        }
        running = true;
        sheet.setActionLabel(0, consolidateFacts ? '正在导入并提炼…' : '正在导入…', true);
        try {
          const res = await ctx.api.storyImportExternal({ text, title, range, splitMode, consolidateFacts, chatToken });
          if (!sheet.live) return;
          const imp = res?.imported || {};
          const parts = [`已导入 ${imp.added ?? 0} 条外部记忆`];
          if (imp.linked) parts.push(`已为 ${imp.linked} 条记忆补充来源楼层`);
          if (imp.skipped) parts.push(`跳过 ${imp.skipped} 条重复`);
          if (consolidateFacts && imp.consolidated) {
            if (['failed', 'error'].includes(imp.consolidated.status)) parts.push(`事实提炼失败：${imp.consolidated.message || '请稍后手动整理'}`);
            else if (imp.consolidated.message) parts.push(imp.consolidated.message);
            else parts.push('已完成事实卡提炼');
          }
          sheet.close();
          ctx.notify(parts.join('，'));
          refresh();
        } catch (error) {
          running = false;
          updatePreview();
          ctx.notify(error?.message || String(error), { error: true });
        }
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ]);

    const updatePreview = () => {
      if (!d.live || running) return;
      const text = d.body.querySelector('[data-field="extText"]')?.value || '';
      const title = d.body.querySelector('[data-field="extTitle"]')?.value || '';
      const splitMode = d.body.querySelector('[data-field="extSplit"]')?.value || 'auto';
      const consolidateFacts = Boolean(d.body.querySelector('[data-field="extConsolidate"]')?.checked);
      parsedPreview = parseExternalMemoryInput(text, { title, splitMode });
      const box = d.body.querySelector('[data-ext-preview]');
      if (box) box.innerHTML = previewHtml();
      const count = parsedPreview.chunks.length;
      const btnText = !count
        ? '导入记忆'
        : consolidateFacts
          ? `导入 ${count} 条并提炼卡片`
          : `导入 ${count} 条记忆（0 API）`;
      d.setActionLabel(0, btnText, count === 0);
    };

    memorySheet = { dialog: d, chatToken };
    d.body.addEventListener('input', e => {
      if (e.target.matches('[data-field="extText"]')) fileTicket++;
      if (e.target.matches('[data-field="extTitle"]')) titleTouched = true;
      if (e.target.matches('[data-field="extText"],[data-field="extTitle"]')) updatePreview();
    });
    d.body.addEventListener('change', async e => {
      if (e.target.matches('[data-field="extSplit"],[data-field="extConsolidate"]')) {
        updatePreview();
        return;
      }
      if (e.target.matches('[data-ext-file]')) {
        const file = e.target.files?.[0];
        if (!file) return;
        const ticket = ++fileTicket;
        try {
          const content = typeof file.text === 'function'
            ? await file.text()
            : await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ''));
              reader.onerror = () => reject(new Error('读取文件失败'));
              reader.readAsText(file);
            });
          if (!d.live || running || ticket !== fileTicket || chatToken !== snap.chatToken) return;
          const textEl = d.body.querySelector('[data-field="extText"]');
          if (textEl) textEl.value = content;
          const titleEl = d.body.querySelector('[data-field="extTitle"]');
          if (titleEl && !titleTouched && file.name) {
            const cleanName = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 36);
            if (cleanName) titleEl.value = cleanName;
          }
          updatePreview();
          ctx.notify(`已读取「${file.name}」`);
        } catch (error) {
          ctx.notify(error?.message || '读取文件失败', { error: true });
        } finally {
          e.target.value = '';
        }
      }
    });
    d.body.addEventListener('click', e => {
      if (e.target.closest('[data-ext-pick]')) {
        d.body.querySelector('[data-ext-file]')?.click();
      }
    });
    updatePreview();
  }

  function openBackfillDialog() {
    const chatToken = snap.chatToken;
    const missing = snap?.overview?.missingFloors || 0;
    const totalMsgs = snap?.overview?.totalMessages || snap?.messageCount || 0;
    const defaultMode = (missing > 30 || totalMsgs > 80) ? 'backfill' : 'missing';
    const modeDefaults = mode => mode === 'backfill'
      ? { batch: 50, maxBatch: 100, chars: 16000, minChars: 4000, maxChars: 60000, stepChars: 2000 }
      : { batch: 5, maxBatch: 20, chars: 10000, minChars: 3000, maxChars: 30000, stepChars: 1000 };
    const initDef = modeDefaults(defaultMode);
    let latestPreview = null;

    const previewText = pv => {
      if (!pv) return `当前检测到 <strong>${missing}</strong> 个助手楼层还没有摘要。`;
      if (pv.error) return `<span class="story-bf-err">${esc(pv.error)}</span>`;
      if (!pv.floorCount) return '当前范围内没有待补写的楼层。';
      const avg = pv.avgFloorsPerBatch ? `（均 ${pv.avgFloorsPerBatch} 楼/批）` : '';
      return `待补写 <strong>${pv.floorCount}</strong> 楼（约 ${esc(formatCharCount(pv.totalChars))}）→ 自适应拆成 <strong>${pv.batchCount}</strong> 批${avg}，预计 <strong>${pv.batchCount}</strong> 次 API${pv.rangeText ? `<span class="story-unit-note">覆盖范围：${esc(pv.rangeText)}</span>` : ''}`;
    };

    const d = openSheet('补写旧聊天摘要', `<div class="story-sheet-stack">
      ${field('补写方式', select('bfMode', defaultMode, [
        ['backfill', '批量压缩（省 API）'],
        ['missing', '逐楼补写（按楼回写）'],
      ]))}
      ${field('楼层范围（留空补写全部缺失楼层）', input('bfRange', '', 'text', 'placeholder="例如 1-500，留空即全部"'))}
      <div class="story-bf-grid">
        ${field('每批最多楼数', input('bfBatch', initDef.batch, 'number', `min="1" max="${initDef.maxBatch}"`))}
        ${field('每批正文字数上限', input('bfChars', initDef.chars, 'number', `min="${initDef.minChars}" max="${initDef.maxChars}" step="${initDef.stepChars}"`))}
      </div>
      <div class="story-live-preview" data-bf-preview>${previewText(null)}</div>
      <button type="button" class="story-bf-tip-link" data-bf-jump-import>
        ${icon('import')}<span>已有总结？导入外部记忆（0 API）</span>
      </button>
    </div>`, [
      { label: '开始补写', style: 'primary', onClick: async sheet => {
        const mode = sheet.body.querySelector('[data-field="bfMode"]')?.value || defaultMode;
        const range = sheet.body.querySelector('[data-field="bfRange"]')?.value || '';
        const def = modeDefaults(mode);
        const batchSize = Number(sheet.body.querySelector('[data-field="bfBatch"]')?.value || def.batch);
        const maxChars = Number(sheet.body.querySelector('[data-field="bfChars"]')?.value || def.chars);
        const planKey = latestPreview?.planKey;
        if (latestPreview?.error) { ctx.notify(latestPreview.error, { error: true }); return; }
        if (latestPreview && latestPreview.batchCount === 0) { ctx.notify('当前范围没有待补写楼层'); return; }
        if (latestPreview && latestPreview.batchCount >= 10) {
          const ok = await ctx.confirm(
            `分 ${latestPreview.batchCount} 批补写？`,
            `预计覆盖 ${latestPreview.floorCount} 楼、调用约 ${latestPreview.batchCount} 次文字模型；生成后先放草稿箱，可随时暂停。`,
            { over: true },
          );
          if (!ok || !sheet.live) return;
        }
        sheet.setActionLabel(0, '正在加入队列…', true);
        try {
          const request = ctx.api.storyBackfill({ mode, range, batchSize, maxChars, planKey, chatToken });
          sheet.close();
          const result = await request;
          const op = result?.operation;
          if (!view.disposed && snap.chatToken === chatToken) ctx.notify(op?.message || '请在草稿箱查看补写进度', { error: Boolean(op?.failed) });
        } catch (err) {
          ctx.notify(err?.message || '补写未完成，请检查队列', { error: true });
        }
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ]);

    memorySheet = { dialog: d, chatToken };
    const updatePreview = () => {
      if (!d.live) return;
      const mode = d.body.querySelector('[data-field="bfMode"]')?.value || defaultMode;
      const range = d.body.querySelector('[data-field="bfRange"]')?.value || '';
      const def = modeDefaults(mode);
      const batchSize = Number(d.body.querySelector('[data-field="bfBatch"]')?.value || def.batch);
      const maxChars = Number(d.body.querySelector('[data-field="bfChars"]')?.value || def.chars);
      latestPreview = ctx.api.storyPreviewBackfill
        ? ctx.api.storyPreviewBackfill({ mode, range, batchSize, maxChars, chatToken })
        : null;
      const box = d.body.querySelector('[data-bf-preview]');
      if (box) box.innerHTML = previewText(latestPreview);
      if (latestPreview) {
        const disabled = Boolean(latestPreview.error || latestPreview.batchCount <= 0);
        const label = latestPreview.error ? '请调整补写设置' : latestPreview.batchCount > 0 ? `开始补写（${latestPreview.batchCount} 批）` : '暂无待补写楼层';
        d.setActionLabel(0, label, disabled);
      }
    };

    d.body.addEventListener('change', e => {
      if (e.target.matches('[data-field="bfMode"]')) {
        const def = modeDefaults(e.target.value);
        const batchEl = d.body.querySelector('[data-field="bfBatch"]');
        const charsEl = d.body.querySelector('[data-field="bfChars"]');
        if (batchEl) { batchEl.max = String(def.maxBatch); batchEl.value = String(def.batch); }
        if (charsEl) {
          charsEl.min = String(def.minChars);
          charsEl.max = String(def.maxChars);
          charsEl.step = String(def.stepChars);
          charsEl.value = String(def.chars);
        }
      }
      updatePreview();
    });
    d.body.addEventListener('input', e => {
      if (e.target.matches('[data-field="bfRange"],[data-field="bfBatch"],[data-field="bfChars"]')) {
        updatePreview();
      }
    });
    d.body.addEventListener('click', e => {
      if (e.target.closest('[data-bf-jump-import]')) {
        d.close();
        openImportExternalDialog();
      }
    });
    updatePreview();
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
          const el = view.root.querySelector(`[data-action="open-fact"][data-id="${originFocusCardId}"]`);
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

  function openSummaryDetail(hash, {
    backStack = [],
    restoreScrollTop = null,
    openVeinSections = null,
    rawMode = false,
    personContext = null,
    scopedHashes = null,
  } = {}) {
    const findSummaryItem = h => {
      const all = [...(snap?.summaries?.epic || []), ...(snap?.summaries?.stage || []), ...(snap?.summaries?.story || [])];
      return { all, item: all.find(r => r.hash === h) || null };
    };
    const { all: initAll, item: initItem } = findSummaryItem(hash);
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

    const d = openSheet(built.parsedMeta.cleanTitle || built.item.title || built.item.kindLabel, built.html, [], {
      headerMoreLabel: '摘要操作',
      headerMore: async previewDialog => {
        const latest = buildDetailView() || built;
        const motifNote = latest.motif.hidden
          ? '当前已隐藏 · 点此自选或恢复自动'
          : (latest.motif.source === 'manual' ? `已自选：${latest.motif.label}` : `自动匹配：${latest.motif.label}`);
        const choice = await menu(ctx, `${latest.parsedMeta.cleanTitle || latest.item.title || latest.item.kindLabel} · 操作`, [
          ...(latest.item.valid !== false && typeof ctx.api.storySetArchiveMotif === 'function'
            ? [{ key: 'motif', icon: 'paint', label: '更换纪念插画', note: motifNote }]
            : []),
          ...(!latest.item.fromFloor ? [{ key: 'edit', icon: 'edit', label: '编辑摘要', note: '修改这条摘要的正文内容' }] : []),
          { key: 'copy', icon: 'copy', label: '复制正文', note: '复制到剪贴板' },
          ...(!latest.item.fromFloor ? [{ key: 'delete', icon: 'trash', label: '删除摘要', note: '从已保存记忆中移除', danger: true }] : []),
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
          ctx.notify('已复制摘要内容');
        } else if (choice === 'delete') {
          if (!await ctx.confirm('删除这条摘要？', '删除后会从已保存记忆中移除，可在需要时重新补写。', { over: true }) || !previewDialog.live) return;
          await ctx.api.storyDeleteSummary({ hash });
          ctx.notify('已删除摘要');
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
        if (personArchive) render();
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
        openSummaryDetail(stepBtn.dataset.stepSummary, { backStack, rawMode: curRawMode, personContext, scopedHashes });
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
          // Circular-jump guard: if jumping back to the exact person on top of backStack, pop cleanly!
          if ((prevRecord?.kind === 'person-full' || prevRecord?.kind === 'person-peek') && prevRecord.cardId === target.id) {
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
      openSummaryDetail(jump.dataset.jumpSummary, { backStack: nextStack });
    });
  }

  function openSummaryEditor(item) {
    openSheet(`编辑 · ${item.title || item.kindLabel}`, `<div class="story-sheet-stack">
      <div class="story-card-meta">
        <span class="story-pill accent">${esc(item.kindLabel)}</span>
        ${item.range ? `<span>${esc(item.range)}</span>` : ''}
      </div>
      ${field('摘要正文', textArea('summaryText', item.content, 'rows="10"'))}
    </div>`, [
      { label: '保存修改', style: 'primary', onClick: async sheet => {
        const text = sheet.body.querySelector('[data-field="summaryText"]')?.value ?? '';
        await ctx.api.storyEditSummary({ hash: item.hash, content: text });
        ctx.notify('摘要已保存');
        sheet.close();
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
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

  function renderSceneJumpListHTML(items = [], emptyHint = '') {
    if (!items.length) return emptyHint ? `<p class="story-preset-note">${esc(emptyHint)}</p>` : '';
    return `<div class="story-dossier-timeline">${items.map(sc => `
      <button type="button" class="story-dossier-tl-item" ${sc.summaryHash ? `data-jump-summary="${esc(sc.summaryHash)}"` : (Number.isInteger(sc.floor) ? `data-jump-floor="${sc.floor}"` : '')}>
        <span class="story-card-head">
          ${Number.isInteger(sc.floor) ? `<span class="story-frame-code">#${sc.floor}</span>` : (sc.range ? `<span class="story-frame-code">${esc(sc.range)}</span>` : '')}
          ${sc.time ? `<span class="story-meta-chip">${esc(sc.time)}</span>` : ''}
          ${sc.roleTag ? `<span class="story-pill accent">${esc(sc.roleTag)}</span>` : ''}
        </span>
        <strong class="story-dossier-tl-title">${esc(sc.title || '剧情记录')}</strong>
        ${sc.excerpt ? `<span class="story-dossier-tl-desc">${esc(sc.excerpt)}</span>` : ''}
      </button>
    `).join('')}</div>`;
  }

  function openFactPreview(initialCard, { backStack = [], restoreScrollTop = null, personSceneTab: initialPersonTab = 'shared', editingField: initialEditingField = null, openFull = false } = {}) {
    if (initialCard?.kind === 'person') {
      if (openFull) openPersonFull(initialCard, { backStack });
      else openPersonPeek(initialCard, { backStack, originFocusCardId: initialCard.id });
      return;
    }
    let card = initialCard;
    let personSceneTab = initialPersonTab;
    let editingField = initialEditingField;
    let placeEventsExpanded = false;

    const prevRecord = backStack.length ? backStack[backStack.length - 1] : null;
    const prevBackLabel = prevRecord
      ? (prevRecord.kind === 'person-full'
        ? `返回人物档案：${prevRecord.title || '原人物'}`
        : prevRecord.kind === 'person-peek'
          ? `返回速览：${prevRecord.title || '原人物'}`
          : prevRecord.kind === 'summary'
            ? `返回总结：${prevRecord.title || '原摘要'}`
            : `返回档案：${prevRecord.title || '原卡片'}`)
      : '';

    const loadDossier = targetCard => loadCardDossier(targetCard);

    let dossier = loadDossier(card);

    const buildStoryDepthHTML = () => {
      if (!dossier) return '';
      const blocks = [];

      if (card.kind === 'person') {
        if (dossier.hasRoleDistinction) {
          const shared = dossier.sharedScenes || [];
          const other = [...(dossier.soloScenes || []), ...(dossier.mentionedScenes || [])];
          const activeTab = personSceneTab === 'other' && other.length ? 'other' : (shared.length ? 'shared' : 'other');
          const shown = activeTab === 'shared' ? shared : other;
          if (shared.length || other.length) {
            blocks.push(`<div class="story-fact-block story-dossier-section">
              <div class="story-fact-block-label">
                <span>相关剧情经历</span>
                <div class="story-mini-seg" role="group" aria-label="人物经历分类">
                  <button type="button" data-person-scene-tab="shared" aria-pressed="${activeTab === 'shared'}">共同在场 ${shared.length}</button>
                  <button type="button" data-person-scene-tab="other" aria-pressed="${activeTab === 'other'}">独自/提及 ${other.length}</button>
                </div>
              </div>
              ${renderSceneJumpListHTML(shown, activeTab === 'shared' ? '暂无已标注的共同在场记录。' : '暂无独自出场或被提及记录。')}
            </div>`);
          }
        } else if (dossier.relatedScenes?.length) {
          blocks.push(`<div class="story-fact-block story-dossier-section">
            <div class="story-fact-block-label"><span>相关剧情记录（${dossier.relatedScenes.length}）</span></div>
            ${dossier.roleDistinctionNote ? `<p class="story-preset-note">${esc(dossier.roleDistinctionNote)}</p>` : ''}
            ${renderSceneJumpListHTML(dossier.relatedScenes)}
          </div>`);
        }

        if (dossier.epistemic?.length) {
          blocks.push(`<details class="story-details story-vein-details" data-dossier-section="epistemic">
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
                  ${ep.summaryHash ? `<button type="button" class="story-inline-link" data-jump-summary="${esc(ep.summaryHash)}">${Number.isInteger(ep.floor) ? `#${ep.floor}` : '来源'} ›</button>` : (Number.isInteger(ep.floor) ? `<button type="button" class="story-inline-link" data-jump-floor="${ep.floor}">#${ep.floor} ›</button>` : '')}
                </div>`;
              }).join('')}
            </div>
          </details>`);
        }
        if (typeof ctx.open === 'function') {
          blocks.push(`<div class="story-journal-bridge">
            <span>立绘、好感度与穿着保存在「手账」</span>
            <button type="button" class="text-button" data-open-journal>去手账 ↗</button>
          </div>`);
        }
      } else if (card.kind === 'relationship') {
        if (dossier.evolution?.length) {
          blocks.push(`<div class="story-fact-block story-dossier-section">
            <div class="story-fact-block-label"><span>关系演进轨迹（${dossier.evolution.length}）</span></div>
            <div class="story-dossier-timeline">${dossier.evolution.map(st => `<button type="button" class="story-dossier-tl-item" ${st.summaryHash ? `data-jump-summary="${esc(st.summaryHash)}"` : (Number.isInteger(st.floor) ? `data-jump-floor="${st.floor}"` : 'disabled')}>
              <span class="story-card-head">
                <span class="story-pill accent">${esc(st.stage || '历程')}</span>
                ${Number.isInteger(st.floor) ? `<span class="story-frame-code">第 ${st.floor} 楼</span>` : ''}
              </span>
              <span class="story-dossier-tl-desc">${esc(st.text)}</span>
            </button>`).join('')}</div>
          </div>`);
        }
        if (dossier.relatedScenes?.length) {
          blocks.push(`<details class="story-details story-vein-details">
            <summary>相关场次（${dossier.relatedScenes.length}）</summary>
            <div class="story-details-body">${renderSceneJumpListHTML(dossier.relatedScenes)}</div>
          </details>`);
        }
      } else if (card.kind === 'item') {
        if (dossier.transfers?.length) {
          blocks.push(`<div class="story-fact-block story-dossier-section">
            <div class="story-fact-block-label"><span>来历与流转履历（${dossier.transfers.length}）</span></div>
            <div class="story-dossier-timeline">${dossier.transfers.map(tr => `<button type="button" class="story-dossier-tl-item${tr.current ? ' is-now' : ''}" ${tr.summaryHash ? `data-jump-summary="${esc(tr.summaryHash)}"` : (Number.isInteger(tr.floor) ? `data-jump-floor="${tr.floor}"` : 'disabled')}>
              <span class="story-card-head">
                <span class="story-pill ${tr.current ? 'solid' : 'accent'}">${esc(tr.label || '记录')}</span>
                ${Number.isInteger(tr.floor) ? `<span class="story-frame-code">第 ${tr.floor} 楼</span>` : ''}
              </span>
              <strong class="story-dossier-tl-title">${esc(tr.holder)}</strong>
              ${tr.note ? `<span class="story-dossier-tl-desc">${esc(tr.note)}</span>` : ''}
            </button>`).join('')}</div>
          </div>`);
        }
        if (dossier.relatedScenes?.length) {
          blocks.push(`<details class="story-details story-vein-details">
            <summary>相关剧情场次（${dossier.relatedScenes.length}）</summary>
            <div class="story-details-body">${renderSceneJumpListHTML(dossier.relatedScenes)}</div>
          </details>`);
        }
      } else if (card.kind === 'place') {
        const previewEvents = dossier.placeEvents || [];
        const overflowEvents = dossier.placeOverflowEvents || [];
        const totalEvents = Number(dossier.placeEventsTotal ?? previewEvents.length);
        const shownEvents = placeEventsExpanded ? [...previewEvents, ...overflowEvents] : previewEvents;
        const remainingCount = Math.max(0, totalEvents - shownEvents.length);
        if (shownEvents.length) {
          const countLabel = remainingCount > 0
            ? `共 ${totalEvents} 幕 · 显示最近 ${shownEvents.length} 幕`
            : `共 ${totalEvents} 幕`;
          blocks.push(`<div class="story-fact-block story-dossier-section">
            <div class="story-fact-block-label"><span>在此发生过的剧情（${countLabel}）</span></div>
            ${renderSceneJumpListHTML(shownEvents)}
            ${!placeEventsExpanded && overflowEvents.length > 0 ? `<button type="button" class="story-dossier-more-btn" data-expand-place-events>展开其余 ${overflowEvents.length} 幕${totalEvents > previewEvents.length + overflowEvents.length ? `（总计 ${totalEvents} 幕）` : ''}</button>` : ''}
            ${placeEventsExpanded && totalEvents > shownEvents.length ? `<p class="story-preset-note">已展开最近 ${shownEvents.length} 幕（该地点共记录 ${totalEvents} 幕）。</p>` : ''}
          </div>`);
        }
        const mentionedEvents = dossier.placeMentionedEvents || [];
        const mentionedTotal = Number(dossier.placeMentionedTotal ?? mentionedEvents.length);
        if (mentionedEvents.length) {
          blocks.push(`<details class="story-details story-vein-details" data-dossier-section="place-mentioned">
            <summary>仅提及 / 计划前往（${mentionedTotal} 幕）</summary>
            <div class="story-details-body">
              <p class="story-preset-note">以下场次实际发生在别处或尚未抵达，不计入本处发生幕数。</p>
              ${renderSceneJumpListHTML(mentionedEvents)}
            </div>
          </details>`);
        }
      } else if (card.kind === 'thread') {
        if (dossier.progress?.length) {
          blocks.push(`<div class="story-fact-block story-dossier-section">
            <div class="story-fact-block-label"><span>伏笔产生与进展（${dossier.progress.length}）</span></div>
            <div class="story-dossier-timeline">${dossier.progress.map(pr => `<button type="button" class="story-dossier-tl-item" ${pr.summaryHash ? `data-jump-summary="${esc(pr.summaryHash)}"` : (Number.isInteger(pr.floor) ? `data-jump-floor="${pr.floor}"` : 'disabled')}>
              <span class="story-card-head">
                <span class="story-pill accent">${esc(pr.tag || '进展')}</span>
                ${Number.isInteger(pr.floor) ? `<span class="story-frame-code">第 ${pr.floor} 楼</span>` : ''}
              </span>
              <span class="story-dossier-tl-desc">${esc(pr.text)}</span>
            </button>`).join('')}</div>
          </div>`);
        }
        if (dossier.participantCards?.length) {
          blocks.push(`<div class="story-fact-block">
            <div class="story-fact-block-label"><span>牵涉人物</span></div>
            <div class="story-subplace-chips">${dossier.participantCards.map(p => p.cardId
              ? `<button type="button" class="story-subplace-chip" data-jump-place="${esc(p.cardId)}">${icon('person')}<span>${esc(p.name)}</span></button>`
              : `<span class="story-pill">${esc(p.name)}</span>`).join('')}</div>
          </div>`);
        }
      } else if (dossier.relatedScenes?.length) {
        blocks.push(`<details class="story-details story-vein-details">
          <summary>相关剧情记录（${dossier.relatedScenes.length}）</summary>
          <div class="story-details-body">${renderSceneJumpListHTML(dossier.relatedScenes)}</div>
        </details>`);
      }

      if (dossier.linkedCards?.length) {
        blocks.push(`<div class="story-fact-block">
          <div class="story-fact-block-label"><span>关联档案</span></div>
          <div class="story-subplace-chips">${dossier.linkedCards.map(lc => lc.cardId
            ? `<button type="button" class="story-subplace-chip" data-jump-place="${esc(lc.cardId)}">${icon(KIND_ICON[lc.kind] || 'branch')}<span>${esc(lc.rel)} → ${esc(lc.target)}</span></button>`
            : `<span class="story-pill">${esc(lc.rel)} → ${esc(lc.target)}</span>`).join('')}</div>
        </div>`);
      }

      return blocks.join('');
    };

    const buildPreviewHtml = () => {
      const kinds = snap?.facts?.kinds || [];
      const meta = kinds.find(k => k.id === card.kind);
      const fieldOrder = meta?.fields || Object.keys(card.fields || {});
      const locked = new Set(card.userFields || []);
      const allCards = snap?.facts?.cards || [];
      const allPlaceCards = allCards.filter(c => c.kind === 'place');
      const placeInfo = card.kind === 'place' ? resolvePlaceHierarchy(card, allPlaceCards) : null;
      const childPlaces = card.kind === 'place'
        ? allPlaceCards.filter(other => other.id !== card.id && resolvePlaceHierarchy(other, allPlaceCards).ancestors.at(-1) === card.name)
        : [];
      const entries = fieldOrder
        .map(key => [key, String(card.fields?.[key] || '').trim()])
        .filter(([, val]) => val);
      const injOn = snap?.settings?.injection?.enabled !== false;
      const detailInjPill = !injOn
        ? ''
        : (card.sentInjected
          ? '<span class="story-pill accent">上轮已发</span>'
          : (card.plannedInjected ? '<span class="story-pill accent">预计下轮带入</span>' : ''));

      return `<div class="story-fact-view">
        ${prevRecord ? `<button type="button" class="story-vein-back" data-vein-back>${icon('back')}<span>${esc(prevBackLabel)}</span></button>` : ''}
        <div class="story-fact-tags">
          <span class="story-kind-badge" data-kind="${esc(card.kind)}">${icon(KIND_ICON[card.kind] || 'book')}<span>${esc(card.kindLabel)}</span></span>
          ${card.pinned ? '<span class="story-pill solid">置顶常驻</span>' : ''}
          ${detailInjPill}
          ${confPillHTML(card.confidence, { showFact: true })}
          ${card.status === 'retired' ? '<span class="story-pill">已结束</span>' : ''}
        </div>
        ${placeInfo?.pathText ? `<div class="story-place-crumb is-detail">${icon('pin')}<span>${esc(placeInfo.pathText)}</span></div>` : ''}
        ${card.aliases?.length || card.triggers?.length ? `<div class="story-scene-box">
          ${card.aliases?.length ? `<div><strong>别名</strong>：${esc(card.aliases.join('、'))}</div>` : ''}
          ${card.triggers?.length ? `<div><strong>触发词</strong>：${esc(card.triggers.join('、'))}</div>` : ''}
        </div>` : ''}
        ${entries.length ? `<div class="story-fact-fields">
          ${entries.map(([key, val]) => {
            const fEv = card.fieldEvidence?.[key];
            const fConf = (fEv?.stale && !locked.has(key)) ? 'guess' : (card.fieldConfidence?.[key] || '');
            const milestones = card.kind === 'relationship' && key === '经历' ? splitMilestones(val) : [];
            const isEditingThis = editingField === key;
            const bodyHtml = isEditingThis
              ? `<div class="story-quick-edit-box">
                  <textarea class="story-draft-textarea story-quick-edit-area" data-quick-edit-input rows="3" aria-label="编辑${esc(key)}">${esc(val)}</textarea>
                  <div class="story-quick-edit-acts">
                    <button type="button" class="secondary" data-quick-edit-cancel="${esc(key)}">取消</button>
                    <button type="button" class="primary" data-quick-edit-save="${esc(key)}">保存并锁定</button>
                  </div>
                </div>`
              : (milestones.length > 1
                ? `<ul class="story-milestone-list">${milestones.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`
                : `<p>${esc(val)}</p>`);
            const evNote = fEv?.note && fEv.note !== fEv.quote ? `（${fEv.note}）` : '';
            const evStale = fEv?.stale && !locked.has(key) ? ' · 原文已变，待复核' : '';
            const evFloorLabel = Number.isInteger(fEv?.floor)
              ? `（第 ${fEv.floor} 楼）`
              : (Number.isInteger(fEv?.sourceFloor) ? `（前情第 ${fEv.sourceFloor} 楼）` : '');
            const evLabel = `依据${evFloorLabel}：${fEv?.quote || ''}${evNote}${evStale}`;
            const evHtml = fEv?.quote
              ? (Number.isInteger(fEv.floor)
                ? `<button type="button" class="story-field-evidence is-clickable" data-jump-floor="${fEv.floor}" data-jump-quote="${esc(fEv.quote)}" title="点击查看第 ${fEv.floor} 楼原文">${icon('book')}<span>${esc(evLabel)}</span></button>`
                : `<div class="story-field-evidence">${icon('book')}<span>${esc(evLabel)}</span></div>`)
              : '';
            return `<div class="story-fact-block">
              <div class="story-fact-block-label">
                <span>${esc(key)}</span>
                <span class="story-fact-block-badges">
                  ${confPillHTML(fConf, { showFact: true })}
                  ${locked.has(key) ? '<span class="story-field-lock">手动锁定</span>' : ''}
                  ${!isEditingThis ? `<button type="button" class="story-quick-edit-btn" data-quick-edit-field="${esc(key)}" aria-label="速改${esc(key)}" title="速改">${icon('edit')}</button>` : ''}
                </span>
              </div>
              ${bodyHtml}
              ${evHtml}
            </div>`;
          }).join('')}
        </div>` : '<div class="story-scene-box"><div>这张档案卡片还没有填写具体内容，点右上角「⋯ → 编辑卡片」即可补充。</div></div>'}
        ${buildStoryDepthHTML()}
        ${childPlaces.length ? `<div class="story-fact-block">
          <div class="story-fact-block-label"><span>下级地点（${childPlaces.length}）</span></div>
          <div class="story-subplace-chips">${childPlaces.map(ch => `<button type="button" class="story-subplace-chip" data-jump-place="${esc(ch.id)}">${icon('pin')}<span>${esc(ch.name)}</span></button>`).join('')}</div>
        </div>` : ''}
        ${card.evidenceFloors?.length ? `<div class="story-card-meta"><span>来源楼层：第 ${esc(card.evidenceFloors.slice(-8).join('、'))} 楼</span></div>` : ''}
      </div>`;
    };

    const previewSheet = openSheet(card.name, buildPreviewHtml(), [], {
      headerMoreLabel: '卡片操作',
      headerMore: async previewDialog => {
        await openCardActionsMenu(card, {
          over: true,
          onAfterEdit: () => previewDialog.close(),
          onAfterDelete: () => previewDialog.close(),
          onAfterChange: () => {
            if (!previewDialog.live) return;
            const freshCard = (snap?.facts?.cards || []).find(c => c.id === card.id);
            if (freshCard) {
              card = freshCard;
              dossier = loadDossier(card);
              redrawInPlace();
            }
          },
        });
      },
    });
    if (previewSheet.body?.closest?.('.sheet')) previewSheet.body.closest('.sheet').classList.add('story-detail-sheet');
    let previewClosedByNav = false;
    previewSheet.onClose(() => {
      if (previewClosedByNav) return;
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
    if (Number.isFinite(restoreScrollTop) && restoreScrollTop > 0) {
      nextFrame(() => { try { previewSheet.body.scrollTop = restoreScrollTop; } catch {} });
    }

    const redrawInPlace = ({ focusSelector = '' } = {}) => {
      const curScroll = previewSheet.body.scrollTop;
      const openSections = [...previewSheet.body.querySelectorAll('details[data-dossier-section]')].filter(el => el.open).map(el => el.dataset.dossierSection);
      previewSheet.setContent(buildPreviewHtml());
      for (const sec of openSections) {
        const el = previewSheet.body.querySelector(`details[data-dossier-section="${sec}"]`);
        if (el) el.open = true;
      }
      previewSheet.body.scrollTop = curScroll;
      if (focusSelector) {
        const targetEl = previewSheet.body.querySelector(focusSelector);
        if (targetEl) targetEl.focus({ preventScroll: true });
      }
    };

    previewSheet.body.addEventListener('keydown', e => {
      if (e.key === 'Escape' && editingField && e.target?.matches?.('[data-quick-edit-input]')) {
        e.preventDefault();
        e.stopPropagation();
        const prevField = editingField;
        editingField = null;
        redrawInPlace({ focusSelector: `[data-quick-edit-field="${prevField}"]` });
      }
    });

    previewSheet.body.addEventListener('click', async e => {
      const backBtn = e.target.closest('[data-vein-back]');
      if (backBtn && prevRecord) {
        previewClosedByNav = true;
        previewSheet.close();
        popBackRecord(backStack);
        return;
      }
      const quickBtn = e.target.closest('[data-quick-edit-field]');
      if (quickBtn) {
        editingField = quickBtn.dataset.quickEditField;
        redrawInPlace({ focusSelector: '[data-quick-edit-input]' });
        return;
      }
      const cancelBtn = e.target.closest('[data-quick-edit-cancel]');
      if (cancelBtn) {
        const prevField = cancelBtn.dataset.quickEditCancel || editingField;
        editingField = null;
        redrawInPlace({ focusSelector: prevField ? `[data-quick-edit-field="${prevField}"]` : '' });
        return;
      }
      const saveBtn = e.target.closest('[data-quick-edit-save]');
      if (saveBtn) {
        const fieldKey = saveBtn.dataset.quickEditSave;
        const inputEl = previewSheet.body.querySelector('[data-quick-edit-input]');
        const nextVal = String(inputEl?.value ?? '');
        const prevVal = String(card.fields?.[fieldKey] || '');
        if (nextVal.trim() === prevVal.trim()) {
          editingField = null;
          ctx.notify(`「${fieldKey}」未改动`);
          redrawInPlace({ focusSelector: `[data-quick-edit-field="${fieldKey}"]` });
          return;
        }
        saveBtn.disabled = true;
        try {
          // Send ONLY the edited field so untouched fields can never be accidentally locked or altered.
          await ctx.api.storySaveFactCard({
            id: card.id,
            fields: { [fieldKey]: nextVal },
          });
          refresh();
          const freshCard = (snap?.facts?.cards || []).find(c => c.id === card.id);
          if (freshCard) {
            card = freshCard;
            dossier = loadDossier(card);
          }
          editingField = null;
          ctx.notify(`已保存「${fieldKey}」并锁定`);
          redrawInPlace({ focusSelector: `[data-quick-edit-field="${fieldKey}"]` });
        } catch (error) {
          saveBtn.disabled = false;
          ctx.notify(error?.message || `保存「${fieldKey}」失败，请重试`, { error: true });
        }
        return;
      }
      if (e.target.closest('[data-expand-place-events]')) {
        placeEventsExpanded = true;
        redrawInPlace();
        return;
      }
      const tabBtn = e.target.closest('[data-person-scene-tab]');
      if (tabBtn) {
        const nextTab = tabBtn.dataset.personSceneTab || 'shared';
        if (nextTab !== personSceneTab) {
          personSceneTab = nextTab;
          redrawInPlace({ focusSelector: `[data-person-scene-tab="${nextTab}"]` });
        }
        return;
      }
      if (e.target.closest('[data-open-journal]') && typeof ctx.open === 'function') {
        previewSheet.close();
        ctx.open('journal');
        return;
      }
      const sumJump = e.target.closest('[data-jump-summary]');
      if (sumJump && sumJump.dataset.jumpSummary) {
        previewClosedByNav = true;
        const nextStack = [...backStack, { kind: 'fact', cardId: card.id, title: card.name, scrollTop: previewSheet.body.scrollTop, personSceneTab }];
        previewSheet.close();
        openSummaryDetail(sumJump.dataset.jumpSummary, { backStack: nextStack });
        return;
      }
      const floorBtn = e.target.closest('[data-jump-floor]');
      if (floorBtn) {
        openFloorExcerptDialog(Number(floorBtn.dataset.jumpFloor), String(floorBtn.dataset.jumpQuote || '').trim(), { over: true });
        return;
      }
      const jump = e.target.closest('[data-jump-place]');
      if (!jump) return;
      const target = (snap?.facts?.cards || []).find(c => c.id === jump.dataset.jumpPlace);
      if (target) {
        if ((prevRecord?.kind === 'person-full' || prevRecord?.kind === 'person-peek') && prevRecord.cardId === target.id) {
          previewClosedByNav = true;
          previewSheet.close();
          popBackRecord(backStack);
          return;
        }
        previewClosedByNav = true;
        const nextStack = [...backStack, { kind: 'fact', cardId: card.id, title: card.name, scrollTop: previewSheet.body.scrollTop, personSceneTab }];
        previewSheet.close();
        openFactPreview(target, { backStack: nextStack });
      }
    });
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
          const lockTag = locked.has(k) ? '<span class="story-field-lock">手动锁定</span>' : '';
          return `<div class="field"><span>${esc(k)}${lockTag}</span><textarea data-fact-field="${esc(k)}" aria-label="${esc(k)}" rows="2" placeholder="${esc(hint)}">${esc(fieldValue(k))}</textarea></div>`;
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

    const d = openSheet(existingCard ? `编辑 · ${existingCard.name}` : preset?.parentPath ? '新建下级地点' : '新建事实卡片', buildForm(), [
      { label: '保存', style: 'primary', onClick: async sheet => {
        const name = String(sheet.body.querySelector('[data-field="cardName"]')?.value || '').trim();
        if (!name) { ctx.notify('请填写卡片名称', { error: true }); return; }
        const split = val => String(val || '').split(/[、,，/]+/).map(s => s.trim()).filter(Boolean);
        const fields = {};
        for (const el of sheet.body.querySelectorAll('[data-fact-field]')) {
          fields[el.dataset.factField] = el.value;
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
          pinned: !!sheet.body.querySelector('[data-field="cardPinned"]')?.checked,
          status: sheet.body.querySelector('[data-field="cardEnded"]')?.checked ? 'retired' : 'active',
        });
        ctx.notify('事实卡片已保存');
        sheet.close();
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
    d.body.addEventListener('change', e => {
      if (e.target.matches('[data-field="cardKind"]')) {
        currentKind = e.target.value;
        d.setContent(buildForm());
      } else if (e.target.matches('[data-field="pickParentPlace"]')) {
        const parentInput = d.body.querySelector('[data-fact-field="所属"]');
        if (parentInput && e.target.value) parentInput.value = e.target.value;
      }
    });
    d.body.addEventListener('click', async e => {
      if (e.target.closest('[data-action="merge-card"]')) {
        const targetId = d.body.querySelector('[data-field="mergeTarget"]')?.value;
        if (!targetId) { ctx.notify('请先选择要合并进去的目标卡片', { error: true }); return; }
        await ctx.api.storyMergeFactCards(targetId, existingCard.id);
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
      const list = loadSnapshot()?.facts?.conflicts || [];
      if (!list.length) return '<div class="story-scene-box"><div>所有冲突都已处理完毕。</div></div>';
      return `<div class="story-sheet-stack">${list.map(c => `<div class="story-conflict-card" data-conflict-id="${esc(c.id)}">
        <div class="story-card-head"><strong>${esc(c.name)}</strong><span class="story-pill accent">${esc(c.field)}</span></div>
        <div class="story-conflict-diff">
          <div><small>当前记录</small>${esc(c.had || c.current || '（空）')}</div>
          <div><small>新剧情说法</small>${esc(c.says || c.proposed || '（空）')}</div>
        </div>
        <div class="story-conflict-acts">
          <button type="button" class="primary" data-conflict-choice="accept">采用新剧情</button>
          <button type="button" class="secondary" data-conflict-choice="keep">保留现状</button>
        </div>
      </div>`).join('')}</div>`;
    };
    const d = openSheet('裁决事实冲突', renderBody(), [
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
    d.body.addEventListener('click', async e => {
      const btnEl = e.target.closest('[data-conflict-choice]');
      if (!btnEl) return;
      const id = btnEl.closest('[data-conflict-id]')?.dataset.conflictId;
      await ctx.api.storyResolveFactConflict(id, btnEl.dataset.conflictChoice);
      ctx.notify('冲突已处理');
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

  async function openCarryOverDialog() {
    let s = snap || loadSnapshot();
    try { s = await ctx.api.storyScan() || s; } catch { /* fall back to cached snapshot */ }
    const epicCount = (s.summaries?.epic || []).length;
    const stageCount = (s.summaries?.stage || []).length;
    const uncoveredCount = Number(s.overview?.unsummarizedStoryCount || 0);
    const factCount = (s.facts?.cards || []).filter(c => c.status !== 'retired').length;
    const totalFloors = Number(s.overview?.totalFloors || 0);
    const existingCap = s.carryCapsule || null;
    let dest = 'same';

    const sheet = openSheet('带着记忆开启新窗口 / 跨卡', `<div class="story-sheet-stack">
      <div class="segmented story-co-seg" role="tablist" aria-label="迁移方式">
        <button type="button" role="tab" data-co-dest="same" aria-pressed="true" aria-selected="true">${icon('branch')}<span>本卡开新窗</span></button>
        <button type="button" role="tab" data-co-dest="capsule" aria-pressed="false" aria-selected="false">${icon('swap')}<span>打包去其他卡</span></button>
      </div>
      <div class="story-scene-box">
        <div><strong>当前窗口</strong> ${help('原聊天会完整留在历史记录里不被删除；可以选择直接给当前角色重开轻装新窗，或打包成记忆胶囊带到另一张时间段角色卡承接。')}：共 ${totalFloors} 楼 · ${epicCount + stageCount} 段阶段/多次总结${uncoveredCount ? ` · ${uncoveredCount} 条未归档近期摘要` : ''} · ${factCount} 张活跃事实卡</div>
        ${existingCap ? `<div class="story-capsule-note"><span>已有暂存胶囊（来自「${esc(existingCap.sourceCardName)}」· ${esc(formatCapsuleCounts(existingCap))}），重新打包会替换它。</span><button type="button" class="story-pill story-pill-btn" data-co-clear-capsule>清除暂存</button></div>` : ''}
      </div>
      <div class="group">
        ${toggle('coSummaries', '带入浓缩长期记忆（多次 / 阶段总结）', true, '把已整理好的前情摘要无损带走。')}
        ${toggle('coFacts', '带入全部剧情事实与主线脉络', true, '保留人物、关系、地点树、物品、线索、设定与便签。')}
        ${toggle('coJournal', '同步带入手账记录', true, '一并迁移当前聊天的手账物品、委托与地点；跨时间段换卡时如不沿用可取消。')}
      </div>
      ${uncoveredCount > 0 ? field(`未归入阶段总结的 ${uncoveredCount} 条近期摘要（含自定义摘要块）`, select('coUncovered', 'carry', [
        ['carry', '一起原样带入（推荐，秒开）'],
        ['stage', '先归并成阶段总结再继续'],
      ])) : ''}
      <div data-co-section="same">
        ${field('顺带接续最近几条对话（0 = 从开场白开始）', select('coRecent', '2', [
          ['0', '0 条（全新开场白，仅带入背景记忆）'],
          ['2', '最近 2 条（1 轮对话，自然衔接当前场景）'],
          ['4', '最近 4 条（2 轮对话）'],
          ['6', '最近 6 条（3 轮对话）'],
        ]))}
      </div>
      <div data-co-section="capsule" hidden>
        <div class="group">
          ${toggle('coCrossStage', '跨阶段模式（默认清空旧场景与地点）', true, '适合同一角色不同时间段的新卡：保留长期经历、关系、物品与伏笔，把旧卡未锁定的“当下处境”归档为过往，并提示模型以新卡设定和开场白为准。如果是同时间点换修版卡可关闭。')}
        </div>
        <div class="story-scene-box">
          <div><strong>使用方式</strong>：打包后原聊天不受任何影响。请手动切换到目标角色卡，新建窗口并选好想用的开场白，再打开「剧情」一键承接。</div>
          <div><strong>说明</strong>：跨卡不改动新卡开场白；若小手机开启了「按角色卡分区」，手机聊天与衣柜不会自动搬迁。</div>
        </div>
      </div>
    </div>`, [
      { label: '开启新窗口', style: 'primary', onClick: async (dlg, btnEl) => {
        const includeSummaries = !!dlg.body.querySelector('[data-field="coSummaries"]')?.checked;
        const includeFacts = !!dlg.body.querySelector('[data-field="coFacts"]')?.checked;
        const includeJournal = !!dlg.body.querySelector('[data-field="coJournal"]')?.checked;
        const uncoveredMode = dlg.body.querySelector('[data-field="coUncovered"]')?.value || 'carry';
        if (dest === 'capsule') {
          const crossStage = !!dlg.body.querySelector('[data-field="coCrossStage"]')?.checked;
          if (!includeSummaries && !includeFacts && !includeJournal) {
            ctx.notify('请至少勾选一项要打包的内容', { error: true });
            return;
          }
          const origLabel = btnEl?.textContent || '打包记忆胶囊';
          if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = includeSummaries && uncoveredCount > 0 && uncoveredMode === 'stage' ? '正在归并阶段总结…' : '正在打包胶囊…';
          }
          try {
            const res = await ctx.api.storyPackCarryOver({ includeSummaries, includeFacts, includeJournal, uncoveredMode, crossStage });
            const parts = [];
            if (res?.stagedBeforeCarry) parts.push(`先归并 ${res.stagedBeforeCarry} 段阶段总结`);
            if (res?.summaryCount) parts.push(`${res.summaryCount} 段总结`);
            if (res?.factCount) parts.push(`${res.factCount} 张事实卡`);
            if (res?.hasJournal) parts.push('含手账');
            const memTip = res?.persisted === false ? '（本地存储已满，已暂存于当前页面内存，刷新前请先承接）' : '，请切到目标角色卡的新窗口打开「剧情」一键承接';
            ctx.notify(`已打包记忆胶囊（${parts.join('、')}）${memTip}`);
            dlg.close();
            refresh();
          } finally {
            if (btnEl) { btnEl.disabled = false; btnEl.textContent = origLabel; }
          }
          return;
        }
        const keepRecentMessages = Number(dlg.body.querySelector('[data-field="coRecent"]')?.value || 0);
        if (!includeSummaries && !includeFacts && !includeJournal && !keepRecentMessages) {
          ctx.notify('请至少勾选一项要带入新窗口的内容', { error: true });
          return;
        }
        const origLabel = btnEl?.textContent || '开启新窗口';
        if (btnEl) {
          btnEl.disabled = true;
          btnEl.textContent = includeSummaries && uncoveredCount > 0 && uncoveredMode === 'stage' ? '正在归并阶段总结…' : '正在开启新窗口…';
        }
        try {
          const res = await ctx.api.storyCarryOverNewChat({ includeSummaries, includeFacts, includeJournal, keepRecentMessages, uncoveredMode });
          const parts = [];
          if (res?.stagedBeforeCarry) parts.push(`先归并 ${res.stagedBeforeCarry} 段阶段总结`);
          parts.push(`带入 ${res?.summaryCount || 0} 段总结`);
          parts.push(`${res?.factCount || 0} 张事实卡`);
          if (res?.tailCount) parts.push(`${res.tailCount} 条近期对话`);
          ctx.notify(`已带着记忆开启新窗口（${parts.join('、')}）`);
          dlg.close();
          refresh();
        } finally {
          if (btnEl) { btnEl.disabled = false; btnEl.textContent = origLabel; }
        }
      } },
      { label: '取消', style: 'secondary', onClick: dlg => dlg.close() },
    ]);

    const sumToggle = sheet?.body?.querySelector('[data-field="coSummaries"]');
    const uncSelect = sheet?.body?.querySelector('[data-field="coUncovered"]');
    if (sumToggle && uncSelect) {
      sumToggle.addEventListener('change', () => { uncSelect.disabled = !sumToggle.checked; });
    }
    const primaryBtn = sheet?.body?.querySelector('[data-sheet-act="0"]');
    const secSame = sheet?.body?.querySelector('[data-co-section="same"]');
    const secCap = sheet?.body?.querySelector('[data-co-section="capsule"]');
    const syncDest = nextDest => {
      dest = nextDest === 'capsule' ? 'capsule' : 'same';
      sheet?.body?.querySelectorAll('[data-co-dest]').forEach(b => {
        const active = b.dataset.coDest === dest;
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (secSame) secSame.hidden = dest !== 'same';
      if (secCap) secCap.hidden = dest !== 'capsule';
      if (primaryBtn) primaryBtn.textContent = dest === 'capsule' ? '打包记忆胶囊' : '开启新窗口';
    };
    sheet?.body?.querySelectorAll('[data-co-dest]').forEach(b => {
      b.addEventListener('click', () => syncDest(b.dataset.coDest));
    });
    const clearCapBtn = sheet?.body?.querySelector('[data-co-clear-capsule]');
    if (clearCapBtn) {
      clearCapBtn.addEventListener('click', async () => {
        if (!await ctx.confirm('清除暂存的前情记忆胶囊？', '清除后只移除暂存包，原聊天记录不受影响。')) return;
        await ctx.api.storyClearCarryOver();
        clearCapBtn.closest('.story-capsule-note')?.remove();
        ctx.notify('已清除前情记忆胶囊');
        refresh();
      });
    }
  }

  async function openApplyCapsuleDialog() {
    const s = loadSnapshot();
    const cap = s?.carryCapsule;
    if (!cap) {
      ctx.notify('当前没有可承接的前情记忆胶囊', { error: true });
      return;
    }
    const existing = cap.targetExisting || {};
    const hasExistingMemory = Boolean(existing.hasMemory);
    const renameCand = cap.renameCandidate || null;
    const contentToggles = [
      cap.hasSummaries ? toggle('apSummaries', `承接长期总结（${cap.summaryCount} 段）`, true, '带入多次/阶段与近期前情总结。') : '',
      cap.hasFacts ? toggle('apFacts', `承接剧情事实与主线（${cap.factCount} 张）`, true, '带入人物、关系、地点、物品、伏笔、设定与便签。') : '',
      cap.hasJournal ? toggle('apJournal', '同步承接手账记录', true, '换时间段卡如不需要旧背包、委托或地点可取消。') : '',
    ].filter(Boolean).join('');

    const applySheet = openSheet('承接前情记忆胶囊', `<div class="story-sheet-stack">
      <div class="story-scene-box">
        <div><strong>记忆来源</strong>：${esc(cap.sourceCardName || '原角色卡')}${cap.isSameCard ? '（同卡换窗）' : '（跨角色卡）'}</div>
        <div><strong>包含内容</strong>：${esc(formatCapsuleCounts(cap))}</div>
        <div><strong>安全保护</strong>：绝不改动当前聊天的开场白与已有正文楼层。</div>
      </div>
      ${hasExistingMemory ? `<div class="story-alert" role="alert">
        <div class="story-alert-head"><strong>${icon('alert')}<span>已有剧情记忆</span></strong><span class="story-pill warn">防误覆盖</span></div>
        <p>检测到当前聊天已有 ${existing.summaryCount || 0} 段总结、${existing.factCount || 0} 张活跃事实卡（共 ${existing.visibleMessages || 0} 条消息）。默认安全合并，保留当前已有记忆。</p>
      </div>
      ${field('写入方式', select('apMode', 'merge', [
        ['merge', '合并进当前记忆（推荐）'],
        ['replace', '覆盖当前剧情记忆（保留正文）'],
      ]))}` : ''}
      <div class="group">${contentToggles}</div>
      <div class="group">
        ${toggle('apCrossStage', '跨阶段模式（清空旧场景与时间锚点）', !!cap.crossStage, '把旧卡未锁定的角色“处境”归档为过往经历，并提示模型当前时间、地点与最新设定以本卡开场白与正文为准。')}
        ${renameCand ? toggle('apAlignName', `角色名对齐：「${renameCand.fromName}」→「${renameCand.toName}」`, true, '同步把对应主角事实卡改名为当前角色卡名，并保留旧卡名为别名以便检索命中。') : ''}
        ${toggle('apKeepCapsule', '承接后保留胶囊（供其他卡或分支复用）', false, '默认承接成功后自动清除暂存胶囊；如需给多张衍生卡共用可开启。')}
      </div>
    </div>`, [
      { label: s.activated ? '确认承接' : '承接并开启剧情', style: 'primary', onClick: async (dlg, btnEl) => {
        const includeSummaries = cap.hasSummaries ? !!dlg.body.querySelector('[data-field="apSummaries"]')?.checked : false;
        const includeFacts = cap.hasFacts ? !!dlg.body.querySelector('[data-field="apFacts"]')?.checked : false;
        const includeJournal = cap.hasJournal ? !!dlg.body.querySelector('[data-field="apJournal"]')?.checked : false;
        if (!includeSummaries && !includeFacts && !includeJournal) {
          ctx.notify('请至少勾选一项要承接的记忆内容', { error: true });
          return;
        }
        const mode = hasExistingMemory ? (dlg.body.querySelector('[data-field="apMode"]')?.value || 'merge') : 'auto';
        if (hasExistingMemory && mode === 'replace') {
          const ok = await ctx.confirm(
            '确认覆盖当前聊天的剧情记忆？',
            '当前聊天的已有总结与事实卡会被胶囊替换（正文消息与开场白完整保留）。'
          );
          if (!ok) return;
        }
        const crossStage = !!dlg.body.querySelector('[data-field="apCrossStage"]')?.checked;
        const alignCharacterName = renameCand ? !!dlg.body.querySelector('[data-field="apAlignName"]')?.checked : false;
        const keepCapsule = !!dlg.body.querySelector('[data-field="apKeepCapsule"]')?.checked;
        const origLabel = btnEl?.textContent || '确认承接';
        if (btnEl) { btnEl.disabled = true; btnEl.textContent = '正在承接记忆…'; }
        try {
          const res = await ctx.api.storyApplyCarryOver({
            includeSummaries,
            includeFacts,
            includeJournal,
            crossStage,
            mode,
            alignCharacterName,
            keepCapsule,
          });
          const parts = [];
          if (res?.summaryCount) parts.push(`${res.summaryCount} 段总结`);
          if (res?.factCount) parts.push(`${res.factCount} 张事实卡`);
          if (res?.journalApplied) parts.push('手账');
          const modeLabel = res?.mode === 'merge' ? '已合并' : '已承接';
          const renameNote = res?.renamedTo ? `，已对齐「${res.renamedTo}」` : '';
          ctx.notify(`${modeLabel}前情记忆（${parts.join('、')}）${renameNote}`);
          dlg.close();
          refresh();
        } finally {
          if (btnEl) { btnEl.disabled = false; btnEl.textContent = origLabel; }
        }
      } },
      { label: '取消', style: 'secondary', onClick: dlg => dlg.close() },
    ]);
    const factsChk = applySheet?.body?.querySelector('[data-field="apFacts"]');
    const alignChk = applySheet?.body?.querySelector('[data-field="apAlignName"]');
    if (factsChk && alignChk) {
      factsChk.addEventListener('change', () => { alignChk.disabled = !factsChk.checked; });
    }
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
      { key: 'import-external', icon: 'import', label: '导入外部记忆', note: '粘贴别的记忆库/世界书/表格，0 API 入库' },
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
    const choice = await menu(ctx, '总结 · 整理', [
      { key: 'scan', icon: 'refresh', label: '扫描正文', note: '读取正文里已有的摘要标签' },
      { key: 'gen-stage', icon: 'layers', label: '生成阶段总结', note: '把散幕摘要整理成章节卷' },
      { key: 'gen-epic', icon: 'book', label: '生成多次 / 再总结', note: '把多卷阶段总结继续向上合并' },
      { key: 'open-backfill', icon: 'wand', label: missing > 0 ? `补写旧聊天（缺 ${missing} 楼）` : '补写旧聊天', note: '批量补齐缺失楼层的摘要' },
      { key: 'open-drafts', icon: 'edit', label: draftsCount > 0 ? `草稿与任务队列（${draftsCount}）` : '草稿与任务队列', note: '查看待审核草稿与后台队列状态' },
      { key: 'import-external', icon: 'import', label: '导入外部记忆', note: '粘贴别处记忆或世界书，0 API 入库' },
      ...(s?.canUndoSummary ? [{ key: 'undo-summary', icon: 'undo', label: '撤回上一次总结保存', note: '恢复到上一次保存前的总结状态' }] : []),
    ]);
    if (!choice) return;
    if (choice === 'scan') {
      const result = await ctx.api.storyScan();
      const { counts, sorted } = summaryRows(result);
      if (counts.all && !sorted.length) { summaryFilter = 'all'; summaryQuery = ''; }
      const matches = result.scanMatchCount;
      const rules = result.settings?.scanRules;
      if (matches === 0 && rules?.mode !== 'full') ctx.notify(`未找到匹配的摘要标签 · ${rules?.includeTags || 'bakemono'}`);
      else if (matches === 0) ctx.notify('未找到符合全文扫描规则的片段');
      else ctx.notify(Number.isInteger(matches) ? `已扫描到 ${matches} 个片段` : '已完成正文扫描');
      refresh();
    } else if (choice === 'gen-stage') openGenerationDialog('stage');
    else if (choice === 'gen-epic') openGenerationDialog('epic');
    else if (choice === 'open-backfill') openBackfillDialog();
    else if (choice === 'open-drafts') openDraftsDialog();
    else if (choice === 'import-external') openImportExternalDialog();
    else if (choice === 'undo-summary') {
      await ctx.api.storyUndoSummary();
      ctx.notify('已撤回上一次总结保存');
      refresh();
    }
  }

  function openSummaryJumpDialog() {
    const s = snap || loadSnapshot();
    const { allRows } = summaryRows(s);
    const chrono = [...allRows].sort((a, b) => Number(a.sourceStart ?? 0) - Number(b.sourceStart ?? 0));
    const earliest = chrono[0] || null;
    const latest = chrono.at(-1) || null;
    const volumes = [...(s.summaries?.epic || []), ...(s.summaries?.stage || [])]
      .filter(r => r && r.valid !== false)
      .sort((a, b) => Number(a.sourceStart ?? 0) - Number(b.sourceStart ?? 0));

    const html = `<div class="story-sheet-stack">
      <div class="story-search-row">
        <input type="number" min="0" class="search" data-field="jumpFloorInput" aria-label="输入楼层号直达" placeholder="输入楼层号（如 42）直达对应记录…">
        <button type="button" class="primary" data-jump-go-floor>直达</button>
      </div>
      <div class="story-action-bar">
        ${latest ? `<button type="button" class="secondary" data-jump-open-hash="${esc(latest.hash)}">${icon('down')}<span>最新一幕</span></button>` : ''}
        ${earliest ? `<button type="button" class="secondary" data-jump-open-hash="${esc(earliest.hash)}">${icon('up')}<span>最早一幕</span></button>` : ''}
      </div>
      ${volumes.length ? `<div class="story-fact-block">
        <div class="story-fact-block-label"><span>按卷章目录快跳（${volumes.length} 卷）</span></div>
        <div class="story-dossier-timeline">${volumes.map(v => {
          const m = parseSummaryReadableMeta(v);
          return `<button type="button" class="story-dossier-tl-item" data-jump-open-hash="${esc(v.hash)}">
            <span class="story-card-head">
              <span class="story-lvl-badge" data-level="${Math.min(4, Number(v.level || 1))}">${esc(v.kindLabel || '阶段总结')}</span>
              ${v.range ? `<span class="story-frame-code">${esc(v.range)}</span>` : ''}
            </span>
            <strong class="story-dossier-tl-title">${esc(m.cleanTitle)}</strong>
          </button>`;
        }).join('')}</div>
      </div>` : ''}
    </div>`;

    const d = openSheet('长篇快跳', html, [{ label: '关闭', style: 'secondary', onClick: sh => sh.close() }]);
    d.body.addEventListener('click', e => {
      const openHashBtn = e.target.closest('[data-jump-open-hash]');
      if (openHashBtn) {
        const h = openHashBtn.dataset.jumpOpenHash;
        d.close();
        openSummaryDetail(h);
        return;
      }
      if (e.target.closest('[data-jump-go-floor]')) {
        const raw = d.body.querySelector('[data-field="jumpFloorInput"]')?.value;
        const fl = Number(raw);
        if (!Number.isInteger(fl) || fl < 0) {
          ctx.notify('请输入有效的楼层数字（如 0、12、42）', { error: true });
          return;
        }
        const hit = findSummaryByFloor(fl);
        d.close();
        if (hit) openSummaryDetail(hit.hash);
        else openFloorExcerptDialog(fl);
      }
    });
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
  view.on('click', '[data-action="summary-jump"]', () => openSummaryJumpDialog());
  view.on('click', '[data-action="expand-volume"]', el => {
    const h = el.dataset.hash;
    if (h) { expandedVolumes.add(h); render(); }
  });
  view.on('click', '[data-action="summary-filter"]', el => { summaryFilter = el.dataset.value || 'all'; render(); });
  view.on('click', '[data-action="summary-view"]', el => {
    const next = el.dataset.value || 'chapters';
    if (next !== summaryViewMode) {
      summaryViewMode = next;
      if (next === 'chapters' || next === 'tree') summaryFilter = 'all';
      render();
    }
  });
  view.on('click', '[data-action="summary-view-toggle"]', () => {
    summaryViewMode = summaryViewMode === 'tree' ? 'chapters' : 'tree';
    summaryFilter = 'all';
    render();
  });
  view.on('click', '[data-action="summary-sort"]', () => { summaryOrder = summaryOrder === 'desc' ? 'asc' : 'desc'; render(); });
  function searchInput(el) {
    if (el.dataset.field === 'summary-search') { summaryQuery = el.value; patchResults('summary'); }
    else { factQuery = el.value; patchResults('facts'); }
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
  view.on('click', '[data-action="open-summary"]', (el, e) => {
    if (el.closest('summary')) { e?.preventDefault?.(); e?.stopPropagation?.(); }
    openSummaryDetail(el.dataset.hash);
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
  view.on('click', '[data-v3-back-to-list]', () => {
    const prevId = personArchive?.cardId || '';
    personArchive = null;
    lastPersonArchiveScopedHashes = [];
    personArchivePendingRestore = null;
    render();
    if (prevId) {
      nextFrame(() => {
        const el = view.root.querySelector(`[data-action="open-fact"][data-id="${prevId}"]`);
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
  view.on('click', '[data-v3-tab]', el => {
    if (!personArchive) return;
    const nextTab = el.dataset.v3Tab || 'timeline';
    if (nextTab === personArchive.tab) return;
    personArchive.tab = nextTab;
    personArchive.editingField = null;
    personArchivePendingRestore = {
      scrollTop: Math.min(view.root.scrollTop, 160),
      focusSelector: `[data-v3-tab="${nextTab}"]`,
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
      focusSelector: `[data-v3-role-filter="${label}"]`,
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
      focusSelector: `[data-v3-toggle-mark="${targetHash}"]`,
    };
    render();
  });
  view.on('click', '[data-v3-open-scene]', el => {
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
      focusSelector: `[data-v3-open-scene="${targetHash}"]`,
    };
    openSummaryDetail(targetHash, {
      backStack: [savedState],
      personContext: card ? { cardId: card.id, name: card.name, roleTag: matchedSc?.roleTag || '' } : null,
      scopedHashes: scoped,
    });
  });
  view.on('click', '[data-v3-open-link]', el => {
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
      focusSelector: `[data-v3-open-link="${targetId}"]`,
    };
    if (target.kind === 'person') {
      if (target.id === personArchive.cardId) return;
      openPersonFull(target, { backStack: [savedState] });
    } else {
      openFactPreview(target, { backStack: [savedState] });
    }
  });
  view.on('click', '[data-v3-quick-edit]', el => {
    if (!personArchive) return;
    personArchive.editingField = el.dataset.v3QuickEdit || null;
    personArchivePendingRestore = {
      scrollTop: view.root.scrollTop,
      focusSelector: '[data-v3-edit-input]',
    };
    render();
  });
  view.on('click', '[data-v3-edit-cancel]', el => {
    if (!personArchive) return;
    const prevField = el.dataset.v3EditCancel || personArchive.editingField || '';
    personArchive.editingField = null;
    personArchivePendingRestore = {
      scrollTop: view.root.scrollTop,
      focusSelector: prevField ? `[data-v3-quick-edit="${prevField}"]` : '',
    };
    render();
  });
  view.on('keydown', '[data-v3-edit-input]', (el, e) => {
    if (e.key === 'Escape' && personArchive?.editingField) {
      e.preventDefault();
      e.stopPropagation();
      const prevField = personArchive.editingField;
      personArchive.editingField = null;
      personArchivePendingRestore = {
        scrollTop: view.root.scrollTop,
        focusSelector: `[data-v3-quick-edit="${prevField}"]`,
      };
      render();
    }
  });
  view.on('click', '[data-v3-edit-save]', async el => {
    if (!personArchive) return;
    const fieldKey = el.dataset.v3EditSave;
    const card = (snap?.facts?.cards || []).find(c => c.id === personArchive.cardId);
    if (!card || !fieldKey) return;
    const inputEl = view.root.querySelector('[data-v3-edit-input]');
    const nextVal = String(inputEl?.value ?? '');
    const prevVal = String(card.fields?.[fieldKey] || '');
    const curScroll = view.root.scrollTop;
    if (nextVal.trim() === prevVal.trim()) {
      personArchive.editingField = null;
      ctx.notify(`「${fieldKey}」未改动`);
      personArchivePendingRestore = {
        scrollTop: curScroll,
        focusSelector: `[data-v3-quick-edit="${fieldKey}"]`,
      };
      render();
      return;
    }
    el.disabled = true;
    try {
      // Single-field patch: NEVER locks untouched fields!
      await ctx.api.storySaveFactCard({
        id: card.id,
        fields: { [fieldKey]: nextVal },
      });
      loadSnapshot();
      personArchive.editingField = null;
      ctx.notify(`已保存「${fieldKey}」并锁定`);
      personArchivePendingRestore = {
        scrollTop: curScroll,
        focusSelector: `[data-v3-quick-edit="${fieldKey}"]`,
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
  view.on('input', '[data-field="vector-query"]', el => { vectorQuery = el.value; });
  view.on('keydown', '[data-field="vector-query"]', async (el, e) => {
    if (e.key === 'Enter') {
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

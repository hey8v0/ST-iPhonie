import { embedLimitFields, embedFormatChoices, embedProtocolChoices } from './embed-settings.js';
import { btn, copyText, createView, empty, esc, field, groupTitle, heading, help, input, menu, select, textArea, toggle } from './common.js';
import { icon } from './icons.js';
import { buildPlaceTree, resolvePlaceHierarchy } from '../core/story/facts/model.js';
import { buildSummaryTree, getSummaryLevelMeta, isActiveSummary } from '../core/story/summary/levels.js';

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
  { id: 'tagged', name: '自带摘要块', badge: '推荐', desc: '直接读取角色卡或预设自带的 <bakemono> / 自定义摘要块，省 Token、零每轮额外请求，自动汇总阶段总结与事实卡。' },
  { id: 'auto', name: '省心全自动', badge: '每轮调模型', desc: '角色卡没有自带摘要块时用：每轮回复后自动调一次模型写摘要并保存，定期合并阶段总结、维护事实卡并精简旧楼层。' },
  { id: 'manual', name: '纯手动整理', badge: '零后台', desc: '平时不自动发请求，只在你点扫描、总结或整理按钮时才处理，完全可控。' },
];

const MODE_LABELS = { auto: '省心全自动', tagged: '自带摘要块', manual: '纯手动整理' };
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

export function storyApp(ctx) {
  const view = createView(ctx, 'story');
  let tab = 'overview';
  let pickedMode = 'tagged';
  let summaryFilter = 'all';
  let summaryOrder = 'desc';
  let summaryViewMode = 'tree';
  let summaryQuery = '';
  let factKind = 'all';
  let factQuery = '';
  let placeViewMode = 'tree';
  let vectorQuery = '';
  let vectorSearchHits = null;
  let snap = null;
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
    const focused = ctx.doc.activeElement;
    if (view.root.contains(focused) && focused.matches(searchFields)) {
      refreshWaiting = true;
      if (!composing && snap.chatOpen && snap.activated && !snap.conflict) patchResults(tab);
      return;
    }
    render();
  }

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
    if (s.drafts?.length) return { action: 'open-drafts', label: `去审核草稿（${s.drafts.length}）` };
    if (s.facts?.conflicts?.length) return { action: 'open-conflicts', label: `裁决事实冲突（${s.facts.conflicts.length}）` };
    if (s.overview?.missingFloors > 0) return { action: 'open-backfill', label: `补写缺失摘要（${s.overview.missingFloors} 楼）` };
    if (s.overview?.unsummarizedStoryCount >= (s.settings?.automation?.floorInterval || 10)) {
      return { action: 'gen-stage', label: `生成阶段总结（${s.overview.unsummarizedStoryCount} 条）` };
    }
    if (s.facts?.enabled && s.facts.pendingCount > 0) {
      return { action: 'consolidate-facts', label: `整理剧情事实（${s.facts.pendingCount} 条）` };
    }
    if (s.overview?.unsummarizedStoryCount > 0) {
      return { action: 'gen-stage', label: `整理阶段总结（${s.overview.unsummarizedStoryCount} 条）` };
    }
    return { action: 'scan', label: '立即扫描当前聊天' };
  }

  function renderHeader(s) {
    const infoText = '「剧情」直接接管当前酒馆聊天的长期记忆：分层摘要、人物与世界事实卡片、向量检索和旧楼层发送精简。设置默认全聊天通用；数据保存在酒馆聊天元数据中，老聊天自动无损接管，新聊天默认不启用、不增加任何提示词。';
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
      ['facts', '事实', 'book', conflictBadge],
      ['vector', '检索', 'search', ''],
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
      commit_hide: '自动保存并隐藏',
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

    return `<section class="story-auto-card" data-auto-code="${esc(sa.code)}" aria-label="自动阶段总结状态">
      <div class="story-auto-head">
        <strong>${icon('layers')}<span>自动阶段总结</span></strong>
        <span class="story-pill ${badgeTone}">${esc(badgeText)}</span>
      </div>
      <div class="story-auto-meter">
        <div class="story-auto-meter-row">
          <span>累计未汇总材料</span>
          <b>${current.toLocaleString()} / ${threshold.toLocaleString()} ${unit}</b>
        </div>
        <div class="story-auto-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
      </div>
      <div class="story-auto-rows">
        <div class="story-auto-row"><span>数量条件</span>${countValHtml}</div>
        <div class="story-auto-row"><span>触发方式</span><span class="story-auto-val ${sa.code === 'remind' ? 'is-note' : ''}">${esc(modeText)}</span></div>
        <div class="story-auto-row"><span>摘要连续性</span>${continuityHtml}</div>
      </div>
      ${sa.hint ? `<p class="story-auto-hint">${esc(sa.hint)}</p>` : ''}
      ${actsHtml}
    </section>`;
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
    const guideText = ov.recommendation?.copy || ov.health?.copy || s.status || '记忆已准备就绪，随新剧情自动更新。';

    return `<div class="story-stage">
      ${renderCarryCapsuleBanner(s, { onboarding: false })}
      <div class="story-hero story-slate">
        <div class="story-slate-bar" aria-hidden="true">
          <span class="story-slate-tag"><i class="story-rec-dot"></i>SCENE · 剧情剪辑台</span>
          <span class="story-slate-take">${s.syncing ? 'SYNC · 同步中' : `COVER ${pct}%`}</span>
        </div>
        <div class="story-hero-head">
          <strong>${esc(s.syncing ? '正在同步当前存档状态…' : (ov.health?.title || '剧情记忆运行中'))}</strong>
          <button type="button" class="story-pill accent" data-action="open-settings" title="切换模式或调整设置" ${s.syncing ? 'disabled' : ''}>${esc(modeLabel)}</button>
        </div>
        <div class="story-metrics">
          <div class="story-metric"><span class="story-metric-ico">${icon('layers')}</span><b>${covered}/${total}</b><small>已覆盖楼层</small></div>
          <div class="story-metric"><span class="story-metric-ico">${icon('wave')}</span><b>${(ov.totalTokens || 0).toLocaleString()}</b><small>预计注入 token</small></div>
          <div class="story-metric"><span class="story-metric-ico">${icon('book')}</span><b>${(s.facts?.cards || []).filter(c => c.status === 'active').length}</b><small>活跃事实卡</small></div>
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

      ${renderStageAutomationCard(s)}

      ${(() => {
        const mb = ov.memoryBudget;
        const budgetPill = mb?.exceeded
          ? `<span class="story-pill warn" title="核心记忆与模板超出总预算 ${Number(mb.limit || 0).toLocaleString()} 字">超出预算</span>`
          : mb?.trimmed
            ? `<span class="story-pill" title="已按总预算 ${Number(mb.limit || 0).toLocaleString()} 字省略更早记忆">已按预算精简</span>`
            : '';
        return groupTitle('本轮注入内容', `<span class="story-group-pills">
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
      return `${row.title} ${row.plain} ${row.range} ${row.kindLabel} L${row.level ?? 0}`.toLowerCase().includes(needle);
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

  /** Renders arbitrary-depth Summary Tree (L0 摘要 → L1 阶段 → L2 多次 → L3 长期总览 → L4+ 再总结…). */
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
      return empty('还没有匹配的摘要', needle ? '换个关键词试试，或切回「全部」查看。' : '点「扫描正文」读取已有标签，或用「补写旧聊天」批量补齐。', 'book');
    }

    const renderNode = node => {
      const row = node.row;
      const lvl = Math.max(0, Number(node.level || 0));
      const lvlTier = Math.min(4, lvl);
      const depthTier = Math.min(4, node.depth);
      const meta = node.meta || getSummaryLevelMeta(lvl);
      const childCount = node.children.length;
      const hasChildren = childCount > 0;
      const openByDefault = needle ? true : (node.depth === 0 && lvl >= 1);
      const countBadge = hasChildren
        ? `<span class="story-pill">${childCount} 段下级${node.descendantCount > childCount ? ` · 共${node.descendantCount}` : ''}</span>`
        : (node.depth === 0 && isActiveSummary(row) ? '<span class="story-pill accent">当前活跃</span>' : '');
      const cardBtn = `<button type="button" class="story-sum-btn" data-action="open-summary" data-hash="${esc(row.hash)}">
        <span class="story-sum-head">
          <span class="story-lvl-badge" data-level="${lvlTier}">${esc(meta.badge)} · ${esc(row.kindLabel || meta.label)}</span>
          <strong class="story-sum-title">${esc(row.title)}</strong>
          ${countBadge}
        </span>
        <span class="story-sum-excerpt">${esc(row.plain || '（空内容）')}</span>
        <span class="story-sum-meta">
          ${row.range ? `<span class="story-frame-code">${esc(row.range)}</span>` : ''}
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
    if (summaryViewMode === 'tree' && summaryFilter === 'all') {
      return renderSummaryTreeHTML(s, sorted);
    }
    return sorted.length ? `<div class="story-list story-reel-list">
        ${sorted.map(row => {
          const lvl = Math.max(0, Number(row.level ?? 0));
          const lvlTier = Math.min(4, lvl);
          const meta = getSummaryLevelMeta(lvl);
          return `<button type="button" class="story-card story-reel-card" data-reel-kind="${esc(row.kind)}" data-level="${lvlTier}" data-action="open-summary" data-hash="${esc(row.hash)}">
            <span class="story-card-head">
              <span class="story-lvl-badge" data-level="${lvlTier}">${esc(meta.badge)} · ${esc(row.kindLabel || meta.label)}</span>
              <span class="story-card-title">${esc(row.title)}</span>
              ${row.covered ? '<span class="story-pill">已并入上级</span>' : ''}
            </span>
            <p class="story-card-body">${esc(row.plain || '（空内容）')}</p>
            <span class="story-card-meta">
              ${row.range ? `<span class="story-frame-code">${esc(row.range)}</span>` : ''}
              ${row.childHashes?.length ? `<span>汇总 ${row.childHashes.length} 段</span>` : ''}
              ${row.updatedAt || row.createdAt ? `<span>${esc(formatTime(row.updatedAt || row.createdAt))}</span>` : ''}
            </span>
          </button>`;
        }).join('')}
      </div>` : empty('还没有匹配的摘要', summaryQuery ? '换个关键词试试，或切回「全部」查看。' : '点「扫描正文」读取已有标签，或用「补写旧聊天」批量补齐。', 'book');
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

    const { counts } = summaryRows(s);
    const treeMeta = buildSummaryTree(s.summaries || {}, { order: summaryOrder });
    const isDesc = summaryOrder === 'desc';
    const isTree = summaryViewMode === 'tree';
    const list = summaryListHTML(s);
    lastResults.summary = list;

    const ladderHtml = treeMeta.levels.length ? `<div class="story-ladder" aria-label="摘要树层级结构">
      <div class="story-ladder-head">
        <span class="story-ladder-kicker">${icon('branch')}<span>摘要压缩树 · 最高 ${esc(getSummaryLevelMeta(treeMeta.maxLevel).badge)}</span></span>
        <span class="story-ladder-hint">可逐级向上再总结</span>
      </div>
      <div class="story-ladder-chain">
        ${treeMeta.levels.map((lv, idx) => `${idx > 0 ? '<span class="story-ladder-arrow" aria-hidden="true">›</span>' : ''}<button type="button" class="story-ladder-node" data-level="${Math.min(4, lv.level)}" data-action="summary-filter" data-value="${summaryFilter === `L${lv.level}` ? 'all' : `L${lv.level}`}" aria-pressed="${summaryFilter === `L${lv.level}`}">
          <b>${esc(lv.badge)}</b><span>${esc(lv.short)} ${lv.count}</span>
        </button>`).join('')}
      </div>
    </div>` : '';

    return `<div class="story-stage">
      ${banner}
      ${ladderHtml}
      <div class="story-action-bar">
        <button type="button" class="secondary" data-action="scan" ${s.busy ? 'disabled' : ''}>${icon('refresh')}<span>扫描正文</span></button>
        <button type="button" class="secondary" data-action="gen-stage" ${s.busy ? 'disabled' : ''}>${icon('layers')}<span>生成阶段总结</span></button>
        <button type="button" class="secondary" data-action="gen-epic" ${s.busy ? 'disabled' : ''}>${icon('book')}<span>生成多次/再总结</span></button>
        <button type="button" class="secondary" data-action="open-backfill" ${s.busy ? 'disabled' : ''}>${icon('wand')}<span>补写旧聊天</span></button>
      </div>

      <div class="story-filters" role="group" aria-label="摘要层级筛选">
        ${SUMMARY_LEVELS.map(([id, label]) => `<button type="button" class="story-filter" data-action="summary-filter" data-value="${id}" aria-pressed="${summaryFilter === id}">${esc(label)} ${counts[id] || 0}</button>`).join('')}
      </div>

      <div class="story-search-row">
        <input type="search" class="search" data-field="summary-search" aria-label="搜索摘要" placeholder="按标题、楼层、层级或关键词筛选…" value="${esc(summaryQuery)}">
        <button type="button" class="secondary story-sort-btn" data-action="summary-view-toggle" aria-pressed="${isTree}" title="切换摘要树与平铺列表">${icon(isTree ? 'branch' : 'grid')}<span>${isTree ? '摘要树' : '平铺'}</span></button>
        <button type="button" class="secondary story-sort-btn" data-action="summary-sort" aria-pressed="${isDesc}" aria-label="切换摘要排序：当前${isDesc ? '最新在前' : '最早在前'}" title="切换最新在前 / 最早在前">${icon(isDesc ? 'down' : 'up')}<span>${isDesc ? '最新' : '最早'}</span></button>
        ${s.canUndoSummary ? btn('undo-summary', '撤回', 'secondary') : ''}
      </div>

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
                ${card.pinned ? '<span class="story-pill solid">置顶</span>' : card.injected ? '<span class="story-pill accent">本轮注入</span>' : ''}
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

  /** Renders a fact card with a distinct visual archetype per kind so users tell kinds apart at a glance. */
  function renderFactCardHTML(card, placeCards) {
    const f = card.fields || {};
    const confPill = confPillHTML(card.confidence, { showFact: false });
    const statusPills = `${card.pinned ? '<span class="story-pill solid">置顶</span>' : card.injected ? '<span class="story-pill accent">已注入</span>' : ''}${confPill}${card.status === 'retired' ? '<span class="story-pill">已结束</span>' : ''}`;
    const footerMeta = (card.aliases?.length || card.userFields?.length) ? `<span class="story-card-meta">
      ${card.aliases?.length ? `<span>别名：${esc(card.aliases.slice(0, 3).join(' / '))}</span>` : ''}
      ${card.userFields?.length ? `<span>已锁定 ${card.userFields.length} 项</span>` : ''}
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
        ${filtered.map(card => renderFactCardHTML(card, placeCards)).join('')}
      </div>` : empty('还没有事实卡片', '点「整理事实」从已有摘要里自动提炼，或点「新建卡片」手动添加人物、地点、线索与便签。', 'person');
  }

  /** Renders the upgraded Live Scene Monitor Slate at the top of the Facts tab. */
  function renderSceneSlateHTML(f) {
    const cards = f.cards || [];
    const sceneLoc = f.sceneFrame?.locationPath || f.sceneFrame?.location || '';
    const presentNames = Array.isArray(f.sceneFrame?.presentNames) ? f.sceneFrame.presentNames.filter(Boolean) : [];
    const mainline = String(f.reflection?.mainline || '').trim();
    if (!sceneLoc && !presentNames.length && !mainline) return '';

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

    return `<section class="story-scene-slate" aria-label="当前场景监视卡">
      <div class="story-scene-slate-head">
        <span class="story-scene-kicker"><i class="story-rec-dot" aria-hidden="true"></i>LIVE SCENE · 当前场次</span>
        ${presentNames.length ? `<span class="story-pill accent">${presentNames.length} 人在场</span>` : ''}
      </div>
      ${locRow}
      ${castRow}
      ${plotRow}
    </section>`;
  }

  function renderFactsTab(s) {
    const f = s.facts || {};
    const conflicts = f.conflicts || [];
    const banner = conflicts.length ? `<div class="story-banner">
      <div class="story-banner-head"><strong>${icon('alert')}<span>有 ${conflicts.length} 条事实冲突待你裁决</span></strong></div>
      <p>新剧情与之前记录的说法不一致，插件没有擅自覆盖。点这里决定采用新剧情还是保留现状。</p>
      <div class="story-banner-acts">${btn('open-conflicts', `处理冲突（${conflicts.length}）`, 'primary')}</div>
    </div>` : '';

    const sceneStrip = renderSceneSlateHTML(f);

    const cards = f.cards || [];
    const kinds = [{ id: 'all', label: '全部' }, ...(f.kinds || [])];
    const list = factsListHTML(s);
    lastResults.facts = list;

    return `<div class="story-stage">
      ${banner}
      ${sceneStrip}
      <div class="story-action-bar">
        <button type="button" class="primary" data-action="consolidate-facts" ${s.busy ? 'disabled' : ''}>${icon('wand')}<span>整理事实${f.pendingCount ? `（${f.pendingCount}）` : ''}</span></button>
        <button type="button" class="secondary" data-action="new-fact">${icon('plus')}<span>新建卡片</span></button>
        ${cards.length ? `<button type="button" class="secondary" data-action="deep-facts" ${s.busy ? 'disabled' : ''}>${icon('layers')}<span>深度对账</span></button>` : ''}
        <button type="button" class="secondary" data-action="open-facts-history">${icon('undo')}<span>变化与撤回</span></button>
      </div>

      <div class="story-filters" role="group" aria-label="事实分类筛选">
        ${kinds.map(k => {
          const count = k.id === 'all' ? cards.length : cards.filter(c => c.kind === k.id).length;
          return `<button type="button" class="story-filter" data-kind="${esc(k.id)}" data-action="fact-kind" data-value="${esc(k.id)}" aria-pressed="${factKind === k.id}">${k.id !== 'all' ? icon(KIND_ICON[k.id] || 'book') : ''}<span>${esc(k.label)} ${count}</span></button>`;
        }).join('')}
      </div>

      <div class="story-search-row">
        <input type="search" class="search" data-field="fact-search" aria-label="搜索事实卡片" placeholder="${factKind === 'place' ? '搜索大/中/小任意层级地点…' : '按名字、别名或内容筛选…'}" value="${esc(factQuery)}">
        ${factKind === 'place' ? `<button type="button" class="secondary story-sort-btn" data-action="place-view-toggle" aria-pressed="${placeViewMode === 'tree'}" title="切换层级树与平铺视图">${icon(placeViewMode === 'tree' ? 'branch' : 'grid')}<span>${placeViewMode === 'tree' ? '层级树' : '平铺'}</span></button>` : ''}
      </div>

      <div class="story-results" data-story-results="facts">${list}</div>
    </div>`;
  }

  function renderHitBreakdown(hit) {
    const bits = [];
    const sim = Number(hit?.similarity || 0);
    const lex = Number(hit?.lexicalScore || 0);
    const graph = Number(hit?.graphScore || 0);
    if (sim > 0) bits.push(`<span class="story-score-chip">向量 ${sim.toFixed(2)}</span>`);
    if (lex > 0) bits.push(`<span class="story-score-chip">词法 ${lex.toFixed(2)}</span>`);
    if (graph > 0) bits.push(`<span class="story-score-chip is-graph" title="图谱分是本轮候选排序的加分">图谱 +${graph.toFixed(2)}</span>`);
    return bits.length ? `<span class="story-score-chips">${bits.join('')}</span>` : '';
  }

  function renderGraphPath(hit, { detail = false } = {}) {
    const pathText = String(hit?.graphPathText || '').trim();
    if (!pathText) return '';
    const hops = Number(hit?.graphHops || 0);
    const prefix = detail && hops > 1 ? `${hops} 跳联想` : '联想路径';
    return `<span class="story-graph-path${detail ? ' is-detail' : ''}">${icon('branch')}<span><strong>${prefix}</strong>：${esc(pathText)}</span></span>`;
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

    return `<div class="story-stage">
      <div class="group">
        ${toggle('vector-enabled', '启用向量记忆与自动召回', v.enabled, '发消息前自动检索旧剧情里与当下最相关的片段并注入上下文。')}
        <div class="setting-row">
          <span class="switch-label">索引状态<small style="display:block;font-weight:500;color:var(--ink2)">${v.indexing ? `正在建索引：${v.progress?.done || 0} / ${v.progress?.total || 0}` : `已索引 ${v.indexedCount || 0} 段 · 来源 ${v.sourceCount || 0} 楼 · ${providerTag}${v.dirty ? '（待刷新）' : ''}`}</small></span>
        </div>
        ${v.lastIndexError ? `<div class="setting-row"><span class="switch-label" style="color:var(--danger,#c43b52)">${esc(v.lastIndexError)}</span></div>` : ''}
      </div>

      <div class="story-action-bar">
        <button type="button" class="primary" data-action="vector-index" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('refresh')}<span>更新索引</span></button>
        <button type="button" class="secondary" data-action="vector-rebuild" ${s.busy || v.indexing ? 'disabled' : ''}>${icon('layers')}<span>重建索引</span></button>
      </div>

      ${groupTitle('试搜旧剧情')}
      <div class="story-search-row">
        <input type="search" class="search" data-field="vector-query" aria-label="试搜旧剧情" placeholder="输入关键词或一句话，测试能召回哪几段…" value="${esc(vectorQuery)}">
        ${btn('vector-search', '搜索', 'primary', s.busy ? 'disabled' : '')}
      </div>

      ${groupTitle(showingSearch ? `试搜结果（${hits.length}）` : `上次自动召回（${hits.length}）`, showingSearch ? `<button type="button" class="text-button" data-action="vector-clear-search">回到上次召回</button>` : '')}
      ${(v.lastRecallSkippedReason || (!showingSearch && v.lastRewriteIntent) || (!showingSearch && v.graphFunnel?.graphHitCount > 0)) ? `<div class="story-scene-box">
        ${!showingSearch && v.lastRewriteIntent ? `<div><strong>检索意图</strong>：${esc(v.lastRewriteIntent)}</div>` : ''}
        ${!showingSearch && v.graphFunnel?.graphHitCount > 0 ? `<div><strong>图谱漏斗</strong>：命中 ${v.graphFunnel.graphHitCount} 段 → 候选 ${v.graphFunnel.candidateKeptCount} 段 → 归并 ${v.graphFunnel.groupKeptCount} 组 → 注入 ${v.graphFunnel.injectedCount} 组（组注入率 ${Math.round((v.graphFunnel.groupInjectionRate ?? v.graphFunnel.injectionRate ?? 0) * 100)}%${v.graphFunnel.pprExclusiveInjectedCount ? `，图谱独有 ${v.graphFunnel.pprExclusiveInjectedCount} 组${v.graphFunnel.apiRerankActive ? '(精排前)' : ''}` : ''}${v.graphFunnel.droppedByBudgetCount ? `，预算裁掉 ${v.graphFunnel.droppedByBudgetCount} 组` : ''}）· ${v.graphFunnel.pprMs} ms</div>` : ''}
        ${v.lastRecallSkippedReason ? `<div><strong>召回状态</strong>：${esc(v.lastRecallSkippedReason)}</div>` : ''}
      </div>` : ''}

      ${hits.length ? `<div class="story-list">
        ${hits.map((hit, idx) => `<button type="button" class="story-card" data-action="open-hit" data-index="${idx}">
          <span class="story-card-head">
            <span class="story-pill accent">${Number(hit.score || 0).toFixed(2)}</span>
            <span class="story-card-title">${esc(hit.title || `楼层 #${hit.messageId}`)}</span>
          </span>
          <p class="story-card-body">${esc(hit.preview || hit.text || '')}</p>
          ${renderGraphPath(hit)}
          ${renderHitBreakdown(hit)}
          <span class="story-card-meta">
            ${hit.matchedKeywords?.length ? `<span>命中：${esc(hit.matchedKeywords.join('、'))}</span>` : ''}
            ${hit.decisionReason ? `<span>${esc(hit.decisionReason)}</span>` : ''}
          </span>
        </button>`).join('')}
      </div>` : empty(showingSearch ? '没有找到匹配的旧剧情' : '还没有召回记录', '打开开关并点「更新索引」后，就可以直接试搜或在发消息时自动召回。', 'search')}
    </div>`;
  }

  function render() {
    refreshWaiting = false;
    composing = false;
    const s = snap || loadSnapshot();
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
    let keyword = '';
    const renderBody = () => {
      const q = keyword.trim().toLowerCase();
      const injected = (data.injected || []).filter(item => !q || `${item.label} ${item.text}`.toLowerCase().includes(q));
      const messages = (data.lastMessages || []).filter(item => !q || `${item.role} ${item.text}`.toLowerCase().includes(q));
      return `<div class="story-sheet-stack">
        <div class="story-search-row">
          <input type="search" class="search" data-inspector-search aria-label="搜索提示词" placeholder="在提示词里查找关键词…" value="${esc(keyword)}">
        </div>
        <div class="story-scene-box">
          <div><strong>本插件预计注入</strong>：约 ${(data.totalInjectedTokens || 0).toLocaleString()} tokens（${(data.injected || []).length} 段）</div>
          ${data.hasLastPrompt ? `<div><strong>酒馆上一轮总上下文</strong>：约 ${(data.totalLastTokens || 0).toLocaleString()} tokens（${(data.lastMessages || []).length} 段）</div>` : '<div>还没有捕获到酒馆上一轮完整提示词，发一条新消息后即可查看。</div>'}
        </div>
        ${injected.length ? `${groupTitle('本插件组装的注入段')}${injected.map((item, idx) => `<div class="story-prompt-item is-story">
          <div class="story-prompt-head">
            <span class="story-prompt-head-left"><span class="story-pill accent">${esc(item.label)}</span><span>≈ ${item.tokens} tok</span></span>
            <button type="button" class="story-prompt-copy" data-copy-prompt="inj:${idx}">复制</button>
          </div>
          <pre class="story-prompt-text">${esc(item.text)}</pre>
        </div>`).join('')}` : ''}
        ${messages.length ? `${groupTitle('酒馆上一轮发送明细')}${messages.map((m, idx) => `<div class="story-prompt-item${m.fromStory ? ' is-story' : ''}">
          <div class="story-prompt-head">
            <span class="story-prompt-head-left"><span>#${m.index + 1} · ${esc(m.role)}</span>${m.fromStory ? '<span class="story-pill accent">含剧情记忆</span>' : ''}<span>≈ ${m.tokens} tok</span></span>
            <button type="button" class="story-prompt-copy" data-copy-prompt="msg:${idx}">复制</button>
          </div>
          <pre class="story-prompt-text">${esc(m.text)}</pre>
        </div>`).join('')}` : ''}
      </div>`;
    };
    const d = openSheet('提示词检查器', renderBody(), [
      { label: '复制注入全文', style: 'primary', onClick: async () => {
        const all = (data.injected || []).map(i => `【${i.label}】\n${i.text}`).join('\n\n');
        await copyText(ctx.win, all || '（暂无注入内容）');
        ctx.notify('已复制本插件注入内容');
      } },
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
    d.body.addEventListener('input', e => {
      if (e.target.matches('[data-inspector-search]')) {
        keyword = e.target.value;
        d.setContent(renderBody());
        const box = d.body.querySelector('[data-inspector-search]');
        if (box) { box.focus(); box.setSelectionRange(keyword.length, keyword.length); }
      }
    });
    d.body.addEventListener('click', async e => {
      const copyBtn = e.target.closest('[data-copy-prompt]');
      if (!copyBtn) return;
      const [part, idxStr] = copyBtn.dataset.copyPrompt.split(':');
      const q = keyword.trim().toLowerCase();
      const list = part === 'inj'
        ? (data.injected || []).filter(item => !q || `${item.label} ${item.text}`.toLowerCase().includes(q))
        : (data.lastMessages || []).filter(item => !q || `${item.role} ${item.text}`.toLowerCase().includes(q));
      const picked = list[Number(idxStr)];
      if (picked?.text) {
        await copyText(ctx.win, picked.text);
        ctx.notify('已复制该段内容');
      }
    });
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
    const d = openSheet('发送精简与楼层收纳', `<div class="story-sheet-stack">
      <div class="story-scene-box">
        <div><strong>总楼层</strong>：${a.totalMessages || 0} 楼 · <strong>已有摘要覆盖</strong>：${a.coveredCount || 0} 楼 · <strong>当前已隐藏</strong>：${a.hiddenCount || 0} 楼</div>
      </div>
      <div class="group">
        ${toggle('sendTrimSkip', '发送精简：已总结旧楼层不再发给模型', a.sendTrimSkipCovered, '只精简发送给模型的请求，不会隐藏或删改聊天记录本身。')}
        ${toggle('sendTrimStrip', '精简已覆盖楼层里的摘要标签', a.sendTrimStripBlocks)}
        ${field('发送精简保留最近楼数', input('sendTrimKeep', a.sendTrimKeepRecent ?? 10, 'number', 'min="0" max="200"'))}
      </div>
      <div class="group">
        ${toggle('autoHideEnabled', '自动隐藏旧楼层（写入酒馆隐藏状态）', a.autoHideEnabled)}
        ${field('保留最近可见楼数', input('preserveRecent', a.preserveRecent ?? 10, 'number', 'min="0" max="200"'))}
        ${field('按范围操作（如 1-20）', input('hideRange', '', 'text', 'placeholder="例如 1-20, 25"'))}
      </div>
      <div class="story-action-bar">
        <button type="button" class="secondary" data-arch="hideCovered">收纳已总结楼层</button>
        <button type="button" class="secondary" data-arch="hideBeforeRecent">仅保留最近楼</button>
        <button type="button" class="secondary" data-arch="rangeHide">隐藏指定范围</button>
        <button type="button" class="secondary" data-arch="restoreAll">恢复全部隐藏</button>
      </div>
    </div>`, [
      { label: '保存设置', style: 'primary', onClick: async sheet => {
        const read = k => sheet.body.querySelector(`[data-field="${k}"]`);
        await ctx.api.storySaveSettings({
          sendTrim: {
            skipCovered: !!read('sendTrimSkip')?.checked,
            stripBlocks: !!read('sendTrimStrip')?.checked,
            keepRecent: Math.max(0, Number(read('sendTrimKeep')?.value || 10)),
          },
          autoHideRecent: {
            enabled: !!read('autoHideEnabled')?.checked,
            preserveRecent: Math.max(0, Number(read('preserveRecent')?.value || 10)),
          },
        });
        ctx.notify('收纳设置已保存并同步为全局配置');
        sheet.close();
        refresh();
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
        await ctx.api.storyHideFloors({ action, preserveRecent, range });
        ctx.notify('楼层状态已更新');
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
          ${dr.inputError ? `<p style="margin:0;font-size:12px;color:var(--danger,#c43b52)">${esc(dr.inputError)}</p>` : ''}
          <textarea class="story-draft-textarea" data-draft-text rows="6" aria-label="编辑草稿内容">${esc(dr.content)}</textarea>
          <div class="story-draft-acts">
            <button type="button" class="primary" data-draft-act="apply">保存应用</button>
            ${!dr.isFacts ? '<button type="button" class="secondary" data-draft-act="regenerate">重生成</button>' : ''}
            <button type="button" class="danger" data-draft-act="discard">丢弃</button>
          </div>
        </div>`).join('') : '<div class="story-scene-box"><div>当前没有待确认草稿。</div></div>'}
        ${tasks.length ? `${groupTitle('任务队列')}<div class="story-list">${tasks.slice(-8).reverse().map(t => `<div class="story-draft-card" data-task-id="${esc(t.id)}">
          <div class="story-card-head">
            <span class="story-pill ${t.status === 'running' ? 'solid' : ''}">${esc(t.status)}</span>
            <span class="story-card-title">${esc(t.label)}</span>
          </div>
          ${t.error ? `<p style="margin:0;font-size:12px;color:var(--danger,#c43b52)">${esc(t.error)}</p>` : ''}
          <div class="story-draft-acts">
            ${['failed', 'partial'].includes(t.status) ? '<button type="button" class="secondary" data-task-act="retry">重试</button>' : ''}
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
          if (!d.live) return;
          const res = await ctx.api.storyReviewDraft({ id, action, content });
          snap = res || loadSnapshot();
          if (action === 'apply') {
            if (res?.reviewResult?.ok && res?.reviewResult?.committedCount > 0) {
              ctx.notify('草稿已保存到长期记忆');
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
          if (action === 'remove' && (!await ctx.confirm('移除这条任务？', '这条任务会从队列移除，已保存的剧情记忆会保留。', {over: true}) || !d.live)) return;
          await ctx.api.storyQueueAction({ action, taskId });
          d.setContent(renderBody());
          refresh();
        } catch (error) { ctx.notify(error.message, { error: true }); }
      }
    });
  }

  function openBackfillDialog() {
    const missing = snap?.overview?.missingFloors || 0;
    openSheet('补写旧聊天摘要', `<div class="story-sheet-stack">
      <div class="story-scene-box"><div>当前检测到 <strong>${missing}</strong> 个助手楼层还没有摘要。</div></div>
      ${field('补写方式', select('bfMode', 'missing', [['missing', '只补缺失摘要的楼层（推荐）'], ['backfill', '按楼层范围批量补写']]))}
      ${field('楼层范围（留空表示全部）', input('bfRange', '', 'text', 'placeholder="例如 1-30"'))}
      ${field('每批处理楼数', input('bfBatch', 5, 'number', 'min="1" max="20"'))}
    </div>`, [
      { label: '开始补写', style: 'primary', onClick: async sheet => {
        const mode = sheet.body.querySelector('[data-field="bfMode"]')?.value || 'missing';
        const range = sheet.body.querySelector('[data-field="bfRange"]')?.value || '';
        const batchSize = Number(sheet.body.querySelector('[data-field="bfBatch"]')?.value || 5);
        sheet.close();
        await ctx.api.storyBackfill({ mode, range, batchSize });
        ctx.notify('补写任务已完成');
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
  }

  function openSummaryDetail(hash) {
    const all = [...(snap?.summaries?.epic || []), ...(snap?.summaries?.stage || []), ...(snap?.summaries?.story || [])];
    const item = all.find(r => r.hash === hash);
    if (!item) return;
    const lvl = Math.max(0, Number(item.level ?? 0));
    const lvlMeta = getSummaryLevelMeta(lvl);
    const parentItems = (item.parentHashes || []).map(h => all.find(r => r.hash === h)).filter(Boolean);
    const childItems = (item.childHashes || []).map(h => all.find(r => r.hash === h)).filter(Boolean);
    const readable = String(item.content || '').replace(/<\/?bakemono>/gi, '').trim() || item.plain || '（空内容）';
    const d = openSheet(item.title || item.kindLabel, `<div class="story-sheet-stack">
      <div class="story-card-meta">
        <span class="story-lvl-badge" data-level="${Math.min(4, lvl)}">${esc(lvlMeta.badge)} · ${esc(item.kindLabel || lvlMeta.label)}</span>
        ${item.range ? `<span class="story-frame-code">${esc(item.range)}</span>` : ''}
        ${item.covered ? '<span class="story-pill">已并入上级总结</span>' : ''}
        ${item.updatedAt || item.createdAt ? `<span>${esc(formatTime(item.updatedAt || item.createdAt))}</span>` : ''}
      </div>
      ${item.valid === false && item.statusReason ? `<p>${esc(item.statusReason)}</p>` : ''}
      ${parentItems.length ? `<div class="story-fact-block">
        <div class="story-fact-block-label"><span>所属上级总结</span></div>
        <div class="story-subplace-chips">${parentItems.map(p => `<button type="button" class="story-subplace-chip" data-jump-summary="${esc(p.hash)}">${icon('layers')}<span>${esc(getSummaryLevelMeta(p.level ?? 0).badge)} · ${esc(p.title)}</span></button>`).join('')}</div>
      </div>` : ''}
      <div class="story-summary-body">${esc(readable)}</div>
      ${childItems.length ? `<div class="story-fact-block">
        <div class="story-fact-block-label"><span>由以下 ${childItems.length} 段下级总结压缩而来</span></div>
        <div class="story-subplace-chips">${childItems.map(ch => `<button type="button" class="story-subplace-chip" data-jump-summary="${esc(ch.hash)}">${icon('branch')}<span>${esc(getSummaryLevelMeta(ch.level ?? 0).badge)} · ${esc(ch.title)}${ch.range ? `（${esc(ch.range)}）` : ''}</span></button>`).join('')}</div>
      </div>` : ''}
    </div>`, [], {
      headerMoreLabel: '摘要操作',
      headerMore: async previewDialog => {
        const choice = await menu(ctx, `${item.title || item.kindLabel} · 操作`, [
          ...(!item.fromFloor ? [{ key: 'edit', icon: 'edit', label: '编辑摘要', note: '修改这条摘要的正文内容' }] : []),
          { key: 'copy', icon: 'copy', label: '复制正文', note: '复制到剪贴板' },
          ...(!item.fromFloor ? [{ key: 'delete', icon: 'trash', label: '删除摘要', note: '从已保存记忆中移除', danger: true }] : []),
        ], { over: true });
        if (!choice) return;
        if (choice === 'edit') {
          previewDialog.close();
          openSummaryEditor(item);
        } else if (choice === 'copy') {
          await copyText(ctx.win, item.content || readable);
          ctx.notify('已复制摘要内容');
        } else if (choice === 'delete') {
          if (!await ctx.confirm('删除这条摘要？', '删除后会从已保存记忆中移除，可在需要时重新补写。')) return;
          await ctx.api.storyDeleteSummary({ hash });
          ctx.notify('已删除摘要');
          previewDialog.close();
          refresh();
        }
      },
    });
    d.body.addEventListener('click', e => {
      const jump = e.target.closest('[data-jump-summary]');
      if (!jump) return;
      d.close();
      openSummaryDetail(jump.dataset.jumpSummary);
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

  function openFloorExcerptDialog(floorNum, quoteText = '') {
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
    ]);
  }

  function openFactPreview(card) {
    const kinds = snap?.facts?.kinds || [];
    const meta = kinds.find(k => k.id === card.kind);
    const fieldOrder = meta?.fields || Object.keys(card.fields || {});
    const locked = new Set(card.userFields || []);
    const allPlaceCards = (snap?.facts?.cards || []).filter(c => c.kind === 'place');
    const placeInfo = card.kind === 'place' ? resolvePlaceHierarchy(card, allPlaceCards) : null;
    const childPlaces = card.kind === 'place'
      ? allPlaceCards.filter(other => other.id !== card.id && resolvePlaceHierarchy(other, allPlaceCards).ancestors.at(-1) === card.name)
      : [];
    const entries = fieldOrder
      .map(key => [key, String(card.fields?.[key] || '').trim()])
      .filter(([, val]) => val);

    const previewHtml = `<div class="story-fact-view">
      <div class="story-fact-tags">
        <span class="story-kind-badge" data-kind="${esc(card.kind)}">${icon(KIND_ICON[card.kind] || 'book')}<span>${esc(card.kindLabel)}</span></span>
        ${card.pinned ? '<span class="story-pill solid">置顶常驻</span>' : ''}
        ${card.injected ? '<span class="story-pill accent">本轮已注入</span>' : ''}
        ${confPillHTML(card.confidence, { showFact: true })}
        ${card.status === 'retired' ? '<span class="story-pill">已结束</span>' : ''}
      </div>
      ${placeInfo?.pathText ? `<div class="story-place-crumb is-detail">${icon('pin')}<span>${esc(placeInfo.pathText)}</span></div>` : ''}
      ${card.aliases?.length || card.triggers?.length || card.relations?.length ? `<div class="story-scene-box">
        ${card.aliases?.length ? `<div><strong>别名</strong>：${esc(card.aliases.join('、'))}</div>` : ''}
        ${card.triggers?.length ? `<div><strong>触发词</strong>：${esc(card.triggers.join('、'))}</div>` : ''}
        ${card.relations?.length ? `<div><strong>关联</strong>：${esc(card.relations.map(r => `${r.rel || '关联'} → ${r.target}`).join('、'))}</div>` : ''}
      </div>` : ''}
      ${entries.length ? `<div class="story-fact-fields">
        ${entries.map(([key, val]) => {
          const fEv = card.fieldEvidence?.[key];
          const fConf = (fEv?.stale && !locked.has(key)) ? 'guess' : (card.fieldConfidence?.[key] || '');
          const milestones = card.kind === 'relationship' && key === '经历' ? splitMilestones(val) : [];
          const bodyHtml = milestones.length > 1
            ? `<ul class="story-milestone-list">${milestones.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`
            : `<p>${esc(val)}</p>`;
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
              <span class="story-fact-block-badges">${confPillHTML(fConf, { showFact: true })}${locked.has(key) ? '<span class="story-field-lock">手动锁定</span>' : ''}</span>
            </div>
            ${bodyHtml}
            ${evHtml}
          </div>`;
        }).join('')}
      </div>` : '<div class="story-scene-box"><div>这张卡片还没有填写具体内容，点右上角「⋯ → 编辑卡片」即可补充。</div></div>'}
      ${childPlaces.length ? `<div class="story-fact-block">
        <div class="story-fact-block-label"><span>下级地点（${childPlaces.length}）</span></div>
        <div class="story-subplace-chips">${childPlaces.map(ch => `<button type="button" class="story-subplace-chip" data-jump-place="${esc(ch.id)}">${icon('pin')}<span>${esc(ch.name)}</span></button>`).join('')}</div>
      </div>` : ''}
      ${card.evidenceFloors?.length ? `<div class="story-card-meta"><span>来源楼层：第 ${esc(card.evidenceFloors.slice(-8).join('、'))} 楼</span></div>` : ''}
    </div>`;

    const previewSheet = openSheet(card.name, previewHtml, [], {
      headerMoreLabel: '卡片操作',
      headerMore: async previewDialog => {
        const choice = await menu(ctx, `${card.name} · 操作`, [
          { key: 'edit', icon: 'edit', label: '编辑卡片', note: '修改名称、别名、字段或合并重复卡' },
          ...(card.kind === 'place' ? [{ key: 'add-child', icon: 'plus', label: '新建下级子地点', note: `在「${card.name}」下继续细分地点层级` }] : []),
          { key: 'pin', icon: 'tack', label: card.pinned ? '取消置顶' : '置顶常驻', note: card.pinned ? '恢复按剧情相关性自动带入' : '每轮对话都强制注入这张卡片' },
          { key: 'history', icon: 'clock', label: '查看变化经过', note: '浏览这张卡片历次修改记录' },
          { key: 'status', icon: 'check', label: card.status === 'retired' ? '恢复为活跃' : '标记为已结束', note: card.status === 'retired' ? '重新参与剧情注入' : '归档保留，不再优先占用注入预算' },
          { key: 'delete', icon: 'trash', label: '删除卡片', note: '从事实卡片列表中移除', danger: true },
        ], { over: true });
        if (!choice) return;
        if (choice === 'edit') {
          previewDialog.close();
          openFactEditor(card);
        } else if (choice === 'add-child') {
          previewDialog.close();
          openFactEditor(null, { kind: 'place', parentPath: placeInfo?.chain?.join(' → ') || card.name });
        } else if (choice === 'pin') {
          await ctx.api.storySaveFactCard({ id: card.id, pinned: !card.pinned });
          ctx.notify(card.pinned ? '已取消置顶' : '已置顶常驻');
          previewDialog.close();
          refresh();
        } else if (choice === 'history') {
          openCardHistory(card);
        } else if (choice === 'status') {
          const nextStatus = card.status === 'retired' ? 'active' : 'retired';
          await ctx.api.storySaveFactCard({ id: card.id, status: nextStatus });
          ctx.notify(nextStatus === 'retired' ? '已标记为已结束' : '已恢复为活跃');
          previewDialog.close();
          refresh();
        } else if (choice === 'delete') {
          if (!await ctx.confirm(`删除「${card.name}」？`, '删除后可在「变化与撤回」中查看记录。')) return;
          await ctx.api.storyDeleteFactCard(card.id);
          ctx.notify('卡片已删除');
          previewDialog.close();
          refresh();
        }
      },
    });
    previewSheet.body.addEventListener('click', e => {
      const floorBtn = e.target.closest('[data-jump-floor]');
      if (floorBtn) {
        openFloorExcerptDialog(Number(floorBtn.dataset.jumpFloor), String(floorBtn.dataset.jumpQuote || '').trim());
        return;
      }
      const jump = e.target.closest('[data-jump-place]');
      if (!jump) return;
      const target = (snap?.facts?.cards || []).find(c => c.id === jump.dataset.jumpPlace);
      if (target) { previewSheet.close(); openFactPreview(target); }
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
      openFloorExcerptDialog(Number(floorBtn.dataset.jumpFloor), String(floorBtn.dataset.jumpQuote || '').trim());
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

  function modelComboField(kind, fieldKey, label, value, placeholder = '可直接输入，或点右侧箭头拉取') {
    return field(label, `<div class="combo" data-model-combo="${kind}">
      <input data-field="${esc(fieldKey)}" data-model-input="${kind}" aria-label="${esc(label)}" type="text" value="${esc(value || '')}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false">
      <button type="button" class="combo-open" data-fetch-models="${kind}" aria-expanded="false" aria-label="拉取模型列表">${icon('down')}</button>
    </div>
    <p class="story-combo-hint" data-model-status="${kind}" hidden></p>
    <div class="combo-menu" data-model-menu="${kind}" hidden></div>`);
  }

  function openSettingsDialog() {
    const st = snap?.settings || {};
    const auto = st.automation || {};
    const inj = st.injection || {};
    const fs = st.facts || {};
    const vec = st.vector || {};
    const prompts = st.generationPrompts || {};
    const presetsMeta = snap?.presets || { list: [], selectedId: '' };
    const fetchedModels = { llm: [], embedding: [], queryRewrite: [], rerank: [] };

    const presetOptions = (presetsMeta.list || []).map(p => [p.id, `${p.name}${p.builtIn ? '（内置）' : ''}`]);
    const currentPresetId = presetsMeta.selectedId || presetOptions[0]?.[0] || '';

    const collectSettingsPatch = sheet => {
      const val = k => sheet.body.querySelector(`[data-field="${k}"]`)?.value;
      const chk = k => !!sheet.body.querySelector(`[data-field="${k}"]`)?.checked;
      const customKey = String(val('customKey') || '').trim();
      const vecKey = String(val('vecCustomKey') || '').trim();
      const vecQueryKey = String(val('vecQueryKey') || '').trim();
      const autoMode = ['remind', 'draft', 'commit_hide'].includes(val('autoMode')) ? val('autoMode') : 'draft';
      return {
        autoActivateNewChats: chk('autoActivateNewChats'),
        scanRules: { includeTags: val('includeTags'), excludeTags: val('excludeTags') },
        turnSummary: {
          enabled: chk('turnEnabled'),
          auto: chk('turnEnabled'),
          saveMode: autoMode === 'commit_hide' ? 'commit' : 'draft',
        },
        inlineGeneration: { summaryEnabled: chk('inlineSummary') },
        automation: {
          enabled: chk('autoSummary'),
          autoSummary: chk('autoSummary'),
          mode: autoMode,
          autoCommit: autoMode === 'commit_hide',
          floorInterval: Math.max(2, Number(val('floorInterval') || 10)),
          autoHidePreserveRecent: Math.max(0, Number(val('autoHidePreserveRecent') ?? 2)),
          epicEnabled: chk('epicEnabled'),
          epicAfterStages: Math.max(3, Math.min(50, Number(val('epicAfterStages') || 6))),
          apiProvider: val('apiProvider') === 'custom' ? 'custom' : 'tavern',
          customApi: {
            baseUrl: String(val('customUrl') || '').trim(),
            model: String(val('customModel') || '').trim(),
            viaTavern: chk('customViaTavern'),
            ...(customKey ? { apiKey: customKey } : {}),
          },
        },
        injection: {
          enabled: chk('injEnabled'),
          depth: Math.max(0, Number(val('injDepth') || 1)),
          role: Number(val('injRole') || 0),
          template: val('injTemplate') || inj.template,
        },
        generationPrompts: {
          summaryLength: val('summaryLength') || 'balanced',
          stage: val('promptStage') || prompts.stage,
          epic: val('promptEpic') || prompts.epic,
          facts: val('promptFacts') || prompts.facts,
        },
        facts: {
          enabled: chk('factsEnabled'),
          auto: chk('factsAuto'),
          deepAuto: chk('factsDeepAuto'),
          review: chk('factsReview'),
          everySummaries: Math.max(1, Number(val('factsEvery') || 6)),
          idleMinutes: 0,
          injectReflection: chk('factsReflection'),
        },
        vector: {
          embeddingProvider: val('vecProvider') || 'local',
          queryMode: val('vecQueryMode') || 'off',
          queryRewriteProvider: val('vecQueryProvider') === 'custom' ? 'custom' : 'tavern',
          topK: Math.max(1, Number(val('vecTopK') || 4)),
          maxInjectChars: Math.max(200, Number(val('vecMaxChars') || 1600)),
          keywordTriggers: String(val('vecKeywords') || ''),
          graphRecallEnabled: chk('vecGraphRecall'),
          rerankEnabled: chk('vecRerank'),
          customApi: {
            baseUrl: String(val('vecCustomUrl') || '').trim(),
            model: String(val('vecCustomModel') || '').trim(),
            limits: Object.fromEntries([...embedLimitFields.map(([key]) => key), 'inputFormat', 'protocol']
              .map(key => [key, val('vecLimit-' + key) || ''])),
            ...(vecKey ? { apiKey: vecKey } : {}),
          },
          queryCustomApi: {
            baseUrl: String(val('vecQueryUrl') || '').trim(),
            model: String(val('vecQueryModel') || '').trim(),
            ...(vecQueryKey ? { apiKey: vecQueryKey } : {}),
          },
          rerankCustomApi: {
            model: String(val('vecRerankModel') || '').trim(),
          },
        },
      };
    };

    const d = openSheet('模式与设置', `<div class="story-sheet-stack">
      ${groupTitle('配置预设 · 全聊天通用')}
      <div class="story-preset-box">
        <p class="story-preset-note">在这里保存的设置或切换的预设，会自动作为<strong>全局通用配置</strong>同步给所有已启用的聊天（各聊天记录和事实卡片互不干扰）。</p>
        ${presetOptions.length ? field('已保存预设', select('presetSelect', currentPresetId, presetOptions)) : ''}
        <div class="story-preset-acts">
          <button type="button" class="secondary" data-preset-act="apply">应用所选</button>
          <button type="button" class="secondary" data-preset-act="save-new">存为新预设</button>
          <button type="button" class="secondary" data-preset-act="update">更新当前</button>
          <button type="button" class="secondary" data-preset-act="delete">删除</button>
        </div>
      </div>

      ${groupTitle('运行模式（点一下即可切换）')}
      <div class="story-mode-list">
        ${MODES.map(m => `<button type="button" class="story-mode-card" data-switch-mode="${m.id}" aria-pressed="${snap?.mode === m.id}">
          <span class="story-mode-top"><strong>${esc(m.name)}</strong><span class="story-pill ${snap?.mode === m.id ? 'solid' : 'accent'}">${snap?.mode === m.id ? '当前' : esc(m.badge)}</span></span>
          <small>${esc(m.desc)}</small>
        </button>`).join('')}
      </div>
      <div class="group">
        ${toggle('injEnabled', '启用剧情记忆注入', inj.enabled !== false)}
        ${toggle('autoActivateNewChats', '以后新开聊天自动开启', !!snap?.autoActivateNewChats, '新角色卡或新开存档自动沿用全局配置开启；单独停用过的聊天保持停用。')}
      </div>

      <details class="story-details"><summary>扫描与摘要来源</summary><div class="story-details-body">
        ${field('读取标签（摘要标签也用于向量索引）', input('includeTags', st.scanRules?.includeTags || ''))}
        ${field('排除标签（扫描、摘要来源与索引共用）', input('excludeTags', st.scanRules?.excludeTags || ''), '这些标签会从扫描、摘要来源和向量索引中排除。需要读取的摘要标签请放在「读取标签」里。索引会自动把这些摘要从正文分离，并单独建立摘要条目。')}
        ${toggle('turnEnabled', '启用每轮自动摘要', !!st.turnSummary?.enabled)}
        ${toggle('inlineSummary', '使用主模型随文输出摘要块', !!st.inlineGeneration?.summaryEnabled)}
      </div></details>

      <details class="story-details"><summary>自动总结与篇幅</summary><div class="story-details-body">
        ${toggle('autoSummary', '达到阈值自动触发阶段总结', !!auto.autoSummary)}
        ${field('达到阈值时怎么办', select('autoMode', auto.mode || (auto.autoCommit ? 'commit_hide' : 'draft'), [
          ['remind', '仅提醒（不自动生成，需手动点生成）'],
          ['draft', '自动生成草稿（等你审核保存）'],
          ['commit_hide', '自动生成并直接保存、隐藏旧楼层'],
        ]), '选「仅提醒」时达到片段数不会自动发请求，只会提示你手动点生成；想要自动跑阶段总结请选择后两项。')}
        ${field('阶段总结触发片段数（按所选来源累计）', input('floorInterval', auto.floorInterval ?? 10, 'number', 'min="2" max="100"'))}
        ${field('隐藏时保留最近几楼', input('autoHidePreserveRecent', auto.autoHidePreserveRecent ?? 2, 'number', 'min="0" max="30"'))}
        ${toggle('epicEnabled', '阶段总结攒多了合并成多次总结', auto.epicEnabled !== false)}
        ${field('攒够几段就合并', input('epicAfterStages', auto.epicAfterStages ?? 6, 'number', 'min="3" max="50"'))}
        <p class="story-preset-note">合并最早的几段，最近 2 段不动；跟随上面的方式只提醒或生成草稿等你确认（多次总结不会自动保存）。</p>
        ${field('阶段总结篇幅档位', select('summaryLength', prompts.summaryLength === 'standard' ? 'balanced' : (prompts.summaryLength || 'balanced'), [['concise', '精简'], ['balanced', '标准'], ['detailed', '详尽']]))}
      </div></details>

      <details class="story-details"><summary>注入位置与精简</summary><div class="story-details-body">
        ${field('注入深度（0 为末尾）', input('injDepth', inj.depth ?? 1, 'number', 'min="0" max="999"'))}
        ${field('注入角色', select('injRole', inj.role ?? 0, [['0', 'System'], ['1', 'User'], ['2', 'Assistant']]))}
        ${field('注入模板（需保留 {{memory}}）', textArea('injTemplate', inj.template || '', 'rows="4"'))}
      </div></details>

      <details class="story-details"><summary>剧情事实参数</summary><div class="story-details-body">
        ${toggle('factsEnabled', '启用剧情事实卡片', fs.enabled !== false)}
        ${toggle('factsAuto', '新摘要满 N 条自动整理', fs.auto !== false)}
        ${toggle('factsDeepAuto', '阶段总结后自动深度对账', fs.deepAuto !== false)}
        ${toggle('factsReview', '整理结果先放入草稿审核', !!fs.review)}
        ${field('每累积几条摘要整理一次', input('factsEvery', fs.everySummaries ?? 6, 'number', 'min="1" max="50"'))}
        ${toggle('factsReflection', '同时注入主线与线索脉络', fs.injectReflection !== false)}
        ${snap?.facts?.legacy?.available ? btn('import-legacy-facts', '导入旧版剧情状态/表格为卡片', 'secondary') : ''}
      </div></details>

      <details class="story-details"><summary>向量检索与重排</summary><div class="story-details-body">
        <div class="story-subcard">
          <div class="story-subcard-title">1. 相似度引擎（嵌入模型）</div>
          ${field('向量嵌入后端', select('vecProvider', vec.embeddingProvider || 'local', [
            ['phone', `复用小手机向量模型${snap?.phoneEmbedReady ? '（已就绪）' : '（未配置时自动本地回退）'}`],
            ['local', '本地轻量检索（免配置）'],
            ['custom-openai', '独立自定义嵌入接口'],
          ]))}
          <div class="story-subcard-fold" data-vec-custom-box${vec.embeddingProvider === 'custom-openai' ? '' : ' hidden'}>
            ${field('独立嵌入接口地址', input('vecCustomUrl', vec.customApi?.baseUrl || '', 'url', 'placeholder="https://.../v1"'))}
            ${field('独立嵌入密钥（留空不变）', input('vecCustomKey', '', 'password', `placeholder="${vec.customApi?.hasKey ? '已保存，留空不变' : '可选'}"`))}
            ${modelComboField('embedding', 'vecCustomModel', '独立嵌入模型名', vec.customApi?.model || '')}
            <details class="story-details"><summary>高级兼容性（批量上限 / 协议）</summary><div class="story-details-body">
              ${embedLimitFields.map(([key, label]) => field(label, input('vecLimit-' + key, vec.customApi?.limits?.[key] || '', 'number', 'min="1" placeholder="自动"'))).join('')}
              ${field('输入格式', select('vecLimit-inputFormat', vec.customApi?.limits?.inputFormat || '', embedFormatChoices))}
              ${field('接口协议', select('vecLimit-protocol', vec.customApi?.limits?.protocol || '', embedProtocolChoices))}
            </div></details>
          </div>
        </div>

        <div class="story-subcard">
          <div class="story-subcard-title">2. 召回范围与图谱联想</div>
          ${toggle('vecGraphRecall', '启用图谱联想召回（PPR）', vec.graphRecallEnabled !== false, '复用剧情事实卡自动构建关联图谱，零额外模型开销。图谱分用于本轮排序。带入旧楼正文需有明确关系，或有词法、向量支持。')}
          <div class="story-field-grid">
            ${field('最多召回条数 (Top-K)', input('vecTopK', vec.topK ?? 4, 'number', 'min="1" max="20"'))}
            ${field('召回总字数上限', input('vecMaxChars', vec.maxInjectChars ?? 1600, 'number', 'min="200" max="12000"'))}
          </div>
          ${field('自定义触发词（可选）', input('vecKeywords', vec.keywordTriggers || '', 'text', 'placeholder="逗号分隔，命中时强制检索"'))}
        </div>

        <div class="story-subcard">
          <div class="story-subcard-title">3. 进阶增强（可选）</div>
          ${field('查询改写方式', select('vecQueryMode', vec.queryMode || 'off', [['off', '直接按最新发言查'], ['local', '本地关键词扩展'], ['llm', '模型改写检索句']]))}
          <div class="story-subcard-fold" data-vec-rewrite-box${vec.queryMode === 'llm' ? '' : ' hidden'}>
            ${field('改写所用模型', select('vecQueryProvider', vec.queryRewriteProvider || 'tavern', [
              ['tavern', '复用小手机「引擎 → 文字模型」'],
              ['custom', '单独指定改写小模型（地址留空复用向量接口）'],
            ]))}
            <div class="story-subcard-fold" data-vec-rewrite-custom${vec.queryRewriteProvider === 'custom' ? '' : ' hidden'}>
              ${modelComboField('queryRewrite', 'vecQueryModel', '改写小模型名', vec.queryCustomApi?.model || '')}
              ${field('改写独立接口地址（留空复用向量接口）', input('vecQueryUrl', vec.queryCustomApi?.baseUrl || '', 'url', 'placeholder="留空自动复用向量接口地址"'))}
              ${field('改写独立密钥（留空复用向量接口）', input('vecQueryKey', '', 'password', `placeholder="${vec.queryCustomApi?.hasKey ? '已保存，留空不变' : '留空自动复用向量接口密钥'}"`))}
            </div>
          </div>
          ${toggle('vecRerank', '启用 /v1/rerank 精排', !!vec.rerankEnabled)}
          <div class="story-subcard-fold" data-vec-rerank-box${vec.rerankEnabled ? '' : ' hidden'}>
            ${modelComboField('rerank', 'vecRerankModel', '精排模型名', vec.rerankCustomApi?.model || '')}
            <p class="story-preset-note" data-vec-rerank-note>${(vec.embeddingProvider || 'local') === 'local' ? '提示：精排接口需要远程地址与密钥，请先在上方切到「复用小手机向量模型」或「独立自定义嵌入接口」。' : '默认沿用上方向量接口的地址与密钥，无需重复填写。'}</p>
          </div>
        </div>
      </div></details>

      <details class="story-details"><summary>提示词与独立模型覆盖</summary><div class="story-details-body">
        <div class="story-subcard">
          <div class="story-subcard-title">总结与整理所用模型</div>
          ${field('模型来源', select('apiProvider', auto.apiProvider || 'tavern', [
            ['tavern', '复用小手机「引擎 → 文字模型」'],
            ['custom', '为剧情单独指定 OpenAI 兼容接口（可配独立快模型）'],
          ]))}
          <div class="story-subcard-fold" data-llm-custom-box${auto.apiProvider === 'custom' ? '' : ' hidden'}>
            ${field('独立接口地址', input('customUrl', auto.customApi?.baseUrl || '', 'url', 'placeholder="https://.../v1"'))}
            ${field('独立接口密钥（留空不变）', input('customKey', '', 'password', `placeholder="${auto.customApi?.hasKey ? '已保存，留空不变' : '可选'}"`))}
            ${toggle('customViaTavern', '独立接口经酒馆后端转发', !!auto.customApi?.viaTavern)}
            ${modelComboField('llm', 'customModel', '独立模型名', auto.customApi?.model || '')}
            <p class="story-preset-note">遇到跨域（CORS）、云酒馆账号密码登录，或使用火山方舟 Coding Plan（地址填 https://ark.cn-beijing.volces.com/api/coding/v3 与专属密钥，模型手填套餐支持的模型名）时，开启「独立接口经酒馆后端转发」即可。</p>
          </div>
        </div>
        <div class="story-subcard">
          <div class="story-subcard-title">自定义提示词</div>
          ${field('阶段总结提示词', textArea('promptStage', prompts.stage || '', 'rows="4"'))}
          ${field('多次总结提示词', textArea('promptEpic', prompts.epic || '', 'rows="4"'))}
          ${field('剧情事实提示词', textArea('promptFacts', prompts.facts || '', 'rows="4"'))}
        </div>
      </div></details>

      <div class="story-action-bar">
        <button type="button" class="secondary" data-cfg="export">导出配置 JSON</button>
        <button type="button" class="secondary" data-cfg="import">导入配置 JSON</button>
      </div>
      <button type="button" class="danger" data-cfg="disable">在当前聊天停用「剧情」</button>
    </div>`, [
      { label: '保存为全局设置', style: 'primary', onClick: async sheet => {
        await ctx.api.storySaveSettings(collectSettingsPatch(sheet));
        ctx.notify('全局剧情设置已保存');
        sheet.close();
        refresh();
      } },
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);

    const renderModelMenu = (kind, filter = '') => {
      const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
      const inputEl = d.body.querySelector(`[data-model-input="${kind}"]`);
      if (!menuEl || !inputEl) return;
      const current = String(inputEl.value || '').trim();
      const q = String(filter || '').trim().toLowerCase();
      const list = (fetchedModels[kind] || []).filter(id => !q || id.toLowerCase().includes(q));
      if (!list.length) {
        menuEl.innerHTML = `<span class="story-combo-hint">${fetchedModels[kind]?.length ? '没有匹配的模型，可直接手输' : '暂无候选模型'}</span>`;
        return;
      }
      menuEl.innerHTML = list.slice(0, 80).map(id => `<button type="button" class="combo-chip" data-pick-model="${kind}" data-model-id="${esc(id)}" aria-pressed="${current === id}">${esc(id)}</button>`).join('');
    };

    d.body.addEventListener('input', e => {
      const modelInput = e.target.closest('[data-model-input]');
      if (!modelInput) return;
      const kind = modelInput.dataset.modelInput;
      const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
      if (menuEl && !menuEl.hidden && fetchedModels[kind]?.length) {
        renderModelMenu(kind, modelInput.value);
      }
    });

    d.body.addEventListener('change', e => {
      const f = e.target.closest('[data-field]');
      if (!f) return;
      if (f.dataset.field === 'vecProvider') {
        const box = d.body.querySelector('[data-vec-custom-box]');
        if (box) box.hidden = f.value !== 'custom-openai';
        const note = d.body.querySelector('[data-vec-rerank-note]');
        if (note) note.textContent = f.value === 'local'
          ? '提示：精排接口需要远程地址与密钥，请先在上方切到「复用小手机向量模型」或「独立自定义嵌入接口」。'
          : '默认沿用上方向量接口的地址与密钥，无需重复填写。';
      } else if (f.dataset.field === 'vecQueryMode') {
        const box = d.body.querySelector('[data-vec-rewrite-box]');
        if (box) box.hidden = f.value !== 'llm';
      } else if (f.dataset.field === 'vecQueryProvider') {
        const box = d.body.querySelector('[data-vec-rewrite-custom]');
        if (box) box.hidden = f.value !== 'custom';
      } else if (f.dataset.field === 'vecRerank') {
        const box = d.body.querySelector('[data-vec-rerank-box]');
        if (box) box.hidden = !f.checked;
      } else if (f.dataset.field === 'apiProvider') {
        const box = d.body.querySelector('[data-llm-custom-box]');
        if (box) box.hidden = f.value !== 'custom';
      } else if (f.dataset.field === 'autoActivateNewChats') {
        ctx.api.storySaveSettings?.({ autoActivateNewChats: !!f.checked }).then(() => {
          if (snap) snap.autoActivateNewChats = !!f.checked;
        }).catch(() => {});
      }
    });

    d.body.addEventListener('click', async e => {
      const fetchBtn = e.target.closest('[data-fetch-models]');
      if (fetchBtn) {
        const kind = fetchBtn.dataset.fetchModels;
        const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
        const statusEl = d.body.querySelector(`[data-model-status="${kind}"]`);
        const isOpen = fetchBtn.getAttribute('aria-expanded') === 'true';
        if (isOpen && fetchedModels[kind]?.length) {
          fetchBtn.setAttribute('aria-expanded', 'false');
          if (menuEl) menuEl.hidden = true;
          return;
        }
        const read = k => String(d.body.querySelector(`[data-field="${k}"]`)?.value || '').trim();
        const baseUrl = kind === 'llm' ? read('customUrl') : kind === 'queryRewrite' ? (read('vecQueryUrl') || read('vecCustomUrl')) : read('vecCustomUrl');
        const apiKey = kind === 'llm' ? read('customKey') : kind === 'queryRewrite' ? (read('vecQueryKey') || read('vecCustomKey')) : read('vecCustomKey');
        const viaTavern = kind === 'llm' && !!d.body.querySelector('[data-field="customViaTavern"]')?.checked;
        fetchBtn.classList.add('story-combo-loading');
        fetchBtn.disabled = true;
        if (statusEl) { statusEl.textContent = '正在拉取模型列表…'; statusEl.hidden = false; }
        try {
          const result = await ctx.api.storyFetchModels({ kind, baseUrl, apiKey, viaTavern });
          fetchedModels[kind] = result?.recommended?.length ? result.recommended : (result?.models || []);
          fetchBtn.setAttribute('aria-expanded', 'true');
          if (menuEl) {
            renderModelMenu(kind, '');
            menuEl.hidden = false;
          }
          if (statusEl) { statusEl.textContent = result?.notice || `已拉取 ${fetchedModels[kind].length} 个模型，点击选择`; statusEl.hidden = false; }
        } catch (error) {
          if (statusEl) { statusEl.textContent = error?.message || '拉取模型失败'; statusEl.hidden = false; }
          ctx.notify(error?.message || '拉取模型失败', { error: true });
        } finally {
          fetchBtn.classList.remove('story-combo-loading');
          fetchBtn.disabled = false;
        }
        return;
      }

      const pickModelBtn = e.target.closest('[data-pick-model]');
      if (pickModelBtn) {
        const kind = pickModelBtn.dataset.pickModel;
        const modelId = pickModelBtn.dataset.modelId;
        const inputEl = d.body.querySelector(`[data-model-input="${kind}"]`);
        const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
        const openBtn = d.body.querySelector(`[data-fetch-models="${kind}"]`);
        if (inputEl) inputEl.value = modelId;
        if (menuEl) menuEl.hidden = true;
        if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
        return;
      }

      const presetAct = e.target.closest('[data-preset-act]')?.dataset.presetAct;
      if (presetAct) {
        const selectedId = d.body.querySelector('[data-field="presetSelect"]')?.value || '';
        try {
          if (presetAct === 'apply') {
            if (!selectedId) throw new Error('请先选择一套预设');
            await ctx.api.storyApplyPreset({ id: selectedId, asGlobal: true });
            ctx.notify('已切换配置预设并同步为全聊天通用');
            d.close();
            refresh();
          } else if (presetAct === 'save-new') {
            openSavePresetDialog(async () => {
              await ctx.api.storySaveSettings(collectSettingsPatch(d));
            }, () => { d.close(); });
          } else if (presetAct === 'update') {
            if (!selectedId) throw new Error('请先选择要更新的自定义预设');
            if (!await ctx.confirm('覆盖这套剧情预设？', '这套已保存的预设会换成现在的设置，并应用到使用全局配置的聊天。', {over: true}) || !d.live) return;
            await ctx.api.storySaveSettings(collectSettingsPatch(d));
            await ctx.api.storySavePreset({ id: selectedId, asGlobal: true });
            ctx.notify('已更新当前预设并同步为全局配置');
            d.close();
            refresh();
          } else if (presetAct === 'delete') {
            if (!selectedId) throw new Error('请先选择要删除的预设');
            if (!await ctx.confirm('删除这套配置预设？', '只删除预设条目，不会影响已生成的剧情记忆。')) return;
            await ctx.api.storyDeletePreset(selectedId);
            ctx.notify('预设已删除');
            d.close();
            refresh();
          }
        } catch (error) {
          ctx.notify(error?.message || String(error), { error: true });
        }
        return;
      }

      const modeBtn = e.target.closest('[data-switch-mode]');
      if (modeBtn) {
        await ctx.api.storyApplyMode(modeBtn.dataset.switchMode);
        ctx.notify(`已切换为「${MODE_LABELS[modeBtn.dataset.switchMode]}」（全聊天通用）`);
        d.close();
        refresh();
        return;
      }
      if (e.target.closest('[data-action="import-legacy-facts"]')) {
        await ctx.api.storyImportLegacyFacts();
        ctx.notify('旧版数据已导入为事实卡片');
        d.close();
        refresh();
        return;
      }
      const cfg = e.target.closest('[data-cfg]')?.dataset.cfg;
      if (cfg === 'export') {
        const json = ctx.api.storyExportConfig();
        await copyText(ctx.win, json);
        ctx.notify('配置 JSON 已复制到剪贴板');
      } else if (cfg === 'import') {
        openImportConfigDialog();
      } else if (cfg === 'disable') {
        if (!await ctx.confirm('在当前聊天停用「剧情」？', '停用后不再向本聊天注入提示词或自动总结，已有数据会保留，随时可以重新开启。')) return;
        await ctx.api.storyDisable();
        ctx.notify('已在当前聊天停用「剧情」');
        d.close();
        refresh();
      }
    });
  }

  function openSavePresetDialog(beforeSave, onSaved) {
    openSheet('存为新配置预设', `<div class="story-sheet-stack">
      ${field('预设名称', input('newPresetName', '', 'text', 'placeholder="例如：长篇古风全自动"'))}
      ${toggle('newPresetGlobal', '同时设为全聊天通用的全局配置', true)}
    </div>`, [
      { label: '保存预设', style: 'primary', onClick: async sheet => {
        const name = String(sheet.body.querySelector('[data-field="newPresetName"]')?.value || '').trim();
        const asGlobal = !!sheet.body.querySelector('[data-field="newPresetGlobal"]')?.checked;
        if (!name) { ctx.notify('请填写预设名称', { error: true }); return; }
        if (typeof beforeSave === 'function') await beforeSave();
        await ctx.api.storySavePreset({ name, asGlobal });
        ctx.notify(`已保存预设「${name}」`);
        sheet.close();
        onSaved?.();
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ], { dialogOptions: { over: true } });
  }

  function openImportConfigDialog() {
    openSheet('导入配置 JSON', `<div class="story-sheet-stack">
      ${field('粘贴之前导出的配置 JSON', textArea('importJson', '', 'rows="8" placeholder="{ ... }"'))}
    </div>`, [
      { label: '导入并生效', style: 'primary', onClick: async sheet => {
        const text = sheet.body.querySelector('[data-field="importJson"]')?.value || '';
        if (!await ctx.confirm('导入并替换当前剧情配置？', '导入的设置会应用到使用全局配置的聊天。已有剧情记忆会保留。', {over: true}) || !sheet.live) return;
        await ctx.api.storyImportConfig(text);
        ctx.notify('配置已导入并同步为全局配置');
        sheet.close();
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
      { key: 'carry-over', icon: 'branch', label: '带着记忆开启新窗口 / 跨卡', note: '本卡重开新窗，或打包带去其他角色卡' },
      { key: 'settings', icon: 'sliders', label: '模式与设置', note: '配置预设、模型拉取与全聊天通用设置' },
      { key: 'inspector', icon: 'eye', label: '查看上一轮提示词', note: '核对发给模型的记忆注入' },
      { key: 'archive', icon: 'layers', label: '发送精简与楼层收纳', note: '省 token 与隐藏已总结楼层' },
      { key: 'disable', icon: 'stop', label: '在当前聊天停用', note: '保留数据但停止注入与后台任务', danger: true },
    ];
    const choice = await menu(ctx, '剧情 · 更多', items);
    if (choice === 'apply-capsule') openApplyCapsuleDialog();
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

  view.on('click', '[data-action="summary-filter"]', el => { summaryFilter = el.dataset.value || 'all'; render(); });
  view.on('click', '[data-action="summary-view-toggle"]', () => {
    summaryViewMode = summaryViewMode === 'tree' ? 'flat' : 'tree';
    if (summaryViewMode === 'tree') summaryFilter = 'all';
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
  view.on('click', '[data-action="open-facts-history"]', () => openFactsHistoryDialog());
  view.on('click', '[data-action="consolidate-facts"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyConsolidateFacts({ deep: false });
      ctx.notify('已触发剧情事实整理');
      refresh();
    });
  });
  view.on('click', '[data-action="deep-facts"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyConsolidateFacts({ deep: true });
      ctx.notify('已触发深度全局对账');
      refresh();
    });
  });

  view.on('change', '[data-field="vector-enabled"]', async el => {
    const enabled = !!el.checked;
    const provider = enabled && snap?.phoneEmbedReady && snap?.vector?.embeddingProvider === 'local' ? 'phone' : undefined;
    await ctx.api.storySaveSettings({ vector: { enabled, ...(provider ? { embeddingProvider: provider } : {}) } });
    ctx.notify(enabled ? '已开启向量记忆' : '已关闭向量记忆');
    refresh();
  });

  view.on('click', '[data-action="vector-index"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyVectorIndex({ rebuild: false });
      ctx.notify('向量索引已更新');
      refresh();
    });
  });
  view.on('click', '[data-action="vector-rebuild"]', async el => {
    await view.busy(el, async () => {
      await ctx.api.storyVectorIndex({ rebuild: true });
      ctx.notify('向量索引已重建');
      refresh();
    });
  });
  view.on('input', '[data-field="vector-query"]', el => { vectorQuery = el.value; });
  view.on('click', '[data-action="vector-search"]', async el => {
    await view.busy(el, async () => {
      const res = await ctx.api.storyVectorSearch(vectorQuery);
      vectorSearchHits = res?.hits || [];
      render();
    });
  });
  view.on('click', '[data-action="vector-clear-search"]', () => { vectorSearchHits = null; render(); });
  view.on('click', '[data-action="open-hit"]', el => {
    const list = vectorSearchHits !== null ? vectorSearchHits : (snap?.vector?.lastRecallHits || []);
    const hit = list[Number(el.dataset.index)];
    if (!hit) return;
    openSheet(hit.title || `楼层 #${hit.messageId}`, `<div class="story-sheet-stack">
      <div class="story-card-meta">
        <span class="story-pill accent">综合分 ${Number(hit.score || 0).toFixed(3)}</span>
        ${hit.decisionReason ? `<span>${esc(hit.decisionReason)}</span>` : ''}
      </div>
      ${renderHitBreakdown(hit)}
      ${renderGraphPath(hit, { detail: true })}
      <pre class="story-code-box">${esc(hit.text || hit.preview || '')}</pre>
    </div>`, [
      { label: '复制片段', style: 'primary', onClick: async () => { await copyText(ctx.win, hit.text || hit.preview || ''); ctx.notify('已复制'); } },
      { label: '关闭', style: 'secondary', onClick: sheet => sheet.close() },
    ]);
  });

  refresh();
  return view;
}

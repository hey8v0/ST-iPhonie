// Interactive Story Calendar, Living World Schedules, Secret Plotlines (Spoiler Curtain),
// World Event Dice & Bidirectional Character Invite Cards for Journal (手账).

import { esc, btn, field, input, select, textArea, empty } from './common.js';
import { icon } from './icons.js';
import { currentDm } from '../core/chat-windows.js';
import {
  CALENDAR_PRESETS,
  CALENDAR_SKELETONS,
  CALENDAR_INJECT_MODES,
  PLOTLINE_STAGES,
  SCHEDULE_KINDS,
  buildCalendarMonthGrid,
  formatCalendarDate,
  getMonthCount,
  itemsForDate,
  makeDateKey,
  parseDateKey,
} from '../core/journal/calendar.js';

const INJECT_SHORT = {
  off: '仅记录',
  ambient: '自然感知',
  director: '导演模式',
};

const INVITE_STATUS = {
  pending: '待定',
  accepted: '已约定',
  done: '已赴约',
  declined: '已婉拒',
};

export function createJournalCalendarController({
  ctx,
  api,
  getSnap,
  setSnap,
  render,
  pendingAction,
  setPendingActions,
}) {
  let selectedDateKey = '';
  let viewYear = null;
  let viewMonth = null;
  let viewPage = null;
  let lowerTab = 'plotlines'; // 'plotlines' | 'routines'
  const revealedPlotIds = new Set();
  let lastChatKey = '';

  function syncChatReset(snap) {
    const ck = String(snap?.chatKey || '');
    if (ck && lastChatKey && ck !== lastChatKey) {
      selectedDateKey = '';
      viewYear = null;
      viewMonth = null;
      viewPage = null;
      revealedPlotIds.clear();
    }
    if (ck) lastChatKey = ck;
  }

  function ensureSelection(cal) {
    const todayKey = cal?.todayKey || makeDateKey(cal?.config);
    if (!selectedDateKey) selectedDateKey = todayKey;
    const cfg = cal?.config;
    if (cfg?.skeleton === 'counter') {
      if (viewPage === null) viewPage = Math.floor((Math.max(1, cfg.day || 1) - 1) / 28);
    } else if (cfg) {
      if (viewYear === null) viewYear = cfg.year;
      if (viewMonth === null) viewMonth = cfg.month;
    }
    return selectedDateKey;
  }

  function stepMonth(delta) {
    const cal = getSnap()?.calendar;
    if (!cal?.config) return;
    const cfg = cal.config;
    if (cfg.skeleton === 'counter') {
      viewPage = Math.max(0, (viewPage ?? 0) + delta);
      render();
      return;
    }
    const maxM = getMonthCount(cfg);
    let y = viewYear ?? cfg.year;
    let m = (viewMonth ?? cfg.month) + delta;
    if (m > maxM) { m = 1; y += 1; }
    else if (m < 1) { m = maxM; y = Math.max(1, y - 1); }
    viewYear = y;
    viewMonth = m;
    render();
  }

  function jumpToToday() {
    const cal = getSnap()?.calendar;
    if (!cal?.config) return;
    selectedDateKey = cal.todayKey || makeDateKey(cal.config);
    if (cal.config.skeleton === 'counter') {
      viewPage = Math.floor((Math.max(1, cal.config.day || 1) - 1) / 28);
    } else {
      viewYear = cal.config.year;
      viewMonth = cal.config.month;
    }
    render();
  }

  function renderHTML() {
    const snap = getSnap();
    syncChatReset(snap);
    const cal = snap?.calendar;
    if (!cal || !cal.config) {
      return empty('剧情日历正在准备中…', '等待读取当前聊天的世界观与时钟信息。', 'calendar');
    }

    const cfg = cal.config;
    const selKey = ensureSelection(cal);
    const grid = buildCalendarMonthGrid(cal, { viewYear, viewMonth, viewPage });
    const presetInfo = CALENDAR_PRESETS[cfg.preset] || { label: '自定义历法' };
    const chronicleByDate = cal.chronicleByDate || {};

    // 1. Hero World Clock & Atmosphere Card
    const envVal = cal.atmosphere?.env || '';
    const omenVal = cal.atmosphere?.omen || '';
    const atmoChips = [
      envVal ? `<button type="button" class="jcal-atmo-chip" data-cal-act="edit-atmo"><small>${esc(cfg.envLabel || '环境状态')}</small><strong>${esc(envVal)}</strong></button>` : '',
      omenVal ? `<button type="button" class="jcal-atmo-chip" data-cal-act="edit-atmo"><small>${esc(cfg.omenLabel || '今日风向')}</small><strong>${esc(omenVal)}</strong></button>` : '',
    ].filter(Boolean);
    const atmoHTML = atmoChips.length
      ? `<div class="jcal-atmo-row${atmoChips.length === 1 ? ' is-single' : ''}">${atmoChips.join('')}</div>`
      : `<button type="button" class="jcal-atmo-empty" data-cal-act="edit-atmo">${icon('edit')}<span>填写「${esc(cfg.envLabel || '环境状态')}」或「${esc(cfg.omenLabel || '今日风向')}」小签</span></button>`;

    const countdownHTML = cal.countdownLeft !== null && cal.countdownLeft !== undefined && cfg.countdownLabel
      ? `<span class="jcal-countdown${cal.countdownLeft <= 2 ? ' urgent' : ''}">${icon('clock')}${cal.countdownLeft >= 0 ? `距${esc(cfg.countdownLabel)} ${cal.countdownLeft} 天` : `${esc(cfg.countdownLabel)}已过 ${Math.abs(cal.countdownLeft)} 天`}</span>`
      : '';

    const heroHTML = `<section class="jcal-hero">
      <div class="jcal-hero-top">
        <div class="jcal-hero-meta">
          <span class="jn-pill accent">${esc(presetInfo.label)}${cal.guessed ? ' · 自动识别' : ''}</span>
          <button type="button" class="jcal-inject-pill" data-mode="${esc(cal.injectMode || 'off')}" data-cal-act="cycle-inject" title="切换日历如何影响正文">${esc(INJECT_SHORT[cal.injectMode] || '仅记录')}</button>
        </div>
        <button type="button" class="jcal-gear-btn" data-cal-act="open-config" aria-label="历法与同步设置" title="历法与正文同步设置">${icon('settings')}</button>
      </div>
      <div class="jcal-date-row">
        <strong class="jcal-date-title">${esc(cal.formattedDate || formatCalendarDate(cfg, cal.todayKey, { includePeriod: true }))}</strong>
        ${countdownHTML}
      </div>
      ${atmoHTML}
      <div class="jcal-step-bar">
        <button type="button" class="jn-act-btn" data-cal-act="step-period">${icon('clock')}+1 时段</button>
        <button type="button" class="jn-act-btn" data-cal-act="step-day">${icon('calendar')}+1 天</button>
        <button type="button" class="jn-act-btn primary-act" data-cal-act="open-dice">${icon('dice')}世界事件骰子</button>
      </div>
    </section>`;

    // 2. Interactive Month / Cycle Calendar Matrix
    const gridHTML = `<section class="jcal-grid-card" aria-label="剧情日历月视图">
      <div class="jcal-grid-head">
        <button type="button" class="jcal-nav-ico" data-cal-act="prev-month" aria-label="上一月或上一页">${icon('back')}</button>
        <strong class="jcal-grid-title">${esc(grid.title)}</strong>
        <div class="jcal-grid-right">
          <button type="button" class="jcal-today-btn" data-cal-act="jump-today">今天</button>
          <button type="button" class="jcal-nav-ico" data-cal-act="next-month" aria-label="下一月或下一页">${icon('next')}</button>
        </div>
      </div>
      <div class="jcal-weekdays" style="grid-template-columns:repeat(${grid.cols},minmax(0,1fr))">${grid.weekLabels.map(w => `<span>${esc(w)}</span>`).join('')}</div>
      <div class="jcal-cells" style="grid-template-columns:repeat(${grid.cols},minmax(0,1fr))">${grid.cells.map(cell => {
        if (cell.empty) return '<span class="jcal-cell is-empty" aria-hidden="true"></span>';
        const dayBundle = itemsForDate(cal, cell.dateKey);
        const chr = chronicleByDate[cell.dateKey];
        const hasEvent = dayBundle.schedules.length > 0 || dayBundle.invites.length > 0;
        const hasMemory = Boolean(chr && (chr.summaries?.length || chr.floors?.length || chr.photos?.length || chr.note));
        const hasAlert = dayBundle.deadlines.length > 0 || cell.isCountdown;
        const isSelected = cell.dateKey === selKey;
        const cls = [
          'jcal-cell',
          cell.isToday ? 'is-today' : '',
          isSelected ? 'is-selected' : '',
          cell.isPast ? 'is-past' : '',
          cell.isCountdown ? 'is-countdown' : '',
        ].filter(Boolean).join(' ');
        const dots = [
          hasEvent ? '<i class="jcal-dot ev"></i>' : '',
          hasMemory ? '<i class="jcal-dot mem"></i>' : '',
          hasAlert ? '<i class="jcal-dot dl"></i>' : '',
        ].filter(Boolean).join('');
        return `<button type="button" class="${cls}" data-cal-act="select-date" data-date="${esc(cell.dateKey)}" aria-pressed="${isSelected}" aria-label="${esc(formatCalendarDate(cfg, cell.dateKey))}">
          <span class="jcal-cell-num">${cell.day}</span>
          ${dots ? `<span class="jcal-cell-dots" aria-hidden="true">${dots}</span>` : ''}
        </button>`;
      }).join('')}</div>
      <div class="jcal-grid-legend">
        <span><i class="jcal-dot ev"></i>日程 / 邀约</span>
        <span><i class="jcal-dot mem"></i>往日纪事</span>
        <span><i class="jcal-dot dl"></i>暗线期限</span>
      </div>
    </section>`;

    // 3. Selected Day Drawer
    const selBundle = itemsForDate(cal, selKey);
    const selChronicle = chronicleByDate[selKey] || null;
    const isSelToday = selKey === cal.todayKey;

    const invitesHTML = selBundle.invites.map(iv => {
      const targetName = iv.direction === 'incoming' ? iv.from : iv.to;
      const queued = !!pendingAction('invite', iv.title);
      return `<div class="jcal-invite-card is-${esc(iv.status)}">
        <div class="jcal-invite-top">
          <span class="jn-pill accent">${icon('mail')}${iv.direction === 'incoming' ? `${esc(iv.from || '角色')} 邀你` : `邀约 ${esc(iv.to || '角色')}`}</span>
          <span class="jn-pill">${esc(INVITE_STATUS[iv.status] || '待定')}</span>
        </div>
        <strong class="jcal-invite-title">${esc(iv.title)}</strong>
        <div class="jcal-invite-meta">
          ${iv.timeSlot ? `<span>${icon('clock')}${esc(iv.timeSlot)}</span>` : ''}
          ${iv.place ? `<span>${icon('pin')}${esc(iv.place)}</span>` : ''}
        </div>
        ${iv.note ? `<p class="jcal-invite-note">${esc(iv.note)}</p>` : ''}
        <div class="jcal-card-acts">
          ${targetName ? `<button type="button" class="jn-act-btn" data-cal-act="send-invite-chat" data-id="${esc(iv.id)}">${icon('chat')}${iv.sentToChat ? '再发私聊' : '发到私聊'}</button>` : ''}
          <button type="button" class="jn-act-btn primary-act${queued ? ' queued' : ''}" data-cal-act="queue-invite" data-id="${esc(iv.id)}">${icon(queued ? 'check' : 'flag')}${queued ? '已挂起' : '带进正文'}</button>
          <button type="button" class="jn-act-btn" data-cal-act="toggle-invite-done" data-id="${esc(iv.id)}">${iv.status === 'done' ? '恢复待定' : '已赴约'}</button>
          <button type="button" class="jn-act-btn danger" data-cal-act="del-invite" data-id="${esc(iv.id)}" aria-label="删除邀约">${icon('trash')}</button>
        </div>
      </div>`;
    }).join('');

    const schedulesHTML = selBundle.schedules.map(s => {
      const queued = !!pendingAction('calendar', s.title);
      const editable = s.from !== 'preset';
      return `<div class="jcal-sch-row${s.done ? ' is-done' : ''}">
        <button type="button" class="jcal-check-btn" data-cal-act="toggle-sch" data-id="${esc(s.id)}" ${editable ? '' : 'disabled'} aria-label="切换完成状态">${s.done ? icon('check') : ''}</button>
        <div class="jcal-sch-body">
          <div class="jcal-sch-head">
            <strong>${esc(s.title)}</strong>
            <span class="jn-pill">${esc(SCHEDULE_KINDS[s.kind] || '日程')}</span>
            ${s.timeSlot ? `<span class="jn-pill">${esc(s.timeSlot)}</span>` : ''}
          </div>
          ${(s.who || s.place || s.note) ? `<div class="jcal-sch-sub">${[s.who, s.place, s.note].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
        </div>
        <div class="jcal-sch-right">
          <button type="button" class="jcal-mini-ico${queued ? ' is-on' : ''}" data-cal-act="queue-sch" data-id="${esc(s.id)}" title="带进下一轮正文" aria-label="带进下一轮正文">${icon(queued ? 'check' : 'flag')}</button>
          ${editable ? `<button type="button" class="jcal-mini-ico danger" data-cal-act="del-sch" data-id="${esc(s.id)}" title="删除日程" aria-label="删除日程">${icon('trash')}</button>` : ''}
        </div>
      </div>`;
    }).join('');

    const deadlinesHTML = selBundle.deadlines.map(p => `<div class="jcal-deadline-strip">
      ${icon('flag')}<span>暗线截止：<strong>${esc(p.title)}</strong>（${esc(p.stage)} · ${p.progress}%）</span>
    </div>`).join('');

    const chronicleParts = [];
    if (selBundle.note) {
      chronicleParts.push(`<div class="jcal-note-box"><small>当日随笔</small><p>${esc(selBundle.note)}</p></div>`);
    }
    if (selChronicle?.summaries?.length) {
      chronicleParts.push(selChronicle.summaries.map(sum => `<div class="jcal-chr-item">
        <div class="jcal-chr-head">
          <strong>${esc(sum.title || '剧情摘要')}</strong>
          ${sum.floor !== null ? `<button type="button" class="jcal-floor-link" data-action="jump-floor" data-floor="${sum.floor}">第 ${sum.floor + 1} 楼</button>` : ''}
        </div>
        <p>${esc(sum.text)}</p>
      </div>`).join(''));
    } else if (selChronicle?.floors?.length) {
      chronicleParts.push(selChronicle.floors.slice(0, 3).map(fl => `<div class="jcal-chr-item">
        <div class="jcal-chr-head">
          <strong>${esc(fl.speaker)}</strong>
          <button type="button" class="jcal-floor-link" data-action="jump-floor" data-floor="${fl.floor}">跳回第 ${fl.floor + 1} 楼</button>
        </div>
        <p>${esc(fl.preview)}</p>
      </div>`).join(''));
    }
    if (selChronicle?.photos?.length) {
      chronicleParts.push(`<div class="jcal-chr-photos">${selChronicle.photos.map(ph => `<button type="button" class="jcal-chr-thumb" data-action="jump-floor" data-floor="${ph.floor}" aria-label="跳回第 ${ph.floor + 1} 楼插图"><img src="${esc(ph.url)}" alt="" loading="lazy"></button>`).join('')}</div>`);
    }

    const dayEmpty = !invitesHTML && !schedulesHTML && !deadlinesHTML && !chronicleParts.length;
    const dayCardHTML = `<section class="jcal-day-card">
      <div class="jcal-day-head">
        <div>
          <strong>${esc(formatCalendarDate(cfg, selKey))}</strong>
          ${isSelToday ? '<span class="jn-pill accent">今日</span>' : ''}
        </div>
        <div class="jcal-day-tools">
          <button type="button" class="jcal-tiny-btn" data-cal-act="add-sch" data-date="${esc(selKey)}">${icon('plus')}日程</button>
          <button type="button" class="jcal-tiny-btn" data-cal-act="add-invite" data-date="${esc(selKey)}">${icon('mail')}邀约</button>
          <button type="button" class="jcal-tiny-btn" data-cal-act="edit-date-note" data-date="${esc(selKey)}">${icon('edit')}随笔</button>
        </div>
      </div>
      ${deadlinesHTML}
      ${invitesHTML}
      ${schedulesHTML ? `<div class="jcal-sch-list">${schedulesHTML}</div>` : ''}
      ${chronicleParts.length ? `<div class="jcal-chronicle">${chronicleParts.join('')}</div>` : ''}
      ${dayEmpty ? `<p class="jcal-empty-day">这一天还没有日程或纪事。可以点右上角记日程、发邀约卡，或用上方「世界事件骰子」摇一条偶发事件。</p>` : ''}
    </section>`;

    // 4. Lower Section: Secret Plotlines (with Spoiler Curtain) vs Character Daily Routines
    const plotlines = cal.plotlines || [];
    const linkedThreads = cal.linkedThreads || [];
    const routines = (cal.schedules || []).filter(s => s.kind === 'routine' || !s.dateKey);

    const lowerHeadHTML = `<div class="jcal-lower-bar">
      <div class="segmented" role="group" aria-label="暗线或角色日程">
        <button type="button" data-cal-act="lower-tab" data-value="plotlines" aria-pressed="${lowerTab === 'plotlines'}">暗线编排 ${plotlines.length + linkedThreads.length}</button>
        <button type="button" data-cal-act="lower-tab" data-value="routines" aria-pressed="${lowerTab === 'routines'}">角色日程 ${routines.length}</button>
      </div>
      <button type="button" class="chip-button" data-cal-act="${lowerTab === 'plotlines' ? 'add-plotline' : 'add-routine'}">${icon('plus')}新增</button>
    </div>`;

    let lowerBodyHTML = '';
    if (lowerTab === 'plotlines') {
      if (!plotlines.length && !linkedThreads.length) {
        lowerBodyHTML = `<div class="jcal-soft-empty">
          <p>还没有暗线编排。你可以把幕后真相藏在「剧透帷幕」里，按阶段推进进度或点选带入下轮正文。</p>
          <div class="jcal-soft-acts">
            <button type="button" class="jn-act-btn primary-act" data-cal-act="add-plotline">${icon('plus')}新建暗线</button>
            <button type="button" class="jn-act-btn" data-cal-act="ai-setup">${icon('wand')}AI 生成世界历法与暗线</button>
          </div>
        </div>`;
      } else {
        const ownCards = plotlines.map(p => {
          const isRevealed = p.revealed || revealedPlotIds.has(p.id);
          const hasSecrets = Boolean(p.truth || p.trigger || p.clues);
          const queued = !!pendingAction('plotline', p.title);
          return `<article class="jcal-plot-card is-${esc(p.status)}">
            <div class="jcal-plot-top">
              <div class="jcal-plot-title">
                <strong>${esc(p.title)}</strong>
                <span class="jn-pill accent">${esc(p.stage)}</span>
                ${p.deadline ? `<span class="jn-pill danger">${icon('clock')}${esc(p.deadline)}</span>` : ''}
              </div>
              <span class="jcal-plot-pct">${p.progress}%</span>
            </div>
            <div class="jcal-progress" role="progressbar" aria-valuenow="${p.progress}" aria-valuemin="0" aria-valuemax="100"><div class="jcal-progress-fill" style="width:${p.progress}%"></div></div>
            ${p.surface ? `<p class="jcal-plot-surface"><small>表层动态</small>${esc(p.surface)}</p>` : ''}
            ${p.who ? `<div class="jcal-plot-who">相关人物：${esc(p.who)}</div>` : ''}
            ${hasSecrets ? `<div class="jcal-curtain${isRevealed ? ' is-open' : ''}">
              <button type="button" class="jcal-curtain-toggle" data-cal-act="toggle-spoiler" data-id="${esc(p.id)}" aria-expanded="${isRevealed}">
                ${icon(isRevealed ? 'eye' : 'eyeClosed')}<span>${isRevealed ? '收起幕后真相（剧透帷幕）' : '揭开幕后真相与线索（防剧透）'}</span>
              </button>
              ${isRevealed ? `<div class="jcal-curtain-body">
                ${p.truth ? `<div><small>幕后真相</small><p>${esc(p.truth)}</p></div>` : ''}
                ${p.clues ? `<div><small>已埋线索</small><p>${esc(p.clues)}</p></div>` : ''}
                ${p.trigger ? `<div><small>触发条件</small><p>${esc(p.trigger)}</p></div>` : ''}
              </div>` : ''}
            </div>` : ''}
            <div class="jcal-card-acts">
              <button type="button" class="jn-act-btn primary-act${queued ? ' queued' : ''}" data-cal-act="queue-plotline" data-id="${esc(p.id)}">${icon(queued ? 'check' : 'flag')}${queued ? '已挂起' : '下轮推进'}</button>
              <button type="button" class="jn-act-btn" data-cal-act="bump-plotline" data-id="${esc(p.id)}">+10%</button>
              <button type="button" class="jn-act-btn" data-cal-act="edit-plotline" data-id="${esc(p.id)}">${icon('edit')}编辑</button>
              <button type="button" class="jn-act-btn danger" data-cal-act="del-plotline" data-id="${esc(p.id)}" aria-label="删除暗线">${icon('trash')}</button>
            </div>
          </article>`;
        }).join('');

        const threadCards = linkedThreads.map(th => `<article class="jcal-plot-card is-linked">
          <div class="jcal-plot-top">
            <div class="jcal-plot-title">
              <strong>${esc(th.title)}</strong>
              <span class="jn-pill">${esc(th.stage)}</span>
              <span class="jn-pill">来自剧情事实卡</span>
            </div>
          </div>
          ${th.surface ? `<p class="jcal-plot-surface">${esc(th.surface)}</p>` : ''}
          <div class="jcal-card-acts">
            <button type="button" class="jn-act-btn" data-cal-act="promote-thread" data-title="${esc(th.title)}" data-surface="${esc(th.surface)}" data-deadline="${esc(th.deadline)}" data-who="${esc(th.who)}">${icon('plus')}转为暗线编排</button>
          </div>
        </article>`).join('');

        lowerBodyHTML = `<div class="jcal-plot-list">${ownCards}${threadCards}</div>`;
      }
    } else {
      if (!routines.length) {
        lowerBodyHTML = `<div class="jcal-soft-empty">
          <p>还没有角色常态日程。记录每个角色在清晨、午后或夜晚的习惯去处，开启「自然感知」后正文就能按时间自然偶遇。</p>
          <div class="jcal-soft-acts">
            <button type="button" class="jn-act-btn primary-act" data-cal-act="add-routine">${icon('plus')}新增角色日程</button>
            <button type="button" class="jn-act-btn" data-cal-act="ai-setup">${icon('wand')}AI 按角色卡生成</button>
          </div>
        </div>`;
      } else {
        const grouped = new Map();
        for (const r of routines) {
          const owner = r.who || '通用 / 世界常态';
          if (!grouped.has(owner)) grouped.set(owner, []);
          grouped.get(owner).push(r);
        }
        lowerBodyHTML = `<div class="jcal-routine-groups">${[...grouped.entries()].map(([who, list]) => `<details class="jcal-routine-group" open>
          <summary><strong>${esc(who)}</strong><small>${list.length} 项日常</small></summary>
          <div class="jcal-routine-items">${list.map(item => `<div class="jcal-sch-row">
            <div class="jcal-sch-body">
              <div class="jcal-sch-head">
                ${item.timeSlot ? `<span class="jn-pill accent">${esc(item.timeSlot)}</span>` : ''}
                <strong>${esc(item.title)}</strong>
              </div>
              ${(item.place || item.note) ? `<div class="jcal-sch-sub">${[item.place, item.note].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
            </div>
            <button type="button" class="jcal-mini-ico danger" data-cal-act="del-sch" data-id="${esc(item.id)}" aria-label="删除常态日程">${icon('trash')}</button>
          </div>`).join('')}</div>
        </details>`).join('')}</div>`;
      }
    }

    return `<div class="jcal-wrap">${heroHTML}${gridHTML}${dayCardHTML}${lowerHeadHTML}${lowerBodyHTML}</div>`;
  }

  /* ---------- Dialogs ---------- */

  function openConfigDialog() {
    const snap = getSnap();
    const cal = snap?.calendar;
    if (!cal) return;
    let draftCfg = { ...cal.config };
    let draftInject = cal.injectMode || 'off';
    let draftAiSync = cal.aiSyncOnExtract === true;

    const d = ctx.dialog('历法与正文同步设置', '');
    const paint = () => {
      if (!d.live) return;
      const sk = draftCfg.skeleton || 'gregorian';
      const presetPills = Object.values(CALENDAR_PRESETS).map(p => `<button type="button" class="jcal-preset-pill" data-cfg-preset="${esc(p.key)}" aria-pressed="${draftCfg.preset === p.key}">${esc(p.label)}</button>`).join('');
      const skeletonFields = sk === 'counter'
        ? `${field('周期前缀（例如：第 / Day ）', input('c-prefix', draftCfg.unitPrefix, 'text', 'maxlength="20"'))}
           ${field('周期后缀（例如：天 / 周期）', input('c-suffix', draftCfg.unitSuffix, 'text', 'maxlength="12"'))}
           ${field('阶段名称（选填，例如：当前副本）', input('c-cycle', draftCfg.cycleLabel, 'text', 'maxlength="24"'))}
           <div class="jcal-form-2col">
             ${field('当前第几天', input('c-day', String(draftCfg.day || 1), 'number', 'min="1" max="99999"'))}
             ${field('倒计时目标日（0 关闭）', input('c-cd-day', String(draftCfg.countdownDay || 0), 'number', 'min="0" max="99999"'))}
           </div>
           ${field('倒计时事件名（选填）', input('c-cd-label', draftCfg.countdownLabel, 'text', 'maxlength="24" placeholder="例如：血月降临"'))}`
        : `${field('纪元 / 年号（选填，例如：永安 / 星历 / 新历）', input('c-era', draftCfg.eraName, 'text', 'maxlength="20"'))}
           <div class="jcal-form-3col">
             ${field('年', input('c-year', String(draftCfg.year || 2026), 'number', 'min="1" max="99999"'))}
             ${field('月', input('c-month', String(draftCfg.month || 1), 'number', `min="1" max="${getMonthCount(draftCfg)}"`))}
             ${field('日', input('c-day', String(draftCfg.day || 1), 'number', 'min="1" max="60"'))}
           </div>
           ${sk === 'custom_cycle' ? `${field('自定义月份名（顿号或逗号隔开）', input('c-months', (draftCfg.monthNames || []).join('、'), 'text', 'maxlength="200"'))}
           <div class="jcal-form-2col">
             ${field('每月天数', input('c-dpm', String(Array.isArray(draftCfg.daysPerMonth) ? draftCfg.daysPerMonth[0] : (draftCfg.daysPerMonth || 30)), 'number', 'min="5" max="60"'))}
             ${field('自定义星期/旬名', input('c-weeks', (draftCfg.weekNames || []).join('、'), 'text', 'maxlength="60"'))}
           </div>` : ''}`;

      d.body.innerHTML = `<div class="jcal-cfg-stack">
        <div class="group pad">
          <div class="field"><span>快速世界观模板（点一下套用，下方仍可全自由修改）</span><div class="jcal-preset-grid">${presetPills}</div></div>
          ${field('历法骨架', select('c-skeleton', sk, CALENDAR_SKELETONS.map(x => [x.key, x.label])))}
          ${skeletonFields}
          ${field('当前时段', input('c-period', draftCfg.period || '', 'text', 'maxlength="16"'))}
          ${field('时段列表（顿号或逗号隔开）', input('c-periods', (draftCfg.periods || []).join('、'), 'text', 'maxlength="120"'))}
          <div class="jcal-form-2col">
            ${field('氛围槽 1 名称', input('c-env-label', draftCfg.envLabel || '环境状态', 'text', 'maxlength="14"'))}
            ${field('氛围槽 2 名称', input('c-omen-label', draftCfg.omenLabel || '今日风向', 'text', 'maxlength="14"'))}
          </div>
        </div>
        <div class="group pad">
          <div class="field">
            <span>影响正文方式</span>
            <div class="segmented" style="margin:0">${CALENDAR_INJECT_MODES.map(m => `<button type="button" data-cfg-inject="${m.key}" aria-pressed="${draftInject === m.key}">${esc(m.label)}</button>`).join('')}</div>
            <small class="hint" style="margin:6px 0 0;padding:0">${esc((CALENDAR_INJECT_MODES.find(m => m.key === draftInject) || CALENDAR_INJECT_MODES[0]).note)}</small>
          </div>
          <label class="setting-row" style="padding:4px 0">
            <span><strong>整理手账时同步刷新日历氛围</strong><small>仅在点「从最近正文更新手账」时顺带更新，不增加额外 API 调用</small></span>
            <input type="checkbox" class="switch" data-field="c-aisync"${draftAiSync ? ' checked' : ''}>
          </label>
        </div>
        <div class="actions">
          <button type="button" class="secondary" data-cfg-act="ai-setup">${icon('wand')}AI 按角色卡生成</button>
          <button type="button" class="primary" data-cfg-act="save">保存设置</button>
        </div>
      </div>`;
    };
    paint();

    const readDraftFromDom = () => {
      const val = k => d.body.querySelector(`[data-field=${k}]`)?.value ?? '';
      const splitList = raw => String(raw || '').split(/[、,，;；]+/).map(s => s.trim()).filter(Boolean);
      const nextSk = val('c-skeleton') || draftCfg.skeleton;
      draftCfg = {
        ...draftCfg,
        skeleton: nextSk,
        period: val('c-period') || draftCfg.period,
        periods: splitList(val('c-periods')).length ? splitList(val('c-periods')) : draftCfg.periods,
        envLabel: val('c-env-label') || '环境状态',
        omenLabel: val('c-omen-label') || '今日风向',
      };
      if (nextSk === 'counter') {
        draftCfg.unitPrefix = val('c-prefix');
        draftCfg.unitSuffix = val('c-suffix');
        draftCfg.cycleLabel = val('c-cycle');
        draftCfg.day = Number(val('c-day')) || 1;
        draftCfg.countdownDay = Number(val('c-cd-day')) || 0;
        draftCfg.countdownLabel = val('c-cd-label');
      } else {
        draftCfg.eraName = val('c-era');
        draftCfg.year = Number(val('c-year')) || 2026;
        draftCfg.month = Number(val('c-month')) || 1;
        draftCfg.day = Number(val('c-day')) || 1;
        if (nextSk === 'custom_cycle') {
          const ms = splitList(val('c-months'));
          if (ms.length) draftCfg.monthNames = ms;
          const ws = splitList(val('c-weeks'));
          if (ws.length) draftCfg.weekNames = ws;
          draftCfg.daysPerMonth = Number(val('c-dpm')) || 30;
        }
      }
      draftAiSync = !!d.body.querySelector('[data-field=c-aisync]')?.checked;
    };

    d.body.addEventListener('change', e => {
      if (e.target.matches('[data-field=c-skeleton]')) {
        readDraftFromDom();
        paint();
      } else if (e.target.matches('[data-field=c-aisync]')) {
        draftAiSync = !!e.target.checked;
      }
    });

    d.body.addEventListener('click', async e => {
      const pBtn = e.target.closest('[data-cfg-preset]');
      if (pBtn) {
        const key = pBtn.dataset.cfgPreset;
        const p = CALENDAR_PRESETS[key];
        if (p) {
          draftCfg = {
            ...draftCfg,
            skeleton: p.skeleton,
            preset: p.key,
            eraName: p.eraName || '',
            year: p.year || 2026,
            month: p.month || 1,
            day: p.day || 1,
            period: p.periods?.[0] || '清晨',
            monthNames: Array.isArray(p.monthNames) ? [...p.monthNames] : draftCfg.monthNames,
            daysPerMonth: p.daysPerMonth || 30,
            weekNames: Array.isArray(p.weekNames) ? [...p.weekNames] : draftCfg.weekNames,
            periods: Array.isArray(p.periods) ? [...p.periods] : draftCfg.periods,
            unitPrefix: p.unitPrefix || '第 ',
            unitSuffix: p.unitSuffix ?? ' 天',
            cycleLabel: p.cycleLabel || '',
            countdownLabel: p.countdownLabel || '',
            countdownDay: Number(p.countdownDay) || 0,
            envLabel: p.envLabel || '环境状态',
            omenLabel: p.omenLabel || '今日风向',
          };
          paint();
        }
        return;
      }
      const injBtn = e.target.closest('[data-cfg-inject]');
      if (injBtn) {
        readDraftFromDom();
        draftInject = injBtn.dataset.cfgInject;
        paint();
        return;
      }
      const actBtn = e.target.closest('[data-cfg-act]');
      if (!actBtn) return;
      if (actBtn.dataset.cfgAct === 'ai-setup') {
        d.close();
        await runAiSetup();
        return;
      }
      if (actBtn.dataset.cfgAct === 'save') {
        readDraftFromDom();
        try {
          const next = await api.journalCalendarSaveConfig?.({
            config: draftCfg,
            injectMode: draftInject,
            aiSyncOnExtract: draftAiSync,
          });
          if (next) setSnap(next);
          selectedDateKey = next?.calendar?.todayKey || '';
          viewYear = null; viewMonth = null; viewPage = null;
          d.close();
          ctx.notify('历法与正文同步设置已保存');
          render();
        } catch (err) {
          ctx.notify(err?.message || '保存失败', { error: true });
        }
      }
    });
  }

  function openAtmosphereDialog() {
    const cal = getSnap()?.calendar;
    if (!cal) return;
    const cfg = cal.config;
    const d = ctx.dialog('今日氛围小签', `<div class="group pad">
      ${field(cfg.envLabel || '环境状态', input('a-env', cal.atmosphere?.env || '', 'text', 'maxlength="48" placeholder="例如：微雨 / 魔力潮汐高涨 / 低辐射晴天"'))}
      ${field(cfg.omenLabel || '今日风向', input('a-omen', cal.atmosphere?.omen || '', 'text', 'maxlength="72" placeholder="例如：城门戒严 / 校园祭筹备热闹"'))}
    </div><div class="actions">${btn('a-save', '保存', 'primary')}</div>`);
    d.body.addEventListener('click', async e => {
      if (!e.target.closest('[data-action=a-save]')) return;
      const env = d.body.querySelector('[data-field=a-env]')?.value ?? '';
      const omen = d.body.querySelector('[data-field=a-omen]')?.value ?? '';
      try {
        const next = await api.journalCalendarSaveConfig?.({ atmosphere: { env, omen } });
        if (next) setSnap(next);
        d.close();
        ctx.notify('已更新今日氛围小签');
        render();
      } catch (err) {
        ctx.notify(err?.message || '保存失败', { error: true });
      }
    });
  }

  function openScheduleDialog(preset = {}) {
    const snap = getSnap();
    const cal = snap?.calendar;
    const periods = cal?.config?.periods || ['清晨', '午后', '黄昏', '深夜'];
    const isRoutine = preset.kind === 'routine';
    const d = ctx.dialog(isRoutine ? '新增角色常态日程' : '新增日程 / 纪念日', `<div class="group pad">
      ${field('类型', select('s-kind', preset.kind || 'event', Object.entries(SCHEDULE_KINDS)))}
      ${field('标题', input('s-title', preset.title || '', 'text', 'maxlength="70" placeholder="例如：海德巡查宅邸门禁 / 角色生日"'))}
      <div class="jcal-form-2col">
        ${field('时段（选填）', input('s-slot', preset.timeSlot || periods[0] || '', 'text', 'maxlength="16" placeholder="清晨 / 全天"'))}
        ${field('相关人物（选填）', input('s-who', preset.who || (snap?.characters?.[0]?.name || ''), 'text', 'maxlength="40"'))}
      </div>
      ${field('地点（选填）', input('s-place', preset.place || '', 'text', 'maxlength="40"'))}
      ${field('备注（选填）', textArea('s-note', preset.note || '', 'rows="2" maxlength="180"'))}
      <label class="setting-row" style="padding:4px 0">
        <span><strong>每年重复</strong><small>适合生日与周年纪念日</small></span>
        <input type="checkbox" class="switch" data-field="s-annual"${preset.repeatAnnual ? ' checked' : ''}>
      </label>
    </div><div class="actions">${btn('s-save', '保存', 'primary')}</div>`);

    d.body.addEventListener('click', async e => {
      if (!e.target.closest('[data-action=s-save]')) return;
      const val = k => d.body.querySelector(`[data-field=${k}]`)?.value ?? '';
      const kind = val('s-kind') || 'event';
      try {
        const next = await api.journalCalendarSaveSchedule?.({
          id: preset.id || '',
          kind,
          dateKey: kind === 'routine' ? '' : (preset.dateKey || selectedDateKey || cal?.todayKey || ''),
          title: val('s-title'),
          timeSlot: val('s-slot'),
          who: val('s-who'),
          place: val('s-place'),
          note: val('s-note'),
          repeatAnnual: !!d.body.querySelector('[data-field=s-annual]')?.checked,
        });
        if (next) setSnap(next);
        d.close();
        ctx.notify('已保存日程');
        render();
      } catch (err) {
        ctx.notify(err?.message || '保存失败', { error: true });
      }
    });
  }

  function openInviteDialog(preset = {}) {
    const snap = getSnap();
    const cal = snap?.calendar;
    const chars = (snap?.characters || []).map(c => c.name).filter(Boolean);
    const defaultChar = preset.target || chars[0] || snap?.cardName || '';
    const d = ctx.dialog('角色约会 / 邀约卡', `<div class="group pad">
      ${field('邀约方向', select('iv-dir', preset.direction || 'outgoing', [
        ['outgoing', '我发起邀约（你 → 角色）'],
        ['incoming', '记录角色邀约（角色 → 你）'],
      ]))}
      ${field('对象角色', input('iv-char', defaultChar, 'text', 'maxlength="40" placeholder="输入角色名"'))}
      ${field('约会 / 事项主题', input('iv-title', preset.title || '', 'text', 'maxlength="70" placeholder="例如：一起去旧书街喝下午茶"'))}
      <div class="jcal-form-2col">
        ${field('约定时间段', input('iv-slot', preset.timeSlot || cal?.config?.period || '午后', 'text', 'maxlength="16"'))}
        ${field('约定地点', input('iv-place', preset.place || snap?.world?.location || '', 'text', 'maxlength="48"'))}
      </div>
      ${field('附言 / 约会细节（选填）', textArea('iv-note', preset.note || '', 'rows="2" maxlength="180" placeholder="想说的话或约定暗号"'))}
    </div><div class="actions">${btn('iv-save', '创建邀约卡', 'primary')}</div>`);

    d.body.addEventListener('click', async e => {
      if (!e.target.closest('[data-action=iv-save]')) return;
      const val = k => d.body.querySelector(`[data-field=${k}]`)?.value ?? '';
      const dir = val('iv-dir') === 'incoming' ? 'incoming' : 'outgoing';
      const who = val('iv-char').trim();
      const me = snap?.userName || '我';
      try {
        const next = await api.journalCalendarSaveInvite?.({
          direction: dir,
          from: dir === 'incoming' ? who : me,
          to: dir === 'incoming' ? me : who,
          title: val('iv-title'),
          dateKey: preset.dateKey || selectedDateKey || cal?.todayKey || '',
          timeSlot: val('iv-slot'),
          place: val('iv-place'),
          note: val('iv-note'),
          status: 'pending',
        });
        if (next) setSnap(next);
        d.close();
        ctx.notify('邀约卡已贴到日历，可直接发到私聊或带进正文');
        render();
      } catch (err) {
        ctx.notify(err?.message || '创建邀约失败', { error: true });
      }
    });
  }

  function openPlotlineDialog(preset = {}) {
    const cal = getSnap()?.calendar;
    const d = ctx.dialog(preset.id ? '编辑暗线编排' : '新建暗线编排', `<div class="group pad">
      ${field('暗线标题', input('p-title', preset.title || '', 'text', 'maxlength="70" placeholder="例如：失踪遗嘱与密室钥匙"'))}
      <div class="jcal-form-2col">
        ${field('当前阶段', select('p-stage', preset.stage || PLOTLINE_STAGES[1], PLOTLINE_STAGES.map(s => [s, s])))}
        ${field('推进进度 (%)', input('p-prog', String(preset.progress ?? 20), 'number', 'min="0" max="100"'))}
      </div>
      <div class="jcal-form-2col">
        ${field('截止描述（选填）', input('p-deadline', preset.deadline || '', 'text', 'maxlength="40" placeholder="例如：三日后子时"'))}
        ${field('相关人物（选填）', input('p-who', preset.who || '', 'text', 'maxlength="60"'))}
      </div>
      ${field('表层动态（公开可见）', textArea('p-surface', preset.surface || '', 'rows="2" maxlength="200" placeholder="角色们表面上看到的局面"'))}
      ${field('幕后真相（默认收在剧透帷幕内）', textArea('p-truth', preset.truth || '', 'rows="3" maxlength="260" placeholder="真正的内幕或反派盘算"'))}
      ${field('已埋线索（选填）', input('p-clues', preset.clues || '', 'text', 'maxlength="200"'))}
      ${field('触发条件（选填）', input('p-trigger', preset.trigger || '', 'text', 'maxlength="160"'))}
    </div><div class="actions">${btn('p-save', '保存暗线', 'primary')}</div>`);

    d.body.addEventListener('click', async e => {
      if (!e.target.closest('[data-action=p-save]')) return;
      const val = k => d.body.querySelector(`[data-field=${k}]`)?.value ?? '';
      try {
        const next = await api.journalCalendarSavePlotline?.({
          id: preset.id || '',
          title: val('p-title'),
          stage: val('p-stage'),
          progress: Number(val('p-prog')) || 0,
          deadline: val('p-deadline'),
          deadlineDateKey: preset.deadlineDateKey || selectedDateKey || cal?.todayKey || '',
          who: val('p-who'),
          surface: val('p-surface'),
          truth: val('p-truth'),
          clues: val('p-clues'),
          trigger: val('p-trigger'),
        });
        if (next) setSnap(next);
        d.close();
        ctx.notify('暗线已保存');
        render();
      } catch (err) {
        ctx.notify(err?.message || '保存失败', { error: true });
      }
    });
  }

  function openDateNoteDialog(dateKey) {
    const cal = getSnap()?.calendar;
    const current = cal?.notesByDate?.[dateKey] || '';
    const d = ctx.dialog(`当日随笔 · ${formatCalendarDate(cal?.config, dateKey, { short: true })}`, `<div class="group pad">
      ${field('记下这一天发生的事或心情', textArea('dn-text', current, 'rows="4" maxlength="320" placeholder="留空保存即清除随笔"'))}
    </div><div class="actions">${btn('dn-save', '保存随笔', 'primary')}</div>`);
    d.body.addEventListener('click', async e => {
      if (!e.target.closest('[data-action=dn-save]')) return;
      const text = d.body.querySelector('[data-field=dn-text]')?.value ?? '';
      try {
        const next = await api.journalCalendarSaveDateNote?.(dateKey, text);
        if (next) setSnap(next);
        d.close();
        ctx.notify(text.trim() ? '已保存当日随笔' : '已清除当日随笔');
        render();
      } catch (err) {
        ctx.notify(err?.message || '保存失败', { error: true });
      }
    });
  }

  async function openDiceDialog() {
    let items = [];
    let busy = false;
    const d = ctx.dialog('世界事件骰子', '');
    const paint = () => {
      if (!d.live) return;
      const cards = items.map((ev, idx) => `<div class="jcal-dice-card">
        <div class="jcal-dice-head">
          <span class="jn-pill accent">${esc(ev.tone || '偶发事件')}</span>
          ${ev.from === 'ai' ? '<span class="jn-pill">AI 定制</span>' : '<span class="jn-pill">本地灵感池</span>'}
        </div>
        <strong>${esc(ev.title)}</strong>
        <p>${esc(ev.detail)}</p>
        ${(ev.who || ev.place) ? `<div class="jcal-sch-sub">${[ev.who, ev.place].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
        <div class="jcal-card-acts">
          <button type="button" class="jn-act-btn" data-dice-pick="${idx}" data-mode="schedule">${icon('calendar')}写入今日日程</button>
          <button type="button" class="jn-act-btn primary-act" data-dice-pick="${idx}" data-mode="queue">${icon('flag')}带入下轮正文</button>
        </div>
      </div>`).join('');
      d.body.innerHTML = `<div class="jcal-dice-stack">
        <div class="jcal-dice-bar">
          <button type="button" class="jn-act-btn" data-dice-roll="offline"${busy ? ' disabled' : ''}>${icon('dice')}再摇一次</button>
          <button type="button" class="jn-act-btn primary-act" data-dice-roll="ai"${busy ? ' disabled' : ''}>${icon('wand')}${busy ? 'AI 构思中…' : 'AI 剧情定制'}</button>
        </div>
        ${cards || '<p class="jcal-empty-day">正在掷骰…</p>'}
      </div>`;
    };

    const roll = async useAi => {
      busy = true;
      paint();
      try {
        items = (await api.journalCalendarRollEvents?.({ useAi })) || [];
      } catch (err) {
        ctx.notify(err?.message || '生成随机事件失败', { error: true });
      } finally {
        busy = false;
        paint();
      }
    };

    d.body.addEventListener('click', async e => {
      const rollBtn = e.target.closest('[data-dice-roll]');
      if (rollBtn) {
        await roll(rollBtn.dataset.diceRoll === 'ai');
        return;
      }
      const pickBtn = e.target.closest('[data-dice-pick]');
      if (!pickBtn) return;
      const ev = items[Number(pickBtn.dataset.dicePick)];
      if (!ev) return;
      const mode = pickBtn.dataset.mode;
      const cal = getSnap()?.calendar;
      if (mode === 'schedule') {
        try {
          const next = await api.journalCalendarSaveSchedule?.({
            kind: 'event',
            dateKey: selectedDateKey || cal?.todayKey || '',
            timeSlot: cal?.config?.period || '',
            title: ev.title,
            who: ev.who || '',
            place: ev.place || '',
            note: ev.detail || '',
          });
          if (next) setSnap(next);
          d.close();
          ctx.notify(`已将「${ev.title}」写入日程`);
          render();
        } catch (err) {
          ctx.notify(err?.message || '写入失败', { error: true });
        }
      } else {
        const nextActions = api.journalSetAction?.({ kind: 'calendar', label: ev.title, note: ev.detail }) || [];
        setPendingActions(nextActions);
        d.close();
        ctx.notify(`已挂入下一轮正文事件：「${ev.title}」`);
        render();
      }
    });

    await roll(false);
  }

  async function runAiSetup() {
    try {
      ctx.notify('正在根据角色卡与剧情生成世界历法…');
      const next = await api.journalCalendarAiSetup?.();
      if (next) setSnap(next);
      selectedDateKey = next?.calendar?.todayKey || '';
      viewYear = null; viewMonth = null; viewPage = null;
      render();
    } catch (err) {
      ctx.notify(err?.message || 'AI 生成历法失败', { error: true });
    }
  }

  async function sendInviteToPrivateChat(inviteId) {
    const snap = getSnap();
    const cal = snap?.calendar;
    const iv = (cal?.invites || []).find(x => x.id === inviteId);
    if (!iv) return;
    const targetName = iv.direction === 'incoming' ? iv.from : iv.to;
    if (!targetName) { ctx.notify('这条邀约还没有填写角色名', { error: true }); return; }
    try {
      const threads = (await api.listThreads?.()) || [];
      const thread = currentDm(threads, targetName) || await api.createThread?.({ type: 'dm', members: [targetName] });
      if (!thread?.id) throw Error('未能创建私聊会话');
      const dateStr = formatCalendarDate(cal?.config, iv.dateKey, { short: true });
      const msgText = `【邀约卡】${iv.title}\n时间：${dateStr}${iv.timeSlot ? ` · ${iv.timeSlot}` : ''}${iv.place ? `\n地点：${iv.place}` : ''}${iv.note ? `\n${iv.note}` : ''}`;
      await api.appendChat?.(thread.id, [{ from: 'me', kind: 'text', text: msgText }], { read: true });
      const next = await api.journalCalendarUpdateInvite?.(iv.id, { sentToChat: true, status: iv.status === 'pending' ? 'accepted' : iv.status });
      if (next) setSnap(next);
      ctx.notify(`已把邀约发给「${targetName}」`);
      ctx.openThread?.(thread.id);
    } catch (err) {
      ctx.notify(err?.message || '发送邀约到私聊失败', { error: true });
    }
  }

  async function handleClick(el) {
    const act = el.dataset.calAct;
    const snap = getSnap();
    const cal = snap?.calendar;
    if (!act) return false;
    switch (act) {
      case 'prev-month': stepMonth(-1); return true;
      case 'next-month': stepMonth(1); return true;
      case 'jump-today': jumpToToday(); return true;
      case 'select-date': selectedDateKey = el.dataset.date || selectedDateKey; render(); return true;
      case 'lower-tab': lowerTab = el.dataset.value === 'routines' ? 'routines' : 'plotlines'; render(); return true;
      case 'open-config': openConfigDialog(); return true;
      case 'edit-atmo': openAtmosphereDialog(); return true;
      case 'open-dice': await openDiceDialog(); return true;
      case 'ai-setup': await runAiSetup(); return true;
      case 'cycle-inject': {
        const order = ['off', 'ambient', 'director'];
        const cur = order.indexOf(cal?.injectMode || 'off');
        const nextMode = order[(cur + 1) % order.length];
        const next = await api.journalCalendarSaveConfig?.({ injectMode: nextMode });
        if (next) setSnap(next);
        const info = CALENDAR_INJECT_MODES.find(m => m.key === nextMode);
        ctx.notify(`日历影响正文：${info?.label || nextMode}（${nextMode === 'off' ? '仅本地记录' : nextMode === 'ambient' ? '轻量自然感知' : '含暗线与导演推进'}）`);
        render();
        return true;
      }
      case 'step-period':
      case 'step-day': {
        const isDay = act === 'step-day';
        const queueToStory = cal?.injectMode === 'director';
        const next = await api.journalCalendarAdvance?.(isDay ? { days: 1, queueToStory } : { periods: 1, queueToStory });
        if (next) setSnap(next);
        selectedDateKey = next?.calendar?.todayKey || selectedDateKey;
        viewYear = null; viewMonth = null; viewPage = null;
        ctx.notify(`时间已推进至 ${next?.calendar?.formattedDate || ''}${queueToStory ? '（已挂入下轮正文）' : ''}`);
        render();
        return true;
      }
      case 'add-sch': openScheduleDialog({ kind: 'event', dateKey: el.dataset.date || selectedDateKey }); return true;
      case 'add-routine': openScheduleDialog({ kind: 'routine', dateKey: '' }); return true;
      case 'toggle-sch': {
        const next = await api.journalCalendarToggleSchedule?.(el.dataset.id);
        if (next) setSnap(next);
        render();
        return true;
      }
      case 'del-sch': {
        const sch = (cal?.schedules || []).find(s => s.id === el.dataset.id);
        if (!await ctx.confirm('删除这条日程？', sch?.title ? `将删除「${sch.title}」，操作不可撤销。` : '删除后不可撤销。')) return true;
        const next = await api.journalCalendarDeleteSchedule?.(el.dataset.id);
        if (next) setSnap(next);
        ctx.notify('已删除日程');
        render();
        return true;
      }
      case 'queue-sch': {
        const sch = (cal?.schedules || []).find(s => s.id === el.dataset.id);
        if (!sch) return true;
        const already = !!pendingAction('calendar', sch.title);
        const nextActions = api.journalSetAction?.({
          kind: 'calendar',
          label: sch.title,
          note: [sch.timeSlot, sch.place, sch.who, sch.note].filter(Boolean).join(' · '),
          remove: already,
        }) || [];
        setPendingActions(nextActions);
        ctx.notify(already ? `已取消「${sch.title}」` : `已带入下轮正文日程：「${sch.title}」`);
        render();
        return true;
      }
      case 'add-invite': openInviteDialog({ dateKey: el.dataset.date || selectedDateKey }); return true;
      case 'send-invite-chat': await sendInviteToPrivateChat(el.dataset.id); return true;
      case 'queue-invite': {
        const iv = (cal?.invites || []).find(x => x.id === el.dataset.id);
        if (!iv) return true;
        const already = !!pendingAction('invite', iv.title);
        const who = iv.direction === 'incoming' ? iv.from : iv.to;
        const nextActions = api.journalSetAction?.({
          kind: 'invite',
          label: iv.title,
          note: [who ? `对象：${who}` : '', iv.timeSlot, iv.place, iv.note].filter(Boolean).join(' · '),
          remove: already,
        }) || [];
        setPendingActions(nextActions);
        ctx.notify(already ? `已取消邀约「${iv.title}」` : `已将邀约「${iv.title}」加入下轮正文`);
        render();
        return true;
      }
      case 'toggle-invite-done': {
        const iv = (cal?.invites || []).find(x => x.id === el.dataset.id);
        if (!iv) return true;
        const next = await api.journalCalendarUpdateInvite?.(iv.id, { status: iv.status === 'done' ? 'pending' : 'done' });
        if (next) setSnap(next);
        render();
        return true;
      }
      case 'del-invite': {
        const iv = (cal?.invites || []).find(x => x.id === el.dataset.id);
        if (!await ctx.confirm('删除这张邀约卡？', iv?.title ? `将删除「${iv.title}」，操作不可撤销。` : '删除后不可撤销。')) return true;
        const next = await api.journalCalendarDeleteInvite?.(el.dataset.id);
        if (next) setSnap(next);
        ctx.notify('已删除邀约卡');
        render();
        return true;
      }
      case 'edit-date-note': openDateNoteDialog(el.dataset.date || selectedDateKey); return true;
      case 'add-plotline': openPlotlineDialog({}); return true;
      case 'edit-plotline': {
        const p = (cal?.plotlines || []).find(x => x.id === el.dataset.id);
        if (p) openPlotlineDialog(p);
        return true;
      }
      case 'promote-thread': {
        openPlotlineDialog({
          title: el.dataset.title || '',
          surface: el.dataset.surface || '',
          deadline: el.dataset.deadline || '',
          who: el.dataset.who || '',
        });
        return true;
      }
      case 'toggle-spoiler': {
        const id = el.dataset.id;
        if (!id) return true;
        if (revealedPlotIds.has(id)) revealedPlotIds.delete(id);
        else revealedPlotIds.add(id);
        render();
        return true;
      }
      case 'bump-plotline': {
        const p = (cal?.plotlines || []).find(x => x.id === el.dataset.id);
        if (!p) return true;
        const nextProg = Math.min(100, (Number(p.progress) || 0) + 10);
        const stageIdx = Math.min(PLOTLINE_STAGES.length - 1, Math.floor((nextProg / 100) * PLOTLINE_STAGES.length));
        const next = await api.journalCalendarSavePlotline?.({
          ...p,
          progress: nextProg,
          stage: nextProg >= 100 ? PLOTLINE_STAGES[PLOTLINE_STAGES.length - 1] : PLOTLINE_STAGES[stageIdx],
          status: nextProg >= 100 ? 'resolved' : p.status,
        });
        if (next) setSnap(next);
        ctx.notify(`暗线「${p.title}」进度更新为 ${nextProg}%`);
        render();
        return true;
      }
      case 'queue-plotline': {
        const p = (cal?.plotlines || []).find(x => x.id === el.dataset.id);
        if (!p) return true;
        const already = !!pendingAction('plotline', p.title);
        const nextActions = api.journalSetAction?.({
          kind: 'plotline',
          label: p.title,
          note: [p.stage, p.surface || p.clues].filter(Boolean).join(' · '),
          remove: already,
        }) || [];
        setPendingActions(nextActions);
        ctx.notify(already ? `已取消暗线推进「${p.title}」` : `已将暗线「${p.title}」挂入下轮导演推进`);
        render();
        return true;
      }
      case 'del-plotline': {
        if (!await ctx.confirm('删除这条暗线？', '只删除手账日历里的暗线编排，不影响原聊天正文与剧情事实卡。')) return true;
        const next = await api.journalCalendarDeletePlotline?.(el.dataset.id);
        if (next) setSnap(next);
        ctx.notify('已删除暗线');
        render();
        return true;
      }
      default:
        return false;
    }
  }

  return {
    renderHTML,
    handleClick,
    openConfigDialog,
    openDiceDialog,
  };
}

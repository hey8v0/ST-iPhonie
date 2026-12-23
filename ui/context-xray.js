import { esc, copyText } from './common.js';
import { icon } from './icons.js';
import { formatXrayReportText } from '../core/context-xray.js';

const BUCKET_TONES = {
  system: 'indigo',
  preset: 'slate',
  worldinfo: 'emerald',
  plugin: 'accent',
  history: 'amber',
  latest: 'rose',
};

const BUCKET_LABELS = {
  system: '角色与设定',
  preset: '预设提示词',
  worldinfo: '世界书命中',
  plugin: '小手机注入',
  history: '聊天历史',
  latest: '最新输入',
};

function levelIcon(level) {
  if (level === 'ok') return icon('check');
  if (level === 'error' || level === 'warn') return icon('alert');
  return icon('eye');
}

function fmtClock(at) {
  if (!at) return '';
  try {
    return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

/**
 * Opens the unified Context X-Ray / Token Checkup dialog.
 * Works both when Story memory is enabled and when Story memory is disabled.
 */
export function openContextXrayDialog(ctx, { initialData = null } = {}) {
  const raw = initialData?.xray
    || ctx.api?.inspectContextXray?.()
    || ctx.api?.storyInspectPrompt?.()?.xray
    || null;
  if (!raw) {
    ctx.notify('当前环境暂不支持提示词检查器', { error: true });
    return null;
  }

  let tab = 'overview'; // 'overview' | 'raw'
  let bucketFilter = 'all';
  let keyword = '';

  const usageLevel = raw.usagePct != null && raw.usagePct >= 88
    ? 'error'
    : raw.usagePct != null && raw.usagePct >= 75
      ? 'warn'
      : 'ok';

  function filteredWorldInfo() {
    const q = keyword.trim().toLowerCase();
    return (raw.worldInfo || []).filter(entry => !q || `${entry.title} ${entry.world} ${(entry.keys || []).join(' ')} ${entry.content}`.toLowerCase().includes(q));
  }

  function filteredPlugins() {
    const q = keyword.trim().toLowerCase();
    return (raw.pluginItems || []).filter(item => !q || `${item.label} ${item.text}`.toLowerCase().includes(q));
  }

  function filteredMessages() {
    const q = keyword.trim().toLowerCase();
    return (raw.messages || []).filter(m => {
      if (bucketFilter !== 'all' && m.bucket !== bucketFilter) return false;
      if (!q) return true;
      return `${m.role} ${BUCKET_LABELS[m.bucket] || ''} ${(m.tags || []).join(' ')} ${m.text}`.toLowerCase().includes(q);
    });
  }

  function renderHero() {
    const isItemizedOnly = raw.captureSource === 'itemized' || initialData?.observationLayer === 'itemized_history_fallback';
    const obsLayer = initialData?.observationLayer || (raw.hasCapture ? (isItemizedOnly ? 'itemized_history_fallback' : 'L5_st_prompt_capture') : 'L3_plugin_slot_preview');
    const obsLabel = raw.hasCapture
      ? (isItemizedOnly ? '酒馆历史简录（未抓实发全包）' : '已捕获完整发包')
      : (obsLayer.startsWith('L3') || obsLayer.includes('local') ? '仅插件槽位预览（非酒馆最终总包）' : '等待捕获新一轮发送');
    const subParts = [
      raw.model ? `模型：${raw.model}` : '',
      raw.hasCapture ? `${isItemizedOnly ? '历史简录 ' : ''}${raw.messageCount} 段提示词` : obsLabel,
      raw.sentHistoryFloors ? `含 ${raw.sentHistoryFloors} 层正文` : '',
      raw.capturedAt ? `捕获于 ${fmtClock(raw.capturedAt)}` : '',
    ].filter(Boolean);

    const activeBuckets = (raw.buckets || []).filter(b => b.tokens > 0);
    const barHtml = raw.hasCapture && activeBuckets.length
      ? `<div class="xray-bar" role="img" aria-label="上下文 Token 占比分布">${activeBuckets.map(b => `<span class="xray-seg" data-tone="${esc(b.tone)}" style="width:${Math.max(1.5, b.sharePct)}%" title="${esc(b.label)}：约 ${b.tokens} tok（${b.sharePct}%）"></span>`).join('')}</div>`
      : '';

    const legendHtml = raw.hasCapture
      ? `<div class="xray-legend">${(raw.buckets || []).map(b => `<button type="button" class="xray-chip" data-xray-bucket="${esc(b.key)}" aria-pressed="${tab === 'raw' && bucketFilter === b.key}"><span class="xray-chip-left"><span class="xray-dot" data-tone="${esc(b.tone)}" aria-hidden="true"></span><span>${esc(b.label)}</span></span><span class="xray-chip-sub"><span class="xray-chip-val">${b.tokens.toLocaleString()} tok</span><span class="xray-chip-pct">${b.sharePct}%</span></span></button>`).join('')}</div>`
      : '';

    return `<section class="xray-hero">
      <div class="xray-hero-top">
        <div class="xray-hero-total">
          <strong>${raw.hasCapture ? `约 ${raw.totalTokens.toLocaleString()} tok` : `小手机预计 ${(raw.totalEstimatedPluginTokens || 0).toLocaleString()} tok`}</strong>
          <small>${esc(subParts.join(' · ') || '发一条新消息后自动刷新')}</small>
        </div>
        ${raw.maxContext ? `<span class="xray-usage-pill" data-level="${usageLevel}">${raw.usagePct != null ? `${raw.usagePct}%` : '上限'} / ${raw.maxContext.toLocaleString()}</span>` : ''}
      </div>
      ${barHtml}
      ${legendHtml}
    </section>`;
  }

  function renderFindings() {
    const list = raw.findings || [];
    if (!list.length) return '';
    return `<div class="xray-findings">${list.map(f => `<div class="xray-finding" data-level="${esc(f.level || 'info')}">
      <span class="xray-finding-ico" aria-hidden="true">${levelIcon(f.level)}</span>
      <div class="xray-finding-body">
        <strong>${esc(f.label)}</strong>
        ${f.detail ? `<small>${esc(f.detail)}</small>` : ''}
      </div>
    </div>`).join('')}</div>`;
  }

  function renderOverviewTab() {
    const sections = [];
    const wi = filteredWorldInfo();
    const allWiCount = (raw.worldInfo || []).length;
    sections.push(`<div class="xray-sec-title"><span>世界书命中明细</span><span>${allWiCount ? `${wi.length}${wi.length !== allWiCount ? `/${allWiCount}` : ''} 条` : '未捕获'}</span></div>`);
    if (wi.length) {
      sections.push(`<div class="xray-list">${wi.map((entry, idx) => `<details class="xray-row">
        <summary>
          <div class="xray-row-head">
            <strong>${esc(entry.title)}</strong>
            <span class="xray-row-meta">
              ${entry.world ? `<span class="xray-badge">${esc(entry.world)}</span>` : ''}
              <span class="xray-badge${entry.constant ? ' accent' : ''}">${entry.constant ? '常驻' : '关键词触发'}</span>
              ${entry.keys?.length ? `<span>${esc(entry.keys.slice(0, 3).join(' / '))}</span>` : ''}
            </span>
          </div>
          <span class="xray-row-right"><span>≈ ${entry.tokens.toLocaleString()}</span>${entry.sharePct ? `<span class="xray-badge">${entry.sharePct}%</span>` : ''}</span>
        </summary>
        <div class="xray-row-body">
          <div class="xray-code-box">
            <button type="button" class="xray-copy-btn" data-xray-copy="wi:${idx}" data-copy-prompt="wi:${idx}" aria-label="复制条目" title="复制条目">${icon('copy')}</button>
            <pre class="xray-pre">${esc(entry.content)}</pre>
          </div>
        </div>
      </details>`).join('')}</div>`);
    } else {
      sections.push(`<p class="xray-empty">${keyword.trim() && allWiCount ? '没有匹配关键词的世界书条目。' : raw.hasCapture ? '本轮未检测到世界书触发（或当前酒馆分支未广播 WORLD_INFO_ACTIVATED 事件）。' : '发一条消息后，此处会列出实际触发的每一条世界书及其 Token 占比。'}</p>`);
    }

    const plugins = filteredPlugins();
    const allPluginCount = (raw.pluginItems || []).length;
    sections.push(`<div class="xray-sec-title"><span>小手机注入拆解</span><span>${allPluginCount} 项 · ≈ ${(raw.totalEstimatedPluginTokens || 0).toLocaleString()} tok</span></div>`);
    if (plugins.length) {
      sections.push(`<div class="xray-list">${plugins.map((item, idx) => `<details class="xray-row">
        <summary>
          <div class="xray-row-head">
            <strong title="${esc(item.label)}">${esc(item.label)}</strong>
            <span class="xray-row-meta">
              <span class="xray-badge${item.group === 'story' ? ' accent' : ''}">${item.group === 'story' ? '剧情记忆' : '小手机功能'}</span>
              ${raw.hasCapture ? `<span>${item.inPrompt ? '已确认进入本轮' : '预计下轮带入'}</span>` : ''}
            </span>
          </div>
          <span class="xray-row-right">≈ ${item.tokens.toLocaleString()} tok</span>
        </summary>
        <div class="xray-row-body">
          <div class="xray-code-box">
            <button type="button" class="xray-copy-btn" data-xray-copy="plugin:${idx}" data-copy-prompt="inj:${idx}" aria-label="复制该段" title="复制该段">${icon('copy')}</button>
            <pre class="xray-pre">${esc(item.text)}</pre>
          </div>
        </div>
      </details>`).join('')}</div>`);
    } else {
      sections.push(`<p class="xray-empty">${keyword.trim() && allPluginCount ? '没有匹配关键词的小手机注入项。' : '当前聊天小手机没有额外注入提示词（0 额外 Token 消耗）。'}</p>`);
    }

    const topFloors = raw.topFloors || [];
    if (topFloors.length && !keyword.trim()) {
      sections.push(`<div class="xray-sec-title"><span>最占 Token 的历史楼层</span><span>Top ${topFloors.length}</span></div>`);
      sections.push(`<div class="xray-list">${topFloors.map(f => `<div class="xray-floor-row">
        <div class="xray-row-head">
          <strong>#${f.floorId} 楼 · ${esc(f.name)}</strong>
          <span class="xray-row-meta"><span>${esc(f.preview)}</span></span>
        </div>
        <span class="xray-row-right">≈ ${f.tokens.toLocaleString()} tok</span>
      </div>`).join('')}</div>`);
    }

    return sections.join('');
  }

  function renderRawTab() {
    const filterItems = [
      ['all', '全部'],
      ...(raw.buckets || []).filter(b => b.tokens > 0).map(b => [b.key, b.label]),
    ];
    const list = filteredMessages();
    return `<div class="xray-raw-tools">
      <div class="xray-filter-pills">${filterItems.map(([k, label]) => `<button type="button" class="xray-filter-pill" data-xray-filter="${esc(k)}" aria-pressed="${bucketFilter === k}">${esc(label)}</button>`).join('')}</div>
    </div>
    ${list.length
      ? `<div class="xray-list">${list.map((m, idx) => `<details class="xray-row"${list.length <= 4 ? ' open' : ''}>
          <summary>
            <div class="xray-row-head">
              <strong>#${m.index + 1} · ${esc(m.role)}${m.floorId != null ? `（第 ${m.floorId} 楼）` : ''}</strong>
              <span class="xray-row-meta">
                <span class="xray-badge"><span class="xray-dot" data-tone="${esc(BUCKET_TONES[m.bucket] || 'slate')}" style="margin-right:4px"></span>${esc(BUCKET_LABELS[m.bucket] || m.bucket)}</span>
                ${(m.tags || []).slice(0, 2).map(t => `<span class="xray-badge">${esc(t)}</span>`).join('')}
              </span>
            </div>
            <span class="xray-row-right">≈ ${m.tokens.toLocaleString()}</span>
          </summary>
          <div class="xray-row-body">
            <div class="xray-code-box">
              <button type="button" class="xray-copy-btn" data-xray-copy="msg:${idx}" data-copy-prompt="msg:${idx}" aria-label="复制原文" title="复制原文">${icon('copy')}</button>
              <pre class="xray-pre">${esc(m.text)}</pre>
            </div>
          </div>
        </details>`).join('')}</div>`
      : `<p class="xray-empty">${raw.hasCapture ? '没有匹配筛选条件的片段。' : '尚未捕获上一轮完整提示词。'}</p>`}`;
  }

  function renderPanels() {
    return `${renderHero()}
      ${renderFindings()}
      <div class="segmented" style="margin:0">
        <button type="button" data-xray-tab="overview" aria-pressed="${tab === 'overview'}">占比与世界书</button>
        <button type="button" data-xray-tab="raw" aria-pressed="${tab === 'raw'}">完整原文${raw.hasCapture ? ` (${raw.messageCount})` : ''}</button>
      </div>
      ${tab === 'overview' ? renderOverviewTab() : renderRawTab()}`;
  }

  const initialHtml = `<div class="xray-stack">
    <input type="search" class="search" data-xray-search data-inspector-search aria-label="搜索提示词或世界书" placeholder="搜世界书、记忆或提示词…" value="${esc(keyword)}">
    <div data-xray-panels class="xray-stack">${renderPanels()}</div>
    <div class="actions">
      <button type="button" class="primary" data-xray-act="copy-report">${icon('copy')}复制体检报告</button>
      <button type="button" class="secondary" data-xray-act="close">关闭</button>
    </div>
  </div>`;

  const d = ctx.dialog('提示词检查器', initialHtml);

  const redrawPanels = () => {
    const target = d.body.querySelector('[data-xray-panels]');
    if (target) target.innerHTML = renderPanels();
  };

  d.body.addEventListener('input', e => {
    if (e.target.matches('[data-xray-search]')) {
      keyword = e.target.value;
      redrawPanels();
    }
  });

  d.body.addEventListener('click', async e => {
    const actBtn = e.target.closest('[data-xray-act]');
    if (actBtn) {
      if (actBtn.dataset.xrayAct === 'close') { d.close(); return; }
      if (actBtn.dataset.xrayAct === 'copy-report') {
        const text = formatXrayReportText(raw);
        await copyText(ctx.win, text);
        ctx.notify('已复制提示词体检报告');
        return;
      }
    }
    const tabBtn = e.target.closest('[data-xray-tab]');
    if (tabBtn) {
      tab = tabBtn.dataset.xrayTab === 'raw' ? 'raw' : 'overview';
      redrawPanels();
      return;
    }
    const bucketBtn = e.target.closest('[data-xray-bucket]');
    if (bucketBtn) {
      const key = bucketBtn.dataset.xrayBucket;
      if (tab === 'raw' && bucketFilter === key) {
        bucketFilter = 'all';
      } else {
        tab = 'raw';
        bucketFilter = key;
      }
      redrawPanels();
      return;
    }
    const filterBtn = e.target.closest('[data-xray-filter]');
    if (filterBtn) {
      bucketFilter = filterBtn.dataset.xrayFilter || 'all';
      redrawPanels();
      return;
    }
    const copyBtn = e.target.closest('[data-xray-copy]');
    if (copyBtn) {
      const [kind, idxStr] = copyBtn.dataset.xrayCopy.split(':');
      const idx = Number(idxStr);
      let text = '';
      if (kind === 'wi') text = filteredWorldInfo()[idx]?.content || '';
      else if (kind === 'plugin') text = filteredPlugins()[idx]?.text || '';
      else if (kind === 'msg') text = filteredMessages()[idx]?.text || '';
      if (text) {
        await copyText(ctx.win, text);
        ctx.notify('已复制该段内容');
      }
    }
  });

  return d;
}

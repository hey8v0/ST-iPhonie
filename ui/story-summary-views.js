// Pure HTML view renderers for Story App summaries (timeline & tree) and recall/vector diagnostics.
// Stateless functions receiving explicit read-only inputs so ui/story.js stays focused on routing & state.
import { empty, esc } from './common.js';
import { icon } from './icons.js';
import { buildSummaryTree, getSummaryLevelMeta } from '../core/story/summary/levels.js';
import { parseSummaryReadableMeta } from '../core/story/shared/archive-view.js';

/** Renders Vertical Story Timeline view (used when filtering to a single summary level). */
export function renderSummaryTimelineHTML(sortedRows, { query = '', batchMode = false, selectedHashes = new Set() } = {}) {
  if (!sortedRows.length) {
    return empty('还没有匹配的剧情记录', query ? '换个关键词试试，或切回「全部」查看。' : '点「整理 → 扫描正文」读取已有标签，或用「补写旧聊天」批量补齐。', 'book');
  }
  return `<div class="story-timeline" data-story-summary-timeline>
      ${sortedRows.map(row => {
        const meta = parseSummaryReadableMeta(row);
        const lvl = Math.max(0, Number(row.level ?? 0));
        const lvlTier = Math.min(4, lvl);
        const lvlMeta = getSummaryLevelMeta(lvl);
        const selectable = !row.fromFloor && Boolean(row.hash);
        const picked = selectable && selectedHashes.has(row.hash);
        const checkHtml = batchMode
          ? (selectable
            ? `<span class="story-sum-check${picked ? ' is-checked' : ''}" aria-hidden="true">${picked ? icon('check') : ''}</span>`
            : `<span class="story-pill story-sum-tag-chip">正文标签</span>`)
          : '';
        return `<button type="button" class="story-card story-tl-item${lvl >= 1 ? ' is-milestone' : ''}${picked ? ' is-selected' : ''}${batchMode && !selectable ? ' is-unselectable' : ''}" data-level="${lvlTier}" data-action="open-summary" data-hash="${esc(row.hash)}"${batchMode ? ` aria-pressed="${picked}" data-selectable="${selectable ? '1' : '0'}"` : ''}>
          <span class="story-card-head">
            ${checkHtml}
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
export function renderSummaryTreeHTML(summaries, filteredRows, {
  order = 'desc',
  query = '',
  batchMode = false,
  selectedHashes = new Set(),
  formatTime = () => '',
} = {}) {
  const tree = buildSummaryTree(summaries || {}, { order });
  const needle = String(query || '').trim().toLowerCase();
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
    const openByDefault = Boolean(needle || batchMode);
    const selectable = !row.fromFloor && Boolean(row.hash);
    const picked = selectable && selectedHashes.has(row.hash);
    const checkHtml = batchMode
      ? (selectable
        ? `<span class="story-sum-check${picked ? ' is-checked' : ''}" aria-hidden="true">${picked ? icon('check') : ''}</span>`
        : `<span class="story-pill story-sum-tag-chip">正文标签</span>`)
      : '';
    const countBadge = hasChildren
      ? `<span class="story-pill">${childCount} 段下级${node.descendantCount > childCount ? ` · 共${node.descendantCount}` : ''}</span>`
      : (row.valid === false ? '<span class="story-pill warn">已失效</span>' : (row.externalImport ? '<span class="story-pill accent">外部导入</span>' : ''));
    const cardBtn = `<button type="button" class="story-sum-btn${picked ? ' is-selected' : ''}${batchMode && !selectable ? ' is-unselectable' : ''}" data-action="open-summary" data-hash="${esc(row.hash)}"${batchMode ? ` aria-pressed="${picked}" data-selectable="${selectable ? '1' : '0'}"` : ''}>
        <span class="story-sum-head">
          ${checkHtml}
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

export function renderHitBreakdown(hit) {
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

export function renderGraphPath(hit, { detail = false } = {}) {
  const pathText = String(hit?.graphPathText || '').trim();
  if (!pathText) return '';
  const hops = Number(hit?.graphHops || 0);
  const prefix = detail && hops > 1 ? `${hops} 跳联想` : '联想路径';
  return `<span class="story-graph-path${detail ? ' is-detail' : ''}">${icon('branch')}<span><strong>${prefix}</strong>：${esc(pathText)}</span></span>`;
}

export function renderHierarchyPath(hit, { detail = false } = {}) {
  const pathText = String(hit?.hierarchyPathText || '').trim();
  if (!pathText) return '';
  const reason = String(hit?.hierarchyReason || '').trim();
  const floorTag = Number.isInteger(Number(hit?.messageId)) && Number(hit.messageId) >= 0 ? ` · 来源 #${hit.messageId}` : '';
  const extra = detail && reason ? `（${reason}${floorTag}）` : (detail && floorTag ? `（${floorTag.slice(3)}）` : '');
  return `<span class="story-graph-path${detail ? ' is-detail' : ''}">${icon('layers')}<span><strong>${hit?.hierarchyExclusive ? '目录独有定位' : '目录位置'}</strong>：${esc(pathText)}${esc(extra)}</span></span>`;
}

export const HIERARCHY_MODE_LABELS = {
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

export function renderAdaptiveDiagnosticsBox(diag, timings) {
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

export function renderTemporalDiagnosticsBox(diag) {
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

export function renderHierarchyDiagnosticsBox(diag) {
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

export const recallLabel = hit => hit.isDerivedStateChain ? '状态链摘要'
  : (hit.cardId || hit.recallTier === 'fact') ? '档案'
  : hit.isFactMilestone ? '里程碑'
  : hit.recallTier === 'full' ? '正文'
  : hit.recallTier === 'event' ? '阶段总结' : '摘要';

export function recallReport(report, hits, searching) {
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

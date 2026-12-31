// Standalone modal dialog workflows extracted from ui/story.js:
// generation, floor archiving, external memory import, backfill, carry-over, and capsule apply.
import { esc, field, groupTitle, help, input, select, textArea, toggle } from './common.js';
import { icon } from './icons.js';
import { parseExternalMemoryInput } from '../core/story/features/external-memory-import.js';

export function createStoryDialogs({
  ctx,
  view,
  getSnap,
  loadSnapshot,
  refresh,
  openSheet,
  openSettingsDialog,
  formatCapsuleCounts,
  formatCharCount,
  setMemorySheet,
}) {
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
    const snap = getSnap();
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
          if (!await ctx.confirm('隐藏酒馆消息？', '此操作会修改酒馆楼层状态。未总结的楼层也可能从模型上下文中消失，可在这里恢复。', { over: true })) return;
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

  function openImportExternalDialog() {
    const snap = getSnap();
    const chatToken = snap.chatToken;
    let fileTicket = 0;
    let parsedPreview = { format: 'text', formatLabel: '纯文本', truncated: false, chunks: [], totalChars: 0 };
    let titleTouched = false;
    let running = false;

    const previewHtml = () => {
      if (parsedPreview.error) return `<span class="story-bf-err">${esc(parsedPreview.error)}</span>`;
      if (!parsedPreview.chunks.length) {
        return '支持别的记忆插件导出的总结、Markdown 表格、世界书 JSON 或纯文本，<strong>免费直接入库</strong>，不调用文字模型。';
      }
      return `已识别 <strong>${esc(parsedPreview.formatLabel)}</strong> · 将拆成 <strong>${parsedPreview.chunks.length}</strong> 条摘要（约 ${esc(formatCharCount(parsedPreview.totalChars))}）· <strong>免费直接入库</strong>`;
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
      ${toggle('extConsolidate', '提炼新增记忆的事实卡（调用文字模型）', false, '仅提炼本次新增的记忆。内容较多时会分批调用文字模型。')}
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
          : `导入 ${count} 条记忆（免费入库）`;
      d.setActionLabel(0, btnText, count === 0);
    };

    setMemorySheet({ dialog: d, chatToken });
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
          if (!d.live || running || ticket !== fileTicket || chatToken !== getSnap().chatToken) return;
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
    const snap = getSnap();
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
      return `待补写 <strong>${pv.floorCount}</strong> 楼（约 ${esc(formatCharCount(pv.totalChars))}）→ 自适应拆成 <strong>${pv.batchCount}</strong> 批${avg}，预计 <strong>${pv.batchCount}</strong> 次模型调用${pv.rangeText ? `<span class="story-unit-note">覆盖范围：${esc(pv.rangeText)}</span>` : ''}`;
    };

    const d = openSheet('补写旧聊天摘要', `<div class="story-sheet-stack">
      ${field('补写方式', select('bfMode', defaultMode, [
        ['backfill', '批量压缩（省模型调用）'],
        ['missing', '逐楼补写（按楼回写）'],
      ]))}
      ${field('楼层范围（留空补写全部缺失楼层）', input('bfRange', '', 'text', 'placeholder="例如 1-500，留空即全部"'))}
      <div class="story-bf-grid">
        ${field('每批最多楼数', input('bfBatch', initDef.batch, 'number', `min="1" max="${initDef.maxBatch}"`))}
        ${field('每批正文字数上限', input('bfChars', initDef.chars, 'number', `min="${initDef.minChars}" max="${initDef.maxChars}" step="${initDef.stepChars}"`))}
      </div>
      <div class="story-live-preview" data-bf-preview>${previewText(null)}</div>
      <button type="button" class="story-bf-tip-link" data-bf-jump-import>
        ${icon('import')}<span>已有总结？免费导入外部记忆</span>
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
          if (!view.disposed && getSnap().chatToken === chatToken) ctx.notify(op?.message || '请在草稿箱查看补写进度', { error: Boolean(op?.failed) });
        } catch (err) {
          ctx.notify(err?.message || '补写未完成，请检查队列', { error: true });
        }
        refresh();
      } },
      { label: '取消', style: 'secondary', onClick: sheet => sheet.close() },
    ]);

    setMemorySheet({ dialog: d, chatToken });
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

  async function openCarryOverDialog() {
    let s = getSnap() || loadSnapshot();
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
      ${field('只带到第几楼为止（留空＝全部）', input('coMaxFloor', '', 'number', `min="0" max="${Math.max(0, totalFloors - 1)}" step="1" placeholder="留空带到最新（共 ${totalFloors} 楼）"`), '适合从长对话中间楼层分叉续写：比如 700 楼填 340，只带入第 340 楼及之前的总结、事实与对话，自动忽略后面的记忆，也不改动原聊天。')}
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
        const rawMaxFloor = String(dlg.body.querySelector('[data-field="coMaxFloor"]')?.value ?? '').trim();
        let maxFloor = null;
        if (rawMaxFloor !== '') {
          const parsed = Number(rawMaxFloor);
          if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
            ctx.notify('截止楼层请填写非负整数（留空表示全部）', { error: true });
            return;
          }
          maxFloor = parsed;
        }
        if (dest === 'capsule') {
          const crossStage = !!dlg.body.querySelector('[data-field="coCrossStage"]')?.checked;
          if (!includeSummaries && !includeFacts && !includeJournal) {
            ctx.notify('请至少勾选一项要打包的内容', { error: true });
            return;
          }
          const origLabel = btnEl?.textContent || '打包记忆胶囊';
          if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = maxFloor === null && includeSummaries && uncoveredCount > 0 && uncoveredMode === 'stage' ? '正在归并阶段总结…' : '正在打包胶囊…';
          }
          try {
            const res = await ctx.api.storyPackCarryOver({ includeSummaries, includeFacts, includeJournal, uncoveredMode, crossStage, maxFloor });
            const parts = [];
            if (maxFloor !== null) parts.push(`截止第 ${maxFloor} 楼`);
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
          btnEl.textContent = maxFloor === null && includeSummaries && uncoveredCount > 0 && uncoveredMode === 'stage' ? '正在归并阶段总结…' : '正在开启新窗口…';
        }
        try {
          const res = await ctx.api.storyCarryOverNewChat({ includeSummaries, includeFacts, includeJournal, keepRecentMessages, uncoveredMode, maxFloor });
          const parts = [];
          if (maxFloor !== null) parts.push(`截止第 ${maxFloor} 楼`);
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
    const maxFloorInput = sheet?.body?.querySelector('[data-field="coMaxFloor"]');
    const syncUncovered = () => {
      if (!uncSelect) return;
      const hasCutoff = String(maxFloorInput?.value ?? '').trim() !== '';
      uncSelect.disabled = !sumToggle?.checked || hasCutoff;
    };
    if (sumToggle && uncSelect) {
      sumToggle.addEventListener('change', syncUncovered);
      maxFloorInput?.addEventListener('input', syncUncovered);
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
        if (!await ctx.confirm('清除暂存的前情记忆胶囊？', '清除后只移除暂存包，原聊天记录不受影响。', { over: true })) return;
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
            '当前聊天的已有总结与事实卡会被胶囊替换（正文消息与开场白完整保留）。',
            { over: true },
          );
          if (!ok || !dlg.live) return;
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

  return {
    openGenerationDialog,
    openArchiveDialog,
    openImportExternalDialog,
    openBackfillDialog,
    openCarryOverDialog,
    openApplyCapsuleDialog,
  };
}

// RPG Economy Ledger Inspector sheet extracted from ui/story.js.
// Keeps explicit ownership: receives ctx + openSheet/openFloorExcerptDialog/refresh callbacks only.
import { copyText, esc, field, input } from './common.js';
import { icon } from './icons.js';

const QUEST_STATUS_ZH = {
  accepted: '已接取',
  in_progress: '进行中',
  completable: '可提交',
  submitted: '可领奖',
  claimed: '已领奖',
  failed: '已失败',
  cancelled: '已取消',
  expired: '已过期',
};

export function openEconomyLedgerSheet({ ctx, openSheet, openFloorExcerptDialog, refresh }) {
  if (typeof ctx.api.storyEconomyInspector !== 'function') {
    ctx.notify('当前环境不支持 RPG 账本查看');
    return;
  }
  const floorChip = fl => (Number.isInteger(fl) && fl >= 0
    ? `<button type="button" class="story-eco-chip" data-eco-floor="${fl}" title="查看来源第 ${fl} 楼原文">${icon('file')}<span>第 ${fl} 楼</span></button>`
    : '');
  const lockChip = (fieldKey, locked) => `<button type="button" class="story-eco-chip ${locked ? 'is-locked' : ''}" data-eco-lock="${esc(fieldKey)}" data-eco-locked="${locked ? '1' : '0'}" aria-label="${locked ? '解锁字段' : '锁定字段'}" title="${locked ? '已锁定（点此解锁）' : '锁定后自动事件不可覆盖'}">${icon(locked ? 'lock' : 'unlock')}<span>${locked ? '已锁' : '锁定'}</span></button>`;

  const buildBody = () => {
    const data = ctx.api.storyEconomyInspector() || {};
    const locks = data.locks || {};
    const wallets = data.wallets || [];
    const items = data.items || [];
    const quests = data.quests || [];
    const actors = data.actors || [];
    const clocks = data.clocks || [];
    const customEntities = data.customEntities || [];
    const pending = data.pending || [];
    const changes = [...(data.recentChanges || [])].reverse();
    const hasAny = wallets.length || items.length || quests.length || actors.length || clocks.length || customEntities.length || pending.length || changes.length;
    if (!hasAny) {
      return `<div class="story-sheet-stack">
          <div class="story-scene-box">
            <strong>当前存档尚未启用 RPG 资产、任务或自定义规则账本</strong>
            <p style="margin:6px 0 0;font-size:12.5px;color:var(--ink2);line-height:1.55">在普通剧情游玩中账本保持静默且零额外开销；当剧情产生已确认结算、任务、装备、时钟或导入声明式规则模板后，可在此查看、手动修正、锁定字段、撤销变更并跳转来源楼层。</p>
          </div>
        </div>`;
    }

    const sec = (title, body) => (body ? `<div class="story-eco-sec"><div class="story-eco-sec-title">${esc(title)}</div>${body}</div>` : '');

    const pendingHtml = pending.map(p => `<div class="story-eco-row is-warn">
        <div class="story-eco-main">
          <strong>${esc(p.code || '待核实')}</strong>
          <small>${esc(p.reason || '')}</small>
        </div>
        <div class="story-eco-acts">
          ${floorChip(p.floor)}
          <button type="button" class="story-eco-chip" data-eco-pending-ignore="${esc(p.id)}">忽略</button>
        </div>
      </div>`).join('');

    const walletsHtml = wallets.map(w => {
      const locked = Boolean(locks[w.fieldKey]?.locked);
      const valText = w.unknown ? '未知' : `${w.amount} ${w.currency}`;
      return `<div class="story-eco-row">
          <div class="story-eco-main">
            <strong>${esc(w.holderLabel || '主角')} · ${esc(w.currency)}</strong>
            <span class="story-eco-val">${esc(valText)}</span>
            <small>来源：${esc(w.authority || 'story')}${w.syncStatus === 'disconnected_pending_sync' ? ' · 待同步' : ''}</small>
          </div>
          <div class="story-eco-acts">
            ${floorChip(w.sourceFloor)}
            <button type="button" class="story-eco-chip" data-eco-edit-kind="wallet" data-eco-holder="${esc(w.holderId)}" data-eco-currency="${esc(w.currency)}" data-eco-cur="${w.unknown ? '' : esc(String(w.amount))}">${icon('edit')}<span>修正</span></button>
            ${lockChip(w.fieldKey, locked)}
          </div>
        </div>`;
    }).join('');

    const itemsHtml = items.map(it => {
      const locked = Boolean(locks[it.fieldKey]?.locked);
      const holderTag = it.holderLabel || (it.holder === 'me' ? '主角' : (it.holder || '主角'));
      const itemTitle = it.kind === 'instance'
        ? `${esc(it.name)} <small class="story-eco-id">实例 ${esc(it.id)}</small>${it.container && it.container !== '背包' ? ` [${esc(it.container)}]` : ''}`
        : `${esc(holderTag)} · ${esc(it.name)}${it.container && it.container !== '背包' ? ` [${esc(it.container)}]` : ''}`;
      const countLabel = it.kind === 'instance'
        ? `唯一实例 · 所有者 ${it.ownerLabel || it.owner} / 持有 ${holderTag}${it.equippedSlot ? ` · 已装备(${it.equippedSlot})` : ''}${it.loan ? ` · 借条 ${it.loan.id}` : ''}`
        : (it.unknown ? '未知' : (it.exhausted ? '0（已用尽）' : `${it.count}`));
      return `<div class="story-eco-row">
          <div class="story-eco-main">
            <strong>${itemTitle}</strong>
            <span class="story-eco-val">${esc(countLabel)}</span>
          </div>
          <div class="story-eco-acts">
            ${floorChip(it.sourceFloor)}
            ${it.kind === 'stack' ? `<button type="button" class="story-eco-chip" data-eco-edit-kind="stack" data-eco-holder="${esc(it.holderId)}" data-eco-container="${esc(it.containerId)}" data-eco-item="${esc(it.name)}" data-eco-cur="${it.unknown ? '' : esc(String(it.count))}">${icon('edit')}<span>修正</span></button>` : ''}
            ${lockChip(it.fieldKey, locked)}
          </div>
        </div>`;
    }).join('');

    const questsHtml = quests.map(q => {
      const fk = `quest:${q.id}`;
      const locked = Boolean(locks[fk]?.locked);
      const stepsTxt = (q.steps || []).map(st => `${st.label} ${st.currentCount}/${st.requiredCount}`).join('；');
      return `<div class="story-eco-row">
          <div class="story-eco-main">
            <strong>${esc(q.title)} <span class="story-pill">${esc(QUEST_STATUS_ZH[q.status] || q.status)}</span></strong>
            <small>${esc(stepsTxt || '无细分步骤')}${q.claimReceipt?.rewardSummary ? ` · 已发奖：${esc(q.claimReceipt.rewardSummary)}` : ''}</small>
          </div>
          <div class="story-eco-acts">
            ${floorChip(q.sourceFloor)}
            ${lockChip(fk, locked)}
          </div>
        </div>`;
    }).join('');

    const actorsHtml = actors.map(ac => {
      const attrs = Object.entries(ac.derivedAttributes || {}).map(([k, v]) => {
        const b = ac.baseAttributes?.[k];
        return b !== undefined && b !== v ? `${k}=${v}(基${b})` : `${k}=${v}`;
      }).join(' · ');
      const res = Object.values(ac.resources || {}).map(r => `${r.label} ${r.current ?? '未知'}${r.max != null ? `/${r.max}` : ''}`).join(' · ');
      const skills = Object.values(ac.skills || {}).filter(sk => sk?.known).map(sk => sk.cooldownRemaining > 0 ? `${sk.name}(冷${sk.cooldownRemaining})` : sk.name).join('、');
      const statuses = Object.values(ac.statuses || {}).filter(st => st && st.active !== false).map(st => st.remainingTicks != null ? `${st.name}(余${st.remainingTicks})` : st.name).join('、');
      return `<div class="story-eco-row">
          <div class="story-eco-main">
            <strong>${esc(ac.label)} · 负重 ${ac.equipWeight || 0}</strong>
            ${attrs ? `<small>属性：${esc(attrs)}</small>` : ''}
            ${res ? `<small>资源：${esc(res)}</small>` : ''}
            ${skills ? `<small>技能：${esc(skills)}</small>` : ''}
            ${statuses ? `<small>状态：${esc(statuses)}</small>` : ''}
          </div>
          <div class="story-eco-acts">${floorChip(ac.sourceFloor)}</div>
        </div>`;
    }).join('');

    const clocksHtml = clocks.map(clk => `<div class="story-eco-row">
        <div class="story-eco-main">
          <strong>${esc(clk.label)} (${esc(clk.id)})</strong>
          <span class="story-eco-val">第 ${clk.tick} ${esc(clk.unit || '回合')}</span>
        </div>
        <div class="story-eco-acts">
          ${floorChip(clk.sourceFloor)}
          ${lockChip(`clock:${clk.id}`, Boolean(locks[`clock:${clk.id}`]?.locked))}
        </div>
      </div>`).join('');

    const customHtml = customEntities.map(ent => `<div class="story-eco-group">
        <div class="story-eco-entity-head"><strong>${esc(ent.name)}</strong><small>${esc(ent.kind)} · ID: ${esc(ent.id)}</small></div>
        ${(ent.fields || []).map(f => `<div class="story-eco-row">
          <div class="story-eco-main">
            <strong>${esc(f.label)}</strong>
            <span class="story-eco-val">${esc(f.unknown ? '未知' : (typeof f.value === 'boolean' ? (f.value ? '是' : '否') : `${f.value}${f.unit || ''}`))}</span>
          </div>
          <div class="story-eco-acts">
            ${floorChip(f.sourceFloor)}
            <button type="button" class="story-eco-chip" data-eco-edit-kind="custom" data-eco-entity="${esc(ent.id)}" data-eco-field="${esc(f.id)}" data-eco-type="${esc(f.type)}" data-eco-label="${esc(f.label)}" data-eco-cur="${f.unknown ? '' : esc(String(f.value))}">${icon('edit')}<span>修正</span></button>
            ${lockChip(f.fieldKey, f.locked)}
          </div>
        </div>`).join('')}
      </div>`).join('');

    const changesHtml = changes.slice(0, 12).map(ch => `<div class="story-eco-row">
        <div class="story-eco-main">
          <strong>${esc(ch.summary || ch.action)}</strong>
          <small>编号 ${esc(ch.eventId)} · ${ch.floor >= 0 ? `第 ${ch.floor} 楼` : '手动/基线'}</small>
        </div>
        <div class="story-eco-acts">
          ${floorChip(ch.floor)}
          <button type="button" class="story-eco-chip is-danger" data-eco-retract="${esc(ch.eventId)}">${icon('undo')}<span>撤销</span></button>
        </div>
      </div>`).join('');

    return `<div class="story-sheet-stack story-eco-sheet" data-eco-sheet-body>
        <div class="story-card-meta">
          <span class="story-pill accent">修订 v${Number(data.revision || 0)}</span>
          <span class="story-pill">程序核对</span>
        </div>
        ${sec('待核实提示', pendingHtml)}
        ${sec('资金钱包', walletsHtml)}
        ${sec('物品与实例', itemsHtml)}
        ${sec('任务与奖励', questsHtml)}
        ${sec('属性、装备、技能与状态', actorsHtml)}
        ${sec('规则时钟', clocksHtml)}
        ${sec('自定义模板字段', customHtml)}
        ${sec('最近确认变更（可撤销）', changesHtml)}
      </div>`;
  };

  const sheet = openSheet('RPG 状态账本', buildBody(), [
    ...(typeof ctx.api.storyEconomyExport === 'function' ? [{
      label: '导出账本',
      style: 'secondary',
      onClick: async () => {
        const exported = ctx.api.storyEconomyExport();
        const text = JSON.stringify(exported, null, 2);
        if (await copyText(ctx.win, text)) ctx.notify('已复制账本备份 JSON');
      },
    }] : []),
    { label: '关闭', style: 'secondary', onClick: d => d.close() },
  ]);

  const rerenderSheet = () => {
    sheet.body.innerHTML = buildBody();
    refresh();
  };

  sheet.body.addEventListener('click', async e => {
    const floorBtn = e.target.closest?.('[data-eco-floor]');
    if (floorBtn) {
      const fl = Number(floorBtn.dataset.ecoFloor);
      if (Number.isInteger(fl) && fl >= 0) openFloorExcerptDialog(fl, '', { over: true });
      return;
    }

    const lockBtn = e.target.closest?.('[data-eco-lock]');
    if (lockBtn && typeof ctx.api.storyEconomySetLock === 'function') {
      const fieldKey = lockBtn.dataset.ecoLock;
      const nextLocked = lockBtn.dataset.ecoLocked !== '1';
      const res = await ctx.api.storyEconomySetLock(fieldKey, nextLocked, { reason: '剧情 App 手动切换锁定' });
      ctx.notify(res?.ok ? (nextLocked ? '已锁定该字段' : '已解除锁定') : (res?.reason || '切换锁定失败'), { error: !res?.ok });
      rerenderSheet();
      return;
    }

    const retractBtn = e.target.closest?.('[data-eco-retract]');
    if (retractBtn && typeof ctx.api.storyEconomyRetract === 'function') {
      const eventId = retractBtn.dataset.ecoRetract;
      const ok = await ctx.confirm?.('撤销这条变更？', `撤销变更 ${eventId} 后，关联资产与状态将按剩余历史重新计算。`, { over: true }) ?? true;
      if (!ok || !sheet.live) return;
      const res = await ctx.api.storyEconomyRetract(eventId, { reason: '剧情 App 手动撤销' });
      ctx.notify(res?.ok ? `已撤销 ${eventId}` : (res?.reason || '撤销失败'), { error: !res?.ok });
      rerenderSheet();
      return;
    }

    const ignBtn = e.target.closest?.('[data-eco-pending-ignore]');
    if (ignBtn && typeof ctx.api.storyEconomyResolvePending === 'function') {
      const res = await ctx.api.storyEconomyResolvePending(ignBtn.dataset.ecoPendingIgnore, { decision: 'ignore' });
      ctx.notify(res?.ok ? '已忽略该待核实记录' : (res?.reason || '操作失败'), { error: !res?.ok });
      rerenderSheet();
      return;
    }

    const editBtn = e.target.closest?.('[data-eco-edit-kind]');
    if (editBtn && typeof ctx.api.storyEconomyCommit === 'function') {
      const kind = editBtn.dataset.ecoEditKind;
      const curVal = editBtn.dataset.ecoCur || '';
      const title = kind === 'wallet'
        ? `修正资金：${editBtn.dataset.ecoCurrency}`
        : (kind === 'stack' ? `修正库存：${editBtn.dataset.ecoItem}` : `修正字段：${editBtn.dataset.ecoLabel}`);
      const hint = kind === 'custom' && editBtn.dataset.ecoType === 'boolean'
        ? '请输入 true 或 false'
        : (kind === 'custom' && (editBtn.dataset.ecoType === 'string' || editBtn.dataset.ecoType === 'enum')
          ? '请输入合法值（留空提交将保留原值）'
          : '请输入非负安全整数或合法数值');
      const editSheet = openSheet(title, `<div class="story-sheet-stack">
          ${field('新数值', input('ecoNewVal', curVal, { placeholder: hint }))}
        </div>`, [
        {
          label: '保存修正',
          style: 'primary',
          onClick: async d => {
            const raw = String(d.body.querySelector('[data-field="ecoNewVal"]')?.value ?? '').trim();
            if (!raw) { ctx.notify('请输入要修正的新值', { error: true }); return; }
            let payload = null;
            if (kind === 'wallet') {
              payload = { action: 'wallet_set', args: { holder: editBtn.dataset.ecoHolder, currency: editBtn.dataset.ecoCurrency, amount: Number(raw) } };
            } else if (kind === 'stack') {
              payload = { action: 'item_set', args: { holder: editBtn.dataset.ecoHolder, container: editBtn.dataset.ecoContainer, item: editBtn.dataset.ecoItem, count: Number(raw) } };
            } else if (kind === 'custom') {
              const fType = editBtn.dataset.ecoType;
              let parsedVal = raw;
              if (fType === 'int' || fType === 'number') {
                parsedVal = Number(raw);
              } else if (fType === 'boolean') {
                const normBool = raw.toLowerCase();
                if (normBool === 'true' || normBool === '是' || normBool === '1') {
                  parsedVal = true;
                } else if (normBool === 'false' || normBool === '否' || normBool === '0') {
                  parsedVal = false;
                } else {
                  ctx.notify('布尔字段仅支持输入 true / false / 是 / 否 / 1 / 0', { error: true });
                  return;
                }
              }
              payload = { action: 'custom_field_set', args: { entityId: editBtn.dataset.ecoEntity, fieldId: editBtn.dataset.ecoField, value: parsedVal, overrideLock: true } };
            }
            const res = await ctx.api.storyEconomyCommit(payload, { origin: 'manual', authority: 'manual', anchorOnly: true });
            if (!res?.ok) {
              ctx.notify(res?.reason || '修正校验未通过', { error: true });
              return;
            }
            ctx.notify('已保存手动修正');
            d.close();
            rerenderSheet();
          },
        },
        { label: '取消', style: 'secondary', onClick: d => d.close() },
      ], { dialogOptions: { over: true } });
      editSheet.body.querySelector('[data-field="ecoNewVal"]')?.focus?.();
    }
  });
}

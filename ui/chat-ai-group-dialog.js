// AI 按想法建群 dialog extracted from ui/chat.js.
// Self-contained modal flow receiving explicit ctx, api, lifecycle guard, and open/render callbacks.
import { esc, btn, field, textArea } from './common.js';
import { icon } from './icons.js';

export async function openAiGroupDialog({ ctx, api, isDisposed, openThread, renderList }) {
  if (!api.groupSuggestRun) {
    ctx.notify('请在酒馆里打开小手机后使用 AI 建群', {error: true});
    return;
  }
  let controller = null, sourceInfo = null, groupList = [], newRoleList = [], stats = null, running = false;
  let savedWish = '', sourceChecks = {char: true, user: true, books: null};
  const d = ctx.dialog('AI 按想法建群', '<p class="hint">正在读取当前人设、世界书和联系人…</p>');
  d.onClose(() => { controller?.abort(); controller = null; });

  function sourceSummary() {
    if (!sourceInfo) return '使用当前联系人';
    const parts = [];
    if (sourceInfo.hasCharCard && sourceChecks.char) parts.push(sourceInfo.cardName || '角色卡');
    if (sourceInfo.hasUserPersona && sourceChecks.user) parts.push('用户人设');
    const bookCount = (sourceChecks.books || []).length;
    if (bookCount) parts.push(`${bookCount} 本世界书`);
    return parts.length ? `参考来源：${parts.join('、')}` : '仅参考当前联系人';
  }

  function renderAsk(errorMsg = '') {
    if (!d.live) return;
    d.body.scrollTop = 0;
    const src = sourceInfo;
    const row = (fieldName, title, sub, checked, disabled = false, value = '') =>
      `<label class="ai-group-src-row${disabled ? ' is-disabled' : ''}"><input type="checkbox" data-ai-src="${esc(fieldName)}"${value ? ` value="${esc(value)}"` : ''}${checked && !disabled ? ' checked' : ''}${disabled ? ' disabled' : ''}><span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span></label>`;
    const srcBody = src ? `<div class="group ai-group-src-group">
        ${row('char', `当前角色卡${src.cardName ? `（${src.cardName}）` : ''}`, src.hasCharCard ? `约 ${src.cardChars} 字` : '暂无角色卡内容', sourceChecks.char, !src.hasCharCard)}
        ${row('user', `用户人设${src.userName ? `（${src.userName}）` : ''}`, src.hasUserPersona ? `约 ${src.userChars} 字` : '暂无用户人设内容', sourceChecks.user, !src.hasUserPersona)}
        ${(src.books || []).map(b => row('book', b.name, `${(b.from || []).join(' / ') || '世界书'} · ${b.entryCount} 条`, (sourceChecks.books || []).includes(b.name), false, b.name)).join('')}
      </div>` : '';
    const examples = [
      ['自动推荐一批群', ''],
      ['主角的旁观小群', '帮我建一个主角和身边亲友/损友的旁观群（我不在群里）'],
      ['班级/部门氛围群', '结合设定建一个日常班级群或公司部门氛围大群，平时由老师/同事和同学发通知、闲聊'],
    ];
    d.body.innerHTML = `<div class="ai-group-wrap">
        ${field('你想建什么群？', textArea('ai-group-wish', savedWish, 'rows="3" maxlength="500" placeholder="例如：我希望建一个我、主角和发小在一起的群；也可以留空，让 AI 直接按人设和世界书推荐几个群"'))}
        <div class="ai-group-presets">${examples.map(([label, text], i) => `<button type="button" class="chip-button" data-ai-example="${i}" data-example-text="${esc(text)}">${esc(label)}</button>`).join('')}</div>
        ${src ? `<details class="ai-group-sources"><summary><span data-ai-src-summary>${esc(sourceSummary())}</span></summary>${srcBody}</details>` : ''}
        ${errorMsg ? `<p class="error-copy" role="alert">${esc(errorMsg)}</p>` : ''}
        <p class="hint">会调用 1 次当前文字模型，匹配已有联系人并生成预览；资料里有未建卡的具名人物时也会列出供你勾选，确认后再建群。</p>
        <div class="actions">${btn('run-ai-group', icon('wand') + '生成群聊方案', 'primary', running ? 'disabled' : '')}</div>
      </div>`;
  }

  function updateCommitButton() {
    const gCount = [...d.body.querySelectorAll('[data-ai-group]:checked')].length;
    const b = d.body.querySelector('[data-action=commit-ai-group]');
    if (!b) return;
    b.disabled = gCount === 0;
    b.innerHTML = `${icon('check')}${gCount ? `创建选中的群聊（${gCount}）` : '请先勾选群聊'}`;
  }

  function renderPreview() {
    if (!d.live) return;
    d.body.scrollTop = 0;
    const freshGroups = groupList.filter(g => !g.exists).length;
    if (!groupList.length) {
      d.body.innerHTML = `<div class="ai-group-wrap">
          <p class="hint">这次没有匹配出可创建的群聊方案，可以换种说法再试一次。</p>
          <div class="actions">${btn('back-ai-group', '修改想法', 'secondary')}</div>
        </div>`;
      return;
    }
    const groupRows = groupList.map((g, i) => `<label class="ai-group-item${g.exists ? ' is-existing' : ''}">
        <input type="checkbox" data-ai-group="${i}"${g.exists ? ' disabled' : ' checked'}>
        <span class="ai-group-main">
          <span class="ai-group-head">
            <strong>${esc(g.name)}</strong>
            <span class="auto-chip">${g.watch ? '旁观群' : '你在群里'}</span>
            ${g.crowd ? '<span class="auto-chip">氛围大群</span>' : ''}
            ${g.exists ? '<span class="chip">已有同名群</span>' : ''}
          </span>
          <small class="ai-group-sub">${g.members?.length ? `成员：${esc(g.members.join('、'))}` : '仅背景群友（老师/同学/路人自然发言）'}</small>
          ${g.scene ? `<span class="ai-group-desc">${esc(g.scene)}</span>` : ''}
          ${g.reason ? `<small class="ai-group-sub">${esc(g.reason)}</small>` : ''}
        </span>
      </label>`).join('');
    const roleRows = newRoleList.map((r, i) => `<label class="ai-group-item">
        <input type="checkbox" data-ai-role="${i}" checked>
        <span class="ai-group-main">
          <span class="ai-group-head">
            <strong>${esc(r.name)}</strong>
            ${r.relation ? `<span class="auto-chip">${esc(r.relation)}</span>` : ''}
            ${r.gender ? `<span class="auto-chip">${esc(r.gender)}</span>` : ''}
          </span>
          ${r.persona ? `<span class="ai-group-desc">${esc(r.persona)}</span>` : ''}
        </span>
      </label>`).join('');
    d.body.innerHTML = `<div class="ai-group-wrap">
        <div class="ai-group-bar">
          <span class="ai-group-summary">匹配到 ${groupList.length} 个群聊${freshGroups !== groupList.length ? ` · ${freshGroups} 个可新建` : ''}</span>
        </div>
        ${stats?.truncated ? '<p class="hint">资料较长，已按上限截取主要内容参与匹配。</p>' : ''}
        <div class="group ai-group-list">${groupRows}</div>
        ${newRoleList.length ? `<div class="ai-group-bar"><span class="ai-group-summary">顺带补充角色卡（${newRoleList.length} 位）</span></div>
        <div class="group ai-group-list ai-group-roles-list">${roleRows}</div>` : ''}
        <div class="actions">
          ${btn('back-ai-group', '修改想法', 'secondary')}
          ${btn('commit-ai-group', `${icon('check')}${freshGroups ? `创建选中的群聊（${freshGroups}）` : '请先勾选群聊'}`, 'primary', freshGroups === 0 ? 'disabled' : '')}
        </div>
      </div>`;
  }

  d.body.addEventListener('change', e => {
    if (e.target.matches('[data-ai-src]')) {
      sourceChecks = {
        char: !!d.body.querySelector('[data-ai-src=char]:checked'),
        user: !!d.body.querySelector('[data-ai-src=user]:checked'),
        books: [...d.body.querySelectorAll('[data-ai-src=book]:checked')].map(x => x.value),
      };
      const sumEl = d.body.querySelector('[data-ai-src-summary]');
      if (sumEl) sumEl.textContent = sourceSummary();
    }
    if (e.target.matches('[data-ai-group]')) updateCommitButton();
  });
  d.body.addEventListener('click', async e => {
    const ex = e.target.closest('[data-ai-example]');
    if (ex) {
      const box = d.body.querySelector('[data-field=ai-group-wish]');
      if (box) { box.value = ex.dataset.exampleText || ''; savedWish = box.value; box.focus(); }
      return;
    }
    const b = e.target.closest('[data-action]');
    if (!b || b.disabled) return;
    const action = b.dataset.action;
    if (action === 'back-ai-group') { renderAsk(); return; }
    if (action === 'run-ai-group') {
      savedWish = String(d.body.querySelector('[data-field=ai-group-wish]')?.value || '').trim();
      running = true;
      controller = new ctx.win.AbortController();
      b.disabled = true;
      b.textContent = '正在匹配人设与群聊…';
      try {
        const result = await api.groupSuggestRun({
          wish: savedWish,
          includeChar: sourceChecks.char,
          includeUser: sourceChecks.user,
          books: sourceChecks.books || [],
          signal: controller.signal,
        });
        if (!d.live || isDisposed()) return;
        groupList = Array.isArray(result?.groups) ? result.groups : [];
        newRoleList = Array.isArray(result?.newRoles) ? result.newRoles : [];
        stats = result?.stats || null;
        running = false;
        controller = null;
        renderPreview();
      } catch (error) {
        running = false;
        controller = null;
        if (!d.live || error?.name === 'AbortError') return;
        renderAsk(error?.message || '生成群聊方案失败，请稍后重试');
      }
      return;
    }
    if (action === 'commit-ai-group') {
      const gIndices = [...d.body.querySelectorAll('[data-ai-group]:checked')].map(x => Number(x.dataset.aiGroup)).filter(Number.isInteger);
      if (!gIndices.length) return;
      const rIndices = new Set([...d.body.querySelectorAll('[data-ai-role]:checked')].map(x => Number(x.dataset.aiRole)).filter(Number.isInteger));
      for (const gi of gIndices) {
        const g = groupList[gi];
        if (!g || g.exists) continue;
        for (const memberName of g.members || []) {
          const idx = newRoleList.findIndex(r => r.name === memberName);
          if (idx >= 0) rIndices.add(idx);
        }
      }
      let rolesAdded = 0;
      for (const ri of rIndices) {
        const r = newRoleList[ri];
        if (!r) continue;
        try {
          if (typeof api.saveRoute === 'function') {
            api.saveRoute({name: r.name, aliases: r.aliases || [], persona: r.persona || ''});
          } else if (typeof api.saveContact === 'function') {
            api.saveContact({name: r.name, persona: r.persona || ''});
          }
          rolesAdded++;
        } catch { /* already exists */ }
      }
      const created = [];
      for (const gi of gIndices) {
        const g = groupList[gi];
        if (!g || g.exists) continue;
        try {
          const t = await api.createThread({
            type: 'group',
            name: g.name,
            members: Array.isArray(g.members) ? g.members : [],
            watch: g.watch === true,
            crowd: g.crowd === true,
            scene: g.scene || '',
          });
          created.push(t);
        } catch { /* skip invalid */ }
      }
      d.close();
      if (!created.length) {
        ctx.notify('没有新建群聊（所选群可能已存在）');
        return;
      }
      if (created.length === 1) {
        openThread(created[0].id);
        ctx.notify(rolesAdded ? `已建群「${created[0].name}」并补充 ${rolesAdded} 个角色` : `已建群「${created[0].name}」`);
      } else {
        renderList();
        ctx.notify(`已创建 ${created.length} 个群聊${rolesAdded ? `并补充 ${rolesAdded} 个角色` : ''}`, {tap: () => openThread(created[0].id)});
      }
    }
  });

  try {
    sourceInfo = api.roleExtractSources ? await api.roleExtractSources() : null;
    if (sourceInfo) {
      sourceChecks = {
        char: sourceInfo.hasCharCard,
        user: sourceInfo.hasUserPersona,
        books: (sourceInfo.books || []).filter(b => b.defaultChecked).map(b => b.name),
      };
    }
    renderAsk();
  } catch {
    sourceInfo = null;
    renderAsk();
  }
}

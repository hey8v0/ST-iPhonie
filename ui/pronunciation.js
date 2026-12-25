// 统一发音词典弹框（Procreate 图层式交互）：
// 复用 layerTree / layerSort / mountSwipeList / swipeRow，提供分组总开关（不改动组内条目各自状态）、
// 单条开关、点组折叠、点条目编辑、右滑多选（成组/开启/关闭/导出/删除）、左滑操作与长按拖动排序；
// 导入导出与新增收在右上角「＋」菜单里。
import { esc, btn, field, input, select, textArea, toggle, menu } from './common.js';
import { icon } from './icons.js';
import { swipeRow, mountSwipeList } from './swipe-list.js';
import { layerSort } from './layer-sort.js';
import { layerTree } from '../core/layers.js';
import { saveFile } from '../download.js';
import {
  PRONUNCIATION_LANGUAGES,
  PRONUNCIATION_LIMITS,
  normalizePronunciation,
  countActivePronunciation,
  exportPronunciationPack,
  exportPronunciationPls,
  parsePronunciationImport,
  parsePronunciationText,
  mergePronunciationImport,
  extractLegacyEngineDictionaries,
} from '../core/pronunciation.js';

const BULK_ACTIONS = [
  { key: 'group', label: '成组', icon: 'layers' },
  { key: 'enable', label: '开启', icon: 'check' },
  { key: 'disable', label: '关闭', icon: 'close' },
  { key: 'export', label: '导出', icon: 'export' },
  { key: 'delete', label: '删除', icon: 'trash', danger: true },
];

const LANG_LABEL = Object.fromEntries(PRONUNCIATION_LANGUAGES);

function groupScopeText(group) {
  const parts = [];
  if (group.roles?.length) parts.push(`角色：${group.roles.slice(0, 3).join('、')}${group.roles.length > 3 ? ` 等 ${group.roles.length} 人` : ''}`);
  if (group.languages?.length) parts.push(`语言：${group.languages.map(l => LANG_LABEL[l] || l).join('、')}`);
  return parts.join(' · ');
}

function entryFlagsText(entry) {
  const flags = [];
  if (entry.caseSensitive) flags.push('区分大小写');
  if (entry.wholeWord) flags.push('整词');
  if (entry.note) flags.push(entry.note);
  return flags.join(' · ');
}

const newGroupName = state => {
  const used = new Set((state.groups || []).map(g => g.name));
  for (let i = 1; i < 999; i++) {
    const name = `新分组 ${i}`;
    if (!used.has(name)) return name;
  }
  return '新分组';
};

export function openPronunciationSheet(ctx, { onSaved = () => {} } = {}) {
  const { api } = ctx;
  const readDict = () => normalizePronunciation(api.getState().pronunciation);
  const saveDict = next => {
    const saved = api.savePronunciation(normalizePronunciation(next));
    try { onSaved(saved); } catch { /* ignore listener error */ }
    return saved;
  };
  const arrangeDict = tree => {
    const saved = api.arrangePronunciation(tree);
    try { onSaved(saved); } catch { /* ignore listener error */ }
    return saved;
  };
  const knownRoles = () => [...new Set((api.getState().routes || []).map(r => String(r?.name || '').trim()).filter(Boolean))];
  const treeOf = (dict = readDict()) => layerTree(dict.entries, dict.groups).map(node =>
    node.style ? { style: node.style.id } : { group: { ...node.group }, styles: node.styles.map(e => e.id) });

  let query = '';
  let swipe = null;

  const d = ctx.dialog('统一发音词典', '', { add: '添加或导入导出' });
  d.overlay.classList.add('dict-sheet');
  d.body.innerHTML = `
    <div class="dict-top">
      <p class="hint dict-summary" data-dict-summary></p>
      <div class="dict-search-wrap">${icon('search')}<input type="search" class="dict-search" data-dict-search placeholder="搜索原词、读法、分组或备注" aria-label="搜索发音词典"></div>
    </div>
    <div data-dict-box></div>`;

  const entryRowHtml = entry => {
    const flags = entryFlagsText(entry);
    const off = entry.enabled === false;
    return swipeRow(
      entry.id,
      `<div class="list-row dict-row${off ? ' is-off' : ''}">`
        + `<div class="dict-entry-main">`
          + `<span class="dict-pair"><strong>${esc(entry.find)}</strong><span class="dict-arrow" aria-hidden="true">→</span><span class="dict-rep">${esc(entry.replace)}</span></span>`
          + (flags ? `<small>${esc(flags)}</small>` : '')
        + `</div>`
        + `<input type="checkbox" class="switch dict-vis" data-entry-toggle="${esc(entry.id)}" ${off ? '' : 'checked'} aria-label="启用「${esc(entry.find)}」">`
      + `</div>`,
      [],
      { className: 'dict-item', label: entry.find, more: false }
    );
  };

  const groupRowHtml = (group, items) => {
    const scope = groupScopeText(group);
    const off = group.enabled === false;
    const innerOn = items.filter(e => e.enabled !== false).length;
    const meta = `${innerOn}/${items.length} 条${scope ? ' · ' + scope : ''}`;
    return swipeRow(
      'g:' + group.id,
      `<div class="list-row style-group-row dict-group-head${off ? ' dict-group-off' : ''}" aria-expanded="${group.open !== false}">`
        + `<span class="style-group-chevron">${icon('chevron')}</span>`
        + `<span class="style-group-art">${icon('layers')}</span>`
        + `<span class="dict-group-copy"><strong data-group-name>${esc(group.name)}</strong><small>${esc(meta)}</small></span>`
        + `<button type="button" class="dict-group-more" data-group-more="${esc(group.id)}" aria-label="分组操作 ${esc(group.name)}">⋯</button>`
        + `<input type="checkbox" class="switch dict-vis" data-group-toggle="${esc(group.id)}" ${off ? '' : 'checked'} aria-label="启用分组「${esc(group.name)}」">`
      + `</div>`,
      [],
      { className: 'style-group dict-group', label: group.name, more: false }
    ) + `<div class="style-group-body${off ? ' dict-group-off' : ''}" data-group-body="${esc(group.id)}"${group.open !== false ? '' : ' data-closed'}><div class="style-group-inner">${items.map(entryRowHtml).join('')}</div></div>`;
  };

  function paint() {
    if (!d.live) return;
    const dict = readDict();
    const counts = countActivePronunciation(dict);
    const summary = d.body.querySelector('[data-dict-summary]');
    if (summary) summary.textContent = counts.total
      ? `已启用 ${counts.active}/${counts.total} 条 · ${counts.groups} 个分组 · 全引擎共用，不改显示文字`
      : '所有语音引擎共用：发给语音接口前替换读法，不改显示文字。';
    const box = d.body.querySelector('[data-dict-box]');
    if (!box) return;
    swipe?.dispose();
    swipe = null;
    if (!dict.entries.length) {
      box.innerHTML = `<div class="dict-empty"><p>还没有发音词典条目</p><small>点右上角「＋」添加一条、批量粘贴，或导入词典包与已有引擎词典。</small><div class="actions">${btn('dict-first-add', icon('add') + '添加一条', 'primary small')}${btn('dict-first-import', icon('import') + '导入词典', 'secondary small')}</div></div>`;
      return;
    }
    const q = query.trim().toLowerCase();
    if (q) {
      const gNames = new Map(dict.groups.map(g => [g.id, g.name.toLowerCase()]));
      const matched = dict.entries.filter(e =>
        [e.find, e.replace, e.note || '', e.group ? gNames.get(e.group) || '' : ''].some(t => t.toLowerCase().includes(q)));
      box.innerHTML = matched.length
        ? `<div class="group style-list dict-list" data-dict-list>${matched.map(entryRowHtml).join('')}</div>`
        : '<p class="hint" style="padding:16px 4px;text-align:center">没有找到匹配的发音条目。</p>';
    } else {
      const nodes = layerTree(dict.entries, dict.groups);
      box.innerHTML = `<div class="group style-list dict-list" data-dict-list>${nodes.map(n => n.style ? entryRowHtml(n.style) : groupRowHtml(n.group, n.styles)).join('')}</div>`;
    }
    mountList();
  }

  function exportItems(groupIds = null, entryIds = null) {
    const dict = readDict();
    let pack;
    if (Array.isArray(entryIds) && entryIds.length) {
      const wantE = new Set(entryIds);
      const wantG = new Set(groupIds || []);
      const pickedEntries = dict.entries.filter(e => wantE.has(e.id) || (e.group && wantG.has(e.group)));
      const usedG = new Set(pickedEntries.map(e => e.group).filter(Boolean));
      pack = exportPronunciationPack({
        groups: dict.groups.filter(g => usedG.has(g.id)),
        entries: pickedEntries,
      });
    } else {
      pack = exportPronunciationPack(dict, { groupIds });
    }
    if (!pack.entries.length) { ctx.notify('没有可导出的发音条目', { error: true }); return; }
    const json = JSON.stringify(pack, null, 2);
    const sd = ctx.dialog('导出词典', `
      <p class="hint">包含 ${pack.entries.length} 条发音${pack.groups.length ? `、${pack.groups.length} 个分组` : ''}。不含任何密钥，可直接分享给其他玩家。</p>
      <div class="actions">
        ${btn('dict-exp-json', icon('download') + '下载 JSON', 'primary small')}
        ${btn('dict-exp-pls', icon('download') + '下载 PLS (11)', 'secondary small')}
        ${btn('dict-exp-copy', icon('copy') + '复制 JSON', 'secondary small')}
      </div>
      <textarea class="code dict-export-preview" readonly rows="8" aria-label="导出内容预览">${esc(json)}</textarea>`, { over: true });
    sd.body.addEventListener('click', async e => {
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (!act) return;
      if (act === 'dict-exp-json') {
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        await saveFile(ctx.doc, blob, `pronunciation-dict-${new Date().toISOString().slice(0, 10)}.json`);
        ctx.notify('已导出 JSON 词典包');
      } else if (act === 'dict-exp-pls') {
        const plsSource = Array.isArray(entryIds) && entryIds.length ? pack : dict;
        const pls = exportPronunciationPls(plsSource, { groupIds: Array.isArray(entryIds) && entryIds.length ? null : groupIds });
        const blob = new Blob([pls], { type: 'application/pls+xml;charset=utf-8' });
        await saveFile(ctx.doc, blob, `pronunciation-dict-${new Date().toISOString().slice(0, 10)}.pls`);
        ctx.notify('已导出 ElevenLabs .pls 词典');
      } else if (act === 'dict-exp-copy') {
        try { await ctx.win.navigator.clipboard.writeText(json); ctx.notify('已复制到剪贴板'); }
        catch { const ta = sd.body.querySelector('.dict-export-preview'); ta?.select?.(); ctx.notify('已选中文本，请手动复制'); }
      }
    });
  }

  function openEntryEditor(entryId = '') {
    const dict = readDict();
    const existing = entryId ? dict.entries.find(e => e.id === entryId) : null;
    const gOpts = [['', '不分组'], ...dict.groups.map(g => [g.id, g.name])];
    const ed = ctx.dialog(existing ? '编辑发音条目' : '添加发音条目', `
      <div class="dict-form">
        ${field('原词', input('find', existing?.find || '', 'text', `maxlength="${PRONUNCIATION_LIMITS.find}" placeholder="例如：重来、朝阳"`))}
        ${field('读法（发给语音引擎）', input('replace', existing?.replace || '', 'text', `maxlength="${PRONUNCIATION_LIMITS.replace}" placeholder="例如：虫来、招阳"`))}
        ${dict.groups.length ? field('所属分组', select('group', existing?.group || '', gOpts)) : ''}
        ${field('备注（可选）', input('note', existing?.note || '', 'text', 'maxlength="100" placeholder="例如：多音字或专属称呼"'))}
        ${toggle('enabled', '启用这一条', existing ? existing.enabled !== false : true)}
        ${toggle('caseSensitive', '区分大小写（英文）', existing?.caseSensitive === true)}
        ${toggle('wholeWord', '仅整词匹配（英文）', existing?.wholeWord === true)}
        <div class="actions">
          ${btn('dict-entry-save', icon('check') + '保存', 'primary')}
          ${existing ? btn('dict-entry-del', icon('trash') + '删除', 'secondary') : ''}
        </div>
      </div>`, { over: true });
    ed.body.addEventListener('click', async e => {
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (!act) return;
      if (act === 'dict-entry-del' && existing) {
        if (!await ctx.confirm('删除这条发音？', `「${existing.find} → ${existing.replace}」会被移除。`)) return;
        const next = readDict();
        next.entries = next.entries.filter(x => x.id !== existing.id);
        saveDict(next);
        ed.close();
        paint();
        return;
      }
      if (act === 'dict-entry-save') {
        const find = ed.body.querySelector('[data-field="find"]').value.trim();
        const replace = ed.body.querySelector('[data-field="replace"]').value.trim();
        if (!find || !replace) { ctx.notify('原词和读法都要填写', { error: true }); return; }
        const group = ed.body.querySelector('[data-field="group"]')?.value || '';
        const note = ed.body.querySelector('[data-field="note"]').value.trim();
        const enabled = ed.body.querySelector('[data-field="enabled"]').checked;
        const caseSensitive = ed.body.querySelector('[data-field="caseSensitive"]').checked;
        const wholeWord = ed.body.querySelector('[data-field="wholeWord"]').checked;
        const next = readDict();
        const payload = { id: existing?.id || crypto.randomUUID(), find, replace, enabled, caseSensitive, wholeWord, ...(group ? { group } : {}), ...(note ? { note } : {}) };
        if (existing) next.entries = next.entries.map(x => x.id === existing.id ? payload : x);
        else next.entries.push(payload);
        saveDict(next);
        ed.close();
        paint();
        ctx.notify(existing ? '已更新发音条目' : '已添加发音条目');
      }
    });
  }

  function openGroupEditor(groupId) {
    const dict = readDict();
    const g = dict.groups.find(x => x.id === groupId);
    if (!g) return;
    const roles = knownRoles();
    const selRoles = new Set(g.roles || []);
    const selLangs = new Set(g.languages || []);
    const ed = ctx.dialog('编辑分组', `
      <div class="dict-form">
        ${field('分组名称', input('gname', g.name, 'text', `maxlength="${PRONUNCIATION_LIMITS.groupName}"`))}
        ${toggle('genabled', '启用整组', g.enabled !== false, '关闭整组后，组内所有条目暂时不生效；组内每条自己的开关会保留，重新打开后自动恢复。')}
        <div class="field"><span>仅对指定角色生效（不选＝全部角色）</span>
          <div class="dict-scope-chips" data-scope-roles>
            ${roles.length ? roles.map(r => `<button type="button" class="combo-chip" data-pick-role="${esc(r)}" aria-pressed="${selRoles.has(r)}">${esc(r)}</button>`).join('') : '<small class="hint">还没有已配置角色，或手动在下方输入角色名。</small>'}
          </div>
          ${input('extra-roles', [...selRoles].filter(r => !roles.includes(r)).join('、'), 'text', 'placeholder="其他角色名，用逗号或顿号隔开"')}
        </div>
        <div class="field"><span>仅对指定语言生效（不选＝全部语言）</span>
          <div class="dict-scope-chips" data-scope-langs>
            ${PRONUNCIATION_LANGUAGES.map(([code, label]) => `<button type="button" class="combo-chip" data-pick-lang="${esc(code)}" aria-pressed="${selLangs.has(code)}">${esc(label)}</button>`).join('')}
          </div>
          <small class="hint">例如：日语克隆音色说中文时发不准的词，可勾选「中文（普通话）」并指定对应角色，不影响该角色说日语或其他角色。</small>
        </div>
        <div class="actions">${btn('dict-group-save', icon('check') + '保存分组', 'primary')}</div>
      </div>`, { over: true });
    ed.body.addEventListener('click', e => {
      const rb = e.target.closest('[data-pick-role]');
      if (rb) { const r = rb.dataset.pickRole; selRoles.has(r) ? selRoles.delete(r) : selRoles.add(r); rb.setAttribute('aria-pressed', String(selRoles.has(r))); return; }
      const lb = e.target.closest('[data-pick-lang]');
      if (lb) { const l = lb.dataset.pickLang; selLangs.has(l) ? selLangs.delete(l) : selLangs.add(l); lb.setAttribute('aria-pressed', String(selLangs.has(l))); return; }
      if (e.target.closest('[data-action="dict-group-save"]')) {
        const name = ed.body.querySelector('[data-field="gname"]').value.trim() || g.name;
        const enabled = ed.body.querySelector('[data-field="genabled"]').checked;
        const extra = ed.body.querySelector('[data-field="extra-roles"]').value.split(/[,\u3001，\n]+/).map(s => s.trim()).filter(Boolean);
        const mergedRoles = [...new Set([...[...selRoles].filter(r => roles.includes(r)), ...extra])];
        const next = readDict();
        next.groups = next.groups.map(x => x.id === groupId ? { ...x, name, enabled, roles: mergedRoles, languages: [...selLangs] } : x);
        saveDict(next);
        ed.close();
        paint();
        ctx.notify('已保存分组设置');
      }
    });
  }

  function openBatchAdd() {
    const dict = readDict();
    const gOpts = [['', '不分组'], ...dict.groups.map(g => [g.id, g.name])];
    const bd = ctx.dialog('批量粘贴添加', `
      <div class="dict-form">
        <p class="hint">每行一条，支持 <code>原词=读法</code>、<code>原词/读法</code> 或 Tab 分隔；以 <code>#</code> 开头的行会忽略。</p>
        ${field('导入内容', textArea('batch', '', 'rows="7" class="code" placeholder="重来=虫来\n朝阳/招阳\n处理/(chu3)(li3)"'))}
        ${dict.groups.length ? field('放入分组', select('bgroup', '', gOpts)) : ''}
        ${field('或新建分组名（可选）', input('bnew', '', 'text', `maxlength="${PRONUNCIATION_LIMITS.groupName}" placeholder="例如：常用多音字"`))}
        <div class="actions">${btn('dict-batch-save', icon('check') + '批量加入', 'primary')}</div>
      </div>`, { over: true });
    bd.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action="dict-batch-save"]')) return;
      const raw = bd.body.querySelector('[data-field="batch"]').value;
      const parsed = parsePronunciationText(raw);
      if (!parsed.entries.length) { ctx.notify('没有识别到有效条目（格式：原词=读法）', { error: true }); return; }
      const groupName = bd.body.querySelector('[data-field="bnew"]').value.trim();
      const groupId = bd.body.querySelector('[data-field="bgroup"]')?.value || '';
      const cur = readDict();
      const src = groupName
        ? parsed
        : { ...parsed, groups: cur.groups.filter(g => g.id === groupId), entries: parsed.entries.map(x => ({ ...x, ...(groupId ? { group: groupId } : {}) })) };
      const res = mergePronunciationImport(cur, src, { mode: 'merge', groupName });
      saveDict(res.state);
      ctx.notify(`已添加 ${res.added} 条，更新 ${res.updated} 条${parsed.skipped.length ? `（跳过 ${parsed.skipped.length} 行）` : ''}`);
      bd.close();
      paint();
    });
  }

  function openImport() {
    const legacy = extractLegacyEngineDictionaries(api.getState().connections);
    let parsed = null;
    const im = ctx.dialog('导入发音词典', `
      <div class="dict-form">
        <p class="hint">支持小手机 <code>.json</code> 词典包、Fish Audio JSON，或每行一条 <code>原词=读法</code> / <code>原词/读法</code> 文本。导入后所有引擎通用。</p>
        ${legacy.entries.length ? `<div class="dict-legacy-bar"><span><strong>发现旧引擎词典</strong><small>${esc(legacy.summary.join(' · '))}（迁入不会删原配置）</small></span>${btn('dict-imp-legacy', '一键迁入', 'secondary small')}</div>` : ''}
        <div class="actions">
          ${btn('dict-imp-file', icon('import') + '选择文件', 'secondary small')}
          <input type="file" data-dict-file accept=".json,.txt,.csv,.tsv,application/json,text/plain" hidden>
        </div>
        ${field('或直接粘贴内容', textArea('imp', '', 'rows="6" class="code" placeholder="粘贴 JSON 词典包或 原词=读法"'))}
        ${field('导入为新分组名（留空则保留原分组）', input('imp-group', '', 'text', `maxlength="${PRONUNCIATION_LIMITS.groupName}" placeholder="可选"`))}
        <p class="hint" data-dict-imp-preview></p>
        <div class="actions">
          ${btn('dict-imp-preview-btn', '预览条目', 'secondary small')}
          ${btn('dict-imp-merge', icon('check') + '合并导入', 'primary small')}
        </div>
      </div>`, { over: true });
    const previewEl = im.body.querySelector('[data-dict-imp-preview]');
    const readText = () => im.body.querySelector('[data-field="imp"]').value;
    const tryParse = () => {
      try {
        parsed = parsePronunciationImport(readText());
        if (previewEl) {
          previewEl.classList.remove('error-copy');
          previewEl.textContent = `已识别 ${parsed.entries.length} 条发音${parsed.groups.length ? `、${parsed.groups.length} 个分组` : ''}${parsed.skipped?.length ? `（忽略 ${parsed.skipped.length} 行）` : ''}。`;
        }
        return parsed;
      } catch (err) {
        parsed = null;
        if (previewEl) { previewEl.classList.add('error-copy'); previewEl.textContent = err.message; }
        return null;
      }
    };
    im.body.querySelector('[data-dict-file]')?.addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (file.size > PRONUNCIATION_LIMITS.importBytes) { ctx.notify('文件过大（超过 512 KB）', { error: true }); return; }
      im.body.querySelector('[data-field="imp"]').value = await file.text();
      tryParse();
    });
    im.body.addEventListener('click', e => {
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (!act) return;
      if (act === 'dict-imp-file') { im.body.querySelector('[data-dict-file]')?.click(); return; }
      if (act === 'dict-imp-legacy') {
        const res = mergePronunciationImport(readDict(), legacy, { mode: 'merge' });
        saveDict(res.state);
        im.close();
        paint();
        ctx.notify(`已迁入 ${res.added} 条，更新 ${res.updated} 条（原引擎词典已保留）`);
        return;
      }
      if (act === 'dict-imp-preview-btn') { tryParse(); return; }
      if (act === 'dict-imp-merge') {
        const ok = tryParse();
        if (!ok) return;
        const groupName = im.body.querySelector('[data-field="imp-group"]').value.trim();
        const res = mergePronunciationImport(readDict(), ok, { mode: 'merge', groupName });
        saveDict(res.state);
        im.close();
        paint();
        ctx.notify(`已导入：新增 ${res.added} 条，更新 ${res.updated} 条${res.groupsAdded ? `，新建 ${res.groupsAdded} 个分组` : ''}`);
      }
    });
  }

  function mountList() {
    const list = d.body.querySelector('[data-dict-list]');
    if (!list) return;
    const sort = layerSort({
      ctx,
      list,
      tree: () => treeOf(),
      commit: next => arrangeDict(next),
      paint,
      groupName: () => newGroupName(readDict()),
      scroller: () => d.body,
    });
    const deleteIds = async ids => {
      const goneG = new Set(ids.filter(i => i.startsWith('g:')).map(i => i.slice(2)));
      const goneE = new Set(ids.filter(i => !i.startsWith('g:')));
      const cur = readDict();
      const targetEntries = cur.entries.filter(e => goneE.has(e.id) || (e.group && goneG.has(e.group)));
      if (!targetEntries.length && !goneG.size) return;
      if (!await ctx.confirm(targetEntries.length > 1 ? `删除这 ${targetEntries.length} 条发音？` : '删除这条发音？', goneG.size ? '所选分组里的条目会一起删除；只想拆开组，请点分组右侧「⋯」选「解散」。' : '删除后立即生效。')) return;
      cur.entries = cur.entries.filter(e => !goneE.has(e.id) && !(e.group && goneG.has(e.group)));
      cur.groups = cur.groups.filter(g => !goneG.has(g.id));
      saveDict(cur);
      paint();
    };
    swipe = mountSwipeList(list, {
      ctx,
      hint: '点条目编辑或删除，按住拖动排序与进出组；右滑多选成组或批量开关；点组展开或收起',
      mouseHint: '点条目编辑或删除，按住拖动排序与进出组；Ctrl / ⌘ 点击多选成组；点组展开或收起',
      sort: { start: (row, point, picked) => query.trim() ? null : sort.lift(row, point, picked) },
      onTap: id => { if (id.startsWith('g:')) sort.toggle(id.slice(2)); else openEntryEditor(id); },
      onAction: () => {},
      bulk: BULK_ACTIONS,
      onBulk: async (key, ids) => {
        if (key === 'group') { sort.makeGroup(ids); return; }
        if (key === 'delete') { await deleteIds(ids); return; }
        if (key === 'export') {
          const gIds = ids.filter(i => i.startsWith('g:')).map(i => i.slice(2));
          const eIds = ids.filter(i => !i.startsWith('g:'));
          exportItems(gIds, eIds);
          return;
        }
        if (key === 'enable' || key === 'disable') {
          const on = key === 'enable';
          const gIds = new Set(ids.filter(i => i.startsWith('g:')).map(i => i.slice(2)));
          const eIds = new Set(ids.filter(i => !i.startsWith('g:')));
          const cur = readDict();
          cur.groups = cur.groups.map(g => gIds.has(g.id) ? { ...g, enabled: on } : g);
          cur.entries = cur.entries.map(e => eIds.has(e.id) ? { ...e, enabled: on } : e);
          saveDict(cur);
          paint();
        }
      },
    });
  }

  async function openAddMenu() {
    const legacy = extractLegacyEngineDictionaries(api.getState().connections);
    const pick = await menu(ctx, '发音词典', [
      { key: 'add', icon: 'add', label: '添加一条发音', note: '输入原词与希望引擎念出的读法' },
      { key: 'batch', icon: 'edit', label: '批量粘贴添加', note: '每行一条「原词=读法」或「原词/读法」' },
      { key: 'import', icon: 'import', label: '导入词典', note: legacy.entries.length ? `支持 JSON 包 / Fish JSON / 文本（可一键迁入 ${legacy.entries.length} 条旧词典）` : '支持 JSON 词典包、Fish JSON 或纯文本' },
      { key: 'export', icon: 'export', label: '导出词典', note: '导出 JSON 分享包或 ElevenLabs .pls 文件' },
    ], { over: true });
    if (pick === 'add') openEntryEditor('');
    else if (pick === 'batch') openBatchAdd();
    else if (pick === 'import') openImport();
    else if (pick === 'export') exportItems();
  }

  async function openGroupMenu(gid) {
    const cur = readDict(), g = cur.groups.find(x => x.id === gid);
    if (!g) return;
    const pick = await menu(ctx, g.name, [
      { key: 'edit', icon: 'edit', label: '编辑分组', note: '修改名称、生效角色与生效语言' },
      { key: 'export', icon: 'export', label: '导出分组', note: '导出这组发音为 JSON 或 .pls' },
      { key: 'ungroup', icon: 'layers', label: '解散分组', note: '拆开分组，保留组内所有条目' },
      { key: 'delete', icon: 'trash', label: '删除分组', note: '同时删除组内条目', danger: true },
    ], { over: true });
    if (pick === 'edit') openGroupEditor(gid);
    else if (pick === 'export') exportItems([gid]);
    else if (pick === 'ungroup') {
      arrangeDict(treeOf(cur).flatMap(n => n.group?.id === gid ? n.styles.map(style => ({ style })) : [n]));
      paint();
    } else if (pick === 'delete') {
      const targetEntries = cur.entries.filter(e => e.group === gid);
      if (!await ctx.confirm(targetEntries.length > 1 ? `删除分组「${g.name}」？` : '删除这个分组？', '所选分组里的条目会一起删除；只想拆开组，请选「解散分组」。')) return;
      cur.entries = cur.entries.filter(e => e.group !== gid);
      cur.groups = cur.groups.filter(x => x.id !== gid);
      saveDict(cur);
      paint();
    }
  }

  d.overlay.addEventListener('click', e => {
    if (e.target.closest('[data-sheet-add]')) { e.preventDefault(); openAddMenu(); return; }
    if (e.target.closest('[data-action="dict-first-add"]')) { openEntryEditor(''); return; }
    if (e.target.closest('[data-action="dict-first-import"]')) { openImport(); return; }
    const gMore = e.target.closest('[data-group-more]');
    if (gMore) { e.preventDefault(); e.stopPropagation(); openGroupMenu(gMore.dataset.groupMore); return; }
  });

  d.body.addEventListener('pointerdown', e => {
    if (e.target.closest('[data-group-more]')) e.stopPropagation();
  });

  d.body.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.groupToggle !== undefined) {
      const gid = el.dataset.groupToggle;
      const cur = readDict();
      cur.groups = cur.groups.map(g => g.id === gid ? { ...g, enabled: el.checked } : g);
      saveDict(cur);
      paint();
      return;
    }
    if (el.dataset.entryToggle !== undefined) {
      const eid = el.dataset.entryToggle;
      const cur = readDict();
      cur.entries = cur.entries.map(x => x.id === eid ? { ...x, enabled: el.checked } : x);
      saveDict(cur);
      paint();
    }
  });

  d.body.addEventListener('input', e => {
    if (e.target.matches('[data-dict-search]')) {
      query = e.target.value;
      paint();
    }
  });

  d.onClose(() => { swipe?.dispose(); swipe = null; });
  paint();
  return d;
}

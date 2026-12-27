// Custom TTS preset export & import preview dialogs extracted from ui/engines.js.
// Keeps draft/dirty/save ownership in enginesApp via explicit callbacks.
import { esc, btn, field } from './common.js';
import { icon } from './icons.js';
import { saveFile } from '../download.js';

export function openCustomPresetExportDialog({ ctx, api, flushDraft }) {
  try {
    flushDraft?.();
    const out = api.exportCustomPreset();
    const d = ctx.dialog('导出语音预设', `<p class="help-copy">已按白名单重建：仅包含接口地址、请求格式、余额字段映射与高级参数定义；不包含 API 密钥、个人音色或你调整的参数值。</p>`
      + (out.warnings.length ? `<div class="custom-report"><p>导出时已自动脱敏：</p><ul class="custom-steps">${out.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '')
      + `<div class="group pad">${field('预设 JSON', `<textarea class="code" rows="9" readonly data-preset-export-json spellcheck="false">${esc(out.json)}</textarea>`)}</div>`
      + `<div class="actions">${btn('preset-copy', icon('copy') + '复制 JSON', 'secondary')}${btn('preset-download', icon('download') + '下载文件', 'primary')}</div>`);
    d.body.addEventListener('click', async e => {
      if (e.target.closest('[data-action=preset-copy]')) {
        try { await ctx.win.navigator.clipboard.writeText(out.json); ctx.notify('已复制预设 JSON'); }
        catch {
          const box = d.body.querySelector('[data-preset-export-json]');
          box?.select?.();
          ctx.notify('请长按或 Ctrl+C 手动复制上方内容');
        }
      }
      if (e.target.closest('[data-action=preset-download]')) {
        try {
          const blob = new ctx.win.Blob([out.json], {type: 'application/json'});
          const name = await saveFile(ctx.doc, blob, (out.envelope.preset.id || 'custom-tts-preset') + '.json');
          ctx.notify('已下载 ' + name);
        } catch (error) { ctx.notify(error.message, {error: true}); }
      }
    });
  } catch (error) { ctx.notify(error.message, {error: true}); }
}

export function openCustomPresetImportDialog({ ctx, api, onImported }) {
  const d = ctx.dialog('导入语音预设', `<p class="help-copy">仅读取静态 JSON 预设定义，不执行脚本，导入后<strong>不会自动发起网络请求</strong>。更新已有预设时，你的音色、模型和已调参数会被保留。</p>`
    + `<div class="group pad">${field('粘贴预设 JSON 或选择文件', `<textarea class="code" rows="7" data-preset-import-text placeholder="粘贴 st-iphonie-custom-tts-preset JSON 内容" spellcheck="false"></textarea>`)}`
    + `<div class="actions">${btn('preset-pick-file', icon('import') + '选择 JSON 文件', 'secondary small')}${btn('preset-preview', '解析预览', 'secondary small')}</div>`
    + `<input type="file" accept=".json,application/json" data-preset-file hidden></div>`
    + `<div data-preset-import-preview></div>`);
  let latestRaw = '';
  const renderPreview = raw => {
    const box = d.body.querySelector('[data-preset-import-preview]');
    if (!box) return;
    latestRaw = String(raw || '').trim();
    if (!latestRaw) { box.innerHTML = ''; return; }
    try {
      const info = api.inspectCustomPresetImport(latestRaw);
      const matchRow = info.matchingSet ? `匹配已有预设「${esc(info.matchingSet.name)}」${info.matchingSet.version ? `（当前 v${esc(info.matchingSet.version)}）` : ''}` : '';
      box.innerHTML = `<div class="group pad" data-preset-preview-card>`
        + `<div class="setting-row"><span>预设名称</span><strong>${esc(info.name)} · v${esc(info.templateVersion)}</strong></div>`
        + `<div class="setting-row"><span>目标域名</span><small class="mono">${esc(info.origin || '—')}</small></div>`
        + `<div class="setting-row"><span>附加能力</span><small>${esc([info.controlsCount ? `${info.controlsCount} 项高级参数` : '无额外高级参数', info.hasBalance ? '支持余额查询' : '不含余额查询'].join(' · '))}</small></div>`
        + (info.note ? `<p class="hint" style="white-space:pre-line">${esc(info.note)}</p>` : '')
        + (matchRow ? `<p class="hint">${matchRow}</p>` : '')
        + (info.warnings.length ? `<div class="custom-report"><p>安全检查提示：</p><ul class="custom-steps">${info.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '')
        + (info.originChanged ? `<div class="custom-report bad" data-preset-origin-warning><p><strong>注意：接口域名已变化</strong></p><p class="hint">已保存密钥原授权给 <code>${esc(info.prevOrigin)}</code>，新预设指向 <code>${esc(info.origin)}</code>。更新后将暂停向新域名发送旧密钥，需你手动确认授权。</p></div>` : '')
        + `<div class="actions">`
        + (info.matchingSet ? btn('preset-apply-update', `更新「${esc(info.matchingSet.name)}」（保留配置）`, 'primary', `data-target="${esc(info.matchingSet.id)}"`) : info.activeSet ? btn('preset-apply-update', `更新当前「${esc(info.activeSet.name)}」（保留配置）`, 'secondary', `data-target="${esc(info.activeSet.id)}"`) : '')
        + btn('preset-apply-new', '新建一套接口导入', info.matchingSet ? 'secondary' : 'primary')
        + `</div></div>`;
    } catch (error) {
      box.innerHTML = `<div class="custom-report bad"><p>✗ ${esc(error.message)}</p></div>`;
    }
  };
  const fileInput = d.body.querySelector('[data-preset-file]');
  const textBox = d.body.querySelector('[data-preset-import-text]');
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    const text = await file.text();
    if (textBox) textBox.value = text;
    renderPreview(text);
  });
  textBox?.addEventListener('paste', () => ctx.win.setTimeout(() => { if (d.live && textBox.value.trim()) renderPreview(textBox.value); }, 0));
  d.body.addEventListener('click', e => {
    if (e.target.closest('[data-action=preset-pick-file]')) { fileInput?.click(); return; }
    if (e.target.closest('[data-action=preset-preview]')) { renderPreview(textBox?.value || ''); return; }
    const applyUpdate = e.target.closest('[data-action=preset-apply-update]');
    const applyNew = e.target.closest('[data-action=preset-apply-new]');
    if (!applyUpdate && !applyNew) return;
    try {
      const res = api.importCustomPreset(latestRaw || textBox?.value || '', applyNew ? {mode: 'new'} : {mode: 'update', targetSetId: applyUpdate.dataset.target || ''});
      d.close();
      onImported?.(res);
    } catch (error) { ctx.notify(error.message, {error: true}); }
  });
}

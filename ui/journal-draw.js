// Journal <-> Draw 1-click generation sheet (Hero portrait / Character portrait / Bag item icon).
// Follows Visual Novel's transparent-background convention:
// - NovelAI V5: calls native `transparent: true` directly -> 1-tap apply (optional fine-tune cutout).
// - Other engines (NAI V4.5/V4/V3, Universal GPT/Gemini, ComfyUI): hands off directly to cutout-editor.js
//   with live background toggle, strength slider, undo/redo, and full-screen touch/mouse brush editor.

import { esc, toggle } from './common.js';
import { icon } from './icons.js';
import { saveFile } from '../download.js';
import { opaqueBounds } from '../core/vn.js';
import { cutoutHistory, cutoutRenderer, openCutoutEditor } from './cutout-editor.js';
import { buildJournalDrawRequest } from '../core/journal/draw-bridge.js';

function loadImage(win, blob) {
  return new Promise((resolve, reject) => {
    const url = win.URL.createObjectURL(blob);
    const img = new win.Image();
    img.onload = () => { win.URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { win.URL.revokeObjectURL(url); reject(Error('这张图打不开')); };
    img.src = url;
  });
}

function trimCanvasToPng(doc, canvas) {
  const g = canvas.getContext('2d');
  const data = g.getImageData(0, 0, canvas.width, canvas.height);
  const box = opaqueBounds(data.data, canvas.width, canvas.height, 6);
  let out = canvas;
  if (box && (box.width < canvas.width || box.height < canvas.height)) {
    out = doc.createElement('canvas');
    out.width = box.width;
    out.height = box.height;
    out.getContext('2d').drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
  }
  return new Promise((resolve, reject) => out.toBlob(b => (b ? resolve(b) : reject(Error('透明图片导出失败'))), 'image/png'));
}

/**
 * Opens the unified 1-click draw + transparent/cutout review flow for Journal.
 */
export function openJournalDrawDialog(ctx, {
  target = 'hero', // 'hero' | 'character' | 'item'
  name = '',
  appearance = '',
  wear = '',
  desc = '',
  onApply = async () => {},
  onOpenFullDraw = null,
} = {}) {
  const { api, win, doc } = ctx;
  const targetTitles = {
    hero: `一键画主角立绘 · ${name || '我'}`,
    character: `一键画角色立绘 · ${name || '角色'}`,
    item: `一键画道具图标 · ${name || '物品'}`,
  };
  const paidLabel = () => (api.getState?.()?.draw?.engine === 'gpt' ? '要花钱' : '会扣 Anlas');

  let looksVal = target === 'item'
    ? String(desc || '').trim()
    : String(appearance || '').trim();
  let extraVal = '';

  const buildReq = () => {
    const opts = {
      target,
      name,
      appearance: target === 'item' ? '' : looksVal,
      wear: target === 'item' ? '' : wear,
      desc: target === 'item' ? looksVal : '',
      extra: extraVal,
    };
    return api.journalDrawRequest
      ? api.journalDrawRequest(opts)
      : buildJournalDrawRequest(api.getState?.() || {}, opts);
  };

  function openPromptStep() {
    const d = ctx.dialog(targetTitles[target] || '手账一键出图', '');
    let closed = false;
    let activeJobKey = '';
    d.onClose(() => {
      closed = true;
      if (activeJobKey) {
        api.cancelDraw?.(activeJobKey);
        activeJobKey = '';
      }
    });
    const paint = () => {
      if (!d.live) return;
      const ready = api.drawReady ? api.drawReady() : false;
      const req = buildReq();
      const quote = ready && api.drawQuote ? api.drawQuote(req.params, { refs: req.refs }) : null;
      const paid = quote?.free === false;

      d.body.innerHTML = `<div class="jdraw-stack">
        <div class="group pad">
          ${target === 'item'
            ? `<div class="field"><span>道具外观描述（中英文皆可，英文 tag 更稳）</span><textarea data-field="jd-looks" rows="3" placeholder="例如：ornate brass antique key, glowing sapphire gem">${esc(looksVal)}</textarea></div>
               <div class="field"><span>风格补充（选填）</span><input data-field="jd-extra" value="${esc(extraVal)}" placeholder="例如：watercolor, soft glow, fantasy relic"></div>`
            : `<div class="field"><span>外貌与衣着描述（英文 tag 更准${wear ? ' · 已自动附带衣柜当前穿着' : ''}）</span><textarea data-field="jd-looks" rows="4" placeholder="例如：1girl, silver long hair, amber eyes, navy coat">${esc(looksVal)}</textarea></div>
               <div class="field"><span>表情 / 姿势补充（选填）</span><input data-field="jd-extra" value="${esc(extraVal)}" placeholder="例如：gentle smile, upper body, looking at viewer"></div>`}
        </div>
        ${ready ? '' : `<p class="hint" style="margin:0">${esc(api.drawMissing?.() || '还没有配置绘图服务')}，请先在「引擎」App 里填好。</p>`}
        <div class="actions">
          ${onOpenFullDraw ? `<button type="button" class="secondary" data-jd-act="full-draw">${icon('wand')}完整工作台</button>` : ''}
          <button type="button" class="primary" data-jd-act="go"${ready ? '' : ' disabled'}>${paid ? icon('alert') + `生成（${paidLabel()}）` : icon('paint') + '一键生成'}</button>
        </div>
      </div>`;
    };
    paint();

    d.body.addEventListener('click', async e => {
      const btnEl = e.target.closest('[data-jd-act]');
      if (!btnEl) return;
      looksVal = d.body.querySelector('[data-field=jd-looks]')?.value ?? looksVal;
      extraVal = d.body.querySelector('[data-field=jd-extra]')?.value ?? extraVal;
      const req = buildReq();

      if (btnEl.dataset.jdAct === 'full-draw') {
        d.close();
        onOpenFullDraw?.(req.prompt);
        return;
      }
      if (btnEl.dataset.jdAct !== 'go') return;

      const confirmPaid = async detail => ctx.confirm(
        `确认生成这张${target === 'item' ? '道具图标' : '手账立绘'}？`,
        detail || `当前绘图设置${paidLabel()}，生成完成后将进入透明底预览并可一键应用到手账。`,
        { over: true },
      );
      const quote = api.drawQuote?.(req.params, { refs: req.refs });
      let allowPaid = false;
      if (quote?.free === false) {
        const ok = await confirmPaid();
        if (!ok || closed || !d.live) return;
        allowPaid = true;
      }

      btnEl.disabled = true;
      btnEl.textContent = '正在绘制…';
      const labelPrefix = target === 'item' ? '手账道具' : '手账立绘';
      const jobKey = `journal:${target}:${name || 'default'}`;
      activeJobKey = jobKey;
      const runGenerate = paidFlag => api.generateImage({
        ...req,
        allowPaid: paidFlag,
        temporary: true,
        name: `${labelPrefix}-${name || target}`,
        key: jobKey,
        label: `${labelPrefix} · ${name || target}`,
      });
      try {
        let made;
        try {
          made = await runGenerate(allowPaid);
        } catch (err) {
          if (err?.code === 'PAID' && !allowPaid && !closed && d.live) {
            const ok = await confirmPaid(err?.message || `当前绘图设置${paidLabel()}，是否继续生成？`);
            if (!ok || closed || !d.live) {
              if (d.live) paint();
              return;
            }
            made = await runGenerate(true);
          } else {
            throw err;
          }
        }
        if (closed || !d.live) return;
        activeJobKey = '';
        let blob = made?.blob || null;
        if (!blob && made?.photoId) {
          const photo = await api.getPhoto?.(made.photoId);
          blob = photo?.blob || null;
        }
        if (closed || !d.live) return;
        if (!blob) throw Error('画好了，但未能读取生成的图片数据');
        d.close();
        await openReviewStep(blob, { seed: made?.seed ?? -1, v5Transparent: !!req.v5Transparent });
      } catch (err) {
        activeJobKey = '';
        if (d.live) paint();
        if (!err?.cancelled && !closed) ctx.notify(err?.message || '生成失败', { error: true });
      }
    });
  }

  async function openReviewStep(blob, { seed = -1, v5Transparent = false } = {}) {
    let img;
    try { img = await loadImage(win, blob); }
    catch (err) { ctx.notify(err?.message || '这张图打不开', { error: true }); return; }

    const d = ctx.dialog(
      `${target === 'item' ? '道具图标预览' : '透明立绘预览'} · ${name || ''}`,
      `<div class="jdraw-review">
        <button type="button" class="jdraw-preview-box" data-jd-act="edit" aria-label="点击放大进入抠图编辑器"><canvas></canvas></button>
        ${v5Transparent ? '' : `<div class="group pad">
          ${toggle('jd-cut', '去掉背景', true)}
          <div class="field"><span>去背景强度</span><input type="range" data-field="jd-strength" min="8" max="120" step="2" value="40" aria-label="去背景强度"></div>
        </div>`}
        <div class="jdraw-review-acts">
          ${v5Transparent ? '' : `<button type="button" class="secondary" data-jd-act="undo" disabled>${icon('undo')}撤回</button><button type="button" class="secondary" data-jd-act="redo" disabled>${icon('refresh')}重做</button>`}
          <button type="button" class="secondary" data-jd-act="edit">${icon('edit')}${v5Transparent ? '微调抠图' : '放大抠图'}</button>
          <button type="button" class="secondary" data-jd-act="download">${icon('download')}下载</button>
          <button type="button" class="secondary" data-jd-act="again">${icon('refresh')}重画</button>
          <button type="button" class="primary" data-jd-act="apply">${icon('check')}${v5Transparent ? '直接应用' : '应用到手账'}</button>
        </div>
      </div>`,
    );

    const canvas = d.body.querySelector('canvas');
    const history = cutoutHistory({ cut: !v5Transparent, strength: 40, taps: [] });
    let busy = Promise.resolve();
    let editor = null;
    let renderer = null;

    d.onClose(() => { editor?.close?.(); editor = null; });

    const paint = () => {
      const opts = history.value;
      busy = busy.catch(() => {}).then(() => (renderer ||= cutoutRenderer(img, canvas))(opts));
      busy.catch(err => ctx.notify(err?.message || '预览渲染失败', { error: true }));
      const undoBtn = d.body.querySelector('[data-jd-act=undo]');
      const redoBtn = d.body.querySelector('[data-jd-act=redo]');
      const cutInput = d.body.querySelector('[data-field=jd-cut]');
      const strInput = d.body.querySelector('[data-field=jd-strength]');
      if (undoBtn) undoBtn.disabled = !history.canUndo;
      if (redoBtn) redoBtn.disabled = !history.canRedo;
      if (cutInput) cutInput.checked = opts.cut;
      if (strInput) strInput.value = String(opts.strength);
      editor?.refresh?.();
      return busy;
    };

    const undo = () => { if (history.undo()) paint(); };
    const redo = () => { if (history.redo()) paint(); };
    const edit = value => { if (history.edit(value)) paint(); };
    const addTap = tap => edit({ ...history.value, taps: [...history.value.taps, tap] });
    const paintBack = (a, b, r) => {
      const g = canvas.getContext('2d');
      g.save();
      g.beginPath();
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      g.arc(a.x, a.y, r, angle + Math.PI / 2, angle - Math.PI / 2);
      g.arc(b.x, b.y, r, angle - Math.PI / 2, angle + Math.PI / 2);
      g.closePath();
      g.clip();
      g.drawImage(img, 0, 0);
      g.restore();
    };

    const download = async (targetDoc = doc) => {
      try {
        await busy;
        const png = await trimCanvasToPng(doc, canvas);
        await saveFile(targetDoc, png, `${name || target}.png`);
      } catch (err) {
        ctx.notify(err?.message || '下载失败', { error: true });
      }
    };

    paint();

    d.body.addEventListener('change', e => {
      if (e.target.dataset.field === 'jd-cut') edit({ ...history.value, cut: e.target.checked });
      if (e.target.dataset.field === 'jd-strength') edit({ ...history.value, strength: Number(e.target.value) });
    });

    d.body.addEventListener('click', async e => {
      const btnEl = e.target.closest('[data-jd-act]');
      if (!btnEl) return;
      const act = btnEl.dataset.jdAct;
      if (act === 'undo') { undo(); return; }
      if (act === 'redo') { redo(); return; }
      if (act === 'download') { btnEl.disabled = true; await download(); btnEl.disabled = false; return; }
      if (act === 'again') { d.close(); openPromptStep(); return; }
      if (act === 'edit') {
        try {
          await busy;
          if (!d.live || editor) return;
          editor = openCutoutEditor({
            doc,
            canvas,
            history,
            onUndo: undo,
            onRedo: redo,
            onDownload: download,
            onErase: addTap,
            onPaintMove: paintBack,
            onPaintCancel: paint,
            onPaint: ({ points, radius }) => addTap({
              path: points.map(p => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]),
              r: Math.round(radius * 10) / 10,
            }),
            onRestore: point => {
              addTap({ ...point, keep: true });
              busy.then(changed => {
                if (changed === 0) { history.undo(); paint(); ctx.notify('这里没有抠掉的地方'); }
              }, () => {});
            },
            onClose: () => { editor = null; },
          });
        } catch (err) {
          ctx.notify(err?.message || '无法打开抠图编辑器', { error: true });
        }
        return;
      }
      if (act === 'apply') {
        btnEl.disabled = true;
        try {
          await busy;
          const pngBlob = v5Transparent && !history.canUndo
            ? (await trimCanvasToPng(doc, canvas).catch(() => blob))
            : await trimCanvasToPng(doc, canvas);
          await onApply({ blob: pngBlob, seed, v5Transparent });
          if (d.live) d.close();
        } catch (err) {
          ctx.notify(err?.message || '应用失败', { error: true });
          btnEl.disabled = false;
        }
      }
    });
  }

  openPromptStep();
}

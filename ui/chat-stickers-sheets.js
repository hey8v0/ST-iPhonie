// Lazy-loaded sticker management and role-exclusive sticker sheets for ui/chat.js.
import {swipeRow, mountSwipeList} from './swipe-list.js';
import {esc, btn, field, input, textArea, groupTitle, copyText, menu} from './common.js';
import {icon} from './icons.js';
import {parseStickers, STICKER_MOODS, ROLE_STICKER_LIMIT, stickerName} from '../core/chat.js';

export function createStickerSheets(h) {
  const {ctx, api, ownKey, shown, stickerImg, paintStickers, bubbleURL, syncPanel, isPanelStickers} = h;
  const ownStickers = name => api.getState().chat.roleStickers?.[ownKey(name)] || [];
  const keepStickers = (name, list) => api.saveChatOptions({roleStickers: {[ownKey(name)]: list}});

  function nameStickers(names) {
    const all = () => api.getState().chat.stickers || [], fresh = names.map(n => all().find(s => s.name === n)).filter(Boolean);
    if (!fresh.length) return;
    const d = ctx.dialog('给表情包起名', `<p class="help-copy">对方按名字挑着发，写清楚是什么表情，比如「开心」「委屈巴巴」。</p>
      <div class="sticker-names">${fresh.map((s, i) => `<label class="sticker-name">${stickerImg(s)}<input type="text" data-sticker-name="${i}" value="${esc(s.name)}" maxlength="20" aria-label="第 ${i + 1} 个的名字"></label>`).join('')}</div>
      <div class="actions">${btn('sticker-names-save', '保存', 'primary')}</div>`);
    paintStickers(d.body);
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=sticker-names-save]')) return;
      const next = new Map(fresh.map((s, i) => [s.photoId, stickerName(d.body.querySelector(`[data-sticker-name="${i}"]`).value) || s.name]));
      const others = all().filter(s => !next.has(s.photoId)), taken = new Set(others.map(s => s.name)), renamed = [];
      for (const s of fresh) { let name = next.get(s.photoId), n = 2; while (taken.has(name)) name = stickerName(`${next.get(s.photoId)}${n++}`); taken.add(name); renamed.push({name, photoId: s.photoId}); }
      try { api.saveChatOptions({stickers: [...others, ...renamed]}); } catch (error) { ctx.notify(error.message, {error: true}); return; }
      d.close();
      if (isPanelStickers()) syncPanel();
      ctx.notify(`导入了 ${renamed.length} 个表情包`);
    });
  }

  function manageStickers() {
    const list = () => api.getState().chat.stickers || [];
    const removeAction = {key:'delete', icon:'trash', label:'删除', danger:true};
    const rows = () => list().slice().reverse().map(s => swipeRow(s.name,
      `<div class="sticker-row">${stickerImg(s)}<span><strong>${esc(s.name)}</strong><small>${esc(s.url || '从图片导入的，在相册「表情包」里')}</small></span></div>`,
      [removeAction], {label:s.name})).join('') || '<p class="hint">还没有表情包。</p>';
    const d = ctx.dialog('表情包', `<p class="help-copy">粘贴「名字+图片网址」，一个一行或用逗号隔开，比如：<br><code>开心https://…/a.gif, 委屈https://…/b.png</code><br>名字中间别有空格；同名的会换成新的。对方也会按名字从里面挑着发。</p>
      ${field('导入', textArea('sticker-text', '', 'rows="4" placeholder="开心https://example.com/happy.gif, 生气https://example.com/angry.png"'))}
      <div class="actions sticker-import-actions">${btn('sticker-import', icon('import') + '导入', 'primary')}${btn('sticker-copy', icon('copy') + '复制全部', 'secondary')}
        <label class="secondary file-button">${icon('image')}<span>从图片导入</span><input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple data-sticker-files hidden></label></div>
      ${groupTitle('已有', `<small data-sticker-count>${list().length}</small>`)}<div class="sticker-manage" data-sticker-list>${rows()}</div>
      <div class="actions">${btn('sticker-clear', icon('trash') + '清空表情包', 'danger')}</div>`);
    const stickerList = d.body.querySelector('[data-sticker-list]');
    const redraw = () => { stickerList.innerHTML = rows(); d.body.querySelector('[data-sticker-count]').textContent = list().length; paintStickers(d.body); if (isPanelStickers()) syncPanel(); };
    const remove = names => {
      const chosen = new Set(names);
      api.saveChatOptions({stickers: list().filter(s => !chosen.has(s.name))});
      redraw();
    };
    const swipe = mountSwipeList(stickerList, {ctx, bulk:[removeAction],
      onAction:async (_key, name) => {
        try {
          if (await ctx.confirm(`删除表情包「${name}」？`, '聊天里发过的还在。', {over: true}) && d.live) remove([name]);
        } catch (error) { ctx.notify(error.message, {error:true}); }
      },
      onBulk:async (_key, names) => {
        if (await ctx.confirm(`删除 ${names.length} 个表情包？`, '聊天里发过的还在。', {over:true}) && d.live) remove(names);
      }});
    d.onClose(() => swipe.dispose());
    paintStickers(d.body);
    d.body.addEventListener('change', e => {
      const box = e.target.closest('[data-sticker-files]'), files = [...(box?.files || [])];
      if (!files.length) return;
      box.value = '';
      (async () => {
        if (files.length > 60) ctx.notify('一次最多导入 60 张，先导入前 60 张');
        const taken = new Set(list().map(s => s.name)), made = [];
        for (const [i, file] of files.slice(0, 60).entries()) {
          let name = stickerName(file.name.replace(/\.[^.]+$/, '')) || '表情', n = 2;
          while (taken.has(name)) name = stickerName(`${name.replace(/\d+$/, '')}${n++}`);
          taken.add(name);
          const ext = /gif/.test(file.type) ? 'gif' : /png/.test(file.type) ? 'png' : /webp/.test(file.type) ? 'webp' : 'jpg';
          const photo = await api.addPhoto({name: `表情包-我-${Date.now()}${i ? '-' + i : ''}.${ext}`, blob: file});
          made.push({name, photoId: photo.id});
        }
        api.saveChatOptions({stickers: [...list(), ...made]});
        redraw();
        nameStickers(made.map(s => s.name));
      })().catch(error => ctx.notify(error.message, {error: true}));
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      e.preventDefault();
      (async () => {
        switch (b.dataset.action) {
          case 'sticker-import': {
            const box = d.body.querySelector('[data-field=sticker-text]'), found = parseStickers(box.value);
            if (!found.length) throw Error('没认出表情包：要写成「名字」紧跟「http 开头的图片网址」');
            const before = new Set(list().map(s => s.name));
            const fresh = found.filter(s => !before.has(s.name)).length;
            if (fresh < found.length && (!await ctx.confirm('覆盖同名表情包？', `已有的 ${found.length - fresh} 个同名表情包会换成这次导入的图片。`, {over: true}) || !d.live)) break;
            api.saveChatOptions({stickers: [...list(), ...found]});
            box.value = ''; redraw();
            ctx.notify(`导入了 ${found.length} 个表情包${found.length - fresh ? `（${found.length - fresh} 个同名的换成了新的）` : ''}`);
            break;
          }
          case 'sticker-copy': {
            const web = list().filter(s => s.url);
            if (!web.length) { ctx.notify(list().length ? '从图片导入的表情包在相册里，没有网址可以复制' : '还没有表情包'); break; }
            await copyText(ctx.win, web.map(s => s.name + s.url).join(',\n'));
            ctx.notify(web.length < list().length ? `已复制 ${web.length} 个（从图片导入的在相册里，没有网址）` : '已复制，可以发给别人导入');
            break;
          }
          case 'sticker-clear':
            if (!list().length || !await ctx.confirm('清空表情包？', `${list().length} 个表情包都会删除（聊天里发过的还在）。`, {over:true})) break;
            swipe.done();
            api.saveChatOptions({stickers: []}); redraw(); break;
        }
      })().catch(error => ctx.notify(error.message, {error: true}));
    });
  }

  function roleStickersSheet(name) {
    const draw = () => {
      const list = ownStickers(name);
      return (list.length ? `<div class="role-stickers">${list.map(s => `<button type="button" class="role-sticker" data-sticker="${esc(s.name)}" aria-label="${esc(s.name)}"><img data-chat-photo="${esc(s.photoId)}" alt="" draggable="false"><span>${esc(s.name)}</span></button>`).join('')}</div>`
        : `<p class="hint">还没有。画好或挑好以后，和${esc(shown(name))}聊天时 TA 会自己发这些。</p>`)
        + `<div class="actions">${btn('rs-draw', icon('paint') + '画一套', 'primary')}${btn('rs-album', icon('album') + '从相册加', 'secondary')}</div>`;
    };
    const d = ctx.dialog(`${shown(name)}的表情包`, draw());
    const paint = () => { for (const img of d.body.querySelectorAll('img[data-chat-photo]')) bubbleURL(img.dataset.chatPhoto).then(url => { if (url && img.isConnected) img.src = url; }).catch(() => {}); };
    paint();
    d.body.addEventListener('click', async e => {
      const tile = e.target.closest('[data-sticker]'), action = e.target.closest('[data-action]')?.dataset.action;
      try {
        if (action === 'rs-draw') { d.close(); await drawStickers(name); return; }
        if (action === 'rs-album') { d.close(); await stickerFromAlbum(name); return; }
        if (!tile) return;
        const s = ownStickers(name).find(x => x.name === tile.dataset.sticker);
        if (!s) return;
        const key = await menu(ctx, s.name, [{key: 'rename', icon: 'edit', label: '改名'}, {key: 'remove', icon: 'trash', label: '拿掉', danger: true}]);
        if (key === 'rename') await nameSticker(name, s.photoId, s.name);
        else {
          if (key === 'remove') { keepStickers(name, ownStickers(name).filter(x => x.name !== s.name)); ctx.notify('拿掉了，图片还在相册里'); }
          roleStickersSheet(name);
        }
      } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }

  async function drawStickers(name, draft = null) {
    if (api.drawReady && !api.drawReady()) { ctx.notify(api.drawMissing?.() || '还没有设置绘图引擎', {error: true}); return; }
    if (!api.drawRoleSticker) { ctx.notify('在酒馆里打开小手机时才能画', {error: true}); return; }
    const have = new Set(ownStickers(name).map(s => s.name)), chosen = new Set(draft?.list || STICKER_MOODS.map(m => m[0]).filter(m => !have.has(m)).slice(0, 6));
    const d = ctx.dialog(`给${shown(name)}画表情包`, `<div class="deco-row rs-moods">${STICKER_MOODS.map(([m]) => `<button type="button" class="status-chip" data-mood="${esc(m)}" aria-pressed="${chosen.has(m)}">${esc(m)}${have.has(m) ? '<small>已有</small>' : ''}</button>`).join('')}</div>
      ${field('画成什么样（选填）', input('rs-wish', draft?.wish || '', 'text', 'maxlength="100" placeholder="比如：Q版、简笔画、厚涂"'))}
      <p class="hint">按角色 App 里${esc(shown(name))}的外貌，用绘图引擎一张一张画。</p><div class="actions">${btn('rs-preview', '先试画一张', 'secondary', chosen.size ? '' : 'disabled')}${btn('rs-go', `开始画 ${chosen.size} 张`, 'primary', chosen.size ? '' : 'disabled')}</div>`);
    const go = d.body.querySelector('[data-action=rs-go]');
    const preview = d.body.querySelector('[data-action=rs-preview]');
    d.body.addEventListener('click', e => {
      const mood = e.target.closest('[data-mood]');
      if (mood) {
        if (chosen.has(mood.dataset.mood)) chosen.delete(mood.dataset.mood); else chosen.add(mood.dataset.mood);
        mood.setAttribute('aria-pressed', String(chosen.has(mood.dataset.mood)));
        go.disabled = preview.disabled = !chosen.size; go.textContent = `开始画 ${chosen.size} 张`;
        return;
      }
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (!['rs-preview','rs-go'].includes(action) || !chosen.size) return;
      const wish = d.body.querySelector('[data-field=rs-wish]').value.trim(), list = [...chosen];
      d.close();
      if (action === 'rs-preview') previewSticker(name, list, wish).catch(error => {
        ctx.notify(error.message, {error:true});
        drawStickers(name, {list,wish});
      });
      else drawBatch(name, list, wish);
    });
  }

  async function previewSticker(name, list, wish) {
    const [mood, ...rest] = list;
    const options = {name, mood, wish, preview:true};
    let sample;
    ctx.notify('在试画「' + mood + '」…');
    try { sample = await api.drawRoleSticker(options); }
    catch (error) {
      if (error.code !== 'PAID') throw error;
      const ask = api.paidPrompt();
      if (!await ctx.confirm(ask.title, ask.text + '\n这次先画 1 张。')) return drawStickers(name, {list,wish});
      sample = await api.drawRoleSticker({...options, allowPaid:true});
    }
    const url = await bubbleURL(sample.photoId);
    const d = ctx.dialog('试画 · ' + sample.name, (url ? '<img class="rs-preview-image" src="' + esc(url) + '" alt="' + esc(sample.name) + '">' : '')
      + '<div class="actions">'
      + btn('rs-edit','返回调整','secondary')
      + btn('rs-keep','仅保存试画','secondary')
      + (rest.length ? btn('rs-rest','继续画剩余 ' + rest.length + ' 张','primary') : '')
      + '</div>');
    d.body.addEventListener('click', event => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (!['rs-edit','rs-keep','rs-rest'].includes(action)) return;
      d.close();
      if (action === 'rs-edit') return drawStickers(name, {list,wish});
      const kept = ownStickers(name).filter(item => item.name !== sample.name);
      keepStickers(name, [...kept, sample]);
      if (action === 'rs-rest') return drawBatch(name, rest, wish, 1);
      roleStickersSheet(name);
    });
  }

  async function drawBatch(name, list, wish, kept = 0) {
    let allowPaid = false, done = 0;
    try {
      for (const m of list) {
        ctx.notify(`在画「${m}」（${done + 1}/${list.length}）…`);
        for (;;) {
          try { await api.drawRoleSticker({name, mood: m, wish, allowPaid}); break; }
          catch (error) {
            if (error.code !== 'PAID' || allowPaid) throw error;
            const ask = api.paidPrompt();
            if (!await ctx.confirm(ask.title, `${ask.text}\n这次画 ${list.length} 张。`)) { if (done || kept) roleStickersSheet(name); return; }
            allowPaid = true;
          }
        }
        done++;
      }
      ctx.notify(`画好了 ${done + kept} 张，${shown(name)}聊天时会自己发`);
      roleStickersSheet(name);
    } catch (error) {
      ctx.notify(done ? `画好了 ${done} 张，后面的没画成：${error.message}` : error.message, {error: true});
      if (done || kept) roleStickersSheet(name);
    }
  }

  async function stickerFromAlbum(name) {
    const {pickReplacement} = await import('./replacement-album.js');
    const id = await pickReplacement(ctx, api, {title:`选一张当${shown(name)}的表情包`, device:false});
    if (id) await nameSticker(name, id, '');
  }

  async function nameSticker(name, photoId, old) {
    const d = ctx.dialog(old ? '改名' : '起个名字', `${field('名字', input('rs-name', old, 'text', 'maxlength="20" placeholder="比如：开心、晚安、比心"'))}<p class="hint">聊天时模型按这个名字发它，写清楚是什么表情。</p><div class="actions">${btn('rs-save', '保存', 'primary')}</div>`);
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=rs-save]')) return;
      const label = stickerName(d.body.querySelector('[data-field=rs-name]').value);
      if (!label) { ctx.notify('写个名字', {error: true}); return; }
      const rest = ownStickers(name).filter(x => x.name !== old && x.name !== label);
      if (!old && rest.length >= ROLE_STICKER_LIMIT) { ctx.notify(`一个人最多 ${ROLE_STICKER_LIMIT} 个表情包`, {error: true}); return; }
      keepStickers(name, [...rest, {name: label, photoId}]);
      d.close();
      ctx.notify(old ? '改好了' : `加好了：「${label}」`);
      roleStickersSheet(name);
    });
  }

  return {manageStickers, roleStickersSheet, nameStickers};
}

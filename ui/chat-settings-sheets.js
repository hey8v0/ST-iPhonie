// Chat status, decorations, new chat/group, chat windows, voice-text, avatar & calls modal sheets extracted from ui/chat.js.
import { btn, esc, field, help, input, textArea, toggle } from './common.js';
import { icon } from './icons.js';
import { mountSwipeList, swipeRow } from './swipe-list.js';
import { PROFILE_STATUS } from '../core/chat.js';
import { chatWindows, currentDm, currentWindow, groupKey } from '../core/chats.js';
import { yuan } from '../core/wallet.js';
import { builtinAvatarById } from '../core/builtin-avatars.js';

export function createChatSettingsSheets({
  ctx,
  api,
  DECOS,
  getThreadId,
  resetToList,
  openContactsTab,
  profile,
  shown,
  avatar,
  avatarPicture,
  ownKey,
  preview,
  sheet,
  render,
  open,
  requestReply,
  forgetGroupAvatar,
  voiceText,
  decoChips,
  bubbleLook,
  bubblesMod,
  pickBackground,
}) {
  function statusSheet() {
    const draw = () => {
      const p = profile();
      return `<div class="deco-row">${Object.entries(PROFILE_STATUS).map(([k, l]) => `<button type="button" class="status-chip" data-action="me-set" data-key="status" data-value="${k}" aria-pressed="${p.status === k}"><i class="qq-dot" data-status="${k}"></i>${l}</button>`).join('')}</div>
      ${field('自定义状态', input('me-statusText', p.statusText, 'text', 'maxlength="20" placeholder="例如：摸鱼中、在听歌"'))}`;
    };
    const d = ctx.dialog('状态', draw());
    d.body.addEventListener('click', e => { const b = e.target.closest('[data-action=me-set]'); if (!b) return; api.saveChatOptions({ profile: { status: b.dataset.value } }); d.body.innerHTML = draw(); render(); });
    d.body.addEventListener('change', e => { if (e.target.dataset.field !== 'me-statusText') return; try { api.saveChatOptions({ profile: { statusText: e.target.value } }); render(); } catch (error) { ctx.notify(error.message, { error: true }); } });
  }

  function decoSheet(key) {
    const [label, list] = DECOS[key];
    const draw = () => { const p = profile(); return decoChips(key, list, p[key]) + (key === 'background' ? `<div class="actions">${btn('me-bg-photo', icon('image') + (p.backgroundPhoto ? '换一张照片当背景' : '用相册里的照片当背景'), 'secondary')}${p.backgroundPhoto ? btn('me-bg-clear', '不用照片', 'text-button') : ''}</div>` : ''); };
    const d = ctx.dialog(label, draw());
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      const action = b.dataset.action;
      try {
        if (action === 'me-set') { api.saveChatOptions({ profile: { [key]: b.dataset.value } }); d.body.innerHTML = draw(); render(); }
        if (action === 'me-buy') {
          const left = api.wallet().balance, price = Number(b.dataset.price);
          if (!await ctx.confirm(`买下「${b.dataset.name}」？`, `¥${price}，零钱还有 ¥${yuan(left)}。买下以后一直能用。`, {over: false})) return;
          api.buyDecoration(key, b.dataset.value); api.saveChatOptions({ profile: { [key]: b.dataset.value } });
          render(); ctx.notify('买下并换上了');
        }
        if (action === 'me-bg-photo') { d.close(); await pickBackground(); }
        if (action === 'me-custom') { d.close(); const { bubbleSetsSheet } = await bubblesMod(); bubbleSetsSheet(ctx, api, { look: bubbleLook(), changed: () => render() }); }
        if (action === 'me-bg-clear') { api.saveChatOptions({ profile: { backgroundPhoto: '' } }); d.body.innerHTML = draw(); render(); }
      } catch (error) { ctx.notify(error.message, { error: true }); }
    });
  }

  function newChat(group = false, watch = false) {
    const contacts = api.chatContacts();
    const defaultCrowd = group && contacts.length < 2;
    const d = ctx.dialog(watch ? '拉一个旁观群' : group ? '发起群聊' : '发起私聊', !group && !contacts.length
      ? `<p class="help-copy">还没有联系人。在角色 App 里新增角色，或者手动添加一个联系人。</p><div class="actions">${btn('manage-contacts', icon('add') + '添加联系人', 'primary')}</div>`
      : group
        ? `${contacts.length ? `<div class="pick-list">${contacts.map(c => `<label class="setting-row"><span>${avatar(c.name, c.engine, 28)}${esc(shown(c.name))}</span><input class="switch" type="checkbox" data-member="${esc(c.name)}" aria-label="拉 ${esc(c.name)} 进群"></label>`).join('')}</div>` : '<p class="hint">当前还没有联系人；打开下方「氛围大群」可直接创建班级、部门或路人背景群。</p>'}
        <div class="group pad">${toggle('group-crowd', '氛围大群', defaultCrowd, '允许未建卡的老师、班长、同学、同事等路人直接发言，可少于 2 位联系人甚至只填群名；不污染角色库。')}</div>
        ${field('群名', input('group-name', '', 'text', 'maxlength="40" placeholder="普通群可不填，氛围群请填群名"'))}
        ${field('群背景设定', textArea('group-scene', '', 'rows="2" maxlength="300" placeholder="可选，如：大一三班，有辅导员、班长和普通同学"'))}
        <div class="actions">${btn('create-group', icon('group') + '建群', 'primary')}</div>`
        : `<div class="pick-list">${contacts.map(c => `<button class="list-row" data-new-dm="${esc(c.name)}">${avatar(c.name, c.engine, 36)}<span><strong>${esc(shown(c.name))}</strong><small>${c.source === 'role' ? (c.voice ? '角色 · 能发语音' : '角色 · 只发文字') : '手动联系人'}</small></span>${icon('next')}</button>`).join('')}</div>`);
    d.body.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      ctx.win.Promise.resolve().then(async () => {
        if (b.dataset.newDm) {
          const existing = currentDm(await api.listThreads(), b.dataset.newDm);
          const t = existing || await api.createThread({ type: 'dm', members: [b.dataset.newDm] });
          d.close(); open(t.id);
        }
        if (b.dataset.action === 'create-group') {
          const members = [...d.body.querySelectorAll('[data-member]:checked')].map(x => x.dataset.member);
          const crowd = !!d.body.querySelector('[data-field=group-crowd]')?.checked;
          const scene = String(d.body.querySelector('[data-field=group-scene]')?.value || '').trim();
          const t = await api.createThread({ type: 'group', members, name: d.body.querySelector('[data-field=group-name]').value, ...(watch ? { watch: true } : {}), ...(crowd ? { crowd: true } : {}), ...(scene ? { scene } : {}) });
          d.close(); open(t.id);
          if (watch) requestReply(t.id);
        }
        if (b.dataset.action === 'manage-contacts') { d.close(); openContactsTab(); }
      }).catch(error => ctx.notify(error.message));
    });
  }

  async function windowsSheet(base) {
    const group = base.type === 'group', name = base.members[0];
    const d = ctx.dialog(group ? `「${base.name}」的聊天窗口` : `和${shown(name)}的聊天窗口`, '<p class="hint">正在读取……</p>', { add: '新开一个窗口' });
    let swipe = null;
    const paint = async () => {
      const list = chatWindows(await api.listThreads(), base);
      if (!d.live) return;
      const when = at => at ? new Date(at).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      d.body.innerHTML = `<div class="pick-list" data-window-list>${list.map((t, i) => swipeRow(t.id, `<div class="list-row">${icon(i === 0 ? 'check' : 'chat')}<span><strong>${esc(t.label || (t.last ? preview(t.last) : '空的窗口'))}</strong><small>${i === 0 ? '正在用 · ' : ''}${t.count} 条${t.last ? ' · ' + when(t.last.at) : ''}</small></span></div>`,
        [{ key: 'rename', label: '改名', icon: 'edit' }, { key: 'delete', label: '删除', icon: 'trash', danger: true }], { label: t.label || '' })).join('')}</div>`;
      swipe?.dispose();
      swipe = mountSwipeList(d.body.querySelector('[data-window-list]'), { ctx,
        onTap: id => run(async () => { d.close(); await api.updateThread(id, { open: true }); open(id); }),
        onAction: (key, id) => run(() => key === 'rename' ? rename(id) : drop(id)) });
    };
    const run = task => ctx.win.Promise.resolve().then(task).catch(error => ctx.notify(error.message, { error: true }));
    const rename = async id => {
      const t = (await api.listThreads()).find(x => x.id === id);
      const r = ctx.dialog('窗口的名字', `${field('名字', input('window-label', t?.label || '', 'text', 'maxlength="40" placeholder="比如：第二周目、平行世界"'))}<div class="actions">${btn('window-label-save', '保存', 'primary')}</div>`);
      r.body.addEventListener('click', async ev => { if (!ev.target.closest('[data-action=window-label-save]')) return; await api.updateThread(id, { label: r.body.querySelector('[data-field=window-label]').value }); r.close(); render(); windowsSheet(base); });
    };
    const drop = async id => {
      const last = chatWindows(await api.listThreads(), base).length <= 1;
      if (!await ctx.confirm(last && group ? '删除这个群聊？' : '删除这个聊天窗口？', last && group ? '这是群里最后一个窗口，删掉后这个群就没有了。' : '这个窗口里的聊天记录和记忆会删掉，别的窗口不受影响。', {over: false})) return windowsSheet(base);
      const wasOpen = id === getThreadId();
      await api.deleteThread(id);
      const next = currentWindow(await api.listThreads(), base);
      if (!next && group) forgetGroupAvatar(base);
      if (wasOpen) { if (next) open(next.id); else resetToList(); }
      else render();
      if (next) windowsSheet(base);
    };
    d.onClose(() => swipe?.dispose());
    d.overlay.addEventListener('click', e => {
      if (!e.target.closest('[data-sheet-add]')) return;
      run(async () => {
        d.close();
        const now = chatWindows(await api.listThreads(), base)[0] || base;
        const t = await api.createThread(group ? { type: 'group', members: now.members, name: now.name, windowOf: groupKey(base), ...(now.watch ? { watch: true } : {}), ...(now.crowd ? { crowd: true } : {}), ...(now.scene ? { scene: now.scene } : {}) } : { type: 'dm', members: [name] });
        open(t.id); ctx.notify('新开了一个聊天窗口');
      });
    });
    await paint();
  }

  function voiceTextSheet(options = {}) {
    const draw = () => {
      const o = voiceText();
      return `<p class="help-copy">语音消息平时只显示语音条，长按（电脑上右键）选「转文字」才显示文字。</p>
        <div class="field"><span>转文字显示</span><div class="segmented" style="margin:0">${[['translation', '中文译文'], ['original', '原文'], ['both', '原文和译文']].map(([k, l]) => `<button data-action="vt-mode" data-mode="${k}" aria-pressed="${o.mode === k}">${l}</button>`).join('')}</div></div>
        <div class="setting-row"><span>新旧语音都自动转文字</span><input class="switch" type="checkbox" data-field="vt-auto" aria-label="语音自动转文字" ${o.auto ? 'checked' : ''}></div>`;
    };
    const d = sheet('语音消息', `<div class="vt-body">${draw()}</div>`, {
      'vt-mode': b => { api.saveChatOptions({ voiceText: { mode: b.dataset.mode } }); d.body.querySelector('.vt-body').innerHTML = draw(); render(); },
    }, options);
    d.body.addEventListener('change', e => {
      if (!e.target.matches('[data-field=vt-auto]')) return;
      try { api.saveChatOptions({ voiceText: { auto: e.target.checked } }); render(); } catch (error) { ctx.notify(error.message); }
    });
  }

  function avatarState(key) {
    const chat = api.getState().chat || {};
    const chosen = chat.avatars?.[ownKey(key)];
    if (chosen?.kind === 'photo') return '用的是相册里的照片';
    if (chosen?.kind === 'builtin') {
      const item = builtinAvatarById(chosen.avatarId);
      return item ? `用的是内置头像 · ${item.name}` : '用的是内置头像';
    }
    if (chosen?.kind === 'text') return '只显示文字';
    if (avatarPicture(key)) return key === 'me' ? '用的是酒馆里当前人设的头像' : '用的是酒馆角色卡的头像';
    return chat.defaultAvatars !== false ? '用的是内置默认头像（点此更换）' : '只显示文字（酒馆里没有这个头像）';
  }

  async function avatarSheet(key, { title = '', reset = '用酒馆的头像', textLabel = '只显示文字' } = {}) {
    const who = key === 'me' ? '我' : key, store = ownKey(key);
    const cur = api.getState().chat.avatars?.[store];
    const { pickReplacement } = await import('./replacement-album.js');
    const selected = await pickReplacement(ctx, api, {
      title: title || `${who}的头像`, accept: 'image/*',
      selected: cur?.kind === 'photo' ? cur.photoId : '',
      selectedBuiltin: cur?.kind === 'builtin' ? cur.avatarId : '',
      builtinAvatars: true,
      actions: [{ value: 'tavern', label: reset }, { value: 'text', label: textLabel }],
    });
    if (!selected) return;
    let value;
    if (typeof selected === 'string') value = { kind: 'photo', photoId: selected };
    else if (selected.builtinId) value = { kind: 'builtin', avatarId: selected.builtinId };
    else if (selected.action) value = selected.action === 'text' ? { kind: 'text' } : null;
    else {
      if (!/^image\//.test(selected.type)) { ctx.notify('请选择图片文件'); return; }
      const photo = await api.addPhoto({ name: selected.name, blob: selected });
      value = { kind: 'photo', photoId: photo.id };
    }
    api.saveChatOptions({ avatars: { [store]: value } });
    ctx.notify('头像已换好');
  }

  function callsSheet(options = {}) {
    const o = () => api.getState().calls;
    const draw = () => `<div class="setting-row"><span>角色自己打来${help('角色可以给你打语音电话：接通后用 TA 的音色说话，你打字回。打开这里后，每隔几条正文回复，角色可能会自己打来；不打开时，聊天里角色偶尔也会直接打过来（聊天预设的「打电话」规则）。每句话都要调用一次模型并生成语音。')}</span><input class="switch" type="checkbox" data-field="call-auto" aria-label="角色自己打来" ${o().auto ? 'checked' : ''}></div>
      <div class="field"><span>每几条正文回复可能打来一次</span><input data-field="call-every" type="number" min="1" max="100" value="${o().every}"></div>
      <div class="field"><span>每天最多</span><input data-field="call-dailyMax" type="number" min="1" max="10" value="${o().dailyMax}"></div>
      <div class="field"><span>响铃多久算未接（秒）</span><input data-field="call-ring" type="number" min="15" max="60" value="${o().ring}"></div>
      <div class="setting-row"><span class="switch-label">通话声音像听筒${help('打开时，通话里的声音过一遍电话的窄频，像从听筒里传出来；关掉就是原本的声音，和语音缓存里的一样。')}</span><input class="switch" type="checkbox" data-field="call-effect" aria-label="通话声音像听筒" ${o().effect !== false ? 'checked' : ''}></div>`;
    const d = sheet('来电', `<div class="calls-body">${draw()}</div>`, {}, options);
    d.body.addEventListener('change', e => {
      const key = e.target.dataset.field?.replace(/^call-/, '');
      if (!key) return;
      try { api.saveCalls({ [key]: key === 'auto' || key === 'effect' ? e.target.checked : Number(e.target.value) }); d.body.querySelector('.calls-body').innerHTML = draw(); } catch (error) { ctx.notify(error.message); }
    });
  }

  return {
    statusSheet,
    decoSheet,
    newChat,
    windowsSheet,
    voiceTextSheet,
    avatarState,
    avatarSheet,
    callsSheet,
  };
}

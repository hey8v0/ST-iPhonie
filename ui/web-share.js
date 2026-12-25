// Share current webpage / video to a character or group chat, and configure character web search.
// Uses ST-iPhonie's native controls (field, input, textArea, select, toggle, segmented, dialog).
import {avatar, btn, esc, field, groupTitle, help, input, select, textArea, toggle} from './common.js';
import {icon} from './icons.js';
import {currentDm, currentWindow, groupKey} from '../core/chats.js';
import {normalizeWebPage, normalizeWebSearch, sanitizeShareUrl} from '../core/web-share.js';

const shareDrafts = new Map();

export function webSearchNote(chatSettings, threadId = '') {
  const ws = normalizeWebSearch(chatSettings?.webSearch);
  if (ws.mode === 'off') return '关';
  if (threadId && ws.disabledThreads.includes(threadId)) return '本窗口已关';
  const modeLabel = ws.mode === 'auto' ? '自主搜索' : '按需搜索';
  const srcLabel = ws.provider === 'auto' ? '免密钥' : ws.provider === 'brave' ? 'Brave' : ws.provider;
  return `${modeLabel} · ${srcLabel}`;
}

/** Opens the native-styled sheet to share a webpage or video card to a DM or group chat. */
export async function openShareWebSheet(ctx, pageInfo = {}) {
  const {api, win} = ctx;
  const cleanLink = sanitizeShareUrl(pageInfo.url || '');
  if (!cleanLink) {
    ctx.notify('当前页面没有可分享的公开网址', {error: true});
    return null;
  }

  const threads = await api.listThreads();
  const state = api.readState?.() || api.getState();
  const remarks = state.chat?.remarks || {};
  const shown = name => remarks[ctx.routeFor?.(name)?.ownKey || name] || name;
  const away = new Set(threads.filter(t => t.type === 'dm' && (t.friend?.by === 'me' || t.blocked)).map(t => t.members[0]));
  const recent = threads.filter(t => currentWindow(threads, t)?.id === t.id && !t.watch && !(t.type === 'dm' && away.has(t.members[0]))).slice(0, 16);
  const contacts = api.chatContacts().filter(c => !away.has(c.name) && !threads.some(t => t.type === 'dm' && t.members[0] === c.name));

  if (!recent.length && !contacts.length) {
    ctx.notify('还没有可发送的聊天窗口，请先在聊天 App 添加联系人', {error: true});
    return null;
  }

  const options = [
    ...recent.map(t => ['t:' + t.id, t.type === 'group' ? `群聊 · ${t.name}（${t.members.length}人）` : shown(t.members[0])]),
    ...contacts.map(c => ['c:' + c.name, `${shown(c.name)}（新聊天）`]),
  ];

  const draftKey = cleanLink;
  const savedDraft = shareDrafts.get(draftKey) || {};
  const isVideo = pageInfo.mediaKind === 'video' || !!pageInfo.media;
  const initialTarget = options.some(([k]) => k === savedDraft.target) ? savedDraft.target : options[0][0];
  let includeExcerpt = savedDraft.includeExcerpt !== false;
  let noteValue = savedDraft.note ?? '';
  let selectionValue = savedDraft.selection ?? (pageInfo.selection || '');
  let targetValue = initialTarget;
  let sent = false;

  const basePage = normalizeWebPage({
    url: cleanLink,
    title: pageInfo.title || '',
    site: pageInfo.site || '',
    author: pageInfo.author || '',
    summary: pageInfo.summary || '',
    text: pageInfo.plainText || pageInfo.text || '',
    captions: pageInfo.captions || '',
    coverUrl: pageInfo.cover || pageInfo.coverUrl || '',
    mediaKind: isVideo ? 'video' : (pageInfo.mediaKind || 'article'),
  });

  const excerptPreview = basePage.text || basePage.summary || '';
  const d = ctx.dialog(isVideo ? '分享视频给角色' : '分享网页给角色', `
    <div class="group pad">
      <div class="share-card web-card" style="width:100%;box-sizing:border-box;pointer-events:none">
        <span class="web-ico" aria-hidden="true">${icon(isVideo ? 'play' : 'browser')}</span>
        <span class="share-text">
          <span class="share-kind">${esc(basePage.site)}${isVideo ? ' · 视频' : ''}</span>
          <strong>${esc(basePage.title)}</strong>
          ${basePage.summary ? `<small>${esc(basePage.summary.slice(0, 110))}</small>` : `<small class="mono">${esc(basePage.url)}</small>`}
        </span>
      </div>
      ${field('发给谁', select('share-target', targetValue, options))}
      ${field('附言（可选）', textArea('share-note', noteValue, 'rows="2" maxlength="300" placeholder="想和 TA 聊点什么…"'))}
      ${selectionValue ? field('摘录片段', textArea('share-selection', selectionValue, 'rows="2" maxlength="600"')) : ''}
      ${excerptPreview ? toggle('share-excerpt', isVideo ? '附带视频简介与可用字幕' : '附带提取的网页正文摘要', includeExcerpt,
        isVideo
          ? '角色会收到视频标题、UP主/作者、简介与已获取的字幕，不会假装看完了整段视频画面。'
          : '开启后角色能读到提取出的网页正文内容，而不只是看个标题。') : ''}
      <details class="tool-fold">
        <summary>${icon('eye')}查看角色实际收到的内容</summary>
        <div>
          <p class="hint" style="margin:4px 0">网址：${esc(basePage.url)}</p>
          <p class="hint" style="margin:4px 0">${esc(excerptPreview ? excerptPreview.slice(0, 360) + (excerptPreview.length > 360 ? '…' : '') : '仅发送标题与网址链接（未提取到额外正文）。')}</p>
        </div>
      </details>
    </div>
    <div class="actions">
      ${btn('web-share-send', icon('send') + '发送到聊天', 'primary')}
    </div>`);

  const syncDraft = () => {
    targetValue = d.body.querySelector('[data-field=share-target]')?.value || targetValue;
    noteValue = d.body.querySelector('[data-field=share-note]')?.value || '';
    const selBox = d.body.querySelector('[data-field=share-selection]');
    if (selBox) selectionValue = selBox.value || '';
    const exBox = d.body.querySelector('[data-field=share-excerpt]');
    if (exBox) includeExcerpt = exBox.checked;
    if (!sent && (noteValue.trim() || selectionValue.trim())) {
      shareDrafts.set(draftKey, {target: targetValue, note: noteValue, selection: selectionValue, includeExcerpt});
    }
  };

  d.body.addEventListener('input', syncDraft);
  d.body.addEventListener('change', syncDraft);
  d.onClose?.(() => syncDraft());

  return new Promise(resolve => {
    let settled = false;
    const finish = val => { if (!settled) { settled = true; resolve(val); } };
    d.onClose?.(() => { if (!sent) finish(null); });

    d.body.addEventListener('click', async e => {
      const sendBtn = e.target.closest('[data-action=web-share-send]');
      if (!sendBtn) return;
      syncDraft();
      sendBtn.disabled = true;
      let coverId = '';
      try {
        if (basePage.coverUrl && api.webAsset) {
          const blob = await api.webAsset(basePage.coverUrl).catch(() => null);
          if (blob && blob.size > 0 && blob.size <= 3_000_000) {
            const added = await api.addPhoto({name: '分享网页封面-' + Date.now() + '.jpg', blob}).catch(() => null);
            if (added?.id) coverId = added.id;
          }
        }
        const payload = normalizeWebPage({
          ...basePage,
          summary: includeExcerpt ? basePage.summary : '',
          text: includeExcerpt ? basePage.text : '',
          captions: includeExcerpt ? basePage.captions : '',
          selection: selectionValue,
          note: noteValue,
          coverId,
          source: 'user',
        });
        const key = targetValue;
        const name = key.startsWith('c:') ? key.slice(2) : '';
        const thread = name
          ? currentDm(await api.listThreads(), name) || await api.createThread({type: 'dm', members: [name]})
          : threads.find(t => t.id === key.slice(2));
        if (!thread) throw Error('找不到目标聊天窗口');

        await api.appendChat(thread.id, [{from: 'me', kind: 'web', page: payload}], {read: true});
        sent = true;
        shareDrafts.delete(draftKey);
        d.close();
        const toLabel = thread.type === 'group' ? thread.name : shown(thread.members[0]);
        ctx.notify(`已分享给${toLabel}，点这里去聊聊`, {tap: () => ctx.openThread?.(thread.id)});
        finish(thread);
      } catch (error) {
        if (coverId) await api.deletePhoto?.(coverId).catch(() => {});
        sendBtn.disabled = false;
        ctx.notify(error.message, {error: true});
      }
    });
  });
}

/** Opens the character web-search configuration sheet (used from both 聊天设置 and 浏览器菜单). */
export function openWebSearchSettings(ctx, {threadId = '', threadName = '', over = false, onClose} = {}) {
  const {api} = ctx;
  const d = ctx.dialog('角色联网搜索', '', {over});
  if (onClose) d.onClose?.(onClose);

  const paint = () => {
    if (!d.live) return;
    const chat = api.getState().chat;
    const ws = normalizeWebSearch(chat.webSearch);
    const hasBrave = api.keyStatus('brave');
    const hint = hasBrave ? api.keyHint('brave') || '已保存' : '';
    const threadAllowed = threadId ? !ws.disabledThreads.includes(threadId) : true;

    const textPresets = Array.isArray(api.getState().text?.presets) ? api.getState().text.presets : [];
    d.body.innerHTML = `<div class="group pad">
      <div class="field">
        <span>联网模式${help('关闭：角色不联网搜索。\n\n按需搜索：只有你问起现实中的资料、教程、百科或近况时，角色才会联网查询。\n\n自主搜索：角色会根据聊天内容和自身设定主动判断是否查资料。\n\n搜索与你的私人浏览完全隔离，不会读取你的浏览记录或账号 Cookie。')}</span>
        <div class="segmented voice-modes">
          ${[['off', '关闭'], ['demand', '按需搜索'], ['auto', '自主搜索']].map(([k, label]) => `<button type="button" data-action="ws-mode" data-mode="${k}" aria-pressed="${ws.mode === k}">${label}</button>`).join('')}
        </div>
      </div>
      ${ws.mode !== 'off' && threadId ? toggle('ws-thread', `允许在「${threadName || '当前会话'}」中联网`, threadAllowed, '只控制当前这个聊天窗口；关掉后其他聊天不受影响。') : ''}
      ${ws.mode !== 'off' ? field('判断方式', select('ws-judge-mode', ws.judgeMode || 'inline', [
        ['inline', '随回复自动判断（省额度，推荐）'],
        ['preset', '单独用轻量模型先判断'],
      ]), '随回复自动判断：日常闲聊只发 1 次请求，不额外耗额度，只有真的要查资料时才搜索并回复。\n\n单独用轻量模型先判断：可指定一个便宜快速的文字模型预设先判断，超过 15 秒未返回会自动跳过，不卡住聊天。') : ''}
      ${ws.mode !== 'off' && ws.judgeMode === 'preset' ? field('判定模型', select('ws-judge-preset', ws.judgePresetId || '', [
        ['', '跟随当前文字模型'],
        ...textPresets.map(p => [p.id, `${p.name}${p.model ? `（${p.model}）` : ''}`]),
      ]), '从「引擎 → 文字模型」已保存的预设里选一个快且省的模型专门做联网判定；不会改变聊天主力模型。') : ''}
      ${ws.mode !== 'off' ? field('搜索方式', select('ws-provider', ws.provider, [
        ['auto', '内置浏览器免密钥搜索（推荐）'],
        ['tavily', '酒馆已配置的 Tavily'],
        ['serper', '酒馆已配置的 Serper'],
        ['zai', '酒馆已配置的智谱搜索'],
        ['brave', 'Brave Search API（需填密钥）'],
      ]), '默认走酒馆内置网页访问通道自动检索并阅读公开网页，无需填写任何 API 密钥。') : ''}
      ${ws.mode !== 'off' && ws.provider === 'brave' ? field(
        hasBrave ? `Brave 密钥（末尾 ${hint}）` : 'Brave Search API 密钥',
        `<div class="music-selfhost">${input('ws-brave-key', '', 'password', 'autocomplete="off" placeholder="粘贴 BSA... 密钥"')}${hasBrave ? btn('ws-clear-brave', '清除', 'secondary small') : btn('ws-save-brave', '保存', 'secondary small')}</div>`,
        '仅在选择 Brave 搜索时需要，密钥只保存在本机浏览器中。'
      ) : ''}
    </div>`;
  };

  paint();

  d.body.addEventListener('click', async e => {
    const modeBtn = e.target.closest('[data-action=ws-mode]');
    if (modeBtn) {
      const ws = normalizeWebSearch(api.getState().chat.webSearch);
      api.saveChatOptions({webSearch: {...ws, mode: modeBtn.dataset.mode}});
      paint();
      return;
    }
    if (e.target.closest('[data-action=ws-save-brave]')) {
      const val = d.body.querySelector('[data-field=ws-brave-key]')?.value.trim() || '';
      if (!val) { ctx.notify('请先粘贴 Brave 密钥', {error: true}); return; }
      try { api.setKey('brave', val); ctx.notify('Brave 密钥已保存'); paint(); }
      catch (err) { ctx.notify(err.message, {error: true}); }
      return;
    }
    if (e.target.closest('[data-action=ws-clear-brave]')) {
      if (!await ctx.confirm('清除 Brave 搜索密钥？', '以后使用 Brave 搜索时需要重新填写密钥。', {over: true}) || !d.live) return;
      api.clearKey('brave');
      ctx.notify('已清除 Brave 密钥');
      paint();
    }
  });

  d.body.addEventListener('change', e => {
    const key = e.target.dataset.field;
    if (!key) return;
    const ws = normalizeWebSearch(api.getState().chat.webSearch);
    if (key === 'ws-judge-mode') {
      api.saveChatOptions({webSearch: {...ws, judgeMode: e.target.value}});
      paint();
    } else if (key === 'ws-judge-preset') {
      api.saveChatOptions({webSearch: {...ws, judgePresetId: e.target.value}});
      paint();
    } else if (key === 'ws-provider') {
      const typedKey = d.body.querySelector('[data-field=ws-brave-key]')?.value.trim();
      if (typedKey) { try { api.setKey('brave', typedKey); } catch {} }
      api.saveChatOptions({webSearch: {...ws, provider: e.target.value}});
      paint();
    } else if (key === 'ws-thread' && threadId) {
      const disabled = new Set(ws.disabledThreads);
      if (e.target.checked) disabled.delete(threadId);
      else disabled.add(threadId);
      api.saveChatOptions({webSearch: {...ws, disabledThreads: [...disabled]}});
      paint();
    } else if (key === 'ws-brave-key') {
      const val = e.target.value.trim();
      if (val) {
        try { api.setKey('brave', val); ctx.notify('Brave 密钥已保存'); paint(); }
        catch (err) { ctx.notify(err.message, {error: true}); }
      }
    }
  });
}

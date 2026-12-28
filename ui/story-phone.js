// 正文联动手机 (its own module since 0.9.36): one sheet, opened from 设置 → 正文 and from the chat app's 聊天设置 — what
// happens on the phone in the story (messages, photos, money, presents, songs, calls, 朋友圈, group messages) really
// arrives on the phone, written by the story model at the end of its reply or, with 回复后单独配音 or 配图, in that
// request; besides, every so many replies someone may text first, and by the real time (按现实时间主动找你).
import {toggle, help, esc, btn, groupTitle, field, input} from './common.js';
import {popupSelect, bindPopupSelect} from './popup-select.js';
import {timeSyncMode} from '../core/chat.js';

const TIME_SYNC_OPTIONS = Object.freeze([
  ['off', '关闭'],
  ['story', '跟随剧情时间'],
  ['real', '跟随现实时间'],
]);

export const storyLinkNote = (s, threads = []) => `手机→正文：${threads.filter(t => t.story === true).length} 段一直带着 · 正文→手机：${s.chat.proactive?.on ? '开' : '关'}`;

export function storyLinkSheet(ctx, {onClose = () => {}, over = false, threadId = '', onPick = null} = {}) {
  const {api} = ctx;
  const d = ctx.dialog('正文和手机', '', {over});
  let threads = [], epoch = 0;
  const label = t => t.type === 'group' ? t.name : t.members?.[0] || t.name;
  const currentTimeMode = () => timeSyncMode(api.getState());
  const friendItems = () => {
    const live = api.storyFriendsStatus?.();
    if (live && Array.isArray(live.items)) return live.items;
    const names = new Set((api.chatContacts?.() || []).map(c => c.name));
    const now = Date.now(), lately = at => at > 0 && now - at < 2 * 86400000;
    const seen = new Set(), out = [];
    for (const t of threads) {
      if (t.type !== 'dm' || !t.members?.[0] || seen.has(t.members[0])) continue;
      const name = t.members[0];
      seen.add(name);
      if (names.size && !names.has(name)) continue;
      const by = t.friend?.by || '', blocked = !!t.blocked;
      const rawRefused = Math.max(t.friend?.refused || 0, t.blocked?.refused || 0);
      const refused = lately(rawRefused) ? rawRefused : 0;
      const accepted = !t.friend && !t.blocked && lately(t.befriended) ? t.befriended : 0;
      if (!by && !blocked && !refused && !accepted) continue;
      out.push({threadId: t.id, name, by, blocked, refused, reason: '', accepted});
    }
    return out;
  };
  const friendTag = item => item.blocked ? `已拉黑 ${item.name}`
    : item.by === 'me' ? `已删好友 ${item.name}`
    : item.by === 'them' ? `${item.name} 删了你`
    : item.accepted ? `刚加回 ${item.name}`
    : `刚拒绝 ${item.name} 的申请`;
  const refresh = async () => {
    const ticket = ++epoch;
    try { const next = await api.listThreads(); if (!d.live || ticket !== epoch) return; threads = next; paint(); }
    catch (error) { if (d.live) ctx.notify(error.message, {error: true}); }
  };
  const paint = () => {
    if (!d.live) return;
    const s = api.getState(), o = s.chat.proactive, after = (s.general.voiceEnabled !== false && s.general.voiceMode === 'separate') || (s.draw.enabled && s.draw.mode === 'separate');
    const mode = currentTimeMode(), syncFriends = s.chat.syncFriends !== false;
    const current = threads.find(t => t.id === threadId), waiting = api.chatPendingBring?.(), kept = threads.filter(t => t.story === true);
    const activeFriends = friendItems();
    const keep = (t, field, title) => toggle(field, title, t.story === true, field === 'story-keep' ? '每次写正文都带上这段聊天的记忆和还没整理的消息，会多占一些正文的字数。' : '');
    const friendsSummary = activeFriends.map(friendTag).join('、');
    const friendActions = activeFriends.map(item => {
      if (item.blocked && api.unblockContact) return btn('story-friend-unblock', `移出黑名单 · ${esc(item.name)}`, 'chip-button', `data-id="${esc(item.threadId)}" data-name="${esc(item.name)}"`);
      if (item.by === 'me' && !item.blocked && api.refriend) return btn('story-friend-refriend', `加回好友 · ${esc(item.name)}`, 'chip-button', `data-id="${esc(item.threadId)}" data-name="${esc(item.name)}"`);
      return '';
    }).filter(Boolean).join('');
    const bringRow = waiting
      ? `<div class="setting-row"><span class="row-text"><strong>待带进下一次正文</strong><small>和${esc(waiting.name)}的 ${waiting.count} 条等着带进下一次正文</small></span>${btn('bring-cancel', '取消', 'chip-button')}</div>`
      : kept.length
        ? ''
        : `<div class="setting-row"><span class="row-text"><strong>聊天带进正文</strong><small>在聊天顶上点「带进剧情」，可挑几条或一直带着</small></span></div>`;
    const keptRows = kept.map((t, i) => keep(t, `keep-${i}`, `一直带着 · ${esc(label(t))}`)).join('');
    const friendsInset = activeFriends.length
      ? `<div class="sp-inset"><div class="sp-inset-head"><span class="sp-inset-kicker">${syncFriends ? '已同步给正文' : '好友状态（未同步）'}</span>${friendActions ? `<span class="sp-inset-actions">${friendActions}</span>` : ''}</div><strong class="sp-inset-val">${esc(friendsSummary)}</strong>${syncFriends ? '' : '<small class="sp-inset-meta">已关闭同步，不会写入正文</small>'}</div>`
      : '';
    const storyTimeCard = mode === 'story' ? (() => {
      const info = api.storyClockInfo?.() || null;
      const sourceNote = info?.manual
        ? (info.locked ? '已固定 · 新楼层不会自动覆盖' : '手动设定 · 下条正文识别到新时间时自动换回')
        : `${info?.floor >= 0 ? `来自第 ${info.floor + 1} 楼` : '来自正文'}${info?.snippet && info.snippet !== info.time ? ` · 识别自「${esc(info.snippet)}」` : ''}`;
      return `<div class="sp-inset">
        <div class="sp-inset-head"><span class="sp-inset-kicker">当前剧情时间</span><span class="sp-inset-actions">${api.setManualStoryTime ? btn('story-time-set', info?.manual ? '修改时间' : '手动设定', 'chip-button') : ''}${info?.manual && api.setManualStoryTime ? btn('story-time-reset', '恢复自动', 'chip-button') : ''}</span></div>
        ${info?.time
          ? `<strong class="sp-inset-val">${esc(info.time)}</strong><small class="sp-inset-meta">${sourceNote}</small>`
          : '<small class="sp-inset-meta">暂未从最近正文里识别到剧情时间（可点右上角手动设定）</small>'}
      </div>`;
    })() : '';
    const dailyMaxField = `<div class="field"><span>每天最多${help('填 0 是不限。正文里发来的、单独问出来的和按现实时间来的都算，只算真的发来的，TA 决定不发的那次不算。到了上限，今天的正文就不再被告知可以用手机。')}</span><input data-field="p-dailyMax" type="number" min="0" max="99" value="${o.dailyMax}"></div>`;
    const proactiveFields = o.on
      ? `<p class="sp-note">${after ? '已启用「回复后单独配音 / 配图」：手机上的事会合并在那次请求里一起写，不改正文请求、也不多花一次请求。' : '正文模型写回复时顺手写在最后，不多花一次请求。开了「回复后单独配音 / 配图」后会改在单独请求里一起写。'}</p>`
        + (api.restoreLatestPhoneText ? `<div class="sp-inline-btn">${btn('restore-text', '补收最近一条手机消息', 'text-button')}</div>` : '')
        + `<div class="sp-pair">
        <div class="field"><span>每几条来找你${help('0：每条正文都可以顺手用手机联系你，发不发由正文自己决定（若预设格式严格导致正文从不顺手写标签，建议填 2～5）。设成几：每隔这么多条正文才有一次机会——这一条正文可以顺手发；没发的话，再单独问一个角色（优先是当前卡的角色）这时会不会主动找你，问一次用文字模型请求一次，人在跟前或觉得没理由就不发。其余几条正文不会被告知可以用手机，所以不会每轮都来消息（手动加的联系人也一样）。什么时候会发由聊天预设里「正文里主动发消息」这条规则决定。')}</span><input data-field="p-every" type="number" min="0" max="100" value="${o.every}"></div>
        ${dailyMaxField}
      </div>`
      : '';
    const realClockExtra = mode === 'real'
      ? toggle('p-clock', '按现实时间主动找你', o.clock, '酒馆页面开着的时候，角色会按现实的时间自己来消息：早上（7–10 点）、睡前（22 点以后）、很久没聊（6 个小时没有消息）各最多一次，凌晨 1–7 点不来。每次单独问一个角色（优先是当前卡的角色）这时会不会找你，一次用文字模型请求一次，TA 觉得没理由就不发；算进上面的「每天最多」。\n\n群里也会偶尔自己聊几句：10–23 点之间，两个小时没人说话的群（也包括你不在的旁观群），一天最多三次、隔三个小时以上，没话题就不聊。\n\n说什么在「预设 → 系统提示词 → 现实时间」的「主动找你」和「群里自己聊」几段里改。')
        + (o.clock && !o.on ? dailyMaxField : '')
      : '';
    d.body.innerHTML = (current ? groupTitle('这段聊天') + `<div class="group pad">${onPick ? `<div class="setting-row"><span>这一次 · 选几条${help('挑几条消息，原样带进下一次正文，用一次就没了。再选一次会替换掉之前选的。')}</span>${btn('bring-pick', '选几条', 'chip-button')}</div>` : ''}${keep(current, 'story-keep', '一直带着')}</div>` : '')
      + groupTitle('手机 → 正文')
      + `<div class="group pad">${bringRow}${keptRows}${toggle('sync-friends', '删好友 / 拉黑同步给正文', syncFriends, '打开后，当前剧情里的角色在手机上被删好友、拉黑或刚处理好友申请时，会自动把「【手机上的好友关系】」写进正文提示词，方便正文配合演冷战；如果只想在手机里收起联系人、不想影响正文，关掉这里即可。')}${friendsInset}</div>`
      + groupTitle('正文 → 手机')
      + `<div class="group pad">${toggle('p-on', '正文里的事发到手机', o.on, '打开后，正文里有人用手机联系你——发消息、发照片、转账、发红包、送礼物、分享歌曲、打电话，或者发了朋友圈、在群里说话——这些事会真的出现在小手机上：消息进聊天，电话会响，动态进朋友圈。正文里只留一行「📱 谁给你发了消息」。\n\n照片：能出图时会画出来；没开出图就是一张文字照片，写着拍到了什么，以后也能点「画出来」。\n\n只有角色 App 里的角色和手机里的联系人能发；群消息只发到已经有的群。什么时候发、怎么发，在预设 App 的聊天预设里改「正文里主动发消息」这条规则（用在「正文」）。')}${proactiveFields}</div>`
      + groupTitle('时间同步')
      + `<div class="group pad"><div class="field"><span>时间同步${help('控制发给模型的时间戳与聊天界面的时间显示。\n\n· 关闭（默认）：发给模型时不附日期时刻，仅保留先后顺序；聊天列表和聊天窗口按现实时间显示。\n· 跟随剧情时间：自动从剧情 App 或正文状态栏提取剧情内时间（如古风时辰、星历、第几天、现代日期等），发给模型以及聊天列表、聊天窗口时间线都会同步显示剧情时间；没提取到或旧消息无剧情时间时回退现实时间。\n· 跟随现实时间：给正文（酒馆发送时间）、私聊、群聊、电话、带进正文及记忆整理统一附上真实日期与时分，并告知现在时间与隔了多久。规则文字可在「预设 → 系统提示词 → 现实时间」修改。')}</span>${popupSelect('time-sync', mode, TIME_SYNC_OPTIONS, '时间同步')}</div>${storyTimeCard}${realClockExtra}</div>`;
  };
  const picker = bindPopupSelect(d.body, (key, value) => {
    if (key !== 'time-sync') return;
    try {
      const patch = {timeSync: value};
      if (value !== 'real' && api.getState().chat.proactive?.clock) patch.proactive = {clock: false};
      api.saveChatOptions(patch);
      api.savePromptRule('now', {...api.getState().promptRules?.now, enabled: value === 'real'});
      paint();
    } catch (error) { ctx.notify(error.message, {error: true}); paint(); }
  });
  paint();
  refresh();
  d.onClose(() => { picker.dispose(); Promise.resolve().then(onClose).catch(error => { if (d.live) ctx.notify(error.message, {error: true}); }); });
  d.body.addEventListener('click', async e => {
    const el = e.target.closest('[data-action]');
    const action = el?.dataset.action;
    try {
      if (action === 'story-time-set' && api.setManualStoryTime) {
        const curInfo = api.storyClockInfo?.() || null;
        const cur = curInfo?.time || '';
        const ed = ctx.dialog('手动设定剧情时间', `${field('当前剧情时间', input('manual-story-time', cur, 'text', 'maxlength="48" placeholder="例如：2026年5月1日 傍晚 / 永宁三年 戌时"'))}${toggle('manual-story-time-lock', '固定为手动时间', !!curInfo?.locked, '打开后，新楼层出来时不会自动覆盖这个时间；需要恢复自动识别时点「恢复自动」。')}<p class="hint" style="margin:4px 0 0">仅对当前聊天生效；不固定时，下一条正文里识别到新时间会自动换回正文识别结果。</p><div class="actions">${btn('manual-story-time-save', '保存', 'primary')}</div>`, { over: true });
        ed.body.addEventListener('click', ev => {
          if (!ev.target.closest('[data-action=manual-story-time-save]')) return;
          const val = ed.body.querySelector('[data-field=manual-story-time]')?.value.trim() || '';
          const locked = Boolean(ed.body.querySelector('[data-field=manual-story-time-lock]')?.checked);
          api.setManualStoryTime(val, {locked});
          ed.close();
          paint();
          ctx.notify(val ? (locked ? `已固定剧情时间：${val}` : `已暂定剧情时间：${val}`) : '已恢复自动识别剧情时间');
        });
      }
      if (action === 'story-time-reset' && api.setManualStoryTime) {
        api.setManualStoryTime('');
        paint();
        ctx.notify('已恢复自动识别剧情时间');
      }
      if (action === 'story-friend-refriend' && api.refriend && el?.dataset.id) {
        await api.refriend(el.dataset.id);
        ctx.notify(`已把 ${el.dataset.name || '对方'} 加回好友`);
        await refresh();
      }
      if (action === 'story-friend-unblock' && api.unblockContact && el?.dataset.id) {
        await api.unblockContact(el.dataset.id);
        ctx.notify(`已把 ${el.dataset.name || '对方'} 移出黑名单`);
        await refresh();
      }
      if (action === 'restore-text') {
        const button=e.target.closest('button');
        if(button.disabled) return;
        button.disabled=true; button.setAttribute('aria-busy','true');
        try {
          const n=await api.restoreLatestPhoneText();
          ctx.notify(n ? `已补收 ${n} 条手机消息` : '这条回复的手机消息都已在聊天里（或发送者不在联系人中）');
        } finally { button.disabled=false;button.removeAttribute('aria-busy'); }
      }
      if (action === 'bring-pick' && onPick) { d.close(); onPick(); }
      if (action === 'bring-cancel') { await api.chatCancelBring?.(); ctx.notify('已取消，这次不带聊天进正文'); await refresh(); }
    } catch (error) { ctx.notify(error.message, {error: true}); }
  });
  d.body.addEventListener('change', async e => {
    const field = e.target.dataset.field || '';
    try {
      if (field === 'sync-friends') {
        api.saveChatOptions({syncFriends: e.target.checked});
        paint();
      } else if (field === 'story-keep' || field.startsWith('keep-')) {
        const t = field === 'story-keep' ? threads.find(t => t.id === threadId) : threads.filter(t => t.story === true)[Number(field.slice(5))];
        if (t) await api.updateThread(t.id, {story: e.target.checked});
        await refresh();
      } else if (field.startsWith('p-')) {
        const key = field.slice(2);
        api.saveChatOptions({proactive: {[key]: key === 'on' || key === 'clock' ? e.target.checked : Number(e.target.value)}});
        paint();
      }
    } catch (error) { ctx.notify(error.message, {error: true}); paint(); }
  });
  return d;
}

export const storyPhoneSheet = storyLinkSheet;

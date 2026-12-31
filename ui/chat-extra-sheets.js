// Lazy-loaded settings, group, forwarding, long-image, call-log, letter, song, outfit and web sheets for ui/chat.js.
import {currentDm, chatWindows, currentWindow, groupKey, forwardLine, REACTIONS, FORWARD_LIMITS} from '../core/chats.js';
import {spaceOwnershipKey} from '../core/chat.js';
import {buildContactBrief} from '../core/contact-brief.js';
import {esc, btn, field, input, textArea, select, toggle, groupTitle, avatar, copyText} from './common.js';
import {songOf} from '../core/music.js';
import {icon} from './icons.js';
import {saveFile, shareFile, canShareFiles} from '../download.js';
import {chatLongImage} from './chat-shot.js';
import {callSummary} from '../core/call.js';
import {storyLinkNote} from './story-phone.js';
import {pickEmoji} from './emoji-picker.js';
import {remindLabel} from '../core/remind.js';
import {openWebSearchSettings, webSearchNote} from './web-share.js';

const LETTER_SPANS = Object.freeze({day: ['明天', 1], three: ['三天后', 3], week: ['一周后', 7]});

export function createExtraSheets(h) {
  const {
    ctx, api, v, sheet, value, shown, groupName, myName, myAvatar, ownKey, profile, voiceText, engine,
    threadAvatar, stamp, post, render, open, openDm, openProfile, pat, leaveToList, setSelecting, pickedMessages, chatTitle,
    messageMenu, voiceTextSheet, callsSheet, bringSheet, setPace, avatarSheet, bubbleURL,
    getThread, getThreadId, getMode, getKnownThreads, setSettingsPaint
  } = h;

  const groupHeadcount = t => t?.type === 'group' ? (Array.isArray(t.members) ? t.members.length : 0) + (!t.watch && !t.left ? 1 : 0) : 0;
  function localBriefOf(name) {
    const clean = String(name ?? '').trim();
    const s = api.getState?.() || {};
    const bios = s.chat?.bios || {};
    const key = ownKey ? ownKey(clean) : clean;
    const bio = String(bios[key] ?? bios[clean] ?? '').trim();
    const c = (api.chatContacts?.(true) || []).find(x => x.name === clean);
    const storyCards = (() => { try { return api.storySnapshot?.()?.facts?.cards || []; } catch { return []; } })();
    return buildContactBrief({name: clean, bio, persona: c?.persona || '', storyCards});
  }
  const readSpaceSig = () => `${ctx.spaceSeq?.() ?? 0}\u0001${spaceOwnershipKey(api.getState?.() || {}, api.phoneSpace?.() || {})}`;
  async function loadBriefs(names) {
    const list = [...new Set((Array.isArray(names) ? names : [names]).map(n => String(n ?? '').trim()).filter(Boolean))];
    if (!list.length) return {};
    if (typeof api.contactBriefs === 'function') {
      try {
        const res = await api.contactBriefs(list);
        if (res && typeof res === 'object') return res;
      } catch (err) {
        if (err?.code === 'STALE_CHAT_OWNER' || err?.cancelled) return null;
        /* fall back to local brief on non-ownership errors */
      }
    }
    return Object.fromEntries(list.map(n => [n, localBriefOf(n)]));
  }
  function personBriefSheet(name, {over = false, onBioSaved = null} = {}) {
    const clean = String(name ?? '').trim();
    if (!clean) return;
    const allContacts = api.chatContacts?.(true) || [];
    const c = allContacts.find(x => x.name === clean) || null;
    const base = getThread?.();
    const inGroup = base?.type === 'group';
    const key = ownKey ? ownKey(clean) : clean;
    let brief = localBriefOf(clean);
    let editingBio = false;
    let loading = typeof api.contactBriefs === 'function';

    const displayName = shown(clean);
    const nickInGroup = inGroup && base?.nicks?.[clean] ? base.nicks[clean] : '';
    const renderBody = () => {
      const tags = [
        c ? (c.source === 'role' ? '角色' : '手动联系人') : '群友',
        c?.voice ? '能发语音' : '',
        nickInGroup && nickInGroup !== clean ? `群昵称：${nickInGroup}` : '',
      ].filter(Boolean);
      const bioVal = brief.bio || '';
      const bioBlock = editingBio
        ? `<div class="brief-bio-edit"><input class="field-in" type="text" data-field="brief-bio" maxlength="160" value="${esc(bioVal)}" placeholder="例如：对方的特助、大学同学…"><div class="brief-bio-acts">${btn('brief-bio-cancel', '取消', 'secondary small')}${btn('brief-bio-save', '保存简介', 'primary small')}</div></div>`
        : `<div class="brief-bio-row"><div class="brief-bio-copy"><small>一句话简介</small><p>${esc(bioVal || brief.headline || '还没有简短介绍，点右侧写一句方便记住 TA')}</p></div>${btn('brief-bio-edit', icon('edit'), 'icon-button', 'aria-label="编辑一句话简介" title="编辑一句话简介"')}</div>`;
      const sections = [];
      if (brief.storySummary) {
        const lines = [
          ...(brief.storySummary.relations || []).map(r => `<p class="brief-line"><b>关系：</b>${esc(r)}</p>`),
          ...(brief.storySummary.fields || []).map(f => `<p class="brief-line"><b>${esc(f.label)}：</b>${esc(f.value)}</p>`),
        ].join('');
        if (lines) sections.push(`<section class="brief-sec"><h4>${icon('book')}<span>剧情档案</span></h4>${lines}</section>`);
      }
      if (brief.persona) {
        sections.push(`<section class="brief-sec"><h4>${icon('person')}<span>角色资料</span></h4><p class="brief-pre">${esc(brief.persona)}</p></section>`);
      } else if (brief.cardText) {
        sections.push(`<section class="brief-sec"><h4>${icon('person')}<span>角色卡设定</span></h4><p class="brief-pre">${esc(brief.cardText)}</p></section>`);
      }
      if (brief.loreEntries?.length) {
        sections.push(`<section class="brief-sec"><h4>${icon('layers')}<span>世界书相关条目</span></h4>${brief.loreEntries.map(item => `<div class="brief-lore-item"><div class="brief-lore-head"><strong>${esc(item.title)}</strong>${item.book ? `<small>${esc(item.book)}</small>` : ''}</div><p class="brief-pre">${esc(item.text)}</p></div>`).join('')}</section>`);
      }
      const emptyHint = !sections.length
        ? `<p class="hint" style="margin:6px 0 0">${loading ? '正在读取世界书与角色资料…' : '当前角色资料和世界书里暂未匹配到 TA 的详细介绍，可以在上方写一句简介备忘。'}</p>`
        : '';
      const acts = [
        base && !base.watch && !base.left && pat ? btn('brief-pat', icon('hand') + '拍一拍', 'secondary') : '',
        inGroup && c && openDm ? btn('brief-dm', icon('chat') + '发消息', 'primary') : '',
        c && openProfile ? btn('brief-profile', icon('person') + '资料页', 'secondary') : '',
      ].filter(Boolean).join('');
      return `<div class="brief-card">
        <div class="brief-head" data-engine="${c ? c.engine : (engine ? engine(clean) : 'none')}">
          ${avatar(clean, c ? c.engine : (engine ? engine(clean) : 'none'), 56)}
          <div class="brief-head-meta">
            <strong>${esc(displayName)}</strong>
            ${displayName !== clean ? `<small>原名：${esc(clean)}</small>` : ''}
            <div class="brief-tags">${tags.map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>
          </div>
        </div>
        <div class="brief-bio-box">${bioBlock}</div>
        ${sections.join('')}${emptyHint}
        ${acts ? `<div class="actions brief-acts">${acts}</div>` : ''}
      </div>`;
    };
    const d = ctx.dialog(displayName, renderBody(), over ? {over: true} : undefined);
    const startSpace = readSpaceSig();
    const repaint = () => { if (d.live) d.body.innerHTML = renderBody(); };
    if (loading) {
      loadBriefs([clean]).then(map => {
        loading = false;
        if (!d.live || readSpaceSig() !== startSpace) return;
        if (map && map[clean]) brief = map[clean];
        if (!editingBio) repaint();
      }).catch(() => { loading = false; if (d.live && readSpaceSig() === startSpace && !editingBio) repaint(); });
    }
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      const act = b.dataset.action;
      if (act === 'brief-bio-edit') {
        editingBio = true;
        repaint();
        d.body.querySelector('[data-field=brief-bio]')?.focus();
        return;
      }
      if (act === 'brief-bio-cancel') {
        editingBio = false;
        repaint();
        return;
      }
      if (act === 'brief-bio-save') {
        const nextBio = String(d.body.querySelector('[data-field=brief-bio]')?.value ?? '').trim();
        try {
          api.saveChatOptions({bios: {[key]: nextBio || null}});
          brief = {...brief, bio: nextBio, headline: nextBio || localBriefOf(clean).headline || brief.headline};
          editingBio = false;
          repaint();
          onBioSaved?.(clean, brief);
          ctx.notify(nextBio ? '一句话简介已保存' : '已清除自定义简介');
          render();
        } catch (error) { ctx.notify(error.message, {error: true}); }
        return;
      }
      if (act === 'brief-pat') { d.close(); pat?.(clean); return; }
      if (act === 'brief-dm') { d.close(); await openDm?.(clean); return; }
      if (act === 'brief-profile') { d.close(); openProfile?.(clean); return; }
    });
  }

  function groupRosterSheet() {
    const base = getThread?.();
    if (!base || base.type !== 'group') return;
    const members = Array.isArray(base.members) ? base.members : [];
    const inGroup = !base.watch && !base.left;
    const total = groupHeadcount(base);
    const briefs = Object.fromEntries(members.map(n => [n, localBriefOf(n)]));
    let loading = members.length > 0 && typeof api.contactBriefs === 'function';
    const subTag = base.watch ? '旁观 · 你不在群里' : base.left ? '已退群' : '含你在内';
    const renderBody = () => {
      const meRow = inGroup
        ? `<div class="list-row roster-row roster-me">${myAvatar ? myAvatar(40) : avatar(myName(), 'none', 40, 'me')}<span><strong>${esc(myName())}<span class="roster-me-pill">我</span></strong><small>${esc(profile?.()?.signature || '本群成员')}</small></span></div>`
        : '';
      const rows = members.map(n => {
        const b = briefs[n];
        const nick = base.nicks?.[n];
        const display = shown(n);
        const label = nick && nick !== display ? `${nick}（${display}）` : display;
        const line = b?.headline || (loading ? '读取简介中…' : '点开查看 TA 的简介');
        return `<button type="button" class="list-row roster-row" data-roster-member="${esc(n)}">${avatar(n, engine ? engine(n) : 'none', 40)}<span><strong>${esc(label)}</strong><small>${esc(line)}</small></span>${icon('next')}</button>`;
      }).join('');
      const emptyNote = !members.length && base.crowd
        ? '<p class="hint" style="margin:8px 4px">这是氛围大群，除你之外目前没有固定熟人成员，群里的路人角色也会直接发言。</p>'
        : '';
      return `<div class="roster-head"><span>${esc(base.name)}</span><small>共 ${total} 人 · ${subTag}</small></div>
        <div class="group">${meRow}${rows}</div>${emptyNote}
        <div class="actions" style="margin-top:12px">${btn('roster-settings', icon('sliders') + '群设置与成员管理', 'secondary')}</div>`;
    };
    const d = ctx.dialog(`本群成员（${total} 人）`, renderBody());
    const startSpace = readSpaceSig();
    const repaint = () => { if (d.live) d.body.innerHTML = renderBody(); };
    if (loading) {
      loadBriefs(members).then(map => {
        loading = false;
        if (!d.live || readSpaceSig() !== startSpace) return;
        if (map) Object.assign(briefs, map);
        repaint();
      }).catch(() => { loading = false; if (d.live && readSpaceSig() === startSpace) repaint(); });
    }
    d.body.addEventListener('click', e => {
      const mBtn = e.target.closest('[data-roster-member]');
      if (mBtn) {
        const who = mBtn.dataset.rosterMember;
        personBriefSheet(who, {
          over: true,
          onBioSaved: (savedName, nextBrief) => { briefs[savedName] = nextBrief; repaint(); },
        });
        return;
      }
      if (e.target.closest('[data-action=roster-settings]')) {
        d.close();
        groupSettingsSheet();
      }
    });
  }

  async function shareSong() {
    const playing = (() => { try { const t = api.musicStatus?.()?.track; return t?.title && t.from !== 'bgm' ? t : null; } catch { return null; } })();
    const mine = (await api.listSongs?.().catch(() => []) || []).filter(x => x.title).slice(0, 60);
    const name = s => s.artist ? `${s.title} - ${s.artist}` : s.title;
    const row = (s, note = '') => `<button type="button" class="list-row" data-action="song-pick" data-title="${esc(s.title)}" data-artist="${esc(s.artist || '')}">${icon('music')}<span><strong>${esc(s.title)}</strong><small>${esc([s.artist, note].filter(Boolean).join(' · '))}</small></span></button>`;
    const d = sheet('分享歌', `${field('歌', input('song', playing ? name(playing) : '', 'text', 'maxlength="200" placeholder="歌名 - 歌手，比如：晴天 - 周杰伦"'))}${field('想说的话', input('note', '', 'text', 'maxlength="200" placeholder="可以不写"'))}
      <div class="actions">${btn('song-send', icon('send') + '发送', 'primary')}</div>
      ${playing || mine.length ? `<div class="pick-list">${playing ? row(playing, '正在听') : ''}${mine.map(s => row(s)).join('')}</div>` : '<p class="hint">「音乐」里的歌单和正在听的歌会列在这里；也可以直接写歌名。</p>'}`, {
      'song-pick': b => { const box = d.body.querySelector('[data-field=song]'); box.value = name({title: b.dataset.title, artist: b.dataset.artist}); box.focus(); },
      'song-send': async () => {
        const song = songOf(value(d, 'song'));
        if (!song.title) throw Error('写一下歌名');
        const text = value(d, 'note');
        d.close();
        await post([{from: 'me', kind: 'song', song, ...(text ? {text} : {})}]);
      }
    });
  }

  function letterSheet() {
    const thread = getThread();
    if (thread?.type !== 'dm') return;
    const them = thread.members[0];
    let span = 'day';
    const d = sheet(`给${shown(them)}写信`, `<div class="letter-paper writing">${textArea('letter-text', '', `rows="10" maxlength="3000" placeholder="${esc(shown(them))}：\n\n……"`)}</div>
      <div class="field"><span>什么时候寄到</span><div class="segmented" role="group" aria-label="什么时候寄到">${Object.entries(LETTER_SPANS).map(([k, [label]]) => `<button type="button" data-letter-span="${k}" aria-pressed="${k === span}">${label}</button>`).join('')}</div></div>
      <div class="actions">${btn('letter-go', icon('mail') + '寄出', 'primary')}</div>`, {
      'letter-go': async () => {
        const text = value(d, 'letter-text');
        if (!text) { ctx.notify('先写点什么'); return; }
        d.close();
        await post([{from: 'me', kind: 'letter', letter: {text, arriveAt: Date.now() + LETTER_SPANS[span][1] * 86_400_000}}]);
        ctx.notify(`信寄出了，${LETTER_SPANS[span][0]}寄到。TA 收到会回信，回信也要过一阵才到。`);
      }
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-letter-span]');
      if (!b) return;
      span = b.dataset.letterSpan;
      for (const x of d.body.querySelectorAll('[data-letter-span]')) x.setAttribute('aria-pressed', String(x === b));
    });
  }

  async function letterView(m, {tid = getThreadId(), partner = getThread()?.members[0], over = false} = {}) {
    const l = m.letter || {}, mine = m.from === 'me', first = !mine && !l.opened;
    if (first) await api.updateChatMessage(tid, m.id, {letter: {opened: true}}).catch(() => {});
    const d = sheet(mine ? `寄给${shown(partner)}的信` : `${shown(m.from)}的来信`, `<div class="letter-paper${first ? ' unfolding' : ''}"><p class="lp-meta">${esc(new Date(m.at).toLocaleDateString('zh-CN'))}${mine ? (l.arriveAt > Date.now() ? ` 寄出 · ${esc(remindLabel(l.arriveAt))} 寄到` : ' 寄出 · 已送到') : ' 收到'}</p><div class="lp-text">${esc(l.text || '')}</div></div>
      ${tid === getThreadId() ? `<div class="actions">${btn('letter-menu', '消息选项', 'secondary')}</div>` : ''}`, {'letter-menu': () => { d.close(); messageMenu(m); }}, {over});
  }

  async function lettersSheet(name) {
    const threads = (await api.listThreads()).filter(t => t.type === 'dm' && t.members[0] === name), all = [];
    for (const t of threads) for (const m of (await api.getThread(t.id))?.messages || []) if (m.kind === 'letter') all.push({m, tid: t.id});
    all.sort((a, b) => b.m.at - a.m.at);
    const coming = threads.flatMap(t => t.post || []).sort((a, b) => a.arriveAt - b.arriveAt);
    const d = sheet(`和${shown(name)}的信`, (coming.length ? `<p class="hint letter-coming">${coming.map(c => `${esc(shown(name))}的回信在路上，${esc(remindLabel(c.arriveAt))} 寄到`).join('<br>')}</p>` : '')
      + (all.length ? `<div class="group">${all.map(({m, tid}) => `<button type="button" class="list-row" data-action="letter-read" data-tid="${esc(tid)}" data-mid="${esc(m.id)}">${icon('mail')}<span><strong>${m.from === 'me' ? '寄出' : '收到'} · ${esc(stamp(m.at))}</strong><small>${esc(String(m.letter.text).replace(/\s+/g, ' ').slice(0, 30))}</small></span>${icon('next')}</button>`).join('')}</div>`
        : `<p class="hint">还没有和 TA 通过信。在和 TA 的私聊里点「＋ → 写信」。</p>`), {
      'letter-read': async b => { const x = all.find(a => a.m.id === b.dataset.mid); if (x) await letterView(x.m, {tid: x.tid, partner: name, over: true}); }
    });
  }

  function outfitSheet(m) {
    const o = m.outfit || {}, owner = String(o.owner || '').replace(/^role:/, '');
    const d = sheet(o.name || '穿搭', `${o.photoId ? '<img class="outfit-photo" alt="">' : ''}<p class="help-copy">${esc(o.text || '')}</p>${o.owner && o.owner !== 'me' ? `<p class="hint">给${esc(shown(owner))}搭的</p>` : ''}
      <div class="actions">${btn('outfit-menu', '消息选项', 'secondary')}</div>`, {'outfit-menu': () => { d.close(); messageMenu(m); }});
    if (o.photoId) bubbleURL(o.photoId).then(url => { const img = d.body.querySelector('.outfit-photo'); if (img && url) img.src = url; }).catch(() => {});
  }

  function webSheet(m) {
    const p = m.page || {}, isVideo = p.mediaKind === 'video', pic = p.coverId || p.screenshotId || '';
    const d = sheet(p.title || (isVideo ? '视频分享' : '网页分享'), `${pic ? '<img class="outfit-photo" alt="">' : ''}
      ${p.summary ? `<p class="help-copy">${esc(p.summary)}</p>` : ''}
      ${p.selection ? `<p class="hint">摘录：「${esc(p.selection)}」</p>` : ''}
      <p class="hint" style="word-break:break-all">${esc(p.url || '')}</p>
      <div class="pick-list">
        ${p.url && ctx.openBrowser ? `<button type="button" class="list-row" data-action="web-in-phone">${icon('browser')}<span><strong>在小手机浏览器打开</strong><small>${esc(p.site || '直接阅读或播放')}</small></span>${icon('next')}</button>` : ''}
        ${p.url ? `<button type="button" class="list-row" data-action="web-copy">${icon('copy')}<span><strong>复制链接</strong></span></button>` : ''}
        ${p.url ? `<a class="list-row" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${icon('share')}<span><strong>外部浏览器打开</strong></span>${icon('next')}</a>` : ''}
        <button type="button" class="list-row" data-action="web-menu">${icon('more')}<span><strong>消息选项</strong><small>回应、引用、编辑附言、转发、删除</small></span>${icon('next')}</button>
      </div>`, {
      'web-in-phone': () => { d.close(); ctx.openBrowser?.(p.url, p.title); },
      'web-copy': async () => { d.close(); ctx.notify(await copyText(ctx.win, p.url) ? '链接已复制' : '这个浏览器不让复制，可以手动复制'); },
      'web-menu': () => { d.close(); messageMenu(m); }
    });
    if (pic) bubbleURL(pic).then(url => { const img = d.body.querySelector('.outfit-photo'); if (img && url) img.src = url; }).catch(() => {});
  }

  async function forwardPicked() {
    const thread = getThread(), threadId = getThreadId();
    const snapshot = pickedMessages();
    if (!snapshot) return;
    const {picked, valid} = snapshot;
    if (picked.length > FORWARD_LIMITS.items) return ctx.notify(`每次最多转发 ${FORWARD_LIMITS.items} 条，请分批选择`);
    const threads = await api.listThreads(), away = new Set(threads.filter(t => t.type === 'dm' && (t.friend?.by === 'me' || t.blocked)).map(t => t.members[0]));
    if (!valid()) return;
    const recent = threads.filter(t => t.id !== threadId && currentWindow(threads, t)?.id === t.id && !(t.type === 'dm' && away.has(t.members[0])));
    const others = api.chatContacts().filter(c => !away.has(c.name) && !threads.some(t => t.type === 'dm' && t.members[0] === c.name));
    const row = (key, face, name, sub) => `<button type="button" class="list-row" data-forward="${esc(key)}">${face}<span><strong>${esc(name)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</span></button>`;
    const d = ctx.dialog(`转发 ${picked.length} 条消息`, (recent.length ? groupTitle('最近聊天') + `<div class="group">${recent.map(t => row('t:' + t.id, threadAvatar(t, 38), t.type === 'group' ? t.name : shown(t.members[0]), t.type === 'group' ? `${groupHeadcount(t)} 人的群` : '')).join('')}</div>` : '')
      + (others.length ? groupTitle('联系人') + `<div class="group">${others.map(c => row('c:' + c.name, avatar(c.name, c.engine, 38), shown(c.name), '')).join('')}</div>` : '')
      + (recent.length || others.length ? '' : '<p class="hint">还没有别的聊天可以转发。</p>'));
    d.body.addEventListener('click', async e => {
      const key = e.target.closest('[data-forward]')?.dataset.forward;
      if (!key || !valid()) return;
      d.close();
      try {
        const name = key.startsWith('c:') ? key.slice(2) : '';
        let to = name ? currentDm(await api.listThreads(), name) : threads.find(t => t.id === key.slice(2));
        if (!valid() || (!to && !name)) return;
        const toName = name ? shown(name) : to.type === 'group' ? to.name : shown(to.members[0]);
        if (!await ctx.confirm(`转发给${toName}？`, `${picked.length} 条消息会作为一条聊天记录发过去，${to?.type === 'group' ? '群里的人' : 'TA'}能看到里面写了什么。`, {over: true}) || !valid()) return;
        if (!to) to = await api.createThread({type: 'dm', members: [name]});
        if (!to || !valid()) return;
        const items = picked.map(m => ({from: m.from === 'me' ? myName() : shown(m.from), text: forwardLine(m)})).filter(i => i.text.trim());
        await api.appendChat(to.id, [{from: 'me', kind: 'forward', title: `${chatTitle(thread)}的聊天记录`, items}], {read: true});
        if (!valid()) return;
        setSelecting(null);
        render();
        ctx.notify(`转发给了${toName}，点这里去看看`, {tap: () => open(to.id)});
      } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }

  function forwardSheet(m) {
    const d = sheet(m.title, `<div class="fwd-record">${(m.items || []).map(i => `<div class="fwd-item"><strong>${esc(i.from)}</strong><p>${esc(i.text)}</p></div>`).join('')}</div>
      <div class="actions">${btn('fwd-menu', '消息选项', 'secondary')}</div>`, {'fwd-menu': () => { d.close(); messageMenu(m); }});
  }

  async function longImage() {
    const thread = getThread();
    const snapshot = pickedMessages();
    if (!snapshot) return;
    ctx.notify(`正在拼 ${snapshot.picked.length} 条消息的长图……`);
    await new Promise(resolve => ctx.win.requestAnimationFrame(() => ctx.win.setTimeout(resolve, 0)));
    if (!snapshot.valid()) return;
    const rows = [...v.root.querySelectorAll('.msgs > .msg[data-picked]')];
    if (rows.length !== snapshot.picked.length || rows.some((row, i) => row.dataset.mid !== snapshot.picked[i].id)) {
      return ctx.notify('部分消息还没显示，暂时无法生成完整长图', {error: true});
    }
    const blob = await chatLongImage(ctx.doc, {thread: v.root.querySelector('.chat-thread'), rows, title: chatTitle(thread)});
    if (!snapshot.valid()) return;
    setSelecting(null);
    render();
    const url = ctx.win.URL.createObjectURL(blob), stampDate = new Date(), pad = n => String(n).padStart(2, '0');
    const name = `聊天长图-${stampDate.getFullYear()}${pad(stampDate.getMonth() + 1)}${pad(stampDate.getDate())}-${pad(stampDate.getHours())}${pad(stampDate.getMinutes())}${pad(stampDate.getSeconds())}.png`;
    const d = sheet('聊天长图', `<div class="shot-view"><img src="${esc(url)}" alt="聊天长图"></div>
      <div class="actions">${btn('shot-album', icon('album') + '存到相册', 'primary')}${canShareFiles(ctx.win) ? btn('shot-share', icon('share') + '分享', 'secondary') : btn('shot-save', icon('download') + '下载', 'secondary')}</div>`, {
      'shot-album': async () => { await api.addPhoto({name, blob}); d.close(); ctx.notify('存到相册了'); },
      'shot-share': async () => { await shareFile(ctx.doc, blob, name); },
      'shot-save': async () => { ctx.notify('已下载 ' + await saveFile(ctx.doc, blob, name)); }
    });
    d.onClose(() => ctx.win.URL.revokeObjectURL(url));
  }

  function reactionsSheet(done = () => {}) {
    const d = sheet('常用回应', '', {
      'qr-drop': async b => { const list = (api.getState().chat.quickReactions || REACTIONS).filter(e => e !== b.dataset.emoji); api.saveChatOptions({quickReactions: list.length ? list : REACTIONS}); paint(); },
      'qr-add': async () => {
        const emoji = await pickEmoji(ctx, {title: '加一个常用回应', over: true});
        if (!emoji) return;
        const list = (api.getState().chat.quickReactions || REACTIONS).filter(e => e !== emoji);
        if (list.length >= 6) { ctx.notify('最多 6 个：先点掉一个'); return; }
        api.saveChatOptions({quickReactions: [...list, emoji]}); paint();
      },
      'qr-reset': async () => {
        if (!await ctx.confirm('恢复默认回应？', '你选过的常用回应会换成默认的 6 个。', {over: true}) || !d.live) return;
        api.saveChatOptions({quickReactions: [...REACTIONS]}); paint();
      }
    }, {over: true});
    function paint() {
      if (!d.live) return;
      const list = api.getState().chat.quickReactions || REACTIONS;
      d.body.innerHTML = `<p class="hint" data-keep-hint>长按消息时最先看到的 6 个回应。点一个去掉，点「＋」从全部表情里挑。</p>
        <div class="react-row qr-row">${list.map(e => `<button type="button" data-action="qr-drop" data-emoji="${esc(e)}" aria-label="去掉 ${esc(e)}">${esc(e)}</button>`).join('')}${list.length < 6 ? `<button type="button" class="react-more" data-action="qr-add" aria-label="加一个">${icon('add')}</button>` : ''}</div>
        <div class="actions">${btn('qr-reset', '恢复默认', 'text-button')}</div>`;
    }
    paint();
    d.onClose(() => done());
  }

  function patSuffixSheet(done = () => {}, options = {}) {
    const now = profile().patSuffix || '';
    const d = sheet('拍一拍后缀', `${field('后缀', input('pat-suffix', now, 'text', 'maxlength="20" placeholder="比如：的小脑袋"'))}<p class="hint" data-pat-preview>${esc(`凛拍了拍你${now || '的小脑袋'}`)}</p><div class="actions">${btn('pat-suffix-save', '保存', 'primary')}</div>`, {
      'pat-suffix-save': () => { api.saveChatOptions({profile: {patSuffix: value(d, 'pat-suffix')}}); d.close(); ctx.notify('拍一拍后缀存好了'); done(); }
    }, options);
    d.body.addEventListener('input', e => { if (e.target.dataset.field === 'pat-suffix') d.body.querySelector('[data-pat-preview]').textContent = `凛拍了拍你${e.target.value.trim() || '的小脑袋'}`; });
  }

  function chatSettingsSheet() {
    const mode = getMode(), thread = getThread(), threadId = getThreadId();
    const row = (action, glyph, title, sub) => `<button type="button" class="list-row" data-action="${action}">${icon(glyph)}<span><strong>${title}</strong><small>${esc(sub)}</small></span>${icon('next')}</button>`;
    const curId = mode === 'thread' ? threadId : '', curName = mode === 'thread' && thread ? (thread.type === 'group' ? thread.name : shown(thread.members[0] || thread.name)) : '';
    const d = sheet('聊天设置', '', {
      'cs-voice': () => voiceTextSheet({over: true}),
      'cs-calls': () => callsSheet({over: true}),
      'cs-web': () => openWebSearchSettings(ctx, {threadId: curId, threadName: curName, over: true, onClose: () => paint()}),
      'cs-phone': () => bringSheet({onClose: () => { paint(); return render(); }, over: true, beforePick: () => d.close()}),
      'cs-pat': () => patSuffixSheet(() => paint(), {over: true}),
      'cs-reacts': () => reactionsSheet(() => paint()),
      'cs-presets': () => { d.close(); ctx.open('presets'); ctx.showPresetKind?.('chat'); }
    });
    let switches, subtitles;
    function paint() {
      if (!d.live) return;
      const s = api.getState(), c = s.chat, vt = voiceText();
      const checks = {'cs-auto': c.autoReply === true, 'cs-pace': c.pace !== false, 'cs-reading': c.withCoReading === true, 'cs-life': c.withLifeMemory !== false, 'cs-default-avatars': c.defaultAvatars !== false};
      const items = [
        ['cs-voice', 'book', '语音消息', `${{translation: '显示译文', original: '显示原文', both: '原文和译文'}[vt.mode] || '显示译文'}${vt.auto ? ' · 自动转文字' : ''}`],
        ['cs-calls', 'phone', '来电', s.calls?.auto ? '角色会自己打来' : '角色不会自己打来'],
        ['cs-web', 'browser', '角色联网搜索', webSearchNote(c, curId)],
        ['cs-phone', 'chat', '正文和手机', storyLinkNote(s, getKnownThreads())],
        ['cs-reacts', 'smile', '常用回应', (c.quickReactions || REACTIONS).join(' ')],
        ['cs-pat', 'hand', '拍一拍后缀', profile().patSuffix ? `拍了拍你${profile().patSuffix}` : '还没有'],
        ['cs-presets', 'edit', '聊天预设', '怎么回消息、朋友圈怎么发、电话里怎么说'],
      ];
      if (!switches) {
        d.body.innerHTML = groupTitle('回复') + `<div class="group pad">${toggle('cs-auto', '自动回复', checks['cs-auto'], '打开后，你发完消息停下几秒，对方会自己回，不用点右下角的气泡；连着发好几条也行，你停下来才回。想马上让 TA 回，照样点气泡。每次回复是一次文字模型请求。')}${toggle('cs-pace', '逐条显示回复', checks['cs-pace'], '对方的消息像真人打字一样一条条出来；关掉就一次全显示。')}${toggle('cs-reading', '私聊参考共读对话', checks['cs-reading'], '开启后，角色回复私聊时，可以参考你们最近一起看书时聊过的内容。')}${toggle('cs-life', '跨 App 共同生活记忆', checks['cs-life'], '本地自动记住你们在手机里的共同生活（私聊下棋输赢、衣柜换装、书架共读、一起听歌看视频、日历邀约与小游戏新纪录），不额外消耗对话接口，并严格遵守知情范围，只在聊天、通话、朋友圈和查手机里自然提起，不会串卡也不会泄密。')}${toggle('cs-default-avatars', '默认通用头像', checks['cs-default-avatars'], '没有酒馆头像的群聊、配角、氛围群路人、论坛网友和查手机联系人，自动分配固定且尽量不重样的内置头像；关闭后恢复首字圆圈与成员拼图。')}</div>`
          + groupTitle('更多') + '<div class="group">' + items.map(args => row(...args)).join('') + '</div>';
        switches = new Map(Array.from(d.body.querySelectorAll('input[data-field]'), el=>[el.dataset.field, el]));
        subtitles = new Map(Array.from(d.body.querySelectorAll('button[data-action]'), el=>[el.dataset.action, el.querySelector('small')]));
        return;
      }
      for (const [key,on] of Object.entries(checks)) {
        const control = switches.get(key);
        if (control.checked !== on) control.checked = on;
      }
      for (const [key,,,label] of items) {
        const subtitle = subtitles.get(key);
        if (subtitle.textContent !== label) subtitle.textContent = label;
      }
    }
    paint();
    d.body.addEventListener('change', e => {
      const key = e.target.dataset.field;
      try {
        if (key === 'cs-auto') api.saveChatOptions({autoReply: e.target.checked});
        if (key === 'cs-pace') setPace(e.target.checked);
        if (key === 'cs-reading') api.saveChatOptions({withCoReading: e.target.checked});
        if (key === 'cs-life') api.saveChatOptions({withLifeMemory: e.target.checked});
        if (key === 'cs-default-avatars') api.saveChatOptions({defaultAvatars: e.target.checked});
      } catch (error) { ctx.notify(error.message, {error: true}); }
      paint();
    });
    setSettingsPaint(paint);
    d.onClose?.(() => setSettingsPaint(null, paint));
  }

  function groupMembersSheet(base, action) {
    if (base.watch) return;
    const names = action === 'invite' ? api.chatContacts().map(c => c.name).filter(n => !base.members.includes(n)) : base.members;
    const title = {invite: '邀请好友进群', remove: '移出群成员', silence: '禁言'}[action];
    const d = sheet(title, `<div class="pick-list">${names.map(n => `<label class="setting-row"><span>${esc(shown(n))}</span><input class="switch" type="checkbox" data-member="${esc(n)}" aria-label="选择 ${esc(n)}"></label>`).join('') || `<p class="hint">${action === 'invite' ? '已有联系人都在这个群里了' : '群里还没有可管理的成员'}</p>`}</div>`
      + (action === 'invite' ? field('或直接输入新人名字（可选）', input('invite-new-names', '', 'text', 'maxlength="120" placeholder="例如：林深、小陈（顿号或逗号隔开，会自动加为联系人）"')) : '')
      + (action === 'silence' ? field('时长', select('mute-duration', 600000, [[600000, '10 分钟'], [3600000, '1 小时'], [43200000, '12 小时'], [86400000, '1 天'], [0, '解除']])) : '')
      + `<div class="actions">${btn('manage-save', '确定', 'primary')}</div>`, {
      'manage-save': async () => {
        const picked = [...d.body.querySelectorAll('[data-member]:checked')].map(e => e.dataset.member);
        const newNames = action === 'invite'
          ? String(d.body.querySelector('[data-field=invite-new-names]')?.value || '').split(/[、,，;；\n]+/).map(s => s.trim().slice(0, 40)).filter(Boolean)
          : [];
        const existingSet = new Set(api.chatContacts().map(c => c.name));
        if (action === 'invite' && newNames.length && typeof api.saveContact === 'function') {
          for (const n of newNames) {
            if (!existingSet.has(n) && n !== 'me' && n !== myName()) {
              try { api.saveContact({name: n, persona: ''}); existingSet.add(n); } catch { /* skip duplicate/invalid */ }
            }
          }
        }
        const chosen = [...new Set([...picked, ...newNames.filter(n => n !== 'me' && n !== myName() && !base.members.includes(n))])];
        if (!chosen.length) { ctx.notify(action === 'invite' ? '请先选择好友或输入新人名字' : '请先选择成员'); return; }
        if (action === 'remove' && (!await ctx.confirm('移出这些成员？', chosen.join('、'), {over: true}) || !d.live)) return;
        const updated = await api.updateThread(base.id, {manage: {action, names: chosen, ...(action === 'silence' ? {duration: Number(value(d, 'mute-duration'))} : {})}});
        if (action === 'invite' || action === 'remove') {
          const all = await api.listThreads();
          for (const t of chatWindows(all, base)) {
            if (t.id !== base.id) await api.updateThread(t.id, {members: updated.members});
          }
        }
        d.close(); await render();
      }
    });
  }

  function noticeSheet(base, editing = false) {
    const n = base.notice, by = n ? (n.by === 'me' ? '你' : groupName(n.by, base)) : '';
    const d = sheet('群公告', editing
      ? `${field('公告', textArea('notice-text', n?.text || '', 'rows="5" maxlength="300" placeholder="写给全群的话，会放在群聊最上面"'))}<div class="actions">${n ? btn('notice-clear', '撤下公告', 'secondary') : ''}${btn('notice-post', '发布', 'primary')}</div>`
      : `<p class="help-copy notice-full">${esc(n?.text || '')}</p>${n ? `<p class="hint">${esc(by)}发布</p>` : ''}<div class="actions">${btn('notice-edit', '改公告', 'secondary')}</div>`, {
      'notice-edit': () => { d.close(); noticeSheet(base, true); },
      'notice-clear': async () => { d.close(); await api.updateThread(base.id, {notice: null}); },
      'notice-post': async () => {
        const text = value(d, 'notice-text');
        if (!text) { ctx.notify('先写点公告内容'); return; }
        d.close();
        await api.updateThread(base.id, {notice: {text, by: 'me', at: Date.now()}});
        await api.appendChat(base.id, [{from: 'me', kind: 'notice', target: 'me', text: `发布了群公告：${text}`}], {read: true});
      }
    });
  }

  function groupSettingsSheet() {
    const base = getThread(), row = (action, glyph, title, sub, cls = '') => `<button type="button" class="list-row${cls ? ' ' + cls : ''}" data-menu="${action}">${icon(glyph)}<span><strong>${title}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${icon('next')}</button>`;
    const now = Date.now();
    const sceneSub = `${base.crowd ? '氛围大群 · ' : ''}${base.scene || '未设置背景，可写明群性质与常见路人'}`;
    const canRemove = base.members.length > (base.crowd ? 0 : 1);
    const inGroup = !base.watch && !base.left;
    const totalCount = groupHeadcount(base);
    const meCell = inGroup
      ? `<div class="gm-cell gm-me"><span class="gm-av">${myAvatar ? myAvatar(44) : avatar(myName(), 'none', 44, 'me')}<span class="gm-me-tag">我</span></span><span class="gm-name">${esc(myName())}</span></div>`
      : '';
    const memberCells = base.members.map(n => {
      const muted = (base.silenced?.[n] || 0) > now;
      return `<button type="button" class="gm-cell gm-member" data-member-brief="${esc(n)}" aria-label="查看 ${esc(shown(n))} 的简介"><span class="gm-av">${avatar(n, engine ? engine(n) : 'none', 44)}${muted ? `<span class="gm-muted" title="已禁言" aria-label="已禁言">${icon('mute')}</span>` : ''}</span><span class="gm-name">${esc(shown(n))}</span></button>`;
    }).join('');
    const memberGrid = `<div class="gm-section"><div class="gm-head"><span>群成员</span><small>${totalCount} 人${base.watch ? ' · 旁观' : base.left ? ' · 已退群' : ''}</small></div>`
      + `<div class="gm-grid">${meCell}${memberCells}`
      + (!base.watch ? `<button type="button" class="gm-cell gm-act" data-menu="invite" aria-label="邀请好友进群" title="邀请好友进群"><span class="gm-box">${icon('add')}</span></button>` : '')
      + (!base.watch && canRemove ? `<button type="button" class="gm-cell gm-act" data-menu="remove" aria-label="移出群成员" title="移出群成员"><span class="gm-box">${icon('minus')}</span></button>` : '')
      + `</div></div>`;
    const leaveRows = base.watch
      ? ''
      : (base.left
        ? row('rejoin-group', 'add', '重新加入群聊', '恢复在这个群里发言') + row('delete-group', 'trash', '删除群聊记录', '彻底删除该群所有聊天窗口', 'danger-text')
        : row('leave-group', 'close', '退出群聊', '可选择保留聊天记录或一并删除', 'danger-text'));
    const d = ctx.dialog('群设置', `${memberGrid}<div class="pick-list">${row('rename', 'edit', '群名', base.name)}${row('group-scene', 'book', '群背景与氛围', sceneSub)}${row('group-avatar', 'image', '群头像', '从内置头像库、相册选一张或上传，也可以换回成员拼的头像')}${row('group-notice', 'bell', '群公告', base.notice?.text || '还没有')}${row('group-nick', 'person', '我在本群的昵称', base.nicks?.me || '用你自己的名字')}${!base.watch && base.members.length ? row('silence', 'mute', '禁言', '选择成员和时长，或解除禁言') : ''}${leaveRows}</div>`);
    d.body.addEventListener('click', e => {
      const mb = e.target.closest('[data-member-brief]');
      if (mb) {
        personBriefSheet(mb.dataset.memberBrief, {over: true});
        return;
      }
      const action = e.target.closest('[data-menu]')?.dataset.menu;
      if (!action) return;
      d.close();
      ctx.win.Promise.resolve().then(async () => {
        if (['invite', 'remove', 'silence'].includes(action)) groupMembersSheet(base, action);
        if (action === 'rejoin-group') {
          await api.updateThread(base.id, {manage: {action: 'rejoin', by: 'me'}});
          const all = await api.listThreads();
          for (const t of chatWindows(all, base)) if (t.id !== base.id) await api.updateThread(t.id, {left: false});
          ctx.notify('已重新加入群聊');
          await render();
        }
        if (action === 'leave-group') {
          const ld = ctx.dialog(`退出群聊「${base.name}」`, `<p class="hint">退出后不会再收到这个群的新回复；联系人本身不受影响。</p><div class="pick-list">
            <button type="button" class="list-row" data-leave-mode="keep">${icon('book')}<span><strong>退出并保留记录</strong><small>群聊会留在消息列表里（只读），随时可以重新加入</small></span>${icon('next')}</button>
            <button type="button" class="list-row danger-text" data-leave-mode="delete">${icon('trash')}<span><strong>退出并删除记录</strong><small>删除这个群的全部聊天窗口和记录</small></span>${icon('next')}</button>
          </div>`);
          ld.body.addEventListener('click', async ev => {
            const modeChoice = ev.target.closest('[data-leave-mode]')?.dataset.leaveMode;
            if (!modeChoice) return;
            ld.close();
            if (modeChoice === 'keep') {
              await api.updateThread(base.id, {manage: {action: 'leave', by: 'me'}});
              const all = await api.listThreads();
              for (const t of chatWindows(all, base)) if (t.id !== base.id) await api.updateThread(t.id, {left: true});
              ctx.notify(`已退出「${base.name}」（保留聊天记录）`);
              await render();
            } else if (await ctx.confirm(`退出并删除「${base.name}」？`, '这个群的全部聊天记录会被删除，联系人不受影响。')) {
              const all = await api.listThreads();
              for (const t of chatWindows(all, base)) await api.deleteThread(t.id);
              ctx.notify(`已退出并删除「${base.name}」`);
              leaveToList?.();
            }
          });
        }
        if (action === 'delete-group') {
          if (await ctx.confirm(`删除「${base.name}」的全部记录？`, '这个群的所有聊天窗口都会删除，联系人不受影响。')) {
            const all = await api.listThreads();
            for (const t of chatWindows(all, base)) await api.deleteThread(t.id);
            ctx.notify(`已删除「${base.name}」`);
            leaveToList?.();
          }
        }
        if (action === 'rename') {
          const r = ctx.dialog('改群名', `${field('群名', input('rename', base.name, 'text', 'maxlength="40"'))}<div class="actions">${btn('rename-save', '保存', 'primary')}</div>`);
          r.body.addEventListener('click', ev => { if (ev.target.closest('[data-action=rename-save]')) { const name = r.body.querySelector('[data-field=rename]').value; r.close(); api.listThreads().then(list => Promise.all(chatWindows(list, base).map(t => api.updateThread(t.id, {name})))).catch(err => ctx.notify(err.message)); } });
        }
        if (action === 'group-scene') {
          const r = sheet('群背景与氛围', `${toggle('group-crowd', '氛围大群', base.crowd === true, '打开后，除了已知联系人，群里的老师、班长、同学、同事等未建卡路人也可以直接发言，不会往角色库塞多余卡片；正文里出现具体姓名并建卡后自动衔接。')}${field('群背景设定', textArea('group-scene-text', base.scene || '', 'rows="4" maxlength="300" placeholder="例如：大一三班班级群，平时有辅导员发通知、班长收作业和同学们闲聊"'))}<div class="actions">${btn('group-scene-save', '保存', 'primary')}</div>`, {
            'group-scene-save': async () => {
              const crowd = !!r.body.querySelector('[data-field=group-crowd]')?.checked;
              const scene = value(r, 'group-scene-text');
              if (!crowd && (base.members?.length || 0) < 2) {
                ctx.notify('普通群至少需要 2 位联系人，先邀请好友再关闭氛围大群', {error: true});
                return;
              }
              r.close();
              const list = await api.listThreads();
              await Promise.all(chatWindows(list, base).map(t => api.updateThread(t.id, {crowd, scene})));
              await render();
              ctx.notify('群背景与氛围已保存');
            }
          });
        }
        if (action === 'group-avatar') await avatarSheet('g:' + groupKey(base), {title: `${base.name} 的群头像`, reset: '自动搭配内置头像', textLabel: '用成员拼的头像'});
        if (action === 'group-notice') noticeSheet(base, true);
        if (action === 'group-nick') {
          const r = sheet('我在本群的昵称', `${field('昵称', input('group-nick', base.nicks?.me || '', 'text', `maxlength="16" placeholder="${esc(myName())}"`))}<div class="actions">${btn('group-nick-save', '保存', 'primary')}</div>`, {
            'group-nick-save': async () => { const nick = value(r, 'group-nick'); r.close(); await api.updateThread(base.id, {nicks: {me: nick || null}}); ctx.notify(nick ? `在这个群里叫「${nick}」` : '在这个群里用你自己的名字'); }
          });
        }
      }).catch(error => ctx.notify(error.message));
    });
  }

  function callLog(m) {
    const thread = getThread();
    const name = m.from === 'me' ? thread.members[0] : m.from, who = l => l.from === 'me' ? '你' : l.from;
    const lines = Array.isArray(m.lines) ? m.lines : [];
    const said = lines.length ? `<div class="call-log">${lines.map((l, i) => `<p data-call-idx="${i}"><b>${esc(who(l))}：</b>${esc(l.translation || l.text)}</p>`).join('')}</div>` : '';
    const mail = m.voicemail?.length ? `<p class="help-copy"><b>语音留言：</b>${esc(m.voicemail.map(l => l.translation || l.text).join(' '))}</p>` : '';
    let replayToken = 0, replaying = false, pauseTimer = 0;

    const setHighlight = idx => {
      if (!d.live) return;
      for (const el of d.body.querySelectorAll('.call-log p[data-call-idx]')) {
        const on = Number(el.dataset.callIdx) === idx;
        el.classList.toggle('is-playing', on);
        if (on) el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      }
    };
    const paintReplayBtn = () => {
      if (!d.live) return;
      const b = d.body.querySelector('[data-action=call-replay]');
      if (!b) return;
      b.innerHTML = replaying ? `${icon('stop', true)}停止` : `${icon('play', true)}回放`;
      b.setAttribute('aria-pressed', String(replaying));
    };
    const stopReplay = ({ stopPlayer = true } = {}) => {
      replayToken++;
      replaying = false;
      ctx.win.clearTimeout(pauseTimer);
      pauseTimer = 0;
      setHighlight(-1);
      paintReplayBtn();
      if (stopPlayer) {
        try { api.stop?.(); } catch {}
      }
    };
    const waitMs = (ms, token) => new Promise(resolve => {
      pauseTimer = ctx.win.setTimeout(() => { pauseTimer = 0; resolve(token === replayToken && d.live); }, ms);
    });
    const startReplay = async (startIdx = 0) => {
      if (!lines.length) return;
      const token = ++replayToken;
      replaying = true;
      paintReplayBtn();
      const slice = lines.slice(startIdx);
      const effect = api.getState?.().calls?.effect === false ? '' : 'phone';
      const voicedLines = slice
        .filter(l => l.from !== 'me' && l.text && ctx.routeFor(l.from || name)?.voice)
        .map(l => ({ role: l.from || name, text: l.text, translation: l.translation || '', emotion: l.emotion || 'calm' }));
      let allowSynth = true;
      if (voicedLines.length && typeof api.voiceCacheStats === 'function') {
        const stats = await api.voiceCacheStats(voicedLines).catch(() => null);
        if (token !== replayToken || !d.live) return;
        if (stats && stats.paidUncached > 0) {
          const msg = stats.cached > 0
            ? `这通电话有 ${stats.cached} 句可以直接走本地缓存（不扣费），另外 ${stats.paidUncached} 句缓存已清理或未合成，回放会重新合成这部分语音。\n\n是否继续回放？`
            : `这通电话有 ${stats.paidUncached} 句需要重新合成语音（缓存未命中），会按字数消耗语音额度。\n\n是否继续回放？`;
          const ok = await ctx.confirm('重新合成通话语音？', msg, { ok: '继续回放', cancel: '取消', over: true });
          if (token !== replayToken || !d.live) return;
          if (!ok) {
            stopReplay({ stopPlayer: false });
            return;
          }
        }
      }
      try {
        for (let i = startIdx; i < lines.length; i++) {
          if (token !== replayToken || !d.live) return;
          const l = lines[i];
          setHighlight(i);
          const speaker = l.from === 'me' ? '' : (l.from || name);
          const hasVoice = Boolean(speaker && l.text && ctx.routeFor(speaker)?.voice);
          if (l.from === 'me' || !hasVoice || !allowSynth) {
            // User's own lines (or unvoiced lines): display highlighted text with a short natural pause, no TTS.
            const chars = String(l.translation || l.text || '').length;
            const ms = Math.max(950, Math.min(2200, 680 + chars * 48));
            if (!await waitMs(ms, token)) return;
          } else {
            try {
              await api.speak({ role: speaker, text: l.text, translation: l.translation || '', emotion: l.emotion || 'calm', effect });
            } catch (err) {
              if (token !== replayToken || !d.live) return;
              ctx.notify(err?.message || '语音播放失败，已停止回放', { error: true });
              stopReplay({ stopPlayer: false });
              return;
            }
            if (token !== replayToken || !d.live) return;
            if (!await waitMs(220, token)) return;
          }
        }
      } finally {
        if (token === replayToken) stopReplay({ stopPlayer: false });
      }
    };

    const d = sheet(callSummary(m), `${said || mail ? '' : '<p class="help-copy">这通电话没有说话内容。</p>'}${mail}${said}
      <div class="actions">${lines.length ? btn('call-replay', icon('play', true) + '回放', 'secondary') : ''}${m.voicemail?.length && ctx.routeFor(name)?.voice ? btn('call-mail', icon('play', true) + '听留言', 'secondary') : ''}${api.callDial ? btn('call-back', icon('phone') + '回拨', 'primary') : ''}</div>`, {
      'call-replay': () => { if (replaying) stopReplay(); else startReplay(0); },
      'call-mail': () => { stopReplay({ stopPlayer: false }); api.speak(m.voicemail.map(l => ({role: name, text: l.text, translation: l.translation, emotion: l.emotion}))); },
      'call-back': async () => { stopReplay(); d.close(); await api.callDial(name); }
    });
    d.body.addEventListener('click', e => {
      const p = e.target.closest('.call-log p[data-call-idx]');
      if (!p) return;
      startReplay(Number(p.dataset.callIdx) || 0);
    });
    d.onClose(() => stopReplay());
  }

  return {shareSong, letterSheet, letterView, lettersSheet, outfitSheet, webSheet, forwardPicked, forwardSheet, longImage, reactionsSheet, patSuffixSheet, chatSettingsSheet, groupMembersSheet, noticeSheet, groupSettingsSheet, groupRosterSheet, personBriefSheet, callLog};
}

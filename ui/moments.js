import {replacePicture} from './replace-picture.js';
// 动态 (朋友圈) in the chat app: the characters' posts, likes and comments, and the user's own posts and comments.
// New posts, reactions and replies are generated in the tavern page (host-moments.js); this panel only shows them and
// sends what the user does. It draws into the chat app's view, inside the frame the chat app gives it (tabs and all).
import {rowWindow} from './row-window.js';
import {esc, btn, empty, avatar, field, textArea, input, toggle, help, menu} from './common.js';
import {icon} from './icons.js';
import {normalizeVisibility, visibilitySummary} from '../core/moments.js';
import {previewBlob} from './thumbs.js';
import {objectURLs} from './object-urls.js';
import {pickReplacement} from './replacement-album.js';
import {openImageViewer} from '../image-viewer.js';
import {viewerHeart} from './photo-heart.js';
import {downloadAction, shareAction} from '../download.js';
import {aura} from './aura.js';
import {editTags} from '../host-ask.js';
import {pictureInputs, photoTags, photoPicture} from '../core/draw.js';
import {momentsSeen, momentsNew, markSeen} from './moments-seen.js';
export {momentsSeen, momentsNew};

function ago(at) {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  const d = new Date(at), today = new Date(); today.setHours(0, 0, 0, 0);
  if (at >= today.getTime() - 86400000) return '昨天';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * v: the chat app's view. frame(html): the page with the chat app's tabs. me(): {name, avatar(size)} for the user.
 * visible(): whether the 动态 tab is on screen (only then does it count as seen).
 */
export function momentsPanel(ctx, {v, frame, me, visible}) {
  const {api} = ctx, urls = objectURLs(ctx.win, {max: 80}), shown = objectURLs(ctx.win, {max: 80}), sizes = new Map();
  let epoch = 0, posts = [], author = '', justLikedId = '', justLikedAt = 0, burstId = '', burstAt = 0;
  let lastPhotoTap = null, dockEl = null, dockKey = '';
  const haptic = (ms = 12) => { try { if (ctx.win.navigator?.userActivation?.hasBeenActive !== false) ctx.win.navigator?.vibrate?.(ms); } catch { /* unsupported */ } };
  const HEART_BURST_SVG = `<span class="moment-heart-burst" aria-hidden="true"><svg viewBox="0 0 64 64" fill="none"><path d="M32 54S10 40.6 10 24.4A12.4 12.4 0 0 1 32 16.8a12.4 12.4 0 0 1 22 7.6C54 40.6 32 54 32 54Z" fill="#ff4d6d" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/><g stroke="#ffd166" stroke-width="2.6" stroke-linecap="round"><path d="M32 4v5"/><path d="M12 10l4 4"/><path d="M52 10l-4 4"/><path d="M4 28h5"/><path d="M55 28h5"/><path d="M14 48l3-3"/><path d="M50 48l-3-3"/></g></svg></span>`;
  const PTR_RING_SVG = `<svg class="ptr-ring" viewBox="0 0 28 28" fill="none" aria-hidden="true"><circle cx="14" cy="14" r="10.5" stroke="currentColor" stroke-width="2" stroke-dasharray="4 3.4"/><circle cx="14" cy="14" r="4.2" stroke="currentColor" stroke-width="1.8"/><circle cx="14" cy="7.2" r="1.4" fill="currentColor"/><circle cx="14" cy="20.8" r="1.4" fill="currentColor"/><circle cx="7.2" cy="14" r="1.4" fill="currentColor"/><circle cx="20.8" cy="14" r="1.4" fill="currentColor"/></svg>`;
  const nameOf = who => who === 'me' ? me().name : who;
  const pendingBring = () => { try { return api.momentsPendingBring?.() || null; } catch { return null; } };
  const visModes = [
    ['all', '公开', '所有好友都能看到，并可能点赞评论'],
    ['private', '仅自己可见', '只留给自己看，不通知任何角色'],
    ['only', '部分可见', '只有选中的好友能看到'],
    ['except', '不给谁看', '选中的好友看不到这条动态'],
  ];
  function pickVisibility(initial = null, {over = true} = {}) {
    return new Promise(resolve => {
      const cur = normalizeVisibility(initial);
      let pickMode = cur?.mode || 'all';
      const chosen = new Set(cur?.names || []);
      const contacts = (api.chatContacts?.() || []).map(c => c.name).filter(Boolean);
      let settled = false;
      const finish = val => { if (settled) return; settled = true; resolve(val); };
      const drawBody = () => {
        const needPeople = pickMode === 'only' || pickMode === 'except';
        const modeRows = visModes.map(([m, label, sub]) => `<button type="button" class="list-row vis-opt${pickMode === m ? ' is-on' : ''}" data-vis-mode="${m}" aria-pressed="${pickMode === m}">${icon(m === 'private' ? 'lock' : m === 'all' ? 'eye' : 'person')}<span><strong>${esc(label)}</strong><small>${esc(sub)}</small></span>${pickMode === m ? icon('check') : ''}</button>`).join('');
        const peopleHtml = needPeople
          ? `<div class="vis-people-head"><span>${pickMode === 'only' ? '选择谁可以看' : '选择不给谁看'}</span>${contacts.length ? `<span class="vis-people-tools">${btn('vis-all', '全选', 'text-button small')}${btn('vis-none', '清空', 'text-button small')}</span>` : ''}</div>`
            + (contacts.length
              ? `<div class="pick-list vis-people-list">${contacts.map(n => `<label class="setting-row"><span>${esc(n)}</span><input class="switch" type="checkbox" data-vis-name="${esc(n)}" ${chosen.has(n) ? 'checked' : ''} aria-label="选择 ${esc(n)}"></label>`).join('')}</div>`
              : '<p class="hint">还没有可选的联系人，请先在角色或聊天里添加联系人。</p>')
          : '';
        return `<div class="pick-list vis-mode-list">${modeRows}</div>${peopleHtml}<div class="actions">${btn('vis-ok', '确定', 'primary')}</div>`;
      };
      const d = ctx.dialog('谁可以看', drawBody(), {over});
      d.onClose(() => finish(undefined));
      d.body.addEventListener('change', e => {
        const cb = e.target.closest('[data-vis-name]');
        if (!cb) return;
        const n = cb.dataset.visName;
        if (cb.checked) chosen.add(n); else chosen.delete(n);
      });
      d.body.addEventListener('click', e => {
        const mb = e.target.closest('[data-vis-mode]');
        if (mb) {
          pickMode = mb.dataset.visMode;
          d.body.innerHTML = drawBody();
          return;
        }
        const act = e.target.closest('[data-action]')?.dataset.action;
        if (act === 'vis-all') { contacts.forEach(n => chosen.add(n)); d.body.innerHTML = drawBody(); return; }
        if (act === 'vis-none') { chosen.clear(); d.body.innerHTML = drawBody(); return; }
        if (act === 'vis-ok') {
          if (pickMode === 'only' && !chosen.size) { ctx.notify('请至少选择一位可见的好友，或改选「仅自己可见」', {error: true}); return; }
          if (pickMode === 'except' && !chosen.size) { finish(null); d.close(); return; }
          const next = pickMode === 'all' ? null : pickMode === 'private' ? {mode: 'private'} : {mode: pickMode, names: [...chosen]};
          finish(normalizeVisibility(next));
          d.close();
        }
      });
    });
  }
  const urlFor = id => urls.load(id, async () => (await api.getPhoto(id))?.blob);
  // In the list a post shows its photo's middle-sized picture once one was made (ui/thumbs.js); opened, the photo itself.
  const listURL = id => shown.load(id, async () => (await previewBlob(api, id)) || await urlFor(id));
  const face = (who, size) => who === 'me' ? me().avatar(size) : avatar(who, ctx.engineOf(who), size);

  function picture(p) {
    // A picture seen before comes with the page, in the place it had: without it the page would be shorter for a moment and lose where it was.
    const size = sizes.get(p.photoId), url = shown.get(p.photoId);
    const bursting = burstId === p.id && Date.now() - burstAt < 760;
    if (p.photoId) return `<button type="button" class="moment-photo" data-action="view-photo" data-id="${esc(p.id)}"${size ? ` style="${size}"` : ''} aria-label="查看配图（双击点赞）"><img data-photo="${esc(p.photoId)}"${url ? ` src="${esc(url)}"` : ''} alt="${esc(nameOf(p.author))} 的配图">${bursting ? HEART_BURST_SVG : ''}</button>`;
    if (!p.imageTags) return p.imageRemoved ? '<p class="moment-note">配图已经从相册删掉了</p>' : '';
    if (p.imageState === 'waiting') {
      if (api.drawQueue?.().some(j => j.key === `moments:${p.id}`)) return '<p class="moment-note">配图正在画……</p>';
      return `<button type="button" class="moment-note" data-action="draw-image" data-id="${esc(p.id)}">上次配图没有完成 · 点一下重试</button>`;
    }
    // Without a drawing engine set up there is nothing to retry; once it is the note turns into a button again.
    if (p.imageState === 'failed' && /密钥/.test(p.imageNote || '') && !api.drawReady()) return `<p class="moment-note">${esc(p.imageNote)}，这张配图没有画</p>`;
    if (p.imageState === 'failed') return `<button type="button" class="moment-note" data-action="draw-image" data-id="${esc(p.id)}">${esc(p.imageNote || '配图没画出来')} · 点一下重画</button>`;
    return `<button type="button" class="moment-note" data-action="draw-image" data-id="${esc(p.id)}">这条动态有配图 · 点一下画出来</button>`;
  }
  function post(p) {
    const liked = p.likes.includes('me');
    const likePop = liked && justLikedId === p.id && Date.now() - justLikedAt < 900;
    const vis = normalizeVisibility(p.visibility);
    const visLabel = visibilitySummary(vis);
    const bringing = pendingBring()?.postId === p.id;
    const social = p.likes.length || p.comments.length
      ? `<div class="moment-social">${p.likes.length ? `<p class="moment-likes">${icon('heart', true)}${esc(p.likes.map(nameOf).join('、'))}</p>` : ''}${p.comments.map(c => `<button type="button" class="moment-comment" data-action="${c.from === 'me' ? 'm-my-comment' : 'm-comment'}" data-id="${esc(p.id)}" data-comment="${esc(c.id)}" data-to="${esc(c.from)}"><b>${esc(nameOf(c.from))}</b>${c.to ? ` 回复 <b>${esc(nameOf(c.to))}</b>` : ''}：${esc(c.text)}</button>`).join('')}</div>`
      : '';
    return `<article class="moment" data-id="${esc(p.id)}"><button type="button" class="moment-av" data-action="m-author" data-name="${esc(p.author)}" aria-label="只看 ${esc(nameOf(p.author))} 的动态">${face(p.author, 42)}</button>
      <div class="moment-body"><strong class="moment-name">${esc(nameOf(p.author))}</strong>${p.text ? `<p class="moment-text">${esc(p.text)}</p>` : ''}${picture(p)}
        <div class="moment-meta"><time>${ago(p.at)}${p.source === 'chat' ? ' · 聊天时发的' : ''}${visLabel ? `<span class="moment-vis-tag" title="${esc(visLabel)}">${icon(vis?.mode === 'private' ? 'lock' : 'eyeClosed')}<span>${esc(visLabel)}</span></span>` : ''}</time><span class="moment-tools">${btn('m-like', icon('heart', liked), 'text-button moment-like-btn' + (likePop ? ' is-popping' : ''), `data-id="${esc(p.id)}" aria-pressed="${liked}" aria-label="${liked ? '取消点赞' : '点赞'}"`)}${btn('m-comment', icon('bubble'), 'text-button', `data-id="${esc(p.id)}" aria-label="评论"`)}${btn('m-post-menu', icon('more'), 'text-button', `data-id="${esc(p.id)}" aria-label="更多"`)}</span></div>
        ${bringing ? `<div class="moment-bring-bar">${icon('book')}<span>这条动态会带进下一次正文</span>${btn('m-cancel-bring', '取消', 'text-button', `data-id="${esc(p.id)}"`)}</div>` : ''}
        ${social}</div></article>`;
  }

  /** The pictures of the posts that have come on the page. */
  async function pictures(where) {
    const ticket = epoch;
    for (const img of where.querySelectorAll('img[data-photo]')) {
      const id = img.dataset.photo, url = await listURL(id);
      if (ticket !== epoch || v.disposed) return;
      if (!img.isConnected) continue;
      if (!url) { img.closest('.moment-photo')?.replaceWith(Object.assign(ctx.doc.createElement('p'), {className: 'moment-note', textContent: '配图已经从相册删掉了'})); continue; }
      if (img.getAttribute('src') !== url) {
        img.addEventListener('load', () => { if (img.offsetWidth && img.offsetHeight) sizes.set(id, `width:${img.offsetWidth}px;height:${img.offsetHeight}px`); }, {once: true});
        img.src = url;
      }
    }
  }
  // The story writes these up to a few hundred: only those near the screen are on the page, and only their pictures are read.
  const feed = rowWindow({win: ctx.win, id: p => p.id, row: p => post(p), filled: el => { pictures(el).catch(() => {}); }});

  async function render() {
    const ticket = ++epoch;
    // Posts of someone the user blocked (黑名单) stay out of sight while they are blocked.
    const [list, blocked] = await Promise.all([api.listMoments(), api.blockedNames ? api.blockedNames().catch(() => []) : []]);
    if (ticket !== epoch || v.disposed) return;
    const out = new Set(blocked), all = list.filter(p => !out.has(p.author));
    posts = author ? all.filter(p => p.author === author) : all;
    const busy = api.momentsBusy?.(), who = me();
    const tools = btn('m-refresh', icon('refresh'), 'round-button', `aria-label="刷新：让角色发新动态" ${busy ? 'disabled' : ''}`) + btn('m-new', icon('add'), 'round-button', 'aria-label="发动态"') + btn('m-options', icon('sliders'), 'round-button', 'aria-label="动态设置"');
    const scroll = v.root.scrollTop;
    v.draw(frame(`<div class="moments-ptr" data-ptr aria-hidden="true">${PTR_RING_SVG}<span data-ptr-label>下拉刷新动态</span></div>`
      + `<div class="qzone-cover">${aura('theme')}<span class="qzone-title">好友动态</span><span class="qzone-tools">${tools}</span><span class="qzone-me">${who.avatar(58)}<strong>${esc(who.name)}</strong></span></div>`
      + (author ? `<div class="banner">${icon('person')}<span>只看 ${esc(nameOf(author))} 的动态</span>${btn('m-all', '看全部', 'chip-button')}</div>` : '')
      + (busy ? '<p class="moments-busy" role="status">朋友们正在刷动态……</p>' : '')
      + (posts.length ? `<div class="moments-feed">${feed.html(posts)}</div>`
        : empty(author ? `${nameOf(author)} 还没有发过动态` : '还没有动态', author ? '' : '点封面右上角的刷新，或下拉页面，角色们就会发动态；也可以自己先发一条。每次刷新会调用一次酒馆当前的模型。', 'image'))));
    const box = v.root.querySelector('.moments-feed');
    if (box) feed.mount(box, v.root); else feed.stop();
    if (dockEl && visible()) {
      v.root.append(dockEl);
      v.root.classList.add('has-moment-dock');
    }
    v.root.scrollTop = scroll;
    // Seen only when it is on screen: the panel also redraws in the background when new posts arrive.
    if (visible()) { markSeen(ctx.win); ctx.momentsSeen?.(); }
  }

  function sheet(title, html, handlers) {
    const d = ctx.dialog(title, html);
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-action]');
      if (!b || b.disabled || !handlers[b.dataset.action]) return;
      e.preventDefault(); b.disabled = true;
      ctx.win.Promise.resolve().then(() => handlers[b.dataset.action](b)).catch(error => ctx.notify(error.message, {error: true})).finally(() => { if (d.live) b.disabled = false; });
    });
    return d;
  }
  /** Runs a model request in the background; the panel shows it as busy and redraws when it ends. */
  function background(job, done) {
    if (visible()) render();
    job.then(result => { if (done) ctx.notify(done(result)); }).catch(error => ctx.notify(error.message, {error: true})).finally(() => { if (visible()) render(); });
  }
  const replyOn = () => api.getState().moments.replyToMe !== false;

  function newPost() {
    let chosen = '', caption = '', visibility = null;
    const visText = () => visibilitySummary(visibility) || '公开';
    const d = sheet('发动态', `${field('这一刻的想法', textArea('text', '', 'rows="4" maxlength="2000" placeholder="写点什么…"'))}
      <div data-moment-attach></div>
      <div class="group moment-vis-pick"><button type="button" class="list-row" data-action="pick-visibility">${icon('lock')}<span><strong>谁可以看</strong><small data-vis-label>${esc(visText())}</small></span>${icon('next')}</button></div>
      <div class="actions">${btn('send-post', icon('send') + '发表', 'primary')}</div>`, {
      'pick-photo': async () => {
        caption = d.body.querySelector('[data-field=imageCaption]')?.value ?? caption;
        const id = await pickReplacement(ctx, api, {title:'选择动态配图', device:false, over:true, selected:chosen});
        if (id) { chosen = id; showPhoto(); }
      },
      'remove-photo': () => { chosen = ''; caption = ''; showPhoto(); },
      'pick-visibility': async () => {
        const picked = await pickVisibility(visibility, {over: true});
        if (picked !== undefined && d.live) {
          visibility = picked;
          const lbl = d.body.querySelector('[data-vis-label]');
          if (lbl) lbl.textContent = visText();
        }
      },
      'send-post': async () => {
        const text = d.body.querySelector('[data-field=text]').value.trim();
        const imageCaption = chosen ? (d.body.querySelector('[data-field=imageCaption]')?.value ?? caption).trim() : '';
        if (!text && !chosen) throw Error('写点什么，或者选一张照片');
        const vis = normalizeVisibility(visibility);
        const made = await api.postMoment({text, ...(chosen ? {photoId: chosen} : {}), ...(imageCaption ? {imageCaption} : {}), ...(vis ? {visibility: vis} : {})});
        d.close();
        if (vis?.mode === 'private') {
          await render();
          ctx.notify('已发表（仅自己可见）');
        } else if (replyOn() && api.momentsReact) {
          background(api.momentsReact(made.id), () => vis ? `已发表（${visibilitySummary(vis)}）` : '朋友们看到了你的动态');
        } else {
          await render();
        }
      }
    });
    function showPhoto() {
      const box = d.body.querySelector('[data-moment-attach]'), id = chosen;
      box.innerHTML = `${id ? `<div class="moment-photo"><img alt="已选的配图"></div>${field('图片说明（可选）', input('imageCaption', caption, 'text', 'maxlength="200" placeholder="支持看图的模型会直接看图；纯文字模型靠这句话了解画面"'))}` : ''}
        <div class="actions">${btn('pick-photo', icon('image') + (id ? '换一张' : '选择配图'), 'secondary small')}${id ? btn('remove-photo', '移除配图', 'text-button small') : ''}</div>`;
      if (id) listURL(id).then(url => {
        if (url && d.live && id === chosen) box.querySelector('img').src = url;
      }).catch(() => {});
    }
    showPhoto();
  }
  function closeDock() {
    if (!dockEl) return;
    dockEl.remove();
    dockEl = null;
    dockKey = '';
    v.root.classList.remove('has-moment-dock');
  }
  function commentOn(id, to = '') {
    const reply = to && to !== 'me';
    const key = `${id}|${reply ? to : ''}`;
    if (dockEl && dockKey === key) {
      dockEl.querySelector('[data-field=text]')?.focus({preventScroll: true});
      return;
    }
    closeDock();
    const targetPost = posts.find(p => p.id === id);
    const bar = ctx.doc.createElement('form');
    bar.className = 'moment-dock sheet';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', reply ? `回复 ${to}` : '写评论');
    bar.innerHTML = `<div class="moment-dock-head"><span>${reply ? `回复 ${esc(to)}` : `评论 ${esc(nameOf(targetPost?.author || ''))} 的动态`}</span><button type="button" class="round-button moment-dock-close" data-dock-close aria-label="收起评论栏">${icon('close')}</button></div>
      <div class="moment-dock-row"><input class="field-in" type="text" data-field="text" maxlength="500" autocomplete="off" enterkeyhint="send" placeholder="${reply ? '回复 ' + esc(to) + '…' : '边看边聊，说点什么…'}" aria-label="评论内容"><button type="button" class="primary moment-dock-send" data-action="send-comment" aria-label="发送评论">${icon('send')}<span>发送</span></button></div>`;
    const inputEl = bar.querySelector('[data-field=text]');
    const sendBtn = bar.querySelector('[data-action=send-comment]');
    const submitComment = async () => {
      if (sendBtn.disabled) return;
      const text = inputEl.value.trim();
      if (!text) { ctx.notify('写点什么再发送', {error: true}); inputEl.focus({preventScroll: true}); return; }
      sendBtn.disabled = true;
      try {
        const {comment} = await api.commentMoment(id, {text, ...(reply ? {to} : {})});
        closeDock();
        if (replyOn() && api.momentsReply) background(api.momentsReply(id, comment.id));
        else render();
      } catch (error) {
        ctx.notify(error.message, {error: true});
        if (bar.isConnected) sendBtn.disabled = false;
      }
    };
    bar.addEventListener('click', e => {
      e.stopPropagation();
      if (e.target.closest('[data-dock-close]')) { closeDock(); return; }
      if (e.target.closest('[data-action=send-comment]')) { e.preventDefault(); submitComment(); }
    });
    bar.addEventListener('submit', e => { e.preventDefault(); e.stopPropagation(); submitComment(); });
    bar.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.key === 'Escape') { e.stopPropagation(); closeDock(); }
    });
    dockEl = bar;
    dockKey = key;
    v.root.append(bar);
    v.root.classList.add('has-moment-dock');
    const card = [...v.root.querySelectorAll('.moment[data-id]')].find(el => el.dataset.id === id);
    card?.scrollIntoView?.({block: 'nearest', behavior: 'smooth'});
    inputEl?.focus({preventScroll: true});
  }
  function options() {
    const m = api.getState().moments;
    const d = sheet('动态设置', `<div class="group">${toggle('auto', '角色自己发动态', m.auto, '打开后，每隔几条正文回复，角色们会自己发一次动态（会调用一次酒馆当前的模型，花费和一次聊天回复差不多）。')}
        ${field('每几条正文回复发一次', input('every', m.every, 'number', 'min="1" max="100" step="1"'))}
        ${field('每天最多自动发几次', input('dailyMax', m.dailyMax, 'number', 'min="1" max="30" step="1"'))}
        ${toggle('images', '动态配图', m.images, '有画面感的动态会用绘图 App 里选的引擎画一张配图。只自动画不花钱的（NovelAI 免费档内、ComfyUI）；会扣 Anlas 或 GPT 要花钱的图，要你点一下确认。引擎没配好时只显示文字。')}
        ${toggle('replyToMe', '角色回复我', m.replyToMe, '你发动态或评论后，角色会点赞、评论和回复（每次调用一次模型）。')}
        ${toggle('toStory', '最近动态自动带进正文', m.toStory === true, '默认关闭。打开后，正文生成时会自动带上最近几条非私密朋友圈动态（尊重可见范围）；也可以随时对单条动态点「⋯ → 带进剧情」只带一次。')}</div>
      <div class="actions">${btn('edit-prompt', icon('edit') + '编辑聊天预设', 'secondary')}${help('动态怎么写，在预设 App 的聊天预设里：勾了「朋友圈」的规则就用在这里。')}</div>
      <div class="actions">${btn('clear-moments', icon('trash') + '清空动态', 'danger')}</div>`, {
      'edit-prompt': () => { d.close(); ctx.open('presets'); ctx.showPresetKind?.('chat'); },
      'clear-moments': async () => { if (!await ctx.confirm('清空所有动态？', '所有动态、点赞和评论都会删除，配图还留在相册里。')) return; d.close(); await api.clearMoments(); await render(); ctx.notify('动态已清空'); }
    });
    d.body.addEventListener('change', e => {
      const el = e.target.closest('[data-field]');
      if (!el) return;
      try { api.saveMoments({[el.dataset.field]: el.type === 'checkbox' ? el.checked : Number(el.value)}); }
      catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }

  /** Handles a click inside the panel; false when it is not the panel's. */
  async function click(el) {
    const id = el.dataset.id, target = posts.find(p => p.id === id);
    switch (el.dataset.action) {
      case 'm-refresh': background(api.momentsRefresh(), made => `${[...new Set(made.map(p => p.author))].join('、')} 发了新动态`); return true;
      case 'm-new': await newPost(); return true;
      case 'm-options': options(); return true;
      case 'm-all': author = ''; await render(); return true;
      case 'm-author': author = el.dataset.name; await render(); return true;
      case 'm-like': if (target) {
        const nextOn = !target.likes.includes('me');
        if (nextOn) { justLikedId = id; justLikedAt = Date.now(); haptic(10); }
        await api.likeMoment(id, nextOn);
        await render();
      } return true;
      case 'm-comment': commentOn(id, el.dataset.to || ''); return true;
      case 'm-my-comment': if (await ctx.confirm('删除这条评论？')) { await api.deleteMomentComment(id, el.dataset.comment); await render(); } return true;
      case 'm-cancel-bring':
        if (api.momentsCancelBring) {
          api.momentsCancelBring();
          await render();
          ctx.notify('已取消带进剧情');
        }
        return true;
      case 'm-post-menu': {
        if (!target) return true;
        const bringing = pendingBring()?.postId === id;
        const items = [
          ...(api.momentsBring ? [bringing
            ? {key: 'cancel-bring', icon: 'close', label: '取消带进剧情'}
            : {key: 'bring', icon: 'book', label: '带进剧情'}] : []),
          ...(target.author === 'me' && api.updateMomentVisibility ? [{key: 'visibility', icon: 'lock', label: '谁可以看'}] : []),
          {key: 'delete', icon: 'trash', label: '删除动态', danger: true},
        ];
        const picked = await menu(ctx, '动态操作', items);
        if (picked === 'bring') {
          await api.momentsBring(id);
          await render();
          ctx.notify('这条动态会带进下一次正文');
        } else if (picked === 'cancel-bring') {
          api.momentsCancelBring?.();
          await render();
          ctx.notify('已取消带进剧情');
        } else if (picked === 'visibility') {
          const nextVis = await pickVisibility(target.visibility, {over: false});
          if (nextVis !== undefined) {
            await api.updateMomentVisibility(id, nextVis);
            await render();
            ctx.notify(`可见范围已改为「${visibilitySummary(nextVis) || '公开'}」`);
          }
        } else if (picked === 'delete') {
          if (await ctx.confirm('删除这条动态？', '点赞和评论会一起删除，配图还留在相册里。')) {
            await api.deleteMoment(id);
            await render();
          }
        }
        return true;
      }
      case 'view-photo': {
        const img = el.querySelector('img');
        if (!target) return true;
        const now = Date.now();
        if (lastPhotoTap && lastPhotoTap.id === id && now - lastPhotoTap.at < 280) {
          ctx.win.clearTimeout(lastPhotoTap.timer);
          lastPhotoTap = null;
          burstId = id; burstAt = now;
          justLikedId = id; justLikedAt = now;
          haptic(12);
          // Show celebratory heart burst immediately on the photo without opening full-size viewer
          el.querySelector('.moment-heart-burst')?.remove();
          el.insertAdjacentHTML('beforeend', HEART_BURST_SVG);
          ctx.win.setTimeout(() => { if (burstAt === now) el.querySelector('.moment-heart-burst')?.remove(); }, 760);
          if (!target.likes.includes('me')) {
            await api.likeMoment(id, true);
            await render();
          }
          return true;
        }
        if (lastPhotoTap) ctx.win.clearTimeout(lastPhotoTap.timer);
        lastPhotoTap = {
          id, at: now,
          timer: ctx.win.setTimeout(() => {
            lastPhotoTap = null;
            if (!v.disposed && img?.src) viewPhoto(target, img);
          }, 240),
        };
        return true;
      }
      case 'draw-image': {
        const paid = /Anlas|花钱/.test(target?.imageNote || ''), ask = api.paidPrompt();
        if (!paid || await ctx.confirm(ask.title, ask.text)) background(api.momentsDrawImage(id, paid));
        return true;
      }
    }
    return false;
  }
  /**
   * A post's picture, full size: the pictures drawn for it are swiped through (the one left on shows in 朋友圈), and a
   * drawn one can be drawn again, with its tags changed the way the story's pictures are (看中文, 想怎么改).
   */
  async function viewPhoto(post, img) {
    const versions = [];
    for (const photoId of [...new Set([...(post.imageVersions || []), post.photoId].filter(Boolean))]) {
      const photo = await api.getPhoto(photoId);
      if (photo) versions.push({photoId, photo, src: await urlFor(photoId)});
    }
    if (v.disposed || !versions.length) return;
    const name = `动态 · ${nameOf(post.author)}`, drawn = !!post.imageTags && post.author !== 'me';
    const current = async () => { const now = await api.getMoment(post.id); if (!now) throw Error('这条动态已经不在了'); return now; };
    const redraw = async tags => {
      const paid = api.drawQuote?.().free === false, ask = api.paidPrompt?.();
      if (paid && ask && !await ctx.confirm(ask.title, ask.text)) return false;
      background(api.momentsDrawImage(post.id, paid, tags));
    };
    const rewrite = async () => {
      const now = await current();
      const tags = await editTags({doc: ctx.doc, text: now.imageTags || '', ask: (text, mode, wish) => api.tagText ? api.tagText(text, mode, wish) : Promise.reject(Error('看中文和改要在酒馆里用')),
        about: '这张配图用的英文 tag。改了以后重画也用它；之前画的几版还在，可以左右滑着比。'});
      if (!tags?.trim()) return false;
      return redraw(tags.trim());
    };
    const inDraw = async i => {
      const now = await current(), names = [...api.getState().routes.map(r => r.name), api.userName?.() || me().name];
      const tags = photoTags({text: now.text, tags: now.imageTags, owner: now.author, names});
      ctx.openDraw({...pictureInputs(api.getState(), photoPicture(api.getState(), {text: now.text, tags: now.imageTags, owner: now.author, names})), tag: tags, seed: Number(versions[i].photo.info?.find(row => row[0] === '种子')?.[1])});
    };
    let viewer;
    const safe = fn => async i => { viewer?.close(); try { return await fn(i); } catch (error) { ctx.notify(error.message, {error: true}); return false; } };
    const heart = await viewerHeart(api, i => versions[i].photoId, ctx.notify);
    if (v.disposed) return;
    viewer = openImageViewer({doc: ctx.doc, from: img, caption: post.text || '',
      gallery: {items: versions.map(x => ({src: x.src, alt: post.text || '', info: x.photo.info})), index: Math.max(0, versions.findIndex(x => x.photoId === post.photoId)),
        onIndex: i => api.momentsPickImage(post.id, versions[i].photoId).then(() => render(), error => ctx.notify(error.message))},
      actions: [heart, downloadAction(ctx.doc, i => ({source: versions[i].photo.blob, name}), ctx.notify), shareAction(ctx.doc, i => ({source: versions[i].photo.blob, name}), ctx.notify),
        ...(drawn ? [
          {label: '重画', run: safe(() => redraw())},
          {label: '改提示词再画', run: safe(rewrite)},
          ...(ctx.openDraw ? [{label: '在绘图中打开', run: safe(inDraw)}] : []),
          {label: '删除这版', danger: true, run: safe(async i => { if (!await ctx.confirm('删除这版配图？', versions.length > 1 ? '这条动态换成别的一版。' : '这条动态就没有配图了，之后可以再画。')) return false; await api.deletePhoto(versions[i].photoId); await render(); })}
        ] : []),replacePicture(ctx,api,()=>viewer.close(),async photoId=>{await api.momentsPickImage(post.id,photoId,true);await render();})].filter(Boolean)});
  }
  // Pull-to-Refresh with rubber-band damping and rotating film ring at the top of the Moments feed.
  let ptr = null;
  const resetPtr = () => {
    const el = v.root.querySelector('[data-ptr]');
    if (el) {
      el.removeAttribute('data-pulling');
      el.removeAttribute('data-ready');
      el.style.removeProperty('--ptr-h');
      el.style.removeProperty('--ptr-p');
    }
    ptr = null;
  };
  const onPtrDown = e => {
    if (!visible() || e.button > 0 || api.momentsBusy?.() || v.root.scrollTop > 2) return;
    if (e.target.closest?.('.moment-dock, input, textarea')) return;
    ptr = {x: e.clientX, y: e.clientY, dy: 0, on: false, ready: false};
  };
  const onPtrMove = e => {
    if (!ptr) return;
    if (!visible() || v.root.scrollTop > 2) { resetPtr(); return; }
    const dx = e.clientX - ptr.x, dy = e.clientY - ptr.y;
    if (!ptr.on) {
      if (dy < 10 || dy < Math.abs(dx) * 1.25) { if (dy < -8) ptr = null; return; }
      ptr.on = true;
    }
    const shown = dy <= 72 ? dy * 0.65 : 46.8 + (dy - 72) * 0.24;
    const clamped = Math.max(0, Math.min(82, shown));
    const ready = clamped >= 54;
    if (ready && !ptr.ready) haptic(12);
    ptr.ready = ready;
    ptr.dy = clamped;
    const el = v.root.querySelector('[data-ptr]');
    if (el) {
      el.setAttribute('data-pulling', '');
      el.toggleAttribute('data-ready', ready);
      el.style.setProperty('--ptr-h', `${clamped.toFixed(1)}px`);
      el.style.setProperty('--ptr-p', Math.min(1, clamped / 54).toFixed(3));
      const lbl = el.querySelector('[data-ptr-label]');
      if (lbl) lbl.textContent = ready ? '松手让朋友们刷动态' : '下拉刷新动态';
    }
  };
  const onPtrEnd = () => {
    if (!ptr) return;
    const fire = ptr.on && ptr.ready && !api.momentsBusy?.() && typeof api.momentsRefresh === 'function';
    resetPtr();
    if (fire) background(api.momentsRefresh(), made => `${[...new Set(made.map(p => p.author))].join('、')} 发了新动态`);
  };
  v.root.addEventListener('pointerdown', onPtrDown);
  v.root.addEventListener('pointermove', onPtrMove);
  v.root.addEventListener('pointerup', onPtrEnd);
  v.root.addEventListener('pointercancel', onPtrEnd);

  return {
    render, click, closeDock,
    /** Shows one person's posts (their profile's 「TA 的动态」), or everyone's. */
    only(name = '') { closeDock(); author = name; },
    clear() {
      epoch++;
      if (lastPhotoTap) { ctx.win.clearTimeout(lastPhotoTap.timer); lastPhotoTap = null; }
      closeDock();
      feed.stop();
      urls.clear(); shown.clear();
    },
    dispose() {
      epoch++;
      if (lastPhotoTap) { ctx.win.clearTimeout(lastPhotoTap.timer); lastPhotoTap = null; }
      closeDock();
      v.root.removeEventListener('pointerdown', onPtrDown);
      v.root.removeEventListener('pointermove', onPtrMove);
      v.root.removeEventListener('pointerup', onPtrEnd);
      v.root.removeEventListener('pointercancel', onPtrEnd);
      feed.stop();
      urls.dispose(); shown.dispose();
    }
  };
}

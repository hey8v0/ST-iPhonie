// 论坛: a public board next to 朋友圈. The feed (热搜 on top, then posts), a post with its replies as floors, and the
// user's own posts and replies. New posts, replies, pictures and the 热搜 are generated in the tavern page (host-apps.js).
import {rowWindow} from './row-window.js';
import {createView, esc, btn, field, input, textArea, toggle, heading, avatar, avatarPicture, empty, menu} from './common.js';
import {icon} from './icons.js';
import {shareToChat} from './share-to-chat.js';
import {forumAvatar} from '../core/forum.js';
import {pickReplacement} from './replacement-album.js';
import {previewBlob} from './thumbs.js';
import {openImageViewer} from '../image-viewer.js';
import {viewerHeart} from './photo-heart.js';
import {downloadAction, shareAction} from '../download.js';
import {editTags} from '../host-ask.js';
import {replacePicture} from './replace-picture.js';
import {pictureInputs, photoTags, photoPicture} from '../core/draw.js';

function ago(at) {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  const d = new Date(at);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
const count = n => n >= 10000 ? (n / 10000).toFixed(1).replace(/\.0$/, '') + '万' : String(n);

export function forumApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'forum');
  const urls = new Map(), shown = new Map(), sizes = new Map();
  let open = '', epoch = 0, posts = [], roles = new Set();
  v.pagePath = () => open ? [open] : [];
  const myName = () => api.readState().chat.profile?.name || api.userName?.() || '我';
  // 网名: everyone shows by their screen name on the board (the user's, set in 论坛 → … → 网名; characters' given or made up once).
  const net = () => api.readState().chat.netNames || {};
  const nameOf = who => who === 'me' ? net().me || myName() : net()[who] || who;
  const characters = () => new Set((api.chatContacts?.() || []).map(c => c.name));
  // 网名头像 (0.9.47, 论坛 → ⋯ → 网名): its first character (default), a picture the user set for it, or the person's own.
  const faceMode = () => api.readState().chat.netFace || 'initial';
  const own = (who, size) => who === 'me' ? avatar(myName(), 'none', size, 'me') : avatar(who, ctx.engineOf(who), size);
  const face = (who, size) => {
    const screen = nameOf(who), mode = faceMode();
    if (!net()[who] || mode === 'role') return own(who, size);
    if (mode === 'own' && avatarPicture('net:' + who)) return avatar(screen, 'none', size, 'net:' + who);
    return `<img class="forum-net-avatar" width="${size}" height="${size}" src="${esc(forumAvatar(screen))}" alt="网名头像" style="border-radius:50%;flex-shrink:0">`;
  };
  const badge = (who, roles) => who === 'me' ? '<span class="forum-tag me">我</span>' : roles.has(who) ? '<span class="forum-tag">角色</span>' : '';
  const busy = () => api.forumBusy?.();
  const urlFor = async id => {
    if (urls.has(id)) return urls.get(id);
    const photo = await api.getPhoto?.(id);
    const url = photo ? ctx.win.URL.createObjectURL(photo.blob) : '';
    urls.set(id, url);
    return url;
  };
  const listURL = async id => {
    if (!shown.has(id)) {
      const blob = await previewBlob(api, id);
      shown.set(id, blob ? ctx.win.URL.createObjectURL(blob) : await urlFor(id));
    }
    return shown.get(id);
  };
  const isDrawingPost = id => !!api.drawQueue?.().some(j => j.key === `forum:${id}`);

  async function hydratePictures(where) {
    if (!where) return;
    const ticket = epoch;
    for (const img of where.querySelectorAll('img[data-photo]')) {
      const id = img.dataset.photo;
      const url = await listURL(id);
      if (ticket !== epoch || v.disposed) return;
      if (!img.isConnected) continue;
      if (!url) {
        const box = img.closest('.forum-photo, .forum-card-thumb');
        if (box?.classList.contains('forum-photo')) box.replaceWith(Object.assign(ctx.doc.createElement('p'), {className: 'forum-photo-note', textContent: '配图已经从相册删掉了'}));
        else box?.remove();
        continue;
      }
      if (img.getAttribute('src') !== url) {
        if (img.closest('.forum-photo')) {
          img.addEventListener('load', () => {
            if (img.offsetWidth && img.offsetHeight) sizes.set(id, `width:${img.offsetWidth}px;height:${img.offsetHeight}px`);
          }, {once: true});
        }
        img.src = url;
      }
    }
  }

  function cardMedia(p) {
    if (p.photoId) {
      const url = shown.get(p.photoId);
      return `<span class="forum-card-thumb"><img data-photo="${esc(p.photoId)}"${url ? ` src="${esc(url)}"` : ''} alt=""></span>`;
    }
    if (!p.imageTags) return '';
    const text = p.imageState === 'waiting' && isDrawingPost(p.id)
      ? '配图正在画…'
      : p.imageState === 'failed'
        ? '含配图 · 进帖重画'
        : '含配图 · 进帖查看';
    return `<span class="forum-card-pic-badge">${icon('image')}<span>${text}</span></span>`;
  }

  function detailPicture(p) {
    if (p.photoId) {
      const size = sizes.get(p.photoId), url = shown.get(p.photoId);
      return `<button type="button" class="forum-photo" data-action="forum-view-photo" data-id="${esc(p.id)}"${size ? ` style="${size}"` : ''} aria-label="查看帖子配图"><img data-photo="${esc(p.photoId)}"${url ? ` src="${esc(url)}"` : ''} alt="${esc(p.title || nameOf(p.author))} 的配图"></button>`;
    }
    if (!p.imageTags) return p.imageRemoved ? '<p class="forum-photo-note">配图已经从相册删掉了</p>' : '';
    if (p.imageState === 'waiting') {
      if (isDrawingPost(p.id)) return '<p class="forum-photo-note">配图正在画……</p>';
      return `<button type="button" class="forum-photo-note is-btn" data-action="forum-draw-image" data-id="${esc(p.id)}">上次配图没有完成 · 点一下重试</button>`;
    }
    if (p.imageState === 'failed' && /密钥/.test(p.imageNote || '') && !api.drawReady?.()) return `<p class="forum-photo-note">${esc(p.imageNote)}，这张配图没有画</p>`;
    if (p.imageState === 'failed') return `<button type="button" class="forum-photo-note is-btn" data-action="forum-draw-image" data-id="${esc(p.id)}">${esc(p.imageNote || '配图没画出来')} · 点一下重画</button>`;
    return `<button type="button" class="forum-photo-note is-btn" data-action="forum-draw-image" data-id="${esc(p.id)}">这条帖子有配图 · 点一下画出来</button>`;
  }

  function card(p, roles) {
    return `<button type="button" class="forum-card" data-action="open-post" data-id="${esc(p.id)}">
      <span class="forum-author">${face(p.author, 28)}<b>${esc(nameOf(p.author))}</b>${badge(p.author, roles)}<time>${ago(p.at)}</time></span>
      ${p.title ? `<strong class="forum-title">${esc(p.title)}</strong>` : ''}<span class="forum-excerpt">${esc(p.text)}</span>${cardMedia(p)}
      <span class="forum-meta"><span>${icon('eye')}${count(p.heat)}</span><span>${icon('bubble')}${p.replies.length}</span><span${p.liked ? ' class="on"' : ''}>${icon('heart', p.liked)}${count(p.likes)}</span></span></button>`;
  }
  // Up to a couple of hundred posts: only those near the screen are on the page, and only their pictures are read.
  const feed = rowWindow({win: ctx.win, id: p => p.id, row: p => card(p, roles), filled: el => { hydratePictures(el).catch(() => {}); }});
  async function renderList(ticket) {
    const [all, hot] = await Promise.all([api.listForum(), api.forumHot()]);
    if (v.disposed || ticket !== epoch) return;
    posts = all;
    roles = characters();
    const tools = btn('forum-refresh', icon('refresh'), 'round-button', `aria-label="刷新：看看论坛上的新帖子" ${busy() ? 'disabled' : ''}`) + btn('forum-new', icon('add'), 'round-button', 'aria-label="发帖"') + btn('forum-options', icon('more'), 'round-button', 'aria-label="论坛设置"');
    v.draw(heading('论坛', tools, `Forum · ${posts.length}`)
      + (hot.length ? `<div class="forum-hot"><strong>${icon('star')}热搜</strong><ol>${hot.map((t, i) => `<li><span class="rank${i < 3 ? ' top' : ''}">${i + 1}</span>${esc(t)}</li>`).join('')}</ol></div>` : '')
      + (busy() ? '<p class="moments-busy" role="status">论坛正在刷新……</p>' : '')
      + (posts.length ? `<div class="forum-feed">${feed.html(posts)}</div>`
        : empty('论坛还没有帖子', '点右上角的刷新，角色和路人网友就会发帖、上热搜；也可以自己先发一个。每次刷新会调用一次模型。', 'bubble')));
    const box = v.root.querySelector('.forum-feed');
    if (box) feed.mount(box, v.root); else feed.stop();
  }
  async function renderPost(ticket) {
    const p = await api.getForumPost(open);
    if (v.disposed || ticket !== epoch) return;
    if (!p) { open = ''; return renderList(ticket); }
    feed.stop();
    const roles = characters();
    v.draw(heading('帖子', '', 'Forum')
      + `<article class="forum-post"><div class="forum-author">${face(p.author, 36)}<b>${esc(nameOf(p.author))}</b>${badge(p.author, roles)}<time>${ago(p.at)}</time></div>
        ${p.title ? `<h3 class="forum-title">${esc(p.title)}</h3>` : ''}${p.text ? `<p class="forum-text">${esc(p.text)}</p>` : ''}${detailPicture(p)}
        <div class="forum-meta"><span>${icon('eye')}${count(p.heat)} 热度</span>${btn('forum-like', icon('heart', p.liked) + count(p.likes), 'text-button' + (p.liked ? ' on' : ''), `aria-pressed="${p.liked}" aria-label="${p.liked ? '取消点赞' : '点赞'}"`)}${btn('forum-reply', icon('bubble') + '回复', 'text-button', `data-to=""`)}${btn('forum-more', icon('more'), 'text-button', 'aria-label="配图、转发或删除"')}</div></article>`
      + (busy() ? '<p class="moments-busy" role="status">大家正在回复……</p>' : '')
      + `<div class="forum-floors">${p.replies.map((r, i) => `<button type="button" class="forum-floor" data-action="${r.from === 'me' ? 'forum-my-reply' : 'forum-reply'}" data-to="${esc(r.from)}" data-reply="${esc(r.id)}">
          ${face(r.from, 30)}<span class="floor-body"><span class="floor-head"><b>${esc(nameOf(r.from))}</b>${badge(r.from, roles)}${r.from === p.author ? '<span class="forum-tag op">楼主</span>' : ''}<span class="floor-no">${i + 1}楼</span></span>
          <span class="floor-text">${r.to ? `回复 <b>${esc(nameOf(r.to))}</b>：` : ''}${esc(r.text)}</span></span>${r.from === 'me' ? '<span aria-label="回复菜单">⋯</span>' : ''}</button>`).join('') || '<p class="hint">还没有回复。</p>'}</div>`);
    hydratePictures(v.root).catch(() => {});
  }
  async function render() {
    const ticket = ++epoch;
    return open ? renderPost(ticket) : renderList(ticket);
  }

  /** Runs a model or drawing request in the background; the app shows it as busy and redraws when it ends. */
  function background(job, done) {
    render();
    job.then(result => { if (done) ctx.notify(done(result)); }).catch(error => ctx.notify(error.message, {error: true})).finally(() => render());
  }
  async function triggerDraw(post, customTags = '') {
    if (!api.forumDrawImage) { ctx.notify('当前环境不支持生成配图', {error: true}); return; }
    const paid = customTags ? api.drawQuote?.().free === false : (/Anlas|花钱/.test(post?.imageNote || '') || api.drawQuote?.().free === false);
    const ask = api.paidPrompt?.();
    if (paid && ask && !await ctx.confirm(ask.title, ask.text)) return;
    background(api.forumDrawImage(post.id, paid, customTags));
  }
  async function promptAndDraw(post) {
    const seed = post.imageTags || '';
    const tags = await editTags({
      doc: ctx.doc,
      text: seed,
      ask: (text, mode, wish) => api.tagText ? api.tagText(text, mode, wish) : Promise.reject(Error('看中文和改要在酒馆里用')),
      about: seed
        ? '这张帖子配图用的英文 tag。改了以后重画也用它；之前画的几版还在，可以左右滑着比。'
        : `填写用于生成「${post.title || '这条帖子'}」配图的英文 tag（也可用下方「按想法改」把中文描述转成 tag）。`,
    });
    if (!tags?.trim()) return false;
    await triggerDraw(post, tags.trim());
    return true;
  }
  async function viewPhoto(post, img) {
    const versions = [];
    for (const photoId of [...new Set([...(post.imageVersions || []), post.photoId].filter(Boolean))]) {
      const photo = await api.getPhoto?.(photoId);
      if (photo) versions.push({photoId, photo, src: await urlFor(photoId)});
    }
    if (v.disposed || !versions.length) return;
    const name = `论坛 · ${post.title || nameOf(post.author)}`, canDraw = !!api.forumDrawImage && (!!post.imageTags || post.author !== 'me');
    const current = async () => { const now = await api.getForumPost(post.id); if (!now) throw Error('这个帖子已经不在了'); return now; };
    const redraw = async tags => {
      const now = await current();
      const paid = api.drawQuote?.().free === false, ask = api.paidPrompt?.();
      if (paid && ask && !await ctx.confirm(ask.title, ask.text)) return false;
      background(api.forumDrawImage(now.id, paid, tags || ''));
    };
    const rewrite = async () => {
      const now = await current();
      return promptAndDraw(now);
    };
    const inDraw = async i => {
      const now = await current();
      const routeNames = api.getState().routes.map(r => r.name);
      const names = [...routeNames, api.userName?.() || myName()];
      const owner = now.author === 'me' || routeNames.includes(now.author) ? now.author : '';
      const text = [now.title, now.text].filter(Boolean).join('：');
      const tags = photoTags({text, tags: now.imageTags || '', owner, names});
      ctx.openDraw({...pictureInputs(api.getState(), photoPicture(api.getState(), {text, tags: now.imageTags || '', owner, names})), tag: tags, seed: Number(versions[i].photo.info?.find(row => row[0] === '种子')?.[1])});
    };
    let viewer;
    const safe = fn => async i => { viewer?.close(); try { return await fn(i); } catch (error) { ctx.notify(error.message, {error: true}); return false; } };
    const heart = await viewerHeart(api, i => versions[i].photoId, ctx.notify);
    if (v.disposed) return;
    viewer = openImageViewer({
      doc: ctx.doc,
      from: img,
      caption: [post.title, post.text].filter(Boolean).join('\n'),
      gallery: {
        items: versions.map(x => ({src: x.src, alt: post.title || post.text || '', info: x.photo.info})),
        index: Math.max(0, versions.findIndex(x => x.photoId === post.photoId)),
        onIndex: i => api.forumPickImage?.(post.id, versions[i].photoId).then(() => render(), error => ctx.notify(error.message)),
      },
      actions: [
        heart,
        downloadAction(ctx.doc, i => ({source: versions[i].photo.blob, name}), ctx.notify),
        shareAction(ctx.doc, i => ({source: versions[i].photo.blob, name}), ctx.notify),
        ...(canDraw ? [
          ...(post.imageTags ? [{label: '重画', run: safe(() => redraw())}] : []),
          {label: '改提示词再画', run: safe(rewrite)},
          ...(ctx.openDraw ? [{label: '在绘图中打开', run: safe(inDraw)}] : []),
          {label: '删除这版', danger: true, run: safe(async i => {
            if (!await ctx.confirm('删除这版配图？', versions.length > 1 ? '这条帖子换成别的一版。' : '这条帖子就没有配图了，之后可以再画。')) return false;
            await api.deletePhoto(versions[i].photoId);
            await render();
          })},
        ] : []),
        replacePicture(ctx, api, () => viewer.close(), async photoId => { await api.forumPickImage?.(post.id, photoId, true); await render(); }),
      ].filter(Boolean),
    });
  }

  function sheet(title, html, action, run) {
    const d = ctx.dialog(title, html);
    d.body.addEventListener('click', e => {
      const b = e.target.closest(`[data-action="${action}"]`); if (!b || b.disabled) return;
      e.preventDefault(); b.disabled = true;
      Promise.resolve().then(() => run(d)).catch(error => ctx.notify(error.message, {error: true})).finally(() => { if (d.live) b.disabled = false; });
    });
    d.body.querySelector('input,textarea')?.focus();
    return d;
  }
  /** 网名: the user's and the characters' screen names on the board; empty ones are made up on the next refresh. And how they
   *  look (0.9.47): the first character of the 网名, a picture the user picks for each, or the person's own picture. */
  function netNames() {
    const names = net(), people = ['me', ...(api.chatContacts?.() || []).map(c => c.name)];
    let mode = faceMode();
    const d = ctx.dialog('网名', '');
    const paint = () => {
      const typed = Object.fromEntries([...d.body.querySelectorAll('[data-field^="net-"]')].map(el => [el.dataset.field.slice(4), el.value]));
      const row = who => {
        const value = typed[who] ?? names[who] ?? '', label = who === 'me' ? '我的网名' : who;
        const pic = mode === 'own' ? `<button type="button" class="net-face" data-action="net-face" data-who="${esc(who)}" aria-label="给${esc(label)}换头像">${avatarPicture('net:' + who) ? avatar(value || label, 'none', 36, 'net:' + who) : `<img width="36" height="36" src="${esc(forumAvatar(value || label))}" alt="" style="border-radius:50%">`}<small>换</small></button>` : '';
        return `<div class="net-row">${pic}${field(label, input('net-' + who, value, 'text', `maxlength="30" placeholder="${who === 'me' ? `空着就显示「${esc(myName())}」` : '空着就让它起一个'}"`))}</div>`;
      };
      d.body.innerHTML = `<p class="help-copy">论坛上大家都用网名，路人和角色只看得到网名，不知道背后是谁。角色的网名空着的话，下次刷新论坛时会按人设起一个，之后一直用它。</p>
        <div class="field"><span>网名头像</span><div class="segmented" style="margin:0">${[['initial', '网名首字'], ['own', '自己设'], ['role', '本人头像']].map(([k, t]) => `<button type="button" data-action="net-mode" data-mode="${k}" aria-pressed="${mode === k}">${t}</button>`).join('')}</div></div>
        ${mode === 'role' ? '<p class="hint" data-keep-hint>网名照样显示，但头像是本人的，一眼就认得出是谁。</p>' : mode === 'own' ? '<p class="hint" data-keep-hint>点左边的头像换一张；没换的还是网名首字。</p>' : ''}
        <div class="group pad">${people.map(row).join('')}</div>
        <div class="actions">${btn('net-save', '保存', 'primary')}</div>`;
    };
    paint();
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      if (b.dataset.action === 'net-mode') { mode = b.dataset.mode; api.saveChatOptions({netFace: mode}); paint(); render(); return; }
      if (b.dataset.action === 'net-face') { const picked = await pickPicture(b.dataset.who); if (picked !== undefined) { api.saveChatOptions({avatars: {['net:' + b.dataset.who]: picked}}); ctx.win.setTimeout(paint, 400); } return; }
      if (b.dataset.action !== 'net-save') return;
      const patch = {};
      for (const el of d.body.querySelectorAll('[data-field^="net-"]')) patch[el.dataset.field.slice(4)] = el.value.trim() || null;
      try { api.saveChatOptions({netNames: patch}); d.close(); ctx.notify('网名已保存'); render(); } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }
  async function pickPicture(who = '') {
    const cur = who ? api.getState().chat.avatars?.['net:' + who] : null;
    const selected = await pickReplacement(ctx, api, {
      title: '选一张头像', accept: 'image/*', over: true,
      selected: cur?.kind === 'photo' ? cur.photoId : '',
      selectedBuiltin: cur?.kind === 'builtin' ? cur.avatarId : '',
      builtinAvatars: true,
      actions: [{value: 'reset', label: '恢复网名首字'}],
    });
    if (!selected) return undefined;
    if (typeof selected === 'string') return {kind: 'photo', photoId: selected};
    if (selected.builtinId) return {kind: 'builtin', avatarId: selected.builtinId};
    if (selected.action === 'reset') return null;
    if (!/^image\//.test(selected.type)) { ctx.notify('请选择图片文件'); return undefined; }
    return {kind: 'photo', photoId: (await api.addPhoto({name: selected.name, blob: selected})).id};
  }
  function newPost() {
    let chosen = '';
    const d = sheet('发帖', `<p class="hint forum-as">以「${esc(nameOf('me'))}」发帖 ${btn('net-names', '改网名', 'text-button')}</p>${field('标题', input('title', '', 'text', 'maxlength="60" placeholder="一句话说清楚想聊什么"'))}${field('正文', textArea('text', '', 'rows="5" maxlength="2000" placeholder="写点什么…"'))}
      <div data-forum-attach></div>
      <div class="actions">${btn('send-post', icon('send') + '发布', 'primary')}</div>`, 'send-post', async d => {
      const title = d.body.querySelector('[data-field=title]').value.trim(), text = d.body.querySelector('[data-field=text]').value.trim();
      if (!text && !chosen) throw Error('正文写点什么，或者选一张配图再发');
      const post = await api.postForum({title, text, ...(chosen ? {photoId: chosen} : {})});
      d.close(); open = post.id;
      if (api.forumReact) background(api.forumReact(post.id), () => '有人回复了你的帖子'); else render();
    });
    function showAttach() {
      const box = d.body.querySelector('[data-forum-attach]'), id = chosen;
      if (!box) return;
      box.innerHTML = `${id ? '<div class="forum-attach-preview"><img alt="已选的配图"></div>' : ''}
        <div class="actions">${btn('pick-post-photo', icon('image') + (id ? '换一张' : '添加配图'), 'secondary small')}${id ? btn('remove-post-photo', '移除配图', 'text-button small') : ''}</div>`;
      if (id) listURL(id).then(url => {
        if (url && d.live && id === chosen) { const img = box.querySelector('img'); if (img) img.src = url; }
      }).catch(() => {});
    }
    showAttach();
    d.body.addEventListener('click', async e => {
      if (e.target.closest('[data-action=net-names]')) { e.preventDefault(); d.close(); netNames(); return; }
      if (e.target.closest('[data-action=pick-post-photo]')) {
        e.preventDefault();
        const id = await pickReplacement(ctx, api, {title: '选择帖子配图', device: false, over: true, selected: chosen});
        if (id) { chosen = id; showAttach(); }
        return;
      }
      if (e.target.closest('[data-action=remove-post-photo]')) {
        e.preventDefault(); chosen = ''; showAttach();
      }
    });
  }
  function replyTo(to = '') {
    const named = to && to !== 'me';
    sheet(named ? `回复 ${nameOf(to)}` : '回复', `${field('回复', textArea('text', '', `rows="3" maxlength="500" placeholder="${named ? '回复 ' + esc(nameOf(to)) : '说点什么…'}"`))}<div class="actions">${btn('send-reply', icon('send') + '发送', 'primary')}</div>`, 'send-reply', async d => {
      const text = d.body.querySelector('[data-field=text]').value.trim();
      if (!text) throw Error('写点什么再发送');
      const {reply} = await api.replyForum(open, {text, ...(named ? {to} : {})});
      d.close();
      if (api.forumReply) background(api.forumReply(open, reply.id)); else render();
    });
  }
  async function options() {
    const picked = await menu(ctx, '论坛', [
      {key: 'net-names', icon: 'edit', label: '网名', note: '你和角色在论坛上用的名字'},
      {key: 'auto-forum', icon: 'refresh', label: '配图与自动刷新', note: '控制帖子自动配图，以及按正文回复间隔自动发新帖'},
      {key: 'edit-prompt', icon: 'edit', label: '帖子怎么写', note: '聊天预设里勾了「论坛」的规则（默认是「论坛口吻」）'},
      {key: 'clear-forum', icon: 'trash', label: '清空论坛', note: '所有帖子、回复和热搜', danger: true}]);
    if (picked === 'edit-prompt') { ctx.open('presets'); ctx.showPresetKind?.('chat'); }
    if (picked === 'net-names') netNames();
    if (picked === 'auto-forum') {
      const o=api.getState().forum||{auto:false,every:8,dailyMax:4,images:true};
      const d=ctx.dialog('论坛配图与自动刷新',`<div class="group pad">
        ${toggle('forum-images','帖子配图',o.images!==false,'有画面感的帖子会用绘图 App 里选的引擎画一张配图。只自动画不花钱的（NovelAI 免费档内、ComfyUI）；需要扣 Anlas 或花钱的图，要你点一下确认。引擎没配好时只显示文字。')}
        ${toggle('forum-auto','自动刷新论坛',o.auto,'打开后，每隔几条正文回复生成一次新帖子和热搜，会调用文字模型并消耗额度。')}
        ${field('每几条正文回复刷新一次',input('forum-every',o.every,'number','min="1" max="100" step="1"'))}
        ${field('每天最多自动刷新几次',input('forum-dailyMax',o.dailyMax,'number','min="1" max="30" step="1"'))}
      </div>`);
      d.body.addEventListener('change',e=>{const el=e.target.closest('[data-field]');if(!el?.dataset.field.startsWith('forum-'))return;try{api.saveForum({[el.dataset.field.slice(6)]:el.type==='checkbox'?el.checked:Number(el.value)});}catch(error){ctx.notify(error.message,{error:true});}});
    }
    if (picked === 'clear-forum' && await ctx.confirm('清空论坛？', '所有帖子、回复和热搜都会删除，配图还留在相册里。')) { await api.clearForum(); open = ''; await render(); ctx.notify('论坛已清空'); }
  }

  v.back = () => { if (!open) return false; open = ''; render(); return true; };
  /** A post shared into a chat, opened from there (gone since: the list). */
  v.openPost = id => { open = String(id || ''); render().catch(() => {}); };
  v.refresh = () => render();
  const baseDispose = v.dispose;
  v.dispose = () => {
    epoch++;
    feed.stop();
    for (const url of new Set([...urls.values(), ...shown.values()])) if (url) ctx.win.URL.revokeObjectURL(url);
    urls.clear(); shown.clear();
    baseDispose?.();
  };
  v.on('click', '[data-action]', async el => {
    const post = posts.find(p => p.id === open);
    switch (el.dataset.action) {
      case 'forum-refresh': background(api.forumRefresh(), made => `刷出了 ${made.length} 个新帖子`); break;
      case 'forum-new': newPost(); break;
      case 'forum-options': options(); break;
      case 'net-names': netNames(); break;
      case 'open-post': open = el.dataset.id; await render(); break;
      case 'forum-like': { const p = await api.getForumPost(open); if (p) { await api.likeForum(open, !p.liked); await render(); } break; }
      case 'forum-reply': replyTo(el.dataset.to || ''); break;
      case 'forum-view-photo': {
        const p = await api.getForumPost(el.dataset.id || open);
        const img = el.querySelector('img');
        if (p && img?.src) await viewPhoto(p, img);
        break;
      }
      case 'forum-draw-image': {
        const p = await api.getForumPost(el.dataset.id || open);
        if (p) await triggerDraw(p);
        break;
      }
      case 'forum-my-reply': {
        const id = open, replyId = el.dataset.reply;
        const picked = await menu(ctx, '我的回复', [{key: 'retry', icon: 'refresh', label: '重试', note: '让大家再回一次'}, {key: 'delete', icon: 'trash', label: '删除', danger: true}]);
        if (picked === 'retry' && api.forumReply) background(api.forumReply(id, replyId));
        if (picked === 'delete' && await ctx.confirm('删除这条回复？')) { await api.deleteForumReply(id, replyId); await render(); }
        break;
      }
      // 0.9.35: 转发 to a chat (论坛 × 聊天), 配图 and 删除 live under ⋯.
      case 'forum-more': {
        const p = post || await api.getForumPost(open);
        if (!p) break;
        const picked = await menu(ctx, p.title || '帖子', [
          ...(!p.photoId && api.forumDrawImage ? [{key: 'draw', icon: 'image', label: p.imageTags ? '画出配图' : 'AI 生成配图', note: p.imageTags ? '用已有配图描述绘制一张配图' : '写一句画面描述，给这条帖子生成配图'}] : []),
          {key: 'pick-photo', icon: 'image', label: p.photoId ? '更换配图' : '从相册配图', note: '从相册选一张图附在帖子里'},
          {key: 'share', icon: 'share', label: '转发', note: '发给联系人或群，TA 读得到帖子'},
          {key: 'delete', icon: 'trash', label: '删除', note: '帖子和下面的回复', danger: true},
        ]);
        if (picked === 'draw') {
          if (p.imageTags) await triggerDraw(p);
          else await promptAndDraw(p);
        }
        if (picked === 'pick-photo') {
          const photoId = await pickReplacement(ctx, api, {title: '选择帖子配图', device: false, over: true, selected: p.photoId || ''});
          if (photoId) { await api.forumPickImage?.(p.id, photoId, true); await render(); ctx.notify('帖子配图已更新'); }
        }
        if (picked === 'share') await shareToChat(ctx, {title: '转发给…', what: '帖子', message: {kind: 'post', post: {id: p.id, title: p.title || '', author: nameOf(p.author), text: String(p.text || '').slice(0, 600)}}});
        if (picked === 'delete' && await ctx.confirm('删除这个帖子？', '帖子和下面的回复会一起删除。')) { await api.deleteForum(open); open = ''; await render(); }
        break;
      }
    }
  });
  render().catch(error => ctx.notify(error.message));
  return v;
}

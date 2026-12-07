// 衣柜 (0.9.29): clothes for the user and for this card's roles (角色 App). A photo goes in and a model that sees says
// what it is (name, category, words); a tap picks pieces: 穿上 tells the next story reply once, 去搭配 has the model put
// an outfit together from them (or design one from a wish), kept as 存过的搭配 and drawn as a 试穿图. When the story
// changes someone's clothes, 正在穿 follows (host-wardrobe.js). The documents are core/wardrobe.js; photos stay in the album.
import {createView, esc, btn, heading, help, empty, avatar, groupTitle, menu, field, select, input, textArea} from './common.js';
import {icon} from './icons.js';
import {eachThumb, previewBlob} from './thumbs.js';
import {pickReplacement} from './replacement-album.js';
import {openAlbum} from './album-viewer.js';
import {openImageViewer} from '../image-viewer.js';
import {genderOf, hasEnglishTags} from '../core/draw.js';
import {SHARED_OWNER, WARDROBE_RECOGNITION_BATCH, WARDROBE_RECOGNITION_MAX, WARDROBE_DRAW_MAX, WARDROBE_PHOTO_MAX, WARDROBE_CATEGORIES, WARDROBE_LIMITS, ownerKey, ownerName, styleTags, wearTags, wardrobePhotos, wornClothingTags, validClothingTags} from '../core/wardrobe.js';
import {shareToChat} from './share-to-chat.js';
import {nameCategory, wardrobeSettings, sharedWardrobeMenu} from './wardrobe-manage.js';
import {mountSwipeList, swipeRow} from './swipe-list.js';

const PHOTO_TYPES = 'image/png,image/jpeg,image/webp';
const HANGER_HOOK_SVG = '<svg class="wardrobe-hook-svg" viewBox="0 0 40 16" fill="none" aria-hidden="true"><path d="M20 1.5C17.9 1.5 16.6 2.8 16.6 4.4C16.6 5.6 17.5 6.4 18.9 7L20 7.5V9.6M20 9.6L6.5 14.8M20 9.6L33.5 14.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ROD_BAR = '<div class="wardrobe-rod" aria-hidden="true"><span class="wardrobe-rod-cap"></span><span class="wardrobe-rod-rail"></span><span class="wardrobe-rod-cap"></span></div>';
const UNSORTED = '未分类';
/** Pieces put in at once (each is a request to the model that sees). */
const AT_ONCE = 30;
/** Faces in the row while there are many (0.9.33), with 「全部 N」 after them; up to one more, everyone is shown. */
const ROW = 6;
const RECENT_KEY = 'sttts-wardrobe-recent';
const BATCH_KEY = 'sttts-wardrobe-recognition-batch';
const extOf = blob => /png/.test(blob?.type || '') ? 'png' : /webp/.test(blob?.type || '') ? 'webp' : 'jpg';
const fileSafe = name => String(name || '').replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 20) || '我';
const HELP = '衣柜是你和这张卡的角色（角色 App 里的）的，点上面的头像换人。\n放进照片后，能看图的文字模型会认出名字、分类和描述；也可以在单品详情里自己写，还能补充正面、背面或细节图（最多 4 张），以及选填英文绘图 tag（穿上后正文出图会自动带入）。\n点图片或名称查看单品，点详情里的图片看大图并翻看多张。长按衣物打开快捷菜单，点「多选」后点缩略图勾选：「穿上」让下一次正文写进这身衣着（只这一次，之后跟着剧情走）；「去搭配」用选中的衣服搭一套，什么都没选就从整个衣柜挑。\n存过的搭配点 ⋯ → 编辑，可以改描述、填英文绘图 tag，或自己上传 1–4 张实拍配图。\n正文里有人换了衣服，「正在穿」会跟着变。\n试穿图用绘图引擎画，要花钱时先问你。\n放进来的照片在相册的「衣柜」里，试穿图在「衣柜试穿」里。';

export function wardrobeApp(ctx) {
  const {api, win} = ctx, v = createView(ctx, 'wardrobe'), urls = new Map(), drafts = new Map(), recognizing = new Set();
  let setSwipes = [];
  // owner: whose 衣柜 is open ('me' or 'role:<name>'); tab: 衣柜 or 搭配; picked: the pieces tapped (this owner's).
  let owner = 'me', tab = 'closet', filter = '', picked = new Set(), all = {items: [], sets: [], wears: [], categories:[...WARDROBE_CATEGORIES], candidates:[]}, turn = 0, soon = 0, suggesting = false, drawing = false, saving = false;
  v.pagePath = () => catalogOpen ? ['catalog'] : [];
  const me = () => api.userName?.() || '我';
  const who = (key = owner) => ownerName(key, me());
  let personalStyle = '', catalogStyle = '';
  const currentWear = (key = owner) => all.wears.find(w => w.owner === key);
  const wornBadge = '<span class="wardrobe-worn">正在穿</span>';
  const badge = id => currentWear()?.items?.includes(id) || currentWear()?.setId === id ? wornBadge : '';
  const refsFor = (key = owner) => all.candidates?.find(row => row.owner === key)?.refs || [];
  const validRefs = key => new Set([...all.items.filter(x => x.owner === key || x.shared), ...all.sets.filter(s => s.owner === key)].map(x => x.id));
  const categoryNames = () => all.categories || WARDROBE_CATEGORIES;
  const options = values => [['','全部'], ...[...new Set(values)].filter(Boolean).map(value => [value,value])];
  const catalogueMatches = (items = all.items) => items.filter(x => x.shared && (!catalogCut || x.cut === catalogCut)
    && (!catalogAge || x.age === catalogAge) && (!catalogCategory || (x.category || UNSORTED) === catalogCategory)
    && (!catalogStyle || x.collections?.includes(catalogStyle)));
  const styleSelect = (key, selected, items) => styleTags(items).length ? field('风格标签',select(key, selected, options(styleTags(items)))) : '';
  function owners() {
    let roles = [];
    try { roles = (api.chatContacts?.() || []).filter(c => c.source === 'role'); } catch { /* closed */ }
    const list = [{key: 'me', name: me(), engine: 'none', pic: 'me'}];
    for (const c of roles) { const key = ownerKey(c.name); if (!list.some(o => o.key === key)) list.push({key, name: c.name, engine: c.engine || 'none', pic: c.name}); }
    return list;
  }
  // Switched to lately (this browser only): with many people, they stay in the row.
  const recent = () => { try { const got = JSON.parse(win.localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(got) ? got.filter(x => typeof x === 'string').slice(0, 12) : []; } catch { return []; } };
  const noteRecent = key => { try { win.localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...recent().filter(x => x !== key)].slice(0, 12))); } catch { /* this visit only */ } };
  /**
   * The row: everyone while they fit. With more, the user, whoever is open, those in the story just now and those switched
   * to lately, ROW of them in the list's order (a tap never moves a face), then 「全部 N」.
   */
  function shownOwners(list) {
    if (list.length <= ROW + 1) return list;
    let present = [];
    try { present = api.wardrobePresent?.() || []; } catch { /* closed */ }
    const keep = new Set();
    for (const key of ['me', owner, ...present, ...recent(), ...list.map(o => o.key)]) { if (keep.size >= ROW) break; if (list.some(o => o.key === key)) keep.add(key); }
    return list.filter(o => keep.has(o.key));
  }
  const pending = key => all.wears.some(w => w.owner === key && w.pending);
  const face = (o, size = 40, attr = 'data-owner') => `<button type="button" class="wardrobe-owner" ${attr}="${esc(o.key)}" data-find="${esc(o.name.toLowerCase())}" aria-pressed="${o.key === owner}">${avatar(o.name, o.engine, size, o.pic)}<span>${esc(o.name)}</span>${pending(o.key) ? '<i class="wardrobe-dot" aria-label="有要穿上的"></i>' : ''}</button>`;
  /** 「全部 N」: everyone, as a grid of faces with a box to find someone by name. */
  function ownersSheet() {
    const list = owners();
    const d = ctx.dialog(`全部 ${list.length} 个人`, `<div class="picker-search"><input type="search" data-owner-search placeholder="找人" aria-label="找人" autocomplete="off"></div>
      <div class="wardrobe-people">${list.map(o => face(o, 48, 'data-pick-owner')).join('')}</div><p class="hint" data-owner-none hidden>没有找到这个名字</p>`);
    const box = d.body.querySelector('[data-owner-search]');
    box.addEventListener('input', () => {
      const q = box.value.trim().toLowerCase();
      let any = false;
      for (const el of d.body.querySelectorAll('[data-pick-owner]')) { const hit = !q || el.dataset.find.includes(q); el.hidden = !hit; any ||= hit; }
      d.body.querySelector('[data-owner-none]').hidden = any;
    });
    d.body.addEventListener('click', e => {
      const key = e.target.closest('[data-pick-owner]')?.dataset.pickOwner;
      if (!key) return;
      d.close();
      switchTo(key);
    });
  }
  function switchTo(key) {
    if (key === owner) return;
    owner = key; picked = new Set(); filter = ''; personalStyle = '';
    noteRecent(key);
    render();
  }
  const draft = (key = owner) => { if (!drafts.has(key)) drafts.set(key, {mode: 'closet', wish: '', result: '', photoId: '', setId: ''}); return drafts.get(key); };
  const cardKey=()=>api.wardrobeCardKey?.() || '';
  const prefKey=(card)=> 'sttts-closet:'+JSON.stringify([card,owner]);
  const groupsKey=(card)=> 'sttts-closet-groups:'+JSON.stringify(card);
  function sharedPrefs() {
    try {
      const card = cardKey(), pref = JSON.parse(win.localStorage.getItem(prefKey(card))) || {};
      // Before per-person groups, one group selection applied to everyone on the card.
      const groups = pref.groups ?? JSON.parse(win.localStorage.getItem(groupsKey(card)));
      return {...pref, groups: Array.isArray(groups) ? groups : []};
    } catch { return {groups: []}; }
  }
  function defaultCut() {
    const gender = owner === 'me' ? '' : genderOf(ctx.routeFor?.(who())?.appearance);
    return gender === 'girl' ? '女装' : gender === 'boy' ? '男装' : '中性';
  }
  function matchesBorrow(item, pref, cut) {
    return (cut === '*' || item.cut === cut || item.cut === '中性')
      && (!pref.age || !item.age || item.age === pref.age)
      && (!pref.groups.length || item.collections?.some(g => pref.groups.includes(g)));
  }
  function mine() {
    const pref = sharedPrefs(), cut = pref.on && (pref.cut || defaultCut());
    return all.items.filter(x => x.owner === owner || (pref.on && x.shared && matchesBorrow(x, pref, cut)));
  }
  function pictureButton(x, busy = false) {
    const url = urls.get(x.photoId), count = wardrobePhotos(x).length;
    return `<button type="button" class="wardrobe-pic" data-action="item-card-photo" data-id="${esc(x.id)}" aria-label="${picked.size ? '选择' : '查看'} ${esc(x.name)}"${picked.size ? ` aria-pressed="${picked.has(x.id)}"` : ''}>
      <img loading="lazy" decoding="async" draggable="false" data-photo="${esc(x.photoId)}" alt=""${url ? ` src="${esc(url)}"` : ''}>${busy ? '<span class="wardrobe-scan">正在识别…</span>' : ''}${count > 1 ? `<span class="wardrobe-photo-count" aria-label="共 ${count} 张照片">${count}</span>` : ''}<span class="wardrobe-check" aria-hidden="true">${icon('check')}</span></button>`;
  }
  const textCard = x => '<button type="button" class="wardrobe-pic" data-action="item-card-photo" data-id="' + esc(x.id) +
    '" aria-label="' + esc((picked.size ? '选择 ' : '查看 ') + x.name) + '"' + (picked.size ? ' aria-pressed="' + picked.has(x.id) + '"' : '') +
    '><span class="wardrobe-words">' + esc(x.description) + '</span><span class="wardrobe-check" aria-hidden="true">' + icon('check') + '</span></button>';
  const catalogTile = x => `<div class="wardrobe-catalog-item${x.photoId ? '' : ' text-only'}" data-item="${esc(x.id)}" data-selected="${picked.has(x.id)}">
    <span class="wardrobe-hook" aria-hidden="true">${HANGER_HOOK_SVG}</span>
    ${x.photoId ? pictureButton(x) : textCard(x)}
    <button type="button" class="wardrobe-catalog-label" data-catalog-id="${esc(x.id)}"><strong>${esc(x.name)}</strong>
    <small>${esc([x.category, x.cut || '未标款式'].filter(Boolean).join(' · '))}</small></button>${badge(x.id)}</div>`;
  let catalogOpen = false, ownerScroll = 0, catalogCut = '', catalogAge = '', catalogCategory = '';
  function catalogPage() {
    const items = all.items.filter(x => x.shared);
    if (!styleTags(items).includes(catalogStyle)) catalogStyle = '';
    if (catalogCategory && !items.some(x => (x.category || UNSORTED) === catalogCategory)) catalogCategory = '';
    if (catalogAge && !items.some(x => x.age === catalogAge)) catalogAge = '';
    const visible = catalogueMatches(items);
    const sections = new Map();
    for (const item of visible) {
      for (const tag of catalogStyle ? [catalogStyle] : item.collections?.length ? item.collections : ['']) {
        if (!sections.has(tag)) sections.set(tag, []);
        sections.get(tag).push(item);
      }
    }
    const groups = [...sections].sort(([a], [b]) => a && b ? a.localeCompare(b) : Number(!a) - Number(!b))
      .map(([tag, clothes]) => `<section class="wardrobe-rack-section" data-catalog-group="${esc(tag)}">${groupTitle((tag || '未分组') + ' · ' + clothes.length + ' 件')}<div class="wardrobe-rack">${ROD_BAR}<div class="wardrobe-grid"${picked.size ? ' data-picking' : ''}>${clothes.map(catalogTile).join('')}</div></div></section>`).join('');
    const tools = help('点 ⋯ 添加衣物或导入、导出衣柜包。点图查看和编辑，长按打开快捷菜单。衣物可同时属于多个风格分组。')
      + btn('catalog-menu', icon('more'), 'round-button', 'aria-label="通用衣柜操作" title="通用衣柜操作" aria-haspopup="dialog"');
    const tabs = ['', '女装', '男装', '中性'].map(cut => seg('catalog-cut', cut, cut || '全部', catalogCut)).join('');
    const summary = [catalogCategory,catalogAge,catalogStyle].filter(Boolean).join(' · ');
    v.draw(heading('通用衣柜', tools, `Shared Wardrobe · ${items.length} 件`)
      + `<div class="segmented wardrobe-tabs" role="group" aria-label="衣物款式">${tabs}</div>
        <details class="wardrobe-refine" data-group="catalog-filters" ${summary ? 'open' : ''}><summary>筛选${summary ? ' · ' + esc(summary) : ''}</summary>
        ${field('分类', select('catalog-category', catalogCategory, options([...categoryNames().filter(c => items.some(x => x.category === c)), ...(items.some(x => !x.category) ? [UNSORTED] : [])])))}
        ${field('年龄段', select('catalog-age', catalogAge, options(items.map(x => x.age))))}
        ${styleSelect('catalog-style', catalogStyle, items)}</details>`
      + (groups || (items.length ? empty('没有符合筛选的衣物', '', 'hanger') + btn('catalog-reset','清除筛选','secondary') :
        empty('通用衣柜还是空的','','hanger'))) + (picked.size ? bar() : ''));
    thumbs();
  }
  function sharedSettings() {
    const key = prefKey(cardKey()), pref = sharedPrefs(), items = all.items.filter(x => x.shared);
    const groups = [...new Set([...items.flatMap(x => x.collections || []), ...pref.groups])].sort();
    const ages = [...new Set([pref.age, ...items.map(x => x.age)].filter(Boolean))].sort();
    const automatic = defaultCut();
    const cuts = [['', '自动 · ' + automatic], ['女装','女装和中性'], ['男装','男装和中性'], ['中性','仅中性'], ['*','全部款式']];
    const groupButtons = groups.map(g => `<button type="button" class="wardrobe-filter" data-group="${esc(g)}" aria-pressed="${pref.groups.includes(g)}">${esc(g)}</button>`).join('');
    const d = ctx.dialog('通用衣柜设置', `<div class="group pad"><label class="setting-row">为${esc(who())}使用通用衣柜<input class="switch" type="checkbox" data-shared-on ${pref.on ? 'checked' : ''}></label>
      <div data-preferences ${pref.on ? '' : 'hidden'}>
      ${field('款式',select('borrow-cut',pref.cut || '',cuts,'data-cut'),'自动按角色外貌选款式，未识别时使用中性款。')}
      ${field('年龄段',select('borrow-age',pref.age || '',[['','全部'],...ages.map(k => [k,k])],'data-age'))}
      ${groups.length ? `<div class="field"><span>风格标签${help('可多选，留空时使用所有风格。')}</span><div class="wardrobe-cats">${groupButtons}</div></div>` : ''}
      <small data-borrow-count aria-live="polite"></small></div><div class="actions">${btn('apply','保存','primary')}</div></div>`);
    const q = selector => d.body.querySelector(selector);
    const draftPrefs = () => ({
      on: q('[data-shared-on]').checked, cut: q('[data-cut]').value, age: q('[data-age]').value,
      groups: [...d.body.querySelectorAll('[data-group][aria-pressed=true]')].map(el => el.dataset.group)
    });
    function preview() {
      const selected = draftPrefs();
      q('[data-preferences]').hidden = !selected.on;
      const count = items.filter(x => x.owner !== owner && matchesBorrow(x, selected, selected.cut || automatic)).length;
      q('[data-borrow-count]').textContent = `符合条件的通用衣物 · ${count} 件`;
    }
    d.body.onchange = preview;
    d.body.onclick = e => {
      const group = e.target.closest('[data-group]');
      if (group) {
        group.setAttribute('aria-pressed', String(group.getAttribute('aria-pressed') !== 'true'));
        preview(); return;
      }
      if (e.target.closest('[data-action=apply]')) {
        try { win.localStorage.setItem(key, JSON.stringify(draftPrefs())); }
        catch { ctx.notify('设置保存失败，请检查浏览器存储', {error:true}); return; }
        picked.clear(); drafts.delete(owner); d.close(); render();
      }
    };
    preview();
  }
  const seg = (action, value, label, now) => `<button type="button" data-action="${action}" data-value="${value}" aria-pressed="${value === now}">${esc(label)}</button>`;

  // ---------- drawing the page ----------
  function ownersRow(list) {
    const shown = shownOwners(list), hidden = list.filter(o => !shown.includes(o));
    const more = hidden.length ? `<button type="button" class="wardrobe-owner wardrobe-all" data-action="owners-all" aria-label="全部 ${list.length} 个人"><span class="avatar none" style="--s:40px">${icon('group')}</span><span>全部 ${list.length}</span>${hidden.some(o => pending(o.key)) ? '<i class="wardrobe-dot" aria-label="有要穿上的"></i>' : ''}</button>` : '';
    return `<div class="wardrobe-owners" role="group" aria-label="谁的衣柜" data-keep-scroll="owners">${shown.map(o => face(o)).join('')}${more}</div>`;
  }
  function wearCard(wear) {
    const state = wear.pending ? '下一次正文会写进去' : wear.from === 'story' ? '正文里换的' : '已经写进正文';
    const detailed = wear.from === 'story' && wear.pieces?.length;
    const hasTags = !!wornClothingTags(all, wear.owner);
    return `<div class="wardrobe-wear${wear.pending ? ' pending' : ''}"><div class="wardrobe-wear-body"><div class="wardrobe-wear-top"><span class="wardrobe-wear-tag" aria-hidden="true"><i></i>LOOK</span><small>正在穿 · ${state}${hasTags ? ' · 出图带入服装 tag' : ''}</small></div><p>${esc(wear.text)}</p>
      ${detailed ? `<div class="wardrobe-wear-actions">${btn('wear-detail', '查看穿搭', 'text-button')}${btn('wear-tryon', '画试穿图', 'text-button')}${btn('wear-save', '存成一套', 'text-button')}</div>` : ''}</div>${btn('wear-off', '脱下', 'text-button wardrobe-wear-off')}</div>`;
  }
  function tile(x) {
    const busy = recognizing.has(x.id), id = esc(x.id), name = esc(x.name);
    const pic = x.photoId ? pictureButton(x, busy) : textCard(x);
    return `<div class="wardrobe-item${x.photoId ? '' : ' text-only'}" data-flip="wardrobe:${id}" data-item="${id}" data-selected="${picked.has(x.id)}"><span class="wardrobe-hook" aria-hidden="true">${HANGER_HOOK_SVG}</span>${pic}
      <button type="button" class="wardrobe-name" data-action="item-edit" data-id="${id}">${name}</button>${badge(x.id)}
      ${hasEnglishTags(x.naiTags) && !x.photoId ? '<span class="wardrobe-todo">已存绘图标签</span>' : x.description || busy ? '' : '<span class="wardrobe-todo">待写描述</span>'}</div>`;
  }
  function closet(list) {
    if (!list.length) return empty('衣柜还是空的', '点右上角的 ⋯ 添加衣物', 'hanger');
    const counts = Object.create(null);
    for (const x of list) counts[x.category || UNSORTED] = (counts[x.category || UNSORTED] || 0) + 1;
    const cats = [...categoryNames(), UNSORTED].filter(c => counts[c]);
    if (filter !== '' && !counts[filter]) filter = '';
    if (!styleTags(list).includes(personalStyle)) personalStyle = '';
    const styleRefine = styleTags(list).length ? '<details class="wardrobe-refine" data-group="closet-filters" ' + (personalStyle ? 'open' : '') + '><summary>筛选' + (personalStyle ? ' · ' + esc(personalStyle) : '') + '</summary>' + styleSelect('closet-style', personalStyle, list) + '</details>' : '';
    const shown = list.filter(x => (filter === '' || (x.category || UNSORTED) === filter) && (!personalStyle || x.collections?.includes(personalStyle)));
    return styleRefine + (cats.length > 1 ? `<div class="wardrobe-filters" role="group" aria-label="按分类看" data-keep-scroll="filters">${[['', `全部 ${list.length}`], ...cats.map(c => [c, `${c} ${counts[c]}`])].map(([key, label]) => `<button type="button" class="wardrobe-filter" data-filter="${esc(key)}" aria-pressed="${key === filter}">${esc(label)}</button>`).join('')}</div>` : '')
      + (shown.length ? `<div class="wardrobe-rack">${ROD_BAR}<div class="wardrobe-grid"${picked.size ? ' data-picking' : ''}>${shown.map(tile).join('')}</div></div>` : empty('没有符合筛选的衣物', '', 'hanger'));
  }
  const act = (key, name, label, style = '') => `<button type="button" class="select-act${style}" data-action="${key}">${icon(name)}<span>${label}</span></button>`;
  const bar = () => `<div class="select-bar wardrobe-bar" role="toolbar" aria-label="选中的衣服"><div class="select-head"><span data-picked-count>已选 ${picked.size} 件</span>${btn('pick-clear', '清空', 'text-button')}</div><div class="select-acts">${catalogOpen ? act('pick-wear', 'hanger', '穿上') : act('pick-wear', 'hanger', '穿上') + act('pick-outfit', 'wand', '去搭配')}${api.wardrobeDrawItems ? act('pick-draw', 'paint', '批量出图') : ''}${act('pick-delete', 'trash', '拿出衣柜', ' select-danger')}</div></div>`;
  const setActions = [{key:'rename', icon:'edit', label:'编辑'}, {key:'delete', icon:'trash', label:'删除', danger:true}];
  const setRow = s => {
    const photos = wardrobePhotos(s);
    return swipeRow(s.id, `<div class="list-row wardrobe-set" data-id="${esc(s.id)}">
    ${photos.length ? `<button type="button" class="wardrobe-set-photo" data-action="set-photo" data-id="${esc(s.id)}" aria-label="看 ${esc(s.name)} 的配图"><img data-photo="${esc(photos[0])}" alt=""${urls.get(photos[0]) ? ` src="${esc(urls.get(photos[0]))}"` : '' }>${photos.length > 1 ? `<span class="wardrobe-photo-count" aria-label="共 ${photos.length} 张照片">${photos.length}</span>` : ''}</button>` : ''}
    <button type="button" class="wardrobe-set-main" data-action="set-load" data-id="${esc(s.id)}"><strong>${esc(s.name)}</strong>${badge(s.id)}<small>${esc(s.description)}</small></button>
    <button type="button" class="round-button" data-action="set-more" data-id="${esc(s.id)}" aria-label="${esc(s.name)} 的更多操作">${icon('more')}</button>
  </div>`, setActions, {label:s.name, more:false});
  };
  function candidates() {
    const refs = new Set(refsFor()), valid = validRefs(owner);
    const items = all.items.filter(x => refs.has(x.id) && valid.has(x.id));
    const sets = all.sets.filter(x => refs.has(x.id) && valid.has(x.id));
    return groupTitle('备选') + (items.length ? '<div class="wardrobe-rack">' + ROD_BAR + '<div class="wardrobe-grid"' + (picked.size ? ' data-picking' : '') + '>' + items.map(tile).join('') + '</div></div>' : '')
      + (sets.length ? '<div class="group wardrobe-sets">' + sets.map(setRow).join('') + '</div>' : '')
      + (!items.length && !sets.length ? '<p class="hint">长按衣物或打开搭配菜单，可以加入备选。</p>' : '')
      + (picked.size ? bar() : '');
  }
  function outfit(list, sets) {
    const d = draft(), described = list.filter(x => x.description).length, chosen = list.filter(x => picked.has(x.id)).length, none = d.result.trim() ? '' : 'disabled';
    const source = d.mode !== 'closet' ? '' : `<p class="hint wardrobe-source">${chosen ? `用选中的 ${chosen} 件` : described ? `从衣柜的 ${described} 件里挑` : '衣柜里还没有写了描述的衣服'}</p>`;
    const tryOn = d.photoId ? `<div class="wardrobe-tryon-wrap"><button type="button" class="wardrobe-tryon" data-action="tryon-open" aria-label="看试穿图"><span class="wardrobe-tape" aria-hidden="true"></span><img data-photo="${esc(d.photoId)}" alt=""${urls.get(d.photoId) ? ` src="${esc(urls.get(d.photoId))}"` : ''}></button></div>` : '';
    return `<div class="wardrobe-studio-card"><div class="wardrobe-studio-head"><span class="wardrobe-studio-badge">ATELIER · 造型台</span></div><div class="segmented wardrobe-mode" role="group" aria-label="怎么搭">${seg('mode', 'closet', '从衣柜选', d.mode)}${seg('mode', 'free', '自由设计', d.mode)}</div>`
      + field(d.mode === 'free' ? '想要什么样的' : '想要的风格（选填）', textArea('wish', d.wish, `rows="2" maxlength="${WARDROBE_LIMITS.wish}" placeholder="例如：入秋的日常装，温柔、轻便"`)) + source
      + `<div class="actions">${btn('suggest', icon('wand') + (suggesting ? '搭配中…' : '搭一套'), 'primary', suggesting ? 'disabled' : '')}</div></div>`
      + `<div class="wardrobe-look-card">${field(`给${who()}的搭配`, textArea('result', d.result, `rows="4" maxlength="${WARDROBE_LIMITS.wear}" placeholder="搭好的在这里，也可以自己写"`))}`
      + `<div class="actions wardrobe-result-acts">${btn('outfit-wear', '穿上这套', 'primary', none)}${btn('outfit-save', saving ? '存进衣柜…' : '存成一套', 'secondary', saving ? 'disabled' : none)}${btn('outfit-draw', drawing ? '在画…' : '试穿图', 'secondary', drawing ? 'disabled' : none)}</div>${tryOn}</div>`
      + candidates()
      + (sets.length ? groupTitle('存过的搭配') + `<div class="group wardrobe-sets">${sets.map(setRow).join('')}</div>` : '');
  }
  function render() {
    if (v.disposed) return;
    clearSetSwipes();
    if (catalogOpen) return catalogPage();
    const list = owners();
    if (!list.some(o => o.key === owner)) { owner = 'me'; picked = new Set(); }
    const items = mine(), sets = all.sets.filter(x => x.owner === owner), wear = all.wears.find(w => w.owner === owner), hadBar = !!v.root.querySelector('.wardrobe-bar');
    const sharedOn = !!sharedPrefs().on;
    const libraryEntry = `<div class="wardrobe-library-entry" data-enabled="${sharedOn}">
      ${btn('shared-closet',icon('hanger') + '<span>通用衣柜 · ' + all.items.filter(item => item.shared).length + ' 件</span>'
        + '<small class="wardrobe-library-status">' + (sharedOn ? icon('check') + '已启用' : '未启用') + '</small>', 'secondary')}
      ${btn('shared-settings',icon('sliders'),'round-button','aria-label="通用衣柜设置" title="通用衣柜设置"')}</div>`;
    v.draw(heading('衣柜', help(HELP) + btn('wardrobe-menu', icon('more'), 'round-button', 'aria-label="衣柜操作" title="衣柜操作" aria-haspopup="dialog"'), `Wardrobe · ${items.length} 件`)
      + ownersRow(list) + libraryEntry + (wear ? wearCard(wear) : '')
      + `<div class="segmented wardrobe-tabs" role="group" aria-label="衣柜或搭配">${seg('tab', 'closet', '衣柜', tab)}${seg('tab', 'outfit', '搭配', tab)}</div>`
      + (tab === 'closet' ? closet(items) + (picked.size ? bar() : '') : outfit(items, sets)));
    setSwipes = [...v.root.querySelectorAll('.wardrobe-sets')].map(list => mountSwipeList(list, {ctx, leftOnly:true,
      onAction:(action, id) => {
        const set = all.sets.find(s => s.id === id);
        if (set) setAction(set, action).catch(error => ctx.notify(error.message, {error:true}));
      }}));
    // The bar stays where it was when the page is drawn again (it came in once).
    if (hadBar) v.root.querySelector('.wardrobe-bar')?.style.setProperty('animation', 'none');
    thumbs();
  }
  function clearSetSwipes() {
    for (const swipe of setSwipes) swipe.dispose();
    setSwipes = [];
  }
  /** The small pictures not shown yet, as they come. */
  function thumbs(root = v.root, alive = () => !v.disposed) {
    const want = [...new Set([...root.querySelectorAll('img[data-photo]:not([src])')].map(img => img.dataset.photo))].filter(id => !urls.has(id));
    if (!want.length) return;
    eachThumb(api, want.map(id => ({id})), (id, blob) => {
      if (!urls.has(id)) urls.set(id, win.URL.createObjectURL(blob));
      for (const img of root.querySelectorAll('img[data-photo]')) if (img.dataset.photo === id) img.src = urls.get(id);
    }, alive).catch(() => {});
  }
  async function load() {
    win.clearTimeout(soon);
    soon = 0;
    const ticket = ++turn, got = await api.wardrobe();
    if (v.disposed || ticket !== turn) return;
    all = got;
    const valid = catalogOpen ? new Set(all.items.filter(x => x.shared).map(x => x.id))
      : new Set([...mine().map(x => x.id), ...refsFor().filter(id => validRefs(owner).has(id))]);
    for (const id of picked) if (!valid.has(id)) picked.delete(id);
    render();
  }
  /** A pick changed: the tile and the bar, without drawing the page again. */
  function syncPicks() {
    const grids = [...v.root.querySelectorAll('.wardrobe-grid')];
    if (!grids.length) return;
    for (const grid of grids) {
      grid.toggleAttribute('data-picking', picked.size > 0);
      for (const el of grid.querySelectorAll('[data-item]')) {
        const selected = String(picked.has(el.dataset.item)), button = el.querySelector('[data-action=item-card-photo]');
        el.dataset.selected = selected;
        if (!button) continue;
        if (picked.size) button.setAttribute('aria-pressed', selected);
        else button.removeAttribute('aria-pressed');
        const name = el.querySelector('.wardrobe-name, strong')?.textContent || '';
        button.setAttribute('aria-label', (picked.size ? '选择 ' : '查看 ') + name);
      }
    }
    const old = v.root.querySelector('.wardrobe-bar');
    if (!picked.size) { old?.remove(); return; }
    if (old) { old.querySelector('[data-picked-count]').textContent = `已选 ${picked.size} 件`; return; }
    if (catalogOpen) v.root.insertAdjacentHTML('beforeend', bar());
    else grids[0].insertAdjacentHTML('afterend', bar());
  }

  // ---------- putting clothes in ----------
  function addSheet(sharedCatalog = false) {
    let stored = null;
    try { stored = win.localStorage.getItem(BATCH_KEY); } catch {}
    const value = stored === null ? WARDROBE_RECOGNITION_BATCH : Number(stored);
    const initial = Number.isInteger(value) && value >= 0 && value <= WARDROBE_RECOGNITION_MAX ? value : WARDROBE_RECOGNITION_BATCH;
    const choices = [['0', '导入后先不识别'], ...Array.from({length:WARDROBE_RECOGNITION_MAX}, (_, i) => [String(i + 1), `${i + 1} 张／批`])];
    const d = ctx.dialog(sharedCatalog ? '添加通用衣物' : `放进${who()}的衣柜`, `<div class="pick-list wardrobe-add">
      <label class="list-row file-button">${icon('image')}<span><strong>拍照或选图片</strong><small>可以多选</small></span><input type="file" accept="${PHOTO_TYPES}" multiple data-add-files aria-label="拍照或选图片"></label>
      <button type="button" class="list-row" data-add="album">${icon('album')}<span><strong>从相册选</strong></span></button>
      <button type="button" class="list-row" data-add="words">${icon('edit')}<span><strong>只写文字</strong></span></button></div>
      ${field('识图批次大小', select('recognition-batch',initial,choices), '每批只发一次请求，没识别出来的衣物可到详情手动处理。')}`);
    const size = d.body.querySelector('[data-field=recognition-batch]');
    size.addEventListener('change', () => { try { win.localStorage.setItem(BATCH_KEY, size.value); } catch {} });
    d.body.addEventListener('change', e => {
      const files = [...(e.target.closest('[data-add-files]')?.files || [])];
      if (!files.length) return;
      d.close();
      addFiles(files, sharedCatalog, Number(size.value)).catch(error => ctx.notify(error.message, {error:true}));
    });
    d.body.addEventListener('click', e => {
      const how = e.target.closest('[data-add]')?.dataset.add;
      if (how === 'album') { d.close(); pickFromAlbum(sharedCatalog, Number(size.value)).catch(error => ctx.notify(error.message, {error:true})); }
      if (how === 'words') { d.close(); editItem(null, {sharedCatalog, changed:load}); }
    });
  }

  async function addFiles(files, sharedCatalog, batchSize) {
    const forWhom = sharedCatalog ? SHARED_OWNER : owner, name = fileSafe(who(forWhom)), ids = [];
    if (files.length > AT_ONCE) ctx.notify(`一次最多放 ${AT_ONCE} 件，先放前 ${AT_ONCE} 件`);
    try {
      for (const [i, file] of files.slice(0, AT_ONCE).entries()) {
        const photo = await api.addPhoto({name: `衣柜-${name}-${Date.now()}${i ? '-' + i : ''}.${extOf(file)}`, blob: file});
        ids.push((await api.saveWardrobeItem({owner:forWhom, photoId:photo.id})).id);
      }
    } finally { if (ids.length && batchSize) await recognizeAll(ids, {batchSize}); }
  }
  /** A photo already in the album keeps its existing file, whatever view it was picked from. */
  async function pickFromAlbum(sharedCatalog, batchSize) {
    const forWhom = sharedCatalog ? SHARED_OWNER : owner;
    const exclude = new Set(all.items.filter(x => x.owner === forWhom).flatMap(wardrobePhotos));
    const selection = await pickReplacement(ctx, api, {title:'从相册选', device:false, exclude, multiple:AT_ONCE, confirmLabel:'放进衣柜', unit:'件'});
    if (!selection || v.disposed || catalogOpen !== sharedCatalog || (!sharedCatalog && owner !== forWhom)) return;
    const ids = [];
    try {
      for (const photoId of selection) ids.push((await api.saveWardrobeItem({owner:forWhom, photoId})).id);
    } finally { if (ids.length && batchSize) await recognizeAll(ids, {batchSize}); }
  }
  /** Each planned group makes at most one request, even when it comes back incomplete. */
  async function recognizeAll(ids, {onlyEmpty = true, batchSize = 1} = {}) {
    if (batchSize > 1 && ids.length > 1 && !api.wardrobeRecognizeBatch) {
      ctx.notify('这个版本不支持批量识别，衣物已导入。可在详情手动识别。');
      return;
    }
    for (const id of ids) recognizing.add(id);
    render();
    let failed = '', count = 0;
    try {
      for (let i = 0; i < ids.length; i += batchSize) {
        const group = ids.slice(i, i + batchSize);
        if (group.length > 1) count += (await api.wardrobeRecognizeBatch(group)).length;
        else { await api.wardrobeRecognize(group[0], {onlyEmpty}); count++; }
        for (const id of group) recognizing.delete(id);
      }
    } catch (error) { failed = error.message; }
    finally {
      for (const id of ids) recognizing.delete(id);
      win.clearTimeout(soon);
      await load();
    }
    if (count < ids.length) ctx.notify(`已识别 ${count}／${ids.length} 件，其余已保留，可在单品详情手动处理。${failed ? ' ' + failed : ''}`, {error:!!failed});
    else ctx.notify(count > 1 ? `认好了 ${count} 件` : '认好了');
  }
  /** Manages 1–WARDROBE_PHOTO_MAX front/back/detail photos inside an edit dialog (item or saved set). */
  function mountPhotoGallery(d, {initial = [], alt = '衣物照片', addLabel = '添加配图', onChange = () => {}} = {}) {
    const host = d.body.querySelector('[data-photo-gallery]');
    const entries = initial.slice(0, WARDROBE_PHOTO_MAX).map(entry => ({...entry, thumbUrl: '', fullUrl: '', loadingThumb: false}));
    const createdUrls = [];
    let active = 0, viewer = null;
    const trackUrl = blob => { const u = win.URL.createObjectURL(blob); createdUrls.push(u); return u; };
    function ensureThumb(entry) {
      if (entry.thumbUrl || entry.loadingThumb) return;
      entry.loadingThumb = true;
      const promise = entry.file
        ? Promise.resolve(entry.file)
        : previewBlob(api, entry.photoId).then(small => small || api.getPhoto(entry.photoId).then(p => p?.blob || null));
      promise.then(blob => {
        if (!blob || !d.live || !entries.includes(entry)) return;
        entry.thumbUrl = trackUrl(blob);
        paintUrls();
      }).catch(() => {}).finally(() => { entry.loadingThumb = false; });
    }
    function paintUrls() {
      const mainImg = host.querySelector('.wardrobe-edit-pic img');
      const current = entries[active];
      if (mainImg && current?.thumbUrl) mainImg.src = current.thumbUrl;
      for (const btnEl of host.querySelectorAll('[data-gallery-idx]')) {
        const entry = entries[Number(btnEl.dataset.galleryIdx)];
        const img = btnEl.querySelector('img');
        if (img && entry?.thumbUrl) img.src = entry.thumbUrl;
      }
    }
    function draw() {
      if (active >= entries.length) active = Math.max(0, entries.length - 1);
      for (const entry of entries) ensureThumb(entry);
      const current = entries[active];
      const canAdd = entries.length < WARDROBE_PHOTO_MAX;
      if (!entries.length) {
        host.innerHTML = `<div class="wardrobe-photo-acts"><button type="button" class="secondary wardrobe-photo-empty-add" data-action="gallery-add">${icon('image')}<span>${esc(addLabel)}</span></button></div>`;
        onChange(entries.length);
        return;
      }
      const thumbsRow = entries.length > 1 ? `<div class="wardrobe-photo-thumbs" role="list" aria-label="已添加的照片">${entries.map((entry, idx) =>
        `<button type="button" class="wardrobe-photo-thumb" data-gallery-idx="${idx}" aria-pressed="${idx === active}" aria-label="${idx === 0 ? '封面照片' : `第 ${idx + 1} 张照片`}">
          <img alt=""${entry.thumbUrl ? ` src="${esc(entry.thumbUrl)}"` : ''}>${idx === 0 ? '<span class="wardrobe-photo-cover-tag">封面</span>' : ''}</button>`).join('')}${canAdd
        ? `<button type="button" class="wardrobe-photo-thumb wardrobe-photo-thumb-add" data-action="gallery-add" aria-label="补充照片">${icon('add')}</button>` : ''}</div>` : '';
      const actions = [
        entries.length === 1 && canAdd ? btn('gallery-add', icon('add') + '补充背面/细节图', 'text-button') : '',
        active > 0 ? btn('gallery-cover', '设为封面', 'text-button') : '',
        btn('gallery-remove', entries.length > 1 ? '移除此图' : '移除照片', 'text-button danger-text'),
      ].filter(Boolean).join('');
      host.innerHTML = `<button type="button" class="wardrobe-edit-pic" data-action="zoom-item" aria-label="放大${esc(alt)}"><img alt="${esc(alt)}"${current?.thumbUrl ? ` src="${esc(current.thumbUrl)}"` : ''}>${entries.length > 1 ? `<span class="wardrobe-photo-count">${active + 1}/${entries.length}</span>` : ''}</button>${thumbsRow}<div class="wardrobe-photo-acts">${actions}</div>`;
      onChange(entries.length);
    }
    function openAddDialog() {
      const left = WARDROBE_PHOTO_MAX - entries.length;
      if (left <= 0) return;
      const picker = ctx.dialog('添加配图', `<div class="pick-list wardrobe-add">
        <label class="list-row file-button">${icon('image')}<span><strong>拍照或选图片</strong><small>还可添加 ${left} 张（正面、背面或细节）</small></span><input type="file" accept="${PHOTO_TYPES}" multiple data-gallery-files aria-label="拍照或选图片"></label>
        <button type="button" class="list-row" data-gallery-pick="album">${icon('album')}<span><strong>从相册选</strong><small>还可添加 ${left} 张</small></span></button></div>`, {over: true});
      picker.body.addEventListener('change', e => {
        const files = [...(e.target.closest('[data-gallery-files]')?.files || [])];
        if (!files.length) return;
        picker.close();
        const space = WARDROBE_PHOTO_MAX - entries.length;
        for (const f of files.slice(0, space)) entries.push({file: f, thumbUrl: '', fullUrl: '', loadingThumb: false});
        if (files.length > space) ctx.notify(`最多放 ${WARDROBE_PHOTO_MAX} 张配图，已添加前 ${space} 张`);
        active = entries.length - 1;
        draw();
      });
      picker.body.addEventListener('click', async e => {
        if (!e.target.closest('[data-gallery-pick=album]')) return;
        picker.close();
        try {
          const exclude = new Set(entries.map(x => x.photoId).filter(Boolean));
          const selection = await pickReplacement(ctx, api, {title: '从相册选配图', over: true, device: false, exclude, multiple: left, confirmLabel: '添加', unit: '张'});
          if (!selection?.length || !d.live) return;
          const space = WARDROBE_PHOTO_MAX - entries.length;
          for (const pid of selection.slice(0, space)) {
            if (!entries.some(x => x.photoId === pid)) entries.push({photoId: pid, thumbUrl: '', fullUrl: '', loadingThumb: false});
          }
          active = entries.length - 1;
          draw();
        } catch (error) { ctx.notify(error.message, {error: true}); }
      });
    }
    async function zoom(button) {
      if (!entries.length || button.disabled) return;
      button.disabled = true;
      try {
        const items = [];
        for (const [idx, entry] of entries.entries()) {
          if (!entry.fullUrl) {
            const blob = entry.file || (await api.getPhoto(entry.photoId))?.blob;
            if (!d.live) return;
            if (!blob) throw Error('这张照片已经不在相册里了');
            entry.fullUrl = trackUrl(blob);
          }
          items.push({src: entry.fullUrl, alt: entries.length > 1 ? `${alt} (${idx + 1}/${entries.length})` : alt});
        }
        viewer = openImageViewer({
          doc: ctx.doc,
          src: items[active].src,
          alt: items[active].alt,
          from: button,
          ...(items.length > 1 ? {gallery: {items, index: active, onIndex: i => { active = i; if (d.live) draw(); }}} : {}),
        });
      } finally { button.disabled = false; }
    }
    host.addEventListener('click', async e => {
      const thumb = e.target.closest('[data-gallery-idx]');
      if (thumb) { active = Number(thumb.dataset.galleryIdx); draw(); return; }
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'zoom-item') {
        try { await zoom(e.target.closest('button')); } catch (error) { ctx.notify(error.message, {error: true}); }
      } else if (action === 'gallery-add') {
        openAddDialog();
      } else if (action === 'gallery-cover' && active > 0 && entries[active]) {
        const [pickedEntry] = entries.splice(active, 1);
        entries.unshift(pickedEntry);
        active = 0;
        draw();
      } else if (action === 'gallery-remove' && entries[active]) {
        entries.splice(active, 1);
        draw();
      }
    });
    d.onClose(() => {
      viewer?.close();
      for (const u of createdUrls) win.URL.revokeObjectURL(u);
    });
    draw();
    return {
      hasAny: () => entries.length > 0,
      async commit(prefix) {
        const out = [];
        for (const [idx, entry] of entries.entries()) {
          if (!entry.photoId && entry.file) {
            const photo = await api.addPhoto({name: `衣柜-${prefix}-${Date.now()}${idx ? '-' + idx : ''}.${extOf(entry.file)}`, blob: entry.file});
            entry.photoId = photo.id;
          }
          if (entry.photoId) out.push(entry.photoId);
        }
        return out;
      },
      inspectInput() {
        const blobs = entries.map(x => x.file).filter(Boolean);
        const photoIds = entries.map(x => x.photoId).filter(Boolean);
        if (blobs.length === 1 && !photoIds.length) return {blob: blobs[0]};
        if (photoIds.length === 1 && !blobs.length) return {photoId: photoIds[0]};
        return {...(blobs.length ? {blobs} : {}), ...(photoIds.length ? {photoIds} : {})};
      },
    };
  }
  /** 「⋯」 of a piece (null: one written by hand): its name, category and words, 重新识别, 拿出衣柜. */
  function editItem(id, {sharedCatalog = false, changed = load, file, photoId = ''} = {}) {
    const old = id ? all.items.find(x => x.id === id) : null;
    if (id && !old) return;
    if (old && old.owner !== owner && !old.shared) return;
    const forWhom = old?.owner || (sharedCatalog ? SHARED_OWNER : owner);
    const initialPhotos = old ? wardrobePhotos(old).map(pid => ({photoId: pid})) : file ? [{file}] : photoId ? [{photoId}] : [];
    const inLibrary = forWhom === SHARED_OWNER, sharing = inLibrary || old?.shared;
    let category = old?.category || '', recognizedDescription = old?.recognized ? old.description : null;
    const categoryButtons = () => [...new Set([...categoryNames(), category].filter(Boolean))].map(c => '<button type="button" class="wardrobe-filter" data-cat="' + esc(c) + '" aria-pressed="' + (c === category) + '">' + esc(c) + '</button>').join('')
      + btn('item-new-category', icon('add') + '新建', 'wardrobe-filter');
    const canRecognize = !!(api.wardrobeInspect || old && api.wardrobeRecognize);
    const d = ctx.dialog(old ? old.name : inLibrary ? '新建通用衣物' : '写一件衣服', `<div class="wardrobe-edit"><div class="wardrobe-edit-gallery" data-photo-gallery></div>
      ${field('名字', input('name', old?.name || '', 'text', `maxlength="${WARDROBE_LIMITS.name}" placeholder="比如：白色亚麻衬衫"`))}
      <div class="field"><span>分类</span><div class="wardrobe-cats" role="group" aria-label="分类">${categoryButtons()}</div></div>
      <label class="setting-row" ${inLibrary ? 'hidden' : ''}>放入通用衣柜<input type="checkbox" class="switch" data-field="shared" ${sharing?'checked':''}></label>
      <div data-sharing ${sharing?'':'hidden'}>
      ${field('款式',select('cut',old?.cut || '',[['',inLibrary && !old ? '请选择款式' : '未标款式'],['男装','男装'],['女装','女装'],['中性','中性']]))}
      ${field('年龄段',input('age',old?.age || '','text','maxlength="24" placeholder="不限，例如：儿童"'))}</div>
      ${field('风格标签',input('collections',(old?.collections || []).join('、'),'text','placeholder="例如：古风、冬装"'),'同一风格填同一个名字。多个标签用顿号隔开，例如「古风、冬装」。')}
      ${field('描述', textArea('description', old?.description || '', `rows="4" maxlength="${WARDROBE_LIMITS.description}" placeholder="颜色、款式、材质、图案……"`))}
      ${field('绘图 tag（选填）', textArea('naiTags', old?.naiTags || '', 'rows="2" maxlength="3000" placeholder="例如：black jacket, grey shirt, boots"'), '填英文标签。穿上后正文出图会自动带入当前穿着的服装 tag；留空则按正文提示词出图。')}
      <div class="actions">${canRecognize ? btn('item-recognize', old?.description ? '重新识别' : '识别衣物', 'secondary', initialPhotos.length ? '' : 'hidden') : ''}${btn('item-save', '保存', 'primary')}</div>
      ${old ? `<div class="actions wardrobe-edit-more">${btn('item-draw', old.photoId ? '重画' : '画出来', 'secondary')}${btn('item-delete', icon('trash') + '拿出衣柜', 'text-button danger-text')}</div>` : ''}</div>`, {over:sharedCatalog});
    d.body.querySelector('[data-field=shared]').onchange=e=>{d.body.querySelector('[data-sharing]').hidden=!e.target.checked;};
    const gallery = mountPhotoGallery(d, {
      initial: initialPhotos,
      alt: old?.name || '衣物照片',
      addLabel: '添加正面/背面图',
      onChange: count => {
        const recBtn = d.body.querySelector('[data-action=item-recognize]');
        if (recBtn) recBtn.hidden = count === 0;
      },
    });
    d.body.addEventListener('click', async e => {
      const cat = e.target.closest('[data-cat]');
      if (cat) { category = category === cat.dataset.cat ? '' : cat.dataset.cat; for (const b of d.body.querySelectorAll('[data-cat]')) b.setAttribute('aria-pressed', String(b.dataset.cat === category)); return; }
      const action = e.target.closest('[data-action]')?.dataset.action, value = key => d.body.querySelector(`[data-field=${key}]`).value;
      try {
        if (action === 'item-new-category') {
          const saved = await nameCategory(ctx, '', {over:true});
          if (saved && d.live) {
            all.categories = saved.categories; category = saved.name;
            d.body.querySelector('.wardrobe-cats').innerHTML = categoryButtons();
          }
        } else if (action === 'item-save') {
          const save = e.target.closest('[data-action]');
          if (save.disabled) return;
          save.disabled = true;
          if (inLibrary && !old && !value('cut')) throw Error('请选择这件衣物的款式：男装、女装或中性');
          const description = value('description').trim();
          const rawTags = value('naiTags').trim();
          if (rawTags && !validClothingTags(rawTags)) throw Error('绘图 tag 请填写英文标签（不能包含中文）');
          if (!description && !gallery.hasAny()) throw Error('写一下这件衣服是什么样的');
          const photoIds = await gallery.commit(inLibrary ? '通用' : fileSafe(who(forWhom)));
          await api.saveWardrobeItem({...(old || {owner: forWhom}), photoId: photoIds[0] || '', photoIds, name: value('name'), category, description, naiTags: rawTags, keepNaiTags: true, shared:d.body.querySelector('[data-field=shared]').checked,cut:value('cut'),age:value('age'),collections:value('collections').split(/[,，、]/), recognized: recognizedDescription !== null && description === recognizedDescription});
          d.close(); await changed?.();
        } else if (action === 'item-recognize') {
          const button = e.target.closest('[data-action]'), save = d.body.querySelector('[data-action=item-save]');
          if (button.disabled || save.disabled || !gallery.hasAny()) return;
          if (!api.wardrobeInspect) {
            if (await ctx.confirm('重新识别衣物？', '识别结果会覆盖这件衣物的描述。', {over:true})) { d.close(); await recognizeAll([old.id], {onlyEmpty:false}); }
            return;
          }
          const description = d.body.querySelector('[data-field=description]'), name = d.body.querySelector('[data-field=name]');
          const before = {description: description.value, name: name.value, category};
          button.disabled = save.disabled = true;
          const label = button.textContent;
          button.textContent = '正在识别…';
          try {
            const got = await api.wardrobeInspect(gallery.inspectInput());
            if (!d.live) return;
            if (description.value !== before.description || name.value !== before.name || category !== before.category) {
              ctx.notify('识别期间已编辑衣物。再点一次识别可更新描述。');
              return;
            }
            description.value = recognizedDescription = got.description;
            if (!name.value.trim()) name.value = got.name || '';
            if (!category && got.category) {
              category = got.category;
              for (const b of d.body.querySelectorAll('[data-cat]')) b.setAttribute('aria-pressed', String(b.dataset.cat === category));
            }
          } finally { button.disabled = save.disabled = false; button.textContent = label; }
        } else if (action === 'item-draw') {
          const button = e.target.closest('[data-action]');
          if (button.disabled) return;
          button.disabled = true; button.textContent = '正在画…';
          try {
            let allowPaid = false;
            for (;;) {
              try { await api.wardrobeDrawItem({id: old.id, allowPaid}); break; }
              catch (error) {
                if (error.code !== 'PAID' || allowPaid) throw error;
                const ask = api.paidPrompt();
                if (!await ctx.confirm(ask.title, ask.text)) return;
                allowPaid = true;
              }
            }
            d.close(); await (changed ? changed() : load()); ctx.notify('画好了，图片已放进衣柜');
          } catch (error) {
            try {
              await changed();
              const latest = all.items.find(item => item.id === old.id);
              const tagsBox = d.body.querySelector('[data-field=naiTags]');
              if (d.live && tagsBox && !tagsBox.value.trim() && latest?.naiTags) tagsBox.value = latest.naiTags;
            } catch { /* Keep the original drawing error. */ }
            throw error;
          } finally { button.disabled = false; button.textContent = old.photoId ? '重画' : '画出来'; }
        }
        else if (action === 'item-delete') {
          d.close();
          if (await ctx.confirm(`把「${old.name}」拿出衣柜？`, old.shared ? '这件衣物也会从其他角色的通用衣柜中移除。' : old.photoId ? '照片还留在相册里。' : '')) { await api.deleteWardrobe([old.id]); picked.delete(old.id); await changed?.(); }
        }
      } catch (error) {
        if (action === 'item-save') d.body.querySelector('[data-action=item-save]').disabled = false;
        ctx.notify(error.message, {error: true});
      }
    });
  }

  // ---------- wearing and outfits ----------
  const piecesOf = ids => ids.flatMap(id => {
    const item = all.items.find(x => x.id === id);
    return item?.description ? [{itemId:id, name:item.name, category:item.category, description:item.description, tags:item.naiTags}] : [];
  });
  async function wearItems(chosen, key = owner) {
    if (!chosen.length) return;
    const missing = chosen.find(x => !x.description);
    if (missing) {
      if (recognizing.has(missing.id)) { ctx.notify('还在认这件衣服，等一下'); return; }
      ctx.notify('先给选中的衣服写上描述');
      editItem(missing.id);
      return;
    }
    const items = chosen.map(x => x.id);
    await api.setWardrobeWear({owner:key, text: chosen.map(x => x.description).join('；'), items, pieces:piecesOf(items)});
    picked = new Set();
    await load();
    ctx.notify(who(key) + '穿上了，下一次正文会写进去');
  }
  async function wearSet(set) {
    await api.setWardrobeWear({owner:set.owner, text:set.description, setId:set.id, items:set.items, tags:set.tags, pieces:piecesOf(set.items)});
    await load();
    ctx.notify(who(set.owner) + '穿上了，下一次正文会写进去');
  }
  async function changeCandidate(key, id, on) {
    await api.setWardrobeCandidate(key, id, on);
    await load();
    ctx.notify(on ? '已加入' + who(key) + '的备选' : '已从备选移除');
  }
  async function itemMore(id) {
    const item = all.items.find(x => x.id === id), key = owner;
    if (!item) return;
    const inCandidates = refsFor(key).includes(id), worn = currentWear(key)?.items?.includes(id);
    const action = await menu(ctx, item.name, [
      {key:worn ? 'off' : 'wear', icon:'hanger', label:(worn ? '脱下' : '穿上') + ' · ' + who(key)},
      {key:'candidate', icon:inCandidates ? 'minus' : 'add', label:inCandidates ? '从备选移除' : '加入' + who(key) + '的备选'},
      {key:'select', icon:'check', label:'多选'},
    ]);
    if (key !== owner) return;
    if (action === 'wear') await wearItems([item], key);
    if (action === 'off') { await api.setWardrobeWear({owner:key, remove:id}); await load(); }
    if (action === 'candidate') await changeCandidate(key, id, !inCandidates);
    if (action === 'select') { pressedClick = ''; picked.add(id); syncPicks(); }
  }
  function showWear(wear) {
    ctx.dialog('正在穿', '<div class="group pad">' + wear.pieces.map(piece => '<p><strong>' + esc(piece.name) + '</strong><br>' + esc(piece.description) + '</p>').join('')
      + (wear.layering ? '<p>' + esc(wear.layering) + '</p>' : '') + '</div>');
  }
  const recordKey = wear => JSON.stringify([wear.id, wear.at, wear.text, wear.pieces, wear.layering]);
  async function saveRecorded(wear) {
    const d = draft(wear.owner), key = recordKey(wear);
    const photoId = d.recordPhoto?.key === key ? d.recordPhoto.id : '';
    const got = await api.wardrobeSaveOutfit({owner:wear.owner, text:wear.text, pieces:wear.pieces, tags:wearTags(wear), recordedAt:wear.at, photoId});
    d.recordSet = {key, id:got.set.id};
    if (d.recordPhoto?.key === key && d.recordPhoto.id !== photoId) await api.saveWardrobeSet({id:got.set.id, photoId:d.recordPhoto.id});
    await load();
    ctx.notify(got.again ? '这套已经保存' : '已存成一套');
  }
  async function tryRecorded(wear) {
    const tags = wearTags(wear);
    if (!tags && !await ctx.confirm('补写绘图标签？', '这套衣着还缺少 tags。继续会请求一次文字模型。')) return;
    const options = {owner:wear.owner, text:wear.text, tags};
    let allowPaid = false, id;
    for (;;) {
      try { id = await api.wardrobeTryOn({...options, allowPaid}); break; }
      catch (error) {
        if (error.code !== 'PAID' || allowPaid) throw error;
        const ask = api.paidPrompt();
        if (!await ctx.confirm(ask.title, ask.text)) return;
        allowPaid = true;
      }
    }
    const d = draft(wear.owner), key = recordKey(wear);
    d.recordPhoto = {key, id};
    const savedSet = d.recordSet?.key === key ? d.recordSet.id : all.sets.find(set => set.owner === wear.owner && set.recordedAt === wear.at)?.id;
    if (savedSet) {
      try { await api.saveWardrobeSet({id:savedSet, photoId:id}); }
      catch (error) { if (error.code !== 'MISSING') throw error; }
    }
    openAlbum({ctx, host:v.root.closest('.screen') || ctx.doc.body, ids:[id], load:id => api.getPhoto(id)});
    ctx.notify('试穿图已存入相册');
  }
  async function suggest() {
    const forWhom = owner, d = draft(forWhom);
    suggesting = true;
    render();
    try {
      const got = await api.wardrobeSuggest({owner:forWhom, mode:d.mode, wish:d.wish, includeItems:true,
        itemIds:d.mode === 'closet' ? mine().filter(x => !picked.size || picked.has(x.id)).map(x => x.id) : []});
      d.result = typeof got === 'string' ? got : got.text;
      d.suggestedItems = typeof got === 'string' ? undefined : got.items;
      d.photoId = d.setId = '';
    }
    finally { suggesting = false; render(); }
  }
  /** 试穿图: a picture that costs money is drawn only after a yes. */
  async function tryOn() {
    const forWhom = owner, d = draft(forWhom), text = d.result.trim();
    if (!text) return;
    if (api.drawReady && !api.drawReady()) { ctx.notify(api.drawMissing?.() || '还没有设置绘图引擎', {error: true}); return; }
    let allowPaid = false;
    try {
      for (;;) {
        drawing = true;
        render();
        try {
          const photoId = await api.wardrobeTryOn({owner: forWhom, text, tags:all.sets.find(s => s.id === d.setId)?.tags, allowPaid});
          if (d.result.trim() === text) {
            d.photoId = photoId;
            if (d.setId) {
              try { await api.saveWardrobeSet({id:d.setId, photoId}); }
              catch (error) { if (error.code !== 'MISSING') throw error; }
            }
          }
          break;
        }
        catch (error) {
          if (error.code !== 'PAID' || allowPaid) throw error;
          drawing = false;
          render();
          const ask = api.paidPrompt();
          if (!await ctx.confirm(ask.title, ask.text)) return;
          allowPaid = true;
        }
      }
      ctx.notify('试穿图画好了，相册的「衣柜试穿」里也有');
    } finally { drawing = false; render(); }
  }
  /**
   * 存成一套: designed freely, the model splits it into pieces and they go into the 衣柜 too (one request); from the 衣柜,
   * with the pieces picked. The same words again are not kept twice.
   */
  const draftItems = d => d.mode === 'closet' ? (d.suggestedItems ?? mine().filter(x => picked.has(x.id)).map(x => x.id)) : [];
  async function saveOutfit() {
    const forWhom = owner, d = draft(forWhom), text = d.result.trim();
    if (!text) return;
    saving = true;
    render();
    try {
      const got = await api.wardrobeSaveOutfit({owner: forWhom, text, photoId: d.photoId, mode: d.mode, itemIds: draftItems(d)});
      if (d.result.trim() === text) { d.setId = got.set.id; d.photoId ||= got.set.photoId || ''; }
      await load();
      ctx.notify(got.again ? '这套存过了，在下面「存过的搭配」里' : got.added ? `存好了，拆成 ${got.added} 件放进了衣柜` : '存好了，在下面「存过的搭配」里');
    } finally { saving = false; render(); }
  }
  async function setMore(s) {
    const candidate = refsFor(s.owner).includes(s.id), worn = currentWear(s.owner)?.setId === s.id;
    const key = await menu(ctx, s.name, [
      {key:worn ? 'off' : 'wear', icon:'hanger', label:worn ? '脱下' : '穿上'},
      {key:'candidate', icon:candidate ? 'minus' : 'add', label:candidate ? '从备选移除' : '加入备选'},
      {key:'send', icon:'share', label:'发给…'}, ...setActions,
    ]);
    await setAction(s, key);
  }
  async function setAction(s, key) {
    if (key === 'wear') await wearSet(s);
    if (key === 'off') { await api.clearWardrobeWear(s.owner); await load(); }
    if (key === 'candidate') await changeCandidate(s.owner, s.id, !refsFor(s.owner).includes(s.id));
    // 衣柜 × 聊天 (0.9.35): the set as a card in a chat, with a picture of one of its pieces when there is one.
    if (key === 'send') {
      const photoId = s.photoId || s.items.map(id => all.items.find(x => x.id === id)?.photoId).find(Boolean) || '';
      await shareToChat(ctx, {title: `把「${s.name}」发给…`, what: '这身', message: {kind: 'outfit', outfit: {name: s.name, text: s.description, owner: s.owner, ...(photoId ? {photoId} : {})}}});
    }
    if (key === 'rename') {
      const d = ctx.dialog('编辑搭配', `<div class="wardrobe-edit"><div class="wardrobe-edit-gallery" data-photo-gallery></div>
        ${field('名字', input('name', s.name, 'text', `maxlength="${WARDROBE_LIMITS.name}"`))}
        ${field('描述', textArea('description', s.description, `rows="3" maxlength="${WARDROBE_LIMITS.wear}"`))}
        ${field('绘图 tag（选填）', textArea('tags', s.tags || '', 'rows="2" maxlength="6000" placeholder="例如：red sleeveless dress, back bow, white socks"'), '填英文标签。穿上这套后，正文出图会自动带入这里的服装 tag；留空则按单品或正文提示词出图。')}
        <div class="actions">${btn('rename-save', '保存', 'primary')}</div></div>`);
      const gallery = mountPhotoGallery(d, {
        initial: wardrobePhotos(s).map(pid => ({photoId: pid})),
        alt: s.name || '搭配配图',
        addLabel: '添加配图（正反面/细节）',
      });
      d.body.addEventListener('click', async e => {
        const save = e.target.closest('[data-action=rename-save]');
        if (!save || save.disabled) return;
        save.disabled = true;
        try {
          const name = d.body.querySelector('[data-field=name]').value;
          const description = d.body.querySelector('[data-field=description]').value.trim();
          const rawTags = d.body.querySelector('[data-field=tags]').value.trim();
          if (!description) throw Error('这套衣服还没有描述');
          if (rawTags && !validClothingTags(rawTags)) throw Error('绘图 tag 请填写英文标签（不能包含中文）');
          const photoIds = await gallery.commit('搭配-' + fileSafe(who(s.owner)));
          await api.saveWardrobeSet({id: s.id, name, description, tags: rawTags, photoId: photoIds[0] || '', photoIds});
          const cur = draft(s.owner);
          if (cur.setId === s.id) { cur.result = description; cur.photoId = photoIds[0] || ''; }
          d.close();
          await load();
        } catch (error) {
          save.disabled = false;
          ctx.notify(error.message, {error: true});
        }
      });
    }
    if (key === 'delete' && await ctx.confirm(`删除「${s.name}」？`, '试穿图和单品会留在原处。')) {
      await api.deleteWardrobe([s.id]);
      const current = draft(s.owner);
      if (current.setId === s.id) current.setId = '';
      if (current.recordSet?.id === s.id) delete current.recordSet;
      await load();
    }
  }

  // ---------- taps ----------
  function toggle(id) {
    if (picked.has(id)) picked.delete(id); else picked.add(id);
    syncPicks();
  }
  let held, pressedClick = '', suppressTimer = 0;
  function cancelHold() {
    if (held) win.clearTimeout(held.timer);
    held = null;
  }
  const holdTarget = '[data-action=item-card-photo], .wardrobe-catalog-label, .wardrobe-name, .wardrobe-set-main, .wardrobe-set-photo';
  const itemKey = el => el.dataset.id || el.dataset.catalogId;
  function heldMenu(id) {
    const set = all.sets.find(row => row.id === id);
    return set ? setMore(set) : itemMore(id);
  }
  v.on('pointerdown', holdTarget, (el, event) => {
    win.clearTimeout(suppressTimer);
    pressedClick = '';
    if (event.button > 0 || held) return;
    const id = itemKey(el);
    held = {id:event.pointerId, x:event.clientX, y:event.clientY, timer:win.setTimeout(() => {
      if (!v.root.contains(el)) return;
      pressedClick = id;
      if (picked.size && !id.startsWith('wardrobe:set:')) { picked.add(id); syncPicks(); }
      else heldMenu(id).catch(error => ctx.notify(error.message, {error:true}));
    }, 400)};
  });
  v.root.addEventListener('pointermove', e => {
    if (held?.id === e.pointerId && Math.hypot(e.clientX - held.x, e.clientY - held.y) > 9) cancelHold();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) v.root.addEventListener(type, e => {
    if (held?.id === e.pointerId) cancelHold();
    if (!pressedClick) return;
    win.clearTimeout(suppressTimer);
    suppressTimer = win.setTimeout(() => { pressedClick = ''; }, 450);
  });
  v.on('contextmenu', holdTarget, (el, event) => {
    event.preventDefault();
    if (event.button === 2 && !held && !pressedClick) return heldMenu(itemKey(el));
  });
  v.on('keydown', '[data-action=item-card-photo]', (el, event) => {
    if (event.shiftKey && event.key === ' ') { event.preventDefault(); toggle(el.dataset.id); }
  });
  v.back = () => {
    if (picked.size) { picked.clear(); syncPicks(); return true; }
    if (!catalogOpen) return false;
    catalogOpen = false; render(); v.root.scrollTop = ownerScroll;
    return true;
  };
  v.on('change', '[data-field^=catalog-]', el => {
    if (el.dataset.field === 'catalog-category') catalogCategory = el.value;
    else if (el.dataset.field === 'catalog-style') catalogStyle = el.value;
    else catalogAge = el.value;
    render();
  });
  v.on('change', '[data-field=closet-style]', el => { personalStyle = el.value; render(); });
  v.on('click', '[data-catalog-id]', el => {
    const id = el.dataset.catalogId;
    if (pressedClick === id) { pressedClick = ''; return; }
    editItem(id, {sharedCatalog:true});
  });
  v.on('click', '[data-owner]', el => switchTo(el.dataset.owner));
  v.on('click', '[data-filter]', el => { filter = el.dataset.filter; render(); });
  v.root.addEventListener('input', e => {
    const key = e.target.dataset?.field;
    if (key === 'wish') draft().wish = e.target.value;
    if (key !== 'result') return;
    const current = draft();
    if (current.result.trim() !== e.target.value.trim()) { current.setId = ''; current.photoId = ''; current.suggestedItems = undefined; v.root.querySelector('.wardrobe-tryon')?.remove(); }
    current.result = e.target.value;
    const none = !e.target.value.trim();
    for (const action of ['outfit-wear', 'outfit-save', 'outfit-draw']) { const b = v.root.querySelector(`[data-action=${action}]`); if (b && !(action === 'outfit-draw' && drawing) && !(action === 'outfit-save' && saving)) b.disabled = none; }
  });
  v.on('click', '[data-action]', async el => {
    const action = el.dataset.action, d = draft();
    switch (action) {
      case 'wardrobe-menu': {
        const key = await menu(ctx, '衣柜操作', [
          {key:'add', icon:'add', label:'添加衣物'},
          {key:'settings', icon:'sliders', label:'衣柜设置'},
        ]);
        if (key === 'add') addSheet();
        if (key === 'settings') await wardrobeSettings(ctx);
        break;
      }
      case 'tab': tab = el.dataset.value; render(); break;
      case 'mode': d.mode = el.dataset.value; render(); break;
      case 'item-edit':
        if (pressedClick === el.dataset.id) { pressedClick = ''; break; }
        editItem(el.dataset.id); break;
      case 'item-card-photo':
        if (pressedClick === el.dataset.id) { pressedClick = ''; break; }
        if (picked.size) toggle(el.dataset.id);
        else editItem(el.dataset.id, {sharedCatalog:catalogOpen});
        break;
      case 'pick-clear': pressedClick = ''; picked = new Set(); syncPicks(); break;
      case 'pick-wear': await wearItems(all.items.filter(x => picked.has(x.id) && (x.owner === owner || x.shared))); break;
      case 'pick-outfit': tab = 'outfit'; d.mode = 'closet'; render(); v.root.scrollTop = 0; break;
      case 'pick-draw': await v.busy(el, async () => {
        if (api.getState().draw.engine !== 'nai') throw Error('请先在绘图里切换到 NovelAI');
        if (!api.drawReady()) throw Error(api.drawMissing());
        const ids = all.items.filter(item => picked.has(item.id) && item.description && !item.photoId).map(item => item.id);
        if (!ids.length || ids.length > WARDROBE_DRAW_MAX) throw Error(`请选择 1 到 ${WARDROBE_DRAW_MAX} 件有描述、还没有图片的单品`);
        const skipped = picked.size - ids.length;
        const allowPaid = api.drawQuote().free === false;
        const tagged = all.items.filter(item => ids.includes(item.id) && hasEnglishTags(item.naiTags)).length;
        const detail = [tagged === ids.length ? '已选单品都已存绘图标签，将直接用 NovelAI 出图。' : '只用一次文字模型转换缺少标签的单品，再用 NovelAI 逐件出图。'];
        if (tagged && tagged < ids.length) detail.push(`${tagged} 件会沿用已存的绘图标签。`);
        if (skipped) detail.push(`${skipped} 件已有图片或缺少描述的单品会跳过。`);
        if (allowPaid) detail.push('当前设置下，每张图会扣 Anlas。');
        if (!await ctx.confirm(`给 ${ids.length} 件单品出图？`, detail.join('\n'))) return;
        ctx.notify('正在批量出图，完成的图片会自动放进衣柜');
        const result = await api.wardrobeDrawItems({ids, allowPaid});
        await load();
        ctx.notify(`已画 ${result.count}／${ids.length} 件。${result.error}`, {error:!!result.error});
      }); break;
      case 'pick-delete':
        {
          const ids = [...picked], shared = all.items.some(item => item.shared && picked.has(item.id));
          if (await ctx.confirm(`把这 ${ids.length} 件拿出衣柜？`, shared ? '其中的通用衣物也会从其他角色的通用衣柜中移除。照片仍留在相册。' : '照片还留在相册里。')) {
            await api.deleteWardrobe(ids); picked.clear(); await load();
          }
          break;
        }
      case 'catalog-menu': await sharedWardrobeMenu(ctx, all.items.filter(x => x.shared), catalogueMatches(), () => addSheet(true)); break;
      case 'wear-detail': { const wear = currentWear(); if (wear?.pieces?.length) showWear(wear); break; }
      case 'wear-tryon': { const wear = currentWear(); if (wear) await v.busy(el, () => tryRecorded(wear)); break; }
      case 'wear-save': { const wear = currentWear(); if (wear) await v.busy(el, () => saveRecorded(wear)); break; }
      case 'wear-off': await api.clearWardrobeWear(owner); await load(); ctx.notify('脱下了'); break;
      case 'suggest': await v.busy(el, suggest); break;
      case 'outfit-wear': {
        const set = all.sets.find(x => x.id === d.setId);
        if (set) await wearSet(set);
        else if (d.result.trim()) {
          const items = draftItems(d);
          await api.setWardrobeWear({owner, text:d.result, items, pieces:piecesOf(items)});
          await load(); ctx.notify(who() + '穿上了，下一次正文会写进去');
        }
        break;
      }
      case 'outfit-save': await v.busy(el, saveOutfit); break;
      case 'shared-closet':
        ownerScroll = v.root.scrollTop; picked.clear(); catalogOpen = true;
        catalogAge = catalogCut = catalogCategory = catalogStyle = ''; render(); v.root.scrollTop = 0; break;
      case 'shared-settings': sharedSettings(); break;
      case 'catalog-cut': catalogCut = el.dataset.value; render(); break;
      case 'catalog-reset': catalogAge = catalogCut = catalogCategory = catalogStyle = ''; render(); break;
      case 'owners-all': ownersSheet(); break;
      case 'outfit-draw': await v.busy(el, tryOn); break;
      case 'tryon-open': {
        const set = all.sets.find(x => x.id === d.setId);
        const ids = set && set.photoId === d.photoId ? wardrobePhotos(set) : d.photoId ? [d.photoId] : [];
        if (ids.length) openAlbum({ctx, host: v.root.closest('.screen') || ctx.doc.body, ids, from: el.getBoundingClientRect(), load: id => api.getPhoto(id)});
        break;
      }
      case 'set-photo': {
        if (pressedClick === el.dataset.id) { pressedClick = ''; break; }
        const set = all.sets.find(x => x.id === el.dataset.id);
        const ids = wardrobePhotos(set);
        if (ids.length) openAlbum({ctx, host:v.root.closest('.screen') || ctx.doc.body, ids, from:el.getBoundingClientRect(), load:id => api.getPhoto(id)});
        break;
      }
      case 'set-load': {
        if (pressedClick === el.dataset.id) { pressedClick = ''; break; }
        const s = all.sets.find(x => x.id === el.dataset.id);
        if (!s) break;
        d.result = s.description; d.suggestedItems = s.items; d.photoId = s.photoId || ''; d.setId = s.id;
        render();
        v.root.querySelector('[data-field=result]')?.scrollIntoView?.({block: 'center', behavior: 'smooth'});
        break;
      }
      case 'set-more': { const s = all.sets.find(x => x.id === el.dataset.id); if (s) await setMore(s); break; }
    }
  });
  // Changes from anywhere (a photo recognized, the story changing clothes, a sync) come as one redraw.
  v.onWardrobe = () => { win.clearTimeout(soon); soon = win.setTimeout(() => load().catch(() => {}), 60); };
  v.refresh = () => load();
  v.leave = () => { cancelHold(); pressedClick = ''; for (const swipe of setSwipes) swipe.close(); };
  const dispose = v.dispose;
  v.dispose = () => { clearSetSwipes(); cancelHold(); win.clearTimeout(suppressTimer); win.clearTimeout(soon); for (const url of urls.values()) win.URL.revokeObjectURL(url); urls.clear(); dispose(); };
  load().catch(error => ctx.notify(error.message, {error: true}));
  return v;
}

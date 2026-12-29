import {createView, esc, engines, btn, field, input, select, textArea, heading, help, groupTitle, plate, avatar, toggle, languageField, languageName, typedLanguages} from './common.js';
import {swipeRow, mountSwipeList} from './swipe-list.js';
import {layerSort} from './layer-sort.js';
import {layerTree, arrangeRows} from '../core/layers.js';
import {lookTest} from '../core/draw.js';
import {roleSpeechSpeed, fishChannel} from '../core/parameters.js';
import {openCustomCatalog, modelPicker} from './custom-catalog.js';
import {voiceModelControl, chooseVoiceModel, readVoiceModelChoices} from './voice-model-picker.js';
import {voiceFromLink, customSetOf, customParams, customSlots, allowsAutoModel, AUTO_MODEL} from '../core/custom-voice.js';
import {pickPicture} from './draw-images.js';
import {VOICE_GENDERS, VOICE_AGES, voiceGenderLabel, voiceAgeLabel, poolLine, poolKey, readPoolFile, poolFile, guessVoice} from '../core/auto-voice.js';
import {saveFile} from '../download.js';
import {icon, halo} from './icons.js';
import {lockSliders} from './slider-lock.js';
import {activeAppearancePreset, syncActiveAppearancePreset, selectAppearancePreset, addAppearancePreset, renameAppearancePreset, deleteAppearancePreset, roleVolume, ROLE_PROMPT_LIMITS} from '../core/routes.js';

function barcode(seed) {
  let h = 0, bars = '';
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  for (let i = 0; i < 40; i++) { h = (h * 1103515245 + 12345) >>> 0; bars += `<i style="flex:${1 + (h >>> 28) % 3}"></i>`; }
  return bars;
}
const number = i => 'No.' + String(i + 1).padStart(3, '0');

export function rolesApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'roles'), drafts = new Map(), voiceNames = new Map();
  let current = null;
  const changed = () => { const el = v.root.querySelector('[data-save-state]'); if (el) el.textContent = '未保存'; };
  // A MiMo voice description can run to a few sentences: cards show its start, the editor shows it whole.
  // The 音色收藏夹's names by voice: read once per drawing of the list (each read of the settings copies all of them, and
  // asking once per role made the list slower with every role).
  const poolNames = (st = null) => new Map(favorites(st).map(f => [poolKey(f), f.name]));
  const voiceLabel = (voice, pool = poolNames(), route = current) => {
    const key = route && favoriteKey(route.engine, voice, route.model);
    const selected = route?.voiceChoice;
    const name = pool.get(key) || voiceNames.get(key) || (selected?.key === key && selected.name) || voice;
    return name.length > 16 ? name.slice(0, 15) + '…' : name;
  };
  // 音色收藏夹 (stored as voicePool: 自动挑音色 picks from it first): voices kept with a name and a note of the user's own.
  const favorites = (st = null) => (st || api.getState()).voicePool || [];
  const favoriteModel = (engine, model = '') => engine === 'custom' ? customSetOf(api.readState().connections.custom, model) : model;
  const favoriteKey = (engine, voice, model = current?.model || '') => poolKey({engine, voice, model: favoriteModel(engine, model)});
  const isFavorite = (engine, voice, model, st = null) => favorites(st).some(f => poolKey(f) === favoriteKey(engine, voice, model));

  // ---------- the list: rows that go the way Procreate's layers do ----------
  let listDrawn = '', query = '', filter = '', swipe = null, sort = null, seenCard = null;
  const space = () => api.phoneSpace?.() || {};
  // (Another card's role of the same name is not this card's, though the name is among its people.)
  const inCard = (r, sp) => !!sp.key && !sp.others?.has(r.id) && ((sp.members || []).includes(r.name) || !!r.cards?.includes(sp.key));
  /** The roles another card has by a name someone here has too, with what is left of the list seen from here. */
  const othersHere = roles => { const here = new Set((api.rolesHere?.() || roles).map(r => r.id)); return new Set(roles.filter(r => !here.has(r.id)).map(r => r.id)); };
  /** Which card a role is of: said on a row when another role has its name. */
  const cardLabel = (r, state) => {
    const key = (r.cards || []).find(k => !k.includes('#'));
    if (!key) return '所有卡';
    return state.roleGroups?.find(g => g.card === key)?.name || (key === space().key && space().name) || key.replace(/^[a-z]+:/, '').replace(/\.[^.]+$/, '');
  };
  /** What the 筛选 chips ask for. */
  const FILTERS = {card: ['这张卡', inCard], voice: ['待配音', r => !r.voice], look: ['没外貌', r => !r.appearance?.trim()]};
  const tree = () => layerTree(api.getState().routes, api.getState().roleGroups).map(e => e.style ? {style: e.style.id} : {group: {...e.group}, styles: e.styles.map(r => r.id)});
  const groupName = () => { const taken = new Set(api.getState().roleGroups.map(g => g.name)); for (let n = 1; ; n++) { const name = n === 1 ? '新建组' : `新建组 ${n}`; if (!taken.has(name)) return name; } };
  /** Picked rows as roles: a group's row stands for its roles. */
  const rolesOf = ids => [...new Set(ids.flatMap(id => id.startsWith('g:') ? tree().find(e => e.group?.id === id.slice(2))?.styles || [] : [id]))];
  function roleRow(r, pool, twin = '') {
    const voiced = !!r.voice, engine = voiced ? r.engine : 'none';
    const actions = [...(voiced ? [{key: 'audition', label: '试听', icon: 'play'}] : []), {key: 'edit', label: '改', icon: 'edit'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}];
    return swipeRow(r.id, `<button type="button" class="list-row role-row" data-action="edit-role" data-id="${esc(r.id)}" data-engine="${engine}">${avatar(r.name, engine, 44, r.ownKey || r.name)}<span class="role-row-text"><strong>${esc(r.name)}${twin ? ` <span class="auto-chip">${esc(twin)}</span>` : ''}</strong>${voiced
      ? `<small>${plate(engines[r.engine])}<span class="role-voice">${esc(voiceLabel(r.voice, pool, r))}</span>${r.autoVoice ? ' <span class="auto-chip">自动挑的</span>' : ''}</small>`
      : '<small class="unset">待配音</small>'}</span></button>`, actions, {label: r.name});
  }
  const GROUP_ACTIONS = [{key: 'rename', label: '改名', icon: 'edit'}, {key: 'ungroup', label: '解散', icon: 'layers'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}];
  function listRows(st = null) {
    const state = st || api.getState(), pool = poolNames(state), sp = {...space(), others: othersHere(state.routes)}, word = query.trim().toLowerCase();
    const twin = r => state.routes.some(x => x.id !== r.id && x.name === r.name) ? cardLabel(r, state) : '';
    if (word || filter) {
      const shown = state.routes.filter(r => (!filter || FILTERS[filter][1](r, sp)) && (!word || [r.name, ...(r.aliases || []), r.voice ? voiceLabel(r.voice, pool, r) : ''].join(' ').toLowerCase().includes(word)));
      return shown.map(r => roleRow(r, pool, twin(r))).join('') || '<p class="hint role-none">没有这样的角色</p>';
    }
    return layerTree(state.routes, state.roleGroups).map(e => e.style ? roleRow(e.style, pool, twin(e.style)) : swipeRow('g:' + e.group.id, `<div class="list-row style-group-row" aria-expanded="${e.group.open}"><span class="style-group-chevron">${icon('chevron')}</span><span class="style-group-art">${icon('layers')}</span><span><strong data-group-name>${esc(e.group.name)}</strong><small>${e.styles.length} 个角色${e.styles.some(r => !r.voice) ? ` · ${e.styles.filter(r => !r.voice).length} 个待配音` : ''}</small></span>${sp.key && e.group.card === sp.key ? '<span class="chip">在玩</span>' : ''}</div>`, GROUP_ACTIONS, {className: 'style-group', label: e.group.name})
      + `<div class="style-group-body" data-group-body="${esc(e.group.id)}"${e.group.open ? '' : ' data-closed'}><div class="style-group-inner">${e.styles.map(r => roleRow(r, pool, twin(r))).join('')}</div></div>`).join('');
  }
  // (Whatever was being looked for stays in sight when so many have been deleted that the box would otherwise go.)
  function listTools(roles) {
    const sp = {...space(), others: othersHere(roles)}, chips = Object.entries(FILTERS).map(([key, [label, test]]) => [key, label, roles.filter(r => test(r, sp)).length]).filter(([key, , n]) => n > 0 || filter === key);
    return (roles.length > 8 || query ? `<div class="field role-search"><input class="search" type="search" data-role-search value="${esc(query)}" placeholder="搜索名字、别名、音色" aria-label="搜索角色" autocomplete="off"></div>` : '')
      + ((roles.length > 3 || filter) && chips.length ? `<div class="grid-choices role-filters" role="group" aria-label="筛选">${chips.map(([key, label, n]) => `<button type="button" data-action="role-filter" data-key="${key}" aria-pressed="${filter === key}">${label} · ${n}</button>`).join('')}</div>` : '');
  }
  function listHTML(rows = null, st = null) {
    const state = st || api.getState(), roles = state.routes;
    const body = rows === null ? listRows(state) : rows;
    return heading('角色', help('给聊天里说话的角色配一个声音。也可以直接点聊天里的声波，遇到没配过的角色会带你来这里；点右上角「＋」可手动新增，或从角色卡、用户人设和世界书一键提取相关人物。') + btn('add-role', icon('add'), 'round-button', 'aria-label="新增角色"'), `Character · ${String(roles.length).padStart(2, '0')}`)
      + poolGroup(state) + listTools(roles)
      + (roles.length ? `<div class="group style-list role-list" data-role-list>${body}</div>` : `<div class="actions">${btn('add-role', icon('add') + '新增角色', 'secondary')}</div>`);
  }
  /** Only the rows: typing in the search box keeps the keyboard up, and a moved row glides. */
  function paintRows() {
    const state = api.getState(), list = v.root.querySelector('[data-role-list]'), rows = listRows(state);
    if (list) list.innerHTML = rows;
    listDrawn = listHTML(rows, state);
  }
  /** The list as put in order. Drafts go along (one saved later would put its role back in the group it was in); a group opened or shut has already changed by itself, nothing needs drawing again for it. */
  function keepOrder(next) {
    for (const r of api.arrangeRoles(next)) { const draft = drafts.get(r.id); if (!draft) continue; if (r.group) draft.group = r.group; else delete draft.group; }
    listDrawn = listHTML();
  }
  function renderList() {
    if (v.root.querySelector('.role-list.sorting')) return;
    // Those met before there were groups go in the groups of their cards, once.
    let state = api.getState();
    if (!state.roleGroupsSorted) { api.sortRolesByCard?.(api.tavernCards?.() || []); state = api.getState(); }
    const html = listHTML(null, state);
    // Reopening 角色 draws the list again only when something in it changed: with dozens of roles, drawing them all
    // again for nothing was most of the time it took. (A switch flipped but not saved still gets drawn again.)
    if (html === listDrawn && v.root.querySelector('[data-role-list]') && swipe && ![...v.root.querySelectorAll('input[type=checkbox]')].some(b => b.checked !== b.defaultChecked)) return;
    listDrawn = html;
    swipe?.dispose(); swipe = null;
    v.draw(html);
    mountList();
  }
  /** Coming in with another card in the tavern: its group opens, and is brought into view. */
  function showPlaying() {
    if (v.disposed || current) return;
    // Made before it is on the page, there is nothing to measure yet.
    if (!v.root.isConnected) { ctx.win.setTimeout(showPlaying, 0); return; }
    const key = space().key || '';
    if (key === seenCard) return;
    const first = seenCard === null;
    seenCard = key;
    if (!key || query || filter) return;
    const state = api.getState(), group = state.roleGroups.find(g => g.card === key);
    if (!group || !sort) return;
    if (!group.open) sort.toggle(group.id);
    const row = sort.rowOf('g:' + group.id);
    if (!row) return;
    // (The phone may be growing out of its icon just now: in the view's own pixels.)
    const box = v.root.getBoundingClientRect(), top = (row.getBoundingClientRect().top - box.top) / (box.height / v.root.offsetHeight || 1);
    if (!first || top > v.root.clientHeight * .6) v.root.scrollTop += top - 8;
  }
  function mountList() {
    const list = v.root.querySelector('[data-role-list]');
    if (!list) return;
    sort = layerSort({ctx, list, tree, commit: keepOrder, paint: paintRows, groupName, scroller: () => v.root});
    swipe = mountSwipeList(list, {ctx,
      hint: '点一下改，按住可以拖动排序；左滑：试听、改、删除；右滑：多选、建组、合并；点组：展开或收起',
      mouseHint: '点一下改，按住可以拖动排序；⋯ 或右键：试听、改、删除；Ctrl / ⌘ 点：多选、建组、合并；点组：展开或收起',
      sort: {start: (row, point, picked) => query || filter ? null : sort.lift(row, point, picked)},
      onTap: id => { if (id.startsWith('g:')) sort.toggle(id.slice(2)); },
      onAction: async (key, id) => {
        try {
          if (id.startsWith('g:')) {
            const gid = id.slice(2), entry = tree().find(e => e.group?.id === gid);
            if (!entry) return;
            if (key === 'rename') sort.rename(gid);
            else if (key === 'ungroup') sort.arrange(tree().flatMap(e => e.group?.id === gid ? e.styles.map(style => ({style})) : [e]));
            else if (key === 'delete' && await ctx.confirm(`删除组「${entry.group.name}」？`, `里面的 ${entry.styles.length} 个角色和他们的音色设置会一起删掉。只想拆开组，用「解散」。`)) dropRoles(entry.styles);
            return;
          }
          const role = (api.readState?.() || api.getState()).routes.find(r => r.id === id);
          if (!role) return;
          if (key === 'edit') edit(id);
          else if (key === 'audition') api.audition(role);
          else if (key === 'delete' && await ctx.confirm(`删除角色「${role.name}」？`, '其他角色的音色和预设会保留。')) dropRoles([id]);
        } catch (error) { ctx.notify(error.message, {error: true}); }
      },
      bulk: [{key: 'group', label: '建组', icon: 'layers'}, {key: 'merge', label: '合并', icon: 'person'}, ...(api.autoPickVoice ? [{key: 'voice', label: '挑音色', icon: 'wave'}] : []), {key: 'delete', label: '删除', icon: 'trash', danger: true}],
      onBulk: async (key, ids) => {
        const picked = rolesOf(ids);
        if (key === 'group') return sort.makeGroup(ids);
        if (key === 'merge') return mergeRoles(picked);
        if (key === 'voice') return pickVoices(picked);
        if (key === 'delete' && await ctx.confirm(`删除这 ${picked.length} 个角色？`, '他们的音色设置会一起删掉，其他角色保留。')) dropRoles(picked);
      }});
  }
  function dropRoles(ids) {
    api.deleteRoutes(ids);
    for (const id of ids) drafts.delete(id);
    listDrawn = ''; render();
  }
  /** Picked roles that are one person (the same name written two ways): the one with a voice stays. */
  async function mergeRoles(ids) {
    const all = (api.readState?.() || api.getState()).routes, roles = ids.map(id => all.find(r => r.id === id)).filter(Boolean);
    if (roles.length < 2) { ctx.notify('至少选两个角色才能合并'); return; }
    const keep = roles.find(r => r.voice) || roles[0], others = roles.filter(r => r !== keep);
    if (!await ctx.confirm(`合并成「${keep.name}」？`, `${others.map(r => r.name).join('、')} 会变成这个角色的别名，以后都用同一个音色。没写的外貌和资料从被合并的人那里补上。`)) return;
    api.mergeRoutes(roles.map(r => r.id));
    for (const r of others) drafts.delete(r.id);
    drafts.delete(keep.id);
    listDrawn = ''; render();
    ctx.notify(`已合并成「${keep.name}」`);
  }
  /** 挑音色 for the picked roles that have none, one after another. */
  async function pickVoices(ids) {
    const all = (api.readState?.() || api.getState()).routes, roles = ids.map(id => all.find(r => r.id === id)).filter(r => r && !r.voice);
    if (!roles.length) { ctx.notify('选中的角色都有音色了'); return; }
    if (!await ctx.confirm(`给 ${roles.length} 个角色挑音色？`, '每个角色会调用一两次文字模型。')) return;
    let done = 0, failed = '';
    for (const r of roles) {
      ctx.notify(`正在挑「${r.name}」（${done + 1}/${roles.length}）`);
      try { await api.autoPickVoice(r.name); done++; } catch (error) { failed = error.message; }
    }
    listDrawn = ''; render();
    ctx.notify(failed ? `挑好了 ${done} 个，有的没挑成：${failed}` : `挑好了 ${done} 个`, failed ? {error: true} : undefined);
  }
  /** The 音色收藏夹, which 自动挑音色 picks from first (its switch is in 设置 → 正文 → 正文语音 since 0.9.31). */
  function poolGroup(st = null) {
    const pool = (st || api.getState()).voicePool || [];
    return `<div class="group"><button class="list-row" data-action="voice-pool"><span><strong>音色收藏夹</strong><small>${pool.length ? `${pool.length} 个音色 · 角色页填音色时可以直接选` : '还是空的：在「从列表选」里点 ♡，或在收藏夹里手动添加'}</small></span>${icon('next')}</button></div>`;
  }

  const speedFor = (route, connection = api.getState().connections[route.engine]) => roleSpeechSpeed(route, connection, {
    fishSubscription: route.engine === 'fish' && fishChannel(connection, api.fishSubscriptionStatus?.()?.connected === true) === 'subscription'
  });
  const speedLabel = speed => {
    if (!speed) return '当前不可调';
    if (speed.mode === 'playback') {
      if (speed.value !== undefined) return `${speed.value.toFixed(2)}×（插件）`;
      if (speed.key) return Math.abs(speed.inherited - 1) >= 0.005 ? `跟随引擎（插件 ${speed.inherited.toFixed(2)}×）` : '跟随引擎（插件）';
      return '1.00×（插件）';
    }
    return speed.value === undefined ? '跟随引擎' : `${speed.value.toFixed(2)}×`;
  };
  const speedHint = speed => {
    if (!speed) return '';
    if (speed.mode === 'playback') {
      if (speed.key) return speed.value !== undefined
        ? `插件本地变速不变调 · 引擎默认 ${speed.inherited.toFixed(2)}×`
        : `Free 模型自动由插件本地变速不变调（当前跟随引擎 ${speed.inherited.toFixed(2)}×）`;
      return speed.value !== undefined
        ? '插件本地变速不变调 · 不重调语音接口'
        : '该模型不支持接口调速，拖动滑块将由插件本地变速不变调';
    }
    return speed.value !== undefined
      ? `引擎默认 ${speed.inherited.toFixed(2)}×`
      : `当前跟随引擎（${speed.inherited.toFixed(2)}×）`;
  };
  const volumePercent = route => Math.round(roleVolume(route) * 100);
  const auditionDrafts = new Map();
  const auditionKey = route => route?.id || 'new';
  const auditionOf = route => auditionDrafts.get(auditionKey(route)) || {text: '', emotion: ''};
  const tuneSummary = (route, connection) => [
    auditionOf(route).text.trim() ? '自定义试听' : '',
    speedLabel(speedFor(route, connection)),
    `${volumePercent(route)}%`,
  ].filter(Boolean).join(' · ');

  function editSpeed() {
    const route = current, engine = route.engine, speed = speedFor(route);
    if (!speed) {
      const reason = engine === 'fish' ? '当前 Fish 网页订阅通道不提供原生语速。' : '当前引擎或模型不提供可单独调整的合成语速。';
      ctx.dialog('角色语速', `<p class="hint">${esc(reason)}</p>`);
      return;
    }
    let custom = speed.value !== undefined;
    const button = (value, label) => `<button type="button" data-speed-mode="${value}" aria-pressed="${custom === value}">${label}</button>`;
    const d = ctx.dialog('角色语速', `<div class="segmented" role="group" aria-label="语速设置">${button(false, '跟随引擎')}${button(true, '自定义')}</div>
      <p class="hint" data-speed-inherited${custom ? ' hidden' : ''}>引擎语速 ${speed.inherited.toFixed(2)}×</p>
      <div data-speed-value${custom ? '' : ' hidden'}>${field('语速倍率', input('role-speed', speed.value ?? speed.inherited, 'number', `min="${speed.min}" max="${speed.max}" step="0.01" inputmode="decimal" required`))}</div>
      <div class="actions">${btn('apply-speed', '应用', 'primary')}</div>`);
    d.body.addEventListener('click', e => {
      const mode = e.target.closest('[data-speed-mode]');
      if (mode) {
        custom = mode.dataset.speedMode === 'true';
        for (const chip of d.body.querySelectorAll('[data-speed-mode]')) chip.setAttribute('aria-pressed', String(chip === mode));
        d.body.querySelector('[data-speed-value]').hidden = !custom;
        d.body.querySelector('[data-speed-inherited]').hidden = custom;
        return;
      }
      if (!e.target.closest('[data-action=apply-speed]')) return;
      if (v.disposed || current !== route || route.engine !== engine) { d.close(); return; }
      const value = d.body.querySelector('[data-field=role-speed]');
      if (custom && !value.reportValidity()) return;
      route.bindings ||= {};
      const binding = route.bindings[engine] ||= {voice:route.voice, model:route.model || ''};
      if (custom) binding.speed = value.valueAsNumber;
      else delete binding.speed;
      d.close();
      const spEl = v.root.querySelector('[data-role-speed-label]');
      if (spEl) spEl.textContent = speedLabel(speedFor(route));
      const tuneEl = v.root.querySelector('[data-role-tune-label]');
      if (tuneEl) tuneEl.textContent = tuneSummary(route);
      changed();
    });
  }

  function renderSpeedTune(route, connection) {
    const sp = speedFor(route, connection);
    if (!sp) {
      return '<div class="role-tune-block"><div class="meter-label"><span>语速</span><output data-role-speed-label>当前不可调</output></div><p class="hint" style="margin:2px 0 0;padding:0">当前引擎或模型不支持单独调速。</p></div>';
    }
    const isCustom = sp.value !== undefined;
    const shown = (isCustom ? sp.value : sp.inherited).toFixed(2);
    const tip = sp.mode === 'playback'
      ? '该模型不支持接口原生调速，小手机会在本地播放时变速不变调（不额外消耗语音额度）。'
      : '单独微调这个角色说话的语速倍率；不调时默认跟随引擎语速。';
    return `<div class="role-tune-block" data-role-speed-block>
      <div class="field" style="margin:0"><div class="meter-label"><span>${sp.mode === 'playback' ? '语速（插件变速）' : '语速'}${help(tip)}</span><output data-role-speed-label>${esc(speedLabel(sp))}</output></div>
      <input class="slider" type="range" min="${sp.min}" max="${sp.max}" step="0.05" value="${shown}" data-role-speed="speed" data-id="${esc(route.id || 'new')}" aria-label="角色语速"></div>
      <div class="role-tune-foot"><small class="hint" data-role-speed-hint>${esc(speedHint(sp))}</small>${btn('role-speed-reset', sp.key ? '跟随引擎' : '恢复 1.00×', 'text-button', isCustom ? '' : 'hidden')}</div>
    </div>`;
  }

  function roleDictSummary(route, groups = []) {
    const ov = route?.pronunciationGroups || {};
    const on = [], off = [];
    for (const g of groups) {
      if (ov[g.id] === 'on') on.push(g.name);
      else if (ov[g.id] === 'off') off.push(g.name);
    }
    if (!on.length && !off.length) return '跟随全局';
    const parts = [];
    if (on.length) parts.push(`启用：${on.slice(0, 2).join('、')}${on.length > 2 ? ` 等 ${on.length} 组` : ''}`);
    if (off.length) parts.push(`关闭：${off.slice(0, 2).join('、')}${off.length > 2 ? ` 等 ${off.length} 组` : ''}`);
    return parts.join(' · ');
  }
  function roleDictSectionHTML(route, st = null) {
    const dict = (st || api.getState()).pronunciation;
    const groups = Array.isArray(dict?.groups) ? dict.groups : [];
    if (!groups.length) return '';
    const entries = Array.isArray(dict?.entries) ? dict.entries : [];
    const counts = new Map();
    for (const e of entries) if (e?.group) counts.set(e.group, (counts.get(e.group) || 0) + 1);
    const ov = route?.pronunciationGroups || {};
    const rows = groups.map(g => {
      const mode = ov[g.id] === 'on' ? 'on' : ov[g.id] === 'off' ? 'off' : 'default';
      const meta = `${g.enabled === false ? '全局已关' : '全局已开'} · ${counts.get(g.id) || 0} 条`;
      const btnHtml = (m, label) => `<button type="button" data-role-dict-group="${esc(g.id)}" data-role-dict-mode="${m}" aria-pressed="${mode === m}">${label}</button>`;
      return `<div class="role-dict-row"><div class="role-dict-copy"><strong>${esc(g.name)}</strong><small>${esc(meta)}</small></div><div class="segmented role-dict-seg" role="group" aria-label="${esc(g.name)} 对此角色生效方式">${btnHtml('default', '默认')}${btnHtml('on', '启用')}${btnHtml('off', '关闭')}</div></div>`;
    }).join('');
    return `<details data-group="role-dict"><summary>发音词典<small class="fold-note" data-role-dict-summary>${esc(roleDictSummary(route, groups))}</small></summary><div class="fold-body">
      <p class="hint" style="margin:0 0 8px;padding:0">默认跟随分组的全局开关；设「启用」可让全局关闭的词典只对这个角色生效，设「关闭」可排除全局开启的分组。</p>
      <div class="role-dict-list">${rows}</div>
    </div></details>`;
  }

  function renderEditor() {
    listDrawn = '';
    swipe?.dispose(); swipe = null;
    // Share one read-only snapshot across the synchronous role editor render.
    const st = api.getState();
    const r = current, c = st.connections[r.engine], schema = api.engineSchema(r.engine);
    const saved = st.routes.findIndex(x => x.id === r.id), pending = api.pendingRole() === r.name && !!r.name;
    const voiced = !!r.voice, model = r.model || c.model;
    const favList = favorites(st);
    const hasEngineFavs = favList.some(f => f.engine === r.engine);
    const mimo = r.engine !== 'mimo' ? '' : /voicedesign$/.test(model) ? 'design' : /voiceclone$/.test(model) ? 'clone' : 'preset';
    v.draw(heading(r.id ? '角色配音' : '新增角色', '', 'Voice Route')
      + (pending ? `<div class="banner">${icon('alert')}<span>播放停在「${esc(r.name)}」这里，选好音色后可以继续。</span></div>` : '')
      + (r.autoVoice && voiced ? `<div class="banner auto-banner">${icon('wave')}<span>这个音色是自动挑的${r.autoReason ? `（${esc(r.autoReason)}）` : ''}。不满意可以从列表换一个，或者${api.autoPickVoice ? '' : '在酒馆里打开小手机后'}「重新挑」。</span>${api.autoPickVoice && r.id ? btn('repick-voice', '重新挑', 'chip-button') : ''}</div>` : '')
      + `<div class="id-card${voiced ? '' : ' none'}" data-engine="${r.engine}">
          <div class="id-top"><span>VOICE ID CARD</span>${plate(saved >= 0 ? number(saved) : 'NEW')}</div>
          <div class="id-main"><span class="id-photo">${halo()}<span data-role-avatar-slot>${avatar(r.name || '新', voiced ? r.engine : 'none', 76, r.ownKey || r.name || '新')}</span></span>
            <div style="min-width:0;flex:1"><div class="id-name" data-id-name>${esc(r.name || '新角色')}</div>
            <div class="id-fields"><span>ENGINE</span><span>${engines[r.engine]}</span><span>VOICE</span><span data-id-voice>${esc(voiced ? voiceLabel(r.voice) : '未选择')}</span><span>LANG</span><span>${esc(r.language ? languageName(r.language) : '跟随默认')}</span></div></div></div>
          <div class="barcode">${barcode((r.name || '') + r.engine + (r.voice || ''))}</div><span class="id-stamp">${voiced ? '已配音' : '待配音'}</span>
        </div>
        <div class="role-quick-bar" role="group" aria-label="角色形象与关联">
          <button type="button" class="role-quick-btn" data-action="role-avatar">${icon('person')}<span>换头像</span></button>
          <button type="button" class="role-quick-btn" data-action="jump-vn">${icon('image')}<span>立绘</span></button>
          <button type="button" class="role-quick-btn" data-action="jump-wardrobe">${icon('layers')}<span>衣柜</span></button>
        </div>
        <div class="group pad">${field('角色名称', input('name', r.name, 'text', 'placeholder="与台词里的说话者一致"'))}
          ${field('别名', input('aliases', Array.isArray(r.aliases) ? r.aliases.join('、') : r.aliases || '', 'text', 'placeholder="正文里的其他叫法，用逗号隔开"'), '正文里有时写全名、有时只写名或姓，比如「夏尔」和「夏尔·凡多姆海恩」：把其他叫法填在这里，都用这个角色的音色，不会再多出一个角色。全名里带「·」的会自动认出来。')}
          ${st.roleGroups.length ? field('分组', select('group', r.group || '', [['', '不分组'], ...st.roleGroups.map(g => [g.id, g.name])])) : ''}</div>
        ${groupTitle('引擎', help('每个角色按引擎记住音色、模型和自定义语速，切过去再切回来会恢复。'))}
        <div class="engine-tabs">${Object.entries(engines).map(([k, label]) => {
          const bound = k === r.engine ? r.voice : r.bindings?.[k]?.voice;
          return `<button class="engine-tab" data-action="route-engine" data-engine="${k}" aria-pressed="${r.engine === k}" title="${esc(label + '：' + (bound ? voiceLabel(bound) : '未选音色'))}">${label}<small>${esc(bound ? voiceLabel(bound) : '未选音色')}</small></button>`;
        }).join('')}</div>
        ${groupTitle('声音')}
        <div class="group pad" data-engine="${r.engine}">
          <div class="voice-row"><span class="disc">${icon('wave')}</span><div>${voiced ? `<strong>${esc(voiceLabel(r.voice))}</strong><small class="mono">${esc(mimo === 'design' ? '音色设计' : r.voice)}</small>` : '<strong class="unset">还没有选择音色</strong><small>从列表或收藏夹选择，或在下面粘贴音色 ID</small>'}</div>${mimo === 'design' ? '' : btn('pick-voice', '从列表选', 'chip-button')}</div>
          ${mimo !== 'design' && (voiced || hasEngineFavs) ? `<div class="actions fav-actions">${hasEngineFavs ? btn('pick-favorite', icon('heart', true) + '从收藏夹选', 'chip-button') : ''}${voiced ? (isFavorite(r.engine, r.voice, undefined, st) ? '<small class="hint">这个音色已收藏</small>' : btn('pool-add', icon('heart') + '收藏这个音色', 'text-button')) : ''}</div>` : ''}
          ${mimo === 'design'
            ? field('音色描述', textArea('voice', r.voice, 'rows="3" placeholder="例如：二十岁出头的女生，声音清亮，带点慵懒，说话慢悠悠的"'), '用一到四句话描述：性别年龄、音色质感、情绪语气、语速节奏。不要写混响、回声这类后期效果，也不要写“普通”“正常”这种模糊的词。')
            : field(mimo === 'clone' ? '克隆样本' : r.engine === 'custom' ? '音色' : '音色 ID', input('voice', r.voice, 'text', `placeholder="${mimo === 'clone' ? '填克隆样本的名字，或从列表选择' : r.engine === 'custom' ? '音色的名字或者音色 ID，或从列表选择' : '粘贴音色 ID 或从列表选择'}" autocomplete="off"`), r.engine === 'custom' ? '「自己的接口」里添加过的音色写它的名字；没添加的，直接填服务认的音色 ID 就行（比如公益站音色页网址的最后一段，粘贴整个网址也可以）。服务列出了音色的，「从列表选」里都有。' : '')}
        </div>
        <details data-group="role-voice-tune"><summary>试听、语速与音量<small class="fold-note" data-role-tune-label>${esc(tuneSummary(r, c))}</small></summary><div class="fold-body">
          <div class="role-tune-block">
            <div class="field" style="margin:0">
              <span>自定义试听台词${help('留空时点下方「试听」会念默认例句；填了文字后会直接调用语音引擎朗读这句，不调用文字模型、不消耗副 API 额度。')}</span>
              <input class="input" type="text" data-audition-text maxlength="200" value="${esc(auditionOf(r).text)}" placeholder="留空用默认例句；输入任意台词直接合成试听" autocomplete="off">
            </div>
            <div class="field" style="margin:8px 0 0">
              <span>试听情绪（可选）</span>
              <input class="input" type="text" data-audition-emotion maxlength="30" value="${esc(auditionOf(r).emotion)}" placeholder="留空默认 calm，可填 开心、温柔、低语、生气 等" autocomplete="off">
            </div>
            <div class="role-tune-foot"><small class="hint">${auditionOf(r).text.trim() ? '点下方「试听」直接念这句' : '直接调语音引擎，不调文字模型'}</small>${btn('audition-clear', '清空台词', 'text-button', auditionOf(r).text.trim() || auditionOf(r).emotion.trim() ? '' : 'hidden')}</div>
          </div>
          ${renderSpeedTune(r, c)}
          <div class="role-tune-block">
            <div class="field" style="margin:0"><div class="meter-label"><span>单独音量${help('单独微调这个角色说话时的音量（20%–200%），乘在主音量上，不影响其他角色。比如某个音色天生偏响或偏轻时可以在这里拉平。')}</span><output data-role-volume-out>${volumePercent(r)}%</output></div>
            <input class="slider" type="range" min="20" max="200" step="5" value="${volumePercent(r)}" data-role-volume="volume" data-id="${esc(r.id || 'new')}" aria-label="角色单独音量"></div>
            <div class="role-tune-foot"><small class="hint" data-role-volume-hint>${volumePercent(r) === 100 ? '当前 100%（与主音量一致）' : '已单独微调，不影响其他角色'}</small>${btn('role-volume-reset', '恢复 100%', 'text-button', volumePercent(r) === 100 ? 'hidden' : '')}</div>
          </div>
        </div></details>
        <details data-group="role-model"><summary>${modelTitle(r)}<small class="fold-note">${esc([modelNote(r), r.language ? languageName(r.language) : '跟随默认'].filter(Boolean).join(' · '))}</small></summary><div class="fold-body">
          ${modelField(r, c, schema)}
          ${languageField('language', r.language || '', true, typedLanguages(st))}
        </div></details>
        ${roleDictSectionHTML(r, st)}
        <details data-group="role-persona"><summary>角色资料<small class="fold-note">${r.persona?.trim() ? r.persona.trim().length + ' 字' : '没写（读角色卡）'}</small></summary><div class="fold-body">${field('角色资料', textArea('persona', r.persona || '', 'rows="4" maxlength="4000" placeholder="例如：Hina，17 岁，学生会会长，嘴硬心软，和小春是青梅竹马"'), '聊天、论坛、朋友圈、查手机和电话写这个人时用的资料：身份、性格、说话方式、和谁是什么关系。\n\n酒馆里有这个人的角色卡时，不写也会读角色卡；写了就用这里的。没出场过、也没有角色卡的人（比如只在别的卡里出现的），在这里写几句，模型就不用凭空猜了。世界书照常按名字去找，最近的剧情也一直会带上。')}</div></details>
        <details data-group="role-look"><summary>外貌 tag<small class="fold-note">${esc((() => { const ap = activeAppearancePreset(r); const count = r.appearances?.length || 0; const head = ap ? `${ap.name}${count > 1 ? `（共 ${count} 套）` : ''}` : (r.appearance?.trim() ? r.appearance.trim().slice(0, 24) : '没写'); return head; })())}${r.negative?.trim() ? ' · 有固定负面' : ''}${r.ref ? ' · 有参考图' : ''}</small></summary><div class="fold-body">${appearancePresetsHTML(r)}${(() => { const appText = String(r.appearance || ''), appOver = appText.length > ROLE_PROMPT_LIMITS.appearance, negText = String(r.negative || ''), negOver = negText.length > ROLE_PROMPT_LIMITS.negative, countOf = (len, max) => len > max ? `${len.toLocaleString()} / ${max.toLocaleString()} 字符 · 超出上限` : `${len.toLocaleString()} 字符`; return `<div class="field"><div class="prompt-field-head"><span>外貌 tag${help('这个角色入画时会自动补上这些 tag，让长相保持一致。写英文 danbooru tag，逗号分隔，只写不会变的特征：1girl 或 1boy、发型发色、瞳色、体型、显眼的特征；衣服、表情、动作让模型按剧情写。已有作品里的角色，把识别 tag 放最前，比如 hatsune miku (vocaloid)。\n\n新角色第一次入画时，模型写的外貌会自动填到这里，可以随时改。')}</span><span class="prompt-field-tools"><output class="field-char-count" data-char-count="appearance"${appOver ? ' data-over="true"' : ''}>${countOf(appText.length, ROLE_PROMPT_LIMITS.appearance)}</output>${!(Array.isArray(r.appearances) && r.appearances.length) ? btn('look-add', icon('add') + '存多套', 'text-button', 'style="font-size:12.5px;padding:4px 6px"') : ''}</span></div>${textArea('appearance', appText, `class="code" rows="3" placeholder="例如 1girl, long silver hair, blue eyes, slender"${appOver ? ' aria-invalid="true"' : ''}`).replace(/aria-label="[^"]*"/, 'aria-label="外貌 tag"')}</div>
          ${toggle('storyAppearance', '外貌随剧情变化', r.storyAppearance === true, '默认关闭。开启后，正文配图会跟随剧情明确写出的发色、发长、发型、瞳色、体态和孕态变化。变化沿用在当前聊天的后续配图，角色页里保存的固定 tag 会保留。衣服和配饰仍在衣柜管理。漏掉变化时，可以重新规划对应的正文配图。固定参考图仍可能影响画出来的样子。')}
          <div class="field"><div class="prompt-field-head"><span>固定负面${help('这个角色每次入画都不要出现的 tag，写总被画错的地方。\n\nNovelAI V4 以后这是这个人自己的负面；V3 和 ComfyUI 没有分人的负面，会合进整张图的。多人同框时，性别和人数类的词会自动去掉，不然会把别人也压掉。通用生图不读负面。')}</span><output class="field-char-count" data-char-count="negative"${negOver ? ' data-over="true"' : ''}>${countOf(negText.length, ROLE_PROMPT_LIMITS.negative)}</output></div>${textArea('negative', negText, `class="code" rows="2" placeholder="例如 glasses, short hair, freckles"${negOver ? ' aria-invalid="true"' : ''}`).replace(/aria-label="[^"]*"/, 'aria-label="固定负面"')}</div>`; })()}
          <div class="actions role-try">${btn('role-try', icon('paint') + '试画一张', 'secondary')}${help('用现在写的外貌和负面、在用的画风画一张半身像，看看对不对，不用先保存。图也会存进相册。要扣 Anlas 或花钱时会先问。')}</div>
          ${tried && tried.id === (r.id || 'new') ? `<div class="role-tried"><img src="${esc(tried.url)}" alt="试画的图"></div>` : ''}
          ${refField(r)}</div></details>
        <div class="savebar" data-engine="${r.engine}"><span class="save-state" data-save-state>草稿</span>${btn('audition', icon('play', true) + '试听', 'secondary')}${btn('save-role', '保存', 'primary')}</div>
        ${pending ? `<div class="actions" data-engine="${r.engine}">${btn('continue-role', '保存并继续朗读', 'primary')}</div>` : ''}
        ${r.id ? `<div class="actions">${(() => { const sp = space(); const boundHere = !!(sp.key && Array.isArray(r.cards) && r.cards.some(k => k === sp.key || String(k).startsWith(sp.key + '#'))); return boundHere && api.untagRoleCard ? btn('untag-role-card', icon('close') + '从当前卡移出', 'text-button') : ''; })()}${btn('delete-role', icon('trash') + '删除角色配音', 'text-button danger-text')}</div>` : ''}`);
    lockSliders(v.root, ctx.win);
  }

  const render = () => current ? renderEditor() : renderList();
  function appearancePresetsHTML(r) {
    const presets = Array.isArray(r.appearances) ? r.appearances : [];
    if (!presets.length) return '';
    const active = activeAppearancePreset(r);
    return `<div class="field" style="margin:0 0 8px">
      <div class="row-heading">
        <span>外貌方案<small style="color:var(--ink2);font-weight:600;margin-left:5px">${presets.length} 套</small></span>
        <span style="display:inline-flex;align-items:center;gap:2px">${btn('look-add', icon('add') + '新增', 'text-button', 'style="font-size:12.5px;padding:4px 6px"')}${active ? btn('look-manage', icon('edit') + '管理', 'text-button', 'style="font-size:12.5px;padding:4px 6px"') : ''}</span>
      </div>
      <div class="grid-choices" role="group" aria-label="外貌方案">${presets.map(p => `<button type="button" data-action="look-pick" data-preset="${esc(p.id)}" aria-pressed="${active?.id === p.id}">${esc(p.name)}</button>`).join('')}</div>
    </div>`;
  }
  function openAddLookDialog() {
    if (!current) return;
    const target = current;
    const hasExisting = !!(String(target.appearance || '').trim() || String(target.negative || '').trim());
    const firstTime = !(Array.isArray(target.appearances) && target.appearances.length);
    let copyCurrent = hasExisting;
    const d = ctx.dialog('新增外貌方案', `<div class="group pad">
      ${field('方案名称', input('look-name', '', 'text', 'maxlength="40" placeholder="例如：短发造型、古风盘发、战损形态" autocomplete="off"'))}
      ${hasExisting ? `<div class="field" style="margin:0"><span>初始内容</span><div class="segmented" style="margin:0"><button type="button" data-look-copy="true" aria-pressed="true">复制当前外貌再改</button><button type="button" data-look-copy="false" aria-pressed="false">空白开始</button></div></div>` : ''}
      ${firstTime && hasExisting ? '<p class="hint" style="margin:8px 0 0;padding:0">现在写的外貌会自动保留为「默认外貌」，方便随时切回去。</p>' : ''}
    </div>
    <div class="actions">${btn('look-create', icon('add') + '新增并切换', 'primary')}</div>`);
    const nameEl = d.body.querySelector('[data-field=look-name]');
    nameEl?.focus({preventScroll: true});
    d.body.addEventListener('click', e => {
      const modeBtn = e.target.closest('[data-look-copy]');
      if (modeBtn) {
        copyCurrent = modeBtn.dataset.lookCopy === 'true';
        for (const b of d.body.querySelectorAll('[data-look-copy]')) b.setAttribute('aria-pressed', String(b === modeBtn));
        return;
      }
      if (!e.target.closest('[data-action=look-create]')) return;
      if (v.disposed || current !== target) { d.close(); return; }
      try {
        const created = addAppearancePreset(target, {name: nameEl?.value || '', copyCurrent});
        d.close();
        render();
        changed();
        ctx.notify(`已新增并切换到「${created.name}」，记得点保存`);
      } catch (err) {
        ctx.notify(err.message, {error: true});
      }
    });
  }
  function openManageLookDialog() {
    if (!current) return;
    const target = current, active = activeAppearancePreset(target);
    if (!active) return;
    const d = ctx.dialog('外貌方案', `<div class="group pad">
      ${field('方案名称', input('look-rename', active.name, 'text', 'maxlength="40" autocomplete="off"'))}
    </div>
    <div class="actions">${btn('look-delete', icon('trash') + '删除这套', 'danger')}${btn('look-rename-save', '保存名称', 'primary')}</div>`);
    const nameEl = d.body.querySelector('[data-field=look-rename]');
    d.body.addEventListener('click', async e => {
      if (e.target.closest('[data-action=look-rename-save]')) {
        if (v.disposed || current !== target) { d.close(); return; }
        try {
          renameAppearancePreset(target, active.id, nameEl?.value || '');
          d.close();
          render();
          changed();
          ctx.notify('外貌方案名称已更新，记得点保存');
        } catch (err) { ctx.notify(err.message, {error: true}); }
        return;
      }
      if (e.target.closest('[data-action=look-delete]')) {
        if (!await ctx.confirm(`删除外貌方案「${active.name}」？`, '删除后这套外貌 tag 和对应负面会从这个角色移除。', {over: true})) return;
        if (v.disposed || current !== target) { d.close(); return; }
        deleteAppearancePreset(target, active.id);
        d.close();
        render();
        changed();
        ctx.notify('已删除该外貌方案，记得点保存');
      }
    });
  }
  /**
   * One voice of the 收藏夹, new or kept: a name and a note of the user's own, and (for 自动挑音色) gender and age.
   * entry: {engine, voice, model, name, ...}; index: its place when it is already kept. done(saved) after saving.
   */
  function favoriteForm(entry, {index = -1, done = () => {}} = {}) {
    const fresh = index < 0, manual = fresh && !entry.voice, CUSTOM = '__custom__';
    const genderCustom = Boolean(entry.gender && !Object.hasOwn(VOICE_GENDERS, entry.gender));
    const ageCustom = Boolean(entry.age && !Object.hasOwn(VOICE_AGES, entry.age));
    const poolGroups = api.getState().voicePoolGroups || [];
    const initialGroup = poolGroups.some(g => g.id === entry.group) ? entry.group : '';
    const d = ctx.dialog(manual ? '添加音色' : fresh ? '收藏音色' : '收藏的音色', `<div class="group pad">
      ${manual ? field('引擎', select('fav-engine', entry.engine || 'fish', Object.entries(engines))) + field('音色 ID', input('fav-voice', '', 'text', 'autocomplete="off" placeholder="粘贴音色 ID"')) : `<div class="field"><span>音色 ID</span><small class="mono fav-id">${esc(engines[entry.engine])} · ${esc(entry.voice)}</small></div>`}
      ${field('名字', input('fav-name', entry.name || '', 'text', 'maxlength="60" placeholder="自己认得出的名字"'))}
      ${field('备注', input('fav-style', entry.style || '', 'text', 'maxlength="120" placeholder="例如：温柔、清亮、适合姐姐角色"'), '写什么都行；自动挑音色时也会参考这里的描述。')}
      ${field('性别', select('fav-gender', genderCustom ? CUSTOM : (entry.gender || ''), [['', '不限'], ...Object.entries(VOICE_GENDERS), [CUSTOM, '自定义…']]))}
      <div class="field" data-fav-gender-custom-wrap${genderCustom ? '' : ' hidden'}><span>自定义性别</span>${input('fav-gender-custom', genderCustom ? entry.gender : '', 'text', 'maxlength="16" placeholder="例如：无性别、中性、非人"')}</div>
      ${field('年龄', select('fav-age', ageCustom ? CUSTOM : (entry.age || ''), [['', '不限'], ...Object.entries(VOICE_AGES), [CUSTOM, '自定义…']]), '自动挑音色时，性别和年龄对得上才会选这个音色；也可选择自定义。')}
      <div class="field" data-fav-age-custom-wrap${ageCustom ? '' : ' hidden'}><span>自定义年龄</span>${input('fav-age-custom', ageCustom ? entry.age : '', 'text', 'maxlength="16" placeholder="例如：非人、机械、幼兽、中老年"')}</div>
      ${poolGroups.length ? field('分组', select('fav-group', initialGroup, [['', '不分组'], ...poolGroups.map(g => [g.id, g.name])])) : ''}</div>
      <div class="actions">${fresh ? '' : btn('fav-remove', icon('trash') + '取消收藏', 'danger')}${btn('fav-save', fresh ? '收藏' : '保存', 'primary')}</div>`);
    d.body.addEventListener('change', e => {
      const f = e.target.dataset?.field;
      if (f === 'fav-gender') {
        const show = e.target.value === CUSTOM;
        const wrap = d.body.querySelector('[data-fav-gender-custom-wrap]');
        if (wrap) wrap.hidden = !show;
        if (show) d.body.querySelector('[data-field=fav-gender-custom]')?.focus();
      } else if (f === 'fav-age') {
        const show = e.target.value === CUSTOM;
        const wrap = d.body.querySelector('[data-fav-age-custom-wrap]');
        if (wrap) wrap.hidden = !show;
        if (show) d.body.querySelector('[data-field=fav-age-custom]')?.focus();
      }
    });
    d.body.addEventListener('click', e => {
      const value = k => d.body.querySelector(`[data-field=${k}]`)?.value.trim() || '';
      const list = [...favorites()];
      if (e.target.closest('[data-action=fav-remove]')) { list.splice(index, 1); api.saveVoicePool(list); d.close(); ctx.notify('已取消收藏'); done(); return; }
      if (!e.target.closest('[data-action=fav-save]')) return;
      const engine = manual ? value('fav-engine') : entry.engine, voice = manual ? value('fav-voice') : entry.voice;
      if (!voice) { ctx.notify('先填音色 ID', {error: true}); return; }
      if (fresh && isFavorite(engine, voice, entry.model)) { ctx.notify('这个音色已经在收藏夹里了', {error: true}); return; }
      const genderSel = value('fav-gender'), ageSel = value('fav-age');
      const gender = genderSel === CUSTOM ? value('fav-gender-custom') : genderSel;
      const age = ageSel === CUSTOM ? value('fav-age-custom') : ageSel;
      const group = poolGroups.length ? value('fav-group') : (entry.group || '');
      const next = {...entry, engine, voice, model: favoriteModel(engine, entry.model), name: value('fav-name'), style: value('fav-style'), gender, age};
      if (group) next.group = group; else delete next.group;
      if (fresh) {
        const firstInGroup = group ? list.findIndex(v => v.group === group) : -1;
        if (firstInGroup >= 0) list.splice(firstInGroup, 0, next);
        else list.unshift(next);
      } else {
        list[index] = next;
      }
      const saved = api.saveVoicePool(list);
      if (!saved.some(f => poolKey(f) === poolKey(next))) { ctx.notify('收藏夹已满，未能保存这个音色', {error: true}); return; }
      d.close(); ctx.notify(fresh ? '已收藏' : '已保存'); done();
    });
  }
  function addToPool(r) { favoriteForm({engine: r.engine, voice: r.voice, model: favoriteModel(r.engine, r.model), name: voiceNames.get(favoriteKey(r.engine, r.voice, r.model)) || r.name + ' 的音色'}, {done: render}); }
  /** 从收藏夹选: the kept voices of this engine; one tapped goes into the role being edited. */
  function pickFavorite() {
    const target = current, list = favorites().filter(f => f.engine === target.engine);
    const presets = api.readState().connections.custom.configs.presets;
    const matchText = f => [f.name, f.style, f.voice, voiceGenderLabel(f.gender), voiceAgeLabel(f.age), f.engine === 'custom' ? presets.find(p => p.id === f.model)?.name || f.model : ''].filter(Boolean).join(' ').toLowerCase();
    const renderRows = query => {
      const q = query.trim().toLowerCase();
      const rows = list.map((f, i) => [f, i]).filter(([f]) => !q || matchText(f).includes(q));
      if (!rows.length) return '<p class="hint">没有匹配的音色。</p>';
      return `<div class="group" data-engine="${target.engine}">${rows.map(([f, i]) => `<button class="list-row" data-voice="${esc(f.voice)}" data-favorite-index="${i}"><span class="disc">${icon('heart', true)}</span><span><strong>${esc(f.name)}</strong><small>${esc([poolLine({...f, name: ''}), f.engine === 'custom' ? '接口：' + (presets.find(p => p.id === f.model)?.name || f.model || '默认') : ''].filter(Boolean).join(' · '))}</small><small class="mono">${esc(f.voice)}</small></span></button>`).join('')}</div>`;
    };
    const d = ctx.dialog('从收藏夹选', `${list.length ? '<div class="field"><input class="search" type="search" data-fav-pick-search placeholder="搜索收藏的音色、备注或 ID" aria-label="搜索收藏的音色"></div>' : ''}<div data-fav-pick-list>${renderRows('')}</div>`);
    d.body.addEventListener('input', e => {
      if (!e.target.matches('[data-fav-pick-search]')) return;
      d.body.querySelector('[data-fav-pick-list]').innerHTML = renderRows(e.target.value);
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-voice]');
      if (!b) return;
      const f = list[Number(b.dataset.favoriteIndex)];
      target.voice = f.voice;
      if (f.model) target.model = f.model;
      target.autoVoice = false;
      voiceNames.set(poolKey(f), f.name);
      d.close();
      if (current === target) { render(); changed(); }
    });
  }
  function poolSheet(initialQuery = '') {
    // Each voice: a tap edits it; swiped left 试听 / 删除; swiped right picked, to group, export or delete; held to sort.
    let query = initialQuery;
    const poolGroups = () => api.getState().voicePoolGroups || [];
    const poolTree = () => layerTree(favorites(), poolGroups()).map(e => e.style ? {style: poolKey(e.style)} : {group: {...e.group}, styles: e.styles.map(poolKey)});
    const poolGroupName = () => { const taken = new Set(poolGroups().map(g => g.name)); for (let n = 1; ; n++) { const name = n === 1 ? '新建组' : `新建组 ${n}`; if (!taken.has(name)) return name; } };
    const poolKeysOf = ids => [...new Set(ids.flatMap(id => id.startsWith('g:') ? poolTree().find(e => e.group?.id === id.slice(2))?.styles || [] : [id]))];
    const matchPool = v => [v.name, v.style, v.voice, engines[v.engine], voiceGenderLabel(v.gender), voiceAgeLabel(v.age)].filter(Boolean).join(' ').toLowerCase();
    const poolRowHtml = v => swipeRow(poolKey(v), `<div class="list-row" data-engine="${v.engine}"><span style="flex:none">${plate(engines[v.engine])}</span><span style="flex:1;min-width:0"><strong>${esc(v.name)}</strong><small>${esc(poolLine({...v, name: ''}) || '没有备注')}</small><small class="mono">${esc(v.voice)}</small></span></div>`,
      [{key: 'audition', label: '试听', icon: 'play'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}], {label: v.name});
    const draw = () => {
      const pool = favorites();
      if (!pool.length) return '<p class="hint">还没有音色。在角色页「从列表选」里点 ♡ 收藏，或点右上角的「＋」填音色 ID。</p>';
      const q = query.trim().toLowerCase();
      if (q) {
        const rows = pool.filter(v => matchPool(v).includes(q));
        if (!rows.length) return '<p class="hint">没有匹配的音色。</p>';
        return `<div class="group style-list" data-pool-list>${rows.map(poolRowHtml).join('')}</div>`;
      }
      const items = layerTree(pool, poolGroups()).map(e => e.style
        ? poolRowHtml(e.style)
        : swipeRow('g:' + e.group.id, `<div class="list-row style-group-row" aria-expanded="${e.group.open}"><span class="style-group-chevron">${icon('chevron')}</span><span class="style-group-art">${icon('layers')}</span><span><strong data-group-name>${esc(e.group.name)}</strong><small>${e.styles.length} 个音色</small></span></div>`, GROUP_ACTIONS, {className: 'style-group', label: e.group.name})
          + `<div class="style-group-body" data-group-body="${esc(e.group.id)}"${e.group.open ? '' : ' data-closed'}><div class="style-group-inner">${e.styles.map(poolRowHtml).join('')}</div></div>`).join('');
      return `<div class="group style-list" data-pool-list>${items}</div>`;
    };
    const d = ctx.dialog('音色收藏夹', `<div class="row-heading fav-heading"><span>收藏的音色 ${help('收藏用得上的音色，名字和备注随便写。角色页填音色时点「从收藏夹选」；自动挑音色也先从这里挑（标了性别和年龄的更容易挑中）。\n\n点一下编辑，按住可以拖动排序或拖进分组；左滑试听或删除，右滑多选建组、导出或删除。\n\n可以导入别人分享的音色文件（ST-iPhonie 导出的，或 FishDialogue 的音色库 JSON）。文件里没写男女和年龄的，按名字和描述猜（少女、大叔、妈妈……），猜不出就留空。')}</span><span class="fav-tools"><label class="chip-button file-button">${icon('import')}导入<input type="file" data-pool-file accept=".json,application/json" aria-label="选择音色收藏文件"></label>${btn('pool-export', icon('download') + '导出', 'chip-button')}</span></div>
      <div class="field" data-pool-search-wrap ${favorites().length ? '' : 'hidden'}><input class="search" type="search" data-pool-search value="${esc(query)}" placeholder="搜索音色、备注、引擎或 ID" aria-label="搜索音色收藏夹"></div>
      <div data-pool>${draw()}</div>`, {add: '添加音色'});
    let swipe = null;
    const exportVoices = pool => {
      if (!pool.length) { ctx.notify('收藏夹还是空的'); return Promise.resolve(); }
      return saveFile(ctx.doc, new Blob([poolFile(pool)], {type: 'application/json'}), '音色收藏夹.json').then(name => ctx.notify('已下载 ' + name));
    };
    const dropVoices = async keys => {
      if (!await ctx.confirm(keys.length > 1 ? `删除这 ${keys.length} 个音色？` : '删除这个音色？', '只是从收藏夹拿掉，用着它的角色不受影响。')) return;
      const gone = new Set(keys);
      api.saveVoicePool(favorites().filter(v => !gone.has(poolKey(v))));
      if (!current) render();
      poolSheet(query);
    };
    const commitPoolOrder = next => {
      const keyed = favorites().map(v => ({...v, id: poolKey(v)}));
      const [ordered, groups] = arrangeRows(keyed, next);
      api.saveVoicePool(ordered.map(({id: _id, ...rest}) => rest), groups);
    };
    const paintPool = () => {
      if (!d.live) return;
      const wrap = d.body.querySelector('[data-pool-search-wrap]');
      if (wrap) wrap.hidden = !favorites().length;
      d.body.querySelector('[data-pool]').innerHTML = draw();
      mount();
    };
    const mount = () => {
      swipe?.dispose(); swipe = null;
      const list = d.body.querySelector('[data-pool-list]');
      if (!list) return;
      const poolSort = layerSort({ctx, list, tree: poolTree, commit: commitPoolOrder, paint: paintPool, groupName: poolGroupName, scroller: () => d.body});
      swipe = mountSwipeList(list, {ctx,
        hint: '点一下编辑，按住可以拖动排序；左滑：试听、删除；右滑：多选、建组、导出；点组：展开或收起',
        mouseHint: '点一下编辑，按住可以拖动排序；⋯ 或右键：试听、删除；Ctrl / ⌘ 点：多选、建组、导出；点组：展开或收起',
        sort: {start: (row, point, picked) => query.trim() ? null : poolSort.lift(row, point, picked)},
        onTap: id => {
          if (id.startsWith('g:')) { poolSort.toggle(id.slice(2)); return; }
          const pool = favorites(), index = pool.findIndex(v => poolKey(v) === id);
          if (index >= 0) favoriteForm(pool[index], {index, done: () => { if (!current) render(); poolSheet(query); }});
        },
        onAction: async (key, id) => {
          try {
            if (id.startsWith('g:')) {
              const gid = id.slice(2), entry = poolTree().find(e => e.group?.id === gid);
              if (!entry) return;
              if (key === 'rename') poolSort.rename(gid);
              else if (key === 'ungroup') poolSort.arrange(poolTree().flatMap(e => e.group?.id === gid ? e.styles.map(style => ({style})) : [e]));
              else if (key === 'delete' && await ctx.confirm(`删除组「${entry.group.name}」？`, `里面的 ${entry.styles.length} 个收藏音色会一起拿掉，用着它们的角色不受影响。只想拆开组，用「解散」。`)) {
                const gone = new Set(entry.styles);
                api.saveVoicePool(favorites().filter(v => !gone.has(poolKey(v))));
                if (!current) render();
                poolSheet(query);
              }
              return;
            }
            const item = favorites().find(v => poolKey(v) === id);
            if (!item) return;
            if (key === 'audition') await api.audition({name: item.name, engine: item.engine, voice: item.voice, model: item.model || ''});
            else if (key === 'delete') await dropVoices([id]);
          } catch (error) { ctx.notify(error.message, {error: true}); }
        },
        bulk: [{key: 'group', label: '建组', icon: 'layers'}, {key: 'export', label: '导出', icon: 'download'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}],
        onBulk: (key, ids) => {
          if (key === 'group') return poolSort.makeGroup(ids);
          const keys = poolKeysOf(ids);
          if (key === 'export') { const set = new Set(keys); return exportVoices(favorites().filter(v => set.has(poolKey(v)))); }
          return dropVoices(keys);
        }});
    };
    mount();
    d.onClose(() => swipe?.dispose());
    d.overlay.addEventListener('click', e => { if (e.target.closest('[data-sheet-add]')) favoriteForm({engine: current?.engine || 'fish', voice: ''}, {done: () => { if (!current) render(); poolSheet(query); }}); });
    const redraw = () => { paintPool(); if (!current) render(); };
    d.body.addEventListener('input', e => {
      if (!e.target.matches('[data-pool-search]')) return;
      query = e.target.value;
      paintPool();
    });
    // A pool file adds its voices (those already in the pool stay as they are).
    d.body.addEventListener('change', e => {
      if (!e.target.matches('[data-pool-file]')) return;
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      file.text().then(text => {
        const before = api.getState().voicePool || [], read = readPoolFile(text);
        const after = api.saveVoicePool([...before, ...read]);
        redraw();
        const added = after.length - before.length;
        ctx.notify(added ? `导入了 ${added} 个音色${read.length > added ? `（${read.length - added} 个已经收藏过）` : ''}` : '这些音色都已经收藏过了');
      }).catch(error => ctx.notify(error.message, {error: true}));
    });
    d.body.addEventListener('click', e => {
      if (e.target.closest('[data-action=pool-export]')) {
        e.preventDefault();
        exportVoices(api.getState().voicePool || []).catch(error => ctx.notify(error.message, {error: true}));
      }
    });
  }

  function edit(id) {
    if (!current) listScroll = v.root.scrollTop;
    // (readState: the settings as they are; getState copies all of them, which on a phone held the editor back.)
    const saved = (api.readState?.() || api.getState()).routes.find(r => r.id === id);
    if (!saved) { ctx.notify('角色已不存在'); return; }
    current = drafts.get(id) || structuredClone(saved);
    drafts.set(id, current);
    render();
    v.root.scrollTop = 0;
  }
  /** The 「＋」 sheet: manual role creation or one-click extraction from char card / user persona / lorebooks. */
  function addRoleMenu() {
    if (!api.roleExtractSources || !api.roleExtractRun) { create(); return; }
    const d = ctx.dialog('新增角色', `<div class="pick-list">
      <button type="button" class="list-row" data-role-add="manual">${icon('person')}<span><strong>手动新增角色</strong><small>填写名字、音色、外貌和角色资料</small></span></button>
      <button type="button" class="list-row" data-role-add="extract">${icon('wand')}<span><strong>从人设和世界书提取角色</strong><small>一键读取角色卡、用户人设和世界书里的相关人物</small></span></button>
    </div>`);
    d.body.addEventListener('click', e => {
      const choice = e.target.closest('[data-role-add]')?.dataset.roleAdd;
      if (!choice) return;
      d.close();
      if (choice === 'manual') create();
      else if (choice === 'extract') openExtractDialog();
    });
  }

  /** One-click character extraction (plus optional matched group recommendations) from char card, user persona, and world-info books. */
  async function openExtractDialog() {
    if (!api.roleExtractSources || !api.roleExtractRun) {
      ctx.notify('请在酒馆里打开小手机后使用一键提取', {error: true});
      return;
    }
    let controller = null, sourceInfo = null, candidates = [], groupCandidates = [], extractStats = null, running = false;
    const selectedEntries = new Map(); // bookName -> Set<entryId>
    const expandedBooks = new Set();
    const bookFilters = new Map(); // bookName -> query
    let sourceOpts = {char: true, user: true, groups: true, appearance: true};
    const d = ctx.dialog('从人设和世界书提取角色', '<p class="hint">正在读取当前角色卡、用户人设和世界书…</p>');
    d.onClose(() => { controller?.abort(); controller = null; });

    function initSourceSelection(src) {
      selectedEntries.clear();
      expandedBooks.clear();
      bookFilters.clear();
      sourceOpts = {
        char: !!src.hasCharCard,
        user: !!src.hasUserPersona,
        groups: true,
        appearance: true,
      };
      for (const b of src.books || []) {
        const list = Array.isArray(b.entries) ? b.entries : [];
        selectedEntries.set(b.name, new Set(b.defaultChecked ? list.map(e => e.id) : []));
      }
    }

    function bookStats(b) {
      const list = Array.isArray(b.entries) ? b.entries : [];
      const picked = selectedEntries.get(b.name) || new Set();
      let chars = 0, count = 0;
      for (const e of list) {
        if (picked.has(e.id)) { count++; chars += Number(e.chars) || 0; }
      }
      return {total: list.length || b.entryCount || 0, count, chars, all: list.length > 0 && count === list.length, partial: count > 0 && count < list.length};
    }

    function bookSubtitle(b) {
      const from = (b.from || []).join(' / ') || '世界书';
      const st = bookStats(b);
      if (st.partial) return `${from} · 已选 ${st.count}/${st.total} 条 · 约 ${st.chars} 字`;
      if (st.all && st.total > 0) return `${from} · 全部 ${st.total} 条 · 约 ${b.chars} 字`;
      return `${from} · ${st.total} 条 · 约 ${b.chars} 字`;
    }

    function syncBookHeader(bookName) {
      const b = (sourceInfo?.books || []).find(x => x.name === bookName);
      if (!b) return;
      const st = bookStats(b);
      const wrap = [...d.body.querySelectorAll('[data-book-card]')].find(el => el.dataset.bookCard === bookName);
      if (!wrap) return;
      const box = wrap.querySelector('[data-src=book]');
      if (box) {
        box.checked = st.count > 0;
        box.indeterminate = st.partial;
      }
      const sub = wrap.querySelector('[data-book-sub]');
      if (sub) sub.textContent = bookSubtitle(b);
    }

    function entryRowsHTML(b) {
      const list = Array.isArray(b.entries) ? b.entries : [];
      const picked = selectedEntries.get(b.name) || new Set();
      const q = String(bookFilters.get(b.name) || '').trim().toLowerCase();
      const shown = q
        ? list.filter(e => String(e.title || '').toLowerCase().includes(q)
            || (Array.isArray(e.keys) && e.keys.some(k => String(k || '').toLowerCase().includes(q)))
            || String(e.preview || '').toLowerCase().includes(q))
        : list;
      if (!shown.length) return '<p class="hint role-extract-entry-empty">没有匹配的条目</p>';
      return shown.map(e => {
        const meta = [`约 ${e.chars} 字`, ...(Array.isArray(e.keys) && e.keys.length ? [e.keys.slice(0, 3).join('、')] : [])].join(' · ');
        return `<label class="role-extract-entry">
          <input type="checkbox" data-src-entry data-book="${esc(b.name)}" value="${esc(e.id)}"${picked.has(e.id) ? ' checked' : ''}>
          <span class="role-extract-entry-body">
            <strong>${esc(e.title || '（未命名条目）')}</strong>
            <small>${esc(meta)}</small>
            ${e.preview ? `<span class="role-extract-entry-prev">${esc(e.preview)}</span>` : ''}
          </span>
        </label>`;
      }).join('');
    }

    function renderBookEntriesPanel(bookName) {
      const b = (sourceInfo?.books || []).find(x => x.name === bookName);
      if (!b) return;
      const wrap = [...d.body.querySelectorAll('[data-book-card]')].find(el => el.dataset.bookCard === bookName);
      const listEl = wrap?.querySelector('[data-book-entry-list]');
      if (listEl) listEl.innerHTML = entryRowsHTML(b);
    }

    function renderSources(errorMsg = '') {
      if (!d.live || !sourceInfo) return;
      d.body.scrollTop = 0;
      const src = sourceInfo;
      const hasAny = src.hasCharCard || src.hasUserPersona || src.books.length > 0;
      const sourceRow = (fieldName, title, sub, checked, disabled = false, value = '') =>
        `<label class="role-extract-source${disabled ? ' is-disabled' : ''}"><input type="checkbox" data-src="${esc(fieldName)}"${value ? ` value="${esc(value)}"` : ''}${checked && !disabled ? ' checked' : ''}${disabled ? ' disabled' : ''}><span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span></label>`;
      const bookRows = src.books.length
        ? src.books.map(b => {
            const st = bookStats(b);
            const hasEntries = Array.isArray(b.entries) && b.entries.length > 0;
            const isOpen = hasEntries && expandedBooks.has(b.name);
            const filterVal = bookFilters.get(b.name) || '';
            return `<div class="role-extract-book${isOpen ? ' is-open' : ''}" data-book-card="${esc(b.name)}">
              <div class="role-extract-book-head">
                <label class="role-extract-source">
                  <input type="checkbox" data-src="book" value="${esc(b.name)}"${st.count > 0 ? ' checked' : ''}>
                  <span><strong>${esc(b.name)}</strong><small data-book-sub>${esc(bookSubtitle(b))}</small></span>
                </label>
                ${hasEntries ? `<button type="button" class="chip-button role-extract-expand" data-action="toggle-book-entries" data-book="${esc(b.name)}" aria-expanded="${isOpen}">${icon(isOpen ? 'up' : 'down')}<span>${isOpen ? '收起' : '选条目'}</span></button>` : ''}
              </div>
              ${isOpen ? `<div class="role-extract-entries-panel">
                <div class="role-extract-entries-tools">
                  <input type="search" class="field-in role-extract-entry-search" data-book-filter="${esc(b.name)}" value="${esc(filterVal)}" placeholder="搜条目标题或关键词…" aria-label="搜索世界书条目">
                  <span class="role-extract-links">${btn('book-entries-all', '全选', 'text-button', `data-book="${esc(b.name)}"`)}${btn('book-entries-none', '全不选', 'text-button', `data-book="${esc(b.name)}"`)}</span>
                </div>
                <div class="role-extract-entry-list" data-book-entry-list>${entryRowsHTML(b)}</div>
              </div>` : ''}
            </div>`;
          }).join('')
        : '<p class="hint">当前聊天没有启用的世界书条目</p>';
      d.body.innerHTML = `<div class="role-extract-wrap">
        <div class="group role-extract-group">
          ${sourceRow('char', `当前角色卡${src.cardName ? `（${src.cardName}）` : ''}`, src.hasCharCard ? `约 ${src.cardChars} 字` : '暂无角色卡内容', sourceOpts.char, !src.hasCharCard)}
          ${sourceRow('user', `用户人设${src.userName ? `（${src.userName}）` : ''}`, src.hasUserPersona ? `约 ${src.userChars} 字` : '暂无用户人设内容', sourceOpts.user, !src.hasUserPersona)}
        </div>
        <div class="role-extract-label">关联世界书（可点「选条目」只勾需要的条目；全局书默认不勾）</div>
        <div class="group role-extract-group">${bookRows}</div>
        <div class="group role-extract-group">
          ${sourceRow('groups', '顺便推荐相关群聊', '按人际关系一起生成普通群、旁观群和氛围大群，预览勾选后再建', sourceOpts.groups, false)}
          ${sourceRow('appearance', '提取详细外貌 tag', '按性别、年龄、肤色、发色发型、瞳色、五官体型与固定标记完整生成；之前提取过的角色也可勾选补全或更新外貌', sourceOpts.appearance, false)}
        </div>
        ${errorMsg ? `<p class="error-copy" role="alert">${esc(errorMsg)}</p>` : ''}
        <p class="hint">${hasAny ? '会调用 1 次当前文字模型，提取完成后可先预览勾选，再决定导入哪些角色和群聊。' : '当前没有可读取的角色卡、人设或世界书内容。'}</p>
        <div class="actions">${btn('run-extract', icon('wand') + '开始提取', 'primary', !hasAny || running ? 'disabled' : '')}</div>
      </div>`;
      for (const b of src.books || []) syncBookHeader(b.name);
    }

    const canUpdateAppearance = r => !!(r?.exists && r.appearance);
    const needsAppearanceFill = r => canUpdateAppearance(r) && !String(r.existingAppearance || '').trim();

    function formatCommitLabel(newRoles, updatedRoles, groups) {
      const parts = [];
      if (newRoles > 0) parts.push(`导入 ${newRoles} 个角色`);
      if (updatedRoles > 0) parts.push(`补全 ${updatedRoles} 个外貌`);
      if (groups > 0) parts.push(`建 ${groups} 个群`);
      return parts.length ? parts.join('，') : '请先勾选角色或群聊';
    }

    function updateImportButton() {
      const pickedIndices = [...d.body.querySelectorAll('[data-extract-pick]:checked')].map(x => Number(x.dataset.extractPick)).filter(Number.isInteger);
      const newCount = pickedIndices.filter(i => candidates[i] && !candidates[i].exists).length;
      const updateCount = pickedIndices.filter(i => candidates[i] && canUpdateAppearance(candidates[i])).length;
      const groupCount = [...d.body.querySelectorAll('[data-extract-group]:checked')].length;
      const b = d.body.querySelector('[data-action=commit-extract]');
      if (!b) return;
      b.disabled = newCount === 0 && updateCount === 0 && groupCount === 0;
      b.innerHTML = `${icon('check')}${formatCommitLabel(newCount, updateCount, groupCount)}`;
    }

    function renderCandidates() {
      if (!d.live) return;
      d.body.scrollTop = 0;
      const freshCount = candidates.filter(r => !r.exists).length;
      const updatableCount = candidates.filter(canUpdateAppearance).length;
      const defaultUpdateCount = candidates.filter(needsAppearanceFill).length;
      const existCount = candidates.length - freshCount;
      const freshGroupCount = groupCandidates.filter(g => !g.exists).length;
      if (!candidates.length && !groupCandidates.length) {
        d.body.innerHTML = `<div class="role-extract-wrap">
          <p class="hint">没有在所选资料里识别出可导入的具名人物或群聊。</p>
          <div class="actions">${btn('back-extract', '重新选择来源', 'secondary')}</div>
        </div>`;
        return;
      }
      const rows = candidates.map((r, i) => {
        const updatable = canUpdateAppearance(r);
        const autoChecked = !r.exists || needsAppearanceFill(r);
        const disabled = r.exists && !updatable;
        const badge = !r.exists ? ''
          : needsAppearanceFill(r) ? '<span class="auto-chip">已有 · 补全外貌</span>'
          : updatable ? '<span class="auto-chip">已有 · 可更新外貌</span>'
          : `<span class="chip">已有${r.existingName && r.existingName !== r.name ? ` · ${esc(r.existingName)}` : ''}</span>`;
        return `<label class="role-extract-item${disabled ? ' is-existing' : ''}">
        <input type="checkbox" data-extract-pick="${i}"${disabled ? ' disabled' : autoChecked ? ' checked' : ''}>
        <span class="role-extract-main">
          <span class="role-extract-head">
            <strong>${esc(r.name)}</strong>
            ${r.relation ? `<span class="auto-chip">${esc(r.relation)}</span>` : ''}
            ${r.gender ? `<span class="auto-chip">${esc(r.gender)}</span>` : ''}
            ${badge}
          </span>
          ${r.aliases?.length ? `<small class="role-extract-sub">别名：${esc(r.aliases.join('、'))}</small>` : ''}
          ${r.persona ? `<span class="role-extract-desc">${esc(r.persona)}</span>` : ''}
          ${r.appearance ? `<small class="role-extract-look mono">外貌：${esc(r.appearance)}</small>` : ''}
        </span>
      </label>`;
      }).join('');
      const groupRows = groupCandidates.map((g, i) => `<label class="role-extract-item${g.exists ? ' is-existing' : ''}">
        <input type="checkbox" data-extract-group="${i}"${g.exists ? ' disabled' : ' checked'}>
        <span class="role-extract-main">
          <span class="role-extract-head">
            <strong>${esc(g.name)}</strong>
            <span class="auto-chip">${g.watch ? '旁观群' : '你在群里'}</span>
            ${g.crowd ? '<span class="auto-chip">氛围大群</span>' : ''}
            ${g.exists ? '<span class="chip">已有同名群</span>' : ''}
          </span>
          <small class="role-extract-sub">${g.members?.length ? `成员：${esc(g.members.join('、'))}` : '仅背景群友（老师/同学/路人自然发言）'}</small>
          ${g.scene ? `<span class="role-extract-desc">${esc(g.scene)}</span>` : ''}
          ${g.reason ? `<small class="role-extract-sub">${esc(g.reason)}</small>` : ''}
        </span>
      </label>`).join('');
      const initialLabel = formatCommitLabel(freshCount, defaultUpdateCount, freshGroupCount);
      const summaryParts = [`人物 ${candidates.length} 位`, `${freshCount} 位可导入`];
      if (updatableCount > 0) summaryParts.push(`${updatableCount} 位可补外貌`);
      else if (existCount > 0) summaryParts.push(`${existCount} 位已有`);
      d.body.innerHTML = `<div class="role-extract-wrap">
        ${candidates.length ? `<div class="role-extract-bar">
          <span class="role-extract-summary">${summaryParts.join(' · ')}</span>
          <span class="role-extract-links">${btn('extract-all', updatableCount ? '全选' : '全选新角色', 'text-button')}${btn('extract-none', '全不选', 'text-button')}</span>
        </div>` : ''}
        ${extractStats?.truncated ? '<p class="hint">资料较长，已按上限截取主要内容参与提取；若遗漏某本世界书，可单独勾选该书再提取一次。</p>' : ''}
        ${candidates.length ? `<div class="group role-extract-list">${rows}</div>` : ''}
        ${groupCandidates.length ? `<div class="role-extract-bar">
          <span class="role-extract-summary">推荐群聊 ${groupCandidates.length} 个 · ${freshGroupCount} 个可创建</span>
          <span class="role-extract-links">${btn('extract-groups-all', '全选新群', 'text-button')}${btn('extract-groups-none', '全不选', 'text-button')}</span>
        </div>
        <div class="group role-extract-list role-extract-groups-list">${groupRows}</div>` : ''}
        <div class="actions">
          ${btn('back-extract', '重选来源', 'secondary')}
          ${btn('commit-extract', `${icon('check')}${initialLabel}`, 'primary', freshCount === 0 && defaultUpdateCount === 0 && freshGroupCount === 0 ? 'disabled' : '')}
        </div>
      </div>`;
    }

    d.body.addEventListener('input', e => {
      const filterEl = e.target.closest('[data-book-filter]');
      if (!filterEl) return;
      const bookName = filterEl.dataset.bookFilter;
      bookFilters.set(bookName, filterEl.value);
      renderBookEntriesPanel(bookName);
    });
    d.body.addEventListener('change', e => {
      if (e.target.matches('[data-extract-pick], [data-extract-group]')) { updateImportButton(); return; }
      if (e.target.matches('[data-src=char]')) { sourceOpts.char = e.target.checked; return; }
      if (e.target.matches('[data-src=user]')) { sourceOpts.user = e.target.checked; return; }
      if (e.target.matches('[data-src=groups]')) { sourceOpts.groups = e.target.checked; return; }
      if (e.target.matches('[data-src=appearance]')) { sourceOpts.appearance = e.target.checked; return; }
      if (e.target.matches('[data-src=book]')) {
        const bookName = e.target.value;
        const b = (sourceInfo?.books || []).find(x => x.name === bookName);
        if (!b) return;
        const next = new Set(e.target.checked ? (b.entries || []).map(x => x.id) : []);
        selectedEntries.set(bookName, next);
        syncBookHeader(bookName);
        if (expandedBooks.has(bookName)) renderBookEntriesPanel(bookName);
        return;
      }
      if (e.target.matches('[data-src-entry]')) {
        const bookName = e.target.dataset.book;
        const set = selectedEntries.get(bookName) || new Set();
        if (e.target.checked) set.add(e.target.value); else set.delete(e.target.value);
        selectedEntries.set(bookName, set);
        syncBookHeader(bookName);
      }
    });
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-action]');
      if (!b || b.disabled) return;
      const action = b.dataset.action;
      if (action === 'toggle-book-entries') {
        const bookName = b.dataset.book;
        const prevScroll = d.body.scrollTop;
        if (expandedBooks.has(bookName)) expandedBooks.delete(bookName); else expandedBooks.add(bookName);
        renderSources();
        d.body.scrollTop = prevScroll;
        return;
      }
      if (action === 'book-entries-all' || action === 'book-entries-none') {
        const bookName = b.dataset.book;
        const book = (sourceInfo?.books || []).find(x => x.name === bookName);
        if (!book) return;
        const on = action === 'book-entries-all';
        const set = selectedEntries.get(bookName) || new Set();
        const q = String(bookFilters.get(bookName) || '').trim().toLowerCase();
        const list = Array.isArray(book.entries) ? book.entries : [];
        const targets = q
          ? list.filter(item => String(item.title || '').toLowerCase().includes(q)
              || (Array.isArray(item.keys) && item.keys.some(k => String(k || '').toLowerCase().includes(q)))
              || String(item.preview || '').toLowerCase().includes(q))
          : list;
        for (const item of targets) { if (on) set.add(item.id); else set.delete(item.id); }
        selectedEntries.set(bookName, set);
        syncBookHeader(bookName);
        renderBookEntriesPanel(bookName);
        return;
      }
      if (action === 'back-extract') { renderSources(); return; }
      if (action === 'extract-all' || action === 'extract-none') {
        const on = action === 'extract-all';
        for (const box of d.body.querySelectorAll('[data-extract-pick]:not(:disabled)')) box.checked = on;
        updateImportButton();
        return;
      }
      if (action === 'extract-groups-all' || action === 'extract-groups-none') {
        const on = action === 'extract-groups-all';
        for (const box of d.body.querySelectorAll('[data-extract-group]:not(:disabled)')) box.checked = on;
        updateImportButton();
        return;
      }
      if (action === 'run-extract') {
        const includeChar = !!d.body.querySelector('[data-src=char]:checked');
        const includeUser = !!d.body.querySelector('[data-src=user]:checked');
        const includeAppearance = !!d.body.querySelector('[data-src=appearance]:checked');
        const includeGroups = !!d.body.querySelector('[data-src=groups]:checked');
        sourceOpts = {char: includeChar, user: includeUser, groups: includeGroups, appearance: includeAppearance};
        const books = [];
        const bookEntries = {};
        for (const book of sourceInfo?.books || []) {
          const allEntries = Array.isArray(book.entries) ? book.entries : [];
          const picked = selectedEntries.get(book.name) || new Set();
          if (allEntries.length > 0) {
            if (picked.size === 0) continue;
            books.push(book.name);
            if (picked.size < allEntries.length) bookEntries[book.name] = [...picked];
          } else {
            const box = [...d.body.querySelectorAll('[data-src=book]')].find(x => x.value === book.name);
            if (box?.checked) books.push(book.name);
          }
        }
        if (!includeChar && !includeUser && !books.length) {
          ctx.notify('请至少勾选一个读取来源或世界书条目', {error: true});
          return;
        }
        running = true;
        controller = new ctx.win.AbortController();
        b.disabled = true;
        b.textContent = includeGroups ? '正在读取并提取角色与群聊…' : '正在读取并提取…';
        try {
          const result = await api.roleExtractRun({includeChar, includeUser, books, ...(Object.keys(bookEntries).length ? {bookEntries} : {}), includeAppearance, includeGroups, signal: controller.signal});
          if (!d.live || v.disposed) return;
          candidates = Array.isArray(result?.roles) ? result.roles : [];
          groupCandidates = Array.isArray(result?.groups) ? result.groups : [];
          extractStats = result?.stats || null;
          running = false;
          controller = null;
          renderCandidates();
        } catch (error) {
          running = false;
          controller = null;
          if (!d.live || error?.name === 'AbortError') return;
          renderSources(error?.message || '提取失败，请稍后重试');
        }
        return;
      }
      if (action === 'commit-extract') {
        const roleIndices = [...d.body.querySelectorAll('[data-extract-pick]:checked')].map(x => Number(x.dataset.extractPick)).filter(Number.isInteger);
        const groupIndices = [...d.body.querySelectorAll('[data-extract-group]:checked')].map(x => Number(x.dataset.extractGroup)).filter(Number.isInteger);
        if (!roleIndices.length && !groupIndices.length) return;
        const selectedRoleIndices = new Set(roleIndices);
        // Ensure extracted roles referenced by a checked group are also imported so group members stay complete.
        for (const gi of groupIndices) {
          const g = groupCandidates[gi];
          if (!g || g.exists) continue;
          for (const memberName of g.members || []) {
            const idx = candidates.findIndex(r => !r.exists && r.name === memberName);
            if (idx >= 0) selectedRoleIndices.add(idx);
          }
        }
        let added = 0, updated = 0, skipped = 0, groupsMade = 0, groupsSkipped = 0;
        const routesNow = (api.readState?.() || api.getState()).routes || [];
        for (const idx of selectedRoleIndices) {
          const r = candidates[idx];
          if (!r) { skipped++; continue; }
          if (r.exists) {
            if (!r.appearance) { skipped++; continue; }
            const existing = (r.existingId && routesNow.find(x => x.id === r.existingId))
              || routesNow.find(x => x.name === (r.existingName || r.name));
            if (!existing) { skipped++; continue; }
            try {
              const next = structuredClone(existing);
              next.appearance = r.appearance;
              syncActiveAppearancePreset(next);
              api.saveRoute(next);
              if (drafts.has(next.id)) drafts.set(next.id, structuredClone(next));
              updated++;
            } catch { skipped++; }
            continue;
          }
          try {
            api.saveRoute({
              name: r.name,
              aliases: r.aliases || [],
              persona: r.persona || '',
              ...(r.appearance ? {appearance: r.appearance} : {}),
            });
            added++;
          } catch { skipped++; }
        }
        if (groupIndices.length && api.createThread) {
          for (const gi of groupIndices) {
            const g = groupCandidates[gi];
            if (!g || g.exists) { groupsSkipped++; continue; }
            try {
              await api.createThread({
                type: 'group',
                name: g.name,
                members: Array.isArray(g.members) ? g.members : [],
                watch: g.watch === true,
                crowd: g.crowd === true,
                scene: g.scene || '',
              });
              groupsMade++;
            } catch { groupsSkipped++; }
          }
        }
        d.close();
        if (!v.disposed && !current) { listDrawn = ''; renderList(); }
        const parts = [];
        if (added > 0) parts.push(`已导入 ${added} 个角色`);
        if (updated > 0) parts.push(`补全 ${updated} 个角色外貌`);
        if (groupsMade > 0) parts.push(`创建 ${groupsMade} 个群聊`);
        if (parts.length) {
          const extra = skipped || groupsSkipped ? `（跳过 ${skipped + groupsSkipped} 项）` : '';
          ctx.notify(`${parts.join('，')}${extra}`, groupsMade > 0 ? {tap: () => ctx.open?.('chat')} : undefined);
        } else {
          ctx.notify('没有新增或更新的角色与群聊');
        }
      }
    });

    try {
      sourceInfo = await api.roleExtractSources();
      initSourceSelection(sourceInfo);
      renderSources();
    } catch (error) {
      if (d.live) d.body.innerHTML = `<p class="error-copy">${esc(error?.message || '读取人设与世界书失败')}</p>`;
    }
  }

  // Starts a new draft for a speaker that appeared in chat without a voice.
  function create(name = '') {
    current = drafts.get('new') || {name: '', engine: 'fish', voice: '', model: '', language: '', bindings: {}};
    if (name) current.name = name;
    drafts.set('new', current);
    render();
  }
  v.edit = edit;
  v.create = create;
  // Back on the list where it was left.
  let listScroll = 0;
  v.back = () => { if (!current) return false; current = null; render(); v.root.scrollTop = listScroll; showPlaying(); return true; };
  v.refresh = () => { if (!current) { render(); showPlaying(); } };
  v.onAvatars = () => {
    if (!current) { listDrawn = ''; render(); showPlaying(); return; }
    const slot = v.root.querySelector('[data-role-avatar-slot]');
    if (slot) slot.innerHTML = avatar(current.name || '新', current.voice ? current.engine : 'none', 76, current.ownKey || current.name || '新');
  };

  async function pickRoleAvatar() {
    if (!current) return;
    const target = current;
    const name = String(target.name || '').trim();
    const store = target.ownKey || name;
    if (!store) { ctx.notify('先填角色名称，再换头像', {error: true}); return; }
    const cur = api.getState().chat?.avatars?.[store];
    const {pickReplacement} = await import('./replacement-album.js');
    const selected = await pickReplacement(ctx, api, {
      title: `${name || '角色'}的头像`,
      accept: 'image/*',
      selected: cur?.kind === 'photo' ? cur.photoId : '',
      selectedBuiltin: cur?.kind === 'builtin' ? cur.avatarId : '',
      builtinAvatars: true,
      actions: [{value: 'tavern', label: '用酒馆的头像'}, {value: 'text', label: '只显示文字'}],
    });
    if (!selected || v.disposed || current !== target) return;
    let value;
    if (typeof selected === 'string') value = {kind: 'photo', photoId: selected};
    else if (selected.builtinId) value = {kind: 'builtin', avatarId: selected.builtinId};
    else if (selected.action) value = selected.action === 'text' ? {kind: 'text'} : null;
    else {
      if (selected.type && !/^image\//.test(selected.type)) { ctx.notify('请选择图片文件', {error: true}); return; }
      const photo = await api.addPhoto({name: selected.name || `${name}-头像.png`, blob: selected});
      value = {kind: 'photo', photoId: photo.id};
    }
    api.saveChatOptions?.({avatars: {[store]: value}});
    ctx.notify('头像已换好');
  }

  v.on('input', '[data-role-search]', el => { query = el.value; swipe?.done(); paintRows(); });
  const dispose = v.dispose;
  v.dispose = () => { swipe?.dispose(); swipe = null; if (tried) ctx.win.URL.revokeObjectURL(tried.url); dispose(); };
  v.on('change', '[data-field=storyAppearance]', el => {
    if (current) { current.storyAppearance = el.checked; changed(); }
  });
  v.on('input', '[data-field]:not([type=checkbox])', el => {
    if (!current) return;
    current[el.dataset.field] = el.value;
    if (el.dataset.field === 'appearance' || el.dataset.field === 'negative') {
      syncActiveAppearancePreset(current);
      const max = el.dataset.field === 'appearance' ? ROLE_PROMPT_LIMITS.appearance : ROLE_PROMPT_LIMITS.negative;
      const counter = v.root.querySelector(`[data-char-count="${el.dataset.field}"]`);
      if (counter) {
        const len = el.value.length, over = len > max;
        counter.textContent = over ? `${len.toLocaleString()} / ${max.toLocaleString()} 字符 · 超出上限` : `${len.toLocaleString()} 字符`;
        if (over) { counter.dataset.over = 'true'; el.setAttribute('aria-invalid', 'true'); }
        else { delete counter.dataset.over; el.removeAttribute('aria-invalid'); }
      }
    }
    if (el.dataset.field === 'customModel') current.customModelSet=customSetOf(api.readState().connections.custom,current.model);
    if (el.dataset.field === 'voice') current.autoVoice = false;
    if (el.dataset.field === 'model') {
      const spNow = speedFor(current);
      const spEl = v.root.querySelector('[data-role-speed-label]');
      if (spEl) spEl.textContent = speedLabel(spNow);
      const hintEl = v.root.querySelector('[data-role-speed-hint]');
      if (hintEl) hintEl.textContent = speedHint(spNow);
      const tuneEl = v.root.querySelector('[data-role-tune-label]');
      if (tuneEl) tuneEl.textContent = tuneSummary(current);
    }
    changed();
    if (el.dataset.field === 'name') { const n = v.root.querySelector('[data-id-name]'); if (n) n.textContent = el.value || '新角色'; }
    if (el.dataset.field === 'voice') { const n = v.root.querySelector('[data-id-voice]'); if (n) n.textContent = el.value ? voiceLabel(el.value) : '未选择'; }
  });
  // Committing a typed MiMo model switches the voice field to match its mode.
  v.on('change', 'input[data-field=model]', el => {
    if (current?.engine !== 'mimo') return;
    current.model = el.value;
    changed();
    render();
  });
  // 自己的接口: a voice's page pasted as the voice: its ID is the address's last part.
  v.on('change', 'input[data-field=voice]', el => {
    if (current?.engine !== 'custom') return;
    const id = voiceFromLink(el.value);
    if (id === el.value) return;
    el.value = id; current.voice = id; changed();
    const n = v.root.querySelector('[data-id-voice]'); if (n) n.textContent = id;
    ctx.notify('取了音色页网址的最后一段：' + id);
  });
  v.on('input', '[data-audition-text],[data-audition-emotion]', el => {
    if (!current) return;
    const key = auditionKey(current);
    const prev = auditionDrafts.get(key) || {text: '', emotion: ''};
    const next = el.hasAttribute('data-audition-text') ? {...prev, text: el.value} : {...prev, emotion: el.value};
    if (next.text || next.emotion) auditionDrafts.set(key, next); else auditionDrafts.delete(key);
    const tuneEl = v.root.querySelector('[data-role-tune-label]');
    if (tuneEl) tuneEl.textContent = tuneSummary(current);
    const clearBtn = v.root.querySelector('[data-action=audition-clear]');
    if (clearBtn) clearBtn.hidden = !(next.text.trim() || next.emotion.trim());
    const footHint = clearBtn?.previousElementSibling;
    if (footHint) footHint.textContent = next.text.trim() ? '点下方「试听」直接念这句' : '直接调语音引擎，不调文字模型';
  });
  v.on('input', '[data-role-speed]', el => {
    if (!current) return;
    const sp = speedFor(current);
    if (!sp) return;
    const val = Math.max(sp.min, Math.min(sp.max, Math.round(Number(el.value) * 100) / 100));
    current.bindings ||= {};
    const binding = current.bindings[current.engine] ||= {voice: current.voice, model: current.model || ''};
    binding.speed = val;
    const spNow = speedFor(current);
    const spEl = v.root.querySelector('[data-role-speed-label]');
    if (spEl) spEl.textContent = speedLabel(spNow);
    const hintEl = v.root.querySelector('[data-role-speed-hint]');
    if (hintEl) hintEl.textContent = speedHint(spNow);
    const resetBtn = v.root.querySelector('[data-action=role-speed-reset]');
    if (resetBtn) resetBtn.hidden = false;
    const tuneEl = v.root.querySelector('[data-role-tune-label]');
    if (tuneEl) tuneEl.textContent = tuneSummary(current);
    changed();
  });
  v.on('input', '[data-role-volume]', el => {
    if (!current) return;
    const pct = Math.max(20, Math.min(200, Math.round(Number(el.value) || 100)));
    current.volume = Math.round(pct) / 100;
    const out = v.root.querySelector('[data-role-volume-out]');
    if (out) out.textContent = pct + '%';
    const hintEl = v.root.querySelector('[data-role-volume-hint]');
    if (hintEl) hintEl.textContent = pct === 100 ? '当前 100%（与主音量一致）' : '已单独微调，不影响其他角色';
    const tuneEl = v.root.querySelector('[data-role-tune-label]');
    if (tuneEl) tuneEl.textContent = tuneSummary(current);
    const resetBtn = v.root.querySelector('[data-action=role-volume-reset]');
    if (resetBtn) resetBtn.hidden = pct === 100;
    changed();
  });
  v.on('change', 'select[data-field]', el => { current[el.dataset.field] = el.value; changed(); if (el.dataset.field === 'model' && ['mimo','custom','fish','eleven'].includes(current.engine)) render(); });
  // A 参考图 whose files are gone (another tavern, a backup without them) shows as none.
  v.root.addEventListener('error', e => { if (e.target.matches?.('.role-ref img')) e.target.remove(); }, true);
  v.on('click', '[data-role-dict-group]', el => {
    if (!current) return;
    const gid = el.dataset.roleDictGroup;
    const mode = el.dataset.roleDictMode;
    if (!gid || !['default', 'on', 'off'].includes(mode)) return;
    const next = {...(current.pronunciationGroups || {})};
    if (mode === 'default') delete next[gid];
    else next[gid] = mode;
    if (Object.keys(next).length) current.pronunciationGroups = next;
    else delete current.pronunciationGroups;
    const seg = el.closest('.role-dict-seg');
    if (seg) for (const b of seg.querySelectorAll('[data-role-dict-mode]')) b.setAttribute('aria-pressed', String(b === el));
    const sum = v.root.querySelector('[data-role-dict-summary]');
    if (sum) sum.textContent = roleDictSummary(current, api.getState().pronunciation?.groups || []);
    changed();
  });
  v.on('click', '[data-action]', async el => {
    switch (el.dataset.action) {
      case 'role-speed': editSpeed(); break;
      case 'role-speed-reset': {
        if (!current) break;
        const sp = speedFor(current);
        if (current.bindings?.[current.engine]) delete current.bindings[current.engine].speed;
        const slider = v.root.querySelector('[data-role-speed]');
        if (slider && sp) { slider.value = sp.inherited.toFixed(2); slider.dispatchEvent(new ctx.win.Event('input', {bubbles: true})); }
        if (current.bindings?.[current.engine]) delete current.bindings[current.engine].speed;
        const spNow = speedFor(current);
        const spEl = v.root.querySelector('[data-role-speed-label]');
        if (spEl) spEl.textContent = speedLabel(spNow);
        const hintEl = v.root.querySelector('[data-role-speed-hint]');
        if (hintEl && spNow) hintEl.textContent = speedHint(spNow);
        el.hidden = true;
        const tuneEl = v.root.querySelector('[data-role-tune-label]');
        if (tuneEl) tuneEl.textContent = tuneSummary(current);
        changed();
        break;
      }
      case 'role-avatar':
        await pickRoleAvatar();
        break;
      case 'jump-vn':
        ctx.open('vn', undefined, null, {returnTo: {app: 'roles', roleId: current?.id, label: '角色'}});
        break;
      case 'jump-wardrobe':
        ctx.open('wardrobe', undefined, null, {returnTo: {app: 'roles', roleId: current?.id, label: '角色'}});
        break;
      case 'role-volume-reset': {
        if (!current) break;
        current.volume = 1;
        const slider = v.root.querySelector('[data-role-volume]');
        if (slider) { slider.value = '100'; slider.dispatchEvent(new ctx.win.Event('input', {bubbles: true})); }
        break;
      }
      case 'choose-voice-model': {
        if (!current || current.engine === 'custom') break;
        const target = current, engine = target.engine, connection = api.getState().connections[engine];
        const result = await v.busy(el, () => readVoiceModelChoices(api, engine, connection));
        if (!result || v.disposed || current !== target || target.engine !== engine || api.getState().connections[engine]?.channel !== connection.channel) break;
        if (result.note) ctx.notify(result.note);
        const picked = await chooseVoiceModel(ctx, result.models, target.model || '', '跟随引擎 · ' + connection.model);
        if (picked === null || v.disposed || current !== target || target.engine !== engine) break;
        target.model = picked;
        changed();
        render();
        break;
      }
      case 'add-role': addRoleMenu(); break;
      case 'extract-roles': openExtractDialog(); break;
      case 'role-filter': filter = filter === el.dataset.key ? '' : el.dataset.key; swipe?.done(); for (const b of v.root.querySelectorAll('[data-action=role-filter]')) b.setAttribute('aria-pressed', String(b.dataset.key === filter)); paintRows(); break;
      case 'look-add': openAddLookDialog(); break;
      case 'look-manage': openManageLookDialog(); break;
      case 'look-pick': {
        if (!current) break;
        const picked = selectAppearancePreset(current, el.dataset.preset);
        if (picked) { render(); changed(); ctx.notify(`已切换到「${picked.name}」，点保存生效`); }
        break;
      }
      case 'role-try': await tryLook(el); break;
      case 'role-ref-pick': { const target = current, blob = await pickPicture(ctx, api, '选一张参考图'); if (blob && current === target && !v.disposed) await putRef(el, blob); break; }
      case 'role-ref-tried': if (tried?.blob) await putRef(el, tried.blob); break;
      case 'role-ref-clear': {
        const target = current;
        if (target?.id && await ctx.confirm('移除这张角色参考图？', '以后为这个角色出图时，将不会再用这张参考图。') && !v.disposed && current === target) {
          api.clearRoleRef(target.id); delete target.ref; render(); ctx.notify('参考图去掉了');
        }
        break;
      }
      case 'edit-role': edit(el.dataset.id); break;
      case 'route-engine':
        current = api.switchRouteEngine(current, el.dataset.engine);
        drafts.set(current.id || 'new', current);
        render();
        changed();
        break;
      case 'save-role':
      case 'continue-role': {
        // An 别名 that is another role's name: that role was this one all along, so it can be merged in.
        const aliases = api.cleanAliases(current.aliases, current.name);
        const twins = api.getState().routes.filter(x => x.id !== current.id && aliases.includes(x.name));
        const mergeIds = [];
        if (twins.length && await ctx.confirm(`把「${twins.map(x => x.name).join('」「')}」合并进来？`, `${twins.length > 1 ? '这些名字' : '这个名字'}现在是单独的角色。合并后删掉${twins.length > 1 ? '它们' : '它'}，以后都用「${current.name.trim()}」的音色。`)) {
          // Its cards too (分区); a role that is everyone's stays so.
          if (current.cards?.length) current.cards = twins.some(x => !x.cards?.length) ? [] : [...new Set([...current.cards, ...twins.flatMap(x => x.cards)])];
          mergeIds.push(...twins.map(x => x.id));
        }
        const previous = current.id || 'new', wasNew = !current.id;
        current = api.saveRoute({
          ...current,
          volume: current.volume ?? 1,
          ...(!current.appearances?.length ? {appearances: [], activeAppearance: ''} : {}),
        }, {mergeIds});
        for (const id of mergeIds) drafts.delete(id);
        if (tried?.id === previous) tried.id = current.id;
        if (previous === 'new' && auditionDrafts.has('new')) { auditionDrafts.set(current.id, auditionDrafts.get('new')); auditionDrafts.delete('new'); }
        drafts.delete(previous);
        drafts.set(current.id, current);
        render();
        v.root.querySelector('[data-save-state]').textContent = '已保存';
        // A name another card has too: said, because it is what the two cards will now do.
        ctx.notify(wasNew && api.getState().routes.some(x => x.id !== current.id && x.name === current.name) ? `这张卡有自己的「${current.name}」了，别的卡不受影响` : '角色配音已保存');
        if (el.dataset.action === 'continue-role') api.resume();
        break;
      }
      case 'audition-clear': {
        if (!current) break;
        auditionDrafts.delete(auditionKey(current));
        const t = v.root.querySelector('[data-audition-text]'), em = v.root.querySelector('[data-audition-emotion]');
        if (t) t.value = '';
        if (em) em.value = '';
        el.hidden = true;
        const footHint = el.previousElementSibling;
        if (footHint) footHint.textContent = '直接调语音引擎，不调文字模型';
        const tuneEl = v.root.querySelector('[data-role-tune-label]');
        if (tuneEl) tuneEl.textContent = tuneSummary(current);
        break;
      }
      case 'audition': {
        const draft = auditionOf(current);
        api.audition(current, draft.text.trim() || draft.emotion.trim() ? {text: draft.text, emotion: draft.emotion} : undefined);
        break;
      }
      case 'untag-role-card':
        if (current?.id && await ctx.confirm(`把「${current.name}」从当前卡移出？`, '仅移出当前卡片的出图和联动名单，角色配音与外貌资料本身会保留。')) {
          const updated = api.untagRoleCard?.(current.id);
          if (updated) {
            current = updated;
            drafts.delete(current.id);
            render();
            ctx.notify(`已将「${current.name}」移出当前卡名单`);
          }
        }
        break;
      case 'delete-role':
        if (await ctx.confirm('删除角色配音？', '其他角色的音色和预设会保留。')) {
          api.deleteRoute(current.id);
          drafts.delete(current.id);
          current = null;
          render();
        }
        break;
      case 'pick-custom-model': {
        const target=current, c=api.readState().connections.custom,set=customSetOf(c,target.model),params=customParams(c,set) || {},autoModel=allowsAutoModel(params);
        openCustomCatalog(ctx,{...c,model:set},'model',()=>!v.disposed && current===target && target.engine==='custom' && customSetOf(api.readState().connections.custom,target.model)===set,
          id=>{target.customModel=id;target.customModelSet=set;render();changed();},target.customModel,true,{allowAuto:autoModel,autoValue:params.cloudModel?AUTO_MODEL:''});
        break;
      }
      case 'pick-voice': pickVoice(); break;
      case 'voice-pool': poolSheet(); break;
      case 'pool-add': addToPool(current); break;
      case 'pick-favorite': pickFavorite(); break;
      case 'repick-voice': {
        const name = current.name;
        await v.busy(el, async () => {
          el.textContent = '正在挑…';
          const route = await api.autoPickVoice(name);
          current = structuredClone(route); drafts.set(route.id, current);
          render(); ctx.notify(`给「${name}」重新挑了：${route.autoName || route.voice}`);
        });
        break;
      }
    }
  });

  /** 自己的接口's sets, when the role is on it. */
  const customSets = r => r.engine === 'custom' ? api.customSetList?.() || [] : [];
  function modelTitle(r) {
    if(r.engine!=='custom') return '模型和台词语言';
    const c=api.readState().connections.custom;
    if(customSlots(customParams(c,customSetOf(c,r.model)) || {}).has('model')) return '接口、模型和台词语言';
    return customSets(r).length>1?'用哪一套和台词语言':'台词语言';
  }
  function modelNote(r) {
    if (r.engine !== 'custom') return r.model || '跟随引擎';
    const sets = customSets(r), c = api.readState().connections.custom, set = customSetOf(c, r.model);
    const setLabel = sets.length > 1 ? sets.find(s => s.id === r.model)?.name || '跟随引擎' : '';
    const override = (!r.customModelSet || r.customModelSet === set) ? r.customModel || '' : '';
    const modelLabel = override === AUTO_MODEL ? '自动选择' : override;
    return [setLabel, modelLabel].filter(Boolean).join(' · ');
  }
  /** The model; for 自己的接口 with several sets, which one this role uses ('' follows the one in use). */
  function modelField(r, c, schema) {
    if (r.engine !== 'custom') return field('模型', voiceModelControl(r.model || '', {follow:c.model}), '留空跟随引擎，点箭头浏览全部模型；也可以手动填写新模型 ID。');
    const sets = customSets(r);
    const set=customSetOf(c,r.model),params=customParams(c,set) || {};
    const override=(!r.customModelSet || r.customModelSet===set) ? r.customModel || '' : '';
    const autoModel=allowsAutoModel(params);
    const defaultLabel=params.cloudModel || (autoModel ? '自动选择（按语言）' : '未设置');
    const pickedLabel=override===AUTO_MODEL ? '自动选择（按语言）' : (override || '跟随接口 · '+defaultLabel);
    const model=customSlots(params).has('model') ? modelPicker('pick-custom-model','角色模型',pickedLabel) : '';
    if (sets.length < 2) return model;
    return field('用哪一套接口', select('model', sets.some(s => s.id === r.model) ? r.model : '', [['', '跟随引擎 · ' + (sets.find(s => s.current)?.name || '')], ...sets.map(s => [s.id, s.name])]),
      '引擎里「自己的接口」存了好几套时，选这个角色用哪一套：音色从那一套里选，台词也发给那一套。「跟随引擎」就是那边正在用的那套。') + model;
  }
  /** 参考图: a picture GPT draws this person from. Kept at once (not with 保存), so only a role already saved has one. */
  function refField(r) {
    const mine = tried && tried.id === (r.id || 'new');
    const tools = r.id ? `<div class="actions">${btn('role-ref-pick', r.ref ? '换一张' : '从相册选', 'secondary small')}${mine ? btn('role-ref-tried', '用试画这张', 'secondary small') : ''}${r.ref ? btn('role-ref-clear', '去掉', 'text-button small') : ''}</div>` : '<p class="hint">先保存角色，再放参考图。</p>';
    return field('参考图', `<div class="role-ref">${r.ref ? `<img src="${esc(r.ref.thumb)}" alt="${esc(r.name || '角色')}的参考图">` : ''}${tools}</div>`,
      '通用生图（OpenAI / Gemini / 中转）画到这个人时，会照着这张图画脸、发型、身材和平常的衣服；画风、动作和场景还是按提示词。正文配图、聊天照片、朋友圈、查手机和绘本都会带上，没放图的人和以前一样。\n\n每多带一张图，云端接口的输入费用会多一点。OpenAI 图像接口需要中转支持改图接口（/images/edits），不支持时这张先不带参考图照常画；OpenAI 对话生图（Nano Banana 等）与 Gemini 原生直接随请求附带图片。NovelAI 正文配图也可以用这张图。在「设置 → 正文 → 正文出图」开启「使用 NovelAI 角色参考图」，穿搭按剧情画。\n\n图存在酒馆里：同一个酒馆的每台设备都能用，删掉相册里的原图它也还在。');
  }
  async function putRef(el, blob) {
    const target = current, id = target?.id;
    if (!id) return;
    await v.busy(el, async () => {
      try {
        if (target.ref && !await ctx.confirm('替换角色参考图？', '新图片会取代这个角色目前使用的参考图。')) return;
        if (current !== target || v.disposed) return;
        const ref = await api.setRoleRef(id, blob);
        if (current?.id === id) { current.ref = ref; render(); }
        ctx.notify('参考图放好了');
      } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }

  /** 试画一张: this look as it stands, on the 画风 in use. */
  let tried = null;
  async function tryLook(el) {
    if (!current.appearance?.trim()) { ctx.notify('先写外貌 tag'); return; }
    if (!api.drawReady()) { ctx.notify(api.drawMissing(), {error: true}); return; }
    const input = lookTest(api.getState(), current), ask = api.paidPrompt(), paid = api.drawQuote(input.params).free === false, name = current.name?.trim() || '新角色', id = current.id || 'new';
    if (paid && !await ctx.confirm(ask.title, ask.text)) return;
    const label = el.innerHTML;
    await v.busy(el, async () => {
      el.textContent = '正在画…';
      try {
        const made = await api.generateImage({...input, allowPaid: paid, name: '试画-' + name, label: `试画 · ${name}`}), photo = await api.getPhoto(made.photoId);
        if (!photo?.blob) return;
        if (tried) ctx.win.URL.revokeObjectURL(tried.url);
        tried = {id, url: ctx.win.URL.createObjectURL(photo.blob), blob: photo.blob};
        if (current && (current.id || 'new') === id) { render(); changed(); }
      } finally { el.innerHTML = label; }
    });
  }

  function pickVoice() {
    const target = current, engine = target.engine, saved = api.getState().connections[engine], connection = {...saved, model: target.model || saved.model};
    const set = engine === 'custom' && customSetOf(connection, connection.model);
    const isCurrent = () => current === target && target.engine === engine &&
      (!set || customSetOf(api.readState().connections.custom, target.model) === set);
    let page = 0, token = '', search = '', epoch = 0;
    const found = new Map();
    const favButton = id => { const on = isFavorite(engine, id); return `<button type="button" class="fav-toggle" data-fav="${esc(id)}" aria-pressed="${on}" aria-label="${on ? '取消收藏' : '收藏'}">${icon('heart', on)}</button>`; };
    const dialog = ctx.dialog('选择音色', `<div class="field"><input class="search" type="search" placeholder="搜索音色" aria-label="搜索音色"></div><div class="actions">${btn('search', '搜索', 'secondary')}</div><div class="group" data-engine="${engine}" data-voices></div>`);
    const load = async more => {
      const ticket = ++epoch;
      if (!more) { page = 0; token = ''; }
      const list = dialog.body.querySelector('[data-voices]');
      if (!more) list.innerHTML = '<p class="hint">正在读取…</p>';
      try {
        const result = await api.voices(engine, connection, {search, page, token});
        if (!dialog.live || ticket !== epoch || !isCurrent()) return;
        if(more && result.error){
          const retry=list.querySelector('[data-more]');
          if(retry)retry.disabled=false;
          ctx.notify(result.error,{error:true});
          return;
        }
        const rows = engine === 'mini' && search ? result.voices.filter(x => x.name.toLowerCase().includes(search.toLowerCase()) || x.id.includes(search)) : result.voices;
        if (!more) found.clear();
        const fresh=rows.filter(row=>!found.has(row.id));
        for (const r of rows) voiceNames.set(favoriteKey(engine, r.id, target.model), r.name);
        for (const r of rows) found.set(r.id, r);
        const html = fresh.map(r => `<div class="list-row voice-choice"><button type="button" class="voice-choice-pick" data-voice="${esc(r.id)}"><span class="disc">${icon('wave')}</span><span><strong>${esc(r.name)}</strong><small class="mono">${esc([r.id,r.info].filter(Boolean).join(' · '))}</small></span></button>${favButton(r.id)}</div>`).join('');
        if (!more) list.innerHTML = html || '<p class="hint">'+esc(result.note || '没有找到音色，可以直接填写音色 ID。')+'</p>';
        else { list.querySelector('[data-more]')?.remove(); list.insertAdjacentHTML('beforeend', html); }
        if (engine==='custom' && rows.length && result.error) list.insertAdjacentHTML('beforeend','<p class="hint">'+esc(result.note)+'</p>');
        if (result.more) list.insertAdjacentHTML('beforeend', '<button class="text-button" data-more>加载更多</button>');
        token = result.token;
        page++;
      } catch (error) {
        if (dialog.live && isCurrent() && ticket === epoch) { list.innerHTML = ''; const p = ctx.doc.createElement('p'); p.className = 'error-copy'; p.textContent = error.message; list.append(p); }
      }
    };
    dialog.body.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || !isCurrent()) return;
      if (b.dataset.fav) {
        // ♡: kept (or let go) right away, named as the list names it; gender and age guessed from that name.
        const id = b.dataset.fav, list = [...favorites()], at = list.findIndex(f => poolKey(f) === favoriteKey(engine, id, target.model));
        if (at >= 0) list.splice(at, 1);
        else { const r = found.get(id) || {name: id}; list.push({engine, voice: id, model: favoriteModel(engine, target.model), name: r.name, style: (r.info || '').slice(0, 120), ...guessVoice(r.name + ' ' + (r.info || ''))}); }
        const saved = api.saveVoicePool(list);
        if (at < 0 && !saved.some(f => poolKey(f) === favoriteKey(engine, id, target.model))) { ctx.notify('收藏夹已满，未能保存这个音色', {error: true}); return; }
        b.outerHTML = favButton(id);
        ctx.notify(at >= 0 ? '已取消收藏' : '已收藏，可以在音色收藏夹里改名字和备注');
        return;
      }
      if (b.dataset.voice) {
        target.voice = b.dataset.voice;
        target.voiceChoice = {key: favoriteKey(engine, target.voice, target.model), name: found.get(target.voice)?.name || target.voice};
        target.autoVoice = false;
        dialog.close();
        if (current === target) { render(); changed(); }
      } else if (b.hasAttribute('data-more')) { b.disabled = true; load(true); }
      else if (b.dataset.action === 'search') { search = dialog.body.querySelector('input').value.trim(); load(false); }
    });
    load(false);
  }

  render();
  showPlaying();
  return v;
}

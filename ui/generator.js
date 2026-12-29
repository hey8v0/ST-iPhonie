// 生成器 (0.9.30): what the phone's text model writes for the card being played — 开场白 (versions side by side,
// 「改一改」 by a sentence, written into the chat), a User 人设 (saved as a tavern persona), 接下来的走向 (one picked
// steers the next story reply only) and 小剧场 (a script read with the roles' voices, or a card; kept). The work is
// host-generator.js; the words are the 生成器 blocks of 系统提示词.
import {createView, esc, btn, heading, help, field, input, textArea, groupTitle, menu, copyText, select, toggle} from './common.js';
import {icon} from './icons.js';
import {swipeRow, mountSwipeList} from './swipe-list.js';
import {layerSort} from './layer-sort.js';
import {layerTree, arrangeRows, tidyGroups} from '../core/layers.js';
import {generatorTemplates} from './generator-templates.js';
import {theaterMarkup} from './generator-render.js';
import {saveFile} from '../download.js';
import {OPENING_LENGTHS, PERSONA_LENGTHS, THEATER_LENGTHS} from '../core/generator.js';

const TABS = [
  ['opening', '开场白', 'file'],
  ['persona', '人设', 'person'],
  ['direction', '走向', 'compass'],
  ['theater', '小剧场', 'book'],
];
const ROUTE_TAGS = ['A', 'B', 'C', 'D', 'E', 'F'];
const HELP = '生成器写和正在玩的这张卡有关的东西：用小手机的文字模型和世界书，提示词在「预设 → 系统提示词」的「生成器」里能改。\n开场白：随机或指定情境，可以写好几版左右比较，「改一改」照你的一句话修改。写入聊天时，聊天里只有开场白就加成它的新一版（左右滑能换回原来的），已经聊过会先问你再加到最后；不会改角色卡。\n人设：写一份你在这个故事里的人设，能直接存成酒馆人设。\n走向：按最近的剧情想几个接下来可以怎么走，选一个，下一次正文就朝那里写（只这一次）。\n小剧场：一小段番外。剧本用角色的声音念出来（旁白跟着「整篇朗读」），或者做成一张卡片；自定义可以按完整指令写纯文字、Markdown 或 HTML。常用指令可以存模板。篇幅可不限定或自填目标字数，实际单次输出仍受模型与接口上限影响；写过的都留着。';
const day = at => { const d = new Date(at); return `${d.getMonth() + 1}月${d.getDate()}日`; };

export function generatorApp(ctx) {
  const {api, win} = ctx, v = createView(ctx, 'generator');
  let tab = 'opening', busy = '', steering = null, theaters = [], open = '', turn = 0, theaterSwipe = null;
  const o = {mode: 'random', brief: '', focus: '', length: 'medium', versions: [], at: 0, wish: ''};
  const p = {wish: '', length: 'medium', name: '', description: '', saved: null};
  const d = {wish: '', list: [], own: ''};
  const t = {kind: 'script', source: 'story', length: 'free', wish: '', focus: ''};
  const quietly = (fn, fallback) => { try { return fn() ?? fallback; } catch { return fallback; } };
  const card = () => quietly(() => api.generatorCard(), {name: '', group: false, messages: 0, greetingOnly: false});
  const seg = (action, value, label, now) => `<button type="button" data-action="${action}" data-value="${value}" aria-pressed="${value === now}">${esc(label)}</button>`;
  const segs = (action, list, now, label) => `<div class="segmented gen-seg" role="group" aria-label="${esc(label)}">${list.map(([key, name]) => seg(action, key, name, now)).join('')}</div>`;
  /** What was just written comes into view (it sits under the form). */
  const reveal = selector => v.root.querySelector(selector)?.scrollIntoView?.({block: 'start', behavior: 'smooth'});
  const go = (action, label, kind, style = 'primary') => btn(action, busy === kind ? '正在写…' : label, style, busy ? 'disabled' : '');

  async function presetSettings() {
    let presets = [], error = '';
    try { presets = await api.assistantPresets(); } catch (e) { error = e.message; }
    const sheet = ctx.dialog('生成器设置', '');
    const selection = () => api.getState().generator || {tavernPreset: '', tavernEntries: {}};
    const draw = () => {
      const s = selection(), preset = presets.find(p => p.id === s.tavernPreset);
      sheet.body.innerHTML = field('酒馆预设', select('gen-preset', s.tavernPreset, [['', '不用酒馆预设'], ...presets.map(p => [p.id, p.name])]))
        + (error ? `<p class="hint">${esc(error)}</p>` : '')
        + (preset ? groupTitle('预设条目') + preset.entries.map((e, i) => toggle('gen-entry-' + i, e.title, s.tavernEntries?.[preset.id]?.[e.id] ?? e.enabled)).join('') : '');
    };
    sheet.body.addEventListener('change', e => {
      const key = e.target.dataset.field, next = api.getState(), s = selection();
      if (key === 'gen-preset') s.tavernPreset = e.target.value;
      else if (key?.startsWith('gen-entry-')) {
        const entry = presets.find(p => p.id === s.tavernPreset)?.entries[Number(key.slice(10))];
        if (!entry) return;
        s.tavernEntries ||= {}; s.tavernEntries[s.tavernPreset] ||= {};
        s.tavernEntries[s.tavernPreset][entry.id] = e.target.checked;
      } else return;
      next.generator = s; api.save(next); draw();
    });
    draw();
  }

  // ---------- pages ----------
  function openingPage() {
    const c = card(), text = o.versions[o.at] || '', can = !!c.name && !c.group;
    const where = c.name ? `<p class="gen-for">写给「${esc(c.name)}」的第一条消息</p>` : `<p class="gen-for none">${c.group ? '群聊没有单独的角色卡：打开一张角色卡再写' : '先在酒馆里打开一张角色卡'}</p>`;
    return `<div class="gen-surface gen-surface-opening">
        <div class="gen-platen" aria-hidden="true">
          <span class="gen-roller"></span>
          <span class="gen-ruler"><span>10</span><span>20</span><span>30</span><span>40</span><span>50</span></span>
          <span class="gen-roller"></span>
        </div>
        <div class="gen-paper-pad">
          <div class="gen-brief-head"><span class="gen-kicker">TYPEWRITER · 开场稿纸</span>${c.name ? `<span class="gen-pill">${c.messages ? `${c.messages} 条消息` : '全新对话'}</span>` : ''}</div>
          ${where}
          ${segs('o-mode', [['random', '随机'], ['brief', '指定情境']], o.mode, '开场方式')}
          ${o.mode === 'brief' ? field('情境', textArea('o-brief', o.brief, 'rows="3" placeholder="例如：雨后的阁楼，桌上多出一封信……"')) : ''}
          ${field('出场人物（选填）', input('o-focus', o.focus, 'text', 'placeholder="例如：三人同行，或由旁白开场"'))}
          <div class="field"><span>篇幅</span>${lengthFields('o', OPENING_LENGTHS, o)}</div>
          <div class="actions">${go('o-generate', o.versions.length ? '再写一版' : '生成开场白', 'opening')}</div>
        </div>
      </div>`
      + (!o.versions.length ? '' : `<section class="gen-result gen-manuscript">
        <div class="gen-versions"><button type="button" class="round-button" data-action="o-prev" aria-label="上一版"${o.at ? '' : ' disabled'}>${icon('back')}</button><span>第 ${o.at + 1}/${o.versions.length} 版</span><button type="button" class="round-button" data-action="o-next" aria-label="下一版"${o.at < o.versions.length - 1 ? '' : ' disabled'}>${icon('next')}</button>${btn('o-copy', icon('copy') + '复制', 'text-button')}</div>
        ${textArea('o-text', text, 'rows="10" aria-label="开场白"')}
        <div class="gen-revise-box">
          <span class="gen-kicker gen-kicker-red">RED PEN · 红笔批注修改</span>
          <div class="gen-revise">${input('o-wish', o.wish, 'text', 'placeholder="照这句改一改：比如 少一点旁白"')}${btn('o-revise', busy === 'opening' ? '在改…' : '改一改', 'secondary', busy ? 'disabled' : '')}</div>
        </div>
        <div class="actions">${btn('o-write', '写入聊天', 'primary', can ? '' : 'disabled')}</div>
        ${can ? `<p class="hint">${c.greetingOnly ? '会加成开场白的新一版，左右滑能换回原来的' : c.messages ? `聊天里已经有 ${c.messages} 条消息，写入前会先问你` : '会成为这段聊天的第一条消息'}</p>` : ''}</section>`);
  }
  function personaPage() {
    const c = card();
    return `<div class="gen-surface gen-surface-persona">
        <div class="gen-folder-tab"><span>FILE · USER PERSONA</span><span class="gen-folder-no">${p.saved ? 'ARCHIVED' : 'NEW FILE'}</span></div>
        <div class="gen-folder-body">
          <div class="gen-dossier-banner">
            <div class="gen-id-photo" aria-hidden="true">${icon('person')}</div>
            <div class="gen-dossier-meta">
              <span class="gen-kicker">CASTING DOSSIER</span>
              <strong>${esc(p.name || '待建档主角')}</strong>
              <small>${c.name ? `出演剧目：${esc(c.name)}` : '设定你在故事里的身份与性格'}</small>
            </div>
            <span class="gen-stamp${p.saved ? ' gen-stamp-on' : ''}">${p.saved ? '已入档' : '建档中'}</span>
          </div>
          ${field('想要什么样的（选填）', textArea('p-wish', p.wish, 'rows="3" placeholder="例如：和 TA 青梅竹马的大学生，嘴硬心软"'))}
          <div class="field"><span>篇幅</span>${lengthFields('p', PERSONA_LENGTHS, p)}</div>
          <div class="actions">${go('p-generate', p.description ? '再写一版' : '生成人设', 'persona')}</div>
        </div>
      </div>`
      + (!p.description ? '' : `<section class="gen-result gen-dossier">
        <div class="gen-dossier-head"><span class="gen-punch" aria-hidden="true"></span><span class="gen-kicker">ACTOR PROFILE · 人物履历</span><span class="gen-stamp${p.saved ? ' gen-stamp-on' : ''}">${p.saved ? '已入档' : '试稿'}</span></div>
        ${field('名字', input('p-name', p.name, 'text', 'maxlength="40"'))}
        ${field('人设', textArea('p-text', p.description, 'rows="10"'))}
        <div class="actions">${p.saved ? btn('p-use', '换上这个人设', 'primary') : btn('p-save', '存成酒馆人设', 'primary')}</div>
        ${p.saved ? `<p class="hint">已存成酒馆人设「${esc(p.saved.name)}」，酒馆的人设管理里也能选</p>` : ''}</section>`);
  }
  function directionPage() {
    const picked = x => !!steering && steering.text === x.text;
    return `<div class="gen-surface gen-surface-direction">
        <div class="gen-slate-top">
          <span class="gen-slate-stripes" aria-hidden="true"></span>
          <div class="gen-slate-bar">
            <span class="gen-kicker">DIRECTOR SLATE · 下一幕走向</span>
            <span class="gen-slate-status${steering ? ' gen-slate-on' : ''}">${steering ? '● 已锁定走向' : '○ 待选定'}</span>
          </div>
        </div>
        <div class="gen-slate-body">
          ${steering ? `<div class="gen-steer"><span class="gen-cue-dot" aria-hidden="true"></span><div><small>下一次正文会朝这里走</small><p>${esc(steering.title ? `${steering.title}——${steering.text}` : steering.text)}</p></div>${btn('d-cancel', '取消', 'text-button')}</div>` : ''}
          ${field('想要（选填）', input('d-wish', d.wish, 'text', 'placeholder="例如：多一点日常，或者来点意外"'))}
          <div class="actions">${go('d-generate', d.list.length ? '换一批' : '想想接下来', 'direction')}</div>
        </div>
      </div>`
      + (d.list.length ? `<div class="gen-directions">${d.list.map((x, i) => `<button type="button" class="gen-direction" data-action="d-pick" data-index="${i}" aria-pressed="${picked(x)}"><span class="gen-route-bar"><i class="gen-route-tag">ROUTE ${ROUTE_TAGS[i] || (i + 1)}</i>${picked(x) ? '<i class="gen-route-picked">已选定</i>' : ''}</span><strong>${esc(x.title || `走向 ${i + 1}`)}</strong><span>${esc(x.text)}</span></button>`).join('')}</div>` : '')
      + `<div class="gen-own-note"><span class="gen-tape" aria-hidden="true"></span>${groupTitle('自己写一个')}<div class="gen-revise">${input('d-own', d.own, 'text', 'maxlength="300" placeholder="比如：两个人在雨里吵了一架"')}${btn('d-use', '用这个', 'secondary')}</div></div>`;
  }
  const lengthFields = (prefix, choices, value) => segs(prefix + '-length', choices, value.length, '篇幅') + (value.length === 'custom' ? field('目标字数', input(prefix + '-words', value.words || '', 'number', 'min="1" step="1" placeholder="例如：20000"')) : '');
  const lengthValue = value => { if(value.length !== 'custom') return value.length; const n=String(value.words || '').trim(); if(!/^[1-9]\d*$/.test(n)) throw Error('请填写目标字数'); return n; };
  const templates = generatorTemplates(ctx, () => ({...t}), form => {Object.assign(t,form);render();});

  // ---------- 小剧场图层排序与分组持久化（按当前卡与分区合并，不覆盖其他卡的分组） ----------
  const genState = () => api.getState().generator || {};
  const theaterLayout = () => {
    const raw = genState().theaterLayout;
    const items = Array.isArray(raw?.items) ? raw.items.filter(x => x && typeof x.id === 'string').map(x => ({id: x.id, ...(x.group ? {group: String(x.group)} : {})})) : [];
    const groups = Array.isArray(raw?.groups) ? raw.groups.filter(g => g && typeof g.id === 'string') : [];
    return {items, groups};
  };
  function orderedTheaters() {
    const {items, groups} = theaterLayout();
    const byId = new Map(theaters.map(x => [x.id, x]));
    const seen = new Set();
    const savedRows = [];
    for (const item of items) {
      const x = byId.get(item.id);
      if (!x || seen.has(x.id)) continue;
      seen.add(x.id);
      savedRows.push({...x, ...(item.group ? {group: item.group} : {})});
    }
    const freshRows = theaters.filter(x => !seen.has(x.id)).map(x => ({...x}));
    const [rows, cleanGroups] = tidyGroups([...freshRows, ...savedRows], groups, '新建组');
    return {rows, groups: cleanGroups};
  }
  function theaterTree() {
    const {rows, groups} = orderedTheaters();
    return layerTree(rows, groups).map(e => e.style ? {style: e.style.id} : {group: {...e.group}, styles: e.styles.map(x => x.id)});
  }
  function saveTheaterLayout(nextTree) {
    const {items: oldItems, groups: oldGroups} = theaterLayout();
    const {rows: currentRows} = orderedTheaters();
    const currentIds = new Set(currentRows.map(x => x.id));
    const [orderedCurrent, currentGroups] = arrangeRows(currentRows.map(x => ({id: x.id, ...(x.group ? {group: x.group} : {})})), nextTree, '新建组');
    const otherItems = oldItems.filter(x => !currentIds.has(x.id));
    const otherGroupIds = new Set(otherItems.map(x => x.group).filter(Boolean));
    const currentGroupIds = new Set(currentGroups.map(g => g.id));
    const otherGroups = oldGroups.filter(g => otherGroupIds.has(g.id) && !currentGroupIds.has(g.id));
    const s = api.getState();
    s.generator = {...s.generator, theaterLayout: {items: [...orderedCurrent, ...otherItems], groups: [...currentGroups, ...otherGroups]}};
    api.save(s);
  }
  function pruneTheaterLayout(removedIds) {
    const gone = new Set(removedIds);
    const {items, groups} = theaterLayout();
    if (!items.length && !groups.length) return;
    const [cleanItems, cleanGroups] = tidyGroups(items.filter(x => !gone.has(x.id)), groups, '新建组');
    const s = api.getState();
    s.generator = {...s.generator, theaterLayout: {items: cleanItems, groups: cleanGroups}};
    api.save(s);
  }
  function theaterRowHtml(x) {
    const formTag = x.form === 'custom' ? '自定义' : x.form === 'card' ? '卡片' : '剧本';
    const actions = [
      {key: 'rename', label: '改名', icon: 'edit'},
      {key: 'more', label: '更多', icon: 'more'},
      {key: 'delete', label: '删除', icon: 'trash', danger: true},
    ];
    return swipeRow(x.id,
      `<div class="list-row gen-theater" data-id="${esc(x.id)}" data-form="${esc(x.form || 'script')}"><span class="gen-theater-main" data-theater-open="${esc(x.id)}" role="button" tabindex="0" aria-pressed="${x.id === open}"><strong>${esc(x.title)}</strong><small><i class="gen-form-tag">${formTag}</i><span>${esc(day(x.at))}</span></small></span><button type="button" class="round-button" data-action="t-more" data-id="${esc(x.id)}" aria-label="${esc(x.title)} 的更多操作">${icon('more')}</button></div>`,
      actions, {label: x.title, more: false});
  }
  function theatersListHtml() {
    const {rows, groups} = orderedTheaters();
    return layerTree(rows, groups).map(e => e.style ? theaterRowHtml(e.style)
      : swipeRow('g:' + e.group.id,
        `<div class="list-row style-group-row" aria-expanded="${!!e.group.open}"><span class="style-group-chevron" aria-hidden="true">${icon('next')}</span><span class="style-group-art" aria-hidden="true">${icon('layers')}</span><span><strong data-group-name>${esc(e.group.name)}</strong><small>${e.styles.length} 段小剧场</small></span></div>`,
        [{key: 'rename', label: '改名', icon: 'edit'}, {key: 'ungroup', label: '解散', icon: 'layers'}],
        {className: 'style-group', label: e.group.name})
        + `<div class="style-group-body" data-group-body="${esc(e.group.id)}"${e.group.open ? '' : ' data-closed'}><div class="style-group-inner">${e.styles.map(theaterRowHtml).join('')}</div></div>`
    ).join('');
  }
  function mountTheaters() {
    theaterSwipe?.dispose();
    theaterSwipe = null;
    if (tab !== 'theater' || !theaters.length) return;
    const list = v.root.querySelector('[data-gen-theaters]');
    if (!list) return;
    const paint = () => { list.innerHTML = theatersListHtml(); };
    const sort = layerSort({ctx, list, tree: theaterTree, commit: saveTheaterLayout, paint, groupName: () => '新建组', scroller: () => v.root});
    const expandIds = ids => {
      const byGroup = new Map(theaterTree().filter(e => e.group).map(e => [e.group.id, e.styles]));
      return [...new Set(ids.flatMap(id => id.startsWith('g:') ? (byGroup.get(id.slice(2)) || []) : [id]))];
    };
    const removeMany = async ids => {
      const targetIds = expandIds(ids);
      if (!targetIds.length) return;
      const single = targetIds.length === 1 ? theaters.find(x => x.id === targetIds[0]) : null;
      const title = single ? `删除「${single.title}」？` : `删除这 ${targetIds.length} 段小剧场？`;
      if (!await ctx.confirm(title, '')) return;
      await api.deleteTheater(targetIds);
      pruneTheaterLayout(targetIds);
      if (targetIds.includes(open)) open = '';
      await loadTheaters();
    };
    theaterSwipe = mountSwipeList(list, {
      ctx,
      sort: {start: sort.lift},
      hint: '点一下查看；左滑：改名/更多/删除；右滑：多选建组；长按拖动排序或入组',
      mouseHint: '点一下查看；右键：滑出操作；按住 Ctrl 点：多选建组；长按拖动排序或入组',
      bulk: [{key: 'group', label: '建组', icon: 'layers'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}],
      onBulk: async (key, ids) => {
        if (key === 'group') await sort.makeGroup(ids);
        else await removeMany(ids);
      },
      onTap: id => {
        if (id.startsWith('g:')) { sort.toggle(id.slice(2)); return; }
        open = open === id ? '' : id;
        render();
      },
      onAction: async (key, id) => {
        if (id.startsWith('g:')) {
          const gid = id.slice(2);
          if (key === 'rename') sort.rename(gid);
          else {
            const next = theaterTree().flatMap(e => e.group?.id === gid ? e.styles.map(sid => ({style: sid})) : [e]);
            saveTheaterLayout(next);
            paint();
          }
          return;
        }
        const x = theaters.find(y => y.id === id);
        if (!x) return;
        if (key === 'rename') await renameTheater(x);
        else if (key === 'more') await more(x);
        else if (key === 'delete') await removeMany([x.id]);
      },
    });
    list.addEventListener('keydown', e => {
      const trigger = e.target.closest?.('[data-theater-open]');
      if (!trigger || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      const id = trigger.dataset.theaterOpen;
      open = open === id ? '' : id;
      render();
    });
  }
  async function renameTheater(x) {
    const d = ctx.dialog('重命名小剧场',
      field('名称', input('t-rename-input', x.title || '', 'text', 'maxlength="40" autocomplete="off" placeholder="给这段小剧场起个名字"'))
      + `<div class="actions">${btn('t-rename-save', '保存', 'primary')}</div>`,
      {over: true});
    const box = d.body.querySelector('[data-field=t-rename-input]');
    box?.focus();
    box?.select?.();
    let saving = false;
    const submit = async () => {
      if (saving) return;
      const title = String(box?.value || '').trim();
      if (!title) { ctx.notify('请写一个名称'); box?.focus(); return; }
      saving = true;
      try {
        const saved = await api.saveTheater({...x, title});
        const idx = theaters.findIndex(y => y.id === x.id);
        if (idx >= 0) theaters[idx] = saved;
        d.close();
        render();
        ctx.notify('已改名');
      } catch (error) {
        ctx.notify(error.message, {error: true});
      } finally {
        saving = false;
      }
    };
    d.body.addEventListener('click', e => { if (e.target.closest('[data-action=t-rename-save]')) submit(); });
    box?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  }
  function pieceView(x) {
    const titleBar = `<div class="gen-piece-title"><h3>${esc(x.title)}</h3>${btn('t-rename', icon('edit'), 'round-button gen-rename-btn', `data-id="${esc(x.id)}" aria-label="给小剧场改名"`)}</div>`;
    if (x.form === 'card' || x.form === 'custom') return `<section class="gen-piece gen-piece-frame"><div class="gen-piece-kicker">${x.form === 'custom' ? 'CUSTOM PLAYBILL · 自定义作品' : 'THEATER CARD · 剧场卡片'}</div><div class="gen-piece-head">${titleBar}</div><div class="gen-card-slot" data-card="${esc(x.id)}"></div></section>`;
    return `<section class="gen-piece gen-piece-script"><div class="gen-piece-kicker">PLAYBILL · 番外台本</div><div class="gen-piece-head">${titleBar}${btn('t-play', icon('play') + '念出来', 'secondary')}</div>
      <div class="gen-script">${x.lines.map(l => l.narration ? `<p class="gen-narration">${esc(l.translation || l.text)}</p>` : `<p class="gen-line"><b>${esc(l.role)}</b><span>${esc(l.translation || l.text)}</span></p>`).join('')}</div></section>`;
  }
  function theaterPage() {
    const piece = theaters.find(x => x.id === open);
    return `<div class="gen-surface gen-surface-theater">
        <div class="gen-marquee">
          <div class="gen-bulbs" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <div class="gen-marquee-bar">
            <span class="gen-marquee-title">MINI THEATER · 番外戏台</span>
            <div class="gen-template-tools">${btn('t-templates', icon('layers') + '指令模板', 'chip-button')}</div>
          </div>
        </div>
        <div class="gen-theater-box">
          ${segs('t-kind', [['script', '念出来的剧本'], ['card', '做成卡片'], ['custom', '自定义']], t.kind, '形式')}
          ${segs('t-source', [['story', '接着剧情'], ['card', '只用设定']], t.source, '从哪来')}
          ${field(t.kind === 'custom' ? '完整指令' : '想看什么（选填）', textArea('t-wish', t.wish, 'rows="6" placeholder="写下情境、格式、字数与其他要求；可直接粘贴完整指令"'))}
          ${field('出场人物（选填）', input('t-focus', t.focus, 'text'))}
          <div class="field"><span>篇幅</span>${lengthFields('t', THEATER_LENGTHS, t)}</div>
          <div class="actions">${go('t-generate', '写一段', 'theater')}</div>
        </div>
      </div>`
      + (piece ? pieceView(piece) : '')
      + (theaters.length ? groupTitle('写过的小剧场', `<small>${theaters.length}</small>`) + `<div class="group style-list gen-theaters" data-gen-theaters>${theatersListHtml()}</div>` : '');
  }
  function render() {
    if (v.disposed) return;
    theaterSwipe?.dispose();
    theaterSwipe = null;
    const c = card(), name = c.name;
    v.draw(heading('生成器', help(HELP) + btn('gen-settings', icon('sliders'), 'round-button', 'aria-label="生成器设置"'), name ? `Generator · ${name}` : 'Generator')
      + `<div class="gen-tabs" role="group" aria-label="写什么">${TABS.map(([key, label, ic]) => `<button type="button" data-action="tab" data-value="${key}" aria-pressed="${key === tab}">${icon(ic)}<span>${esc(label)}</span></button>`).join('')}</div>`
      + ({opening: openingPage, persona: personaPage, direction: directionPage, theater: theaterPage})[tab]());
    mountCard();
    mountTheaters();
  }

  // ---------- a card: the assistant's sandbox (no network, no way into the phone) ----------
  function theme() {
    const style = win.getComputedStyle(v.root), color = name => style.getPropertyValue(name).trim();
    return {theme: {'--SmartThemeBodyColor': color('--ink') || '#25314b', '--SmartThemeEmColor': color('--ink2') || '#65718a', '--SmartThemeQuoteColor': color('--accent') || '#7dadd6', '--SmartThemeUnderlineColor': color('--accent-ink') || '#2d6392', '--SmartThemeBorderColor': color('--line') || '#dce5ef', '--SmartThemeBlurTintColor': color('--card') || '#ffffff', '--SmartThemeChatTintColor': color('--card') || '#ffffff'}, dark: ctx.doc.documentElement.dataset.theme === 'dark'};
  }
  function mountCard() {
    const slot = v.root.querySelector('.gen-card-slot'), piece = slot && theaters.find(x => x.id === slot.dataset.card);
    if (!(piece?.html || piece?.body) || slot.querySelector('iframe')) return;
    import('./assistant.js').then(({assistantPreviewDocument}) => {
      if (!slot.isConnected || slot.querySelector('iframe')) return;
      const frame = ctx.doc.createElement('iframe');
      frame.className = 'gen-card-frame'; frame.title = piece.title;
      frame.setAttribute('sandbox', 'allow-scripts'); frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; autoplay 'none'");
      frame.srcdoc = assistantPreviewDocument(piece.form === 'custom' ? theaterMarkup(piece.body, ctx.doc) : piece.html, {auto: true, ...theme()});
      slot.append(frame);
    }).catch(error => ctx.notify(error.message, {error: true}));
  }
  const sized = event => {
    if (event.data?.type !== 'assistant-html-size' || !Number.isFinite(event.data.height)) return;
    for (const frame of v.root.querySelectorAll('.gen-card-frame')) if (frame.contentWindow === event.source) frame.style.height = `${Math.max(60, Math.min(20000, Math.ceil(event.data.height)))}px`;
  };
  win.addEventListener('message', sized);
  // Keep the sandbox document (and its state) alive when the phone changes theme.
  const themeObserver = new win.MutationObserver(() => {
    if (v.disposed) return;
    const update = {type: 'assistant-theme', ...theme()};
    for (const frame of v.root.querySelectorAll('.gen-card-frame')) frame.contentWindow?.postMessage(update, '*');
  });
  themeObserver.observe(ctx.doc.documentElement, {attributes: true, attributeFilter: ['data-theme', 'data-skin']});

  async function loadTheaters() {
    const ticket = ++turn, list = await api.theaters();
    if (v.disposed || ticket !== turn) return;
    theaters = list;
    if (open && !theaters.some(x => x.id === open)) open = '';
    render();
  }
  async function writeOpening() {
    const text = (o.versions[o.at] || '').trim();
    if (!text) return;
    let done = await api.generatorWriteOpening(text);
    if (done.how === 'ask') {
      if (!await ctx.confirm('加到聊天最后？', `聊天里已经有 ${done.messages} 条消息。把这段开场白作为角色的新消息加在最后吗？`)) return;
      done = await api.generatorWriteOpening(text, {append: true});
    }
    ctx.notify(done.how === 'swipe' ? `写进去了：开场白的第 ${done.index} 版` : '写进聊天了');
    render();
  }
  async function more(x) {
    const free = x.form === 'custom';
    const words = free ? x.body : x.form === 'card' ? x.html : x.lines.map(l => l.narration ? `（${l.translation || l.text}）` : `${l.role}：${l.translation || l.text}`).join('\n');
    const key = await menu(ctx, x.title, [{key: 'rename', icon: 'edit', label: '改名'}, ctx.makeBookFromTheater && {key:'book', icon:'book', label:'做成绘本'}, {key: 'copy', icon: 'copy', label: free ? '复制原文' : x.form === 'card' ? '复制网页代码' : '复制剧本'}, (free || x.form === 'card') && {key: 'download', icon: 'download', label: '下载成网页'}, {key: 'delete', icon: 'trash', label: '删除', danger: true}]);
    if (key === 'rename') await renameTheater(x);
    if (key === 'book') ctx.makeBookFromTheater(x.id);
    if (key === 'copy') { await copyText(win, words); ctx.notify('复制了'); }
    if (key === 'download') {
      const {assistantPreviewDocument} = await import('./assistant.js');
      ctx.notify('已下载 ' + await saveFile(ctx.doc, new Blob([assistantPreviewDocument(free ? theaterMarkup(x.body, ctx.doc) : x.html, theme())], {type: 'text/html'}), `${x.title.replace(/[\\/:*?"<>|]+/g, '') || '小剧场'}.html`));
    }
    if (key === 'delete' && await ctx.confirm(`删除「${x.title}」？`, '')) { await api.deleteTheater([x.id]); pruneTheaterLayout([x.id]); if (open === x.id) open = ''; }
  }

  // ---------- typing and taps ----------
  v.root.addEventListener('input', e => {
    const key = e.target.dataset?.field, value = e.target.value;
    const set = {'o-brief': () => { o.brief = value; }, 'o-focus': () => { o.focus = value; }, 'o-wish': () => { o.wish = value; }, 'o-text': () => { if (o.versions.length) o.versions[o.at] = value; },
      'p-wish': () => { p.wish = value; }, 'p-name': () => { p.name = value; }, 'p-text': () => { p.description = value; }, 'd-wish': () => { d.wish = value; }, 'd-own': () => { d.own = value; },
      'o-words': () => {o.words = value;}, 'p-words': () => {p.words = value;}, 't-words': () => {t.words = value;},
      't-wish': () => { t.wish = value; }, 't-focus': () => { t.focus = value; }}[key];
    set?.();
    // A 人设 changed after it was saved is another one: 存成酒馆人设 comes back.
    if ((key === 'p-name' || key === 'p-text') && p.saved) { p.saved = null; const box = v.root.querySelector('[data-action=p-use]'); if (box) { box.dataset.action = 'p-save'; box.textContent = '存成酒馆人设'; } v.root.querySelector('.gen-result .hint')?.remove(); }
  });
  v.on('click', '[data-action]', async el => {
    const action = el.dataset.action, value = el.dataset.value;
    switch (action) {
      case 'gen-settings': await presetSettings(); break;
      case 'tab': tab = value; render(); if (tab === 'theater') await loadTheaters(); break;
      case 'o-mode': o.mode = value; render(); break;
      case 'o-length': o.length = value; render(); break;
      case 'p-length': p.length = value; render(); break;
      case 't-templates': templates.open(); break;
      case 't-kind': t.kind = value; render(); break;
      case 't-source': t.source = value; render(); break;
      case 't-length': t.length = value; render(); break;
      case 'o-generate': {
        const text = await api.generatorOpening({mode: o.mode, brief: o.brief, focus: o.focus, length: lengthValue(o)});
        o.versions.push(text); o.at = o.versions.length - 1; render(); reveal('.gen-result');
        break;
      }
      case 'o-prev': case 'o-next': o.at = Math.max(0, Math.min(o.versions.length - 1, o.at + (action === 'o-next' ? 1 : -1))); render(); break;
      case 'o-copy': await copyText(win, o.versions[o.at] || ''); ctx.notify('复制了'); break;
      case 'o-revise': {
        if (!o.wish.trim()) { ctx.notify('先写一句想怎么改'); v.root.querySelector('[data-field=o-wish]')?.focus(); break; }
        const text = await api.generatorOpening({mode: o.mode, brief: o.brief, focus: o.focus, length: lengthValue(o), before: o.versions[o.at], wish: o.wish});
        o.versions.push(text); o.at = o.versions.length - 1; o.wish = ''; render();
        break;
      }
      case 'o-write': await writeOpening(); break;
      case 'p-generate': {
        const got = await api.generatorPersona({wish: p.wish, length: lengthValue(p)});
        p.name = got.name || p.name; p.description = got.description; p.saved = null; render(); reveal('.gen-result');
        break;
      }
      case 'p-save': p.saved = await api.generatorSavePersona({name: p.name, description: p.description}); ctx.notify(`存好了：酒馆人设「${p.saved.name}」`); render(); break;
      case 'p-use': if (p.saved) { await api.generatorUsePersona(p.saved.avatarId); ctx.notify(`换成「${p.saved.name}」了`); } break;
      case 'd-generate': d.list = await api.generatorDirections({wish: d.wish}); render(); reveal('.gen-directions'); break;
      case 'd-pick': {
        const x = d.list[Number(el.dataset.index)];
        if (!x) break;
        steering = api.generatorSteer(steering?.text === x.text ? null : x);
        if (steering) ctx.notify('下一次正文会朝这里走');
        render();
        break;
      }
      case 'd-cancel': steering = api.generatorSteer(null); render(); break;
      case 'd-use': {
        if (!d.own.trim()) { ctx.notify('先写下想要的走向'); break; }
        steering = api.generatorSteer({title: '', text: d.own}); d.own = ''; ctx.notify('下一次正文会朝这里走'); render();
        break;
      }
      case 't-generate': { const piece = await api.generatorTheater({...t, length: lengthValue(t)}); open = piece.id; await loadTheaters(); reveal('.gen-piece'); break; }
      case 't-open': open = open === el.dataset.id ? '' : el.dataset.id; render(); break;
      case 't-rename': { const x = theaters.find(y => y.id === (el.dataset.id || open)); if (x) await renameTheater(x); break; }
      case 't-play': if (open) await api.generatorPlay(open); break;
      case 't-more': { const x = theaters.find(y => y.id === el.dataset.id); if (x) await more(x); break; }
    }
  });
  // What the tavern side says (writing, a 走向 used up by the story) and 小剧场 changed anywhere.
  v.onGenerator = event => { if ('busy' in event) busy = event.busy || ''; if ('steer' in event) steering = event.steer || null; render(); };
  v.onTheater = () => loadTheaters().catch(() => {});
  v.refresh = () => {
    busy = quietly(() => api.generatorBusy(), '');
    steering = quietly(() => api.generatorSteering(), null);
    render();
    return loadTheaters();
  };
  const dispose = v.dispose;
  v.dispose = () => { theaterSwipe?.dispose(); theaterSwipe = null; themeObserver.disconnect(); win.removeEventListener('message', sized); dispose(); };
  busy = quietly(() => api.generatorBusy(), '');
  steering = quietly(() => api.generatorSteering(), null);
  render();
  loadTheaters().catch(error => ctx.notify(error.message, {error: true}));
  return v;
}

// 音效: Foley Mixer Deck + Cassette Sound Rack for story ambience and SFX.
// Top mixer console (VU monitor, dual locked volume faders, collapsible settings/sources drawer),
// track tabs (氛围音 / 音效), exact 141-sound built-in scene auto-grouping, inline one-tap audition,
// and Procreate-style right-swipe multi-select grouping + long-press drag sorting (group left-swipe: rename/ungroup).
import {createView, esc, btn, field, input, select, toggle, heading, groupTitle, empty, size, help} from './common.js';
import {swipeRow, mountSwipeList} from './swipe-list.js';
import {layerSort} from './layer-sort.js';
import {lockSliders} from './slider-lock.js';
import {icon} from './icons.js';
import {saveFile} from '../download.js';
import {
  KIND_NAMES, SOUND_SOURCES, soundName,
  soundItemKey, buildSoundTree, applySoundTree, autoGroupBuiltInSounds,
} from '../core/sounds.js';
import {sfxMakeSheet} from './sounds-make.js';

const KINDS = [['sfx', '音效'], ['ambience|bed', '氛围音 · 底子'], ['ambience|dot', '氛围音 · 点缀']];
const STRENGTH_CHOICES = [['', '不分轻重'], ['轻', '轻'], ['重', '重']];
const kindValue = r => r.type === 'ambience' ? 'ambience|' + (r.layer === 'dot' ? 'dot' : 'bed') : 'sfx';
const kindPatch = value => { const [type, layer = ''] = String(value).split('|'); return {type, layer}; };
const baseName = file => soundName(String(file?.name || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')) || '新声音';
const GROUP_ACTIONS = [
  {key: 'rename', label: '改名', icon: 'edit'},
  {key: 'ungroup', label: '解散', icon: 'layers'},
];
const SOUND_HELP = '点播放键直接试听，点名字查看或编辑各个版本。\n\n整理与分组：\n· 手机：右滑多选建组 / 移出组 / 导出；长按条目上下拖拽进出分组；分组左滑改名或解散。\n· 电脑：Ctrl/⌘ 点击多选建组；按住拖拽排序；分组右键或点 ⋯ 改名或解散。';

export function soundsApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'sounds');
  let rows = [], missing = [], pack = null, epoch = 0, uploadFor = null, query = '', sourceFilter = '', activeTab = 'ambience', pickingMissing = false;
  let drawerOpen = false, playingKey = '', swipe = null, sort = null;
  const state = () => api.getState().sounds;
  const live = () => { try { return api.soundState?.() || null; } catch { return null; } };
  const elevenKey = () => !!api.keyStatus?.('eleven');

  function groupedByName(type) {
    const map = new Map();
    for (const r of rows) {
      if (r.type !== type) continue;
      if (!map.has(r.name)) map.set(r.name, []);
      map.get(r.name).push(r);
    }
    return map;
  }

  function filteredKeys(type) {
    const map = groupedByName(type);
    const out = [];
    for (const [name, list] of map) {
      if (query && !name.includes(query)) continue;
      if (sourceFilter && !list.some(r => r.source === sourceFilter)) continue;
      out.push(soundItemKey(type, name));
    }
    return out;
  }

  function currentTree() {
    const s = state(), keys = [...groupedByName(activeTab).keys()].map(n => soundItemKey(activeTab, n));
    return buildSoundTree(keys, activeTab, s.groups, s.groupOf, s.order);
  }

  function newGroupName() {
    const taken = new Set((state().groups || []).filter(g => g.type === activeTab).map(g => g.name));
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? '新建分组' : `新建分组 ${n}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  function commitTree(nextTree) {
    const s = state();
    const {groups, groupOf, order} = applySoundTree(nextTree, activeTab, s.groups, s.groupOf, s.order);
    api.saveSounds({groups, groupOf, order});
  }

  function soundRowHTML(key, map) {
    const sep = key.indexOf('|'), type = key.slice(0, sep), name = key.slice(sep + 1);
    const list = map.get(name);
    if (!list?.length) return '';
    const sources = [...new Set(list.map(r => SOUND_SOURCES[r.source]))];
    const beds = list.filter(r => r.layer !== 'dot').length, dots = list.filter(r => r.layer === 'dot').length;
    const layerText = type === 'ambience' ? (beds && dots ? '底子+点缀' : dots ? '点缀' : '底子') : '';
    const firstId = list[0].id;
    const isPlaying = playingKey === key;
    const inner = `<div class="sd-item-row">
      <button type="button" class="sd-play-btn${isPlaying ? ' sd-playing' : ''}" data-action="listen-name" data-sound-id="${esc(firstId)}" data-sound-key="${esc(key)}" aria-label="试听「${esc(name)}」">${icon(isPlaying ? 'wave' : 'play', true)}</button>
      <button type="button" class="sd-item-body" data-action="open-name" data-type="${esc(type)}" data-name="${esc(name)}">
        <span class="sd-item-text">
          <strong>${esc(name)}</strong>
          <span class="sd-item-meta">
            <span class="sd-badge">${list.length} 版</span>
            ${layerText ? `<span class="sd-badge">${layerText}</span>` : ''}
            <span>${esc(sources.join(' · '))}</span>
          </span>
        </span>
        ${icon('next')}
      </button>
    </div>`;
    // Per user preference (1.A): no left-swipe on individual sound rows; right-swipe selects & long-press drags.
    return swipeRow(key, inner, [], {label: name});
  }

  function rackRowsHTML() {
    const map = groupedByName(activeTab);
    if (!map.size) return '';
    if (query || sourceFilter) {
      const keys = filteredKeys(activeTab).sort((a, b) => a.localeCompare(b, 'zh'));
      return keys.length
        ? keys.map(k => soundRowHTML(k, map)).join('')
        : empty('没有找到匹配的声音', '换个关键词或清空来源筛选再看看。', 'search');
    }
    const tree = currentTree();
    return tree.map(entry => {
      if (entry.style) return soundRowHTML(entry.style, map);
      const g = entry.group;
      const head = `<div class="list-row style-group-row sd-group-row" aria-expanded="${g.open}">
        <span class="style-group-art">${icon('layers')}</span>
        <span><strong data-group-name>${esc(g.name)}</strong><small>${entry.styles.length} 个声音</small></span>
        <span class="style-group-chevron sd-group-chevron" aria-hidden="true">${icon('chevron')}</span>
      </div>`;
      const body = `<div class="style-group-body" data-group-body="${esc(g.id)}"${g.open ? '' : ' data-closed'}><div class="style-group-inner">${entry.styles.map(k => soundRowHTML(k, map)).join('')}</div></div>`;
      return swipeRow('g:' + g.id, head, GROUP_ACTIONS, {className: 'style-group', label: g.name}) + body;
    }).join('');
  }

  function paintRack() {
    const listEl = v.root.querySelector('[data-sound-list]');
    if (!listEl) return;
    listEl.innerHTML = rackRowsHTML();
  }

  function resolvePickedKeys(ids) {
    const tree = currentTree();
    return [...new Set(ids.flatMap(id => id.startsWith('g:') ? (tree.find(e => e.group?.id === id.slice(2))?.styles || []) : [id]))];
  }

  function mountRack() {
    const listEl = v.root.querySelector('[data-sound-list]');
    if (!listEl || !listEl.querySelector('.sw-row')) return;
    sort = layerSort({
      ctx,
      list: listEl,
      tree: currentTree,
      commit: commitTree,
      paint: paintRack,
      groupName: newGroupName,
      scroller: () => v.root,
    });
    swipe = mountSwipeList(listEl, {
      ctx,
      hint: '',
      mouseHint: '',
      sort: {start: (row, point, picked) => (query || sourceFilter) ? null : sort.lift(row, point, picked)},
      onTap: id => { if (id.startsWith('g:')) sort.toggle(id.slice(2)); },
      onAction: async (key, id) => {
        if (!id.startsWith('g:')) return;
        const gid = id.slice(2);
        if (key === 'rename') sort.rename(gid);
        else if (key === 'ungroup') {
          sort.arrange(currentTree().flatMap(e => e.group?.id === gid ? e.styles.map(style => ({style})) : [e]));
          ctx.notify('已解散分组（声音全部保留）');
        }
      },
      bulk: [
        {key: 'group', label: '建组', icon: 'layers'},
        {key: 'ungroup', label: '移出组', icon: 'swap'},
        {key: 'export', label: '导出', icon: 'download'},
      ],
      onBulk: async (key, ids) => {
        if (key === 'group') {
          if (query || sourceFilter) {
            query = ''; sourceFilter = '';
            const searchEl = v.root.querySelector('[data-sound-search]');
            if (searchEl) searchEl.value = '';
            for (const c of v.root.querySelectorAll('[data-sound-source]')) c.setAttribute('aria-pressed', String((c.dataset.soundSource || '') === ''));
          }
          const createdName = newGroupName();
          sort.makeGroup(ids);
          ctx.notify(`已建组「${createdName}」（左滑分组可改名或解散）`);
          return;
        }
        const picked = new Set(resolvePickedKeys(ids));
        if (!picked.size) return;
        if (key === 'ungroup') {
          const next = [];
          for (const e of currentTree()) {
            if (e.style) next.push(e);
            else {
              const stay = e.styles.filter(k => !picked.has(k));
              const out = e.styles.filter(k => picked.has(k));
              if (stay.length) next.push({group: e.group, styles: stay});
              for (const k of out) next.push({style: k});
            }
          }
          sort.arrange(next);
          ctx.notify('已移出分组');
          return;
        }
        if (key === 'export') {
          const pickedIds = rows.filter(r => r.source !== 'pack' && picked.has(soundItemKey(r.type, r.name))).map(r => r.id);
          if (!pickedIds.length) { ctx.notify('选中的都是自带声音，不需要导出'); return; }
          await download(pickedIds, `${picked.size}个声音`);
        }
      },
    });
  }

  async function render() {
    const ticket = ++epoch;
    const [all, gone, shipped] = await Promise.all([api.listSounds(), api.soundMissing(), api.packInfo?.().catch(() => null)]);
    if (v.disposed || ticket !== epoch) return;
    rows = all; missing = gone; pack = shipped;
    const ambMap = groupedByName('ambience'), sfxMap = groupedByName('sfx');
    if (activeTab === 'ambience' && !ambMap.size && sfxMap.size) activeTab = 'sfx';
    if (activeTab === 'sfx' && !sfxMap.size && ambMap.size) activeTab = 'ambience';

    const s = state(), now = live(), key = elevenKey();
    const vuBlock = vuHTML(s, now);
    const making = now?.making?.length ? `<p class="hint" data-sd-making role="status">正在生成：${now.making.map(esc).join('、')}……</p>` : '<p class="hint" data-sd-making role="status" hidden></p>';

    const percent = value => Math.round((value ?? 0) * 100);
    const fader = (keyName, badge, label, value) => `<div class="sd-fader-wrap"><div class="field sd-fader">
      <div class="sd-fader-head"><span class="sd-ch"><span class="sd-ch-badge">${badge}</span>${label}</span><output>${percent(value)}%</output></div>
      <input class="slider" type="range" min="0" max="100" step="5" value="${percent(value)}" data-volume="${keyName}" data-sound-volume="${keyName}" aria-label="${label}">
    </div><div class="sd-fader-ticks" aria-hidden="true"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div></div>`;

    const drawerNote = [
      s.enabled && s.tagMode === 'separate' ? '回复后单独出' : '',
      s.pack !== false ? '自带包已开' : '自带包已关',
      s.generate ? 'ElevenLabs 生成已开' : '仅用本地/自带',
    ].filter(Boolean).join(' · ');

    const allKeys = [...ambMap.keys()].map(n => soundItemKey('ambience', n)).concat([...sfxMap.keys()].map(n => soundItemKey('sfx', n)));
    const autoPreview = autoGroupBuiltInSounds(allKeys, s.groups, s.groupOf, s.order);

    const sourcesAvailable = new Set(rows.filter(r => r.type === activeTab).map(r => r.source));
    const filterChips = [['', '全部'], ['mine', '我传的'], ['eleven', 'ElevenLabs'], ['pack', '自带']].filter(([k]) => !k || sourcesAvailable.has(k));

    swipe?.dispose(); swipe = null; sort = null;
    v.draw(
      heading('音效', `${help(SOUND_HELP)}${btn('sound-tools', icon('more'), 'round-button', 'aria-label="导入、导出音效包"')}`, `Foley Deck · ${ambMap.size + sfxMap.size} 组声音`)
      + `<div class="sd-console">
          <div class="sd-console-top">
            <div class="sd-console-brand"><span class="sd-kicker">FOLEY MIXER</span></div>
            ${toggle('enabled', '正文音效', s.enabled, '打开后，剧情模型会在正文里写氛围音和音效的标签，插件按读的速度放出来；开着朗读时跟着台词走。标签发给模型前会去掉，旧楼层不占上下文；每次只多一段说明和声音名单。声音库是空的、也没开 ElevenLabs 生成时，什么都不加。')}
          </div>
          <div data-sd-vu-slot>${vuBlock}</div>
          ${s.enabled ? `<div class="sd-faders">
            ${fader('ambienceVolume', 'AMB', '氛围音音量', s.ambienceVolume)}
            ${fader('sfxVolume', 'SFX', '音效音量', s.sfxVolume)}
          </div>` : ''}
        </div>${making}`
      + `<details class="sd-drawer" data-sd-drawer${drawerOpen ? ' open' : ''}>
          <summary>控台设置与扩展源<small class="fold-note">${esc(drawerNote)}</small></summary>
          <div class="fold-body">
            ${s.enabled ? `${field('音效写入时机', select('tagMode', s.tagMode || 'inline', [['inline', '随正文一起写'], ['separate', '随回复后单独请求一起出']]), '随正文一起写：把音效规则加进正文请求，一次生成。\n\n随回复后单独请求一起出：正文模型不带音效规则，回复写完后再单独请求标注；若同时开了「回复后单独配音」「回复后单独配图」或「背景音乐单独出」，会合并进同一次请求，不多发。')}
              ${toggle('tapOnly', '只在点的时候放', s.tapOnly, '打开后，音效和氛围音都不再跟着读的速度、朗读或换聊天自己放，只有点正文里的 ♪ 才放；点氛围音的 ♪ 开始循环，再点一次停下。')}
              ${toggle('vary', '每次放得稍有不同', s.vary, '同一个声音每次稍微快一点或慢一点、轻一点或响一点；氛围音每次从不同的地方开始。听起来不像同一段录音反复放。')}` : ''}
            <div class="sd-subhead">ElevenLabs 生成</div>
            ${toggle('generate', '缺的声音让 ElevenLabs 做', s.generate, '剧情写了声音库里没有的声音时，模型会附一句英文描述，ElevenLabs 照着做出来存进声音库，下次直接用。会用掉 ElevenLabs 的额度。')}
            ${s.generate ? `${field('每个声音最多做几个版本', select('versions', s.versions, [1, 2, 3, 4, 5].map(n => [n, n + ' 个'])), '只有 ElevenLabs 做的声音会补新版本：不到这个数时，偶尔再做一个，以后轮流放，听不腻。你自己传的声音不会花额度。')}
              ${key ? '' : '<p class="hint">还没有填 ElevenLabs 的密钥：在引擎 App 的 ElevenLabs 里填好才能生成。</p>'}` : ''}
            ${pack?.count ? `<div class="sd-subhead">自带音效包</div>
              ${toggle('pack', `用自带的声音（${pack.names} 个名字）`, s.pack !== false, '插件里带了一套 Freesound 上的 CC0 声音（雨夜、海边、篝火、敲门、脚步、翻书……），直接从插件文件夹里放，不占浏览器的空间。关掉后剧情只用你自己的声音和 ElevenLabs 做的。')}
              ${pack.hidden ? `<div class="list-row static"><span><strong>拿掉了 ${pack.hidden} 个自带声音</strong><small>拿掉的只是不用了，随时能找回</small></span>${btn('pack-restore', '找回', 'secondary small')}</div>` : ''}` : ''}
          </div>
        </details>`
      + (missing.length ? groupTitle('缺的声音', `<small>${missing.length}</small>`) + `<div class="group">${missing.map(m => `<div class="list-row static sound-missing"><span><strong>${esc(m.name)}</strong><small>${KIND_NAMES[m.type]} · 想用过 ${m.count} 次${m.describe ? ' · ' + esc(m.describe) : ''}</small></span><span class="row-actions">${btn('missing-upload', icon('import'), 'icon-button', `data-type="${esc(m.type)}" data-name="${esc(m.name)}" aria-label="上传「${esc(m.name)}」"`)}${key ? btn('missing-make', icon('star'), 'icon-button', `data-type="${esc(m.type)}" data-name="${esc(m.name)}" data-describe="${esc(m.describe)}" aria-label="让 ElevenLabs 做「${esc(m.name)}」"`) : ''}${btn('missing-dismiss', icon('close'), 'icon-button', `data-type="${esc(m.type)}" data-name="${esc(m.name)}" aria-label="不要「${esc(m.name)}」"`)}</span></div>`).join('')}</div>` : '')
      + `<div class="sd-rack-head">
          <div class="sd-tabs" role="tablist" aria-label="声音轨分类">
            <button type="button" class="sd-tab" data-sound-tab="ambience" aria-pressed="${activeTab === 'ambience'}">氛围音<small>${ambMap.size}</small></button>
            <button type="button" class="sd-tab" data-sound-tab="sfx" aria-pressed="${activeTab === 'sfx'}">音效<small>${sfxMap.size}</small></button>
          </div>
          <div class="sd-tools-row">
            <label class="primary file-button">${icon('add')}添加声音<input type="file" data-sound-file multiple accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.opus,.webm" aria-label="选择声音文件"></label>
            ${key ? btn('make-new', icon('star') + 'AI 生成', 'secondary') : ''}
            ${autoPreview.addedCount > 0 ? `<button type="button" class="sd-auto-btn" data-action="auto-group">${icon('layers')}<span>按场景归类 · ${autoPreview.addedCount}</span></button>` : ''}
          </div>
          ${rows.length ? `<div class="sd-search-row">
            <input class="search sound-search" data-sound-search data-param="sound-search" type="search" placeholder="找声音（按名字）" value="${esc(query)}" aria-label="找声音">
            ${filterChips.length > 2 ? `<div class="sd-filters" role="group" aria-label="按来源筛选">${filterChips.map(([k, label]) => `<button type="button" class="sd-chip" data-sound-source="${k}" aria-pressed="${sourceFilter === k}">${label}</button>`).join('')}</div>` : ''}
          </div>` : ''}
        </div>`
      + (rows.length
        ? (groupedByName(activeTab).size
          ? `<div class="group style-list sd-rack-list" data-sound-list>${rackRowsHTML()}</div>`
          : empty(`还没有${KIND_NAMES[activeTab]}`, '点上方「添加声音」上传，或切到另一轨查看。', 'music'))
        : empty('声音库还是空的', '添加自己的声音文件（雨声、敲门声……起好名字），或者打开 ElevenLabs 生成。名字就是剧情里写的名字，同一个名字可以放好几个版本。', 'music'))
    );
    lockSliders(v.root, ctx.win);
    mountRack();
  }

  // ---------- One name: its versions ----------
  function openName(type, name) {
    const list = rows.filter(r => r.type === type && r.name === name);
    if (!list.length) return render();
    const own = list.filter(r => r.source !== 'pack');
    const about = '这是自带的声音：剧情里写这个名字就会放。不喜欢哪个版本可以拿掉，也可以自己再加一个版本。\n\n'
      + '氛围音的底子一直循环（雨声、海浪），点缀偶尔在左边或右边响一下（雷声、鸟叫）。轻重：剧情写了「名字|轻」或「名字|重」时，先挑对应的版本，没有就挑不分轻重的。\n\n'
      + '点一个版本试听；左滑拿掉或删除；右滑多选。';
    const d = ctx.dialog(name, `${own.length ? `${field('名字', input('name', name, 'text', 'maxlength="20"'), '剧情里写的就是这个名字。改了以后，你自己的和 ElevenLabs 做的版本一起改名（自带的不变）。')}
      <div class="actions">${btn('rename', '改名', 'secondary')}</div>` : ''}
      ${groupTitle('版本', `${help(about)}<small>${list.length}</small>`)}
      <div class="group" data-version-list>${list.map(r => swipeRow(r.id, `<div class="sound-version" data-id="${esc(r.id)}">
        <div class="sound-version-head"><span class="disc play" aria-hidden="true">${icon('play')}</span><span><strong>${esc(SOUND_SOURCES[r.source])}${r.layer === 'dot' ? ' · 点缀' : ''}</strong><small>${r.seconds ? r.seconds + ' 秒 · ' : ''}${size(r.size)}${r.describe ? ' · ' + esc(r.describe) : ''}${r.credit ? ' · ' + esc(r.credit) : ''}</small></span></div>
        ${r.source === 'pack' ? '' : `<div class="sound-version-fields">${select('kind', kindValue(r), KINDS, `data-id="${esc(r.id)}" aria-label="种类"`)}${select('strength', r.strength, STRENGTH_CHOICES, `data-id="${esc(r.id)}" aria-label="轻重"`)}</div>`}</div>`,
        [{key: 'delete', label: r.source === 'pack' ? '拿掉' : '删除', icon: 'trash', danger: true}], {label: SOUND_SOURCES[r.source]})).join('')}</div>
      <div class="actions"><label class="secondary file-button">${icon('add')}再加一个版本<input type="file" data-version-file multiple accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.opus,.webm" aria-label="选择声音文件"></label>${own.length ? btn('export-name', icon('download') + '导出', 'secondary') : ''}</div>`);
    const drop = async ids => {
      const packOnly = ids.every(id => id.startsWith('pack:'));
      if (!await ctx.confirm(ids.length > 1 ? `去掉这 ${ids.length} 个版本？` : packOnly ? '不用这个自带的版本？' : '删除这个版本？', packOnly ? '以后可以在「控台设置 → 自带音效包」里找回。' : '')) return;
      await api.deleteSounds(ids);
      if (list.length <= ids.length) close(); else { d.close(); await render(); openName(type, name); }
    };
    const verSwipe = mountSwipeList(d.body.querySelector('[data-version-list]'), {ctx,
      onTap: async id => { try { const on = await api.soundListen?.(id); if (on === undefined) ctx.notify('在酒馆里打开小手机才能试听'); } catch (error) { ctx.notify(error.message || '这个声音暂时放不出来'); } },
      onAction: (key, id) => { if (key === 'delete') drop([id]).catch(error => ctx.notify(error.message, {error: true})); },
      bulk: [{key: 'delete', label: '去掉', icon: 'trash', danger: true}], onBulk: (key, ids) => drop(ids)});
    d.onClose(() => verSwipe.dispose());
    const close = () => { d.close(); render(); };
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      e.preventDefault();
      (async () => {
        switch (b.dataset.action) {
          case 'rename': {
            const next = soundName(d.body.querySelector('[data-field=name]').value);
            if (!next) throw Error('给声音起个名字');
            for (const r of own) await api.updateSound(r.id, {name: next});
            ctx.notify(`改成了「${next}」`); close(); break;
          }
          case 'export-name': await download(own.map(r => r.id), name); break;
        }
      })().catch(error => ctx.notify(error.message, {error: true}));
    });
    d.body.addEventListener('change', e => {
      const el = e.target;
      (async () => {
        if (el.matches('[data-version-file]')) { const files = [...el.files]; el.value = ''; if (files.length) { d.close(); addFiles(files, {name, type, layer: list[0].layer}); } return; }
        if (!['kind', 'strength'].includes(el.dataset.field)) return;
        if (el.dataset.field === 'kind') await api.updateSound(el.dataset.id, kindPatch(el.value));
        if (el.dataset.field === 'strength') await api.updateSound(el.dataset.id, {strength: el.value});
        const rest = rows.filter(r => r.id !== el.dataset.id);
        rows = [...rest, ...(await api.listSounds()).filter(r => r.id === el.dataset.id)];
        ctx.notify('已保存');
      })().catch(error => ctx.notify(error.message, {error: true}));
    });
  }

  // ---------- Adding files ----------
  function addFiles(files, preset = null) {
    const kind = preset ? kindValue({type: preset.type, layer: preset.layer}) : (rows.length && activeTab === 'ambience' ? 'ambience|bed' : 'sfx');
    const d = ctx.dialog(preset ? `给「${preset.name}」加版本` : '添加声音', `<p class="help-copy">名字就是剧情里写的名字（雨夜、敲门、脚步……）。同一个名字的几个文件是同一个声音的不同版本，会轮流放。氛围音的底子一直循环，点缀偶尔响一下。</p>
      <div class="group">${files.map((f, i) => `<div class="sound-version" data-i="${i}"><div class="sound-version-head"><span><strong>${esc(f.name)}</strong><small>${size(f.size)}</small></span></div>
        <div class="sound-version-fields">${input('name', preset?.name || baseName(f), 'text', `maxlength="20" data-i="${i}" aria-label="名字"`)}${select('kind', kind, KINDS, `data-i="${i}" aria-label="种类"`)}${select('strength', '', STRENGTH_CHOICES, `data-i="${i}" aria-label="轻重"`)}</div></div>`).join('')}</div>
      <div class="actions">${btn('keep-files', '保存', 'primary')}</div>`);
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action="keep-files"]')) return;
      e.preventDefault();
      const b = e.target.closest('button');
      v.busy(b, async () => {
        const value = (i, f) => d.body.querySelector(`[data-field="${f}"][data-i="${i}"]`).value;
        const list = files.map((file, i) => ({name: soundName(value(i, 'name')), ...kindPatch(value(i, 'kind')), strength: value(i, 'strength'), source: 'mine', blob: file}));
        if (list.some(x => !x.name)) throw Error('每个声音都要有名字');
        await api.addSounds(list);
        d.close(); await render();
        ctx.notify(`加好了 ${list.length} 个声音`);
      }).catch(error => ctx.notify(error.message, {error: true}));
    });
  }

  function makeSheet({type = activeTab, name = '', describe = ''} = {}) {
    sfxMakeSheet(ctx, {type, name, describe, onClose: () => { render().catch(() => {}); }});
  }

  async function download(ids, name) {
    const blob = await api.exportSounds(ids, name);
    ctx.notify('已下载 ' + await saveFile(ctx.doc, blob, (name ? name + ' ' : '') + '音效包.json'));
  }

  function tools() {
    const d = ctx.dialog('音效包', `<p class="help-copy">音效包是一个文件，里面是声音和它们的名字、种类、轻重。可以导出给别人，也可以导入别人分享的。</p>
      <div class="actions"><label class="secondary file-button">${icon('import')}导入音效包<input type="file" data-pack-file accept=".json,application/json" aria-label="选择音效包"></label>${btn('export-all', icon('download') + '导出全部', 'secondary', rows.length ? '' : 'disabled')}</div>
      ${rows.length ? `<div class="actions">${btn('clear-all', icon('trash') + '清空声音库', 'danger')}</div>` : ''}`);
    d.body.addEventListener('change', e => {
      if (!e.target.matches('[data-pack-file]')) return;
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      api.importSounds(file).then(async r => { d.close(); await render(); ctx.notify(`导入了 ${r.added} 个声音${r.skipped ? `（${r.skipped} 个已经有了）` : ''}`); }).catch(error => ctx.notify(error.message, {error: true}));
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      e.preventDefault();
      (async () => {
        if (b.dataset.action === 'export-all') await download(null, '');
        if (b.dataset.action === 'clear-all') {
          if (!await ctx.confirm('清空声音库？', `${rows.length} 个声音都会删除。可以先导出备份。`)) return;
          await api.deleteSounds(rows.map(r => r.id)); d.close(); await render(); ctx.notify('声音库已清空');
        }
      })().catch(error => ctx.notify(error.message, {error: true}));
    });
  }

  v.refresh = () => render();
  v.root.addEventListener('toggle', e => {
    if (e.target?.matches?.('[data-sd-drawer]')) drawerOpen = e.target.open;
  }, true);
  v.on('change', '[data-field]', async el => {
    if (el.closest('.sheet')) return;
    const key = el.dataset.field, value = el.type === 'checkbox' ? el.checked : el.value;
    if (!['enabled', 'tagMode', 'vary', 'tapOnly', 'generate', 'versions', 'pack'].includes(key)) return;
    api.saveSounds({[key]: key === 'versions' ? Number(value) : value});
    if (key === 'enabled' && value) ctx.notify('音效开了：之后的回复里会有氛围音和音效');
    if (key === 'tagMode') ctx.notify(value === 'separate' ? '已设为回复后单独请求标注音效（可与配音/BGM合并一次出）' : '已设为随正文一起写音效');
    if (['vary', 'tapOnly', 'versions'].includes(key)) return;
    await render();
  });
  v.on('input', '[data-sound-search]', el => { query = el.value.trim(); swipe?.done(); paintRack(); });
  v.on('click', '[data-sound-tab]', el => {
    const next = el.dataset.soundTab === 'ambience' ? 'ambience' : 'sfx';
    if (next === activeTab) return;
    activeTab = next;
    sourceFilter = '';
    render();
  });
  v.on('click', '[data-sound-source]', el => {
    sourceFilter = el.dataset.soundSource || '';
    for (const c of v.root.querySelectorAll('[data-sound-source]')) c.setAttribute('aria-pressed', String((c.dataset.soundSource || '') === sourceFilter));
    swipe?.done();
    paintRack();
  });
  v.on('input', '[data-volume]', el => { const out = el.closest('.field')?.querySelector('output'); if (out) out.textContent = el.value + '%'; });
  v.on('change', '[data-volume]', el => { api.saveSounds({[el.dataset.volume]: Number(el.value) / 100}); });
  v.on('click', '[data-sound-file]', () => { if (!pickingMissing) uploadFor = null; });
  v.on('change', '[data-sound-file]', el => { const files = [...el.files]; el.value = ''; if (!files.length) return; const preset = uploadFor; uploadFor = null; addFiles(files, preset); });
  v.on('click', '[data-action]', async (el, ev) => {
    switch (el.dataset.action) {
      case 'listen-name': {
        ev?.stopPropagation?.();
        const id = el.dataset.soundId, key = el.dataset.soundKey;
        try {
          const on = await api.soundListen?.(id);
          if (on === undefined) { ctx.notify('在酒馆里打开小手机才能试听'); return; }
          playingKey = on ? key : '';
          for (const b of v.root.querySelectorAll('[data-action=listen-name]')) {
            const active = playingKey && b.dataset.soundKey === playingKey;
            b.classList.toggle('sd-playing', !!active);
            b.innerHTML = icon(active ? 'wave' : 'play', true);
          }
        } catch (error) { ctx.notify(error.message || '这个声音暂时放不出来'); }
        break;
      }
      case 'open-name': openName(el.dataset.type, el.dataset.name); break;
      case 'auto-group': {
        const s = state();
        const ambKeys = [...groupedByName('ambience').keys()].map(n => soundItemKey('ambience', n));
        const sfxKeys = [...groupedByName('sfx').keys()].map(n => soundItemKey('sfx', n));
        const next = autoGroupBuiltInSounds([...ambKeys, ...sfxKeys], s.groups, s.groupOf, s.order);
        if (!next.addedCount) { ctx.notify('内置声音已经全部归好组了'); break; }
        api.saveSounds({groups: next.groups, groupOf: next.groupOf, order: next.order});
        await render();
        ctx.notify(`已把 ${next.addedCount} 个内置声音精准归入 ${next.createdGroups || '对应'} 场景分组（自定义声音保持原位）`);
        break;
      }
      case 'stop-ambience': api.soundStopAmbience?.(); await render(); break;
      case 'pack-restore': api.saveSounds({packHidden: []}); await render(); ctx.notify('自带的声音都找回来了'); break;
      case 'sound-tools': tools(); break;
      case 'make-new': makeSheet({type: rows.length ? activeTab : 'sfx'}); break;
      case 'missing-make': makeSheet({type: el.dataset.type, name: el.dataset.name, describe: el.dataset.describe}); break;
      case 'missing-dismiss': await api.dismissMissing(el.dataset.type, el.dataset.name); await render(); break;
      case 'missing-upload': {
        uploadFor = {name: el.dataset.name, type: el.dataset.type, layer: el.dataset.type === 'ambience' ? 'bed' : ''};
        pickingMissing = true;
        try { v.root.querySelector('[data-sound-file]')?.click(); } finally { pickingMissing = false; }
        break;
      }
    }
  });
  function vuHTML(s, now) {
    const vuMode = now?.ambience ? 'sd-live' : now?.waiting ? 'sd-wait' : '';
    const vuTag = now?.ambience ? 'ON AIR · LOOPING' : now?.waiting ? 'WAITING · TAP PAGE' : 'STANDBY · READY';
    const vuTitle = now?.ambience || now?.waiting || (s.enabled ? '当前无氛围音循环' : '正文音效未开启');
    const vuSub = now?.ambience ? '氛围底子正在播放' : now?.waiting ? '轻点酒馆页面以唤醒声音' : (s.enabled ? '剧情出现氛围标签后将自动点亮' : '打开右上开关即可随剧情触发音效');
    return `<div class="sd-vu ${vuMode}">
      <div class="sd-vu-main">
        <span class="sd-led" aria-hidden="true"></span>
        <span class="sd-vu-text"><span class="sd-vu-tag">${vuTag}</span><strong>${esc(vuTitle)}</strong><small>${esc(vuSub)}</small></span>
      </div>
      <span class="sd-vu-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
      ${now?.ambience ? `<button type="button" class="sd-vu-stop" data-action="stop-ambience">${icon('stop', true)}停</button>` : ''}
    </div>`;
  }
  function updateVu() {
    const slot = v.root.querySelector('[data-sd-vu-slot]');
    if (!slot) return false;
    const now = live();
    slot.innerHTML = vuHTML(state(), now);
    const makeEl = v.root.querySelector('[data-sd-making]');
    if (makeEl) {
      makeEl.hidden = !now?.making?.length;
      makeEl.textContent = now?.making?.length ? `正在生成：${now.making.join('、')}……` : '';
    }
    return true;
  }
  const off = api.subscribe?.(event => {
    if (!ctx.visible('sounds')) return;
    if (event.type === 'sound-state') { if (!updateVu()) render(); return; }
    if (event.type === 'sounds') {
      const listEl = v.root.querySelector('[data-sound-list]');
      if (swipe?.chosen?.length || listEl?.classList.contains('sorting')) return;
      render();
    }
  });
  const dispose = v.dispose;
  v.dispose = () => { swipe?.dispose(); swipe = null; sort = null; off?.(); dispose(); };
  render().catch(error => ctx.notify(error.message, {error: true}));
  return v;
}

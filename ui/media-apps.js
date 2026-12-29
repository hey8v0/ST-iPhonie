import {createView, esc, engines, btn, heading, empty, size, field, input, textArea, groupTitle, avatar, help, copyText} from './common.js';
import {icon, wave, halo} from './icons.js';
import {swipeRow, mountSwipeList} from './swipe-list.js';
import {rowWindow} from './row-window.js';
import {saveFile, zipFiles} from '../download.js';
import {decodeMono, joinClips, encodeWav, JOIN_RATE} from '../core/audio-join.js';
import {remindLabel} from '../core/remind.js';

const NOTE_COLORS = ['#fff4b0', '#ffd9e6', '#d9ecff', '#e3f5d9', '#efe0ff', '#ffe6cc'];
const hash = text => [...String(text)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
/** Saves the audio or picture a backend call returns ({blob, name}) and says under which name. */
const saveAs = async (ctx, file) => { const {blob, name} = await file; ctx.notify('已下载 ' + await saveFile(ctx.doc, blob, name)); };
// One formatter for every row: making one costs far more than using it.
const DAY = new Intl.DateTimeFormat('zh-CN', {month: 'numeric', day: 'numeric'});
const dateLabel = time => { const d = new Date(time); return Number.isNaN(d.getTime()) ? '' : DAY.format(d); };

export function libraryApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'library');
  let tab = 'favorites', role = '', epoch = 0, swipe = null, preview = null, playing = '', previewTicket = 0;
  const favoriteRow = r => swipeRow(r.id, `<div class="audio-row" data-engine="${esc(r.engine)}"><span class="disc play">${icon('play', true)}</span><div><p>“${esc(r.translation || r.text)}”</p><small>${esc(r.role)} · ${engines[r.engine] || r.engine} · ${size(r.size)} · ${dateLabel(r.createdAt)}</small></div></div>`,
    [{key: 'download', label: '下载', icon: 'download'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}], {label: r.translation || r.text});
  const cachedRow = r => { const line = r.metadata?.line || {}; return swipeRow(r.key, `<div class="audio-row${playing === r.key ? ' playing' : ''}" data-engine="${esc(r.metadata?.route?.engine || 'none')}"><span class="disc">${icon('wave')}</span><div><p>${esc(line.translation ? '“' + line.translation + '”' : '早期缓存的音频')}</p><small>${esc(line.role || '未知角色')} · ${size(r.bytes)}</small></div></div>`,
    [{key: 'download', label: '下载', icon: 'download'}, {key: 'favorite', label: '收藏', icon: 'heart'}, {key: 'delete', label: '清理', icon: 'trash', danger: true}], {label: line.translation || ''}); };
  // Thousands of lines are nothing unusual here: the cache keeps every line ever heard.
  const list = rowWindow({win: ctx.win, id: r => r.id ?? r.key, row: r => r.id ? favoriteRow(r) : cachedRow(r)});
  const stopPreview = () => { ++previewTicket; if (preview) { preview.pause(); ctx.win.URL.revokeObjectURL(preview.src); } preview = null; playing = ''; v.root.querySelectorAll('.audio-row.playing').forEach(r => r.classList.remove('playing')); };
  v.leave = stopPreview;
  const dispose = v.dispose;
  v.dispose = () => { stopPreview(); swipe?.dispose(); list.stop(); dispose(); };
  /** A cached line heard here (tap again to stop). */
  async function listen(key) {
    const was = playing;
    stopPreview();
    if (was === key) return;
    const ticket = previewTicket;
    playing = key;
    let blob;
    try { ({blob} = await api.audioFile({key})); }
    catch (error) { if (ticket !== previewTicket || v.disposed) return; stopPreview(); throw error; }
    if (ticket !== previewTicket || v.disposed) return;
    const mine = new ctx.win.Audio(ctx.win.URL.createObjectURL(blob));
    preview = mine;
    v.root.querySelector(`.sw-row[data-swipe="${CSS.escape(key)}"] .audio-row`)?.classList.add('playing');
    mine.addEventListener('ended', () => { if (preview === mine) stopPreview(); });
    try { await mine.play(); } catch (error) { if (preview !== mine) return; stopPreview(); throw error; }
  }
  async function render() {
    const ticket = ++epoch;
    const [rows, cache, library] = await Promise.all([tab === 'favorites' ? api.listFavorites() : api.listAudio(), api.cacheStats(), api.libraryStats().catch(() => null)]);
    if (v.disposed || ticket !== epoch) return;
    const roleOf = r => r.role || r.metadata?.line?.role || '';
    const roles = [...new Set(rows.map(roleOf).filter(Boolean))];
    const shown = rows.filter(r => !role || roleOf(r) === role);
    const tabs = `<div class="segmented"><button data-action="tab" data-tab="favorites" aria-pressed="${tab === 'favorites'}">收藏</button><button data-action="tab" data-tab="cache" aria-pressed="${tab === 'cache'}">缓存</button></div>`;
    const filters = roles.length ? `<div class="filter-row"><button data-action="role" data-role="" aria-pressed="${!role}">全部</button>${roles.map(r => `<button data-action="role" data-role="${esc(r)}" aria-pressed="${role === r}">${esc(r)}</button>`).join('')}</div>` : '';
    let body;
    if (tab === 'favorites') {
      body = shown.length
        ? `<div class="group" data-audio-list>${list.html(shown)}</div>`
        : empty('把喜欢的对白留在这里', '在听取里点爱心，就能把生成过的台词收藏起来。', 'heart');
    } else {
      // One bar for the whole room (本地资料's and the cache's together): 收藏与资料 then the cache.
      const room = (library?.limit || 0) + (cache.limit || 0), fav = room && library ? Math.min(100, library.bytes / room * 100) : 0, used = room ? Math.min(100 - fav, cache.bytes / room * 100) : 0;
      body = `<div class="group pad"><strong>本机音频</strong><div class="storage-meter"><i style="width:${fav}%;background:var(--pink)"></i><i style="width:${used}%;background:var(--accent)"></i></div>
          <div class="legend"><span style="--c:var(--pink)">收藏与资料 ${library ? size(library.bytes) : '无法读取'}</span><span style="--c:var(--accent)">缓存 ${cache.available ? cache.count + ' 段 · ' + size(cache.bytes) : '不可用'}</span></div></div>`
        + (shown.length
          ? `<div class="group" data-audio-list>${list.html(shown)}</div>`
          : empty('还没有音频缓存', '点聊天里的声波生成过的台词会暂存在这里。'))
        + `<div class="actions">${btn('clear-cache', icon('trash') + '清理全部缓存', 'danger')}</div><p class="hint">收藏和缓存分开保存，清理缓存不会删掉收藏。</p>`;
    }
    swipe?.dispose(); swipe = null;
    v.draw(heading('音频收藏', '', 'Voice Library') + tabs + filters + body);
    const box = v.root.querySelector('[data-audio-list]');
    const acts = tab === 'favorites' ? '下载、删除' : '下载、收藏、清理';
    if (box) list.mount(box, v.root); else list.stop();
    if (box) swipe = mountSwipeList(box, {ctx, hint: `点一下播放；左滑：${acts}；右滑：多选`, mouseHint: `点一下播放；右键或 ⋯：${acts}；按住 Ctrl 点：多选`, ids: () => shown.map(r => r.id ?? r.key),
      onTap: id => (tab === 'favorites' ? api.playFavorite(id) : listen(id)).catch(error => ctx.notify(error.message, {error: true})),
      onAction: (key, id) => act(key, [id]).catch(error => ctx.notify(error.message, {error: true})),
      bulk: tab === 'favorites' ? [{key: 'download', label: '下载', icon: 'download'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}]
        : [{key: 'favorite', label: '收藏', icon: 'heart'}, {key: 'download', label: '下载', icon: 'download'}, {key: 'delete', label: '清理', icon: 'trash', danger: true}],
      onBulk: (key, ids) => act(key, ids)});
  }
  /** One line or several: downloaded (several in one zip), kept in 收藏, or deleted. */
  async function act(key, ids) {
    const ref = id => tab === 'favorites' ? {favorite: id} : {key: id};
    if (key === 'download') {
      if (ids.length === 1) return saveAs(ctx, api.audioFile(ref(ids[0])));
      const files = [];
      for (const id of ids) { const {blob, name} = await api.audioFile(ref(id)); files.push({name, blob}); }
      ctx.notify('已下载 ' + await saveFile(ctx.doc, await zipFiles(files), `音频收藏-${ids.length}段.zip`));
      return;
    }
    if (key === 'favorite') { for (const id of ids) await api.favoriteAudio(id); ctx.notify(ids.length > 1 ? `收藏了 ${ids.length} 段` : '已加入收藏'); return; }
    if (key === 'delete') {
      const what = tab === 'favorites' ? '收藏' : '缓存';
      if (!await ctx.confirm(ids.length > 1 ? `删除这 ${ids.length} 段${what}？` : `删除这段${what}？`)) return;
      if (ids.includes(playing)) stopPreview();
      for (const id of ids) await (tab === 'favorites' ? api.deleteFavorite(id) : api.deleteAudio(id));
      await render();
    }
  }
  v.refresh = render;
  v.on('click', '[data-action]', async el => {
    switch (el.dataset.action) {
      case 'tab': stopPreview(); tab = el.dataset.tab; role = ''; await render(); break;
      case 'role': role = el.dataset.role; await render(); break;
      case 'clear-cache':
        if (await ctx.confirm('清理语音缓存？', '正在播放的音频会停止，收藏和其他资料会保留。')) { stopPreview(); await v.busy(el, () => api.clearCache()); await render(); ctx.notify('语音缓存已清理'); }
        break;
    }
  });
  render().catch(e => ctx.notify(e.message));
  return v;
}

const NOTE_TIME = new Intl.DateTimeFormat('zh-CN', {year:'numeric', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'});
const noteTime = value => {
  if (value == null || value === '') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : NOTE_TIME.format(date);
};
const CLIP_TAPES = [
  ['rgba(232,168,124,.50)', '#d98a5b'],
  ['rgba(143,188,159,.48)', '#6fa384'],
  ['rgba(154,179,219,.48)', '#6f92c7'],
  ['rgba(224,158,176,.48)', '#cf7c95'],
  ['rgba(196,174,224,.48)', '#9c7fc4'],
];
const CLIP_ROTS = ['-4.5deg', '3.5deg', '-2.2deg', '5deg', '-3.2deg'];
const clipStyle = id => {
  const h = hash(id || 'clip');
  const [tape, edge] = CLIP_TAPES[h % CLIP_TAPES.length];
  return `--clip-tape:${tape};--clip-edge:${edge};--tape-rot:${CLIP_ROTS[h % CLIP_ROTS.length]}`;
};
const excerptMatches = (note, needle) => {
  if (!needle) return true;
  const s = note.source || {};
  const hay = `${note.text || ''} ${s.character || ''} ${s.chat || ''} 第${s.messageId ?? ''}楼 f.${s.messageId ?? ''}`.toLowerCase();
  return hay.includes(needle);
};
function excerptGroups(rows, {query = '', collapsed = new Set()} = {}) {
  const needle = query.trim().toLowerCase();
  const filtered = needle ? rows.filter(n => excerptMatches(n, needle)) : rows;
  if (!filtered.length) {
    return needle ? empty('没有找到匹配的收录', '换个关键词试试，或清空搜索查看全部剪报。', 'search') : '';
  }
  const groups = new Map();
  for (const note of filtered) {
    const {character, characterId} = note.source;
    const key = String(characterId || character || 'unknown');
    if (!groups.has(key)) groups.set(key, {key, character, notes: []});
    groups.get(key).notes.push(note);
  }
  return [...groups.values()].map(({key, character, notes}) => {
    const open = needle ? true : !collapsed.has(key);
    return `<button type="button" class="note-clip-head" data-action="toggle-excerpt-group" data-group="${esc(key)}" aria-expanded="${open}">
        <span class="note-clip-head-ico" aria-hidden="true">${icon('bookmark')}</span>
        <span class="note-clip-head-text"><strong>${esc(character || '未知角色')}</strong><span class="note-clip-head-count">${notes.length} 段</span></span>
        <span class="note-clip-chevron" aria-hidden="true">${icon('chevron')}</span>
      </button>`
      + `<div class="note-excerpts"${open ? '' : ' hidden'}>${notes.map(note => {
        const floor = note.source?.messageId;
        const floorBadge = Number.isInteger(Number(floor)) ? `<span class="note-clip-floor">#${floor}楼</span>` : '';
        return `<button type="button" class="note-excerpt" style="${clipStyle(note.id)}" data-action="open-excerpt" data-id="${esc(note.id)}">
          <span>${esc(note.text)}</span>
          <small class="note-clip-foot"><span class="note-clip-origin">${floorBadge}<span class="note-clip-chat">${esc(note.source.chat || '未命名聊天')}</span></span><span class="note-clip-date">${esc(noteTime(note.createdAt))}</span></small>
        </button>`;
      }).join('')}</div>`;
  }).join('');
}
export function notesApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'notes'), drafts = new Map(), bases = new Map();
  let current = null, epoch = 0, tab = 'notes', rows = [], excerptQuery = '';
  const collapsedGroups = new Set();
  v.pagePath = () => current ? ['note'] : [];
  const color = id => NOTE_COLORS[hash(id || 'new') % NOTE_COLORS.length];
  // 备忘录 × 聊天 (0.9.35): a note a contact wrote down for the user, reminded at its time.
  // On a card only when (it is narrow); on the note itself who wrote it down too.
  const remindHTML = (n, full = false) => n.remind ? `<em class="note-remind${n.remind.done ? ' done' : ''}">${icon('clock')}${n.remind.done && !full ? '已提醒' : esc(remindLabel(n.remind.at))}${full && n.remind.from ? ' · ' + esc(n.remind.from) + '提醒' : ''}${full && n.remind.done ? ' · 已提醒' : ''}</em>` : '';
  function patchExcerptResults() {
    const box = v.root.querySelector('[data-excerpt-results]');
    if (!box) return;
    const excerpts = rows.filter(n => n.source);
    box.innerHTML = excerptGroups(excerpts, {query: excerptQuery, collapsed: collapsedGroups});
    const clearBtn = v.root.querySelector('[data-action="clear-excerpt-search"]');
    if (clearBtn) clearBtn.hidden = !excerptQuery;
    const totalEl = v.root.querySelector('[data-excerpt-total]');
    if (totalEl) {
      const needle = excerptQuery.trim().toLowerCase();
      const shown = needle ? excerpts.filter(n => excerptMatches(n, needle)).length : excerpts.length;
      totalEl.textContent = needle ? `${shown}/${excerpts.length}` : `${excerpts.length} 条`;
    }
  }
  async function render() {
    const ticket = ++epoch;
    if (current?.source) {
      const {source, text, createdAt} = current;
      const sent = noteTime(source.sentAt);
      const floorText = Number.isInteger(Number(source.messageId)) ? `F.${String(source.messageId).padStart(3, '0')}` : 'CLIP';
      v.draw(heading('收录', '', 'Excerpt') + `<article class="note-excerpt-detail" style="${clipStyle(current.id)}">
        <div class="note-clip-detail-bar"><span class="note-clip-eyebrow">EXCERPT · 珍藏剪报</span><span class="note-clip-floor">${esc(floorText)}</span></div>
        <blockquote>${esc(text)}</blockquote>
        <dl><div><dt>角色</dt><dd>${esc(source.character || '未知角色')}</dd></div>
        <div><dt>聊天</dt><dd>${esc(source.chat)} · 第 ${source.messageId} 楼</dd></div>
        ${sent ? `<div><dt>原消息时间</dt><dd>${esc(sent)}</dd></div>` : ''}
        <div><dt>收录时间</dt><dd>${esc(noteTime(createdAt))}</dd></div></dl></article>
        <div class="actions note-excerpt-actions">${btn('copy-excerpt', icon('copy') + '复制摘录', 'primary')}${btn('delete-note', icon('trash') + '删除收录', 'danger')}</div>`);
      return;
    }
    if (current) {
      v.draw(heading(current.id ? '备忘录' : '新备忘录', '', 'Memo')
        + remindHTML(current, true) + `<div class="note-paper" style="--nc:${color(current.id)}">${field('标题', input('title', current.title, 'text', 'maxlength="200" placeholder="标题"'))}${field('正文', textArea('text', current.text, 'rows="12" placeholder="写点什么…"'))}</div>
          <div class="savebar"><span class="save-state" data-save-state>草稿</span>${btn('save-note', '保存', 'primary')}</div>
          ${current.id ? `<div class="actions">${btn('delete-note', icon('trash') + '删除备忘录', 'danger')}</div>` : ''}`);
      return;
    }
    const listed = await api.listNotes();
    if (v.disposed || ticket !== epoch) return;
    rows = listed;
    const excerpts = rows.filter(n => n.source), notes = rows.filter(n => !n.source);
    const tabs = `<div class="segmented note-tabs" data-no-segment-motion role="group" aria-label="备忘录分类">${[['notes', '备忘'], ['excerpts', '收录']].map(([key, label]) =>
      btn('note-tab', label, '', `data-tab="${key}" aria-pressed="${key === tab}"`)).join('')}</div>`;
    const add = btn('add-note', icon('add'), 'round-button', 'aria-label="新增备忘录"');
    const collectOn = api.getState().general?.selectionCollect !== false;
    const collectToggle = btn('toggle-selection-collect', `${icon('bookmark')}<span>划句收录</span><span class="note-collect-pill" aria-hidden="true">${collectOn ? '开' : '关'}</span>`, 'chip-button note-collect-toggle', `role="switch" aria-checked="${collectOn}" aria-label="划选正文收录：当前已${collectOn ? '开启' : '关闭'}"`);
    const needle = excerptQuery.trim().toLowerCase();
    const shownCount = needle ? excerpts.filter(n => excerptMatches(n, needle)).length : excerpts.length;
    const excerptView = excerpts.length
      ? `<div class="note-clip-toolbar">
          <label class="note-clip-search">${icon('search')}<input type="search" data-excerpt-search value="${esc(excerptQuery)}" placeholder="搜索摘录、角色或聊天…" aria-label="搜索收录"><button type="button" class="note-clip-clear" data-action="clear-excerpt-search" aria-label="清空搜索"${excerptQuery ? '' : ' hidden'}>${icon('close')}</button></label>
          <span class="note-clip-total" data-excerpt-total>${needle ? `${shownCount}/${excerpts.length}` : `${excerpts.length} 条`}</span>
        </div>
        <div data-excerpt-results>${excerptGroups(excerpts, {query: excerptQuery, collapsed: collapsedGroups})}</div>`
      : empty(collectOn ? '还没有收录' : '划句收录已关闭', collectOn ? '在酒馆正文选中文字，点「收录」。' : '打开右上角「划句收录」后，在酒馆正文选中文字就能点「收录」。', 'bookmark');
    v.draw(heading('备忘录', tab === 'notes' ? add : collectToggle, 'Memo') + tabs + (tab === 'excerpts'
      ? excerptView
      : notes.length
        ? `<div class="notes-grid">${notes.map(n => `<button type="button" class="note-card" style="--nc:${color(n.id)};--r:${(hash(n.id) % 5 - 2) * .6}deg" data-action="edit-note" data-id="${esc(n.id)}"><strong>${esc(n.title || '未命名')}</strong><small>${esc(n.text.slice(0, 80) || '空白备忘录')}</small><small>${dateLabel(n.updatedAt)}</small>${remindHTML(n)}</button>`).join('')}</div>`
        : empty('随手记下这一刻', '自己随手记；聊天里 TA 也会帮你记下要做的事，到时间在手机上提醒你。备忘录不会写进提示词。', 'edit')));
  }
  v.back = () => { if (!current) return false; current = null; render().catch(e => ctx.notify(e.message)); return true; };
  v.refresh = async () => {
    if (!current) return render();
    if (!current.id) return;
    const targetId = current.id;
    const listed = await api.listNotes().catch(() => null);
    if (v.disposed || !listed || current?.id !== targetId) return;
    if (!listed.some(n => n.id === targetId)) {
      current = null;
      return render();
    }
  };
  v.on('input', '[data-excerpt-search]', el => {
    excerptQuery = el.value;
    patchExcerptResults();
  });
  v.on('input', '[data-field]', el => {
    if (!current) return;
    current[el.dataset.field] = el.value;
    const s = v.root.querySelector('[data-save-state]');
    if (s) s.textContent = '未保存';
  });
  v.on('click', '[data-action]', async el => {
    switch (el.dataset.action) {
      case 'note-tab': {
        if (tab === el.dataset.tab) break;
        const focused = ctx.doc.activeElement === el;
        tab = el.dataset.tab;
        await render();
        if (focused) v.root.querySelector('.note-tabs [aria-pressed="true"]')?.focus();
        break;
      }
      case 'toggle-selection-collect': {
        const next = api.getState().general?.selectionCollect === false;
        api.updateGeneral({selectionCollect: next});
        await render();
        v.root.querySelector('[data-action="toggle-selection-collect"]')?.focus();
        ctx.notify(next ? '已开启划句收录：选中正文文字时显示「收录」' : '已关闭划句收录');
        break;
      }
      case 'toggle-excerpt-group': {
        const key = el.dataset.group;
        if (!key) break;
        if (collapsedGroups.has(key)) collapsedGroups.delete(key);
        else collapsedGroups.add(key);
        patchExcerptResults();
        break;
      }
      case 'clear-excerpt-search': {
        excerptQuery = '';
        const inputEl = v.root.querySelector('[data-excerpt-search]');
        if (inputEl) { inputEl.value = ''; inputEl.focus(); }
        patchExcerptResults();
        break;
      }
      case 'open-excerpt': {
        const note = rows.find(n => n.id === el.dataset.id && n.source);
        if (note) { current = note; await render(); }
        break;
      }
      case 'copy-excerpt': {
        if (!current?.text) break;
        const ok = await copyText(ctx.win, current.text);
        ctx.notify(ok ? '已复制摘录到剪贴板' : '复制失败，请手动长按选择文字', ok ? {} : {error: true});
        break;
      }
      case 'add-note': current = drafts.get('new') || {title: '', text: ''}; drafts.set('new', current); await render(); break;
      case 'edit-note': {
        const rows = await api.listNotes(), saved = rows.find(r => r.id === el.dataset.id);
        if (!saved) return;
        const draft = drafts.get(saved.id), base = bases.get(saved.id);
        current = {...saved};
        if (draft && base) for (const key of ['title', 'text']) if (draft[key] !== base[key]) current[key] = draft[key];
        bases.set(saved.id, structuredClone(saved));
        drafts.set(saved.id, current);
        await render();
        break;
      }
      case 'save-note':
        await v.busy(el, async () => {
          // Only what the user edits goes back: a saved note also carries its dates, which saveNote does not take.
          const target = current, saved = await api.saveNote({...(target.id ? {id: target.id} : {}), title: target.title, text: target.text});
          drafts.delete(target.id || 'new');
          bases.delete(saved.id);
          if (current === target) { current = saved; await render(); v.root.querySelector('[data-save-state]').textContent = '已保存'; }
          ctx.notify('备忘录已保存');
        });
        break;
      case 'delete-note': {
        const target = current;
        if (!target?.id || !await ctx.confirm(target.source ? '删除这条收录？' : '删除这条备忘录？')) break;
        await api.deleteNote(target.id);
        drafts.delete(target.id);
        bases.delete(target.id);
        if (current === target) current = null;
        if (!current) await render();
        break;
      }
    }
  });
  render().catch(e => ctx.notify(e.message));
  return v;
}

export function listenApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'listen');
  let latest = {id: -1, lines: []}, epoch = 0, rowEpoch = 0, currentIndex = -1, prevIndex = -1;
  let dirtyPlayback = false, dirtyAllStates = false, lastState = api.status();
  const activeRows = new Set(), pendingIndices = new Set(), rowRevs = new Map();
  const selected = () => api.currentDialogue?.() || api.latest();
  const isListenVisible = () => !v.disposed && !ctx.doc.hidden && ctx.visible?.('listen') !== false;
  const sameReply = (a, b) => {
    if (a === b) return true;
    if (!a || !b || a.id !== b.id || a.revision !== b.revision || a.token !== b.token) return false;
    const ak = Object.keys(a).filter(k => k !== 'resumeAt' && k !== 'lines');
    const bk = Object.keys(b).filter(k => k !== 'resumeAt' && k !== 'lines');
    if (ak.length !== bk.length) return false;
    for (const k of ak) if (a[k] !== b[k]) return false;
    const al = a.lines || [], bl = b.lines || [];
    if (al.length !== bl.length) return false;
    for (let i = 0; i < al.length; i++) {
      const x = al[i], y = bl[i];
      if (x === y) continue;
      if (!x || !y || x.role !== y.role || x.text !== y.text || x.translation !== y.translation || x.emotion !== y.emotion || x.uiIndex !== y.uiIndex) return false;
    }
    return true;
  };
  const ACTIVE = ['playing', 'paused', 'generating', 'waiting'];
  const indexOf = state => state?.source !== 'dialogue' || !state.line ? -1 : latest.lines.findIndex((l, i) => l.role === state.line.role && l.text === state.line.text && (state.line.uiIndex === undefined || state.line.uiIndex === i));
  const indicesForLine = line => {
    if (!line) return [];
    const out = [];
    for (let i = 0; i < latest.lines.length; i++) {
      const l = latest.lines[i];
      if (l.role === line.role && l.text === line.text && (line.uiIndex === undefined || line.uiIndex === i)) out.push(i);
    }
    return out;
  };
  const buttonAt = i => i >= 0 ? v.root.querySelector(`[data-action=play-line][data-index="${i}"]`) : null;

  function refreshRowState(i, expectedRowEpoch = rowEpoch) {
    const line = latest.lines[i];
    if (!line || !isListenVisible()) return;
    const b = buttonAt(i);
    if (!b) return;
    const rev = (rowRevs.get(i) || 0) + 1;
    rowRevs.set(i, rev);
    Promise.resolve(api.lineState(line)).then(value => {
      if (v.disposed || expectedRowEpoch !== rowEpoch || rowRevs.get(i) !== rev || !b.isConnected) return;
      if (i === currentIndex && ACTIVE.includes(lastState?.phase)) return;
      b.dataset.state = value;
    }).catch(() => {});
  }

  function applyPlayback(state, {skipRowQueries = false, extraIndices = null} = {}) {
    lastState = state || api.status();
    const reply = selected();
    if (!sameReply(reply, latest)) { render().catch(e => ctx.notify(e.message)); return; }
    latest = reply;
    const on = ACTIVE.includes(lastState.phase);
    const nextIndex = indexOf(lastState);
    const toRefresh = new Set();
    if (!skipRowQueries) {
      if (prevIndex >= 0 && (prevIndex !== nextIndex || !on)) toRefresh.add(prevIndex);
      for (const idx of activeRows) if (idx !== nextIndex || !on) toRefresh.add(idx);
      if (extraIndices) for (const idx of extraIndices) if (idx >= 0 && idx < latest.lines.length && !(idx === nextIndex && on)) toRefresh.add(idx);
    }
    for (const idx of [...activeRows]) {
      if (idx === nextIndex && on) continue;
      const b = buttonAt(idx);
      b?.closest('.dialogue-row')?.toggleAttribute('data-current', false);
      activeRows.delete(idx);
    }
    if (prevIndex >= 0 && (prevIndex !== nextIndex || !on)) {
      buttonAt(prevIndex)?.closest('.dialogue-row')?.toggleAttribute('data-current', false);
    }
    currentIndex = nextIndex;
    prevIndex = on ? nextIndex : -1;
    if (nextIndex >= 0) {
      const b = buttonAt(nextIndex);
      if (b) {
        b.closest('.dialogue-row')?.toggleAttribute('data-current', on);
        if (on) {
          b.dataset.state = lastState.phase;
          activeRows.add(nextIndex);
        } else if (!skipRowQueries) {
          toRefresh.add(nextIndex);
        }
      }
    }
    for (const idx of toRefresh) refreshRowState(idx);

    const speaker = on || lastState.line ? lastState.speaker || lastState.line?.role || '' : '';
    const engine = speaker ? ctx.engineOf(speaker) : 'none';
    v.root.dataset.engine = engine;
    v.root.dataset.phase = lastState.phase;
    const q = s => v.root.querySelector(s);
    if (q('[data-portrait]')) q('[data-portrait]').outerHTML = `<span data-portrait>${avatar(speaker || '听', engine, 106)}</span>`;
    if (q('[data-speaker-plate] span')) q('[data-speaker-plate] span').textContent = speaker || '听取';
    if (q('[data-engine-label]')) q('[data-engine-label]').textContent = engine === 'none' ? (speaker ? '未配置' : '') : engines[engine];
    if (q('[data-playback-line]')) q('[data-playback-line]').textContent = lastState.line?.translation ? '“' + lastState.line.translation + '”' : '';
    if (q('[data-playback-message]')) q('[data-playback-message]').textContent = lastState.message || (currentIndex >= 0 ? `${currentIndex + 1} / ${latest.lines.length}` : '等待播放');
    const emotion = q('[data-emotion]');
    if (emotion) { emotion.hidden = !lastState.line?.emotion; emotion.textContent = lastState.line?.emotion || ''; }
    const whole = q('[data-action=play-all] span');
    if (whole) whole.textContent = reply.resumeAt === undefined ? '整楼播放' : reply.resumeAt < 0 ? '继续播放' : `从第 ${reply.resumeAt + 1} 句继续`;
    if (q('[data-waiting]')) q('[data-waiting]').hidden = lastState.phase !== 'waiting';
    const main = q('[data-action=main-play]');
    if (main) { main.innerHTML = icon(lastState.phase === 'playing' ? 'pause' : 'play', true); main.setAttribute('aria-label', lastState.phase === 'playing' ? '暂停' : '播放'); }
    const favorite = q('[data-action=favorite]');
    if (favorite) favorite.disabled = !api.latestAudio();
    const download = q('[data-action=download]');
    if (download) download.disabled = !api.latestAudio();
    const stop = q('[data-action=stop]');
    if (stop) stop.disabled = lastState.phase === 'idle';
    const prev = q('[data-action=prev]'), next = q('[data-action=next]');
    if (prev) prev.disabled = currentIndex <= 0;
    if (next) next.disabled = !latest.lines.length || currentIndex >= latest.lines.length - 1;
  }

  async function render() {
    if (!isListenVisible()) { dirtyAllStates = true; return; }
    const ticket = ++epoch;
    rowEpoch++;
    rowRevs.clear();
    activeRows.clear();
    pendingIndices.clear();
    dirtyPlayback = false;
    dirtyAllStates = false;
    prevIndex = -1;
    currentIndex = -1;
    latest = selected();
    v.draw(heading('听取', help('点台词播放单句，也可以整条播放和导出。默认显示最新一条带语音的回复。点对话框右下角的小三角，可以选择其他有语音台词的楼层；选中后整条播放和导出都使用该楼层。隐藏正文点击按钮不影响这里播放。') + btn('refresh', icon('refresh') + '刷新', 'chip-button'), 'Now Playing')
      + `<div class="listen-stage"><div class="portrait"><span class="ring"></span><span class="ring"></span>${halo()}<span data-portrait></span></div><span class="chip emotion" data-emotion hidden></span><div class="visualizer" aria-hidden="true">${'<i></i>'.repeat(32)}</div></div>
        <div class="dialogue-box"><span class="plate" data-speaker-plate><span></span></span><span class="dialogue-engine" data-engine-label></span><p class="play-caption" data-playback-line aria-live="polite"></p><div class="dialogue-foot"><span data-playback-message></span>${btn('toggle-replies', '<svg viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path d="M1 3h12L7 12z"/></svg>', 'reply-picker-toggle', 'aria-label="选择语音楼层" aria-expanded="false" aria-controls="listen-reply-picker"')}</div><div id="listen-reply-picker" class="reply-picker" role="group" aria-label="有语音台词的楼层" hidden></div></div>
        <div class="actions" data-waiting hidden>${btn('configure', icon('mic') + '去给这个角色选音色', 'primary')}</div>
        <div class="transport">${btn('favorite', icon('heart'), '', 'aria-label="收藏这一句"')}${btn('download', icon('download'), '', 'aria-label="下载这一句"')}${btn('prev', icon('prev', true), '', 'aria-label="上一句"')}${btn('main-play', icon('play', true), 'main-play', 'aria-label="播放"')}${btn('next', icon('skip', true), '', 'aria-label="下一句"')}${btn('stop', icon('stop', true), '', 'aria-label="停止"')}</div>
        ${latest.lines.length
          ? groupTitle(`回复 #${latest.id}`, `<span class="title-tools">${btn('export-all', icon('download') + '导出', 'chip-button', 'aria-label="导出整条：把这条回复的台词拼成一个音频文件"')}${btn('play-all', icon('play', true) + '<span>整楼播放</span>', 'chip-button')}</span>`)
            + `<div class="group">${latest.lines.map((l, i) => `<div class="dialogue-row" data-row="${i}" data-engine="${ctx.engineOf(l.role)}"><div><small>${esc(l.role)}</small><p>${esc(l.translation)}</p></div>${btn('play-line', wave, 'wave-button', `data-index="${i}" data-state="ungenerated" aria-label="朗读 ${esc(l.role)} 的台词"`)}</div>`).join('')}</div>`
          : empty('还没有可播放的台词')}`);
    applyPlayback(api.status(), {skipRowQueries: true});
    const myRowEpoch = rowEpoch;
    for (let i = 0; i < latest.lines.length; i++) {
      if (v.disposed || ticket !== epoch || myRowEpoch !== rowEpoch) return;
      if (!isListenVisible()) { dirtyAllStates = true; return; }
      const b = buttonAt(i);
      if (!b || ACTIVE.includes(b.dataset.state)) continue;
      const state = await api.lineState(latest.lines[i]);
      if (v.disposed || ticket !== epoch || myRowEpoch !== rowEpoch) return;
      if (!isListenVisible()) { dirtyAllStates = true; return; }
      if (b.isConnected && !ACTIVE.includes(b.dataset.state)) b.dataset.state = state;
    }
  }

  v.onPlaybackHidden = state => {
    lastState = state || api.status();
    dirtyPlayback = true;
    const reply = selected();
    if (!sameReply(reply, latest)) {
      dirtyAllStates = true;
      pendingIndices.clear();
      return;
    }
    if (prevIndex >= 0) pendingIndices.add(prevIndex);
    const idx = indexOf(lastState);
    if (idx >= 0) pendingIndices.add(idx);
  };
  v.onPlayback = state => {
    if (!isListenVisible()) { v.onPlaybackHidden(state); return; }
    applyPlayback(state);
  };
  v.onAudioReady = event => {
    const matches = indicesForLine(event?.line);
    if (!isListenVisible()) {
      dirtyPlayback = true;
      if (matches.length) for (const idx of matches) pendingIndices.add(idx);
      else dirtyAllStates = true;
      return;
    }
    const favorite = v.root.querySelector('[data-action=favorite]');
    if (favorite) favorite.disabled = !api.latestAudio();
    const download = v.root.querySelector('[data-action=download]');
    if (download) download.disabled = !api.latestAudio();
    if (matches.length) {
      for (const idx of matches) refreshRowState(idx);
    } else if (!event?.line) {
      for (let i = 0; i < latest.lines.length; i++) refreshRowState(i);
    }
  };
  v.onSettings = () => {
    if (!isListenVisible()) { dirtyAllStates = true; return; }
    render().catch(e => ctx.notify(e.message));
  };
  v.onCacheChange = () => {
    if (!isListenVisible()) { dirtyAllStates = true; return; }
    for (let i = 0; i < latest.lines.length; i++) refreshRowState(i);
  };
  function syncVisible() {
    if (!isListenVisible()) { dirtyPlayback = true; return; }
    const reply = selected();
    const hasDom = !!v.root.querySelector('.dialogue-box');
    if (!hasDom || !sameReply(reply, latest) || dirtyAllStates) {
      return render();
    }
    if (dirtyPlayback || pendingIndices.size) {
      const extraIndices = [...pendingIndices];
      pendingIndices.clear();
      dirtyPlayback = false;
      applyPlayback(api.status(), {extraIndices});
    }
  }
  v.refresh = syncVisible;
  v.resume = syncVisible;

  function closeReplies(focus = false) {
    const menu = v.root.querySelector('.reply-picker'), button = v.root.querySelector('[data-action=toggle-replies]');
    if (menu) { menu.hidden = true; menu.replaceChildren(); }
    button?.setAttribute('aria-expanded', 'false');
    if (focus) button?.focus();
  }
  function toggleReplies() {
    const menu = v.root.querySelector('.reply-picker'), button = v.root.querySelector('[data-action=toggle-replies]');
    if (!menu.hidden) { closeReplies(); return; }
    const rows = api.listDialogueReplies?.() || [];
    menu.innerHTML = rows.length ? rows.map(row => btn('select-reply', `<span><strong>回复 #${row.id} · ${esc(row.name)}</strong><small>${esc(row.preview)}</small></span><span class="reply-count">${row.count} 句</span>`, 'reply-choice', `data-id="${row.id}" data-token="${esc(row.token)}" aria-pressed="${row.id === latest.id}"`)).join('') : '<span class="reply-picker-empty">还没有可播放的楼层</span>';
    menu.hidden = false; button.setAttribute('aria-expanded', 'true');
    const current = menu.querySelector('[aria-pressed="true"]');
    if (current) menu.scrollTop = current.getBoundingClientRect().top - menu.getBoundingClientRect().top;
  }
  v.on('keydown', '.dialogue-box', (el, event) => {
    if (event.key === 'Escape' && !v.root.querySelector('.reply-picker').hidden) { event.stopPropagation(); closeReplies(true); }
  });
  v.on('pointerdown', '*', el => { if (!el.closest('.dialogue-box')) closeReplies(); });

  // Pin the displayed reply before any async lookup, so another selection cannot change the exported file.
  function displayedReply() {
    if (!sameReply(selected(), latest)) { render().catch(e => ctx.notify(e.message)); throw Error('聊天内容已变化，请重新选择台词'); }
    return latest;
  }
  // The selected reply as one audio file, from the lines already generated (no new requests, no quota).
  async function exportReply() {
    const now = displayedReply();
    if (!now.lines.length) throw Error('这条回复里没有台词');
    const found = [], missing = [];
    for (const line of now.lines) {
      try { found.push((await api.audioFile({line})).blob); }
      catch (error) { if (/还没有生成/.test(error.message)) missing.push(line); else throw error; }
    }
    if (!found.length) throw Error('这条回复的台词都还没生成语音：先用楼层工具的「整楼生成语音」，生成完再导出');
    if (missing.length && !await ctx.confirm(`有 ${missing.length} 句还没生成`, `只导出已经生成的 ${found.length} 句？想要完整的话，可以用楼层工具的「整楼生成语音」补齐后再导出。`)) return;
    const clips = [];
    for (const blob of found) clips.push(await decodeMono(ctx.win, blob));
    const roles = [...new Set(now.lines.map(l => l.role))].join('、');
    const name = await saveFile(ctx.doc, encodeWav(joinClips(clips), JOIN_RATE), `回复 #${now.id} · ${roles}`);
    ctx.notify(`已下载 ${name}（${found.length} 句）`);
  }
  function play(index) {
    const now = displayedReply();
    api.play(now.id, index);
  }
  v.on('click', '[data-action]', async el => {
    switch (el.dataset.action) {
      case 'toggle-replies': toggleReplies(); break;
      case 'select-reply':
        try { api.selectDialogue(Number(el.dataset.id), el.dataset.token); }
        finally { closeReplies(); await render(); v.root.querySelector('[data-action=toggle-replies]')?.focus(); }
        break;
      case 'refresh': await render(); break;
      case 'play-all': play(); break;
      case 'export-all': await v.busy(el, exportReply); break;
      case 'play-line': play(Number(el.dataset.index)); break;
      case 'main-play': {
        const phase = api.status().phase;
        if (['playing', 'paused', 'generating'].includes(phase)) api.toggle();
        else if (latest.lines.length) play(latest.resumeAt === undefined && currentIndex > 0 ? currentIndex : undefined);
        break;
      }
      case 'prev': if (currentIndex > 0) play(currentIndex - 1); break;
      case 'next': play(currentIndex + 1); break;
      case 'stop': api.stop(); break;
      case 'configure': { const name = api.pendingRole(); if (name) ctx.openPendingRole(name); break; }
      case 'download': {
        const audio = api.latestAudio();
        if (!audio) throw Error('先生成一句台词再下载');
        await v.busy(el, () => saveAs(ctx, api.audioFile({key: audio.key})));
        break;
      }
      case 'favorite': {
        const audio = api.latestAudio();
        if (!audio) throw Error('先生成一句台词再收藏');
        await v.busy(el, () => api.favoriteAudio(audio.key));
        ctx.notify('已加入收藏');
        break;
      }
    }
  });
  render().catch(e => ctx.notify(e.message));
  return v;
}

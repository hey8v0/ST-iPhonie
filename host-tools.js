import {createSelectionDraw} from './host-selection.js';
// Compact menus on the tavern page; colors inherit the active tavern theme.
// entry: whether the 楼层工具 button is shown on each reply (hidden() takes it away too, with the voice menu).
export function createStoryTools({doc = document, hidden, selectionEnabled = () => true, collectEnabled = () => true, entry = () => true, message, valid, selectionMessage = message, selectionValid = valid, wave, actions, notice, narration = () => ({})}) {
 let menu = null, anchor = null, hold = null, suppress = null;
 const win = doc.defaultView;
 // Floating text-selection actions (生图 / 收录) do not inject inline buttons into message DOM and each has its own
 // independent toggle (draw.selectionDraw / general.selectionCollect), so hideStoryWaves must not hide 生图 behind 收录.
 const selection=createSelectionDraw({doc,hidden:()=>false,drawEnabled:selectionEnabled,collectEnabled,message:selectionMessage,valid:selectionValid,scope:narration,draw:actions.drawSelection,collect:actions.collectSelection,notice});
 function close() { menu?.remove(); menu = null; anchor = null; }
 function cancel() { if (hold) win.clearTimeout(hold.timer); hold = null; }
 function makeItem(label, action, opts = {}) {
  const item = doc.createElement('button');
  item.type = 'button';
  item.textContent = label;
  item.setAttribute('role', 'menuitem');
  if (opts.wide) item.classList.add('sttts-menu-wide');
  if (opts.primary) item.classList.add('sttts-menu-primary');
  item.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); close(); Promise.resolve().then(action).catch(error => notice(error.message)); });
  return item;
 }
 function place(button) {
  doc.body.append(menu);
  const rect = button.getBoundingClientRect(), box = menu.getBoundingClientRect();
  const width = win.innerWidth, height = win.innerHeight;
  menu.style.left = Math.max(8, Math.min(rect.left, width - box.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(rect.bottom + 6, height - box.height - 8)) + 'px';
 }
 function show(button, rows) {
  close(); anchor = button;
  menu = doc.createElement('div'); menu.className = 'sttts-context-menu'; menu.setAttribute('role', 'menu');
  for (const [label, action, opts] of rows) menu.append(makeItem(label, action, opts));
  place(button);
 }
 function showGroups(button, groups) {
  close(); anchor = button;
  menu = doc.createElement('div'); menu.className = 'sttts-context-menu sttts-menu-grouped'; menu.setAttribute('role', 'menu');
  for (const {title, rows} of groups) {
   if (!rows.length) continue;
   const sec = doc.createElement('div'); sec.className = 'sttts-menu-section'; sec.setAttribute('role', 'group'); sec.setAttribute('aria-label', title);
   const head = doc.createElement('div'); head.className = 'sttts-menu-heading'; head.textContent = title; sec.append(head);
   const grid = doc.createElement('div'); grid.className = 'sttts-menu-grid';
   for (const [label, action, opts] of rows) grid.append(makeItem(label, action, opts));
   sec.append(grid);
   menu.append(sec);
  }
  place(button);
 }
 function scope(button) {
  const mes = button.closest('#chat .mes[mesid]');
  const snap = mes && message(Number(mes.getAttribute('mesid')));
  return snap || null;
 }
 function checked(snap, action) { return () => { if (hidden() || !valid(snap)) throw Error('楼层内容已变化，请重新打开菜单'); return action(); }; }
 function voiceMenu(button) {
  const snap = scope(button), line = snap && wave(button, snap);
  if (!line || hidden()) return false;
  show(button, [['下载', checked(snap, () => actions.download(line))], ['收藏', checked(snap, () => actions.favorite(line))], ['重新配音', checked(snap, () => actions.retake(line, snap, button))]]);
  return true;
 }
 function click(event) {
  if (suppress && Date.now() < suppress.until && suppress.button.contains(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); suppress = null; return; }
  const button = event.target.closest?.('[data-sttts-tools]');
  if (!button) { if (menu && !menu.contains(event.target)) close(); return; }
  event.preventDefault(); event.stopImmediatePropagation();
  if (anchor === button) return close();
  const snap = scope(button); if (!snap || hidden()) return;
  // Single-level categorized popover: zero submenu clicks, cleanly split into 画面与演出 and 语音与朗读.
  const selected = selectionEnabled() && selection.forMessage(snap.id);
  const voiceOn = actions.canVoice?.(), resume = voiceOn ? actions.resumeAt?.(snap.id) : undefined;
  const playRow = actions.playing?.(snap.id)
   ? ['停止播放', () => actions.stop(), {wide: true, primary: true}]
   : [resume === undefined ? '整楼播放' : resume < 0 ? '继续播放' : `从第 ${resume + 1} 句继续`, checked(snap, () => actions.play(snap.id)), {wide: true, primary: true}];
  showGroups(button, [
   {title: '画面与演出', rows: [
    ...(selected ? [['给选中文字生图', () => selection.activate(selected), {wide: true}]] : []),
    [actions.drawLabel?.() || '给这层楼生图', checked(snap, () => actions.draw(snap.id))],
    ['从这层看视觉小说', checked(snap, () => actions.vn(snap.id))],
   ]},
   {title: '语音与朗读', rows: [
    ...(voiceOn ? [
     [actions.voiceLabel?.(snap.id) || '整楼生成语音', checked(snap, () => actions.generateVoice(snap.id))],
     ['重新标注台词', checked(snap, () => actions.voice(snap.id))],
    ] : []),
    ['台词小窗', checked(snap, () => actions.dialogue(snap.id)), voiceOn ? {wide: true} : {}],
    playRow,
   ]},
  ]);
 }
 function down(event) {
  cancel(); suppress = null; if (event.button !== 0 || hidden()) return;
  const button = event.target.closest?.('#chat [data-sttts-action="line"]'); if (!button) return;
  const x = event.clientX, y = event.clientY;
  hold = {x, y, id: event.pointerId, timer: win.setTimeout(() => { hold = null; if (button.isConnected && voiceMenu(button)) suppress = {button, until: Date.now() + 1500}; }, 500)};
 }
 function move(event) { if (hold && (event.pointerId !== hold.id || Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10)) cancel(); }
 function context(event) { const button = event.target.closest?.('#chat [data-sttts-action="line"]'); if (button && voiceMenu(button)) { cancel(); suppress = {button, until: Date.now() + 1500}; event.preventDefault(); } }
 function key(event) {
  if (!menu) return;
  if (event.key === 'Escape') { const previous = anchor; close(); previous?.focus(); event.preventDefault(); }
  else if (['ArrowDown', 'ArrowUp'].includes(event.key)) { const items = [...menu.querySelectorAll('button')], i = items.indexOf(doc.activeElement); items[i < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1) : (i + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); event.preventDefault(); }
 }
 const listeners = [['click', click], ['pointerdown', down], ['pointermove', move], ['pointerup', cancel], ['pointercancel', cancel], ['contextmenu', context], ['keydown', key]];
 for (const [type, fn] of listeners) doc.addEventListener(type, fn, true);
 function buttons(only = null) {
  selection.refresh();
  if (hidden() || !entry()) close();
  const nodes = only
   ? [...only].map(id => doc.querySelector(`#chat .mes[mesid="${id}"]`)).filter(Boolean)
   : doc.querySelectorAll('#chat .mes[mesid]');
  for (const mes of nodes) {
   const old = mes.querySelector('[data-sttts-tools]');
   if (hidden() || !entry() || !message(Number(mes.getAttribute('mesid')))) { old?.remove(); continue; }
   if (old) continue;
   const bar = mes.querySelector('.mes_buttons'); if (!bar) continue;
   const button = doc.createElement('button'); button.type = 'button'; button.className = 'mes_button sttts-tools-entry'; button.dataset.stttsTools = ''; button.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="var(--SmartThemeBlurTintColor,#242424)"/><circle cx="15" cy="12" r="2" fill="var(--SmartThemeBlurTintColor,#242424)"/><circle cx="9" cy="18" r="2" fill="var(--SmartThemeBlurTintColor,#242424)"/></svg>';
   button.title = '小手机工具'; button.setAttribute('aria-label', '小手机工具'); button.setAttribute('aria-haspopup', 'menu'); bar.prepend(button);
  }
 }
 return {buttons, close, dispose() { selection.dispose(); cancel(); close(); for (const [type, fn] of listeners) doc.removeEventListener(type, fn, true); doc.querySelectorAll('[data-sttts-tools]').forEach(el => el.remove()); }};
}

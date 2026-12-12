import {rand} from './kit.js';
import {esc} from '../common.js';


const action = (key, label, disabled = false, primary = false) =>
  `<button type="button" data-move="${key}" class="${primary ? 'primary' : 'secondary'}" ${disabled ? 'disabled' : ''}>${esc(label)}</button>`;
const stats = (...values) => `<div class="trip-stats">${values.map(v => `<b>${esc(v)}</b>`).join('')}</div>`;
const row = (...items) => `<div class="trip-row">${items.join('')}</div>`;
const note = text => `<div class="trip-note">${esc(text)}</div>`;

const roll = peak => 2**(1+rand(Math.min(5,Math.max(2,Math.log2(peak)-3))));
const capacity = record => Math.min(5,1+Math.max(0,Math.floor(Math.log2(record))-5));
const starts = record => ({v:1,columns:[[8],[4,2],[],[2,4],[8]],score:0,peak:8,record:Math.max(8,record),swaps:2,
  drops:[2,4],charges:capacity(record),clear:false,combo:0});
export function drop(s,x){
  const col=s.columns[x];
  if (s.clear) {
    if (!col.length || !s.charges) return;
    col.pop(); s.clear=false; s.charges--;
    return ['取走了顶层果冻。','pop'];
  }
  if(col.length>=6) return;
  col.push(s.drops.shift());
  s.combo=0;
  // Only the active top cube can fuse, including both neighbours at the same height.
  // Removing a side cube pulls every cube above it down one row.
  while (true) {
    const y=col.length-1,v=col[y];
    const below=y>0 && col[y-1]===v;
    const sides=[s.columns[x-1],s.columns[x+1]].filter(c=>c?.[y]===v);
    if(!below && !sides.length)break;
    for(const c of sides)c.splice(y,1);
    if(below)col.pop();
    const merged=Math.min(2**30,v*2**(sides.length+Number(below)));
    col[col.length-1]=merged;
    s.combo++; s.score+=merged*s.combo;
    s.peak=Math.max(s.peak,merged);
    if (merged>s.record) {
      s.charges+=capacity(merged)-capacity(s.record);
      s.record=merged;
    }
  }
  s.drops.push(roll(s.peak));
  const bonus=s.combo>=2 && s.swaps<5;
  if(bonus)s.swaps++;
  return s.combo?[s.combo+' 连合 · 合出 '+col.at(-1)+(bonus?'，换位 +1':''),'merge']:['','drop'];
}
const tile = n => `<span class="jelly-cube" style="--hue:${(133+Math.log2(n)*59)%360}">${n>=1048576?n/1048576+'M':n>=1024?n/1024+'K':n}</span>`;
const jelly = {
  continuous:true,
  id:'jelly',name:'云朵合合',note:'投放果冻 · 追逐连合',icon:'grid',art:'☁️',accent:'#8655cb',accentLight:'#f4c6ff',
  how:'点一列投放。与下方或左右同数合并，每多一块翻一倍。连续合并补一次换位。首次合到 64、128、256、512 都会永久多一把勺子。',
  resetLabel:'重开棋盘',resetHint:'清空棋盘和本局分数。历史最大果冻和解锁的勺子数量保留。',
  begin:old=>starts(old?.record || 2),
  valid:s=>s.columns?.length===5 && s.columns.every(c=>Array.isArray(c)&&c.length<=6) && s.drops?.length===2,
  move(s,key,x){
    if(key==='lane')return drop(s,x);
    if(key==='swap' && s.swaps){s.drops.reverse();s.swaps--;}
    if(key==='spoon')s.clear=!s.clear;
    if(key==='new')Object.assign(s,starts(s.record));
  },
  view(s){
    const full=s.columns.every(c=>c.length===6), over=full && !s.charges;
    const lanes=s.columns.map((c,i)=>`<button type="button" data-move="lane:${i}" aria-label="第 ${i+1} 列，${c.length?'从下到上 '+c.join('、'):'空'}" ${(s.clear?!c.length:c.length===6)?'disabled':''}>${c.map(tile).join('')}</button>`).join('');
    return {content:stats('本局 '+s.peak,'历史 '+s.record)+
      `<div class="jelly-next">本次 ${tile(s.drops[0])} 下次 ${tile(s.drops[1])}</div>
      <div class="jelly-board ${s.clear?'scooping':''}">${lanes}</div>`+
      (over?note('棋盘满了，本局 '+s.score+' 分。')+row(action('new','再来一局',false,true)):
        row(action('swap','换位 ×'+s.swaps,!s.swaps || s.clear || s.drops[0]===s.drops[1] || full),
          action('spoon',s.clear?'取消取走':'勺子 ×'+s.charges,!s.charges || !s.columns.some(c=>c.length),s.clear || full))+
        (s.clear?note('点一列，取走最上面的果冻。'):full?note('棋盘满了，用勺子腾出空间吧。'):''))};
  },
  make({host,saved,api}) {
    // Saves contain only numbers, flags and arrays. Never interpolate foreign strings into game markup.
    const numeric = v => Number.isFinite(v) || typeof v === 'boolean' || (Array.isArray(v) && v.every(numeric));
    let state = saved?.v === 1 && Object.values(saved).every(numeric) && jelly.valid(saved) ? saved : jelly.begin();
    host.innerHTML = `<section class="trip trip-${jelly.id}">
      <div class="trip-body"></div><div class="trip-status" role="status"></div></section>`;
    const body = host.querySelector('.trip-body');
    const status = host.querySelector('.trip-status');
    function paint(message = '') {
      const focus = host.ownerDocument.activeElement;
      const last = body.contains(focus) && focus.dataset.move;
      const {content} = jelly.view(state);
      body.innerHTML = content;
      status.textContent = message;
      api.score(state.score);
      if (last) {
        const buttons = [...body.querySelectorAll('button:not(:disabled)')];
        (buttons.find(b => b.dataset.move === last) || buttons[0])?.focus({preventScroll:true});
      }
    }
    function onClick(e) {
      const btn = e.target.closest('[data-move]');
      if (!btn || btn.disabled) return;
      const [key, n] = btn.dataset.move.split(':');
      const [message, sound] = jelly.move(state, key, Number(n)) || [];
      api.sound?.(sound || 'tap');
      paint(message);
      if (key === 'lane' && sound === 'merge') {
        body.querySelectorAll('[data-move^="lane:"]')[Number(n)]?.lastElementChild?.classList.add('jelly-merged');
      }
      api.save?.();
    }
    body.addEventListener('click', onClick);
    paint();
    return {
      state: () => state,
      restart() { state = jelly.begin(state); paint(); },
      dispose() { body.removeEventListener('click',onClick); },
    };
  },
};
export default jelly;

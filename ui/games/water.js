// 倒水排序: tubes of mixed colours (four parts each) and two empty ones; tap a tube, then another, to pour its top
// colour over — onto the same colour or into an empty tube, as much as fits. Each tube one colour: next level, one
// colour more. Every level is checked to be solvable before it is dealt; 撤销 takes a pour back.
import {shuffle} from './kit.js';

const CAP = 4, COLORS = ['#ff6b81', '#4dabf7', '#ffd43b', '#69db7c', '#9775fa', '#ffa94d', '#f783ac', '#63e6be', '#8d6e63', '#adb5bd', '#3b5bdb', '#e8590c'];

/** The tubes after pouring from a into b, or null when it cannot. */
export function pour(tubes, a, b) {
  const from = tubes[a], to = tubes[b];
  if (a === b || !from?.length || !to || to.length >= CAP) return null;
  const top = from.at(-1);
  if (to.length && to.at(-1) !== top) return null;
  let run = 0;
  for (let i = from.length - 1; i >= 0 && from[i] === top; i--) run++;
  const n = Math.min(run, CAP - to.length), next = tubes.map(t => [...t]);
  for (let k = 0; k < n; k++) next[b].push(next[a].pop());
  return next;
}
/** Every tube empty or full of one colour. */
export const sorted = tubes => tubes.every(t => !t.length || t.length === CAP && t.every(c => c === t[0]));
/** Whether the tubes can be sorted (a search that remembers where it has been; gives up after `limit` states). */
export function solvable(tubes, limit = 40000) {
  const seen = new Set(), stack = [tubes];
  while (stack.length && seen.size < limit) {
    const t = stack.pop(), key = t.map(x => x.join('.')).sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    if (sorted(t)) return true;
    for (let a = 0; a < t.length; a++) for (let b = 0; b < t.length; b++) {
      // Pouring a tube of one colour into an empty one changes nothing.
      if (!t[b].length && t[a].every(c => c === t[a][0])) continue;
      const next = pour(t, a, b);
      if (next) stack.push(next);
    }
  }
  return false;
}
/** Finds the first pour `{from, to}` along a winning path (bounded BFS/DFS), or null if deadlocked. */
export function findWaterHint(tubes, limit = 16000) {
  if (sorted(tubes)) return null;
  const seen = new Set();
  const stack = [{t: tubes, first: null}];
  while (stack.length && seen.size < limit) {
    const cur = stack.pop();
    const t = cur.t;
    const key = t.map(x => x.join('.')).sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    if (sorted(t)) return cur.first;
    // Order moves so consolidating onto matching colors is tried first
    const moves = [];
    for (let a = 0; a < t.length; a++) {
      if (!t[a].length) continue;
      const mono = t[a].every(c => c === t[a][0]);
      if (mono && t[a].length === CAP) continue;
      let usedEmpty = false;
      for (let b = 0; b < t.length; b++) {
        if (a === b) continue;
        if (!t[b].length) {
          if (mono || usedEmpty) continue;
          usedEmpty = true;
        }
        const next = pour(t, a, b);
        if (!next) continue;
        const prio = t[b].length > 0 ? 2 : 1;
        moves.push({next, a, b, prio});
      }
    }
    moves.sort((x, y) => x.prio - y.prio);
    for (const m of moves) {
      stack.push({t: m.next, first: cur.first || {from: m.a, to: m.b}});
    }
  }
  return null;
}

/** Level n's tubes: 3 + n colours (up to 12), shuffled, two empty, checked solvable. */
export function fill(n) {
  const colors = Math.min(COLORS.length, 3 + n);
  for (let tries = 0; tries < 60; tries++) {
    const parts = shuffle(Array.from({length: colors * CAP}, (_, i) => i % colors));
    const tubes = [...Array.from({length: colors}, (_, i) => parts.slice(i * CAP, i * CAP + CAP)), [], []];
    if (tubes.some(t => t.length && t.every(c => c === t[0]))) continue;
    if (solvable(tubes)) return tubes;
  }
  return fill(Math.max(0, n - 1));
}

export default {
  id: 'water', name: '倒水排序', icon: 'vial', art: '🧪', accent: '#3fa4f2', accentLight: '#d6fff8', note: '一管一种颜色', unit: '',
  how: '点一管，再点另一管，把上面的颜色倒过去：只能倒在同样的颜色上，或者倒进空管。每管只剩一种颜色就过关；支持路径提示与撤销。',
  make({doc, host, api, saved}) {
    const el = doc.createElement('div');
    el.className = 'water';
    host.append(el);
    let n, tubes, pick, history, moves, hintMove = null, hintMsg = '', shakeIdx = -1;
    function tubeProgress() {
      const totalColors = Math.max(1, tubes.length - 2);
      const done = tubes.filter(t => t.length === CAP && t.every(c => c === t[0])).length;
      return {done, totalColors, pct: Math.min(100, Math.round((done / totalColors) * 100))};
    }
    function draw() {
      const prog = tubeProgress();
      el.innerHTML = `<div class="water-level">第 ${n + 1} 关 · ${moves} 步 · 已满 ${prog.done}/${prog.totalColors}</div>
        <div class="puzzle-prog" aria-hidden="true"><i style="width:${prog.pct}%"></i></div>
        ${hintMsg ? `<div class="water-hint-msg" role="status">${hintMsg}</div>` : ''}
        <div class="water-tubes">${tubes.map((t, i) => {
          const isFull = t.length === CAP && t.every(c => c === t[0]);
          const isFrom = hintMove && hintMove.from === i;
          const isTo = hintMove && hintMove.to === i;
          const isShake = shakeIdx === i && !api.lightMotion?.();
          return `<button type="button" class="water-tube${pick === i ? ' picked' : ''}${isFull ? ' full' : ''}${isFrom ? ' is-hint-from' : ''}${isTo ? ' is-hint-to' : ''}${isShake ? ' is-err-shake' : ''}" data-tube="${i}" aria-label="第 ${i + 1} 管">${t.map(c => `<i style="--water:${COLORS[c]}"></i>`).join('')}</button>`;
        }).join('')}</div>
        <div class="water-tools">
          <button type="button" class="chip-button" data-undo ${history.length ? '' : 'disabled'}>撤销</button>
          <button type="button" class="chip-button" data-hint>提示</button>
        </div>`;
      shakeIdx = -1;
    }
    el.addEventListener('click', e => {
      if (e.target.closest('[data-undo]')) {
        if (history.length) { tubes = history.pop(); moves++; pick = -1; hintMove = null; hintMsg = ''; api.sound?.('slide'); draw(); }
        return;
      }
      if (e.target.closest('[data-hint]')) {
        const h = findWaterHint(tubes);
        if (h) {
          hintMove = h;
          pick = h.from;
          hintMsg = `建议：把第 ${h.from + 1} 管倒入第 ${h.to + 1} 管`;
          api.sound?.('hintPing');
        } else {
          hintMove = null;
          hintMsg = '当前局面已无解，试试点「撤销」或重新开始';
          api.sound?.('warn');
        }
        draw();
        return;
      }
      const b = e.target.closest('[data-tube]');
      if (!b) return;
      const i = Number(b.dataset.tube);
      if (pick < 0) { if (tubes[i].length) { pick = i; api.sound?.('tap'); draw(); } return; }
      const next = pour(tubes, pick, i);
      if (!next) {
        if (pick !== i) { shakeIdx = i; hintMsg = '颜色不同或目标管已满，无法倒入'; api.sound?.('miss'); }
        else { api.sound?.('tap'); }
        pick = -1; draw(); return;
      }
      const count = next[i].length - tubes[i].length;
      history.push(tubes); tubes = next; pick = -1; hintMove = null; hintMsg = ''; moves++;
      api.sound?.('pour', {count, pan: i / (tubes.length - 1) * 2 - 1});
      draw();
      if (!api.lightMotion?.()) {
        const target = el.querySelector(`[data-tube="${i}"]`);
        Array.from(target.children).slice(-count).forEach((layer, j) => {
          layer.animate?.([{transform: 'scaleY(0)', transformOrigin: 'bottom'}, {transform: 'scaleY(1.06)', transformOrigin: 'bottom'}, {transform: 'none', transformOrigin: 'bottom'}], {duration: 165, delay: j * 50, fill: 'backwards'});
        });
      }
      if (sorted(tubes)) { n++; api.score(n); tubes = fill(n); history = []; moves = 0; hintMove = null; hintMsg = ''; draw(); api.over({score: n, win: true, text: `排好了 ${n} 关，下一关多一种颜色`, goOn: true}); }
    });
    function restart() { n = 0; tubes = fill(0); pick = -1; history = []; moves = 0; hintMove = null; hintMsg = ''; api.score(0); draw(); }
    if (saved?.tubes?.length) { n = Number(saved.n) || 0; tubes = saved.tubes; pick = -1; history = []; moves = Number(saved.moves) || 0; hintMove = null; hintMsg = ''; api.score(n); draw(); } else restart();
    return {restart, resume() {}, state: () => ({n, tubes, moves}), dispose() { el.remove(); }};
  },
};

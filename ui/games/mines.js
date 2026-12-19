// 扫雷: open every square without a mine. A number says how many mines touch it. The first square is never a mine.
// Flag with a long press (or 插旗 mode, or a right click); tapping a number whose mines are all flagged opens the rest
// around it. The best is the fewest seconds.
import {rand, dailyKey, dailyInt} from './kit.js';
import {icon} from '../icons.js';

const N = 10, MINES = 15;
const around = (x, y) => [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]].map(([dx, dy]) => [x + dx, y + dy]).filter(([a, b]) => a >= 0 && b >= 0 && a < N && b < N);

/** Mines laid away from (sx, sy) and its neighbours: a grid of {mine, n}. */
export function layMines(sx, sy, count = MINES, random = rand) {
  const grid = Array.from({length: N}, () => Array.from({length: N}, () => ({mine: false, n: 0, open: false, flag: false})));
  const keep = new Set([[sx, sy], ...around(sx, sy)].map(([x, y]) => y * N + x));
  let laid = 0;
  while (laid < count) { const i = random(N * N); if (keep.has(i) || grid[Math.floor(i / N)][i % N].mine) continue; grid[Math.floor(i / N)][i % N].mine = true; laid++; }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) grid[y][x].n = around(x, y).filter(([a, b]) => grid[b][a].mine).length;
  return grid;
}
/** Opens (x, y), and around it while there are no numbers: how many opened; -1 when it was a mine. */
export function openAt(grid, x, y) {
  const first = grid[y][x];
  if (first.open || first.flag) return 0;
  if (first.mine) { first.open = true; return -1; }
  let opened = 0;
  const todo = [[x, y]];
  while (todo.length) {
    const [a, b] = todo.pop(), cell = grid[b][a];
    if (cell.open || cell.flag || cell.mine) continue;
    cell.open = true; opened++;
    if (!cell.n) todo.push(...around(a, b));
  }
  return opened;
}

/** Deduces a helpful next cell from frontier constraints, or points to a guaranteed safe cell. */
export function findMinesHint(grid) {
  if (!grid) return null;
  // Pass 1: Look for 100% logically deducible safe cell or mine along revealed numbers
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const c = grid[y][x];
      if (!c.open || !c.n) continue;
      const near = around(x, y);
      const flagged = near.filter(([a, b]) => grid[b][a].flag);
      const closed = near.filter(([a, b]) => !grid[b][a].open && !grid[b][a].flag);
      if (!closed.length) continue;
      if (flagged.length === c.n) {
        const [hx, hy] = closed[0];
        if (!grid[hy][hx].mine) return {x: hx, y: hy, kind: 'safe', reason: `(${x + 1},${y + 1}) 旁雷已标满，绿色格安全`};
        return {x: x, y: y, kind: 'error', reason: `(${x + 1},${y + 1}) 附近有旗标错啦，先检查红旗`};
      }
      if (flagged.length + closed.length === c.n) {
        const [hx, hy] = closed[0];
        return {x: hx, y: hy, kind: 'mine', reason: `(${x + 1},${y + 1}) 剩余未翻格必为雷，建议插旗`};
      }
    }
  }
  // Pass 2: Pick an unrevealed safe cell adjacent to opened frontier, or any safe cell
  let fallback = null;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const c = grid[y][x];
      if (c.open || c.mine || c.flag) continue;
      if (!fallback) fallback = {x, y, kind: 'safe', reason: '建议翻开绿色高亮的安全格'};
      if (around(x, y).some(([a, b]) => grid[b][a].open)) {
        return {x, y, kind: 'safe', reason: '建议翻开绿色高亮的安全格'};
      }
    }
  }
  return fallback;
}

export default {
  id: 'mines', name: '扫雷', icon: 'bomb', art: '💣', accent: '#7d8ca3', accentLight: '#e6effc', note: `${N}×${N}，${MINES} 个雷`, unit: '秒', lower: true,
  how: '点开格子；长按（电脑上右键）或打开「插旗」再点是插旗。数字旁的旗插够了，点数字能一次翻开周围；支持逻辑提示与每日一题。',
  make({doc, win, host, api, saved}) {
    const el = doc.createElement('div');
    el.className = 'mines';
    el.style.setProperty('--n', N);
    host.append(el);
    host.insertAdjacentHTML('beforeend',
      '<div class="actions mines-tools">' +
        '<button type="button" class="chip-button" data-mines="flag" aria-pressed="false">' + icon('flag') + '插旗</button>' +
        '<button type="button" class="chip-button" data-mines="hint">提示</button>' +
        '<button type="button" class="chip-button" data-mines="daily" aria-pressed="false">每日一题</button>' +
        '<span class="game-status" data-mines-left></span>' +
      '</div>' +
      '<p class="game-status mines-msg" data-mines-msg></p>');
    let grid, elapsedMs = 0, segmentStart = 0, isPaused = false, over, flagging = false, daily = false, clock = 0, press = null, hintCell = null, errCell = null, msgText = '';
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const activeElapsedMs = () => elapsedMs + (segmentStart ? Math.max(0, Date.now() - segmentStart) : 0);
    const seconds = () => grid ? Math.max(1, Math.round(activeElapsedMs() / 1000)) : 0;
    const stopClock = () => { if (clock) { win.clearInterval(clock); clock = 0; } };
    const startClock = () => {
      stopClock();
      if (!grid || over || isPaused) return;
      if (!segmentStart) segmentStart = Date.now();
      clock = win.setInterval(() => api.score(seconds()), 1000);
    };
    const clearPress = () => { if (press) { win.clearTimeout(press.timer); press = null; } };
    const msgEl = host.querySelector('[data-mines-msg]');
    const dailyBtn = host.querySelector('[data-mines="daily"]');
    function setMsg(t = '') { msgText = t; if (msgEl) msgEl.textContent = t; }
    function draw() {
      el.innerHTML = (grid || Array.from({length: N}, () => Array.from({length: N}, () => ({})))).flatMap((row, y) => row.map((c, x) => {
        const shown = c.open ? (c.mine ? '💥' : c.n || '') : over && c.mine ? '💣' : c.flag ? '🚩' : '';
        const overFlag = grid && c.open && c.n > 0 && around(x, y).filter(([a, b]) => grid[b][a].flag).length > c.n;
        const isHint = hintCell && hintCell.x === x && hintCell.y === y;
        const isErr = errCell && errCell.x === x && errCell.y === y;
        const cls = `mine${c.open ? ' open' : ''}${c.open && c.mine ? ' boom' : ''}${overFlag ? ' is-overflag' : ''}${isHint ? (hintCell.kind === 'mine' ? ' is-hint-mine' : ' is-hint-safe') : ''}${isErr && !reduced() ? ' is-err-shake' : ''}`;
        return `<button type="button" class="${cls}" data-x="${x}" data-y="${y}"${c.open && c.n ? ` data-n="${c.n}"` : ''} aria-label="${x + 1} 列 ${y + 1} 行">${shown}</button>`;
      })).join('');
      const flags = grid ? grid.flat().filter(c => c.flag).length : 0;
      const safeOpen = grid ? grid.flat().filter(c => c.open && !c.mine).length : 0;
      const pct = Math.round((safeOpen / (N * N - MINES)) * 100);
      host.querySelector('[data-mines-left]').textContent = `${daily ? '每日 · ' : ''}剩 ${MINES - flags} 雷 · ${pct}%`;
      if (dailyBtn) dailyBtn.setAttribute('aria-pressed', String(daily));
      errCell = null;
    }
    function finish(won) {
      if (segmentStart) { elapsedMs += Math.max(0, Date.now() - segmentStart); segmentStart = 0; }
      over = true; isPaused = false; hintCell = null; stopClock(); clearPress(); draw();
      if (!won) api.sound?.('boom');
      else api.sound?.('stageClear');
      api.over(won ? {score: seconds(), win: true, text: `${daily ? `今日每日扫雷（${dailyKey()}）通关！` : ''}用了 ${seconds()} 秒排完了雷`} : {text: '踩到雷了'});
    }
    function check() { if (grid.flat().every(c => c.mine || c.open)) finish(true); }
    function ensureBoard(x, y) {
      if (grid) return;
      grid = daily ? layMines(x, y, MINES, dailyInt('mines')) : layMines(x, y);
      elapsedMs = 0;
      segmentStart = Date.now();
      isPaused = false;
      startClock();
      api.score(1);
    }
    function open(x, y) {
      if (over || isPaused) return;
      ensureBoard(x, y);
      hintCell = null;
      const c = grid[y][x];
      if (flagging && !c.open) { c.flag = !c.flag; api.sound?.('flag'); setMsg(''); draw(); return; }
      if (c.open && c.n) {
        const near = around(x, y);
        const flagCount = near.filter(([a, b]) => grid[b][a].flag).length;
        if (flagCount > c.n) {
          errCell = {x, y};
          api.sound?.('warn');
          setMsg(`(${x + 1},${y + 1}) 周围插了 ${flagCount} 面旗，超过数字 ${c.n}！`);
          draw();
          return;
        }
        if (flagCount === c.n) {
          for (const [a, b] of near) if (openAt(grid, a, b) < 0) return finish(false);
          api.sound?.('open');
          setMsg('');
        } else {
          errCell = {x, y};
          api.sound?.('miss');
          setMsg(`还需标出 ${c.n - flagCount} 个雷才能双击展开`);
        }
        draw(); check(); return;
      }
      if (openAt(grid, x, y) < 0) return finish(false);
      api.sound?.('open'); setMsg(''); draw(); check();
    }
    function flag(x, y) { if (over || isPaused || !grid || grid[y][x].open) return; hintCell = null; grid[y][x].flag = !grid[y][x].flag; api.sound?.('flag'); setMsg(''); draw(); }
    function doHint() {
      if (over || isPaused) return;
      if (!grid) { ensureBoard(4, 4); openAt(grid, 4, 4); api.sound?.('open'); setMsg('已为你开出安全起手区域'); draw(); check(); return; }
      const h = findMinesHint(grid);
      if (!h) return;
      hintCell = h;
      api.sound?.(h.kind === 'error' ? 'warn' : 'hintPing');
      setMsg(h.reason);
      draw();
    }
    const cellOf = e => { const b = e.target.closest('.mine'); return b ? [Number(b.dataset.x), Number(b.dataset.y)] : null; };
    el.addEventListener('pointerdown', e => { const at = cellOf(e); if (!at) return; if (press) win.clearTimeout(press.timer); if (e.button > 0) { press = null; return; } press = {at, timer: win.setTimeout(() => { press.long = true; flag(...at); }, 420)}; });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, () => { if (press) win.clearTimeout(press.timer); });
    el.addEventListener('click', e => { const at = cellOf(e); if (!at) return; if (press?.long) { press = null; return; } press = null; open(...at); });
    el.addEventListener('contextmenu', e => { const at = cellOf(e); if (!at) return; e.preventDefault(); if (press) { win.clearTimeout(press.timer); if (!press.long) { press.long = true; flag(...at); } } else flag(...at); });
    host.addEventListener('click', e => {
      const act = e.target.closest('[data-mines]')?.dataset.mines;
      if (act === 'flag') {
        flagging = !flagging;
        e.target.closest('[data-mines]').setAttribute('aria-pressed', String(flagging));
      } else if (act === 'hint') {
        doHint();
      } else if (act === 'daily') {
        daily = !daily;
        api.sound?.('tap');
        restart(daily);
      }
    });
    function restart(isDaily = daily) {
      stopClock(); clearPress();
      daily = !!isDaily;
      grid = null; elapsedMs = 0; segmentStart = 0; isPaused = false; over = false; hintCell = null; errCell = null;
      api.score(0);
      if (daily) {
        grid = layMines(4, 4, MINES, dailyInt('mines'));
        openAt(grid, 4, 4);
        segmentStart = Date.now();
        startClock();
        api.score(1);
        setMsg(`今日每日扫雷（${dailyKey()}）已开局`);
      } else {
        setMsg('');
      }
      draw();
    }
    function pause() {
      clearPress();
      if (over || !grid || isPaused) { stopClock(); return false; }
      if (segmentStart) { elapsedMs += Math.max(0, Date.now() - segmentStart); segmentStart = 0; }
      isPaused = true;
      stopClock();
      return true;
    }
    function resume() {
      if (over || !isPaused) return;
      isPaused = false;
      if (!grid) return;
      segmentStart = Date.now();
      startClock();
      api.score(seconds());
    }
    // The game left off: its time goes on from where it was.
    if (saved?.grid?.length === N) {
      grid = saved.grid; daily = !!saved.daily; elapsedMs = Math.max(0, Number(saved.elapsed) || 0); segmentStart = Date.now(); isPaused = false; over = false;
      startClock(); api.score(seconds());
      setMsg(daily ? `继续今日每日扫雷` : '');
      draw();
    } else restart(false);
    return {restart: () => restart(daily), pause, resume, state: () => over || !grid ? null : {grid, daily, elapsed: activeElapsedMs()}, dispose() { stopClock(); clearPress(); host.innerHTML = ''; }};
  },
};

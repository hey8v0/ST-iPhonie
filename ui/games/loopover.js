// 魔方滑格 (Loopover — 2D Cyclic Sliding Rubik's Grid):
// Slide entire rows or columns cyclically (wrapping around edge-to-edge) to restore 1..N² in order!
// Features 3×3 / 4×4 / 5×5 sizes, sunlit bilinear color map, drag-to-shift + perimeter nudge arrows,
// target tile locator, timer, undo, and guaranteed-solvable scrambles.

const SIZES = Object.freeze([
  {n: 3, label: '3×3 入门', scramble: 28, bonus: 600},
  {n: 4, label: '4×4 标准', scramble: 48, bonus: 1200},
  {n: 5, label: '5×5 宗师', scramble: 72, bonus: 2000},
]);

export function createLoopoverGrid(n) {
  return Array.from({length: n * n}, (_, i) => i + 1);
}

/** Shifts row `r` cyclically by `dir` (+1 right, -1 left). */
export function shiftRow(grid, n, r, dir) {
  const out = grid.slice();
  const base = r * n;
  const step = ((dir % n) + n) % n;
  for (let c = 0; c < n; c++) {
    out[base + ((c + step) % n)] = grid[base + c];
  }
  return out;
}

/** Shifts column `c` cyclically by `dir` (+1 down, -1 up). */
export function shiftCol(grid, n, c, dir) {
  const out = grid.slice();
  const step = ((dir % n) + n) % n;
  for (let r = 0; r < n; r++) {
    out[((r + step) % n) * n + c] = grid[r * n + c];
  }
  return out;
}

export function isLoopoverSolved(grid) {
  for (let i = 0; i < grid.length; i++) if (grid[i] !== i + 1) return false;
  return true;
}

/** Scrambles using real cyclic shifts so parity is 100% solvable for every grid size (even 4×4!). */
export function scrambleLoopover(n, steps = 40, rng = Math.random) {
  let g = createLoopoverGrid(n);
  let lastAxis = -1, lastIdx = -1, lastDir = 0;
  for (let i = 0; i < steps; i++) {
    const axis = rng() < 0.5 ? 0 : 1; // 0 = row, 1 = col
    const idx = Math.floor(rng() * n);
    let dir = rng() < 0.5 ? 1 : -1;
    if (axis === lastAxis && idx === lastIdx && dir === -lastDir) dir = -dir;
    g = axis === 0 ? shiftRow(g, n, idx, dir) : shiftCol(g, n, idx, dir);
    lastAxis = axis; lastIdx = idx; lastDir = dir;
  }
  if (isLoopoverSolved(g)) g = shiftCol(shiftRow(g, n, 0, 1), n, 0, 1);
  return g;
}

/** Vivid HSL 2D color mapping for tile value `v` (1..n*n) so every tile stays crisp and luminous without muddy midtones. */
function tileColors(v, n) {
  const homeR = Math.floor((v - 1) / n);
  const homeC = (v - 1) % n;
  const rx = n > 1 ? homeC / (n - 1) : 0;
  const ry = n > 1 ? homeR / (n - 1) : 0;
  // Smooth rainbow sweep along rows (coral -> amber -> emerald -> sky -> violet) with sunny column shift
  const hue = Math.round((348 + ry * 255 + rx * 42) % 360);
  const sat = Math.round(78 + (1 - ry) * 10);
  const lit = Math.round(57 + rx * 8 - ry * 3);
  const bg = `hsl(${hue}, ${sat}%, ${lit}%)`;
  const fg = (hue >= 36 && hue <= 76 && lit >= 55) ? '#252936' : '#ffffff';
  return {bg, fg};
}

export default {
  id: 'loopover', name: '魔方滑格', icon: 'arcloopover', art: '🌀',
  accent: '#2ea8e6', accentLight: '#dcf6ff', continuous: true,
  note: '2D 循环滑动平面魔方',
  how: '拖动任意一行或一列（或点边缘箭头），整行整列循环首尾相接滑动！把 1 到 N² 按顺序归位，相同色系会连成彩虹渐变。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'lp-wrap';
    host.append(root);

    let size = 4;
    let grid = [];
    let moves = 0;
    let elapsed = 0;
    let solved = false;
    let undoStack = [];
    let focusCell = 0;
    let showGuide = false;
    let bestScore = 0;
    let tickTimer = 0;
    let drag = null;
    let lastShift = null; // {axis, idx, dir}
    let statusText = '';

    const fmtTime = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

    function stopTimer() {
      if (tickTimer) { win.clearInterval(tickTimer); tickTimer = 0; }
    }

    function ensureTimer() {
      if (tickTimer || solved) return;
      tickTimer = win.setInterval(() => {
        if (solved) { stopTimer(); return; }
        elapsed++;
        const el = root.querySelector('[data-lp-time]');
        if (el) el.textContent = fmtTime(elapsed);
      }, 1000);
    }

    function startNew(nextSize = size, keepBest = true) {
      stopTimer();
      size = SIZES.some(s => s.n === nextSize) ? nextSize : 4;
      const cfg = SIZES.find(s => s.n === size);
      grid = scrambleLoopover(size, cfg.scramble);
      moves = 0;
      elapsed = 0;
      solved = false;
      undoStack = [];
      focusCell = 0;
      lastShift = null;
      if (!keepBest) { bestScore = 0; api.score(0); }
      statusText = `拖任意行/列循环滑动，还原 1–${size * size}`;
      api.hideOver();
      render();
      api.save();
    }

    function applyShift(axis, idx, dir) {
      if (solved) return;
      ensureTimer();
      undoStack.push({axis, idx, dir});
      if (undoStack.length > 240) undoStack.shift();
      grid = axis === 'r' ? shiftRow(grid, size, idx, dir) : shiftCol(grid, size, idx, dir);
      moves++;
      lastShift = {axis, idx, dir};
      api.sound('cubeTurn', {step: idx + (axis === 'c' ? 2 : 0)});

      if (isLoopoverSolved(grid)) {
        solved = true;
        stopTimer();
        const cfg = SIZES.find(s => s.n === size) || SIZES[1];
        const pts = Math.max(150, cfg.bonus - moves * 5 - elapsed * 2);
        bestScore = Math.max(bestScore, pts);
        api.score(bestScore);
        api.sound('stageClear');
        statusText = `完美复原！${size}×${size} 用了 ${moves} 步 · ${fmtTime(elapsed)}`;
        render();
        api.over({score: pts, win: true, text: `${size}×${size} 平面魔方复原！${moves} 步 · ${fmtTime(elapsed)}`, goOn: true});
        return;
      }

      const inPlace = grid.filter((v, i) => v === i + 1).length;
      statusText = `已归位 ${inPlace} / ${size * size} · 第 ${moves} 步`;
      render();
      api.save();
    }

    function doUndo() {
      if (!undoStack.length || solved) return;
      const prev = undoStack.pop();
      grid = prev.axis === 'r' ? shiftRow(grid, size, prev.idx, -prev.dir) : shiftCol(grid, size, prev.idx, -prev.dir);
      moves = Math.max(0, moves - 1);
      lastShift = null;
      api.sound('undo');
      statusText = `已撤回 · 当前 ${moves} 步`;
      render();
      api.save();
    }

    function render() {
      const nextMissing = showGuide ? grid.findIndex((v, i) => v !== i + 1) + 1 : 0;
      const sizeTabs = SIZES.map(s => `<button type="button" data-lp-size="${s.n}" aria-pressed="${size === s.n}">${s.label}</button>`).join('');

      const topBtns = Array.from({length: size}, (_, c) =>
        `<button type="button" class="lp-arrow" data-lp-shift="c,${c},-1" aria-label="第 ${c + 1} 列上滑">▲</button>`).join('');
      const botBtns = Array.from({length: size}, (_, c) =>
        `<button type="button" class="lp-arrow" data-lp-shift="c,${c},1" aria-label="第 ${c + 1} 列下滑">▼</button>`).join('');
      const leftBtns = Array.from({length: size}, (_, r) =>
        `<button type="button" class="lp-arrow" data-lp-shift="r,${r},-1" aria-label="第 ${r + 1} 行左滑">◀</button>`).join('');
      const rightBtns = Array.from({length: size}, (_, r) =>
        `<button type="button" class="lp-arrow" data-lp-shift="r,${r},1" aria-label="第 ${r + 1} 行右滑">▶</button>`).join('');

      const cells = grid.map((val, idx) => {
        const r = Math.floor(idx / size), c = idx % size;
        const {bg, fg} = tileColors(val, size);
        const correct = val === idx + 1;
        const isTarget = nextMissing > 0 && val === nextMissing;
        const isHome = nextMissing > 0 && idx === nextMissing - 1;
        const isShifted = lastShift && ((lastShift.axis === 'r' && lastShift.idx === r) || (lastShift.axis === 'c' && lastShift.idx === c));
        return `<button type="button" class="lp-tile${correct ? ' is-ok' : ''}${isTarget ? ' is-target' : ''}${isHome ? ' is-home' : ''}${isShifted ? ' is-shifted' : ''}${idx === focusCell ? ' is-focus' : ''}" data-lp-cell="${idx}" data-r="${r}" data-c="${c}" style="background:${bg};color:${fg}" aria-label="第 ${r + 1} 行第 ${c + 1} 列 数字 ${val}${correct ? ' 已归位' : ''}"><span>${val}</span>${isHome ? '<i>落</i>' : ''}</button>`;
      }).join('');

      root.innerHTML = `<div class="lp-sizes" role="group" aria-label="棋盘尺寸">${sizeTabs}</div>
      <div class="lp-hud">
        <span class="lp-pill">步数 <b>${moves}</b></span>
        <span class="lp-pill">计时 <b data-lp-time>${fmtTime(elapsed)}</b></span>
      </div>
      <div class="lp-status" role="status">${statusText}</div>
      <div class="lp-rig" style="--lp-n:${size}">
        <span class="lp-corner" aria-hidden="true"></span>
        <div class="lp-rim lp-rim-h">${topBtns}</div>
        <span class="lp-corner" aria-hidden="true"></span>
        <div class="lp-rim lp-rim-v">${leftBtns}</div>
        <div class="lp-grid" data-lp-grid role="grid" aria-label="魔方滑格 ${size}×${size}">${cells}</div>
        <div class="lp-rim lp-rim-v">${rightBtns}</div>
        <span class="lp-corner" aria-hidden="true"></span>
        <div class="lp-rim lp-rim-h">${botBtns}</div>
        <span class="lp-corner" aria-hidden="true"></span>
      </div>
      <div class="lp-tools">
        <button type="button" class="chip-button" data-lp-act="undo"${undoStack.length && !solved ? '' : ' disabled'}>撤回</button>
        <button type="button" class="chip-button" data-lp-act="guide" aria-pressed="${showGuide}">${showGuide ? '隐藏定位' : '定位目标'}</button>
        <button type="button" class="chip-button" data-lp-act="scramble">重新打乱</button>
      </div>`;
    }

    root.addEventListener('pointerdown', e => {
      const tile = e.target.closest('[data-lp-cell]');
      if (!tile || solved) return;
      const r = Number(tile.dataset.r), c = Number(tile.dataset.c);
      focusCell = r * size + c;
      drag = {r, c, x: e.clientX, y: e.clientY, axis: ''};
      tile.setPointerCapture?.(e.pointerId);
    });

    root.addEventListener('pointermove', e => {
      if (!drag || solved) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      const stepPx = Math.max(24, 150 / size);
      if (!drag.axis && Math.hypot(dx, dy) < 16) return;
      if (!drag.axis) drag.axis = Math.abs(dx) >= Math.abs(dy) ? 'r' : 'c';
      if (drag.axis === 'r' && Math.abs(dx) >= stepPx) {
        const dir = dx > 0 ? 1 : -1;
        applyShift('r', drag.r, dir);
        drag.x = e.clientX;
        drag.y = e.clientY;
      } else if (drag.axis === 'c' && Math.abs(dy) >= stepPx) {
        const dir = dy > 0 ? 1 : -1;
        applyShift('c', drag.c, dir);
        drag.x = e.clientX;
        drag.y = e.clientY;
      }
    });

    root.addEventListener('pointerup', () => { drag = null; });
    root.addEventListener('pointercancel', () => { drag = null; });

    root.addEventListener('click', e => {
      const sz = e.target.closest('[data-lp-size]');
      if (sz) { api.sound('tap'); startNew(Number(sz.dataset.lpSize), true); return; }
      const sh = e.target.closest('[data-lp-shift]');
      if (sh) {
        const [axis, idx, dir] = sh.dataset.lpShift.split(',');
        applyShift(axis, Number(idx), Number(dir));
        return;
      }
      const act = e.target.closest('[data-lp-act]')?.dataset.lpAct;
      if (act === 'undo') doUndo();
      else if (act === 'guide') { showGuide = !showGuide; api.sound('tap'); render(); }
      else if (act === 'scramble') { api.sound('rattle'); startNew(size, true); }
    });

    function key(e) {
      if (solved) return false;
      const r = Math.floor(focusCell / size), c = focusCell % size;
      if (e.key === 'ArrowLeft' || e.key === 'a') { applyShift('r', r, -1); return true; }
      if (e.key === 'ArrowRight' || e.key === 'd') { applyShift('r', r, 1); return true; }
      if (e.key === 'ArrowUp' || e.key === 'w') { applyShift('c', c, -1); return true; }
      if (e.key === 'ArrowDown' || e.key === 's') { applyShift('c', c, 1); return true; }
      if (e.key === 'z' || e.key === 'Z') { doUndo(); return true; }
      return false;
    }

    if (saved && Array.isArray(saved.grid) && Number.isInteger(saved.size) && saved.grid.length === saved.size * saved.size) {
      size = saved.size;
      grid = saved.grid.slice();
      moves = Number(saved.moves) || 0;
      elapsed = Number(saved.elapsed) || 0;
      bestScore = Number(saved.bestScore) || 0;
      solved = isLoopoverSolved(grid);
      statusText = solved ? '本局已复原，可重新打乱' : `已恢复进度 · 第 ${moves} 步`;
      api.score(bestScore);
      render();
      if (!solved && moves > 0) ensureTimer();
    } else {
      startNew(4, false);
    }

    return {
      restart: () => startNew(size, true),
      pause: () => { drag = null; if (solved || !tickTimer) return false; stopTimer(); return true; },
      resume: () => { if (!solved && moves > 0) ensureTimer(); },
      key,
      state: () => solved ? null : {size, grid, moves, elapsed, bestScore},
      dispose: stopTimer,
    };
  },
};

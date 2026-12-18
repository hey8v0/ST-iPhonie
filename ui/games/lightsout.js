// 灭灯矩阵 (Lights Out — GF(2) & GF(3) Glowing LED Matrix):
// Press any LED button to toggle itself and its 4 orthogonal neighbors!
// Modes: 3×3 入门 / 4×4 进阶 / 5×5 经典 (mod-2) + 4×4 三态彩灯 (mod-3: 灭 → 冰蓝 → 琥珀金).
// Reverse-generated 100% solvable puzzles + exact Gaussian elimination over GF(2)/GF(3)
// enumerating the nullspace to guarantee the true shortest-click hint!

import {dailyKey, dailyRng} from './kit.js';

export const LO_MODES = Object.freeze([
  {key: '3x3', label: '3×3', n: 3, states: 2, scramble: 6, mult: 1},
  {key: '4x4', label: '4×4', n: 4, states: 2, scramble: 10, mult: 2},
  {key: '5x5', label: '5×5', n: 5, states: 2, scramble: 14, mult: 3},
  {key: '4x4t', label: '三态 4×4', n: 4, states: 3, scramble: 10, mult: 4},
]);

/** Toggles index `idx` and its 4 orthogonal neighbors modulo `states` (2 or 3). */
export function toggleLights(board, n, idx, states = 2, delta = 1) {
  const out = board.slice();
  const r = Math.floor(idx / n), c = idx % n;
  const targets = [[r, c], [r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]];
  for (const [nr, nc] of targets) {
    if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
      const k = nr * n + nc;
      out[k] = (out[k] + delta + states) % states;
    }
  }
  return out;
}

export function isLightsCleared(board) {
  return board.every(v => v === 0);
}

/** Exact Gaussian elimination over GF(p) (p = 2 or 3) to find the minimum total-presses solution!
 *  Returns array of length n*n where out[i] is how many times to press cell i (0..p-1), or null if unsolvable. */
export function solveLightsOut(board, n, states = 2) {
  const m = n * n;
  const p = states;
  // Build augmented matrix [A | b] where A * x ≡ -board (mod p) so board + A * x ≡ 0 (mod p)
  const mat = Array.from({length: m}, (_, row) => {
    const line = new Int8Array(m + 1);
    const r = Math.floor(row / n), c = row % n;
    for (const [nr, nc] of [[r, c], [r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]]) {
      if (nr >= 0 && nr < n && nc >= 0 && nc < n) line[nr * n + nc] = 1;
    }
    line[m] = (p - (board[row] % p)) % p;
    return line;
  });

  const pivotCol = new Int16Array(m).fill(-1);
  const isPivotCol = new Uint8Array(m);
  let r = 0;

  for (let col = 0; col < m && r < m; col++) {
    let sel = -1;
    for (let i = r; i < m; i++) {
      if (mat[i][col] !== 0) { sel = i; break; }
    }
    if (sel < 0) continue;
    [mat[r], mat[sel]] = [mat[sel], mat[r]];
    // In GF(2), inv(1)=1. In GF(3), inv(1)=1, inv(2)=2! So inv(v) = v for p in {2, 3}!
    const inv = mat[r][col];
    if (inv !== 1) {
      for (let j = col; j <= m; j++) mat[r][j] = (mat[r][j] * inv) % p;
    }
    for (let i = 0; i < m; i++) {
      if (i === r || mat[i][col] === 0) continue;
      const factor = mat[i][col];
      for (let j = col; j <= m; j++) {
        mat[i][j] = ((mat[i][j] - factor * mat[r][j]) % p + p) % p;
      }
    }
    pivotCol[r] = col;
    isPivotCol[col] = 1;
    r++;
  }

  // Consistency check
  for (let i = r; i < m; i++) {
    if (mat[i][m] !== 0) return null;
  }

  // Free columns (nullspace): for 3x3..5x5 mod 2/3, freeCols.length <= 4 (at most 81 combos!)
  const freeCols = [];
  for (let c = 0; c < m; c++) if (!isPivotCol[c]) freeCols.push(c);

  const particular = new Int8Array(m);
  for (let i = 0; i < r; i++) particular[pivotCol[i]] = mat[i][m];

  const basis = freeCols.map(fc => {
    const vec = new Int8Array(m);
    vec[fc] = 1;
    for (let i = 0; i < r; i++) {
      vec[pivotCol[i]] = (p - mat[i][fc]) % p;
    }
    return vec;
  });

  // Search nullspace for minimum-presses vector
  let best = null, bestWeight = Infinity;
  const maxEnum = freeCols.length <= 4 ? p ** freeCols.length : 1;
  const cur = new Int8Array(m);

  for (let mask = 0; mask < maxEnum; mask++) {
    cur.set(particular);
    let tmp = mask;
    for (let k = 0; k < freeCols.length && maxEnum > 1; k++) {
      const coef = tmp % p;
      tmp = Math.floor(tmp / p);
      if (coef) {
        const b = basis[k];
        for (let j = 0; j < m; j++) cur[j] = (cur[j] + coef * b[j]) % p;
      }
    }
    let w = 0;
    for (let j = 0; j < m; j++) w += cur[j];
    if (w < bestWeight) {
      bestWeight = w;
      best = Array.from(cur);
    }
  }
  return best;
}

/** Reverse-generates a guaranteed 100%-solvable puzzle with non-zero lights. */
export function generateLightsPuzzle(n, states = 2, clicks = 8, rng = Math.random) {
  const m = n * n;
  let board = new Array(m).fill(0);
  const picked = new Set();
  const target = Math.min(m, Math.max(3, clicks));
  let guard = 0;
  while (picked.size < target && guard < 100) {
    guard++;
    const idx = Math.floor(rng() * m);
    if (picked.has(idx)) continue;
    picked.add(idx);
    const times = states === 3 ? (rng() < 0.5 ? 1 : 2) : 1;
    board = toggleLights(board, n, idx, states, times);
  }
  if (isLightsCleared(board)) {
    board = toggleLights(board, n, Math.floor(m / 2), states, 1);
  }
  return board;
}

export default {
  id: 'lightsout', name: '灭灯矩阵', icon: 'arclightsout', art: '💡',
  accent: '#f5a623', accentLight: '#fff3c7', continuous: true,
  note: '反推线性代数矩阵全灭挑战',
  how: '点亮或熄灭一个 LED 按键，会同时翻转它和上下左右相邻四颗灯！把全部灯光熄灭即过关；支持 3×3 / 4×4 / 5×5 与高阶三态彩灯，内置矩阵算法最优步数提示。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'lo-wrap';
    host.append(root);

    let modeKey = '4x4';
    let board = [];
    let initial = [];
    let moves = 0;
    let par = 0;
    let streak = 0;
    let totalScore = 0;
    let hintIdx = -1;
    let rippleSet = new Set();
    let solved = false;
    let daily = false;
    let statusText = '';
    const reduced = api.lightMotion || (() => win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    const mode = () => LO_MODES.find(m => m.key === modeKey) || LO_MODES[1];

    function calcPar(b) {
      const sol = solveLightsOut(b, mode().n, mode().states);
      return sol ? sol.reduce((a, v) => a + v, 0) : 0;
    }

    function startNew({nextMode = modeKey, keepScore = false, sameBoard = false, isDaily = false} = {}) {
      modeKey = LO_MODES.some(m => m.key === nextMode) ? nextMode : '4x4';
      const m = mode();
      daily = !!isDaily;
      if (!keepScore) { totalScore = 0; streak = 0; api.score(0); }
      board = sameBoard && initial.length === m.n * m.n
        ? initial.slice()
        : generateLightsPuzzle(m.n, m.states, m.scramble, daily ? dailyRng('lightsout:' + m.key) : Math.random);
      if (!sameBoard) initial = board.slice();
      moves = 0;
      par = calcPar(board);
      hintIdx = -1;
      rippleSet = new Set();
      solved = false;
      api.hideOver();
      const prefix = daily ? `每日矩阵（${dailyKey()}）· ` : '';
      statusText = m.states === 3
        ? `${prefix}三态循环：灭 → 冰蓝 → 琥珀金 · 最优 ${par} 步`
        : `${prefix}熄灭全部灯格 · 理论最优 ${par} 步`;
      render();
      api.save();
    }

    function press(idx) {
      if (solved) return;
      const m = mode();
      if (idx < 0 || idx >= m.n * m.n) return;
      board = toggleLights(board, m.n, idx, m.states, 1);
      moves++;
      hintIdx = -1;
      const r = Math.floor(idx / m.n), c = idx % m.n;
      rippleSet = new Set(
        [[r, c], [r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]]
          .filter(([nr, nc]) => nr >= 0 && nr < m.n && nc >= 0 && nc < m.n)
          .map(([nr, nc]) => nr * m.n + nc)
      );
      api.sound('ledPulse', {state: board[idx], step: r + c});

      if (isLightsCleared(board)) {
        solved = true;
        streak++;
        const perfect = moves <= par;
        const gain = m.mult * (perfect ? 200 : 120) + Math.min(5, streak - 1) * 30;
        totalScore += gain;
        api.score(totalScore);
        api.sound('stageClear');
        statusText = `${perfect ? '完美最优解！' : '全部熄灭！'}用了 ${moves} 步（最优 ${par} 步）· +${gain} 分`;
        render();
        api.save();
        return;
      }

      const lit = board.filter(v => v > 0).length;
      statusText = `还剩 ${lit} 颗亮灯 · 已按 ${moves} 步（初始最优 ${par} 步）`;
      render();
      api.save();
    }

    function doHint() {
      if (solved) return;
      const m = mode();
      const sol = solveLightsOut(board, m.n, m.states);
      if (!sol) { statusText = '当前无解'; api.sound('miss'); render(); return; }
      const idx = sol.findIndex(v => v > 0);
      if (idx < 0) return;
      hintIdx = idx;
      const rem = sol.reduce((a, v) => a + v, 0);
      const r = Math.floor(idx / m.n) + 1, c = (idx % m.n) + 1;
      statusText = `提示：按第 ${r} 行第 ${c} 列${sol[idx] === 2 ? '（连按 2 下）' : ''} · 距全灭还需 ${rem} 步`;
      api.sound('hintPing');
      render();
    }

    function render() {
      const m = mode();
      const modeTabs = LO_MODES.map(item =>
        `<button type="button" data-lo-mode="${item.key}" aria-pressed="${modeKey === item.key}">${item.label}</button>`).join('');

      const cells = board.map((v, i) => {
        const r = Math.floor(i / m.n) + 1, c = (i % m.n) + 1;
        const stLabel = v === 0 ? '灭' : v === 1 ? (m.states === 3 ? '冰蓝' : '亮') : '琥珀金';
        return `<button type="button" class="lo-pad is-s${v}${hintIdx === i ? ' is-hint' : ''}${rippleSet.has(i) && !reduced() ? ' is-ripple' : ''}" data-lo-idx="${i}" aria-label="第 ${r} 行第 ${c} 列 ${stLabel}" aria-pressed="${v > 0}">
          <span class="lo-core"></span>
        </button>`;
      }).join('');

      const totalCells = board.length || 1;
      const offCount = board.filter(v => v === 0).length;
      const pct = Math.round((offCount / totalCells) * 100);
      const legend = m.states === 3
        ? `<div class="lo-legend"><span><i class="is-s0"></i>灭</span><span>→</span><span><i class="is-s1"></i>冰蓝</span><span>→</span><span><i class="is-s2"></i>琥珀金</span><span>→ 灭</span></div>`
        : '';

      root.innerHTML = `<div class="lo-modes" role="group" aria-label="矩阵模式">${modeTabs}</div>
      <div class="lo-hud">
        <span class="lo-pill">已灭 <b>${offCount}/${totalCells}</b> (${pct}%)</span>
        <span class="lo-pill">步数 <b>${moves}</b> / 最优 ${par}</span>
      </div>
      <div class="puzzle-prog" aria-hidden="true"><i style="width:${pct}%"></i></div>
      <div class="lo-status" role="status">${statusText}</div>
      <div class="lo-console">
        <div class="lo-grid" style="--lo-n:${m.n}" role="grid" aria-label="灭灯矩阵 ${m.label}">${cells}</div>
        ${legend}
      </div>
      <div class="lo-tools">
        <button type="button" class="chip-button" data-lo-act="hint"${solved ? ' disabled' : ''}>提示</button>
        <button type="button" class="chip-button" data-lo-act="daily" aria-pressed="${daily}">每日</button>
        <button type="button" class="chip-button" data-lo-act="retry"${solved || moves === 0 ? ' disabled' : ''}>重置</button>
        <button type="button" class="${solved ? 'primary' : 'chip-button'}" data-lo-act="next">${solved ? '下一题' : '换一题'}</button>
      </div>`;
    }

    root.addEventListener('click', e => {
      const mBtn = e.target.closest('[data-lo-mode]');
      if (mBtn) {
        if (mBtn.dataset.loMode !== modeKey) {
          api.sound('tap');
          startNew({nextMode: mBtn.dataset.loMode, keepScore: true});
        }
        return;
      }
      const pad = e.target.closest('[data-lo-idx]');
      if (pad) { press(Number(pad.dataset.loIdx)); return; }
      const act = e.target.closest('[data-lo-act]')?.dataset.loAct;
      if (act === 'hint') doHint();
      else if (act === 'daily') { api.sound('tap'); startNew({keepScore: true, isDaily: !daily}); }
      else if (act === 'retry') { api.sound('tap'); startNew({keepScore: true, sameBoard: true, isDaily: daily}); }
      else if (act === 'next') { api.sound('tap'); startNew({keepScore: true, isDaily: false}); }
    });

    if (saved && LO_MODES.some(m => m.key === saved.modeKey) && Array.isArray(saved.board)) {
      modeKey = saved.modeKey;
      const m = mode();
      if (saved.board.length === m.n * m.n) {
        board = saved.board.slice();
        initial = Array.isArray(saved.initial) && saved.initial.length === board.length ? saved.initial.slice() : board.slice();
        moves = Number(saved.moves) || 0;
        par = Number(saved.par) || calcPar(initial);
        streak = Number(saved.streak) || 0;
        totalScore = Number(saved.totalScore) || 0;
        solved = isLightsCleared(board);
        api.score(totalScore);
        statusText = solved ? '本关已通关，点下一题继续' : `已恢复进度 · 已按 ${moves} 步`;
        render();
      } else {
        startNew({keepScore: false});
      }
    } else {
      startNew({keepScore: false});
    }

    return {
      restart: () => startNew({keepScore: false}),
      state: () => solved && totalScore === 0 ? null : {modeKey, board, initial, moves, par, streak, totalScore},
      dispose: () => {},
    };
  },
};

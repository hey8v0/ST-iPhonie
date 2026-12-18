// 蜂巢连棋 (Hex — Nash's Zero-Draw Hexagonal Connection Strategy):
// Red (Player 1) connects Top edge <-> Bottom edge; Blue (Player 2) connects Left edge <-> Right edge.
// Supports 7×7 / 9×9 / 11×11 rhombus boards, 休闲 AI / 高手 AI / 双人同屏,
// authentic Pie Rule (交换红蓝) after Move 1, winning connected bridge highlight,
// and a 0-1 BFS / Dijkstra connection-distance + virtual-bridge AI.

import {thinkDelay} from './kit.js';

const HEX_DIRS = [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0]];
// Virtual 2-bridge offsets: two empty common neighbors guarantee unbreakable connection!
const BRIDGE_OFFSETS = [
  [-1, 2, [0, 1], [-1, 1]],
  [1, -2, [0, -1], [1, -1]],
  [1, 1, [0, 1], [1, 0]],
  [-1, -1, [0, -1], [-1, 0]],
  [2, -1, [1, 0], [1, -1]],
  [-2, 1, [-1, 0], [-1, 1]],
];

export function hexNeighbors(r, c, n) {
  const out = [];
  for (const [dr, dc] of HEX_DIRS) {
    const nr = r + dr, nc = c + dc;
    if (nr >= 0 && nr < n && nc >= 0 && nc < n) out.push(nr * n + nc);
  }
  return out;
}

/** Checks if `player` (1 = Red Top-Bottom, 2 = Blue Left-Right) has formed a winning connected chain.
 *  Returns the winning array of cell indices (shortest path) or null. */
export function checkHexWin(board, n, player) {
  const parent = new Int16Array(n * n).fill(-2);
  const q = new Int16Array(n * n);
  let head = 0, tail = 0;

  if (player === 1) {
    for (let c = 0; c < n; c++) {
      if (board[c] === 1) { parent[c] = -1; q[tail++] = c; }
    }
  } else {
    for (let r = 0; r < n; r++) {
      const idx = r * n;
      if (board[idx] === 2) { parent[idx] = -1; q[tail++] = idx; }
    }
  }

  while (head < tail) {
    const cur = q[head++];
    const r = Math.floor(cur / n), c = cur % n;
    if ((player === 1 && r === n - 1) || (player === 2 && c === n - 1)) {
      const path = [];
      let p = cur;
      while (p >= 0) { path.push(p); p = parent[p]; }
      return path;
    }
    for (const [dr, dc] of HEX_DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
      const ni = nr * n + nc;
      if (parent[ni] !== -2 || board[ni] !== player) continue;
      parent[ni] = cur;
      q[tail++] = ni;
    }
  }
  return null;
}

/** 0-1 BFS shortest empty-stone distance for `player` to connect across the board (0 = already won, >= 999 = blocked). */
export function hexConnectionDist(board, n, player) {
  const total = n * n;
  const opp = player === 1 ? 2 : 1;
  const dist = new Int16Array(total).fill(999);
  // Deque implemented with circular array of size 2*total+4
  const cap = total * 2 + 4;
  const dq = new Int16Array(cap);
  let head = total, tail = total;

  if (player === 1) {
    for (let c = 0; c < n; c++) {
      if (board[c] === opp) continue;
      const w = board[c] === 1 ? 0 : 1;
      dist[c] = w;
      if (w === 0) dq[--head] = c;
      else dq[tail++] = c;
    }
  } else {
    for (let r = 0; r < n; r++) {
      const idx = r * n;
      if (board[idx] === opp) continue;
      const w = board[idx] === 2 ? 0 : 1;
      dist[idx] = w;
      if (w === 0) dq[--head] = idx;
      else dq[tail++] = idx;
    }
  }

  let best = 999;
  while (head < tail) {
    const cur = dq[head++];
    const d = dist[cur];
    if (d >= best) continue;
    const r = Math.floor(cur / n), c = cur % n;
    if ((player === 1 && r === n - 1) || (player === 2 && c === n - 1)) {
      if (d < best) best = d;
      continue;
    }
    for (const [dr, dc] of HEX_DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
      const ni = nr * n + nc;
      if (board[ni] === opp) continue;
      const w = board[ni] === player ? 0 : 1;
      if (d + w < dist[ni]) {
        dist[ni] = d + w;
        if (w === 0) dq[--head] = ni;
        else dq[tail++] = ni;
      }
    }
  }
  return best;
}

/** Smart connection-distance + virtual-bridge AI for Hex (works for 7×7, 9×9, 11×11). */
export function chooseHexAi(board, n, player = 2, hard = true, rng = Math.random) {
  const empty = [];
  for (let i = 0; i < n * n; i++) if (board[i] === 0) empty.push(i);
  if (!empty.length) return -1;

  const opp = player === 1 ? 2 : 1;
  const center = (n - 1) / 2;

  // Immediate win check
  for (const idx of empty) {
    board[idx] = player;
    const win = checkHexWin(board, n, player);
    board[idx] = 0;
    if (win) return idx;
  }

  // Immediate block check (always block on hard, 75% on easy)
  for (const idx of empty) {
    board[idx] = opp;
    const oppWin = checkHexWin(board, n, opp);
    board[idx] = 0;
    if (oppWin && (hard || rng() < 0.75)) return idx;
  }

  // First stone near center if board is empty or has 1 stone
  const placedCount = n * n - empty.length;
  if (placedCount === 0) {
    const cr = Math.floor(center), cc = Math.floor(center);
    return cr * n + cc;
  }

  const baseMy = hexConnectionDist(board, n, player);
  const baseOpp = hexConnectionDist(board, n, opp);

  // Evaluate candidate empty cells (on 11x11, filter to active band + neighbors for speed < 8ms)
  const candidates = empty.length <= 64
    ? empty
    : empty.filter(idx => {
        const r = Math.floor(idx / n), c = idx % n;
        if (Math.abs(r - center) <= 2.5 && Math.abs(c - center) <= 2.5) return true;
        for (const [dr, dc] of HEX_DIRS) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < n && nc >= 0 && nc < n && board[nr * n + nc] !== 0) return true;
        }
        return false;
      });
  const pool = candidates.length ? candidates : empty;

  const scored = pool.map(idx => {
    const r = Math.floor(idx / n), c = idx % n;
    board[idx] = player;
    const myD = hexConnectionDist(board, n, player);
    const oppD = hexConnectionDist(board, n, opp);
    board[idx] = 0;

    // Virtual bridge & adjacency synergy
    let bridge = 0;
    let adjOwn = 0, adjOpp = 0;
    for (const [dr, dc] of HEX_DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
        const v = board[nr * n + nc];
        if (v === player) adjOwn++;
        else if (v === opp) adjOpp++;
      }
    }
    for (const [br, bc, [c1r, c1c], [c2r, c2c]] of BRIDGE_OFFSETS) {
      const tr = r + br, tc = c + bc;
      if (tr < 0 || tr >= n || tc < 0 || tc >= n) continue;
      if (board[tr * n + tc] !== player) continue;
      const e1 = board[(r + c1r) * n + (c + c1c)];
      const e2 = board[(r + c2r) * n + (c + c2c)];
      if (e1 === 0 && e2 === 0) bridge += 2.2;
      else if ((e1 === opp && e2 === 0) || (e2 === opp && e1 === 0)) bridge += 3.5; // Urgent bridge save!
    }

    // Center control bonus
    const centerDist = Math.hypot(r - center, c - center);
    const offGain = (baseMy - myD) * 14;
    const defGain = (oppD - baseOpp) * 13;
    const total = (oppD - myD) * 6 + offGain + defGain + bridge + adjOwn * 1.1 + adjOpp * 1.4 - centerDist * 0.9 + (rng() - 0.5) * (hard ? 1.8 : 11);
    return {idx, sc: total};
  });

  scored.sort((a, b) => b.sc - a.sc);
  const top = hard ? scored.slice(0, Math.min(2, scored.length)) : scored.slice(0, Math.min(4, scored.length));
  return top[Math.floor(rng() * top.length)].idx;
}

const SIZES = Object.freeze([
  {n: 7, label: '7×7 疾速'},
  {n: 9, label: '9×9 标准'},
  {n: 11, label: '11×11 殿堂'},
]);

const MODES = Object.freeze([
  {key: 'easy', label: '休闲 AI'},
  {key: 'hard', label: '高手 AI'},
  {key: 'duo', label: '双人同屏'},
]);

export default {
  id: 'hex', name: '蜂巢连棋', icon: 'archex', art: '🐝',
  accent: '#ec5876', accentLight: '#ffe0ea', continuous: true,
  note: '绝无平局的六边形连通博弈',
  how: '红方连通上下两条红边即胜，蓝方连通左右两条蓝边即胜！蜂巢棋数学上绝无平局；第二手支持经典「交换规则 (Pie Rule)」平衡先手优势。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'hx-wrap';
    host.append(root);

    let size = 9;
    let mode = 'hard';
    let board = [];
    let turn = 1;
    let moveCount = 0;
    let lastIdx = -1;
    let winPath = null;
    let winPathList = null;
    let winner = 0;
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    let thinking = false;
    let pieUsed = false;
    let streak = 0;
    let wins = 0;
    let losses = 0;
    let aiTimer = 0;
    let statusText = '';

    function clearTimer() {
      if (aiTimer) { win.clearTimeout(aiTimer); aiTimer = 0; }
    }

    function startNew({nextSize = size, nextMode = mode, keepStats = false} = {}) {
      clearTimer();
      size = SIZES.some(s => s.n === nextSize) ? nextSize : 9;
      mode = MODES.some(m => m.key === nextMode) ? nextMode : 'hard';
      board = new Array(size * size).fill(0);
      turn = 1;
      moveCount = 0;
      lastIdx = -1;
      winPath = null;
      winPathList = null;
      winner = 0;
      thinking = false;
      pieUsed = false;
      if (!keepStats) { streak = 0; wins = 0; losses = 0; api.score(0); }
      statusText = mode === 'duo'
        ? '红方先手 · 红连上下边，蓝连左右边'
        : '你执红子（连上下边）· 请落子';
      api.hideOver();
      render();
      api.save();
    }

    function finishGame(w, path) {
      winner = w;
      winPathList = Array.isArray(path) ? path.slice() : null;
      winPath = new Set(path);
      thinking = false;
      if (mode === 'duo') {
        api.sound('stageClear');
        statusText = w === 1 ? '红方打通上下走廊获胜！' : '蓝方打通左右走廊获胜！';
        render();
        api.save();
        return;
      }
      if (w === 1) {
        streak++;
        wins++;
        const pts = streak * (mode === 'hard' ? 200 : 100) + (size - 7) * 25;
        api.score(pts);
        api.sound('stageClear');
        statusText = `红方连通上下边，你赢啦！当前 ${streak} 连胜`;
        render();
        api.save();
      } else {
        const finalScore = streak * (mode === 'hard' ? 200 : 100);
        losses++;
        streak = 0;
        statusText = '蓝方打通了左右边！';
        render();
        api.over({score: finalScore, win: finalScore > 0, text: finalScore > 0 ? `本轮累计 ${wins} 胜，最高 ${finalScore} 分` : '差一步就截断它了，再来一局？'});
      }
    }

    function applyPieSwap() {
      if (moveCount !== 1 || pieUsed || winner || thinking) return;
      const firstIdx = board.indexOf(1);
      if (firstIdx < 0) return;
      // Reflect (r, c) -> (c, r) and convert stone from Red (1) to Blue (2)!
      const r = Math.floor(firstIdx / size), c = firstIdx % size;
      board[firstIdx] = 0;
      const mirrored = c * size + r;
      board[mirrored] = 2;
      lastIdx = mirrored;
      moveCount++;
      pieUsed = true;
      turn = 1;
      api.sound('hexSwap');
      statusText = '蓝方发动「交换规则」！原首子已镜像归蓝方，轮到红方落子';
      render();
      api.save();
    }

    function scheduleAi() {
      clearTimer();
      if (mode === 'duo' || winner || turn !== 2) return;
      thinking = true;
      statusText = '蓝方思考连通路径中……';
      render();
      aiTimer = win.setTimeout(() => {
        aiTimer = 0;
        thinking = false;
        if (winner || turn !== 2) return;
        // On Hard, if human opened right in the exact center, AI may invoke authentic Pie Rule!
        if (moveCount === 1 && mode === 'hard') {
          const fi = board.indexOf(1);
          const fr = Math.floor(fi / size), fc = fi % size;
          const mid = Math.floor(size / 2);
          if (Math.abs(fr - mid) <= 1 && Math.abs(fc - mid) <= 1 && Math.random() < 0.35) {
            applyPieSwap();
            return;
          }
        }
        const aiIdx = chooseHexAi(board, size, 2, mode === 'hard');
        if (aiIdx < 0) { turn = 1; render(); return; }
        board[aiIdx] = 2;
        lastIdx = aiIdx;
        moveCount++;
        const pan = ((aiIdx % size) / Math.max(1, size - 1)) * 2 - 1;
        api.sound('hexPlace', {side: 2, pan});
        const path = checkHexWin(board, size, 2);
        if (path) { finishGame(2, path); return; }
        turn = 1;
        statusText = '轮到你（红方 · 连上下边）';
        render();
        api.save();
      }, thinkDelay({fast: true, hard: mode === 'hard', quick: moveCount <= 1}));
    }

    function tapHex(idx) {
      if (winner || thinking || board[idx] !== 0) return;
      if (mode !== 'duo' && turn !== 1) return;
      board[idx] = turn;
      lastIdx = idx;
      moveCount++;
      const pan = ((idx % size) / Math.max(1, size - 1)) * 2 - 1;
      api.sound('hexPlace', {side: turn, pan});
      const path = checkHexWin(board, size, turn);
      if (path) { finishGame(turn, path); return; }
      turn = turn === 1 ? 2 : 1;
      if (mode === 'duo') {
        statusText = turn === 2
          ? (moveCount === 1 ? '轮到蓝方（连左右边）· 可点「交换首子」平衡先手' : '轮到蓝方（连左右边）')
          : '轮到红方（连上下边）';
        render();
        api.save();
      } else {
        api.save();
        scheduleAi();
      }
    }

    function hexPolygon(cx, cy, r) {
      const pts = [];
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 180) * (60 * i - 30); // pointy-top hexagon
        pts.push(`${(cx + r * Math.cos(ang)).toFixed(2)},${(cy + r * Math.sin(ang)).toFixed(2)}`);
      }
      return pts.join(' ');
    }

    function render() {
      const n = size;
      const R = 18;
      const W_HEX = Math.sqrt(3) * R;
      const H_STEP = 1.5 * R;
      const padX = 24, padY = 22;
      const centerOf = (r, c) => ({
        x: padX + (c + r * 0.5) * W_HEX + W_HEX / 2,
        y: padY + r * H_STEP + R,
      });

      const vbW = Math.ceil(padX * 2 + (n + (n - 1) * 0.5) * W_HEX);
      const vbH = Math.ceil(padY * 2 + (n - 1) * H_STEP + R * 2);

      // Colored outer border ribbons indicating Red (Top/Bottom) and Blue (Left/Right) edges
      const tl = centerOf(0, 0), tr = centerOf(0, n - 1), bl = centerOf(n - 1, 0), br = centerOf(n - 1, n - 1);
      const svgParts = [];
      svgParts.push(`<line x1="${(tl.x - R * 0.7).toFixed(1)}" y1="${(tl.y - R * 1.18).toFixed(1)}" x2="${(tr.x + R * 0.5).toFixed(1)}" y2="${(tr.y - R * 1.18).toFixed(1)}" class="hx-edge-red"/>`);
      svgParts.push(`<line x1="${(bl.x - R * 0.5).toFixed(1)}" y1="${(bl.y + R * 1.18).toFixed(1)}" x2="${(br.x + R * 0.7).toFixed(1)}" y2="${(br.y + R * 1.18).toFixed(1)}" class="hx-edge-red"/>`);
      svgParts.push(`<line x1="${(tl.x - R * 1.12).toFixed(1)}" y1="${(tl.y - R * 0.4).toFixed(1)}" x2="${(bl.x - R * 1.12).toFixed(1)}" y2="${(bl.y + R * 0.5).toFixed(1)}" class="hx-edge-blue"/>`);
      svgParts.push(`<line x1="${(tr.x + R * 1.12).toFixed(1)}" y1="${(tr.y - R * 0.5).toFixed(1)}" x2="${(br.x + R * 1.12).toFixed(1)}" y2="${(br.y + R * 0.4).toFixed(1)}" class="hx-edge-blue"/>`);

      const canTap = !winner && !thinking && (mode === 'duo' || turn === 1);
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const idx = r * n + c;
          const v = board[idx];
          const {x, y} = centerOf(r, c);
          const isWin = winPath?.has(idx);
          const isLast = idx === lastIdx;
          const cls = `hx-cell${v === 1 ? ' is-p1' : v === 2 ? ' is-p2' : ''}${isWin ? ' is-win' : ''}${isLast ? ' is-last' : ''}${canTap && v === 0 ? ' is-open' : ''}`;
          svgParts.push(`<polygon points="${hexPolygon(x, y, R - 1.2)}" class="${cls}"${canTap && v === 0 ? ` data-hx-idx="${idx}"` : ''}><title>${String.fromCharCode(65 + r)}${c + 1}</title></polygon>`);
          if (v > 0) {
            svgParts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(R * 0.56).toFixed(1)}" class="hx-stone is-p${v}${isWin ? ' is-win' : ''}${isLast && !reduced() ? ' is-drop' : ''}"/>`);
            if (isLast) {
              if (!reduced()) svgParts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(R * 0.78).toFixed(1)}" class="hx-drop-ring"/>`);
              svgParts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" class="hx-last-dot"/>`);
            }
          }
        }
      }

      // Edge-to-edge glowing winning bridge polyline connecting the winning chain
      if (winPathList && winPathList.length >= 2) {
        const pts = winPathList.map(idx => {
          const p = centerOf(Math.floor(idx / n), idx % n);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        }).join(' ');
        svgParts.push(`<polyline points="${pts}" class="hx-win-bridge is-p${winner}" fill="none"/>`);
      }

      const modeTabs = MODES.map(m =>
        `<button type="button" data-hx-mode="${m.key}" aria-pressed="${mode === m.key}">${m.label}</button>`).join('');
      const sizeTabs = SIZES.map(s =>
        `<button type="button" data-hx-size="${s.n}" aria-pressed="${size === s.n}">${s.label}</button>`).join('');

      const canPie = mode === 'duo' && moveCount === 1 && !pieUsed && !winner;

      root.innerHTML = `<div class="hx-top">
        <div class="hx-seg" role="group" aria-label="对局模式">${modeTabs}</div>
        <div class="hx-sizes" role="group" aria-label="棋盘尺寸">${sizeTabs}</div>
      </div>
      <div class="hx-hud">
        <span class="hx-tag is-p1">● 红方：上下连通</span>
        <span class="hx-tag is-p2">● 蓝方：左右连通</span>
      </div>
      <div class="hx-status" role="status">${statusText}</div>
      <div class="hx-board-wrap">
        <svg class="hx-svg" viewBox="0 0 ${vbW} ${vbH}" role="img" aria-label="蜂巢连棋 ${n}×${n} 棋盘">${svgParts.join('')}</svg>
      </div>
      <div class="hx-tools">
        ${canPie ? '<button type="button" class="chip-button" data-hx-act="pie">交换首子 (Pie Rule)</button>' : ''}
        ${winner ? '<button type="button" class="primary" data-hx-act="next">再来一局</button>' : ''}
      </div>`;
    }

    root.addEventListener('click', e => {
      const mBtn = e.target.closest('[data-hx-mode]');
      if (mBtn) {
        if (mBtn.dataset.hxMode !== mode) { api.sound('tap'); startNew({nextMode: mBtn.dataset.hxMode, keepStats: false}); }
        return;
      }
      const sBtn = e.target.closest('[data-hx-size]');
      if (sBtn) {
        const next = Number(sBtn.dataset.hxSize);
        if (next !== size) { api.sound('tap'); startNew({nextSize: next, keepStats: true}); }
        return;
      }
      const act = e.target.closest('[data-hx-act]')?.dataset.hxAct;
      if (act === 'pie') { applyPieSwap(); return; }
      if (act === 'next') { api.sound('tap'); startNew({keepStats: mode !== 'duo' && winner === 1}); return; }
      const cell = e.target.closest('[data-hx-idx]');
      if (cell) tapHex(Number(cell.dataset.hxIdx));
    });

    if (saved && Array.isArray(saved.board) && SIZES.some(s => s.n === saved.size) && saved.board.length === saved.size * saved.size) {
      size = saved.size;
      mode = MODES.some(m => m.key === saved.mode) ? saved.mode : 'hard';
      board = saved.board.slice();
      turn = saved.turn === 2 ? 2 : 1;
      moveCount = Number(saved.moveCount) || board.filter(Boolean).length;
      lastIdx = Number.isInteger(saved.lastIdx) ? saved.lastIdx : -1;
      pieUsed = !!saved.pieUsed;
      streak = Number(saved.streak) || 0;
      wins = Number(saved.wins) || 0;
      losses = Number(saved.losses) || 0;
      const w1 = checkHexWin(board, size, 1), w2 = checkHexWin(board, size, 2);
      if (w1) { winner = 1; winPathList = w1; winPath = new Set(w1); }
      else if (w2) { winner = 2; winPathList = w2; winPath = new Set(w2); }
      api.score(streak * (mode === 'hard' ? 200 : 100));
      statusText = winner ? '本局已结束，点再来一局' : '已恢复对局进度';
      render();
      if (mode !== 'duo' && !winner && turn === 2) scheduleAi();
    } else {
      startNew({nextSize: 9, nextMode: 'hard', keepStats: false});
    }

    return {
      restart: () => startNew({keepStats: false}),
      state: () => winner && streak === 0 ? null : {size, mode, board, turn, moveCount, lastIdx, pieUsed, streak, wins, losses},
      dispose: clearTimer,
    };
  },
};

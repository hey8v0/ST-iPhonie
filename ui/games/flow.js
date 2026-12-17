// 彩色连线 (Flow Free): connect matching colored dots without crossing paths while filling 100% of the board.
// Every level is generated from a verified full-grid disjoint path partition, guaranteeing 100% solvability + hint support.

const PALETTE = [
  '#fa5252', // 红
  '#228be6', // 蓝
  '#40c057', // 绿
  '#fab005', // 黄
  '#be4bdb', // 紫
  '#fd7e14', // 橙
  '#15aabf', // 青
  '#f06595', // 粉
];

function seededRand(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

/**
 * Generates a 100%-filled disjoint-path Flow puzzle on an `n×n` grid using a deterministic seed.
 * Returns `{size, pairs: [{color, a, b, solution: [cellIndices]}]}`.
 */
export function generateFlowPuzzle(size = 5, seed = 1) {
  const rand = seededRand(seed * 7919 + size * 131);
  const total = size * size;
  const maxColors = Math.min(PALETTE.length, size <= 5 ? 5 : size === 6 ? 6 : 7);

  for (let attempt = 0; attempt < 40; attempt++) {
    const owner = Array(total).fill(-1);
    const paths = [];
    const freeCells = () => {
      const out = [];
      for (let i = 0; i < total; i++) if (owner[i] < 0) out.push(i);
      return out;
    };
    const neighbors = cell => {
      const r = Math.floor(cell / size), c = cell % size, out = [];
      for (const [dr, dc] of DIRS) {
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < size && nc >= 0 && nc < size) out.push(nr * size + nc);
      }
      return out;
    };

    // Build Hamiltonian snake first via Warnsdorff-guided DFS so 100% fill is guaranteed, then slice into clean non-trivial paths!
    // On odd×odd grids (e.g. 5×5, 7×7), a Hamiltonian path can only start on an even-parity (r+c)%2===0 square.
    let start = Math.floor(rand() * total);
    if (size % 2 === 1 && ((Math.floor(start / size) + (start % size)) % 2 === 1)) {
      const evens = [];
      for (let i = 0; i < total; i++) if ((Math.floor(i / size) + (i % size)) % 2 === 0) evens.push(i);
      start = evens[Math.floor(rand() * evens.length)];
    }
    const visited = Array(total).fill(false);
    const chain = [start];
    visited[start] = true;
    const targetLen = total;
    let steps = 0;
    const MAX_STEPS = 2500;

    function buildChain(cur) {
      if (chain.length === targetLen) return true;
      if (++steps > MAX_STEPS) return false;
      const cands = neighbors(cur).filter(nb => !visited[nb]).map(nb => ({
        nb,
        deg: neighbors(nb).filter(x => !visited[x]).length,
        tie: rand(),
      })).sort((a, b) => a.deg - b.deg || a.tie - b.tie);
      for (const {nb} of cands) {
        visited[nb] = true;
        chain.push(nb);
        if (buildChain(nb)) return true;
        chain.pop();
        visited[nb] = false;
        if (steps > MAX_STEPS) return false;
      }
      return false;
    }

    if (!buildChain(start)) continue;

    // Partition Hamiltonian chain into `k` paths (each length >= 3, endpoints not adjacent to avoid trivial 1-step lines when possible)
    const k = Math.max(4, Math.min(maxColors, Math.floor(total / 5)));
    const cuts = [0];
    let pos = 0;
    for (let p = 0; p < k - 1; p++) {
      const remainPairs = k - p;
      const remainCells = total - pos;
      const minLen = 3;
      const maxLen = Math.min(remainCells - (remainPairs - 1) * minLen, Math.ceil(total / k) + 3);
      const span = Math.max(0, maxLen - minLen);
      const len = minLen + Math.floor(rand() * (span + 1));
      pos += len;
      cuts.push(pos);
    }
    cuts.push(total);

    let ok = true;
    for (let p = 0; p < k; p++) {
      const seg = chain.slice(cuts[p], cuts[p + 1]);
      if (seg.length < 3) { ok = false; break; }
      for (const cell of seg) owner[cell] = p;
      paths.push({color: p, a: seg[0], b: seg[seg.length - 1], solution: seg});
    }
    if (ok && freeCells().length === 0) {
      return {size, pairs: paths};
    }
  }
  // Guaranteed fallback n×n snake partition
  const fallback = [];
  for (let r = 0; r < size; r++) {
    const row = Array.from({length: size}, (_, c) => r * size + (r % 2 ? size - 1 - c : c));
    fallback.push({color: r % PALETTE.length, a: row[0], b: row[size - 1], solution: row});
  }
  return {size, pairs: fallback};
}

export function buildFlowLevel(levelIndex = 0) {
  const size = levelIndex < 5 ? 5 : levelIndex < 12 ? 6 : 7;
  return generateFlowPuzzle(size, levelIndex + 11);
}

export function isAdjacent(a, b, size) {
  const ar = Math.floor(a / size), ac = a % size;
  const br = Math.floor(b / size), bc = b % size;
  return Math.abs(ar - br) + Math.abs(ac - bc) === 1;
}

/** Checks whether every color pair is connected AND 100% of board cells are covered. */
export function isFlowSolved(puzzle, pipes) {
  const covered = new Set();
  for (const pair of puzzle.pairs) {
    const path = pipes[pair.color];
    if (!Array.isArray(path) || path.length < 2) return false;
    const head = path[0], tail = path[path.length - 1];
    const matched = (head === pair.a && tail === pair.b) || (head === pair.b && tail === pair.a);
    if (!matched) return false;
    for (let i = 0; i < path.length; i++) {
      if (i > 0 && !isAdjacent(path[i - 1], path[i], puzzle.size)) return false;
      covered.add(path[i]);
    }
  }
  return covered.size === puzzle.size * puzzle.size;
}

export default {
  id: 'flow', name: '彩色连线', icon: 'chain', art: '〰',
  accent: '#15aabf', accentLight: '#99e9f2', continuous: true,
  note: '一笔连同色，铺满全盘',
  how: '单指按住彩色圆点拖动到同色终点连线；所有线条不能交叉，并且铺满 100% 格子即可过关！',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'fl-wrap';
    host.append(root);

    let level = 0, cleared = 0, puzzle, pipes = {}, history = [], activeColor = -1, dragRect = null, solvedBanner = false, timer = 0;

    function endpointAt(cell) {
      return puzzle.pairs.find(p => p.a === cell || p.b === cell) || null;
    }

    function pipeOwnerAt(cell) {
      for (const [k, path] of Object.entries(pipes)) {
        if (Array.isArray(path) && path.includes(cell)) return Number(k);
      }
      return -1;
    }

    function pairConnected(pair) {
      const p = pipes[pair.color];
      if (!p || p.length < 2) return false;
      return (p[0] === pair.a && p[p.length - 1] === pair.b) || (p[0] === pair.b && p[p.length - 1] === pair.a);
    }

    function pushHistory() {
      const snap = {};
      for (const [k, v] of Object.entries(pipes)) snap[k] = v.slice();
      history.push(snap);
      if (history.length > 30) history.shift();
    }

    function cellFromPointer(e) {
      const board = root.querySelector('.fl-board');
      if (!board) return -1;
      if (!dragRect || !dragRect.width) dragRect = board.getBoundingClientRect();
      const r = dragRect;
      const col = Math.floor(((e.clientX - r.left) / r.width) * puzzle.size);
      const row = Math.floor(((e.clientY - r.top) / r.height) * puzzle.size);
      if (row < 0 || row >= puzzle.size || col < 0 || col >= puzzle.size) return -1;
      return row * puzzle.size + col;
    }

    function startAt(cell) {
      if (cell < 0 || solvedBanner) return;
      const ep = endpointAt(cell);
      if (ep) {
        pushHistory();
        activeColor = ep.color;
        pipes[activeColor] = [cell];
        api.sound('tap');
        render();
        return;
      }
      const own = pipeOwnerAt(cell);
      if (own >= 0) {
        pushHistory();
        activeColor = own;
        const path = pipes[own];
        const cut = path.indexOf(cell);
        pipes[own] = path.slice(0, cut + 1);
        api.sound('tap');
        render();
      }
    }

    function stepTo(cell) {
      if (activeColor < 0 || cell < 0 || solvedBanner) return;
      const path = pipes[activeColor];
      if (!path?.length) return;
      const tip = path[path.length - 1];
      if (cell === tip) return;

      // Backtrack along own pipe
      const prevIdx = path.indexOf(cell);
      if (prevIdx >= 0) {
        pipes[activeColor] = path.slice(0, prevIdx + 1);
        render();
        return;
      }

      if (!isAdjacent(tip, cell, puzzle.size)) return;

      const pair = puzzle.pairs[activeColor];
      // Do not extend past already-reached endpoint
      if (path.length >= 2 && (tip === pair.a || tip === pair.b)) return;

      // Do not enter a DIFFERENT color's endpoint
      const ep = endpointAt(cell);
      if (ep && ep.color !== activeColor) return;

      // Trim any other pipe we cross
      const other = pipeOwnerAt(cell);
      if (other >= 0 && other !== activeColor) {
        const op = pipes[other];
        const idx = op.indexOf(cell);
        if (idx <= 0) delete pipes[other];
        else pipes[other] = op.slice(0, idx);
      }

      path.push(cell);
      if (pairConnected(pair)) {
        const doneCount = puzzle.pairs.filter(pairConnected).length;
        api.sound('connect', {step: doneCount - 1});
      }
      render();
      checkWin();
    }

    function checkWin() {
      if (!isFlowSolved(puzzle, pipes)) return;
      activeColor = -1;
      solvedBanner = true;
      cleared++;
      api.score(cleared);
      api.sound('clear');
      render();
      api.save();
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        timer = 0;
        solvedBanner = false;
        loadLevel(level + 1);
      }, 850);
    }

    function hintOne() {
      if (solvedBanner) return;
      const unlinked = puzzle.pairs.find(p => !pairConnected(p));
      if (!unlinked) return;
      pushHistory();
      // Clear any pipes colliding with this solution path
      const solSet = new Set(unlinked.solution);
      for (const [k, path] of Object.entries(pipes)) {
        if (Number(k) === unlinked.color) continue;
        if (path.some(c => solSet.has(c))) delete pipes[k];
      }
      pipes[unlinked.color] = unlinked.solution.slice();
      api.sound('connect', {step: 5});
      render();
      api.save();
      checkWin();
    }

    function loadLevel(idx, keepPipes = null) {
      win.clearTimeout(timer); timer = 0;
      level = Math.max(0, idx);
      puzzle = buildFlowLevel(level);
      pipes = keepPipes || {};
      history = [];
      activeColor = -1;
      solvedBanner = false;
      render();
      api.save();
    }

    function render() {
      const n = puzzle.size;
      const total = n * n;
      const connectedCount = puzzle.pairs.filter(pairConnected).length;
      const covered = new Set();
      for (const path of Object.values(pipes)) for (const c of path || []) covered.add(c);
      const fillPct = Math.round((covered.size / total) * 100);

      // Build smooth SVG pipe strokes in 0..n coordinate space
      const polylines = puzzle.pairs.map(pair => {
        const path = pipes[pair.color];
        if (!path || path.length < 2) return '';
        const pts = path.map(cell => `${(cell % n) + 0.5},${Math.floor(cell / n) + 0.5}`).join(' ');
        return `<polyline points="${pts}" stroke="${PALETTE[pair.color % PALETTE.length]}" stroke-width="0.34" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
      }).join('');

      const cells = Array.from({length: total}, (_, i) => {
        const ep = endpointAt(i);
        const own = pipeOwnerAt(i);
        const col = ep ? PALETTE[ep.color % PALETTE.length] : (own >= 0 ? PALETTE[own % PALETTE.length] : '');
        const dot = ep ? `<span class="fl-dot${pairConnected(ep) ? ' is-linked' : ''}" style="background:${col}"></span>` : '';
        return `<div class="fl-cell${own >= 0 ? ' is-lit' : ''}" data-cell="${i}"${col ? ` style="--fl-c:${col}"` : ''}>${dot}</div>`;
      }).join('');

      root.innerHTML = `<div class="fl-hud">
        <span class="fl-pill">第 <b>${level + 1}</b> 关 (${n}×${n})</span>
        <span class="fl-pill">连线 <b>${connectedCount}/${puzzle.pairs.length}</b></span>
        <span class="fl-pill">覆盖 <b>${fillPct}%</b></span>
      </div>
      <div class="fl-board${solvedBanner ? ' is-won' : ''}" style="--fl-n:${n}" role="application" aria-label="彩色连线棋盘">
        <div class="fl-grid">${cells}</div>
        <svg class="fl-svg" viewBox="0 0 ${n} ${n}" aria-hidden="true">${polylines}</svg>
        ${solvedBanner ? '<div class="fl-win-toast">完美连线！进入下一关…</div>' : ''}
      </div>
      <div class="fl-tools">
        <button type="button" class="chip-button" data-act="prev"${level <= 0 ? ' disabled' : ''}>上一关</button>
        <button type="button" class="chip-button" data-act="undo"${history.length ? '' : ' disabled'}>撤销</button>
        <button type="button" class="chip-button" data-act="hint">提示</button>
        <button type="button" class="chip-button" data-act="next">下一关</button>
      </div>`;
    }

    root.addEventListener('pointerdown', e => {
      const board = e.target.closest('.fl-board');
      if (!board) return;
      dragRect = board.getBoundingClientRect();
      const cell = cellFromPointer(e);
      if (cell >= 0) {
        e.preventDefault();
        board.setPointerCapture?.(e.pointerId);
        startAt(cell);
      }
    });
    root.addEventListener('pointermove', e => {
      if (activeColor < 0) return;
      const cell = cellFromPointer(e);
      if (cell >= 0) stepTo(cell);
    });
    const endDrag = () => {
      if (activeColor >= 0) { activeColor = -1; dragRect = null; api.save(); }
    };
    root.addEventListener('pointerup', endDrag);
    root.addEventListener('pointercancel', endDrag);

    root.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'prev' && level > 0) { api.sound('tap'); loadLevel(level - 1); }
      else if (act === 'next') { api.sound('tap'); loadLevel(level + 1); }
      else if (act === 'undo' && history.length) { pipes = history.pop(); api.sound('undo'); render(); api.save(); }
      else if (act === 'hint') hintOne();
    });

    function reset(restore) {
      win.clearTimeout(timer); timer = 0;
      if (restore && saved && Number.isInteger(saved.level)) {
        cleared = Number(saved.cleared) || 0;
        api.score(cleared);
        loadLevel(saved.level, saved.pipes && typeof saved.pipes === 'object' ? saved.pipes : {});
      } else {
        cleared = 0;
        api.score(0);
        loadLevel(0);
      }
    }

    reset(true);
    return {
      restart: () => reset(false),
      state: () => ({level, cleared, pipes}),
      dispose: () => win.clearTimeout(timer),
    };
  },
};

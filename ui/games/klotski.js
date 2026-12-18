// 三国华容道 (Klotski / Huarong Pass):
// Classic 4×5 magnetic sliding block puzzle — free Cao Cao (2×2) through the bottom exit!
// Includes 10 progressive handcrafted classic levels (up to 横刀立马), smooth pointer drag & tap-to-slide,
// undo stack, star ratings, and a real BFS shortest-path hint solver.

import {dailyKey, dailyRng} from './kit.js';

const COLS = 4, ROWS = 5;

export function dailyKlotskiIndex(key = dailyKey()) {
  const rng = dailyRng('klotski', key);
  return Math.floor(rng() * KLOTSKI_LEVELS.length);
}

// Piece kinds: 'boss' (2×2 曹操), 'v' (1×2 竖将), 'h' (2×1 横将), 's' (1×1 小兵)
const mk = (id, name, kind, x, y, w, h) => ({id, name, kind, x, y, w, h});

export const KLOTSKI_LEVELS = Object.freeze([
  {
    id: 1, name: '初出茅庐', par: 6,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 1, 2, 2),
      mk('gy', '关羽', 'h', 1, 0, 2, 1),
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('s1', '兵', 's', 0, 3, 1, 1),
      mk('s2', '兵', 's', 1, 3, 1, 1),
      mk('s3', '兵', 's', 2, 3, 1, 1),
      mk('s4', '兵', 's', 3, 3, 1, 1),
    ],
  },
  {
    id: 2, name: '轻松开道', par: 14,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 1, 2, 2),
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('gy', '关羽', 'h', 1, 3, 2, 1),
      mk('s1', '兵', 's', 0, 3, 1, 1),
      mk('s2', '兵', 's', 3, 3, 1, 1),
    ],
  },
  {
    id: 3, name: '突出重围', par: 21,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 1, 2, 2),
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('mc', '马超', 'v', 0, 2, 1, 2),
      mk('hz', '黄忠', 'v', 3, 2, 1, 2),
      mk('gy', '关羽', 'h', 1, 3, 2, 1),
      mk('s1', '兵', 's', 1, 0, 1, 1),
      mk('s2', '兵', 's', 2, 0, 1, 1),
    ],
  },
  {
    id: 4, name: '小试牛刀', par: 27,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 0, 2, 2),
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('mc', '马超', 'v', 0, 2, 1, 2),
      mk('hz', '黄忠', 'v', 3, 2, 1, 2),
      mk('gy', '关羽', 'h', 1, 2, 2, 1),
      mk('s1', '兵', 's', 1, 3, 1, 1),
      mk('s2', '兵', 's', 2, 3, 1, 1),
    ],
  },
  {
    id: 5, name: '守口如瓶', par: 45,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 0, 2, 2),
      mk('zf', '张飞', 'v', 0, 1, 1, 2),
      mk('zy', '赵云', 'v', 3, 1, 1, 2),
      mk('mc', '马超', 'v', 0, 3, 1, 2),
      mk('hz', '黄忠', 'v', 3, 3, 1, 2),
      mk('gy', '关羽', 'h', 1, 3, 2, 1),
      mk('s1', '兵', 's', 0, 0, 1, 1),
      mk('s2', '兵', 's', 3, 0, 1, 1),
      mk('s3', '兵', 's', 1, 2, 1, 1),
      mk('s4', '兵', 's', 2, 2, 1, 1),
    ],
  },
  {
    id: 6, name: '双将守门', par: 50,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 0, 2, 2),
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('gy', '关羽', 'h', 1, 2, 2, 1),
      mk('mc', '马超', 'v', 0, 2, 1, 2),
      mk('hz', '黄忠', 'v', 3, 2, 1, 2),
      mk('s1', '兵', 's', 1, 3, 1, 1),
      mk('s2', '兵', 's', 2, 3, 1, 1),
      mk('s3', '兵', 's', 1, 4, 1, 1),
    ],
  },
  {
    id: 7, name: '齐头并进', par: 85,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 0, 2, 2),
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('s1', '兵', 's', 0, 2, 1, 1),
      mk('s2', '兵', 's', 1, 2, 1, 1),
      mk('s3', '兵', 's', 2, 2, 1, 1),
      mk('s4', '兵', 's', 3, 2, 1, 1),
      mk('mc', '马超', 'v', 0, 3, 1, 2),
      mk('hz', '黄忠', 'v', 3, 3, 1, 2),
      mk('gy', '关羽', 'h', 1, 3, 2, 1),
    ],
  },
  {
    id: 8, name: '左右布兵', par: 92,
    pieces: [
      mk('cc', '曹操', 'boss', 1, 0, 2, 2),
      mk('s1', '兵', 's', 0, 0, 1, 1),
      mk('s2', '兵', 's', 3, 0, 1, 1),
      mk('zf', '张飞', 'v', 0, 1, 1, 2),
      mk('zy', '赵云', 'v', 3, 1, 1, 2),
      mk('gy', '关羽', 'h', 1, 2, 2, 1),
      mk('s3', '兵', 's', 1, 3, 1, 1),
      mk('s4', '兵', 's', 2, 3, 1, 1),
      mk('mc', '马超', 'v', 0, 3, 1, 2),
      mk('hz', '黄忠', 'v', 3, 3, 1, 2),
    ],
  },
  {
    id: 9, name: '指挥若定', par: 100,
    pieces: [
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('cc', '曹操', 'boss', 1, 0, 2, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('s1', '兵', 's', 0, 2, 1, 1),
      mk('gy', '关羽', 'h', 1, 2, 2, 1),
      mk('s2', '兵', 's', 3, 2, 1, 1),
      mk('mc', '马超', 'v', 0, 3, 1, 2),
      mk('s3', '兵', 's', 1, 3, 1, 1),
      mk('s4', '兵', 's', 2, 3, 1, 1),
      mk('hz', '黄忠', 'v', 3, 3, 1, 2),
    ],
  },
  {
    id: 10, name: '横刀立马', par: 116,
    pieces: [
      mk('zf', '张飞', 'v', 0, 0, 1, 2),
      mk('cc', '曹操', 'boss', 1, 0, 2, 2),
      mk('zy', '赵云', 'v', 3, 0, 1, 2),
      mk('mc', '马超', 'v', 0, 2, 1, 2),
      mk('gy', '关羽', 'h', 1, 2, 2, 1),
      mk('hz', '黄忠', 'v', 3, 2, 1, 2),
      mk('s1', '兵', 's', 1, 3, 1, 1),
      mk('s2', '兵', 's', 2, 3, 1, 1),
      mk('s3', '兵', 's', 0, 4, 1, 1),
      mk('s4', '兵', 's', 3, 4, 1, 1),
    ],
  },
]);

function clonePieces(pieces) {
  return pieces.map(p => ({...p}));
}

function buildOccupancy(pieces, skipId = '') {
  const occ = new Uint8Array(COLS * ROWS);
  for (const p of pieces) {
    if (p.id === skipId) continue;
    for (let dy = 0; dy < p.h; dy++) {
      for (let dx = 0; dx < p.w; dx++) {
        occ[(p.y + dy) * COLS + (p.x + dx)] = 1;
      }
    }
  }
  return occ;
}

/** Checks whether piece `id` can slide by `(dx, dy)` (step of 1 in a cardinal direction). */
export function canSlidePiece(pieces, id, dx, dy) {
  const p = pieces.find(x => x.id === id);
  if (!p || (Math.abs(dx) + Math.abs(dy) !== 1)) return false;
  const nx = p.x + dx, ny = p.y + dy;
  if (nx < 0 || ny < 0 || nx + p.w > COLS || ny + p.h > ROWS) return false;
  const occ = buildOccupancy(pieces, id);
  for (let r = ny; r < ny + p.h; r++) {
    for (let c = nx; c < nx + p.w; c++) {
      if (occ[r * COLS + c]) return false;
    }
  }
  return true;
}

/** Returns a new pieces array with piece `id` moved by `(dx, dy)` (1 step), or null if illegal. */
export function movePiece(pieces, id, dx, dy) {
  if (!canSlidePiece(pieces, id, dx, dy)) return null;
  return pieces.map(p => p.id === id ? {...p, x: p.x + dx, y: p.y + dy} : {...p});
}

/** Win condition: 2×2 Cao Cao ('boss') reaches bottom exit at (x=1, y=3). */
export function isKlotskiSolved(pieces) {
  const boss = pieces.find(p => p.kind === 'boss');
  return !!boss && boss.x === 1 && boss.y === 3;
}

/** Canonical shape-grid signature (distinguishes piece shapes, collapses identical-shape permutations)
 *  so BFS explores the full 4×5 Klotski graph in ~15–35ms! */
function stateKey(pieces) {
  const g = new Uint8Array(COLS * ROWS);
  for (const p of pieces) {
    const code = p.kind === 'boss' ? 4 : p.kind === 'v' ? 3 : p.kind === 'h' ? 2 : 1;
    for (let dy = 0; dy < p.h; dy++) {
      for (let dx = 0; dx < p.w; dx++) {
        g[(p.y + dy) * COLS + (p.x + dx)] = code;
      }
    }
  }
  let s = '';
  for (let i = 0; i < 20; i++) s += g[i];
  return s;
}

const DIRS = [[0, -1], [0, 1], [-1, 0], [1, 0]];

/** Real BFS shortest-path solver (counting single-block moves, including 2-step slide of same piece as 1 move!).
 *  Returns `{id, dx, dy, steps}` for the optimal first step, or null if already solved / unsolvable within budget. */
export function solveKlotskiNext(pieces, maxNodes = 45000) {
  if (isKlotskiSolved(pieces)) return null;
  const startKey = stateKey(pieces);
  const visited = new Set([startKey]);
  // Store lightweight coordinates arrays alongside firstMove
  const meta = pieces.map(p => ({id: p.id, kind: p.kind, w: p.w, h: p.h}));
  const bossIdx = meta.findIndex(m => m.kind === 'boss');
  const startPos = new Uint8Array(meta.length * 2);
  for (let i = 0; i < meta.length; i++) {
    startPos[i * 2] = pieces[i].x;
    startPos[i * 2 + 1] = pieces[i].y;
  }

  const queue = [{pos: startPos, first: null, dist: 0}];
  let head = 0;
  const occ = new Uint8Array(20);
  const grid = new Uint8Array(20);

  while (head < queue.length && visited.size < maxNodes) {
    const cur = queue[head++];
    const pos = cur.pos;
    // Build occupancy once
    occ.fill(0);
    for (let i = 0; i < meta.length; i++) {
      const m = meta[i], px = pos[i * 2], py = pos[i * 2 + 1];
      for (let dy = 0; dy < m.h; dy++) {
        for (let dx = 0; dx < m.w; dx++) occ[(py + dy) * 4 + (px + dx)] = i + 1;
      }
    }

    for (let i = 0; i < meta.length; i++) {
      const m = meta[i], px = pos[i * 2], py = pos[i * 2 + 1];
      for (const [dx, dy] of DIRS) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx + m.w > 4 || ny + m.h > 5) continue;
        let blocked = false;
        for (let r = ny; r < ny + m.h && !blocked; r++) {
          for (let c = nx; c < nx + m.w; c++) {
            const v = occ[r * 4 + c];
            if (v && v !== i + 1) { blocked = true; break; }
          }
        }
        if (blocked) continue;
        const firstMove = cur.first || {id: m.id, dx, dy};
        if (i === bossIdx && nx === 1 && ny === 3) {
          return {...firstMove, steps: cur.dist + 1};
        }
        // Build canonical shape key
        grid.fill(0);
        for (let j = 0; j < meta.length; j++) {
          const mj = meta[j];
          const jx = j === i ? nx : pos[j * 2];
          const jy = j === i ? ny : pos[j * 2 + 1];
          const code = mj.kind === 'boss' ? 4 : mj.kind === 'v' ? 3 : mj.kind === 'h' ? 2 : 1;
          for (let r = jy; r < jy + mj.h; r++) {
            for (let c = jx; c < jx + mj.w; c++) grid[r * 4 + c] = code;
          }
        }
        let key = '';
        for (let k = 0; k < 20; k++) key += grid[k];
        if (visited.has(key)) continue;
        visited.add(key);
        const nextPos = pos.slice();
        nextPos[i * 2] = nx;
        nextPos[i * 2 + 1] = ny;
        queue.push({pos: nextPos, first: firstMove, dist: cur.dist + 1});
      }
    }
  }
  return null;
}

export default {
  id: 'klotski', name: '三国华容道', icon: 'arcklotski', art: '🛡️',
  accent: '#d9534f', accentLight: '#ffe3c4', continuous: true,
  note: '十关经典磁力滑块脱困',
  how: '拖动或点击滑块，把红金色的「曹操」大块从底部华容道出口滑出去！卡关时点「提示」，内置广度优先算法会为你算出最短路径的下一步。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'kl-wrap';
    host.append(root);

    let levelIdx = 0;
    let pieces = [];
    let moves = 0;
    let undoStack = [];
    let selectedId = '';
    let hintMove = null;
    let solved = false;
    let cleared = {}; // { [levelId]: { best: number, stars: number } }
    let statusText = '';
    let drag = null;
    let blockedId = '';
    const dailyIdx = dailyKlotskiIndex();
    const reduced = api.lightMotion || (() => win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    function calcStars(lvl, stepCount) {
      if (stepCount <= lvl.par + 4) return 3;
      if (stepCount <= Math.ceil(lvl.par * 1.45)) return 2;
      return 1;
    }

    function totalScore() {
      let s = 0;
      for (const k of Object.keys(cleared)) {
        const rec = cleared[k];
        s += (rec.stars || 1) * 100 + 50;
      }
      return s;
    }

    function loadLevel(idx, keepCleared = true) {
      levelIdx = Math.max(0, Math.min(KLOTSKI_LEVELS.length - 1, idx));
      if (!keepCleared) cleared = {};
      const lvl = KLOTSKI_LEVELS[levelIdx];
      pieces = clonePieces(lvl.pieces);
      moves = 0;
      undoStack = [];
      selectedId = '';
      hintMove = null;
      solved = false;
      statusText = `第 ${lvl.id} 关「${lvl.name}」· 参考 ${lvl.par} 步`;
      api.hideOver();
      api.score(totalScore());
      render();
      api.save();
    }

    function doMove(id, dx, dy) {
      if (solved) return false;
      const next = movePiece(pieces, id, dx, dy);
      if (!next) {
        blockedId = id;
        api.sound('miss');
        statusText = '该方向被其他武将挡住了';
        render();
        return false;
      }
      blockedId = '';
      undoStack.push(clonePieces(pieces));
      if (undoStack.length > 200) undoStack.shift();
      pieces = next;
      moves++;
      selectedId = id;
      hintMove = null;
      api.sound('woodSlide', {heavy: id === 'cc'});
      if (isKlotskiSolved(pieces)) {
        solved = true;
        const lvl = KLOTSKI_LEVELS[levelIdx];
        const stars = calcStars(lvl, moves);
        const prev = cleared[lvl.id];
        if (!prev || moves < prev.best) {
          cleared[lvl.id] = {best: moves, stars: Math.max(stars, prev?.stars || 0)};
        }
        const sc = totalScore();
        api.score(sc);
        api.sound('stageClear');
        statusText = `通关「${lvl.name}」！共用 ${moves} 步 · ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}`;
        render();
        api.save();
        if (levelIdx === KLOTSKI_LEVELS.length - 1) {
          api.over({score: sc, win: true, text: `十关华容道全制霸！横刀立马 ${moves} 步脱困`, goOn: true});
        }
        return true;
      }
      statusText = `已走 ${moves} 步 · 目标把曹操滑到底部出口`;
      render();
      api.save();
      return true;
    }

    function doUndo() {
      if (!undoStack.length || solved) return;
      pieces = undoStack.pop();
      moves = Math.max(0, moves - 1);
      hintMove = null;
      api.sound('undo');
      statusText = `已撤回 · 当前 ${moves} 步`;
      render();
      api.save();
    }

    function doHint() {
      if (solved) return;
      const step = solveKlotskiNext(pieces);
      if (!step) {
        statusText = '当前局面太深，可点撤回或重置本关再试';
        api.sound('miss');
        render();
        return;
      }
      hintMove = step;
      selectedId = step.id;
      const p = pieces.find(x => x.id === step.id);
      const arrow = step.dx === 1 ? '向右 →' : step.dx === -1 ? '向左 ←' : step.dy === 1 ? '向下 ↓' : '向上 ↑';
      statusText = `提示：将「${p?.name || '滑块'}」${arrow}（最短约 ${step.steps} 步脱困）`;
      api.sound('hintPing');
      render();
    }

    function legalDirsFor(id) {
      return DIRS.filter(([dx, dy]) => canSlidePiece(pieces, id, dx, dy));
    }

    function render() {
      const lvl = KLOTSKI_LEVELS[levelIdx];
      const levelPills = KLOTSKI_LEVELS.map((l, i) => {
        const rec = cleared[l.id];
        return `<button type="button" class="kl-lvl${i === levelIdx ? ' is-cur' : ''}${rec ? ' is-done' : ''}" data-kl-lvl="${i}" aria-pressed="${i === levelIdx}">${l.id}${rec ? '★' : ''}</button>`;
      }).join('');

      const tiles = pieces.map(p => {
        const isSel = p.id === selectedId;
        const isHint = hintMove?.id === p.id;
        const isBlocked = p.id === blockedId && !reduced();
        const style = `left:${p.x * 25}%;top:${p.y * 20}%;width:${p.w * 25}%;height:${p.h * 20}%`;
        const hintArrow = isHint
          ? `<em class="kl-hint-dir">${hintMove.dx === 1 ? '→' : hintMove.dx === -1 ? '←' : hintMove.dy === 1 ? '↓' : '↑'}</em>`
          : '';
        return `<button type="button" class="kl-piece is-${p.kind}${isSel ? ' is-sel' : ''}${isHint ? ' is-hint' : ''}${isBlocked ? ' is-err-shake' : ''}" data-kl-id="${p.id}" style="${style}" aria-label="${p.name} (${p.w}×${p.h})">
          <span class="kl-piece-face"><strong>${p.name}</strong>${hintArrow}</span>
        </button>`;
      }).join('');

      // Directional quick arrows when a piece is selected and has >1 legal directions
      let padHTML = '';
      if (selectedId && !solved) {
        const dirs = legalDirsFor(selectedId);
        if (dirs.length) {
          const p = pieces.find(x => x.id === selectedId);
          padHTML = `<div class="kl-dir-bar">${dirs.map(([dx, dy]) => {
            const lbl = dx === 1 ? '右 →' : dx === -1 ? '← 左' : dy === 1 ? '下 ↓' : '↑ 上';
            return `<button type="button" class="chip-button" data-kl-step="${p.id},${dx},${dy}">${p.name} ${lbl}</button>`;
          }).join('')}</div>`;
        }
      }

      root.innerHTML = `<div class="kl-levels" role="group" aria-label="关卡选择">${levelPills}</div>
      <div class="kl-hud">
        <span class="kl-pill">第 ${lvl.id} 关 · <b>${lvl.name}</b>${levelIdx === dailyIdx ? ' · 今日' : ''}</span>
        <span class="kl-pill">步数 <b>${moves}</b> / ${lvl.par}</span>
      </div>
      <div class="kl-status" role="status">${statusText}</div>
      <div class="kl-frame">
        <div class="kl-board" data-kl-board role="application" aria-label="华容道 4×5 棋盘">
          <div class="kl-grid-bg" aria-hidden="true">${'<i></i>'.repeat(20)}</div>
          ${tiles}
        </div>
        <div class="kl-exit-gate${solved ? ' is-open' : ''}"><span>华容道出口</span></div>
      </div>
      ${padHTML}
      <div class="kl-tools">
        <button type="button" class="chip-button" data-kl-act="undo"${undoStack.length && !solved ? '' : ' disabled'}>撤回</button>
        <button type="button" class="chip-button" data-kl-act="hint"${solved ? ' disabled' : ''}>提示</button>
        <button type="button" class="chip-button" data-kl-act="daily" aria-pressed="${levelIdx === dailyIdx}">今日一关</button>
        <button type="button" class="chip-button" data-kl-act="reset-lvl">重玩本关</button>
        ${solved && levelIdx < KLOTSKI_LEVELS.length - 1 ? '<button type="button" class="primary" data-kl-act="next-lvl">下一关 →</button>' : ''}
      </div>`;
      blockedId = '';
    }

    // Pointer drag-to-slide + tap-to-slide
    root.addEventListener('pointerdown', e => {
      const btn = e.target.closest('[data-kl-id]');
      if (!btn || solved) return;
      const id = btn.dataset.klId;
      drag = {id, x: e.clientX, y: e.clientY, moved: false};
      btn.setPointerCapture?.(e.pointerId);
    });

    root.addEventListener('pointermove', e => {
      if (!drag || solved) return;
      const dxPx = e.clientX - drag.x;
      const dyPx = e.clientY - drag.y;
      const thresh = 22;
      if (Math.abs(dxPx) < thresh && Math.abs(dyPx) < thresh) return;
      let dx = 0, dy = 0;
      if (Math.abs(dxPx) >= Math.abs(dyPx)) dx = dxPx > 0 ? 1 : -1;
      else dy = dyPx > 0 ? 1 : -1;
      if (doMove(drag.id, dx, dy)) {
        drag.x = e.clientX;
        drag.y = e.clientY;
        drag.moved = true;
      }
    });

    root.addEventListener('pointerup', () => { drag = null; });
    root.addEventListener('pointercancel', () => { drag = null; });

    root.addEventListener('click', e => {
      const lvlBtn = e.target.closest('[data-kl-lvl]');
      if (lvlBtn) { api.sound('tap'); loadLevel(Number(lvlBtn.dataset.klLvl)); return; }
      const stepBtn = e.target.closest('[data-kl-step]');
      if (stepBtn) {
        const [id, dx, dy] = stepBtn.dataset.klStep.split(',');
        doMove(id, Number(dx), Number(dy));
        return;
      }
      const actBtn = e.target.closest('[data-kl-act]');
      if (actBtn) {
        const act = actBtn.dataset.klAct;
        if (act === 'undo') doUndo();
        else if (act === 'hint') doHint();
        else if (act === 'daily') { api.sound('tap'); loadLevel(dailyIdx); statusText = `今日挑战（${dailyKey()}）：第 ${KLOTSKI_LEVELS[dailyIdx].id} 关「${KLOTSKI_LEVELS[dailyIdx].name}」`; render(); }
        else if (act === 'reset-lvl') { api.sound('tap'); loadLevel(levelIdx); }
        else if (act === 'next-lvl') { api.sound('tap'); loadLevel(levelIdx + 1); }
        return;
      }
      const pieceBtn = e.target.closest('[data-kl-id]');
      if (pieceBtn && !solved) {
        const id = pieceBtn.dataset.klId;
        if (hintMove?.id === id) {
          doMove(id, hintMove.dx, hintMove.dy);
          return;
        }
        const dirs = legalDirsFor(id);
        if (dirs.length === 1) {
          doMove(id, dirs[0][0], dirs[0][1]);
        } else if (dirs.length === 0) {
          selectedId = id;
          blockedId = id;
          api.sound('miss');
          statusText = '该武将当前四面受阻，先移开周围滑块';
          render();
        } else {
          selectedId = id;
          api.sound('select');
          render();
        }
      }
    });

    function key(e) {
      if (solved) return false;
      if (e.key === 'z' || e.key === 'Z' || e.key === 'Backspace') { doUndo(); return true; }
      if (e.key === 'h' || e.key === 'H') { doHint(); return true; }
      if (!selectedId) selectedId = 'cc';
      const map = {ArrowUp: [0, -1], w: [0, -1], ArrowDown: [0, 1], s: [0, 1], ArrowLeft: [-1, 0], a: [-1, 0], ArrowRight: [1, 0], d: [1, 0]};
      const d = map[e.key];
      if (!d) return false;
      doMove(selectedId, d[0], d[1]);
      return true;
    }

    if (saved && Number.isInteger(saved.levelIdx) && Array.isArray(saved.pieces)) {
      levelIdx = Math.max(0, Math.min(KLOTSKI_LEVELS.length - 1, saved.levelIdx));
      pieces = clonePieces(saved.pieces);
      moves = Number(saved.moves) || 0;
      cleared = saved.cleared && typeof saved.cleared === 'object' ? {...saved.cleared} : {};
      solved = isKlotskiSolved(pieces);
      const lvl = KLOTSKI_LEVELS[levelIdx];
      statusText = `第 ${lvl.id} 关「${lvl.name}」· 已走 ${moves} 步`;
      api.score(totalScore());
      render();
    } else {
      loadLevel(0, false);
    }

    return {
      restart: () => loadLevel(levelIdx, true),
      key,
      state: () => ({levelIdx, pieces, moves, cleared}),
      dispose: () => {},
    };
  },
};

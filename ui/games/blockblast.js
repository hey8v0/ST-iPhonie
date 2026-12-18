// 方块拼图 (Block Blast): 8×8 board + 3 pieces at a time, no gravity. Drag a piece onto the board (with vertical
// finger-lift so a thumb never hides the cells) OR tap a piece then tap a cell (arrow keys + Enter also work).
// Clearing full rows & columns builds combo streaks and clears the board for big bonuses.
import {rand, shuffle} from './kit.js';

export const BOARD_N = 8;
const COLORS = ['#4c6ef5', '#f06595', '#20c997', '#fab005', '#ff7b3a', '#9775fa', '#22b8cf'];

/** Curated piece shapes as [dx, dy] offsets normalized to (0,0). */
export const PIECES = [
  {id: 'dot', cells: [[0, 0]], w: 1},
  {id: 'h2', cells: [[0, 0], [1, 0]], w: 3},
  {id: 'v2', cells: [[0, 0], [0, 1]], w: 3},
  {id: 'h3', cells: [[0, 0], [1, 0], [2, 0]], w: 4},
  {id: 'v3', cells: [[0, 0], [0, 1], [0, 2]], w: 4},
  {id: 'h4', cells: [[0, 0], [1, 0], [2, 0], [3, 0]], w: 3},
  {id: 'v4', cells: [[0, 0], [0, 1], [0, 2], [0, 3]], w: 3},
  {id: 'h5', cells: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]], w: 2},
  {id: 'v5', cells: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]], w: 2},
  {id: 'sq2', cells: [[0, 0], [1, 0], [0, 1], [1, 1]], w: 4},
  {id: 'sq3', cells: [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2]], w: 2},
  {id: 'r23', cells: [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]], w: 2},
  {id: 'r32', cells: [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2], [1, 2]], w: 2},
  {id: 'c1', cells: [[0, 0], [1, 0], [0, 1]], w: 3},
  {id: 'c2', cells: [[0, 0], [1, 0], [1, 1]], w: 3},
  {id: 'c3', cells: [[0, 0], [0, 1], [1, 1]], w: 3},
  {id: 'c4', cells: [[1, 0], [0, 1], [1, 1]], w: 3},
  {id: 'l1', cells: [[0, 0], [0, 1], [0, 2], [1, 2]], w: 3},
  {id: 'l2', cells: [[1, 0], [1, 1], [1, 2], [0, 2]], w: 3},
  {id: 'l3', cells: [[0, 0], [1, 0], [2, 0], [0, 1]], w: 3},
  {id: 'l4', cells: [[0, 0], [1, 0], [2, 0], [2, 1]], w: 3},
  {id: 't1', cells: [[0, 0], [1, 0], [2, 0], [1, 1]], w: 3},
  {id: 't2', cells: [[1, 0], [0, 1], [1, 1], [2, 1]], w: 3},
  {id: 't3', cells: [[0, 0], [0, 1], [0, 2], [1, 1]], w: 2},
  {id: 't4', cells: [[1, 0], [1, 1], [1, 2], [0, 1]], w: 2},
  {id: 'z1', cells: [[0, 0], [1, 0], [1, 1], [2, 1]], w: 2},
  {id: 's1', cells: [[1, 0], [2, 0], [0, 1], [1, 1]], w: 2},
  {id: 'bl1', cells: [[0, 0], [0, 1], [0, 2], [1, 2], [2, 2]], w: 1},
  {id: 'bl2', cells: [[2, 0], [2, 1], [0, 2], [1, 2], [2, 2]], w: 1},
];

const PIECE_BY_ID = new Map(PIECES.map(p => [p.id, p]));
const emptyBoard = () => Array.from({length: BOARD_N}, () => Array(BOARD_N).fill(0));
const cloneBoard = b => b.map(r => [...r]);

export function pieceBounds(cells) {
  let maxX = 0, maxY = 0;
  for (const [x, y] of cells) { if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  return {w: maxX + 1, h: maxY + 1};
}

/** Whether `cells` fit on `board` anchored at top-left (ox, oy). */
export function canPlace(board, cells, ox, oy) {
  for (const [dx, dy] of cells) {
    const x = ox + dx, y = oy + dy;
    if (x < 0 || y < 0 || x >= BOARD_N || y >= BOARD_N || board[y][x]) return false;
  }
  return true;
}

/** Whether a single piece can be placed anywhere on `board`. */
export function fitsAnywhere(board, cells) {
  const {w, h} = pieceBounds(cells);
  for (let y = 0; y <= BOARD_N - h; y++) {
    for (let x = 0; x <= BOARD_N - w; x++) {
      if (canPlace(board, cells, x, y)) return true;
    }
  }
  return false;
}

/** Whether any non-null piece in `tray` can still be placed. */
export function hasAnyMove(board, tray) {
  return tray.some(item => item && fitsAnywhere(board, item.cells));
}

/** Finds rows and columns that would become full if `cells` are placed at (ox, oy). */
export function previewClears(board, cells, ox, oy) {
  const placed = new Set(cells.map(([dx, dy]) => `${ox + dx},${oy + dy}`));
  const rows = [], cols = [];
  for (let y = 0; y < BOARD_N; y++) {
    let full = true;
    for (let x = 0; x < BOARD_N; x++) if (!board[y][x] && !placed.has(`${x},${y}`)) { full = false; break; }
    if (full) rows.push(y);
  }
  for (let x = 0; x < BOARD_N; x++) {
    let full = true;
    for (let y = 0; y < BOARD_N; y++) if (!board[y][x] && !placed.has(`${x},${y}`)) { full = false; break; }
    if (full) cols.push(x);
  }
  return {rows, cols};
}

/** Places a piece onto a copy of `board`, clears full rows & columns, and computes points. */
export function placeAndClear(board, piece, ox, oy, streak = 0) {
  if (!canPlace(board, piece.cells, ox, oy)) return null;
  const next = cloneBoard(board);
  for (const [dx, dy] of piece.cells) next[oy + dy][ox + dx] = piece.color;
  const rows = [], cols = [];
  for (let y = 0; y < BOARD_N; y++) if (next[y].every(Boolean)) rows.push(y);
  for (let x = 0; x < BOARD_N; x++) if (next.every(r => r[x])) cols.push(x);
  const clearedCells = new Set();
  for (const y of rows) for (let x = 0; x < BOARD_N; x++) { next[y][x] = 0; clearedCells.add(`${x},${y}`); }
  for (const x of cols) for (let y = 0; y < BOARD_N; y++) { next[y][x] = 0; clearedCells.add(`${x},${y}`); }
  const lines = rows.length + cols.length;
  const allClear = lines > 0 && next.every(r => r.every(v => !v));
  const nextStreak = lines > 0 ? streak + 1 : 0;
  let points = piece.cells.length;
  if (lines > 0) {
    const multi = 1 + (lines - 1) * 0.5;
    const streakMul = 1 + Math.min(8, nextStreak - 1) * 0.35;
    points += Math.round(lines * 10 * multi * streakMul);
  }
  if (allClear) points += 150;
  return {board: next, rows, cols, lines, clearedCells: [...clearedCells], points, streak: nextStreak, allClear};
}

function weightedPick(pool, random) {
  const total = pool.reduce((s, p) => s + (p.w || 1), 0);
  let r = random() * total;
  for (const p of pool) { r -= (p.w || 1); if (r <= 0) return p; }
  return pool[pool.length - 1];
}

/** Deals 3 pieces; biases first piece to fit on the current board so deals feel fair and winnable. */
export function dealTray(board, random = Math.random) {
  const pickColor = () => 1 + Math.floor(random() * COLORS.length);
  const make = p => ({id: p.id, cells: p.cells.map(c => [...c]), color: pickColor()});
  const fitting = PIECES.filter(p => fitsAnywhere(board, p.cells));
  const out = [];
  if (fitting.length) {
    out.push(make(weightedPick(fitting, random)));
  } else {
    out.push(make(weightedPick(PIECES, random)));
  }
  // Simulate placing the first piece if possible to encourage playable combos for slots 2 & 3.
  let sim = board;
  const first = out[0];
  if (fitsAnywhere(sim, first.cells)) {
    const {w, h} = pieceBounds(first.cells);
    outer: for (let y = 0; y <= BOARD_N - h; y++) {
      for (let x = 0; x <= BOARD_N - w; x++) {
        if (canPlace(sim, first.cells, x, y)) {
          sim = placeAndClear(sim, first, x, y, 0).board;
          break outer;
        }
      }
    }
  }
  for (let i = 1; i < 3; i++) {
    const fitNext = PIECES.filter(p => fitsAnywhere(sim, p.cells));
    const chosen = fitNext.length && random() < 0.72 ? weightedPick(fitNext, random) : weightedPick(PIECES, random);
    out.push(make(chosen));
  }
  return shuffle(out, max => Math.floor(random() * max));
}

function normalizeSavedTray(raw) {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  return raw.map(item => {
    if (!item) return null;
    const base = PIECE_BY_ID.get(item.id);
    if (!base) return null;
    const color = Number.isInteger(item.color) && item.color >= 1 && item.color <= COLORS.length ? item.color : 1;
    return {id: base.id, cells: base.cells.map(c => [...c]), color};
  });
}

export default {
  id: 'blockblast', name: '方块拼图', icon: 'blocks', art: '🟦',
  accent: '#5774f5', accentLight: '#d6f0ff', note: '8×8 拖块连消', continuous: true,
  how: '把下方 3 个方块拖进 8×8 棋盘（也可先点方块再点棋盘格子）。填满整行或整列即消除，连续消除有连击加分；3 个都不再放得下时结束。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'bb-wrap';
    root.innerHTML = `
      <div class="bb-banner" data-bb-banner aria-live="polite"></div>
      <div class="bb-board" data-bb-board role="grid" aria-label="方块拼图 8×8 棋盘"></div>
      <div class="bb-tray" data-bb-tray role="group" aria-label="备选方块"></div>`;
    host.append(root);
    const boardEl = root.querySelector('[data-bb-board]');
    const trayEl = root.querySelector('[data-bb-tray]');
    const bannerEl = root.querySelector('[data-bb-banner]');

    // Build 64 board cells once so animations & previews stay crisp.
    const cellEls = [];
    for (let y = 0; y < BOARD_N; y++) {
      for (let x = 0; x < BOARD_N; x++) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'bb-cell';
        b.dataset.x = String(x);
        b.dataset.y = String(y);
        b.setAttribute('aria-label', `第 ${y + 1} 行第 ${x + 1} 列`);
        boardEl.append(b);
        cellEls.push(b);
      }
    }

    let board, tray, score, streak, grace, selected, over, ghost, drag, bannerTimer = 0, flashTimer = 0;
    const cellAt = (x, y) => cellEls[y * BOARD_N + x];

    function showBanner(text) {
      win.clearTimeout(bannerTimer);
      bannerEl.textContent = text;
      bannerEl.classList.toggle('show', !!text);
      if (text) bannerTimer = win.setTimeout(() => { bannerEl.classList.remove('show'); }, 1400);
    }

    function clearPreview() {
      for (const el of cellEls) el.classList.remove('is-ghost', 'is-bad', 'is-clear-hint');
    }

    function paintPreview(piece, ox, oy) {
      clearPreview();
      if (!piece || ox == null || oy == null) return;
      const ok = canPlace(board, piece.cells, ox, oy);
      if (ok) {
        const {rows, cols} = previewClears(board, piece.cells, ox, oy);
        for (const y of rows) for (let x = 0; x < BOARD_N; x++) cellAt(x, y).classList.add('is-clear-hint');
        for (const x of cols) for (let y = 0; y < BOARD_N; y++) cellAt(x, y).classList.add('is-clear-hint');
      }
      for (const [dx, dy] of piece.cells) {
        const x = ox + dx, y = oy + dy;
        if (x >= 0 && y >= 0 && x < BOARD_N && y < BOARD_N) {
          const el = cellAt(x, y);
          el.classList.add(ok ? 'is-ghost' : 'is-bad');
          if (ok) el.style.setProperty('--bb-ghost', COLORS[piece.color - 1]);
        }
      }
    }

    function renderBoard(flashing = null) {
      for (let y = 0; y < BOARD_N; y++) {
        for (let x = 0; x < BOARD_N; x++) {
          const el = cellAt(x, y), c = board[y][x];
          el.classList.toggle('filled', !!c);
          if (c) el.style.setProperty('--bb-c', COLORS[c - 1]);
          else el.style.removeProperty('--bb-c');
          el.classList.toggle('is-flash', !!flashing?.has(`${x},${y}`));
        }
      }
    }

    function miniPieceHTML(piece) {
      if (!piece) return '';
      const {w, h} = pieceBounds(piece.cells);
      const set = new Set(piece.cells.map(([x, y]) => `${x},${y}`));
      const cells = [];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          cells.push(`<i class="${set.has(`${x},${y}`) ? 'on' : ''}"></i>`);
        }
      }
      return `<span class="bb-mini" style="--pw:${w};--ph:${h};--bb-c:${COLORS[piece.color - 1]}">${cells.join('')}</span>`;
    }

    function renderTray() {
      trayEl.innerHTML = tray.map((piece, i) => {
        if (!piece) return `<div class="bb-slot is-empty" data-bb-slot="${i}"></div>`;
        const can = fitsAnywhere(board, piece.cells);
        return `<button type="button" class="bb-slot${selected === i ? ' is-picked' : ''}${can ? '' : ' is-stuck'}" data-bb-slot="${i}" aria-label="备选方块 ${i + 1}${can ? '' : '（当前放不下）'}" aria-pressed="${selected === i}">${miniPieceHTML(piece)}</button>`;
      }).join('');
    }

    function finishMove(slotIndex, ox, oy) {
      const piece = tray[slotIndex];
      if (!piece) return false;
      const res = placeAndClear(board, piece, ox, oy, grace > 0 ? streak : 0);
      if (!res) return false;
      board = res.board;
      tray[slotIndex] = null;
      selected = -1;
      score += res.points;
      if (res.lines > 0) {
        streak = res.streak;
        grace = 3;
      } else {
        grace = Math.max(0, grace - 1);
        if (grace === 0) streak = 0;
      }
      api.score(score);
      clearPreview();
      if (res.lines > 0) {
        const flashSet = new Set(res.clearedCells);
        renderBoard(flashSet);
        api.flyScore?.(boardEl.querySelector('.is-flash'), res.points);
        win.clearTimeout(flashTimer);
        flashTimer = win.setTimeout(() => renderBoard(), 280);
        api.sound?.('combo', {step: Math.min(8, streak + res.lines)});
        if (res.allClear) { api.sound?.('clear'); showBanner(`全盘清空！+${res.points}`); }
        else if (streak >= 2) showBanner(`${streak} 连击 · ${res.lines > 1 ? `${res.lines} 排同消 ` : ''}+${res.points}`);
        else if (res.lines >= 2) showBanner(`${res.lines} 排同消！+${res.points}`);
        else showBanner(`+${res.points}`);
      } else {
        renderBoard();
        api.sound?.('place');
      }
      if (tray.every(p => !p)) tray = dealTray(board);
      renderTray();
      api.save?.();
      if (!hasAnyMove(board, tray)) {
        over = true;
        api.over({score, text: streak >= 2 ? `本局最高连击，共得 ${score} 分` : `棋盘已经放不下剩余方块了`});
      }
      return true;
    }

    function dropAnchorForPointer(piece, clientX, clientY, isTouch, rect = boardEl.getBoundingClientRect()) {
      if (!rect.width || !rect.height) return null;
      const cellW = rect.width / BOARD_N, cellH = rect.height / BOARD_N;
      const {w, h} = pieceBounds(piece.cells);
      const liftY = isTouch ? Math.max(46, h * cellH * 0.55 + 24) : 0;
      const gx = (clientX - rect.left) / cellW - w / 2;
      const gy = (clientY - liftY - rect.top) / cellH - h / 2;
      const ox = Math.round(gx), oy = Math.round(gy);
      if (ox < -2 || oy < -2 || ox > BOARD_N + 1 || oy > BOARD_N + 1) return null;
      return {ox, oy, liftY};
    }

    function removeGhost() {
      if (ghost) { ghost.remove(); ghost = null; }
      clearPreview();
    }

    function startDrag(e, slotIndex) {
      if (over) return;
      const piece = tray[slotIndex];
      if (!piece) return;
      const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
      const boardRect = boardEl.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      drag = {
        slot: slotIndex,
        piece,
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        isTouch,
        boardRect,
        rootRect,
        cellPx: Math.max(22, (boardRect.width || 280) / BOARD_N),
        pieceH: pieceBounds(piece.cells).h,
        anchor: null,
        lastKey: '',
      };
      e.target.closest?.('[data-bb-slot]')?.setPointerCapture?.(e.pointerId);
    }

    function onMove(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      if (!drag.moved && dist >= 8) {
        drag.moved = true;
        selected = drag.slot;
        const slotEl = trayEl.querySelector(`[data-bb-slot="${drag.slot}"]`);
        slotEl?.classList.add('is-dragging');
        ghost = doc.createElement('div');
        ghost.className = 'bb-floating';
        ghost.style.setProperty('--cell-px', `${drag.cellPx}px`);
        ghost.innerHTML = miniPieceHTML(drag.piece);
        root.append(ghost);
        api.sound?.('tap');
      }
      if (!drag.moved || !ghost) return;
      const liftY = drag.isTouch ? Math.max(46, drag.pieceH * drag.cellPx * 0.55 + 24) : 0;
      const rr = drag.rootRect;
      ghost.style.left = `${e.clientX - rr.left}px`;
      ghost.style.top = `${e.clientY - liftY - rr.top}px`;
      const hit = dropAnchorForPointer(drag.piece, e.clientX, e.clientY, drag.isTouch, drag.boardRect);
      drag.anchor = hit;
      const key = hit ? `${hit.ox},${hit.oy}` : '';
      if (key !== drag.lastKey) {
        drag.lastKey = key;
        if (hit) paintPreview(drag.piece, hit.ox, hit.oy);
        else clearPreview();
      }
    }

    function onUp(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const cur = drag;
      drag = null;
      trayEl.querySelector(`[data-bb-slot="${cur.slot}"]`)?.classList.remove('is-dragging');
      removeGhost();
      if (!cur.moved) {
        // Simple tap: toggle selection so user can tap board cell to place.
        selected = selected === cur.slot ? -1 : cur.slot;
        api.sound?.('tap');
        renderTray();
        return;
      }
      if (cur.anchor && finishMove(cur.slot, cur.anchor.ox, cur.anchor.oy)) return;
      api.sound?.('miss');
      renderTray();
    }

    trayEl.addEventListener('pointerdown', e => {
      const slot = e.target.closest('[data-bb-slot]');
      if (!slot) return;
      const i = Number(slot.dataset.bbSlot);
      if (!tray[i]) return;
      e.preventDefault();
      startDrag(e, i);
    });
    win.addEventListener('pointermove', onMove);
    win.addEventListener('pointerup', onUp);
    win.addEventListener('pointercancel', onUp);

    boardEl.addEventListener('click', e => {
      if (over || selected < 0) return;
      const cell = e.target.closest('.bb-cell');
      if (!cell) return;
      const piece = tray[selected];
      if (!piece) return;
      const x = Number(cell.dataset.x), y = Number(cell.dataset.y);
      // Try exact top-left first, then centered around tapped cell.
      const {w, h} = pieceBounds(piece.cells);
      const ox = canPlace(board, piece.cells, x, y) ? x : Math.max(0, Math.min(BOARD_N - w, x - Math.floor(w / 2)));
      const oy = canPlace(board, piece.cells, x, y) ? y : Math.max(0, Math.min(BOARD_N - h, y - Math.floor(h / 2)));
      if (!finishMove(selected, ox, oy)) api.sound?.('miss');
    });

    function restart() {
      win.clearTimeout(bannerTimer); win.clearTimeout(flashTimer);
      removeGhost();
      board = emptyBoard();
      tray = dealTray(board);
      score = 0; streak = 0; grace = 0; selected = -1; over = false;
      api.score(0);
      showBanner('');
      renderBoard();
      renderTray();
    }

    if (saved?.board?.length === BOARD_N && normalizeSavedTray(saved.tray)) {
      board = saved.board.map(r => r.map(v => Number(v) || 0));
      tray = normalizeSavedTray(saved.tray);
      score = Number(saved.score) || 0;
      streak = Number(saved.streak) || 0;
      grace = Number(saved.grace) || 0;
      selected = -1; over = false;
      api.score(score);
      renderBoard();
      renderTray();
      if (!hasAnyMove(board, tray)) restart();
    } else restart();

    return {
      restart,
      state: () => over ? null : {
        board,
        tray: tray.map(p => p ? {id: p.id, color: p.color} : null),
        score, streak, grace,
      },
      dispose() {
        win.clearTimeout(bannerTimer); win.clearTimeout(flashTimer);
        win.removeEventListener('pointermove', onMove);
        win.removeEventListener('pointerup', onUp);
        win.removeEventListener('pointercancel', onUp);
        root.remove();
      },
    };
  },
};

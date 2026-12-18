// 四子棋 (Connect 4): 7 columns × 6 rows gravity board against phone AI (休闲 / 高手 alpha-beta minimax).
// Player is Red (1, goes first), Phone AI is Gold (2). Best record = fewest moves to win.

import {thinkDelay} from './kit.js';

export const COLS = 7;
export const ROWS = 6;
const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];
const COL_ORDER = [3, 2, 4, 1, 5, 0, 6];

export function emptyBoard() {
  return Array.from({length: ROWS}, () => Array(COLS).fill(0));
}

/** Returns the lowest empty row in column `c`, or -1 if the column is full. */
export function dropRow(b, c) {
  if (c < 0 || c >= COLS) return -1;
  for (let r = ROWS - 1; r >= 0; r--) if (b[r][c] === 0) return r;
  return -1;
}

/** Returns winning 4+ cell coordinates `[[r, c], ...]` through (r, c), or null. */
export function findWinLine(b, r, c) {
  const who = b[r]?.[c];
  if (!who) return null;
  for (const [dc, dr] of DIRS) {
    const line = [[r, c]];
    for (const s of [1, -1]) {
      for (let k = 1; k < 4; k++) {
        const nr = r + dr * k * s, nc = c + dc * k * s;
        if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS || b[nr][nc] !== who) break;
        line.push([nr, nc]);
      }
    }
    if (line.length >= 4) return line;
  }
  return null;
}

export function isFull(b) {
  for (let c = 0; c < COLS; c++) if (b[0][c] === 0) return false;
  return true;
}

function scoreWindow(cells, who, opp) {
  let mine = 0, theirs = 0, empty = 0;
  for (const v of cells) {
    if (v === who) mine++;
    else if (v === opp) theirs++;
    else empty++;
  }
  if (mine === 4) return 10000;
  if (mine === 3 && empty === 1) return 16;
  if (mine === 2 && empty === 2) return 4;
  if (theirs === 3 && empty === 1) return -22;
  if (theirs === 2 && empty === 2) return -4;
  return 0;
}

function evaluate(b, who) {
  const opp = who === 1 ? 2 : 1;
  let score = 0;
  // Center column control is critical in Connect 4
  for (let r = 0; r < ROWS; r++) {
    if (b[r][3] === who) score += 6;
    else if (b[r][3] === opp) score -= 6;
  }
  // Horizontal
  for (let r = 0; r < ROWS; r++) for (let c = 0; c <= COLS - 4; c++) {
    score += scoreWindow([b[r][c], b[r][c + 1], b[r][c + 2], b[r][c + 3]], who, opp);
  }
  // Vertical
  for (let c = 0; c < COLS; c++) for (let r = 0; r <= ROWS - 4; r++) {
    score += scoreWindow([b[r][c], b[r + 1][c], b[r + 2][c], b[r + 3][c]], who, opp);
  }
  // Diagonal down-right & up-right
  for (let r = 0; r <= ROWS - 4; r++) for (let c = 0; c <= COLS - 4; c++) {
    score += scoreWindow([b[r][c], b[r + 1][c + 1], b[r + 2][c + 2], b[r + 3][c + 3]], who, opp);
    score += scoreWindow([b[r + 3][c], b[r + 2][c + 1], b[r + 1][c + 2], b[r][c + 3]], who, opp);
  }
  return score;
}

/** Picks a column for `who` (default 2 = AI). `hard` searches 5-ply alpha-beta; easy searches 2-ply with noise. */
export function bestColumn(b, who = 2, hard = true, rand = Math.random) {
  const valid = COL_ORDER.filter(c => dropRow(b, c) >= 0);
  if (!valid.length) return -1;
  const opp = who === 1 ? 2 : 1;

  // Immediate win or mandatory block
  for (const c of valid) {
    const r = dropRow(b, c);
    b[r][c] = who;
    const win = !!findWinLine(b, r, c);
    b[r][c] = 0;
    if (win) return c;
  }
  for (const c of valid) {
    const r = dropRow(b, c);
    b[r][c] = opp;
    const lose = !!findWinLine(b, r, c);
    b[r][c] = 0;
    if (lose) return c;
  }

  const maxDepth = hard ? 5 : 2;
  const deadline = Date.now() + (hard ? 45 : 15);
  let nodes = 0, timedOut = false;
  function negamax(depth, turn, alpha, beta) {
    nodes++;
    if ((nodes & 63) === 0 && Date.now() >= deadline) timedOut = true;
    const cols = COL_ORDER.filter(c => dropRow(b, c) >= 0);
    if (!cols.length) return 0;
    if (depth === 0 || timedOut) return evaluate(b, turn);
    const other = turn === 1 ? 2 : 1;
    let best = -1e9;
    for (const c of cols) {
      const r = dropRow(b, c);
      b[r][c] = turn;
      const sc = findWinLine(b, r, c) ? 100000 + depth * 100 : -negamax(depth - 1, other, -beta, -alpha);
      b[r][c] = 0;
      if (sc > best) best = sc;
      if (sc > alpha) alpha = sc;
      if (alpha >= beta || timedOut) break;
    }
    return best;
  }

  const scored = valid.map(c => {
    const r = dropRow(b, c);
    b[r][c] = who;
    const sc = -negamax(maxDepth - 1, opp, -1e9, 1e9);
    b[r][c] = 0;
    return {c, sc: sc + (hard ? 0 : (rand() - 0.5) * 18)};
  });
  scored.sort((a, b2) => b2.sc - a.sc);
  const top = scored[0].sc;
  const pool = scored.filter(x => x.sc >= top - (hard ? 2 : 10));
  return pool[Math.floor(rand() * pool.length)].c;
}

export default {
  id: 'connect4', name: '四子棋', icon: 'board', art: '🔴',
  accent: '#eb4b4b', accentLight: '#ffebc2', unit: '步', lower: true,
  note: '重力四连人机对弈',
  how: '点击任意一列，棋子沿重力落到底部，先在横、竖或斜向连成 4 颗就赢。键盘按 1–7 也可快速落子。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'c4-wrap';
    host.append(root);

    let board, turn, hard = true, moves = 0, lastCell = null, winSet = new Set(), history = [], over = false, thinking = false, statusText = '', timer = 0;

    function finish(winner, line) {
      over = true; thinking = false;
      winSet = new Set((line || []).map(([r, c]) => `${r},${c}`));
      api.score(moves);
      if (winner === 1) {
        statusText = `四子连珠！你用 ${moves} 步赢了`;
        render();
        api.over({score: moves, win: true, text: `只用 ${moves} 步就击败了手机！`});
      } else if (winner === 2) {
        statusText = '手机连成了四子，再来一局？';
        render();
        api.over({score: 0, text: '手机抢先四连，换个思路再战！'});
      } else {
        statusText = '棋盘下满，平局！';
        render();
        api.over({score: 0, text: '棋逢对手，平局收场！'});
      }
    }

    function place(c, who) {
      const r = dropRow(board, c);
      if (r < 0) return false;
      board[r][c] = who;
      lastCell = [r, c];
      if (who === 1) moves++;
      api.score(moves);
      api.sound('c4Drop');
      const line = findWinLine(board, r, c);
      if (line) { finish(who, line); return true; }
      if (isFull(board)) { finish(0, null); return true; }
      return false;
    }

    function playColumn(c) {
      if (over || thinking || turn !== 1) return;
      if (dropRow(board, c) < 0) return;
      history.push({board: board.map(r => [...r]), moves, lastCell});
      if (history.length > 21) history.shift();
      const ended = place(c, 1);
      if (ended) return;
      turn = 2; thinking = true;
      statusText = '手机思考中……';
      render();
      api.save();
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        timer = 0;
        if (over) return;
        const aiCol = bestColumn(board, 2, hard);
        thinking = false;
        if (aiCol < 0) { finish(0, null); return; }
        const aiEnded = place(aiCol, 2);
        if (!aiEnded) {
          turn = 1;
          statusText = '轮到你（红子）';
          render();
          api.save();
        }
      }, thinkDelay({fast: true, hard, quick: moves < 2}));
    }

    function undo() {
      if (thinking || over || !history.length) return;
      const snap = history.pop();
      board = snap.board;
      moves = snap.moves;
      lastCell = snap.lastCell;
      turn = 1;
      statusText = '已悔棋，轮到你（红子）';
      api.score(moves);
      api.sound('undo');
      render();
      api.save();
    }

    function render() {
      const colsTop = Array.from({length: COLS}, (_, c) => {
        const open = !over && !thinking && turn === 1 && dropRow(board, c) >= 0;
        return `<button type="button" class="c4-col-btn" data-col="${c}" aria-label="落入第 ${c + 1} 列"${open ? '' : ' disabled'}>${c + 1}</button>`;
      }).join('');
      const cells = [];
      for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
        const v = board[r][c];
        const isLast = lastCell && lastCell[0] === r && lastCell[1] === c;
        const isWin = winSet.has(`${r},${c}`);
        const open = !over && !thinking && turn === 1 && dropRow(board, c) >= 0;
        cells.push(`<button type="button" class="c4-slot" data-col="${c}" aria-label="第 ${r + 1} 行第 ${c + 1} 列${v === 1 ? ' 红子' : v === 2 ? ' 黄子' : ''}"${open ? '' : ' disabled'}><span class="c4-disc${v === 1 ? ' is-p1' : v === 2 ? ' is-p2' : ''}${isLast ? ' is-last' : ''}${isWin ? ' is-win' : ''}"></span></button>`);
      }
      root.innerHTML = `<div class="c4-hud">
        <span class="c4-pill${turn === 1 && !over ? ' is-on' : ''}"><i class="c4-dot is-p1"></i>你</span>
        <span class="c4-status">${statusText}</span>
        <span class="c4-pill${turn === 2 && !over ? ' is-on' : ''}"><i class="c4-dot is-p2"></i>手机</span>
      </div>
      <div class="c4-board-shell">
        <div class="c4-col-bar">${colsTop}</div>
        <div class="c4-grid" role="grid" aria-label="四子棋棋盘">${cells.join('')}</div>
      </div>
      <div class="c4-tools">
        <button type="button" class="chip-button" data-act="undo"${thinking || over || !history.length ? ' disabled' : ''}>悔棋</button>
        <button type="button" class="chip-button" data-act="diff">${hard ? '高手 AI' : '休闲 AI'}</button>
      </div>`;
    }

    root.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'undo') { undo(); return; }
      if (act === 'diff') { hard = !hard; api.sound('tap'); statusText = hard ? '已切换为高手 AI' : '已切换为休闲 AI'; render(); api.save(); return; }
      const colBtn = e.target.closest('[data-col]');
      if (colBtn && !colBtn.disabled) playColumn(Number(colBtn.dataset.col));
    });

    function reset(restore) {
      win.clearTimeout(timer); timer = 0;
      over = false; thinking = false; winSet = new Set(); history = [];
      if (restore && Array.isArray(saved?.board) && saved.board.length === ROWS) {
        board = saved.board.map(r => r.slice(0, COLS));
        moves = Number(saved.moves) || 0;
        hard = saved.hard !== false;
        lastCell = Array.isArray(saved.lastCell) ? saved.lastCell : null;
        turn = 1;
      } else {
        board = emptyBoard();
        moves = 0;
        lastCell = null;
        turn = 1;
      }
      statusText = '轮到你（红子）';
      api.score(moves);
      render();
    }

    reset(true);
    return {
      restart: () => reset(false),
      key: e => {
        if (e.key >= '1' && e.key <= '7') { playColumn(Number(e.key) - 1); return true; }
        return false;
      },
      state: () => over ? null : {board, moves, hard, lastCell},
      dispose: () => win.clearTimeout(timer),
    };
  },
};

// 黑白棋 (Othello / Reversi): player (Black=1) vs phone AI (White=2) on an 8×8 emerald board.
// Legal-move dots, animated disc flips, auto-pass handling, undo, and 休闲 / 高手 AI (2-ply positional minimax).

import {thinkDelay} from './kit.js';

const N = 8;
const DIRS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const WEIGHTS = [
  [120, -25, 20,  5,  5, 20, -25, 120],
  [-25, -45, -5, -5, -5, -5, -45, -25],
  [ 20,  -5, 15,  3,  3, 15,  -5,  20],
  [  5,  -5,  3,  3,  3,  3,  -5,   5],
  [  5,  -5,  3,  3,  3,  3,  -5,   5],
  [ 20,  -5, 15,  3,  3, 15,  -5,  20],
  [-25, -45, -5, -5, -5, -5, -45, -25],
  [120, -25, 20,  5,  5, 20, -25, 120],
];

export function initialBoard() {
  const b = Array.from({length: N}, () => Array(N).fill(0));
  b[3][3] = 2; b[4][4] = 2; b[3][4] = 1; b[4][3] = 1;
  return b;
}

/** Coordinates [x, y] that would flip if `who` plays at (x, y). Empty array if illegal. */
export function flipsFor(b, x, y, who) {
  if (x < 0 || y < 0 || x >= N || y >= N || b[y][x] !== 0) return [];
  const opp = who === 1 ? 2 : 1, all = [];
  for (const [dx, dy] of DIRS) {
    const line = [];
    let nx = x + dx, ny = y + dy;
    while (nx >= 0 && ny >= 0 && nx < N && ny < N && b[ny][nx] === opp) {
      line.push([nx, ny]);
      nx += dx; ny += dy;
    }
    if (line.length && nx >= 0 && ny >= 0 && nx < N && ny < N && b[ny][nx] === who) all.push(...line);
  }
  return all;
}

export function legalMoves(b, who) {
  const out = [];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const f = flipsFor(b, x, y, who);
      if (f.length) out.push({x, y, flips: f});
    }
  }
  return out;
}

export function applyMove(b, x, y, who) {
  const flips = flipsFor(b, x, y, who);
  if (!flips.length) return null;
  const next = b.map(r => [...r]);
  next[y][x] = who;
  for (const [fx, fy] of flips) next[fy][fx] = who;
  return {board: next, flips};
}

export function countDiscs(b) {
  let black = 0, white = 0;
  for (const row of b) for (const v of row) { if (v === 1) black++; else if (v === 2) white++; }
  return {black, white};
}

function evaluate(b, who) {
  const opp = who === 1 ? 2 : 1;
  const {black, white} = countDiscs(b);
  const empty = N * N - black - white;
  let pos = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (b[y][x] === who) pos += WEIGHTS[y][x];
      else if (b[y][x] === opp) pos -= WEIGHTS[y][x];
    }
  }
  const mob = (legalMoves(b, who).length - legalMoves(b, opp).length) * 8;
  const discDiff = (who === 1 ? black - white : white - black);
  return empty <= 10 ? discDiff * 25 + pos : pos + mob + discDiff;
}

export function bestMove(b, who = 2, hard = true) {
  const moves = legalMoves(b, who);
  if (!moves.length) return null;
  const opp = who === 1 ? 2 : 1;
  let best = moves[0], bestVal = -Infinity;
  for (const m of moves) {
    const after = applyMove(b, m.x, m.y, who).board;
    let val;
    if (!hard) {
      val = WEIGHTS[m.y][m.x] * 0.6 + m.flips.length * 4 + Math.random() * 14;
    } else {
      const oppMoves = legalMoves(after, opp);
      if (!oppMoves.length) {
        val = evaluate(after, who) + 40;
      } else {
        let worst = Infinity;
        for (const om of oppMoves) {
          const afterOpp = applyMove(after, om.x, om.y, opp).board;
          const sc = evaluate(afterOpp, who);
          if (sc < worst) worst = sc;
        }
        val = worst + Math.random() * 2;
      }
    }
    if (val > bestVal) { bestVal = val; best = m; }
  }
  return best;
}

export default {
  id: 'reversi', name: '黑白棋', icon: 'board', art: '⚪',
  accent: '#40ba5a', accentLight: '#e5ffc9', note: '夹子翻盘人机对弈',
  how: '你执黑先下，把对手白子夹在中间即可全部翻转。点亮圆点为可落子位置；无子可下时自动让步，棋盘满或双方无子可落时子多者胜。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'rev-wrap';
    host.append(root);

    let board, turn, hard = true, lastMove, flippedMap, history, over, thinking, statusText = '', timer = 0;
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    function buildFlipWave(flips, ox, oy) {
      const m = new Map();
      if (reduced()) return m;
      const ordered = flips.slice().sort((a, b) => Math.max(Math.abs(a[0] - ox), Math.abs(a[1] - oy)) - Math.max(Math.abs(b[0] - ox), Math.abs(b[1] - oy)));
      ordered.forEach(([fx, fy], idx) => m.set(`${fx},${fy}`, Math.min(280, idx * 48)));
      return m;
    }

    function finishGame() {
      over = true; thinking = false;
      const {black, white} = countDiscs(board);
      api.score(black);
      if (black > white) {
        statusText = `你赢了！黑 ${black} : 白 ${white}`;
        render();
        api.over({score: black, win: true, text: `黑 ${black} : 白 ${white}，成功翻盘手机！`});
      } else if (black < white) {
        statusText = `手机赢了！黑 ${black} : 白 ${white}`;
        render();
        api.over({score: 0, text: `黑 ${black} : 白 ${white}，再来一局？`});
      } else {
        statusText = `平局！黑 ${black} : 白 ${white}`;
        render();
        api.over({score: black, win: true, text: `势均力敌，各占 ${black} 子！`});
      }
    }

    function advanceTurn(nextWho) {
      const myMoves = legalMoves(board, nextWho);
      const other = nextWho === 1 ? 2 : 1;
      const otherMoves = legalMoves(board, other);
      if (!myMoves.length && !otherMoves.length) { finishGame(); return; }
      if (!myMoves.length) {
        statusText = nextWho === 1 ? '你无子可落，手机继续' : '手机无子可落，轮到你（黑）';
        turn = other;
        render();
        if (turn === 2) scheduleAI();
        return;
      }
      turn = nextWho;
      statusText = turn === 1 ? '轮到你（黑）' : '手机思考中……';
      render();
      if (turn === 2) scheduleAI();
    }

    function scheduleAI() {
      thinking = true;
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        thinking = false;
        if (over) return;
        const m = bestMove(board, 2, hard);
        if (!m) { advanceTurn(1); return; }
        const res = applyMove(board, m.x, m.y, 2);
        board = res.board;
        lastMove = [m.x, m.y];
        flippedMap = buildFlipWave(res.flips, m.x, m.y);
        api.score(countDiscs(board).black);
        api.sound?.('flipDisc', {step: Math.min(8, res.flips.length), pan: (m.x / 7) * 2 - 1});
        advanceTurn(1);
        api.save?.();
      }, thinkDelay({hard, quick: legalMoves(board, 2).length <= 1}));
    }

    function playAt(x, y) {
      if (over || thinking || turn !== 1) return;
      const res = applyMove(board, x, y, 1);
      if (!res) { api.sound?.('miss'); return; }
      history.push({board: board.map(r => [...r]), lastMove});
      if (history.length > 40) history.shift();
      board = res.board;
      lastMove = [x, y];
      flippedMap = buildFlipWave(res.flips, x, y);
      api.score(countDiscs(board).black);
      api.sound?.(res.flips.length >= 2 ? 'flipDisc' : 'stone', {step: Math.min(8, res.flips.length), pan: (x / 7) * 2 - 1});
      const cellEl = root.querySelector(`[data-rx="${x}"][data-ry="${y}"]`);
      if (cellEl && res.flips.length >= 2) api.flyScore?.(cellEl, res.flips.length);
      advanceTurn(2);
      api.save?.();
    }

    function undo() {
      if (over || thinking || !history.length) return;
      const prev = history.pop();
      board = prev.board;
      lastMove = prev.lastMove;
      flippedMap = new Map();
      turn = 1;
      statusText = '已悔一步，轮到你（黑）';
      api.score(countDiscs(board).black);
      api.sound?.('undo');
      render();
      api.save?.();
    }

    function render() {
      const {black, white} = countDiscs(board);
      const winColor = over ? (black > white ? 1 : white > black ? 2 : 0) : 0;
      const valid = !over && turn === 1 ? new Map(legalMoves(board, 1).map(m => [`${m.x},${m.y}`, m.flips.length])) : new Map();
      const cells = [];
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const v = board[y][x];
          const k = `${x},${y}`;
          const isLast = lastMove && lastMove[0] === x && lastMove[1] === y;
          const flipDelay = flippedMap.get(k);
          const isFlip = flipDelay !== undefined;
          const isWinDisc = winColor && v === winColor;
          const hint = valid.get(k);
          const flipStyle = isFlip ? ` style="animation-delay:${flipDelay}ms"` : '';
          cells.push(`<button type="button" class="rev-cell${hint ? ' is-legal' : ''}${isLast ? ' is-last' : ''}" data-rx="${x}" data-ry="${y}" aria-label="第${y + 1}行第${x + 1}列${v === 1 ? '黑子' : v === 2 ? '白子' : hint ? `可落子翻${hint}子` : '空'}">${v ? `<span class="rev-disc ${v === 1 ? 'is-black' : 'is-white'}${isFlip ? ' is-flip' : ''}${isLast && !reduced() ? ' is-drop' : ''}${isWinDisc ? ' is-win-disc' : ''}"${flipStyle}></span>` : hint ? '<span class="rev-dot" aria-hidden="true"></span>' : ''}</button>`);
        }
      }
      root.innerHTML = `
        <div class="rev-hud">
          <span class="rev-pill${turn === 1 && !over ? ' is-turn' : ''}"><i class="rev-mini is-black"></i>你 <b>${black}</b></span>
          <span class="rev-pill${turn === 2 && !over ? ' is-turn' : ''}"><i class="rev-mini is-white"></i>手机 <b>${white}</b></span>
        </div>
        <div class="rev-board" role="grid" aria-label="黑白棋 8×8 棋盘">${cells.join('')}</div>
        <p class="game-status">${statusText}</p>
        <div class="rev-tools">
          <button type="button" class="chip-button" data-rev-act="undo" ${history.length && !thinking && !over ? '' : 'disabled'}>悔一步</button>
          <button type="button" class="chip-button" data-rev-act="diff">${hard ? '难度：高手' : '难度：休闲'}</button>
        </div>`;
    }

    root.addEventListener('click', e => {
      const cell = e.target.closest('[data-rx]');
      if (cell) { playAt(Number(cell.dataset.rx), Number(cell.dataset.ry)); return; }
      const act = e.target.closest('[data-rev-act]')?.dataset.revAct;
      if (act === 'undo') undo();
      else if (act === 'diff') { hard = !hard; api.sound?.('tap'); render(); api.save?.(); }
    });

    function restart() {
      win.clearTimeout(timer);
      board = initialBoard(); turn = 1; lastMove = null; flippedMap = new Map(); history = []; over = false; thinking = false;
      statusText = '你执黑先下，点圆点落子';
      api.score(2);
      render();
    }

    if (saved?.board?.length === N) {
      board = saved.board; turn = saved.turn === 2 ? 2 : 1; hard = saved.hard !== false;
      lastMove = saved.lastMove || null; flippedMap = new Map(); history = []; over = false; thinking = false;
      api.score(countDiscs(board).black);
      advanceTurn(turn);
    } else restart();

    return {
      restart,
      state: () => over ? null : {board, turn, hard, lastMove},
      dispose() { win.clearTimeout(timer); root.remove(); },
    };
  },
};

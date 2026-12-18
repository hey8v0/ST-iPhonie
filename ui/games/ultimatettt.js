// 终极井字棋 (Ultimate Tic-Tac-Toe): 3×3 macro board where each cell is a 3×3 micro board!
// Playing in cell `c` of a sub-board forces the opponent into sub-board `c`. If that sub-board is already
// won or full, the opponent may play in ANY open sub-board. Win 3 sub-boards in a row to win the match!

import {thinkDelay} from './kit.js';

const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

/** Returns 1 or 2 if someone has 3 in a row, 'D' if full draw, or 0 if still open. */
export function checkLine(cells) {
  for (const [a, b, c] of LINES) {
    const v = cells[a];
    if ((v === 1 || v === 2) && v === cells[b] && v === cells[c]) return v;
  }
  return cells.every(v => v !== 0) ? 'D' : 0;
}

export function freshGame() {
  return {
    boards: Array.from({length: 9}, () => Array(9).fill(0)),
    macro: Array(9).fill(0),
    active: -1, // -1 = any open sub-board
    turn: 1,    // 1 = player (✕), 2 = phone (◯)
    moves: 0,
    last: null,
    winner: 0,
  };
}

/** Legal moves as [{b, c}] where b = sub-board index (0..8), c = cell index (0..8). */
export function legalCells(g) {
  if (g.winner) return [];
  const targets = g.active >= 0 && g.macro[g.active] === 0
    ? [g.active]
    : Array.from({length: 9}, (_, i) => i).filter(i => g.macro[i] === 0);
  const out = [];
  for (const b of targets) {
    for (let c = 0; c < 9; c++) if (g.boards[b][c] === 0) out.push({b, c});
  }
  return out;
}

export function applyMove(g, b, c) {
  if (g.winner || g.macro[b] !== 0 || g.boards[b][c] !== 0) return null;
  if (g.active >= 0 && g.macro[g.active] === 0 && b !== g.active) return null;
  const boards = g.boards.map(row => [...row]);
  const macro = [...g.macro];
  boards[b][c] = g.turn;
  macro[b] = checkLine(boards[b]);
  const winner = checkLine(macro);
  const nextActive = macro[c] === 0 ? c : -1;
  return {
    boards,
    macro,
    active: winner ? -1 : nextActive,
    turn: g.turn === 1 ? 2 : 1,
    moves: g.moves + (g.turn === 1 ? 1 : 0),
    last: {b, c},
    winner,
  };
}

function lineScore(cells, who) {
  const opp = who === 1 ? 2 : 1;
  let score = 0;
  for (const [a, b, c] of LINES) {
    const vals = [cells[a], cells[b], cells[c]];
    const mine = vals.filter(v => v === who).length;
    const theirs = vals.filter(v => v === opp).length;
    const draw = vals.filter(v => v === 'D').length;
    if (draw) continue;
    if (mine && !theirs) score += mine === 2 ? 12 : 2;
    else if (theirs && !mine) score -= theirs === 2 ? 12 : 2;
  }
  return score;
}

/** Smart AI move for `who` (default 2): checks immediate macro wins, micro wins/blocks, and sending safety. */
export function bestMove(g, hard = true) {
  const moves = legalCells(g);
  if (!moves.length) return null;
  const who = g.turn, opp = who === 1 ? 2 : 1;
  let best = moves[0], bestVal = -Infinity;

  for (const m of moves) {
    const next = applyMove(g, m.b, m.c);
    if (next.winner === who) return m; // Instant macro victory!
    let val = 0;
    // Macro board threats
    val += lineScore(next.macro, who) * 20;
    if (next.macro[m.b] === who) val += (m.b === 4 ? 75 : [0, 2, 6, 8].includes(m.b) ? 55 : 42);
    // Micro board positional quality
    val += lineScore(next.boards[m.b], who) * 2.5;
    if (m.c === 4) val += 5;
    else if ([0, 2, 6, 8].includes(m.c)) val += 3;

    if (hard) {
      // Penalize giving opponent free choice or an immediate macro/micro win!
      if (next.active === -1) val -= 34;
      const oppMoves = legalCells(next);
      let oppCanWinMacro = false, oppCanWinMicro = false;
      for (const om of oppMoves) {
        const afterOpp = applyMove(next, om.b, om.c);
        if (afterOpp.winner === opp) { oppCanWinMacro = true; break; }
        if (afterOpp.macro[om.b] === opp) oppCanWinMicro = true;
      }
      if (oppCanWinMacro) val -= 900;
      else if (oppCanWinMicro) val -= 45;
    }
    val += Math.random() * (hard ? 3 : 22);
    if (val > bestVal) { bestVal = val; best = m; }
  }
  return best;
}

export default {
  id: 'ultimatettt', name: '终极井字棋', icon: 'grid', art: '⭕',
  accent: '#b954de', accentLight: '#ffe2f0', note: '九宫套九宫烧脑对决', unit: '步', lower: true,
  how: '你执 ✕ 先手。你在小九宫格里落子的位置，会决定对手下一步必须进入的大九宫格！高亮发光的小格就是当前必须落的区域；先在大九宫连成三格者胜。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'uttt-wrap';
    host.append(root);

    let g, hard = true, history = [], thinking = false, timer = 0;

    function statusCopy() {
      if (g.winner === 1) return `你赢了！用了 ${g.moves} 步`;
      if (g.winner === 2) return '手机在大九宫连成一线了';
      if (g.winner === 'D') return '棋盘下满，平局！';
      if (thinking) return '手机思考中……';
      return g.active < 0 ? '轮到你（✕）：任意未结束的小格都可落子' : '轮到你（✕）：请在高亮的小格内落子';
    }

    function checkEnd() {
      if (!g.winner) return false;
      thinking = false;
      render();
      if (g.winner === 1) api.over({score: g.moves, win: true, text: `用了 ${g.moves} 步拿下终极井字棋！`});
      else if (g.winner === 2) api.over({score: 0, text: '手机在大九宫连成了三格，再来一局？'});
      else api.over({score: 0, text: '平局收场，再来一局？'});
      return true;
    }

    function runAI() {
      thinking = true;
      render();
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        thinking = false;
        if (g.winner) return;
        const m = bestMove(g, hard);
        if (!m) return;
        const prevMacro = g.macro[m.b];
        g = applyMove(g, m.b, m.c);
        api.sound?.(g.macro[m.b] && !prevMacro ? 'combo' : 'stone', {step: 3});
        if (!checkEnd()) { render(); api.save?.(); }
      }, thinkDelay({fast: true, hard, quick: g.moves < 2}));
    }

    function playAt(b, c) {
      if (thinking || g.winner || g.turn !== 1) return;
      const next = applyMove(g, b, c);
      if (!next) { api.sound?.('miss'); return; }
      history.push(structuredClone(g));
      if (history.length > 40) history.shift();
      const wonSub = next.macro[b] === 1 && g.macro[b] === 0;
      g = next;
      api.score(g.moves);
      api.sound?.(wonSub ? 'combo' : 'stone', {step: 5});
      if (!checkEnd()) {
        api.save?.();
        runAI();
      }
    }

    function undo() {
      if (thinking || g.winner || !history.length) return;
      g = history.pop();
      api.score(g.moves);
      api.sound?.('undo');
      render();
      api.save?.();
    }

    function render() {
      const subHTML = g.boards.map((cells, b) => {
        const mw = g.macro[b];
        const isActive = !g.winner && g.turn === 1 && !thinking && mw === 0 && (g.active < 0 || g.active === b);
        const stamp = mw === 1 ? '<span class="uttt-stamp is-x" aria-hidden="true">✕</span>'
          : mw === 2 ? '<span class="uttt-stamp is-o" aria-hidden="true">◯</span>'
          : mw === 'D' ? '<span class="uttt-stamp is-d" aria-hidden="true">平</span>' : '';
        const inner = cells.map((v, c) => {
          const isLast = g.last && g.last.b === b && g.last.c === c;
          const can = isActive && v === 0;
          return `<button type="button" class="uttt-cell${v === 1 ? ' is-x' : v === 2 ? ' is-o' : ''}${isLast ? ' is-last' : ''}" data-ub="${b}" data-uc="${c}" ${can ? '' : 'disabled'} aria-label="大格${b + 1}小格${c + 1}${v === 1 ? '✕' : v === 2 ? '◯' : '空'}">${v === 1 ? '✕' : v === 2 ? '◯' : ''}</button>`;
        }).join('');
        return `<div class="uttt-sub${isActive ? ' is-active' : ''}${mw ? ' is-closed' : ''}">${inner}${stamp}</div>`;
      }).join('');

      root.innerHTML = `
        <div class="uttt-board" role="grid" aria-label="终极井字棋棋盘">${subHTML}</div>
        <p class="game-status">${statusCopy()}</p>
        <div class="uttt-tools">
          <button type="button" class="chip-button" data-uttt-act="undo" ${history.length && !thinking && !g.winner ? '' : 'disabled'}>悔一步</button>
          <button type="button" class="chip-button" data-uttt-act="diff">${hard ? '难度：高手' : '难度：休闲'}</button>
        </div>`;
    }

    root.addEventListener('click', e => {
      const cell = e.target.closest('[data-ub]');
      if (cell) { playAt(Number(cell.dataset.ub), Number(cell.dataset.uc)); return; }
      const act = e.target.closest('[data-uttt-act]')?.dataset.utttAct;
      if (act === 'undo') undo();
      else if (act === 'diff') { hard = !hard; api.sound?.('tap'); render(); api.save?.(); }
    });

    function restart() {
      win.clearTimeout(timer);
      g = freshGame(); history = []; thinking = false;
      api.score(0);
      render();
    }

    if (saved?.g?.boards?.length === 9 && !saved.g.winner) {
      g = saved.g; hard = saved.hard !== false; history = []; thinking = false;
      api.score(g.moves || 0);
      if (g.turn === 2) runAI();
      else render();
    } else restart();

    return {
      restart,
      state: () => g.winner ? null : {g, hard},
      dispose() { win.clearTimeout(timer); root.remove(); },
    };
  },
};

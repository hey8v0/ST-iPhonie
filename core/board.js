// 小游戏对战 (0.9.35+): 井字棋, 五子棋, 黑白棋 and 国际象棋 in a private chat, the user against the contact. No DOM or network here.
// A game is kept as its moves ({by, at} for grid games; {by, uci} for chess), whose turn and who won worked out from them
// each time (so they cannot disagree). Grid cells are named by row letter and column number: A1 is the top left.
import {
  createChessState,
  applyChessMove,
  replayChess,
  legalMoves as chessLegalMoves,
  parseChessMove,
  extractChessMoveWords,
  chessBoardText,
  chooseChessMove,
} from './chess.js';

export const BOARDS = Object.freeze({
  ttt: Object.freeze({size: 3, win: 3, name: '井字棋'}),
  gomoku: Object.freeze({size: 9, win: 5, name: '五子棋'}),
  reversi: Object.freeze({size: 8, name: '黑白棋'}),
  chess: Object.freeze({size: 8, name: '国际象棋'}),
});
export const BOARD_TYPES = Object.freeze(Object.keys(BOARDS));
const ROWS = 'ABCDEFGHI';
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
const ALL_DIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];

/** A cell's name: B3 is the second row, third column. */
export const cellName = (index, size) => `${ROWS[Math.floor(index / size)]}${index % size + 1}`;

/**
 * The cell a model or a person named: 「B3」「b 3」「3B」「第2行第3列」, and for 井字棋 also 「中间」 and the corners
 * (「左上角」…). -1 when it names none on this board.
 */
export function parseCell(text, size) {
  const s = String(text ?? '').trim();
  const rc = (r, c) => r >= 0 && c >= 0 && r < size && c < size ? r * size + c : -1;
  let m = s.match(/([A-Ia-i])\s*[-－,，]?\s*([1-9])(?![0-9])/);
  if (m) return rc(ROWS.indexOf(m[1].toUpperCase()), Number(m[2]) - 1);
  m = s.match(/(?:^|[^0-9])([1-9])\s*[-－,，]?\s*([A-Ia-i])(?![a-z])/i);
  if (m) return rc(ROWS.indexOf(m[2].toUpperCase()), Number(m[1]) - 1);
  const num = w => { const n = '一二三四五六七八九'.indexOf(w); return n >= 0 ? n + 1 : Number(w); };
  m = s.match(/第?\s*([1-9一二三四五六七八九])\s*行\s*第?\s*([1-9一二三四五六七八九])\s*列/);
  if (m) return rc(num(m[1]) - 1, num(m[2]) - 1);
  const mid = (size - 1) / 2, edge = size - 1;
  if (/正中|中间|中心|天元/.test(s) && size % 2) return rc(mid, mid);
  if (size === 3) {
    const corners = [[/左上/, 0, 0], [/右上/, 0, edge], [/左下/, edge, 0], [/右下/, edge, edge]];
    for (const [re, r, c] of corners) if (re.test(s)) return rc(r, c);
  }
  return -1;
}

/** A move's words split: the cell named first ({cell}), and what is said after it ({rest}, '' when nothing). */
export function moveWords(text) {
  const s = String(text ?? '').trim();
  const m = s.match(/^[\s「“"]*(第?\s*[1-9一二三四五六七八九]\s*行\s*第?\s*[1-9一二三四五六七八九]\s*列|[A-Ia-i]\s*[-－,，]?\s*[1-9](?![0-9])|[1-9]\s*[-－,，]?\s*[A-Ia-i](?![a-z])|正中间?|中间|中心|天元|[左右][上下]角?)[」”"]?/i);
  return m ? {cell: m[1], rest: s.slice(m[0].length).replace(/^[\s，。,.！!~～、；;：:]+/, '').trim()} : {cell: s, rest: ''};
}

// ---------- Reversi helpers ----------
function reversiFlips(cells, at, who) {
  if (at < 0 || at >= 64 || cells[at]) return [];
  const r = at >> 3, c = at & 7, flips = [];
  for (const [dr, dc] of ALL_DIRS) {
    const line = [];
    for (let rr = r + dr, cc = c + dc; rr >= 0 && rr < 8 && cc >= 0 && cc < 8; rr += dr, cc += dc) {
      const idx = (rr << 3) | cc, v = cells[idx];
      if (!v) { line.length = 0; break; }
      if (v === who) { flips.push(...line); break; }
      line.push(idx);
    }
  }
  return flips;
}

function reversiLegal(cells, who) {
  const out = [];
  for (let i = 0; i < 64; i++) if (!cells[i] && reversiFlips(cells, i, who).length) out.push(i);
  return out;
}

function replayReversi(first, second, rawMoves = []) {
  const cells = Array(64).fill('');
  cells[27] = second; cells[36] = second;
  cells[28] = first; cells[35] = first;
  const moves = [];
  let expected = first, winner = '';
  for (const m of Array.isArray(rawMoves) ? rawMoves : []) {
    const at = Math.round(Number(m?.at));
    if (winner || m?.by !== expected || !(at >= 0 && at < 64)) break;
    const flips = reversiFlips(cells, at, expected);
    if (!flips.length) break;
    cells[at] = expected;
    for (const f of flips) cells[f] = expected;
    moves.push({by: expected, at});
    const other = expected === first ? second : first;
    if (reversiLegal(cells, other).length) expected = other;
    else if (!reversiLegal(cells, expected).length) {
      const c1 = cells.filter(x => x === first).length, c2 = cells.filter(x => x === second).length;
      winner = c1 === c2 ? 'draw' : c1 > c2 ? first : second;
    }
  }
  const legal = winner ? [] : reversiLegal(cells, expected);
  return {cells, moves, expected, winner, legal};
}

/** Replays a chat chess game into a full chess engine state. */
export function chessStateOf(game) {
  const ucis = (Array.isArray(game?.moves) ? game.moves : []).map(m => m?.uci).filter(Boolean);
  return replayChess(ucis).state;
}

/** Who is on each cell ('' when empty), after the moves. (For chess, returns piece letters via chessStateOf.) */
export function cellsOf(game) {
  if (game.type === 'chess') return chessStateOf(game).board;
  if (game.type === 'reversi') {
    const players = ['me', game.them], first = players.includes(game.first) ? game.first : 'me';
    const second = players.find(p => p !== first);
    return replayReversi(first, second, game.moves).cells;
  }
  const {size} = BOARDS[game.type], cells = Array(size * size).fill('');
  for (const m of game.moves || []) cells[m.at] = m.by;
  return cells;
}

/** The cells of a line of `win` through `at` held by the one there, or null. */
function lineThrough(cells, size, win, at) {
  const who = cells[at];
  if (!who) return null;
  const r = Math.floor(at / size), c = at % size;
  for (const [dr, dc] of DIRS) {
    const line = [at];
    for (const sign of [1, -1]) for (let k = 1; k < win; k++) {
      const rr = r + dr * k * sign, cc = c + dc * k * sign;
      if (rr < 0 || cc < 0 || rr >= size || cc >= size || cells[rr * size + cc] !== who) break;
      line.push(rr * size + cc);
    }
    if (line.length >= win) return line.sort((a, b) => a - b);
  }
  return null;
}

/**
 * A game checked and its state worked out: the moves kept while legal, taking turns, and none after the game was won.
 * {type, them, first, moves, resigned, turn, winner, line, open, ...extras}
 */
export function cleanBoard(g, fail = message => Error(message)) {
  const type = String(g?.type || ''), board = BOARD_TYPES.includes(type) ? BOARDS[type] : null;
  if (!board) throw fail('不认识的棋');
  const them = String(g.them ?? '').slice(0, 40).trim();
  if (!them || them === 'me') throw fail('不知道和谁下');
  const players = ['me', them], first = players.includes(g.first) ? g.first : 'me';
  const second = players.find(p => p !== first);

  if (type === 'chess') {
    let state = createChessState();
    const moves = [];
    for (const m of Array.isArray(g.moves) ? g.moves : []) {
      const expected = state.turn === 'w' ? first : second;
      const uci = String(m?.uci || '').trim().toLowerCase();
      if (state.winner || m?.by !== expected || !uci) break;
      const next = applyChessMove(state, uci);
      if (!next) break;
      moves.push({by: expected, uci: next.lastMove.uci});
      state = next;
    }
    let winner = state.winner === 'w' ? first : state.winner === 'b' ? second : state.winner === 'draw' ? 'draw' : '';
    const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
    if (resigned) winner = players.find(p => p !== resigned);
    const turn = winner ? '' : (state.turn === 'w' ? first : second);
    const lastMove = state.lastMove ? {from: state.lastMove.from, to: state.lastMove.to, uci: state.lastMove.uci, san: state.lastMove.san} : null;
    return {type, them, first, moves, resigned, turn, winner, line: [], open: !winner, inCheck: !winner && state.inCheck, reason: state.reason || '', lastMove};
  }

  if (type === 'reversi') {
    const rev = replayReversi(first, second, g.moves);
    let winner = rev.winner;
    const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
    if (resigned) winner = players.find(p => p !== resigned);
    const turn = winner ? '' : rev.expected;
    const counts = {
      me: rev.cells.filter(x => x === 'me').length,
      them: rev.cells.filter(x => x === them).length,
    };
    return {type, them, first, moves: rev.moves, resigned, turn, winner, line: [], open: !winner, counts, legal: winner ? [] : rev.legal};
  }

  const cells = Array(board.size * board.size).fill(''), moves = [];
  let winner = '', line = [];
  for (const m of Array.isArray(g.moves) ? g.moves : []) {
    const at = Math.round(Number(m?.at)), by = moves.length % 2 ? second : first;
    if (winner || m?.by !== by || !(at >= 0 && at < cells.length) || cells[at]) break;
    cells[at] = by; moves.push({by, at});
    const won = lineThrough(cells, board.size, board.win, at);
    if (won) { winner = by; line = won; }
  }
  const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
  if (resigned) winner = players.find(p => p !== resigned);
  if (!winner && moves.length === cells.length) winner = 'draw';
  const turn = winner ? '' : moves.length % 2 ? second : first;
  return {type, them, first, moves, resigned, turn, winner, line, open: !winner};
}

/** The board as the model reads it. */
export function boardText(game) {
  if (game.type === 'chess') return chessBoardText(chessStateOf(game));
  const {size} = BOARDS[game.type], cells = cellsOf(game);
  const mark = game.type === 'reversi'
    ? (who => !who ? '·' : who === game.first ? '●' : '○')
    : (who => !who ? '·' : who === game.first ? '×' : '○');
  return [`  ${Array.from({length: size}, (_, i) => i + 1).join(' ')}`, ...Array.from({length: size}, (_, r) => `${ROWS[r]} ${cells.slice(r * size, r * size + size).map(mark).join(' ')}`)].join('\n');
}

/** Parses a contact's move text against the current board type, returning {move, rest}. */
export function parseBoardMove(game, rawText, by = game?.turn) {
  if (!game?.open || !by) return {move: null, rest: ''};
  if (game.type === 'chess') {
    const {move: token, rest} = extractChessMoveWords(rawText);
    const state = chessStateOf(game);
    const parsed = parseChessMove(state, token) || parseChessMove(state, rawText);
    return {move: parsed ? {by, uci: parsed.uci} : null, rest};
  }
  const {cell, rest} = moveWords(rawText);
  const at = parseCell(cell, BOARDS[game.type].size);
  if (at < 0) return {move: null, rest};
  if (game.type === 'reversi') {
    const legal = Array.isArray(game.legal) ? game.legal : reversiLegal(cellsOf(game), by);
    return {move: legal.includes(at) ? {by, at} : null, rest};
  }
  return {move: !cellsOf(game)[at] ? {by, at} : null, rest};
}

/** Compact list of legal move coordinates/SANs to help an LLM make valid moves on complex boards. */
export function boardLegalHint(game, limit = 24) {
  if (!game?.open) return '';
  if (game.type === 'chess') {
    const ms = chessLegalMoves(chessStateOf(game), {withSan: true});
    const list = ms.slice(0, limit).map(m => m.uci);
    return list.join('、') + (ms.length > limit ? ` 等共 ${ms.length} 种` : '');
  }
  if (game.type === 'reversi') {
    const legal = Array.isArray(game.legal) ? game.legal : reversiLegal(cellsOf(game), game.turn);
    return legal.map(i => cellName(i, 8)).join('、');
  }
  return '';
}

const REVERSI_WEIGHTS = [
  120, -25, 20,  5,  5, 20, -25, 120,
  -25, -45, -5, -5, -5, -5, -45, -25,
   20,  -5, 15,  3,  3, 15,  -5,  20,
    5,  -5,  3,  3,  3,  3,  -5,   5,
    5,  -5,  3,  3,  3,  3,  -5,   5,
   20,  -5, 15,  3,  3, 15,  -5,  20,
  -25, -45, -5, -5, -5, -5, -45, -25,
  120, -25, 20,  5,  5, 20, -25, 120,
];

/**
 * A cell index for `who` on grid boards (ttt / gomoku / reversi) when the contact's reply named none that fits.
 * -1 when no legal cell exists.
 */
export function fallbackMove(game, who) {
  if (game.type === 'chess') return -1;
  if (game.type === 'reversi') {
    const cells = cellsOf(game);
    const legal = reversiLegal(cells, who);
    if (!legal.length) return -1;
    let best = legal[0], top = -Infinity;
    for (const i of legal) {
      const flips = reversiFlips(cells, i, who).length;
      const sc = REVERSI_WEIGHTS[i] + flips * 2;
      if (sc > top) { top = sc; best = i; }
    }
    return best;
  }
  const {size, win} = BOARDS[game.type], cells = cellsOf(game), other = who === 'me' ? game.them : 'me';
  const empty = cells.map((c, i) => c ? -1 : i).filter(i => i >= 0);
  if (!empty.length) return -1;
  const wins = by => empty.find(i => { cells[i] = by; const ok = !!lineThrough(cells, size, win, i); cells[i] = ''; return ok; });
  for (const by of [who, other]) { const i = wins(by); if (i !== undefined) return i; }
  if (game.type === 'ttt') return [4, 0, 2, 6, 8, 1, 3, 5, 7].find(i => !cells[i]);
  // 五子棋: each empty cell near the stones, scored by the runs it would make for either side (its own a little more).
  const run = (i, by) => {
    const r = Math.floor(i / size), c = i % size;
    let score = 0;
    for (const [dr, dc] of DIRS) {
      let n = 1, open = 0;
      for (const sign of [1, -1]) {
        let k = 1;
        for (; k < win; k++) { const rr = r + dr * k * sign, cc = c + dc * k * sign; if (rr < 0 || cc < 0 || rr >= size || cc >= size || cells[rr * size + cc] !== by) break; n++; }
        const rr = r + dr * k * sign, cc = c + dc * k * sign;
        if (rr >= 0 && cc >= 0 && rr < size && cc < size && !cells[rr * size + cc]) open++;
      }
      score += n >= win - 1 ? 1000 * (open + 1) : n * n * (open + 1);
    }
    return score;
  };
  const near = i => { const r = Math.floor(i / size), c = i % size; for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) { const rr = r + dr, cc = c + dc; if (rr >= 0 && cc >= 0 && rr < size && cc < size && cells[rr * size + cc]) return true; } return false; };
  const mid = Math.floor(size / 2) * size + Math.floor(size / 2);
  const pool = empty.filter(near);
  if (!pool.length) return cells[mid] ? empty[0] : mid;
  let best = pool[0], top = -1;
  for (const i of pool) { const s = run(i, who) * 1.1 + run(i, other); if (s > top) { top = s; best = i; } }
  return best;
}

/** Unified fallback move object for all board types ({by, at} or {by, uci}), or null when none exists. */
export function fallbackBoardMove(game, who) {
  if (!game?.open || !who) return null;
  if (game.type === 'chess') {
    const best = chooseChessMove(chessStateOf(game), {level: 'normal'});
    return best ? {by: who, uci: best.uci} : null;
  }
  const at = fallbackMove(game, who);
  return at >= 0 ? {by: who, at} : null;
}

/**
 * Picks the active board-game message when multiple boards coexist in one thread.
 * Prefers open boards awaiting the contact's move (`preferWaiting`), ranked by most recent `updatedAt`/`at`
 * (tie-broken by later index), falling back to the most recently active open board, or (when `allowRecentClosed`)
 * a just-finished board within the last 4 messages.
 */
export function activeBoardMessage(messages, {them = '', preferWaiting = false, allowRecentClosed = false} = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const boards = [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (m?.kind !== 'game' || !BOARD_TYPES.includes(m.game?.type)) continue;
    if (them && m.game.them !== them) continue;
    boards.push({m, idx: i, ts: Math.max(Number(m.updatedAt) || 0, Number(m.at) || 0)});
  }
  const open = boards.filter(x => x.m.game.open);
  const rank = arr => arr.slice().sort((a, b) => (b.ts - a.ts) || (b.idx - a.idx));
  if (open.length) {
    if (preferWaiting) {
      const waiting = open.filter(x => x.m.game.turn === x.m.game.them);
      if (waiting.length) return rank(waiting)[0].m;
    }
    return rank(open)[0].m;
  }
  if (allowRecentClosed && boards.length) {
    const latest = rank(boards)[0];
    if (latest.idx >= list.length - 4) return latest.m;
  }
  return null;
}

// 小游戏对战 (0.9.35+): 井字棋, 五子棋, 黑白棋, 国际象棋, 四子棋, 无限三子棋, 蜂巢连棋, 步步为营 and 超级密码机
// in a private chat, the user against the contact. No DOM or network here.
// A game is kept as its moves, whose turn and who won worked out from them each time (so they cannot disagree).
// Grid cells are named by row letter and column number: A1 is the top left.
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
  connect4: Object.freeze({rows: 6, cols: 7, size: 7, win: 4, name: '四子棋'}),
  infinitettt: Object.freeze({size: 3, win: 3, name: '无限三子棋'}),
  hex: Object.freeze({size: 7, name: '蜂巢连棋'}),
  quoridor: Object.freeze({size: 7, walls: 5, name: '步步为营'}),
  mastermind: Object.freeze({slots: 4, colors: 6, rows: 7, name: '超级密码机'}),
});
export const BOARD_TYPES = Object.freeze(Object.keys(BOARDS));
const ROWS = 'ABCDEFGHI';
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
const ALL_DIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const HEX_DIRS = [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0]];
const ORTHO_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

export const CHAT_MM_COLORS = Object.freeze([
  {id: 0, name: '红', key: 'R', hex: '#ff4757', glow: '#ff6b81', sym: '●'},
  {id: 1, name: '橙', key: 'O', hex: '#ff8c24', glow: '#ffa94d', sym: '▲'},
  {id: 2, name: '黄', key: 'Y', hex: '#ffd43b', glow: '#ffe066', sym: '◆'},
  {id: 3, name: '绿', key: 'G', hex: '#2ed573', glow: '#63e6be', sym: '■'},
  {id: 4, name: '青', key: 'C', hex: '#18dcff', glow: '#66e9ff', sym: '✦'},
  {id: 5, name: '蓝', key: 'B', hex: '#4c7cf3', glow: '#74a0ff', sym: '★'},
]);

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

// ---------- Connect 4 helpers (6 rows × 7 cols) ----------
function c4DropRow(cells, col) {
  if (!(col >= 0 && col < 7)) return -1;
  for (let r = 5; r >= 0; r--) if (!cells[r * 7 + col]) return r;
  return -1;
}

function lineThroughRect(cells, rows, cols, win, at) {
  const who = cells[at];
  if (!who) return null;
  const r = Math.floor(at / cols), c = at % cols;
  for (const [dr, dc] of DIRS) {
    const line = [at];
    for (const sign of [1, -1]) for (let k = 1; k < win; k++) {
      const rr = r + dr * k * sign, cc = c + dc * k * sign;
      if (rr < 0 || cc < 0 || rr >= rows || cc >= cols || cells[rr * cols + cc] !== who) break;
      line.push(rr * cols + cc);
    }
    if (line.length >= win) return line.sort((a, b) => a - b);
  }
  return null;
}

function replayConnect4(first, second, rawMoves = []) {
  const cells = Array(42).fill('');
  const moves = [];
  let winner = '', line = [];
  for (const m of Array.isArray(rawMoves) ? rawMoves : []) {
    const expected = moves.length % 2 ? second : first;
    const rawCol = m?.col !== undefined ? Number(m.col) : (m?.at !== undefined ? Number(m.at) % 7 : -1);
    const col = Math.round(rawCol);
    if (winner || m?.by !== expected || !(col >= 0 && col < 7)) break;
    const row = c4DropRow(cells, col);
    if (row < 0) break;
    const at = row * 7 + col;
    cells[at] = expected;
    moves.push({by: expected, col, at});
    const won = lineThroughRect(cells, 6, 7, 4, at);
    if (won) { winner = expected; line = won; }
  }
  if (!winner && moves.length === 42) winner = 'draw';
  const legalCols = winner ? [] : [0, 1, 2, 3, 4, 5, 6].filter(c => c4DropRow(cells, c) >= 0);
  return {cells, moves, winner, line, legalCols};
}

// ---------- Infinity Tic-Tac-Toe helpers (3×3, max 3 per side) ----------
const ITTT_LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

function itttWinLine(q) {
  if (q.length < 3) return null;
  const set = new Set(q);
  for (const l of ITTT_LINES) if (l.every(i => set.has(i))) return l;
  return null;
}

function replayInfiniteTTT(first, second, rawMoves = []) {
  const q1 = [], q2 = [], moves = [];
  let winner = '', line = [];
  for (const m of Array.isArray(rawMoves) ? rawMoves : []) {
    const expected = moves.length % 2 ? second : first;
    const at = Math.round(Number(m?.at));
    if (winner || m?.by !== expected || !(at >= 0 && at < 9)) break;
    if (q1.includes(at) || q2.includes(at)) break;
    const mine = expected === first ? q1 : q2;
    if (mine.length >= 3) mine.shift();
    mine.push(at);
    moves.push({by: expected, at});
    const won = itttWinLine(mine);
    if (won) { winner = expected; line = won; }
  }
  const cells = Array(9).fill('');
  for (const i of q1) cells[i] = first;
  for (const i of q2) cells[i] = second;
  return {cells, moves, winner, line, q1, q2};
}

// ---------- Hex helpers (7×7 rhombus) ----------
function hexWinPath(cells, n, who, first) {
  const isVert = who === first; // first connects Top <-> Bottom, second connects Left <-> Right
  const parent = new Int16Array(n * n).fill(-2);
  const q = new Int16Array(n * n);
  let head = 0, tail = 0;
  if (isVert) {
    for (let c = 0; c < n; c++) if (cells[c] === who) { parent[c] = -1; q[tail++] = c; }
  } else {
    for (let r = 0; r < n; r++) if (cells[r * n] === who) { parent[r * n] = -1; q[tail++] = r * n; }
  }
  while (head < tail) {
    const cur = q[head++];
    const r = Math.floor(cur / n), c = cur % n;
    if ((isVert && r === n - 1) || (!isVert && c === n - 1)) {
      const path = [];
      let p = cur;
      while (p >= 0) { path.push(p); p = parent[p]; }
      return path;
    }
    for (const [dr, dc] of HEX_DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
      const ni = nr * n + nc;
      if (parent[ni] !== -2 || cells[ni] !== who) continue;
      parent[ni] = cur;
      q[tail++] = ni;
    }
  }
  return null;
}

function hexDist(cells, n, who, first) {
  const isVert = who === first;
  const total = n * n;
  const dist = new Int16Array(total).fill(999);
  const dq = new Int16Array(total * 2 + 4);
  let head = total, tail = total;
  const seed = idx => {
    if (cells[idx] && cells[idx] !== who) return;
    const w = cells[idx] === who ? 0 : 1;
    dist[idx] = w;
    if (w === 0) dq[--head] = idx; else dq[tail++] = idx;
  };
  if (isVert) { for (let c = 0; c < n; c++) seed(c); }
  else { for (let r = 0; r < n; r++) seed(r * n); }
  let best = 999;
  while (head < tail) {
    const cur = dq[head++];
    const d = dist[cur];
    if (d >= best) continue;
    const r = Math.floor(cur / n), c = cur % n;
    if ((isVert && r === n - 1) || (!isVert && c === n - 1)) { if (d < best) best = d; continue; }
    for (const [dr, dc] of HEX_DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
      const ni = nr * n + nc;
      if (cells[ni] && cells[ni] !== who) continue;
      const w = cells[ni] === who ? 0 : 1;
      if (d + w < dist[ni]) {
        dist[ni] = d + w;
        if (w === 0) dq[--head] = ni; else dq[tail++] = ni;
      }
    }
  }
  return best;
}

// ---------- Quoridor helpers (7×7 compact maze, 5 walls each) ----------
function qBlocked(ws, r1, c1, r2, c2) {
  if (r1 === r2) {
    const c = Math.min(c1, c2);
    return ws.has(`V:${r1},${c}`) || ws.has(`V:${r1 - 1},${c}`);
  }
  if (c1 === c2) {
    const r = Math.min(r1, r2);
    return ws.has(`H:${r},${c1}`) || ws.has(`H:${r},${c1 - 1}`);
  }
  return true;
}

function qShortest(size, start, goalRow, ws) {
  if (start.r === goalRow) return 0;
  const dist = new Int16Array(size * size).fill(-1);
  const q = new Int16Array(size * size);
  let head = 0, tail = 0;
  const si = start.r * size + start.c;
  dist[si] = 0;
  q[tail++] = si;
  while (head < tail) {
    const cur = q[head++], r = Math.floor(cur / size), c = cur % size, d = dist[cur];
    for (const [dr, dc] of ORTHO_DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
      const ni = nr * size + nc;
      if (dist[ni] !== -1 || qBlocked(ws, r, c, nr, nc)) continue;
      if (nr === goalRow) return d + 1;
      dist[ni] = d + 1;
      q[tail++] = ni;
    }
  }
  return Infinity;
}

export function quoridorLegalMoves(qState, side) {
  const n = qState.size;
  const ws = new Set(qState.walls);
  const me = side === 1 ? qState.p1 : qState.p2;
  const opp = side === 1 ? qState.p2 : qState.p1;
  const out = [], seen = new Set();
  const push = (r, c) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    const k = r * n + c;
    if (!seen.has(k)) { seen.add(k); out.push({r, c, idx: k}); }
  };
  for (const [dr, dc] of ORTHO_DIRS) {
    const nr = me.r + dr, nc = me.c + dc;
    if (nr < 0 || nr >= n || nc < 0 || nc >= n || qBlocked(ws, me.r, me.c, nr, nc)) continue;
    if (nr === opp.r && nc === opp.c) {
      const jr = nr + dr, jc = nc + dc;
      if (jr >= 0 && jr < n && jc >= 0 && jc < n && !qBlocked(ws, nr, nc, jr, jc)) {
        push(jr, jc);
      } else {
        const perp = dr === 0 ? [[-1, 0], [1, 0]] : [[0, -1], [0, 1]];
        for (const [pr, pc] of perp) {
          const sr = nr + pr, sc = nc + pc;
          if (sr >= 0 && sr < n && sc >= 0 && sc < n && !qBlocked(ws, nr, nc, sr, sc)) push(sr, sc);
        }
      }
    } else push(nr, nc);
  }
  return out;
}

export function quoridorCanWall(qState, orient, r, c, side) {
  const n = qState.size;
  const me = side === 1 ? qState.p1 : qState.p2;
  if (me.walls <= 0 || r < 0 || r >= n - 1 || c < 0 || c >= n - 1 || (orient !== 'H' && orient !== 'V')) return false;
  const ws = new Set(qState.walls);
  const key = `${orient}:${r},${c}`;
  if (ws.has(key) || ws.has(`${orient === 'H' ? 'V' : 'H'}:${r},${c}`)) return false;
  if (orient === 'H' && (ws.has(`H:${r},${c - 1}`) || ws.has(`H:${r},${c + 1}`))) return false;
  if (orient === 'V' && (ws.has(`V:${r - 1},${c}`) || ws.has(`V:${r + 1},${c}`))) return false;
  ws.add(key);
  return Number.isFinite(qShortest(n, qState.p1, 0, ws)) && Number.isFinite(qShortest(n, qState.p2, n - 1, ws));
}

function parseQuoridorAct(act, size = 7) {
  const s = String(act || '').trim().toUpperCase();
  const wm = s.match(/^([HV])\s*[:：-]?\s*([A-G])\s*([1-6])$/);
  if (wm) {
    const r = ROWS.indexOf(wm[2]), c = Number(wm[3]) - 1;
    if (r >= 0 && r < size - 1 && c >= 0 && c < size - 1) return {kind: 'wall', orient: wm[1], r, c, norm: `${wm[1]}:${ROWS[r]}${c + 1}`};
  }
  const idx = parseCell(s, size);
  if (idx >= 0) return {kind: 'move', r: Math.floor(idx / size), c: idx % size, idx, norm: cellName(idx, size)};
  return null;
}

function replayQuoridor(first, second, rawMoves = []) {
  const size = BOARDS.quoridor.size, walls = BOARDS.quoridor.walls;
  const mid = Math.floor(size / 2);
  const qState = {
    size,
    p1: {r: size - 1, c: mid, walls}, // first aims for r = 0 (Row A)
    p2: {r: 0, c: mid, walls},        // second aims for r = 6 (Row G)
    walls: [],
  };
  const moves = [];
  let winner = '';
  for (const m of Array.isArray(rawMoves) ? rawMoves : []) {
    const expected = moves.length % 2 ? second : first;
    if (winner || m?.by !== expected) break;
    const side = expected === first ? 1 : 2;
    const parsed = parseQuoridorAct(m?.act ?? (m?.at !== undefined ? cellName(m.at, size) : ''), size);
    if (!parsed) break;
    if (parsed.kind === 'move') {
      const legal = quoridorLegalMoves(qState, side);
      if (!legal.some(x => x.r === parsed.r && x.c === parsed.c)) break;
      const p = side === 1 ? qState.p1 : qState.p2;
      p.r = parsed.r; p.c = parsed.c;
      moves.push({by: expected, act: parsed.norm});
      if ((side === 1 && p.r === 0) || (side === 2 && p.r === size - 1)) winner = expected;
    } else {
      if (!quoridorCanWall(qState, parsed.orient, parsed.r, parsed.c, side)) break;
      qState.walls.push(`${parsed.orient}:${parsed.r},${parsed.c}`);
      const p = side === 1 ? qState.p1 : qState.p2;
      p.walls--;
      moves.push({by: expected, act: parsed.norm});
    }
  }
  return {qState, moves, winner};
}

export function quoridorStateOf(game) {
  const players = ['me', game.them], first = players.includes(game.first) ? game.first : 'me';
  const second = players.find(p => p !== first);
  return replayQuoridor(first, second, game.moves).qState;
}

// ---------- Mastermind helpers (6 colors, 4 unique slots, 7 attempts) ----------
export function evalMastermind(secret, guess) {
  let exact = 0, misplaced = 0;
  const sRem = new Int8Array(6), gRem = new Int8Array(6);
  for (let i = 0; i < 4; i++) {
    if (secret[i] === guess[i]) exact++;
    else { sRem[secret[i]]++; gRem[guess[i]]++; }
  }
  for (let c = 0; c < 6; c++) misplaced += Math.min(sRem[c], gRem[c]);
  return {exact, misplaced};
}

function validMMCode(arr) {
  if (!Array.isArray(arr) || arr.length !== 4) return null;
  const nums = arr.map(v => Math.round(Number(v)));
  if (nums.some(v => !(v >= 0 && v < 6))) return null;
  if (new Set(nums).size !== 4) return null;
  return nums;
}

export function randomMMCode(rng = Math.random) {
  const pool = [0, 1, 2, 3, 4, 5];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 4);
}

export function formatMMCode(code) {
  return (code || []).map(id => CHAT_MM_COLORS[id]?.name || '?').join(' ');
}

function parseMMCode(rawText) {
  const s = String(rawText ?? '').trim();
  const map = {
    '红': 0, '紅': 0, 'R': 0, '1': 0,
    '橙': 1, '橘': 1, 'O': 1, '2': 1,
    '黄': 2, '黃': 2, 'Y': 2, '3': 2,
    '绿': 3, '綠': 3, 'G': 3, '4': 3,
    '青': 4, 'C': 4, '5': 4,
    '蓝': 5, '藍': 5, 'B': 5, '6': 5,
  };
  // Scan leading color tokens separated by optional spaces/punctuation
  const picked = [];
  let endIdx = 0;
  const re = /[红紅橙橘黄黃绿綠青蓝藍ROYGCB1-6]/gi;
  let m;
  while ((m = re.exec(s)) && picked.length < 4) {
    // Allow small gaps between tokens, stop if a long prose gap precedes the first token
    if (picked.length > 0 && m.index - endIdx > 6) break;
    const ch = m[0].toUpperCase();
    const id = map[ch];
    if (id !== undefined && !picked.includes(id)) {
      picked.push(id);
      endIdx = m.index + m[0].length;
    }
  }
  if (picked.length !== 4) return {code: null, rest: s};
  const rest = s.slice(endIdx).replace(/^[\s」”"）)，。,.！!~～、；;：:]+/, '').trim();
  return {code: picked, rest};
}

function mmAllCodes() {
  const out = [];
  for (let a = 0; a < 6; a++)
    for (let b = 0; b < 6; b++) if (b !== a)
      for (let c = 0; c < 6; c++) if (c !== a && c !== b)
        for (let d = 0; d < 6; d++) if (d !== a && d !== b && d !== c) out.push([a, b, c, d]);
  return out;
}

function chooseChatMMAi(history) {
  if (!history.length) return [0, 1, 2, 3];
  let cands = mmAllCodes();
  for (const h of history) {
    cands = cands.filter(cand => {
      const r = evalMastermind(cand, h.code);
      return r.exact === h.exact && r.misplaced === h.misplaced;
    });
  }
  if (!cands.length) return randomMMCode();
  if (cands.length <= 2) return cands[0];
  let best = cands[0], bestSc = Infinity;
  const buckets = new Int32Array(30);
  const probes = cands.length <= 120 ? cands : cands.filter((_, i) => i % 2 === 0);
  for (const probe of probes) {
    buckets.fill(0);
    let maxB = 0, sq = 0;
    for (const t of cands) { const r = evalMastermind(t, probe); buckets[r.exact * 5 + r.misplaced]++; }
    for (let i = 0; i < 30; i++) { const b = buckets[i]; if (b > maxB) maxB = b; sq += b * b; }
    const sc = maxB * 1000 + sq / cands.length;
    if (sc < bestSc) { bestSc = sc; best = probe; }
  }
  return best;
}

/** Replays a chat chess game into a full chess engine state. */
export function chessStateOf(game) {
  const ucis = (Array.isArray(game?.moves) ? game.moves : []).map(m => m?.uci).filter(Boolean);
  return replayChess(ucis).state;
}

/** Who is on each cell ('' when empty), after the moves. (For chess, returns piece letters via chessStateOf.) */
export function cellsOf(game) {
  if (game.type === 'chess') return chessStateOf(game).board;
  const players = ['me', game.them], first = players.includes(game.first) ? game.first : 'me';
  const second = players.find(p => p !== first);
  if (game.type === 'reversi') return replayReversi(first, second, game.moves).cells;
  if (game.type === 'connect4') return replayConnect4(first, second, game.moves).cells;
  if (game.type === 'infinitettt') return replayInfiniteTTT(first, second, game.moves).cells;
  if (game.type === 'quoridor' || game.type === 'mastermind') return [];
  const {size} = BOARDS[game.type], cells = Array(size * size).fill('');
  for (const m of game.moves || []) cells[m.at] = m.by;
  return cells;
}

/** The cells of a line of `win` through `at` held by the one there, or null. */
function lineThrough(cells, size, win, at) {
  return lineThroughRect(cells, size, size, win, at);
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

  if (type === 'connect4') {
    const c4 = replayConnect4(first, second, g.moves);
    let winner = c4.winner;
    const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
    if (resigned) winner = players.find(p => p !== resigned);
    const turn = winner ? '' : (c4.moves.length % 2 ? second : first);
    return {type, them, first, moves: c4.moves, resigned, turn, winner, line: c4.line, open: !winner, legalCols: winner ? [] : c4.legalCols};
  }

  if (type === 'infinitettt') {
    const it = replayInfiniteTTT(first, second, g.moves);
    let winner = it.winner;
    const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
    if (resigned) winner = players.find(p => p !== resigned);
    const turn = winner ? '' : (it.moves.length % 2 ? second : first);
    const fading = {
      [first]: it.q1.length >= 3 && !winner ? it.q1[0] : -1,
      [second]: it.q2.length >= 3 && !winner ? it.q2[0] : -1,
    };
    return {type, them, first, moves: it.moves, resigned, turn, winner, line: it.line, open: !winner, fading};
  }

  if (type === 'hex') {
    const size = board.size, cells = Array(size * size).fill(''), moves = [];
    let winner = '', line = [];
    for (const m of Array.isArray(g.moves) ? g.moves : []) {
      const at = Math.round(Number(m?.at)), by = moves.length % 2 ? second : first;
      if (winner || m?.by !== by || !(at >= 0 && at < cells.length) || cells[at]) break;
      cells[at] = by;
      moves.push({by, at});
      const won = hexWinPath(cells, size, by, first);
      if (won) { winner = by; line = won; }
    }
    const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
    if (resigned) winner = players.find(p => p !== resigned);
    const turn = winner ? '' : (moves.length % 2 ? second : first);
    return {type, them, first, moves, resigned, turn, winner, line, open: !winner};
  }

  if (type === 'quoridor') {
    const qr = replayQuoridor(first, second, g.moves);
    let winner = qr.winner;
    const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
    if (resigned) winner = players.find(p => p !== resigned);
    const turn = winner ? '' : (qr.moves.length % 2 ? second : first);
    const curSide = turn === first ? 1 : 2;
    const legalMoves = winner ? [] : quoridorLegalMoves(qr.qState, curSide).map(x => cellName(x.idx, board.size));
    return {type, them, first, moves: qr.moves, resigned, turn, winner, line: [], open: !winner, qState: qr.qState, legalMoves};
  }

  if (type === 'mastermind') {
    // first === 'me' => user guesses the secret guarded by `them`
    // first === them => `them` guesses the secret set by user
    const guesser = first;
    const setter = second;
    const secret = validMMCode(g.secret) || randomMMCode();
    const moves = [];
    let winner = '';
    for (const m of Array.isArray(g.moves) ? g.moves : []) {
      if (winner || moves.length >= board.rows || m?.by !== guesser) break;
      const code = validMMCode(m?.code);
      if (!code) break;
      const clue = evalMastermind(secret, code);
      moves.push({by: guesser, code, exact: clue.exact, misplaced: clue.misplaced});
      if (clue.exact === 4) winner = guesser;
    }
    if (!winner && moves.length >= board.rows) winner = setter;
    const resigned = !winner && players.includes(g.resigned) ? g.resigned : '';
    if (resigned) winner = players.find(p => p !== resigned);
    const turn = winner ? '' : guesser;
    return {type, them, first, secret, moves, resigned, turn, winner, line: [], open: !winner};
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
  if (game.type === 'connect4') {
    const cells = cellsOf(game);
    const mark = who => !who ? '·' : who === game.first ? '●' : '○';
    return [
      '  1 2 3 4 5 6 7',
      ...Array.from({length: 6}, (_, r) => `${ROWS[r]} ${cells.slice(r * 7, r * 7 + 7).map(mark).join(' ')}`),
    ].join('\n');
  }
  if (game.type === 'hex') {
    const n = BOARDS.hex.size, cells = cellsOf(game);
    const mark = who => !who ? '·' : who === game.first ? '●' : '○';
    return [
      '  1 2 3 4 5 6 7',
      ...Array.from({length: n}, (_, r) => `${' '.repeat(r)}${ROWS[r]} ${cells.slice(r * n, r * n + n).map(mark).join(' ')}`),
    ].join('\n');
  }
  if (game.type === 'quoridor') {
    const st = game.qState || quoridorStateOf(game);
    const n = st.size;
    const grid = Array.from({length: n}, () => Array(n).fill('·'));
    grid[st.p1.r][st.p1.c] = '▲'; // first -> Row A
    grid[st.p2.r][st.p2.c] = '▼'; // second -> Row G
    const wallList = st.walls.length
      ? st.walls.map(w => { const [o, rc] = w.split(':'); const [r, c] = rc.split(',').map(Number); return `${o}:${ROWS[r]}${c + 1}`; }).join('、')
      : '暂无';
    return [
      '  1 2 3 4 5 6 7',
      ...grid.map((row, r) => `${ROWS[r]} ${row.join(' ')}`),
      `▲ 在 ${cellName(st.p1.r * n + st.p1.c, n)}（目标 A 行，剩 ${st.p1.walls} 墙）；▼ 在 ${cellName(st.p2.r * n + st.p2.c, n)}（目标 G 行，剩 ${st.p2.walls} 墙）`,
      `已放木墙：${wallList}`,
    ].join('\n');
  }
  if (game.type === 'mastermind') {
    if (!game.moves?.length) return '（还没有猜测记录）';
    return game.moves.map((m, i) => `第${i + 1}次：${formatMMCode(m.code)}  →  ${m.exact} 绿 ${m.misplaced} 白`).join('\n');
  }
  const {size} = BOARDS[game.type], cells = cellsOf(game);
  const mark = game.type === 'reversi'
    ? (who => !who ? '·' : who === game.first ? '●' : '○')
    : (who => !who ? '·' : who === game.first ? '×' : '○');
  let out = [`  ${Array.from({length: size}, (_, i) => i + 1).join(' ')}`, ...Array.from({length: size}, (_, r) => `${ROWS[r]} ${cells.slice(r * size, r * size + size).map(mark).join(' ')}`)].join('\n');
  if (game.type === 'infinitettt' && game.fading) {
    const notes = [];
    const f1 = game.fading[game.first], f2 = game.fading[game.first === 'me' ? game.them : 'me'];
    if (f1 >= 0) notes.push(`× 的 ${cellName(f1, 3)} 下一步落子后将消失`);
    if (f2 >= 0) notes.push(`○ 的 ${cellName(f2, 3)} 下一步落子后将消失`);
    if (notes.length) out += `\n（${notes.join('；')}）`;
  }
  return out;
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
  if (game.type === 'connect4') {
    const s = String(rawText ?? '').trim();
    const m = s.match(/^[\s「“"]*(?:第\s*([1-7一二三四五六七])\s*列|列\s*([1-7一二三四五六七])|([A-Ga-g])\s*[1-6]|([1-7])(?![0-9])|([A-Ga-g])(?![a-z]))[」”"]?/i);
    if (!m) return {move: null, rest: ''};
    const rest = s.slice(m[0].length).replace(/^[\s，。,.！!~～、；;：:]+/, '').trim();
    const cn = w => { const i = '一二三四五六七'.indexOf(w); return i >= 0 ? i : Number(w) - 1; };
    let col = -1;
    if (m[1]) col = cn(m[1]);
    else if (m[2]) col = cn(m[2]);
    else if (m[3]) col = 'ABCDEFG'.indexOf(m[3].toUpperCase());
    else if (m[4]) col = Number(m[4]) - 1;
    else if (m[5]) col = 'ABCDEFG'.indexOf(m[5].toUpperCase());
    const row = c4DropRow(cellsOf(game), col);
    return {move: row >= 0 ? {by, col, at: row * 7 + col} : null, rest};
  }
  if (game.type === 'quoridor') {
    const s = String(rawText ?? '').trim();
    const st = game.qState || quoridorStateOf(game);
    const side = by === game.first ? 1 : 2;
    const wm = s.match(/^[\s「“"]*(横墙?|竖墙?|[HVhv])\s*[:：\- ]?\s*([A-Ga-g])\s*([1-6])[」”"]?/);
    if (wm) {
      const rest = s.slice(wm[0].length).replace(/^[\s，。,.！!~～、；;：:]+/, '').trim();
      const orient = /^横|^H/i.test(wm[1]) ? 'H' : 'V';
      const r = ROWS.indexOf(wm[2].toUpperCase()), c = Number(wm[3]) - 1;
      const ok = quoridorCanWall(st, orient, r, c, side);
      return {move: ok ? {by, act: `${orient}:${ROWS[r]}${c + 1}`} : null, rest};
    }
    const {cell, rest} = moveWords(s);
    const idx = parseCell(cell, BOARDS.quoridor.size);
    if (idx < 0) return {move: null, rest};
    const r = Math.floor(idx / 7), c = idx % 7;
    const legal = quoridorLegalMoves(st, side);
    return {move: legal.some(x => x.r === r && x.c === c) ? {by, act: cellName(idx, 7)} : null, rest};
  }
  if (game.type === 'mastermind') {
    const {code, rest} = parseMMCode(rawText);
    return {move: code ? {by, code} : null, rest};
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
  if (game.type === 'connect4') {
    const cols = Array.isArray(game.legalCols) ? game.legalCols : [0, 1, 2, 3, 4, 5, 6].filter(c => c4DropRow(cellsOf(game), c) >= 0);
    return cols.map(c => String(c + 1)).join('、');
  }
  if (game.type === 'quoridor') {
    const st = game.qState || quoridorStateOf(game);
    const side = game.turn === game.first ? 1 : 2;
    const ms = quoridorLegalMoves(st, side).map(x => cellName(x.idx, 7));
    const wallsLeft = side === 1 ? st.p1.walls : st.p2.walls;
    return `走子：${ms.join('、')}${wallsLeft > 0 ? `；或放墙（剩 ${wallsLeft} 面，如 H:C3 / V:D4）` : ''}`;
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
 * A cell index for `who` on grid boards (ttt / gomoku / reversi / infinitettt / hex) when the contact's reply named none that fits.
 * -1 when no legal cell exists.
 */
export function fallbackMove(game, who) {
  if (game.type === 'chess' || game.type === 'connect4' || game.type === 'quoridor' || game.type === 'mastermind') return -1;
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
  if (game.type === 'infinitettt') {
    const players = ['me', game.them], first = players.includes(game.first) ? game.first : 'me';
    const second = players.find(p => p !== first);
    const it = replayInfiniteTTT(first, second, game.moves);
    const empty = it.cells.map((c, i) => c ? -1 : i).filter(i => i >= 0);
    if (!empty.length) return -1;
    const myQ = who === first ? it.q1 : it.q2, opQ = who === first ? it.q2 : it.q1;
    const tryWin = (q, cell) => { const nq = q.length >= 3 ? [...q.slice(1), cell] : [...q, cell]; return !!itttWinLine(nq); };
    for (const c of empty) if (tryWin(myQ, c)) return c;
    for (const c of empty) if (tryWin(opQ, c)) return c;
    return [4, 0, 2, 6, 8, 1, 3, 5, 7].find(i => !it.cells[i]);
  }
  if (game.type === 'hex') {
    const n = BOARDS.hex.size, cells = cellsOf(game), other = who === 'me' ? game.them : 'me';
    const empty = cells.map((c, i) => c ? -1 : i).filter(i => i >= 0);
    if (!empty.length) return -1;
    for (const i of empty) { cells[i] = who; const w = hexWinPath(cells, n, who, game.first); cells[i] = ''; if (w) return i; }
    for (const i of empty) { cells[i] = other; const w = hexWinPath(cells, n, other, game.first); cells[i] = ''; if (w) return i; }
    const baseMy = hexDist(cells, n, who, game.first), baseOp = hexDist(cells, n, other, game.first);
    let best = empty[0], top = -Infinity;
    for (const i of empty) {
      const r = Math.floor(i / n), c = i % n;
      cells[i] = who;
      const md = hexDist(cells, n, who, game.first), od = hexDist(cells, n, other, game.first);
      cells[i] = '';
      const center = Math.hypot(r - 3, c - 3);
      const sc = (od - md) * 8 + (baseMy - md) * 12 + (od - baseOp) * 11 - center;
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

/** Unified fallback move object for all board types, or null when none exists. */
export function fallbackBoardMove(game, who) {
  if (!game?.open || !who) return null;
  if (game.type === 'chess') {
    const best = chooseChessMove(chessStateOf(game), {level: 'normal'});
    return best ? {by: who, uci: best.uci} : null;
  }
  if (game.type === 'connect4') {
    const cells = cellsOf(game), other = who === 'me' ? game.them : 'me';
    const cols = [3, 2, 4, 1, 5, 0, 6].filter(c => c4DropRow(cells, c) >= 0);
    if (!cols.length) return null;
    for (const target of [who, other]) {
      for (const c of cols) {
        const r = c4DropRow(cells, c), at = r * 7 + c;
        cells[at] = target;
        const ok = !!lineThroughRect(cells, 6, 7, 4, at);
        cells[at] = '';
        if (ok) return {by: who, col: c, at};
      }
    }
    // Prefer a column that does not hand opponent an immediate win right above it
    const safe = cols.filter(c => {
      const r = c4DropRow(cells, c);
      if (r <= 0) return true;
      const above = (r - 1) * 7 + c;
      cells[r * 7 + c] = who;
      cells[above] = other;
      const bad = !!lineThroughRect(cells, 6, 7, 4, above);
      cells[r * 7 + c] = '';
      cells[above] = '';
      return !bad;
    });
    const pick = safe[0] ?? cols[0];
    return {by: who, col: pick, at: c4DropRow(cells, pick) * 7 + pick};
  }
  if (game.type === 'quoridor') {
    const st = game.qState || quoridorStateOf(game);
    const side = who === game.first ? 1 : 2;
    const goalMe = side === 1 ? 0 : st.size - 1;
    const goalOp = side === 1 ? st.size - 1 : 0;
    const me = side === 1 ? st.p1 : st.p2, op = side === 1 ? st.p2 : st.p1;
    const ws = new Set(st.walls);
    const legal = quoridorLegalMoves(st, side);
    if (!legal.length) return null;
    const winNow = legal.find(m => m.r === goalMe);
    if (winNow) return {by: who, act: cellName(winNow.idx, st.size)};
    const baseMe = qShortest(st.size, me, goalMe, ws), baseOp = qShortest(st.size, op, goalOp, ws);
    let bestAct = cellName(legal[0].idx, st.size), bestSc = -Infinity;
    for (const m of legal) {
      const d = qShortest(st.size, {r: m.r, c: m.c}, goalMe, ws);
      const sc = (baseOp - d) * 10 - Math.abs(m.c - 3) * 0.2;
      if (sc > bestSc) { bestSc = sc; bestAct = cellName(m.idx, st.size); }
    }
    if (me.walls > 0 && baseOp <= baseMe + 1) {
      for (let r = 0; r < st.size - 1; r++) {
        for (let c = 0; c < st.size - 1; c++) {
          if (Math.abs(r - op.r) + Math.abs(c - op.c) > 2) continue;
          for (const orient of ['H', 'V']) {
            if (!quoridorCanWall(st, orient, r, c, side)) continue;
            const nws = new Set(ws); nws.add(`${orient}:${r},${c}`);
            const od = qShortest(st.size, op, goalOp, nws), md = qShortest(st.size, me, goalMe, nws);
            const gain = (od - baseOp) - (md - baseMe);
            if (gain >= 2) {
              const sc = (od - md) * 10 + gain * 5 - 3;
              if (sc > bestSc) { bestSc = sc; bestAct = `${orient}:${ROWS[r]}${c + 1}`; }
            }
          }
        }
      }
    }
    return {by: who, act: bestAct};
  }
  if (game.type === 'mastermind') {
    if (who !== game.first) return null;
    return {by: who, code: chooseChatMMAi(game.moves || [])};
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

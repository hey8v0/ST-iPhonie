// Pure, zero-dependency standard Chess rules, notation parser (UCI / SAN / Chinese), board renderer,
// crisp SVG piece renderer, and fast alpha-beta AI — shared by private chat board games and the Mini-Games app.

const FILES = 'abcdefgh';
const RANKS = '87654321';
const INIT_ROWS = ['rnbqkbnr', 'pppppppp', '........', '........', '........', '........', 'PPPPPPPP', 'RNBQKBNR'];

export const pieceColor = p => (!p ? '' : p <= 'Z' ? 'w' : 'b');
export const pieceType = p => (p ? p.toLowerCase() : '');
export const sqToAlg = sq => (sq >= 0 && sq < 64 ? FILES[sq & 7] + RANKS[sq >> 3] : '');
export const algToSq = alg => {
  const s = String(alg || '').trim().toLowerCase();
  if (s.length !== 2) return -1;
  const c = FILES.indexOf(s[0]), r = RANKS.indexOf(s[1]);
  return c >= 0 && r >= 0 ? (r << 3) | c : -1;
};

const PIECE_CN = Object.freeze({k: '王', q: '后', r: '车', b: '象', n: '马', p: '兵'});
export const pieceNameCN = p => PIECE_CN[pieceType(p)] || '';

// Clean monochrome SVG silhouettes (45x45 viewBox) so pieces never render as platform emojis on iOS/Android.
const PIECE_SVG_PATHS = Object.freeze({
  k: '<path d="M22.5 11.63V6M20 8h5" stroke-width="2.4" stroke-linecap="round"/><path d="M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5" stroke-linejoin="round"/><path d="M11.5 37c5.5 3.5 15.5 3.5 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10V37z"/><path d="M11.5 30c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0" fill="none" stroke-width="1.6"/>',
  q: '<circle cx="6" cy="12" r="2.75"/><circle cx="14" cy="9" r="2.75"/><circle cx="22.5" cy="8" r="2.75"/><circle cx="31" cy="9" r="2.75"/><circle cx="39" cy="12" r="2.75"/><path d="M9 26c8.5-1.5 21-1.5 27 0l2.5-12.5L31 25l-.3-14.1-5.2 13.6-3-14.5-3 14.5-5.2-13.6L14 25 6.5 13.5 9 26z"/><path d="M9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z"/>',
  r: '<path d="M9 39h27v-3H9v3zm3-3v-4h21v4H12zm-1-22V9h4v2h5V9h5v2h5V9h4v5"/><path d="M34 14l-3 3H14l-3-3"/><path d="M31 17v12.5H14V17"/><path d="M31 29.5l1.5 2.5h-20l1.5-2.5"/>',
  b: '<g><path d="M9 36c3.39-.97 10.11.43 13.5-2 3.39 2.43 10.11 1.03 13.5 2 0 0 1.65.54 3 2-.68.97-1.65.99-3 .5-3.39-.97-10.11.46-13.5-1-3.39 1.46-10.11.03-13.5 1-1.35.49-2.32.47-3-.5 1.35-1.46 3-2 3-2z"/><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z"/><circle cx="22.5" cy="8" r="2.5"/></g><path d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5" fill="none" stroke-width="1.8" stroke-linecap="round"/>',
  n: '<path d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21"/><path d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.042-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4.003 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-.994-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-1.992 2.5-3c1 0 1 3 1 3"/><circle cx="15" cy="15.5" r="1.1" fill="currentColor" stroke="none"/>',
  p: '<path d="M22.5 9c-2.21 0-4 1.79-4 4 0 .89.29 1.71.78 2.38C17.33 16.5 16 18.59 16 21c0 2.03.94 3.84 2.41 5.03-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47 1.47-1.19 2.41-3 2.41-5.03 0-2.41-1.33-4.5-3.28-5.62.49-.67.78-1.49.78-2.38 0-2.21-1.79-4-4-4z"/>',
});

export function chessPieceSVG(piece) {
  const t = pieceType(piece);
  if (!t || !PIECE_SVG_PATHS[t]) return '';
  const color = pieceColor(piece);
  return `<svg class="ch-svg ch-${color}" viewBox="0 0 45 45" aria-hidden="true">${PIECE_SVG_PATHS[t]}</svg>`;
}

function positionKey(board, turn, castle, ep) {
  const c = (castle.K ? 'K' : '') + (castle.Q ? 'Q' : '') + (castle.k ? 'k' : '') + (castle.q ? 'q' : '');
  return `${board.map(x => x || '.').join('')}|${turn}|${c}|${ep}`;
}

export function createChessState() {
  const board = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const ch = INIT_ROWS[r][c];
      board.push(ch === '.' ? '' : ch);
    }
  }
  const castle = {K: true, Q: true, k: true, q: true};
  const key = positionKey(board, 'w', castle, -1);
  return {
    board,
    turn: 'w',
    castle,
    ep: -1,
    halfmove: 0,
    fullmove: 1,
    history: [],
    posCounts: {[key]: 1},
    lastMove: null,
    inCheck: false,
    winner: '',
    reason: '',
  };
}

const KNIGHT_OFFS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_OFFS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const QUEEN_DIRS = [...BISHOP_DIRS, ...ROOK_DIRS];

/** Returns true if square `sq` is attacked by any piece of `byColor` ('w' | 'b'). */
export function isSquareAttacked(board, sq, byColor) {
  const r = sq >> 3, c = sq & 7;
  // Pawns attacking `sq`
  const pr = byColor === 'w' ? r + 1 : r - 1;
  const pawn = byColor === 'w' ? 'P' : 'p';
  if (pr >= 0 && pr < 8) {
    if (c > 0 && board[(pr << 3) | (c - 1)] === pawn) return true;
    if (c < 7 && board[(pr << 3) | (c + 1)] === pawn) return true;
  }
  // Knights
  const knight = byColor === 'w' ? 'N' : 'n';
  for (const [dr, dc] of KNIGHT_OFFS) {
    const rr = r + dr, cc = c + dc;
    if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && board[(rr << 3) | cc] === knight) return true;
  }
  // King
  const king = byColor === 'w' ? 'K' : 'k';
  for (const [dr, dc] of KING_OFFS) {
    const rr = r + dr, cc = c + dc;
    if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && board[(rr << 3) | cc] === king) return true;
  }
  // Diagonal sliders (bishop / queen)
  const bq1 = byColor === 'w' ? 'B' : 'b', q = byColor === 'w' ? 'Q' : 'q';
  for (const [dr, dc] of BISHOP_DIRS) {
    for (let rr = r + dr, cc = c + dc; rr >= 0 && rr < 8 && cc >= 0 && cc < 8; rr += dr, cc += dc) {
      const p = board[(rr << 3) | cc];
      if (!p) continue;
      if (p === bq1 || p === q) return true;
      break;
    }
  }
  // Orthogonal sliders (rook / queen)
  const rq1 = byColor === 'w' ? 'R' : 'r';
  for (const [dr, dc] of ROOK_DIRS) {
    for (let rr = r + dr, cc = c + dc; rr >= 0 && rr < 8 && cc >= 0 && cc < 8; rr += dr, cc += dc) {
      const p = board[(rr << 3) | cc];
      if (!p) continue;
      if (p === rq1 || p === q) return true;
      break;
    }
  }
  return false;
}

export function findKing(board, color) {
  const k = color === 'w' ? 'K' : 'k';
  for (let i = 0; i < 64; i++) if (board[i] === k) return i;
  return -1;
}

function makeRawMove(board, m) {
  const next = board.slice();
  const piece = next[m.from];
  const color = pieceColor(piece);
  next[m.from] = '';
  if (m.ep) {
    const capSq = color === 'w' ? m.to + 8 : m.to - 8;
    next[capSq] = '';
  }
  if (m.castle === 'K') { next[63] = ''; next[61] = 'R'; }
  else if (m.castle === 'Q') { next[56] = ''; next[59] = 'R'; }
  else if (m.castle === 'k') { next[7] = ''; next[5] = 'r'; }
  else if (m.castle === 'q') { next[0] = ''; next[3] = 'r'; }
  next[m.to] = m.promo ? (color === 'w' ? m.promo.toUpperCase() : m.promo.toLowerCase()) : piece;
  return next;
}

function generatePseudoMoves(state) {
  const {board, turn, castle, ep} = state;
  const opp = turn === 'w' ? 'b' : 'w';
  const out = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p || pieceColor(p) !== turn) continue;
    const t = pieceType(p), r = sq >> 3, c = sq & 7;
    if (t === 'p') {
      const dir = turn === 'w' ? -1 : 1;
      const startRank = turn === 'w' ? 6 : 1;
      const promoRank = turn === 'w' ? 0 : 7;
      const r1 = r + dir;
      if (r1 >= 0 && r1 < 8) {
        const one = (r1 << 3) | c;
        if (!board[one]) {
          if (r1 === promoRank) {
            for (const promo of ['q', 'r', 'b', 'n']) out.push({from: sq, to: one, piece: p, promo, capture: ''});
          } else {
            out.push({from: sq, to: one, piece: p, promo: '', capture: ''});
            if (r === startRank) {
              const two = ((r + dir * 2) << 3) | c;
              if (!board[two]) out.push({from: sq, to: two, piece: p, promo: '', capture: '', dbl: true});
            }
          }
        }
        for (const dc of [-1, 1]) {
          const cc = c + dc;
          if (cc < 0 || cc >= 8) continue;
          const cap = (r1 << 3) | cc;
          if (board[cap] && pieceColor(board[cap]) === opp) {
            if (r1 === promoRank) {
              for (const promo of ['q', 'r', 'b', 'n']) out.push({from: sq, to: cap, piece: p, promo, capture: board[cap]});
            } else {
              out.push({from: sq, to: cap, piece: p, promo: '', capture: board[cap]});
            }
          } else if (cap === ep) {
            out.push({from: sq, to: cap, piece: p, promo: '', capture: opp === 'w' ? 'P' : 'p', ep: true});
          }
        }
      }
      continue;
    }
    if (t === 'n' || t === 'k') {
      const offs = t === 'n' ? KNIGHT_OFFS : KING_OFFS;
      for (const [dr, dc] of offs) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || rr >= 8 || cc < 0 || cc >= 8) continue;
        const to = (rr << 3) | cc, target = board[to];
        if (!target || pieceColor(target) === opp) out.push({from: sq, to, piece: p, promo: '', capture: target});
      }
      if (t === 'k') {
        if (turn === 'w' && sq === 60 && !isSquareAttacked(board, 60, 'b')) {
          if (castle.K && board[63] === 'R' && !board[61] && !board[62] && !isSquareAttacked(board, 61, 'b') && !isSquareAttacked(board, 62, 'b')) {
            out.push({from: 60, to: 62, piece: p, promo: '', capture: '', castle: 'K'});
          }
          if (castle.Q && board[56] === 'R' && !board[59] && !board[58] && !board[57] && !isSquareAttacked(board, 59, 'b') && !isSquareAttacked(board, 58, 'b')) {
            out.push({from: 60, to: 58, piece: p, promo: '', capture: '', castle: 'Q'});
          }
        }
        if (turn === 'b' && sq === 4 && !isSquareAttacked(board, 4, 'w')) {
          if (castle.k && board[7] === 'r' && !board[5] && !board[6] && !isSquareAttacked(board, 5, 'w') && !isSquareAttacked(board, 6, 'w')) {
            out.push({from: 4, to: 6, piece: p, promo: '', capture: '', castle: 'k'});
          }
          if (castle.q && board[0] === 'r' && !board[3] && !board[2] && !board[1] && !isSquareAttacked(board, 3, 'w') && !isSquareAttacked(board, 2, 'w')) {
            out.push({from: 4, to: 2, piece: p, promo: '', capture: '', castle: 'q'});
          }
        }
      }
      continue;
    }
    const dirs = t === 'b' ? BISHOP_DIRS : t === 'r' ? ROOK_DIRS : QUEEN_DIRS;
    for (const [dr, dc] of dirs) {
      for (let rr = r + dr, cc = c + dc; rr >= 0 && rr < 8 && cc >= 0 && cc < 8; rr += dr, cc += dc) {
        const to = (rr << 3) | cc, target = board[to];
        if (!target) { out.push({from: sq, to, piece: p, promo: '', capture: ''}); continue; }
        if (pieceColor(target) === opp) out.push({from: sq, to, piece: p, promo: '', capture: target});
        break;
      }
    }
  }
  return out;
}

/** Generates all legal moves for the side to move, with `uci` attached. */
export function legalMoves(state, {withSan = false} = {}) {
  if (!state || state.winner) return [];
  const opp = state.turn === 'w' ? 'b' : 'w';
  const raw = generatePseudoMoves(state);
  const legal = [];
  for (const m of raw) {
    const nextBoard = makeRawMove(state.board, m);
    const kingSq = findKing(nextBoard, state.turn);
    if (kingSq >= 0 && !isSquareAttacked(nextBoard, kingSq, opp)) {
      legal.push({...m, uci: sqToAlg(m.from) + sqToAlg(m.to) + (m.promo || '')});
    }
  }
  if (!withSan) return legal;
  for (const m of legal) m.san = formatSan(m, legal, state);
  return legal;
}

function formatSan(m, allLegal, state) {
  if (m.castle === 'K' || m.castle === 'k') return 'O-O';
  if (m.castle === 'Q' || m.castle === 'q') return 'O-O-O';
  const t = pieceType(m.piece);
  let s = '';
  if (t === 'p') {
    if (m.capture) s += FILES[m.from & 7] + 'x';
    s += sqToAlg(m.to);
    if (m.promo) s += '=' + m.promo.toUpperCase();
  } else {
    s += t.toUpperCase();
    const peers = allLegal.filter(o => o !== m && o.piece === m.piece && o.to === m.to);
    if (peers.length) {
      const sameFile = peers.some(o => (o.from & 7) === (m.from & 7));
      const sameRank = peers.some(o => (o.from >> 3) === (m.from >> 3));
      if (!sameFile) s += FILES[m.from & 7];
      else if (!sameRank) s += RANKS[m.from >> 3];
      else s += sqToAlg(m.from);
    }
    if (m.capture) s += 'x';
    s += sqToAlg(m.to);
  }
  // Check / checkmate suffix
  const nextBoard = makeRawMove(state.board, m);
  const opp = state.turn === 'w' ? 'b' : 'w';
  const oppKing = findKing(nextBoard, opp);
  if (oppKing >= 0 && isSquareAttacked(nextBoard, oppKing, state.turn)) {
    const probe = {...state, board: nextBoard, turn: opp, ep: m.dbl ? ((m.from + m.to) >> 1) : -1, winner: ''};
    s += legalMoves(probe).length === 0 ? '#' : '+';
  }
  return s;
}

function isInsufficientMaterial(board) {
  const minors = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p) continue;
    const t = pieceType(p);
    if (t === 'k') continue;
    if (t === 'p' || t === 'r' || t === 'q') return false;
    minors.push({t, color: pieceColor(p), sqColor: ((i >> 3) + (i & 7)) & 1});
  }
  if (minors.length <= 1) return true;
  if (minors.length === 2 && minors[0].t === 'b' && minors[1].t === 'b' && minors[0].color !== minors[1].color && minors[0].sqColor === minors[1].sqColor) {
    return true;
  }
  return false;
}

/** Applies a legal move (object or UCI string like 'e2e4' / 'e7e8q'). Returns new state or null if illegal. */
export function applyChessMove(state, moveOrUci) {
  if (!state || state.winner) return null;
  const moves = legalMoves(state, {withSan: true});
  const want = typeof moveOrUci === 'string' ? moveOrUci.trim().toLowerCase() : String(moveOrUci?.uci || '').trim().toLowerCase();
  const m = moves.find(x => x.uci === want) || (typeof moveOrUci === 'object' && moveOrUci
    ? moves.find(x => x.from === moveOrUci.from && x.to === moveOrUci.to && (x.promo || '') === (moveOrUci.promo || ''))
    : null);
  if (!m) return null;

  const board = makeRawMove(state.board, m);
  const castle = {...state.castle};
  if (m.from === 60 || m.to === 60) { castle.K = false; castle.Q = false; }
  if (m.from === 4 || m.to === 4) { castle.k = false; castle.q = false; }
  if (m.from === 63 || m.to === 63) castle.K = false;
  if (m.from === 56 || m.to === 56) castle.Q = false;
  if (m.from === 7 || m.to === 7) castle.k = false;
  if (m.from === 0 || m.to === 0) castle.q = false;

  const turn = state.turn === 'w' ? 'b' : 'w';
  const ep = m.dbl ? ((m.from + m.to) >> 1) : -1;
  const halfmove = pieceType(m.piece) === 'p' || m.capture ? 0 : state.halfmove + 1;
  const fullmove = state.turn === 'b' ? state.fullmove + 1 : state.fullmove;
  const key = positionKey(board, turn, castle, ep);
  const posCounts = {...state.posCounts, [key]: (state.posCounts[key] || 0) + 1};

  const kingSq = findKing(board, turn);
  const inCheck = kingSq >= 0 && isSquareAttacked(board, kingSq, state.turn);
  const next = {
    board, turn, castle, ep, halfmove, fullmove,
    history: [...state.history, m.uci],
    posCounts,
    lastMove: {from: m.from, to: m.to, uci: m.uci, san: m.san, piece: m.piece, capture: m.capture || '', promo: m.promo || '', castle: m.castle || ''},
    inCheck,
    winner: '',
    reason: '',
  };
  const replyMoves = legalMoves(next);
  if (replyMoves.length === 0) {
    if (inCheck) { next.winner = state.turn; next.reason = 'checkmate'; }
    else { next.winner = 'draw'; next.reason = 'stalemate'; }
  } else if (halfmove >= 100) {
    next.winner = 'draw'; next.reason = 'fifty';
  } else if (posCounts[key] >= 3) {
    next.winner = 'draw'; next.reason = 'repetition';
  } else if (isInsufficientMaterial(board)) {
    next.winner = 'draw'; next.reason = 'insufficient';
  }
  return next;
}

/** Replays a sequence of UCI moves from the initial board, collecting applied moves and captured pieces. */
export function replayChess(uciList = []) {
  let state = createChessState();
  const applied = [];
  const captured = {w: [], b: []}; // w = black pieces captured by White, b = white pieces captured by Black
  for (const raw of Array.isArray(uciList) ? uciList : []) {
    const next = applyChessMove(state, raw);
    if (!next) break;
    if (next.lastMove?.capture) {
      const capBy = state.turn;
      captured[capBy].push(next.lastMove.capture);
    }
    applied.push(next.lastMove);
    state = next;
  }
  return {state, applied, captured};
}

/** Splits the leading chess move token (UCI / SAN / castling) from trailing chat commentary. */
export function extractChessMoveWords(text) {
  const s = String(text ?? '').trim();
  const m = s.match(/^[\s「“"『]*(O-O-O|O-O|0-0-0|0-0|长易位|短易位|王车易位|[KQRBN]?[a-h][1-8]\s*(?:[-－→>xX×]|to)?\s*[a-h][1-8](?:\s*=?\s*[QRBNqrbn])?|[KQRBN][a-h1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?[+#]?)[」”"』]?/i);
  if (!m) return {move: s, rest: ''};
  return {
    move: m[1].trim(),
    rest: s.slice(m[0].length).replace(/^[\s，。,.！!~～、；;：:]+/, '').trim(),
  };
}

/** Parses UCI ('e2e4', 'e2-e4', 'e7e8q'), SAN ('Nf3', 'exd5', 'O-O', 'e8=Q+'), or Chinese castling against legal moves. */
export function parseChessMove(state, rawText) {
  const s = String(rawText ?? '').trim();
  if (!s || !state || state.winner) return null;
  const moves = legalMoves(state, {withSan: true});
  if (!moves.length) return null;

  // 1. Castling
  if (/^(?:O-O-O|0-0-0|长易位)$/i.test(s)) return moves.find(m => m.castle === 'Q' || m.castle === 'q') || null;
  if (/^(?:O-O|0-0|短易位|王车易位)$/i.test(s)) return moves.find(m => m.castle === 'K' || m.castle === 'k') || null;

  // 2. Coordinate / UCI (e2e4, e2-e4, e2→e4, e7e8q, e7-e8=Q, Ne2-f4)
  const uciMatch = s.match(/^[KQRBN]?([a-h][1-8])\s*(?:[-－→>xX×]|to)?\s*([a-h][1-8])(?:\s*=?\s*([qrbn]))?[+#!?]*$/i);
  if (uciMatch) {
    const from = algToSq(uciMatch[1]), to = algToSq(uciMatch[2]), promo = (uciMatch[3] || '').toLowerCase();
    const exact = moves.find(m => m.from === from && m.to === to && (promo ? m.promo === promo : !m.promo || m.promo === 'q'));
    if (exact) return exact;
  }

  // 3. Exact SAN (ignoring trailing +/# and !/?)
  const cleanSan = s.replace(/[+#!?]+$/g, '').replace(/×/g, 'x');
  const sanExact = moves.find(m => m.san.replace(/[+#]+$/g, '') === cleanSan);
  if (sanExact) return sanExact;

  // 4. Case-insensitive SAN fallback (prefer piece moves over pawn when first letter is N/K/Q/R)
  const lowerSan = cleanSan.toLowerCase();
  const sanLoose = moves.filter(m => m.san.replace(/[+#]+$/g, '').toLowerCase() === lowerSan);
  if (sanLoose.length === 1) return sanLoose[0];
  if (sanLoose.length > 1) return sanLoose.find(m => m.promo === 'q') || sanLoose[0];

  // 5. Fallback scan inside longer phrase for an unambiguous UCI token
  const inside = s.match(/\b([a-h][1-8])\s*[-－→]?\s*([a-h][1-8])(=?[qrbn])?\b/i);
  if (inside) {
    const from = algToSq(inside[1]), to = algToSq(inside[2]), promo = (inside[3] || '').replace('=', '').toLowerCase();
    return moves.find(m => m.from === from && m.to === to && (promo ? m.promo === promo : !m.promo || m.promo === 'q')) || null;
  }
  return null;
}

/** Text board for LLM prompts: uppercase = White (白方), lowercase = Black (黑方), · = empty. */
export function chessBoardText(state) {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    const cells = [];
    for (let c = 0; c < 8; c++) cells.push(state.board[(r << 3) | c] || '·');
    rows.push(`${RANKS[r]} ${cells.join(' ')}`);
  }
  rows.push('  a b c d e f g h');
  return rows.join('\n');
}

// ---------- Fast Alpha-Beta AI (Piece values + Piece-Square Tables + MVV-LVA + Quiescence) ----------
const VAL = Object.freeze({p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000});

const PST_P = [
  0,  0,  0,  0,  0,  0,  0,  0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5,  5, 10, 27, 27, 10,  5,  5,
  0,  0,  0, 24, 24,  0,  0,  0,
  5, -5,-10,  0,  0,-10, -5,  5,
  5, 10, 10,-20,-20, 10, 10,  5,
  0,  0,  0,  0,  0,  0,  0,  0,
];
const PST_N = [
  -50,-40,-30,-30,-30,-30,-40,-50,
  -40,-20,  0,  0,  0,  0,-20,-40,
  -30,  0, 10, 15, 15, 10,  0,-30,
  -30,  5, 15, 20, 20, 15,  5,-30,
  -30,  0, 15, 20, 20, 15,  0,-30,
  -30,  5, 10, 15, 15, 10,  5,-30,
  -40,-20,  0,  5,  5,  0,-20,-40,
  -50,-40,-30,-30,-30,-30,-40,-50,
];
const PST_B = [
  -20,-10,-10,-10,-10,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5, 10, 10,  5,  0,-10,
  -10,  5,  5, 10, 10,  5,  5,-10,
  -10,  0, 10, 10, 10, 10,  0,-10,
  -10, 10, 10, 10, 10, 10, 10,-10,
  -10,  5,  0,  0,  0,  0,  5,-10,
  -20,-10,-10,-10,-10,-10,-10,-20,
];
const PST_R = [
  0,  0,  0,  0,  0,  0,  0,  0,
  5, 10, 10, 10, 10, 10, 10,  5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  0,  0,  0,  5,  5,  0,  0,  0,
];
const PST_Q = [
  -20,-10,-10, -5, -5,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5,  5,  5,  5,  0,-10,
  -5,  0,  5,  5,  5,  5,  0, -5,
  0,  0,  5,  5,  5,  5,  0, -5,
  -10,  5,  5,  5,  5,  5,  0,-10,
  -10,  0,  5,  0,  0,  0,  0,-10,
  -20,-10,-10, -5, -5,-10,-10,-20,
];
const PST_K = [
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -20,-30,-30,-40,-40,-30,-30,-20,
  -10,-20,-20,-20,-20,-20,-20,-10,
  20, 20,  0,  0,  0,  0, 20, 20,
  20, 30, 10,  0,  0, 10, 30, 20,
];
const PST = Object.freeze({p: PST_P, n: PST_N, b: PST_B, r: PST_R, q: PST_Q, k: PST_K});

function nonPawnMaterial(board) {
  let w = 0, b = 0, wk = -1, bk = -1;
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p) continue;
    const t = pieceType(p), c = pieceColor(p);
    if (t === 'k') { if (c === 'w') wk = sq; else bk = sq; }
    else if (t !== 'p') { if (c === 'w') w += VAL[t]; else b += VAL[t]; }
  }
  return {w, b, wk, bk};
}

function centerDist(sq) {
  const r = sq >> 3, c = sq & 7;
  return Math.max(Math.abs(r - 3.5), Math.abs(c - 3.5));
}

function manhattanDist(a, b) {
  return Math.abs((a >> 3) - (b >> 3)) + Math.abs((a & 7) - (b & 7));
}

function kingEscapeSquares(board, kSq, oppColor) {
  const kr = kSq >> 3, kc = kSq & 7;
  const myColor = oppColor === 'w' ? 'b' : 'w';
  let free = 0;
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const r = kr + dr, c = kc + dc;
      if (r < 0 || r > 7 || c < 0 || c > 7) continue;
      const sq = (r << 3) | c;
      if (board[sq] && pieceColor(board[sq]) === myColor) continue;
      if (!isSquareAttacked(board, sq, oppColor)) free++;
    }
  }
  return free;
}

function evaluate(board, perspective) {
  let score = 0;
  const {w: wMat, b: bMat, wk, bk} = nonPawnMaterial(board);
  const endgame = (wMat <= 1300 && bMat <= 1300) || Math.min(wMat, bMat) <= 350;
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p) continue;
    const t = pieceType(p), c = pieceColor(p);
    const idx = c === 'w' ? sq : (((7 - (sq >> 3)) << 3) | (sq & 7));
    let v = VAL[t] + (t === 'k' && endgame ? Math.round((3.5 - centerDist(sq)) * 10) : PST[t][idx]);
    if (endgame && t === 'p') {
      const rankAdv = c === 'w' ? (7 - (sq >> 3)) : (sq >> 3);
      v += rankAdv * 12;
    }
    score += c === 'w' ? v : -v;
  }
  // Endgame mop-up: drive the losing king to the corner, shrink its escape box, and bring the winning king in.
  if (wk >= 0 && bk >= 0) {
    if (wMat - bMat >= 400 && bMat <= 350) {
      score += Math.round(centerDist(bk) * 26) + (14 - manhattanDist(wk, bk)) * 10 + (8 - kingEscapeSquares(board, bk, 'w')) * 22;
    } else if (bMat - wMat >= 400 && wMat <= 350) {
      score -= Math.round(centerDist(wk) * 26) + (14 - manhattanDist(wk, bk)) * 10 + (8 - kingEscapeSquares(board, wk, 'b')) * 22;
    }
  }
  return perspective === 'w' ? score : -score;
}

function quickApply(state, m) {
  const board = makeRawMove(state.board, m);
  const castle = {...state.castle};
  if (m.from === 60 || m.to === 60) { castle.K = false; castle.Q = false; }
  if (m.from === 4 || m.to === 4) { castle.k = false; castle.q = false; }
  if (m.from === 63 || m.to === 63) castle.K = false;
  if (m.from === 56 || m.to === 56) castle.Q = false;
  if (m.from === 7 || m.to === 7) castle.k = false;
  if (m.from === 0 || m.to === 0) castle.q = false;
  return {
    board,
    turn: state.turn === 'w' ? 'b' : 'w',
    castle,
    ep: m.dbl ? ((m.from + m.to) >> 1) : -1,
    winner: '',
  };
}

function moveOrderScore(m) {
  let s = 0;
  if (m.capture) s += 10 * VAL[pieceType(m.capture)] - VAL[pieceType(m.piece)];
  if (m.promo) s += VAL[m.promo] * 8;
  if (m.castle) s += 60;
  return s;
}

/** Chooses a legal move for the side to move. Levels: 'easy' (休闲), 'normal' (聊天兜底), 'hard' (高手). */
export function chooseChessMove(state, {level = 'normal', rand = Math.random, maxMs = level === 'hard' ? 55 : level === 'easy' ? 24 : 35} = {}) {
  const moves = legalMoves(state, {withSan: true});
  if (!moves.length) return null;
  if (moves.length === 1) return moves[0];

  // Always deliver an immediate checkmate (mate-in-1) at every difficulty so winning endgames finish cleanly.
  const oppColor = state.turn === 'w' ? 'b' : 'w';
  for (const m of moves) {
    const next = quickApply(state, m);
    const oppK = findKing(next.board, oppColor);
    if (oppK >= 0 && isSquareAttacked(next.board, oppK, state.turn) && legalMoves(next).length === 0) {
      return m;
    }
  }

  const mat = nonPawnMaterial(state.board);
  const myMat = state.turn === 'w' ? mat.w : mat.b;
  const oppMat = state.turn === 'w' ? mat.b : mat.w;
  const standEval = evaluate(state.board, state.turn);
  const mopUpMode = myMat - oppMat >= 400 && oppMat <= 350 && standEval >= 500;

  const depth = level === 'hard' || mopUpMode ? 3 : 2;
  const maxNodes = level === 'hard' ? 6000 : mopUpMode ? 3600 : 1800;
  const minNodes = mopUpMode ? 1200 : 320;
  const deadline = Date.now() + Math.max(8, mopUpMode ? Math.max(maxMs, 120) : maxMs);
  let nodes = 0, timedOut = false;
  const stop = () => timedOut || nodes >= maxNodes || (nodes >= minNodes && (nodes & 63) === 0 && Date.now() >= deadline && (timedOut = true));

  function quiesce(st, alpha, beta, qDepth) {
    nodes++;
    const stand = evaluate(st.board, st.turn);
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    if (qDepth <= 0 || stop()) return alpha;
    const caps = legalMoves(st).filter(m => m.capture || m.promo);
    caps.sort((a, b) => moveOrderScore(b) - moveOrderScore(a));
    for (const m of caps) {
      if (stop()) break;
      const sc = -quiesce(quickApply(st, m), -beta, -alpha, qDepth - 1);
      if (sc >= beta) return beta;
      if (sc > alpha) alpha = sc;
    }
    return alpha;
  }

  function negamax(st, d, alpha, beta) {
    nodes++;
    if (d <= 0 || stop()) {
      if (!timedOut) {
        const kSq = findKing(st.board, st.turn);
        const opp = st.turn === 'w' ? 'b' : 'w';
        if (kSq >= 0 && isSquareAttacked(st.board, kSq, opp) && legalMoves(st).length === 0) {
          return -(19000 + d * 100);
        }
      }
      return level === 'hard' && !timedOut ? quiesce(st, alpha, beta, 1) : evaluate(st.board, st.turn);
    }
    const ms = legalMoves(st);
    if (!ms.length) {
      const kSq = findKing(st.board, st.turn);
      const opp = st.turn === 'w' ? 'b' : 'w';
      return kSq >= 0 && isSquareAttacked(st.board, kSq, opp) ? -(19000 + d * 100) : 0;
    }
    ms.sort((a, b) => moveOrderScore(b) - moveOrderScore(a));
    let best = -999999;
    for (const m of ms) {
      const sc = -negamax(quickApply(st, m), d - 1, -beta, -alpha);
      if (sc > best) best = sc;
      if (sc > alpha) alpha = sc;
      if (alpha >= beta || stop()) break;
    }
    return best;
  }

  moves.sort((a, b) => moveOrderScore(b) - moveOrderScore(a));
  const scored = [];
  let alpha = -999999;
  const prevMove = state.history?.length >= 2 ? state.history[state.history.length - 2] : '';
  const prevFrom = prevMove.length >= 4 ? prevMove.slice(0, 2) : '';
  const prevTo = prevMove.length >= 4 ? prevMove.slice(2, 4) : '';
  for (const m of moves) {
    if (scored.length > 0 && stop()) break;
    const next = quickApply(state, m);
    let sc = -negamax(next, depth - 1, -999999, (level === 'easy' && !mopUpMode) ? 999999 : -alpha);
    // Avoid aimless repetition or king/piece shuffling when ahead.
    if (standEval > 150 && sc < 18000) {
      if (prevFrom && prevTo && m.uci.slice(0, 2) === prevTo && m.uci.slice(2, 4) === prevFrom) sc -= 60;
      const pk = positionKey(next.board, next.turn, next.castle, next.ep);
      if ((state.posCounts?.[pk] || 0) >= 1) sc -= 120;
    }
    scored.push({move: m, score: sc});
    if (sc > alpha) alpha = sc;
  }
  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  // Never pass up a forced checkmate line even on easy difficulty.
  if (topScore >= 18000) return scored[0].move;
  if (level === 'easy' && !mopUpMode) {
    const pool = scored.filter(x => x.score >= topScore - 75).slice(0, 4);
    return pool[Math.floor(rand() * pool.length)].move;
  }
  const tied = scored.filter(x => x.score >= topScore - (mopUpMode && level === 'easy' ? 14 : 6));
  return tied[Math.floor(rand() * tied.length)].move;
}

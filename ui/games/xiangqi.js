// 中国象棋 (Xiangqi / Chinese Chess): full 9×10 official rules — 蹩马腿, 塞象眼, 炮隔山打牛, 士象不出九宫,
// 兵卒过河可横走, 将帅不得照面 (飞将), 将死与困毙判定, plus fast alpha-beta AI (休闲 / 高手).

import {thinkDelay} from './kit.js';

const INIT = [
  'rnbakabnr',
  '.........',
  '.c.....c.',
  'p.p.p.p.p',
  '.........',
  '.........',
  'P.P.P.P.P',
  '.C.....C.',
  '.........',
  'RNBAKABNR',
];

const LABELS = Object.freeze({
  K: '帥', A: '仕', B: '相', N: '馬', R: '車', C: '炮', P: '兵',
  k: '將', a: '士', b: '象', n: '馬', r: '車', c: '砲', p: '卒',
});

export const xqColor = p => (!p ? '' : p <= 'Z' ? 'r' : 'b');
export const xqType = p => (p ? p.toLowerCase() : '');
export const xqLabel = p => LABELS[p] || '';

export function createXiangqiBoard() {
  const b = [];
  for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) {
    const ch = INIT[r][c];
    b.push(ch === '.' ? '' : ch);
  }
  return b;
}

const idx = (r, c) => r * 9 + c;
const inBoard = (r, c) => r >= 0 && r < 10 && c >= 0 && c < 9;
const inPalace = (r, c, color) => c >= 3 && c <= 5 && (color === 'r' ? r >= 7 && r <= 9 : r >= 0 && r <= 2);

function findGeneral(b, color) {
  const target = color === 'r' ? 'K' : 'k';
  for (let i = 0; i < 90; i++) if (b[i] === target) return i;
  return -1;
}

function kingsFacing(b) {
  const rk = findGeneral(b, 'r'), bk = findGeneral(b, 'b');
  if (rk < 0 || bk < 0) return false;
  const rc = rk % 9, bc = bk % 9;
  if (rc !== bc) return false;
  const rTop = Math.floor(bk / 9), rBot = Math.floor(rk / 9);
  for (let r = rTop + 1; r < rBot; r++) if (b[idx(r, rc)]) return false;
  return true;
}

function pseudoMoves(b, color) {
  const opp = color === 'r' ? 'b' : 'r';
  const out = [];
  const pushIf = (from, r, c) => {
    if (!inBoard(r, c)) return;
    const to = idx(r, c), t = b[to];
    if (!t || xqColor(t) === opp) out.push({from, to, piece: b[from], capture: t});
  };

  for (let sq = 0; sq < 90; sq++) {
    const p = b[sq];
    if (!p || xqColor(p) !== color) continue;
    const t = xqType(p), r = Math.floor(sq / 9), c = sq % 9;

    if (t === 'k') {
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nr = r + dr, nc = c + dc;
        if (inPalace(nr, nc, color)) pushIf(sq, nr, nc);
      }
    } else if (t === 'a') {
      for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
        const nr = r + dr, nc = c + dc;
        if (inPalace(nr, nc, color)) pushIf(sq, nr, nc);
      }
    } else if (t === 'b') {
      for (const [dr, dc] of [[-2, -2], [-2, 2], [2, -2], [2, 2]]) {
        const nr = r + dr, nc = c + dc;
        const ownSide = color === 'r' ? nr >= 5 : nr <= 4;
        if (!inBoard(nr, nc) || !ownSide) continue;
        // 塞象眼
        if (b[idx(r + dr / 2, c + dc / 2)]) continue;
        pushIf(sq, nr, nc);
      }
    } else if (t === 'n') {
      const steps = [
        [-2, -1, -1, 0], [-2, 1, -1, 0],
        [2, -1, 1, 0], [2, 1, 1, 0],
        [-1, -2, 0, -1], [1, -2, 0, -1],
        [-1, 2, 0, 1], [1, 2, 0, 1],
      ];
      for (const [dr, dc, lr, lc] of steps) {
        const nr = r + dr, nc = c + dc;
        if (!inBoard(nr, nc)) continue;
        // 蹩马腿
        if (b[idx(r + lr, c + lc)]) continue;
        pushIf(sq, nr, nc);
      }
    } else if (t === 'r') {
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        for (let nr = r + dr, nc = c + dc; inBoard(nr, nc); nr += dr, nc += dc) {
          const to = idx(nr, nc), target = b[to];
          if (!target) { out.push({from: sq, to, piece: p, capture: ''}); continue; }
          if (xqColor(target) === opp) out.push({from: sq, to, piece: p, capture: target});
          break;
        }
      }
    } else if (t === 'c') {
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        let jumped = false;
        for (let nr = r + dr, nc = c + dc; inBoard(nr, nc); nr += dr, nc += dc) {
          const to = idx(nr, nc), target = b[to];
          if (!jumped) {
            if (!target) out.push({from: sq, to, piece: p, capture: ''});
            else jumped = true;
          } else if (target) {
            if (xqColor(target) === opp) out.push({from: sq, to, piece: p, capture: target});
            break;
          }
        }
      }
    } else if (t === 'p') {
      const dir = color === 'r' ? -1 : 1;
      pushIf(sq, r + dir, c);
      const crossed = color === 'r' ? r <= 4 : r >= 5;
      if (crossed) { pushIf(sq, r, c - 1); pushIf(sq, r, c + 1); }
    }
  }
  return out;
}

export function isInCheck(b, color) {
  if (kingsFacing(b)) return true;
  const kSq = findGeneral(b, color);
  if (kSq < 0) return true;
  const opp = color === 'r' ? 'b' : 'r';
  return pseudoMoves(b, opp).some(m => m.to === kSq);
}

function applyRaw(b, m) {
  const next = b.slice();
  next[m.to] = next[m.from];
  next[m.from] = '';
  return next;
}

export function legalXiangqiMoves(b, color) {
  const moves = pseudoMoves(b, color);
  const out = [];
  for (const m of moves) {
    const next = applyRaw(b, m);
    if (!isInCheck(next, color)) out.push(m);
  }
  return out;
}

const VAL = Object.freeze({k: 10000, r: 900, c: 460, n: 420, b: 200, a: 200, p: 100});

function evaluateXiangqi(b, perspective) {
  let score = 0;
  for (let sq = 0; sq < 90; sq++) {
    const p = b[sq];
    if (!p) continue;
    const c = xqColor(p), t = xqType(p);
    const r = Math.floor(sq / 9), col = sq % 9;
    let v = VAL[t] || 0;
    const distCenter = Math.abs(col - 4);
    if (t === 'p') {
      const crossed = c === 'r' ? r <= 4 : r >= 5;
      if (crossed) v += 95 + (4 - distCenter) * 14 + (c === 'r' ? (4 - r) * 10 : (r - 5) * 10);
    } else if (t === 'n') {
      const advance = c === 'r' ? 9 - r : r;
      v += (4 - distCenter) * 12 + Math.min(advance, 7) * 8;
    } else if (t === 'c') {
      if (col === 4) v += 32;
      v += (4 - distCenter) * 6;
    } else if (t === 'r') {
      const advance = c === 'r' ? 9 - r : r;
      v += (4 - distCenter) * 8 + (advance >= 2 && advance <= 7 ? 20 : 0);
    }
    score += c === 'r' ? v : -v;
  }
  return perspective === 'r' ? score : -score;
}

function orderScore(m) {
  let s = 0;
  if (m.capture) s += 10 * (VAL[xqType(m.capture)] || 0) - (VAL[xqType(m.piece)] || 0);
  return s;
}

export function chooseXiangqiMove(b, color = 'b', {hard = true, rand = Math.random, maxMs = hard ? 55 : 18} = {}) {
  const moves = legalXiangqiMoves(b, color);
  if (!moves.length) return null;
  if (moves.length === 1) return moves[0];

  const depth = hard ? 3 : 2;
  const maxNodes = hard ? 4800 : 1400;
  const deadline = Date.now() + Math.max(8, maxMs);
  let nodes = 0, timedOut = false;
  const stop = () => timedOut || nodes >= maxNodes || ((nodes & 63) === 0 && Date.now() >= deadline && (timedOut = true));

  function negamax(board, turn, d, alpha, beta) {
    nodes++;
    if (d <= 0 || stop()) return evaluateXiangqi(board, turn);
    const ms = legalXiangqiMoves(board, turn);
    if (!ms.length) return -(9000 + d * 100);
    ms.sort((a, b2) => orderScore(b2) - orderScore(a));
    const opp = turn === 'r' ? 'b' : 'r';
    let best = -1e9;
    for (const m of ms) {
      const sc = -negamax(applyRaw(board, m), opp, d - 1, -beta, -alpha);
      if (sc > best) best = sc;
      if (sc > alpha) alpha = sc;
      if (alpha >= beta || stop()) break;
    }
    return best;
  }

  moves.sort((a, b2) => orderScore(b2) - orderScore(a));
  const opp = color === 'r' ? 'b' : 'r';
  const scored = [];
  let alpha = -1e9;
  for (const m of moves) {
    if (scored.length > 0 && stop()) break;
    const sc = -negamax(applyRaw(b, m), opp, depth - 1, -1e9, hard ? -alpha : 1e9);
    scored.push({m, sc});
    if (sc > alpha) alpha = sc;
  }
  scored.sort((a, b2) => b2.sc - a.sc);
  const top = scored[0].sc;
  const pool = scored.filter(x => x.sc >= top - (hard ? 8 : 65)).slice(0, hard ? 2 : 5);
  return pool[Math.floor(rand() * pool.length)].m;
}

// Crisp SVG background lines matching the 9×10 intersection grid (each cell = 10×10 units, centers at 5+10*c, 5+10*r)
function boardLinesSVG() {
  const lines = [];
  for (let r = 0; r < 10; r++) lines.push(`<line x1="5" y1="${5 + r * 10}" x2="85" y2="${5 + r * 10}"/>`);
  lines.push('<line x1="5" y1="5" x2="5" y2="95"/>', '<line x1="85" y1="5" x2="85" y2="95"/>');
  for (let c = 1; c < 8; c++) {
    const x = 5 + c * 10;
    lines.push(`<line x1="${x}" y1="5" x2="${x}" y2="45"/>`, `<line x1="${x}" y1="55" x2="${x}" y2="95"/>`);
  }
  // Palace diagonals
  lines.push(
    '<line x1="35" y1="5" x2="55" y2="25"/>', '<line x1="55" y1="5" x2="35" y2="25"/>',
    '<line x1="35" y1="75" x2="55" y2="95"/>', '<line x1="55" y1="75" x2="35" y2="95"/>',
  );
  return `<svg class="xq-lines" viewBox="0 0 90 100" preserveAspectRatio="none" aria-hidden="true">${lines.join('')}<text x="23" y="51.6" class="xq-river">楚 河</text><text x="67" y="51.6" class="xq-river">漢 界</text></svg>`;
}

export function xiangqiMoveLabel(board, mv) {
  const p = board[mv.from];
  const side = xqColor(p) === 'r' ? '红' : '黑';
  const name = xqLabel(p);
  const tr = Math.floor(mv.to / 9) + 1, tc = (mv.to % 9) + 1;
  return mv.capture ? `${side}${name} 吃 ${xqLabel(mv.capture)}` : `${side}${name} → ${tr}行${tc}列`;
}

export default {
  id: 'xiangqi', name: '中国象棋', icon: 'board', art: '🏯',
  accent: '#e64949', accentLight: '#ffeacc', unit: '步', lower: true,
  note: '楚河汉界人机对弈',
  how: '你执红先行，点击己方棋子查看合法落点再点目标格落子；完整支持马蹩脚、象塞眼、炮隔打与飞将规则。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'xq-wrap';
    host.append(root);

    let board, turn, hard = true, moves = 0, picked = -1, lastMove = null, history = [], over = false, thinking = false, statusText = '', timer = 0;
    let replayLog = [], reviewIdx = null, animMove = null;
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    function checkEnd(nextTurn) {
      const ms = legalXiangqiMoves(board, nextTurn);
      if (ms.length) return false;
      over = true; thinking = false;
      const inChk = isInCheck(board, nextTurn);
      if (nextTurn === 'b') {
        statusText = `${inChk ? '绝杀' : '困毙'}！你用 ${moves} 步获胜`;
        render();
        api.over({score: moves, win: true, text: `用 ${moves} 步${inChk ? '将死' : '困毙'}手机！`});
      } else {
        statusText = inChk ? '被绝杀了，再来一局？' : '无子可动被困毙，再来一局？';
        render();
        api.over({score: 0, text: '手机赢下这局，重开一盘反击！'});
      }
      return true;
    }

    function scheduleAI() {
      thinking = true;
      statusText = isInCheck(board, 'b') ? '黑方被将军，手机思考中……' : '手机思考中……';
      render();
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        timer = 0;
        if (over || turn !== 'b') { thinking = false; return; }
        const mv = chooseXiangqiMove(board, 'b', {hard});
        thinking = false;
        if (!mv) { checkEnd('b'); return; }
        const lbl = xiangqiMoveLabel(board, mv);
        board = applyRaw(board, mv);
        lastMove = {from: mv.from, to: mv.to};
        turn = 'r';
        replayLog.push({board: board.slice(), lastMove, turn, label: lbl});
        if (replayLog.length > 200) replayLog.shift();
        reviewIdx = null;
        animMove = !reduced() ? {to: mv.to, cap: !!mv.capture} : null;
        const chk = isInCheck(board, 'r');
        const pan = ((mv.to % 9) / 8) * 2 - 1;
        api.sound(chk ? 'check' : mv.capture ? 'xqCap' : 'xqMove', {pan});
        if (!checkEnd('r')) {
          statusText = chk ? '将军！轮到你（红）应对' : '轮到你（红方）';
          render();
          api.save();
        }
      }, thinkDelay({hard, quick: moves < 2}));
    }

    function playMove(m) {
      history.push({board: board.slice(), moves, lastMove, logLen: replayLog.length});
      if (history.length > 30) history.shift();
      const lbl = xiangqiMoveLabel(board, m);
      board = applyRaw(board, m);
      lastMove = {from: m.from, to: m.to};
      moves++;
      picked = -1;
      turn = 'b';
      replayLog.push({board: board.slice(), lastMove, turn, label: lbl});
      if (replayLog.length > 200) replayLog.shift();
      reviewIdx = null;
      animMove = !reduced() ? {to: m.to, cap: !!m.capture} : null;
      api.score(moves);
      const chk = isInCheck(board, 'b');
      const pan = ((m.to % 9) / 8) * 2 - 1;
      api.sound(chk ? 'check' : m.capture ? 'xqCap' : 'xqMove', {pan});
      if (!checkEnd('b')) {
        api.save();
        scheduleAI();
      }
    }

    function undo() {
      if (thinking || over || !history.length) return;
      const snap = history.pop();
      board = snap.board;
      moves = snap.moves;
      lastMove = snap.lastMove;
      if (typeof snap.logLen === 'number') replayLog.length = Math.max(1, snap.logLen);
      reviewIdx = null;
      animMove = null;
      picked = -1;
      turn = 'r';
      statusText = '已悔棋，轮到你（红方）';
      api.score(moves);
      api.sound('undo');
      render();
      api.save();
    }

    function render() {
      const reviewing = reviewIdx !== null && replayLog[reviewIdx];
      const viewBoard = reviewing ? replayLog[reviewIdx].board : board;
      const viewLast = reviewing ? replayLog[reviewIdx].lastMove : lastMove;
      const viewTurn = reviewing ? replayLog[reviewIdx].turn : turn;
      const mine = !reviewing && !over && !thinking && turn === 'r';
      const allMoves = mine ? legalXiangqiMoves(board, 'r') : [];
      const targets = new Set(picked >= 0 ? allMoves.filter(m => m.from === picked).map(m => m.to) : []);
      const redCheck = isInCheck(viewBoard, 'r') ? findGeneral(viewBoard, 'r') : -1;
      const blkCheck = isInCheck(viewBoard, 'b') ? findGeneral(viewBoard, 'b') : -1;

      const cells = [];
      for (let sq = 0; sq < 90; sq++) {
        const p = viewBoard[sq], isRed = xqColor(p) === 'r';
        const isTarget = targets.has(sq);
        const isLast = !!(viewLast && (sq === viewLast.from || sq === viewLast.to));
        const isCheck = sq === redCheck || sq === blkCheck;
        const isDrop = !reviewing && animMove && animMove.to === sq;
        const enabled = mine && (isTarget || isRed || sq === picked);
        const pieceEl = p ? `<span class="xq-piece is-${isRed ? 'r' : 'b'}${sq === picked ? ' is-picked' : ''}${isCheck ? ' is-check' : ''}${isDrop ? (animMove.cap ? ' is-cap-flash' : ' is-drop') : ''}">${xqLabel(p)}</span>` : '';
        cells.push(`<button type="button" class="xq-cell${isLast ? ' is-last' : ''}${isTarget ? (p ? ' is-cap' : ' is-dot') : ''}" data-sq="${sq}" aria-label="第 ${Math.floor(sq / 9) + 1} 行第 ${sq % 9 + 1} 列${p ? ` ${isRed ? '红' : '黑'}${xqLabel(p)}` : ''}"${enabled ? '' : ' disabled'}>${pieceEl}</button>`);
      }

      const maxIdx = Math.max(0, replayLog.length - 1);
      const reviewBar = reviewing ? `<div class="board-review-bar" role="group" aria-label="象棋复盘控制">
        <button type="button" class="chip-button" data-act="rev-prev" aria-label="上一步"${reviewIdx <= 0 ? ' disabled' : ''}>◀ 上步</button>
        <span class="board-review-pos">${reviewIdx}/${maxIdx} · ${replayLog[reviewIdx].label}</span>
        <button type="button" class="chip-button" data-act="rev-next" aria-label="下一步"${reviewIdx >= maxIdx ? ' disabled' : ''}>下步 ▶</button>
        <button type="button" class="chip-button" data-act="rev-exit">返回</button>
      </div>` : '';

      const checkTag = (redCheck >= 0 || blkCheck >= 0) ? '<span class="board-check-badge">将军！</span>' : '';

      root.innerHTML = `<div class="xq-hud">
        <span class="xq-side${viewTurn === 'r' && !over ? ' is-on' : ''}"><i class="xq-badge is-r">紅</i>你</span>
        <span class="xq-status">${checkTag}${reviewing ? `复盘第 ${reviewIdx}/${maxIdx} 步` : statusText}</span>
        <span class="xq-side${viewTurn === 'b' && !over ? ' is-on' : ''}"><i class="xq-badge is-b">黑</i>手机</span>
      </div>
      ${reviewBar}
      <div class="xq-board${reviewing ? ' is-reviewing' : ''}" role="grid" aria-label="中国象棋棋盘">
        ${boardLinesSVG()}
        <div class="xq-grid">${cells.join('')}</div>
      </div>
      <div class="xq-tools">
        <button type="button" class="chip-button" data-act="undo"${reviewing || thinking || over || !history.length ? ' disabled' : ''}>悔棋</button>
        <button type="button" class="chip-button" data-act="review"${thinking || replayLog.length <= 1 ? ' disabled' : ''}>${reviewing ? '退出复盘' : '复盘'}</button>
        <button type="button" class="chip-button" data-act="diff">${hard ? '高手 AI' : '休闲 AI'}</button>
      </div>`;
      animMove = null;
    }

    root.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'undo') { undo(); return; }
      if (act === 'review') {
        if (thinking || replayLog.length <= 1) return;
        reviewIdx = reviewIdx === null ? Math.max(0, replayLog.length - 2) : null;
        picked = -1;
        api.sound('tap');
        render();
        return;
      }
      if (act === 'rev-prev') {
        if (reviewIdx !== null && reviewIdx > 0) { reviewIdx--; api.sound('tap'); render(); }
        return;
      }
      if (act === 'rev-next') {
        if (reviewIdx !== null && reviewIdx < replayLog.length - 1) { reviewIdx++; api.sound('tap'); render(); }
        return;
      }
      if (act === 'rev-exit') { reviewIdx = null; api.sound('tap'); render(); return; }
      if (act === 'diff') { hard = !hard; api.sound('tap'); statusText = hard ? '已切换为高手 AI' : '已切换为休闲 AI'; render(); api.save(); return; }
      const cell = e.target.closest('[data-sq]');
      if (!cell || cell.disabled || over || thinking || turn !== 'r') return;
      const sq = Number(cell.dataset.sq);
      const all = legalXiangqiMoves(board, 'r');
      if (picked >= 0) {
        if (sq === picked) { picked = -1; render(); return; }
        const mv = all.find(m => m.from === picked && m.to === sq);
        if (mv) { playMove(mv); return; }
      }
      if (board[sq] && xqColor(board[sq]) === 'r') {
        picked = sq;
        api.sound('tap');
        render();
      }
    });

    function reset(restore) {
      win.clearTimeout(timer); timer = 0;
      over = false; thinking = false; picked = -1; history = []; reviewIdx = null; animMove = null;
      if (restore && Array.isArray(saved?.board) && saved.board.length === 90) {
        board = saved.board.slice();
        moves = Number(saved.moves) || 0;
        hard = saved.hard !== false;
        lastMove = saved.lastMove || null;
        turn = 'r';
        replayLog = Array.isArray(saved.replayLog) && saved.replayLog.length
          ? saved.replayLog.slice(-60)
          : [{board: board.slice(), lastMove, turn, label: '已恢复局面'}];
      } else {
        board = createXiangqiBoard();
        moves = 0;
        lastMove = null;
        turn = 'r';
        replayLog = [{board: board.slice(), lastMove: null, turn: 'r', label: '开局'}];
      }
      statusText = isInCheck(board, 'r') ? '将军！轮到你（红方）' : '你执红先行，请走子';
      api.score(moves);
      render();
    }

    reset(true);
    return {
      restart: () => reset(false),
      key(e) {
        if (reviewIdx === null) return false;
        if (e.key === 'ArrowLeft' && reviewIdx > 0) { reviewIdx--; api.sound('tap'); render(); return true; }
        if (e.key === 'ArrowRight' && reviewIdx < replayLog.length - 1) { reviewIdx++; api.sound('tap'); render(); return true; }
        if (e.key === 'Escape') { reviewIdx = null; render(); return true; }
        return false;
      },
      state: () => over ? null : {board, moves, hard, lastMove, replayLog: replayLog.slice(-40)},
      dispose: () => win.clearTimeout(timer),
    };
  },
};

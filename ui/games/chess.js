// 国际象棋: player vs phone AI on a classic 8×8 board. Full rules (castling, en passant, promotion, checkmate,
// stalemate, threefold/50-move/insufficient draws) powered by core/chess.js. Best record = fewest moves to win.
import {thinkDelay} from './kit.js';
import {
  createChessState,
  applyChessMove,
  replayChess,
  legalMoves,
  chessPieceSVG,
  chooseChessMove,
  findKing,
  pieceColor,
  pieceType,
  pieceNameCN,
  sqToAlg,
} from '../../core/chess.js';

const MAT_VAL = Object.freeze({p: 1, n: 3, b: 3, r: 5, q: 9, k: 0});
const PROMO_LABELS = Object.freeze({q: '后', r: '车', b: '象', n: '马'});

function materialAdvantage(board, myColor) {
  let diff = 0;
  for (const p of board) {
    if (!p) continue;
    const v = MAT_VAL[pieceType(p)] || 0;
    diff += pieceColor(p) === myColor ? v : -v;
  }
  return diff;
}

export function chessSnapshotAt(history = [], ply = 0) {
  const n = Math.max(0, Math.min(history.length, Math.floor(ply)));
  return replayChess(history.slice(0, n));
}

export default {
  id: 'chess', name: '国际象棋', icon: 'crown', art: '👑',
  accent: '#b88052', accentLight: '#fff0d1', unit: '步', lower: true,
  note: '完整规则人机对弈',
  how: '点击己方棋子查看可走格，再点目标格落子；支持王车易位、吃过路兵与兵底线升变。可切执白/执黑与休闲/高手难度，赢下步数越少纪录越好。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'ch-game-wrap';
    host.append(root);

    let state, captured, playerColor = 'w', hard = true, picked = -1, promoPending = null;
    let thinking = false, timer = 0, statusText = '';
    let reviewPly = null, animMove = null;
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    const aiColor = () => (playerColor === 'w' ? 'b' : 'w');
    const playerSteps = () => state.history.filter((_, i) => (playerColor === 'w' ? i % 2 === 0 : i % 2 === 1)).length;

    function syncResult() {
      const steps = playerSteps();
      api.score(steps);
      if (!state.winner) return false;
      thinking = false;
      if (state.winner === playerColor) {
        statusText = `将死！你用了 ${steps} 步获胜`;
        render();
        api.over({score: steps, win: true, text: `用 ${steps} 步将死手机！`});
      } else if (state.winner === 'draw') {
        const reason = {stalemate: '逼和', fifty: '50 步规则和棋', repetition: '三次重复局面和棋', insufficient: '子力不足和棋'}[state.reason] || '和棋';
        statusText = `和棋（${reason}）`;
        render();
        api.over({score: 0, text: `${reason}，再来一局分胜负？`});
      } else {
        statusText = '被将死了，再来一局？';
        render();
        api.over({score: 0, text: '手机完成了将杀，要不要复盘再来一局？'});
      }
      return true;
    }

    const moveSound = st => {
      const toSq = st.lastMove?.to;
      const pan = Number.isInteger(toSq) ? ((toSq & 7) / 7) * 2 - 1 : 0;
      if (st.winner === 'w' || st.winner === 'b') { api.sound('checkmate', {win: st.winner === playerColor, pan}); return; }
      if (st.lastMove?.promo) { api.sound('promote', {pan}); return; }
      if (st.lastMove?.castle) { api.sound('castle', {pan}); return; }
      if (st.inCheck) { api.sound('check', {pan}); return; }
      api.sound(st.lastMove?.capture ? 'chessCap' : 'chessMove', {pan});
    };

    function scheduleAI() {
      if (state.winner || state.turn !== aiColor()) return;
      thinking = true;
      statusText = state.inCheck ? '手机被将军，思考应对中……' : '手机思考中……';
      render();
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        timer = 0;
        if (state.winner || state.turn !== aiColor()) { thinking = false; render(); return; }
        const mv = chooseChessMove(state, {level: hard ? 'hard' : 'easy'});
        thinking = false;
        if (!mv) { syncResult(); return; }
        const next = applyChessMove(state, mv);
        if (!next) { render(); return; }
        if (next.lastMove?.capture) captured[aiColor()].push(next.lastMove.capture);
        state = next;
        reviewPly = null;
        animMove = !reduced() && next.lastMove ? {to: next.lastMove.to, cap: !!next.lastMove.capture} : null;
        picked = -1;
        moveSound(state);
        if (!syncResult()) {
          statusText = state.inCheck ? '将军！轮到你应对' : `手机走了 ${state.lastMove.san}，轮到你`;
          render();
          api.save();
        }
      }, thinkDelay({hard, quick: state.history.length < 2 || legalMoves(state).length <= 1}));
    }

    function commitMove(uci) {
      const next = applyChessMove(state, uci);
      if (!next) return;
      if (next.lastMove?.capture) captured[playerColor].push(next.lastMove.capture);
      state = next;
      reviewPly = null;
      animMove = !reduced() && next.lastMove ? {to: next.lastMove.to, cap: !!next.lastMove.capture} : null;
      picked = -1;
      promoPending = null;
      moveSound(state);
      if (!syncResult()) {
        api.save();
        scheduleAI();
      }
    }

    function undo() {
      if (thinking || state.winner || !state.history.length) return;
      win.clearTimeout(timer); timer = 0;
      const hist = state.history.slice();
      // Undo back to player's turn (typically 2 plies if AI already replied, or 1 if player moved last)
      if (hist.length >= 2 && state.turn === playerColor) hist.splice(-2, 2);
      else hist.pop();
      const rep = replayChess(hist);
      state = rep.state;
      captured = rep.captured;
      reviewPly = null;
      animMove = null;
      picked = -1;
      promoPending = null;
      api.score(playerSteps());
      statusText = state.turn === playerColor ? '已悔棋，轮到你' : '已悔棋';
      api.sound('undo');
      render();
      api.save();
      if (state.turn === aiColor() && !state.winner) scheduleAI();
    }

    function render() {
      const reviewing = reviewPly !== null;
      const snap = reviewing ? chessSnapshotAt(state.history, reviewPly) : {state, captured};
      const view = snap.state;
      const viewCaps = snap.captured;
      const flipped = playerColor === 'b';
      const mine = !reviewing && !state.winner && state.turn === playerColor && !thinking && !promoPending;
      const allMoves = mine ? legalMoves(state) : [];
      const targets = new Set(picked >= 0 ? allMoves.filter(m => m.from === picked).map(m => m.to) : []);
      const checkedKing = view.inCheck ? findKing(view.board, view.turn) : -1;
      const adv = materialAdvantage(view.board, playerColor);
      const myCaps = viewCaps[playerColor].map(p => `<span class="ch-cap-mini">${chessPieceSVG(p)}</span>`).join('');
      const aiCaps = viewCaps[aiColor()].map(p => `<span class="ch-cap-mini">${chessPieceSVG(p)}</span>`).join('');

      const squares = [];
      for (let vr = 0; vr < 8; vr++) for (let vc = 0; vc < 8; vc++) {
        const r = flipped ? 7 - vr : vr, c = flipped ? 7 - vc : vc, sq = (r << 3) | c;
        const p = view.board[sq];
        const isTarget = targets.has(sq);
        const isOwn = !!p && pieceColor(p) === playerColor;
        const isLast = !!(view.lastMove && (sq === view.lastMove.from || sq === view.lastMove.to));
        const isDrop = !reviewing && animMove && animMove.to === sq;
        const rankLbl = vc === 0 ? `<i class="ch-r" aria-hidden="true">${8 - r}</i>` : '';
        const fileLbl = vr === 7 ? `<i class="ch-f" aria-hidden="true">${'abcdefgh'[c]}</i>` : '';
        const enabled = mine && (isTarget || isOwn || sq === picked);
        const label = `${sqToAlg(sq)}${p ? ` ${pieceColor(p) === 'w' ? '白' : '黑'}${pieceNameCN(p)}` : ''}`;
        squares.push(`<button type="button" class="ch-cell${isDrop ? (animMove.cap ? ' is-cap-flash' : ' is-drop') : ''}" data-sq="${sq}" data-tone="${(r + c) & 1 ? 'd' : 'l'}"${sq === picked ? ' data-picked' : ''}${isTarget ? (p ? ' data-target="cap"' : ' data-target="move"') : ''}${isLast ? ' data-last' : ''}${sq === checkedKing ? ' data-check' : ''} aria-label="${label}"${enabled ? '' : ' disabled'}>${rankLbl}${fileLbl}${p ? chessPieceSVG(p) : ''}</button>`);
      }

      const promoBar = !reviewing && promoPending ? `<div class="ch-promo-bar" role="group" aria-label="选择兵升变棋子"><span>升变为</span>${promoPending.map(mv => {
        const p = playerColor === 'w' ? mv.promo.toUpperCase() : mv.promo;
        return `<button type="button" class="ch-promo-opt" data-promo="${mv.uci}">${chessPieceSVG(p)}<em>${PROMO_LABELS[mv.promo]}</em></button>`;
      }).join('')}<button type="button" class="chip-button" data-act="cancel-promo">取消</button></div>` : '';

      const totalPlies = state.history.length;
      const reviewBar = reviewing ? `<div class="board-review-bar" role="group" aria-label="对局复盘控制">
        <button type="button" class="chip-button" data-act="rev-prev" aria-label="上一步"${reviewPly <= 0 ? ' disabled' : ''}>◀ 上步</button>
        <span class="board-review-pos">${reviewPly}/${totalPlies}${view.lastMove?.san ? ` · ${view.lastMove.san}` : ' · 开局'}</span>
        <button type="button" class="chip-button" data-act="rev-next" aria-label="下一步"${reviewPly >= totalPlies ? ' disabled' : ''}>下步 ▶</button>
        <button type="button" class="chip-button" data-act="rev-exit">返回</button>
      </div>` : '';

      const checkTag = view.inCheck ? '<span class="board-check-badge">将军！</span>' : '';

      root.innerHTML = `<div class="ch-top">
        <div class="ch-side-row">
          <span class="ch-side-pill${view.turn === aiColor() && !view.winner ? ' is-turn' : ''}"><strong>手机（${aiColor() === 'w' ? '白' : '黑'}）</strong><span class="ch-caps">${aiCaps || '<em>—</em>'}</span>${adv < 0 ? `<b class="ch-adv">+${-adv}</b>` : ''}</span>
          <span class="ch-side-pill${view.turn === playerColor && !view.winner ? ' is-turn' : ''}"><strong>你（${playerColor === 'w' ? '白' : '黑'}）</strong><span class="ch-caps">${myCaps || '<em>—</em>'}</span>${adv > 0 ? `<b class="ch-adv">+${adv}</b>` : ''}</span>
        </div>
        <div class="ch-status">${checkTag}${reviewing ? `正在复盘第 ${reviewPly} / ${totalPlies} 步` : (statusText || (state.turn === playerColor ? '轮到你走子' : '手机思考中……'))}</div>
      </div>
      ${reviewBar}
      ${promoBar}
      <div class="ch-board${reviewing ? ' is-reviewing' : ''}" role="grid" aria-label="国际象棋棋盘">${squares.join('')}</div>
      <div class="ch-tools">
        <button type="button" class="chip-button" data-act="undo"${reviewing || thinking || state.winner || !totalPlies ? ' disabled' : ''}>悔棋</button>
        <button type="button" class="chip-button" data-act="review"${thinking || !totalPlies ? ' disabled' : ''}>${reviewing ? '退出复盘' : '复盘'}</button>
        <button type="button" class="chip-button" data-act="side">改执${playerColor === 'w' ? '黑' : '白'}</button>
        <button type="button" class="chip-button" data-act="diff">${hard ? '高手 AI' : '休闲 AI'}</button>
      </div>`;
      animMove = null;
    }

    root.addEventListener('click', e => {
      const promoBtn = e.target.closest('[data-promo]');
      if (promoBtn) { commitMove(promoBtn.dataset.promo); return; }

      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'cancel-promo') { promoPending = null; picked = -1; render(); return; }
      if (act === 'undo') { undo(); return; }
      if (act === 'review') {
        if (!state.history.length || thinking) return;
        reviewPly = reviewPly === null ? Math.max(0, state.history.length - 1) : null;
        picked = -1;
        api.sound('tap');
        render();
        return;
      }
      if (act === 'rev-prev') {
        if (reviewPly !== null && reviewPly > 0) { reviewPly--; api.sound('tap'); render(); }
        return;
      }
      if (act === 'rev-next') {
        if (reviewPly !== null && reviewPly < state.history.length) { reviewPly++; api.sound('tap'); render(); }
        return;
      }
      if (act === 'rev-exit') { reviewPly = null; api.sound('tap'); render(); return; }
      if (act === 'diff') {
        hard = !hard;
        api.sound('select');
        statusText = hard ? '已切换为高手 AI' : '已切换为休闲 AI';
        render();
        api.save();
        return;
      }
      if (act === 'side') {
        playerColor = playerColor === 'w' ? 'b' : 'w';
        reset(false);
        return;
      }

      const sqBtn = e.target.closest('[data-sq]');
      if (!sqBtn || sqBtn.disabled || thinking || state.winner || state.turn !== playerColor) return;
      const sq = Number(sqBtn.dataset.sq);
      const moves = legalMoves(state);
      if (picked >= 0) {
        if (sq === picked) { picked = -1; render(); return; }
        const cands = moves.filter(m => m.from === picked && m.to === sq);
        if (cands.length === 1) { commitMove(cands[0].uci); return; }
        if (cands.length > 1) { promoPending = cands; api.sound('select'); render(); return; }
      }
      if (state.board[sq] && pieceColor(state.board[sq]) === playerColor) {
        picked = sq;
        api.sound('select');
        render();
      }
    });

    function reset(restore) {
      win.clearTimeout(timer); timer = 0;
      thinking = false; picked = -1; promoPending = null; reviewPly = null; animMove = null;
      if (restore && Array.isArray(saved?.history)) {
        playerColor = saved.playerColor === 'b' ? 'b' : 'w';
        hard = saved.hard !== false;
        const rep = replayChess(saved.history);
        state = rep.state;
        captured = rep.captured;
      } else {
        state = createChessState();
        captured = {w: [], b: []};
      }
      api.score(playerSteps());
      statusText = state.inCheck ? '将军！轮到你' : (state.turn === playerColor ? `你执${playerColor === 'w' ? '白先' : '黑'}，轮到你走子` : '手机先手，思考中……');
      render();
      if (!state.winner && state.turn === aiColor()) scheduleAI();
    }

    reset(true);
    return {
      restart: () => reset(false),
      key(e) {
        if (reviewPly === null) return false;
        if (e.key === 'ArrowLeft' && reviewPly > 0) { reviewPly--; api.sound('tap'); render(); return true; }
        if (e.key === 'ArrowRight' && reviewPly < state.history.length) { reviewPly++; api.sound('tap'); render(); return true; }
        if (e.key === 'Escape') { reviewPly = null; render(); return true; }
        return false;
      },
      state: () => state.winner ? null : {history: state.history, playerColor, hard},
      dispose: () => win.clearTimeout(timer),
    };
  },
};

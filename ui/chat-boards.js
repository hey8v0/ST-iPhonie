// Pure HTML renderers for chat board games (chess, connect4, hex, quoridor, mastermind, reversi, ttt, infinitettt)
// and group game cards (vote, truth, chain), extracted from ui/chat.js to keep view logic modular.
import {esc, btn} from './common.js';
import {icon} from './icons.js';
import {CHAIN_MODES} from '../core/chats.js';
import {BOARDS, BOARD_TYPES, cellsOf, cellName, chessStateOf, CHAT_MM_COLORS, quoridorStateOf, quoridorLegalMoves, quoridorCanWall} from '../core/board.js';
import {legalMoves as chessLegalMoves, chessPieceSVG, pieceColor, sqToAlg, findKing, pieceNameCN} from '../core/chess.js';

export function boardIconName(type) {
  if (type === 'chess') return 'crown';
  if (type === 'ttt' || type === 'infinitettt') return 'grid';
  if (type === 'mastermind') return 'arcmastermind';
  if (type === 'quoridor') return 'arcquoridor';
  if (type === 'hex') return 'archex';
  return 'board';
}

export function boardShortState(g) {
  if (g.winner === 'draw') return '平局';
  if (g.resigned) return g.resigned === 'me' ? '你认输' : '对方认输';
  if (g.winner) return g.winner === 'me' ? '你赢了' : '对方赢';
  if (g.type === 'mastermind') return g.first === 'me' ? `猜 ${g.moves.length}/7` : `TA猜 ${g.moves.length}/7`;
  if (g.turn === 'me') return g.inCheck ? '被将军' : '轮到你';
  return '在想…';
}

export function renderGameCard(m, {dock = false, threadId, dockBoard, typing, name, chessPick, quoridorTool, mmDrafts}) {
  const g = m.game, mid = `data-mid="${esc(m.id)}"`;
  // 小游戏对战 (0.9.35+): the board; the user's cells/pieces can be tapped on the user's turn.
  if (BOARD_TYPES.includes(g.type)) {
    const isDockedHere = !dock && dockBoard.open && dockBoard.thread === threadId && dockBoard.mid === m.id;
    const mine = g.open && g.turn === 'me' && !typing;
    if (isDockedHere) {
      const sub = g.type === 'chess' && g.lastMove?.san ? `上步 ${g.lastMove.san}` : g.type === 'reversi' && g.counts ? `你 ${g.counts.me} : ${g.counts.them} ${name(g.them)}` : boardShortState(g);
      return `<div class="cg-card game-board-docked" data-board="${esc(g.type)}"><span class="game-kind">${icon(boardIconName(g.type))}<span>${esc(BOARDS[g.type].name)}</span><em class="board-meta">${esc(sub)}</em></span><span class="cg-foot"><span>已在顶部展开对弈</span>${btn('board-dock-close', '收起回这里', 'text-button', mid)}</span></div>`;
    }
    if (g.type === 'chess') {
      const st = chessStateOf(g), myColor = g.first === 'me' ? 'w' : 'b', flipped = myColor === 'b';
      const allMoves = mine ? chessLegalMoves(st) : [];
      const pickedFrom = mine && chessPick?.mid === m.id ? chessPick.from : -1;
      const targets = new Set(pickedFrom >= 0 ? allMoves.filter(mv => mv.from === pickedFrom).map(mv => mv.to) : []);
      const checkedKing = st.inCheck ? findKing(st.board, st.turn) : -1;
      const sideTag = myColor === 'w' ? '你执白' : '你执黑';
      const state = g.winner === 'draw' ? (g.reason === 'stalemate' ? '逼和平局' : '平局')
        : g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了`
        : g.winner ? (g.winner === 'me' ? (g.reason === 'checkmate' ? '将死 · 你赢了' : '你赢了') : (g.reason === 'checkmate' ? `将死 · ${name(g.winner)}赢了` : `${name(g.winner)}赢了`))
        : g.turn === 'me' ? (g.inCheck ? '被将军 · 轮到你' : `${sideTag} · 轮到你`)
        : `${name(g.them)}在想……`;
      const squares = [];
      for (let vr = 0; vr < 8; vr++) for (let vc = 0; vc < 8; vc++) {
        const r = flipped ? 7 - vr : vr, c = flipped ? 7 - vc : vc, sq = (r << 3) | c;
        const p = st.board[sq], isTarget = targets.has(sq), isOwn = !!p && pieceColor(p) === myColor;
        const isLast = !!(g.lastMove && (sq === g.lastMove.from || sq === g.lastMove.to));
        const rankLbl = vc === 0 ? `<i class="ch-r" aria-hidden="true">${8 - r}</i>` : '';
        const fileLbl = vr === 7 ? `<i class="ch-f" aria-hidden="true">${'abcdefgh'[c]}</i>` : '';
        const enabled = mine && (isTarget || isOwn || sq === pickedFrom);
        const label = `${sqToAlg(sq)}${p ? ` ${pieceColor(p) === 'w' ? '白' : '黑'}${pieceNameCN(p)}` : ''}`;
        squares.push(`<button type="button" class="board-cell ch-sq" data-action="chess-sq" ${mid} data-sq="${sq}" data-tone="${(r + c) & 1 ? 'd' : 'l'}"${sq === pickedFrom ? ' data-picked' : ''}${isTarget ? (p ? ' data-target="cap"' : ' data-target="move"') : ''}${isLast ? ' data-last' : ''}${sq === checkedKing ? ' data-check' : ''} aria-label="${esc(label)}"${enabled ? '' : ' disabled'}>${rankLbl}${fileLbl}${p ? chessPieceSVG(p) : ''}</button>`);
      }
      return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="chess">${dock ? '' : `<span class="game-kind">${icon('crown')}国际象棋<em class="board-meta">${g.lastMove?.san ? esc(`上步 ${g.lastMove.san}`) : esc(sideTag)}</em></span>`}`
        + `<div class="board-grid" style="--n:8" role="group" aria-label="国际象棋棋盘">${squares.join('')}</div>`
        + `<span class="cg-foot"><span>${esc(state)}${dock && g.lastMove?.san ? ` · ${esc(g.lastMove.san)}` : ''}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
    }
    if (g.type === 'connect4') {
      const cells = cellsOf(g), last = g.moves.at(-1)?.at, line = new Set(g.line || []), legalCols = new Set(g.legalCols || []);
      const mark = who => who === g.first ? 'x' : 'o';
      const state = g.winner === 'draw' ? '平局' : g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? '轮到你落子' : `${name(g.them)}在想……`;
      const gridHTML = cells.map((who, i) => {
        const c = i % 7, canDrop = mine && legalCols.has(c);
        return `<button type="button" class="board-cell c4-sq" data-action="c4-col" ${mid} data-col="${c}"${who ? ` data-mark="${mark(who)}"` : ''}${i === last ? ' data-last' : ''}${line.has(i) ? ' data-win' : ''} aria-label="第 ${c + 1} 列${who ? ' ' + esc(who === 'me' ? '你的子' : name(who) + '的子') : ''}"${canDrop ? '' : ' disabled'}></button>`;
      }).join('');
      return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="connect4">${dock ? '' : `<span class="game-kind">${icon('board')}四子棋<em class="board-meta">${g.first === 'me' ? '你执红先手' : '你执黄后手'}</em></span>`}`
        + `<div class="board-grid c4-chat-grid" role="group" aria-label="四子棋棋盘">${gridHTML}</div>`
        + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
    }
    if (g.type === 'hex') {
      const n = BOARDS.hex.size, cells = cellsOf(g), last = g.moves.at(-1)?.at, line = new Set(g.line || []);
      const state = g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? (g.first === 'me' ? '轮到你（红·上下）' : '轮到你（蓝·左右）') : `${name(g.them)}在想……`;
      const R = 16, W_H = Math.sqrt(3) * R, H_S = 1.5 * R, px = 20, py = 18;
      const pos = (r, c) => ({x: px + (c + r * 0.5) * W_H + W_H / 2, y: py + r * H_S + R});
      const vbW = Math.ceil(px * 2 + (n + (n - 1) * 0.5) * W_H), vbH = Math.ceil(py * 2 + (n - 1) * H_S + R * 2);
      const poly = (cx, cy, rad) => Array.from({length: 6}, (_, k) => {
        const a = (Math.PI / 180) * (60 * k - 30);
        return `${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`;
      }).join(' ');
      const tl = pos(0, 0), tr = pos(0, n - 1), bl = pos(n - 1, 0), br = pos(n - 1, n - 1);
      const parts = [
        `<line x1="${(tl.x - R * 0.7).toFixed(1)}" y1="${(tl.y - R * 1.15).toFixed(1)}" x2="${(tr.x + R * 0.5).toFixed(1)}" y2="${(tr.y - R * 1.15).toFixed(1)}" class="chx-edge-r"/>`,
        `<line x1="${(bl.x - R * 0.5).toFixed(1)}" y1="${(bl.y + R * 1.15).toFixed(1)}" x2="${(br.x + R * 0.7).toFixed(1)}" y2="${(br.y + R * 1.15).toFixed(1)}" class="chx-edge-r"/>`,
        `<line x1="${(tl.x - R * 1.1).toFixed(1)}" y1="${(tl.y - R * 0.4).toFixed(1)}" x2="${(bl.x - R * 1.1).toFixed(1)}" y2="${(bl.y + R * 0.5).toFixed(1)}" class="chx-edge-b"/>`,
        `<line x1="${(tr.x + R * 1.1).toFixed(1)}" y1="${(tr.y - R * 0.5).toFixed(1)}" x2="${(br.x + R * 1.1).toFixed(1)}" y2="${(br.y + R * 0.4).toFixed(1)}" class="chx-edge-b"/>`,
      ];
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        const i = r * n + c, who = cells[i], {x, y} = pos(r, c);
        const canTap = mine && !who, isWin = line.has(i);
        parts.push(`<polygon points="${poly(x, y, R - 1.1)}" class="chx-cell${canTap ? ' is-open' : ''}${isWin ? ' is-win' : ''}"${canTap ? ` data-action="board-cell" ${mid} data-at="${i}"` : ''} role="button" aria-label="${cellName(i, n)}"/>`);
        if (who) {
          const pCls = who === g.first ? 'is-r' : 'is-b';
          parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(R * 0.56).toFixed(1)}" class="chx-stone ${pCls}${isWin ? ' is-win' : ''}"/>`);
          if (i === last) parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" class="chx-last"/>`);
        }
      }
      return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="hex">${dock ? '' : `<span class="game-kind">${icon('archex')}蜂巢连棋<em class="board-meta">${g.first === 'me' ? '红·上下' : '蓝·左右'}</em></span>`}`
        + `<div class="board-grid chx-wrap"><svg class="chx-svg" viewBox="0 0 ${vbW} ${vbH}" role="group" aria-label="蜂巢连棋棋盘">${parts.join('')}</svg></div>`
        + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
    }
    if (g.type === 'quoridor') {
      const st = g.qState || quoridorStateOf(g), n = st.size;
      const mySide = g.first === 'me' ? 1 : 2, myWalls = mySide === 1 ? st.p1.walls : st.p2.walls;
      const legal = mine ? quoridorLegalMoves(st, mySide) : [];
      const legalSet = new Set(legal.map(x => `${x.r},${x.c}`));
      const state = g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? (mySide === 1 ? '轮到你（向上冲线）' : '轮到你（向下冲线）') : `${name(g.them)}在想……`;
      const CELL = 32, GAP = 8, PAD = 10, STEP = CELL + GAP, W = PAD * 2 + n * CELL + (n - 1) * GAP;
      const parts = [
        `<rect x="${PAD}" y="2" width="${W - PAD * 2}" height="5" rx="2.5" class="cqr-g1"/>`,
        `<rect x="${PAD}" y="${W - 7}" width="${W - PAD * 2}" height="5" rx="2.5" class="cqr-g2"/>`,
      ];
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        const x = PAD + c * STEP, y = PAD + r * STEP;
        const isLeg = mine && quoridorTool === 'move' && legalSet.has(`${r},${c}`);
        const act = cellName(r * n + c, n);
        parts.push(`<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="5" class="cqr-cell${r === 0 ? ' is-g1' : r === n - 1 ? ' is-g2' : ''}${isLeg ? ' is-leg' : ''}"${isLeg ? ` data-action="qr-act" ${mid} data-act="${act}"` : ''}/>`);
        if (isLeg) parts.push(`<circle cx="${x + CELL / 2}" cy="${y + CELL / 2}" r="5.5" class="cqr-dot"/>`);
      }
      for (const w of st.walls) {
        const [o, rc] = w.split(':'), [wr, wc] = rc.split(',').map(Number);
        if (o === 'H') parts.push(`<rect x="${PAD + wc * STEP}" y="${PAD + wr * STEP + CELL + 1}" width="${CELL * 2 + GAP}" height="${GAP - 2}" rx="3" class="cqr-wall"/>`);
        else parts.push(`<rect x="${PAD + wc * STEP + CELL + 1}" y="${PAD + wr * STEP}" width="${GAP - 2}" height="${CELL * 2 + GAP}" rx="3" class="cqr-wall"/>`);
      }
      if (mine && (quoridorTool === 'H' || quoridorTool === 'V') && myWalls > 0) {
        for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
          if (!quoridorCanWall(st, quoridorTool, r, c, mySide)) continue;
          const cx = PAD + c * STEP + CELL + GAP / 2, cy = PAD + r * STEP + CELL + GAP / 2;
          const act = `${quoridorTool}:${'ABCDEFG'[r]}${c + 1}`;
          parts.push(`<circle cx="${cx}" cy="${cy}" r="11" class="cqr-jhit" data-action="qr-act" ${mid} data-act="${act}"/>`);
          parts.push(`<circle cx="${cx}" cy="${cy}" r="3.6" class="cqr-jdot"/>`);
        }
      }
      const p1x = PAD + st.p1.c * STEP + CELL / 2, p1y = PAD + st.p1.r * STEP + CELL / 2;
      const p2x = PAD + st.p2.c * STEP + CELL / 2, p2y = PAD + st.p2.r * STEP + CELL / 2;
      parts.push(`<circle cx="${p2x}" cy="${p2y}" r="11" class="cqr-p2"/>`);
      parts.push(`<circle cx="${p1x}" cy="${p1y}" r="11" class="cqr-p1"/>`);
      const toolBar = mine
        ? `<div class="cqr-tools"><button type="button" data-action="qr-tool" data-tool="move" aria-pressed="${quoridorTool === 'move'}">走子</button><button type="button" data-action="qr-tool" data-tool="H" aria-pressed="${quoridorTool === 'H'}"${myWalls <= 0 ? ' disabled' : ''}>横墙(${myWalls})</button><button type="button" data-action="qr-tool" data-tool="V" aria-pressed="${quoridorTool === 'V'}"${myWalls <= 0 ? ' disabled' : ''}>竖墙</button></div>`
        : '';
      return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="quoridor">${dock ? '' : `<span class="game-kind">${icon('arcquoridor')}步步为营<em class="board-meta">墙 ${st.p1.walls}:${st.p2.walls}</em></span>`}`
        + `<div class="board-grid cqr-wrap"><svg class="cqr-svg" viewBox="0 0 ${W} ${W}" role="group" aria-label="步步为营 7×7 棋盘">${parts.join('')}</svg></div>${toolBar}`
        + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
    }
    if (g.type === 'mastermind') {
      const meGuessing = g.first === 'me';
      const showSecret = !g.open || !meGuessing;
      const draft = mmDrafts.get(m.id) || [-1, -1, -1, -1];
      const peg = (cid, {secretHidden = false, pos = -1} = {}) => {
        const col = cid >= 0 ? CHAT_MM_COLORS[cid] : null;
        const st = col ? ` style="--cmm-c:${col.hex};--cmm-g:${col.glow}"` : '';
        const inner = secretHidden ? '?' : col ? col.sym : '';
        if (pos >= 0) return `<button type="button" class="cmm-peg${col ? ' is-lit' : ''}" data-action="cmm-slot" ${mid} data-pos="${pos}"${st}>${inner}</button>`;
        return `<span class="cmm-peg${col ? ' is-lit' : ''}${secretHidden ? ' is-sec' : ''}"${st}>${inner}</span>`;
      };
      const clues = (ex, mi) => `<span class="cmm-clues">${Array.from({length: 4}, (_, k) => `<i class="${k < ex ? 'is-ex' : k < ex + mi ? 'is-mi' : ''}"></i>`).join('')}</span>`;
      const secRow = `<div class="cmm-sec"><span>${showSecret ? (meGuessing ? '密码揭晓' : '你的密码') : `${esc(name(g.them))}藏着`}</span><div class="cmm-pegs">${Array.from({length: 4}, (_, k) => peg(showSecret ? g.secret[k] : -1, {secretHidden: !showSecret})).join('')}</div></div>`;
      const rows = [];
      for (let r = 0; r < 7; r++) {
        const past = g.moves[r];
        const isCur = mine && meGuessing && r === g.moves.length;
        const pHtml = Array.from({length: 4}, (_, c) => past ? peg(past.code[c]) : isCur ? peg(draft[c], {pos: c}) : peg(-1)).join('');
        rows.push(`<div class="cmm-row${isCur ? ' is-cur' : ''}"><div class="cmm-pegs">${pHtml}</div>${past ? clues(past.exact, past.misplaced) : clues(0, 0)}</div>`);
      }
      const palette = mine && meGuessing
        ? `<div class="cmm-pal">${CHAT_MM_COLORS.map(c => `<button type="button" class="cmm-sw${draft.includes(c.id) ? ' is-used' : ''}" data-action="cmm-pick" ${mid} data-col="${c.id}" style="--cmm-c:${c.hex};--cmm-g:${c.glow}">${c.name}</button>`).join('')}<button type="button" class="cmm-sw cmm-clr" data-action="cmm-clear" ${mid}>清</button><button type="button" class="cmm-go" data-action="cmm-submit" ${mid}${draft.every(v => v >= 0) ? '' : ' disabled'}>确认</button></div>`
        : '';
      const state = g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了`
        : g.winner ? (g.winner === 'me' ? (meGuessing ? `你 ${g.moves.length} 步破译了！` : `你守住了密码！`) : (meGuessing ? `${name(g.them)}守住了密码` : `${name(g.them)} ${g.moves.length} 步破译了！`))
        : meGuessing ? (dock ? `第 ${g.moves.length + 1}/7 次 · 绿=全对 白=位错` : `第 ${g.moves.length + 1}/7 次`) : `等 ${name(g.them)} 破译 (${g.moves.length}/7)`;
      const askBtn = g.open && !meGuessing && !typing ? btn('cmm-ask', '让TA猜', 'text-button', mid) : '';
      return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="mastermind">${dock ? '' : `<span class="game-kind">${icon('arcmastermind')}超级密码机<em class="board-meta">${g.moves.length}/7</em></span>`}`
        + `<div class="cmm-body">${secRow}<div class="cmm-rows">${rows.join('')}</div>${palette}</div>`
        + `<span class="cg-foot"><span>${esc(state)}</span><span class="cg-foot-acts">${askBtn}${!dock && g.open ? btn('board-dock-open', '置顶玩', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
    }
    const size = BOARDS[g.type].size, cells = cellsOf(g), last = g.moves.at(-1)?.at, line = new Set(g.line || []), mark = who => who === g.first ? 'x' : 'o';
    const legalSet = g.type === 'reversi' ? new Set(g.legal || []) : null;
    const fadingSet = g.type === 'infinitettt' && g.fading ? new Set([g.fading.me, g.fading[g.them]].filter(x => x >= 0)) : null;
    const state = g.winner === 'draw' ? '平局' : g.resigned ? `${g.resigned === 'me' ? '你' : name(g.resigned)}认输了` : g.winner ? (g.winner === 'me' ? '你赢了' : `${name(g.winner)}赢了`) : g.turn === 'me' ? '轮到你了' : `${name(g.them)}在想……`;
    const meta = g.type === 'reversi' && g.counts ? `你 ${g.counts.me} : ${g.counts.them} ${name(g.them)}` : g.type === 'infinitettt' ? '每人限3子' : '';
    return `<div class="cg-card game-board${dock ? ' is-docked' : ''}" data-board="${esc(g.type)}">${dock ? '' : `<span class="game-kind">${icon(boardIconName(g.type))}${BOARDS[g.type].name}${meta ? `<em class="board-meta">${esc(meta)}</em>` : ''}</span>`}`
      + `<div class="board-grid" style="--n:${size}" role="group" aria-label="${BOARDS[g.type].name}的棋盘">${cells.map((who, i) => {
        const canTap = mine && (legalSet ? legalSet.has(i) : !who);
        const fading = fadingSet?.has(i);
        return `<button type="button" class="board-cell" data-action="board-cell" ${mid} data-at="${i}"${who ? ` data-mark="${mark(who)}"` : ''}${legalSet && canTap ? ' data-legal' : ''}${fading ? ' data-fading' : ''}${i === last ? ' data-last' : ''}${line.has(i) ? ' data-win' : ''} aria-label="${cellName(i, size)}${who ? ' ' + esc(who === 'me' ? '你的' : name(who) + '的') : ''}${fading ? ' 将消' : ''}"${canTap ? '' : ' disabled'}>${fading ? '<em class="ittt-tag">将消</em>' : ''}</button>`;
      }).join('')}</div>`
      + `<span class="cg-foot"><span>${esc(state)}${dock && meta ? ` · ${esc(meta)}` : ''}</span><span class="cg-foot-acts">${!dock && g.open ? btn('board-dock-open', '置顶下棋', 'text-button', mid) : ''}${g.open ? btn('board-resign', '认输', 'text-button', mid) : btn('board-again', '再来一局', 'text-button', mid)}</span></span></div>`;
  }
  if (g.type === 'vote') {
    const total = g.votes.length, mine = g.votes.find(x => x.from === 'me')?.option;
    return `<div class="cg-card game-vote"><span class="game-kind">${icon('vote')}投票</span><strong class="cg-title">${esc(g.question)}</strong><div class="vote-opts">${g.options.map((o, i) => {
      const who = g.votes.filter(x => x.option === i), pct = total ? Math.round(who.length / total * 100) : 0;
      return `<button type="button" class="vote-opt" data-action="game-vote" ${mid} data-i="${i}" aria-pressed="${mine === i}"${g.open ? '' : ' disabled'} title="${esc(who.map(x => name(x.from) + (x.why ? '：' + x.why : '')).join('\n'))}"><i style="width:${pct}%"></i><span>${esc(o)}</span><small>${who.length} 票</small>${who.length ? `<em>${esc(who.map(x => name(x.from)).join('、'))}</em>` : ''}</button>`;
    }).join('')}</div><span class="cg-foot">${total} 人投了${g.open ? '' : ' · 投票结束了'}${g.open ? btn('game-end', '结束投票', 'text-button', mid) : ''}</span></div>`;
  }
  if (g.type === 'truth') {
    // Just started (by its time, so the very first drawing of it already turns): the wheel turns once.
    const turning = m.from === 'me' && Date.now() - (m.at || 0) < 1500, pool = g.pool.slice(0, 10);
    return `<div class="cg-card game-truth${turning ? ' spinning' : ''}"><span class="game-kind">${icon('dice')}真心话大冒险</span><span class="truth-wheel" aria-hidden="true" style="--n:${pool.length}">${pool.map((n, i) => `<i style="--i:${i}"${n === g.target ? ' class="hit"' : ''}>${esc(name(n).slice(0, 1))}</i>`).join('')}</span>`
      + `<strong class="cg-title">转到了 ${esc(g.target === 'me' ? '你' : name(g.target))}${g.choice ? `：${g.choice}` : ''}</strong>`
      + (g.target === 'me' && !g.choice ? `<span class="game-acts">${btn('game-choice', '真心话', 'chip-button', `${mid} data-choice="真心话"`)}${btn('game-choice', '大冒险', 'chip-button', `${mid} data-choice="大冒险"`)}</span>` : '')
      + `<span class="cg-foot">${btn('game-again', '再转一次', 'text-button', mid)}</span></div>`;
  }
  const shownEntries = g.entries.slice(-10), cut = g.entries.length - shownEntries.length;
  return `<div class="cg-card game-chain"><span class="game-kind">${icon('chain')}${CHAIN_MODES[g.mode]}</span>${cut ? `<small class="chain-more">前面还有 ${cut} 句</small>` : ''}<ol class="chain-list">${shownEntries.map(e => `<li><b>${esc(name(e.from))}</b><span>${esc(e.text)}</span></li>`).join('')}</ol>`
    + (g.loser ? `<span class="cg-foot">${esc(g.loser === 'me' ? '你' : name(g.loser))}认输了</span>` : '')
    + (g.open ? `<span class="game-acts">${btn('game-chain', '接一句', 'chip-button', mid)}${btn('game-end', '结束', 'text-button', mid)}</span>` : g.loser ? '' : '<span class="cg-foot">接龙结束了</span>') + '</div>';
}

// 步步为营 (Quoridor — 9×9 Wall-Maze Strategic Duel):
// Race your pawn to the opposite edge while placing 2-cell wooden walls to detour your rival!
// Supports 休闲 AI, 高手 AI, and 双人同屏 (Pass-and-play).
// Implements authentic face-to-face jump & wall-blocked diagonal sidestep,
// strict BFS reachability validation (neither player may ever be sealed off),
// and a BFS shortest-path + max wall-delta AI.

import {thinkDelay} from './kit.js';

export const Q_SIZE = 9;

export function createQuoridorState(size = Q_SIZE, wallsPerSide = 10) {
  const mid = Math.floor(size / 2);
  return {
    size,
    p1: {r: size - 1, c: mid, walls: wallsPerSide}, // Player 1 (红金) aims for r = 0
    p2: {r: 0, c: mid, walls: wallsPerSide},        // Player 2 (晴蓝) aims for r = size - 1
    // Wall keys: "H:r,c" blocks between (r,c)-(r+1,c) and (r,c+1)-(r+1,c+1)
    //            "V:r,c" blocks between (r,c)-(r,c+1) and (r+1,c)-(r+1,c+1)
    // where 0 <= r < size - 1 and 0 <= c < size - 1.
    walls: [],
    turn: 1,
    winner: 0,
  };
}

function wallSetOf(state) {
  return state._wallSet || new Set(state.walls);
}

/** Returns true if a wall directly blocks the orthogonal step between adjacent cells (r1,c1) and (r2,c2). */
export function isEdgeBlocked(state, r1, c1, r2, c2, wallSet = wallSetOf(state)) {
  if (r1 === r2) {
    const c = Math.min(c1, c2);
    return wallSet.has(`V:${r1},${c}`) || wallSet.has(`V:${r1 - 1},${c}`);
  }
  if (c1 === c2) {
    const r = Math.min(r1, r2);
    return wallSet.has(`H:${r},${c1}`) || wallSet.has(`H:${r},${c1 - 1}`);
  }
  return true;
}

const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];

/** Computes all legal pawn destination cells `{r, c}` for `who` (1 or 2), including jump-over and diagonal sidesteps. */
export function legalPawnMoves(state, who = state.turn, wallSet = wallSetOf(state)) {
  const n = state.size;
  const me = who === 1 ? state.p1 : state.p2;
  const opp = who === 1 ? state.p2 : state.p1;
  const out = [];
  const seen = new Set();
  const push = (r, c) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    const k = r * n + c;
    if (!seen.has(k)) { seen.add(k); out.push({r, c}); }
  };

  for (const [dr, dc] of ORTHO) {
    const nr = me.r + dr, nc = me.c + dc;
    if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
    if (isEdgeBlocked(state, me.r, me.c, nr, nc, wallSet)) continue;
    if (nr === opp.r && nc === opp.c) {
      // Face-to-face: jump straight behind opponent if open
      const jr = nr + dr, jc = nc + dc;
      if (jr >= 0 && jr < n && jc >= 0 && jc < n && !isEdgeBlocked(state, nr, nc, jr, jc, wallSet)) {
        push(jr, jc);
      } else {
        // Blocked behind opponent: diagonal sidesteps perpendicular to jump direction
        const perp = dr === 0 ? [[-1, 0], [1, 0]] : [[0, -1], [0, 1]];
        for (const [pr, pc] of perp) {
          const sr = nr + pr, sc = nc + pc;
          if (sr >= 0 && sr < n && sc >= 0 && sc < n && !isEdgeBlocked(state, nr, nc, sr, sc, wallSet)) {
            push(sr, sc);
          }
        }
      }
    } else {
      push(nr, nc);
    }
  }
  return out;
}

/** BFS shortest distance from `who`'s current position to their goal row (ignoring opponent pawn for path reachability). */
export function shortestPathLen(state, who, wallSet = wallSetOf(state)) {
  const n = state.size;
  const start = who === 1 ? state.p1 : state.p2;
  const goalRow = who === 1 ? 0 : n - 1;
  if (start.r === goalRow) return 0;

  const dist = new Int16Array(n * n).fill(-1);
  const q = new Int16Array(n * n);
  let head = 0, tail = 0;
  const sIdx = start.r * n + start.c;
  dist[sIdx] = 0;
  q[tail++] = sIdx;

  while (head < tail) {
    const cur = q[head++];
    const r = Math.floor(cur / n), c = cur % n;
    const d = dist[cur];
    for (const [dr, dc] of ORTHO) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
      const ni = nr * n + nc;
      if (dist[ni] !== -1) continue;
      if (isEdgeBlocked(state, r, c, nr, nc, wallSet)) continue;
      if (nr === goalRow) return d + 1;
      dist[ni] = d + 1;
      q[tail++] = ni;
    }
  }
  return Infinity;
}

/** Validates whether wall `(orient, r, c)` ('H' or 'V') is geometrically free AND leaves both players a valid path. */
export function canPlaceWall(state, r, c, orient, who = state.turn) {
  const n = state.size;
  const me = who === 1 ? state.p1 : state.p2;
  if (me.walls <= 0) return {ok: false, reason: '你的木墙已经用完了'};
  if (r < 0 || r >= n - 1 || c < 0 || c >= n - 1) return {ok: false, reason: '超出棋盘范围'};
  if (orient !== 'H' && orient !== 'V') return {ok: false, reason: '方向无效'};

  const ws = wallSetOf(state);
  const key = `${orient}:${r},${c}`;
  if (ws.has(key)) return {ok: false, reason: '这里已有木墙'};
  // Crossing at the exact same junction is illegal
  if (ws.has(`${orient === 'H' ? 'V' : 'H'}:${r},${c}`)) return {ok: false, reason: '不能与另一面墙十字交叉'};
  // Overlapping half-segment along same orientation is illegal
  if (orient === 'H') {
    if (ws.has(`H:${r},${c - 1}`) || ws.has(`H:${r},${c + 1}`)) return {ok: false, reason: '与相邻横墙重叠'};
  } else {
    if (ws.has(`V:${r - 1},${c}`) || ws.has(`V:${r + 1},${c}`)) return {ok: false, reason: '与相邻竖墙重叠'};
  }

  // BFS anti-seal check: BOTH players must retain at least one path to their goal row
  const nextWs = new Set(ws);
  nextWs.add(key);
  if (!Number.isFinite(shortestPathLen(state, 1, nextWs)) || !Number.isFinite(shortestPathLen(state, 2, nextWs))) {
    return {ok: false, reason: '不能把任何一方完全封死！'};
  }
  return {ok: true, key};
}

/** Applies either `{kind:'move', r, c}` or `{kind:'wall', orient, r, c}` and returns a new immutable state (or null). */
export function applyQuoridorMove(state, move) {
  if (state.winner) return null;
  const who = state.turn;
  const next = {
    size: state.size,
    p1: {...state.p1},
    p2: {...state.p2},
    walls: state.walls.slice(),
    turn: who === 1 ? 2 : 1,
    winner: 0,
  };
  if (move.kind === 'move') {
    const legal = legalPawnMoves(state, who);
    if (!legal.some(m => m.r === move.r && m.c === move.c)) return null;
    const p = who === 1 ? next.p1 : next.p2;
    p.r = move.r;
    p.c = move.c;
    if ((who === 1 && p.r === 0) || (who === 2 && p.r === state.size - 1)) {
      next.winner = who;
    }
    return next;
  }
  if (move.kind === 'wall') {
    const chk = canPlaceWall(state, move.r, move.c, move.orient, who);
    if (!chk.ok) return null;
    next.walls.push(chk.key);
    const p = who === 1 ? next.p1 : next.p2;
    p.walls -= 1;
    return next;
  }
  return null;
}

/** BFS shortest-path + wall-delta AI for Quoridor (supports any board size 7×7 or 9×9). */
export function chooseQuoridorAi(state, hard = true, rng = Math.random) {
  const who = state.turn;
  const opp = who === 1 ? 2 : 1;
  const me = who === 1 ? state.p1 : state.p2;
  const them = who === 1 ? state.p2 : state.p1;
  const ws = wallSetOf(state);

  const pawnMoves = legalPawnMoves(state, who, ws);
  if (!pawnMoves.length) return null;

  // Immediate winning pawn move
  const goalRow = who === 1 ? 0 : state.size - 1;
  const winMove = pawnMoves.find(m => m.r === goalRow);
  if (winMove) return {kind: 'move', r: winMove.r, c: winMove.c};

  const baseMyDist = shortestPathLen(state, who, ws);
  const baseOppDist = shortestPathLen(state, opp, ws);

  // Evaluate pawn moves by shortest remaining distance
  const scoredMoves = pawnMoves.map(m => {
    const tmp = applyQuoridorMove(state, {kind: 'move', r: m.r, c: m.c});
    const d = shortestPathLen(tmp, who);
    const centerBias = Math.abs(m.c - (state.size - 1) / 2) * 0.08;
    const jitter = hard ? rng() * 0.15 : rng() * 1.1;
    return {move: {kind: 'move', r: m.r, c: m.c}, dist: d, sc: (baseOppDist - d) * 10 - centerBias + jitter};
  });
  scoredMoves.sort((a, b) => b.sc - a.sc);
  const bestPawn = scoredMoves[0];

  // Decide whether to consider walls (prefer advancing when ahead or out of walls)
  const shouldCheckWalls = me.walls > 0 && (hard ? (baseOppDist <= baseMyDist + 2 || baseOppDist <= 4) : (rng() < 0.34 && baseOppDist <= 5));
  if (!shouldCheckWalls) return bestPawn.move;

  // Candidate wall junctions near opponent (plus a few around self) so AI runs in < 6ms even on 9×9
  const n = state.size;
  const wallCands = [];
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const distOpp = Math.abs(r - them.r) + Math.abs(c - them.c);
      const distMe = Math.abs(r - me.r) + Math.abs(c - me.c);
      if (distOpp > 3 && distMe > 2) continue;
      for (const orient of ['H', 'V']) {
        const chk = canPlaceWall(state, r, c, orient, who);
        if (!chk.ok) continue;
        const nextWs = new Set(ws);
        nextWs.add(chk.key);
        const oppD = shortestPathLen(state, opp, nextWs);
        const myD = shortestPathLen(state, who, nextWs);
        const gain = (oppD - baseOppDist) - (myD - baseMyDist) * 1.15;
        if (gain >= (hard ? 1.5 : 1.0)) {
          // Bonus if wall directly stops an imminent opponent win
          const urgency = baseOppDist <= 3 ? 2.5 : 0;
          const sc = (oppD - myD) * 10 + gain * 6 + urgency - 3.5 + rng() * (hard ? 0.5 : 2.5);
          wallCands.push({move: {kind: 'wall', orient, r, c}, sc});
        }
      }
    }
  }

  if (wallCands.length) {
    wallCands.sort((a, b) => b.sc - a.sc);
    if (wallCands[0].sc > bestPawn.sc) return wallCands[0].move;
  }
  return bestPawn.move;
}

const MODES = Object.freeze([
  {key: 'easy', label: '休闲 AI'},
  {key: 'hard', label: '高手 AI'},
  {key: 'duo', label: '双人同屏'},
]);

export default {
  id: 'quoridor', name: '步步为营', icon: 'arcquoridor', art: '🚧',
  accent: '#e07a38', accentLight: '#ffebd2', continuous: true,
  note: '9×9 筑墙迷宫竞速对决',
  how: '轮流走一步棋子，或放一面木墙拦住对手去路！先抵达对面底线者胜。木墙不能把任何一方彻底封死，面对面时可直接跳过对方！',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'qr-wrap';
    host.append(root);

    let mode = 'hard';
    let state = createQuoridorState(Q_SIZE, 10);
    let tool = 'move'; // 'move' | 'H' | 'V'
    let wallPreview = null; // {orient, r, c, ok, reason}
    let thinking = false;
    let streak = 0;
    let wins = 0;
    let losses = 0;
    let aiTimer = 0;
    let statusText = '';

    function clearTimer() {
      if (aiTimer) { win.clearTimeout(aiTimer); aiTimer = 0; }
    }

    function startNew(nextMode = mode, keepStats = false) {
      clearTimer();
      mode = MODES.some(m => m.key === nextMode) ? nextMode : 'hard';
      state = createQuoridorState(Q_SIZE, 10);
      tool = 'move';
      wallPreview = null;
      thinking = false;
      if (!keepStats) { streak = 0; wins = 0; losses = 0; api.score(0); }
      statusText = mode === 'duo'
        ? '红金先手 · 抵达顶部底线即胜'
        : '轮到你（红金）· 先到最上方即胜';
      api.hideOver();
      render();
      api.save();
    }

    function finishGame(winner) {
      thinking = false;
      wallPreview = null;
      if (mode === 'duo') {
        api.sound('stageClear');
        statusText = winner === 1 ? '红金方率先冲线获胜！' : '晴蓝方率先冲线获胜！';
        render();
        api.save();
        return;
      }
      if (winner === 1) {
        streak++;
        wins++;
        const pts = streak * (mode === 'hard' ? 200 : 100);
        api.score(pts);
        api.sound('stageClear');
        statusText = `你率先冲线赢啦！当前 ${streak} 连胜`;
        render();
        api.save();
      } else {
        const finalScore = streak * (mode === 'hard' ? 200 : 100);
        losses++;
        streak = 0;
        statusText = '对手率先抵达了底线！';
        render();
        api.over({score: finalScore, win: finalScore > 0, text: finalScore > 0 ? `本轮累计 ${wins} 胜，最高 ${finalScore} 分` : '差一步就堵住它了，再来一局？'});
      }
    }

    function scheduleAi() {
      clearTimer();
      if (mode === 'duo' || state.winner || state.turn !== 2) return;
      thinking = true;
      statusText = '对手思考路线中……';
      render();
      aiTimer = win.setTimeout(() => {
        aiTimer = 0;
        thinking = false;
        if (state.winner || state.turn !== 2) return;
        const aiMove = chooseQuoridorAi(state, mode === 'hard');
        if (!aiMove) { render(); return; }
        const prevP2 = state.p2;
        const next = applyQuoridorMove(state, aiMove);
        if (!next) { render(); return; }
        const jumped = aiMove.kind === 'move' && (Math.abs(aiMove.r - prevP2.r) + Math.abs(aiMove.c - prevP2.c) > 1);
        state = next;
        api.sound(aiMove.kind === 'wall' ? 'wallDrop' : jumped ? 'pawnJump' : 'chessMove');
        if (state.winner) { finishGame(state.winner); return; }
        statusText = aiMove.kind === 'wall'
          ? `对手放了一面${aiMove.orient === 'H' ? '横' : '竖'}墙！轮到你了`
          : '对手向前移动了，轮到你了';
        render();
        api.save();
      }, thinkDelay({fast: false, hard: mode === 'hard', quick: state.walls.length === 0}));
    }

    function commitMove(move) {
      if (state.winner || thinking) return;
      if (mode !== 'duo' && state.turn !== 1) return;
      const prevPawn = state.turn === 1 ? state.p1 : state.p2;
      const next = applyQuoridorMove(state, move);
      if (!next) return;
      const jumped = move.kind === 'move' && (Math.abs(move.r - prevPawn.r) + Math.abs(move.c - prevPawn.c) > 1);
      state = next;
      wallPreview = null;
      if (move.kind === 'wall') tool = 'move';
      api.sound(move.kind === 'wall' ? 'wallDrop' : jumped ? 'pawnJump' : 'chessMove');
      if (state.winner) { finishGame(state.winner); return; }
      if (mode === 'duo') {
        statusText = state.turn === 1 ? '轮到红金方（往上冲线）' : '轮到晴蓝方（往下冲线）';
        render();
        api.save();
      } else {
        api.save();
        scheduleAi();
      }
    }

    function tapJunction(r, c) {
      if (state.winner || thinking) return;
      if (mode !== 'duo' && state.turn !== 1) return;
      const orient = tool === 'V' ? 'V' : 'H';
      // Tapping the same valid preview confirms placement immediately (1-tap preview, 2nd-tap confirm — zero fat-finger errors!)
      if (wallPreview && wallPreview.ok && wallPreview.r === r && wallPreview.c === c && wallPreview.orient === orient) {
        commitMove({kind: 'wall', orient, r, c});
        return;
      }
      const chk = canPlaceWall(state, r, c, orient, state.turn);
      wallPreview = {orient, r, c, ok: chk.ok, reason: chk.reason || ''};
      if (!chk.ok) {
        statusText = chk.reason;
        api.sound('miss');
      } else {
        statusText = `已预览${orient === 'H' ? '横' : '竖'}墙 · 再点一次或点「确认落墙」`;
        api.sound('select');
      }
      render();
    }

    function render() {
      const n = state.size;
      const canHumanAct = !state.winner && !thinking && (mode === 'duo' || state.turn === 1);
      const legalMoves = canHumanAct ? legalPawnMoves(state, state.turn) : [];
      const legalSet = new Set(legalMoves.map(m => `${m.r},${m.c}`));
      const curPlayer = state.turn === 1 ? state.p1 : state.p2;

      // SVG geometry: 9 cells of 32px + 8 gaps of 8px + 12px outer padding = 376px viewBox
      const CELL = 32, GAP = 8, PAD = 12, STEP = CELL + GAP;
      const W = PAD * 2 + n * CELL + (n - 1) * GAP;

      const svgParts = [];
      // Goal edge glowing strips
      svgParts.push(`<rect x="${PAD}" y="2" width="${W - PAD * 2}" height="6" rx="3" class="qr-goal-p1"/>`);
      svgParts.push(`<rect x="${PAD}" y="${W - 8}" width="${W - PAD * 2}" height="6" rx="3" class="qr-goal-p2"/>`);

      // 9x9 cells
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const x = PAD + c * STEP, y = PAD + r * STEP;
          const isLegal = tool === 'move' && legalSet.has(`${r},${c}`);
          const cls = `qr-cell${r === 0 ? ' is-g1' : r === n - 1 ? ' is-g2' : ''}${isLegal ? ' is-legal' : ''}`;
          svgParts.push(`<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="6" class="${cls}"${isLegal ? ` data-qr-move="${r},${c}"` : ''}/>`);
          if (isLegal) {
            svgParts.push(`<circle cx="${x + CELL / 2}" cy="${y + CELL / 2}" r="6" class="qr-move-dot" data-qr-move="${r},${c}"/>`);
          }
        }
      }

      // Placed wooden walls
      for (const w of state.walls) {
        const [orient, coords] = w.split(':');
        const [wr, wc] = coords.split(',').map(Number);
        if (orient === 'H') {
          const x = PAD + wc * STEP, y = PAD + wr * STEP + CELL + 1;
          svgParts.push(`<rect x="${x}" y="${y}" width="${CELL * 2 + GAP}" height="${GAP - 2}" rx="3" class="qr-wall"/>`);
        } else {
          const x = PAD + wc * STEP + CELL + 1, y = PAD + wr * STEP;
          svgParts.push(`<rect x="${x}" y="${y}" width="${GAP - 2}" height="${CELL * 2 + GAP}" rx="3" class="qr-wall"/>`);
        }
      }

      // Wall placement preview
      if (wallPreview && (tool === 'H' || tool === 'V')) {
        const {orient, r: wr, c: wc, ok} = wallPreview;
        const cls = `qr-wall-prev ${ok ? 'is-ok' : 'is-bad'}`;
        if (orient === 'H') {
          const x = PAD + wc * STEP, y = PAD + wr * STEP + CELL;
          svgParts.push(`<rect x="${x}" y="${y}" width="${CELL * 2 + GAP}" height="${GAP}" rx="3" class="${cls}"/>`);
        } else {
          const x = PAD + wc * STEP + CELL, y = PAD + wr * STEP;
          svgParts.push(`<rect x="${x}" y="${y}" width="${GAP}" height="${CELL * 2 + GAP}" rx="3" class="${cls}"/>`);
        }
      }

      // Interactive junction hit targets when placing walls
      if (canHumanAct && (tool === 'H' || tool === 'V')) {
        for (let r = 0; r < n - 1; r++) {
          for (let c = 0; c < n - 1; c++) {
            const cx = PAD + c * STEP + CELL + GAP / 2;
            const cy = PAD + r * STEP + CELL + GAP / 2;
            const isSel = wallPreview && wallPreview.r === r && wallPreview.c === c;
            svgParts.push(`<circle cx="${cx}" cy="${cy}" r="12" class="qr-junc-hit" data-qr-junc="${r},${c}"/>`);
            svgParts.push(`<circle cx="${cx}" cy="${cy}" r="${isSel ? 5 : 3.2}" class="qr-junc-dot${isSel ? ' is-sel' : ''}" data-qr-junc="${r},${c}"/>`);
          }
        }
      }

      // Pawns (Player 1 coral-gold, Player 2 sapphire)
      const p1x = PAD + state.p1.c * STEP + CELL / 2, p1y = PAD + state.p1.r * STEP + CELL / 2;
      const p2x = PAD + state.p2.c * STEP + CELL / 2, p2y = PAD + state.p2.r * STEP + CELL / 2;
      svgParts.push(`<g class="qr-pawn is-p2${state.turn === 2 && !state.winner ? ' is-turn' : ''}" transform="translate(${p2x},${p2y})"><circle r="11.5" class="qr-p-body"/><circle r="5" cy="-2" class="qr-p-shine"/></g>`);
      svgParts.push(`<g class="qr-pawn is-p1${state.turn === 1 && !state.winner ? ' is-turn' : ''}" transform="translate(${p1x},${p1y})"><circle r="11.5" class="qr-p-body"/><circle r="5" cy="-2" class="qr-p-shine"/></g>`);

      const modeTabs = MODES.map(m =>
        `<button type="button" data-qr-mode="${m.key}" aria-pressed="${mode === m.key}">${m.label}</button>`).join('');

      root.innerHTML = `<div class="qr-modes" role="group" aria-label="对局模式">${modeTabs}</div>
      <div class="qr-hud">
        <span class="qr-badge is-p1">红金墙 <b>${state.p1.walls}</b></span>
        <span class="qr-badge is-p2">晴蓝墙 <b>${state.p2.walls}</b></span>
      </div>
      <div class="qr-status" role="status">${statusText}</div>
      <div class="qr-board-wrap">
        <svg class="qr-svg" viewBox="0 0 ${W} ${W}" role="img" aria-label="步步为营 9×9 迷宫棋盘">${svgParts.join('')}</svg>
      </div>
      <div class="qr-controls">
        <div class="qr-tool-seg" role="group" aria-label="操作方式">
          <button type="button" data-qr-tool="move" aria-pressed="${tool === 'move'}">走子</button>
          <button type="button" data-qr-tool="H" aria-pressed="${tool === 'H'}"${curPlayer.walls <= 0 || !canHumanAct ? ' disabled' : ''}>横墙 ━</button>
          <button type="button" data-qr-tool="V" aria-pressed="${tool === 'V'}"${curPlayer.walls <= 0 || !canHumanAct ? ' disabled' : ''}>竖墙 ┃</button>
        </div>
        ${wallPreview?.ok ? '<button type="button" class="primary qr-confirm" data-qr-act="place-wall">确认落墙</button>' : ''}
        ${state.winner ? '<button type="button" class="primary" data-qr-act="next">再来一局</button>' : ''}
      </div>`;
    }

    root.addEventListener('click', e => {
      const mBtn = e.target.closest('[data-qr-mode]');
      if (mBtn) {
        if (mBtn.dataset.qrMode !== mode) { api.sound('tap'); startNew(mBtn.dataset.qrMode, false); }
        return;
      }
      const tBtn = e.target.closest('[data-qr-tool]');
      if (tBtn && !tBtn.disabled) {
        tool = tBtn.dataset.qrTool;
        wallPreview = null;
        api.sound('tap');
        statusText = tool === 'move' ? '点击高亮格移动棋子' : `点网格交叉点预览${tool === 'H' ? '横' : '竖'}墙`;
        render();
        return;
      }
      const act = e.target.closest('[data-qr-act]')?.dataset.qrAct;
      if (act === 'place-wall' && wallPreview?.ok) {
        commitMove({kind: 'wall', orient: wallPreview.orient, r: wallPreview.r, c: wallPreview.c});
        return;
      }
      if (act === 'next') {
        api.sound('tap');
        startNew(mode, mode !== 'duo' && state.winner === 1);
        return;
      }
      const mv = e.target.closest('[data-qr-move]');
      if (mv) {
        const [r, c] = mv.dataset.qrMove.split(',').map(Number);
        commitMove({kind: 'move', r, c});
        return;
      }
      const jc = e.target.closest('[data-qr-junc]');
      if (jc) {
        const [r, c] = jc.dataset.qrJunc.split(',').map(Number);
        tapJunction(r, c);
      }
    });

    if (saved && saved.state && saved.state.p1 && saved.state.p2 && Array.isArray(saved.state.walls)) {
      mode = MODES.some(m => m.key === saved.mode) ? saved.mode : 'hard';
      state = {
        size: saved.state.size || Q_SIZE,
        p1: {...saved.state.p1},
        p2: {...saved.state.p2},
        walls: saved.state.walls.slice(),
        turn: saved.state.turn === 2 ? 2 : 1,
        winner: saved.state.winner || 0,
      };
      streak = Number(saved.streak) || 0;
      wins = Number(saved.wins) || 0;
      losses = Number(saved.losses) || 0;
      api.score(streak * (mode === 'hard' ? 200 : 100));
      statusText = state.winner ? '本局已结束，点再来一局' : '已恢复对局进度';
      render();
      if (mode !== 'duo' && !state.winner && state.turn === 2) scheduleAi();
    } else {
      startNew('hard', false);
    }

    return {
      restart: () => startNew(mode, false),
      state: () => state.winner && streak === 0 ? null : {mode, state, streak, wins, losses},
      dispose: clearTimer,
    };
  },
};

// 无限三子棋 (Infinity / Bolt Tic-Tac-Toe): 3×3 board where each side may hold at most 3 pieces at once.
// Placing a 4th piece automatically removes your oldest piece (highlighted before disappearing) — draws are impossible!
// Uses exact-state alpha-beta minimax over (p1Queue, p2Queue) so the AI understands vanishing forks.

import {thinkDelay} from './kit.js';

const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

export function winningLine(queue) {
  if (queue.length < 3) return null;
  const set = new Set(queue);
  for (const line of LINES) if (line.every(i => set.has(i))) return line;
  return null;
}

/** Applies a move at `cell` (0..8) for `who` (1 or 2). Returns new `{q1, q2, vanished, winLine}` or null if occupied. */
export function applyBoltMove(q1, q2, cell, who) {
  if (cell < 0 || cell > 8 || q1.includes(cell) || q2.includes(cell)) return null;
  const n1 = q1.slice(), n2 = q2.slice();
  const mine = who === 1 ? n1 : n2;
  const vanished = mine.length >= 3 ? mine.shift() : -1;
  mine.push(cell);
  return {q1: n1, q2: n2, vanished, winLine: winningLine(mine)};
}

function evalQueues(q1, q2, turn) {
  const myQ = turn === 1 ? q1 : q2;
  const opQ = turn === 1 ? q2 : q1;
  // Remaining pieces after next move if already at 3
  const myStay = new Set(myQ.length >= 3 ? myQ.slice(1) : myQ);
  const opStay = new Set(opQ.length >= 3 ? opQ.slice(1) : opQ);
  const occ = new Set([...q1, ...q2]);
  let score = 0;
  for (const line of LINES) {
    const m = line.filter(i => myStay.has(i)).length;
    const o = line.filter(i => opStay.has(i)).length;
    const free = line.filter(i => !occ.has(i)).length;
    if (m === 2 && free === 1) score += 18;
    else if (m === 1 && o === 0) score += 3;
    if (o === 2 && free === 1) score -= 22;
    else if (o === 1 && m === 0) score -= 3;
  }
  if (myStay.has(4)) score += 6;
  if (opStay.has(4)) score -= 6;
  return score;
}

/** Exact queue-aware alpha-beta AI for Infinity Tic-Tac-Toe.
 *  - hard (高手 AI): depth-6 exact negamax over both fading queues.
 *  - easy (休闲 AI): relaxed human-like play that only blocks ~45% of 1-move threats and skips deep lookahead so players can genuinely win. */
export function bestBoltMove(q1, q2, who = 2, hard = true, rand = Math.random) {
  const empty = [];
  for (let i = 0; i < 9; i++) if (!q1.includes(i) && !q2.includes(i)) empty.push(i);
  if (!empty.length) return -1;

  const opp = who === 1 ? 2 : 1;

  // Immediate win check
  const winMoves = [];
  for (const cell of empty) {
    const res = applyBoltMove(q1, q2, cell, who);
    if (res?.winLine) winMoves.push(cell);
  }
  if (winMoves.length && (hard || rand() < 0.65)) {
    return winMoves[Math.floor(rand() * winMoves.length)];
  }

  // Casual AI: plays lightly like a friend focused on its own line, blocking immediate threats ~40% of the time.
  if (!hard) {
    const oppWins = [];
    for (const cell of empty) {
      const r = applyBoltMove(q1, q2, cell, opp);
      if (r?.winLine) oppWins.push(cell);
    }
    if (oppWins.length && rand() < 0.4) {
      return oppWins[Math.floor(rand() * oppWins.length)];
    }
    const nonBlock = empty.filter(c => !oppWins.includes(c));
    const candidates = nonBlock.length ? nonBlock : empty;
    const casual = candidates.map(cell => {
      const r = applyBoltMove(q1, q2, cell, who);
      const myQ = who === 1 ? r.q1 : r.q2;
      const myStay = new Set(myQ.length >= 3 ? myQ.slice(1) : myQ);
      let offense = myStay.has(4) ? 4 : 0;
      for (const line of LINES) {
        const m = line.filter(i => myStay.has(i)).length;
        if (m === 2) offense += 10;
        else if (m === 1) offense += 2;
      }
      return {cell, sc: offense + (rand() - 0.5) * 18};
    });
    casual.sort((a, b) => b.sc - a.sc);
    const pool = casual.slice(0, Math.min(3, casual.length));
    return pool[Math.floor(rand() * pool.length)].cell;
  }

  const maxDepth = 6;
  function negamax(a1, a2, turn, depth, alpha, beta) {
    const avail = [];
    for (let i = 0; i < 9; i++) if (!a1.includes(i) && !a2.includes(i)) avail.push(i);
    if (!avail.length || depth === 0) return evalQueues(a1, a2, turn);
    const nextTurn = turn === 1 ? 2 : 1;
    let best = -1e9;
    for (const c of avail) {
      const r = applyBoltMove(a1, a2, c, turn);
      const sc = r.winLine ? 10000 + depth * 50 : -negamax(r.q1, r.q2, nextTurn, depth - 1, -beta, -alpha);
      if (sc > best) best = sc;
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) break;
    }
    return best;
  }

  const scored = empty.map(cell => {
    const r = applyBoltMove(q1, q2, cell, who);
    const sc = -negamax(r.q1, r.q2, opp, maxDepth - 1, -1e9, 1e9);
    return {cell, sc};
  });
  scored.sort((a, b) => b.sc - a.sc);
  const top = scored[0].sc;
  const pool = scored.filter(x => x.sc >= top - 2);
  return pool[Math.floor(rand() * pool.length)].cell;
}

export default {
  id: 'infinitettt', name: '无限三子棋', icon: 'grid', art: '⚡',
  accent: '#845ef7', accentLight: '#e3edff', continuous: true,
  note: '消失井字棋，绝不平局',
  how: '每人棋盘上最多留 3 颗子！落第 4 颗时，最早那颗（带虚线闪烁标记）会立刻消失。三连即胜，连胜越多分越高。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'ittt-wrap';
    host.append(root);

    let q1 = [], q2 = [], turn = 1, hard = true, streak = 0, wins = 0, losses = 0;
    let winCells = new Set(), over = false, thinking = false, statusText = '', timer = 0;

    function nextRound() {
      win.clearTimeout(timer); timer = 0;
      q1 = []; q2 = []; turn = 1; winCells = new Set(); over = false; thinking = false;
      statusText = '轮到你（✕），连成一线即胜';
      api.hideOver();
      render();
      api.save();
    }

    function finishRound(winner, line) {
      over = true; thinking = false;
      winCells = new Set(line || []);
      if (winner === 1) {
        streak++; wins++;
        api.score(streak);
        api.sound('streak', {step: streak});
        statusText = `赢啦！当前 ${streak} 连胜`;
        render();
        api.save();
      } else {
        const finalStreak = streak;
        losses++;
        streak = 0;
        api.score(0);
        statusText = '手机三连胜出！';
        render();
        api.over({score: finalStreak, win: finalStreak > 0, text: finalStreak > 0 ? `本轮达成 ${finalStreak} 连胜！` : '差一步就骗过它了，再来一局？'});
      }
    }

    function tapCell(cell) {
      if (over || thinking || turn !== 1) return;
      const res = applyBoltMove(q1, q2, cell, 1);
      if (!res) return;
      q1 = res.q1; q2 = res.q2;
      api.sound(res.vanished >= 0 ? 'vanish' : 'stone');
      if (res.winLine) { finishRound(1, res.winLine); return; }
      turn = 2; thinking = true;
      statusText = '手机思考中……';
      render();
      api.save();
      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        timer = 0;
        if (over) return;
        const aiCell = bestBoltMove(q1, q2, 2, hard);
        thinking = false;
        if (aiCell < 0) { turn = 1; render(); return; }
        const aiRes = applyBoltMove(q1, q2, aiCell, 2);
        if (!aiRes) { turn = 1; render(); return; }
        q1 = aiRes.q1; q2 = aiRes.q2;
        api.sound(aiRes.vanished >= 0 ? 'vanish' : 'stone');
        if (aiRes.winLine) { finishRound(2, aiRes.winLine); return; }
        turn = 1;
        statusText = q1.length >= 3 ? '轮到你（✕）· 你的「将消」落子后先消失' : '轮到你（✕）';
        render();
        api.save();
      }, thinkDelay({fast: true, hard, quick: q2.length === 0}));
    }

    function render() {
      const fade1 = q1.length >= 3 && !over ? q1[0] : -1;
      const fade2 = q2.length >= 3 && !over ? q2[0] : -1;
      const cells = Array.from({length: 9}, (_, i) => {
        const is1 = q1.includes(i), is2 = q2.includes(i);
        const age1 = q1.indexOf(i), age2 = q2.indexOf(i);
        const fading = i === fade1 || i === fade2;
        const isWin = winCells.has(i);
        const disabled = over || thinking || turn !== 1 || is1 || is2;
        const badge = fading ? '<em class="ittt-fade-tag">将消</em>' : (is1 ? `<em class="ittt-ord">${age1 + 1}</em>` : is2 ? `<em class="ittt-ord">${age2 + 1}</em>` : '');
        return `<button type="button" class="ittt-cell${is1 ? ' is-x' : is2 ? ' is-o' : ''}${fading ? ' is-fading' : ''}${isWin ? ' is-win' : ''}" data-cell="${i}" aria-label="第 ${Math.floor(i / 3) + 1} 行第 ${i % 3 + 1} 列${is1 ? ' 你的子' : is2 ? ' 手机的子' : ''}${fading ? ' 下一步消失' : ''}"${disabled ? ' disabled' : ''}><span>${is1 ? '✕' : is2 ? '◯' : ''}</span>${badge}</button>`;
      }).join('');

      root.innerHTML = `<div class="ittt-hud">
        <span class="ittt-stat">连胜 <b>${streak}</b></span>
        <span class="ittt-status">${statusText}</span>
        <span class="ittt-stat">胜 ${wins} · 负 ${losses}</span>
      </div>
      <div class="ittt-board" role="grid" aria-label="无限三子棋棋盘">${cells}</div>
      <div class="ittt-tools">
        ${over && winCells.size && q1.some(i => winCells.has(i)) ? '<button type="button" class="primary" data-act="next">继续连胜</button>' : ''}
        <button type="button" class="chip-button" data-act="diff">${hard ? '高手 AI' : '休闲 AI'}</button>
      </div>`;
    }

    root.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'next') { nextRound(); return; }
      if (act === 'diff') { hard = !hard; api.sound('tap'); statusText = hard ? '已切换为高手 AI' : '已切换为休闲 AI'; render(); api.save(); return; }
      const c = e.target.closest('[data-cell]');
      if (c && !c.disabled) tapCell(Number(c.dataset.cell));
    });

    function reset(restore) {
      win.clearTimeout(timer); timer = 0;
      over = false; thinking = false; winCells = new Set();
      if (restore && Array.isArray(saved?.q1) && Array.isArray(saved?.q2)) {
        q1 = saved.q1.slice(0, 3);
        q2 = saved.q2.slice(0, 3);
        hard = saved.hard !== false;
        streak = Number(saved.streak) || 0;
        wins = Number(saved.wins) || 0;
        losses = Number(saved.losses) || 0;
        turn = 1;
      } else {
        q1 = []; q2 = []; turn = 1; streak = 0; wins = 0; losses = 0;
      }
      statusText = '轮到你（✕），连成一线即胜';
      api.score(streak);
      render();
    }

    reset(true);
    return {
      restart: () => reset(false),
      state: () => over && streak === 0 ? null : {q1, q2, hard, streak, wins, losses},
      dispose: () => win.clearTimeout(timer),
    };
  },
};

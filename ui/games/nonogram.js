// 数织填色 (Nonogram / Picross): decode row & column number clues to reveal charming pixel art!
// Includes 15 curated pixel-art puzzles across 5×5, 7×7 and 10×10 sizes plus endless random puzzles,
// smooth drag painting, auto-dimmed completed clues, undo, hint, and full-color art reveal on solve.
import {rand} from './kit.js';

export const PUZZLES = [
  // 5×5 入门
  {id: 'heart5', name: '爱心', size: 5, points: 10, color: '#fa5252', rows: ['01010', '11111', '11111', '01110', '00100']},
  {id: 'cat5', name: '小猫', size: 5, points: 10, color: '#f59f00', rows: ['10001', '11111', '10101', '11111', '01110']},
  {id: 'cup5', name: '热咖啡', size: 5, points: 10, color: '#a05a2c', rows: ['01010', '11110', '11111', '11110', '01100']},
  {id: 'note5', name: '音符', size: 5, points: 10, color: '#7950f2', rows: ['00111', '00100', '00100', '11100', '11100']},
  {id: 'shroom5', name: '小蘑菇', size: 5, points: 10, color: '#e64980', rows: ['01110', '11011', '11111', '00100', '01110']},
  // 7×7 进阶
  {id: 'onigiri7', name: '饭团', size: 7, points: 25, color: '#343a40', rows: ['0001000', '0011100', '0111110', '1111111', '1100011', '1100011', '0111110']},
  {id: 'moon7', name: '弯月', size: 7, points: 25, color: '#fab005', rows: ['0011100', '0111000', '1110000', '1110000', '1110000', '0111000', '0011100']},
  {id: 'flower7', name: '小樱花', size: 7, points: 25, color: '#f06595', rows: ['0010100', '0111110', '1110111', '0111110', '0011100', '0001000', '0011100']},
  {id: 'umbrella7', name: '小雨伞', size: 7, points: 25, color: '#339af0', rows: ['0001000', '0111110', '1111111', '0001000', '0001000', '0101000', '0011000']},
  {id: 'bear7', name: '小熊', size: 7, points: 25, color: '#b0723b', rows: ['1100011', '1111111', '0101010', '0111110', '0110110', '0011100', '0111110']},
  // 10×10 挑战
  {id: 'whale10', name: '蓝鲸', size: 10, points: 50, color: '#228be6', rows: [
    '0000101000', '0000010000', '0011111000', '0111111100', '1101111101',
    '1111111111', '1111111110', '0111111100', '0011111000', '0000000000',
  ]},
  {id: 'icecream10', name: '甜筒', size: 10, points: 50, color: '#e64980', rows: [
    '0001111000', '0011111100', '0111111110', '0111111110', '0011111100',
    '0010110100', '0001111000', '0001011000', '0000110000', '0000110000',
  ]},
  {id: 'crown10', name: '皇冠', size: 10, points: 50, color: '#f59f00', rows: [
    '0000110000', '1000110001', '1101111011', '1111111111', '1101111011',
    '1111111111', '0111111110', '0111111110', '0111111110', '0000000000',
  ]},
  {id: 'butterfly10', name: '蝴蝶', size: 10, points: 50, color: '#9775fa', rows: [
    '0110000110', '1111001111', '1101111011', '1111111111', '0111111110',
    '0011111100', '0110110110', '1110110111', '0110110110', '0000110000',
  ]},
  {id: 'console10', name: '掌机', size: 10, points: 50, color: '#20c997', rows: [
    '0111111110', '0100000010', '0101111010', '0101111010', '0100000010',
    '0111111110', '0101001010', '0111100110', '0101000010', '0111111110',
  ]},
];

/** Computes run-length clues for a single 0/1 array (returns [0] if all empty). */
export function lineClues(line) {
  const out = [];
  let run = 0;
  for (const v of line) {
    if (v === 1) run++;
    else if (run) { out.push(run); run = 0; }
  }
  if (run) out.push(run);
  return out.length ? out : [0];
}

export function boardClues(solution) {
  const n = solution.length;
  const rows = solution.map(lineClues);
  const cols = Array.from({length: n}, (_, x) => lineClues(solution.map(r => r[x])));
  return {rows, cols};
}

/** True when player's filled cells (=== 1) satisfy every row and column clue (even if multiple solutions exist!). */
export function isSolved(marks, clues) {
  const n = marks.length;
  for (let y = 0; y < n; y++) {
    const got = lineClues(marks[y].map(v => v === 1 ? 1 : 0));
    if (got.length !== clues.rows[y].length || got.some((v, i) => v !== clues.rows[y][i])) return false;
  }
  for (let x = 0; x < n; x++) {
    const got = lineClues(marks.map(r => r[x] === 1 ? 1 : 0));
    if (got.length !== clues.cols[x].length || got.some((v, i) => v !== clues.cols[x][i])) return false;
  }
  return true;
}

export function parseSolution(puzzle) {
  return puzzle.rows.map(r => [...r].map(ch => ch === '1' ? 1 : 0));
}

export function randomPuzzle(size = 5, random = Math.random) {
  const colors = ['#4c6ef5', '#20c997', '#e64980', '#f59f00', '#7950f2', '#15aabf'];
  const grid = Array.from({length: size}, () => Array(size).fill(0));
  const density = size <= 5 ? 0.58 : size <= 7 ? 0.54 : 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      grid[y][x] = random() < density ? 1 : 0;
    }
    if (!grid[y].some(Boolean)) grid[y][Math.floor(random() * size)] = 1;
  }
  for (let x = 0; x < size; x++) {
    if (!grid.some(r => r[x])) grid[Math.floor(random() * size)][x] = 1;
  }
  return {
    id: 'rnd-' + size + '-' + rand(99999),
    name: `随机 ${size}×${size}`,
    size,
    points: size <= 5 ? 10 : size <= 7 ? 25 : 50,
    color: colors[Math.floor(random() * colors.length)],
    rows: grid.map(r => r.join('')),
  };
}

export default {
  id: 'nonogram', name: '数织填色', icon: 'grid', art: '🎨',
  accent: '#24c99e', accentLight: '#dfffd6', note: '按数字涂出像素画', continuous: true,
  how: '行列数字表示连续涂黑的格数。选「涂黑」或「标 ×」并拖动涂抹（电脑右键直接标 ×）；全部满足数字提示即可揭晓像素画。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'nono-wrap';
    host.append(root);

    let index = 0, puzzle, solution, clues, marks, history, tool = 'fill', solved = false, score = 0, doneIds = [];
    let painting = null;

    const lineMatches = (got, want) => got.length === want.length && got.every((v, i) => v === want[i]);

    function loadPuzzle(p, keepMarks = null) {
      puzzle = p;
      solution = parseSolution(p);
      clues = boardClues(solution);
      marks = keepMarks && keepMarks.length === p.size ? keepMarks : Array.from({length: p.size}, () => Array(p.size).fill(0));
      history = [];
      solved = isSolved(marks, clues);
      render();
    }

    function nextPuzzle() {
      const nextIdx = (index + 1) % PUZZLES.length;
      if (doneIds.length >= PUZZLES.length) {
        loadPuzzle(randomPuzzle(puzzle.size));
      } else {
        index = nextIdx;
        loadPuzzle(PUZZLES[index]);
      }
      api.sound?.('tap');
      api.save?.();
    }

    function applyCell(x, y, val) {
      if (solved) return;
      if (marks[y][x] === val) return;
      history.push({x, y, prev: marks[y][x]});
      if (history.length > 200) history.shift();
      marks[y][x] = val;
      api.sound?.(val === 1 ? 'place' : val === 2 ? 'tap' : 'open');
      if (isSolved(marks, clues)) {
        solved = true;
        if (!doneIds.includes(puzzle.id)) doneIds.push(puzzle.id);
        score += puzzle.points || 10;
        api.score(score);
        api.sound?.('win');
      }
      render();
      api.save?.();
    }

    function giveHint() {
      if (solved) return;
      const missing = [];
      for (let y = 0; y < puzzle.size; y++) {
        for (let x = 0; x < puzzle.size; x++) {
          if (solution[y][x] === 1 && marks[y][x] !== 1) missing.push([x, y, 1]);
          else if (solution[y][x] === 0 && marks[y][x] === 1) missing.push([x, y, 2]);
        }
      }
      if (!missing.length) return;
      const [x, y, v] = missing[rand(missing.length)];
      applyCell(x, y, v);
    }

    function undo() {
      if (solved || !history.length) return;
      const h = history.pop();
      marks[h.y][h.x] = h.prev;
      api.sound?.('tap');
      render();
      api.save?.();
    }

    function render() {
      const n = puzzle.size;
      const rowDone = clues.rows.map((c, y) => lineMatches(lineClues(marks[y].map(v => v === 1 ? 1 : 0)), c));
      const colDone = clues.cols.map((c, x) => lineMatches(lineClues(marks.map(r => r[x] === 1 ? 1 : 0)), c));
      const sizeTabs = [5, 7, 10].map(sz => `<button type="button" class="combo-chip" data-nono-size="${sz}" aria-pressed="${n === sz}">${sz}×${sz}</button>`).join('');
      const colHeaders = clues.cols.map((c, x) => `<div class="nono-col-clue${colDone[x] ? ' is-done' : ''}">${c.map(k => `<span>${k}</span>`).join('')}</div>`).join('');
      const gridRows = [];
      for (let y = 0; y < n; y++) {
        const rc = `<div class="nono-row-clue${rowDone[y] ? ' is-done' : ''}">${clues.rows[y].map(k => `<span>${k}</span>`).join('')}</div>`;
        const cells = [];
        for (let x = 0; x < n; x++) {
          const m = marks[y][x];
          const thickR = n >= 10 && x === 4 ? ' thick-r' : '';
          const thickB = n >= 10 && y === 4 ? ' thick-b' : '';
          cells.push(`<button type="button" class="nono-cell${m === 1 ? ' is-fill' : m === 2 ? ' is-cross' : ''}${thickR}${thickB}" data-nx="${x}" data-ny="${y}" aria-label="第${y + 1}行第${x + 1}列">${m === 2 && !solved ? '×' : ''}</button>`);
        }
        gridRows.push(rc + cells.join(''));
      }
      root.innerHTML = `
        <div class="nono-top">
          <div class="nono-sizes" role="group" aria-label="棋盘规格">${sizeTabs}</div>
          <span class="nono-meta">${solved ? `✨ ${puzzle.name}` : `第 ${index + 1}/${PUZZLES.length} 图 · ${n}×${n}`}</span>
        </div>
        <div class="nono-board${solved ? ' is-solved' : ''}" data-nono-board style="--nono-n:${n};--nono-ink:${puzzle.color}">
          <div class="nono-corner">${solved ? '★' : `${doneIds.length}`}</div>
          ${colHeaders}
          ${gridRows.join('')}
        </div>
        ${solved
          ? `<div class="nono-win"><strong>揭晓：${puzzle.name}（+${puzzle.points} 分）</strong><button type="button" class="primary" data-nono-act="next">下一张</button></div>`
          : `<div class="nono-tools">
              <button type="button" class="chip-button" data-nono-tool="fill" aria-pressed="${tool === 'fill'}">■ 涂黑</button>
              <button type="button" class="chip-button" data-nono-tool="cross" aria-pressed="${tool === 'cross'}">× 排除</button>
              <button type="button" class="chip-button" data-nono-act="undo" ${history.length ? '' : 'disabled'}>撤回</button>
              <button type="button" class="chip-button" data-nono-act="hint">提示</button>
            </div>`}`;
    }

    function cellTarget(el) {
      const b = el?.closest?.('[data-nx]');
      return b ? {x: Number(b.dataset.nx), y: Number(b.dataset.ny)} : null;
    }

    root.addEventListener('pointerdown', e => {
      if (solved) return;
      const hit = cellTarget(e.target);
      if (!hit) return;
      e.preventDefault();
      const right = e.button === 2;
      const mode = right ? 'cross' : tool;
      const cur = marks[hit.y][hit.x];
      const nextVal = mode === 'fill' ? (cur === 1 ? 0 : 1) : (cur === 2 ? 0 : 2);
      painting = {id: e.pointerId, val: nextVal};
      applyCell(hit.x, hit.y, nextVal);
    });

    root.addEventListener('pointermove', e => {
      if (!painting || e.pointerId !== painting.id || solved) return;
      const under = doc.elementFromPoint?.(e.clientX, e.clientY) || e.target;
      const hit = cellTarget(under);
      if (hit) applyCell(hit.x, hit.y, painting.val);
    });

    const endPaint = () => { painting = null; };
    win.addEventListener('pointerup', endPaint);
    win.addEventListener('pointercancel', endPaint);
    root.addEventListener('contextmenu', e => { if (cellTarget(e.target)) e.preventDefault(); });

    root.addEventListener('click', e => {
      const szBtn = e.target.closest('[data-nono-size]');
      if (szBtn) {
        const sz = Number(szBtn.dataset.nonoSize);
        const matchIdx = PUZZLES.findIndex(p => p.size === sz && !doneIds.includes(p.id));
        if (matchIdx >= 0) { index = matchIdx; loadPuzzle(PUZZLES[index]); }
        else loadPuzzle(randomPuzzle(sz));
        api.sound?.('tap'); api.save?.();
        return;
      }
      const toolBtn = e.target.closest('[data-nono-tool]');
      if (toolBtn) { tool = toolBtn.dataset.nonoTool; api.sound?.('tap'); render(); return; }
      const act = e.target.closest('[data-nono-act]')?.dataset.nonoAct;
      if (act === 'undo') undo();
      else if (act === 'hint') giveHint();
      else if (act === 'next') nextPuzzle();
    });

    function restart() {
      score = 0; doneIds = []; index = 0; tool = 'fill';
      api.score(0);
      loadPuzzle(PUZZLES[0]);
    }

    if (saved?.puzzle?.rows?.length && Array.isArray(saved.marks)) {
      index = Number(saved.index) || 0;
      score = Number(saved.score) || 0;
      doneIds = Array.isArray(saved.doneIds) ? saved.doneIds : [];
      api.score(score);
      loadPuzzle(saved.puzzle, saved.marks);
    } else restart();

    return {
      restart,
      state: () => ({index, puzzle, marks, score, doneIds}),
      dispose() {
        win.removeEventListener('pointerup', endPaint);
        win.removeEventListener('pointercancel', endPaint);
        root.remove();
      },
    };
  },
};

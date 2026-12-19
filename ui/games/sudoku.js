// 数独 (Sudoku): 9×9 unique-solution generator (简单 / 中等 / 困难 / 每日), pencil notes mode, same-number highlight,
// conflict shake detection, explanatory smart hint, undo, timer, and auto-save.
import {dailyKey, dailyRng} from './kit.js';

const CLUES = Object.freeze({easy: 38, medium: 31, hard: 26, daily: 31});
const DIFF_NAMES = Object.freeze({easy: '简单', medium: '中等', hard: '困难', daily: '每日'});
const DIFF_ORDER = ['easy', 'medium', 'hard', 'daily'];

function shuffle(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function isValidPlacement(grid, idx, val) {
  const r = Math.floor(idx / 9), c = idx % 9;
  const br = Math.floor(r / 3) * 3, bc = Math.floor(c / 3) * 3;
  for (let i = 0; i < 9; i++) {
    if (grid[r * 9 + i] === val && r * 9 + i !== idx) return false;
    if (grid[i * 9 + c] === val && i * 9 + c !== idx) return false;
    const bi = (br + Math.floor(i / 3)) * 9 + (bc + (i % 3));
    if (grid[bi] === val && bi !== idx) return false;
  }
  return true;
}

function solveFill(grid, rand) {
  let empty = -1;
  for (let i = 0; i < 81; i++) if (grid[i] === 0) { empty = i; break; }
  if (empty < 0) return true;
  for (const n of shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9], rand)) {
    if (isValidPlacement(grid, empty, n)) {
      grid[empty] = n;
      if (solveFill(grid, rand)) return true;
      grid[empty] = 0;
    }
  }
  return false;
}

export function countSolutions(grid, limit = 2, maxNodes = 6000) {
  const g = grid.slice();
  let count = 0;
  let nodes = 0;
  function dfs() {
    if (count >= limit) return;
    if (++nodes > maxNodes) { count = limit; return; }
    // MRV: pick empty cell with fewest legal candidates
    let bestIdx = -1, bestCands = null;
    for (let i = 0; i < 81; i++) {
      if (g[i] !== 0) continue;
      const cands = [];
      for (let n = 1; n <= 9; n++) if (isValidPlacement(g, i, n)) cands.push(n);
      if (!cands.length) return;
      if (!bestCands || cands.length < bestCands.length) {
        bestIdx = i; bestCands = cands;
        if (cands.length === 1) break;
      }
    }
    if (bestIdx < 0) { count++; return; }
    for (const n of bestCands) {
      g[bestIdx] = n;
      dfs();
      g[bestIdx] = 0;
      if (count >= limit) return;
    }
  }
  dfs();
  return count;
}

/** Generates a verified unique-solution 9×9 Sudoku `{puzzle, solution, diff}` within a strict time budget. */
export function generateSudoku(diff = 'easy', rand = Math.random) {
  const solution = Array(81).fill(0);
  solveFill(solution, rand);
  const puzzle = solution.slice();
  const targetClues = CLUES[diff] || CLUES.easy;
  const order = shuffle(Array.from({length: 81}, (_, i) => i), rand);
  const deadline = Date.now() + 55;
  let filled = 81;
  for (const i of order) {
    if (filled <= targetClues || Date.now() > deadline) break;
    const backup = puzzle[i];
    puzzle[i] = 0;
    if (countSolutions(puzzle, 2, 3500) === 1) filled--;
    else puzzle[i] = backup;
  }
  return {puzzle, solution, diff};
}

export function isSudokuSolved(grid, solution) {
  for (let i = 0; i < 81; i++) if (grid[i] !== solution[i]) return false;
  return true;
}

/** Finds an explanatory logic hint (prefers Naked Single cells before falling back to selected/first empty). */
export function findSmartHint(grid, solution, selected = -1) {
  // First check if user already placed a wrong number
  const wrongIdx = grid.findIndex((v, i) => v > 0 && v !== solution[i]);
  if (wrongIdx >= 0) {
    const r = Math.floor(wrongIdx / 9) + 1, c = (wrongIdx % 9) + 1;
    return {idx: wrongIdx, val: solution[wrongIdx], reason: `第 ${r} 行第 ${c} 列数字有误，应为 ${solution[wrongIdx]}`};
  }
  // Prefer a Naked Single (only 1 legal candidate)
  for (let i = 0; i < 81; i++) {
    if (grid[i] !== 0) continue;
    const cands = [];
    for (let n = 1; n <= 9; n++) if (isValidPlacement(grid, i, n)) cands.push(n);
    if (cands.length === 1 && cands[0] === solution[i]) {
      const r = Math.floor(i / 9) + 1, c = (i % 9) + 1;
      return {idx: i, val: solution[i], reason: `第 ${r} 行第 ${c} 列唯一候选数：只能填 ${solution[i]}`};
    }
  }
  const target = (selected >= 0 && grid[selected] !== solution[selected])
    ? selected
    : grid.findIndex((v, i) => v !== solution[i]);
  if (target < 0) return null;
  const r = Math.floor(target / 9) + 1, c = (target % 9) + 1;
  return {idx: target, val: solution[target], reason: `第 ${r} 行第 ${c} 列推理提示：填入 ${solution[target]}`};
}

export default {
  id: 'sudoku', name: '数独', icon: 'grid', art: '🔢',
  accent: '#3b8ff5', accentLight: '#d6f8f5', unit: '秒', lower: true,
  note: '三档难度唯一解数独',
  how: '点格子再点下方数字填入；每行、每列与每个 3×3 宫内 1–9 不重复。支持草稿笔记、同数高亮、冲突提示与悔棋。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'sdk-wrap';
    host.append(root);

    let diff = 'easy', given = [], grid = [], solution = [], notes = [];
    let selected = -1, noteMode = false, history = [], seconds = 0, over = false, timer = 0;
    let hintText = '', errShakeIdx = -1;
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    function stopClock() {
      if (timer) { win.clearInterval(timer); timer = 0; }
    }
    function startClock() {
      stopClock();
      if (over) return;
      timer = win.setInterval(() => {
        if (!over) { seconds++; api.score(seconds); }
      }, 1000);
    }

    function clearPeerNotes(idx, num) {
      const r = Math.floor(idx / 9), c = idx % 9;
      const br = Math.floor(r / 3) * 3, bc = Math.floor(c / 3) * 3;
      const drop = i => {
        const list = notes[i];
        if (!list?.length) return;
        const pos = list.indexOf(num);
        if (pos >= 0) list.splice(pos, 1);
      };
      for (let i = 0; i < 9; i++) {
        drop(r * 9 + i);
        drop(i * 9 + c);
        drop((br + Math.floor(i / 3)) * 9 + (bc + (i % 3)));
      }
    }

    function inputDigit(num) {
      if (over || selected < 0 || given[selected]) return;
      history.push({grid: grid.slice(), notes: notes.map(n => n.slice())});
      if (history.length > 40) history.shift();
      if (noteMode) {
        if (grid[selected]) grid[selected] = 0;
        const list = notes[selected];
        const p = list.indexOf(num);
        if (p >= 0) list.splice(p, 1);
        else { list.push(num); list.sort((a, b) => a - b); }
        api.sound('pencil');
      } else {
        grid[selected] = grid[selected] === num ? 0 : num;
        notes[selected] = [];
        if (grid[selected]) {
          clearPeerNotes(selected, grid[selected]);
          const valid = isValidPlacement(grid, selected, grid[selected]);
          if (valid) {
            hintText = '';
            api.sound('stone');
          } else {
            errShakeIdx = selected;
            const r = Math.floor(selected / 9) + 1, c = (selected % 9) + 1;
            hintText = `第 ${r} 行第 ${c} 列的 ${grid[selected]} 与同行/列/宫冲突！`;
            api.sound('warn');
          }
        } else {
          hintText = '';
          api.sound('undo');
        }
      }
      if (isSudokuSolved(grid, solution)) {
        over = true;
        stopClock();
        api.score(seconds);
        render();
        api.over({score: seconds, win: true, text: `解开${DIFF_NAMES[diff]}数独，用时 ${seconds} 秒！`});
        return;
      }
      render();
      api.save();
    }

    function eraseCell() {
      if (over || selected < 0 || given[selected]) return;
      if (!grid[selected] && !notes[selected].length) return;
      history.push({grid: grid.slice(), notes: notes.map(n => n.slice())});
      grid[selected] = 0;
      notes[selected] = [];
      api.sound('undo');
      render();
      api.save();
    }

    function useHint() {
      if (over) return;
      const hint = findSmartHint(grid, solution, selected);
      if (!hint) return;
      history.push({grid: grid.slice(), notes: notes.map(n => n.slice())});
      selected = hint.idx;
      grid[hint.idx] = hint.val;
      notes[hint.idx] = [];
      clearPeerNotes(hint.idx, hint.val);
      hintText = hint.reason;
      api.sound('hintPing');
      if (isSudokuSolved(grid, solution)) {
        over = true;
        stopClock();
        render();
        api.over({score: seconds, win: true, text: `解开${diff === 'daily' ? `今日每日（${dailyKey()}）` : DIFF_NAMES[diff]}数独，用时 ${seconds} 秒！`});
        return;
      }
      render();
      api.save();
    }

    function undo() {
      if (over || !history.length) return;
      const snap = history.pop();
      grid = snap.grid;
      notes = snap.notes;
      api.sound('undo');
      render();
      api.save();
    }

    function render() {
      const selR = selected >= 0 ? Math.floor(selected / 9) : -1;
      const selC = selected >= 0 ? selected % 9 : -1;
      const selB = selected >= 0 ? Math.floor(selR / 3) * 3 + Math.floor(selC / 3) : -1;
      const selVal = selected >= 0 ? grid[selected] : 0;

      const counts = Array(10).fill(0);
      for (const v of grid) if (v >= 1 && v <= 9) counts[v]++;

      const cells = [];
      for (let i = 0; i < 81; i++) {
        const r = Math.floor(i / 9), c = i % 9, b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
        const v = grid[i];
        const isGiven = !!given[i];
        const isSel = i === selected;
        const isPeer = !isSel && selected >= 0 && (r === selR || c === selC || b === selB);
        const isSame = !isSel && selVal > 0 && v === selVal;
        const isErr = v > 0 && !isValidPlacement(grid, i, v);
        const isShake = i === errShakeIdx && !reduced();
        const borderR = c === 2 || c === 5 ? ' is-br' : '';
        const borderB = r === 2 || r === 5 ? ' is-bb' : '';
        const inner = v
          ? `<span>${v}</span>`
          : notes[i]?.length
            ? `<div class="sdk-notes">${Array.from({length: 9}, (_, d) => `<i>${notes[i].includes(d + 1) ? d + 1 : ''}</i>`).join('')}</div>`
            : '';
        cells.push(`<button type="button" class="sdk-cell${isGiven ? ' is-given' : ''}${isSel ? ' is-sel' : ''}${isPeer ? ' is-peer' : ''}${isSame ? ' is-same' : ''}${isErr ? ' is-err' : ''}${isShake ? ' is-err-shake' : ''}${borderR}${borderB}" data-i="${i}" aria-label="第${r + 1}行第${c + 1}列${v ? ` ${v}` : ''}">${inner}</button>`);
      }

      const filledCnt = grid.filter(v => v > 0).length;
      const pad = Array.from({length: 9}, (_, idx) => {
        const n = idx + 1, left = Math.max(0, 9 - counts[n]);
        return `<button type="button" class="sdk-num${left === 0 ? ' is-done' : ''}" data-num="${n}"><b>${n}</b><small>${left}</small></button>`;
      }).join('');

      root.innerHTML = `<div class="sdk-top">
        <div class="sdk-diffs">${DIFF_ORDER.map(k => `<button type="button" class="chip-button" data-diff="${k}" aria-pressed="${diff === k}">${DIFF_NAMES[k]}</button>`).join('')}</div>
      </div>
      <div class="sdk-hint-msg" role="status">${hintText || `${diff === 'daily' ? `每日一题 (${dailyKey()}) · ` : ''}已填 ${filledCnt}/81`}</div>
      <div class="sdk-board" role="grid" aria-label="数独棋盘">${cells.join('')}</div>
      <div class="sdk-tools">
        <button type="button" class="chip-button" data-act="note" aria-pressed="${noteMode}">笔记：${noteMode ? '开' : '关'}</button>
        <button type="button" class="chip-button" data-act="erase">擦除</button>
        <button type="button" class="chip-button" data-act="undo"${history.length ? '' : ' disabled'}>悔棋</button>
        <button type="button" class="chip-button" data-act="hint">提示</button>
      </div>
      <div class="sdk-pad">${pad}</div>`;
      errShakeIdx = -1;
    }

    root.addEventListener('click', e => {
      const d = e.target.closest('[data-diff]')?.dataset.diff;
      if (d && d !== diff) { diff = d; api.sound('tap'); reset(false); return; }
      const cell = e.target.closest('[data-i]');
      if (cell) { selected = Number(cell.dataset.i); api.sound('tap'); render(); return; }
      const num = e.target.closest('[data-num]');
      if (num) { inputDigit(Number(num.dataset.num)); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'note') { noteMode = !noteMode; api.sound('pencil'); render(); }
      else if (act === 'erase') eraseCell();
      else if (act === 'undo') undo();
      else if (act === 'hint') useHint();
    });

    function reset(restore) {
      over = false; history = []; selected = -1; noteMode = false; hintText = ''; errShakeIdx = -1;
      if (restore && saved && Array.isArray(saved.grid) && saved.grid.length === 81 && Array.isArray(saved.solution)) {
        diff = DIFF_NAMES[saved.diff] ? saved.diff : 'easy';
        given = saved.given.slice(0, 81);
        grid = saved.grid.slice(0, 81);
        solution = saved.solution.slice(0, 81);
        notes = Array.isArray(saved.notes) ? saved.notes.map(a => Array.isArray(a) ? a.slice() : []) : Array.from({length: 81}, () => []);
        seconds = Number(saved.seconds) || 0;
      } else {
        const gen = diff === 'daily'
          ? generateSudoku('medium', dailyRng('sudoku'))
          : generateSudoku(diff);
        given = gen.puzzle.slice();
        grid = gen.puzzle.slice();
        solution = gen.solution.slice();
        notes = Array.from({length: 81}, () => []);
        seconds = 0;
      }
      api.score(seconds);
      render();
      startClock();
    }

    reset(true);
    return {
      restart: () => reset(false),
      pause: () => { if (over || !timer) return false; stopClock(); return true; },
      resume: () => { if (!over && !timer) startClock(); },
      key: e => {
        if (e.key >= '1' && e.key <= '9') { inputDigit(Number(e.key)); return true; }
        if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') { eraseCell(); return true; }
        const stepMap = {ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1};
        if (e.key in stepMap) {
          const cur = selected < 0 ? 40 : selected;
          const next = cur + stepMap[e.key];
          if (next >= 0 && next < 81) { selected = next; render(); }
          return true;
        }
        return false;
      },
      state: () => over ? null : {diff, given, grid, solution, notes, seconds},
      dispose: stopClock,
    };
  },
};

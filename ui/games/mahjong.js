// 麻将连连看 (Mahjong Link / Shisen-Sho): pair matching tiles connected by a path with at most 2 bends
// (including traveling around the outer border!). Supports classic Mahjong tiles & sweet fruit skin,
// glowing animated path lines, combo multiplier, hint, shuffle, deadlock auto-fix, and multi-stage twists.
import {shuffle} from './kit.js';

const MAHJONG_FACES = [
  {ch: '中', cls: 'mj-red'}, {ch: '發', cls: 'mj-green'}, {ch: '白', cls: 'mj-blue'},
  {ch: '東', cls: 'mj-ink'}, {ch: '南', cls: 'mj-ink'}, {ch: '西', cls: 'mj-ink'}, {ch: '北', cls: 'mj-ink'},
  {ch: '一万', cls: 'mj-red'}, {ch: '五万', cls: 'mj-red'}, {ch: '九万', cls: 'mj-red'},
  {ch: '二筒', cls: 'mj-blue'}, {ch: '五筒', cls: 'mj-blue'}, {ch: '八筒', cls: 'mj-blue'},
  {ch: '二条', cls: 'mj-green'}, {ch: '六条', cls: 'mj-green'}, {ch: '九条', cls: 'mj-green'},
  {ch: '梅', cls: 'mj-plum'}, {ch: '兰', cls: 'mj-plum'},
];
const SWEET_FACES = ['🍓', '🍑', '🍋', '🍇', '🍒', '🥝', '🍉', '🫐', '🧁', '🍩', '🍮', '🍪', '🍡', '🍧', '🍰', '🥐', '🍯', '🍵'].map(ch => ({ch, cls: 'mj-sweet'}));

const STAGES = [
  {w: 6, h: 6, kinds: 12, gravity: 'none', label: '平铺'},
  {w: 6, h: 8, kinds: 14, gravity: 'down', label: '下落'},
  {w: 6, h: 8, kinds: 16, gravity: 'left', label: '左移'},
  {w: 8, h: 8, kinds: 18, gravity: 'down', label: '高手'},
];

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * Finds a path of <= 2 turns (<= 3 straight segments) between (x1, y1) and (x2, y2) on a w×h board,
 * allowing passage through an empty 1-cell border outside [0..w-1]×[0..h-1].
 * Returns array of [px, py] in padded coordinates (1..w, 1..h; border is 0 or w+1/h+1), or null.
 */
export function findPath(board, x1, y1, x2, y2) {
  if (x1 === x2 && y1 === y2) return null;
  const h = board.length, w = board[0].length;
  const v1 = board[y1]?.[x1], v2 = board[y2]?.[x2];
  if (!v1 || v1 !== v2) return null;
  const pw = w + 2, ph = h + 2;
  const sx = x1 + 1, sy = y1 + 1, tx = x2 + 1, ty = y2 + 1;
  const blocked = (px, py) => {
    if (px === tx && py === ty) return false;
    if (px <= 0 || py <= 0 || px > w || py > h) return false;
    return board[py - 1][px - 1] !== 0;
  };
  // BFS over (px, py, dir) with turn count 0..2.
  const best = Array.from({length: ph}, () => Array.from({length: pw}, () => [9, 9, 9, 9]));
  const queue = [];
  for (let d = 0; d < 4; d++) {
    best[sy][sx][d] = 0;
    queue.push({x: sx, y: sy, d, turns: 0, path: [[sx, sy]]});
  }
  let qi = 0;
  while (qi < queue.length) {
    const cur = queue[qi++];
    const [dx, dy] = DIRS[cur.d];
    let nx = cur.x + dx, ny = cur.y + dy;
    while (nx >= 0 && ny >= 0 && nx < pw && ny < ph) {
      if (blocked(nx, ny)) break;
      const nextPath = [...cur.path, [nx, ny]];
      if (nx === tx && ny === ty) return nextPath;
      if (cur.turns < 2) {
        for (let nd = 0; nd < 4; nd++) {
          if (nd === cur.d || (DIRS[nd][0] === -dx && DIRS[nd][1] === -dy)) continue;
          const nt = cur.turns + 1;
          if (nt < best[ny][nx][nd]) {
            best[ny][nx][nd] = nt;
            queue.push({x: nx, y: ny, d: nd, turns: nt, path: nextPath});
          }
        }
      }
      nx += dx; ny += dy;
    }
  }
  return null;
}

/** Finds any valid pair on the board, returning {a: [x1,y1], b: [x2,y2], path} or null. */
export function findAnyPair(board) {
  const byKind = new Map();
  for (let y = 0; y < board.length; y++) {
    for (let x = 0; x < board[y].length; x++) {
      const v = board[y][x];
      if (!v) continue;
      if (!byKind.has(v)) byKind.set(v, []);
      byKind.get(v).push([x, y]);
    }
  }
  for (const list of byKind.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const path = findPath(board, list[i][0], list[i][1], list[j][0], list[j][1]);
        if (path) return {a: list[i], b: list[j], path};
      }
    }
  }
  return null;
}

export function applyGravity(board, mode) {
  const h = board.length, w = board[0].length;
  const next = board.map(r => [...r]);
  if (mode === 'down') {
    for (let x = 0; x < w; x++) {
      const col = [];
      for (let y = h - 1; y >= 0; y--) if (next[y][x]) col.push(next[y][x]);
      for (let y = h - 1; y >= 0; y--) next[y][x] = col[h - 1 - y] || 0;
    }
  } else if (mode === 'left') {
    for (let y = 0; y < h; y++) {
      const row = next[y].filter(Boolean);
      for (let x = 0; x < w; x++) next[y][x] = row[x] || 0;
    }
  }
  return next;
}

export function dealBoard(stageIdx = 0, random = Math.random) {
  const st = STAGES[Math.min(stageIdx, STAGES.length - 1)];
  const pairs = (st.w * st.h) / 2;
  const pool = [];
  for (let i = 0; i < pairs; i++) {
    const kind = 1 + (i % st.kinds);
    pool.push(kind, kind);
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const mixed = shuffle(pool, max => Math.floor(random() * max));
    const b = [];
    for (let y = 0; y < st.h; y++) b.push(mixed.slice(y * st.w, (y + 1) * st.w));
    if (findAnyPair(b)) return b;
  }
  const b = [];
  for (let y = 0; y < st.h; y++) b.push(pool.slice(y * st.w, (y + 1) * st.w));
  return b;
}

function reshuffleRemaining(board, random = Math.random) {
  const coords = [], vals = [];
  for (let y = 0; y < board.length; y++) {
    for (let x = 0; x < board[y].length; x++) {
      if (board[y][x]) { coords.push([x, y]); vals.push(board[y][x]); }
    }
  }
  if (coords.length < 2) return board;
  for (let attempt = 0; attempt < 25; attempt++) {
    const mixed = shuffle(vals, max => Math.floor(random() * max));
    const next = board.map(r => [...r]);
    coords.forEach(([x, y], i) => { next[y][x] = mixed[i]; });
    if (findAnyPair(next)) return next;
  }
  return board;
}

export default {
  id: 'mahjong', name: '麻将连连看', icon: 'puzzle', art: '🎋',
  accent: '#ed538c', accentLight: '#ffebd9', note: '两折以内配对消除', continuous: true,
  how: '点两张相同的牌，只要连线拐弯不超过 2 次（可绕外圈）就能消除。连续快速配对有连击加分，僵局会自动洗牌。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'mj-wrap';
    host.append(root);

    let stage, board, score, combo, lastMatchAt, picked, hintPair, skin = 'mahjong', shufflesLeft, statusText = '', linkTimer = 0, linkPath = null;

    const faces = () => skin === 'sweet' ? SWEET_FACES : MAHJONG_FACES;
    const remaining = () => board.reduce((s, r) => s + r.filter(Boolean).length, 0);
    const stageMeta = () => STAGES[Math.min(stage, STAGES.length - 1)];

    function render() {
      const h = board.length, w = board[0].length, list = faces(), left = remaining();
      const st = stageMeta();
      const hintSet = new Set(hintPair ? [`${hintPair.a[0]},${hintPair.a[1]}`, `${hintPair.b[0]},${hintPair.b[1]}`] : []);
      const cells = [];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const v = board[y][x];
          if (!v) {
            cells.push('<span class="mj-gap" aria-hidden="true"></span>');
          } else {
            const f = list[(v - 1) % list.length];
            const isPicked = picked && picked[0] === x && picked[1] === y;
            const isHint = hintSet.has(`${x},${y}`);
            cells.push(`<button type="button" class="mj-tile ${f.cls}${isPicked ? ' is-picked' : ''}${isHint ? ' is-hint' : ''}" data-mx="${x}" data-my="${y}" aria-label="${f.ch}">${f.ch}</button>`);
          }
        }
      }
      let svgLine = '';
      if (linkPath) {
        const pts = linkPath.map(([px, py]) => `${((px - 0.5) / w) * 100},${((py - 0.5) / h) * 100}`).join(' ');
        svgLine = `<svg class="mj-svg" viewBox="-8 -8 116 116" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" /></svg>`;
      }
      root.innerHTML = `
        <div class="mj-head">
          <span>第 ${stage + 1} 关 · ${st.label} · 剩 ${left} 张</span>
          <button type="button" class="combo-chip" data-mj-act="skin">${skin === 'mahjong' ? '换甜品牌' : '换麻将牌'}</button>
        </div>
        <div class="mj-stage" style="--mj-w:${w};--mj-h:${h}">
          <div class="mj-grid">${cells.join('')}</div>
          ${svgLine}
        </div>
        <div class="mj-status">${statusText}</div>
        <div class="mj-tools">
          <button type="button" class="chip-button" data-mj-act="hint">提示</button>
          <button type="button" class="chip-button" data-mj-act="shuffle" ${shufflesLeft > 0 ? '' : 'disabled'}>洗牌 (${shufflesLeft})</button>
        </div>`;
    }

    function ensurePlayable() {
      if (!remaining()) {
        stage++;
        shufflesLeft = 2;
        board = dealBoard(stage);
        picked = null; hintPair = null;
        statusText = `通关！进入第 ${stage + 1} 关（${stageMeta().label}）`;
        api.sound?.('win');
        return;
      }
      if (!findAnyPair(board)) {
        board = reshuffleRemaining(board);
        statusText = '没有可连的牌了，已自动洗牌';
        api.sound?.('slide');
      }
    }

    function tapTile(x, y) {
      if (!board[y]?.[x]) return;
      hintPair = null;
      if (!picked) {
        picked = [x, y];
        api.sound?.('tap');
        render();
        return;
      }
      if (picked[0] === x && picked[1] === y) {
        picked = null;
        render();
        return;
      }
      const path = findPath(board, picked[0], picked[1], x, y);
      if (path) {
        const [ax, ay] = picked;
        picked = null;
        linkPath = path;
        const now = Date.now();
        combo = now - lastMatchAt <= 4500 ? combo + 1 : 1;
        lastMatchAt = now;
        const pts = 10 + Math.min(20, (combo - 1) * 4);
        score += pts;
        api.score(score);
        statusText = combo >= 2 ? `${combo} 连消！+${pts}` : `+${pts}`;
        api.sound?.('match');
        render();
        win.clearTimeout(linkTimer);
        linkTimer = win.setTimeout(() => {
          board[ay][ax] = 0;
          board[y][x] = 0;
          linkPath = null;
          if (stageMeta().gravity !== 'none') board = applyGravity(board, stageMeta().gravity);
          ensurePlayable();
          render();
          api.save?.();
        }, 160);
      } else {
        picked = [x, y];
        api.sound?.('miss');
        render();
      }
    }

    root.addEventListener('click', e => {
      const tile = e.target.closest('[data-mx]');
      if (tile) { tapTile(Number(tile.dataset.mx), Number(tile.dataset.my)); return; }
      const act = e.target.closest('[data-mj-act]')?.dataset.mjAct;
      if (act === 'skin') { skin = skin === 'mahjong' ? 'sweet' : 'mahjong'; api.sound?.('tap'); render(); api.save?.(); }
      else if (act === 'hint') {
        hintPair = findAnyPair(board);
        if (hintPair) { api.sound?.('chime', {step: 4}); render(); }
      } else if (act === 'shuffle' && shufflesLeft > 0) {
        shufflesLeft--;
        board = reshuffleRemaining(board);
        picked = null; hintPair = null; statusText = '已重新洗牌';
        api.sound?.('slide'); render(); api.save?.();
      }
    });

    function restart() {
      win.clearTimeout(linkTimer);
      stage = 0; score = 0; combo = 0; lastMatchAt = 0; picked = null; hintPair = null; linkPath = null;
      shufflesLeft = 2; statusText = '';
      board = dealBoard(0);
      api.score(0);
      render();
    }

    if (saved?.board?.length) {
      stage = Number(saved.stage) || 0;
      board = saved.board;
      score = Number(saved.score) || 0;
      skin = saved.skin === 'sweet' ? 'sweet' : 'mahjong';
      shufflesLeft = Number.isFinite(saved.shufflesLeft) ? saved.shufflesLeft : 2;
      combo = 0; lastMatchAt = 0; picked = null; hintPair = null; linkPath = null; statusText = '';
      api.score(score);
      ensurePlayable();
      render();
    } else restart();

    return {
      restart,
      state: () => ({stage, board, score, skin, shufflesLeft}),
      dispose() { win.clearTimeout(linkTimer); root.remove(); },
    };
  },
};

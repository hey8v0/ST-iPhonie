// 经典海战 (Battleship vs AI): 8×8 fleet deployment + Hunt-and-Target tactical AI.
// Place 5 ships (or random deploy), then fire on enemy radar to sink all 5 enemy vessels first.

import {thinkDelay} from './kit.js';

export const BS_SIZE = 8;
export const FLEET_SPEC = Object.freeze([
  {id: 'cv', name: '航母', len: 4},
  {id: 'bb', name: '战列', len: 3},
  {id: 'ca', name: '巡洋', len: 3},
  {id: 'ss', name: '潜艇', len: 2},
  {id: 'dd', name: '驱逐', len: 2},
]);

export function shipCells(row, col, len, horiz, size = BS_SIZE) {
  const out = [];
  for (let i = 0; i < len; i++) {
    const r = horiz ? row : row + i;
    const c = horiz ? col + i : col;
    if (r < 0 || r >= size || c < 0 || c >= size) return null;
    out.push(r * size + c);
  }
  return out;
}

export function canPlaceShip(ships, shipId, row, col, horiz, size = BS_SIZE) {
  const spec = FLEET_SPEC.find(s => s.id === shipId);
  if (!spec) return null;
  const cells = shipCells(row, col, spec.len, horiz, size);
  if (!cells) return null;
  const occupied = new Set();
  for (const s of ships) {
    if (s.id === shipId) continue;
    for (const c of s.cells) occupied.add(c);
  }
  if (cells.some(c => occupied.has(c))) return null;
  return cells;
}

export function randomFleet(size = BS_SIZE, rng = Math.random) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const ships = [];
    let ok = true;
    for (const spec of FLEET_SPEC) {
      let placed = null;
      for (let t = 0; t < 80; t++) {
        const horiz = rng() < 0.5;
        const r = Math.floor(rng() * size);
        const c = Math.floor(rng() * size);
        const cells = canPlaceShip(ships, spec.id, r, c, horiz, size);
        if (cells) { placed = {id: spec.id, name: spec.name, len: spec.len, horiz, cells}; break; }
      }
      if (!placed) { ok = false; break; }
      ships.push(placed);
    }
    if (ok) return ships;
  }
  // Deterministic fallback rows
  return FLEET_SPEC.map((spec, idx) => ({
    id: spec.id, name: spec.name, len: spec.len, horiz: true,
    cells: shipCells(idx, 0, spec.len, true, size),
  }));
}

export function shipAt(ships, cell) {
  return ships.find(s => s.cells.includes(cell)) || null;
}

export function isShipSunk(ship, shots) {
  return ship.cells.every(c => shots[c] === 'hit');
}

/** Hunt-and-Target AI: pursues collinear unsunk hits along their axis, else orthogonal neighbors, else parity hunt. */
export function chooseAiShot(shots, playerShips, size = BS_SIZE, rng = Math.random) {
  const total = size * size;
  const unshot = idx => idx >= 0 && idx < total && !shots[idx];
  const sunkCells = new Set();
  for (const s of playerShips) {
    if (isShipSunk(s, shots)) for (const c of s.cells) sunkCells.add(c);
  }
  const activeHits = [];
  for (let i = 0; i < total; i++) {
    if (shots[i] === 'hit' && !sunkCells.has(i)) activeHits.push(i);
  }

  // 1. Directional line extension when >= 2 active hits align on the same row or column
  if (activeHits.length >= 2) {
    const hitSet = new Set(activeHits);
    const lineTargets = [];
    for (const h of activeHits) {
      const r = Math.floor(h / size), c = h % size;
      // Horizontal alignment
      if ((c > 0 && hitSet.has(h - 1)) || (c + 1 < size && hitSet.has(h + 1))) {
        if (c > 0 && unshot(h - 1)) lineTargets.push(h - 1);
        if (c + 1 < size && unshot(h + 1)) lineTargets.push(h + 1);
      }
      // Vertical alignment
      if ((r > 0 && hitSet.has(h - size)) || (r + 1 < size && hitSet.has(h + size))) {
        if (r > 0 && unshot(h - size)) lineTargets.push(h - size);
        if (r + 1 < size && unshot(h + size)) lineTargets.push(h + size);
      }
    }
    if (lineTargets.length) return lineTargets[Math.floor(rng() * lineTargets.length)];
  }

  // 2. Orthogonal neighbors of any unsunk hit
  if (activeHits.length) {
    const cands = [];
    for (const h of activeHits) {
      const r = Math.floor(h / size), c = h % size;
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < size && nc >= 0 && nc < size) {
          const idx = nr * size + nc;
          if (unshot(idx)) cands.push(idx);
        }
      }
    }
    if (cands.length) return cands[Math.floor(rng() * cands.length)];
  }

  // 3. Parity checkerboard hunt weighted by local open clearance
  const parity = [], fallback = [];
  for (let i = 0; i < total; i++) {
    if (!unshot(i)) continue;
    const r = Math.floor(i / size), c = i % size;
    let open = 0;
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < size && nc >= 0 && nc < size && unshot(nr * size + nc)) open++;
    }
    const item = {i, open};
    if ((r + c) % 2 === 0) parity.push(item);
    fallback.push(item);
  }
  const pool = parity.length ? parity : fallback;
  if (!pool.length) return -1;
  const maxOpen = Math.max(...pool.map(x => x.open));
  const best = pool.filter(x => x.open >= maxOpen - 1);
  return best[Math.floor(rng() * best.length)].i;
}

export default {
  id: 'battleship', name: '经典海战', icon: 'compass', art: '🚢',
  accent: '#367ce0', accentLight: '#d4f1ff',
  note: '排兵布阵，雷达盲打沉敌舰',
  how: '先在 8×8 海域排好 5 艘战舰（可点船改位置或一键随机），开战后点击敌方雷达开炮，率先击沉对方全部 5 艘战舰即胜！',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'bs-wrap';
    host.append(root);

    let phase = 'setup'; // 'setup' | 'battle' | 'over'
    let playerShips = [], enemyShips = [];
    let playerShots = {}, enemyShots = {};
    let selectedShipId = 'cv', horiz = true, busy = false, timer = 0;
    let lastPlayerShot = -1, lastEnemyShot = -1, sonarLeft = 1, sonarArmed = false, sonarCells = [];
    let banner = '点选战舰并轻点海域布阵，或直接随机布阵开战';

    const aliveCount = (ships, shots) => ships.filter(s => !isShipSunk(s, shots)).length;
    const shotCount = shots => Object.keys(shots).length;
    const hitCount = shots => Object.values(shots).filter(v => v === 'hit').length;

    function currentScore(won = false) {
      const sunkEnemy = enemyShips.length - aliveCount(enemyShips, playerShots);
      const hits = hitCount(playerShots);
      const base = hits * 4 + sunkEnemy * 15;
      if (!won) return base;
      const eff = Math.max(0, 64 - shotCount(playerShots));
      return base + eff * 2 + aliveCount(playerShips, enemyShots) * 12;
    }

    function placeSelected(cell) {
      if (phase !== 'setup') return;
      const hitShip = shipAt(playerShips, cell);
      if (hitShip && hitShip.id !== selectedShipId) {
        selectedShipId = hitShip.id;
        horiz = hitShip.horiz;
        api.sound('select');
        render();
        return;
      }
      const r = Math.floor(cell / BS_SIZE), c = cell % BS_SIZE;
      let nextHoriz = horiz;
      let cells = canPlaceShip(playerShips, selectedShipId, r, c, nextHoriz);
      if (!cells) {
        nextHoriz = !horiz;
        cells = canPlaceShip(playerShips, selectedShipId, r, c, nextHoriz);
      }
      if (!cells) {
        api.sound('warn');
        banner = '这里放不下这艘舰船，换个位置或旋转试试';
        render();
        return;
      }
      const ship = playerShips.find(s => s.id === selectedShipId);
      if (ship) { ship.cells = cells; ship.horiz = nextHoriz; horiz = nextHoriz; }
      api.sound('shipPlace');
      banner = `已部署 ${ship.name}（${nextHoriz ? '横向' : '纵向'}）`;
      render();
      api.save();
    }

    function rotateSelected() {
      if (phase !== 'setup') return;
      horiz = !horiz;
      const ship = playerShips.find(s => s.id === selectedShipId);
      if (ship?.cells?.length) {
        const anchor = ship.cells[0];
        const cells = canPlaceShip(playerShips, ship.id, Math.floor(anchor / BS_SIZE), anchor % BS_SIZE, horiz);
        if (cells) { ship.cells = cells; ship.horiz = horiz; }
      }
      api.sound('shipPlace');
      render();
      api.save();
    }

    function startBattle() {
      if (phase !== 'setup') return;
      phase = 'battle';
      enemyShips = randomFleet(BS_SIZE);
      playerShots = {};
      enemyShots = {};
      lastPlayerShot = -1;
      lastEnemyShot = -1;
      sonarLeft = 1;
      sonarArmed = false;
      sonarCells = [];
      busy = false;
      banner = '雷达就绪！点击敌方海域开炮（含 1 次声呐侦察）';
      api.sound('radar');
      api.score(0);
      render();
      api.save();
    }

    function finish(won) {
      phase = 'over';
      busy = false;
      const finalScore = currentScore(won);
      api.score(finalScore);
      api.sound(won ? 'win' : 'lose');
      render();
      api.save();
      const shots = shotCount(playerShots);
      const acc = shots ? Math.round((hitCount(playerShots) / shots) * 100) : 0;
      api.over({
        score: finalScore,
        title: won ? '全歼敌舰！' : '舰队沉没',
        note: won ? `共开火 ${shots} 发（命中率 ${acc}%）· 我方剩余 ${aliveCount(playerShips, enemyShots)} 艘` : `击沉敌舰 ${enemyShips.length - aliveCount(enemyShips, playerShots)}/5 艘`,
      });
    }

    function fireAt(cell) {
      if (phase !== 'battle' || busy) return;
      if (sonarArmed && sonarLeft > 0) {
        sonarArmed = false;
        sonarLeft--;
        const r = Math.min(BS_SIZE - 2, Math.floor(cell / BS_SIZE));
        const c = Math.min(BS_SIZE - 2, cell % BS_SIZE);
        sonarCells = [r * BS_SIZE + c, r * BS_SIZE + c + 1, (r + 1) * BS_SIZE + c, (r + 1) * BS_SIZE + c + 1];
        const enemySet = new Set(enemyShips.flatMap(s => s.cells));
        const found = sonarCells.filter(idx => enemySet.has(idx)).length;
        api.sound('radar');
        banner = found > 0 ? `声呐侦察回波：该 2×2 海域内发现 ${found} 格敌舰信号！请开炮` : '声呐侦察：该 2×2 海域内风平浪静，请开炮';
        render();
        api.save();
        return;
      }
      if (playerShots[cell]) return;
      sonarCells = [];
      const target = shipAt(enemyShips, cell);
      playerShots[cell] = target ? 'hit' : 'miss';
      lastPlayerShot = cell;
      if (target) {
        const sunk = isShipSunk(target, playerShots);
        api.sound(sunk ? 'shipSink' : 'shipHit');
        banner = sunk ? `命中要害！击沉敌方「${target.name}」！` : '命中敌舰！继续追击！';
      } else {
        api.sound('splash');
        banner = '落入海中，敌方反击中…';
      }
      api.score(currentScore(false));
      if (aliveCount(enemyShips, playerShots) === 0) {
        finish(true);
        return;
      }
      busy = true;
      render();
      api.save();

      win.clearTimeout(timer);
      timer = win.setTimeout(() => {
        timer = 0;
        if (phase !== 'battle') return;
        const aiCell = chooseAiShot(enemyShots, playerShips, BS_SIZE);
        if (aiCell >= 0) {
          const hitMe = shipAt(playerShips, aiCell);
          enemyShots[aiCell] = hitMe ? 'hit' : 'miss';
          lastEnemyShot = aiCell;
          if (hitMe) {
            const sunkMe = isShipSunk(hitMe, enemyShots);
            api.sound(sunkMe ? 'shipSink' : 'hullHit');
            banner = sunkMe ? `警报！我方「${hitMe.name}」被击沉！` : `我方「${hitMe.name}」中弹！轮到你开火`;
          } else {
            api.sound('splash');
            banner = target ? `${banner} 敌炮落空，轮到你！` : '敌炮落空！轮到你开火';
          }
        }
        busy = false;
        if (aliveCount(playerShips, enemyShots) === 0) {
          finish(false);
          return;
        }
        render();
        api.save();
      }, thinkDelay({fast: true}));
    }

    function hullClasses(ship, cellIdx) {
      if (!ship) return '';
      const pos = ship.cells.indexOf(cellIdx);
      const part = pos === 0 ? 'is-bow' : pos === ship.cells.length - 1 ? 'is-stern' : 'is-mid';
      return ` is-ship ${ship.horiz ? 'is-horiz' : 'is-vert'} ${part}`;
    }

    function render() {
      if (phase === 'setup') {
        const shipMap = new Map();
        for (const s of playerShips) for (const c of s.cells) shipMap.set(c, s);
        const cells = Array.from({length: BS_SIZE * BS_SIZE}, (_, i) => {
          const s = shipMap.get(i);
          const sel = s && s.id === selectedShipId;
          return `<button type="button" class="bs-cell${hullClasses(s, i)}${sel ? ' is-sel' : ''}" data-setup="${i}" aria-label="${s ? s.name : '海域格'}"></button>`;
        }).join('');
        const picker = FLEET_SPEC.map(s => `<button type="button" class="bs-ship-chip${s.id === selectedShipId ? ' is-sel' : ''}" data-pick="${s.id}">${s.name}<b>${s.len}</b></button>`).join('');
        root.innerHTML = `<div class="bs-banner">${banner}</div>
          <div class="bs-fleet-pick">${picker}</div>
          <div class="bs-grid is-setup" style="--bs-n:${BS_SIZE}" role="grid" aria-label="我方布阵海域">${cells}</div>
          <div class="bs-tools">
            <button type="button" class="chip-button" data-act="rotate">旋转：${horiz ? '横向' : '纵向'}</button>
            <button type="button" class="chip-button" data-act="random">随机布阵</button>
            <button type="button" class="primary bs-go" data-act="start">开战</button>
          </div>`;
        return;
      }

      const enemyAlive = aliveCount(enemyShips, playerShots);
      const myAlive = aliveCount(playerShips, enemyShots);
      const shots = shotCount(playerShots);
      const sunkEnemyMap = new Map();
      for (const s of enemyShips) if (isShipSunk(s, playerShots)) for (const c of s.cells) sunkEnemyMap.set(c, s);
      const enemyReveal = phase === 'over' ? new Map(enemyShips.flatMap(s => s.cells.map(c => [c, s]))) : null;

      const sonarSet = new Set(sonarCells);
      const enemyCells = Array.from({length: BS_SIZE * BS_SIZE}, (_, i) => {
        const st = playerShots[i] || '';
        const sunkShip = sunkEnemyMap.get(i);
        const revShip = !st ? enemyReveal?.get(i) : null;
        const last = i === lastPlayerShot;
        const ping = sonarSet.has(i);
        return `<button type="button" class="bs-cell${st ? ` is-${st}` : ''}${sunkShip ? `${hullClasses(sunkShip, i)} is-sunk` : ''}${revShip ? `${hullClasses(revShip, i)} is-reveal` : ''}${ping ? ' is-sonar' : ''}${last ? ' is-last' : ''}" data-fire="${i}"${(!sonarArmed && st) || phase !== 'battle' ? ' disabled' : ''} aria-label="敌方海域 ${i + 1}"></button>`;
      }).join('');

      const myShipMap = new Map();
      for (const s of playerShips) for (const c of s.cells) myShipMap.set(c, s);
      const mySunkSet = new Set();
      for (const s of playerShips) if (isShipSunk(s, enemyShots)) for (const c of s.cells) mySunkSet.add(c);
      const miniCells = Array.from({length: BS_SIZE * BS_SIZE}, (_, i) => {
        const st = enemyShots[i] || '';
        const ship = myShipMap.get(i);
        const sunk = mySunkSet.has(i);
        return `<i class="bs-mini-cell${hullClasses(ship, i)}${st ? ` is-${st}` : ''}${sunk ? ' is-sunk' : ''}${i === lastEnemyShot ? ' is-last' : ''}"></i>`;
      }).join('');

      const enemyTags = enemyShips.map(s => {
        const sunk = isShipSunk(s, playerShots);
        return `<span class="bs-tag${sunk ? ' is-sunk' : ''}">${s.name}<i>${'■'.repeat(s.len)}</i></span>`;
      }).join('');

      root.innerHTML = `<div class="bs-hud">
          <span class="bs-pill">敌舰余 <b>${enemyAlive}/5</b></span>
          <span class="bs-pill">炮弹 <b>${shots}</b></span>
          <button type="button" class="chip-button bs-sonar-btn${sonarArmed ? ' is-armed' : ''}" data-act="sonar"${phase !== 'battle' || busy || sonarLeft <= 0 ? ' disabled' : ''}>${sonarArmed ? '点海域扫描' : `声呐 ×${sonarLeft}`}</button>
        </div>
        <div class="bs-banner">${banner}</div>
        <div class="bs-grid is-radar" style="--bs-n:${BS_SIZE}" role="grid" aria-label="敌方雷达海域">${enemyCells}</div>
        <div class="bs-lower">
          <div class="bs-mini-box">
            <span class="bs-sub">我方海域</span>
            <div class="bs-mini-grid" style="--bs-n:${BS_SIZE}" aria-label="我方舰队战况">${miniCells}</div>
          </div>
          <div class="bs-status-box">
            <span class="bs-sub">敌舰情报</span>
            <div class="bs-tags">${enemyTags}</div>
          </div>
        </div>`;
    }

    root.addEventListener('click', e => {
      const setupCell = e.target.closest('[data-setup]')?.dataset.setup;
      if (setupCell != null) { placeSelected(Number(setupCell)); return; }
      const pick = e.target.closest('[data-pick]')?.dataset.pick;
      if (pick) {
        selectedShipId = pick;
        const s = playerShips.find(x => x.id === pick);
        if (s) horiz = s.horiz;
        api.sound('select');
        render();
        return;
      }
      const fireCell = e.target.closest('[data-fire]')?.dataset.fire;
      if (fireCell != null) { fireAt(Number(fireCell)); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'rotate') rotateSelected();
      else if (act === 'random') {
        playerShips = randomFleet(BS_SIZE);
        api.sound('deal');
        banner = '已随机部署全舰队，准备开战！';
        render();
        api.save();
      } else if (act === 'start') startBattle();
      else if (act === 'sonar' && phase === 'battle' && !busy && sonarLeft > 0) {
        sonarArmed = !sonarArmed;
        api.sound('radar');
        banner = sonarArmed ? '声呐已就绪！点击敌方任意海域扫描 2×2 区域（不耗回合）' : '已取消声呐，点击海域开炮';
        render();
      }
    });

    function reset(restore) {
      win.clearTimeout(timer); timer = 0; busy = false;
      if (restore && saved && Array.isArray(saved.playerShips) && saved.playerShips.length === FLEET_SPEC.length && saved.phase !== 'over') {
        phase = saved.phase === 'battle' ? 'battle' : 'setup';
        playerShips = saved.playerShips.map(s => ({...s, cells: s.cells.slice()}));
        enemyShips = Array.isArray(saved.enemyShips) ? saved.enemyShips.map(s => ({...s, cells: s.cells.slice()})) : [];
        playerShots = saved.playerShots && typeof saved.playerShots === 'object' ? {...saved.playerShots} : {};
        enemyShots = saved.enemyShots && typeof saved.enemyShots === 'object' ? {...saved.enemyShots} : {};
        selectedShipId = saved.selectedShipId || 'cv';
        horiz = saved.horiz !== false;
        lastPlayerShot = Number.isInteger(saved.lastPlayerShot) ? saved.lastPlayerShot : -1;
        lastEnemyShot = Number.isInteger(saved.lastEnemyShot) ? saved.lastEnemyShot : -1;
        sonarLeft = Number.isInteger(saved.sonarLeft) ? saved.sonarLeft : 1;
        sonarArmed = false; sonarCells = [];
        banner = saved.banner || (phase === 'battle' ? '继续指挥作战！' : '调整布阵或点击开战');
      } else {
        phase = 'setup';
        playerShips = randomFleet(BS_SIZE);
        enemyShips = [];
        playerShots = {};
        enemyShots = {};
        selectedShipId = 'cv';
        horiz = true;
        lastPlayerShot = -1;
        lastEnemyShot = -1;
        sonarLeft = 1; sonarArmed = false; sonarCells = [];
        banner = '点选战舰并轻点海域布阵，或直接随机布阵开战';
      }
      api.score(phase === 'battle' ? currentScore(false) : 0);
      render();
      api.save();
    }

    reset(true);
    return {
      restart: () => reset(false),
      state: () => ({phase, playerShips, enemyShips, playerShots, enemyShots, selectedShipId, horiz, lastPlayerShot, lastEnemyShot, sonarLeft, banner}),
      dispose: () => win.clearTimeout(timer),
    };
  },
};

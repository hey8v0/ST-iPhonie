// 宝石工坊 (Match-3 with Specials): 8×8 jewel swapping with Striped beams, 3×3 Bombs, Rainbow stars, Special+Special Mega Combos & cascading callouts!

import {canvas} from './kit.js';

export const M3_SIZE = 8;
export const M3_KINDS = 6;
const GEM_COLORS = ['#fa5252', '#228be6', '#40c057', '#fab005', '#be4bdb', '#f06595'];
const GEM_LIGHT = ['#ffa8a8', '#a5d8ff', '#b2f2bb', '#ffec99', '#eebefa', '#fcc2d7'];
const GEM_NAMES = ['红宝石', '蓝宝石', '翡翠', '黄晶', '紫晶', '粉钻'];

/** Generates per-stage objectives: target score + target gem color count + frost ice cells (Stage 2+). */
export function createStageMission(lv = 1, size = M3_SIZE, rng = Math.random) {
  const goal = 500 + lv * 340;
  const targetKind = (lv - 1) % M3_KINDS;
  const targetCount = 10 + Math.min(20, lv * 3);
  const ice = new Uint8Array(size * size);
  let iceTotal = 0;
  if (lv >= 2) {
    const want = Math.min(14, 2 + lv * 2);
    const pool = [];
    for (let r = 1; r < size - 1; r++) for (let c = 1; c < size - 1; c++) pool.push(r * size + c);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    for (let k = 0; k < Math.min(want, pool.length); k++) {
      ice[pool[k]] = lv >= 4 && k < 3 ? 2 : 1;
      iceTotal++;
    }
  }
  return {goal, targetKind, targetCount, collected: 0, ice, iceTotal};
}

function makeGem(kind, special = '') {
  return {kind, special};
}

/** Detects all horizontal & vertical runs >= 3 and returns `{cells: Set<number>, specials: [{at, kind, special}]}`. */
export function findMatchGroups(grid, size = M3_SIZE) {
  const hRuns = [], vRuns = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      const g = grid[r * size + c];
      if (!g || g.special === 'rainbow') { c++; continue; }
      let e = c + 1;
      while (e < size && grid[r * size + e] && grid[r * size + e].special !== 'rainbow' && grid[r * size + e].kind === g.kind) e++;
      if (e - c >= 3) hRuns.push({dir: 'h', kind: g.kind, cells: Array.from({length: e - c}, (_, k) => r * size + c + k)});
      c = e;
    }
  }
  for (let c = 0; c < size; c++) {
    let r = 0;
    while (r < size) {
      const g = grid[r * size + c];
      if (!g || g.special === 'rainbow') { r++; continue; }
      let e = r + 1;
      while (e < size && grid[e * size + c] && grid[e * size + c].special !== 'rainbow' && grid[e * size + c].kind === g.kind) e++;
      if (e - r >= 3) vRuns.push({dir: 'v', kind: g.kind, cells: Array.from({length: e - r}, (_, k) => (r + k) * size + c)});
      r = e;
    }
  }
  const allCells = new Set();
  const specials = [];
  const usedV = new Set();
  for (const h of hRuns) {
    for (const idx of h.cells) allCells.add(idx);
    const crossIdx = vRuns.findIndex((v, vi) => !usedV.has(vi) && v.kind === h.kind && v.cells.some(c => h.cells.includes(c)));
    if (crossIdx >= 0) {
      usedV.add(crossIdx);
      const v = vRuns[crossIdx];
      for (const idx of v.cells) allCells.add(idx);
      const pivot = v.cells.find(c => h.cells.includes(c));
      const totalLen = new Set([...h.cells, ...v.cells]).size;
      specials.push({at: pivot, kind: h.kind, special: totalLen >= 6 ? 'rainbow' : 'bomb'});
    } else if (h.cells.length >= 5) {
      specials.push({at: h.cells[2], kind: h.kind, special: 'rainbow'});
    } else if (h.cells.length === 4) {
      specials.push({at: h.cells[1], kind: h.kind, special: 'stripe-v'});
    }
  }
  vRuns.forEach((v, vi) => {
    for (const idx of v.cells) allCells.add(idx);
    if (usedV.has(vi)) return;
    if (v.cells.length >= 5) specials.push({at: v.cells[2], kind: v.kind, special: 'rainbow'});
    else if (v.cells.length === 4) specials.push({at: v.cells[1], kind: v.kind, special: 'stripe-h'});
  });
  return {cells: allCells, specials};
}

/** Finds all valid adjacent swaps (including Rainbow / Special+Special combos). */
export function findValidMoves(grid, size = M3_SIZE) {
  const moves = [];
  const tryPair = (a, b) => {
    const ga = grid[a], gb = grid[b];
    if (!ga || !gb) return;
    if (ga.special === 'rainbow' || gb.special === 'rainbow' || (ga.special && gb.special)) {
      moves.push([a, b]);
      return;
    }
    if (ga.kind === gb.kind) return;
    grid[a] = gb; grid[b] = ga;
    const hit = findMatchGroups(grid, size).cells.size > 0;
    grid[a] = ga; grid[b] = gb;
    if (hit) moves.push([a, b]);
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const i = r * size + c;
      if (c + 1 < size) tryPair(i, i + 1);
      if (r + 1 < size) tryPair(i, i + size);
    }
  }
  return moves;
}

/** Generates a fresh 8×8 board with zero initial matches and guaranteed >= 1 playable move. */
export function createMatch3Board(size = M3_SIZE, kinds = M3_KINDS, rng = Math.random) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const grid = Array(size * size).fill(null);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const banned = new Set();
        if (c >= 2 && grid[r * size + c - 1].kind === grid[r * size + c - 2].kind) banned.add(grid[r * size + c - 1].kind);
        if (r >= 2 && grid[(r - 1) * size + c].kind === grid[(r - 2) * size + c].kind) banned.add(grid[(r - 1) * size + c].kind);
        const choices = [];
        for (let k = 0; k < kinds; k++) if (!banned.has(k)) choices.push(k);
        grid[r * size + c] = makeGem(choices[Math.floor(rng() * choices.length)]);
      }
    }
    if (findValidMoves(grid, size).length > 0) return grid;
  }
  return Array.from({length: size * size}, (_, i) => makeGem((Math.floor(i / size) * 2 + (i % size)) % kinds));
}

const W = 320, CELL = W / M3_SIZE;

function drawGemShape(ctx, kind, cx, cy, rad) {
  ctx.beginPath();
  if (kind === 0) { // Ruby Diamond
    ctx.moveTo(cx, cy - rad); ctx.lineTo(cx + rad * 0.9, cy); ctx.lineTo(cx, cy + rad); ctx.lineTo(cx - rad * 0.9, cy);
  } else if (kind === 1) { // Sapphire Hexagon
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 - Math.PI / 6;
      const x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
  } else if (kind === 2) { // Emerald Drop
    ctx.moveTo(cx, cy - rad);
    ctx.quadraticCurveTo(cx + rad, cy + rad * 0.1, cx, cy + rad);
    ctx.quadraticCurveTo(cx - rad, cy + rad * 0.1, cx, cy - rad);
  } else if (kind === 3) { // Topaz 4-Point Star
    for (let i = 0; i < 8; i++) {
      const r = i % 2 === 0 ? rad : rad * 0.46;
      const a = (i * Math.PI) / 4 - Math.PI / 2;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
  } else if (kind === 4) { // Amethyst Octagon
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      const x = cx + Math.cos(a) * rad * 0.94, y = cy + Math.sin(a) * rad * 0.94;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
  } else { // Pearl / Rose Rounded Square
    const r = rad * 0.82;
    ctx.roundRect ? ctx.roundRect(cx - r, cy - r, r * 2, r * 2, 6) : ctx.rect(cx - r, cy - r, r * 2, r * 2);
  }
  ctx.closePath();
}

export default {
  id: 'match3', name: '宝石工坊', icon: 'gem', art: '💎',
  accent: '#ec488a', accentLight: '#ffe6cc',
  note: '4连条纹·5连彩虹·超级合体爆破',
  how: '滑动或点选相邻宝石交换消除：4 连合成条纹激光、L/T 字合成 3×3 炸弹、5 连合成彩虹星核。条纹+炸弹触发 3×3 超级十字激光，双炸弹触发 5×5 核爆！',
  make({doc, win, host, api, saved}) {
    const wrap = doc.createElement('div');
    wrap.className = 'm3-wrap';
    wrap.innerHTML = `<div class="m3-hud">
      <span class="m3-pill">第 <b data-m3-lvl>1</b> 关</span>
      <span class="m3-pill">目标 <b data-m3-goal>600</b></span>
      <span class="m3-pill">步数 <b data-m3-moves>18</b></span>
    </div>
    <div class="m3-mission" data-m3-mission></div>
    <div class="m3-stage"></div>
    <div class="m3-tools">
      <button type="button" class="chip-button" data-m3-hint>提示</button>
      <span class="m3-note" data-m3-note>滑动或点选两颗相邻宝石交换</span>
    </div>`;
    host.append(wrap);

    const lvlEl = wrap.querySelector('[data-m3-lvl]');
    const goalEl = wrap.querySelector('[data-m3-goal]');
    const movesEl = wrap.querySelector('[data-m3-moves]');
    const missionEl = wrap.querySelector('[data-m3-mission]');
    const noteEl = wrap.querySelector('[data-m3-note]');
    const hintBtn = wrap.querySelector('[data-m3-hint]');
    const stage = wrap.querySelector('.m3-stage');
    const {canvas: c, g: ctx} = canvas(doc, W, W, {alpha: false});
    stage.append(c);

    const ac = new win.AbortController();
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    let grid = [], level = 1, score = 0, levelScore = 0, goal = 600, movesLeft = 18, charge = 0;
    let mission = createStageMission(1);
    let selected = -1, hintPair = null, anim = null, busy = false, dead = false;
    let fxList = [], raf = 0, last = 0, dragStart = null, shakeT = 0;

    const movesFor = lv => Math.max(15, 21 - Math.floor(lv / 3));
    const iceLeft = () => {
      let n = 0;
      for (let i = 0; i < mission.ice.length; i++) if (mission.ice[i] > 0) n++;
      return n;
    };
    const missionComplete = () => levelScore >= goal && mission.collected >= mission.targetCount && iceLeft() === 0;

    function syncHud(msg = '') {
      lvlEl.textContent = String(level);
      goalEl.textContent = `${levelScore}/${goal}`;
      movesEl.textContent = String(movesLeft);
      if (missionEl) {
        const remIce = iceLeft();
        const gemDone = mission.collected >= mission.targetCount;
        const dot = `<i class="m3-mdot" style="background:${GEM_COLORS[mission.targetKind]}"></i>`;
        missionEl.innerHTML = `<span class="m3-mchip${gemDone ? ' is-done' : ''}">${dot}${GEM_NAMES[mission.targetKind]} ${Math.min(mission.collected, mission.targetCount)}/${mission.targetCount}</span>`
          + (mission.iceTotal ? `<span class="m3-mchip${remIce === 0 ? ' is-done' : ''}">❄ 破冰 ${mission.iceTotal - remIce}/${mission.iceTotal}</span>` : '');
      }
      if (msg) noteEl.textContent = msg;
    }

    function addCallout(text, color = '#ffe066', y = W * 0.44) {
      fxList.push({kind: 'callout', text, color, x: W / 2, y, life: 0.78, dur: 0.78});
    }

    function expandSpecials(seedSet) {
      const cleared = new Set(seedSet);
      const queue = [...seedSet];
      while (queue.length) {
        const idx = queue.shift();
        const g = grid[idx];
        if (!g?.special) continue;
        const r = Math.floor(idx / M3_SIZE), col = idx % M3_SIZE;
        if (g.special === 'stripe-h') {
          fxList.push({kind: 'beam-h', row: r, life: 0.28, color: GEM_COLORS[g.kind]});
          for (let x = 0; x < M3_SIZE; x++) {
            const ni = r * M3_SIZE + x;
            if (!cleared.has(ni)) { cleared.add(ni); queue.push(ni); }
          }
        } else if (g.special === 'stripe-v') {
          fxList.push({kind: 'beam-v', col, life: 0.28, color: GEM_COLORS[g.kind]});
          for (let y = 0; y < M3_SIZE; y++) {
            const ni = y * M3_SIZE + col;
            if (!cleared.has(ni)) { cleared.add(ni); queue.push(ni); }
          }
        } else if (g.special === 'bomb') {
          fxList.push({kind: 'ring', x: (col + 0.5) * CELL, y: (r + 0.5) * CELL, life: 0.32, color: '#ffd43b'});
          for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
            const nr = r + dr, nc = col + dc;
            if (nr >= 0 && nr < M3_SIZE && nc >= 0 && nc < M3_SIZE) {
              const ni = nr * M3_SIZE + nc;
              if (!cleared.has(ni)) { cleared.add(ni); queue.push(ni); }
            }
          }
        }
      }
      return cleared;
    }

    function runCascade(combo = 1, forcedClear = null, forcedSpawns = [], calloutText = '') {
      let toClear = forcedClear;
      let spawns = forcedSpawns;
      if (!toClear) {
        const found = findMatchGroups(grid, M3_SIZE);
        if (!found.cells.size) {
          busy = false;
          if (missionComplete()) {
            const bonus = movesLeft * 40 + 120;
            score += bonus;
            level++;
            levelScore = 0;
            mission = createStageMission(level);
            goal = mission.goal;
            movesLeft = movesFor(level);
            api.score(score);
            api.sound('stageClear');
            addCallout(`关卡达成！进入第 ${level} 关`, '#69db7c', W * 0.48);
            syncHud(`目标达成！步数奖励 +${bonus}，第 ${level} 关开启`);
            api.save();
            return;
          }
          if (movesLeft <= 0) {
            dead = true;
            api.sound('lose');
            api.over({score, title: '步数用尽', note: `闯至第 ${level} 关 · 总分 ${score}`});
            return;
          }
          if (!findValidMoves(grid, M3_SIZE).length) {
            grid = createMatch3Board(M3_SIZE, M3_KINDS);
            addCallout('重排宝石！', '#74c0fc');
            syncHud('已无可用步，自动重排宝石！');
            api.sound('deal');
          }
          api.save();
          return;
        }
        toClear = expandSpecials(found.cells);
        spawns = found.specials;
      }

      const gained = toClear.size * 15 * combo;
      score += gained;
      levelScore += gained;
      charge = Math.min(100, charge + toClear.size * 4 + (combo > 1 ? 10 : 0));
      api.score(score);
      let hadRainbow = false, hadBomb = false, hadStripe = false, brokeIce = 0, panSum = 0;
      for (const idx of toClear) {
        panSum += ((idx % M3_SIZE) / (M3_SIZE - 1)) * 2 - 1;
        const g = grid[idx];
        const sp = g?.special;
        if (sp === 'rainbow') hadRainbow = true;
        else if (sp === 'bomb') hadBomb = true;
        else if (sp === 'stripe-h' || sp === 'stripe-v') hadStripe = true;
        if (g && g.kind === mission.targetKind) mission.collected++;
        if (mission.ice[idx] > 0) {
          mission.ice[idx]--;
          brokeIce++;
        }
      }
      const pan = toClear.size ? panSum / toClear.size : 0;
      if (hadRainbow) api.sound('rainbow', {pan});
      else if (hadBomb) api.sound('bomb', {pan});
      else if (hadStripe) api.sound('stripe', {pan});
      if (brokeIce) api.sound('brickBreak', {pan});
      api.sound('gemClear', {combo, pan});
      if ((hadRainbow || hadBomb || combo >= 3) && !reduced()) shakeT = Math.max(shakeT, hadRainbow ? 0.28 : 0.18);
      if (calloutText) addCallout(calloutText, '#ffe066');
      else if (brokeIce && combo === 1) addCallout(`破冰 ×${brokeIce}!`, '#74c0fc');
      else if (combo >= 2) addCallout(combo >= 4 ? `华丽连击 ×${combo}!` : `连击 ×${combo} +${gained}`, combo >= 4 ? '#ff8787' : '#ffe066');
      syncHud(combo > 1 ? `${combo} 连锁！+${gained}` : brokeIce ? `碎冰 ${brokeIce} 格 +${gained}` : `消除 ${toClear.size} 颗宝石 +${gained}`);

      for (const idx of toClear) {
        const g = grid[idx];
        if (g && !reduced()) {
          const px = ((idx % M3_SIZE) + 0.5) * CELL, py = (Math.floor(idx / M3_SIZE) + 0.5) * CELL;
          const col = g.special === 'rainbow' ? '#ffffff' : GEM_COLORS[g.kind];
          fxList.push({kind: 'pop', x: px, y: py, life: 0.26, color: col});
          if (fxList.length < 72) {
            for (let s = 0; s < 3; s++) {
              const a = (s * 2.1) + idx * 0.7, sp = 42 + (s * 22);
              fxList.push({kind: 'shard', x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 18, life: 0.34, color: s === 0 ? '#ffffff' : col});
            }
          }
        }
        grid[idx] = null;
      }
      for (const sp of spawns) grid[sp.at] = makeGem(sp.kind, sp.special);
      // Full rainbow charge gifts a free Rainbow Star Core on a random plain gem!
      if (charge >= 100) {
        const plains = [];
        for (let i = 0; i < M3_SIZE * M3_SIZE; i++) if (grid[i] && !grid[i].special) plains.push(i);
        if (plains.length) {
          charge = 0;
          const giftIdx = plains[Math.floor(Math.random() * plains.length)];
          grid[giftIdx].special = 'rainbow';
          fxList.push({kind: 'ring', x: ((giftIdx % M3_SIZE) + 0.5) * CELL, y: (Math.floor(giftIdx / M3_SIZE) + 0.5) * CELL, life: 0.38, color: '#ffffff'});
          addCallout('充能满格 · 赐予彩虹星核!', '#74c0fc', W * 0.3);
          api.sound('rainbow');
        }
      }

      const drops = [];
      for (let col = 0; col < M3_SIZE; col++) {
        let write = M3_SIZE - 1;
        for (let r = M3_SIZE - 1; r >= 0; r--) {
          const g = grid[r * M3_SIZE + col];
          if (g) {
            if (write !== r) {
              grid[write * M3_SIZE + col] = g;
              grid[r * M3_SIZE + col] = null;
              drops.push({idx: write * M3_SIZE + col, fromRow: r, toRow: write});
            }
            write--;
          }
        }
        for (let r = write; r >= 0; r--) {
          grid[r * M3_SIZE + col] = makeGem(Math.floor(Math.random() * M3_KINDS));
          drops.push({idx: r * M3_SIZE + col, fromRow: r - (write + 1), toRow: r});
        }
      }

      anim = {type: 'drop', t: 0, dur: 0.18, drops, next: () => runCascade(combo + 1)};
    }

    function attemptSwap(a, b) {
      if (busy || dead || a === b) return;
      const ar = Math.floor(a / M3_SIZE), ac2 = a % M3_SIZE;
      const br = Math.floor(b / M3_SIZE), bc2 = b % M3_SIZE;
      if (Math.abs(ar - br) + Math.abs(ac2 - bc2) !== 1) return;
      selected = -1; hintPair = null; busy = true;

      const ga = grid[a], gb = grid[b];
      const bothSpecial = Boolean(ga?.special && gb?.special);
      const hasRainbow = ga?.special === 'rainbow' || gb?.special === 'rainbow';
      grid[a] = gb; grid[b] = ga;
      const valid = hasRainbow || bothSpecial || findMatchGroups(grid, M3_SIZE).cells.size > 0;

      if (!valid) {
        grid[a] = ga; grid[b] = gb;
        api.sound('gemBad');
        anim = {type: 'bounce', a, b, t: 0, dur: 0.2, next: () => { busy = false; }};
        return;
      }

      movesLeft = Math.max(0, movesLeft - 1);
      syncHud();
      api.sound('gemSwap');

      anim = {
        type: 'swap', a, b, t: 0, dur: 0.13,
        next: () => {
          if (hasRainbow) {
            const other = ga.special === 'rainbow' ? gb : ga;
            const targetKind = other.kind;
            const hit = new Set([a, b]);
            let label = '彩虹星核清色！';
            if (ga.special === 'rainbow' && gb.special === 'rainbow') {
              for (let i = 0; i < M3_SIZE * M3_SIZE; i++) hit.add(i);
              label = '双彩虹全盘大爆破！';
            } else {
              for (let i = 0; i < M3_SIZE * M3_SIZE; i++) {
                if (grid[i] && grid[i].kind === targetKind) {
                  if (other.special === 'bomb') grid[i].special = 'bomb';
                  else if (other.special?.startsWith('stripe')) grid[i].special = i % 2 ? 'stripe-h' : 'stripe-v';
                  hit.add(i);
                }
              }
              if (other.special) label = '彩虹 × 特殊连锁狂爆！';
            }
            fxList.push({kind: 'ring', x: ((b % M3_SIZE) + 0.5) * CELL, y: (Math.floor(b / M3_SIZE) + 0.5) * CELL, life: 0.36, color: '#ffffff'});
            runCascade(1, expandSpecials(hit), [], label);
          } else if (bothSpecial) {
            const hit = new Set([a, b]);
            const r = Math.floor(b / M3_SIZE), col = b % M3_SIZE;
            const bothBomb = ga.special === 'bomb' && gb.special === 'bomb';
            const hasBomb = ga.special === 'bomb' || gb.special === 'bomb';
            if (bothBomb) {
              // 5x5 nuclear bomb blast!
              for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
                const nr = r + dr, nc = col + dc;
                if (nr >= 0 && nr < M3_SIZE && nc >= 0 && nc < M3_SIZE) hit.add(nr * M3_SIZE + nc);
              }
              fxList.push({kind: 'ring', x: (col + 0.5) * CELL, y: (r + 0.5) * CELL, life: 0.38, color: '#ff8787'});
              runCascade(1, expandSpecials(hit), [], '双炸弹 5×5 核爆！');
            } else if (hasBomb) {
              // 3-row x 3-col giant cross laser!
              for (let d = -1; d <= 1; d++) {
                if (r + d >= 0 && r + d < M3_SIZE) {
                  fxList.push({kind: 'beam-h', row: r + d, life: 0.32, color: '#ffd43b'});
                  for (let x = 0; x < M3_SIZE; x++) hit.add((r + d) * M3_SIZE + x);
                }
                if (col + d >= 0 && col + d < M3_SIZE) {
                  fxList.push({kind: 'beam-v', col: col + d, life: 0.32, color: '#ffd43b'});
                  for (let y = 0; y < M3_SIZE; y++) hit.add(y * M3_SIZE + (col + d));
                }
              }
              runCascade(1, expandSpecials(hit), [], '3×3 超级十字激光！');
            } else {
              for (let x = 0; x < M3_SIZE; x++) hit.add(r * M3_SIZE + x);
              for (let y = 0; y < M3_SIZE; y++) hit.add(y * M3_SIZE + col);
              fxList.push({kind: 'beam-h', row: r, life: 0.3, color: '#74c0fc'});
              fxList.push({kind: 'beam-v', col, life: 0.3, color: '#74c0fc'});
              runCascade(1, expandSpecials(hit), [], '十字激光齐射！');
            }
          } else {
            runCascade(1);
          }
        },
      };
    }

    function drawOneGem(g, x, y, pulse = 0, now = 0) {
      if (!g) return;
      const cx = x + CELL / 2, cy = y + CELL / 2, rad = CELL * 0.38;
      if (g.special === 'rainbow') {
        const spin = now / 450;
        const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.4, '#ffd43b');
        grad.addColorStop(0.72, '#f06595');
        grad.addColorStop(1, '#339af0');
        ctx.fillStyle = grad;
        ctx.beginPath(); ctx.arc(cx, cy, rad * (0.95 + pulse * 0.08), 0, Math.PI * 2); ctx.fill();
        // Rotating prismatic star rays
        ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = spin + (i * Math.PI) / 3;
          ctx.moveTo(cx + Math.cos(a) * rad * 0.32, cy + Math.sin(a) * rad * 0.32);
          ctx.lineTo(cx + Math.cos(a) * rad * 0.96, cy + Math.sin(a) * rad * 0.96);
        }
        ctx.stroke();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(cx, cy, rad * 0.96, 0, Math.PI * 2); ctx.stroke();
        return;
      }
      const k = g.kind % GEM_COLORS.length;
      const r = rad * (1 + pulse * 0.06);
      // Soft drop shadow
      ctx.fillStyle = 'rgba(6,10,24,0.34)';
      drawGemShape(ctx, k, cx, cy + 2, r);
      ctx.fill();
      // Luminous gradient facet fill
      const grd = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
      grd.addColorStop(0, GEM_LIGHT[k]);
      grd.addColorStop(0.42, GEM_COLORS[k]);
      grd.addColorStop(1, GEM_COLORS[k]);
      ctx.fillStyle = grd;
      drawGemShape(ctx, k, cx, cy, r);
      ctx.fill();
      // Inner carved table facet
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      drawGemShape(ctx, k, cx, cy, r * 0.56);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.3;
      drawGemShape(ctx, k, cx, cy, r);
      ctx.stroke();
      // Specular glint
      ctx.fillStyle = 'rgba(255,255,255,0.52)';
      ctx.beginPath(); ctx.arc(cx - r * 0.28, cy - r * 0.28, r * 0.2, 0, Math.PI * 2); ctx.fill();

      if (g.special === 'stripe-h') {
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.moveTo(cx - rad * 0.85, cy - 3); ctx.lineTo(cx + rad * 0.85, cy - 3); ctx.moveTo(cx - rad * 0.85, cy + 3); ctx.lineTo(cx + rad * 0.85, cy + 3); ctx.stroke();
      } else if (g.special === 'stripe-v') {
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.moveTo(cx - 3, cy - rad * 0.85); ctx.lineTo(cx - 3, cy + rad * 0.85); ctx.moveTo(cx + 3, cy - rad * 0.85); ctx.lineTo(cx + 3, cy + rad * 0.85); ctx.stroke();
      } else if (g.special === 'bomb') {
        ctx.strokeStyle = '#fff3bf'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.arc(cx, cy, rad * (0.94 + Math.sin(now / 150) * 0.06), 0, Math.PI * 2); ctx.stroke();
      }
    }

    function draw(now) {
      if (!ctx) return;
      ctx.save();
      if (shakeT > 0 && !reduced()) {
        const mag = shakeT * 18;
        ctx.translate(Math.sin(now * 0.08) * mag, Math.cos(now * 0.065) * mag);
      }
      ctx.fillStyle = '#151929';
      ctx.fillRect(0, 0, W, W);

      for (let r = 0; r < M3_SIZE; r++) {
        for (let col = 0; col < M3_SIZE; col++) {
          const idx = r * M3_SIZE + col;
          ctx.fillStyle = (r + col) % 2 === 0 ? '#1f253c' : '#191f33';
          ctx.fillRect(col * CELL, r * CELL, CELL, CELL);
          const frost = mission.ice[idx];
          if (frost > 0) {
            ctx.fillStyle = frost >= 2 ? 'rgba(116,216,255,0.42)' : 'rgba(148,226,255,0.24)';
            ctx.fillRect(col * CELL + 2, r * CELL + 2, CELL - 4, CELL - 4);
            ctx.strokeStyle = frost >= 2 ? '#a5f3fc' : 'rgba(165,243,252,0.72)';
            ctx.lineWidth = frost >= 2 ? 2.2 : 1.3;
            ctx.strokeRect(col * CELL + 2.5, r * CELL + 2.5, CELL - 5, CELL - 5);
          }
        }
      }
      // Subtle stage progress strip along top + rainbow charge gauge along bottom
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, 0, W, 3);
      ctx.fillStyle = '#ff922b';
      ctx.fillRect(0, 0, W * Math.min(1, levelScore / Math.max(1, goal)), 3);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, W - 3, W, 3);
      const rg = ctx.createLinearGradient(0, W - 3, W, W - 3);
      rg.addColorStop(0, '#74c0fc'); rg.addColorStop(0.5, '#f06595'); rg.addColorStop(1, '#ffd43b');
      ctx.fillStyle = rg;
      ctx.fillRect(0, W - 3, W * (charge / 100), 3);

      const pulse = Math.sin(now / 180);
      const dropMap = new Map();
      if (anim?.type === 'drop') {
        const p = Math.min(1, anim.t / anim.dur);
        const ease = 1 - (1 - p) * (1 - p);
        for (const d of anim.drops) dropMap.set(d.idx, d.fromRow + (d.toRow - d.fromRow) * ease);
      }

      for (let i = 0; i < M3_SIZE * M3_SIZE; i++) {
        const g = grid[i];
        if (!g) continue;
        let x = (i % M3_SIZE) * CELL;
        let y = (dropMap.has(i) ? dropMap.get(i) : Math.floor(i / M3_SIZE)) * CELL;

        if (anim && (anim.type === 'swap' || anim.type === 'bounce') && (i === anim.a || i === anim.b)) {
          const other = i === anim.a ? anim.b : anim.a;
          const ox = (other % M3_SIZE) * CELL, oy = Math.floor(other / M3_SIZE) * CELL;
          const p = Math.min(1, anim.t / anim.dur);
          if (anim.type === 'swap') {
            x = ox + (x - ox) * p;
            y = oy + (y - oy) * p;
          } else {
            const k = Math.sin(p * Math.PI) * 0.42;
            x = x + (ox - x) * k;
            y = y + (oy - y) * k;
          }
        }

        if (i === selected) {
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.fillRect((i % M3_SIZE) * CELL + 2, Math.floor(i / M3_SIZE) * CELL + 2, CELL - 4, CELL - 4);
        }
        if (hintPair && (i === hintPair[0] || i === hintPair[1])) {
          ctx.strokeStyle = '#ffe066'; ctx.lineWidth = 2.5;
          ctx.strokeRect((i % M3_SIZE) * CELL + 3, Math.floor(i / M3_SIZE) * CELL + 3, CELL - 6, CELL - 6);
        }
        drawOneGem(g, x, y, i === selected ? 0.8 + pulse * 0.2 : 0, now);
      }

      // Special beams, blast rings, pops & floating callouts
      for (const fx of fxList) {
        const alpha = Math.min(1, fx.life * 4);
        ctx.save();
        ctx.globalAlpha = alpha;
        if (fx.kind === 'beam-h') {
          ctx.fillStyle = fx.color;
          ctx.fillRect(0, fx.row * CELL + CELL * 0.22, W, CELL * 0.56);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, fx.row * CELL + CELL * 0.4, W, CELL * 0.2);
        } else if (fx.kind === 'beam-v') {
          ctx.fillStyle = fx.color;
          ctx.fillRect(fx.col * CELL + CELL * 0.22, 0, CELL * 0.56, W);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(fx.col * CELL + CELL * 0.4, 0, CELL * 0.2, W);
        } else if (fx.kind === 'ring') {
          ctx.strokeStyle = fx.color; ctx.lineWidth = 4;
          ctx.beginPath(); ctx.arc(fx.x, fx.y, (0.38 - fx.life) * 260 + 18, 0, Math.PI * 2); ctx.stroke();
        } else if (fx.kind === 'pop') {
          ctx.fillStyle = fx.color;
          ctx.beginPath(); ctx.arc(fx.x, fx.y, (0.26 - fx.life) * 65 + 6, 0, Math.PI * 2); ctx.fill();
        } else if (fx.kind === 'shard') {
          const r = 5.5 * Math.min(1, fx.life * 3.5);
          ctx.fillStyle = fx.color;
          ctx.beginPath();
          ctx.moveTo(fx.x, fx.y - r); ctx.lineTo(fx.x + r * 0.4, fx.y); ctx.lineTo(fx.x, fx.y + r); ctx.lineTo(fx.x - r * 0.4, fx.y);
          ctx.closePath(); ctx.fill();
        } else if (fx.kind === 'callout') {
          const rise = (1 - fx.life / fx.dur) * 24;
          ctx.fillStyle = 'rgba(10,14,32,0.88)';
          ctx.beginPath(); ctx.roundRect(W / 2 - 110, fx.y - rise - 15, 220, 30, 15); ctx.fill();
          ctx.strokeStyle = fx.color; ctx.lineWidth = 1.8; ctx.stroke();
          ctx.fillStyle = fx.color;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.font = 'bold 14px system-ui, sans-serif';
          ctx.fillText(fx.text, fx.x, fx.y - rise + 0.5);
        }
        ctx.restore();
      }
      ctx.restore();
    }

    function loop(now) {
      raf = win.requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      if (shakeT > 0) shakeT = Math.max(0, shakeT - dt);
      if (anim) {
        anim.t += dt;
        if (anim.t >= anim.dur) {
          const next = anim.next;
          anim = null;
          next?.();
        }
      }
      for (let i = fxList.length - 1; i >= 0; i--) {
        const fx = fxList[i];
        fx.life -= dt;
        if (fx.kind === 'shard') { fx.x += fx.vx * dt; fx.y += fx.vy * dt; fx.vy += 120 * dt; }
        if (fx.life <= 0) fxList.splice(i, 1);
      }
      draw(now);
    }

    function cellAt(e) {
      const r = c.getBoundingClientRect();
      const col = Math.floor(((e.clientX - r.left) / (r.width || 1)) * M3_SIZE);
      const row = Math.floor(((e.clientY - r.top) / (r.height || 1)) * M3_SIZE);
      if (row < 0 || row >= M3_SIZE || col < 0 || col >= M3_SIZE) return -1;
      return row * M3_SIZE + col;
    }

    c.addEventListener('pointerdown', e => {
      if (busy || dead) return;
      const idx = cellAt(e);
      if (idx < 0) return;
      e.preventDefault();
      dragStart = {idx, x: e.clientX, y: e.clientY, swapped: false};
      try { c.setPointerCapture?.(e.pointerId); } catch {}
    }, {signal: ac.signal});
    c.addEventListener('pointermove', e => {
      if (!dragStart || dragStart.swapped || busy || dead) return;
      const dx = e.clientX - dragStart.x, dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) < 16) return;
      const r = Math.floor(dragStart.idx / M3_SIZE), col = dragStart.idx % M3_SIZE;
      let nr = r, nc = col;
      if (Math.abs(dx) > Math.abs(dy)) nc += dx > 0 ? 1 : -1;
      else nr += dy > 0 ? 1 : -1;
      dragStart.swapped = true;
      if (nr >= 0 && nr < M3_SIZE && nc >= 0 && nc < M3_SIZE) attemptSwap(dragStart.idx, nr * M3_SIZE + nc);
    }, {signal: ac.signal});
    c.addEventListener('pointerup', () => {
      if (!dragStart) return;
      const {idx, swapped} = dragStart;
      dragStart = null;
      if (swapped || busy || dead) return;
      if (selected < 0) { selected = idx; api.sound('select'); }
      else if (selected === idx) { selected = -1; }
      else {
        const sr = Math.floor(selected / M3_SIZE), sc = selected % M3_SIZE;
        const r = Math.floor(idx / M3_SIZE), col = idx % M3_SIZE;
        if (Math.abs(sr - r) + Math.abs(sc - col) === 1) attemptSwap(selected, idx);
        else { selected = idx; api.sound('select'); }
      }
    }, {signal: ac.signal});
    c.addEventListener('pointercancel', () => { dragStart = null; }, {signal: ac.signal});

    hintBtn.addEventListener('click', () => {
      if (busy || dead) return;
      const moves = findValidMoves(grid, M3_SIZE);
      if (moves.length) {
        hintPair = moves[0];
        api.sound('open');
        syncHud('已为你标出一组可消除的宝石');
      }
    }, {signal: ac.signal});

    function reset(restore) {
      anim = null; busy = false; dead = false; selected = -1; hintPair = null; fxList = []; dragStart = null; shakeT = 0; charge = 0;
      if (restore && saved && Array.isArray(saved.grid) && saved.grid.length === M3_SIZE * M3_SIZE && saved.movesLeft > 0) {
        grid = saved.grid.map(g => g ? {...g} : makeGem(0));
        level = Math.max(1, Number(saved.level) || 1);
        score = Math.max(0, Number(saved.score) || 0);
        levelScore = Math.max(0, Number(saved.levelScore) || 0);
        const defM = createStageMission(level);
        if (saved.mission && Array.isArray(saved.mission.ice) && saved.mission.ice.length === M3_SIZE * M3_SIZE) {
          mission = {
            goal: Math.max(300, Number(saved.mission.goal) || defM.goal),
            targetKind: Math.max(0, Math.min(M3_KINDS - 1, Number(saved.mission.targetKind) || 0)),
            targetCount: Math.max(4, Number(saved.mission.targetCount) || defM.targetCount),
            collected: Math.max(0, Number(saved.mission.collected) || 0),
            ice: Uint8Array.from(saved.mission.ice, v => Math.max(0, Math.min(2, Number(v) || 0))),
            iceTotal: Math.max(0, Number(saved.mission.iceTotal) || 0),
          };
        } else {
          mission = defM;
        }
        goal = Math.max(300, Number(saved.goal) || mission.goal);
        movesLeft = Math.max(1, Number(saved.movesLeft) || movesFor(level));
        charge = Math.max(0, Math.min(99, Number(saved.charge) || 0));
      } else {
        grid = createMatch3Board(M3_SIZE, M3_KINDS);
        level = 1; score = 0; levelScore = 0;
        mission = createStageMission(1);
        goal = mission.goal;
        movesLeft = movesFor(1);
        charge = 0;
      }
      api.score(score);
      syncHud('滑动或点选两颗相邻宝石交换');
      api.save();
    }

    let paused = false;
    reset(true);
    last = win.performance?.now?.() || Date.now();
    raf = win.requestAnimationFrame(loop);

    return {
      restart: () => { paused = false; reset(false); if (!raf) { last = win.performance?.now?.() || Date.now(); raf = win.requestAnimationFrame(loop); } },
      pause: () => { if (dead || paused) return false; paused = true; win.cancelAnimationFrame(raf); raf = 0; },
      resume: () => { if (!paused) return; paused = false; if (!dead && !raf) { last = win.performance?.now?.() || Date.now(); raf = win.requestAnimationFrame(loop); } },
      setReduced: (on) => { if (on) { shakeT = 0; fxList = fxList.filter(f => f.kind === 'callout'); } },
      state: () => ({
        grid, level, score, levelScore, goal, movesLeft, charge,
        mission: {
          goal: mission.goal,
          targetKind: mission.targetKind,
          targetCount: mission.targetCount,
          collected: mission.collected,
          ice: Array.from(mission.ice),
          iceTotal: mission.iceTotal,
        },
      }),
      dispose: () => { win.cancelAnimationFrame(raf); raf = 0; ac.abort(); },
    };
  },
};

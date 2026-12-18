// 宝石工坊 (Match-3 with Specials): 8×8 jewel swapping with Striped beams, 3×3 Bombs, Rainbow stars & cascading combos!

import {canvas} from './kit.js';

export const M3_SIZE = 8;
export const M3_KINDS = 6;
const GEM_COLORS = ['#fa5252', '#228be6', '#40c057', '#fab005', '#be4bdb', '#f06595'];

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
  accent: '#d6336c', accentLight: '#faa2c1',
  note: '4连条纹·5连彩虹·连锁爆破',
  how: '滑动或点选相邻宝石交换消除：4 连合成条纹激光、L/T 字合成 3×3 炸弹、5 连合成彩虹星核，特殊宝石互换直接引爆全盘！',
  make({doc, win, host, api, saved}) {
    const wrap = doc.createElement('div');
    wrap.className = 'm3-wrap';
    wrap.innerHTML = `<div class="m3-hud">
      <span class="m3-pill">第 <b data-m3-lvl>1</b> 关</span>
      <span class="m3-pill">目标 <b data-m3-goal>600</b></span>
      <span class="m3-pill">步数 <b data-m3-moves>18</b></span>
    </div>
    <div class="m3-stage"></div>
    <div class="m3-tools">
      <button type="button" class="chip-button" data-m3-hint>提示</button>
      <span class="m3-note" data-m3-note>滑动或点选两颗相邻宝石交换</span>
    </div>`;
    host.append(wrap);

    const lvlEl = wrap.querySelector('[data-m3-lvl]');
    const goalEl = wrap.querySelector('[data-m3-goal]');
    const movesEl = wrap.querySelector('[data-m3-moves]');
    const noteEl = wrap.querySelector('[data-m3-note]');
    const hintBtn = wrap.querySelector('[data-m3-hint]');
    const stage = wrap.querySelector('.m3-stage');
    const {canvas: c, g: ctx} = canvas(doc, W, W, {alpha: false});
    stage.append(c);

    const ac = new win.AbortController();
    let grid = [], level = 1, score = 0, levelScore = 0, goal = 600, movesLeft = 18;
    let selected = -1, hintPair = null, anim = null, busy = false, dead = false;
    let fxList = [], raf = 0, last = 0, dragStart = null;

    const goalFor = lv => 500 + lv * 350;
    const movesFor = lv => Math.max(14, 20 - Math.floor(lv / 3));

    function syncHud(msg = '') {
      lvlEl.textContent = String(level);
      goalEl.textContent = `${levelScore}/${goal}`;
      movesEl.textContent = String(movesLeft);
      if (msg) noteEl.textContent = msg;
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
          fxList.push({kind: 'beam-h', row: r, life: 0.24, color: GEM_COLORS[g.kind]});
          for (let x = 0; x < M3_SIZE; x++) {
            const ni = r * M3_SIZE + x;
            if (!cleared.has(ni)) { cleared.add(ni); queue.push(ni); }
          }
        } else if (g.special === 'stripe-v') {
          fxList.push({kind: 'beam-v', col, life: 0.24, color: GEM_COLORS[g.kind]});
          for (let y = 0; y < M3_SIZE; y++) {
            const ni = y * M3_SIZE + col;
            if (!cleared.has(ni)) { cleared.add(ni); queue.push(ni); }
          }
        } else if (g.special === 'bomb') {
          fxList.push({kind: 'ring', x: (col + 0.5) * CELL, y: (r + 0.5) * CELL, life: 0.28, color: '#ffd43b'});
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

    function runCascade(combo = 1, forcedClear = null, forcedSpawns = []) {
      let toClear = forcedClear;
      let spawns = forcedSpawns;
      if (!toClear) {
        const found = findMatchGroups(grid, M3_SIZE);
        if (!found.cells.size) {
          busy = false;
          if (levelScore >= goal) {
            const bonus = movesLeft * 35;
            score += bonus;
            level++;
            levelScore = 0;
            goal = goalFor(level);
            movesLeft = movesFor(level);
            api.score(score);
            api.sound('stageClear');
            syncHud(`过关！步数奖励 +${bonus}，进入第 ${level} 关`);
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
      api.score(score);
      let hadRainbow = false, hadBomb = false, hadStripe = false;
      for (const idx of toClear) {
        const sp = grid[idx]?.special;
        if (sp === 'rainbow') hadRainbow = true;
        else if (sp === 'bomb') hadBomb = true;
        else if (sp === 'stripe-h' || sp === 'stripe-v') hadStripe = true;
      }
      if (hadRainbow) api.sound('rainbow');
      else if (hadBomb) api.sound('bomb');
      else if (hadStripe) api.sound('stripe');
      api.sound('gemClear', {combo});
      syncHud(combo > 1 ? `${combo} 连锁！+${gained}` : `消除 ${toClear.size} 颗宝石 +${gained}`);

      // Spawn burst sparks & clear
      for (const idx of toClear) {
        const g = grid[idx];
        if (g) fxList.push({kind: 'pop', x: ((idx % M3_SIZE) + 0.5) * CELL, y: (Math.floor(idx / M3_SIZE) + 0.5) * CELL, life: 0.22, color: g.special === 'rainbow' ? '#ffffff' : GEM_COLORS[g.kind]});
        grid[idx] = null;
      }
      for (const sp of spawns) grid[sp.at] = makeGem(sp.kind, sp.special);

      // Gravity drop + refill top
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
            const targetKind = ga.special === 'rainbow' ? gb.kind : ga.kind;
            const hit = new Set([a, b]);
            if (ga.special === 'rainbow' && gb.special === 'rainbow') {
              for (let i = 0; i < M3_SIZE * M3_SIZE; i++) hit.add(i);
            } else {
              for (let i = 0; i < M3_SIZE * M3_SIZE; i++) {
                if (grid[i] && grid[i].kind === targetKind) hit.add(i);
              }
            }
            fxList.push({kind: 'ring', x: ((b % M3_SIZE) + 0.5) * CELL, y: (Math.floor(b / M3_SIZE) + 0.5) * CELL, life: 0.34, color: '#ffffff'});
            runCascade(1, expandSpecials(hit), []);
          } else if (bothSpecial) {
            const hit = new Set([a, b]);
            const r = Math.floor(b / M3_SIZE), col = b % M3_SIZE;
            // Cross mega-blast
            for (let x = 0; x < M3_SIZE; x++) hit.add(r * M3_SIZE + x);
            for (let y = 0; y < M3_SIZE; y++) hit.add(y * M3_SIZE + col);
            fxList.push({kind: 'beam-h', row: r, life: 0.28, color: '#ffd43b'});
            fxList.push({kind: 'beam-v', col, life: 0.28, color: '#ffd43b'});
            runCascade(1, expandSpecials(hit), []);
          } else {
            runCascade(1);
          }
        },
      };
    }

    function drawOneGem(g, x, y, pulse = 0) {
      if (!g) return;
      const cx = x + CELL / 2, cy = y + CELL / 2, rad = CELL * 0.37;
      if (g.special === 'rainbow') {
        const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.45, '#ffd43b');
        grad.addColorStop(0.75, '#f06595');
        grad.addColorStop(1, '#339af0');
        ctx.fillStyle = grad;
        ctx.beginPath(); ctx.arc(cx, cy, rad * (0.95 + pulse * 0.08), 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
        return;
      }
      ctx.fillStyle = GEM_COLORS[g.kind % GEM_COLORS.length];
      drawGemShape(ctx, g.kind, cx, cy, rad * (1 + pulse * 0.06));
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      // Facet highlight
      ctx.fillStyle = 'rgba(255,255,255,0.34)';
      ctx.beginPath(); ctx.arc(cx - rad * 0.24, cy - rad * 0.26, rad * 0.24, 0, Math.PI * 2); ctx.fill();

      if (g.special === 'stripe-h') {
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.moveTo(cx - rad * 0.85, cy - 3); ctx.lineTo(cx + rad * 0.85, cy - 3); ctx.moveTo(cx - rad * 0.85, cy + 3); ctx.lineTo(cx + rad * 0.85, cy + 3); ctx.stroke();
      } else if (g.special === 'stripe-v') {
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.moveTo(cx - 3, cy - rad * 0.85); ctx.lineTo(cx - 3, cy + rad * 0.85); ctx.moveTo(cx + 3, cy - rad * 0.85); ctx.lineTo(cx + 3, cy + rad * 0.85); ctx.stroke();
      } else if (g.special === 'bomb') {
        ctx.strokeStyle = '#fff3bf'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(cx, cy, rad * 0.96, 0, Math.PI * 2); ctx.stroke();
      }
    }

    function draw(now) {
      if (!ctx) return;
      ctx.fillStyle = '#181c2c';
      ctx.fillRect(0, 0, W, W);

      // Subtle checkerboard grid
      for (let r = 0; r < M3_SIZE; r++) {
        for (let col = 0; col < M3_SIZE; col++) {
          ctx.fillStyle = (r + col) % 2 === 0 ? '#20263b' : '#1b2033';
          ctx.fillRect(col * CELL, r * CELL, CELL, CELL);
        }
      }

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
            // Grid already swapped; interpolate from other -> self
            x = ox + (x - ox) * p;
            y = oy + (y - oy) * p;
          } else {
            const k = Math.sin(p * Math.PI) * 0.42;
            x = x + (ox - x) * k;
            y = y + (oy - y) * k;
          }
        }

        if (i === selected) {
          ctx.fillStyle = 'rgba(255,255,255,0.16)';
          ctx.fillRect((i % M3_SIZE) * CELL + 2, Math.floor(i / M3_SIZE) * CELL + 2, CELL - 4, CELL - 4);
        }
        if (hintPair && (i === hintPair[0] || i === hintPair[1])) {
          ctx.strokeStyle = '#ffe066'; ctx.lineWidth = 2.5;
          ctx.strokeRect((i % M3_SIZE) * CELL + 3, Math.floor(i / M3_SIZE) * CELL + 3, CELL - 6, CELL - 6);
        }
        drawOneGem(g, x, y, i === selected ? 0.8 + pulse * 0.2 : 0);
      }

      // Special beams & blast rings
      for (const fx of fxList) {
        const alpha = Math.min(1, fx.life * 4);
        ctx.save();
        ctx.globalAlpha = alpha;
        if (fx.kind === 'beam-h') {
          ctx.fillStyle = fx.color;
          ctx.fillRect(0, fx.row * CELL + CELL * 0.28, W, CELL * 0.44);
        } else if (fx.kind === 'beam-v') {
          ctx.fillStyle = fx.color;
          ctx.fillRect(fx.col * CELL + CELL * 0.28, 0, CELL * 0.44, W);
        } else if (fx.kind === 'ring') {
          ctx.strokeStyle = fx.color; ctx.lineWidth = 4;
          ctx.beginPath(); ctx.arc(fx.x, fx.y, (0.35 - fx.life) * 240 + 18, 0, Math.PI * 2); ctx.stroke();
        } else if (fx.kind === 'pop') {
          ctx.fillStyle = fx.color;
          ctx.beginPath(); ctx.arc(fx.x, fx.y, (0.24 - fx.life) * 60 + 6, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }
    }

    function loop(now) {
      raf = win.requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      if (anim) {
        anim.t += dt;
        if (anim.t >= anim.dur) {
          const next = anim.next;
          anim = null;
          next?.();
        }
      }
      for (let i = fxList.length - 1; i >= 0; i--) {
        fxList[i].life -= dt;
        if (fxList[i].life <= 0) fxList.splice(i, 1);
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
      anim = null; busy = false; dead = false; selected = -1; hintPair = null; fxList = []; dragStart = null;
      if (restore && saved && Array.isArray(saved.grid) && saved.grid.length === M3_SIZE * M3_SIZE && saved.movesLeft > 0) {
        grid = saved.grid.map(g => g ? {...g} : makeGem(0));
        level = Math.max(1, Number(saved.level) || 1);
        score = Math.max(0, Number(saved.score) || 0);
        levelScore = Math.max(0, Number(saved.levelScore) || 0);
        goal = Math.max(300, Number(saved.goal) || goalFor(level));
        movesLeft = Math.max(1, Number(saved.movesLeft) || movesFor(level));
      } else {
        grid = createMatch3Board(M3_SIZE, M3_KINDS);
        level = 1; score = 0; levelScore = 0; goal = goalFor(1); movesLeft = movesFor(1);
      }
      api.score(score);
      syncHud('滑动或点选两颗相邻宝石交换');
      api.save();
    }

    reset(true);
    last = win.performance?.now?.() || Date.now();
    raf = win.requestAnimationFrame(loop);

    return {
      restart: () => reset(false),
      state: () => ({grid, level, score, levelScore, goal, movesLeft}),
      dispose: () => { win.cancelAnimationFrame(raf); ac.abort(); },
    };
  },
};

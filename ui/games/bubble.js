// 泡泡龙 (Puzzle Bobble): hex-grid bubble shooter with wall-bank aim guide, swap next bubble,
// >=3 cluster pop, floating-cluster gravity drop, ceiling descent gauge, and multi-stage progression.
import {canvas, color, loop, rand} from './kit.js';

export const COLS = 8;
export const MAX_ROWS = 12;
const COLORS = ['#ff595e', '#ffca3a', '#40c057', '#339af0', '#b197fc', '#ff922b'];
const HIGHLIGHTS = ['#ffc9c9', '#fff3bf', '#b2f2bb', '#a5d8ff', '#e5dbff', '#ffd8a8'];
const W = 320, H = 436;
const R = 18;
const ROW_H = Math.round(R * Math.sqrt(3) * 10) / 10; // ~31.2
const TOP_PAD = 18;
const SHOOTER_X = W / 2, SHOOTER_Y = H - 36;
const DANGER_Y = SHOOTER_Y - R * 2.2;
const SHOTS_PER_DROP = 6;

export const rowCols = (row, parity = 0) => ((row + parity) % 2 === 1 ? COLS - 1 : COLS);

export function cellCenter(row, col, parity = 0, dropRows = 0) {
  const odd = (row + parity) % 2 === 1;
  const x = (W - COLS * R * 2) / 2 + R + col * R * 2 + (odd ? R : 0);
  const y = TOP_PAD + R + (row + dropRows) * ROW_H;
  return {x, y};
}

export function hexNeighbors(row, col, parity = 0) {
  const odd = (row + parity) % 2 === 1;
  const d = odd
    ? [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0], [1, 1]]
    : [[-1, -1], [-1, 0], [0, -1], [0, 1], [1, -1], [1, 0]];
  const out = [];
  for (const [dr, dc] of d) {
    const nr = row + dr, nc = col + dc;
    if (nr >= 0 && nr < MAX_ROWS && nc >= 0 && nc < rowCols(nr, parity)) out.push([nr, nc]);
  }
  return out;
}

export const BUB_RAINBOW = 7;
export const BUB_BOMB = 8;

/** Connected same-color cluster containing (sr, sc). Rainbow (7) matches EVERY adjacent color! */
export function findCluster(grid, sr, sc, parity = 0) {
  const target = grid[sr]?.[sc];
  if (!target) return [];
  if (target === BUB_BOMB) {
    const out = [[sr, sc]];
    const seen = new Set([`${sr},${sc}`]);
    for (const [nr, nc] of hexNeighbors(sr, sc, parity)) {
      const k = `${nr},${nc}`;
      if (!seen.has(k) && grid[nr]?.[nc]) { seen.add(k); out.push([nr, nc]); }
      for (const [mr, mc] of hexNeighbors(nr, nc, parity)) {
        const mk = `${mr},${mc}`;
        if (!seen.has(mk) && grid[mr]?.[mc]) { seen.add(mk); out.push([mr, mc]); }
      }
    }
    return out;
  }
  if (target === BUB_RAINBOW) {
    const seen = new Set([`${sr},${sc}`]);
    const out = [[sr, sc]];
    const adjColors = new Set();
    for (const [nr, nc] of hexNeighbors(sr, sc, parity)) {
      const v = grid[nr]?.[nc];
      if (v && v <= COLORS.length) adjColors.add(v);
    }
    for (const colVal of adjColors) {
      const stack = [];
      for (const [nr, nc] of hexNeighbors(sr, sc, parity)) {
        if (grid[nr]?.[nc] === colVal) stack.push([nr, nc]);
      }
      const sub = [];
      const subSeen = new Set();
      while (stack.length) {
        const [r, c] = stack.pop();
        const k = `${r},${c}`;
        if (subSeen.has(k)) continue;
        subSeen.add(k); sub.push([r, c]);
        for (const [nr, nc] of hexNeighbors(r, c, parity)) {
          if (!subSeen.has(`${nr},${nc}`) && grid[nr]?.[nc] === colVal) stack.push([nr, nc]);
        }
      }
      if (sub.length >= 2) {
        for (const cell of sub) {
          const k = `${cell[0]},${cell[1]}`;
          if (!seen.has(k)) { seen.add(k); out.push(cell); }
        }
      }
    }
    return out;
  }
  const seen = new Set([`${sr},${sc}`]);
  const stack = [[sr, sc]], out = [];
  while (stack.length) {
    const [r, c] = stack.pop();
    out.push([r, c]);
    for (const [nr, nc] of hexNeighbors(r, c, parity)) {
      const k = `${nr},${nc}`;
      const v = grid[nr]?.[nc];
      if (!seen.has(k) && (v === target || v === BUB_RAINBOW)) { seen.add(k); stack.push([nr, nc]); }
    }
  }
  return out;
}

/** Returns all occupied cells NOT connected to row 0 (floating bubbles that should fall). */
export function findFloating(grid, parity = 0) {
  const anchored = new Set();
  const stack = [];
  for (let c = 0; c < rowCols(0, parity); c++) {
    if (grid[0]?.[c]) { anchored.add(`0,${c}`); stack.push([0, c]); }
  }
  while (stack.length) {
    const [r, c] = stack.pop();
    for (const [nr, nc] of hexNeighbors(r, c, parity)) {
      const k = `${nr},${nc}`;
      if (!anchored.has(k) && grid[nr]?.[nc]) { anchored.add(k); stack.push([nr, nc]); }
    }
  }
  const floating = [];
  for (let r = 0; r < MAX_ROWS; r++) {
    for (let c = 0; c < rowCols(r, parity); c++) {
      if (grid[r]?.[c] && !anchored.has(`${r},${c}`)) floating.push([r, c]);
    }
  }
  return floating;
}

export function snapToGrid(grid, bx, by, parity = 0, dropRows = 0) {
  let best = null, bestD = Infinity;
  for (let r = 0; r < MAX_ROWS; r++) {
    for (let c = 0; c < rowCols(r, parity); c++) {
      if (grid[r][c]) continue;
      const p = cellCenter(r, c, parity, dropRows);
      const d = Math.hypot(bx - p.x, by - p.y);
      if (d < bestD) { bestD = d; best = [r, c]; }
    }
  }
  return best;
}

export function buildStage(stage = 0, random = Math.random) {
  const kinds = Math.min(COLORS.length, 4 + Math.floor(stage / 2));
  const fillRows = Math.min(6, 4 + (stage % 3));
  const grid = Array.from({length: MAX_ROWS}, (_, r) => Array(rowCols(r, 0)).fill(0));
  for (let r = 0; r < fillRows; r++) {
    const cols = rowCols(r, 0);
    for (let c = 0; c < cols; c++) {
      // Cluster colors gently so stages feel fun & combo-friendly.
      const left = c > 0 ? grid[r][c - 1] : 0;
      const up = r > 0 ? grid[r - 1][Math.min(c, grid[r - 1].length - 1)] : 0;
      if (left && random() < 0.34) grid[r][c] = left;
      else if (up && random() < 0.28) grid[r][c] = up;
      else grid[r][c] = 1 + Math.floor(random() * kinds);
    }
  }
  return grid;
}

function activeColors(grid) {
  const set = new Set();
  for (const row of grid) for (const v of row) if (v > 0 && v <= COLORS.length) set.add(v);
  return [...set];
}

export default {
  id: 'bubble', name: '泡泡龙', icon: 'star', art: '🫧',
  accent: '#26b8d4', accentLight: '#e0fbff', note: '反射连击·彩虹与炸弹泡', live: true, continuous: true,
  how: '拖动或点击瞄准反射发射泡泡，3 颗同色爆破并让悬空整串坠落。连续消除蓄满能量赐予彩虹万能泡或范围炸弹泡！点左下可换色；键盘 ←/→ 瞄准、空格发射、↓ 换色。',
  make({doc, win, host, api, saved}) {
    const {canvas: c, g} = canvas(doc, W, H, {alpha: false});
    c.className = 'game-canvas bubble-canvas';
    c.tabIndex = 0;
    host.append(c);
    const bar = doc.createElement('div');
    bar.className = 'bubble-tools';
    bar.innerHTML = '<span data-bb-info></span><button type="button" class="chip-button" data-bub-swap>换色</button>';
    host.append(bar);
    const infoEl = bar.querySelector('[data-bb-info]');

    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    let grid, stage, parity, dropRows, shotsLeft, score, curColor, nextColor, aimAngle, shot, falling, pops, callouts, comboStreak, charge, over, aiming = false;

    const pickColor = () => {
      const avail = activeColors(grid);
      return avail.length ? avail[rand(avail.length)] : 1 + rand(4);
    };

    const countBubbles = () => {
      let n = 0;
      for (const row of grid) for (const v of row) if (v) n++;
      return n;
    };

    const updateInfo = () => {
      const rem = countBubbles();
      infoEl.textContent = `第 ${stage + 1} 关 · 剩 ${rem} 泡 · 下压 ${shotsLeft} 发${comboStreak >= 2 ? ` · ${comboStreak}连击` : ''}`;
    };

    function addCallout(text, col = '#ffd43b', x = W / 2, y = H * 0.48) {
      if (callouts.length > 6) callouts.shift();
      callouts.push({text, col, x, y, t: 0, dur: 760});
    }

    function boardLowestY() {
      let maxY = 0;
      for (let r = 0; r < MAX_ROWS; r++) {
        for (let col = 0; col < grid[r].length; col++) {
          if (grid[r][col]) maxY = Math.max(maxY, cellCenter(r, col, parity, dropRows).y + R);
        }
      }
      return maxY;
    }

    function advanceStage() {
      stage++;
      parity = 0; dropRows = 0; shotsLeft = SHOTS_PER_DROP;
      grid = buildStage(stage);
      const clearBonus = 150 + stage * 40;
      score += clearBonus;
      api.score(score);
      curColor = pickColor(); nextColor = stage % 2 === 1 ? BUB_RAINBOW : pickColor();
      addCallout(`清台过关! +${clearBonus}`, '#63e6be', W / 2, H * 0.42);
      api.sound?.('stageClear');
      updateInfo();
      api.save?.();
    }

    function landShot() {
      const hit = snapToGrid(grid, shot.x, shot.y, parity, dropRows);
      const colColor = shot.color;
      shot = null;
      if (!hit) { over = true; runner.stop(); api.running(false); api.over({score, text: '泡泡压到底线了'}); return; }
      const [r, col] = hit;
      const landPos = cellCenter(r, col, parity, dropRows);
      const pan = (landPos.x / W) * 2 - 1;
      grid[r][col] = colColor;
      const cluster = findCluster(grid, r, col, parity);
      const isBomb = colColor === BUB_BOMB;
      const isRainbow = colColor === BUB_RAINBOW;
      if (isBomb || cluster.length >= 3) {
        comboStreak++;
        for (const [cr, cc] of cluster) {
          const p = cellCenter(cr, cc, parity, dropRows);
          if (!reduced() && pops.length < 48) pops.push({x: p.x, y: p.y, color: grid[cr][cc], t: 0});
          grid[cr][cc] = 0;
        }
        const floating = findFloating(grid, parity);
        for (const [fr, fc] of floating) {
          const p = cellCenter(fr, fc, parity, dropRows);
          if (!reduced() && falling.length < 40) {
            falling.push({x: p.x, y: p.y, vx: (Math.random() - 0.5) * 70, vy: -40 - Math.random() * 50, color: grid[fr][fc]});
          }
          grid[fr][fc] = 0;
        }
        const mult = comboStreak >= 4 ? 2.5 : comboStreak >= 3 ? 2 : comboStreak >= 2 ? 1.5 : 1;
        const pts = Math.round((cluster.length * 10 + floating.length * 24) * mult);
        score += pts;
        charge = Math.min(100, charge + cluster.length * 7 + floating.length * 10 + (comboStreak > 1 ? 12 : 0));
        api.score(score);
        if (isBomb) api.sound?.('bomb', {pan});
        else if (isRainbow) api.sound?.('rainbow', {pan});
        else api.sound?.('pop', {gold: cluster.length + floating.length >= 5, pan});
        if (floating.length) api.sound?.('chime', {step: Math.min(11, floating.length + 2), pan});
        if (comboStreak >= 2 || floating.length >= 3 || isBomb) {
          const tag = isBomb ? `爆破 +${pts}` : floating.length >= 3 ? `大坠落 ×${floating.length} +${pts}` : `${comboStreak}连击 +${pts}`;
          addCallout(tag, isBomb ? '#ff922b' : floating.length >= 3 ? '#63e6be' : '#ffd43b', Math.max(76, Math.min(W - 76, landPos.x)), Math.max(82, landPos.y));
        }
        // Full special gauge gifts a Rainbow or Bomb bubble into nextColor!
        if (charge >= 100 && nextColor <= COLORS.length) {
          charge = 0;
          nextColor = (stage + comboStreak) % 2 === 0 ? BUB_RAINBOW : BUB_BOMB;
          addCallout(nextColor === BUB_RAINBOW ? '充能满 · 赐予彩虹泡!' : '充能满 · 赐予炸弹泡!', '#74c0fc', W / 2, SHOOTER_Y - 52);
          api.sound?.('star');
        }
      } else {
        comboStreak = 0;
        api.sound?.('place', {pan});
        shotsLeft--;
        if (shotsLeft <= 0) {
          shotsLeft = SHOTS_PER_DROP;
          dropRows++;
          api.sound?.('drop');
        }
      }
      const avail = activeColors(grid);
      if (!avail.length) { advanceStage(); return; }
      if (curColor <= COLORS.length && !avail.includes(curColor)) curColor = pickColor();
      if (nextColor <= COLORS.length && !avail.includes(nextColor)) nextColor = pickColor();
      updateInfo();
      api.save?.();
      if (boardLowestY() >= DANGER_Y) {
        over = true; runner.stop(); api.running(false);
        api.over({score, text: `到达第 ${stage + 1} 关，泡泡碰到底线了`});
      }
    }

    function fire() {
      if (over || shot) return;
      const speed = 560;
      shot = {x: SHOOTER_X, y: SHOOTER_Y, vx: Math.cos(aimAngle) * speed, vy: Math.sin(aimAngle) * speed, color: curColor};
      curColor = nextColor;
      nextColor = pickColor();
      api.sound?.('jump');
    }

    function swapBubbles() {
      if (over || shot) return;
      [curColor, nextColor] = [nextColor, curColor];
      api.sound?.('tap');
      api.save?.();
    }

    function drawBubble(x, y, idx, scale = 1, alpha = 1) {
      if (!idx || !g) return;
      const rad = (R - 1) * scale;
      g.save();
      g.globalAlpha = alpha;
      if (idx === BUB_RAINBOW) {
        const grad = g.createRadialGradient(x - rad * 0.25, y - rad * 0.25, rad * 0.1, x, y, rad);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.35, '#ffd43b');
        grad.addColorStop(0.68, '#f06595');
        grad.addColorStop(1, '#339af0');
        g.fillStyle = grad;
        g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
        g.strokeStyle = '#ffffff'; g.lineWidth = 1.8; g.stroke();
        g.fillStyle = '#ffffff'; g.font = `900 ${Math.round(rad * 0.9)}px system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('★', x, y + 0.5);
        g.restore();
        return;
      }
      if (idx === BUB_BOMB) {
        const grad = g.createRadialGradient(x - rad * 0.3, y - rad * 0.3, rad * 0.1, x, y, rad);
        grad.addColorStop(0, '#ff922b');
        grad.addColorStop(0.55, '#d9480f');
        grad.addColorStop(1, '#2b2d42');
        g.fillStyle = grad;
        g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
        g.strokeStyle = '#ffd43b'; g.lineWidth = 1.8; g.stroke();
        g.fillStyle = '#fff3bf'; g.font = `900 ${Math.round(rad * 0.9)}px system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('✦', x, y + 0.5);
        g.restore();
        return;
      }
      const grad = g.createRadialGradient(x - rad * 0.34, y - rad * 0.34, rad * 0.1, x, y, rad);
      grad.addColorStop(0, HIGHLIGHTS[(idx - 1) % HIGHLIGHTS.length]);
      grad.addColorStop(0.55, COLORS[(idx - 1) % COLORS.length]);
      grad.addColorStop(1, COLORS[(idx - 1) % COLORS.length]);
      g.fillStyle = grad;
      g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 1.4;
      g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.72)';
      g.beginPath(); g.ellipse(x - rad * 0.32, y - rad * 0.34, rad * 0.24, rad * 0.14, -0.5, 0, Math.PI * 2); g.fill();
      g.restore();
    }

    function drawAim() {
      if (!g || over || shot) return;
      g.save();
      let x = SHOOTER_X, y = SHOOTER_Y, vx = Math.cos(aimAngle), vy = Math.sin(aimAngle);
      const step = 12;
      g.fillStyle = curColor === BUB_BOMB ? '#ff922b' : curColor === BUB_RAINBOW ? '#f06595' : color(host, '--accent-ink', '#15aabf');
      for (let i = 1; i <= 32; i++) {
        x += vx * step; y += vy * step;
        if (x < R) { x = R + (R - x); vx = -vx; }
        if (x > W - R) { x = W - R - (x - (W - R)); vx = -vx; }
        if (y < TOP_PAD + dropRows * ROW_H + R) break;
        let hitCell = false;
        for (let r = 0; r < MAX_ROWS && !hitCell; r++) {
          for (let col = 0; col < grid[r].length; col++) {
            if (!grid[r][col]) continue;
            const p = cellCenter(r, col, parity, dropRows);
            if (Math.hypot(x - p.x, y - p.y) < R * 1.82) { hitCell = true; break; }
          }
        }
        g.globalAlpha = Math.max(0.22, 0.85 - i * 0.02);
        g.beginPath(); g.arc(x, y, i % 2 === 0 ? 3.2 : 2.2, 0, Math.PI * 2); g.fill();
        if (hitCell) break;
      }
      // Subtle ghost landing ring at impact cell
      const snap = snapToGrid(grid, x, y, parity, dropRows);
      if (snap) {
        const sp = cellCenter(snap[0], snap[1], parity, dropRows);
        g.globalAlpha = 0.65;
        g.strokeStyle = g.fillStyle;
        g.lineWidth = 2;
        g.setLineDash([4, 3]);
        g.beginPath(); g.arc(sp.x, sp.y, R - 2, 0, Math.PI * 2); g.stroke();
      }
      g.restore();
    }

    function render() {
      if (!g) return;
      g.fillStyle = color(host, '--card2', '#f1f5f9');
      g.fillRect(0, 0, W, H);
      // Ceiling bar (glows coral when only 1 shot before ceiling drop!)
      const ceilY = TOP_PAD + dropRows * ROW_H;
      g.fillStyle = shotsLeft <= 1 ? 'rgba(250,82,82,0.34)' : color(host, '--line', 'rgba(120,130,150,0.28)');
      g.fillRect(0, 0, W, ceilY);
      // Special bubble energy bar along bottom edge
      g.fillStyle = 'rgba(120,130,150,0.18)';
      g.fillRect(0, H - 4, W, 4);
      const cg = g.createLinearGradient(0, H - 4, W, H - 4);
      cg.addColorStop(0, '#339af0'); cg.addColorStop(0.5, '#f06595'); cg.addColorStop(1, '#ffd43b');
      g.fillStyle = cg;
      g.fillRect(0, H - 4, W * (charge / 100), 4);
      // Danger line
      g.save();
      g.setLineDash([5, 5]);
      g.strokeStyle = 'rgba(230,73,128,0.45)';
      g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(10, DANGER_Y); g.lineTo(W - 10, DANGER_Y); g.stroke();
      g.restore();
      // Placed bubbles
      for (let r = 0; r < MAX_ROWS; r++) {
        for (let col = 0; col < grid[r].length; col++) {
          if (!grid[r][col]) continue;
          const p = cellCenter(r, col, parity, dropRows);
          drawBubble(p.x, p.y, grid[r][col]);
        }
      }
      // Pop rings
      for (const p of pops) {
        const k = p.t / 220;
        drawBubble(p.x, p.y, p.color, 1 + k * 0.35, Math.max(0, 1 - k));
      }
      // Falling bubbles
      for (const f of falling) drawBubble(f.x, f.y, f.color, 0.96, 0.92);
      // Aim guide + shooter
      drawAim();
      if (shot) drawBubble(shot.x, shot.y, shot.color);
      else drawBubble(SHOOTER_X, SHOOTER_Y, curColor, 1.04);
      // Next bubble indicator (tap bottom-left area to swap)
      drawBubble(44, SHOOTER_Y + 2, nextColor, 0.72);
      g.fillStyle = color(host, '--ink2', '#64748b');
      g.font = '700 10px system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillText(nextColor === BUB_RAINBOW ? '彩虹' : nextColor === BUB_BOMB ? '炸弹' : '下一颗', 44, SHOOTER_Y + 26);
      // Floating combo/special callouts
      for (const co of callouts) {
        const k = co.t / co.dur;
        g.save();
        g.globalAlpha = Math.max(0, 1 - k * k);
        g.fillStyle = 'rgba(12,18,36,0.82)';
        g.beginPath(); g.roundRect?.(co.x - 66, co.y - k * 24 - 12, 132, 24, 12); g.fill();
        g.fillStyle = co.col;
        g.font = '800 12px system-ui, sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(co.text, co.x, co.y - k * 24);
        g.restore();
      }
    }

    function step(dt) {
      const s = dt / 1000;
      if (shot) {
        const sub = 4;
        for (let i = 0; i < sub && shot; i++) {
          shot.x += shot.vx * (s / sub);
          shot.y += shot.vy * (s / sub);
          if (shot.x <= R) { shot.x = R; shot.vx = Math.abs(shot.vx); api.sound?.('bounce', {pan: -0.9}); }
          if (shot.x >= W - R) { shot.x = W - R; shot.vx = -Math.abs(shot.vx); api.sound?.('bounce', {pan: 0.9}); }
          const ceilY = TOP_PAD + dropRows * ROW_H + R;
          let collided = shot.y <= ceilY;
          if (!collided) {
            for (let r = 0; r < MAX_ROWS && !collided; r++) {
              for (let col = 0; col < grid[r].length; col++) {
                if (!grid[r][col]) continue;
                const p = cellCenter(r, col, parity, dropRows);
                if (Math.hypot(shot.x - p.x, shot.y - p.y) <= R * 1.86) { collided = true; break; }
              }
            }
          }
          if (collided) landShot();
        }
      }
      for (let i = falling.length - 1; i >= 0; i--) {
        const f = falling[i];
        f.vy += 980 * s;
        f.x += f.vx * s; f.y += f.vy * s;
        if (f.y > H + 30) falling.splice(i, 1);
      }
      for (let i = pops.length - 1; i >= 0; i--) {
        pops[i].t += dt;
        if (pops[i].t >= 220) pops.splice(i, 1);
      }
      for (let i = callouts.length - 1; i >= 0; i--) {
        callouts[i].t += dt;
        if (callouts[i].t >= callouts[i].dur) callouts.splice(i, 1);
      }
      render();
    }

    const runner = loop(win, step);

    let cachedRect = null;
    function aimFromEvent(e, refresh = false) {
      if (refresh || !cachedRect || !cachedRect.width) cachedRect = c.getBoundingClientRect();
      const rect = cachedRect;
      if (!rect.width || !rect.height) return null;
      const x = ((e.clientX - rect.left) / rect.width) * W;
      const y = ((e.clientY - rect.top) / rect.height) * H;
      return {x, y};
    }

    function setAngleTo(x, y) {
      const ang = Math.atan2(y - SHOOTER_Y, x - SHOOTER_X);
      // Clamp strictly upward (-168 deg .. -12 deg)
      if (ang > 0) aimAngle = x < SHOOTER_X ? -Math.PI + 0.21 : -0.21;
      else aimAngle = Math.max(-Math.PI + 0.21, Math.min(-0.21, ang));
    }

    c.addEventListener('pointerdown', e => {
      if (over) return;
      const pt = aimFromEvent(e, true);
      if (!pt) return;
      if (Math.hypot(pt.x - 44, pt.y - (SHOOTER_Y + 2)) < 26) { swapBubbles(); return; }
      aiming = true;
      setAngleTo(pt.x, pt.y);
      c.setPointerCapture?.(e.pointerId);
    });
    c.addEventListener('pointermove', e => {
      if (!aiming || over) return;
      const pt = aimFromEvent(e);
      if (pt) setAngleTo(pt.x, pt.y);
    });
    c.addEventListener('pointerup', e => {
      if (!aiming || over) return;
      aiming = false;
      const pt = aimFromEvent(e);
      if (pt) setAngleTo(pt.x, pt.y);
      fire();
    });
    c.addEventListener('pointercancel', () => { aiming = false; });
    bar.addEventListener('click', e => { if (e.target.closest('[data-bub-swap]')) swapBubbles(); });

    function key(e) {
      if (over) return false;
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { aimAngle = Math.max(-Math.PI + 0.21, aimAngle - 0.08); return true; }
      if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { aimAngle = Math.min(-0.21, aimAngle + 0.08); return true; }
      if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') { swapBubbles(); return true; }
      if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') { fire(); return true; }
      return false;
    }

    function restart() {
      stage = 0; parity = 0; dropRows = 0; shotsLeft = SHOTS_PER_DROP; score = 0; comboStreak = 0; charge = 0;
      grid = buildStage(0);
      curColor = pickColor(); nextColor = pickColor();
      aimAngle = -Math.PI / 2; shot = null; falling = []; pops = []; callouts = []; over = false; aiming = false;
      api.score(0); updateInfo();
      api.running(true);
      runner.start();
    }

    if (saved?.grid?.length === MAX_ROWS) {
      grid = saved.grid; stage = Number(saved.stage) || 0; parity = Number(saved.parity) || 0;
      dropRows = Number(saved.dropRows) || 0; shotsLeft = Number(saved.shotsLeft) || SHOTS_PER_DROP;
      score = Number(saved.score) || 0; comboStreak = Number(saved.comboStreak) || 0; charge = Number(saved.charge) || 0;
      curColor = Number(saved.curColor) || pickColor(); nextColor = Number(saved.nextColor) || pickColor();
      aimAngle = -Math.PI / 2; shot = null; falling = []; pops = []; callouts = []; over = false; aiming = false;
      api.score(score); updateInfo(); render(); api.running(false);
    } else restart();

    return {
      restart, key,
      pause() { if (over) return false; runner.stop(); api.running(false); },
      resume() { if (!over) { runner.start(); api.running(true); } },
      state: () => over ? null : {grid, stage, parity, dropRows, shotsLeft, score, curColor, nextColor, comboStreak, charge},
      dispose() { runner.stop(); c.remove(); bar.remove(); },
    };
  },
};

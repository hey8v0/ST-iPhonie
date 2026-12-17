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

/** Connected same-color cluster containing (sr, sc). */
export function findCluster(grid, sr, sc, parity = 0) {
  const target = grid[sr]?.[sc];
  if (!target) return [];
  const seen = new Set([`${sr},${sc}`]);
  const stack = [[sr, sc]], out = [];
  while (stack.length) {
    const [r, c] = stack.pop();
    out.push([r, c]);
    for (const [nr, nc] of hexNeighbors(r, c, parity)) {
      const k = `${nr},${nc}`;
      if (!seen.has(k) && grid[nr]?.[nc] === target) { seen.add(k); stack.push([nr, nc]); }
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
  for (const row of grid) for (const v of row) if (v) set.add(v);
  return [...set];
}

export default {
  id: 'bubble', name: '泡泡龙', icon: 'star', art: '🫧',
  accent: '#15aabf', accentLight: '#99e9f2', note: '瞄准反射三消坠落', live: true, continuous: true,
  how: '拖动或点击屏幕瞄准发射泡泡（可借左右墙壁反弹），3 个同色即爆破并让悬空整串坠落。点底部下一颗可互换颜色；键盘 ←/→ 瞄准、空格发射、↓ 换色。',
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

    let grid, stage, parity, dropRows, shotsLeft, score, curColor, nextColor, aimAngle, shot, falling, pops, over, aiming = false;

    const pickColor = () => {
      const avail = activeColors(grid);
      return avail.length ? avail[rand(avail.length)] : 1 + rand(4);
    };

    const updateInfo = () => {
      infoEl.textContent = `第 ${stage + 1} 关 · 距下压 ${shotsLeft} 发`;
    };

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
      score += 120;
      api.score(score);
      curColor = pickColor(); nextColor = pickColor();
      api.sound?.('win');
      updateInfo();
      api.save?.();
    }

    function landShot() {
      const hit = snapToGrid(grid, shot.x, shot.y, parity, dropRows);
      const colColor = shot.color;
      shot = null;
      if (!hit) { over = true; runner.stop(); api.running(false); api.over({score, text: '泡泡压到底线了'}); return; }
      const [r, col] = hit;
      grid[r][col] = colColor;
      const cluster = findCluster(grid, r, col, parity);
      if (cluster.length >= 3) {
        for (const [cr, cc] of cluster) {
          const p = cellCenter(cr, cc, parity, dropRows);
          pops.push({x: p.x, y: p.y, color: grid[cr][cc], t: 0});
          grid[cr][cc] = 0;
        }
        const floating = findFloating(grid, parity);
        for (const [fr, fc] of floating) {
          const p = cellCenter(fr, fc, parity, dropRows);
          falling.push({x: p.x, y: p.y, vx: (Math.random() - 0.5) * 70, vy: -40 - Math.random() * 50, color: grid[fr][fc]});
          grid[fr][fc] = 0;
        }
        const pts = cluster.length * 10 + floating.length * 20;
        score += pts;
        api.score(score);
        api.sound?.('pop', {gold: cluster.length + floating.length >= 5});
        if (floating.length) api.sound?.('chime', {step: Math.min(11, floating.length + 2)});
      } else {
        api.sound?.('place');
        shotsLeft--;
        if (shotsLeft <= 0) {
          shotsLeft = SHOTS_PER_DROP;
          dropRows++;
          api.sound?.('drop');
        }
      }
      const avail = activeColors(grid);
      if (!avail.length) { advanceStage(); return; }
      if (!avail.includes(curColor)) curColor = pickColor();
      if (!avail.includes(nextColor)) nextColor = pickColor();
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
      g.fillStyle = color(host, '--accent-ink', '#15aabf');
      for (let i = 1; i <= 26; i++) {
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
        g.globalAlpha = Math.max(0.18, 0.82 - i * 0.025);
        g.beginPath(); g.arc(x, y, i % 2 === 0 ? 3 : 2.2, 0, Math.PI * 2); g.fill();
        if (hitCell) break;
      }
      g.restore();
    }

    function render() {
      if (!g) return;
      g.fillStyle = color(host, '--card2', '#f1f5f9');
      g.fillRect(0, 0, W, H);
      // Ceiling bar
      const ceilY = TOP_PAD + dropRows * ROW_H;
      g.fillStyle = color(host, '--line', 'rgba(120,130,150,0.28)');
      g.fillRect(0, 0, W, ceilY);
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
      g.fillText('下一颗', 44, SHOOTER_Y + 26);
    }

    function step(dt) {
      const s = dt / 1000;
      if (shot) {
        const sub = 4;
        for (let i = 0; i < sub && shot; i++) {
          shot.x += shot.vx * (s / sub);
          shot.y += shot.vy * (s / sub);
          if (shot.x <= R) { shot.x = R; shot.vx = Math.abs(shot.vx); api.sound?.('bounce'); }
          if (shot.x >= W - R) { shot.x = W - R; shot.vx = -Math.abs(shot.vx); api.sound?.('bounce'); }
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
      stage = 0; parity = 0; dropRows = 0; shotsLeft = SHOTS_PER_DROP; score = 0;
      grid = buildStage(0);
      curColor = pickColor(); nextColor = pickColor();
      aimAngle = -Math.PI / 2; shot = null; falling = []; pops = []; over = false; aiming = false;
      api.score(0); updateInfo();
      api.running(true);
      runner.start();
    }

    if (saved?.grid?.length === MAX_ROWS) {
      grid = saved.grid; stage = Number(saved.stage) || 0; parity = Number(saved.parity) || 0;
      dropRows = Number(saved.dropRows) || 0; shotsLeft = Number(saved.shotsLeft) || SHOTS_PER_DROP;
      score = Number(saved.score) || 0;
      curColor = Number(saved.curColor) || pickColor(); nextColor = Number(saved.nextColor) || pickColor();
      aimAngle = -Math.PI / 2; shot = null; falling = []; pops = []; over = false; aiming = false;
      api.score(score); updateInfo(); render(); api.running(false);
    } else restart();

    return {
      restart, key,
      pause() { if (over) return false; runner.stop(); api.running(false); },
      resume() { if (!over) { runner.start(); api.running(true); } },
      state: () => over ? null : {grid, stage, parity, dropRows, shotsLeft, score, curColor, nextColor},
      dispose() { runner.stop(); c.remove(); bar.remove(); },
    };
  },
};

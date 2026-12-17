// 星尘弹珠台: luminous Plinko decompression game.
// Tap the top lane or press 连发 to drop neon marbles through staggered glowing pegs;
// every peg plays a soft pentatonic chime and landing in 2× / 5× / lucky 10× slots awards score & bonus balls.
import {canvas, loop, density} from './kit.js';

export const BOARD_W = 300, BOARD_H = 330;
export const SLOT_MULTS = [0.5, 1, 2, 5, 2, 1, 0.5];
export const BASE_POINTS = 10;

/** Generate staggered Plinko peg coordinates inside [BOARD_W, BOARD_H]. */
export function buildPegs(rows = 9) {
  const pegs = [];
  const topY = 48, rowGap = 25, colGap = 32;
  for (let r = 0; r < rows; r++) {
    const count = r % 2 === 0 ? 7 : 8;
    const span = (count - 1) * colGap;
    const startX = (BOARD_W - span) / 2;
    for (let c = 0; c < count; c++) {
      pegs.push({x: startX + c * colGap, y: topY + r * rowGap, row: r, glow: 0});
    }
  }
  return pegs;
}

/** Resolve which bottom slot index (0..SLOT_MULTS.length-1) an X coordinate falls into. */
export function slotIndexFor(x) {
  const slotW = BOARD_W / SLOT_MULTS.length;
  return Math.max(0, Math.min(SLOT_MULTS.length - 1, Math.floor(x / slotW)));
}

/** Score and free bonus balls gained from landing in slot `idx` (with optional lucky 10× slot). */
export function slotReward(idx, luckyIdx = -1) {
  const mult = idx === luckyIdx ? 10 : (SLOT_MULTS[idx] ?? 1);
  const points = Math.round(BASE_POINTS * mult);
  const bonusBalls = mult >= 10 ? 5 : mult >= 5 ? 3 : mult >= 2 ? 1 : 0;
  return {mult, points, bonusBalls};
}

const BALL_COLORS = ['#74c0fc', '#b197fc', '#ffa8a8', '#63e6be', '#ffd43b', '#f783ac'];

export default {
  id: 'plinko',
  name: '星尘弹珠台',
  icon: 'star',
  art: '🔮',
  accent: '#ae3ec9',
  accentLight: '#eebefa',
  note: '发光弹珠连发掉落',
  live: true,
  continuous: true,
  how: '点按弹珠台上方任意位置放球，或直接点「连发 5 颗」。掉进 2×/5×/幸运 10× 槽可返还弹珠，球用完可随时免费补满。',
  make({doc, win, host, saved, api}) {
    const wrap = doc.createElement('div');
    wrap.className = 'pk-wrap';
    wrap.innerHTML = `
      <div class="pk-bar">
        <span class="pk-balls">弹珠 <strong data-pk-balls>30</strong></span>
        <span data-pk-combo>幸运 10× 槽位闪烁中</span>
      </div>
      <div class="pk-stage" data-pk-stage></div>
      <div class="pk-actions">
        <button type="button" class="pk-btn pk-primary" data-pk-drop="1">掉 1 颗</button>
        <button type="button" class="pk-btn" data-pk-drop="5">连发 5 颗</button>
        <button type="button" class="pk-btn" data-pk-refill>补满</button>
      </div>
    `;
    host.append(wrap);

    const stage = wrap.querySelector('[data-pk-stage]');
    const ballsEl = wrap.querySelector('[data-pk-balls]');
    const comboEl = wrap.querySelector('[data-pk-combo]');
    const {canvas: c, g} = canvas(doc, BOARD_W, BOARD_H, {alpha: false});
    c.className = 'pk-canvas';
    stage.append(c);

    const pegs = buildPegs(9);
    // Bucket pegs by row for O(1) collision culling instead of testing all 68 pegs per ball
    const pegsByRow = Array.from({length: 9}, () => []);
    for (const peg of pegs) pegsByRow[peg.row].push(peg);
    const bgGrad = g ? (() => {
      const grad = g.createLinearGradient(0, 0, 0, BOARD_H);
      grad.addColorStop(0, '#13162b');
      grad.addColorStop(1, '#1c1838');
      return grad;
    })() : null;
    const slotW = BOARD_W / SLOT_MULTS.length;
    const slotY = BOARD_H - 38;
    const pegR = 4.2, ballR = 6;
    const minDist = pegR + ballR, minDist2 = minDist * minDist;

    let backdropCanvas = null, backdropLucky = -1;
    function getBackdrop(curLucky) {
      if (!g) return null;
      if (backdropCanvas && backdropLucky === curLucky) return backdropCanvas;
      const ratio = density(win);
      if (!backdropCanvas) {
        backdropCanvas = doc.createElement('canvas');
        backdropCanvas.width = Math.round(BOARD_W * ratio);
        backdropCanvas.height = Math.round(BOARD_H * ratio);
      }
      const bg = backdropCanvas.getContext?.('2d');
      if (!bg) return null;
      bg.setTransform?.(ratio, 0, 0, ratio, 0, 0);
      bg.fillStyle = bgGrad || '#13162b';
      bg.fillRect(0, 0, BOARD_W, BOARD_H);
      // Peg geometry and the star field only change when the lucky slot moves.
      bg.fillStyle = '#535682';
      for (let i = 1; i <= 68; i++) bg.fillRect((i * 83) % BOARD_W, 32 + (i * 47) % (slotY - 34), 1.2, 1.2);
      bg.fillStyle = '#c5d0f2';
      bg.beginPath();
      for (const peg of pegs) {
        bg.moveTo(peg.x + pegR, peg.y);
        bg.arc(peg.x, peg.y, pegR, 0, Math.PI * 2);
      }
      bg.fill();
      bg.fillStyle = 'rgba(255,255,255,0.06)';
      bg.fillRect(10, 8, BOARD_W - 20, 22);
      bg.fillStyle = 'rgba(255,255,255,0.82)';
      bg.font = '600 10px system-ui, sans-serif';
      bg.textAlign = 'center';
      bg.fillText('点按此处投放星尘弹珠', BOARD_W / 2, 22);
      // Pre-bake base slot frames & labels (only rebaked when luckyIdx changes every 8 drops!)
      bg.font = '700 11px ui-monospace, Consolas, monospace';
      for (let i = 0; i < SLOT_MULTS.length; i++) {
        const sx = i * slotW, mult = i === curLucky ? 10 : SLOT_MULTS[i];
        const tone = mult >= 10 ? '#f08c00' : mult >= 5 ? '#ae3ec9' : mult >= 2 ? '#1c7ed6' : mult >= 1 ? '#2b8a3e' : '#495057';
        bg.fillStyle = tone;
        bg.globalAlpha = 0.35;
        bg.fillRect(sx + 2, slotY, slotW - 4, BOARD_H - slotY - 4);
        bg.globalAlpha = 1;
        bg.strokeStyle = i === curLucky ? '#ffe066' : 'rgba(255,255,255,0.22)';
        bg.lineWidth = i === curLucky ? 2 : 1;
        bg.strokeRect(sx + 2.5, slotY + 0.5, slotW - 5, BOARD_H - slotY - 5);
        bg.fillStyle = i === curLucky ? '#fff3bf' : '#ffffff';
        bg.fillText(`${mult}×`, sx + slotW / 2, slotY + 21);
      }
      backdropLucky = curLucky;
      return backdropCanvas;
    }

    let score = Number(saved?.score) || 0;
    let stock = Number.isInteger(saved?.stock) ? Math.max(0, saved.stock) : 30;
    let drops = Number(saved?.drops) || 0;
    let luckyIdx = saved?.luckyIdx ?? 3, paused = !!saved;
    const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    let activeBalls = (saved?.balls || []).map(b => ({...b, trail: []}));
    let particles = [];
    let floats = [];
    let slotGlow = Array(SLOT_MULTS.length).fill(0);
    let burstTimers = [];
    let lastChimeAt = 0;

    function syncBar() {
      ballsEl.textContent = String(stock);
      comboEl.textContent = `当前幸运 10×：第 ${luckyIdx + 1} 槽`;
    }

    function spawnBall(x) {
      if (paused || activeBalls.length >= 32) return;
      tick.start();
      if (stock <= 0) {
        stock = 30;
        api.sound?.('match');
      }
      stock -= 1;
      drops += 1;
      if (drops % 8 === 0) luckyIdx = Math.floor(Math.random() * SLOT_MULTS.length);
      const clampedX = Math.max(24, Math.min(BOARD_W - 24, x));
      activeBalls.push({
        x: clampedX + (Math.random() - 0.5) * 4,
        y: 18,
        vx: (Math.random() - 0.5) * 32,
        vy: 15,
        col: BALL_COLORS[drops % BALL_COLORS.length],
        trail: [],
      });
      api.sound?.('tap');
      syncBar();
    }

    const tick = loop(win, dtMs => {
      const dt = Math.min(0.032, dtMs / 1000);
      const sub = 2;
      const sdt = dt / sub;
      const nowMs = win.performance?.now?.() ?? Date.now();
      const maxTrail = reduced ? 0 : activeBalls.length > 10 ? 3 : 5;

      for (const peg of pegs) {
        if (peg.glow > 0) peg.glow = Math.max(0, peg.glow - dt * 3.2);
      }
      for (let i = 0; i < slotGlow.length; i++) {
        if (slotGlow[i] > 0) slotGlow[i] = Math.max(0, slotGlow[i] - dt * 2.2);
      }

      let scoreChanged = false;
      let remaining = 0;
      for (const b of activeBalls) {
        for (let s = 0; s < sub; s++) {
          b.vy += 420 * sdt;
          b.x += b.vx * sdt;
          b.y += b.vy * sdt;
          if (b.x < ballR + 6) { b.x = ballR + 6; b.vx = Math.abs(b.vx) * 0.72 + 12; }
          if (b.x > BOARD_W - ballR - 6) { b.x = BOARD_W - ballR - 6; b.vx = -Math.abs(b.vx) * 0.72 - 12; }
          // Only test the 1-2 peg rows near b.y (topY = 48, rowGap = 25)
          const rCenter = Math.round((b.y - 48) / 25);
          const rLo = Math.max(0, rCenter - 1), rHi = Math.min(8, rCenter + 1);
          for (let r = rLo; r <= rHi; r++) {
            const rowPegs = pegsByRow[r];
            for (let pi = 0; pi < rowPegs.length; pi++) {
              const peg = rowPegs[pi];
              const dx = b.x - peg.x, dy = b.y - peg.y;
              const d2 = dx * dx + dy * dy;
              if (d2 > 0.001 && d2 < minDist2) {
                const d = Math.sqrt(d2);
                const nx = dx / d, ny = dy / d;
                b.x = peg.x + nx * minDist;
                b.y = peg.y + ny * minDist;
                const dot = b.vx * nx + b.vy * ny;
                if (dot < 0) {
                  b.vx = (b.vx - 1.66 * dot * nx) * 0.88 + (Math.random() - 0.5) * 28;
                  b.vy = (b.vy - 1.66 * dot * ny) * 0.82;
                }
                if (peg.glow < 0.4 && nowMs - lastChimeAt >= 45) {
                  lastChimeAt = nowMs;
                  api.sound?.('chime', {step: peg.row + 2});
                }
                peg.glow = 1;
              }
            }
          }
        }
        if (maxTrail) {
          const point = b.trail.length >= maxTrail ? b.trail.shift() : {};
          point.x = b.x; point.y = b.y; b.trail.push(point);
        }

        if (b.y >= slotY + 12) {
          const idx = slotIndexFor(b.x);
          const {mult, points, bonusBalls} = slotReward(idx, luckyIdx);
          score += points;
          stock += bonusBalls;
          slotGlow[idx] = 1;
          scoreChanged = true;
          if (nowMs - lastChimeAt >= 35 || mult >= 5) {
            lastChimeAt = nowMs;
            api.sound?.('chime', {step: mult >= 5 ? 11 : mult >= 2 ? 8 : 4, big: mult >= 5});
          }
          const burst = reduced ? 0 : mult >= 5 ? 8 : 4;
          for (let k = 0; k < burst && particles.length < 56; k++) {
            particles.push({
              x: b.x, y: slotY,
              vx: (Math.random() - 0.5) * 140,
              vy: -50 - Math.random() * 110,
              col: mult >= 5 ? '#ffd43b' : b.col,
              age: 0, life: 0.5,
            });
          }
          if (floats.length < 16) {
            floats.push({
              x: idx * slotW + slotW / 2,
              y: slotY - 6,
              text: bonusBalls ? `+${points} (+${bonusBalls}球)` : `+${points}`,
              col: mult >= 5 ? '#ffe066' : '#f8f9fa',
              age: 0, life: 0.85,
            });
          }
        } else {
          activeBalls[remaining++] = b;
        }
      }
      activeBalls.length = remaining;
      if (scoreChanged) {
        api.score(score);
        syncBar();
      }

      let pw = 0;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 260 * dt; p.age += dt;
        if (p.age < p.life) particles[pw++] = p;
      }
      particles.length = pw;
      let fw = 0;
      for (let i = 0; i < floats.length; i++) {
        const f = floats[i];
        f.y -= 28 * dt; f.age += dt;
        if (f.age < f.life) floats[fw++] = f;
      }
      floats.length = fw;

      draw();
      if (!remaining && !particles.length && !floats.length && !slotGlow.some(v => v > 0) && !pegs.some(p => p.glow > 0)) {
        tick.stop();
        api.save?.();
      }
    });

    function draw() {
      if (!g) return;
      const bd = getBackdrop(luckyIdx);
      if (bd) {
        g.drawImage(bd, 0, 0, BOARD_W, BOARD_H);
      } else {
        g.fillStyle = bgGrad || '#13162b';
        g.fillRect(0, 0, BOARD_W, BOARD_H);
      }

      for (let i = 0; i < pegs.length; i++) {
        const peg = pegs[i];
        if (peg.glow > 0.05) {
          g.fillStyle = `rgba(180,225,255,${peg.glow * 0.36})`;
          g.beginPath(); g.arc(peg.x, peg.y, pegR + 5 * peg.glow, 0, Math.PI * 2); g.fill();
        }
        if (peg.glow > 0.2) {
          g.fillStyle = '#fff3bf';
          g.beginPath(); g.arc(peg.x, peg.y, pegR, 0, Math.PI * 2); g.fill();
        }
      }

      // Dynamic slot hit flash overlay only for glowing slots
      for (let i = 0; i < SLOT_MULTS.length; i++) {
        if (slotGlow[i] <= 0.02) continue;
        const sx = i * slotW, mult = i === luckyIdx ? 10 : SLOT_MULTS[i];
        const tone = mult >= 10 ? '#f08c00' : mult >= 5 ? '#ae3ec9' : mult >= 2 ? '#1c7ed6' : mult >= 1 ? '#2b8a3e' : '#495057';
        g.fillStyle = tone;
        g.globalAlpha = slotGlow[i] * 0.55;
        g.fillRect(sx + 2, slotY, slotW - 4, BOARD_H - slotY - 4);
        g.globalAlpha = 1;
      }

      // Polyline trail + crisp ball
      g.lineCap = 'round';
      for (let bi = 0; bi < activeBalls.length; bi++) {
        const b = activeBalls[bi];
        if (b.trail.length > 1) {
          g.globalAlpha = 0.28;
          g.strokeStyle = b.col;
          g.lineWidth = ballR * 1.1;
          g.beginPath();
          g.moveTo(b.trail[0].x, b.trail[0].y);
          for (let i = 1; i < b.trail.length; i++) g.lineTo(b.trail[i].x, b.trail[i].y);
          g.stroke();
          g.globalAlpha = 1;
        }
        g.fillStyle = b.col;
        g.beginPath(); g.arc(b.x, b.y, ballR, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.75)';
        g.fillRect(b.x - 3, b.y - 3, 2.5, 2.5);
      }

      // Particles & floating score labels
      for (const p of particles) {
        g.globalAlpha = Math.max(0, 1 - p.age / p.life);
        g.fillStyle = p.col;
        g.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
      }
      g.font = '700 11px system-ui, sans-serif';
      for (const f of floats) {
        g.globalAlpha = Math.max(0, 1 - f.age / f.life);
        g.fillStyle = f.col;
        g.fillText(f.text, f.x, f.y);
      }
      g.globalAlpha = 1;
    }

    function clearBursts() {
      for (const id of burstTimers) win.clearTimeout(id);
      burstTimers = [];
    }

    function dropBurst(n, x = BOARD_W / 2) {
      // Don't queue a wall of timers while the button is being tapped repeatedly.
      const pending = burstTimers.length;
      n = Math.min(n, 32 - activeBalls.length - pending);
      for (let i = 0; i < n; i++) {
        const id = win.setTimeout(() => {
          burstTimers.splice(burstTimers.indexOf(id), 1);
          spawnBall(x + (Math.random() - 0.5) * 70);
        }, (pending + i) * 110);
        burstTimers.push(id);
      }
    }

    c.addEventListener('pointerdown', e => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const x = (e.clientX - r.left) * (BOARD_W / Math.max(1, r.width));
      spawnBall(x);
    });

    wrap.addEventListener('click', e => {
      const dropBtn = e.target.closest('[data-pk-drop]');
      if (dropBtn) {
        const n = Number(dropBtn.dataset.pkDrop) || 1;
        if (n === 1) spawnBall(BOARD_W / 2 + (Math.random() - 0.5) * 60);
        else dropBurst(n);
        return;
      }
      if (e.target.closest('[data-pk-refill]')) {
        stock = 30;
        api.sound?.('match');
        syncBar();
      }
    });

    function restart() {
      clearBursts(); tick.stop(); paused = false;
      for (const p of pegs) p.glow = 0;
      score = 0;
      stock = 30;
      drops = 0;
      luckyIdx = 3;
      activeBalls = [];
      particles = [];
      floats = [];
      slotGlow.fill(0);
      api.score(0);
      syncBar();
      draw();
    }

    api.score(score);
    syncBar();
    draw();

    return {
      restart,
      state: () => ({score, stock, drops, luckyIdx, balls: activeBalls.map(({x,y,vx,vy,col}) => ({x,y,vx,vy,col}))}),
      pause() { if (paused) return false; paused = true; clearBursts(); tick.stop(); },
      resume() { paused = false; if (activeBalls.length || particles.length || floats.length) tick.start(); },
      key(e) {
        if (e.key === ' ') { spawnBall(BOARD_W / 2 + (Math.random() - 0.5) * 70); return true; }
        return false;
      },
      dispose() { clearBursts(); tick.stop(); wrap.remove(); },
    };
  },
};

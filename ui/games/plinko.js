// 星尘弹珠台: luminous Plinko decompression game.
// Tap the top lane or press 连发 to drop neon marbles through staggered glowing pegs;
// every peg plays a soft pentatonic chime and landing in 2× / 5× / lucky 10× slots awards score & bonus balls.
import {canvas, loop} from './kit.js';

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
    const {canvas: c, g} = canvas(doc, BOARD_W, BOARD_H);
    c.className = 'pk-canvas';
    stage.append(c);

    const pegs = buildPegs(9);
    const slotW = BOARD_W / SLOT_MULTS.length;
    const slotY = BOARD_H - 38;
    const pegR = 4.2, ballR = 6;

    let score = Number(saved?.score) || 0;
    let stock = Number.isInteger(saved?.stock) ? Math.max(0, saved.stock) : 30;
    let drops = Number(saved?.drops) || 0;
    let luckyIdx = 3;
    let activeBalls = [];
    let particles = [];
    let floats = [];
    let slotGlow = Array(SLOT_MULTS.length).fill(0);
    let burstTimers = [];

    function syncBar() {
      ballsEl.textContent = String(stock);
      comboEl.textContent = `当前幸运 10×：第 ${luckyIdx + 1} 槽`;
    }

    function spawnBall(x) {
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

      for (const peg of pegs) {
        if (peg.glow > 0) peg.glow = Math.max(0, peg.glow - dt * 3.2);
      }
      for (let i = 0; i < slotGlow.length; i++) {
        if (slotGlow[i] > 0) slotGlow[i] = Math.max(0, slotGlow[i] - dt * 2.2);
      }

      const nextBalls = [];
      for (const b of activeBalls) {
        for (let s = 0; s < sub; s++) {
          b.vy += 420 * sdt;
          b.x += b.vx * sdt;
          b.y += b.vy * sdt;
          // Side walls
          if (b.x < ballR + 6) { b.x = ballR + 6; b.vx = Math.abs(b.vx) * 0.72 + 12; }
          if (b.x > BOARD_W - ballR - 6) { b.x = BOARD_W - ballR - 6; b.vx = -Math.abs(b.vx) * 0.72 - 12; }
          // Peg collisions
          const minDist = pegR + ballR;
          for (const peg of pegs) {
            const dx = b.x - peg.x, dy = b.y - peg.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > 0.001 && d2 < minDist * minDist) {
              const d = Math.sqrt(d2);
              const nx = dx / d, ny = dy / d;
              b.x = peg.x + nx * minDist;
              b.y = peg.y + ny * minDist;
              const dot = b.vx * nx + b.vy * ny;
              if (dot < 0) {
                b.vx = (b.vx - 1.66 * dot * nx) * 0.88 + (Math.random() - 0.5) * 28;
                b.vy = (b.vy - 1.66 * dot * ny) * 0.82;
              }
              if (peg.glow < 0.4) api.sound?.('chime', {step: peg.row + 2});
              peg.glow = 1;
            }
          }
        }
        b.trail.push({x: b.x, y: b.y});
        if (b.trail.length > 7) b.trail.shift();

        // Landed in bottom slot
        if (b.y >= slotY + 12) {
          const idx = slotIndexFor(b.x);
          const {mult, points, bonusBalls} = slotReward(idx, luckyIdx);
          score += points;
          stock += bonusBalls;
          slotGlow[idx] = 1;
          api.score(score);
          api.sound?.('chime', {step: mult >= 5 ? 11 : mult >= 2 ? 8 : 4, big: mult >= 5});
          for (let k = 0; k < (mult >= 5 ? 12 : 6); k++) {
            particles.push({
              x: b.x, y: slotY,
              vx: (Math.random() - 0.5) * 140,
              vy: -50 - Math.random() * 110,
              col: mult >= 5 ? '#ffd43b' : b.col,
              age: 0, life: 0.55,
            });
          }
          floats.push({
            x: idx * slotW + slotW / 2,
            y: slotY - 6,
            text: bonusBalls ? `+${points} (+${bonusBalls}球)` : `+${points}`,
            col: mult >= 5 ? '#ffe066' : '#f8f9fa',
            age: 0, life: 0.9,
          });
          syncBar();
        } else {
          nextBalls.push(b);
        }
      }
      activeBalls = nextBalls;

      for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 260 * dt; p.age += dt; }
      particles = particles.filter(p => p.age < p.life);
      for (const f of floats) { f.y -= 28 * dt; f.age += dt; }
      floats = floats.filter(f => f.age < f.life);

      draw();
    });

    function draw() {
      if (!g) return;
      const bg = g.createLinearGradient(0, 0, 0, BOARD_H);
      bg.addColorStop(0, '#13162b');
      bg.addColorStop(1, '#1c1838');
      g.fillStyle = bg;
      g.fillRect(0, 0, BOARD_W, BOARD_H);

      // Subtle top drop guide bar
      g.fillStyle = 'rgba(255,255,255,0.06)';
      g.fillRect(10, 8, BOARD_W - 20, 22);
      g.fillStyle = 'rgba(255,255,255,0.45)';
      g.font = '600 10px system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillText('点按此处投放星尘弹珠', BOARD_W / 2, 22);

      // Pegs
      for (const peg of pegs) {
        if (peg.glow > 0) {
          g.fillStyle = `rgba(180,225,255,${peg.glow * 0.42})`;
          g.beginPath(); g.arc(peg.x, peg.y, pegR + 6 * peg.glow, 0, Math.PI * 2); g.fill();
        }
        g.fillStyle = peg.glow > 0.2 ? '#fff3bf' : '#c5d0f2';
        g.beginPath(); g.arc(peg.x, peg.y, pegR, 0, Math.PI * 2); g.fill();
      }

      // Bottom multiplier slots
      for (let i = 0; i < SLOT_MULTS.length; i++) {
        const sx = i * slotW, mult = i === luckyIdx ? 10 : SLOT_MULTS[i];
        const tone = mult >= 10 ? '#f08c00' : mult >= 5 ? '#ae3ec9' : mult >= 2 ? '#1c7ed6' : mult >= 1 ? '#2b8a3e' : '#495057';
        g.fillStyle = tone;
        g.globalAlpha = 0.35 + slotGlow[i] * 0.55;
        g.fillRect(sx + 2, slotY, slotW - 4, BOARD_H - slotY - 4);
        g.globalAlpha = 1;
        g.strokeStyle = i === luckyIdx ? '#ffe066' : 'rgba(255,255,255,0.22)';
        g.lineWidth = i === luckyIdx ? 2 : 1;
        g.strokeRect(sx + 2.5, slotY + 0.5, slotW - 5, BOARD_H - slotY - 5);
        g.fillStyle = i === luckyIdx ? '#fff3bf' : '#ffffff';
        g.font = '700 11px ui-monospace, Consolas, monospace';
        g.textAlign = 'center';
        g.fillText(`${mult}×`, sx + slotW / 2, slotY + 21);
      }

      // Trails & balls
      for (const b of activeBalls) {
        for (let i = 0; i < b.trail.length; i++) {
          const t = b.trail[i];
          g.globalAlpha = ((i + 1) / b.trail.length) * 0.32;
          g.fillStyle = b.col;
          g.beginPath(); g.arc(t.x, t.y, ballR * 0.72, 0, Math.PI * 2); g.fill();
        }
        g.globalAlpha = 1;
        g.fillStyle = b.col;
        g.beginPath(); g.arc(b.x, b.y, ballR, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.75)';
        g.beginPath(); g.arc(b.x - 2, b.y - 2, 2, 0, Math.PI * 2); g.fill();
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
      for (let i = 0; i < n; i++) {
        const id = win.setTimeout(() => {
          spawnBall(x + (Math.random() - 0.5) * 70);
        }, i * 110);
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
      clearBursts();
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
      tick.start();
    }

    api.score(score);
    syncBar();
    draw();
    tick.start();

    return {
      restart,
      state: () => ({score, stock, drops}),
      pause() { clearBursts(); if (!tick.running) return false; tick.stop(); },
      resume() { tick.start(); },
      key(e) {
        if (e.key === ' ') { spawnBall(BOARD_W / 2 + (Math.random() - 0.5) * 70); return true; }
        return false;
      },
      dispose() { clearBursts(); tick.stop(); wrap.remove(); },
    };
  },
};

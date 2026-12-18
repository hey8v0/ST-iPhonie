// 弹球破砖肉鸽 (Ballz): aim & fire growing streams of bouncing balls to shatter numbered bricks before they reach the floor.

import {canvas} from './kit.js';

export const BZ_COLS = 7;
export const BZ_ROWS = 8;

/** Generates one new top row of numbered bricks + a guaranteed +1 ball pickup. */
export function generateBallzRow(round, cols = BZ_COLS, rng = Math.random) {
  const row = [];
  const pickupCol = Math.floor(rng() * cols);
  const minBricks = round <= 2 ? 2 : 3;
  const maxBricks = Math.min(cols - 1, 3 + Math.floor(round / 5));
  const wanted = minBricks + Math.floor(rng() * (maxBricks - minBricks + 1));
  const slots = [];
  for (let c = 0; c < cols; c++) if (c !== pickupCol) slots.push(c);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  const brickCols = new Set(slots.slice(0, wanted));
  for (let c = 0; c < cols; c++) {
    if (c === pickupCol) {
      row.push({kind: 'plus', col: c, row: 0});
    } else if (brickCols.has(c)) {
      const elite = round >= 4 && rng() < 0.16;
      const hp = elite ? round * 2 : round;
      row.push({kind: 'brick', col: c, row: 0, hp, maxHp: hp, hit: 0});
    }
  }
  return row;
}

/** Computes a normalized launch direction clamped safely above horizontal so balls never stall sideways. */
export function clampAimDir(dx, dy) {
  let vx = dx, vy = dy;
  if (vy > -0.18) vy = -0.18;
  const d = Math.hypot(vx, vy) || 1;
  vx /= d; vy /= d;
  const minSin = 0.2;
  if (vy > -minSin) {
    vy = -minSin;
    vx = (vx >= 0 ? 1 : -1) * Math.sqrt(1 - minSin * minSin);
  }
  return {vx, vy};
}

const W = 294, H = 376, PAD = 6, TOP_Y = 26, FLOOR_Y = H - 18;
const CELL_W = (W - PAD * 2) / BZ_COLS;
const CELL_H = (FLOOR_Y - TOP_Y - 12) / BZ_ROWS;
const BALL_R = 5.2, BALL_SPD = 490;

function brickColor(hp) {
  if (hp <= 3) return '#22b8cf';
  if (hp <= 8) return '#40c057';
  if (hp <= 15) return '#fab005';
  if (hp <= 26) return '#fd7e14';
  if (hp <= 42) return '#fa5252';
  return '#ae3ec9';
}

export default {
  id: 'ballz', name: '弹球破砖', icon: 'breakout', art: '🎱',
  accent: '#e8590c', accentLight: '#ffc078', live: true,
  note: '瞄准反弹，几十颗弹球轰碎砖墙',
  how: '按住画布瞄准反射虚线、松手连发弹球轰碎数字砖块；吃掉绿色 +1 球越滚越多，砖块压到底线就结束！',
  make({doc, win, host, api, saved}) {
    const wrap = doc.createElement('div');
    wrap.className = 'bz-wrap';
    wrap.innerHTML = `<div class="bz-hud">
      <span class="bz-pill">回合 <b data-bz-round>1</b></span>
      <span class="bz-pill">弹球 <b data-bz-balls>×1</b></span>
      <button type="button" class="chip-button bz-recall" data-bz-recall disabled>极速收回</button>
    </div>
    <div class="bz-stage"></div>`;
    host.append(wrap);

    const roundEl = wrap.querySelector('[data-bz-round]');
    const ballsEl = wrap.querySelector('[data-bz-balls]');
    const recallBtn = wrap.querySelector('[data-bz-recall]');
    const stage = wrap.querySelector('.bz-stage');
    const {canvas: c, g: ctx} = canvas(doc, W, H, {alpha: false});
    stage.append(c);

    const ac = new win.AbortController();
    let raf = 0, last = 0, paused = false, dead = false;
    let round = 1, ballCount = 1, bonusBalls = 0, score = 0, volleyHits = 0;
    let launchX = W / 2, nextLaunchX = null;
    let shooting = false, toFire = 0, fireTimer = 0, fireDir = {vx: 0, vy: -1};
    let bricks = [], pickups = [], balls = [], sparks = [];
    let aiming = false, aimId = null, aimDir = {vx: 0, vy: -1};

    function syncHud() {
      roundEl.textContent = String(round);
      ballsEl.textContent = `×${ballCount}`;
      recallBtn.disabled = !shooting;
    }

    function spawnNewRow() {
      for (const b of bricks) b.row++;
      for (const p of pickups) p.row++;
      pickups = pickups.filter(p => p.row < BZ_ROWS - 1);
      const added = generateBallzRow(round);
      for (const item of added) {
        if (item.kind === 'brick') bricks.push(item);
        else pickups.push(item);
      }
      if (bricks.some(b => b.row >= BZ_ROWS - 1)) {
        dead = true;
        shooting = false;
        balls = [];
        syncHud();
        api.sound('lose');
        api.over({score, title: '砖墙压顶', note: `闯到第 ${round} 回合 · 最高拥有 ${ballCount} 颗弹球`});
      }
    }

    function finishVolley() {
      shooting = false;
      toFire = 0;
      balls = [];
      if (nextLaunchX != null) launchX = Math.max(16, Math.min(W - 16, nextLaunchX));
      nextLaunchX = null;
      ballCount += bonusBalls;
      bonusBalls = 0;
      round++;
      spawnNewRow();
      syncHud();
      if (!dead) api.save();
    }

    function addSpark(x, y, col) {
      if (sparks.length > 60) return;
      for (let i = 0; i < 5; i++) {
        const a = Math.random() * Math.PI * 2, sp = 40 + Math.random() * 90;
        sparks.push({x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.25, col});
      }
    }

    function brickRect(b) {
      return {
        x: PAD + b.col * CELL_W + 2,
        y: TOP_Y + b.row * CELL_H + 2,
        w: CELL_W - 4,
        h: CELL_H - 4,
      };
    }

    function step(dt) {
      if (paused || dead) return;
      for (const b of bricks) if (b.hit > 0) b.hit = Math.max(0, b.hit - dt);
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
        if (p.life <= 0) sparks.splice(i, 1);
      }

      if (!shooting) return;

      if (toFire > 0) {
        fireTimer -= dt;
        while (toFire > 0 && fireTimer <= 0) {
          toFire--;
          fireTimer += 0.048;
          balls.push({x: launchX, y: FLOOR_Y - BALL_R, vx: fireDir.vx * BALL_SPD, vy: fireDir.vy * BALL_SPD});
        }
      }

      // Sub-step physics (3 steps per frame) to prevent fast-ball tunneling through thin bricks
      const sub = 3, h = dt / sub;
      for (let s = 0; s < sub; s++) {
        for (let i = balls.length - 1; i >= 0; i--) {
          const ball = balls[i];
          ball.x += ball.vx * h;
          ball.y += ball.vy * h;

          if (ball.x < BALL_R + 2) { ball.x = BALL_R + 2; ball.vx = Math.abs(ball.vx); api.sound('bounce'); }
          else if (ball.x > W - BALL_R - 2) { ball.x = W - BALL_R - 2; ball.vx = -Math.abs(ball.vx); api.sound('bounce'); }
          if (ball.y < TOP_Y + BALL_R) { ball.y = TOP_Y + BALL_R; ball.vy = Math.abs(ball.vy); api.sound('bounce'); }

          // Floor return
          if (ball.y >= FLOOR_Y - BALL_R && ball.vy > 0) {
            if (nextLaunchX == null) nextLaunchX = ball.x;
            balls.splice(i, 1);
            continue;
          }

          // Pickup +1 ball check
          for (let p = pickups.length - 1; p >= 0; p--) {
            const pk = pickups[p];
            const px = PAD + (pk.col + 0.5) * CELL_W;
            const py = TOP_Y + (pk.row + 0.5) * CELL_H;
            if (Math.hypot(ball.x - px, ball.y - py) < BALL_R + 9) {
              pickups.splice(p, 1);
              bonusBalls++;
              api.sound('plusBall');
              addSpark(px, py, '#51cf66');
            }
          }

          // Brick AABB collision
          for (let j = bricks.length - 1; j >= 0; j--) {
            const br = bricks[j], r = brickRect(br);
            const cx = Math.max(r.x, Math.min(ball.x, r.x + r.w));
            const cy = Math.max(r.y, Math.min(ball.y, r.y + r.h));
            const dx = ball.x - cx, dy = ball.y - cy;
            if (dx * dx + dy * dy <= BALL_R * BALL_R) {
              if (Math.abs(dx) > Math.abs(dy)) {
                ball.vx = dx >= 0 ? Math.abs(ball.vx) : -Math.abs(ball.vx);
              } else {
                ball.vy = dy >= 0 ? Math.abs(ball.vy) : -Math.abs(ball.vy);
              }
              // Gentle vertical nudge so balls never bounce forever near horizontal
              if (Math.abs(ball.vy) < 40) ball.vy = (ball.vy >= 0 ? 1 : -1) * 55;
              br.hp--;
              br.hit = 0.1;
              score++;
              api.score(score);
              if (br.hp <= 0) {
                addSpark(r.x + r.w / 2, r.y + r.h / 2, brickColor(br.maxHp));
                bricks.splice(j, 1);
                api.sound('brickBreak');
              } else {
                api.sound('brickHit', {combo: volleyHits++});
              }
              break;
            }
          }
        }
      }

      if (toFire <= 0 && balls.length === 0) finishVolley();
    }

    function drawAimRay() {
      let x = launchX, y = FLOOR_Y - BALL_R;
      let vx = aimDir.vx, vy = aimDir.vy;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 6]);
      ctx.beginPath();
      ctx.moveTo(x, y);
      let bounces = 0;
      for (let stepIdx = 0; stepIdx < 48; stepIdx++) {
        x += vx * 8;
        y += vy * 8;
        if (x < BALL_R + 2) { x = BALL_R + 2; vx = Math.abs(vx); bounces++; }
        else if (x > W - BALL_R - 2) { x = W - BALL_R - 2; vx = -Math.abs(vx); bounces++; }
        if (y < TOP_Y + BALL_R) { y = TOP_Y + BALL_R; vy = Math.abs(vy); bounces++; }
        ctx.lineTo(x, y);
        if (bounces > 1 || y >= FLOOR_Y) break;
        if (bricks.some(b => {
          const r = brickRect(b);
          return x >= r.x - BALL_R && x <= r.x + r.w + BALL_R && y >= r.y - BALL_R && y <= r.y + r.h + BALL_R;
        })) break;
      }
      ctx.stroke();
      ctx.restore();
    }

    function draw() {
      if (!ctx) return;
      ctx.fillStyle = '#141724';
      ctx.fillRect(0, 0, W, H);

      // Top bar & danger line
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, TOP_Y); ctx.lineTo(W, TOP_Y); ctx.stroke();
      ctx.strokeStyle = 'rgba(250,82,82,0.38)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(PAD, TOP_Y + (BZ_ROWS - 1) * CELL_H); ctx.lineTo(W - PAD, TOP_Y + (BZ_ROWS - 1) * CELL_H); ctx.stroke();
      ctx.setLineDash([]);

      // Bricks
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 13px system-ui, sans-serif';
      for (const b of bricks) {
        const r = brickRect(b);
        ctx.fillStyle = b.hit > 0 ? '#ffffff' : brickColor(b.hp);
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(r.x, r.y, r.w, r.h, 6) : ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill();
        ctx.fillStyle = b.hit > 0 ? '#141724' : '#ffffff';
        ctx.fillText(String(b.hp), r.x + r.w / 2, r.y + r.h / 2 + 0.5);
      }

      // +1 Ball pickups
      for (const pk of pickups) {
        const px = PAD + (pk.col + 0.5) * CELL_W, py = TOP_Y + (pk.row + 0.5) * CELL_H;
        ctx.strokeStyle = '#51cf66';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px, py, 9.5, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#51cf66';
        ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill();
      }

      // Sparks
      for (const p of sparks) {
        ctx.fillStyle = p.col;
        ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      }

      // Aim preview
      if (aiming && !shooting && !dead) drawAimRay();

      // Launcher origin ball
      if (!shooting || toFire > 0) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(launchX, FLOOR_Y - BALL_R, BALL_R, 0, Math.PI * 2); ctx.fill();
      }
      if (nextLaunchX != null) {
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.beginPath(); ctx.arc(nextLaunchX, FLOOR_Y - BALL_R, BALL_R, 0, Math.PI * 2); ctx.fill();
      }

      // Flying balls
      ctx.fillStyle = '#ffd43b';
      for (const ball of balls) {
        ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2); ctx.fill();
      }

      // Subtle floor strip
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, FLOOR_Y, W, H - FLOOR_Y);
    }

    function loop(now) {
      raf = win.requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      step(dt);
      draw();
    }

    function updateAim(e) {
      const r = c.getBoundingClientRect();
      const px = ((e.clientX - r.left) / (r.width || 1)) * W;
      const py = ((e.clientY - r.top) / (r.height || 1)) * H;
      const dx = px - launchX, dy = py - (FLOOR_Y - BALL_R);
      // Direct aim when pointing upward; slingshot mirror when pulling downward!
      aimDir = dy < -10 ? clampAimDir(dx, dy) : clampAimDir(-dx, -Math.abs(dy || 30));
    }

    c.addEventListener('pointerdown', e => {
      if (shooting || dead) return;
      e.preventDefault();
      aiming = true; aimId = e.pointerId;
      try { c.setPointerCapture?.(e.pointerId); } catch {}
      updateAim(e);
    }, {signal: ac.signal});
    c.addEventListener('pointermove', e => {
      if (!aiming || (aimId != null && e.pointerId !== aimId)) return;
      e.preventDefault();
      updateAim(e);
    }, {signal: ac.signal});
    const releaseAim = e => {
      if (!aiming || (aimId != null && e?.pointerId != null && e.pointerId !== aimId)) return;
      aiming = false; aimId = null;
      if (shooting || dead) return;
      fireDir = {...aimDir};
      shooting = true;
      toFire = ballCount;
      fireTimer = 0;
      volleyHits = 0;
      nextLaunchX = null;
      syncHud();
      api.sound('launch');
    };
    c.addEventListener('pointerup', releaseAim, {signal: ac.signal});
    c.addEventListener('pointercancel', () => { aiming = false; aimId = null; }, {signal: ac.signal});

    recallBtn.addEventListener('click', () => {
      if (!shooting || dead) return;
      api.sound('recall');
      finishVolley();
    }, {signal: ac.signal});

    function reset(restore) {
      dead = false; shooting = false; aiming = false; balls = []; sparks = []; toFire = 0; bonusBalls = 0; nextLaunchX = null;
      if (restore && saved && Number.isInteger(saved.round) && Array.isArray(saved.bricks) && saved.bricks.length) {
        round = Math.max(1, saved.round);
        ballCount = Math.max(1, Number(saved.ballCount) || 1);
        score = Math.max(0, Number(saved.score) || 0);
        launchX = Math.max(16, Math.min(W - 16, Number(saved.launchX) || W / 2));
        bricks = saved.bricks.map(b => ({...b, hit: 0}));
        pickups = Array.isArray(saved.pickups) ? saved.pickups.map(p => ({...p})) : [];
      } else {
        round = 1; ballCount = 1; score = 0; launchX = W / 2; bricks = []; pickups = [];
        spawnNewRow();
      }
      api.score(score);
      syncHud();
      api.save();
    }

    reset(true);
    last = win.performance?.now?.() || Date.now();
    raf = win.requestAnimationFrame(loop);

    return {
      restart: () => reset(false),
      pause: on => { paused = !!on; if (!paused) last = win.performance?.now?.() || Date.now(); },
      state: () => ({round, ballCount, score, launchX, bricks, pickups}),
      dispose: () => { win.cancelAnimationFrame(raf); ac.abort(); },
    };
  },
};

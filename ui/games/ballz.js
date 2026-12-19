// 弹球破砖肉鸽 (Ballz): aim & fire growing streams of bouncing balls with bevel bricks, laser bonus orbs & fast-forward!

import {canvas} from './kit.js';

export const BZ_COLS = 7;
export const BZ_ROWS = 8;

/** Generates one new top row of numbered bricks + a guaranteed +1 ball pickup + occasional laser orb. */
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
  const spareCols = slots.slice(wanted);
  const laserCol = round >= 3 && spareCols.length && rng() < 0.34 ? spareCols[0] : -1;
  const laserKind = rng() < 0.5 ? 'laser-h' : 'laser-v';

  for (let c = 0; c < cols; c++) {
    if (c === pickupCol) {
      row.push({kind: 'plus', col: c, row: 0});
    } else if (c === laserCol) {
      row.push({kind: laserKind, col: c, row: 0, used: false});
    } else if (brickCols.has(c)) {
      const elite = round >= 4 && rng() < 0.16;
      const roll = rng();
      const special = !elite && round >= 2 && roll < 0.14 ? 'bomb' : !elite && round >= 3 && roll < 0.25 ? 'prism' : '';
      const hp = elite ? round * 2 : special === 'bomb' ? Math.max(1, Math.ceil(round * 0.8)) : round;
      row.push({kind: 'brick', col: c, row: 0, hp, maxHp: hp, elite, special, hit: 0});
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
  id: 'ballz', name: '弹球破砖', icon: 'breakout', art: '🎯',
  accent: '#f77034', accentLight: '#fff0ba', live: true,
  note: '反弹连发·爆裂砖与棱镜折射',
  how: '按住画布瞄准反射虚线、松手连发弹球轰碎数字砖块；绿色 +1 增球，青紫激光球横扫整行/列，爆裂砖击碎后 3×3 炸伤邻砖，棱镜砖随机折射击碎远处砖块！',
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
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    let raf = 0, last = 0, paused = false, dead = false;
    let round = 1, ballCount = 1, bonusBalls = 0, score = 0, volleyHits = 0, volleyTime = 0;
    let launchX = W / 2, nextLaunchX = null;
    let shooting = false, toFire = 0, fireTimer = 0, fireDir = {vx: 0, vy: -1};
    let bricks = [], pickups = [], balls = [], sparks = [], beams = [], rings = [];
    let aiming = false, aimId = null, aimDir = {vx: 0, vy: -1};

    function syncHud() {
      roundEl.textContent = String(round);
      ballsEl.textContent = `×${ballCount}`;
      recallBtn.disabled = !shooting;
    }

    function spawnNewRow() {
      for (const b of bricks) b.row++;
      for (const p of pickups) p.row++;
      pickups = pickups.filter(p => p.row < BZ_ROWS - 1 && !p.used);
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
      volleyTime = 0;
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

    function addSpark(x, y, col, n = 6) {
      if (reduced() || sparks.length > 64) return;
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, sp = 45 + Math.random() * 95;
        sparks.push({x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.28, col});
      }
    }

    function explodeBombBrick(br) {
      const rr = brickRect(br);
      const cx = rr.x + rr.w / 2, cy = rr.y + rr.h / 2;
      if (!reduced()) rings.push({x: cx, y: cy, r: 10, maxR: CELL_W * 1.65, life: 0.26, col: '#ff922b'});
      const splash = Math.max(2, Math.ceil(round * 0.65));
      for (let k = bricks.length - 1; k >= 0; k--) {
        const other = bricks[k];
        if (other === br) continue;
        if (Math.abs(other.row - br.row) <= 1 && Math.abs(other.col - br.col) <= 1) {
          other.hp -= splash;
          other.hit = 0.14;
          score += splash;
          if (other.hp <= 0) {
            const or = brickRect(other);
            addSpark(or.x + or.w / 2, or.y + or.h / 2, brickColor(other.maxHp), 6);
            bricks.splice(k, 1);
          }
        }
      }
      api.sound('bomb', {pan: (cx / W) * 2 - 1});
    }

    function brickRect(b) {
      return {
        x: PAD + b.col * CELL_W + 2,
        y: TOP_Y + b.row * CELL_H + 2,
        w: CELL_W - 4,
        h: CELL_H - 4,
      };
    }

    function triggerLaser(pk) {
      pk.used = true;
      pk.cd = 0.08;
      const horiz = pk.kind === 'laser-h';
      beams.push({horiz, row: pk.row, col: pk.col, life: 0.16, color: horiz ? '#66d9e8' : '#da77f2'});
      for (let j = bricks.length - 1; j >= 0; j--) {
        const br = bricks[j];
        if ((horiz && br.row === pk.row) || (!horiz && br.col === pk.col)) {
          br.hp--;
          br.hit = 0.1;
          score++;
          if (br.hp <= 0) {
            const r = brickRect(br);
            addSpark(r.x + r.w / 2, r.y + r.h / 2, brickColor(br.maxHp), 7);
            bricks.splice(j, 1);
          }
        }
      }
      api.score(score);
      api.sound('stripe');
    }

    function step(dt) {
      if (paused || dead) return;
      for (const b of bricks) if (b.hit > 0) b.hit = Math.max(0, b.hit - dt);
      for (const pk of pickups) if (pk.cd > 0) pk.cd = Math.max(0, pk.cd - dt);
      for (let i = beams.length - 1; i >= 0; i--) { beams[i].life -= dt; if (beams[i].life <= 0) beams.splice(i, 1); }
      for (let i = rings.length - 1; i >= 0; i--) { rings[i].life -= dt; if (rings[i].life <= 0) rings.splice(i, 1); }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
        if (p.life <= 0) sparks.splice(i, 1);
      }

      if (!shooting) return;
      volleyTime += dt;
      const speedMult = volleyTime > 5 ? 1.85 : 1;
      const effDt = dt * speedMult;

      if (toFire > 0) {
        fireTimer -= effDt;
        while (toFire > 0 && fireTimer <= 0) {
          toFire--;
          fireTimer += 0.048;
          balls.push({x: launchX, y: FLOOR_Y - BALL_R, vx: fireDir.vx * BALL_SPD, vy: fireDir.vy * BALL_SPD, trail: []});
        }
      }

      const sub = speedMult > 1 ? 5 : 3, h = effDt / sub;
      for (let s = 0; s < sub; s++) {
        for (let i = balls.length - 1; i >= 0; i--) {
          const ball = balls[i];
          if (s === 0 && !reduced()) {
            ball.trail.push(ball.x, ball.y);
            if (ball.trail.length > 10) ball.trail.splice(0, 2);
          }
          ball.x += ball.vx * h;
          ball.y += ball.vy * h;

          if (ball.x < BALL_R + 2) { ball.x = BALL_R + 2; ball.vx = Math.abs(ball.vx); api.sound('bounce', {pan: -0.9}); }
          else if (ball.x > W - BALL_R - 2) { ball.x = W - BALL_R - 2; ball.vx = -Math.abs(ball.vx); api.sound('bounce', {pan: 0.9}); }
          if (ball.y < TOP_Y + BALL_R) { ball.y = TOP_Y + BALL_R; ball.vy = Math.abs(ball.vy); api.sound('bounce'); }

          if (ball.y >= FLOOR_Y - BALL_R && ball.vy > 0) {
            if (nextLaunchX == null) nextLaunchX = ball.x;
            balls.splice(i, 1);
            continue;
          }

          // Pickups (+1 Ball & Laser Orbs)
          for (let p = pickups.length - 1; p >= 0; p--) {
            const pk = pickups[p];
            const px = PAD + (pk.col + 0.5) * CELL_W;
            const py = TOP_Y + (pk.row + 0.5) * CELL_H;
            if (Math.hypot(ball.x - px, ball.y - py) < BALL_R + 9.5) {
              if (pk.kind === 'plus') {
                pickups.splice(p, 1);
                bonusBalls++;
                api.sound('plusBall');
                addSpark(px, py, '#51cf66', 7);
              } else if (!(pk.cd > 0)) {
                triggerLaser(pk);
              }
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
              if (Math.abs(ball.vy) < 40) ball.vy = (ball.vy >= 0 ? 1 : -1) * 55;
              br.hp--;
              br.hit = 0.12;
              score++;
              const pan = ((r.x + r.w / 2) / W) * 2 - 1;
              if (br.special === 'prism') {
                // Prism brick gently refracts ball angle + sparks!
                const kick = (Math.random() - 0.5) * 0.45;
                const ang = Math.atan2(ball.vy, ball.vx) + kick;
                const spd = Math.hypot(ball.vx, ball.vy);
                ball.vx = Math.cos(ang) * spd;
                ball.vy = Math.sin(ang) * spd;
                if (Math.abs(ball.vy) < 60) ball.vy = (ball.vy >= 0 ? 1 : -1) * 70;
                addSpark(r.x + r.w / 2, r.y + r.h / 2, '#66d9e8', 5);
              }
              api.score(score);
              if (br.hp <= 0) {
                const wasBomb = br.special === 'bomb';
                addSpark(r.x + r.w / 2, r.y + r.h / 2, brickColor(br.maxHp), 8);
                bricks.splice(j, 1);
                if (wasBomb) explodeBombBrick(br);
                else api.sound('brickBreak', {pan});
              } else {
                api.sound(br.special === 'prism' ? 'chime' : 'brickHit', {combo: volleyHits++, step: volleyHits % 10, pan});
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
      ctx.strokeStyle = 'rgba(255,232,128,0.85)';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(x, y);
      let bounces = 0;
      for (let stepIdx = 0; stepIdx < 54; stepIdx++) {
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
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffe066';
      ctx.beginPath(); ctx.arc(x, y, 3.8, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    function draw(now) {
      if (!ctx) return;
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, '#121626'); bg.addColorStop(1, '#1a1f36');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // Top bar & fast-forward indicator
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, TOP_Y); ctx.lineTo(W, TOP_Y); ctx.stroke();
      if (shooting && volleyTime > 5) {
        ctx.fillStyle = '#ffd43b';
        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText('⚡ 2× 加速中', W - 8, 13);
      }
      ctx.strokeStyle = 'rgba(250,82,82,0.42)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(PAD, TOP_Y + (BZ_ROWS - 1) * CELL_H); ctx.lineTo(W - PAD, TOP_Y + (BZ_ROWS - 1) * CELL_H); ctx.stroke();
      ctx.setLineDash([]);

      // Laser beams
      for (const bm of beams) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, bm.life * 7);
        ctx.fillStyle = bm.color;
        if (bm.horiz) ctx.fillRect(PAD, TOP_Y + (bm.row + 0.34) * CELL_H, W - PAD * 2, CELL_H * 0.32);
        else ctx.fillRect(PAD + (bm.col + 0.34) * CELL_W, TOP_Y, CELL_W * 0.32, FLOOR_Y - TOP_Y);
        ctx.restore();
      }

      // Beveled bricks with hit-squash & damage cracks!
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 13px system-ui, sans-serif';
      for (const b of bricks) {
        const r = brickRect(b);
        const sq = b.hit > 0 ? 1.5 : 0;
        const bx = r.x + sq, by = r.y + sq, bw = r.w - sq * 2, bh = r.h - sq * 2;
        const base = b.hit > 0 ? '#ffffff' : b.special === 'bomb' ? '#e8590c' : b.special === 'prism' ? '#15aabf' : brickColor(b.hp);
        ctx.fillStyle = base;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, 6) : ctx.rect(bx, by, bw, bh);
        ctx.fill();
        // Top gloss bevel & bottom depth rim
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillRect(bx + 3, by + 1.5, bw - 6, 3);
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fillRect(bx + 3, by + bh - 3.5, bw - 6, 2.5);
        if (b.elite || b.special) {
          ctx.strokeStyle = b.special === 'bomb' ? '#ffd43b' : b.special === 'prism' ? '#c5f6fa' : '#ffe066';
          ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx + 0.8, by + 0.8, bw - 1.6, bh - 1.6, 5.5) : ctx.rect(bx, by, bw, bh); ctx.stroke();
        }
        // Fracture crack lines when below 45% HP
        if (b.maxHp >= 4 && b.hp <= b.maxHp * 0.45 && b.hit <= 0) {
          ctx.strokeStyle = 'rgba(15,20,40,0.5)'; ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(bx + 5, by + 4); ctx.lineTo(bx + bw * 0.36, by + bh * 0.45); ctx.lineTo(bx + bw * 0.28, by + bh - 5);
          ctx.stroke();
        }
        ctx.fillStyle = b.hit > 0 ? '#141724' : '#ffffff';
        ctx.fillText(b.special === 'bomb' ? `✦${b.hp}` : b.special === 'prism' ? `◇${b.hp}` : String(b.hp), bx + bw / 2, by + bh / 2 + 0.5);
      }

      // +1 Ball pickups & Laser Bonus Orbs
      const pulse = Math.sin((now || 0) / 200);
      for (const pk of pickups) {
        const px = PAD + (pk.col + 0.5) * CELL_W, py = TOP_Y + (pk.row + 0.5) * CELL_H;
        if (pk.kind === 'plus') {
          ctx.strokeStyle = '#51cf66'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(px, py, 9.5 + pulse * 1.1, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = '#51cf66';
          ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill();
        } else {
          const col = pk.kind === 'laser-h' ? '#66d9e8' : '#da77f2';
          ctx.strokeStyle = col; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(px, py, 10 + pulse * 1.1, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = col;
          ctx.font = 'bold 12px system-ui, sans-serif';
          ctx.fillText(pk.kind === 'laser-h' ? '↔' : '↕', px, py + 0.5);
        }
      }

      for (const rg of rings) {
        const k = 1 - rg.life / 0.26;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - k);
        ctx.strokeStyle = rg.col; ctx.lineWidth = 3 * (1 - k * 0.5);
        ctx.beginPath(); ctx.arc(rg.x, rg.y, rg.r + (rg.maxR - rg.r) * k, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
      for (const p of sparks) {
        ctx.fillStyle = p.col;
        ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      }

      if (aiming && !shooting && !dead) drawAimRay();

      if (!shooting || toFire > 0) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(launchX, FLOOR_Y - BALL_R, BALL_R, 0, Math.PI * 2); ctx.fill();
      }
      if (nextLaunchX != null) {
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.beginPath(); ctx.arc(nextLaunchX, FLOOR_Y - BALL_R, BALL_R, 0, Math.PI * 2); ctx.fill();
      }

      // Flying balls with luminous multi-node tapered motion trails (respects lightMotion)
      for (const ball of balls) {
        if (!reduced() && ball.trail?.length >= 4) {
          const pts = ball.trail;
          for (let ti = 0; ti < pts.length - 2; ti += 2) {
            const frac = (ti + 2) / pts.length;
            ctx.fillStyle = `rgba(255,212,59,${(frac * 0.34).toFixed(2)})`;
            ctx.beginPath(); ctx.arc(pts[ti], pts[ti + 1], BALL_R * (0.45 + frac * 0.45), 0, Math.PI * 2); ctx.fill();
          }
        }
        ctx.fillStyle = '#ffd43b';
        ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2); ctx.fill();
      }

      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, FLOOR_Y, W, H - FLOOR_Y);
    }

    function stopLoop() {
      if (raf) { win.cancelAnimationFrame(raf); raf = 0; }
    }
    function startLoop() {
      if (raf || paused || dead) return;
      last = win.performance?.now?.() || Date.now();
      raf = win.requestAnimationFrame(loop);
    }
    function loop(now) {
      raf = 0;
      if (paused || dead) return;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      step(dt);
      draw(now);
      if (!paused && !dead) raf = win.requestAnimationFrame(loop);
    }

    function updateAim(e) {
      const r = c.getBoundingClientRect();
      const px = ((e.clientX - r.left) / (r.width || 1)) * W;
      const py = ((e.clientY - r.top) / (r.height || 1)) * H;
      const dx = px - launchX, dy = py - (FLOOR_Y - BALL_R);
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
      volleyTime = 0;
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
      dead = false; shooting = false; aiming = false; balls = []; sparks = []; beams = []; rings = []; toFire = 0; bonusBalls = 0; volleyTime = 0; nextLaunchX = null;
      if (restore && saved && Number.isInteger(saved.round) && Array.isArray(saved.bricks) && saved.bricks.length) {
        round = Math.max(1, saved.round);
        ballCount = Math.max(1, Number(saved.ballCount) || 1);
        score = Math.max(0, Number(saved.score) || 0);
        launchX = Math.max(16, Math.min(W - 16, Number(saved.launchX) || W / 2));
        bricks = saved.bricks.map(b => ({...b, hit: 0}));
        pickups = Array.isArray(saved.pickups) ? saved.pickups.map(p => ({...p, used: false})) : [];
      } else {
        round = 1; ballCount = 1; score = 0; launchX = W / 2; bricks = []; pickups = [];
        spawnNewRow();
      }
      api.score(score);
      syncHud();
      api.save();
    }

    reset(true);
    draw(win.performance?.now?.() || Date.now());
    startLoop();

    return {
      restart: () => { paused = false; reset(false); draw(win.performance?.now?.() || Date.now()); startLoop(); },
      pause: (on = true) => {
        if (on) {
          if (dead || paused) return false;
          paused = true; aiming = false; aimId = null; stopLoop();
          return true;
        }
        paused = false; startLoop();
      },
      resume: () => { if (!paused) return; paused = false; startLoop(); },
      setReduced: (on) => { if (on) { sparks.length = 0; rings.length = 0; for (const bl of balls) if (bl.trail) bl.trail.length = 0; } },
      key: (e) => {
        if (shooting || dead) return false;
        const ang = Math.atan2(aimDir.y, aimDir.x);
        if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
          const next = Math.max(-Math.PI + 0.19, ang - 0.08);
          aimDir = clampAimDir(Math.cos(next), Math.sin(next));
          aiming = true;
          return true;
        }
        if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
          const next = Math.min(-0.19, ang + 0.08);
          aimDir = clampAimDir(Math.cos(next), Math.sin(next));
          aiming = true;
          return true;
        }
        if (e.key === ' ' || e.key === 'Enter') {
          aiming = false;
          fireDir = {...aimDir};
          shooting = true; toFire = ballCount; fireTimer = 0; volleyHits = 0; volleyTime = 0; nextLaunchX = null;
          syncHud(); api.sound('launch');
          return true;
        }
        return false;
      },
      state: () => ({round, ballCount, score, launchX, bricks, pickups}),
      dispose: () => { stopLoop(); ac.abort(); },
    };
  },
};

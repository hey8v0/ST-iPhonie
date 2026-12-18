// 星夜幸存者 (Mini Vampire Survivors): portrait bullet-heaven roguelike on a single opaque GPU canvas.
// Drag anywhere for virtual joystick movement (or WASD / Arrows). Auto-firing weapons, XP magnet, 3-choice level-ups & Boss!

import {canvas} from './kit.js';

export const SV_UPGRADES = Object.freeze([
  {id: 'dagger', name: '星芒飞刀', max: 5, desc: lv => lv ? `飞刀 +1 · 穿透强化 (Lv.${lv + 1})` : '自动向最近敌人射出星芒飞刀'},
  {id: 'orbit', name: '月环护盾', max: 5, desc: lv => lv ? `环绕月刃 +1 · 提速 (Lv.${lv + 1})` : '召唤环绕周身的月刃斩杀近身敌人'},
  {id: 'lightning', name: '星陨雷击', max: 5, desc: lv => lv ? `雷击数 +1 · 伤害提升 (Lv.${lv + 1})` : '周期召唤天雷轰击随机目标与周围'},
  {id: 'nova', name: '散射星弹', max: 5, desc: lv => lv ? `弹幕数 +2 · 冷却缩短 (Lv.${lv + 1})` : '向四周齐射星光弹幕清怪'},
  {id: 'magnet', name: '引力星核', max: 4, desc: lv => `经验拾取范围大幅扩大 (Lv.${lv + 1})`},
  {id: 'boots', name: '疾风长靴', max: 4, desc: lv => `移动速度提升 14% (Lv.${lv + 1})`},
  {id: 'heart', name: '星光回复', max: 99, desc: () => '立刻恢复 35% 生命并提升 15 点上限'},
]);

export function pickUpgradeChoices(levels = {}, rng = Math.random, count = 3) {
  const pool = SV_UPGRADES.filter(u => (levels[u.id] || 0) < u.max);
  const shuffled = pool.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, count).map(u => {
    const lv = levels[u.id] || 0;
    return {id: u.id, name: u.name, nextLv: lv + 1, desc: u.desc(lv)};
  });
}

export function xpNeededForLevel(lv) {
  return Math.round(6 + lv * 5 + lv * lv * 1.1);
}

const W = 300, H = 380;

export default {
  id: 'survivor', name: '星夜幸存者', icon: 'star', art: '🌠',
  accent: '#5f3dc4', accentLight: '#b197fc', live: true,
  note: '单指走位，自动弹幕进化打 Boss',
  how: '在画布任意处按住拖动控制走位（电脑可用方向键/WASD）；武器自动发射，拾取经验宝石升级三选一，撑过 2 分半挑战星夜 Boss！',
  make({doc, win, host, api}) {
    const wrap = doc.createElement('div');
    wrap.className = 'sv-wrap';
    wrap.innerHTML = `<div class="sv-hud">
      <span class="sv-pill">时间 <b data-sv-time>00:00</b></span>
      <span class="sv-pill">等级 <b data-sv-lv>Lv.1</b></span>
      <span class="sv-pill">击杀 <b data-sv-kills>0</b></span>
    </div>
    <div class="sv-stage"><div class="sv-modal" data-sv-modal hidden></div></div>`;
    host.append(wrap);

    const timeEl = wrap.querySelector('[data-sv-time]');
    const lvEl = wrap.querySelector('[data-sv-lv]');
    const killsEl = wrap.querySelector('[data-sv-kills]');
    const stage = wrap.querySelector('.sv-stage');
    const modal = wrap.querySelector('[data-sv-modal]');
    const {canvas: c, g: ctx} = canvas(doc, W, H, {alpha: false});
    stage.prepend(c);

    const ac = new win.AbortController();
    let raf = 0, last = 0, paused = false, choosing = false, dead = false;
    let elapsed = 0, kills = 0, score = 0, bossSpawned = false, bossDefeated = false;
    let spawnAcc = 0, daggerCd = 0, lightCd = 1.2, novaCd = 1.8, orbitAngle = 0, hurtFlash = 0;

    // World camera centers on player in an infinite starfield!
    let player = null, levels = {}, enemies = [], bullets = [], gems = [], bolts = [], sparks = [], keys = new Set();
    let joy = {active: false, id: null, ox: 0, oy: 0, dx: 0, dy: 0};
    let lastHudSec = -1, lastHudLv = -1, lastHudKills = -1;

    function initState() {
      elapsed = 0; kills = 0; score = 0; bossSpawned = false; bossDefeated = false;
      spawnAcc = 0; daggerCd = 0.2; lightCd = 1.6; novaCd = 2.0; orbitAngle = 0; hurtFlash = 0;
      choosing = false; dead = false;
      player = {x: 0, y: 0, hp: 100, maxHp: 100, lv: 1, xp: 0, need: xpNeededForLevel(1), inv: 0, faceX: 1, faceY: 0};
      levels = {dagger: 1, orbit: 0, lightning: 0, nova: 0, magnet: 0, boots: 0, heart: 0};
      enemies = []; bullets = []; gems = []; bolts = []; sparks = [];
      joy = {active: false, id: null, ox: 0, oy: 0, dx: 0, dy: 0};
      modal.hidden = true; modal.innerHTML = '';
      lastHudSec = -1; lastHudLv = -1; lastHudKills = -1;
      syncHud();
      api.score(0);
    }

    function syncHud() {
      const sec = Math.floor(elapsed);
      if (sec !== lastHudSec) {
        lastHudSec = sec;
        const m = String(Math.floor(sec / 60)).padStart(2, '0');
        const s = String(sec % 60).padStart(2, '0');
        timeEl.textContent = `${m}:${s}`;
      }
      if (player.lv !== lastHudLv) { lastHudLv = player.lv; lvEl.textContent = `Lv.${player.lv}`; }
      if (kills !== lastHudKills) { lastHudKills = kills; killsEl.textContent = String(kills); }
    }

    function openLevelUp() {
      choosing = true;
      const opts = pickUpgradeChoices(levels, Math.random, 3);
      api.sound('levelUp');
      modal.innerHTML = `<div class="sv-up-card">
        <div class="sv-up-title">升级 Lv.${player.lv} · 选择一项强化</div>
        <div class="sv-up-list">${opts.map(o => `<button type="button" class="sv-up-btn" data-sv-up="${o.id}"><strong>${o.name}</strong><small>${o.desc}</small></button>`).join('')}</div>
      </div>`;
      modal.hidden = false;
    }

    function applyUpgrade(id) {
      if (!choosing) return;
      levels[id] = (levels[id] || 0) + 1;
      if (id === 'heart') {
        player.maxHp += 15;
        player.hp = Math.min(player.maxHp, player.hp + Math.round(player.maxHp * 0.35));
      }
      choosing = false;
      modal.hidden = true;
      modal.innerHTML = '';
      api.sound('equip');
      last = win.performance?.now?.() || Date.now();
    }

    function spawnEnemy(isBoss = false) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.hypot(W, H) * 0.56 + 18;
      const x = player.x + Math.cos(ang) * dist;
      const y = player.y + Math.sin(ang) * dist;
      if (isBoss) {
        enemies.push({x, y, r: 22, hp: 520, maxHp: 520, speed: 56, dmg: 22, kind: 'boss', hit: 0, xp: 45, score: 300});
        return;
      }
      const wave = elapsed;
      const roll = Math.random();
      if (wave > 65 && roll < 0.28) {
        enemies.push({x, y, r: 12, hp: 54 + wave * 0.45, maxHp: 54 + wave * 0.45, speed: 44, dmg: 14, kind: 'golem', hit: 0, xp: 5, score: 25});
      } else if (wave > 25 && roll < 0.58) {
        enemies.push({x, y, r: 8, hp: 16 + wave * 0.22, maxHp: 16 + wave * 0.22, speed: 78 + Math.min(28, wave * 0.14), dmg: 9, kind: 'bat', hit: 0, xp: 2, score: 12});
      } else {
        enemies.push({x, y, r: 9.5, hp: 22 + wave * 0.26, maxHp: 22 + wave * 0.26, speed: 54 + Math.min(22, wave * 0.12), dmg: 10, kind: 'slime', hit: 0, xp: 2, score: 10});
      }
    }

    function addSpark(x, y, color, count = 5) {
      if (sparks.length > 70) return;
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2, sp = 35 + Math.random() * 85;
        sparks.push({x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.28 + Math.random() * 0.18, color});
      }
    }

    function hurtEnemy(e, dmg) {
      e.hp -= dmg;
      e.hit = 0.1;
      if (e.hp <= 0) {
        kills++;
        score += e.score;
        api.score(score);
        addSpark(e.x, e.y, e.kind === 'boss' ? '#ffd43b' : '#b197fc', e.kind === 'boss' ? 18 : 6);
        gems.push({x: e.x, y: e.y, xp: e.xp, big: e.kind === 'golem' || e.kind === 'boss', heal: Math.random() < (e.kind === 'boss' ? 1 : 0.035)});
        if (e.kind === 'boss') {
          bossDefeated = true;
          api.sound('bossDown');
        } else {
          api.sound('pop');
        }
        return true;
      }
      return false;
    }

    function step(dt) {
      if (paused || choosing || dead) return;
      elapsed += dt;
      if (player.inv > 0) player.inv = Math.max(0, player.inv - dt);
      if (hurtFlash > 0) hurtFlash = Math.max(0, hurtFlash - dt);

      // Movement vector from keyboard + virtual joystick
      let mx = 0, my = 0;
      if (keys.has('ArrowLeft') || keys.has('KeyA')) mx -= 1;
      if (keys.has('ArrowRight') || keys.has('KeyD')) mx += 1;
      if (keys.has('ArrowUp') || keys.has('KeyW')) my -= 1;
      if (keys.has('ArrowDown') || keys.has('KeyS')) my += 1;
      if (joy.active && (joy.dx || joy.dy)) { mx += joy.dx; my += joy.dy; }
      const mag = Math.hypot(mx, my);
      if (mag > 0.05) {
        const spd = 112 * (1 + (levels.boots || 0) * 0.14);
        const nx = mx / mag, ny = my / mag;
        player.x += nx * spd * dt;
        player.y += ny * spd * dt;
        player.faceX = nx; player.faceY = ny;
      }

      // Enemy spawning + 150s Boss
      if (!bossSpawned && elapsed >= 150) {
        bossSpawned = true;
        spawnEnemy(true);
        api.sound('bossWarn');
      }
      const rate = Math.min(4.2, 0.9 + elapsed * 0.022);
      spawnAcc += dt * rate;
      while (spawnAcc >= 1 && enemies.length < 75) {
        spawnAcc -= 1;
        spawnEnemy(false);
      }

      // Weapon 1: Star Daggers (auto-aim nearest enemy)
      const dLv = levels.dagger || 1;
      daggerCd -= dt;
      if (daggerCd <= 0) {
        daggerCd = Math.max(0.28, 0.72 - dLv * 0.09);
        let best = null, bestD = Infinity;
        for (const e of enemies) {
          const d = Math.hypot(e.x - player.x, e.y - player.y);
          if (d < bestD && d < 240) { bestD = d; best = e; }
        }
        const baseAng = best ? Math.atan2(best.y - player.y, best.x - player.x) : Math.atan2(player.faceY, player.faceX);
        const count = dLv >= 4 ? 3 : dLv >= 2 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          const spread = (i - (count - 1) / 2) * 0.16;
          const a = baseAng + spread;
          bullets.push({x: player.x, y: player.y, vx: Math.cos(a) * 290, vy: Math.sin(a) * 290, dmg: 16 + dLv * 6, pierce: dLv >= 3 ? 2 : 1, life: 1.1, color: '#74c0fc', r: 4, hitIds: new Set()});
        }
        api.sound('shoot');
      }

      // Weapon 2: Orbiting Moon Blades
      const oLv = levels.orbit || 0;
      if (oLv > 0) {
        orbitAngle += dt * (2.6 + oLv * 0.45);
        const orbs = 1 + oLv;
        const rad = 44 + oLv * 4;
        const orbDmg = (18 + oLv * 7) * dt * 4.5;
        for (let k = 0; k < orbs; k++) {
          const a = orbitAngle + (k * Math.PI * 2) / orbs;
          const ox = player.x + Math.cos(a) * rad, oy = player.y + Math.sin(a) * rad;
          for (let i = enemies.length - 1; i >= 0; i--) {
            const e = enemies[i];
            const dist = Math.hypot(e.x - ox, e.y - oy);
            if (dist < e.r + 9) {
              const push = dist > 0.1 ? 35 * dt / dist : 0;
              e.x += (e.x - player.x) * push * 0.2;
              e.y += (e.y - player.y) * push * 0.2;
              if (hurtEnemy(e, orbDmg)) enemies.splice(i, 1);
            }
          }
        }
      }

      // Weapon 3: Starfall Lightning
      const lLv = levels.lightning || 0;
      if (lLv > 0) {
        lightCd -= dt;
        if (lightCd <= 0 && enemies.length) {
          lightCd = Math.max(0.85, 2.2 - lLv * 0.25);
          const strikes = Math.min(enemies.length, 1 + lLv);
          for (let s = 0; s < strikes; s++) {
            const target = enemies[Math.floor(Math.random() * enemies.length)];
            if (!target) continue;
            bolts.push({x: target.x, y: target.y, life: 0.24});
            const aoeR = 36 + lLv * 5;
            const dmg = 30 + lLv * 12;
            for (let i = enemies.length - 1; i >= 0; i--) {
              const e = enemies[i];
              if (Math.hypot(e.x - target.x, e.y - target.y) <= aoeR + e.r) {
                if (hurtEnemy(e, dmg)) enemies.splice(i, 1);
              }
            }
          }
          api.sound('zap');
        }
      }

      // Weapon 4: Radial Star Nova
      const nLv = levels.nova || 0;
      if (nLv > 0) {
        novaCd -= dt;
        if (novaCd <= 0) {
          novaCd = Math.max(1.0, 2.5 - nLv * 0.26);
          const spokes = 4 + nLv * 2;
          for (let i = 0; i < spokes; i++) {
            const a = (i / spokes) * Math.PI * 2 + elapsed * 0.5;
            bullets.push({x: player.x, y: player.y, vx: Math.cos(a) * 210, vy: Math.sin(a) * 210, dmg: 14 + nLv * 5, pierce: 1, life: 0.9, color: '#ffd43b', r: 4.5, hitIds: new Set()});
          }
          api.sound('nova');
        }
      }

      // Update bullets
      for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
        if (b.life <= 0) { bullets.splice(i, 1); continue; }
        for (let j = enemies.length - 1; j >= 0; j--) {
          const e = enemies[j];
          if (b.hitIds.has(e)) continue;
          if (Math.hypot(e.x - b.x, e.y - b.y) <= e.r + b.r) {
            b.hitIds.add(e);
            if (hurtEnemy(e, b.dmg)) enemies.splice(j, 1);
            b.pierce--;
            if (b.pierce <= 0) { bullets.splice(i, 1); break; }
          }
        }
      }

      // Update enemies + contact damage
      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i];
        if (e.hit > 0) e.hit = Math.max(0, e.hit - dt);
        const dx = player.x - e.x, dy = player.y - e.y;
        const d = Math.hypot(dx, dy) || 1;
        e.x += (dx / d) * e.speed * dt;
        e.y += (dy / d) * e.speed * dt;
        if (d < e.r + 10 && player.inv <= 0) {
          player.hp = Math.max(0, player.hp - e.dmg);
          player.inv = 0.55;
          hurtFlash = 0.25;
          api.sound('hurt');
          if (player.hp <= 0) {
            dead = true;
            api.sound('lose');
            api.over({
              score,
              title: bossDefeated ? '星夜传奇！' : '防线失守',
              note: `坚持 ${timeEl.textContent} · 等级 Lv.${player.lv} · 击杀 ${kills}`,
            });
            return;
          }
        }
      }

      // Update XP gems + magnetic pickup
      const pullR = 54 + (levels.magnet || 0) * 32;
      for (let i = gems.length - 1; i >= 0; i--) {
        const g = gems[i];
        const dx = player.x - g.x, dy = player.y - g.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d < pullR) {
          const sp = 210 + (levels.magnet || 0) * 45;
          g.x += (dx / d) * sp * dt;
          g.y += (dy / d) * sp * dt;
        }
        if (d < 14) {
          gems.splice(i, 1);
          if (g.heal) {
            player.hp = Math.min(player.maxHp, player.hp + 20);
            api.sound('potion');
          } else {
            player.xp += g.xp;
            api.sound('xp', {combo: Math.floor(player.xp)});
            if (player.xp >= player.need) {
              player.xp -= player.need;
              player.lv++;
              player.need = xpNeededForLevel(player.lv);
              syncHud();
              openLevelUp();
              return;
            }
          }
        }
      }

      for (let i = bolts.length - 1; i >= 0; i--) { bolts[i].life -= dt; if (bolts[i].life <= 0) bolts.splice(i, 1); }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
        if (p.life <= 0) sparks.splice(i, 1);
      }

      syncHud();
    }

    function draw() {
      if (!ctx) return;
      // Deep midnight sky background (opaque canvas)
      ctx.fillStyle = hurtFlash > 0 ? '#2b1323' : '#0f1324';
      ctx.fillRect(0, 0, W, H);

      const cx = W / 2, cy = H / 2;
      const offX = cx - player.x, offY = cy - player.y;

      // Subtle parallax tile grid & stars
      const grid = 40;
      const gx = ((offX % grid) + grid) % grid;
      const gy = ((offY % grid) + grid) % grid;
      ctx.strokeStyle = 'rgba(130,150,220,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = gx; x < W; x += grid) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
      for (let y = gy; y < H; y += grid) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.stroke();

      // XP gems & hearts
      for (const g of gems) {
        const sx = g.x + offX, sy = g.y + offY;
        if (sx < -12 || sx > W + 12 || sy < -12 || sy > H + 12) continue;
        ctx.fillStyle = g.heal ? '#ff6b6b' : g.big ? '#ffd43b' : '#38d9a9';
        ctx.beginPath();
        ctx.moveTo(sx, sy - (g.big ? 6 : 4.5));
        ctx.lineTo(sx + (g.big ? 5 : 3.5), sy);
        ctx.lineTo(sx, sy + (g.big ? 6 : 4.5));
        ctx.lineTo(sx - (g.big ? 5 : 3.5), sy);
        ctx.closePath();
        ctx.fill();
      }

      // Enemies
      let activeBoss = null;
      for (const e of enemies) {
        if (e.kind === 'boss') activeBoss = e;
        const sx = e.x + offX, sy = e.y + offY;
        if (sx < -28 || sx > W + 28 || sy < -28 || sy > H + 28) continue;
        ctx.fillStyle = e.hit > 0 ? '#ffffff' : e.kind === 'boss' ? '#e03131' : e.kind === 'golem' ? '#ae3ec9' : e.kind === 'bat' ? '#f76707' : '#fa5252';
        ctx.beginPath();
        ctx.arc(sx, sy, e.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(sx - e.r * 0.28, sy - e.r * 0.18, Math.max(1.4, e.r * 0.16), 0, Math.PI * 2);
        ctx.arc(sx + e.r * 0.28, sy - e.r * 0.18, Math.max(1.4, e.r * 0.16), 0, Math.PI * 2);
        ctx.fill();
      }

      // Orbiting moon blades
      const oLv = levels.orbit || 0;
      if (oLv > 0) {
        const orbs = 1 + oLv, rad = 44 + oLv * 4;
        ctx.strokeStyle = 'rgba(177,151,252,0.18)';
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#e5dbff';
        for (let k = 0; k < orbs; k++) {
          const a = orbitAngle + (k * Math.PI * 2) / orbs;
          ctx.beginPath();
          ctx.arc(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad, 6.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Bullets
      for (const b of bullets) {
        const sx = b.x + offX, sy = b.y + offY;
        if (sx < -10 || sx > W + 10 || sy < -10 || sy > H + 10) continue;
        ctx.fillStyle = b.color;
        ctx.beginPath(); ctx.arc(sx, sy, b.r, 0, Math.PI * 2); ctx.fill();
      }

      // Lightning bolts
      for (const lt of bolts) {
        const sx = lt.x + offX, sy = lt.y + offY;
        ctx.strokeStyle = '#ffe066';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx + 6, 0); ctx.lineTo(sx - 5, sy * 0.48); ctx.lineTo(sx + 4, sy * 0.72); ctx.lineTo(sx, sy);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,224,102,0.28)';
        ctx.beginPath(); ctx.arc(sx, sy, 28, 0, Math.PI * 2); ctx.fill();
      }

      // Sparks
      for (const p of sparks) {
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x + offX - 2, p.y + offY - 2, 4, 4);
      }

      // Player character (luminous star mage)
      ctx.fillStyle = player.inv > 0 && Math.floor(elapsed * 20) % 2 === 0 ? '#ffa8a8' : '#74c0fc';
      ctx.beginPath(); ctx.arc(cx, cy, 10.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();

      // Player HP bar directly beneath hero
      const bw = 32, bh = 4;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(cx - bw / 2, cy + 15, bw, bh);
      ctx.fillStyle = player.hp > player.maxHp * 0.35 ? '#51cf66' : '#ff6b6b';
      ctx.fillRect(cx - bw / 2, cy + 15, bw * (player.hp / player.maxHp), bh);

      // XP bar along top edge
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(0, 0, W, 5);
      ctx.fillStyle = '#38d9a9';
      ctx.fillRect(0, 0, W * Math.min(1, player.xp / player.need), 5);

      // Boss HP bar
      if (activeBoss) {
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(28, 12, W - 56, 10);
        ctx.fillStyle = '#ff6b6b';
        ctx.fillRect(28, 12, (W - 56) * Math.max(0, activeBoss.hp / activeBoss.maxHp), 10);
      }

      // Virtual joystick visual ring
      if (joy.active) {
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(joy.ox, joy.oy, 28, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath(); ctx.arc(joy.ox + joy.dx * 24, joy.oy + joy.dy * 24, 11, 0, Math.PI * 2); ctx.fill();
      }
    }

    function loop(now) {
      raf = win.requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      step(dt);
      draw();
    }

    function pt(e) {
      const r = c.getBoundingClientRect();
      return {x: ((e.clientX - r.left) / (r.width || 1)) * W, y: ((e.clientY - r.top) / (r.height || 1)) * H};
    }

    c.addEventListener('pointerdown', e => {
      if (choosing || dead) return;
      e.preventDefault();
      const p = pt(e);
      joy = {active: true, id: e.pointerId, ox: p.x, oy: p.y, dx: 0, dy: 0};
      try { c.setPointerCapture?.(e.pointerId); } catch {}
    }, {signal: ac.signal});
    c.addEventListener('pointermove', e => {
      if (!joy.active || (joy.id != null && e.pointerId !== joy.id)) return;
      e.preventDefault();
      const p = pt(e);
      const dx = p.x - joy.ox, dy = p.y - joy.oy, d = Math.hypot(dx, dy);
      if (d > 4) {
        const clamped = Math.min(1, d / 26);
        joy.dx = (dx / d) * clamped;
        joy.dy = (dy / d) * clamped;
      } else { joy.dx = 0; joy.dy = 0; }
    }, {signal: ac.signal});
    const endJoy = e => {
      if (joy.id != null && e?.pointerId != null && e.pointerId !== joy.id) return;
      joy.active = false; joy.dx = 0; joy.dy = 0; joy.id = null;
    };
    c.addEventListener('pointerup', endJoy, {signal: ac.signal});
    c.addEventListener('pointercancel', endJoy, {signal: ac.signal});

    win.addEventListener('keydown', e => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) {
        keys.add(e.code);
        if (!choosing && !dead) e.preventDefault();
      }
    }, {signal: ac.signal});
    win.addEventListener('keyup', e => keys.delete(e.code), {signal: ac.signal});

    modal.addEventListener('click', e => {
      const id = e.target.closest('[data-sv-up]')?.dataset.svUp;
      if (id) applyUpgrade(id);
    }, {signal: ac.signal});

    initState();
    last = win.performance?.now?.() || Date.now();
    raf = win.requestAnimationFrame(loop);

    return {
      restart: () => { initState(); last = win.performance?.now?.() || Date.now(); },
      pause: on => { paused = !!on; if (!paused) last = win.performance?.now?.() || Date.now(); },
      dispose: () => { win.cancelAnimationFrame(raf); ac.abort(); },
    };
  },
};

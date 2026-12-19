// 星夜幸存者 (Mini Vampire Survivors): portrait bullet-heaven roguelike on a single opaque GPU canvas.
// Drag anywhere for virtual joystick movement (or WASD / Arrows). Auto-firing weapons, evolutions, XP magnet, 3-choice level-ups & Boss!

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

const EVOLUTIONS = [
  {id: 'evo_dagger', need: ['dagger', 5, 'boots', 1], name: '极光幻刃', color: '#66d9e8'},
  {id: 'evo_orbit', need: ['orbit', 5, 'magnet', 1], name: '银月星环', color: '#da77f2'},
  {id: 'evo_lightning', need: ['lightning', 5, 'magnet', 1], name: '紫霄神雷', color: '#ffe066'},
  {id: 'evo_nova', need: ['nova', 5, 'heart', 1], name: '超新星爆发', color: '#ff8787'},
];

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

export function rollCritDamage(baseDmg, rng = Math.random) {
  const crit = rng() < 0.16;
  return {dmg: crit ? Math.round(baseDmg * 1.65) : baseDmg, crit};
}

export function createBossRadialOrbs(bx, by, enraged = false, phaseOffset = 0) {
  const count = enraged ? 14 : 10;
  const speed = enraged ? 118 : 96;
  const orbs = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + phaseOffset;
    orbs.push({x: bx, y: by, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, life: 3.1, r: 5.5, dmg: enraged ? 16 : 12});
  }
  return orbs;
}

const W = 300, H = 380;

export default {
  id: 'survivor', name: '星夜幸存者', icon: 'star', art: '🌠',
  accent: '#7456e6', accentLight: '#f8d9ff', live: true,
  note: '单指走位，弹幕超武进化打 Boss',
  how: '在画布任意处按住拖动走位（电脑可用方向键/WASD）；武器满 5 级并搭配对应被动可触发超武进化，撑过 2 分半挑战星夜 Boss！',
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
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    let raf = 0, last = 0, paused = false, choosing = false, dead = false;
    let elapsed = 0, kills = 0, score = 0, bossSpawned = false, bossDefeated = false, nextChest = 45;
    let spawnAcc = 0, daggerCd = 0, lightCd = 1.2, novaCd = 1.8, orbitAngle = 0, hurtFlash = 0, shakeT = 0;
    let evoBanner = null;

    let player = null, levels = {}, evolved = {}, enemies = [], bullets = [], bossOrbs = [], rings = [], gems = [], bolts = [], sparks = [], floats = [], keys = new Set();
    let joy = {active: false, id: null, ox: 0, oy: 0, dx: 0, dy: 0};
    let lastHudSec = -1, lastHudLv = -1, lastHudKills = -1;

    function initState() {
      elapsed = 0; kills = 0; score = 0; bossSpawned = false; bossDefeated = false; nextChest = 45;
      spawnAcc = 0; daggerCd = 0.2; lightCd = 1.6; novaCd = 2.0; orbitAngle = 0; hurtFlash = 0; shakeT = 0;
      evoBanner = null; choosing = false; dead = false;
      player = {x: 0, y: 0, hp: 100, maxHp: 100, lv: 1, xp: 0, need: xpNeededForLevel(1), inv: 0, faceX: 1, faceY: 0};
      levels = {dagger: 1, orbit: 0, lightning: 0, nova: 0, magnet: 0, boots: 0, heart: 0};
      evolved = {};
      enemies = []; bullets = []; bossOrbs = []; rings = []; gems = []; bolts = []; sparks = []; floats = [];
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

    function checkEvolutions() {
      for (const ev of EVOLUTIONS) {
        if (evolved[ev.id]) continue;
        const [wId, wReq, pId, pReq] = ev.need;
        if ((levels[wId] || 0) >= wReq && (levels[pId] || 0) >= pReq) {
          evolved[ev.id] = true;
          evoBanner = {text: `超武觉醒 · ${ev.name}!`, color: ev.color, t: 1.9};
          api.sound('rainbow');
          if (!reduced()) shakeT = 0.28;
        }
      }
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
      checkEvolutions();
      last = win.performance?.now?.() || Date.now();
    }

    function spawnEnemy(isBoss = false) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.hypot(W, H) * 0.56 + 18;
      const x = player.x + Math.cos(ang) * dist;
      const y = player.y + Math.sin(ang) * dist;
      if (isBoss === 'chest') {
        enemies.push({x, y, r: 14, hp: 90 + elapsed * 0.9, maxHp: 90 + elapsed * 0.9, speed: 36, dmg: 8, kind: 'chest', hit: 0, xp: 30, score: 120, seed: Math.random() * 6});
        evoBanner = {text: '星穹宝箱怪出没！击杀赢大补给', color: '#ffd43b', t: 1.8};
        return;
      }
      if (isBoss) {
        enemies.push({
          x, y, r: 22, hp: 560, maxHp: 560, speed: 56, dmg: 22, kind: 'boss', hit: 0, xp: 45, score: 320, seed: Math.random() * 6,
          kx: 0, ky: 0, enraged: false, aiState: 'chase', aiTimer: 2.4, aiCycle: 0, dashDx: 0, dashDy: 0,
        });
        evoBanner = {text: '星夜支配者降临！', color: '#ff6b6b', t: 2.0};
        if (!reduced()) shakeT = 0.35;
        return;
      }
      const wave = elapsed;
      const roll = Math.random();
      const seed = Math.random() * 6.28;
      if (wave > 65 && roll < 0.28) {
        enemies.push({x, y, r: 12.5, hp: 54 + wave * 0.45, maxHp: 54 + wave * 0.45, speed: 44, dmg: 14, kind: 'golem', hit: 0, xp: 5, score: 25, seed});
      } else if (wave > 25 && roll < 0.58) {
        enemies.push({x, y, r: 8.5, hp: 16 + wave * 0.22, maxHp: 16 + wave * 0.22, speed: 78 + Math.min(28, wave * 0.14), dmg: 9, kind: 'bat', hit: 0, xp: 2, score: 12, seed});
      } else {
        enemies.push({x, y, r: 9.5, hp: 22 + wave * 0.26, maxHp: 22 + wave * 0.26, speed: 54 + Math.min(22, wave * 0.12), dmg: 10, kind: 'slime', hit: 0, xp: 2, score: 10, seed});
      }
    }

    function addSpark(x, y, color, count = 5) {
      if (reduced() || sparks.length > 76) return;
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2, sp = 35 + Math.random() * 90;
        sparks.push({x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.28 + Math.random() * 0.18, color});
      }
    }

    function addRing(x, y, color, maxR = 24) {
      if (reduced() || rings.length > 18) return;
      rings.push({x, y, r: 4, maxR, color, life: 0.22, dur: 0.22});
    }

    function addFloat(x, y, text, color = '#ffffff', big = false) {
      if (floats.length > 22) floats.shift();
      floats.push({x, y, text, color, big, life: big ? 0.72 : 0.55});
    }

    function hurtEnemy(e, rawDmg, showNum = true, fromX = player.x, fromY = player.y) {
      const rolled = showNum ? rollCritDamage(rawDmg) : {dmg: rawDmg, crit: false};
      const dmg = rolled.dmg;
      e.hp -= dmg;
      e.hit = 0.12;
      // Tactile knockback impulse (Boss heavily resists knockback)
      const kdx = e.x - fromX, kdy = e.y - fromY;
      const kd = Math.hypot(kdx, kdy) || 1;
      const kb = e.kind === 'boss' ? 12 : e.kind === 'golem' ? 42 : 82;
      e.kx = (e.kx || 0) + (kdx / kd) * kb;
      e.ky = (e.ky || 0) + (kdy / kd) * kb;
      if (showNum && (rolled.crit || (dmg >= 8 && Math.random() < 0.65))) {
        addFloat(
          e.x + (Math.random() - 0.5) * 10,
          e.y - e.r - 3,
          rolled.crit ? `暴击 ${Math.round(dmg)}!` : String(Math.round(dmg)),
          rolled.crit ? '#ffd43b' : dmg >= 42 ? '#ffe066' : '#f1f3f5',
          rolled.crit
        );
        if (rolled.crit) addRing(e.x, e.y, '#ffd43b', e.r + 14);
      }
      if (e.hp <= 0) {
        kills++;
        score += e.score;
        api.score(score);
        addSpark(e.x, e.y, e.kind === 'boss' ? '#ffd43b' : e.kind === 'golem' ? '#da77f2' : '#b197fc', e.kind === 'boss' ? 22 : 6);
        addRing(e.x, e.y, e.kind === 'boss' ? '#ffd43b' : '#ffffff', e.kind === 'boss' ? 54 : e.r + 12);
        gems.push({x: e.x, y: e.y, xp: e.xp, big: e.kind === 'golem' || e.kind === 'boss' || e.kind === 'chest', heal: e.kind === 'chest' ? false : Math.random() < (e.kind === 'boss' ? 1 : 0.038)});
        if (e.kind === 'chest') {
          player.hp = Math.min(player.maxHp, player.hp + 45);
          addFloat(e.x, e.y - 12, '宝箱大补给 +45♥', '#ffd43b', true);
          api.sound('rainbow');
        } else if (e.kind === 'boss') {
          bossDefeated = true;
          bossOrbs = [];
          evoBanner = {text: '击破星夜支配者! +320', color: '#ffd43b', t: 2.0};
          if (!reduced()) shakeT = 0.35;
          api.sound('bossDown');
        } else {
          const pan = Math.max(-0.85, Math.min(0.85, (e.x - player.x) / (W * 0.5)));
          api.sound('pop', {pan});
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
      if (shakeT > 0) shakeT = Math.max(0, shakeT - dt);
      if (evoBanner) { evoBanner.t -= dt; if (evoBanner.t <= 0) evoBanner = null; }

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

      if (!bossSpawned && elapsed >= 150) {
        bossSpawned = true;
        spawnEnemy(true);
        api.sound('bossWarn');
      }
      if (elapsed >= nextChest) {
        nextChest += 45;
        spawnEnemy('chest');
        api.sound('chime');
      }
      const rate = Math.min(4.2, 0.9 + elapsed * 0.022);
      spawnAcc += dt * rate;
      while (spawnAcc >= 1 && enemies.length < 75) {
        spawnAcc -= 1;
        spawnEnemy(false);
      }

      // Weapon 1: Star Daggers (evolves into 极光幻刃!)
      const dLv = levels.dagger || 1, dEvo = !!evolved.evo_dagger;
      daggerCd -= dt;
      if (daggerCd <= 0) {
        daggerCd = dEvo ? 0.22 : Math.max(0.28, 0.72 - dLv * 0.09);
        let best = null, bestD = Infinity;
        for (const e of enemies) {
          const d = Math.hypot(e.x - player.x, e.y - player.y);
          if (d < bestD && d < 250) { bestD = d; best = e; }
        }
        const baseAng = best ? Math.atan2(best.y - player.y, best.x - player.x) : Math.atan2(player.faceY, player.faceX);
        const count = dEvo ? 5 : dLv >= 4 ? 3 : dLv >= 2 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          const spread = (i - (count - 1) / 2) * (dEvo ? 0.14 : 0.16);
          const a = baseAng + spread;
          bullets.push({
            x: player.x, y: player.y, vx: Math.cos(a) * (dEvo ? 330 : 290), vy: Math.sin(a) * (dEvo ? 330 : 290),
            dmg: dEvo ? 56 : 16 + dLv * 6, pierce: dEvo ? 4 : dLv >= 3 ? 2 : 1,
            life: 1.15, color: dEvo ? '#66d9e8' : '#74c0fc', r: dEvo ? 5 : 4, evo: dEvo, hitIds: new Set(),
          });
        }
        api.sound('shoot');
      }

      // Weapon 2: Orbiting Moon Blades (evolves into 银月星环!)
      const oLv = levels.orbit || 0, oEvo = !!evolved.evo_orbit;
      if (oLv > 0) {
        orbitAngle += dt * (oEvo ? 5.6 : 2.6 + oLv * 0.45);
        const orbs = oEvo ? 8 : 1 + oLv;
        const rad = oEvo ? 66 : 44 + oLv * 4;
        const orbDmg = (oEvo ? 62 : 18 + oLv * 7) * dt * 4.5;
        for (let k = 0; k < orbs; k++) {
          const a = orbitAngle + (k * Math.PI * 2) / orbs;
          const ox = player.x + Math.cos(a) * rad, oy = player.y + Math.sin(a) * rad;
          for (let i = enemies.length - 1; i >= 0; i--) {
            const e = enemies[i];
            const dist = Math.hypot(e.x - ox, e.y - oy);
            if (dist < e.r + (oEvo ? 11 : 9)) {
              const push = dist > 0.1 ? 38 * dt / dist : 0;
              e.x += (e.x - player.x) * push * 0.2;
              e.y += (e.y - player.y) * push * 0.2;
              if (hurtEnemy(e, orbDmg, false)) enemies.splice(i, 1);
            }
          }
        }
      }

      // Weapon 3: Starfall Lightning (evolves into 紫霄神雷!)
      const lLv = levels.lightning || 0, lEvo = !!evolved.evo_lightning;
      if (lLv > 0) {
        lightCd -= dt;
        if (lightCd <= 0 && enemies.length) {
          lightCd = lEvo ? 0.65 : Math.max(0.85, 2.2 - lLv * 0.25);
          const strikes = Math.min(enemies.length, lEvo ? 8 : 1 + lLv);
          for (let s = 0; s < strikes; s++) {
            const target = enemies[Math.floor(Math.random() * enemies.length)];
            if (!target) continue;
            bolts.push({x: target.x, y: target.y, life: 0.26, evo: lEvo});
            const aoeR = lEvo ? 68 : 36 + lLv * 5;
            const dmg = lEvo ? 120 : 30 + lLv * 12;
            for (let i = enemies.length - 1; i >= 0; i--) {
              const e = enemies[i];
              if (Math.hypot(e.x - target.x, e.y - target.y) <= aoeR + e.r) {
                if (hurtEnemy(e, dmg, true)) enemies.splice(i, 1);
              }
            }
          }
          api.sound('zap');
        }
      }

      // Weapon 4: Radial Star Nova (evolves into 超新星爆发!)
      const nLv = levels.nova || 0, nEvo = !!evolved.evo_nova;
      if (nLv > 0) {
        novaCd -= dt;
        if (novaCd <= 0) {
          novaCd = nEvo ? 0.85 : Math.max(1.0, 2.5 - nLv * 0.26);
          const spokes = nEvo ? 16 : 4 + nLv * 2;
          for (let i = 0; i < spokes; i++) {
            const a = (i / spokes) * Math.PI * 2 + elapsed * 0.5;
            bullets.push({
              x: player.x, y: player.y, vx: Math.cos(a) * (nEvo ? 245 : 210), vy: Math.sin(a) * (nEvo ? 245 : 210),
              dmg: nEvo ? 52 : 14 + nLv * 5, pierce: nEvo ? 3 : 1,
              life: 0.95, color: nEvo ? '#ff8787' : '#ffd43b', r: nEvo ? 5.5 : 4.5, evo: nEvo, hitIds: new Set(),
            });
          }
          api.sound('nova');
        }
      }

      for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
        if (b.life <= 0) { bullets.splice(i, 1); continue; }
        for (let j = enemies.length - 1; j >= 0; j--) {
          const e = enemies[j];
          if (b.hitIds.has(e)) continue;
          if (Math.hypot(e.x - b.x, e.y - b.y) <= e.r + b.r) {
            b.hitIds.add(e);
            if (hurtEnemy(e, b.dmg, true, b.x - b.vx * 0.05, b.y - b.vy * 0.05)) enemies.splice(j, 1);
            b.pierce--;
            if (b.pierce <= 0) { bullets.splice(i, 1); break; }
          }
        }
      }

      function damagePlayer(amount) {
        if (player.inv > 0 || dead) return;
        player.hp = Math.max(0, player.hp - amount);
        player.inv = 0.55;
        hurtFlash = 0.25;
        if (!reduced()) shakeT = 0.22;
        api.sound('hurt');
        if (player.hp <= 0) {
          dead = true;
          api.sound('lose');
          api.over({
            score,
            title: bossDefeated ? '星夜传奇！' : '防线失守',
            note: `坚持 ${timeEl.textContent} · 等级 Lv.${player.lv} · 击杀 ${kills}`,
          });
        }
      }

      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i];
        if (e.hit > 0) e.hit = Math.max(0, e.hit - dt);
        if (e.kx || e.ky) {
          e.x += (e.kx || 0) * dt;
          e.y += (e.ky || 0) * dt;
          const damp = Math.max(0, 1 - dt * 10);
          e.kx = (e.kx || 0) * damp;
          e.ky = (e.ky || 0) * damp;
        }
        const dx = player.x - e.x, dy = player.y - e.y;
        const d = Math.hypot(dx, dy) || 1;
        if (e.kind === 'boss') {
          if (!e.enraged && e.hp <= e.maxHp * 0.5) {
            e.enraged = true;
            evoBanner = {text: '星夜支配者狂暴 · 弹幕加速!', color: '#ff8787', t: 1.8};
            api.sound('bossWarn');
            if (!reduced()) shakeT = 0.26;
          }
          e.aiTimer = (e.aiTimer ?? 2.2) - dt;
          if (e.aiState === 'teleDash') {
            if (e.aiTimer <= 0) {
              e.aiState = 'dash';
              e.aiTimer = 0.45;
              api.sound('boost');
            }
          } else if (e.aiState === 'dash') {
            const dashSpd = e.enraged ? 235 : 195;
            e.x += (e.dashDx || 0) * dashSpd * dt;
            e.y += (e.dashDy || 0) * dashSpd * dt;
            if (e.aiTimer <= 0) {
              e.aiState = 'chase';
              e.aiTimer = e.enraged ? 1.55 : 2.15;
            }
          } else if (e.aiState === 'teleNova') {
            if (e.aiTimer <= 0) {
              bossOrbs.push(...createBossRadialOrbs(e.x, e.y, e.enraged, elapsed));
              api.sound('nova');
              addRing(e.x, e.y, '#ff6b6b', 46);
              e.aiState = 'chase';
              e.aiTimer = e.enraged ? 1.65 : 2.3;
            }
          } else {
            const chaseSpd = e.enraged ? e.speed * 1.24 : e.speed;
            e.x += (dx / d) * chaseSpd * dt;
            e.y += (dy / d) * chaseSpd * dt;
            if (e.aiTimer <= 0) {
              e.aiCycle = (e.aiCycle || 0) + 1;
              if (e.aiCycle % 2 === 1) {
                e.aiState = 'teleDash';
                e.aiTimer = e.enraged ? 0.62 : 0.78;
                e.dashDx = dx / d;
                e.dashDy = dy / d;
              } else {
                e.aiState = 'teleNova';
                e.aiTimer = e.enraged ? 0.58 : 0.74;
              }
              api.sound('tick');
            }
          }
        } else {
          e.x += (dx / d) * e.speed * dt;
          e.y += (dy / d) * e.speed * dt;
        }
        if (d < e.r + 10) {
          damagePlayer(e.dmg);
          if (dead) return;
        }
      }

      // Boss radial projectiles
      for (let i = bossOrbs.length - 1; i >= 0; i--) {
        const ob = bossOrbs[i];
        ob.x += ob.vx * dt;
        ob.y += ob.vy * dt;
        ob.life -= dt;
        if (ob.life <= 0) { bossOrbs.splice(i, 1); continue; }
        if (Math.hypot(player.x - ob.x, player.y - ob.y) < ob.r + 9) {
          bossOrbs.splice(i, 1);
          damagePlayer(ob.dmg);
          if (dead) return;
        }
      }

      const pullR = 54 + (levels.magnet || 0) * 32;
      for (let i = gems.length - 1; i >= 0; i--) {
        const g = gems[i];
        const dx = player.x - g.x, dy = player.y - g.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d < pullR) {
          const sp = 220 + (levels.magnet || 0) * 48;
          g.x += (dx / d) * sp * dt;
          g.y += (dy / d) * sp * dt;
        }
        if (d < 14) {
          gems.splice(i, 1);
          if (g.heal) {
            player.hp = Math.min(player.maxHp, player.hp + 22);
            addFloat(player.x, player.y - 16, '+22 ♥', '#51cf66');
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
      for (let i = rings.length - 1; i >= 0; i--) {
        const rg = rings[i];
        rg.life -= dt;
        rg.r = rg.maxR * (1 - Math.max(0, rg.life / rg.dur));
        if (rg.life <= 0) rings.splice(i, 1);
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
        if (p.life <= 0) sparks.splice(i, 1);
      }
      for (let i = floats.length - 1; i >= 0; i--) {
        floats[i].y -= 26 * dt; floats[i].life -= dt;
        if (floats[i].life <= 0) floats.splice(i, 1);
      }

      syncHud();
    }

    function drawEnemySprite(e, sx, sy) {
      const flash = e.hit > 0;
      const bob = Math.sin(elapsed * 8 + (e.seed || 0));
      if (e.kind === 'boss') {
        // Boss attack telegraph visuals
        if (e.aiState === 'teleDash') {
          ctx.save();
          ctx.strokeStyle = 'rgba(255,77,109,0.72)';
          ctx.lineWidth = 4;
          ctx.setLineDash([7, 5]);
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + (e.dashDx || 0) * 140, sy + (e.dashDy || 0) * 140);
          ctx.stroke();
          ctx.restore();
        } else if (e.aiState === 'teleNova') {
          ctx.strokeStyle = 'rgba(255,212,59,0.8)';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(sx, sy, e.r + 10 + (1 - Math.max(0, e.aiTimer)) * 28, 0, Math.PI * 2);
          ctx.stroke();
        }
        // Crowned Starlight Boss with glowing outer magic ring
        ctx.strokeStyle = e.enraged ? 'rgba(255,212,59,0.72)' : 'rgba(255,107,107,0.42)';
        ctx.lineWidth = e.enraged ? 3 : 2;
        ctx.beginPath(); ctx.arc(sx, sy, e.r + 6 + bob * 2, 0, Math.PI * 2); ctx.stroke();
        // Horns
        ctx.fillStyle = '#ffd43b';
        ctx.beginPath();
        ctx.moveTo(sx - 15, sy - 10); ctx.lineTo(sx - 11, sy - 27); ctx.lineTo(sx - 4, sy - 14);
        ctx.moveTo(sx + 15, sy - 10); ctx.lineTo(sx + 11, sy - 27); ctx.lineTo(sx + 4, sy - 14);
        ctx.fill();
        ctx.fillStyle = flash ? '#ffffff' : '#c92a2a';
        ctx.beginPath(); ctx.arc(sx, sy, e.r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ffd43b'; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = '#ffe066';
        ctx.beginPath(); ctx.arc(sx - 7, sy - 3, 3.6, 0, Math.PI * 2); ctx.arc(sx + 7, sy - 3, 3.6, 0, Math.PI * 2); ctx.fill();
      } else if (e.kind === 'chest') {
        ctx.strokeStyle = 'rgba(255,212,59,0.55)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(sx, sy, e.r + 4 + bob * 1.6, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = flash ? '#ffffff' : '#f59f00';
        ctx.beginPath(); ctx.roundRect(sx - 12, sy - 9, 24, 18, 4); ctx.fill();
        ctx.strokeStyle = '#fff3bf'; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.fillStyle = '#fff3bf'; ctx.fillRect(sx - 2.5, sy - 3, 5, 6);
      } else if (e.kind === 'bat') {
        // Flapping pointed bat wings
        const wingY = Math.sin(elapsed * 18 + (e.seed || 0)) * 5;
        ctx.fillStyle = flash ? '#ffffff' : '#f76707';
        ctx.beginPath();
        ctx.moveTo(sx, sy - 4);
        ctx.lineTo(sx - e.r * 1.7, sy - 4 + wingY); ctx.lineTo(sx - e.r * 0.7, sy + 5);
        ctx.lineTo(sx, sy + 2);
        ctx.lineTo(sx + e.r * 0.7, sy + 5); ctx.lineTo(sx + e.r * 1.7, sy - 4 + wingY);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#fff3bf';
        ctx.beginPath(); ctx.arc(sx - 2.6, sy - 1, 1.5, 0, Math.PI * 2); ctx.arc(sx + 2.6, sy - 1, 1.5, 0, Math.PI * 2); ctx.fill();
      } else if (e.kind === 'golem') {
        // Armored octagonal crystal golem
        ctx.fillStyle = flash ? '#ffffff' : '#9c36b5';
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3 + 0.3;
          const px = sx + Math.cos(a) * e.r, py = sy + Math.sin(a) * e.r;
          i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        }
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#eebefa'; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.fillStyle = '#ffe066';
        ctx.beginPath(); ctx.arc(sx - 3.8, sy - 1.5, 2.2, 0, Math.PI * 2); ctx.arc(sx + 3.8, sy - 1.5, 2.2, 0, Math.PI * 2); ctx.fill();
      } else {
        // Bouncing squishy slime dome
        const sq = 1 + bob * 0.08;
        ctx.fillStyle = flash ? '#ffffff' : '#fa5252';
        ctx.beginPath();
        ctx.moveTo(sx - e.r * sq, sy + e.r * 0.65);
        ctx.quadraticCurveTo(sx - e.r * 0.9, sy - e.r * 1.15 / sq, sx, sy - e.r * 1.05 / sq);
        ctx.quadraticCurveTo(sx + e.r * 0.9, sy - e.r * 1.15 / sq, sx + e.r * sq, sy + e.r * 0.65);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.beginPath(); ctx.arc(sx - 3, sy - 1, 1.8, 0, Math.PI * 2); ctx.arc(sx + 3, sy - 1, 1.8, 0, Math.PI * 2); ctx.fill();
      }
    }

    function draw() {
      if (!ctx) return;
      ctx.save();
      if (shakeT > 0 && !reduced()) {
        const mag = shakeT * 14;
        ctx.translate(Math.sin(elapsed * 75) * mag, Math.cos(elapsed * 63) * mag);
      }
      // Deep midnight cosmos gradient
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, hurtFlash > 0 ? '#321426' : '#0e1429');
      bg.addColorStop(1, hurtFlash > 0 ? '#24101f' : '#181a38');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      const cx = W / 2, cy = H / 2;
      const offX = cx - player.x, offY = cy - player.y;

      // Far cosmos nebula glows & faint constellation lines (Layer 1, skipped in lightMotion)
      if (!reduced()) {
        const nebX1 = (((offX * 0.14 + 80) % (W + 140)) + (W + 140)) % (W + 140) - 70;
        const nebY1 = (((offY * 0.14 + 90) % (H + 140)) + (H + 140)) % (H + 140) - 70;
        const n1 = ctx.createRadialGradient(nebX1, nebY1, 10, nebX1, nebY1, 95);
        n1.addColorStop(0, 'rgba(116,86,230,0.22)');
        n1.addColorStop(1, 'rgba(116,86,230,0)');
        ctx.fillStyle = n1;
        ctx.beginPath(); ctx.arc(nebX1, nebY1, 95, 0, Math.PI * 2); ctx.fill();

        const nebX2 = (((offX * 0.12 + 230) % (W + 140)) + (W + 140)) % (W + 140) - 70;
        const nebY2 = (((offY * 0.12 + 270) % (H + 140)) + (H + 140)) % (H + 140) - 70;
        const n2 = ctx.createRadialGradient(nebX2, nebY2, 8, nebX2, nebY2, 82);
        n2.addColorStop(0, 'rgba(56,217,169,0.16)');
        n2.addColorStop(1, 'rgba(56,217,169,0)');
        ctx.fillStyle = n2;
        ctx.beginPath(); ctx.arc(nebX2, nebY2, 82, 0, Math.PI * 2); ctx.fill();
      }

      // Subtle parallax tile grid & twinkling starfield
      const grid = 44;
      const gx = ((offX % grid) + grid) % grid;
      const gy = ((offY % grid) + grid) % grid;
      ctx.strokeStyle = 'rgba(130,155,235,0.07)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = gx; x < W; x += grid) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
      for (let y = gy; y < H; y += grid) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.stroke();

      for (let i = 0; i < 24; i++) {
        const sx = (((i * 89 + offX * 0.35) % W) + W) % W;
        const sy = (((i * 67 + offY * 0.35) % H) + H) % H;
        ctx.fillStyle = i % 3 === 0 ? 'rgba(255,224,102,0.28)' : 'rgba(200,220,255,0.22)';
        ctx.fillRect(sx, sy, (i % 2) + 1.4, (i % 2) + 1.4);
      }
      // Periodic diagonal shooting star across midnight sky
      const shootPhase = (elapsed * 0.38) % 3.2;
      if (shootPhase < 0.55 && !reduced()) {
        const stX = W * 0.85 - shootPhase * 320, stY = 36 + shootPhase * 150;
        ctx.strokeStyle = 'rgba(255,244,196,0.45)'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(stX, stY); ctx.lineTo(stX + 28, stY - 13); ctx.stroke();
      }

      // Soft magnet field ring when magnet passive is learned
      if ((levels.magnet || 0) > 0) {
        ctx.strokeStyle = 'rgba(56,217,169,0.12)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(cx, cy, Math.min(130, 54 + levels.magnet * 20), 0, Math.PI * 2); ctx.stroke();
      }

      // XP gems & hearts
      for (const g of gems) {
        const sx = g.x + offX, sy = g.y + offY;
        if (sx < -12 || sx > W + 12 || sy < -12 || sy > H + 12) continue;
        ctx.fillStyle = g.heal ? '#ff6b6b' : g.big ? '#ffd43b' : '#38d9a9';
        ctx.beginPath();
        ctx.moveTo(sx, sy - (g.big ? 6.5 : 4.8));
        ctx.lineTo(sx + (g.big ? 5 : 3.6), sy);
        ctx.lineTo(sx, sy + (g.big ? 6.5 : 4.8));
        ctx.lineTo(sx - (g.big ? 5 : 3.6), sy);
        ctx.closePath();
        ctx.fill();
      }

      // Sculpted enemies
      let activeBoss = null;
      for (const e of enemies) {
        if (e.kind === 'boss') activeBoss = e;
        const sx = e.x + offX, sy = e.y + offY;
        if (sx < -32 || sx > W + 32 || sy < -32 || sy > H + 32) continue;
        drawEnemySprite(e, sx, sy);
      }

      // Orbiting moon blades
      const oLv = levels.orbit || 0, oEvo = !!evolved.evo_orbit;
      if (oLv > 0) {
        const orbs = oEvo ? 8 : 1 + oLv, rad = oEvo ? 66 : 44 + oLv * 4;
        ctx.strokeStyle = oEvo ? 'rgba(218,119,242,0.34)' : 'rgba(177,151,252,0.2)';
        ctx.lineWidth = oEvo ? 2.2 : 1.2;
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
        for (let k = 0; k < orbs; k++) {
          const a = orbitAngle + (k * Math.PI * 2) / orbs;
          const bx = cx + Math.cos(a) * rad, by = cy + Math.sin(a) * rad;
          ctx.fillStyle = oEvo ? '#f3d9fa' : '#e5dbff';
          ctx.beginPath(); ctx.arc(bx, by, oEvo ? 7.5 : 6.2, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = oEvo ? '#cc5de8' : '#7950f2'; ctx.lineWidth = 1.6; ctx.stroke();
        }
      }

      // Bullets with tail streak
      for (const b of bullets) {
        const sx = b.x + offX, sy = b.y + offY;
        if (sx < -12 || sx > W + 12 || sy < -12 || sy > H + 12) continue;
        ctx.strokeStyle = b.color; ctx.lineWidth = b.evo ? 3 : 2;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx - b.vx * 0.028, sy - b.vy * 0.028); ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(sx, sy, b.r * 0.72, 0, Math.PI * 2); ctx.fill();
      }

      // Lightning bolts
      for (const lt of bolts) {
        const sx = lt.x + offX, sy = lt.y + offY;
        ctx.strokeStyle = lt.evo ? '#da77f2' : '#ffe066';
        ctx.lineWidth = lt.evo ? 4.5 : 3;
        ctx.beginPath();
        ctx.moveTo(sx + 6, 0); ctx.lineTo(sx - 6, sy * 0.44); ctx.lineTo(sx + 5, sy * 0.7); ctx.lineTo(sx, sy);
        ctx.stroke();
        ctx.fillStyle = lt.evo ? 'rgba(218,119,242,0.32)' : 'rgba(255,224,102,0.28)';
        ctx.beginPath(); ctx.arc(sx, sy, lt.evo ? 46 : 28, 0, Math.PI * 2); ctx.fill();
      }

      // Boss crimson projectiles
      for (const ob of bossOrbs) {
        const sx = ob.x + offX, sy = ob.y + offY;
        if (sx < -14 || sx > W + 14 || sy < -14 || sy > H + 14) continue;
        ctx.fillStyle = 'rgba(255,77,109,0.34)';
        ctx.beginPath(); ctx.arc(sx, sy, ob.r + 3, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ff6b6b';
        ctx.beginPath(); ctx.arc(sx, sy, ob.r, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff5f5';
        ctx.beginPath(); ctx.arc(sx - 1.5, sy - 1.5, ob.r * 0.4, 0, Math.PI * 2); ctx.fill();
      }

      // Impact rings
      for (const rg of rings) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, rg.life / rg.dur);
        ctx.strokeStyle = rg.color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(rg.x + offX, rg.y + offY, rg.r, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }

      // Sparks
      for (const p of sparks) {
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x + offX - 2, p.y + offY - 2, 4, 4);
      }

      // Star Mage Hero (glowing aura + pointed hat + cape)
      const aura = ctx.createRadialGradient(cx, cy, 4, cx, cy, 24);
      aura.addColorStop(0, 'rgba(116,192,252,0.36)');
      aura.addColorStop(1, 'rgba(116,192,252,0)');
      ctx.fillStyle = aura;
      ctx.beginPath(); ctx.arc(cx, cy, 24, 0, Math.PI * 2); ctx.fill();

      ctx.fillStyle = player.inv > 0 && Math.floor(elapsed * 20) % 2 === 0 ? '#ffa8a8' : '#4dabf7';
      ctx.beginPath(); ctx.arc(cx, cy, 10, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
      // Pointed starlight hat
      ctx.fillStyle = '#5f3dc4';
      ctx.beginPath(); ctx.moveTo(cx - 11, cy - 5); ctx.lineTo(cx + 11, cy - 5); ctx.lineTo(cx - player.faceX * 4, cy - 20); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ffd43b';
      ctx.beginPath(); ctx.arc(cx - player.faceX * 4, cy - 20, 2.2, 0, Math.PI * 2); ctx.fill();

      // Floating damage & heal numbers
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const fl of floats) {
        ctx.font = fl.big ? 'bold 12.5px system-ui, sans-serif' : 'bold 11px system-ui, sans-serif';
        ctx.fillStyle = fl.color;
        ctx.fillText(fl.text, fl.x + offX, fl.y + offY);
      }

      // Player HP bar directly beneath hero
      const bw = 34, bh = 4.5;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(cx - bw / 2, cy + 15, bw, bh);
      ctx.fillStyle = player.hp > player.maxHp * 0.35 ? '#51cf66' : '#ff6b6b';
      ctx.fillRect(cx - bw / 2, cy + 15, bw * (player.hp / player.maxHp), bh);

      // XP bar along top edge
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(0, 0, W, 5);
      ctx.fillStyle = '#38d9a9';
      ctx.fillRect(0, 0, W * Math.min(1, player.xp / player.need), 5);

      // Boss HP bar + nameplate
      if (activeBoss) {
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        ctx.fillRect(24, 12, W - 48, 12);
        ctx.fillStyle = '#ff6b6b';
        ctx.fillRect(24, 12, (W - 48) * Math.max(0, activeBoss.hp / activeBoss.maxHp), 12);
        ctx.strokeStyle = '#ffd43b'; ctx.lineWidth = 1.2; ctx.strokeRect(24, 12, W - 48, 12);
        ctx.fillStyle = '#fff'; ctx.font = 'bold 10px system-ui, sans-serif';
        ctx.fillText('★ 星夜支配者 ★', W / 2, 18.5);
      }

      // Evolution / Boss alert banner
      if (evoBanner) {
        ctx.fillStyle = 'rgba(12,16,36,0.88)';
        ctx.beginPath(); ctx.roundRect(26, 44, W - 52, 32, 16); ctx.fill();
        ctx.strokeStyle = evoBanner.color; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = evoBanner.color; ctx.font = 'bold 13.5px system-ui, sans-serif';
        ctx.fillText(evoBanner.text, W / 2, 60.5);
      }

      // Bottom weapon & evolution dock inside canvas
      const wSlots = [
        {id: 'dagger', evo: 'evo_dagger', label: '飞刀', col: '#74c0fc'},
        {id: 'orbit', evo: 'evo_orbit', label: '月环', col: '#da77f2'},
        {id: 'lightning', evo: 'evo_lightning', label: '天雷', col: '#ffe066'},
        {id: 'nova', evo: 'evo_nova', label: '星弹', col: '#ff8787'},
      ].filter(w => (levels[w.id] || 0) > 0);
      if (wSlots.length) {
        const slotW = 64, gap = 6, totalW = wSlots.length * slotW + (wSlots.length - 1) * gap;
        let sx = (W - totalW) / 2;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = 'bold 10.5px system-ui, sans-serif';
        for (const w of wSlots) {
          const isEvo = !!evolved[w.evo];
          ctx.fillStyle = 'rgba(10,14,32,0.78)';
          ctx.beginPath(); ctx.roundRect(sx, H - 28, slotW, 21, 10); ctx.fill();
          ctx.strokeStyle = isEvo ? '#ffd43b' : w.col; ctx.lineWidth = isEvo ? 1.8 : 1.1; ctx.stroke();
          ctx.fillStyle = isEvo ? '#ffd43b' : w.col;
          ctx.fillText(isEvo ? `${w.label}★超` : `${w.label} Lv.${levels[w.id]}`, sx + slotW / 2, H - 17.2);
          sx += slotW + gap;
        }
      }

      // Virtual joystick visual ring
      if (joy.active) {
        ctx.strokeStyle = 'rgba(255,255,255,0.32)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(joy.ox, joy.oy, 28, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.58)';
        ctx.beginPath(); ctx.arc(joy.ox + joy.dx * 24, joy.oy + joy.dy * 24, 11, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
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
      draw();
      if (!paused && !dead) raf = win.requestAnimationFrame(loop);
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
    draw();
    startLoop();

    return {
      restart: () => { paused = false; initState(); draw(); startLoop(); },
      pause: (on = true) => {
        if (on) {
          if (dead || paused) return false;
          paused = true; keys.clear(); joy.active = false; joy.dx = 0; joy.dy = 0; joy.id = null; stopLoop();
          return true;
        }
        paused = false; startLoop();
      },
      resume: () => { if (!paused) return; paused = false; startLoop(); },
      setReduced: (on) => { if (on) { shakeT = 0; sparks.length = 0; rings.length = 0; } },
      dispose: () => { stopLoop(); ac.abort(); },
    };
  },
};

// 星轨矿车: authentic pixel-art retro minecart platformer with real Junimo Kart challenge.
// Variable-height jump (short tap = low hop, hold = high jump) with crisp physics, coyote time & jump buffer,
// 5 signature biomes with distinct hazards (crumble tracks, steep ice slopes, whale water orbs & bouncy bubbles,
// phantom ghost wisps & bobbing rails, lava plumes), mid-stage checkpoint respawn in 5-Stage mode,
// 3 risky Star Fruits per stage, and rotated fullscreen handheld landscape mode.
import {loop} from './kit.js';
import {icon} from '../icons.js';

export const W = 320, H = 180;
export const CART_X = 60, CART_W = 20, CART_H = 14;
export const GRAVITY = 740, JUMP_VEL = -274, HOLD_GRAVITY = 345, COYOTE_MS = 95, BUFFER_MS = 105;

export const BIOMES = [
  {id: 'mine', name: '萤矿坑道', sky0: '#131026', sky1: '#231b42', far: '#2e2454', mid: '#3a2d66', rail: '#9ca8b8', wood: '#7a4b2a', accent: '#4ce8d2', baseSpeed: 138, speedMul: 1.0, length: 1750, crumbleRate: 0.34, barrierRate: 0.56},
  {id: 'ice', name: '滑溜冰窟', sky0: '#0e1d36', sky1: '#1a355c', far: '#254a7a', mid: '#33659e', rail: '#d0f0ff', wood: '#4c7ba6', accent: '#74c0fc', baseSpeed: 156, speedMul: 1.15, length: 1900, steepSlope: true, barrierRate: 0.58},
  {id: 'whale', name: '暗河鲸影', sky0: '#0b182e', sky1: '#142c4c', far: '#1c3d63', mid: '#25507d', rail: '#8cd3e8', wood: '#4a5f78', accent: '#66d9e8', baseSpeed: 152, speedMul: 1.08, length: 2050, bubbles: true, orbs: true, barrierRate: 0.45},
  {id: 'ghost', name: '幽雾铁桥', sky0: '#170f29', sky1: '#2b1846', far: '#3d2261', mid: '#4e2c7a', rail: '#c7b5e8', wood: '#57426e', accent: '#da77f2', baseSpeed: 162, speedMul: 1.12, length: 2150, bob: true, ghosts: true, crumbleRate: 0.3, barrierRate: 0.52},
  {id: 'lava', name: '熔岩深渊', sky0: '#1f0b0e', sky1: '#3b1316', far: '#591c1c', mid: '#78261f', rail: '#f0b890', wood: '#692a1e', accent: '#ff922b', baseSpeed: 176, speedMul: 1.2, length: 2350, lava: true, steepSlope: true, crumbleRate: 0.32, barrierRate: 0.64},
];

/** Deterministic segment generator with authentic Junimo Kart challenge while keeping every jump mathematically clearable. */
export function nextSegment(prev, biomeIdx, rng = Math.random, difficulty = 0) {
  const b = BIOMES[biomeIdx % BIOMES.length];
  const r = () => rng();
  const hard = Math.min(1, Math.max(0, difficulty));
  const prevEndY = prev.y + (prev.slope || 0);

  // Challenging elevation deltas (steeper drops & climbs in Ice / Lava)
  const upMax = b.steepSlope ? 34 : 30;
  const downMax = b.steepSlope ? 46 : 38;
  const dy = Math.round((r() * (upMax + downMax)) - upMax);
  const y = Math.max(76, Math.min(152, prevEndY + dy));

  // Gap width scaled to elevation change so uphill jumps stay tightly clearable (~44..82px)
  const risePenalty = Math.max(0, prevEndY - y) * 0.55;
  const minGap = Math.round(42 + hard * 8);
  const maxGap = Math.max(minGap + 8, Math.round((b.steepSlope ? 84 : 78) + hard * 8 - risePenalty));
  const gap = Math.round(minGap + r() * (maxGap - minGap));

  // Shorter, punchier rail islands as difficulty climbs
  const minLen = Math.round(58 - hard * 10);
  const maxLen = Math.round(138 - hard * 20);
  const len = Math.round(minLen + r() * (maxLen - minLen));
  const x = prev.x + prev.len + gap;

  let slope = 0;
  if (b.steepSlope && len >= 78 && r() < 0.58) {
    slope = y > 122 ? -Math.round(14 + r() * 12) : y < 98 ? Math.round(16 + r() * 14) : (r() < 0.5 ? -16 : 22);
  } else if (len >= 84 && r() < 0.34) {
    slope = y > 126 ? -14 : y < 96 ? 16 : (r() < 0.5 ? -12 : 14);
  }

  const bobAmp = b.bob && len < 120 && r() < 0.58 ? Math.round(10 + r() * 7) : 0;
  const crumble = !!(b.crumbleRate && len <= 105 && !bobAmp && r() < b.crumbleRate);
  const seg = {
    x, y, len, slope, bobAmp, bobPhase: r() * Math.PI * 2, biomeIdx,
    crumble, crumbleAt: -1, dropped: 0,
    barriers: [],
    boost: false,
    lavaPlume: null,
  };

  // Place boulders / ice spikes (including tight double obstacles on long flats in later stages)
  if (!crumble && len >= 86 && Math.abs(slope) <= 14 && !bobAmp && r() < (b.barrierRate || 0.52)) {
    const first = Math.round(len * (0.36 + r() * 0.24));
    seg.barriers.push({offset: first, w: 12, h: 13});
    if (len >= 122 && first < len - 54 && r() < 0.38 + hard * 0.22) {
      seg.barriers.push({offset: Math.min(len - 22, first + 44 + Math.round(r() * 12)), w: 12, h: 13});
    }
  } else if (len >= 90 && slope >= 8 && r() < 0.42) {
    seg.boost = true;
  }

  // Rhythmic lava plume leaping through gaps in Lava biome
  if (b.lava && gap >= 48 && r() < 0.62) {
    seg.lavaPlume = {x: prev.x + prev.len + gap * 0.5, phase: r() * Math.PI * 2, speed: 2.8 + r() * 1.1};
  }
  return seg;
}

/** Rail Y height at world coordinate wx on segment seg at elapsed time tSec. */
export function railYAt(seg, wx, tSec = 0) {
  const frac = Math.max(0, Math.min(1, (wx - seg.x) / Math.max(1, seg.len)));
  const bob = seg.bobAmp ? Math.sin(tSec * 2.9 + seg.bobPhase) * seg.bobAmp : 0;
  return seg.y + seg.slope * frac + bob + (seg.dropped || 0);
}

/** Check whether a jumping/falling cart lands cleanly on a rail segment during this frame. */
export function landingRailY(prevBottom, nextBottom, cartWorldX, segments, tSec = 0) {
  for (const seg of segments) {
    if ((seg.dropped || 0) > 28) continue;
    if (cartWorldX + CART_W * 0.34 < seg.x || cartWorldX - CART_W * 0.34 > seg.x + seg.len) continue;
    const ry = railYAt(seg, cartWorldX, tSec);
    if (prevBottom <= ry + 8 && nextBottom >= ry - 2) return {seg, ry};
  }
  return null;
}

const SPRITE_PILOT = [
  '....gg....',
  '...gGGg...',
  '..gGGGGg..',
  '.gG1GG1Gg.',
  '.gGGGGGGg.',
  '..gGpGGg..',
  '...gggg...',
];
const SPRITE_CART = [
  'wwwwwwwwwwwwwwww',
  'wWWWWWWWWWWWWWWw',
  'wWddddddddddddWw',
  'wWWWWWWWWWWWWWWw',
  'wwwwwwwwwwwwwwww',
  '..kk........kk..',
  '.kKKk......kKKk.',
  '..kk........kk..',
];
const SPRITE_FRUIT = [
  '...g...',
  '..yYy..',
  '.yYYYy.',
  'yYYYYYy',
  '.yYYYy.',
  '..yYy..',
  '...y...',
];
const SPRITE_GHOST = [
  '..pppp..',
  '.pPPPPp.',
  'pP1PP1Pp',
  'pPPPPPPp',
  'pPPppPPp',
  'p.p..p.p',
];

function drawMatrix(g, mat, x, y, palette, scale = 1) {
  const px = Math.round(x), py = Math.round(y);
  for (let r = 0; r < mat.length; r++) {
    const row = mat[r];
    for (let c = 0; c < row.length; c++) {
      const col = palette[row[c]];
      if (!col) continue;
      g.fillStyle = col;
      g.fillRect(px + c * scale, py + r * scale, scale, scale);
    }
  }
}

export default {
  id: 'minecart',
  name: '星轨矿车',
  icon: 'star',
  art: '🚃',
  accent: '#20c997',
  accentLight: '#96f2d7',
  note: '高难像素横屏矿车',
  live: true,
  how: '点按屏幕（或空格/↑）跳跃：短按低跃、长按高跳，切横屏更像掌机！五关各有脆轨、冰坡、鲸鱼水弹、幽灵火球与熔岩喷柱，失误会退回检查点，集齐 3 星果加命！',
  make({doc, win, host, api}) {
    const wrap = doc.createElement('div');
    wrap.className = 'mc-wrap';
    wrap.innerHTML = `
      <div class="mc-top">
        <div class="mc-modes" role="group" aria-label="玩法模式">
          <button type="button" class="mc-mode" data-mc-mode="endless" aria-pressed="true">无尽模式</button>
          <button type="button" class="mc-mode" data-mc-mode="story" aria-pressed="false">五关闯关</button>
        </div>
        <button type="button" class="mc-orient" data-mc-orient aria-pressed="false">${icon('swap')}<span>横屏掌机</span></button>
      </div>
      <div class="mc-stage" data-mc-stage>
        <canvas class="mc-canvas" width="${W}" height="${H}" data-mc-canvas></canvas>
        <div class="mc-hud">
          <div class="mc-hud-left">
            <span class="mc-pill" data-mc-biome>萤矿坑道</span>
            <span class="mc-pill mc-hearts" data-mc-hearts>♥</span>
            <span class="mc-pill mc-fruits" data-mc-fruits>☆☆☆</span>
          </div>
          <div class="mc-hud-right">
            <span class="mc-pill" data-mc-dist>0m</span>
            <button type="button" class="mc-land-restart" data-mc-land-restart>重来</button>
            <button type="button" class="mc-land-exit" data-mc-land-exit>退出横屏</button>
          </div>
        </div>
        <div class="mc-land-hint">点按屏幕任意处跳跃 · 短按低跃 / 长按高跳</div>
        <div class="mc-overlay" data-mc-overlay></div>
      </div>
      <button type="button" class="mc-jump-btn" data-mc-jump>按住跳跃<small>短按低跃 · 长按高跳 · 支持空格键</small></button>
    `;
    host.append(wrap);

    const stageEl = wrap.querySelector('[data-mc-stage]');
    const overlayEl = wrap.querySelector('[data-mc-overlay]');
    const c = wrap.querySelector('[data-mc-canvas]');
    const g = c.getContext?.('2d') || null;
    if (g) g.imageSmoothingEnabled = false;
    const biomeEl = wrap.querySelector('[data-mc-biome]');
    const heartsEl = wrap.querySelector('[data-mc-hearts]');
    const fruitsEl = wrap.querySelector('[data-mc-fruits]');
    const distEl = wrap.querySelector('[data-mc-dist]');
    const jumpBtn = wrap.querySelector('[data-mc-jump]');
    const orientBtn = wrap.querySelector('[data-mc-orient]');

    let mode = 'endless';
    let landscape = false;
    let phase = 'ready'; // 'ready' | 'playing' | 'over'
    let lastEnd = null;
    let tSec = 0;
    let camX = 0;
    let speed = 138;
    let score = 0;
    let coinScore = 0;
    let hearts = 1;
    let stageIdx = 0;
    let stageStartX = 0;
    let checkpointPassed = false;
    let stageFruits = 0;
    let shieldSec = 0;
    let invulnSec = 0;
    let shakeSec = 0;
    let banner = {text: '', sub: '', sec: 0};
    let cart = {y: 120, vy: 0, onGround: true, coyote: 0, buffer: 0, holding: false, wheel: 0, seg: null};
    let segments = [];
    let coins = [];
    let fruits = [];
    let bubbles = [];
    let hazards = []; // Whale water orbs & Ghost wisps
    let particles = [];
    let floats = [];
    let fruitCursorX = 340;
    let hazardTimer = 1.6;

    let hudCache = {biome: '', hearts: '', fruits: '', dist: '', score: -1};
    let hudAccum = 0;

    function spawnParticles(x, y, col, count = 6, spread = 80) {
      for (let i = 0; i < count && particles.length < 36; i++) {
        particles.push({
          x, y,
          vx: (Math.random() - 0.5) * spread - speed * 0.25,
          vy: -30 - Math.random() * 75,
          col, life: 0.3 + Math.random() * 0.24, age: 0, size: Math.random() < 0.5 ? 2 : 3,
        });
      }
    }

    function addFloat(wx, y, text, col = '#ffe066') {
      floats.push({x: wx, y, text, col, age: 0, life: 0.75});
    }

    function populateSegment(seg, prev) {
      const b = BIOMES[seg.biomeIdx % BIOMES.length];
      // Coin arcs over gaps or barriers
      if (seg.barriers.length) {
        const bar = seg.barriers[0];
        for (let i = -1; i <= 1; i++) {
          const cx = seg.x + bar.offset + 6 + i * 15;
          const cy = railYAt(seg, cx, 0) - (i === 0 ? 36 : 26);
          coins.push({x: cx, y: cy, got: false});
        }
      } else if (seg.len > 75 && Math.random() < 0.72) {
        const count = Math.min(4, Math.floor((seg.len - 26) / 16));
        const start = seg.x + 18;
        for (let i = 0; i < count; i++) {
          const cx = start + i * 15;
          coins.push({x: cx, y: railYAt(seg, cx, 0) - 16, got: false});
        }
      }
      // Bouncy river bubbles over wide Whale River gaps
      if (b.bubbles && prev) {
        const gapLen = seg.x - (prev.x + prev.len);
        if (gapLen >= 52) {
          const gapMid = prev.x + prev.len + gapLen * 0.5;
          const midY = Math.min(prev.y + (prev.slope || 0), seg.y) - 4;
          bubbles.push({x: gapMid, y: midY, baseY: midY, phase: Math.random() * 6.28, popped: 0});
        }
      }
      // Risky Star Fruits (~3 per stage, placed high over barriers or gaps!)
      if (seg.x + seg.len * 0.5 >= fruitCursorX) {
        const fx = seg.barriers.length ? seg.x + seg.barriers[0].offset + 6 : seg.x + Math.round(seg.len * 0.5);
        const fy = railYAt(seg, fx, 0) - (seg.barriers.length ? 48 : 42);
        fruits.push({x: fx, y: fy, got: false, stage: seg.biomeIdx});
        fruitCursorX = fx + Math.round(b.length / 3.4);
      }
    }

    function ensureWorld() {
      const b = BIOMES[stageIdx % BIOMES.length];
      const stageProgress = Math.max(0, Math.min(1, (camX - stageStartX) / b.length));
      const difficulty = Math.min(1, stageIdx * 0.18 + stageProgress * 0.32);

      while (segments.length === 0 || segments[segments.length - 1].x + segments[segments.length - 1].len < camX + W + 280) {
        if (!segments.length) {
          segments.push({x: camX, y: 126, len: 185, slope: 0, bobAmp: 0, bobPhase: 0, biomeIdx: stageIdx % BIOMES.length, crumble: false, crumbleAt: -1, dropped: 0, barriers: [], boost: false, lavaPlume: null});
          continue;
        }
        const prev = segments[segments.length - 1];
        const nextDist = prev.x + prev.len - stageStartX;
        let segBiome = stageIdx % BIOMES.length;
        if (nextDist > b.length && mode === 'endless') {
          segBiome = (stageIdx + 1) % BIOMES.length;
        }
        const seg = nextSegment(prev, segBiome, Math.random, difficulty);
        populateSegment(seg, prev);
        segments.push(seg);
      }
      const cut = camX - 140;
      while (segments.length > 2 && segments[0].x + segments[0].len < cut) segments.shift();
      coins = coins.filter(item => !item.got && item.x > cut);
      fruits = fruits.filter(item => !item.got && item.x > cut);
      bubbles = bubbles.filter(item => item.x > cut);
      hazards = hazards.filter(h => h.x > cut && h.y < H + 30);
    }

    function syncHud(force = false) {
      const b = BIOMES[stageIdx % BIOMES.length];
      const pct = Math.min(99, Math.floor(((camX - stageStartX) / b.length) * 100));
      const nextBiome = mode === 'story' ? `${stageIdx + 1}/5 ${b.name} ${pct}%` : b.name;
      const nextHearts = '♥'.repeat(Math.max(0, hearts)) || '×';
      const nextFruits = '★'.repeat(Math.min(3, stageFruits)) + '☆'.repeat(Math.max(0, 3 - stageFruits));
      const nextDist = `${Math.floor(camX / 10)}m`;
      if (force || nextBiome !== hudCache.biome) { hudCache.biome = nextBiome; biomeEl.textContent = nextBiome; }
      if (force || nextHearts !== hudCache.hearts) { hudCache.hearts = nextHearts; heartsEl.textContent = nextHearts; }
      if (force || nextFruits !== hudCache.fruits) { hudCache.fruits = nextFruits; fruitsEl.textContent = nextFruits; }
      if (force || nextDist !== hudCache.dist) { hudCache.dist = nextDist; distEl.textContent = nextDist; }
    }

    function showBanner(text, sub = '', sec = 1.5) {
      banner = {text, sub, sec};
    }

    function renderOverlay() {
      if (phase === 'playing') {
        overlayEl.hidden = true;
        overlayEl.innerHTML = '';
        return;
      }
      if (phase === 'ready') {
        const desc = mode === 'story'
          ? '五关闯关 · 3 颗生命 · 过半激活检查点'
          : '无尽硬核 · 1 颗生命 · 集齐 3 星果加命';
        overlayEl.innerHTML = `<div class="mc-card"><strong>星轨矿车</strong><p>${desc}</p><div class="mc-card-actions"><button type="button" class="mc-card-btn mc-card-primary" data-mc-start>开始游戏</button>${landscape ? '<button type="button" class="mc-card-btn" data-mc-land-exit>退出横屏</button>' : ''}</div></div>`;
        overlayEl.hidden = false;
        return;
      }
      const {record = false, winFlag = false, reason = ''} = lastEnd || {};
      const title = record ? '新纪录！' : winFlag ? '硬核通关！' : '翻车了！';
      const distText = `跑了 ${Math.floor(camX / 10)} 米`;
      overlayEl.innerHTML = `<div class="mc-card"><strong>${title}</strong><p>${reason ? `${reason} · ` : ''}${distText}</p><p class="mc-card-score">${score} 分</p><div class="mc-card-actions"><button type="button" class="mc-card-btn mc-card-primary" data-mc-replay>再来一局</button>${landscape ? '<button type="button" class="mc-card-btn" data-mc-land-exit>退出横屏</button>' : ''}</div></div>`;
      overlayEl.hidden = false;
    }

    function finishGame(winFlag = false, reason = '') {
      if (phase === 'over') return;
      phase = 'over';
      cart.holding = false;
      jumpBtn.classList.remove('mc-down');
      tick.stop();
      api.score(score);
      const record = !!api.over({score, win: winFlag, text: reason || `跑了 ${Math.floor(camX / 10)} 米 · 得分 ${score}`, inline: true});
      lastEnd = {record, winFlag, reason};
      draw();
      renderOverlay();
    }

    function buildFreshStageFrom(startX) {
      const b = BIOMES[stageIdx % BIOMES.length];
      camX = startX;
      speed = b.baseSpeed;
      segments = [];
      coins = [];
      fruits = [];
      bubbles = [];
      hazards = [];
      particles = [];
      floats = [];
      fruitCursorX = startX + 260;
      hazardTimer = 1.5;
      ensureWorld();
      cart = {y: segments[0].y - CART_H, vy: 0, onGround: true, coyote: 0, buffer: 0, holding: false, wheel: 0, seg: segments[0]};
    }

    function respawnOrLose(reason) {
      if (invulnSec > 0) return;
      api.sound?.('hurt');
      shakeSec = 0.3;
      hearts -= 1;
      syncHud();
      if (hearts <= 0) {
        finishGame(false, reason);
        return;
      }
      // Authentic Junimo Kart penalty: rewind to checkpoint (50%) or start of current stage — never skip past obstacles!
      const b = BIOMES[stageIdx % BIOMES.length];
      const rewindX = mode === 'story' && checkpointPassed ? stageStartX + Math.round(b.length * 0.5) : stageStartX;
      stageFruits = Math.min(stageFruits, checkpointPassed ? 1 : 0);
      buildFreshStageFrom(rewindX);
      invulnSec = 1.1;
      syncHud();
      showBanner(checkpointPassed ? '退回检查点！' : '退回本关起点！', `${reason} · 剩余 ♥×${hearts}`, 1.45);
    }

    function doJump() {
      cart.vy = JUMP_VEL;
      cart.onGround = false;
      cart.coyote = 0;
      cart.buffer = 0;
      cart.seg = null;
      api.sound?.('jump');
      spawnParticles(camX + CART_X, cart.y + CART_H, '#fff3bf', 5, 60);
    }

    function pressJump() {
      if (phase !== 'playing') return;
      cart.holding = true;
      cart.buffer = BUFFER_MS;
      jumpBtn.classList.add('mc-down');
      if (cart.onGround || cart.coyote > 0) doJump();
    }

    function releaseJump() {
      cart.holding = false;
      jumpBtn.classList.remove('mc-down');
      if (cart.vy < -105) cart.vy *= 0.54;
    }

    function advanceBiomeIfNeeded() {
      const b = BIOMES[stageIdx % BIOMES.length];
      const distInStage = camX - stageStartX;
      if (mode === 'story' && !checkpointPassed && distInStage >= b.length * 0.5) {
        checkpointPassed = true;
        api.sound?.('flag');
        showBanner('检查点已激活！', '失误将从此处重新挑战', 1.2);
      }
      if (distInStage < b.length) return;
      stageStartX = camX;
      stageIdx += 1;
      checkpointPassed = false;
      stageFruits = 0;
      if (mode === 'story' && stageIdx >= BIOMES.length) {
        score += 1000;
        api.score(score);
        finishGame(true, `硬核通关全部 5 个星轨矿区！总分 ${score}`);
        return;
      }
      const nb = BIOMES[stageIdx % BIOMES.length];
      api.sound?.('match');
      showBanner(nb.name, mode === 'story' ? `第 ${stageIdx + 1} / 5 关` : `进入第 ${stageIdx + 1} 矿区`, 1.7);
      syncHud();
    }

    const tick = loop(win, dtMs => {
      const dt = Math.min(0.045, dtMs / 1000);
      tSec += dt;
      if (banner.sec > 0) banner.sec = Math.max(0, banner.sec - dt);
      if (shakeSec > 0) shakeSec = Math.max(0, shakeSec - dt);
      if (invulnSec > 0) invulnSec = Math.max(0, invulnSec - dt);
      if (shieldSec > 0) shieldSec = Math.max(0, shieldSec - dt);

      const b = BIOMES[stageIdx % BIOMES.length];
      const slopeBoost = cart.onGround && cart.seg && cart.seg.slope > 6 ? (b.steepSlope ? 42 : 24) : 0;
      const endlessRamp = mode === 'endless' ? Math.min(58, camX * 0.0085) : 0;
      const targetSpeed = Math.min(258, (b.baseSpeed + endlessRamp + slopeBoost) * (shieldSec > 0 ? 1.12 : 1));
      speed += (targetSpeed - speed) * Math.min(1, dt * (b.steepSlope ? 2.4 : 4.2));

      camX += speed * dt;
      const worldX = camX + CART_X;
      ensureWorld();

      // Update crumbling tracks
      for (const seg of segments) {
        if (seg.crumble && seg.crumbleAt >= 0) {
          const elapsed = tSec - seg.crumbleAt;
          if (elapsed > 0.24) seg.dropped = Math.min(90, seg.dropped + 230 * dt);
        }
      }

      // Spawn active biome hazards (Whale water orbs & Phantom ghosts)
      hazardTimer -= dt;
      if (hazardTimer <= 0) {
        if (b.orbs) {
          hazards.push({kind: 'orb', x: camX + W + 16, y: 52 + Math.random() * 28, vx: -(speed * 0.35 + 24), vy: -62 - Math.random() * 25});
          hazardTimer = 1.65 + Math.random() * 0.9;
        } else if (b.ghosts) {
          const baseY = 78 + Math.random() * 54;
          hazards.push({kind: 'ghost', x: camX + W + 18, y: baseY, baseY, vx: -(speed * 0.28 + 38), phase: Math.random() * 6.28});
          hazardTimer = 1.55 + Math.random() * 0.9;
        } else {
          hazardTimer = 1.2;
        }
      }

      if (cart.coyote > 0) cart.coyote = Math.max(0, cart.coyote - dtMs);
      if (cart.buffer > 0) cart.buffer = Math.max(0, cart.buffer - dtMs);

      const prevBottom = cart.y + CART_H;
      if (cart.onGround) {
        const onSeg = segments.find(s => (s.dropped || 0) <= 24 && worldX + CART_W * 0.34 >= s.x && worldX - CART_W * 0.34 <= s.x + s.len);
        if (onSeg) {
          cart.seg = onSeg;
          if (onSeg.crumble && onSeg.crumbleAt < 0) onSeg.crumbleAt = tSec;
          cart.y = railYAt(onSeg, worldX, tSec) - CART_H;
          cart.vy = 0;
          cart.wheel += speed * dt * 0.42;
          if (Math.random() < 0.42) {
            particles.push({x: worldX - 6, y: cart.y + CART_H - 1, vx: -speed * 0.58 - Math.random() * 28, vy: -14 - Math.random() * 28, col: onSeg.crumble ? '#ffa94d' : shieldSec > 0 ? '#ffe066' : b.accent, life: 0.22, age: 0, size: 2});
          }
          if (onSeg.boost) speed = Math.min(268, speed + 70 * dt);
          if (cart.buffer > 0) doJump();
        } else {
          cart.onGround = false;
          cart.coyote = COYOTE_MS;
          cart.seg = null;
        }
      } else {
        const grav = cart.holding && cart.vy < 0 ? HOLD_GRAVITY : GRAVITY;
        cart.vy = Math.min(410, cart.vy + grav * dt);
        cart.y += cart.vy * dt;
        const nextBottom = cart.y + CART_H;
        if (cart.vy >= 0) {
          const hit = landingRailY(prevBottom, nextBottom, worldX, segments, tSec);
          if (hit) {
            cart.y = hit.ry - CART_H;
            cart.vy = 0;
            cart.onGround = true;
            cart.seg = hit.seg;
            if (hit.seg.crumble && hit.seg.crumbleAt < 0) hit.seg.crumbleAt = tSec;
            spawnParticles(worldX, hit.ry, '#ffd8a8', 4, 52);
            if (cart.buffer > 0) doJump();
          }
        }
      }

      // Check bouncy bubbles
      for (const bub of bubbles) {
        if (bub.popped > 0) { bub.popped = Math.max(0, bub.popped - dt); continue; }
        bub.y = bub.baseY + Math.sin(tSec * 3.4 + bub.phase) * 11;
        if (Math.hypot(worldX - bub.x, (cart.y + CART_H * 0.65) - bub.y) < 15) {
          cart.vy = JUMP_VEL * 0.96;
          cart.onGround = false;
          bub.popped = 1.0;
          api.sound?.('pop');
          spawnParticles(bub.x, bub.y, '#99e9f2', 7, 75);
        }
      }

      // Check rail barriers & lava plumes
      for (const seg of segments) {
        if (phase === 'playing' && seg.barriers.length) {
          for (let i = seg.barriers.length - 1; i >= 0; i--) {
            const bar = seg.barriers[i];
            const bx = seg.x + bar.offset;
            const by = railYAt(seg, bx + bar.w * 0.5, tSec) - bar.h;
            if (worldX + 6 > bx && worldX - 6 < bx + bar.w && cart.y + CART_H > by + 2 && cart.y < by + bar.h) {
              if (shieldSec > 0) {
                seg.barriers.splice(i, 1);
                api.sound?.('brick');
                spawnParticles(bx + 6, by + 6, '#ffe066', 10, 95);
                addFloat(bx, by - 4, '+30', '#ffe066');
                coinScore += 30;
              } else {
                respawnOrLose(b.id === 'ice' ? '撞上了寒冰尖刺！' : '撞上了矿道碎石障！');
                break;
              }
            }
          }
        }
        if (phase === 'playing' && seg.lavaPlume) {
          const p = seg.lavaPlume;
          const lift = Math.max(0, Math.sin(tSec * p.speed + p.phase));
          if (lift > 0.15) {
            const py = H - 10 - lift * 96;
            if (Math.hypot(worldX - p.x, (cart.y + CART_H * 0.5) - py) < 12) {
              if (shieldSec > 0) {
                spawnParticles(p.x, py, '#ffe066', 8, 90);
              } else {
                respawnOrLose('被炽热熔岩喷柱击中！');
              }
            }
          }
        }
      }

      // Update & collide flying hazards (Whale water orbs & Phantom ghosts)
      for (let i = hazards.length - 1; i >= 0; i--) {
        const h = hazards[i];
        h.x += h.vx * dt;
        if (h.kind === 'orb') {
          h.vy += 175 * dt;
          h.y += h.vy * dt;
        } else {
          h.y = h.baseY + Math.sin(tSec * 4.5 + h.phase) * 14;
        }
        if (phase === 'playing' && Math.hypot(worldX - h.x, (cart.y + CART_H * 0.4) - h.y) < 12) {
          if (shieldSec > 0) {
            hazards.splice(i, 1);
            api.sound?.('brick');
            spawnParticles(h.x, h.y, '#ffe066', 8, 85);
            coinScore += 25;
            addFloat(h.x, h.y - 6, '+25', '#ffe066');
          } else {
            respawnOrLose(h.kind === 'orb' ? '被暗河水弹击中！' : '撞上了幽灵火球！');
            break;
          }
        }
      }

      // Fell into abyss / lava
      if (phase === 'playing' && cart.y > H + 12) {
        respawnOrLose(b.lava ? '掉进了炽热熔岩！' : '矿车脱轨掉进深渊！');
      }

      // Collect coins
      for (const coin of coins) {
        if (coin.got) continue;
        if (Math.hypot(worldX - coin.x, (cart.y + CART_H * 0.4) - coin.y) < 14) {
          coin.got = true;
          coinScore += 10;
          api.sound?.('coin');
          spawnParticles(coin.x, coin.y, '#ffd43b', 4, 48);
          addFloat(coin.x, coin.y - 6, '+10', '#ffd43b');
        }
      }

      // Collect Star Fruits
      for (const fr of fruits) {
        if (fr.got) continue;
        if (Math.hypot(worldX - fr.x, (cart.y + CART_H * 0.4) - fr.y) < 15) {
          fr.got = true;
          coinScore += 60;
          stageFruits += 1;
          api.sound?.('star');
          spawnParticles(fr.x, fr.y, '#ffe066', 10, 95);
          if (stageFruits === 3) {
            hearts = Math.min(5, hearts + 1);
            shieldSec = 2.4;
            addFloat(fr.x, fr.y - 10, '三星果! ♥+1', '#63e6be');
            showBanner('三星果齐集！', '生命 +1 · 2.4秒星光护盾', 1.4);
          } else {
            addFloat(fr.x, fr.y - 8, `★ ${stageFruits}/3`, '#ffe066');
          }
          syncHud();
        }
      }

      // Compact particles & floats in-place (zero per-frame array allocation)
      let pw = 0;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 200 * dt; p.age += dt;
        if (p.age < p.life) particles[pw++] = p;
      }
      particles.length = pw;
      let fw = 0;
      for (let i = 0; i < floats.length; i++) {
        const f = floats[i];
        f.y -= 26 * dt; f.age += dt;
        if (f.age < f.life) floats[fw++] = f;
      }
      floats.length = fw;

      const newScore = Math.floor(camX / 4) + coinScore;
      score = newScore;
      hudAccum += dt;
      if (hudAccum >= 0.14) {
        hudAccum = 0;
        if (score !== hudCache.score) { hudCache.score = score; api.score(score); }
        syncHud();
      }
      advanceBiomeIfNeeded();
      draw();
    });

    function draw() {
      if (!g) return;
      const b = BIOMES[stageIdx % BIOMES.length];
      g.save();
      if (shakeSec > 0) g.translate(Math.round((Math.random() - 0.5) * 5), Math.round((Math.random() - 0.5) * 5));

      // Two-band sky fill
      g.fillStyle = b.sky0;
      g.fillRect(0, 0, W, Math.floor(H * 0.5));
      g.fillStyle = b.sky1;
      g.fillRect(0, Math.floor(H * 0.5), W, H - Math.floor(H * 0.5));

      // Twinkling background crystal/star pixels
      g.fillStyle = b.accent;
      for (let i = 0; i < 18; i++) {
        const sx = ((i * 53 - Math.floor(camX * 0.14)) % W + W) % W;
        const sy = 14 + ((i * 29) % 72);
        const blink = ((Math.floor(tSec * 4) + i) % 5) === 0 ? 2 : 1;
        g.globalAlpha = 0.45 + (i % 3) * 0.18;
        g.fillRect(sx, sy, blink, blink);
      }
      g.globalAlpha = 1;

      // Far parallax cavern silhouettes
      g.fillStyle = b.far;
      const farOff = Math.floor(camX * 0.22) % 64;
      for (let x = -farOff - 64; x < W + 64; x += 64) {
        g.fillRect(x, 0, 26, 20);
        g.fillRect(x + 6, 20, 14, 12);
        g.fillRect(x + 10, 32, 6, 8);
        g.fillRect(x + 36, 0, 18, 14);
        g.fillRect(x + 41, 14, 8, 8);
        g.fillRect(x, H - 36, 44, 36);
        g.fillRect(x + 8, H - 46, 28, 12);
      }

      // Whale silhouette in Whale River biome
      if (b.bubbles) {
        const wx = ((W + 80) - ((camX * 0.16 + 60) % (W + 160)));
        const wy = 78 + Math.round(Math.sin(tSec * 1.4) * 8);
        g.fillStyle = '#1e4e7a';
        g.fillRect(Math.round(wx), wy, 44, 16);
        g.fillRect(Math.round(wx) + 6, wy - 5, 28, 6);
        g.fillRect(Math.round(wx) + 42, wy + 4, 12, 6);
        g.fillRect(Math.round(wx) + 48, wy - 2, 8, 6);
        g.fillStyle = '#99e9f2';
        g.fillRect(Math.round(wx) + 8, wy + 5, 3, 3);
      }

      // Mid parallax support pillars
      g.fillStyle = b.mid;
      const midOff = Math.floor(camX * 0.45) % 96;
      for (let x = -midOff - 96; x < W + 96; x += 96) {
        g.fillRect(x, 0, 8, H);
        g.fillRect(x - 4, 16, 16, 4);
      }

      // Lava pool
      if (b.lava) {
        g.fillStyle = '#d9480f';
        g.fillRect(0, H - 14, W, 14);
        g.fillStyle = '#ff922b';
        for (let x = 0; x < W; x += 12) {
          const wave = Math.round(Math.sin(tSec * 5 + x * 0.2) * 2);
          g.fillRect(x, H - 14 + wave, 8, 3);
        }
      }

      // Checkpoint flag in 5-Stage mode
      if (mode === 'story') {
        const cpX = Math.round(stageStartX + b.length * 0.5 - camX);
        if (cpX > -12 && cpX < W + 12) {
          g.fillStyle = '#e9ecef';
          g.fillRect(cpX, 24, 2, H - 24);
          g.fillStyle = checkpointPassed ? '#51cf66' : '#ffd43b';
          g.fillRect(cpX + 2, 26, 14, 9);
        }
      }

      // Draw rails, barriers & lava plumes
      for (const seg of segments) {
        const sx = Math.round(seg.x - camX);
        if (sx <= W + 16 && sx + seg.len >= -16) {
          const sb = BIOMES[seg.biomeIdx % BIOMES.length];
          const shake = seg.crumble && seg.crumbleAt >= 0 && seg.dropped === 0 ? Math.round(Math.sin(tSec * 55) * 1.5) : 0;
          if (!seg.crumble) {
            g.fillStyle = sb.wood;
            for (let px = 8; px < seg.len - 6; px += 28) {
              const py = Math.round(railYAt(seg, seg.x + px, tSec));
              g.fillRect(sx + px, py + 4, 4, H - py);
            }
          }
          const railCol = seg.crumble ? '#ffa94d' : seg.boost ? '#ffd43b' : sb.rail;
          const woodCol = seg.crumble ? '#b35c1e' : sb.wood;
          const tieCol = seg.crumble ? '#3b1808' : '#251a18';
          if (seg.slope === 0) {
            // Fast path for flat rails: 2 fillRects + sparse ties instead of per-8px slices
            const y0 = Math.round(railYAt(seg, seg.x, tSec)) + shake;
            g.fillStyle = woodCol;
            g.fillRect(sx, y0 + 2, seg.len, 4);
            g.fillStyle = railCol;
            g.fillRect(sx, y0, seg.len, 2);
            g.fillStyle = tieCol;
            for (let tx = 4; tx < seg.len - 2; tx += 14) g.fillRect(sx + tx, y0 + 3, 2, 2);
          } else {
            const steps = Math.max(4, Math.ceil(seg.len / 12));
            for (let i = 0; i < steps; i++) {
              const ox0 = (seg.len * i) / steps;
              const ox1 = (seg.len * (i + 1)) / steps;
              const y0 = Math.round(railYAt(seg, seg.x + ox0, tSec)) + shake;
              const w0 = Math.ceil(ox1 - ox0) + 1;
              g.fillStyle = woodCol;
              g.fillRect(Math.round(sx + ox0), y0 + 2, w0, 4);
              g.fillStyle = railCol;
              g.fillRect(Math.round(sx + ox0), y0, w0, 2);
              if (i % 2 === 0) {
                g.fillStyle = tieCol;
                g.fillRect(Math.round(sx + ox0) + 2, y0 + 3, 2, 2);
              }
            }
          }
          for (const bar of seg.barriers) {
            const bx = Math.round(seg.x + bar.offset - camX);
            const by = Math.round(railYAt(seg, seg.x + bar.offset + 6, tSec) - bar.h);
            if (sb.id === 'ice') {
              g.fillStyle = '#74c0fc';
              g.fillRect(bx + 4, by, 4, 13);
              g.fillRect(bx + 2, by + 4, 8, 9);
              g.fillRect(bx, by + 8, 12, 5);
              g.fillStyle = '#e7f5ff';
              g.fillRect(bx + 5, by + 2, 2, 8);
            } else {
              g.fillStyle = '#5c6675';
              g.fillRect(bx + 1, by + 2, 10, 11);
              g.fillRect(bx + 3, by, 6, 3);
              g.fillStyle = '#8d99ae';
              g.fillRect(bx + 2, by + 2, 4, 4);
              g.fillStyle = '#ff6b6b';
              g.fillRect(bx + 4, by + 5, 2, 2);
              g.fillRect(bx + 8, by + 8, 2, 2);
            }
          }
        }
        // Lava plume leaping out of gap
        if (seg.lavaPlume) {
          const p = seg.lavaPlume;
          const px = Math.round(p.x - camX);
          const lift = Math.max(0, Math.sin(tSec * p.speed + p.phase));
          if (px > -16 && px < W + 16 && lift > 0.08) {
            const py = Math.round(H - 10 - lift * 96);
            g.fillStyle = '#e8590c';
            g.fillRect(px - 3, py + 4, 6, H - py);
            g.fillStyle = '#ffd43b';
            g.fillRect(px - 5, py - 4, 10, 10);
            g.fillStyle = '#fff9db';
            g.fillRect(px - 2, py - 2, 4, 4);
          }
        }
      }

      // Draw bouncy bubbles
      for (const bub of bubbles) {
        if (bub.popped > 0) continue;
        const bx = Math.round(bub.x - camX), by = Math.round(bub.y);
        g.fillStyle = 'rgba(102,217,232,.35)';
        g.fillRect(bx - 7, by - 7, 14, 14);
        g.fillStyle = '#99e9f2';
        g.fillRect(bx - 6, by - 8, 12, 2);
        g.fillRect(bx - 6, by + 6, 12, 2);
        g.fillRect(bx - 8, by - 6, 2, 12);
        g.fillRect(bx + 6, by - 6, 2, 12);
        g.fillStyle = '#ffffff';
        g.fillRect(bx - 4, by - 4, 3, 2);
      }

      // Draw flying hazards (Whale water orbs & Phantom ghosts)
      for (const h of hazards) {
        const hx = Math.round(h.x - camX), hy = Math.round(h.y);
        if (hx < -16 || hx > W + 16) continue;
        if (h.kind === 'orb') {
          g.fillStyle = '#ff6b6b';
          g.fillRect(hx - 6, hy - 6, 12, 12);
          g.fillStyle = '#ffa8a8';
          g.fillRect(hx - 4, hy - 4, 8, 8);
          g.fillStyle = '#fff5f5';
          g.fillRect(hx - 3, hy - 3, 3, 2);
        } else {
          drawMatrix(g, SPRITE_GHOST, hx - 8, hy - 6, {p: '#ae3ec9', P: '#eebefa', '1': '#1a0924'}, 2);
        }
      }

      // Draw coins
      const spinFrame = Math.floor(tSec * 8) % 4;
      const cw = spinFrame === 1 || spinFrame === 3 ? 4 : spinFrame === 2 ? 2 : 6;
      for (const coin of coins) {
        const cx = Math.round(coin.x - camX), cy = Math.round(coin.y);
        if (cx < -10 || cx > W + 10) continue;
        g.fillStyle = '#e67700';
        g.fillRect(cx - Math.floor(cw / 2) - 1, cy - 4, cw + 2, 8);
        g.fillStyle = '#ffd43b';
        g.fillRect(cx - Math.floor(cw / 2), cy - 3, cw, 6);
        g.fillStyle = '#fff9db';
        g.fillRect(cx - Math.floor(cw / 2), cy - 2, Math.max(1, cw - 2), 2);
      }

      // Draw Star Fruits
      for (const fr of fruits) {
        const fx = Math.round(fr.x - camX) - 7, fy = Math.round(fr.y + Math.sin(tSec * 5 + fr.x) * 2) - 7;
        if (fx < -16 || fx > W + 16) continue;
        drawMatrix(g, SPRITE_FRUIT, fx, fy, {g: '#51cf66', y: '#f08c00', Y: '#ffe066'}, 2);
      }

      // Draw Pilot + Minecart
      if (invulnSec <= 0 || Math.floor(tSec * 16) % 2 === 0) {
        const cx = CART_X - 8, cy = Math.round(cart.y);
        const hopBob = cart.onGround ? (Math.floor(cart.wheel) % 2) : 0;
        if (shieldSec > 0) {
          g.strokeStyle = Math.floor(tSec * 12) % 2 ? '#ffe066' : '#63e6be';
          g.lineWidth = 2;
          g.strokeRect(cx - 4, cy - 10, 24, 24);
        }
        drawMatrix(g, SPRITE_PILOT, cx + 3, cy - 8 + hopBob, {
          g: '#2b8a3e', G: '#69db7c', '1': '#11111a', p: '#ff8787',
        }, 1);
        drawMatrix(g, SPRITE_CART, cx, cy + 1 + hopBob, {
          w: '#5c3419', W: '#b06d38', d: '#7d4923', k: '#2d3340', K: '#ced4da',
        }, 1);
      }

      // Particles
      for (const p of particles) {
        g.globalAlpha = Math.max(0, 1 - p.age / p.life);
        g.fillStyle = p.col;
        g.fillRect(Math.round(p.x - camX), Math.round(p.y), p.size, p.size);
      }
      g.globalAlpha = 1;

      // Floating text
      g.font = 'bold 9px ui-monospace, Consolas, monospace';
      g.textAlign = 'center';
      for (const f of floats) {
        g.globalAlpha = Math.max(0, 1 - f.age / f.life);
        g.fillStyle = '#090714';
        g.fillText(f.text, Math.round(f.x - camX) + 1, Math.round(f.y) + 1);
        g.fillStyle = f.col;
        g.fillText(f.text, Math.round(f.x - camX), Math.round(f.y));
      }
      g.globalAlpha = 1;

      // Banner
      if (banner.sec > 0) {
        g.globalAlpha = Math.min(1, banner.sec * 2);
        g.fillStyle = 'rgba(10,8,24,0.78)';
        g.fillRect(W / 2 - 84, 34, 168, 36);
        g.strokeStyle = b.accent;
        g.lineWidth = 1;
        g.strokeRect(W / 2 - 84.5, 34.5, 169, 35);
        g.fillStyle = '#ffffff';
        g.font = 'bold 12px system-ui, sans-serif';
        g.fillText(banner.text, W / 2, 49);
        if (banner.sub) {
          g.fillStyle = '#ffd43b';
          g.font = 'bold 9px system-ui, sans-serif';
          g.fillText(banner.sub, W / 2, 63);
        }
        g.globalAlpha = 1;
      }

      g.restore();
    }

    function setLandscape(on) {
      landscape = !!on;
      stageEl.classList.toggle('mc-landscape', landscape);
      orientBtn.setAttribute('aria-pressed', String(landscape));
      orientBtn.querySelector('span').textContent = landscape ? '退出横屏' : '横屏掌机';
      if (phase !== 'playing') renderOverlay();
    }

    function prepare({autoStart = false} = {}) {
      tick.stop();
      api.hideOver?.();
      lastEnd = null;
      tSec = 0;
      score = 0;
      coinScore = 0;
      hearts = mode === 'story' ? 3 : 1;
      stageIdx = 0;
      stageStartX = 0;
      checkpointPassed = false;
      stageFruits = 0;
      shieldSec = 0;
      invulnSec = 0;
      shakeSec = 0;
      buildFreshStageFrom(0);
      api.score(0);
      syncHud();
      if (autoStart) {
        phase = 'playing';
        showBanner(BIOMES[0].name, mode === 'story' ? '第 1 / 5 关 · 脆轨与碎石来袭' : '无尽硬核模式 · 一命冲分', 1.5);
        renderOverlay();
        draw();
        tick.start();
      } else {
        phase = 'ready';
        banner = {text: '', sub: '', sec: 0};
        draw();
        renderOverlay();
      }
    }

    function startRun() {
      if (phase === 'playing') return;
      api.sound?.('tap');
      prepare({autoStart: true});
    }

    function restart() {
      prepare({autoStart: true});
    }

    wrap.addEventListener('click', e => {
      const mBtn = e.target.closest('[data-mc-mode]');
      if (mBtn) {
        mode = mBtn.dataset.mcMode === 'story' ? 'story' : 'endless';
        for (const el of wrap.querySelectorAll('[data-mc-mode]')) el.setAttribute('aria-pressed', String(el.dataset.mcMode === mode));
        api.sound?.('tap');
        prepare({autoStart: false});
        return;
      }
      if (e.target.closest('[data-mc-start]') || e.target.closest('[data-mc-replay]')) {
        startRun();
        return;
      }
      if (e.target.closest('[data-mc-orient]')) {
        api.sound?.('tap');
        setLandscape(!landscape);
        return;
      }
      if (e.target.closest('[data-mc-land-exit]')) {
        api.sound?.('tap');
        setLandscape(false);
        return;
      }
      if (e.target.closest('[data-mc-land-restart]')) {
        api.sound?.('tap');
        prepare({autoStart: true});
      }
    });

    const onDown = e => {
      if (e.target.closest('button:not([data-mc-jump])')) return;
      if (phase !== 'playing') return;
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      pressJump();
    };
    const onUp = () => releaseJump();
    stageEl.addEventListener('pointerdown', onDown);
    stageEl.addEventListener('pointerup', onUp);
    stageEl.addEventListener('pointercancel', onUp);
    jumpBtn.addEventListener('pointerdown', onDown);
    jumpBtn.addEventListener('pointerup', onUp);
    jumpBtn.addEventListener('pointercancel', onUp);

    prepare({autoStart: false});

    return {
      restart,
      back() {
        if (!landscape) return false;
        setLandscape(false);
        return true;
      },
      pause() {
        if (phase !== 'playing' || !tick.running) return false;
        cart.holding = false;
        tick.stop();
      },
      resume() {
        if (phase === 'playing') tick.start();
      },
      key(e) {
        if (e.key === 'Escape' && landscape) { setLandscape(false); return true; }
        if (phase !== 'playing' && (e.key === ' ' || e.key === 'Enter')) {
          if (!e.repeat) startRun();
          return true;
        }
        if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
          if (!e.repeat) pressJump();
          return true;
        }
        return false;
      },
      keyup(e) {
        if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') releaseJump();
      },
      dispose() {
        tick.stop();
        setLandscape(false);
        wrap.remove();
      },
    };
  },
};

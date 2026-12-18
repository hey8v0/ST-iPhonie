// 星轨矿车: silky-smooth 120Hz pixel-art retro minecart platformer inspired by Junimo Kart.
// Zero-fillText canvas pipeline (pixel bitmap glyphs + offscreen sprite atlas + GPU DOM banner),
// fixed-timestep physics with coyote time, jump buffering, apex hang & crisp variable jump height,
// rich Junimo-style track set-pieces (high/low split rails, spring vaults, rollercoaster ramps,
// rhythmic stepping stones, bouncy river bubbles, blinking ghost rails, lava plumes, shield & magnet orbs),
// randomized biome deck in Endless mode, 5-Stage progression with mid-stage checkpoints, and handheld landscape mode.
import {loop} from './kit.js';
import {icon} from '../icons.js';

export const W = 320, H = 180;
export const CART_X = 60, CART_W = 20, CART_H = 14;
export const GRAVITY = 760, JUMP_VEL = -278, HOLD_GRAVITY = 340, RELEASE_GRAVITY = 1080, APEX_GRAVITY = 520;
export const COYOTE_MS = 105, BUFFER_MS = 130;
const FIXED_DT = 1 / 120;

export function createRailBoss(stageIdx = 0) {
  return {
    active: true,
    sx: W + 28,
    y: 52,
    targetY: 56,
    shotsLeft: 3 + Math.min(2, Math.floor(stageIdx / 2)),
    maxShots: 3 + Math.min(2, Math.floor(stageIdx / 2)),
    state: 'enter', // 'enter' | 'aim' | 'cool'
    timer: 0.75,
    aimY: 112,
    hitFlash: 0,
  };
}

export const BIOMES = [
  {id: 'mine', name: '萤矿坑道', sky0: '#131026', sky1: '#231b42', far: '#2e2454', mid: '#3a2d66', rail: '#9ca8b8', wood: '#7a4b2a', accent: '#4ce8d2', baseSpeed: 138, speedMul: 1.0, length: 1750, crumbleRate: 0.34, barrierRate: 0.56},
  {id: 'ice', name: '滑溜冰窟', sky0: '#0e1d36', sky1: '#1a355c', far: '#254a7a', mid: '#33659e', rail: '#d0f0ff', wood: '#4c7ba6', accent: '#74c0fc', baseSpeed: 154, speedMul: 1.14, length: 1900, steepSlope: true, barrierRate: 0.56},
  {id: 'whale', name: '暗河鲸影', sky0: '#0b182e', sky1: '#142c4c', far: '#1c3d63', mid: '#25507d', rail: '#8cd3e8', wood: '#4a5f78', accent: '#66d9e8', baseSpeed: 150, speedMul: 1.08, length: 2050, bubbles: true, orbs: true, barrierRate: 0.44},
  {id: 'ghost', name: '幽雾铁桥', sky0: '#170f29', sky1: '#2b1846', far: '#3d2261', mid: '#4e2c7a', rail: '#c7b5e8', wood: '#57426e', accent: '#da77f2', baseSpeed: 160, speedMul: 1.12, length: 2150, bob: true, ghosts: true, crumbleRate: 0.3, barrierRate: 0.52},
  {id: 'lava', name: '熔岩深渊', sky0: '#1f0b0e', sky1: '#3b1316', far: '#591c1c', mid: '#78261f', rail: '#f0b890', wood: '#692a1e', accent: '#ff922b', baseSpeed: 172, speedMul: 1.18, length: 2350, lava: true, steepSlope: true, crumbleRate: 0.32, barrierRate: 0.62},
];

function makeSegment(props) {
  return {
    x: props.x,
    y: props.y,
    len: props.len,
    slope: props.slope || 0,
    bobAmp: props.bobAmp || 0,
    bobPhase: props.bobPhase || 0,
    biomeIdx: props.biomeIdx || 0,
    crumble: !!props.crumble,
    crumbleAt: -1,
    dropped: 0,
    barriers: props.barriers || [],
    boost: !!props.boost,
    spring: props.spring || null,
    lavaPlume: props.lavaPlume || null,
    upper: !!props.upper,
    phaseBlink: props.phaseBlink || null,
  };
}

/** Deterministic single-segment generator (kept mathematically clearable and backwards-compatible). */
export function nextSegment(prev, biomeIdx, rng = Math.random, difficulty = 0) {
  const b = BIOMES[biomeIdx % BIOMES.length];
  const r = () => rng();
  const hard = Math.min(1, Math.max(0, difficulty));
  const prevEndY = prev.y + (prev.slope || 0);

  const upMax = b.steepSlope ? 34 : 30;
  const downMax = b.steepSlope ? 44 : 38;
  const dy = Math.round((r() * (upMax + downMax)) - upMax);
  const y = Math.max(76, Math.min(152, prevEndY + dy));

  const risePenalty = Math.max(0, prevEndY - y) * 0.55;
  const minGap = Math.round(42 + hard * 8);
  const maxGap = Math.max(minGap + 8, Math.round((b.steepSlope ? 84 : 78) + hard * 8 - risePenalty));
  const gap = Math.round(minGap + r() * (maxGap - minGap));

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

  const bobAmp = b.bob && len < 120 && r() < 0.56 ? Math.round(9 + r() * 6) : 0;
  const crumble = !!(b.crumbleRate && len <= 105 && !bobAmp && r() < b.crumbleRate);
  const seg = makeSegment({x, y, len, slope, bobAmp, bobPhase: r() * Math.PI * 2, biomeIdx, crumble});

  if (!crumble && len >= 86 && Math.abs(slope) <= 14 && !bobAmp && r() < (b.barrierRate || 0.52)) {
    const first = Math.round(len * (0.36 + r() * 0.24));
    seg.barriers.push({offset: first, w: 12, h: 13});
    if (len >= 122 && first < len - 54 && r() < 0.36 + hard * 0.2) {
      seg.barriers.push({offset: Math.min(len - 22, first + 46 + Math.round(r() * 12)), w: 12, h: 13});
    }
  } else if (len >= 90 && slope >= 8 && r() < 0.45) {
    seg.boost = true;
  }

  if (b.lava && gap >= 48 && r() < 0.62) {
    seg.lavaPlume = {x: prev.x + prev.len + gap * 0.5, phase: r() * Math.PI * 2, speed: 2.7 + r() * 1.0};
  }
  return seg;
}

/**
 * Rich Junimo-Kart-style track set-piece generator: picks from diverse playable chunks
 * (high/low split rails, spring vaults, rollercoaster boost ramps, stepping-stone rhythm chains,
 * crumble dashes, bouncy bubble rivers, and classic islands) while keeping every path fair & clearable.
 */
export function generateTrackChunk(prev, biomeIdx, rng = Math.random, difficulty = 0, lastPattern = '') {
  const b = BIOMES[biomeIdx % BIOMES.length];
  const r = () => rng();
  const hard = Math.min(1, Math.max(0, difficulty));
  const prevEndY = Math.max(82, Math.min(148, prev.y + (prev.slope || 0)));

  const pool = ['classic', 'staircase', 'split', 'spring_vault', 'coaster'];
  if (b.crumbleRate) pool.push('crumble_run');
  if (b.bubbles) pool.push('bubble_hop', 'bubble_hop');
  if (b.steepSlope) pool.push('coaster');
  if (b.bob) pool.push('ghost_waves');
  const candidates = pool.filter(p => p !== lastPattern);
  const pattern = candidates[Math.floor(r() * candidates.length)] || 'classic';

  const segs = [];
  const extras = {coins: [], bubbles: [], powerups: []};
  let tail = prev;

  const pushArcCoins = (x0, x1, yPeak, count = 4) => {
    for (let i = 0; i < count; i++) {
      const f = count === 1 ? 0.5 : i / (count - 1);
      const cx = x0 + (x1 - x0) * f;
      const arch = 4 * f * (1 - f);
      extras.coins.push({x: Math.round(cx), y: Math.round(yPeak + (1 - arch) * 16), got: false});
    }
  };
  const pushRailCoins = (seg, count, yOff = 15) => {
    const start = seg.x + 16;
    const step = Math.max(13, Math.min(17, Math.floor((seg.len - 28) / Math.max(1, count - 1))));
    for (let i = 0; i < count; i++) {
      const cx = start + i * step;
      if (cx > seg.x + seg.len - 10) break;
      extras.coins.push({x: cx, y: Math.round(railYAt(seg, cx, 0) - yOff), got: false});
    }
  };

  if (pattern === 'staircase') {
    const goingUp = prevEndY > 116 || (prevEndY > 98 && r() < 0.55);
    const steps = 3 + (r() < 0.45 ? 1 : 0);
    for (let i = 0; i < steps; i++) {
      const dy = goingUp ? -(14 + Math.round(r() * 8)) : (14 + Math.round(r() * 10));
      const y = Math.max(76, Math.min(148, (tail.y + (tail.slope || 0)) + dy));
      const gap = Math.round((goingUp ? 44 : 50) + r() * 12);
      const len = Math.round(46 + r() * 18 - hard * 6);
      const seg = makeSegment({
        x: tail.x + tail.len + gap, y, len, biomeIdx,
        crumble: !!(b.crumbleRate && i === steps - 1 && r() < 0.5),
      });
      if (b.lava && i === 1 && r() < 0.55) {
        seg.lavaPlume = {x: tail.x + tail.len + gap * 0.5, phase: r() * 6.28, speed: 2.7 + r() * 0.9};
      }
      pushArcCoins(tail.x + tail.len + 6, seg.x - 4, Math.min(tail.y + (tail.slope || 0), y) - 24, 3);
      segs.push(seg);
      tail = seg;
    }
    return {pattern, segments: segs, tail, extras};
  }

  if (pattern === 'split') {
    // High-risk/high-reward upper rail + safer lower rail: player chooses to jump up or ride under!
    const entryGap = Math.round(46 + r() * 12);
    const lowY = Math.max(122, Math.min(148, prevEndY + Math.round((r() - 0.3) * 18)));
    const lowLen = Math.round(138 + r() * 34);
    const lowX = tail.x + tail.len + entryGap;
    const lowSeg = makeSegment({
      x: lowX, y: lowY, len: lowLen, biomeIdx,
      barriers: r() < 0.65 ? [{offset: Math.round(lowLen * (0.45 + r() * 0.16)), w: 12, h: 13}] : [],
    });
    const highY = Math.max(72, lowY - 40);
    const highLen = Math.round(lowLen * 0.72);
    const highSeg = makeSegment({
      x: lowX + 18, y: highY, len: highLen, biomeIdx, upper: true,
      boost: r() < 0.45,
      crumble: !!(b.crumbleRate && r() < 0.35),
    });
    pushRailCoins(highSeg, Math.min(6, Math.max(4, Math.floor(highLen / 18))), 14);
    if (r() < 0.55) {
      extras.powerups.push({
        kind: r() < 0.52 ? 'shield' : 'magnet',
        x: highSeg.x + Math.round(highLen * 0.55),
        y: highY - 18,
        got: false,
      });
    }
    segs.push(lowSeg, highSeg);
    // Landing catcher after the split so both upper and lower exits flow smoothly
    const outGap = Math.round(48 + r() * 14);
    const outSeg = makeSegment({
      x: lowX + lowLen + outGap,
      y: Math.max(96, Math.min(142, lowY - 10 + Math.round((r() - 0.5) * 18))),
      len: Math.round(86 + r() * 28),
      biomeIdx,
    });
    segs.push(outSeg);
    return {pattern, segments: segs, tail: outSeg, extras};
  }

  if (pattern === 'spring_vault') {
    // Launch pad at the end of an approach rail vaults over a dramatic wide chasm with a rainbow of coins!
    const g1 = Math.round(44 + r() * 10);
    const y1 = Math.max(98, Math.min(146, prevEndY + Math.round((r() - 0.5) * 20)));
    const len1 = Math.round(78 + r() * 22);
    const launch = makeSegment({
      x: tail.x + tail.len + g1, y: y1, len: len1, biomeIdx,
      spring: {offset: len1 - 18, w: 14, bounceAt: -9},
    });
    const vaultGap = Math.round(92 + r() * 22);
    const y2 = Math.max(82, Math.min(140, y1 - 14 + Math.round(r() * 28)));
    const land = makeSegment({
      x: launch.x + launch.len + vaultGap, y: y2, len: Math.round(92 + r() * 30), biomeIdx,
    });
    if (b.lava && r() < 0.65) {
      land.lavaPlume = {x: launch.x + launch.len + vaultGap * 0.5, phase: r() * 6.28, speed: 2.6 + r() * 0.8};
    }
    pushArcCoins(launch.x + launch.len + 6, land.x - 8, Math.min(y1, y2) - 42, 6);
    if (r() < 0.4) {
      extras.powerups.push({
        kind: r() < 0.5 ? 'magnet' : 'shield',
        x: Math.round(launch.x + launch.len + vaultGap * 0.5),
        y: Math.min(y1, y2) - 46,
        got: false,
      });
    }
    segs.push(launch, land);
    return {pattern, segments: segs, tail: land, extras};
  }

  if (pattern === 'coaster') {
    // Exhilarating downhill speed ramp followed by an uphill/air jump!
    const g1 = Math.round(44 + r() * 12);
    const y1 = Math.max(76, Math.min(104, prevEndY - 12));
    const len1 = Math.round(118 + r() * 28);
    const dropSlope = Math.round(26 + r() * 14);
    const downSeg = makeSegment({
      x: tail.x + tail.len + g1, y: y1, len: len1, slope: dropSlope, biomeIdx, boost: true,
    });
    pushRailCoins(downSeg, 5, 14);
    const g2 = Math.round(58 + r() * 18);
    const y2 = Math.max(88, Math.min(144, y1 + dropSlope - 16 + Math.round(r() * 16)));
    const len2 = Math.round(92 + r() * 26);
    const upSeg = makeSegment({
      x: downSeg.x + downSeg.len + g2, y: y2, len: len2, slope: -Math.round(12 + r() * 8), biomeIdx,
      barriers: r() < 0.45 ? [{offset: Math.round(len2 * 0.55), w: 12, h: 13}] : [],
    });
    pushArcCoins(downSeg.x + downSeg.len + 4, upSeg.x - 4, Math.min(y1 + dropSlope, y2) - 26, 4);
    segs.push(downSeg, upSeg);
    return {pattern, segments: segs, tail: upSeg, extras};
  }

  if (pattern === 'crumble_run') {
    const count = 2 + (r() < 0.5 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const gap = Math.round(44 + r() * 14);
      const y = Math.max(84, Math.min(144, (tail.y + (tail.slope || 0)) + Math.round((r() - 0.5) * 24)));
      const len = Math.round(62 + r() * 22);
      const seg = makeSegment({x: tail.x + tail.len + gap, y, len, biomeIdx, crumble: true});
      pushRailCoins(seg, 3, 15);
      segs.push(seg);
      tail = seg;
    }
    return {pattern, segments: segs, tail, extras};
  }

  if (pattern === 'bubble_hop') {
    // Double bouncy bubble river crossing!
    const yStart = prevEndY;
    const totalGap = Math.round(124 + r() * 24);
    const yEnd = Math.max(86, Math.min(142, yStart + Math.round((r() - 0.5) * 22)));
    const x0 = tail.x + tail.len;
    for (let i = 0; i < 2; i++) {
      const bx = x0 + Math.round(totalGap * (i === 0 ? 0.34 : 0.68));
      const by = Math.round((yStart + yEnd) * 0.5 - 4 + (i === 1 ? -8 : 2));
      extras.bubbles.push({x: bx, y: by, baseY: by, phase: r() * 6.28, popped: 0});
      extras.coins.push({x: bx, y: by - 22, got: false});
    }
    const land = makeSegment({x: x0 + totalGap, y: yEnd, len: Math.round(92 + r() * 28), biomeIdx});
    segs.push(land);
    return {pattern, segments: segs, tail: land, extras};
  }

  if (pattern === 'ghost_waves') {
    // Rhythmic bobbing phantom rails
    for (let i = 0; i < 2; i++) {
      const gap = Math.round(48 + r() * 14);
      const y = Math.max(88, Math.min(136, (tail.y + (tail.slope || 0)) + Math.round((r() - 0.5) * 20)));
      const len = Math.round(72 + r() * 24);
      const seg = makeSegment({
        x: tail.x + tail.len + gap, y, len, biomeIdx,
        bobAmp: Math.round(10 + r() * 6), bobPhase: i * Math.PI + r() * 1.4,
      });
      pushRailCoins(seg, 3, 20);
      segs.push(seg);
      tail = seg;
    }
    return {pattern, segments: segs, tail, extras};
  }

  // Classic single segment (reuses nextSegment for full parity)
  const seg = nextSegment(tail, biomeIdx, rng, difficulty);
  if (seg.barriers.length) {
    const bar = seg.barriers[0];
    for (let i = -1; i <= 1; i++) {
      const cx = seg.x + bar.offset + 6 + i * 15;
      extras.coins.push({x: cx, y: Math.round(railYAt(seg, cx, 0) - (i === 0 ? 36 : 26)), got: false});
    }
  } else if (seg.len > 72 && r() < 0.78) {
    pushRailCoins(seg, Math.min(4, Math.floor((seg.len - 24) / 16)), 15);
  }
  if (b.bubbles) {
    const gapLen = seg.x - (tail.x + tail.len);
    if (gapLen >= 52) {
      const gapMid = tail.x + tail.len + gapLen * 0.5;
      const midY = Math.min(tail.y + (tail.slope || 0), seg.y) - 4;
      extras.bubbles.push({x: gapMid, y: midY, baseY: midY, phase: r() * 6.28, popped: 0});
    }
  }
  segs.push(seg);
  return {pattern: 'classic', segments: segs, tail: seg, extras};
}

/** Rail Y height at world coordinate wx on segment seg at elapsed time tSec. */
export function railYAt(seg, wx, tSec = 0) {
  const frac = Math.max(0, Math.min(1, (wx - seg.x) / Math.max(1, seg.len)));
  const bob = seg.bobAmp ? Math.sin(tSec * 2.9 + seg.bobPhase) * seg.bobAmp : 0;
  return seg.y + seg.slope * frac + bob + (seg.dropped || 0);
}

/** Check whether a jumping/falling cart lands cleanly on a rail segment during this frame (prefers highest clearable rail on splits). */
export function landingRailY(prevBottom, nextBottom, cartWorldX, segments, tSec = 0) {
  let best = null;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if ((seg.dropped || 0) > 28) continue;
    if (cartWorldX + CART_W * 0.34 < seg.x || cartWorldX - CART_W * 0.34 > seg.x + seg.len) continue;
    const ry = railYAt(seg, cartWorldX, tSec);
    if (prevBottom <= ry + 8 && nextBottom >= ry - 2) {
      if (!best || ry < best.ry) best = {seg, ry};
    }
  }
  return best;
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
const SPRITE_CART_A = [
  'wwwwwwwwwwwwwwww',
  'wWWWWWWWWWWWWWWw',
  'wWddddddddddddWw',
  'wWWWWWWWWWWWWWWw',
  'wwwwwwwwwwwwwwww',
  '..kk........kk..',
  '.kKKk......kKKk.',
  '..kk........kk..',
];
const SPRITE_CART_B = [
  'wwwwwwwwwwwwwwww',
  'wWWWWWWWWWWWWWWw',
  'wWddddddddddddWw',
  'wWWWWWWWWWWWWWWw',
  'wwwwwwwwwwwwwwww',
  '..kK........kK..',
  '.kKkk......kKkk.',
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
const SPRITE_SHIELD = [
  '..cccc..',
  '.cCCCCc.',
  'cCCwwCCc',
  'cCCwwCCc',
  '.cCCCCc.',
  '..cccc..',
];
const SPRITE_MAGNET = [
  '.rr..bb.',
  '.rr..bb.',
  '.rR..bB.',
  '.rRRRRB.',
  '..rrrr..',
];

// Ultra-lightweight 3×5 pixel bitmap font — zero Canvas fillText(), zero font parsing, zero jank on coins/popups!
const PIXEL_FONT = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  '+': ['000', '010', '111', '010', '000'],
  '-': ['000', '000', '111', '000', '000'],
  'x': ['000', '101', '010', '101', '000'],
  '/': ['001', '001', '010', '100', '100'],
  '!': ['010', '010', '010', '000', '010'],
  '*': ['010', '111', '010', '101', '000'],
  'H': ['101', '101', '111', '101', '101'],
  'S': ['111', '100', '111', '001', '111'],
  'M': ['101', '111', '101', '101', '101'],
  ' ': ['00', '00', '00', '00', '00'],
};

function drawPixelText(g, str, cx, cy, col) {
  const s = String(str || '');
  if (!s) return;
  let totalW = -1;
  for (let i = 0; i < s.length; i++) {
    const gl = PIXEL_FONT[s[i]];
    totalW += (gl ? gl[0].length : 3) + 1;
  }
  const x0 = Math.round(cx - totalW * 0.5);
  const y0 = Math.round(cy - 3);
  // 1px dark outline shadow + foreground fill using only fillRect (zero font engine hit)
  for (let pass = 0; pass < 2; pass++) {
    g.fillStyle = pass === 0 ? '#090714' : col;
    const ox = pass === 0 ? 1 : 0, oy = pass === 0 ? 1 : 0;
    let curX = x0;
    for (let i = 0; i < s.length; i++) {
      const gl = PIXEL_FONT[s[i]];
      if (!gl) { curX += 4; continue; }
      for (let r = 0; r < gl.length; r++) {
        const row = gl[r];
        for (let c = 0; c < row.length; c++) {
          if (row[c] === '1') g.fillRect(curX + c + ox, y0 + r + oy, 1, 1);
        }
      }
      curX += gl[0].length + 1;
    }
  }
}

function drawMatrixOn(og, ox, oy, mat, palette, scale = 1) {
  for (let r = 0; r < mat.length; r++) {
    const row = mat[r];
    for (let c = 0; c < row.length; c++) {
      const col = palette[row[c]];
      if (!col) continue;
      og.fillStyle = col;
      og.fillRect(ox + c * scale, oy + r * scale, scale, scale);
    }
  }
}

/** Packs every minecart sprite into one single 112x32 offscreen atlas canvas (1 GPU texture instead of 12 separate canvases). */
function buildSprites(doc) {
  const atlas = doc.createElement('canvas');
  atlas.width = 112;
  atlas.height = 32;
  const og = atlas.getContext?.('2d');
  if (!og) return null;
  const pilotPal = {g: '#2b8a3e', G: '#69db7c', '1': '#11111a', p: '#ff8787'};
  const cartPal = {w: '#5c3419', W: '#b06d38', d: '#7d4923', k: '#2d3340', K: '#ced4da'};
  const paintCart = (ox, oy, mat) => {
    drawMatrixOn(og, ox + 3, oy, SPRITE_PILOT, pilotPal, 1);
    drawMatrixOn(og, ox, oy + 9, mat, cartPal, 1);
    return {x: ox, y: oy, w: 16, h: 17};
  };
  const paintCoin = (ox, oy, cw) => {
    const cx = ox + 4;
    og.fillStyle = '#e67700';
    og.fillRect(cx - Math.floor(cw / 2) - 1, oy, cw + 2, 8);
    og.fillStyle = '#ffd43b';
    og.fillRect(cx - Math.floor(cw / 2), oy + 1, cw, 6);
    og.fillStyle = '#fff9db';
    og.fillRect(cx - Math.floor(cw / 2), oy + 2, Math.max(1, cw - 2), 2);
    return {x: ox, y: oy, w: 8, h: 8};
  };
  const paintRock = (ox, oy, isIce) => {
    if (isIce) {
      og.fillStyle = '#74c0fc';
      og.fillRect(ox + 4, oy, 4, 13); og.fillRect(ox + 2, oy + 4, 8, 9); og.fillRect(ox, oy + 8, 12, 5);
      og.fillStyle = '#e7f5ff';
      og.fillRect(ox + 5, oy + 2, 2, 8);
    } else {
      og.fillStyle = '#5c6675';
      og.fillRect(ox + 1, oy + 2, 10, 11); og.fillRect(ox + 3, oy, 6, 3);
      og.fillStyle = '#8d99ae';
      og.fillRect(ox + 2, oy + 2, 4, 4);
      og.fillStyle = '#ff6b6b';
      og.fillRect(ox + 4, oy + 5, 2, 2); og.fillRect(ox + 8, oy + 8, 2, 2);
    }
    return {x: ox, y: oy, w: 12, h: 13};
  };
  const cartA = paintCart(0, 0, SPRITE_CART_A);
  const cartB = paintCart(18, 0, SPRITE_CART_B);
  drawMatrixOn(og, 36, 0, SPRITE_FRUIT, {g: '#51cf66', y: '#f08c00', Y: '#ffe066'}, 2);
  drawMatrixOn(og, 52, 0, SPRITE_GHOST, {p: '#ae3ec9', P: '#eebefa', '1': '#1a0924'}, 2);
  drawMatrixOn(og, 70, 0, SPRITE_SHIELD, {c: '#0ca678', C: '#63e6be', w: '#ffffff'}, 2);
  drawMatrixOn(og, 88, 0, SPRITE_MAGNET, {r: '#c92a2a', R: '#ff6b6b', b: '#1971c2', B: '#74c0fc'}, 2);
  return {
    atlas,
    cartA,
    cartB,
    fruit: {x: 36, y: 0, w: 14, h: 14},
    ghost: {x: 52, y: 0, w: 16, h: 12},
    shield: {x: 70, y: 0, w: 16, h: 12},
    magnet: {x: 88, y: 0, w: 16, h: 10},
    rock: paintRock(0, 18, false),
    iceSpike: paintRock(14, 18, true),
    coins: [paintCoin(28, 18, 6), paintCoin(38, 18, 4), paintCoin(48, 18, 2), paintCoin(58, 18, 4)],
  };
}

function compactInPlace(arr, keep) {
  let w = 0;
  for (let i = 0; i < arr.length; i++) {
    if (keep(arr[i])) arr[w++] = arr[i];
  }
  arr.length = w;
}

export default {
  id: 'minecart',
  name: '星轨矿车',
  icon: 'star',
  art: '🚃',
  accent: '#22c79d',
  accentLight: '#dff9ff',
  note: '像素横屏矿车',
  live: true,
  how: '短按低跃 · 长按高跳',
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
        <div class="mc-overlay" data-mc-overlay></div>
      </div>
      <button type="button" class="mc-jump-btn" data-mc-jump>跳跃</button>
    `;
    host.append(wrap);

    const stageEl = wrap.querySelector('[data-mc-stage]');
    const overlayEl = wrap.querySelector('[data-mc-overlay]');
    const c = wrap.querySelector('[data-mc-canvas]');
    const g = c.getContext?.('2d', {alpha: false}) || c.getContext?.('2d') || null;
    if (g) g.imageSmoothingEnabled = false;
    const sprites = g ? buildSprites(doc) : null;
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
    let accumSec = 0;
    let camX = 0;
    let speed = 138;
    let score = 0;
    let coinScore = 0;
    let coinStreak = 0;
    let coinStreakTimer = 0;
    let hearts = 1;
    let stageIdx = 0;
    let biomeOrder = [0, 1, 2, 3, 4];
    let stageStartX = 0;
    let checkpointPassed = false;
    let stageFruits = 0;
    let shieldSec = 0;
    let magnetSec = 0;
    let invulnSec = 0;
    let shakeSec = 0;
    let landSquash = 0;
    let boss = null;
    let bossTriggeredAt = -1;
    let lastPattern = '';
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    let cart = {y: 120, vy: 0, onGround: true, coyote: 0, buffer: 0, holding: false, wheel: 0, seg: null};
    let segments = [];
    let tailSeg = null;
    let coins = [];
    let fruits = [];
    let bubbles = [];
    let powerups = [];
    let hazards = [];
    let particles = [];
    let floats = [];
    let fruitCursorX = 340;
    let hazardTimer = 1.6;
    let hudCache = {biome: '', hearts: '', fruits: '', dist: '', score: -1};
    let hudAccum = 0;

    const currentBiomeIdx = () => biomeOrder[stageIdx % biomeOrder.length] ?? (stageIdx % BIOMES.length);
    const currentBiome = () => BIOMES[currentBiomeIdx()];

    function buildEndlessBiomeOrder() {
      const ids = [0, 1, 2, 3, 4];
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
      return ids;
    }

    function spawnParticles(x, y, col, count = 5, spread = 76) {
      if (reduced()) return;
      for (let i = 0; i < count && particles.length < 32; i++) {
        particles.push({
          x, y,
          vx: (Math.random() - 0.5) * spread - speed * 0.24,
          vy: -28 - Math.random() * 72,
          col, life: 0.26 + Math.random() * 0.2, age: 0, size: Math.random() < 0.55 ? 2 : 3,
        });
      }
    }

    function addFloat(wx, y, text, col = '#ffe066') {
      if (floats.length >= 10) floats.shift();
      floats.push({x: wx, y, text, col, age: 0, life: 0.65});
    }

    function ensureWorld() {
      const b = currentBiome();
      const stageProgress = Math.max(0, Math.min(1, (camX - stageStartX) / b.length));
      const difficulty = Math.min(1, stageIdx * 0.17 + stageProgress * 0.3);

      while (!tailSeg || tailSeg.x + tailSeg.len < camX + W + 280) {
        if (!segments.length) {
          const startSeg = makeSegment({x: camX, y: 126, len: 185, biomeIdx: currentBiomeIdx()});
          segments.push(startSeg);
          tailSeg = startSeg;
          continue;
        }
        const nextDist = tailSeg.x + tailSeg.len - stageStartX;
        let segBiome = currentBiomeIdx();
        if (nextDist > b.length && mode === 'endless') {
          segBiome = biomeOrder[(stageIdx + 1) % biomeOrder.length] ?? ((stageIdx + 1) % BIOMES.length);
        }
        const chunk = generateTrackChunk(tailSeg, segBiome, Math.random, difficulty, lastPattern);
        lastPattern = chunk.pattern;
        for (let i = 0; i < chunk.segments.length; i++) segments.push(chunk.segments[i]);
        for (let i = 0; i < chunk.extras.coins.length; i++) coins.push(chunk.extras.coins[i]);
        for (let i = 0; i < chunk.extras.bubbles.length; i++) bubbles.push(chunk.extras.bubbles[i]);
        for (let i = 0; i < chunk.extras.powerups.length; i++) powerups.push(chunk.extras.powerups[i]);

        // Place ~3 risky Star Fruits per stage (preferring upper split rails or barrier tops)
        const targetSeg = chunk.segments.find(s => s.upper) || chunk.tail;
        if (targetSeg.x + targetSeg.len * 0.5 >= fruitCursorX) {
          const fx = targetSeg.barriers.length ? targetSeg.x + targetSeg.barriers[0].offset + 6 : targetSeg.x + Math.round(targetSeg.len * 0.5);
          const fy = Math.max(24, Math.round(railYAt(targetSeg, fx, 0) - (targetSeg.upper ? 20 : targetSeg.barriers.length ? 46 : 40)));
          fruits.push({x: fx, y: fy, got: false, stage: segBiome});
          fruitCursorX = fx + Math.round(b.length / 3.4);
        }
        tailSeg = chunk.tail;
      }

      const cut = camX - 140;
      if (segments.length > 4 && segments[0].x + segments[0].len < cut) {
        compactInPlace(segments, s => s.x + s.len >= cut || s === tailSeg);
      }
      compactInPlace(coins, item => !item.got && item.x > cut);
      compactInPlace(fruits, item => !item.got && item.x > cut);
      compactInPlace(powerups, item => !item.got && item.x > cut);
      compactInPlace(bubbles, item => item.x > cut);
      compactInPlace(hazards, h => h.x > cut && h.y < H + 30);
    }

    function syncHud(force = false) {
      const b = currentBiome();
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

    function renderOverlay() {
      if (phase === 'playing') {
        overlayEl.hidden = true;
        overlayEl.innerHTML = '';
        return;
      }
      if (phase === 'ready') {
        overlayEl.innerHTML = `<div class="mc-card"><strong>星轨矿车</strong><div class="mc-card-actions"><button type="button" class="mc-card-btn mc-card-primary" data-mc-start>开始游戏</button>${landscape ? '<button type="button" class="mc-card-btn" data-mc-land-exit>退出横屏</button>' : ''}</div></div>`;
        overlayEl.hidden = false;
        return;
      }
      const {record = false, winFlag = false} = lastEnd || {};
      const title = record ? '新纪录！' : winFlag ? '通关！' : '翻车了';
      overlayEl.innerHTML = `<div class="mc-card"><strong>${title}</strong><p class="mc-card-score">${score} 分 · ${Math.floor(camX / 10)}m</p><div class="mc-card-actions"><button type="button" class="mc-card-btn mc-card-primary" data-mc-replay>再来一局</button>${landscape ? '<button type="button" class="mc-card-btn" data-mc-land-exit>退出横屏</button>' : ''}</div></div>`;
      overlayEl.hidden = false;
    }

    function finishGame(winFlag = false, reason = '') {
      if (phase === 'over') return;
      phase = 'over'; api.running?.(false);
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
      const b = currentBiome();
      camX = startX;
      speed = b.baseSpeed;
      segments = [];
      tailSeg = null;
      lastPattern = '';
      coins = [];
      fruits = [];
      bubbles = [];
      powerups = [];
      hazards = [];
      particles = [];
      floats = [];
      boss = null;
      landSquash = 0;
      fruitCursorX = startX + 260;
      hazardTimer = 1.5;
      ensureWorld();
      cart = {y: segments[0].y - CART_H, vy: 0, onGround: true, coyote: 0, buffer: 0, holding: false, wheel: 0, seg: segments[0]};
    }

    function respawnOrLose(reason) {
      if (invulnSec > 0) return;
      api.sound?.('hurt');
      shakeSec = 0.28;
      coinStreak = 0;
      coinStreakTimer = 0;
      hearts -= 1;
      syncHud(true);
      if (hearts <= 0) {
        finishGame(false, reason);
        return;
      }
      const b = currentBiome();
      const rewindX = mode === 'story' && checkpointPassed ? stageStartX + Math.round(b.length * 0.5) : stageStartX;
      stageFruits = Math.min(stageFruits, checkpointPassed ? 1 : 0);
      shieldSec = 0;
      magnetSec = 0;
      buildFreshStageFrom(rewindX);
      invulnSec = 1.1;
      syncHud(true);
    }

    function doJump(vel = JUMP_VEL) {
      cart.vy = vel;
      cart.onGround = false;
      cart.coyote = 0;
      cart.buffer = 0;
      cart.seg = null;
      api.sound?.('jump');
      spawnParticles(camX + CART_X, cart.y + CART_H, '#fff3bf', 4, 56);
    }

    function pressJump() {
      if (phase !== 'playing') return;
      cart.holding = true;
      cart.buffer = BUFFER_MS;
      if (!landscape) jumpBtn.classList.add('mc-down');
      if (cart.onGround || cart.coyote > 0) doJump();
    }

    function releaseJump() {
      cart.holding = false;
      if (!landscape) jumpBtn.classList.remove('mc-down');
      if (cart.vy < -118) cart.vy *= 0.62;
    }

    function advanceBiomeIfNeeded() {
      const b = currentBiome();
      const distInStage = camX - stageStartX;
      if (mode === 'story' && !checkpointPassed && distInStage >= b.length * 0.5) {
        checkpointPassed = true;
        api.sound?.('flag');
      }
      if (distInStage < b.length) return;
      stageStartX = camX;
      stageIdx += 1;
      checkpointPassed = false;
      stageFruits = 0;
      if (mode === 'story' && stageIdx >= BIOMES.length) {
        score += 1000;
        api.score(score);
        finishGame(true, `通关 5 关 · ${score} 分`);
        return;
      }
      if (mode === 'endless' && stageIdx % biomeOrder.length === 0) {
        const lastB = biomeOrder[biomeOrder.length - 1];
        biomeOrder = buildEndlessBiomeOrder();
        if (biomeOrder[0] === lastB) [biomeOrder[0], biomeOrder[1]] = [biomeOrder[1], biomeOrder[0]];
      }
      api.sound?.('match');
      syncHud(true);
    }

    function stepPhysics(dt) {
      tSec += dt;
      const dtMs = dt * 1000;
      if (shakeSec > 0) shakeSec = Math.max(0, shakeSec - dt);
      if (landSquash > 0) landSquash = Math.max(0, landSquash - dt * 5.2);
      if (invulnSec > 0) invulnSec = Math.max(0, invulnSec - dt);
      if (shieldSec > 0) shieldSec = Math.max(0, shieldSec - dt);
      if (magnetSec > 0) magnetSec = Math.max(0, magnetSec - dt);
      if (coinStreakTimer > 0) {
        coinStreakTimer = Math.max(0, coinStreakTimer - dt);
        if (coinStreakTimer === 0) coinStreak = 0;
      }

      const b = currentBiome();
      const slopeBoost = cart.onGround && cart.seg && cart.seg.slope > 6 ? (b.steepSlope ? 42 : 26) : 0;
      const endlessRamp = mode === 'endless' ? Math.min(54, camX * 0.008) : 0;
      const targetSpeed = Math.min(256, (b.baseSpeed + endlessRamp + slopeBoost) * (shieldSec > 0 ? 1.1 : 1));
      speed += (targetSpeed - speed) * Math.min(1, dt * (b.steepSlope ? 2.5 : 4.2));

      camX += speed * dt;
      const worldX = camX + CART_X;

      // Update crumbling tracks
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (seg.crumble && seg.crumbleAt >= 0) {
          if (tSec - seg.crumbleAt > 0.26) seg.dropped = Math.min(90, seg.dropped + 220 * dt);
        }
      }

      // Trigger & update Rail Boss Drone (near 72% of each stage or every 1500 units in endless)
      const distInStage = camX - stageStartX;
      const bossKey = mode === 'story' ? stageIdx : Math.floor(camX / 1500);
      const shouldSpawnBoss = !boss && (
        (mode === 'story' && distInStage >= b.length * 0.72 && bossTriggeredAt !== bossKey) ||
        (mode === 'endless' && camX >= 1400 && bossTriggeredAt !== bossKey)
      );
      if (shouldSpawnBoss) {
        bossTriggeredAt = bossKey;
        boss = createRailBoss(stageIdx);
        api.sound?.('bossWarn');
      }
      if (boss && boss.active) {
        if (boss.hitFlash > 0) boss.hitFlash = Math.max(0, boss.hitFlash - dt);
        const desiredY = Math.max(30, Math.min(96, cart.y - 24));
        boss.y += (desiredY - boss.y) * Math.min(1, dt * 3.5);
        boss.timer -= dt;
        if (boss.state === 'enter') {
          boss.sx += (W - 42 - boss.sx) * Math.min(1, dt * 4.5);
          if (boss.timer <= 0) {
            boss.state = 'aim';
            boss.timer = 0.82;
            boss.aimY = Math.max(46, Math.min(H - 32, cart.y + 4));
            api.sound?.('tick', {pan: 0.55});
          }
        } else if (boss.state === 'aim') {
          if (boss.timer <= 0) {
            hazards.push({kind: 'bossOrb', x: camX + boss.sx - 10, y: boss.aimY, vx: -(speed * 0.62 + 74), vy: 0});
            api.sound?.('shoot', {pan: 0.6});
            boss.shotsLeft -= 1;
            boss.state = 'cool';
            boss.timer = 1.05;
          }
        } else if (boss.state === 'cool') {
          if (boss.shotsLeft <= 0 && boss.timer <= 0.3) {
            // Survived all boss volleys -> drone overloads & explodes for +150!
            const bx = camX + boss.sx, by = boss.y;
            coinScore += 150;
            api.sound?.('bossDown', {pan: 0.4});
            if (!reduced()) shakeSec = Math.max(shakeSec, 0.24);
            spawnParticles(bx, by, '#ffd43b', 14, 110);
            addFloat(bx - 16, by - 6, '+150', '#ffd43b');
            boss = null;
          } else if (boss.timer <= 0) {
            boss.state = 'aim';
            boss.timer = 0.82;
            boss.aimY = Math.max(46, Math.min(H - 32, cart.y + 4));
            api.sound?.('tick', {pan: 0.55});
          }
        }
      }

      // Spawn active biome hazards (Whale water orbs & Phantom ghosts)
      hazardTimer -= dt;
      if (hazardTimer <= 0) {
        if (b.orbs) {
          hazards.push({kind: 'orb', x: camX + W + 16, y: 52 + Math.random() * 28, vx: -(speed * 0.34 + 22), vy: -60 - Math.random() * 24});
          hazardTimer = 1.7 + Math.random() * 0.9;
        } else if (b.ghosts) {
          const baseY = 78 + Math.random() * 52;
          hazards.push({kind: 'ghost', x: camX + W + 18, y: baseY, baseY, vx: -(speed * 0.27 + 36), phase: Math.random() * 6.28});
          hazardTimer = 1.6 + Math.random() * 0.9;
        } else {
          hazardTimer = 1.2;
        }
      }

      if (cart.coyote > 0) cart.coyote = Math.max(0, cart.coyote - dtMs);
      if (cart.buffer > 0) cart.buffer = Math.max(0, cart.buffer - dtMs);

      const prevBottom = cart.y + CART_H;
      if (cart.onGround) {
        let onSeg = null;
        if (cart.seg && (cart.seg.dropped || 0) <= 24 && worldX + CART_W * 0.34 >= cart.seg.x && worldX - CART_W * 0.34 <= cart.seg.x + cart.seg.len) {
          onSeg = cart.seg;
        } else {
          let bestDist = 999;
          for (let i = 0; i < segments.length; i++) {
            const s = segments[i];
            if ((s.dropped || 0) > 24) continue;
            if (worldX + CART_W * 0.34 < s.x || worldX - CART_W * 0.34 > s.x + s.len) continue;
            const ry = railYAt(s, worldX, tSec);
            const dist = Math.abs(prevBottom - ry);
            if (dist < 14 && dist < bestDist) { bestDist = dist; onSeg = s; }
          }
        }
        if (onSeg) {
          cart.seg = onSeg;
          if (onSeg.crumble && onSeg.crumbleAt < 0) onSeg.crumbleAt = tSec;
          cart.y = railYAt(onSeg, worldX, tSec) - CART_H;
          cart.vy = 0;
          cart.wheel += speed * dt * 0.42;
          if (Math.random() < 0.22) {
            particles.push({x: worldX - 6, y: cart.y + CART_H - 1, vx: -speed * 0.56 - Math.random() * 24, vy: -12 - Math.random() * 24, col: onSeg.crumble ? '#ffa94d' : shieldSec > 0 ? '#ffe066' : b.accent, life: 0.2, age: 0, size: 2});
          }
          if (onSeg.boost) {
            if (speed < 210) api.sound?.('boost');
            speed = Math.min(272, speed + 85 * dt);
          }
          // Spring launch pad!
          if (onSeg.spring) {
            const spX = onSeg.x + onSeg.spring.offset;
            if (worldX + 6 >= spX && worldX - 6 <= spX + onSeg.spring.w && tSec - onSeg.spring.bounceAt > 0.35) {
              onSeg.spring.bounceAt = tSec;
              cart.vy = JUMP_VEL * 1.18;
              cart.onGround = false;
              cart.coyote = 0;
              cart.buffer = 0;
              cart.seg = null;
              speed = Math.min(265, speed + 24);
              api.sound?.('spring');
              spawnParticles(spX + 7, cart.y + CART_H, '#ff8787', 7, 85);
              addFloat(spX + 7, cart.y - 6, '+15', '#ffa8a8');
              coinScore += 15;
            }
          }
          if (cart.onGround && cart.buffer > 0) doJump();
        } else {
          cart.onGround = false;
          cart.coyote = COYOTE_MS;
          cart.seg = null;
        }
      } else {
        let grav;
        if (Math.abs(cart.vy) < 38) grav = APEX_GRAVITY;
        else if (cart.vy < 0) grav = cart.holding ? HOLD_GRAVITY : RELEASE_GRAVITY;
        else grav = GRAVITY;
        cart.vy = Math.min(415, cart.vy + grav * dt);
        cart.y += cart.vy * dt;
        const nextBottom = cart.y + CART_H;
        if (cart.vy >= 0) {
          const hit = landingRailY(prevBottom, nextBottom, worldX, segments, tSec);
          if (hit) {
            cart.y = hit.ry - CART_H;
            cart.vy = 0;
            cart.onGround = true;
            cart.seg = hit.seg;
            landSquash = 1;
            if (hit.seg.crumble && hit.seg.crumbleAt < 0) hit.seg.crumbleAt = tSec;
            spawnParticles(worldX, hit.ry, '#ffd8a8', 5, 58);
            api.sound?.('step', {pan: -0.25});
            if (cart.buffer > 0) doJump();
          }
        }
      }

      // Check bouncy bubbles (squared distance)
      const cartMidY = cart.y + CART_H * 0.55;
      for (let i = 0; i < bubbles.length; i++) {
        const bub = bubbles[i];
        if (bub.popped > 0) { bub.popped = Math.max(0, bub.popped - dt); continue; }
        bub.y = bub.baseY + Math.sin(tSec * 3.4 + bub.phase) * 10;
        const dx = worldX - bub.x, dy = cartMidY - bub.y;
        if (dx * dx + dy * dy < 256) {
          cart.vy = JUMP_VEL * 0.98;
          cart.onGround = false;
          cart.coyote = 0;
          bub.popped = 0.95;
          api.sound?.('pop');
          spawnParticles(bub.x, bub.y, '#99e9f2', 6, 70);
        }
      }

      // Check rail barriers & lava plumes
      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        if (phase === 'playing' && seg.barriers.length) {
          for (let i = seg.barriers.length - 1; i >= 0; i--) {
            const bar = seg.barriers[i];
            const bx = seg.x + bar.offset;
            const by = railYAt(seg, bx + bar.w * 0.5, tSec) - bar.h;
            if (worldX + 5.5 > bx && worldX - 5.5 < bx + bar.w && cart.y + CART_H > by + 2.5 && cart.y < by + bar.h) {
              if (shieldSec > 0) {
                seg.barriers.splice(i, 1);
                api.sound?.('brick');
                spawnParticles(bx + 6, by + 6, '#ffe066', 8, 92);
                addFloat(bx, by - 4, '+30', '#ffe066');
                coinScore += 30;
              } else {
                respawnOrLose(b.id === 'ice' ? '撞上了寒冰尖刺！' : '撞上了矿道碎石障！');
                return;
              }
            }
          }
        }
        if (phase === 'playing' && seg.lavaPlume) {
          const p = seg.lavaPlume;
          const lift = Math.max(0, Math.sin(tSec * p.speed + p.phase));
          if (lift > 0.18) {
            const py = H - 10 - lift * 94;
            const dx = worldX - p.x, dy = (cart.y + CART_H * 0.5) - py;
            if (dx * dx + dy * dy < 132) {
              if (shieldSec > 0) {
                spawnParticles(p.x, py, '#ffe066', 6, 84);
              } else {
                respawnOrLose('被炽热熔岩喷柱击中！');
                return;
              }
            }
          }
        }
      }

      // Update & collide flying hazards
      for (let i = hazards.length - 1; i >= 0; i--) {
        const h = hazards[i];
        h.x += h.vx * dt;
        if (h.kind === 'orb') {
          h.vy += 175 * dt;
          h.y += h.vy * dt;
        } else if (h.kind === 'bossOrb') {
          // Straight laser plasma bolt from the rail boss drone
        } else {
          h.y = h.baseY + Math.sin(tSec * 4.5 + h.phase) * 14;
        }
        const dx = worldX - h.x, dy = (cart.y + CART_H * 0.4) - h.y;
        if (phase === 'playing' && dx * dx + dy * dy < 132) {
          if (shieldSec > 0) {
            hazards.splice(i, 1);
            api.sound?.('brick');
            spawnParticles(h.x, h.y, '#ffe066', 7, 82);
            coinScore += h.kind === 'bossOrb' ? 50 : 25;
            addFloat(h.x, h.y - 6, h.kind === 'bossOrb' ? '+50' : '+25', '#ffe066');
            if (h.kind === 'bossOrb' && boss && boss.active) {
              boss.hitFlash = 0.28;
              boss.shotsLeft = Math.max(0, boss.shotsLeft - 1);
            }
          } else {
            respawnOrLose(h.kind === 'bossOrb' ? '被守卫机等离子弹击中！' : h.kind === 'orb' ? '被暗河水弹击中！' : '撞上了幽灵火球！');
            return;
          }
        }
      }

      // Fell into abyss / lava
      if (phase === 'playing' && cart.y > H + 12) {
        respawnOrLose(b.lava ? '掉进了炽热熔岩！' : '矿车脱轨掉进深渊！');
        return;
      }

      // Collect powerups (Shield & Magnet)
      const cartY = cart.y + CART_H * 0.4;
      for (let i = 0; i < powerups.length; i++) {
        const pw = powerups[i];
        if (pw.got) continue;
        const dx = worldX - pw.x, dy = cartY - pw.y;
        if (dx * dx + dy * dy < 256) {
          pw.got = true;
          coinScore += 35;
          api.sound?.('shield');
          if (pw.kind === 'shield') {
            shieldSec = Math.max(shieldSec, 5.0);
            spawnParticles(pw.x, pw.y, '#63e6be', 8, 86);
            addFloat(pw.x, pw.y - 8, 'S+5', '#63e6be');
          } else {
            magnetSec = Math.max(magnetSec, 6.0);
            spawnParticles(pw.x, pw.y, '#74c0fc', 8, 86);
            addFloat(pw.x, pw.y - 8, 'M+6', '#74c0fc');
          }
        }
      }

      // Collect coins (with Magnet pull + rising combo pitch + zero-fillText pixel popups!)
      for (let i = 0; i < coins.length; i++) {
        const coin = coins[i];
        if (coin.got) continue;
        let dx = worldX - coin.x, dy = cartY - coin.y;
        const d2 = dx * dx + dy * dy;
        if (magnetSec > 0 && d2 < 5625 && d2 > 4) {
          const d = Math.sqrt(d2);
          const pull = Math.min(d, 260 * dt);
          coin.x += (dx / d) * pull;
          coin.y += (dy / d) * pull;
          dx = worldX - coin.x; dy = cartY - coin.y;
        }
        if (dx * dx + dy * dy < 210) {
          coin.got = true;
          coinStreak = coinStreakTimer > 0 ? coinStreak + 1 : 1;
          coinStreakTimer = 1.25;
          const bonus = coinStreak >= 6 ? 20 : coinStreak >= 3 ? 15 : 10;
          coinScore += bonus;
          api.sound?.('coin', {combo: coinStreak - 1});
          spawnParticles(coin.x, coin.y, '#ffd43b', 3, 44);
          addFloat(coin.x, coin.y - 6, `+${bonus}`, coinStreak >= 3 ? '#fff3bf' : '#ffd43b');
        }
      }

      // Collect Star Fruits
      for (let i = 0; i < fruits.length; i++) {
        const fr = fruits[i];
        if (fr.got) continue;
        const dx = worldX - fr.x, dy = cartY - fr.y;
        if (dx * dx + dy * dy < 240) {
          fr.got = true;
          coinScore += 60;
          stageFruits += 1;
          api.sound?.('star');
          spawnParticles(fr.x, fr.y, '#ffe066', 9, 90);
          if (stageFruits === 3) {
            hearts = Math.min(5, hearts + 1);
            shieldSec = Math.max(shieldSec, 3.0);
            addFloat(fr.x, fr.y - 10, 'H+1', '#63e6be');
          } else {
            addFloat(fr.x, fr.y - 8, `*${stageFruits}/3`, '#ffe066');
          }
          syncHud(true);
        }
      }

      // Compact particles & floats in-place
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
        f.y -= 28 * dt; f.age += dt;
        if (f.age < f.life) floats[fw++] = f;
      }
      floats.length = fw;
    }

    const tick = loop(win, dtMs => {
      // Fixed-timestep accumulator: guarantees identical jump arcs on 60Hz, 90Hz, 120Hz & after any frame hiccup!
      const clamped = Math.min(0.05, dtMs / 1000);
      accumSec += clamped;
      let steps = 0;
      while (accumSec >= FIXED_DT && steps < 6 && phase === 'playing') {
        stepPhysics(FIXED_DT);
        accumSec -= FIXED_DT;
        steps += 1;
      }
      if (phase !== 'playing') return;

      ensureWorld();
      score = Math.floor(camX / 4) + coinScore;
      hudAccum += clamped;
      if (hudAccum >= 0.24) {
        hudAccum = 0;
        if (score !== hudCache.score) { hudCache.score = score; api.score(score); }
        syncHud();
      }
      advanceBiomeIfNeeded();
      if (phase === 'playing') draw();
    });

    // One single repeating parallax atlas (top half: far cavern, bottom half: mid pillars). Reused across biome switches!
    let cavern;
    const parallaxCanvas = doc.createElement('canvas');
    parallaxCanvas.width = W + 128;
    parallaxCanvas.height = H * 2;
    function layers(b) {
      if (cavern?.biome === b) return cavern;
      const a = parallaxCanvas.getContext?.('2d');
      if (!a) return cavern = {sheet: parallaxCanvas, biome: b};
      a.clearRect(0, 0, parallaxCanvas.width, parallaxCanvas.height);
      a.fillStyle = b.sky0; a.fillRect(0, 0, W + 128, H);
      a.fillStyle = b.sky1;
      for (let j = 0; j < H; j += 6) {
        a.globalAlpha = Math.min(1, j / 105);
        a.fillRect(0, j, W + 128, 6);
      }
      a.globalAlpha = 1;
      for (let x = 0; x < W + 128; x += 64) {
        a.fillStyle = b.far;
        a.fillRect(x, 0, 26, 20); a.fillRect(x + 6, 20, 14, 12); a.fillRect(x + 10, 32, 6, 8);
        a.fillRect(x + 36, 0, 18, 14); a.fillRect(x + 41, 14, 8, 8);
        a.fillRect(x, H - 36, 44, 36); a.fillRect(x + 8, H - 46, 28, 12);
        a.fillStyle = b.accent; a.globalAlpha = .42;
        a.fillRect(x + 11, 28, 2, 9); a.fillRect(x + 44, 18, 2, 3);
        a.globalAlpha = 1;
      }
      for (let x = 12; x < W + 96; x += 96) {
        a.fillStyle = b.mid; a.fillRect(x, H, 8, H); a.fillRect(x - 4, H + 16, 16, 4);
        a.fillRect(x + 3, H + 20, 2, 26);
        a.fillStyle = b.accent; a.globalAlpha = .18; a.fillRect(x - 3, H + 43, 14, 13);
        a.globalAlpha = 1; a.fillRect(x + 1, H + 46, 6, 7); a.fillStyle = '#fff3cb'; a.fillRect(x + 2, H + 47, 2, 4);
      }
      return cavern = {sheet: parallaxCanvas, biome: b};
    }

    function drawSpr(spr, dx, dy) {
      if (spr && sprites?.atlas) g.drawImage(sprites.atlas, spr.x, spr.y, spr.w, spr.h, dx, dy, spr.w, spr.h);
    }

    function draw() {
      if (!g) return;
      const b = currentBiome();
      g.save();
      if (shakeSec > 0 && !reduced()) g.translate(Math.round((Math.random() - 0.5) * 4), Math.round((Math.random() - 0.5) * 4));

      const {sheet} = layers(b);
      const farOff = ((Math.floor(camX * .22) % 128) + 128) % 128;
      g.drawImage(sheet, farOff, 0, W, H, 0, 0, W, H);

      // Ambient biome particles (stars / snow / embers)
      g.fillStyle = b.lava ? '#ffa94d' : b.id === 'ice' ? '#e7f5ff' : b.accent;
      for (let i = 0; i < 16; i++) {
        const sx = ((i * 59 - Math.floor(camX * 0.14)) % W + W) % W;
        const driftY = b.id === 'ice' ? Math.floor(tSec * 14) : b.lava ? -Math.floor(tSec * 18) : 0;
        const sy = (((14 + i * 29 + driftY) % 86) + 86) % 86;
        const blink = ((Math.floor(tSec * 4) + i) % 5) === 0 ? 2 : 1;
        g.globalAlpha = 0.4 + (i % 3) * 0.18;
        g.fillRect(sx, sy, blink, blink);
      }
      g.globalAlpha = 1;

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

      const midOff = ((Math.floor(camX * .45) % 96) + 96) % 96;
      g.drawImage(sheet, midOff, H, W, H, 0, 0, W, H);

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

      // Draw rails, springs, barriers & lava plumes
      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        const sx = Math.round(seg.x - camX);
        if (sx <= W + 16 && sx + seg.len >= -16) {
          const sb = BIOMES[seg.biomeIdx % BIOMES.length];
          const shake = seg.crumble && seg.crumbleAt >= 0 && seg.dropped === 0 ? Math.round(Math.sin(tSec * 55) * 1.5) : 0;
          if (!seg.crumble && !seg.upper) {
            g.fillStyle = sb.wood;
            for (let px = 8; px < seg.len - 6; px += 28) {
              const py = Math.round(railYAt(seg, seg.x + px, tSec));
              g.fillRect(sx + px, py + 4, 4, H - py);
            }
          }
          const railCol = seg.crumble ? '#ffa94d' : seg.boost ? '#ffd43b' : seg.upper ? '#96f2d7' : sb.rail;
          const woodCol = seg.crumble ? '#b35c1e' : seg.upper ? '#2b6cb0' : sb.wood;
          const tieCol = seg.crumble ? '#3b1808' : '#251a18';
          if (seg.slope === 0) {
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
          // Boost chevrons
          if (seg.boost) {
            const phaseShift = Math.floor(tSec * 24) % 14;
            g.fillStyle = '#fff9db';
            for (let bx = 8 + phaseShift; bx < seg.len - 8; bx += 14) {
              const by = Math.round(railYAt(seg, seg.x + bx, tSec));
              g.fillRect(sx + bx, by - 1, 3, 2);
            }
          }
          // Spring launch pad
          if (seg.spring) {
            const spX = Math.round(seg.x + seg.spring.offset - camX);
            const spY = Math.round(railYAt(seg, seg.x + seg.spring.offset + 7, tSec));
            const popped = tSec - seg.spring.bounceAt < 0.22;
            const sh = popped ? 8 : 5;
            g.fillStyle = '#ced4da';
            g.fillRect(spX + 3, spY - sh + 2, 8, sh - 2);
            g.fillStyle = '#ff6b6b';
            g.fillRect(spX, spY - sh, 14, 3);
            g.fillStyle = '#fff5f5';
            g.fillRect(spX + 2, spY - sh, 10, 1);
          }
          // Barriers (pre-baked sprites!)
          for (let bi = 0; bi < seg.barriers.length; bi++) {
            const bar = seg.barriers[bi];
            const bx = Math.round(seg.x + bar.offset - camX);
            const by = Math.round(railYAt(seg, seg.x + bar.offset + 6, tSec) - bar.h);
            drawSpr(sb.id === 'ice' ? sprites?.iceSpike : sprites?.rock, bx, by);
          }
        }
        // Lava plume leaping out of gap (with surface bubble warning right before eruption)
        if (seg.lavaPlume) {
          const p = seg.lavaPlume;
          const px = Math.round(p.x - camX);
          if (px > -16 && px < W + 16) {
            const rawSin = Math.sin(tSec * p.speed + p.phase);
            if (rawSin > 0.08) {
              const py = Math.round(H - 10 - rawSin * 94);
              g.fillStyle = '#e8590c';
              g.fillRect(px - 3, py + 4, 6, H - py);
              g.fillStyle = '#ffd43b';
              g.fillRect(px - 5, py - 4, 10, 10);
              g.fillStyle = '#fff9db';
              g.fillRect(px - 2, py - 2, 4, 4);
            } else if (rawSin > -0.35) {
              g.fillStyle = '#ffe066';
              g.fillRect(px - 4, H - 15, 8, 2);
            }
          }
        }
      }

      // Bouncy bubbles
      for (let i = 0; i < bubbles.length; i++) {
        const bub = bubbles[i];
        if (bub.popped > 0) continue;
        const bx = Math.round(bub.x - camX), by = Math.round(bub.y);
        if (bx < -12 || bx > W + 12) continue;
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

      // Flying hazards
      for (let i = 0; i < hazards.length; i++) {
        const h = hazards[i];
        const hx = Math.round(h.x - camX), hy = Math.round(h.y);
        if (hx < -16 || hx > W + 16) continue;
        if (h.kind === 'bossOrb') {
          g.fillStyle = '#ff4d6d'; g.fillRect(hx - 7, hy - 4, 14, 8);
          g.fillStyle = '#ffd43b'; g.fillRect(hx - 5, hy - 2, 10, 4);
          g.fillStyle = '#ffffff'; g.fillRect(hx - 3, hy - 1, 6, 2);
        } else if (h.kind === 'orb') {
          g.fillStyle = '#ff6b6b'; g.fillRect(hx - 6, hy - 6, 12, 12);
          g.fillStyle = '#ffa8a8'; g.fillRect(hx - 4, hy - 4, 8, 8);
          g.fillStyle = '#fff5f5'; g.fillRect(hx - 3, hy - 3, 3, 2);
        } else if (sprites?.ghost) {
          drawSpr(sprites.ghost, hx - 8, hy - 6);
        }
      }

      // Coins (single pre-baked sprite drawImage per coin!)
      const coinSpr = sprites?.coins?.[Math.floor(tSec * 8) % 4];
      for (let i = 0; i < coins.length; i++) {
        const coin = coins[i];
        const cx = Math.round(coin.x - camX), cy = Math.round(coin.y);
        if (cx < -10 || cx > W + 10) continue;
        drawSpr(coinSpr, cx - 4, cy - 4);
      }

      // Powerups (Shield / Magnet)
      for (let i = 0; i < powerups.length; i++) {
        const pw = powerups[i];
        const px = Math.round(pw.x - camX) - 7, py = Math.round(pw.y + Math.sin(tSec * 6 + pw.x) * 2) - 6;
        if (px < -16 || px > W + 16) continue;
        drawSpr(pw.kind === 'shield' ? sprites?.shield : sprites?.magnet, px, py);
      }

      // Star Fruits
      for (let i = 0; i < fruits.length; i++) {
        const fr = fruits[i];
        const fx = Math.round(fr.x - camX) - 7, fy = Math.round(fr.y + Math.sin(tSec * 5 + fr.x) * 2) - 7;
        if (fx < -16 || fx > W + 16) continue;
        drawSpr(sprites?.fruit, fx, fy);
      }

      // Rail Boss Drone (pure pixel-art rects, zero fillText!)
      if (boss && boss.active) {
        const bx = Math.round(boss.sx), by = Math.round(boss.y + Math.sin(tSec * 7) * 3);
        // Telegraph aim beam during 'aim'
        if (boss.state === 'aim') {
          const blink = Math.floor(tSec * 22) % 2 === 0;
          g.fillStyle = blink ? 'rgba(255,77,109,0.58)' : 'rgba(255,212,59,0.28)';
          g.fillRect(0, Math.round(boss.aimY) - 1, bx - 10, 2);
          g.fillStyle = '#ff4d6d';
          g.fillRect(CART_X - 4, Math.round(boss.aimY) - 4, 8, 2);
          g.fillRect(CART_X - 4, Math.round(boss.aimY) + 2, 8, 2);
        }
        // Drone hull
        g.fillStyle = boss.hitFlash > 0 ? '#ffffff' : '#3b2458';
        g.fillRect(bx - 12, by - 9, 24, 16);
        g.fillStyle = boss.hitFlash > 0 ? '#fff3bf' : '#7048e8';
        g.fillRect(bx - 10, by - 7, 20, 12);
        g.fillStyle = '#ff4d6d';
        g.fillRect(bx - 8, by - 3, 6, 5);
        g.fillStyle = '#ffd43b';
        g.fillRect(bx - 6, by - 2, 2, 2);
        // Thruster flame
        g.fillStyle = (Math.floor(tSec * 18) % 2) ? '#ff922b' : '#ffe066';
        g.fillRect(bx - 5, by + 7, 10, 3);
        // Remaining volley pips above drone
        for (let p = 0; p < boss.maxShots; p++) {
          g.fillStyle = p < boss.shotsLeft ? '#ff6b6b' : '#2c223d';
          g.fillRect(bx - 10 + p * 6, by - 14, 4, 3);
        }
      }

      // Pilot + Minecart (1 drawImage instead of 140+ fillRects!)
      if (invulnSec <= 0 || Math.floor(tSec * 16) % 2 === 0) {
        const cx = CART_X - 8, cy = Math.round(cart.y);
        const hopBob = cart.onGround ? (Math.floor(cart.wheel) % 2) : 0;
        const sqY = landSquash > 0.15 && !reduced() ? 2 : 0;
        if (shieldSec > 0 || magnetSec > 0) {
          g.strokeStyle = shieldSec > 0 ? (Math.floor(tSec * 12) % 2 ? '#ffe066' : '#63e6be') : '#74c0fc';
          g.lineWidth = 1.5;
          g.strokeRect(cx - 4, cy - 10, 24, 24);
        }
        drawSpr((Math.floor(cart.wheel) % 2 === 0) ? sprites?.cartA : sprites?.cartB, cx, cy - 8 + hopBob + sqY);
      }

      // Fast foreground parallax silhouette arches for depth (skipped in lightMotion)
      if (!reduced()) {
        const fgSpan = 192;
        const fgOff = ((Math.floor(camX * 1.48) % fgSpan) + fgSpan) % fgSpan;
        g.fillStyle = 'rgba(7,5,16,0.34)';
        for (let fx = -fgOff; fx < W + fgSpan; fx += fgSpan) {
          g.fillRect(fx, 0, 14, 24);
          g.fillRect(fx - 4, 0, 22, 8);
          g.fillRect(fx + 2, H - 14, 10, 14);
        }
      }

      // Particles
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        g.globalAlpha = Math.max(0, 1 - p.age / p.life);
        g.fillStyle = p.col;
        g.fillRect(Math.round(p.x - camX), Math.round(p.y), p.size, p.size);
      }
      g.globalAlpha = 1;

      // Pixel bitmap floating score popups (ZERO fillText, ZERO font switches!)
      for (let i = 0; i < floats.length; i++) {
        const f = floats[i];
        g.globalAlpha = Math.max(0, 1 - f.age / f.life);
        drawPixelText(g, f.text, f.x - camX, f.y, f.col);
      }
      g.globalAlpha = 1;

      g.restore();
    }

    function syncLandscapeBounds() {
      if (!landscape) {
        stageEl.style.removeProperty('--mc-sw');
        stageEl.style.removeProperty('--mc-sh');
        return;
      }
      const box = stageEl.closest?.('.screen');
      const sw = box?.clientWidth || win.innerWidth || 0;
      const sh = box?.clientHeight || win.innerHeight || 0;
      if (sw > 0 && sh > 0) {
        stageEl.style.setProperty('--mc-sw', `${Math.round(sw)}px`);
        stageEl.style.setProperty('--mc-sh', `${Math.round(sh)}px`);
      }
    }

    function setLandscape(on) {
      landscape = !!on;
      syncLandscapeBounds();
      stageEl.classList.toggle('mc-landscape', landscape);
      orientBtn.setAttribute('aria-pressed', String(landscape));
      orientBtn.querySelector('span').textContent = landscape ? '退出横屏' : '横屏掌机';
      if (phase !== 'playing') renderOverlay();
    }
    const onResize = () => { if (landscape) syncLandscapeBounds(); };
    win.addEventListener?.('resize', onResize);

    function prepare({autoStart = false} = {}) {
      tick.stop();
      api.hideOver?.();
      lastEnd = null;
      tSec = 0;
      accumSec = 0;
      score = 0;
      coinScore = 0;
      coinStreak = 0;
      coinStreakTimer = 0;
      hearts = mode === 'story' ? 3 : 1;
      stageIdx = 0;
      biomeOrder = mode === 'story' ? [0, 1, 2, 3, 4] : buildEndlessBiomeOrder();
      stageStartX = 0;
      checkpointPassed = false;
      stageFruits = 0;
      shieldSec = 0;
      magnetSec = 0;
      invulnSec = 0;
      shakeSec = 0;
      landSquash = 0;
      boss = null;
      bossTriggeredAt = -1;
      hudAccum = 0;
      hudCache.score = -1;
      buildFreshStageFrom(0);
      api.score(0);
      syncHud(true);
      if (autoStart) {
        phase = 'playing'; api.running?.(true);
        renderOverlay();
        draw();
        tick.start();
      } else {
        phase = 'ready'; api.running?.(false);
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
      pressJump();
    };
    const onUp = () => releaseJump();
    stageEl.addEventListener('pointerdown', onDown);
    stageEl.addEventListener('pointerup', onUp);
    stageEl.addEventListener('pointercancel', onUp);
    jumpBtn.addEventListener('pointerdown', onDown);
    jumpBtn.addEventListener('pointerup', onUp);
    jumpBtn.addEventListener('pointercancel', onUp);
    jumpBtn.addEventListener('pointerleave', onUp);

    prepare({autoStart: false});

    return {
      restart,
      setReduced(on) { if (on) { shakeSec = 0; particles.length = 0; } },
      back() {
        if (!landscape) return false;
        setLandscape(false);
        return true;
      },
      pause() {
        if (phase !== 'playing' || !tick.running) return false;
        cart.holding = false;
        if (landscape) setLandscape(false);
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
        win.removeEventListener?.('resize', onResize);
        setLandscape(false);
        wrap.remove();
      },
    };
  },
};

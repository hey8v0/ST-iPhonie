// Large chests, sea mechanics (compass/clock/maps/conduits/frost walker/fire overlay), and thrown items + status HUD for 方块世界.
// Extracted from ui/indie/blocks/main.js during R4-F.
import {BLOCKS, ID, withMeta} from './blocks.js';
import {buildModel} from './models.js';
import {LAYER, dials} from './atlas.js';
import {raycast} from './player.js';
import {enchOf} from './enchant.js';
import {DIR} from './shapes.js';
import {play} from './sound.js';
import {applyPotion, addEffect, EFFECTS, levelName, potionColor} from './brew.js';
import {lootChest} from './loot.js';
import {treasureNear, conduitFrame} from './ocean.js';
import {CAGE_AXIS, axisTurns} from './hud-config.js';

// how fast each thrown thing leaves the hand, how much it rises over the aim, and how fast it falls (the game's, a tick)
const THROWN = {splash_potion: [0.5, 0.1, 0.05], experience_bottle: [0.7, 0.2, 0.07], snowball: [1.5, 0, 0.03], egg: [1.5, 0, 0.03], ender_pearl: [1.5, 0, 0.03]};

export function createSeaAndChestSystem({
  getG, getBuilt, getSkinSizes, getAnimFrames, getPaused, getInvUI,
  $, held, setBlock, drawHud, soundAt, hurt, eyePos, fallsAt,
}) {
  let fireShown = false, fireAt = -1;
  let mapShown = null, mapPaintAt = 0;
  let windFrames = {h: [], v: []};
  let fxKey = '';

  // ---------- large chests ----------
  /** Chests of one kind: a chest joins a chest, a trapped chest a trapped chest (in water or not). */
  const sameChest = (n, b) => BLOCKS[n & 0xFFF].use === 'chest' && (BLOCKS[n & 0xFFF].rs || '') === (b.rs || '');
  /** Which half of a large chest a chest (b) put at (x, y, z) facing f makes (1 the left, 2 the right, as seen from in
   *  front) with a single chest of its kind and facing beside it; 0 when there is none. */
  function chestHalf(x, y, z, f, b) {
    const G = getG(), [fx, fz] = DIR[f], lx = -fz, lz = fx;
    for (const [dx, dz, half] of [[lx, lz, 2], [-lx, -lz, 1]]) {
      const n = G.mirror.get(x + dx, y, z + dz);
      if (sameChest(n, b) && (n >>> 12 & 3) === f && !(n >>> 14 & 3)) return half;
    }
    return 0;
  }
  /** A chest put down as a large chest's half: the other half becomes the other side, and the two share 54 slots (the
   *  left half's 27 first). */
  function pairChest(x, y, z) {
    const G = getG(), v = G.mirror.get(x, y, z), meta = v >>> 12, half = meta >> 2 & 3;
    if (half !== 1 && half !== 2) return;
    const [fx, fz] = DIR[meta & 3], [sx, sz] = half === 1 ? [fz, -fx] : [-fz, fx], px = x + sx, pz = z + sz, pv = G.mirror.get(px, y, pz);
    if (!sameChest(pv, BLOCKS[v & 0xFFF])) { setBlock(x, y, z, withMeta(v & 0xFFF, meta & 3)); return; }
    setBlock(px, y, pz, withMeta(pv & 0xFFF, (pv >>> 12 & 3) | (3 - half) << 2));
    const k = `${x},${y},${z}`, pk = `${px},${y},${pz}`, mine = G.tiles[k], other = G.tiles[pk] ||= {kind: 'chest', slots: lootOf(pk, px, y, pz) || new Array(27).fill(null)};
    const [left, right] = half === 1 ? [mine, other] : [other, mine], slots = [...left.slots.slice(0, 27), ...right.slots.slice(0, 27)];
    Object.assign(left, {slots, half: 'left', pair: half === 1 ? pk : k});
    Object.assign(right, {slots, half: 'right', pair: half === 1 ? k : pk});
  }
  /** A large chest's half on its own again: its own 27 slots kept (the other half's to it, the other half a chest of its
   *  own with its 27). */
  function unpairChest(k, tile) {
    const G = getG(), other = G.tiles[tile.pair], own = tile.half === 'left' ? tile.slots.slice(0, 27) : tile.slots.slice(27, 54);
    if (other?.pair === k) {
      other.slots = other.half === 'left' ? tile.slots.slice(0, 27) : tile.slots.slice(27, 54);
      const [ox, oy, oz] = tile.pair.split(',').map(Number), ov = G.mirror.get(ox, oy, oz);
      if (BLOCKS[ov & 0xFFF].use === 'chest') setBlock(ox, oy, oz, withMeta(ov & 0xFFF, ov >>> 12 & 3));
      delete other.pair; delete other.half;
    }
    tile.slots = own.length === 27 ? own : new Array(27).fill(null); delete tile.pair; delete tile.half;
  }
  /** What a chest opens: its own 27, or a large chest's 54 (its two halves'); a half whose other half is gone is a
   *  chest of its own again. */
  function chestView(k, tile, t) {
    const G = getG();
    if (!tile.pair) return tile;
    if (G.tiles[tile.pair]?.pair === k && G.tiles[tile.pair].slots === tile.slots && (t.v >>> 14 & 3)) return {kind: 'chest', slots: tile.slots, title: '大型箱子'};
    unpairChest(k, tile);
    setBlock(t.x, t.y, t.z, withMeta(t.v & 0xFFF, t.v >>> 12 & 3));
    return tile;
  }
  /** A chest the land was made with, opened (or broken) for the first time: its things from its loot table (null when it
   *  is not one). A treasure map in it leads to the buried treasure nearest the chest. */
  function lootOf(k, x, y, z) {
    const G = getG(), table = G.loot[k];
    if (!table) return null;
    delete G.loot[k];
    const seed = G.meta.seed;
    return lootChest(table, seed, x, y, z, {map: () => { const t = treasureNear(seed, x, z); return t ? G.maps.treasure(seed, t) : null; }});
  }
  /** A block's colour for maps: its top picture's average (tinted as it is drawn). */
  function blockColor(id) {
    const built = getBuilt(), b = BLOCKS[id], name = b.tex?.top || b.tex?.all || b.tex?.side, d = built?.layers[LAYER[name]];
    if (!d) return null;
    let r = 0, g = 0, bl = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 8) { r += d[i]; g += d[i + 1]; bl += d[i + 2]; n++; }
    if (!n) return null;
    const tint = b.tint === 'grass' ? 0x91bd59 : b.tint === 'foliage' ? 0x77ab2f : b.tint?.startsWith?.('#') ? parseInt(b.tint.slice(1), 16) : 0xFFFFFF;
    return [r / n * (tint >> 16 & 255) / 255, g / n * (tint >> 8 & 255) / 255, bl / n * (tint & 255) / 255];
  }

  /** The sea's things each tick: the compass and the clock turning, a map in hand drawn in and shown, conduits, the
   *  effects that change the body (jumping). */
  function seaTick() {
    const G = getG(), b = G.body;
    // the compass points to the world's spawn, the clock shows the time (the game's frames: the needle up when facing it,
    // the dial at noon at 0); in the Nether both spin
    if (G.dim === 'nether') { dials.compass = (dials.compass + 1 + (Math.random() < 0.4 ? 1 : 0)) % 32; dials.clock = (dials.clock + 3) % 64; }
    else {
      const dx = G.spawn.x - b.x, dz = G.spawn.z - b.z, fx = -Math.sin(b.yaw), fz = -Math.cos(b.yaw);
      const rel = Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz);
      dials.compass = ((Math.round(16 + rel / (Math.PI * 2) * 32) % 32) + 32) % 32;
      dials.clock = Math.floor((((G.time - 6000) % 24000 + 24000) % 24000) / 24000 * 64) % 64;
    }
    b.jumpBoost = G.effects.jump_boost ? G.effects.jump_boost.amp + 1 : 0;
    // a map in hand: drawn in round its holder, and shown
    const s = held(), m = s?.id === 'filled_map' ? G.maps.get(s.map) : null;
    if (m && m.dim === G.dim && G.ticks % 2 === 0) G.maps.explore(m, b.x, b.z, (x, y, z) => G.mirror.get(x, y, z), (x, z) => G.mirror.top(x, z));
    showMap(m);
    if (G.ticks % 40 === 0) conduitsTick();
  }
  /**
   * 冰霜行者 (the game's): walking on the ground, the still water just under the feet within 2 + the level (at most 16)
   * with air over it freezes into frosted ice, which melts again by itself (the world does that).
   */
  function frostWalk() {
    const G = getG(), b = G.body, lv = enchOf(G.inv.worn(3), 'frost_walker');
    if (!lv || !b.onGround || G.riding || G.dead) return;
    const r = Math.min(16, 2 + lv), y = Math.floor(b.y + 0.01) - 1, bx = Math.floor(b.x), bz = Math.floor(b.z);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const x = bx + dx, z = bz + dz;
      if (Math.hypot(x + 0.5 - b.x, y + 0.5 - b.y, z + 0.5 - b.z) > r) continue;
      const v = G.mirror.get(x, y, z);
      if ((v & 0xFFF) === ID.water && !(v >>> 12) && !G.mirror.get(x, y + 1, z)) setBlock(x, y, z, ID.frosted_ice);
    }
  }
  /** Burning: the fire's own picture (as it flickers) over the bottom of the view, at both sides (the game's). */
  function fireView(on) {
    const el = $('.fireview');
    if (on !== fireShown) { el.style.display = on ? 'block' : 'none'; fireShown = on; fireAt = -1; }
    const an = on && getAnimFrames().find(a => a.layer === LAYER.fire_1);
    if (!an || an.at < 0 || an.at === fireAt) return;
    fireAt = an.at;
    const n = getBuilt().size, img = new ImageData(new Uint8ClampedArray(an.frames[an.at]), n, n);
    for (const c of el.querySelectorAll('canvas')) { if (c.width !== n) { c.width = n; c.height = n; } c.getContext('2d').putImageData(img, 0, 0); }
  }

  // ---------- the conduit, drawn ----------
  function conduitModels(view, a, light) {
    const G = getG(), skinSizes = getSkinSizes(), out = [], t = (G.ticks || 0) + a;
    for (const [x, y, z, tile] of G.conduitList || []) {
      const id = G.mirror.get(x, y, z) & 0xFFF;
      if ((id !== ID.conduit && id !== ID.waterlogged_conduit) || Math.abs(x + 0.5 - view.x) > 96 || Math.abs(z + 0.5 - view.z) > 96) continue;
      const L = [light(x, y, z)[0], 15], at = {x: x + 0.5 - view.x, y: y - view.y, z: z + 0.5 - view.z, yaw: 0};
      const push = (model, skin, rot, pose = {}) => { if (skinSizes[skin]) out.push({skin, verts: new Float32Array(buildModel(model, rot, {...at, ...pose}, [], skinSizes[skin])), light: L, tint: [1, 1, 1], hurt: 0, white: 0}); };
      const spin = (tile.rot || 0) + (tile.active && tile.awakeAt != null ? (t - tile.awakeAt) * -0.0375 : 0);
      if (!tile.active) { push('conduit_shell', 'conduit_shell', {shell: [0, spin, 0]}); continue; }
      const f = Math.sin(t * 0.1) / 2 + 0.5, lift = (f * f + f) * 0.2 - 0.2;
      push('conduit_cage', 'conduit_cage', {cage: axisTurns(CAGE_AXIS, spin)}, {y: at.y + lift});
      const phase = Math.floor((G.ticks || 0) / 66) % 3, frames = phase === 1 ? windFrames.v : windFrames.h, w = frames[Math.floor(t / 3) % Math.max(1, frames.length)];
      if (w) {
        push('conduit_wind', w, {wind: phase === 1 ? [Math.PI / 2, 0, 0] : phase === 2 ? [0, 0, Math.PI / 2] : [0, 0, 0]});
        push('conduit_wind', w, {wind: [Math.PI, 0, Math.PI]}, {s: 0.875, y: at.y + 0.0625});
      }
      const ex = x + 0.5, ey = y + 0.5 + lift, ez = z + 0.5, dx = view.x - ex, dy = view.y - ey, dz = view.z - ez, l = Math.hypot(dx, dy, dz) || 1, s = 2 / 3;
      push('conduit_eye', tile.hunting ? 'conduit_eye_open' : 'conduit_eye_closed', {eye: [Math.asin(-dy / l), 0, 0]}, {y: at.y + lift + 0.5 - s / 2, yaw: Math.atan2(-dx, -dz), s});
    }
    return out;
  }
  function showMap(m) {
    const G = getG(), invUI = getInvUI(), el = $('.mapview');
    if (!m || getPaused() || invUI.open || G.dead) { if (mapShown) { el.style.display = 'none'; mapShown = null; } return; }
    if (mapShown !== m) { el.style.display = 'block'; mapShown = m; mapPaintAt = 0; }
    if (performance.now() - mapPaintAt < 150) return;
    mapPaintAt = performance.now();
    const b = G.body;
    G.maps.paint(el.querySelector('canvas').getContext('2d'), m, {x: b.x, z: b.z, yaw: b.yaw, dim: G.dim});
  }
  // ---------- conduits ----------
  function conduitsTick() {
    const G = getG(), b = G.body, get = (x, y, z) => G.mirror.get(x, y, z), sky = (x, y, z) => G.mirror.light(Math.floor(x), Math.floor(y), Math.floor(z))[0] >= 15;
    G.conduitList = [];
    for (const [k, tile] of Object.entries(G.tiles)) {
      if (tile.kind !== 'conduit') continue;
      const [x, y, z] = k.split(',').map(Number);
      G.conduitList.push([x, y, z, tile]);
      if (!G.mirror.has(x, z) || Math.abs(x - b.x) > 128 || Math.abs(z - b.z) > 128) continue;
      const id = G.mirror.get(x, y, z) & 0xFFF;
      if (id !== ID.conduit && id !== ID.waterlogged_conduit) { delete G.tiles[k]; continue; }
      const frame = conduitFrame(get, x, y, z), was = tile.active;
      tile.active = frame >= 16;
      if (tile.active && !was) play('bell');
      if (tile.active && (tile.awakeAt == null || tile.awakeAt > G.ticks)) tile.awakeAt = G.ticks;
      if (!tile.active && was && tile.awakeAt != null) { tile.rot = (tile.rot || 0) + (G.ticks - tile.awakeAt) * -0.0375; delete tile.awakeAt; }
      tile.hunting = false;
      if (!tile.active) continue;
      const cx = x + 0.5, cy = y + 0.5, cz = z + 0.5;
      if (Math.hypot(b.x - cx, b.y + 0.9 - cy, b.z - cz) <= Math.floor(frame / 7) * 16 && (b.inWater || (fallsAt(Math.floor(b.x), Math.floor(b.z)) === 'rain' && sky(b.x, b.y + 1.6, b.z)))) giveEffect('conduit_power', 0, 260);
      if (frame >= 42) {
        let best = null, bd = 8;
        for (const mob of G.mobs.list) { if (!mob.def.hostile || mob.dead || !mob.body?.inWater) continue; const d = Math.hypot(mob.x - cx, mob.y - cy, mob.z - cz); if (d < bd) { bd = d; best = mob; } }
        if (best) { tile.hunting = true; G.mobs.hurt(best, 4, null, 'magic'); for (let t = 0; t <= 1; t += 0.2) G.ents.puff(cx + (best.x - cx) * t, cy + (best.y + 0.5 - cy) * t, cz + (best.z - cz) * t, 'swirl', 0x1DC2D1); }
      }
      for (let n = 0; n < 4; n++) { const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * 2; G.ents.puff(cx + Math.cos(a) * r, cy + (Math.random() - 0.5) * 2, cz + Math.sin(a) * r, 'swirl', 0x8fd8ff); }
    }
  }
  function giveEffect(id, amp, ticks) {
    const G = getG();
    addEffect(G.effects, id, amp, ticks);
    if (id === 'absorption') G.absorb = Math.max(G.absorb || 0, 4 * (amp + 1));
    drawEffects();
  }
  /** Something thrown the way the player looks: a splash potion, a bottle o' enchanting, a snowball, an egg. */
  function throwItem(s) {
    const G = getG(), d = G.body.look(), eye = eyePos();
    launch(s, eye[0] + d[0] * 0.3, eye[1] - 0.1, eye[2] + d[2] * 0.3, d);
    Object.assign(G.thrown.at(-1), {owner: 'player', dim: G.dim});
    G.swing = 6; play('throw');
  }
  /** One of a stack sent flying from a place along d (by the player, or a dispenser). */
  function launch(s, x, y, z, d) {
    const G = getG(), [speed, up, g] = THROWN[s.id] || THROWN.snowball;
    G.thrown.push({x, y, z, vx: d[0] * speed, vy: d[1] * speed + up, vz: d[2] * speed, g, s: {...s, n: 1}, age: 0});
  }
  /** Thrown things fly (falling a little), and land on a block or a mob. */
  function thrownTick() {
    const G = getG();
    for (let i = G.thrown.length - 1; i >= 0; i--) {
      const p = G.thrown[i];
      p.vy -= p.g ?? 0.05; p.vx *= 0.99; p.vy *= 0.99; p.vz *= 0.99;
      const len = Math.hypot(p.vx, p.vy, p.vz) || 1, hit = raycast(G.mirror, p.x, p.y, p.z, p.vx / len, p.vy / len, p.vz / len, len, false, true);
      const mob = G.mobs.raycast(p.x, p.y, p.z, p.vx / len, p.vy / len, p.vz / len, len);
      if (hit || mob || ++p.age > 200) {
        const onMob = mob && (!hit || mob.t < hit.t), t = onMob ? mob.t : hit ? hit.t : len;
        landed(p, p.x + p.vx / len * t, p.y + p.vy / len * t, p.z + p.vz / len * t, onMob ? mob.mob : null);
        G.thrown.splice(i, 1); continue;
      }
      p.x += p.vx; p.y += p.vy; p.z += p.vz;
    }
  }
  function landed(p, x, y, z, mob) {
    const G = getG(), id = p.s.id;
    // an ender pearl takes its thrower there (just short of what it hit), with five points of a fall's harm
    if (id === 'ender_pearl') {
      G.ents.puff(x, y, z, 'portal'); soundAt('enderman_teleport', x, y, z);
      if (p.owner !== 'player' || G.dead || p.dim !== G.dim) return;
      const b = G.body, l = Math.hypot(p.vx, p.vz) || 1, at = {x: x - p.vx / l * 0.31, y: p.vy > 0 && !mob ? y - 1.81 : y, z: z - p.vz / l * 0.31};
      Object.assign(b, at, {vx: 0, vy: 0, vz: 0, fall: 0}); Object.assign(b.prev, at);
      hurt(5, '摔得太重了', null, 'fall');
      return;
    }
    if (id === 'splash_potion') { splash(x, y, z, p.s.pot); return; }
    if (id === 'experience_bottle') { G.ents.puff(x, y, z, 'shatter', 0x5a8cff); soundAt('glass', x, y, z); G.ents.xp(3 + Math.floor(Math.random() * 5) + Math.floor(Math.random() * 5), x, y + 0.2, z); return; }
    G.ents.crumbs(x, y, z, id);
    if (mob) G.mobs.hurt(mob, id === 'snowball' && mob.kind === 'blaze' ? 3 : 0, {x: x - p.vx, z: z - p.vz, player: true}, 'thrown');
    if (id === 'egg' && Math.random() < 1 / 8) for (let k = Math.random() < 1 / 32 ? 4 : 1; k > 0; k--) G.mobs.add('chicken', x, y, z, {baby: true});
  }
  function splash(x, y, z, pot) {
    const G = getG();
    G.ents.puff(x, y, z, 'shatter', potionColor(pot)); soundAt('glass', x, y, z);
    const b = G.body, d = Math.hypot(b.x - x, b.y + 0.9 - y, b.z - z);
    if (d < 4) applyPotion(G.effects, pot, {share: 1 - d / 4, heal: n => { G.health = Math.min(20, G.health + n); drawHud(true); }, harm: n => hurt(n, '被魔法杀死了', null, 'magic')});
    for (const m of G.mobs.list) {
      const dm = Math.hypot(m.x - x, m.y + m.body.height / 2 - y, m.z - z);
      if (m.dead || dm >= 4) continue;
      applyPotion({}, pot, {share: 1 - dm / 4, heal: n => { if (m.def.undead) G.mobs.hurt(m, n, null, 'magic'); else m.health = Math.min(m.def.health, m.health + n); },
        harm: n => { if (m.def.undead) m.health = Math.min(m.def.health, m.health + n); else G.mobs.hurt(m, n, null, 'magic'); }});
    }
    drawEffects();
  }
  /** The effects on the player, top right: a dot of its colour, its name and level, the time left. */
  function drawEffects() {
    const G = getG();
    if (!G) return;
    const list = Object.entries(G.effects), key = list.map(([id, e]) => `${id}${e.amp}${Math.ceil(e.t / 20)}`).join();
    if (key === fxKey) return;
    fxKey = key;
    $('.effects').innerHTML = list.map(([id, e]) => { const c = EFFECTS[id], secs = Math.ceil(e.t / 20); return `<div class="fx${c.good ? '' : ' bad'}"><i style="background:#${c.color.toString(16).padStart(6, '0')}"></i>${c.zh}${levelName(e.amp)}<b>${c.instant ? '' : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</b></div>`; }).join('');
  }

  return {
    sameChest, chestHalf, pairChest, unpairChest, chestView, lootOf, blockColor,
    seaTick, frostWalk, fireView, conduitModels, showMap, conduitsTick,
    giveEffect, throwItem, launch, thrownTick, landed, splash, drawEffects,
    hasEffects: () => !!fxKey,
    setWindFrames: frames => { windFrames = frames; },
  };
}

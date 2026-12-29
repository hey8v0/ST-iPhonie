// Archaeology brushing, decorated pots, cartography table, and anvil wear for 方块世界.
// Extracted from ui/indie/blocks/main.js during R4-F.
import {BLOCKS, ID, MINY, withMeta, FACES, WATERLOGGED} from './blocks.js';
import {potQuads} from './models.js';
import {Verts, mat} from './render.js';
import {stackMax, same} from './inventory.js';
import {itemLook, thickItem} from './entities.js';
import {play} from './sound.js';
import {monumentNear} from './monument.js';
import {lootItem} from './loot.js';

export const POTS = new Uint8Array(4096);
for (const id of [ID.decorated_pot, WATERLOGGED[ID.decorated_pot]]) POTS[id] = 1;
// what breaks a pot into its sides (the game's: swords, axes, pickaxes, shovels, hoes, the trident)
export const POT_BREAKERS = new Set(['sword', 'axe', 'pickaxe', 'shovel', 'hoe', 'trident']);

export function createDecorSystem({getG, getBuilt, getInvUI, held, useUp, wearTool, setBlock, soundAt, drawHud, toast}) {
  // ---------- archaeology ----------
  /**
   * The brush (the game's): held use on a block brushes it, a stroke each half second — dust off the side brushed and a
   * sound — for ten seconds at most (then use must be pressed again). Each stroke on suspicious sand or gravel brushes it
   * a step further, ten in all (its picture changes at the first, third and sixth); the thing in it, chosen from its loot
   * table at the first stroke, shows more and more on that side, and at the tenth drops out there, the block plain sand
   * or gravel and the brush a point worn. Left two seconds it settles back, two strokes each fifth of a second.
   */
  function brushTick(brushing) {
    const G = getG();
    if (!brushing || !G.target) { G.brushT = 0; return; }
    if (++G.brushT > 200 || G.brushT % 10 !== 5) return;
    const t = G.target, b = BLOCKS[t.v & 0xFFF], [nx, ny, nz] = FACES[t.face];
    const kind = b.brushable || (/sand$/.test(b.name) ? 'sand' : b.name === 'gravel' ? 'gravel' : '');
    soundAt(kind ? `brush_${kind}` : 'brush', t.x + 0.5, t.y + 0.5, t.z + 0.5);
    G.ents.burst(t.x + nx * 0.55, t.y + ny * 0.55, t.z + nz * 0.55, t.v, 5);
    if (b.brushable) brushStroke(t);
  }
  /** How brushed a suspicious block looks after its strokes (the game's: none; 1–2; 3–5; 6–9). */
  const dusted = n => n === 0 ? 0 : n < 3 ? 1 : n < 6 ? 2 : 3;
  function setDusted(x, y, z, v, n) { if ((v >>> 12 & 3) !== dusted(n)) setBlock(x, y, z, withMeta(v & 0xFFF, dusted(n))); }
  function brushStroke(t) {
    const G = getG(), k = `${t.x},${t.y},${t.z}`, b = BLOCKS[t.v & 0xFFF];
    const tile = G.tiles[k]?.kind === 'brush' ? G.tiles[k] : (G.tiles[k] = {kind: 'brush', count: 0});
    // what is in it: from its loot table at the first stroke (one put there by hand holds nothing)
    if (!('item' in tile)) { const table = G.loot[k]; delete G.loot[k]; tile.item = table ? lootItem(table, G.meta.seed, t.x, t.y, t.z) : null; }
    tile.face ??= t.face;
    tile.reset = G.ticks + 40;
    G.brushes.add(k);
    if (++tile.count < 10) { setDusted(t.x, t.y, t.z, t.v, tile.count); return; }
    // brushed out: the thing drops on the side brushed, and the block is plain
    delete G.tiles[k]; G.brushes.delete(k);
    const [nx, ny, nz] = FACES[tile.face];
    if (tile.item) G.ents.drop(tile.item, t.x + nx + 0.5, t.y + ny + 0.5, t.z + nz + 0.5, {still: true});
    setBlock(t.x, t.y, t.z, b.brushable === 'gravel' ? ID.gravel : ID.sand);
    G.ents.burst(t.x, t.y, t.z, t.v, 12);
    soundAt('brush_done', t.x + 0.5, t.y + 0.5, t.z + 0.5);
    wearTool();
  }
  /** Suspicious blocks left alone settle back (and those that are gone are forgotten). */
  function brushesTick() {
    const G = getG();
    for (const k of G.brushes) {
      const [x, y, z] = k.split(',').map(Number);
      if (!G.mirror.has(x, z)) continue;
      const tile = G.tiles[k], v = G.mirror.get(x, y, z);
      if (tile?.kind !== 'brush' || !BLOCKS[v & 0xFFF].brushable) { if (tile?.kind === 'brush') delete G.tiles[k]; G.brushes.delete(k); continue; }
      if (!tile.count || G.ticks < tile.reset) continue;
      tile.count = Math.max(0, tile.count - 2); tile.reset = G.ticks + 4;
      setDusted(x, y, z, v, tile.count);
      if (!tile.count) { delete tile.face; G.brushes.delete(k); }
    }
  }
  /** The things coming out of suspicious blocks as they are brushed: half size, turned, further out each step (the game's). */
  const brushVerts = new Map();
  let brushAtlas = null;
  function brushThings(light) {
    const G = getG(), built = getBuilt();
    if (brushAtlas !== built) { brushVerts.clear(); brushAtlas = built; }
    const out = [];
    for (const k of G.brushes) {
      const tile = G.tiles[k], [x, y, z] = k.split(',').map(Number), v = G.mirror.get(x, y, z), stage = v >>> 12 & 3;
      if (tile?.kind !== 'brush' || !tile.item || !stage || tile.face == null || !BLOCKS[v & 0xFFF].brushable) continue;
      const F = tile.face, f = stage / 10 * 0.75, p = [0.5, 0.5, 0.5], [nx, ny, nz] = FACES[F];
      if (F === 0) p[0] = 0.73 + f; else if (F === 1) p[0] = 0.25 - f; else if (F === 2) p[1] = 0.75 + f; else if (F === 3) p[1] = 0.27 - f; else if (F === 4) p[2] = 0.73 + f; else p[2] = 0.25 - f;
      const [sky, blk] = light(x + nx, y + ny, z + nz), look = itemLook(tile.item.id, tile.item), key = `${tile.item.id}|${tile.item.pot || ''}|${sky}|${blk}`;
      let vv = brushVerts.get(key);
      if (!vv) {
        vv = new Verts(look.cube ? 48 : 512);
        if (look.cube) vv.cube(0.5, look.cube, sky * 17, blk * 17, 256, 32, look.tints); else if (look.over != null) vv.flatLook(0.5, look, sky * 17, blk * 17, 256, 32); else thickItem(vv, look.flat, look.tint, sky * 17, blk * 17);
        brushVerts.set(key, vv);
      }
      out.push({verts: vv, x: x + p[0], y: y + p[1], z: z + p[2], model: mat.model(0.5, (86 + (F < 2 ? 90 : 0)) * Math.PI / 180)});
    }
    return out;
  }

  // ---------- decorated pots ----------
  /** The pots in a column the worker sent (as the signs are kept). */
  function potsIn(m) {
    const G = getG(), found = [];
    m.sections.forEach((s, si) => { if (s) for (let i = 0; i < 4096; i++) if (POTS[s[i] & 0xFFF]) found.push([m.cx * 16 + (i & 15), MINY + si * 16 + (i >> 8), m.cz * 16 + (i >> 4 & 15)]); });
    const k = `${m.cx},${m.cz}`;
    if (found.length) G.pots.set(k, found); else G.pots.delete(k);
  }
  /** A pot's four sides as items (brick for a blank one): back, left, right, front. */
  const potSides = sherds => [0, 1, 2, 3].map(i => sherds?.[i] || 'brick');
  /**
   * Using a pot (the game's): what is held goes in, one at a time, while it is empty or holds the same and has room — it
   * wobbles (in creative nothing is used up); with nothing that fits it shakes.
   */
  function potUse(t) {
    const G = getG(), k = `${t.x},${t.y},${t.z}`, tile = G.tiles[k] ||= {kind: 'pot', slots: [null]}, s = held(), cur = tile.slots[0];
    G.swing = 6;
    if (s && (!cur || (same(cur, s) && cur.n < stackMax(cur.id)))) {
      if (cur) cur.n++; else tile.slots[0] = {...s, n: 1};
      if (G.mode !== 'creative') useUp();
      tile.wobble = {at: G.ticks, up: true};
      soundAt('pot_insert', t.x + 0.5, t.y + 0.5, t.z + 0.5);
      G.ents.puff(t.x + 0.5, t.y + 1.3, t.z + 0.5, 'poof');
      drawHud(true);
    } else { tile.wobble = {at: G.ticks, up: false}; soundAt('pot_fail', t.x + 0.5, t.y + 0.5, t.z + 0.5); }
  }
  /** A pot broken: shattered (by a tool, an arrow) it falls apart into its sides; else it comes away whole. */
  function potDrops(tile, x, y, z, shatter) {
    const G = getG();
    if (shatter) { for (const id of potSides(tile?.sherds)) G.ents.drop({id, n: 1}, x + 0.5, y + 0.5, z + 0.5); soundAt('pot_shatter', x + 0.5, y + 0.5, z + 0.5); }
    else G.ents.drop({id: 'decorated_pot', n: 1, ...(tile?.sherds ? {sherds: [...tile.sherds]} : {})}, x + 0.5, y + 0.4, z + 0.5);
  }
  /** An arrow or a trident hitting a pot shatters it (what was in it falls out). */
  function potHit(x, y, z) {
    const G = getG(), v = G.mirror.get(x, y, z);
    if (!POTS[v & 0xFFF]) return;
    const k = `${x},${y},${z}`, tile = G.tiles[k];
    setBlock(x, y, z, BLOCKS[v & 0xFFF].water ? ID.water : 0);
    potDrops(tile, x, y, z, true);
    for (const s of tile?.slots || []) if (s) G.ents.drop(s, x + 0.5, y + 0.5, z + 0.5);
    delete G.tiles[k];
    G.ents.burst(x, y, z, v, 20);
  }
  /** The pots near, through the mob pipeline: their base and four sides, wobbling a moment after use (the game's wobbles). */
  function potModels(view, alpha, light) {
    const G = getG(), out = [];
    for (const list of G.pots.values()) for (const [x, y, z] of list) {
      const v = G.mirror.get(x, y, z);
      if (!POTS[v & 0xFFF] || Math.hypot(x + 0.5 - G.body.x, z + 0.5 - G.body.z) > 64) continue;
      const tile = G.tiles[`${x},${y},${z}`], [sky, blk] = light(x, y, z), w = tile?.wobble;
      const sides = potSides(tile?.sherds).map(id => id === 'brick' ? 'pot_side' : `pot_${id.replace('_pottery_sherd', '')}`);
      let wob = null;
      if (w) {
        const tt = (G.ticks - w.at + (alpha || 0)) / (w.up ? 7 : 10), a = tt * Math.PI * 2;
        if (tt > 1) delete tile.wobble;
        else if (tt >= 0) wob = w.up ? [-1.5 * (Math.cos(a) + 0.5) * Math.sin(a / 2) * 0.015625, 0, Math.sin(a) * 0.015625] : [0, Math.sin(-tt * 3 * Math.PI) * 0.125 * (1 - tt), 0];
      }
      for (const [skin, verts] of potQuads(x - view.x, y - view.y, z - view.z, v >>> 12 & 3, sides, wob)) out.push({skin, verts, light: [sky, blk], tint: [1, 1, 1], hurt: 0, white: 0});
    }
    return out;
  }

  // ---------- cartography & anvil ----------
  /**
   * What a map and what is put with it make at the cartography table (the game's): with an empty map, two of the map;
   * with paper, the map of four times the land round the same place (a step out, to 1:16 at most; blank till it is walked
   * again); with a glass pane, a copy locked as it is (never drawn in again). {out, how} — or {why} when it can't; make:
   * really make the new map (else only what would come out).
   */
  function cartography(a, b, make = false) {
    const G = getG(), m = a?.id === 'filled_map' ? G.maps.get(a.map) : null;
    if (!m || !b) return null;
    if (b.id === 'map') return {out: {...a, n: 2}, how: 'copy'};
    if (b.id === 'paper') {
      if (m.locked) return {why: '锁定的地图不能再缩小'};
      if (m.kind !== 'map') return {why: '这种地图不能缩小'};
      if (m.scale >= 4) return {why: '已经缩到最小的比例了（1:16）'};
      if (!make) return {out: {id: 'filled_map', n: 1, label: '地图'}, how: 'zoom', scale: m.scale + 1};
      const z = G.maps.add(m.x, m.z, m.dim, m.scale + 1);
      return {out: {id: 'filled_map', n: 1, map: z.id, label: `地图 #${z.id}`}, how: 'zoom'};
    }
    if (b.id === 'glass_pane') {
      if (m.locked) return {why: '这张地图已经锁定了'};
      if (!make) return {out: {...a, n: 1}, how: 'lock'};
      const c = G.maps.copy(m.id, {locked: true});
      return {out: {...a, n: 1, map: c.id, label: `${m.kind === 'map' ? `地图 #${c.id}` : a.label || '地图'}（已锁定）`}, how: 'lock'};
    }
    return null;
  }
  /** A map's picture (the cartography table shows it). */
  function mapPicture(s) {
    const G = getG(), m = G.maps.get(s?.map), c = document.createElement('canvas');
    if (!m) return '';
    c.width = c.height = 128;
    G.maps.paint(c.getContext('2d'), m, null);
    return c.toDataURL();
  }
  /**
   * A cartographer's explorer map, made as it is bought: the coast round the ocean monument nearest the villager, the
   * monument marked (an empty map when there is none for thousands of blocks).
   */
  function explorerMap(s, v) {
    const G = getG(), t = monumentNear(G.meta.seed, v.x, v.z);
    return t ? G.maps.treasure(G.meta.seed, t, {scale: 2, mark: 'monument', label: s.label}) : {id: 'map', n: 1};
  }
  /** An anvil used: one time in eight-ish (12%) it wears a step (new → chipped → damaged → gone). */
  function anvilUsed() {
    const G = getG(), invUI = getInvUI();
    play('anvil');
    const p = invUI.data?.pos;
    if (!p || G.mode === 'creative' || Math.random() >= 0.12) return;
    const v = G.mirror.get(p.x, p.y, p.z), next = {[ID.anvil]: ID.chipped_anvil, [ID.chipped_anvil]: ID.damaged_anvil, [ID.damaged_anvil]: 0}[v & 0xFFF];
    if (next === undefined) return;
    setBlock(p.x, p.y, p.z, next ? withMeta(next, v >>> 12) : 0);
    if (!next) { play('anvil_break'); invUI.hide(); toast('铁砧碎了'); }
  }

  return {brushTick, brushStroke, brushesTick, brushThings, potsIn, potSides, potUse, potDrops, potHit, potModels, cartography, mapPicture, explorerMap, anvilUsed};
}

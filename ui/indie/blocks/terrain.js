// Large-scale terrain sampling, biome tables, seed noise worlds, and spawn lookup, separated from gen.js
// so structure generators can sample land and biomes without forming a static import cycle with gen.js.
import {fractal, simplex} from './noise.js';
import {MINY, HEIGHT, SEA} from './blocks.js';

export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const lerp = (a, b, t) => a + (b - a) * t;

// grass, foliage, water colours as the game has them
export const BIOMES = [
  {name: 'ocean', zh: '海洋', grass: '#8eb971', foliage: '#71a74d', water: '#3f76e4'},
  {name: 'cold_ocean', zh: '冷水海洋', grass: '#8eb971', foliage: '#71a74d', water: '#3d57d6'},
  {name: 'frozen_ocean', zh: '冻洋', grass: '#80b497', foliage: '#60a17b', water: '#3938c9', cold: true},
  {name: 'warm_ocean', zh: '暖水海洋', grass: '#8eb971', foliage: '#71a74d', water: '#43d5ee'},
  {name: 'river', zh: '河流', grass: '#8eb971', foliage: '#71a74d', water: '#3f76e4'},
  {name: 'frozen_river', zh: '冻河', grass: '#80b497', foliage: '#60a17b', water: '#3938c9', cold: true},
  {name: 'beach', zh: '沙滩', grass: '#91bd59', foliage: '#77ab2f', water: '#157cab'},
  {name: 'snowy_beach', zh: '积雪沙滩', grass: '#83b593', foliage: '#64a278', water: '#3d57d6', cold: true},
  {name: 'plains', zh: '平原', grass: '#91bd59', foliage: '#77ab2f', water: '#3f76e4'},
  {name: 'forest', zh: '森林', grass: '#79c05a', foliage: '#59ae30', water: '#3f76e4'},
  {name: 'birch_forest', zh: '桦木森林', grass: '#88bb67', foliage: '#6ba941', water: '#3f76e4'},
  {name: 'dark_forest', zh: '黑森林', grass: '#507a32', foliage: '#59ae30', water: '#3f76e4'},
  {name: 'swamp', zh: '沼泽', grass: '#6a7039', foliage: '#6a7039', water: '#617b64'},
  {name: 'taiga', zh: '针叶林', grass: '#86b783', foliage: '#68a464', water: '#287082'},
  {name: 'snowy_plains', zh: '雪原', grass: '#80b497', foliage: '#60a17b', water: '#3938c9', cold: true},
  {name: 'snowy_taiga', zh: '积雪针叶林', grass: '#80b497', foliage: '#60a17b', water: '#3d57d6', cold: true},
  {name: 'desert', zh: '沙漠', grass: '#bfb755', foliage: '#aea42a', water: '#32a598', dry: true},
  {name: 'savanna', zh: '热带草原', grass: '#bfb755', foliage: '#aea42a', water: '#2c8b9c', dry: true},
  {name: 'jungle', zh: '丛林', grass: '#59c93c', foliage: '#30bb0b', water: '#14a2c5'},
  {name: 'meadow', zh: '草甸', grass: '#83bb6d', foliage: '#63a948', water: '#0e4ecf'},
  {name: 'stony_peaks', zh: '裸岩山峰', grass: '#9abe4b', foliage: '#82ac1e', water: '#3f76e4'},
  {name: 'snowy_slopes', zh: '积雪山坡', grass: '#80b497', foliage: '#60a17b', water: '#3d57d6', cold: true},
  {name: 'nether_wastes', zh: '下界荒地', grass: '#bfb755', foliage: '#aea42a', water: '#3f76e4', dry: true, nether: true},
  // variants where the weirdness noise is far from the middle: the old growth forests, flower forest, sunflower plains
  {name: 'old_growth_pine_taiga', zh: '原始松木针叶林', grass: '#86b87f', foliage: '#68a55f', water: '#3f76e4'},
  {name: 'old_growth_spruce_taiga', zh: '原始云杉针叶林', grass: '#86b87f', foliage: '#68a55f', water: '#3f76e4'},
  {name: 'old_growth_birch_forest', zh: '原始桦木森林', grass: '#88bb67', foliage: '#6ba941', water: '#3f76e4'},
  {name: 'flower_forest', zh: '繁花森林', grass: '#79c05a', foliage: '#59ae30', water: '#3f76e4'},
  {name: 'sunflower_plains', zh: '向日葵平原', grass: '#91bd59', foliage: '#77ab2f', water: '#3f76e4'},
  // the cherry grove (on high meadows), the mangrove swamp (hot, wet and low; mud under shallow water), the bamboo jungle
  {name: 'cherry_grove', zh: '樱花树林', grass: '#b6db61', foliage: '#b6db61', water: '#5db7ef'},
  {name: 'mangrove_swamp', zh: '红树林沼泽', grass: '#6a7039', foliage: '#8db127', water: '#3a7a6a'},
  {name: 'bamboo_jungle', zh: '竹林', grass: '#59c93c', foliage: '#30bb0b', water: '#14a2c5'},
];
export const BIOME = Object.fromEntries(BIOMES.map((b, i) => [b.name, i]));

const worlds = new Map();
/** The noises of a seed (made once). */
export function worldOf(seed) {
  if (worlds.has(seed)) return worlds.get(seed);
  const w = {
    seed,
    cont: fractal(seed + 1, {scale: 1100, octaves: 5}), ero: fractal(seed + 2, {scale: 700, octaves: 4}), peaks: fractal(seed + 3, {scale: 320, octaves: 5}),
    temp: fractal(seed + 4, {scale: 1300, octaves: 3}), hum: fractal(seed + 5, {scale: 1000, octaves: 3}), river: fractal(seed + 6, {scale: 850, octaves: 4}),
    hills: fractal(seed + 7, {scale: 140, octaves: 4}), detail: fractal(seed + 8, {scale: 32, octaves: 2}), warp: fractal(seed + 9, {scale: 90, octaves: 2}),
    over: simplex(seed + 10), cheese: fractal(seed + 11, {scale: 70, octaves: 2}), spagA: simplex(seed + 12), spagB: simplex(seed + 13), noodle: simplex(seed + 14),
    open: fractal(seed + 15, {scale: 60, octaves: 2}), weird: fractal(seed + 16, {scale: 480, octaves: 2}), land: new Map(),
  };
  worlds.set(seed, w);
  return w;
}

const PTS = [[-1, 28], [-0.55, 34], [-0.35, 46], [-0.18, 56], [-0.06, 62], [0.02, 65], [0.18, 70], [0.4, 78], [0.7, 92], [1, 104]];
/** The large-scale land at a grid point (every 4 blocks): height before detail, mountain share, climate, river. */
function rawLand(w, x, z) {
  const wx = x + w.warp.n2(x, z) * 18, wz = z + w.warp.n2(z + 500, x - 500) * 18;
  const c = clamp(w.cont.n2(wx, wz) * 1.9 + 0.12, -1, 1), e = w.ero.n2(wx, wz) * 1.6, t = w.temp.n2(x, z) * 1.7, hu = w.hum.n2(x, z) * 1.7, wd = w.weird.n2(x, z) * 1.6;
  // land height over continentalness
  let base = PTS[0][1];
  for (let i = 1; i < PTS.length; i++) if (c <= PTS[i][0]) { const [c0, h0] = PTS[i - 1], [c1, h1] = PTS[i]; base = lerp(h0, h1, (c - c0) / (c1 - c0)); break; } else base = PTS[i][1];
  const mountain = smooth(0.12, 0.55, c) * (1 - smooth(-0.45, 0.25, e));
  const ridge = 1 - Math.abs(w.peaks.n2(wx, wz)) * 1.5, peak = Math.max(0, ridge) ** 2.2;
  const hills = w.hills.n2(x, z) * (6 + 10 * smooth(-0.2, 0.6, -e)) * smooth(-0.1, 0.1, c);
  let h = base + hills * (1 - mountain) + mountain * (20 + peak * 150);
  // rivers: a thin band where the river noise crosses zero, cut down to just under the sea
  const rv = Math.abs(w.river.n2(x, z)), width = 0.035 + 0.02 * smooth(0, 0.6, hu);
  let river = 0;
  if (c > -0.2 && rv < width * 2.2) {
    const k = smooth(width * 0.55, width * 2.2, rv);
    const bed = SEA - 3 - (1 - k) * 2;
    if (h > bed) { h = lerp(bed, h, k * k * (1 - mountain * 0.5) + mountain * 0.5 * k); river = rv < width ? 1 - rv / width : 0; }
  }
  return {h, mountain, c, e, t, hu, river, wd};
}
function gridLand(w, gx, gz) {
  const key = gx * 131072 + gz;
  let l = w.land.get(key);
  if (!l) { if (w.land.size > 60000) w.land.clear(); l = rawLand(w, gx * 4, gz * 4); w.land.set(key, l); }
  return l;
}
/** What the land is like at a spot: height (top of the ground, before caves), mountain share, biome and the rest. The
 * large shapes come from a grid every 4 blocks (smooth in between), the small bumps from a fine noise. */
export function landAt(w, x, z) {
  const gx = Math.floor(x / 4), gz = Math.floor(z / 4), fx = (x - gx * 4) / 4, fz = (z - gz * 4) / 4;
  const a = gridLand(w, gx, gz), b2 = gridLand(w, gx + 1, gz), c2 = gridLand(w, gx, gz + 1), d = gridLand(w, gx + 1, gz + 1);
  const mixed = k => lerp(lerp(a[k], b2[k], fx), lerp(c2[k], d[k], fx), fz);
  const mountain = mixed('mountain'), c = mixed('c'), e = mixed('e'), t = mixed('t'), hu = mixed('hu'), river = mixed('river'), wd = mixed('wd');
  const h = Math.round(clamp(mixed('h') + w.detail.n2(x, z) * 1.5, MINY + 8, MINY + HEIGHT - 20));
  return {h, mountain, c, e, t, hu, river, biome: biomeOf(h, mountain, c, t, hu, river, wd)};
}
/**
 * The land seen from far off (the distant view): the large-scale grid point nearest (x, z) only — no blending, no
 * small bumps — so a sample costs one grid point instead of four and the fine noise. {h, mountain, biome}.
 */
export function coarseLand(w, x, z) {
  const l = gridLand(w, Math.round(x / 4), Math.round(z / 4)), h = Math.round(clamp(l.h, MINY + 8, MINY + HEIGHT - 20));
  return {h, mountain: l.mountain, biome: biomeOf(h, l.mountain, l.c, l.t, l.hu, l.river, l.wd)};
}
function biomeOf(h, mountain, c, t, hu, river, wd = 0) {
  let b;
  const coast = c > -0.24 && c < 0.06;
  if (h < SEA - 4 && !river) b = t < -0.5 ? 'frozen_ocean' : t < -0.15 ? 'cold_ocean' : t > 0.5 ? 'warm_ocean' : 'ocean';
  else if (river > 0 && h < SEA) b = t < -0.5 ? 'frozen_river' : 'river';
  else if (mountain > 0.35 && h > 120) b = h > 165 || t < -0.25 ? 'snowy_slopes' : 'stony_peaks';
  else if (coast && h <= SEA + 2 && mountain < 0.2) b = t >= 0.4 && hu > 0.45 ? 'mangrove_swamp' : t < -0.5 ? 'snowy_beach' : 'beach';
  else if (mountain > 0.25 && h > 95 && hu > -0.2) b = 'meadow';
  else if (t < -0.5) b = hu < 0 ? 'snowy_plains' : 'snowy_taiga';
  else if (t < -0.15) b = hu < -0.3 ? 'plains' : 'taiga';
  else if (t < 0.4) b = hu < -0.35 ? 'plains' : hu < 0.05 ? 'forest' : hu < 0.3 ? 'birch_forest' : hu > 0.55 && h < SEA + 5 ? 'swamp' : 'dark_forest';
  else b = hu < -0.2 ? 'desert' : hu < 0.15 ? 'savanna' : hu > 0.45 && h < SEA + 4 ? 'mangrove_swamp' : 'jungle';
  // the variants, where the weirdness is high or low
  if (b === 'taiga' && wd > 0.4) b = hu > 0.35 ? 'old_growth_spruce_taiga' : 'old_growth_pine_taiga';
  else if (b === 'birch_forest' && wd > 0.4) b = 'old_growth_birch_forest';
  else if (b === 'forest' && wd < -0.45) b = 'flower_forest';
  else if (b === 'plains' && wd > 0.5) b = 'sunflower_plains';
  else if (b === 'meadow' && wd > 0 && t > -0.35 && t < 0.4) b = 'cherry_grove';
  else if (b === 'jungle' && wd > 0.4) b = 'bamboo_jungle';
  return BIOME[b];
}

/** A place to start: dry land near the middle of the world. */
export function spawnPoint(seed) {
  const w = worldOf(seed);
  for (let r = 0; r < 4000; r += 16) for (let a = 0; a < Math.max(1, r / 8); a++) {
    const x = Math.round(Math.cos(a / Math.max(1, r / 8) * Math.PI * 2) * r), z = Math.round(Math.sin(a / Math.max(1, r / 8) * Math.PI * 2) * r);
    const l = landAt(w, x, z), b = BIOMES[l.biome].name;
    if (l.h > SEA + 1 && l.mountain < 0.1 && !b.includes('ocean') && !b.includes('river') && b !== 'beach') return {x: x + 0.5, y: l.h + 1, z: z + 0.5};
  }
  return {x: 0.5, y: 100, z: 0.5};
}

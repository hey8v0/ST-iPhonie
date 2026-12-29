// Day/sky lighting, weather cycle, lightning strikes, and fire placement for 方块世界.
// Extracted from ui/indie/blocks/main.js during R4-F.
import {BLOCKS, ID, MINY, HEIGHT} from './blocks.js';
import {collisionBoxes} from './shapes.js';
import {play, setRain} from './sound.js';
import {BIOMES} from './gen.js';

export function createWeatherSystem({getG, getSettings, rules, difficulty, setBlock, hurt}) {
  /** Light and colours at a time (ticks, 24000 a day; 0 is sunrise). Rain and thunder darken the sky and the light. */
  function environment(time) {
    const G = getG(), settings = getSettings();
    // the Nether: no sky, no sun; dark red fog, and a little light everywhere (the game's ambient tenth)
    if (G?.dim === 'nether') {
      const fog = [0.2, 0.03, 0.03];
      return {daylight: 0, skyTop: fog, horizon: fog, fog, glow: [1, 0.48, 0.18], glowAmt: 0, sunAngle: 0, sunDir: [0, -1, 0], stars: 0, skyLight: [1, 1, 1], cloudColor: fog, moonPhase: 0, cloudShift: 0, sunMoon: 0,
        gamma: settings.gamma, wave: settings.wave, clouds: false, time: performance.now() / 1000, flicker: 0.92 + Math.sin(performance.now() / 90) * 0.03 + Math.sin(performance.now() / 37) * 0.02, nether: true, bright: 0.14};
    }
    const f = (time % 24000) / 24000, a = f * Math.PI * 2, el = Math.sin(a);
    const w = G?.weather, rain = w?.rain || 0, thunder = w?.thunder || 0, flash = G?.flash > 0 ? 1 : 0;
    // the game's: the light from the sky goes down to 11/16 in rain and again in a thunderstorm
    const day = Math.max(0, Math.min(1, el * 2.2 + 0.45)) * (1 - rain * 5 / 16) * (1 - thunder * 5 / 16);
    const lerp = (x, y, t) => x.map((v, i) => v + (y[i] - v) * t);
    const grey = (c, k) => { const l = (c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11) * 0.6; return c.map(v => v * (1 - k) + l * k); };
    const glowAmt = Math.max(0, 1 - Math.abs(el) * 3.2) * (Math.cos(a) > 0 ? 0.9 : 1) * (1 - rain);
    let top = lerp([0.01, 0.015, 0.05], [0.47, 0.65, 1.0], day), horizon = lerp([0.03, 0.04, 0.09], [0.73, 0.83, 1.0], day);
    horizon = lerp(horizon, [0.95, 0.55, 0.3], glowAmt * 0.55);
    const b = G ? BIOMES[G.mirror.biome(Math.floor(G.body.x), Math.floor(G.body.z))] : null;
    if (b?.dry) { top = lerp(top, [0.5, 0.68, 0.95], 0.3 * day); }
    if (b?.cold) { top = lerp(top, [0.55, 0.68, 0.92], 0.25 * day); }
    if (rain) { top = grey(top, rain * 0.75); horizon = grey(horizon, rain * 0.75); }
    if (thunder) { top = grey(top, thunder * 0.5).map(v => v * (1 - thunder * 0.3)); horizon = grey(horizon, thunder * 0.5).map(v => v * (1 - thunder * 0.3)); }
    // a lightning flash lights everything for a moment
    if (flash) { top = lerp(top, [0.85, 0.87, 0.95], 0.75); horizon = lerp(horizon, [0.85, 0.87, 0.95], 0.75); }
    const dayLit = flash ? 1 : day;
    // 光影: some mornings (about half, each world its own) a mist lies in the low places, from before sunrise until the
    // sun is well up, thinner or thicker
    const tod = ((time % 24000) + 24000) % 24000, morning = Math.floor((time + 1500) / 24000);
    let roll = Math.imul(morning ^ (G?.meta?.seed || 0), 0x2c1b3c6d) ^ 0x297a2d39; roll = (Math.imul(roll ^ (roll >>> 15), 0x85ebca6b) >>> 0) / 4294967296;
    const lies = tod >= 22500 ? Math.min(1, (tod - 22500) / 1000) : tod < 3500 ? Math.min(1, (3500 - tod) / 2500) : 0;
    const mist = roll < 0.5 ? (0.45 + roll * 1.1) * lies * (1 - rain) : 0;
    // a rainbow for two minutes after a real rain has stopped (coming in over ten seconds, going over the last forty),
    // while the sun is up; where it shows is the sky's affair (round the point opposite the sun, so not at noon)
    const bowAge = G?.bowAt != null ? time - G.bowAt : 1e9, ease = (x, a, b) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const rainbow = bowAge >= 0 && bowAge < 2400 ? ease(bowAge, 0, 200) * (1 - ease(bowAge, 1600, 2400)) * Math.max(0, Math.min(1, el * 5)) * (1 - rain) : 0;
    return {
      daylight: dayLit, skyTop: top, horizon, fog: horizon, glow: [1, 0.48, 0.18], glowAmt, sunAngle: a, sunDir: [Math.cos(a), el, 0], stars: Math.max(0, 1 - day * 1.6) * (1 - rain),
      skyLight: lerp([0.62, 0.68, 0.95], [1, 1, 1], dayLit).map((v, i) => v * (1 - glowAmt * 0.15 * (i === 2 ? 1 : 0))),
      cloudColor: lerp([0.08, 0.09, 0.13], [1, 1, 1], day).map(v => v * (1 - rain * 0.45)), moonPhase: Math.floor(time / 24000) % 8, cloudShift: time * 0.03, sunMoon: 1 - rain,
      gamma: settings.gamma, wave: settings.wave, clouds: settings.clouds, time: performance.now() / 1000, flicker: 0.92 + Math.sin(performance.now() / 90) * 0.03 + Math.sin(performance.now() / 37) * 0.02,
      // for 光影: the storm, a lightning flash, and a snowy place (the aurora at night)
      thunder, flash: !!flash, cold: !!b?.cold, mist, wet: G?.wet || 0, rainbow,
    };
  }

  /** What falls on a column now: 'rain', 'snow' (cold places) or null (dry places, or no rain). */
  function fallsAt(x, z) {
    const G = getG();
    if (!G || G.dim === 'nether' || G.weather.rain < 0.2) return null;
    const b = BIOMES[G.mirror.biome(x, z)];
    return b?.dry ? null : b?.cold ? 'snow' : 'rain';
  }

  /** The highest block that stops rain on a column (cached for a second), +1. */
  function topAt(x, z) {
    const G = getG(), k = `${x},${z}`, c = G.tops.get(k);
    if (c && G.ticks - c[1] < 20) return c[0];
    let y = Math.min(MINY + HEIGHT - 1, Math.floor(G.body.y) + 40);
    while (y > MINY && !G.mirror.get(x, y, z)) y--;
    G.tops.set(k, [y + 1, G.ticks]);
    return y + 1;
  }

  /** The game's cycle: clear for half a day to a week, rain for half a day to a day; thunder on its own clock, only while it rains. */
  function weatherTick() {
    const G = getG();
    // no weather in the Nether
    if (G.dim === 'nether') { setRain(0); if (G.flash > 0) G.flash--; return; }
    const w = G.weather, rnd = n => Math.floor(Math.random() * n);
    if (rules().doWeatherCycle) {
      if (--w.thunderT <= 0) { w.thundering = !w.thundering; w.thunderT = w.thundering ? 3600 + rnd(12000) : 12000 + rnd(168000); }
      if (--w.rainT <= 0) { w.raining = !w.raining; w.rainT = w.raining ? 12000 + rnd(12000) : 12000 + rnd(168000); }
    }
    const toward = (v, t) => v < t ? Math.min(t, v + 0.01) : Math.max(t, v - 0.01);
    w.rain = toward(w.rain, w.raining ? 1 : 0); w.thunder = toward(w.thunder, w.raining && w.thundering ? 1 : 0);
    if (G.tops.size > 4000) G.tops.clear();
    if (G.flash > 0) G.flash--;
    for (let i = G.bolts.length - 1; i >= 0; i--) if (--G.bolts[i].life <= 0) G.bolts.splice(i, 1);
    // lightning now and then in a thunderstorm, somewhere it rains within 48 blocks
    if (w.thunder > 0.9 && Math.random() < 1 / 300) {
      const x = Math.floor(G.body.x + (Math.random() - 0.5) * 96), z = Math.floor(G.body.z + (Math.random() - 0.5) * 96);
      if (G.mirror.has(x, z) && fallsAt(x, z) === 'rain') strike(x + 0.5, topAt(x, z), z + 0.5);
    }
    // the hiss of rain, quieter under a roof
    const b = G.body, open = G.mirror.light(Math.floor(b.x), Math.floor(b.y + b.eye), Math.floor(b.z))[0] >= 14;
    setRain(fallsAt(Math.floor(b.x), Math.floor(b.z)) === 'rain' ? w.rain * (open ? 1 : 0.3) : 0);
    // how wet the ground is (光影: the puddles): wetting over half a minute of rain, drying over two minutes after it;
    // not where it snows or never rains
    const here = BIOMES[G.mirror.biome(Math.floor(b.x), Math.floor(b.z))], wetTo = here?.dry || here?.cold ? 0 : w.rain, wet = G.wet || 0;
    G.wet = wetTo > wet ? Math.min(wetTo, wet + 1 / 600) : Math.max(wetTo, wet - 1 / 2400);
    // a rainbow when a real rain has stopped
    if (w.rain >= 0.5 && fallsAt(Math.floor(b.x), Math.floor(b.z)) === 'rain') G.rained = true;
    if (G.rained && w.rain < 0.15) { G.rained = false; G.bowAt = G.time; }
    if (w.rain > 0.2) raindrops(Math.round(w.rain * (6 + w.thunder * 3)));
  }

  /**
   * Raindrops landing round the player (the game's rain splashes): n places within ten blocks where rain reaches the
   * ground, a few drops jumping off the top of what is there (off water a lighter splash; plants let it through).
   */
  function raindrops(n) {
    const G = getG(), bx = Math.floor(G.body.x), bz = Math.floor(G.body.z);
    for (let tries = n * 3; n > 0 && tries > 0; tries--) {
      const x = bx + Math.floor((Math.random() * 2 - 1) * 10), z = bz + Math.floor((Math.random() * 2 - 1) * 10);
      if (!G.mirror.has(x, z) || fallsAt(x, z) !== 'rain') continue;
      let y = topAt(x, z) - 1;
      if (Math.abs(y - G.body.y) > 20) continue;
      for (let k = 0; k < 4 && y > MINY; k++, y--) {
        const v = G.mirror.get(x, y, z), id = v & 0xFFF;
        if (!v) continue;
        if (id === ID.water) { G.ents.drip(x + Math.random(), y + 0.88, z + Math.random(), true); break; }
        const boxes = collisionBoxes(v);
        if (!boxes?.length) continue;
        const fx = Math.random(), fz = Math.random(), top = Math.max(...boxes.map(q => q[4]));
        G.ents.drip(x + fx, y + Math.min(1, top), z + fz, false);
        break;
      }
      n--;
    }
  }

  /** A lightning strike: a bolt, a flash, thunder; what is within three blocks is hit. */
  function strike(x, y, z) {
    const G = getG();
    G.bolts.push({x, y, z, life: 8, seed: 1 + Math.floor(Math.random() * 1e6)});
    G.flash = 3;
    const b = G.body, d = Math.hypot(b.x - x, b.z - z);
    play('thunder', 0, Math.max(0.35, 1 - d / 96));
    if (d < 3 && Math.abs(b.y - y) < 4) hurt(5, '被闪电击中了', null, 'lightning');
    // fire where it strikes, and on normal and hard a few round it (the game's)
    if (rules().doFireTick !== false) {
      const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z), more = difficulty() === 'normal' || difficulty() === 'hard';
      setFire(fx, fy, fz);
      if (more) for (let k = 0; k < 4; k++) setFire(fx + Math.floor(Math.random() * 3) - 1, fy + Math.floor(Math.random() * 3) - 1, fz + Math.floor(Math.random() * 3) - 1);
    }
    for (const m of [...G.mobs.list]) {
      if (m.dead || Math.hypot(m.x - x, m.z - z) >= 3 || Math.abs(m.y - y) >= 4) continue;
      // a pig struck becomes a zombified piglin (the game's)
      if (m.kind === 'pig') { G.mobs.list.splice(G.mobs.list.indexOf(m), 1); G.mobs.add('zombified_piglin', m.x, m.y, m.z, {yaw: m.yaw}); continue; }
      G.mobs.hurt(m, 5, null, 'lightning'); m.fire = 160;
    }
  }

  /** Fire put at (x, y, z) where it can be (the game's: only into air, over something solid or by something that
   *  burns); over soul sand it is soul fire. True if it was put. */
  function setFire(x, y, z) {
    const G = getG();
    if (!G.mirror.has(x, z) || G.mirror.get(x, y, z)) return false;
    const below = G.mirror.get(x, y - 1, z) & 0xFFF, soul = below === ID.soul_sand || below === ID.soul_soil;
    const burns = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => BLOCKS[G.mirror.get(x + dx, y + dy, z + dz) & 0xFFF]?.burn);
    if (!soul && !BLOCKS[below]?.solid && !burns) return false;
    setBlock(x, y, z, soul ? ID.soul_fire : ID.fire);
    return true;
  }

  /** The fire burning on the face of a block aimed at (the game's: hitting the block puts it out): [x, y, z] or null. */
  function fireOn(t) {
    const G = getG();
    const [dx, dy, dz] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]][t.face] || [0, 1, 0], v = G.mirror.get(t.x + dx, t.y + dy, t.z + dz) & 0xFFF;
    return v === ID.fire || v === ID.soul_fire ? [t.x + dx, t.y + dy, t.z + dz] : null;
  }

  return {environment, fallsAt, topAt, weatherTick, raindrops, strike, setFire, fireOn};
}

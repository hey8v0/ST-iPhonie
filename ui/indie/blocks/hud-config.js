// Low-coupling Blocks settings persistence, HUD icon sprites, sign/dye constants, and pure geometry helpers
// extracted from ui/indie/blocks/main.js (R8A). Zero per-frame allocations; render/tick lifecycle stays in main.js.

export const SET_KEY = 'st-iphonie-blocks-settings';

export function defaultBlockSettings(isTouch) {
  return {
    dist: isTouch ? 5 : 8,
    fov: 70,
    sens: 1,
    gamma: 0.5,
    volume: 0.7,
    scale: isTouch ? 0.7 : 1,
    wave: true,
    clouds: true,
    bob: true,
    autoJump: true,
    shaders: isTouch ? 'low' : 'mid',
    lod: isTouch ? 48 : 96,
  };
}

function resolveDefaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadBlockSettings(isTouch, storage = undefined) {
  const settings = defaultBlockSettings(isTouch);
  try {
    const store = storage === undefined ? resolveDefaultStorage() : storage;
    if (!store) return settings;
    Object.assign(settings, JSON.parse(store.getItem(SET_KEY) || '{}'));
  } catch {}
  return settings;
}

export function saveBlockSettings(settings, storage = undefined) {
  try {
    const store = storage === undefined ? resolveDefaultStorage() : storage;
    if (!store) return;
    store.setItem(SET_KEY, JSON.stringify(settings));
  } catch {}
}

export function sprite9(rows, pal) {
  const c = document.createElement('canvas'); c.width = c.height = 9;
  const g = c.getContext('2d');
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (pal[ch]) { g.fillStyle = pal[ch]; g.fillRect(x, y, 1, 1); } }));
  return c;
}

const HEART = ['.oo...oo.', 'oRRo.oRRo', 'oRWRoRRRo', 'oRRRRRRRo', 'oRRRRRRRo', '.oRRRRRo.', '..oRRRo..', '...oRo...', '....o....'];
const FOOD = ['....ooo..', '...oMMMo.', '..oMMWMMo', '..oMMMMMo', '..oMMMMo.', '.oBoMMo..', 'oBBo.oo..', 'oBo......', '.o.......'];
const AIR = ['..ooooo..', '.oBBBBBo.', 'oBWWBBBBo', 'oBWBBBBBo', 'oBBBBBBBo', 'oBBBBBBBo', 'oBBBBBBBo', '.oBBBBBo.', '..ooooo..'];
const VEST = ['.oo...oo.', 'oWSo.oSSo', 'oWSSoSSSo', 'oSSSSSSSo', '.oSSSSSo.', '.oSSSSSo.', '.oSSSSSo.', '.oSSSSSo.', '..ooooo..'];
const half = (rows, keepLeft) => rows.map(r => [...r].map((ch, x) => (keepLeft ? x > 4 : x < 4) && ch !== 'o' && ch !== '.' ? 'E' : ch).join(''));

export function createHudSprites() {
  const HUD_PICS = {
    heartFull: sprite9(HEART, {o: '#1b0b0b', R: '#d42a2a', W: '#ff9a9a'}), heartHalf: sprite9(half(HEART, true), {o: '#1b0b0b', R: '#d42a2a', W: '#ff9a9a', E: '#3a1212'}),
    heartEmpty: sprite9(HEART, {o: '#1b0b0b', R: '#3a1212', W: '#3a1212'}),
    foodFull: sprite9(FOOD, {o: '#2a1406', M: '#b5652a', W: '#e8a060', B: '#efe6d2'}), foodHalf: sprite9(half(FOOD, false), {o: '#2a1406', M: '#b5652a', W: '#e8a060', B: '#efe6d2', E: '#3a2410'}),
    foodEmpty: sprite9(FOOD, {o: '#2a1406', M: '#3a2410', W: '#3a2410', B: '#3a2410'}),
    air: sprite9(AIR, {o: '#0a2a5a', B: '#3a8ee8', W: '#cfe8ff'}),
    armorFull: sprite9(VEST, {o: '#141414', S: '#d6d6d6', W: '#ffffff'}), armorHalf: sprite9(half(VEST, true), {o: '#141414', S: '#d6d6d6', W: '#ffffff', E: '#3c3c3c'}),
    armorEmpty: sprite9(VEST, {o: '#141414', S: '#3c3c3c', W: '#3c3c3c'}),
    absorbFull: sprite9(HEART, {o: '#1f1503', R: '#e6b422', W: '#fff3a0'}), absorbHalf: sprite9(half(HEART, true), {o: '#1f1503', R: '#e6b422', W: '#fff3a0', E: '#3a2a08'}),
  };
  const HUD_URL = Object.fromEntries(Object.entries(HUD_PICS).map(([k, c]) => [k, c.toDataURL()]));
  return { HUD_PICS, HUD_URL };
}

export const CAGE_AXIS = [0.5, 1, 0.5].map(v => v / Math.hypot(0.5, 1, 0.5));

export function axisTurns([ux, uy, uz], a) {
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  const r00 = t * ux * ux + c, r10 = t * ux * uy + s * uz, r20 = t * ux * uz - s * uy, r21 = t * uy * uz + s * ux, r22 = t * uz * uz + c;
  return [Math.atan2(r21, r22), -Math.asin(Math.max(-1, Math.min(1, r20))), Math.atan2(r10, r00)];
}

export function cutFrames(strip) {
  const w = strip.width, fh = Math.max(1, w / 2), n = Math.max(1, Math.floor(strip.height / fh));
  return Array.from({length: n}, (_, i) => { const c = document.createElement('canvas'); c.width = w; c.height = fh; c.getContext('2d').drawImage(strip, 0, i * fh, w, fh, 0, 0, w, fh); return c; });
}

export const SIGN_KIND = {
  sign: {skin: 'sign', s: 2 / 3, board: [-12, -14, 12, -2], pic: [192, 96], font: 16, gap: 20, limit: 180},
  wall_sign: {skin: 'sign', s: 2 / 3, board: [-12, -14, 12, -2], pic: [192, 96], font: 16, gap: 20, limit: 180},
  hanging_sign: {skin: 'hanging', s: 1, board: [-7, 0, 7, 10], pic: [140, 100], font: 15, gap: 20, limit: 126},
  wall_hanging_sign: {skin: 'hanging', s: 1, board: [-7, 0, 7, 10], pic: [140, 100], font: 15, gap: 20, limit: 126},
};

export const signFont = px => `bold ${px}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`;

export const SIGN_INK = {
  white: 0xffffff, orange: 0xff681f, magenta: 0xff00ff, light_blue: 0x9ac0cd, yellow: 0xffff00, lime: 0xbfff00, pink: 0xff69b4, gray: 0x808080,
  light_gray: 0xd3d3d3, cyan: 0x00ffff, purple: 0xa020f0, blue: 0x0000ff, brown: 0xa52a2d, green: 0x00ff00, red: 0xff0000, black: 0x000000,
};

export const rgb = n => `rgb(${n >> 16 & 255},${n >> 8 & 255},${n & 255})`;
export const darker = n => (Math.floor((n >> 16 & 255) * 0.4) << 16) | (Math.floor((n >> 8 & 255) * 0.4) << 8) | Math.floor((n & 255) * 0.4);

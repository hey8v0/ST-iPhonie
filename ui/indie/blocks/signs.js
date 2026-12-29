// Standing, wall, and hanging signs (rendering, dyeing, text editing, and placement) for 方块世界.
// Extracted from ui/indie/blocks/main.js during R4-F.
import {BLOCKS, ID, MINY, withMeta} from './blocks.js';
import {buildModel} from './models.js';
import {collisionBoxes} from './shapes.js';
import {play} from './sound.js';
import {SIGN_INK, SIGN_KIND, darker, rgb, signFont} from './hud-config.js';

export const SIGN = new Uint8Array(4096);
for (const b of BLOCKS) if (SIGN_KIND[b.shape]) SIGN[b.id] = 1;

const DYES = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];

export function createSignSystem({getG, getRenderer, getSkinSizes, getPaused, getInvUI, getChatEl, getInput, $, useUp, setBlock}) {
  const signPics = new Map();
  let signEl = null;

  /** The signs in a column the worker sent (as the campfires are kept). */
  function signsIn(m) {
    const G = getG(), found = [];
    m.sections.forEach((s, si) => { if (s) for (let i = 0; i < 4096; i++) if (SIGN[s[i] & 0xFFF]) found.push([m.cx * 16 + (i & 15), MINY + si * 16 + (i >> 8), m.cz * 16 + (i >> 4 & 15)]); });
    const k = `${m.cx},${m.cz}`;
    if (found.length) G.signs.set(k, found); else G.signs.delete(k);
  }

  /**
   * How a sign stands: the way its front faces ([dx, dz]), its middle as the board is drawn from, and whether it is on
   * a wall (the game's: standing, sixteen ways, the board over a post; on a wall, the board against it, lower down).
   */
  function signPose(x, y, z, v) {
    const G = getG(), m = v >>> 12, shape = BLOCKS[v & 0xFFF].shape;
    if (shape === 'sign') { const a = m * Math.PI / 8; return {model: 'sign', d: [-Math.sin(a), Math.cos(a)], at: [x + 0.5, y - 0.5, z + 0.5]}; }
    if (shape === 'wall_sign') { const [sx, sz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][m & 3]; return {model: 'wall_sign', d: [-sx, -sz], at: [x + 0.5 + sx * 0.4375, y - 0.8125, z + 0.5 + sz * 0.4375]}; }
    // hanging: its top at the block's top; under less than a full block its chains meet in a V
    if (shape === 'hanging_sign') {
      const a = m * Math.PI / 8, above = G.mirror.get(x, y + 1, z), full = !!above && (collisionBoxes(above) || []).some(q => q[0] === 0 && q[2] === 0 && q[3] === 1 && q[5] === 1 && q[1] === 0);
      return {model: full ? 'hanging_sign' : 'hanging_sign_v', d: [-Math.sin(a), Math.cos(a)], at: [x + 0.5, y - 0.875, z + 0.5]};
    }
    return {model: 'wall_hanging_sign', d: [[1, 0], [-1, 0], [0, 1], [0, -1]][m & 3], at: [x + 0.5, y - 0.875, z + 0.5]};
  }

  /** A side's words drawn for the board (192×96: two pixels to the game's text unit; four lines ten units apart). */
  function signPicture(k, side, text, kind) {
    const renderer = getRenderer();
    const state = JSON.stringify(text) + kind.font, had = signPics.get(`${k}|${side}`);
    if (had?.state === state) return had.name;
    const c = had?.canvas || document.createElement('canvas'), g = c.getContext('2d'), [W, H] = kind.pic;
    c.width = W; c.height = H; g.clearRect(0, 0, W, H);
    g.font = signFont(kind.font); g.textAlign = 'center'; g.textBaseline = 'middle';
    const ink = SIGN_INK[text.color] ?? 0, fill = text.glow ? (text.color === 'black' ? 0xf0ebcc : ink) : darker(ink);
    text.lines.forEach((line, i) => {
      if (!line) return;
      const y = H / 2 + (i - 1.5) * kind.gap;
      if (text.glow) { g.lineWidth = 4; g.strokeStyle = rgb(text.color === 'black' ? 0 : darker(ink)); g.strokeText(line, W / 2, y); }
      g.fillStyle = rgb(fill); g.fillText(line, W / 2, y);
    });
    const name = `signtext:${k}:${side}`;
    renderer.setImage(`mob:${name}`, c);
    signPics.set(`${k}|${side}`, {state, canvas: c, name});
    return name;
  }

  /** The signs near: the board (and post) in its wood, and the words on either side over it. */
  function signModels(view, light) {
    const G = getG(), skinSizes = getSkinSizes(), out = [];
    for (const list of G.signs.values()) for (const [x, y, z] of list) {
      const v = G.mirror.get(x, y, z), b = BLOCKS[v & 0xFFF];
      if (!SIGN[v & 0xFFF] || Math.hypot(x + 0.5 - G.body.x, z + 0.5 - G.body.z) > 64) continue;
      const kind = SIGN_KIND[b.shape], s = kind.s, k16 = s / 16, {model, d, at} = signPose(x, y, z, v), yaw = Math.atan2(-d[0], -d[1]), cy = Math.cos(yaw), sy = Math.sin(yaw), [sky, blk] = light(x, y, z);
      const ox = at[0] - view.x, oy = at[1] - view.y, oz = at[2] - view.z, skin = `${kind.skin}_${b.signWood}`;
      out.push({skin, verts: new Float32Array(buildModel(model, {}, {x: ox, y: oy, z: oz, yaw, s}, [], skinSizes[skin])), light: [sky, blk], tint: [1, 1, 1], hurt: 0, white: 0});
      // the words: a sheet over each face of the board (the game's model space, as buildModel places it)
      const tile = G.tiles[`${x},${y},${z}`];
      if (tile?.kind !== 'sign') continue;
      for (const [side, mz] of [['front', -1.12], ['back', 1.12]]) {
        const text = tile[side];
        if (!text?.lines.some(Boolean)) continue;
        const name = signPicture(`${x},${y},${z}`, side, text, kind), place = (mx, my) => { const lx = -mx * k16, ly = (24 - my) * k16, lz = mz * k16; return [ox + lx * cy + lz * sy, oy + ly, oz - lx * sy + lz * cy]; };
        // (read from in front of that side: the back's turned the other way)
        const [bx0, by0, bx1, by1] = kind.board, L = side === 'front' ? bx0 : bx1, R = side === 'front' ? bx1 : bx0, corners = [[L, by0, 0, 0], [R, by0, 1, 0], [R, by1, 1, 1], [L, by1, 0, 1]], vs = [];
        for (const order of [[0, 1, 2, 3], [3, 2, 1, 0]]) for (const i of order) { const [mx, my, u, w] = corners[i]; vs.push(...place(mx, my), u, w, 1); }
        out.push({skin: name, verts: new Float32Array(vs), light: text.glow ? [15, 15] : [sky, blk], tint: [1, 1, 1], hurt: 0, white: 0, noShadow: true});
      }
    }
    return out;
  }

  /** Which side of a sign the player is on: its front or its back. */
  function signSide(x, y, z, v) { const G = getG(), {d} = signPose(x, y, z, v); return (G.body.x - (x + 0.5)) * d[0] + (G.body.z - (z + 0.5)) * d[1] >= 0 ? 'front' : 'back'; }

  /** Using a sign: a dye colours the words on the side the player is at, a glow ink sac makes them glow (an ink sac
   *  puts that out) — only where something is written; anything else opens that side to write on (the game's). */
  function signUse(t, s) {
    const G = getG(), k = `${t.x},${t.y},${t.z}`, side = signSide(t.x, t.y, t.z, t.v), tile = G.tiles[k], text = tile?.[side];
    const dye = s && DYES.find(c => s.id === `${c}_dye`);
    if (text?.lines.some(Boolean) && (dye || s?.id === 'glow_ink_sac' || s?.id === 'ink_sac')) {
      if (dye && text.color !== dye) text.color = dye;
      else if (s.id === 'glow_ink_sac' && !text.glow) text.glow = true;
      else if (s.id === 'ink_sac' && text.glow) text.glow = false;
      else return;
      useUp(); play(s.id === 'ink_sac' ? 'splash' : 'pop');
      return;
    }
    editSign(k, side);
  }

  /** Writing on a sign: its side's four lines over a picture of it (each only as long as fits; the sign shows them as
   *  they are typed). Enter goes to the next line, on the last one (or 完成) it is done; Esc is done too. */
  function editSign(k, side) {
    const G = getG(), invUI = getInvUI(), input = getInput();
    if (!G || G.dead || getPaused() || invUI.open || getChatEl() || signEl) return;
    const [x, y, z] = k.split(',').map(Number), b = BLOCKS[G.mirror.get(x, y, z) & 0xFFF];
    if (!SIGN[b.id]) return;
    const tile = G.tiles[k] ||= {kind: 'sign'}, text = tile[side] ||= {lines: ['', '', '', ''], color: 'black', glow: false};
    input.enabled = false; input.unlock();
    const kind = SIGN_KIND[b.shape], hanging = kind.skin === 'hanging', el = signEl = document.createElement('div');
    const wood = (hanging ? {oak: '#b49156', spruce: '#7c5c37', birch: '#c8b67e', jungle: '#b18559', acacia: '#ae5c3b', dark_oak: '#6f5232', mangrove: '#783a35', cherry: '#d79b9b', bamboo: '#d7c35c'}
      : {oak: '#b8945f', spruce: '#82603a', birch: '#d7c185', jungle: '#b88764', acacia: '#ba6337', dark_oak: '#6a4628', mangrove: '#8a4440', cherry: '#e2b2a8', bamboo: '#d6c25a'})[b.signWood];
    el.className = 'signedit';
    el.innerHTML = `<div class="board" style="--wood:${wood}">${text.lines.map((l, i) => `<input type="text" autocomplete="off" spellcheck="false" data-i="${i}" aria-label="第 ${i + 1} 行">`).join('')}</div><button type="button">完成</button>`;
    $('.chatlog').after(el);
    const boxes = [...el.querySelectorAll('input')], g = document.createElement('canvas').getContext('2d');
    g.font = signFont(kind.font);
    const close = () => {
      if (signEl !== el) return;
      el.remove(); signEl = null;
      if (!tile.front?.lines.some(Boolean) && !tile.back?.lines.some(Boolean)) delete G.tiles[k];
      if (getG() && !getPaused() && !getG().dead) { input.enabled = true; if (input.mode !== 'touch') input.lock(); }
    };
    boxes.forEach((box, i) => {
      box.value = text.lines[i];
      box.addEventListener('input', () => { while (box.value && g.measureText(box.value).width > kind.limit) box.value = box.value.slice(0, -1); text.lines[i] = box.value; });
      box.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && i === 3)) { e.preventDefault(); close(); }
        else if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); boxes[(i + 1) % 4].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); boxes[(i + 3) % 4].focus(); }
      });
    });
    el.querySelector('button').addEventListener('click', close);
    setTimeout(() => boxes[0].focus(), 0);
  }

  /**
   * A sign put down: standing on the top of a block (turned to face the player, sixteen ways) or on the side of one
   * (against it); not under a ceiling, and only on something solid. Then it is written on. True if it was put.
   */
  function placeSign(t, b) {
    if (b.shape === 'hanging_sign') return placeHangingSign(t, b);
    if (t.face === 3) return false;
    const G = getG();
    const [nx, ny, nz] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]][t.face], tb = BLOCKS[t.v & 0xFFF];
    const into = tb.replace, x = into ? t.x : t.x + nx, y = into ? t.y : t.y + ny, z = into ? t.z : t.z + nz, here = G.mirror.get(x, y, z);
    if (here && !BLOCKS[here & 0xFFF].replace) return false;
    let v;
    if (t.face === 2 || into) {
      const under = G.mirror.get(x, y - 1, z);
      if (!under || !BLOCKS[under & 0xFFF].solid) return false;
      const deg = ((G.body.yaw * 180 / Math.PI) % 360 + 360) % 360;
      v = withMeta(b.id, Math.floor(16 - deg / 22.5 + 0.5) & 15);
    } else {
      if (!tb.solid) return false;
      v = withMeta(ID[b.wallSign], [3, 1, 0, 0, 0, 2][t.face]);
    }
    setBlock(x, y, z, v);
    delete G.tiles[`${x},${y},${z}`];
    setTimeout(() => editSign(`${x},${y},${z}`, 'front'), 0);
    return true;
  }

  /**
   * A hanging sign put up: under a block (or a fence, a wall, a chain …) hanging on its chains — under a full block
   * turned the four ways nearest to facing the player, under anything else sixteen ways; on the side of a block, on a bar
   * out of it, its face across the way to the player. Not on a floor. Then it is written on.
   */
  function placeHangingSign(t, b) {
    if (t.face === 2) return false;
    const G = getG();
    const [nx, ny, nz] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]][t.face], tb = BLOCKS[t.v & 0xFFF];
    const x = t.x + nx, y = t.y + ny, z = t.z + nz, here = G.mirror.get(x, y, z), holds = tb.solid || ['fence', 'stonewall', 'chain', 'pane', 'gate'].includes(tb.shape);
    if ((here && !BLOCKS[here & 0xFFF].replace) || !holds) return false;
    let v;
    if (t.face === 3) {
      const full = (collisionBoxes(t.v) || []).some(q => q[0] === 0 && q[2] === 0 && q[3] === 1 && q[5] === 1 && q[1] === 0), deg = ((G.body.yaw * 180 / Math.PI) % 360 + 360) % 360;
      let r = Math.floor(16 - deg / 22.5 + 0.5) & 15;
      if (full && !G.body.sneaking) r = (Math.round(r / 4) * 4) & 15;
      v = withMeta(b.id, r);
    } else {
      // its face looks across the bar, toward the player's side
      const across = [[nz, -nx], [-nz, nx]], toPlayer = [G.body.x - (x + 0.5), G.body.z - (z + 0.5)], d = across[0][0] * toPlayer[0] + across[0][1] * toPlayer[1] >= 0 ? across[0] : across[1];
      v = withMeta(ID[b.wallSign], [[1, 0], [-1, 0], [0, 1], [0, -1]].findIndex(([a, c]) => a === d[0] && c === d[1]));
    }
    setBlock(x, y, z, v);
    delete G.tiles[`${x},${y},${z}`];
    setTimeout(() => editSign(`${x},${y},${z}`, 'front'), 0);
    return true;
  }

  return {signsIn, signPose, signPicture, signModels, signSide, signUse, editSign, placeSign, placeHangingSign};
}

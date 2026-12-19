// 合成大西瓜: drop fruit into a box; two of the same that touch become the next bigger one, two watermelons… no more.
// Fruit piling over the line for a moment ends the game. Pre-baked offscreen fruit sprites + sub-stepped squared-distance
// physics keep 60fps butter-smooth even with dense fruit piles on mobile.
import {canvas, color, loop, rand, density} from './kit.js';

const FRUITS = ['🍒', '🍓', '🍇', '🍊', '🍋', '🍎', '🍐', '🍑', '🍍', '🥥', '🍉'];
const TINTS = ['#ffb3c1', '#ff8fa3', '#c9a7ff', '#ffc078', '#fff3b0', '#ff8787', '#c0eb75', '#ffd8a8', '#fff0b8', '#e9d8c4', '#8ce99a'];
const RIMS = ['#e66d85', '#e05772', '#9b74e8', '#e88b35', '#ddb628', '#d94f4f', '#8bc34a', '#e8a264', '#dfb13b', '#bfa58a', '#3fa852'];
const SIZE = [11, 15, 20, 25, 31, 37, 43, 51, 59, 68, 78];

/**
 * One step of the box (dt in 1/60 s): gravity, walls, fruit pushing each other apart; two alike that touch merge into
 * the next one (returned in merged as its kind, for the score and a sound). w, h: the box; k: radii scale.
 */
export function step(fruits, {w, h, k = 1, dt = 1, onMerge}) {
  const merged = [];
  const n0 = fruits.length;
  for (let i = 0; i < n0; i++) {
    const f = fruits[i];
    if (f.squash) f.squash = f.squash < .002 ? 0 : f.squash * .74;
    f.vy += 0.35 * dt;
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    f.vx *= 0.992;
  }
  for (let pass = 0; pass < 4; pass++) {
    const len = fruits.length;
    for (let i = 0; i < len; i++) {
      const f = fruits[i];
      if (f.gone) continue;
      const r = SIZE[f.kind] * k;
      if (f.x < r) { f.x = r; f.vx = Math.abs(f.vx) * 0.28; }
      else if (f.x > w - r) { f.x = w - r; f.vx = -Math.abs(f.vx) * 0.28; }
      if (f.y > h - r) {
        f.y = h - r;
        if (f.vy > 2) f.squash = Math.min(.18, f.vy*.026);
        f.vy = Math.abs(f.vy) < 0.35 ? 0 : -Math.abs(f.vy) * 0.14;
        f.vx *= 0.88;
        if (Math.abs(f.vx) < 0.03) f.vx = 0;
      }
    }
    const curLen = fruits.length;
    for (let i = 0; i < curLen; i++) {
      const a = fruits[i];
      if (a.gone) continue;
      const ra = SIZE[a.kind] * k;
      for (let j = i + 1; j < curLen; j++) {
        const b = fruits[j];
        if (b.gone) continue;
        const rb = SIZE[b.kind] * k;
        const sumR = ra + rb;
        const dx = b.x - a.x;
        if (dx >= sumR || dx <= -sumR) continue;
        const dy = b.y - a.y;
        if (dy >= sumR || dy <= -sumR) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 >= sumR * sumR) continue;
        if (a.kind === b.kind && a.kind < FRUITS.length - 1) {
          a.gone = b.gone = true;
          const kind = a.kind + 1;
          fruits.push({
            x: (a.x + b.x) * 0.5,
            y: (a.y + b.y) * 0.5,
            vx: (a.vx + b.vx) * 0.45,
            vy: Math.min(a.vy, b.vy) - 1,
            kind,
            born: 0,
            pop: 1,
          });
          merged.push(kind);
          onMerge?.(fruits[fruits.length-1]);
          break;
        }
        const d = Math.sqrt(d2) || 0.01;
        const nx = dx / d, ny = dy / d, over = sumR - d;
        const ma = ra * ra, mb = rb * rb, share = mb / (ma + mb);
        a.x -= nx * over * share; a.y -= ny * over * share;
        b.x += nx * over * (1 - share); b.y += ny * over * (1 - share);
        const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (rel < -2) a.squash = b.squash = Math.min(.14, -rel * Math.abs(ny)*.022);
        if (rel < 0) {
          const p = rel * 1.08;
          a.vx += nx * p * (1 - share); a.vy += ny * p * (1 - share);
          b.vx -= nx * p * share; b.vy -= ny * p * share;
        }
      }
    }
    let write = 0;
    for (let i = 0; i < fruits.length; i++) {
      if (!fruits[i].gone) fruits[write++] = fruits[i];
    }
    fruits.length = write;
  }
  return merged;
}

/** Pre-bakes all 11 fruit spheres + color emoji once onto ONE single DPR atlas canvas (1 GPU texture instead of 11 separate canvases). */
function buildFruitSprites(doc, k, ratio) {
  const pad = 2, gap = 2;
  const cells = [];
  let cursorX = 0, maxH = 0;
  for (let kind = 0; kind < FRUITS.length; kind++) {
    const r = SIZE[kind] * k;
    const logical = Math.ceil((r + pad) * 2);
    const px = Math.ceil(logical * ratio);
    cells.push({kind, r, logical, px, sx: cursorX});
    cursorX += px + gap;
    if (px > maxH) maxH = px;
  }
  const atlas = doc.createElement('canvas');
  atlas.width = Math.max(1, cursorX);
  atlas.height = Math.max(1, maxH);
  const og = atlas.getContext?.('2d');
  if (!og) return null;
  const items = [];
  for (const cell of cells) {
    const {kind, r, logical, px, sx} = cell;
    og.save?.();
    og.translate?.(sx, 0);
    og.scale?.(ratio, ratio);
    const cx = logical * 0.5, cy = logical * 0.5;
    const grad = og.createRadialGradient?.(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r);
    if (grad) {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.28, TINTS[kind]);
      grad.addColorStop(1, TINTS[kind]);
      og.fillStyle = grad;
    } else {
      og.fillStyle = TINTS[kind];
    }
    og.beginPath(); og.arc(cx, cy, r, 0, Math.PI * 2); og.fill();
    og.strokeStyle = RIMS[kind];
    og.lineWidth = Math.max(1.2, r * 0.06);
    og.stroke();
    // Reset fillStyle to opaque so color emoji glyphs are not faded by translucent highlight alpha.
    og.fillStyle = '#000';
    // Pre-rasterized emoji glyph (baked once, drawn via single-atlas GPU drawImage thereafter!)
    og.font = `${Math.round(r * 1.28)}px system-ui, "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
    og.textAlign = 'center';
    og.textBaseline = 'middle';
    og.fillText(FRUITS[kind], cx, cy + r * 0.06);
    // Crisp glossy glass highlight on top of the sphere (baked once into the atlas — zero runtime cost).
    og.fillStyle = 'rgba(255,255,255,0.42)';
    og.beginPath();
    if (og.ellipse) og.ellipse(cx - r * 0.3, cy - r * 0.34, r * 0.24, r * 0.14, -0.55, 0, Math.PI * 2);
    else og.arc(cx - r * 0.28, cy - r * 0.3, Math.max(2, r * 0.22), 0, Math.PI * 2);
    og.fill();
    og.fillStyle = 'rgba(255,255,255,0.28)';
    og.beginPath(); og.arc(cx - r * 0.44, cy - r * 0.12, Math.max(1.5, r * 0.07), 0, Math.PI * 2); og.fill();
    og.restore?.();
    items.push({sx, sy: 0, sw: px, sh: px, size: logical, half: logical * 0.5});
  }
  return {atlas, items};
}

export default {
  id: 'suika', name: '合成大西瓜', icon: 'melon', art: '🍉', accent: '#49bf58', accentLight: '#f2ffc4', note: '两个一样的合成大的', live: true,
  how: '左右拖动选位置，松手（或点一下）把水果扔下去；相同水果碰到会合成。每合成 3 次就能和下一个水果交换，别让水果堆过红线。',
  make({doc, win, host, api, saved}) {
    const w = Math.min(340, Math.max(240, host.clientWidth || 300)), h = Math.round(w * 1.35), k = w / 320, line = 70 * k;
    const {canvas: c, g} = canvas(doc, w, h, {alpha: false});
    c.className = 'game-canvas';
    c.style.touchAction = 'none';
    host.append(c);
    const ratio = density(win);
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const tools = doc.createElement('div');
    tools.className = 'fruit-tools';
    tools.innerHTML = '<span>下一个 <b></b></span><button type="button" class="chip-button"></button>';
    host.append(tools);
    const preview = tools.querySelector('b'), swap = tools.querySelector('button');
    const sprites = g ? buildFruitSprites(doc, k, ratio) : null;
    let fruits, next, aim, score, cool, overTime, over, particles = [];
    const pickNext = () => rand(5);
    let queued, charge, resting = 0, paused = !!saved, acc = 0;
    function updateTray() {
      preview.textContent = FRUITS[queued];
      swap.disabled = charge < 3;
      swap.textContent = charge >= 3 ? '交换水果' : '合成充能 ' + charge + '/3';
    }
    function clampAim() {
      const rad = SIZE[next] * k;
      aim = Math.max(rad, Math.min(w - rad, aim));
    }
    swap.addEventListener('click', () => {
      if (over || paused || charge < 3) return;
      [queued, next] = [next, queued]; charge = 0;
      clampAim(); updateTray(); draw(); api.sound?.('tap');
    });
    let cachedRect = null;
    const refreshRect = () => { cachedRect = c.getBoundingClientRect(); return cachedRect; };

    function burstAt(f) { if (!reduced()) spawnJuice(f.x, f.y, f.kind); }
    function spawnJuice(x, y, kind) {
      const col = RIMS[kind] || '#ffd43b';
      for (let i = 0; i < 6 && particles.length < 24; i++) {
        const ang = (Math.PI * 2 * i) / 6 + Math.random() * 0.5;
        const spd = 1.4 + Math.random() * 2.2;
        particles.push({x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 0.8, r: 2 + Math.random() * 2.2, col, age: 0, life: 280});
      }
    }

    const tick = loop(win, dt => {
      // Integrate on a fixed clock. A 120 Hz display must not double damping and collision passes.
      acc += Math.min(dt, 50);
      const totalSteps = Math.floor(acc * .06 + 1e-7);
      if (!totalSteps) return;
      dt = totalSteps * (1000 / 60);
      acc -= dt;
      for (const f of fruits) { f.oldX = f.x; f.oldY = f.y; }
      cool = Math.max(0, cool - dt);
      for (let i = 0; i < fruits.length; i++) {
        fruits[i].born += dt;
        if (fruits[i].pop > 0) fruits[i].pop = Math.max(0, fruits[i].pop - dt / 180);
      }
      let scoreChanged = false;
      for (let s = 0; s < totalSteps; s++) {
        const mergedKinds = step(fruits, {w, h, k, onMerge:burstAt});
        for (let m = 0; m < mergedKinds.length; m++) {
          const kind = mergedKinds[m];
          score += (kind + 1) * 2;
          charge = Math.min(3, charge + 1);
          scoreChanged = true;
          api.sound?.('merge', {value: 2 ** (kind + 1)});
          if (kind === FRUITS.length - 1) api.sound?.('win');
        }
      }
      if (scoreChanged) { api.score(score); updateTray(); }

      // Update juice particles in-place
      let pw = 0;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx * totalSteps; p.y += p.vy * totalSteps; p.vy += 0.12 * totalSteps; p.age += dt;
        if (p.age < p.life) particles[pw++] = p;
      }
      particles.length = pw;

      // Over the line (not a fruit just dropped) for 1.5 s: the end.
      let high = false;
      for (let i = 0; i < fruits.length; i++) {
        const f = fruits[i];
        if (f.born > 1200 && f.y - SIZE[f.kind] * k < line && Math.abs(f.vy) < 1.5) { high = true; break; }
      }
      overTime = high ? overTime + dt : 0;
      if (overTime > 1500) {
        over = true;
        tick.stop();
        draw();
        let maxKind = 0;
        for (let i = 0; i < fruits.length; i++) if (fruits[i].kind > maxKind) maxKind = fruits[i].kind;
        api.over({score, text: `最大合成到了 ${FRUITS[maxKind]}`});
        return;
      }
      draw();
      // Keep the loss timer alive while ANY newly dropped fruit still straddles the line.
      const stable = !cool && !particles.length && !high && !scoreChanged && fruits.every(f =>
        f.y - SIZE[f.kind] * k >= line && !f.pop &&
        Math.abs(f.x - f.oldX) + Math.abs(f.y - f.oldY) < .045 * totalSteps);
      resting = stable ? resting + dt : 0;
      if (resting > 350) { tick.stop(); api.save?.(); }
    });

    function drawFruit(x, y, kind, pop = 0, squash = 0) {
      const spr = sprites?.items?.[kind];
      if (spr) {
        const scale = pop > 0 && !reduced() ? 1 + Math.sin(pop * Math.PI) * 0.14 : 1;
        const size = spr.size * scale, stretch = reduced() ? 1 : 1 + squash;
        const width = size*stretch, height = size/stretch;
        g.drawImage(sprites.atlas, spr.sx, spr.sy, spr.sw, spr.sh, Math.round(x - width/2), Math.round(y - height/2), Math.round(width), Math.round(height));
        return;
      }
      const r = SIZE[kind] * k;
      g.fillStyle = TINTS[kind]; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }

    function draw() {
      if (!g) return;
      g.fillStyle = color(host, '--card2', '#fff8ef'); g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(252,165,96,.12)'; g.fillRect(0, 0, w, line);
      g.strokeStyle = '#ff6b6b'; g.setLineDash([6, 6]); g.globalAlpha = overTime ? 0.9 : 0.4;
      g.beginPath(); g.moveTo(0, line); g.lineTo(w, line); g.stroke();
      g.setLineDash([]); g.globalAlpha = 1;
      if (!over) {
        const r = SIZE[next] * k;
        g.globalAlpha = 0.22; g.fillStyle = color(host, '--ink2', '#888');
        g.fillRect(aim - 0.5, line, 1, h - line);
        g.globalAlpha = 1;
        drawFruit(aim, line - r - 6, next, 0);
      }
      for (let i = 0; i < fruits.length; i++) {
        const f = fruits[i];
        drawFruit(f.x, f.y, f.kind, f.pop || 0, f.squash);
      }
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        g.globalAlpha = Math.max(0, 1 - p.age / p.life);
        g.fillStyle = p.col;
        g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;
    }

    const toX = e => {
      const r = cachedRect || refreshRect();
      const rad = SIZE[next] * k;
      if (!r || !r.width) return aim;
      return Math.max(rad, Math.min(w - rad, (e.clientX - r.left) / r.width * w));
    };
    let down = false;
    function aimAt(e) {
      aim = toX(e);
      if (!tick.running && !aimFrame) aimFrame = win.requestAnimationFrame(() => { aimFrame = 0; if (!tick.running) draw(); });
    }
    let aimFrame = 0;
    c.addEventListener('pointerdown', e => { if (over || paused) return; refreshRect(); down = true; aimAt(e); c.setPointerCapture?.(e.pointerId); });
    c.addEventListener('pointermove', e => { if (paused || over || (!down && e.pointerType !== 'mouse')) return; aimAt(e); });
    c.addEventListener('pointerup', e => { if (!down || over) return; down = false; aim = toX(e); drop(); });
    c.addEventListener('pointercancel', () => { down = false; });

    function drop() {
      if (cool || paused || over) return;
      resting = 0; tick.start();
      fruits.push({x: aim, y: line - SIZE[next] * k - 6, vx: 0, vy: 0, kind: next, born: 0, pop: 0});
      next = queued; queued = pickNext(); clampAim(); updateTray(); cool = 420; api.sound?.('drop');
    }
    function restart() { fruits = []; particles = []; next = pickNext(); aim = w / 2; score = 0; cool = 0; overTime = 0; over = false; tick.stop(); down = paused = false; acc = resting = 0;
      charge = 3; queued = pickNext(); updateTray(); api.score(0); draw(); }
    if (saved?.fruits) {
      const scale = saved.width ? w / saved.width : 1;
      fruits = saved.fruits.map(f => ({...f, x: f.x * scale, y: f.y * scale, vx: (f.vx || 0) * scale, vy: (f.vy || 0) * scale, born: f.born ?? 2000, pop: 0}));
      queued = saved.queued ?? pickNext(); charge = saved.charge ?? 3; updateTray();
      next = saved.next ?? pickNext(); aim = w / 2; score = Number(saved.score) || 0; cool = 0; overTime = 0; over = false;
      api.score(score); draw();
    } else restart();
    return {
      restart, active: () => tick.running, state: () => over ? null : {fruits: fruits.map(({x,y,kind,vx,vy,born}) => ({x,y,kind,vx,vy,born})), next, queued, charge, width: w, score},
      pause() { if (over || paused) return false; down = false; paused = true; tick.stop(); }, resume() { paused = false; if (!over) tick.start(); },
      key(e) { if (e.key === 'ArrowLeft') aim = Math.max(SIZE[next] * k, aim - 14); else if (e.key === 'ArrowRight') aim = Math.min(w - SIZE[next] * k, aim + 14); else if (e.key === ' ' || e.key === 'ArrowDown') drop(); else return false; if (!tick.running) draw(); return true; },
      dispose() { tick.stop(); if (aimFrame) win.cancelAnimationFrame(aimFrame); c.remove(); },
    };
  },
};

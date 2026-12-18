// 跳一跳: hold to gather strength, let go to jump to the next platform; how far depends on how long you held.
// The middle of a platform scores more (and more again in a row). Missing it: the end.
import {canvas, loop, rand} from './kit.js';

/** Where a jump lands: 'center' (within a fifth of the middle), 'on', or 'off' the platform {x, w}. */
export function landing(x, p) {
  if (x < p.x || x > p.x + p.w) return 'off';
  return Math.abs(x - (p.x + p.w / 2)) <= p.w * .2 ? 'center' : 'on';
}
/** How far a press of `ms` throws (px), up to a limit. */
export const reach = ms => Math.min(1500, ms) * .26;

export default {
  id: 'hop', name: '跳一跳', icon: 'paw', art: '🐰', accent: '#7f5af0', accentLight: '#ffe0f7', note: '按住蓄力跳', live: true,
  how: '按住屏幕（或空格）蓄力，松开就跳；按得越久跳得越远。跳到台子中间分更多，连续跳中多加分。',
  make({doc, win, host, api}) {
    const w = Math.min(340, Math.max(240, host.clientWidth || 300)), h = Math.round(w * 1.1), ground = h * .68;
    const {canvas: c, g} = canvas(doc, w, h);
    c.className = 'game-canvas';
    c.style.touchAction = 'none';
    host.append(c);
    const sky = canvas(doc,w,h);
    const bg = sky.g;
    if (bg) {
      const wash = bg.createLinearGradient(0,0,0,h);
      wash.addColorStop(0,'#918ddc'); wash.addColorStop(.6,'#ffccb5'); wash.addColorStop(1,'#f6a8c6');
      bg.fillStyle = wash; bg.fillRect(0,0,w,h);
      bg.fillStyle = '#fff1bd'; bg.beginPath(); bg.arc(w*.72,h*.25,30,0,Math.PI*2); bg.fill();
      bg.fillStyle = '#fff3e4ad';
      for (const [x,y] of [[.08,.19],[.51,.35],[.83,.13]]) {
        for(const [dx,dy,r] of [[0,0,19],[22,-5,26],[50,2,16]]) {
          bg.beginPath(); bg.ellipse(w*x+dx,h*y+dy,r,r*.48,0,0,Math.PI*2); bg.fill();
        }
      }
      for (let layer=0;layer<3;layer++) {
        bg.fillStyle = ['#be90bd','#886fa6','#584f89'][layer];
        bg.beginPath(); bg.moveTo(0,h);
        for(let x=0;x<w+10;x+=8) bg.lineTo(x,h*(.56+.12*layer)+Math.cos(x/47+layer*3)*21+Math.sin(x/23)*8);
        bg.lineTo(w,h); bg.fill();
      }
    }
    let plats, at, me, holding, held, jump, cam, score, streak, over, pop;
    const COLORS = ['#ffa8a8', '#ffd8a8', '#b2f2bb', '#a5d8ff', '#d0bfff', '#fcc2d7', '#99e9f2'];
    function more() {
      const last = plats.at(-1), width = Math.max(26, 64 - score * .6 + rand(24));
      // Leave at least the landing zone visible on narrow screens.
      const gap = Math.max(22, Math.min(34 + rand(Math.min(160, 70 + score*2)), w*.7-last.w/2-width*.7-5));
      plats.push({x: last.x + last.w + gap, w: width, color: COLORS[rand(COLORS.length)]});
    }
    const tick = loop(win, dt => {
      if (holding) held += dt;
      if (jump) {
        jump.t += dt / 520;
        const k = Math.min(1, jump.t);
        me.x = jump.from + (jump.to - jump.from) * k;
        me.y = -Math.sin(Math.PI * k) * (50 + (jump.to - jump.from) * .25);
        if (k >= 1) {
          jump = null; me.y = 0;
          const where = landing(me.x, plats[at + 1]);
          if (where === 'off') { over = true; me.fall = 0; api.over({score, text: `跳了 ${score} 分`}); }
          else {
            at++;
            if (at > 3) { plats.shift(); at--; }
            streak = where === 'center' ? streak + 1 : 0;
            const add = where === 'center' ? 2 * streak : 1;
            score += add; api.score(score); pop = {text: '+' + add, t: 0};
            api.sound?.(where === 'center' ? 'match' : 'place');
            more();
          }
        }
      }
      if (over && me.fall != null) { me.fall += dt / 16.67; me.y = me.fall * me.fall * .4; if (me.y > h) tick.stop(); }
      if (pop) pop.t += dt;
      // The view follows, keeping the platform you stand on a third of the way across.
      const want = plats[at].x + plats[at].w / 2 - w * .3;
      cam += (want - cam) * Math.min(1, dt / 220);
      draw();
      if (!over && !jump && !holding && (!pop || pop.t >= 700) && Math.abs(want - cam) < .2) tick.stop();
    });
    function draw() {
      if (!g) return;
      if (bg) g.drawImage(sky.canvas,0,0,w,h);
      for (const p of plats) {
        const x = p.x - cam;
        if (x > w || x + p.w < 0) continue;
        g.fillStyle = p.color; g.fillRect(x, ground, p.w, h - ground);
        g.fillStyle = '#30215433'; g.fillRect(x+p.w*.78,ground+6,p.w*.22,h-ground);
        g.fillStyle = '#ffffff75'; g.fillRect(x,ground,p.w,5);
        g.fillStyle = '#69547d'; g.fillRect(x+p.w*.3,ground,p.w*.4,4);
      }
      const squash = holding && !api.lightMotion?.() ? Math.min(.35, held / 1500 * .35) : 0, bx = me.x - cam, by = ground + me.y;
      g.fillStyle = '#fff8ed';
      g.beginPath(); g.ellipse(bx, by - 15 * (1 - squash), 9, 15 * (1 - squash), 0, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(bx, by - 34 * (1 - squash), 8, 0, Math.PI * 2); g.fill();
      const face = by - 34 * (1 - squash);
      for (const sign of [-1,1]) {
        g.beginPath(); g.ellipse(bx+sign*4,face-9,3,8,sign*.21,0,Math.PI*2); g.fill();
      }
      g.fillStyle = '#453359';
      g.beginPath(); g.arc(bx+4,face,1.7,0,Math.PI*2); g.fill();
      g.fillStyle = '#f76587'; g.fillRect(bx-10,face+6,19,4);
      if (holding) { g.fillStyle = '#46317a'; g.fillRect(bx - 20, by + 8, 40 * Math.min(1, held / 1500), 4); }
      if (pop && pop.t < 700 && !api.lightMotion?.()) { g.globalAlpha = 1 - pop.t / 700; g.font = '800 18px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(pop.text, bx, by - 56 - pop.t / 25); g.globalAlpha = 1; }
    }
    function press() { if (over || jump || holding) return; tick.start(); holding = true; held = 0; api.sound?.('tap'); }
    function release() {
      if (!holding) return;
      holding = false;
      jump = {from: me.x, to: me.x + reach(held), t: 0};
      api.sound?.('bounce');
    }
    c.addEventListener('pointerdown', e => { e.preventDefault(); c.setPointerCapture?.(e.pointerId); press(); });
    c.addEventListener('pointerup', release);
    c.addEventListener('pointercancel', () => { holding = false; held = 0; });
    function restart() {
      plats = [{x: 20, w: 70, color: COLORS[0]}]; at = 0; me = {x: 55, y: 0}; holding = false; held = 0; jump = null; cam = 55 - w * .3; score = 0; streak = 0; over = false; pop = null;
      for (let i = 0; i < 4; i++) more();
      paused = false; tick.stop(); api.score(0); draw();
    }
    let paused = false;
    restart();
    return {restart, setReduced(on) { if (on) { pop = null; draw(); } }, pause() { if (over || paused) return false; paused = true; holding = false; tick.stop(); }, resume() { paused = false; if (!over) tick.start(); }, key(e) { if (e.key === ' ' && !e.repeat) { press(); return true; } return e.key === ' '; }, keyup(e) { if (e.key === ' ') release(); }, dispose() { tick.stop(); c.remove(); }};
  },
};

// 解压百宝箱: four tactile offline ASMR fidget toys in one place —
// 无限气泡膜 (drag-to-pop with golden lucky bubbles), 电子木鱼 (customizable floating text + auto tap),
// 机械开关板 (青/茶/红轴 + toggle switches + clicker dials), and 捏捏果冻 (soft-body spring jelly canvas).
import {canvas, loop} from './kit.js';

export const TOYS = [
  {id: 'bubble', label: '气泡膜'},
  {id: 'wood', label: '电子木鱼'},
  {id: 'switches', label: '机械开关'},
  {id: 'jelly', label: '捏捏果冻'},
];

const BLESSINGS = ['功德 +1', '爆率 +1', '灵感 +1', '好运 +1', '烦恼 -1'];
const FLAVORS = [
  {id: 'mint', name: '薄荷苏打', fill: '#63e6be', hi: '#c3fae8', edge: '#20c997'},
  {id: 'peach', name: '蜜桃乌龙', fill: '#ffa8a8', hi: '#ffe3e3', edge: '#fa5252'},
  {id: 'grape', name: '星空葡萄', fill: '#b197fc', hi: '#e5dbff', edge: '#7950f2'},
  {id: 'cheese', name: '奶酪布丁', fill: '#ffd43b', hi: '#fff3bf', edge: '#f08c00'},
];

/** Build a fresh 36-bubble sheet with ~8% golden lucky bubbles. */
export function makeBubbles(rng = Math.random) {
  return Array.from({length: 36}, () => ({popped: false, gold: rng() < 0.085}));
}

export default {
  id: 'fidget',
  name: '解压百宝箱',
  icon: 'smile',
  art: '🫧',
  accent: '#3bc9db',
  accentLight: '#99e9f2',
  note: '气泡膜·木鱼·机械轴·果冻',
  live: false,
  continuous: true,
  how: '四个随手解压小玩具随时切换：滑动连捏气泡膜、敲电子木鱼攒好运、按机械轴开关、揉捏弹性果冻。',
  make({doc, win, host, saved, api}) {
    const wrap = doc.createElement('div');
    wrap.className = 'fg-wrap';
    host.append(wrap);

    let toy = TOYS.some(t => t.id === saved?.toy) ? saved.toy : 'bubble';
    let count = Number(saved?.count) || 0;
    let sheets = Number(saved?.sheets) || 0;
    let bubbles = Array.isArray(saved?.bubbles) && saved.bubbles.length === 36 ? saved.bubbles.map(b => ({popped: !!b.popped, gold: !!b.gold})) : makeBubbles();
    let blessing = typeof saved?.blessing === 'string' && saved.blessing.trim() ? saved.blessing.trim().slice(0, 14) : BLESSINGS[0];
    let flavorId = FLAVORS.some(f => f.id === saved?.flavorId) ? saved.flavorId : FLAVORS[0].id;
    let autoWood = false;
    let autoTimer = 0;
    let toggleStates = [false, true, false];
    let dialSteps = [0, 0, 0];
    let jellyLoop = null, blinkTimer = 0;

    function addCount(n = 1) {
      count += n;
      api.score(count);
    }

    function stopTimers() {
      win.clearTimeout(blinkTimer); blinkTimer = 0;
      if (autoTimer) { win.clearInterval(autoTimer); autoTimer = 0; }
      if (jellyLoop) { jellyLoop.stop(); jellyLoop = null; }
    }

    function render() {
      stopTimers();
      wrap.innerHTML = `
        <div class="fg-tabs" role="tablist" aria-label="选择解压玩具">
          ${TOYS.map(t => `<button type="button" class="fg-tab" data-fg-toy="${t.id}" aria-pressed="${toy === t.id}">${t.label}</button>`).join('')}
        </div>
        <div class="fg-panel" data-fg-panel></div>
      `;
      const panel = wrap.querySelector('[data-fg-panel]');
      if (toy === 'bubble') renderBubble(panel);
      else if (toy === 'wood') renderWood(panel);
      else if (toy === 'switches') renderSwitches(panel);
      else renderJelly(panel);
    }

    // ---- 1. Infinite Bubble Wrap ----
    function renderBubble(panel) {
      const left = bubbles.filter(b => !b.popped).length;
      panel.innerHTML = `
        <div class="fg-bwrap-head">
          <span>还剩 <strong data-fg-left>${left}</strong> / 36 颗 · 已捏完 <strong data-fg-sheets>${sheets}</strong> 张</span>
          <button type="button" class="chip-button" data-fg-fresh>换张新膜</button>
        </div>
        <div class="fg-bgrid" data-fg-grid>
          ${bubbles.map((b, i) => `<button type="button" class="fg-bub${b.gold ? ' fg-gold' : ''}${b.popped ? ' fg-popped' : ''}" data-fg-bub="${i}" aria-label="${b.gold ? '金色泡泡' : '泡泡'} ${i + 1}" aria-pressed="${b.popped}"></button>`).join('')}
        </div>
      `;
      const grid = panel.querySelector('[data-fg-grid]');
      const leftEl = panel.querySelector('[data-fg-left]');
      const sheetsEl = panel.querySelector('[data-fg-sheets]');
      let dragging = false;

      const popIndex = idx => {
        const b = bubbles[idx];
        if (!b || b.popped) return;
        b.popped = true;
        const btn = grid.querySelector(`[data-fg-bub="${idx}"]`);
        if (btn) { btn.classList.add('fg-popped'); btn.setAttribute('aria-pressed', 'true'); }
        api.sound?.('pop', {gold: b.gold});
        addCount(b.gold ? 5 : 1);
        const rem = bubbles.filter(x => !x.popped).length;
        if (leftEl) leftEl.textContent = String(rem);
        if (rem === 0) {
          sheets += 1;
          if (sheetsEl) sheetsEl.textContent = String(sheets);
          api.sound?.('match');
          win.setTimeout(() => {
            if (toy !== 'bubble' || !panel.isConnected) return;
            bubbles = makeBubbles();
            renderBubble(panel);
          }, 260);
        }
      };

      const hitFromEvent = e => {
        const el = doc.elementFromPoint?.(e.clientX, e.clientY)?.closest?.('[data-fg-bub]') || e.target?.closest?.('[data-fg-bub]');
        if (el) popIndex(Number(el.dataset.fgBub));
      };
      grid.addEventListener('pointerdown', e => {
        e.preventDefault();
        dragging = true;
        hitFromEvent(e);
      });
      grid.addEventListener('pointermove', e => { if (dragging) hitFromEvent(e); });
      const endDrag = () => { dragging = false; };
      grid.addEventListener('pointerup', endDrag);
      grid.addEventListener('pointercancel', endDrag);
      grid.addEventListener('click', e => {
        const el = e.target.closest?.('[data-fg-bub]');
        if (el) popIndex(Number(el.dataset.fgBub));
      });
      panel.querySelector('[data-fg-fresh]').addEventListener('click', () => {
        bubbles = makeBubbles();
        api.sound?.('slide');
        renderBubble(panel);
      });
    }

    // ---- 2. Zen Woodblock (电子木鱼) ----
    function renderWood(panel) {
      panel.innerHTML = `
        <div class="fg-wood-stage" data-fg-wstage>
          <span class="fg-wood-ring" data-fg-ring></span>
          <button type="button" class="fg-wood-btn" data-fg-wood aria-label="敲击电子木鱼">
            <svg class="fg-wood-svg" viewBox="0 0 160 130" aria-hidden="true">
              <defs>
                <radialGradient id="fgWoodGrad" cx="38%" cy="32%" r="70%">
                  <stop offset="0%" stop-color="#e5a96b"/>
                  <stop offset="55%" stop-color="#b56c35"/>
                  <stop offset="100%" stop-color="#6b3818"/>
                </radialGradient>
              </defs>
              <ellipse cx="80" cy="112" rx="54" ry="9" fill="rgba(0,0,0,0.22)"/>
              <path d="M26 70 C24 34, 58 18, 92 22 C122 25, 142 46, 140 72 C138 96, 114 108, 78 108 C46 108, 28 94, 26 70 Z" fill="url(#fgWoodGrad)" stroke="#4c250e" stroke-width="3"/>
              <path d="M40 72 C62 66, 94 66, 126 74" fill="none" stroke="#3b1b08" stroke-width="7" stroke-linecap="round"/>
              <circle cx="42" cy="72" r="8" fill="#3b1b08"/>
              <circle cx="106" cy="48" r="5" fill="#4c250e" opacity="0.55"/>
              <path d="M52 38 Q78 28 102 36" fill="none" stroke="rgba(255,238,210,0.45)" stroke-width="3" stroke-linecap="round"/>
            </svg>
          </button>
          <small style="color:var(--ink2)">轻点木鱼或按空格键敲击</small>
        </div>
        <div class="fg-chips" role="group" aria-label="选择飘字">
          ${BLESSINGS.map(txt => `<button type="button" class="fg-chip" data-fg-bless="${txt}" aria-pressed="${blessing === txt}">${txt}</button>`).join('')}
        </div>
        <div class="fg-wood-row">
          <input type="text" class="fg-wood-input" data-fg-custom maxlength="14" value="${blessing.replace(/"/g, '&quot;')}" placeholder="自定义飘字（如 功德 +1）" aria-label="自定义飘字">
          <button type="button" class="chip-button" data-fg-auto aria-pressed="${autoWood}">${autoWood ? '停止自动' : '自动轻敲'}</button>
        </div>
      `;
      const stage = panel.querySelector('[data-fg-wstage]');
      const btn = panel.querySelector('[data-fg-wood]');
      const ring = panel.querySelector('[data-fg-ring]');
      const customInput = panel.querySelector('[data-fg-custom]');
      const autoBtn = panel.querySelector('[data-fg-auto]');

      const knock = () => {
        btn.classList.remove('fg-hit');
        void btn.offsetWidth;
        btn.classList.add('fg-hit');
        win.setTimeout(() => btn.classList.remove('fg-hit'), 95);
        ring.classList.remove('fg-wave');
        void ring.offsetWidth;
        ring.classList.add('fg-wave');
        const label = doc.createElement('span');
        label.className = 'fg-float';
        label.textContent = blessing || '功德 +1';
        label.style.left = `${44 + Math.random() * 12}%`;
        stage.append(label);
        win.setTimeout(() => label.remove(), 800);
        api.sound?.('wood', {pitch: (Math.random() - 0.5) * 0.7});
        addCount(1);
      };

      btn.addEventListener('pointerdown', e => { e.preventDefault(); knock(); });
      btn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); knock(); } });
      panel.addEventListener('click', e => {
        const chip = e.target.closest('[data-fg-bless]');
        if (chip) {
          blessing = chip.dataset.fgBless;
          customInput.value = blessing;
          for (const el of panel.querySelectorAll('[data-fg-bless]')) el.setAttribute('aria-pressed', String(el.dataset.fgBless === blessing));
          api.sound?.('tap');
        }
      });
      customInput.addEventListener('input', () => {
        blessing = customInput.value.trim().slice(0, 14) || '功德 +1';
        for (const el of panel.querySelectorAll('[data-fg-bless]')) el.setAttribute('aria-pressed', String(el.dataset.fgBless === blessing));
      });
      const syncAuto = () => {
        if (autoTimer) { win.clearInterval(autoTimer); autoTimer = 0; }
        autoBtn.textContent = autoWood ? '停止自动' : '自动轻敲';
        autoBtn.setAttribute('aria-pressed', String(autoWood));
        if (autoWood) autoTimer = win.setInterval(knock, 820);
      };
      autoBtn.addEventListener('click', () => { autoWood = !autoWood; syncAuto(); });
      if (autoWood) syncAuto();
      panel._knock = knock;
    }

    // ---- 3. Mechanical Switch Deck ----
    const TOGGLE_DEFS = [
      {label: '金属拨杆', style: 'toggle-metal'},
      {label: '船型开关', style: 'toggle-rocker'},
      {label: '航空拨片', style: 'toggle-flip'},
    ];
    const DIAL_DEFS = [
      {label: '光圈环', style: 'dial-lens'},
      {label: '保险箱', style: 'dial-safe'},
      {label: '微动滚轮', style: 'dial-wheel'},
    ];
    function renderSwitches(panel) {
      panel.innerHTML = `
        <div class="fg-deck" data-fg-deck>
          <button type="button" class="fg-key" data-sw="blue"><span>青轴</span><small>清脆段落</small></button>
          <button type="button" class="fg-key" data-sw="brown"><span>茶轴</span><small>柔和微段</small></button>
          <button type="button" class="fg-key" data-sw="red"><span>红轴</span><small>顺滑直上</small></button>
          ${toggleStates.map((on, i) => `<button type="button" class="fg-key fg-toggle" data-fg-tog="${i}" aria-pressed="${on}"><span class="fg-lever"></span><small>${TOGGLE_DEFS[i].label}</small></button>`).join('')}
          ${dialSteps.map((st, i) => `<button type="button" class="fg-key" data-fg-dial="${i}"><span class="fg-dial-dot" style="transform:rotate(${st * 45}deg) translateY(-10px)"></span><span>${DIAL_DEFS[i].label}</span><small>${st} 格</small></button>`).join('')}
        </div>
        <small style="color:var(--ink2)">9 颗轴体、拨杆与旋钮各有独立拟真机械音色</small>
      `;
      const deck = panel.querySelector('[data-fg-deck]');
      const trigger = el => {
        if (el.dataset.sw) {
          api.sound?.('click', {style: el.dataset.sw});
          el.classList.add('fg-pressed');
          win.setTimeout(() => el.classList.remove('fg-pressed'), 110);
          addCount(1);
          return;
        }
        if (el.dataset.fgTog !== undefined) {
          const idx = Number(el.dataset.fgTog);
          toggleStates[idx] = !toggleStates[idx];
          el.setAttribute('aria-pressed', String(toggleStates[idx]));
          api.sound?.('click', {style: TOGGLE_DEFS[idx]?.style || 'toggle-metal', on: toggleStates[idx]});
          addCount(1);
          return;
        }
        if (el.dataset.fgDial !== undefined) {
          const idx = Number(el.dataset.fgDial);
          dialSteps[idx] = (dialSteps[idx] + 1) % 8;
          el.querySelector('.fg-dial-dot').style.transform = `rotate(${dialSteps[idx] * 45}deg) translateY(-10px)`;
          el.querySelector('small').textContent = `${dialSteps[idx]} 格`;
          api.sound?.('click', {style: DIAL_DEFS[idx]?.style || 'dial-lens', step: dialSteps[idx]});
          addCount(1);
        }
      };
      deck.addEventListener('pointerdown', e => {
        const el = e.target.closest('.fg-key');
        if (!el) return;
        e.preventDefault();
        trigger(el);
      });
    }

    // ---- 4. Soft-body Squishy Jelly ----
    function renderJelly(panel) {
      const w = 280, h = 210, cx = w / 2, cy = h / 2 + 8, baseR = 64, N = 24;
      const {canvas: c, g} = canvas(doc, w, h);
      c.className = 'fg-jelly-canvas';
      panel.innerHTML = `
        <div class="fg-flavors" role="group" aria-label="选择果冻口味">
          ${FLAVORS.map(f => `<button type="button" class="fg-flavor" data-fg-flavor="${f.id}" aria-pressed="${flavorId === f.id}"><span class="fg-swatch" style="background:${f.fill}"></span>${f.name}</button>`).join('')}
        </div>
      `;
      panel.prepend(c);

      const nodes = Array.from({length: N}, (_, i) => {
        const a = (Math.PI * 2 * i) / N;
        return {a, r: baseR, vr: 0};
      });
      let drag = null;
      let blink = 0;
      const speeds = new Float32Array(N);
      const pts = nodes.map(n => ({x: 0, y: 0, dx: Math.cos(n.a), dy: Math.sin(n.a)}));
      const wake = () => { win.clearTimeout(blinkTimer); jellyLoop?.start(); };

      const poke = (px, py, strength = 22, sound = true) => {
        wake(); blink = 0;
        const dx = px - cx, dy = py - cy;
        const dist = Math.hypot(dx, dy);
        const angle = Math.atan2(dy, dx);
        for (const n of nodes) {
          let diff = n.a - angle;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          const influence = Math.exp(-(diff * diff) / 0.36);
          const dir = dist < baseR * 0.85 ? -1 : 1;
          n.vr += dir * influence * strength * 12;
        }
        if (sound) {
          api.sound?.('squish', {heavy: strength > 24});
          addCount(1);
        }
      };

      let rect;
      const localPos = e => {
        const r = rect || (rect = c.getBoundingClientRect());
        return {x: (e.clientX - r.left) * (w / Math.max(1, r.width)), y: (e.clientY - r.top) * (h / Math.max(1, r.height))};
      };
      c.addEventListener('pointerdown', e => {
        e.preventDefault();
        c.setPointerCapture?.(e.pointerId);
        rect = null;
        const p = localPos(e);
        drag = p;
        poke(p.x, p.y, 26, true);
      });
      c.addEventListener('pointermove', e => {
        if (!drag) return;
        const p = localPos(e);
        const pull = Math.min(28, Math.hypot(p.x - drag.x, p.y - drag.y));
        if (pull > 3) {
          poke(p.x, p.y, pull * 0.8, false);
          drag = p;
        }
      });
      const release = () => {
        if (!drag) return;
        drag = null;
        api.sound?.('squish', {heavy: false});
      };
      c.addEventListener('pointerup', release);
      c.addEventListener('pointercancel', release);

      panel.addEventListener('click', e => {
        const fBtn = e.target.closest('[data-fg-flavor]');
        if (!fBtn) return;
        flavorId = fBtn.dataset.fgFlavor;
        for (const el of panel.querySelectorAll('[data-fg-flavor]')) el.setAttribute('aria-pressed', String(el.dataset.fgFlavor === flavorId));
        poke(cx, cy - 30, 18, true);
      });

      jellyLoop = loop(win, dtMs => {
        const dt = Math.min(0.04, dtMs / 1000);
        blink = (blink + dt) % 4.2;
        // Spring-mass ring physics with neighbor coupling
        const k = 115, damp = 0.86, couple = 24;
        const friction = Math.pow(damp, dt * 60);
        for (let i = 0; i < N; i++) {
          const n = nodes[i];
          const prev = nodes[(i - 1 + N) % N], next = nodes[(i + 1) % N];
          const force = (baseR - n.r) * k + ((prev.r + next.r) * 0.5 - n.r) * couple;
          speeds[i] = (n.vr + force * dt) * friction;
        }
        for (let i = 0; i < N; i++) {
          nodes[i].vr = speeds[i];
          nodes[i].r = Math.max(32, Math.min(104, nodes[i].r + nodes[i].vr * dt));
        }
        if (!g) return;
        const fl = FLAVORS.find(f => f.id === flavorId) || FLAVORS[0];
        g.clearRect(0, 0, w, h);
        // Soft drop shadow
        g.fillStyle = 'rgba(0,0,0,0.12)';
        g.beginPath();
        g.ellipse(cx, cy + baseR + 10, baseR * 0.82, 10, 0, 0, Math.PI * 2);
        g.fill();
        // Smooth closed spline through radial nodes
        for (let i = 0; i < N; i++) {
          pts[i].x = cx + pts[i].dx * nodes[i].r;
          pts[i].y = cy + pts[i].dy * nodes[i].r;
        }
        g.beginPath();
        for (let i = 0; i < N; i++) {
          const p0 = pts[i], p1 = pts[(i + 1) % N];
          const mx = (p0.x + p1.x) / 2, my = (p0.y + p1.y) / 2;
          if (i === 0) g.moveTo(mx, my);
          else g.quadraticCurveTo(p0.x, p0.y, mx, my);
        }
        g.quadraticCurveTo(pts[0].x, pts[0].y, (pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
        g.closePath();
        const grad = g.createRadialGradient(cx - 20, cy - 22, 8, cx, cy, baseR * 1.35);
        grad.addColorStop(0, fl.hi);
        grad.addColorStop(0.55, fl.fill);
        grad.addColorStop(1, fl.edge);
        g.fillStyle = grad;
        g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.45)';
        g.lineWidth = 2;
        g.stroke();
        // Gloss highlight
        g.fillStyle = 'rgba(255,255,255,0.55)';
        g.beginPath();
        g.ellipse(cx - 22, cy - 24, 15, 8, -0.5, 0, Math.PI * 2);
        g.fill();
        // Cute blinking eyes
        const closed = blink > 4.02;
        g.fillStyle = '#242936';
        g.strokeStyle = '#242936';
        g.lineWidth = 2.4;
        for (const ex of [cx - 15, cx + 15]) {
          if (closed) {
            g.beginPath(); g.moveTo(ex - 5, cy - 2); g.lineTo(ex + 5, cy - 2); g.stroke();
          } else {
            g.beginPath(); g.arc(ex, cy - 2, 4.2, 0, Math.PI * 2); g.fill();
            g.fillStyle = '#fff'; g.beginPath(); g.arc(ex - 1.4, cy - 3.6, 1.4, 0, Math.PI * 2); g.fill();
            g.fillStyle = '#242936';
          }
        }
        // Happy tiny smile
        g.beginPath();
        g.arc(cx, cy + 5, 6, 0.15 * Math.PI, 0.85 * Math.PI);
        g.stroke();
        if (!drag && !closed && nodes.every(n => Math.abs(n.vr) < .15 && Math.abs(n.r - baseR) < .1)) {
          jellyLoop.stop();
          if (!win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
            blinkTimer = win.setTimeout(() => { blink = 4.02; wake(); }, 4000);
          }
        }
      });
      jellyLoop.start();
    }

    wrap.addEventListener('click', e => {
      const tab = e.target.closest('[data-fg-toy]');
      if (!tab) return;
      toy = tab.dataset.fgToy;
      api.sound?.('tap');
      render();
    });

    function restart() {
      count = 0;
      sheets = 0;
      bubbles = makeBubbles();
      autoWood = false;
      api.score(0);
      render();
    }

    api.score(count);
    render();

    return {
      restart,
      state: () => ({toy, count, sheets, bubbles, blessing, flavorId}),
      pause() { stopTimers(); },
      resume() { render(); },
      key(e) {
        if (toy === 'wood' && (e.key === ' ' || e.key === 'Enter')) {
          wrap.querySelector('[data-fg-panel]')?._knock?.();
          return true;
        }
        return false;
      },
      dispose() { stopTimers(); wrap.remove(); },
    };
  },
};

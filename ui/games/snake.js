// 贪吃蛇: eat to grow; only your own tail ends it (out of one side, in at the other). A little faster with every
// few bites.
import {swipes, pad, padKeys, ARROWS, canvas, color, loop, rand} from './kit.js';

const N = 17;
const STEP = {up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0]};
const OPPOSITE = {up: 'down', down: 'up', left: 'right', right: 'left'};

/**
 * One step: {snake, ate, dead}. snake: [[x, y]…] head first; dir: where it goes; food: [x, y]. Going over an edge
 * comes back in from the other side.
 */
export function stepSnake(snake, dir, food, n = N) {
  const [dx, dy] = STEP[dir], head = [(snake[0][0] + dx + n) % n, (snake[0][1] + dy + n) % n];
  const ate = head[0] === food[0] && head[1] === food[1];
  const body = ate ? snake : snake.slice(0, -1);
  const dead = body.some(([x, y]) => x === head[0] && y === head[1]);
  return {snake: dead ? snake : [head, ...body], ate, dead};
}

export default {
  id: 'snake', name: '贪吃蛇', icon: 'snake', art: '🐍', accent: '#3ab86b', accentLight: '#ebffc7', note: '越吃越长', live: true,
  how: '滑动、方向键或下面的按钮转向；从一边出去会从另一边回来，咬到自己才结束。每吃 4 颗就会出现限时金果，及时吃掉得 3 分。',
  make({doc, win, host, api, saved}) {
    const view = host.closest('.view'), room = view ? view.clientHeight - (host.getBoundingClientRect().top - view.getBoundingClientRect().top) - 190 : 340;
    const size = Math.min(340, Math.max(200, host.clientWidth || 300), room > 200 ? room : 340), cell = size / N;
    const {canvas: c, g} = canvas(doc, size, size);
    c.className = 'game-canvas';
    host.append(c);
    host.insertAdjacentHTML('beforeend', pad());
    const stopPad = padKeys(host, d => turn(d));
    let snake, dir, queue, food, score, wait, speed, over, previous, gold = 0, swallow = Infinity;
    const reduced = api.lightMotion || (() => win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const field = canvas(doc,size,size);
    // Cache 144 stationary checks. Only the snake and fruit need repainting.
    let palette;
    function background() {
      const light = color(host, '--card2', '#f3f7fd'), dot = color(host, '--dot','#bcdaf8');
      if (field.g && palette !== light+dot) {
        palette = light+dot;
        const bg = field.g;
        bg.fillStyle = light; bg.fillRect(0,0,size,size);
        bg.fillStyle = dot; bg.globalAlpha = .38;
        for (let x=0; x<N; x++) for (let y=0; y<N; y++) if ((x+y)%2) bg.fillRect(x*cell,y*cell,cell,cell);
        bg.globalAlpha = 1;
      }
      if (field.g) g.drawImage(field.canvas,0,0,size,size);
    }
    const tick = loop(win, dt => {
      swallow += dt;
      wait -= dt;
      if (wait > 0) {
        if (previous && !reduced()) draw(Math.max(0, Math.min(1, 1 - wait/speed)));
        return;
      }
      wait += speed;
      if (queue.length) dir = queue.shift();
      const done = stepSnake(snake, dir, food);
      if (done.dead) { over = true; tick.stop(); draw(); api.over({score, text: `长到了 ${snake.length} 节`}); return; }
      previous = snake; snake = done.snake;
      if (done.ate) {
        score += gold > 0 ? 3 : 1;
        swallow = 0;
        api.score(score); api.sound?.(gold ? 'match' : 'eat', {pan:food[0]/(N-1)*2-1});
        speed = Math.max(70, 160 - (snake.length - 3) * 3);
        if (snake.length === N*N) { over = true; tick.stop(); draw(); api.over({score,win:true,text:'填满了整张地图！'}); return; }
        gold = (snake.length - 3)%4 === 0 ? 24 : 0;
        placeFood();
      } else if (gold) gold--;
      draw(reduced() ? 1 : Math.max(0, 1 - wait/speed));
    });
    function placeFood() {
      const free = [];
      for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) if (!snake.some(s => s[0] === x && s[1] === y)) free.push([x, y]);
      food = free[rand(free.length)] || [0, 0];
    }
    function draw(t = 1) {
      if (!g) return;
      background();
      function circle(x,y,r,fill) {
        g.fillStyle = fill; g.beginPath(); g.arc(x,y,r,0,2*Math.PI); g.fill();
      }
      const fx = (food[0]+.5)*cell, fy = (food[1]+.5)*cell;
      circle(fx,fy,cell*.38,gold?'#ffa51c':'#ff5774');
      circle(fx-cell*.12,fy-cell*.11,cell*.09,'#fff8d8');
      circle(fx+cell*.12,fy-cell*.35,cell*.12,'#27aa72');
      if (gold) {
        g.strokeStyle = '#e69b13'; g.lineWidth = 2;
        g.beginPath(); g.arc(fx,fy,cell*.49,-Math.PI/2,Math.PI*(gold/12-.5)); g.stroke();
      }
      for (let i = snake.length-1; i>=0; i--) {
        const [x,y] = snake[i], prev = previous?.[i] ?? snake[i];
        const dx = (x-prev[0]+N+1)%N-1, dy = (y-prev[1]+N+1)%N-1;
        const a = (x+.5-dx*(1-t))*cell, b = (y+.5-dy*(1-t))*cell;
        const paint = (px,py) => {
          const swell = reduced() ? 0 : Math.max(0, 1 - Math.abs(swallow/65-i)*.53);
          circle(px,py,cell*((i ? .49 : .55)+swell*.14),i ? (i%2?'#36be93':'#48d0a2') : '#087a64');
          if (swell > 0) circle(px,py,cell*.34*swell,'#ffe889a0');
          if (!i) {
            const [u,v] = STEP[dir];
            for (const sign of [-1,1]) {
              const ex = px+cell*(u*.17+v*sign*.22), ey = py+cell*(v*.17+u*sign*.22);
              circle(ex,ey,cell*.145,'white');
              circle(ex+u*cell*.04,ey+v*cell*.04,cell*.073,'#143947');
            }
          }
        };
        paint(a,b);
        if (a<cell*.5 || a>size-cell*.5) paint(a+(a<cell*.5?size:-size),b);
        if (b<cell*.5 || b>size-cell*.5) paint(a,b+(b<cell*.5?size:-size));
      }
    }
    function turn(d) {
      if (over) return;
      const last = queue.at(-1) || dir;
      if (d === last || d === OPPOSITE[last] || queue.length > 2) return;
      queue.push(d);
      if (!tick.running) tick.start();
    }
    function restart() {
      tick.stop();
      const mid = Math.floor(N / 2);
      snake = [[mid, mid], [mid - 1, mid], [mid - 2, mid]]; dir = 'right'; queue = []; score = 0; wait = 400; speed = 160; over = false;
      previous = null; gold = 0; swallow = Infinity; placeFood(); draw(); api.score(0);
      tick.start();
    }
    swipes(c, turn, {immediate:true,min:13});
    // The game left off: as it was, still, until 继续.
    if (saved?.snake?.length) { ({snake, dir, food, score, speed, gold = 0} = saved); queue = []; wait = 400; over = false; draw(); api.score(score); } else restart();
    return {
      restart,
      state: () => over ? null : {snake, dir, food, score, speed, gold},
      key(e) { const d = ARROWS[e.key]; if (!d) return false; turn(d); return true; },
      pause() { if (over || !tick.running) return false; tick.stop(); },
      resume() { if (!over) { previous = null; wait = 300; tick.start(); } },
      dispose() { tick.stop(); stopPad(); host.innerHTML = ''; },
    };
  },
};

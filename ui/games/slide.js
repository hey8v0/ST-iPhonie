// 数字华容道: slide the tiles into the empty place until they read 1 to 15 in order. Shuffled by real slides, so it
// can always be solved.
import {swipes, ARROWS, rand, dailyKey, dailyInt} from './kit.js';

const N = 4;
const solved = tiles => tiles.every((t, i) => t === (i === N * N - 1 ? 0 : i + 1));
/** The tiles after moving the one at index i into the empty place, or null when it is not next to it. */
export function slideTile(tiles, i) {
  const e = tiles.indexOf(0), [ex, ey, x, y] = [e % N, Math.floor(e / N), i % N, Math.floor(i / N)];
  if (Math.abs(ex - x) + Math.abs(ey - y) !== 1) return null;
  const next = [...tiles]; next[e] = tiles[i]; next[i] = 0;
  return next;
}
/** A board shuffled by `count` random slides from the solved one. */
export function shuffled(count = 200, random = rand) {
  let tiles = [...Array(N * N - 1).keys()].map(i => i + 1).concat(0), back = -1;
  for (let k = 0; k < count; k++) {
    const e = tiles.indexOf(0), options = [e - N, e + N, e % N ? e - 1 : -1, e % N < N - 1 ? e + 1 : -1].filter(i => i >= 0 && i < N * N && i !== back);
    const i = options[random(options.length)];
    back = e; tiles = slideTile(tiles, i);
  }
  return solved(tiles) ? shuffled(count, random) : tiles;
}

function manhattan(tiles) {
  let sum = 0;
  for (let i = 0; i < tiles.length; i++) {
    const v = tiles[i];
    if (!v) continue;
    const goal = v - 1;
    sum += Math.abs((i % N) - (goal % N)) + Math.abs(Math.floor(i / N) - Math.floor(goal / N));
  }
  return sum;
}

/** Suggests a helpful neighbor tile index to slide toward the solved order (2-ply Manhattan lookahead). */
export function findSlideHint(tiles, lastEmpty = -1) {
  if (solved(tiles)) return null;
  const e = tiles.indexOf(0);
  const cands = [e - N, e + N, e % N ? e - 1 : -1, e % N < N - 1 ? e + 1 : -1]
    .filter(i => i >= 0 && i < N * N);
  let best = null, bestScore = Infinity;
  for (const idx of cands) {
    const next = slideTile(tiles, idx);
    if (!next) continue;
    // 2-ply lookahead on Manhattan distance + priority for locking upper-left numbers first
    let minNext = manhattan(next);
    const e2 = next.indexOf(0);
    const c2 = [e2 - N, e2 + N, e2 % N ? e2 - 1 : -1, e2 % N < N - 1 ? e2 + 1 : -1]
      .filter(i => i >= 0 && i < N * N && i !== e);
    for (const i2 of c2) {
      const n2 = slideTile(next, i2);
      if (n2) minNext = Math.min(minNext, manhattan(n2));
    }
    const backPenalty = idx === lastEmpty ? 3 : 0;
    const val = minNext + manhattan(next) * 0.4 + backPenalty;
    if (val < bestScore) { bestScore = val; best = {index: idx, tile: tiles[idx]}; }
  }
  return best;
}

export default {
  id: 'slide', name: '数字华容道', icon: 'puzzle', art: '🧩', accent: '#3daee6', accentLight: '#d9fff5', note: '1 到 15 排好', unit: '步', lower: true,
  how: '点空格旁边的数字（或滑动、方向键）把它推进空格，排成 1 到 15；支持步数提示与每日一题。',
  make({doc, win, host, api, saved}) {
    const el = doc.createElement('div');
    el.className = 'slide';
    host.append(el);
    const bar = doc.createElement('div');
    bar.className = 'actions slide-tools';
    bar.innerHTML = '<span class="game-status" data-slide-prog>已归位 0/15</span><button type="button" class="chip-button" data-slide-act="hint">提示</button><button type="button" class="chip-button" data-slide-act="daily" aria-pressed="false">每日一题</button>';
    host.append(bar);
    const progEl = bar.querySelector('[data-slide-prog]');
    const dailyBtn = bar.querySelector('[data-slide-act="daily"]');
    const reduced = api.lightMotion || (() => win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    let tiles, moves, done, daily = false, hintIdx = -1, errIdx = -1, lastEmpty = -1;
    // A tile in its place is marked slide-placed (it was 'home', which is the phone's own home screen: full size, on top).
    function draw() {
      const placed = tiles.filter((t, i) => t === i + 1).length;
      if (progEl) progEl.textContent = `${daily ? '每日 · ' : ''}已归位 ${placed}/15`;
      if (dailyBtn) dailyBtn.setAttribute('aria-pressed', String(daily));
      el.innerHTML = tiles.map((t, i) => t
        ? `<button type="button" class="slide-tile${t === i + 1 ? ' slide-placed' : ''}${i === hintIdx ? ' is-hint' : ''}${i === errIdx && !reduced() ? ' is-err-shake' : ''}" data-tile="${i}">${t}</button>`
        : '<span class="slide-hole"></span>').join('');
      errIdx = -1;
    }
    function push(i) {
      if (done) return;
      const curEmpty = tiles.indexOf(0);
      const next = slideTile(tiles, i);
      if (!next) {
        errIdx = i;
        api.sound?.('miss');
        draw();
        return;
      }
      lastEmpty = curEmpty;
      hintIdx = -1;
      tiles = next; moves++; api.score(moves); api.sound?.('slide'); draw();
      if (solved(tiles)) {
        done = true;
        api.sound?.('stageClear');
        api.over({score: moves, win: true, text: `${daily ? `今日每日华容道（${dailyKey()}）` : ''}${moves} 步排好了`});
      }
    }
    // A swipe or an arrow moves the tile on that side of the hole the other way, into it.
    function go(dir) {
      const e = tiles.indexOf(0), x = e % N;
      const i = {up: e + N, down: e - N, left: x < N - 1 ? e + 1 : -1, right: x ? e - 1 : -1}[dir];
      if (i >= 0 && i < N * N) push(i);
    }
    // A tap moves the tile under the finger as the finger lifts, not by the click after it: the board is drawn anew
    // after every move, and quick taps in a row were taken by the browser as a double tap (zooming the page in).
    // A click that is not a tap (keyboard, screen reader) still moves its tile.
    let tapped = 0;
    swipes(el, go, {min: 30, tap: (x, y, e) => { const b = doc.elementFromPoint?.(e.clientX, e.clientY)?.closest('[data-tile]'); if (b && el.contains(b)) { tapped = Date.now(); push(Number(b.dataset.tile)); } }});
    // A finger held or tapping fast must not select, zoom or bring up the browser's menus. Pointer events still come;
    // only the browser's own touch handling is stopped.
    for (const type of ['touchstart', 'touchend']) el.addEventListener(type, e => { if (e.cancelable) e.preventDefault(); }, {passive: false});
    el.addEventListener('click', e => { const b = e.target.closest('[data-tile]'); if (b && Date.now() - tapped > 500) push(Number(b.dataset.tile)); });
    bar.addEventListener('click', e => {
      const act = e.target.closest('[data-slide-act]')?.dataset.slideAct;
      if (act === 'hint' && !done) {
        const h = findSlideHint(tiles, lastEmpty);
        if (h) { hintIdx = h.index; api.sound?.('hintPing'); draw(); }
      } else if (act === 'daily') {
        daily = !daily;
        api.sound?.('tap');
        restart(daily);
      }
    });
    function restart(isDaily = daily) {
      daily = !!isDaily;
      tiles = daily ? shuffled(150, dailyInt('slide')) : shuffled();
      moves = 0; done = false; hintIdx = -1; errIdx = -1; lastEmpty = -1;
      api.score(0); draw();
    }
    if (saved?.tiles?.length === N * N) { tiles = saved.tiles; daily = !!saved.daily; moves = Number(saved.moves) || 0; done = false; api.score(moves); draw(); } else restart(false);
    return {restart: () => restart(daily), state: () => done ? null : {tiles, moves, daily}, key(e) { const d = ARROWS[e.key]; if (!d) return false; go(d); return true; }, dispose() { el.remove(); bar.remove(); }};
  },
};

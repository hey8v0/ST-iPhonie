// 游戏: little games, offline, all our own (ui/games/*): the kind the ads show and the classics. The list shows each with its best score; a game fills
// the page under a bar with the score, the best and 重新开始. Arrow keys (and WASD) play on a computer, swipes and the
// on-screen pad on a phone. Leaving the app pauses a game that runs by itself; coming back, a tap goes on.
// Best scores are kept in this browser (ui/games/kit.js store).
import {createView, esc, heading} from './common.js';
import {icon} from './icons.js';
import {store} from './games/kit.js';
import {gameSounds} from './games/sound.js';
import g2048 from './games/g2048.js';
import snake from './games/snake.js';
import tetris from './games/tetris.js';
import gomoku from './games/gomoku.js';
import mines from './games/mines.js';
import memory from './games/memory.js';
import slide from './games/slide.js';
import stack3 from './games/stack3.js';
import water from './games/water.js';
import suika from './games/suika.js';
import tower from './games/tower.js';
import hop from './games/hop.js';
import minecart from './games/minecart.js';
import jelly from './games/jelly.js';
import blockblast from './games/blockblast.js';
import nonogram from './games/nonogram.js';
import mahjong from './games/mahjong.js';
import solitaire from './games/solitaire.js';
import bubble from './games/bubble.js';
import reversi from './games/reversi.js';
import ultimatettt from './games/ultimatettt.js';
import chess from './games/chess.js';
import xiangqi from './games/xiangqi.js';
import connect4 from './games/connect4.js';
import blackjack from './games/blackjack.js';
import infinitettt from './games/infinitettt.js';
import balatro from './games/balatro.js';
import sudoku from './games/sudoku.js';
import flow from './games/flow.js';
import scoundrel from './games/scoundrel.js';
import survivor from './games/survivor.js';
import ballz from './games/ballz.js';
import match3 from './games/match3.js';
import battleship from './games/battleship.js';

import orchard from './games/orchard.js';
import liars from './games/liars.js';
import pocket from './games/pocket.js';
import doudizhu from './games/doudizhu.js';
import tablemj from './games/tablemj.js';
import fuse from './games/fuse.js';
import mastermind from './games/mastermind.js';
import klotski from './games/klotski.js';
import loopover from './games/loopover.js';
import lightsout from './games/lightsout.js';
import quoridor from './games/quoridor.js';
import hex from './games/hex.js';

// Featured arcade, roguelike, strategy & puzzle games first; two-column grid with alternating cover colors.
export const GAMES = [
  minecart, scoundrel,
  balatro, sudoku,
  survivor, ballz,
  match3, flow,
  battleship, ultimatettt,
  snake, orchard,
  blockblast, nonogram,
  mahjong, tetris,
  bubble, g2048,
  chess, liars,
  reversi, connect4,
  quoridor, blackjack,
  pocket, gomoku,
  hex, stack3,
  mastermind, mines,
  water, memory,
  tower, slide,
  loopover, jelly,
  fuse, suika,
  klotski, hop,
  solitaire, xiangqi,
  lightsout, tablemj,
  infinitettt, doudizhu,
];
const filters = {all: '全部', recent: '最近', solo: '单人', versus: '人机'};
const versus = new Set([
  battleship, liars, pocket, doudizhu, tablemj, fuse,
  infinitettt, reversi, xiangqi, ultimatettt, blackjack, connect4, chess, gomoku,
  mastermind, quoridor, hex,
]);
const scoreText = (game, n) => game.unit === '秒' ? `${n} 秒` : game.unit === '步' ? `${n} 步` : String(n);

export function gamesApp(ctx) {
  const v = createView(ctx, 'games'), best = store(ctx.win, detail => ctx.api.reportDiagnostic?.('小游戏', detail, 'warn')), keys = new ctx.win.AbortController(), sounds = gameSounds(ctx.win);
  let category = 'all';
  let hold, ignoreClick = false, settings = null, improved = false;
  const reduce = ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)');
  let light = sounds.mix.light;
  const lightMotion = () => light || !!reduce?.matches;
  const syncMotion = () => {
    light = sounds.mix.light;
    v.root.classList.toggle('game-light-motion', lightMotion());
    play?.setReduced?.(lightMotion());
  };
  reduce?.addEventListener?.('change', syncMotion, {signal:keys.signal});
  const cancelHold = () => { ctx.win.clearTimeout(hold); hold = null; };
  let pendingBest = 0, suspended = false;
  let game = null, play = null, paused = false, persistTimer = 0;
  let scoreEl = null, bestEl = null, overEl = null, lastScoreText = '', lastBestText = '';
  v.pagePath = () => game ? [game.id] : [];

  function renderList() {
    syncMotion();
    const records = best.summary(GAMES.map(g => g.id));
    const lastPlayed = g => records.get(g.id).lastPlayed || 0;
    let visible = GAMES;
    if (category === 'recent') {
      visible = GAMES.filter(lastPlayed).sort((a, b) => lastPlayed(b) - lastPlayed(a)).slice(0, 12);
    } else if (category !== 'all') {
      visible = GAMES.filter(g => versus.has(g) === (category === 'versus'));
    }
    const tabs = Object.entries(filters).map(([id, title]) =>
      `<button type="button" data-game-filter="${id}" aria-pressed="${category === id}">${title}</button>`).join('');
    v.draw(heading('小游戏', '', 'Arcade')
      + `<div class="segmented" role="group" aria-label="游戏分类">${tabs}</div>`
      + `<div class="game-list">${visible.map(g => {
        const b = records.get(g.id).best;
        return `<button type="button" class="game-card" data-game="${g.id}" style="--game-accent:${g.accent};--game-accent-light:${g.accentLight}"><span class="game-icon" aria-hidden="true">${icon(g.icon)}<span class="game-art">${esc(g.art)}</span></span><strong>${esc(g.name)}</strong><small>${b ? `${g.lower ? '最好' : '最高'} ${esc(scoreText(g, b))}` : esc(g.note)}</small></button>`;
      }).join('')}</div>`
      + `<p class="hint game-foot">${visible.length ? '最高分记在这个浏览器里。' : '还没有最近玩过的游戏，去「全部」挑一款吧。'}</p>`);
  }
  function bar() {
    const b = best.best(game.id);
    return `<div class="game-bar"><div class="game-score"><small>${game.unit === '秒' ? '用时' : game.unit === '步' ? '步数' : '分数'}</small><b data-game-score>0</b></div><div class="game-score"><small>${game.lower ? '最好' : '最高'}</small><b data-game-best>${b ? esc(scoreText(game, b)) : '—'}</b></div><button type="button" class="chip-button game-sound" data-action="game-sound" aria-pressed="${sounds.on}" aria-label="音效" title="点按静音，长按或 Shift + Enter 调整声音与动效" aria-haspopup="dialog">${icon(sounds.on ? 'volume' : 'volumeOff')}</button><button type="button" class="chip-button" data-action="game-restart">${esc(game.resetLabel || '重新开始')}</button></div>`;
  }
  /** The game as it is now is kept (or forgotten when it is over), to go on with next time. */
  function cancelPersist() { if (persistTimer) { ctx.win.clearTimeout(persistTimer); persistTimer = 0; } }
  function persist() {
    cancelPersist();
    if (!game) return;
    if (play?.state) best.keep(game.id, play.state(), pendingBest);
    else if (pendingBest) best.offer(game.id,pendingBest);
    pendingBest = 0;
  }
  function open(id) {
    close();
    game = GAMES.find(g => g.id === id);
    if (!game) return renderList();
    const saved = best.saved(game.id);
    v.draw(`<div class="game-page" data-playing="${game.id}"><div class="arc-title"><h2 class="game-title">${esc(game.name)}</h2>${game.live ? '<button type="button" class="chip-button" data-action="game-pause">暂停</button>' : ''}</div>${bar()}<div class="game-host" data-game-host></div><p class="hint game-how">${esc(game.how)}</p><div class="game-over" data-game-over hidden></div></div>`);
    const host = v.root.querySelector('[data-game-host]');
    const pauseBtn = v.root.querySelector('[data-action=game-pause]');
    scoreEl = v.root.querySelector('[data-game-score]');
    bestEl = v.root.querySelector('[data-game-best]');
    overEl = v.root.querySelector('[data-game-over]');
    lastScoreText = scoreEl ? scoreEl.textContent : '';
    lastBestText = bestEl ? bestEl.textContent : '';
    paused = suspended = false;
    syncMotion(); sounds.active(true); improved = false;
    let recordBefore = best.best(game.id);
    best.played(game.id, {resume: !!saved});
    play = game.make({doc: ctx.doc, win: ctx.win, host, saved, api: {
      /** A sound of the game (ui/games/sound.js), when sound is on. */
      lightMotion,
      flyScore(from, points) {
        if (!points || lightMotion() || !from?.animate || !scoreEl?.isConnected) return;
        const page = host.parentElement;
        page.querySelector('.game-flying-score')?.remove();
        const src=from.getBoundingClientRect(), dest=scoreEl.getBoundingClientRect(), area=page.getBoundingClientRect();
        if (!area.width || !area.height) return;
        const x=src.left+src.width/2, y=src.top+src.height/2;
        const token=ctx.doc.createElement('span');
        token.className='game-flying-score'; token.textContent='+'+points;
        token.setAttribute('aria-hidden','true');
        token.style.left=(x-area.left)/area.width*100+'%';
        token.style.top=(y-area.top)/area.height*100+'%';
        page.append(token);
        const dx=(dest.left+dest.width/2-x)*page.offsetWidth/area.width;
        const dy=(dest.top+dest.height/2-y)*page.offsetHeight/area.height;
        const flight=token.animate([{transform:'translate(-50%,-50%) scale(.75)'},{offset:.23,transform:'translate(-50%,-95%) scale(1.1)'},{transform:`translate(${dx}px,${dy}px) scale(.6)`,opacity:0}],{duration:510,easing:'ease-out'});
        flight.onfinish=flight.oncancel=()=>token.remove();
      },
      sound: (name, options) => sounds.play(name, options),
      save: () => later(),
      running: on => { if (pauseBtn) pauseBtn.hidden = !on; },
      score: n => {
        const text = scoreText(game, n);
        if (scoreEl && text !== lastScoreText) { lastScoreText = text; scoreEl.textContent = text;
          if (!lightMotion() && !scoreEl.getAnimations?.().length)
            scoreEl.animate?.([{transform:'translateY(4px)',opacity:.6},{transform:'translateY(-1px)'},{transform:'none'}],{duration:155});
        }
        if (game.continuous && n > recordBefore) {
          // Update the HUD now, coalesce synchronous storage writes with the snapshot.
          improved = true;
          pendingBest = recordBefore = n;
          later();
          if (bestEl && text !== lastBestText) { lastBestText = text; bestEl.textContent = text; }
        }
      },
      /** The game ended: the score is offered as a best; the card says so. win: it was won (not lost). */
      over: ({score = 0, win = false, text = '', goOn = false, inline = false} = {}) => {
        cancelPersist();
        pendingBest = 0;
        const record = best.offer(game.id, score, {lower: !!game.lower}) || (improved && score >= recordBefore);
        sounds.active(false);
        sounds.play(record ? 'record' : win ? 'win' : 'lose');
        if (overEl && !inline) {
          overEl.innerHTML = `<div class="game-over-card"><strong>${record ? '新纪录！' : win ? '赢啦！' : '游戏结束'}</strong>${text ? `<p>${esc(text)}</p>` : ''}${score ? `<p class="game-over-score">${esc(scoreText(game, score))}</p>` : ''}<div class="actions">${goOn ? '<button type="button" class="secondary" data-action="game-go-on">接着玩</button>' : ''}<button type="button" class="primary" data-action="game-restart" data-game-replay>再来一局</button></div></div>`;
          overEl.classList.toggle('is-record', record);
          overEl.hidden = false;
          overEl.querySelector('button')?.focus({preventScroll:true});
        }
        if (record && bestEl) { const bt = scoreText(game, score); lastBestText = bt; bestEl.textContent = bt; }
        best.keep(game.id, null);
        return record;
      },
      hideOver: () => { if (overEl) overEl.hidden = true; },
    }});
    // A game that runs by itself waits for 继续 when it was left off.
    if (saved && game.live) { paused = true; showPause('上一局还没玩完'); }
  }
  function close() { cancelHold(); sounds.active(false); persist(); play?.dispose?.(); play = null; game = null; paused = false; scoreEl = bestEl = overEl = null; }
  function restart() {
    if (!game) return;
    v.root.querySelector('[data-game-over]').hidden = true;
    persist(); paused = suspended = false;
    best.played(game.id);
    sounds.active(true); improved = false;
    play?.restart();
    persist();
  }
  function showPause(title = '已暂停') {
    const el = v.root.querySelector('[data-game-over]');
    if (!el || !el.hidden) return;
    sounds.active(false);
    el.classList.remove('is-record');
    el.innerHTML = `<div class="game-over-card"><strong>${esc(title)}</strong><div class="actions">${title === '已暂停' ? '' : '<button type="button" class="secondary" data-action="game-restart">重新开始</button>'}<button type="button" class="primary" data-action="game-go-on">继续</button></div></div>`;
    el.hidden = false;
    el.querySelector('[data-action=game-go-on]')?.focus({preventScroll:true});
  }

  v.root.addEventListener('pointerdown', () => sounds.unlock(), {signal: keys.signal});
  v.on('click', '[data-game-filter]', el => {
    if (category === el.dataset.gameFilter) return;
    const focus = el.matches(':focus-visible');
    category = el.dataset.gameFilter;
    renderList();
    if (focus) v.root.querySelector('[data-game-filter][aria-pressed=true]')?.focus({preventScroll: true});
  });
  v.on('click', '[data-game]', el => open(el.dataset.game));
  v.on('click', '[data-action=game-pause]', () => {
    if (game?.live && !paused && play?.pause?.() !== false) { paused = true; showPause(); persist(); }
  });
  v.on('click', '[data-action=game-restart]', async el => {
    const current = play;
    if (el.hasAttribute('data-game-replay')) return restart();
    const wasRunning = game.live && !paused && current?.pause && current.pause() !== false;
    if (wasRunning) paused = true;
    const held = !game.live && current?.pause && current.pause() !== false;
    const yes = await ctx.confirm(game.resetLabel ? game.resetLabel + '？' : '重新开始这局？', game.resetHint || '这一局的进度会清除，最高纪录会保留。');
    if (play !== current || v.disposed) return;
    if (yes) restart();
    else if (held) {
      if (ctx.doc.hidden || ctx.visible?.('games') === false) suspended = true;
      else current.resume?.();
    } else if (wasRunning) {
      if (ctx.doc.hidden || ctx.visible?.('games') === false) showPause();
      else { paused = false; current.resume?.(); }
    }
  });
  function soundSheet(button) {
    if (!game || settings) return;
    const owner = play, held = !paused && !!owner?.pause && owner.pause() !== false;
    if (held) paused = true;
    const {volume, ambient, light} = sounds.mix;
    const d = settings = ctx.dialog('游戏声音与动效', `
      <div class="group">
        <label class="setting-row">音量 <output>${Math.round(volume*100)}%</output>
          <input aria-label="游戏音量" type="range" min="0" max="100" value="${Math.round(volume*100)}" style="width:48%"></label>
        <label class="setting-row">海浪环境音<input type="checkbox" name="ambient" ${ambient?'checked':''}></label>
        <label class="setting-row">轻量动效<input type="checkbox" name="light" ${light?'checked':''}></label>
      </div><p class="hint">${sounds.on?'':'当前静音，点按顶栏喇叭可开启声音。'}轻量动效减少闪光、震动和粒子。系统开启减少动态效果时优先跟随系统。</p>`);
    d.overlay.addEventListener('input', ({target}) => {
      if (target.type === 'range') {
        sounds.configure({volume: target.valueAsNumber / 100});
        d.overlay.querySelector('output').textContent = target.value + '%';
      } else if (target.type === 'checkbox') {
        sounds.configure({[target.name]: target.checked});
        syncMotion();
      }
    });
    d.overlay.addEventListener('change', () => sounds.play('tap'));
    d.onClose(() => {
      settings = null;
      if (!owner || play !== owner || v.disposed) return;
      if (held) {
        if (ctx.doc.hidden || ctx.visible?.('games') === false) {
          if (game.live) showPause();
          else { paused = false; suspended = true; }
        } else { paused = false; owner.resume?.(); }
      }
      button.focus({preventScroll:true});
    });
  }
  const soundButton = e => e.target.closest?.('[data-action=game-sound]');
  v.root.addEventListener('pointerdown', e => {
    cancelHold(); ignoreClick = false;
    const button = soundButton(e);
    if (!button || e.button !== 0) return;
    hold = ctx.win.setTimeout(() => { ignoreClick = true; soundSheet(button); }, 480);
  }, {signal:keys.signal});
  for (const type of ['pointerup','pointercancel','pointerleave']) v.root.addEventListener(type,cancelHold,{signal:keys.signal});
  v.root.addEventListener('contextmenu', e => {
    const button = soundButton(e);
    if (button) { e.preventDefault(); cancelHold(); ignoreClick = true; soundSheet(button); }
  },{signal:keys.signal});
  v.root.addEventListener('keydown', e => {
    const button = soundButton(e);
    if (button) ignoreClick = false;
    if (button && e.key === 'Enter' && e.shiftKey) { e.preventDefault(); soundSheet(button); }
  },{signal:keys.signal});
  v.on('click', '[data-action=game-sound]', el => {
    if (ignoreClick || settings) { ignoreClick = false; return; }
    sounds.on = !sounds.on; el.innerHTML = icon(sounds.on ? 'volume' : 'volumeOff'); el.setAttribute('aria-pressed', String(sounds.on)); if (sounds.on) sounds.play('tap'); });
  v.on('click', '[data-action=game-go-on]', () => {
    overEl.hidden = true; paused = false; sounds.active(true); play?.resume?.();
    v.root.querySelector('[data-game-host] canvas[tabindex]')?.focus({preventScroll:true});
  });
  // Keys while the game is on screen (not while typing somewhere).
  ctx.doc.addEventListener('keydown', e => {
    if (!play || paused || settings || v.disposed || ctx.visible?.('games') === false || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    sounds.unlock();
    if (e.target.closest?.('button') && (e.key === 'Enter' || e.key === ' ')) return;
    if (!overEl?.hidden) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); v.root.querySelector('[data-game-over] button')?.click(); } return; }
    if (play.key?.(e)) e.preventDefault();
  }, {signal: keys.signal});
  ctx.doc.addEventListener('keyup', e => { if (play && !paused) play.keyup?.(e); }, {signal: keys.signal});

  v.back = () => { if (!game) return false; if (play?.back?.()) return true; close(); renderList(); return true; };
  ctx.doc.addEventListener('visibilitychange', () => sounds.active(!!game && !ctx.doc.hidden && !paused && overEl?.hidden && ctx.visible?.('games') !== false), {signal: keys.signal});
  v.leave = () => {
    cancelHold(); sounds.active(false);
    if (!paused && play?.pause && play.pause() !== false) {
      if (game?.live) { paused = true; showPause(); }
      else suspended = true;
    }
    persist();
  };
  v.resume = () => { sounds.active(!!game && !paused && overEl?.hidden); if (suspended) { suspended = false; play?.resume?.(); } };
  ctx.win.addEventListener('pagehide', persist, {signal: keys.signal});
  // Keep stateful games persisted on input, debounced so rapid taps/moves never block the main thread with sync storage writes.
  const later = () => {
    if (!game || !play?.state || paused || !overEl?.hidden || play.active?.()) return;
    if (persistTimer) return;
    const delay = game.live || (game.continuous && game !== jelly) ? 950 : 420;
    persistTimer = ctx.win.setTimeout(() => {
      persistTimer = 0;
      if (play?.active?.()) return;
      persist();
    }, delay);
  };
  v.root.addEventListener('pointerup', later, {signal: keys.signal});
  ctx.doc.addEventListener('keyup', e => { if (play && !paused && !e.target.closest?.('input, textarea')) later(); }, {signal: keys.signal});
  v.refresh = () => { if (!game) renderList(); else if (ctx.visible?.('games') !== false) v.resume(); };
  const dispose = v.dispose;
  v.dispose = () => { close(); keys.abort(); sounds.close(); dispose(); };
  renderList();
  return v;
}

// 游戏: little games, offline, all our own (ui/games/*): the kind the ads show and the classics. The list shows each with its best score; a game fills
// the page under a bar with the score, the best and 重新开始. Arrow keys (and WASD) play on a computer, swipes and the
// on-screen pad on a phone. Leaving the app pauses a game that runs by itself; coming back, a tap goes on.
// Best scores are kept in this browser (ui/games/kit.js store).
import {createView, esc, heading} from './common.js';
import {icon} from './icons.js';
import {store} from './games/kit.js';
import {gameSounds} from './games/sound.js';
import {GAME_CATALOG, getLoadedGame, loadGame, loadAllGames} from './games/catalog.js';

// Featured arcade, roguelike, strategy & puzzle games first; two-column grid with alternating cover colors.
// Individual game modules load lazily on first tap (ui/games/catalog.js).
export const GAMES = GAME_CATALOG;
export {loadGame, loadAllGames};
const filters = {all: '全部', recent: '最近', solo: '单人', versus: '人机'};
const isVersus = g => !!g.versus;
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
  let openEpoch = 0, loadingGameId = '';
  let scoreEl = null, bestEl = null, overEl = null, lastScoreText = '', lastBestText = '';
  const clearLoading = () => {
    loadingGameId = '';
    for (const el of v.root.querySelectorAll('.game-card[data-loading]')) el.removeAttribute('data-loading');
  };
  v.pagePath = () => game ? [game.id] : [];

  function renderList() {
    syncMotion();
    const records = best.summary(GAMES.map(g => g.id));
    const lastPlayed = g => records.get(g.id).lastPlayed || 0;
    let visible = GAMES;
    if (category === 'recent') {
      visible = GAMES.filter(lastPlayed).sort((a, b) => lastPlayed(b) - lastPlayed(a)).slice(0, 12);
    } else if (category !== 'all') {
      visible = GAMES.filter(g => isVersus(g) === (category === 'versus'));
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
  function mountGame(mod) {
    close();
    game = mod;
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
        if (record || win) {
          ctx.api.recordLifeEvent?.({
            kind: 'game',
            scope: 'public',
            text: record
              ? `在小游戏「${game.name}」刷新了新纪录${score ? `（${scoreText(game, score)}）` : ''}`
              : `在小游戏「${game.name}」赢了一局${score ? `（${scoreText(game, score)}）` : ''}`,
            dedupKey: `game:${game.id}`,
          });
        }
        best.keep(game.id, null);
        return record;
      },
      hideOver: () => { if (overEl) overEl.hidden = true; },
    }});
    // A game that runs by itself waits for 继续 when it was left off.
    if (saved && game.live) { paused = true; showPause('上一局还没玩完'); }
  }
  function open(id) {
    const meta = GAMES.find(g => g.id === id);
    if (!meta) { openEpoch++; clearLoading(); close(); return renderList(); }
    const cached = getLoadedGame(id);
    if (cached) { openEpoch++; clearLoading(); mountGame(cached); return; }
    const myEpoch = ++openEpoch;
    clearLoading();
    loadingGameId = id;
    const card = v.root.querySelector(`.game-card[data-game="${id}"]`);
    card?.setAttribute('data-loading', '');
    loadGame(id).then(mod => {
      if (myEpoch !== openEpoch || v.disposed) return;
      clearLoading();
      if (!mod) { ctx.notify?.('没有找到这款小游戏', {error: true}); return; }
      mountGame(mod);
    }, error => {
      if (myEpoch !== openEpoch || v.disposed) return;
      clearLoading();
      ctx.notify?.('这款小游戏没加载出来，可以再点一次重试：' + (error?.message || '加载失败'), {error: true});
    });
  }
  function close() { openEpoch++; clearLoading(); cancelHold(); sounds.active(false); persist(); play?.dispose?.(); play = null; game = null; paused = suspended = false; scoreEl = bestEl = overEl = null; }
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
    openEpoch++; clearLoading();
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
    const held = !game.live && !suspended && current?.pause && current.pause() !== false;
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
    const owner = play, held = !paused && !suspended && !!owner?.pause && owner.pause() !== false;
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

  v.back = () => {
    if (!game) {
      if (loadingGameId) { openEpoch++; clearLoading(); return true; }
      return false;
    }
    if (play?.back?.()) return true;
    close(); renderList(); return true;
  };
  ctx.doc.addEventListener('visibilitychange', () => sounds.active(!!game && !ctx.doc.hidden && !paused && overEl?.hidden && ctx.visible?.('games') !== false), {signal: keys.signal});
  v.leave = () => {
    if (loadingGameId) { openEpoch++; clearLoading(); }
    cancelHold(); sounds.active(false);
    if (!paused && !suspended && play?.pause && play.pause() !== false) {
      if (game?.live) { paused = true; showPause(); }
      else suspended = true;
    }
    persist();
  };
  v.resume = () => {
    if (v.disposed || ctx.doc.hidden || ctx.visible?.('games') === false) return;
    sounds.active(!!game && !paused && overEl?.hidden);
    if (suspended && !paused && !settings) { suspended = false; play?.resume?.(); }
  };
  ctx.win.addEventListener('pagehide', persist, {signal: keys.signal});
  // Keep stateful games persisted on input, debounced so rapid taps/moves never block the main thread with sync storage writes.
  const later = () => {
    if (!game || !play?.state || paused || !overEl?.hidden || play.active?.()) return;
    if (persistTimer) return;
    const delay = game.live || (game.continuous && game.id !== 'jelly') ? 950 : 420;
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

// Chat group games, 2-player board launchers, board dock, pat picker & song-writing sheets extracted from ui/chat.js.
import { btn, esc, field, input, textArea } from './common.js';
import { icon } from './icons.js';
import { BOARDS, BOARD_TYPES, CHAT_MM_COLORS, randomMMCode } from '../core/board.js';
import { CHAIN_MODES, GAME_LIMITS } from '../core/chats.js';
import { boardIconName, boardShortState } from './chat-boards.js';

export function createChatGameSheets({
  ctx,
  api,
  getThread,
  getThreadId,
  typing,
  myName,
  shown,
  avatar,
  engine,
  pat,
  sheet,
  value,
  post,
  requestReply,
  render,
  getDockBoard,
  setDockBoard,
  resetBoardTools,
  gameHTML,
}) {
  async function openWritten(song) {
    const draft = await api.getSongDraft?.(song.draft).catch(() => null);
    if (!draft) return false;
    const made = draft.songs.length ? (await api.listSongs().catch(() => [])).find(s => s.id === draft.songs.at(-1)) : null;
    if (made) { api.musicPlayList?.([made], 0, 'library').catch(error => ctx.notify(error.message, { error: true })); return true; }
    ctx.showSongDraft?.(song.draft);
    return true;
  }

  function writeSong() {
    const thread = getThread(), threadId = getThreadId();
    const group = thread.type === 'group', remembered = api.getState().music.writing, id = threadId;
    const d = sheet('写首歌', `${group ? field('谁写', `<span class="select"><select data-field="who" aria-label="谁写">${thread.members.map(n => `<option value="${esc(n)}">${esc(shown(n))}</option>`).join('')}</select></span>`) : ''}
      ${field('写什么', textArea('about', '', 'rows="3" maxlength="2000" placeholder="比如：写写我们第一次见面那天。不填就让 TA 自己想"'))}
      ${field('语言', input('language', remembered.language, 'text', 'maxlength="200"'))}
      ${field('曲风', input('genre', remembered.genre, 'text', 'maxlength="200" placeholder="可以不填，TA 自己定"'))}
      <div class="actions">${btn('song-write', icon('send') + '让 TA 写', 'primary')}</div>
      <p class="hint">会调用一次文字模型。写好以后是一张歌卡，点开能看歌词、唱出来。</p>`, {
      'song-write': () => {
        if (!api.songWriteFor) throw Error('要在酒馆里打开小手机，才能让 TA 写');
        const form = { ...remembered, who: group ? value(d, 'who') : thread.members[0], about: value(d, 'about'), language: value(d, 'language'), genre: value(d, 'genre') };
        d.close();
        ctx.notify(`${shown(form.who)}在写了，写好了会发过来`);
        api.songWriteFor(id, form).catch(error => ctx.notify(error.message, { error: true }));
      },
    });
  }

  function choosePat() {
    const thread = getThread();
    if (thread.type !== 'group') return pat(thread.members[0]);
    const d = sheet('拍一拍', `<div class="pick-list">${thread.members.map(n => `<button class="list-row" data-action="pat-one" data-name="${esc(n)}">${avatar(n, engine(n), 36)}<span><strong>${esc(n)}</strong></span>${icon('hand')}</button>`).join('')}</div>`, {
      'pat-one': async b => { d.close(); await pat(b.dataset.name); },
    });
  }

  function boardDockHTML() {
    const thread = getThread(), threadId = getThreadId();
    if (!thread || thread.type !== 'dm') return '';
    const isBoard = m => m.kind === 'game' && BOARD_TYPES.includes(m.game?.type);
    const boardMap = new Map();
    for (const m of thread.openBoards || []) if (isBoard(m)) boardMap.set(m.id, m);
    for (const m of thread.messages) if (isBoard(m)) boardMap.set(m.id, m);
    const openBoards = [...boardMap.values()].filter(m => m.game.open);
    let dockBoard = getDockBoard();
    if (dockBoard.thread !== threadId) {
      dockBoard = { thread: threadId, mid: null, open: false };
      setDockBoard(dockBoard);
    }
    const dockedMsg = dockBoard.mid ? (boardMap.get(dockBoard.mid) || null) : null;
    if (dockBoard.open && !dockedMsg) {
      dockBoard.open = false;
      dockBoard.mid = null;
    }
    const pills = [...openBoards];
    if (dockBoard.open && dockedMsg && !dockedMsg.game.open) pills.push(dockedMsg);
    if (!pills.length) return '';
    const pillsHTML = pills.map(bm => {
      const g = bm.game;
      const active = dockBoard.open && dockBoard.mid === bm.id;
      const myTurn = g.open && g.turn === 'me' && !typing();
      return `<button type="button" class="board-dock-pill${active ? ' is-active' : ''}${myTurn ? ' is-turn' : ''}" data-action="board-dock-toggle" data-mid="${esc(bm.id)}" aria-expanded="${active}" aria-pressed="${active}">${icon(boardIconName(g.type))}<span class="bdp-name">${esc(BOARDS[g.type].name)}</span><small class="bdp-state">${esc(boardShortState(g))}</small></button>`;
    }).join('');
    return `<div class="chat-board-dock${dockBoard.open ? ' is-open' : ''}">
      <div class="chat-board-bar" role="region" aria-label="进行中的棋局"><div class="chat-board-pills" data-hscroll>${pillsHTML}</div>${dockBoard.open ? `<button type="button" class="board-dock-close" data-action="board-dock-close" aria-label="收起棋盘" title="收起棋盘">${icon('up')}</button>` : ''}</div>
      ${dockBoard.open && dockedMsg ? `<div class="chat-board-stage">${gameHTML(dockedMsg, { dock: true })}</div>` : ''}
    </div>`;
  }

  async function startGame(game) {
    await post([{ from: 'me', kind: 'game', game }]);
    requestReply();
  }

  function voteSheet() {
    let count = 2;
    const optionsHTML = () => Array.from({ length: count }, (_, i) => input('vote-opt-' + i, '', 'text', `maxlength="${GAME_LIMITS.option}" placeholder="选项 ${i + 1}" data-vote-opt`)).join('');
    const d = sheet('发起投票', `${field('问题', input('vote-q', '', 'text', `maxlength="${GAME_LIMITS.question}" placeholder="比如：周末去哪玩？"`))}
      <div class="field"><span>选项</span><div class="vote-inputs" data-vote-inputs>${optionsHTML()}</div></div>
      <div class="actions">${btn('vote-more', icon('add') + '再加一个选项', 'text-button')}${btn('vote-go', '发起', 'primary')}</div>`, {
      'vote-more': () => {
        if (count >= GAME_LIMITS.options) { ctx.notify(`最多 ${GAME_LIMITS.options} 个选项`); return; }
        const box = d.body.querySelector('[data-vote-inputs]'), kept = [...box.querySelectorAll('input')].map(x => x.value);
        count++; box.innerHTML = optionsHTML();
        [...box.querySelectorAll('input')].forEach((x, i) => { x.value = kept[i] || ''; });
        box.querySelectorAll('input')[count - 1]?.focus();
      },
      'vote-go': async () => {
        const question = value(d, 'vote-q'), options = [...d.body.querySelectorAll('[data-vote-opt]')].map(x => x.value.trim()).filter(Boolean);
        if (!question) { ctx.notify('先写下要投什么'); return; }
        if (new Set(options).size < 2) { ctx.notify('至少两个不一样的选项'); return; }
        d.close();
        await startGame({ type: 'vote', question, options: [...new Set(options)], votes: [], open: true });
      },
    });
  }

  async function spin() {
    const thread = getThread();
    if (thread?.type !== 'group') return;
    const pool = [...thread.members, 'me'], target = pool[Math.floor(Math.random() * pool.length)];
    await post([{ from: 'me', kind: 'game', game: { type: 'truth', pool, target, choice: '' } }]);
    requestReply();
  }

  function chainSheet() {
    let mode = 'idiom';
    const d = sheet('接龙', `<div class="segmented" role="group" aria-label="怎么接">${Object.entries(CHAIN_MODES).map(([k, t]) => `<button type="button" data-chain-mode="${k}" aria-pressed="${k === mode}">${t}</button>`).join('')}</div>
      ${field('第一句', input('chain-first', '', 'text', `maxlength="${GAME_LIMITS.entry}" placeholder="比如：一马当先"`))}
      <div class="actions">${btn('chain-go', '开始', 'primary')}</div>`, {
      'chain-go': async () => {
        const first = value(d, 'chain-first');
        if (!first) { ctx.notify(mode === 'idiom' ? '先写一个成语' : '先写故事的第一句'); return; }
        d.close();
        await startGame({ type: 'chain', mode, entries: [{ from: 'me', text: first }], open: true });
      },
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-chain-mode]');
      if (!b) return;
      mode = b.dataset.chainMode;
      for (const x of d.body.querySelectorAll('[data-chain-mode]')) x.setAttribute('aria-pressed', String(x === b));
      d.body.querySelector('[data-field=chain-first]').placeholder = mode === 'idiom' ? '比如：一马当先' : '比如：那天放学，雨下得特别大';
    });
  }

  function chainLine(m) {
    const g = m.game, last = g.entries.at(-1), threadId = getThreadId();
    const d = sheet('接一句', `<p class="help-copy">接到：${esc(last.from === 'me' ? myName() : shown(last.from))}：${esc(last.text)}</p>${field(CHAIN_MODES[g.mode], input('chain-next', '', 'text', `maxlength="${GAME_LIMITS.entry}"`))}<div class="actions">${btn('chain-next-go', '接上', 'primary')}</div>`, {
      'chain-next-go': async () => {
        const text = value(d, 'chain-next');
        if (!text) return;
        d.close();
        await api.updateChatMessage(threadId, m.id, { game: { entries: [...g.entries, { from: 'me', text }] } });
        requestReply();
      },
    });
  }

  function gameSheet() {
    const d = sheet('群游戏', `<div class="pick-list game-pick">
      <button type="button" class="list-row" data-action="g-vote">${icon('vote')}<span><strong>投票</strong><small>一个问题，几个选项</small></span></button>
      <button type="button" class="list-row" data-action="g-truth">${icon('dice')}<span><strong>真心话大冒险</strong><small>转盘抽一个人，也可能是你</small></span></button>
      <button type="button" class="list-row" data-action="g-chain">${icon('chain')}<span><strong>接龙</strong><small>成语接龙或故事接龙</small></span></button></div>`, {
      'g-vote': () => { d.close(); voteSheet(); },
      'g-truth': async () => { d.close(); await spin(); },
      'g-chain': () => { d.close(); chainSheet(); },
    });
  }

  async function startBoard(type, first, extra = {}) {
    const thread = getThread(), threadId = getThreadId();
    if (thread?.type !== 'dm') return;
    resetBoardTools();
    const tid = threadId;
    let createdId = null;
    await post([{ from: 'me', kind: 'game', game: { type, them: thread.members[0], first, moves: [], ...extra } }], {
      save: async (id, items) => {
        const saved = await api.appendChat(id, items, { read: true });
        const added = saved?.messages?.findLast?.(m => m.kind === 'game' && m.game?.type === type);
        if (added?.id) {
          createdId = added.id;
          setDockBoard({ thread: tid, mid: createdId, open: true });
        }
        return saved;
      },
    });
    if (createdId && getThreadId() === tid) render();
    if (first !== 'me') requestReply();
  }

  function mastermindSecretSheet(them) {
    let pick = [-1, -1, -1, -1];
    const renderBody = () => `<p class="help-copy">挑 4 种不重复颜色作为秘密密码，让 ${esc(shown(them))} 在 7 次内破译！</p>
      <div class="cmm-setup-slots">${pick.map((cid, i) => {
        const col = cid >= 0 ? CHAT_MM_COLORS[cid] : null;
        return `<button type="button" class="cmm-peg${col ? ' is-lit' : ''}" data-ms-slot="${i}"${col ? ` style="--cmm-c:${col.hex};--cmm-g:${col.glow}"` : ''}>${col ? col.sym : i + 1}</button>`;
      }).join('')}</div>
      <div class="cmm-pal">${CHAT_MM_COLORS.map(c => `<button type="button" class="cmm-sw${pick.includes(c.id) ? ' is-used' : ''}" data-ms-col="${c.id}" style="--cmm-c:${c.hex};--cmm-g:${c.glow}">${c.name}</button>`).join('')}<button type="button" class="cmm-sw cmm-clr" data-ms-rand="1">随机</button></div>
      <div class="actions">${btn('ms-go', '锁定并开始', 'primary', pick.every(v => v >= 0) ? '' : 'disabled')}</div>`;
    const d = sheet('设定密码', renderBody(), {
      'ms-go': async () => {
        if (!pick.every(v => v >= 0)) return;
        d.close();
        await startBoard('mastermind', them, { secret: pick.slice() });
      },
    });
    d.body.addEventListener('click', e => {
      const cBtn = e.target.closest('[data-ms-col]');
      if (cBtn) {
        const cid = Number(cBtn.dataset.msCol);
        const dup = pick.indexOf(cid);
        if (dup >= 0) pick[dup] = -1;
        else { const empty = pick.indexOf(-1); if (empty >= 0) pick[empty] = cid; }
        d.body.innerHTML = renderBody();
        return;
      }
      const sBtn = e.target.closest('[data-ms-slot]');
      if (sBtn) { pick[Number(sBtn.dataset.msSlot)] = -1; d.body.innerHTML = renderBody(); return; }
      if (e.target.closest('[data-ms-rand]')) { pick = randomMMCode(); d.body.innerHTML = renderBody(); }
    });
  }

  function playSheet() {
    const thread = getThread();
    if (thread?.type !== 'dm') return;
    const them = thread.members[0];
    let first = 'me';
    const d = sheet('小游戏', `<div class="segmented" role="group" aria-label="谁先下">${[['me', '我先'], ['them', `${shown(them)}先`]].map(([k, t]) => `<button type="button" data-play-first="${k}" aria-pressed="${k === first}">${esc(t)}</button>`).join('')}</div>
      <div class="pick-list game-pick">
      <button type="button" class="list-row" data-action="p-mastermind">${icon('arcmastermind')}<span><strong>超级密码机</strong><small>6色4位 LED 破译 · 猜 TA 密码或让 TA 猜你设的</small></span></button>
      <button type="button" class="list-row" data-action="p-quoridor">${icon('arcquoridor')}<span><strong>步步为营</strong><small>7×7 筑墙迷宫竞速，每人 5 面木墙</small></span></button>
      <button type="button" class="list-row" data-action="p-hex">${icon('archex')}<span><strong>蜂巢连棋</strong><small>7×7 六边形连通博弈，绝无平局</small></span></button>
      <button type="button" class="list-row" data-action="p-connect4">${icon('board')}<span><strong>四子棋</strong><small>6×7 重力落子，四子连线即胜</small></span></button>
      <button type="button" class="list-row" data-action="p-infinitettt">${icon('grid')}<span><strong>无限三子棋</strong><small>每人限留 3 颗子，永不平局</small></span></button>
      <button type="button" class="list-row" data-action="p-chess">${icon('crown')}<span><strong>国际象棋</strong><small>标准 8×8 棋盘，完整规则对弈</small></span></button>
      <button type="button" class="list-row" data-action="p-reversi">${icon('board')}<span><strong>黑白棋</strong><small>夹住对方棋子翻转，终局子多者胜</small></span></button>
      <button type="button" class="list-row" data-action="p-gomoku">${icon('board')}<span><strong>五子棋</strong><small>九路棋盘，五个连成一线就赢</small></span></button>
      <button type="button" class="list-row" data-action="p-ttt">${icon('grid')}<span><strong>井字棋</strong><small>三个连成一线就赢</small></span></button></div>`, {
      'p-mastermind': async () => {
        d.close();
        if (first === 'me') await startBoard('mastermind', 'me', { secret: randomMMCode() });
        else mastermindSecretSheet(them);
      },
      'p-quoridor': async () => { d.close(); await startBoard('quoridor', first === 'me' ? 'me' : them); },
      'p-hex': async () => { d.close(); await startBoard('hex', first === 'me' ? 'me' : them); },
      'p-connect4': async () => { d.close(); await startBoard('connect4', first === 'me' ? 'me' : them); },
      'p-infinitettt': async () => { d.close(); await startBoard('infinitettt', first === 'me' ? 'me' : them); },
      'p-chess': async () => { d.close(); await startBoard('chess', first === 'me' ? 'me' : them); },
      'p-reversi': async () => { d.close(); await startBoard('reversi', first === 'me' ? 'me' : them); },
      'p-gomoku': async () => { d.close(); await startBoard('gomoku', first === 'me' ? 'me' : them); },
      'p-ttt': async () => { d.close(); await startBoard('ttt', first === 'me' ? 'me' : them); },
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('[data-play-first]');
      if (!b) return;
      first = b.dataset.playFirst;
      for (const x of d.body.querySelectorAll('[data-play-first]')) x.setAttribute('aria-pressed', String(x === b));
    });
  }

  return {
    openWritten,
    writeSong,
    choosePat,
    boardDockHTML,
    gameSheet,
    startGame,
    voteSheet,
    spin,
    chainSheet,
    chainLine,
    playSheet,
    mastermindSecretSheet,
    startBoard,
  };
}

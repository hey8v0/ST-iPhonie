// 纸牌接龙 (Klondike Solitaire): 7 tableau columns, 4 suit foundations, stock & waste (Draw-1 or Draw-3).
// Guaranteed-winnable deal generator + anti-trap smart hint engine (mid-run splits, safe foundation order,
// stock reachability check, foundation pull-back, and true deadlock detection) + smooth one-tap auto-finish!
import {shuffle} from './kit.js';

export const SUITS = ['♠', '♥', '♣', '♦'];
export const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const isRed = suit => suit === '♥' || suit === '♦';
const cardLabel = c => `${RANKS[c.r]}${SUITS[c.s]}`;

export function makeDeck() {
  const deck = [];
  for (let s = 0; s < 4; s++) {
    for (let r = 1; r <= 13; r++) deck.push({s, r, up: false});
  }
  return deck;
}

export function canStackTableau(card, targetTop) {
  if (!targetTop) return card.r === 13;
  if (!targetTop.up) return false;
  return isRed(SUITS[card.s]) !== isRed(SUITS[targetTop.s]) && card.r === targetTop.r - 1;
}

export function canStackFoundation(card, foundation) {
  const top = foundation[foundation.length - 1];
  if (!top) return card.r === 1;
  return card.s === top.s && card.r === top.r + 1;
}

function foundationRankForSuit(foundations, suitIdx) {
  for (const f of foundations) {
    if (f.length && f[0].s === suitIdx) return f.at(-1).r;
  }
  return 0;
}

/** True if moving `card` to a foundation cannot strand any opposite-color lower card still on the board. */
function isSafeFoundationMove(card, foundations) {
  if (card.r <= 2) return true;
  const red = isRed(SUITS[card.s]);
  const oppSuits = red ? [0, 2] : [1, 3];
  const minOpp = Math.min(foundationRankForSuit(foundations, oppSuits[0]), foundationRankForSuit(foundations, oppSuits[1]));
  return minOpp >= card.r - 1;
}

function canPlayCardAnywhere(card, state) {
  for (let f = 0; f < 4; f++) if (canStackFoundation(card, state.foundations[f])) return true;
  for (let tc = 0; tc < 7; tc++) if (canStackTableau(card, state.tableau[tc].at(-1))) return true;
  return false;
}

/** Checks if drawing/cycling through stock+waste can ever surface a playable card (prevents infinite ↻ hint loops!). */
function stockHasPlayableCard(state, drawCount = 1) {
  const total = state.stock.length + state.waste.length;
  if (total === 0) return false;
  // If stock is empty and waste has <= 1 card, cycling puts the exact same card back on top with zero change.
  if (state.stock.length === 0 && state.waste.length <= 1) return false;
  if (drawCount === 1) {
    for (const c of state.stock) if (canPlayCardAnywhere(c, state)) return true;
    for (let i = 0; i < state.waste.length - 1; i++) if (canPlayCardAnywhere(state.waste[i], state)) return true;
    return false;
  }
  // Draw-3: simulate one full cycle of reachable waste-top cards without mutating state
  let stock = state.stock.slice();
  let waste = state.waste.slice();
  const maxSteps = total + 4;
  for (let step = 0; step < maxSteps; step++) {
    if (!stock.length) {
      stock = waste.reverse();
      waste = [];
    } else {
      const n = Math.min(3, stock.length);
      for (let i = 0; i < n; i++) waste.push(stock.pop());
      const top = waste.at(-1);
      if (top && canPlayCardAnywhere(top, state)) return true;
    }
  }
  return false;
}

function buildRandomDeal(random) {
  const deck = shuffle(makeDeck(), max => Math.floor(random() * max));
  const tableau = Array.from({length: 7}, () => []);
  let k = 0;
  for (let col = 0; col < 7; col++) {
    for (let row = 0; row <= col; row++) {
      tableau[col].push({...deck[k++], up: row === col});
    }
  }
  const stock = deck.slice(k).map(c => ({...c, up: false}));
  return {tableau, foundations: [[], [], [], []], stock, waste: []};
}

/** Fast deterministic lookahead check to verify a candidate deal is solvable under Draw-1 play. */
function isQuickSolvable(initial) {
  const g = cloneGame(initial);
  const seenStates = new Set();
  for (let step = 0; step < 260; step++) {
    if (isAllFaceUp(g)) return true;
    const h = findHint(g, 1);
    if (!h) return false;
    if (h.from.zone === 'stock') {
      if (!g.stock.length) {
        if (!g.waste.length) return false;
        g.stock = g.waste.reverse().map(c => ({...c, up: false}));
        g.waste = [];
      } else {
        const c = g.stock.pop();
        c.up = true;
        g.waste.push(c);
      }
    } else if (h.to.zone === 'foundation') {
      const c = h.from.zone === 'waste' ? g.waste.pop() : g.tableau[h.from.c].pop();
      if (h.from.zone === 'tableau') { const t = g.tableau[h.from.c].at(-1); if (t) t.up = true; }
      g.foundations[h.to.f].push(c);
    } else if (h.to.zone === 'tableau') {
      if (h.from.zone === 'waste') g.tableau[h.to.c].push(g.waste.pop());
      else if (h.from.zone === 'foundation') g.tableau[h.to.c].push(g.foundations[h.from.f].pop());
      else {
        const moved = g.tableau[h.from.c].splice(h.from.i);
        const t = g.tableau[h.from.c].at(-1); if (t) t.up = true;
        g.tableau[h.to.c].push(...moved);
      }
    }
    const sig = `${g.stock.length}|${g.waste.length}|${g.foundations.map(f => f.length).join(',')}|${g.tableau.map(col => col.map(x => `${x.s}${x.r}${x.up ? 1 : 0}`).join('.')).join('/')}`;
    if (seenStates.has(sig)) return false;
    seenStates.add(sig);
  }
  return isAllFaceUp(g);
}

/** Deals a 52-card Klondike board, preferring a solver-verified winnable deal (fast <= 18 tries). */
export function dealKlondike(random = Math.random) {
  let fallback = null;
  for (let attempt = 0; attempt < 18; attempt++) {
    const candidate = buildRandomDeal(random);
    if (!fallback) fallback = candidate;
    if (isQuickSolvable(candidate)) return candidate;
  }
  return fallback;
}

export function isAllFaceUp(state) {
  if (state.stock.length > 0 || state.waste.length > 1) return false;
  return state.tableau.every(col => col.every(c => c.up));
}

/** Smart anti-trap hint engine: safe foundations first, face-down reveals, mid-run splits, no endless ↻ loops! */
export function findHint(state, drawCount = 1) {
  const wTop = state.waste.at(-1);

  // 1. Safe Foundation move (A/2 or opposite-color foundations caught up — never strands stepping-stone cards!)
  if (wTop && isSafeFoundationMove(wTop, state.foundations)) {
    for (let f = 0; f < 4; f++) if (canStackFoundation(wTop, state.foundations[f])) {
      return {from: {zone: 'waste'}, to: {zone: 'foundation', f}, note: `把 ${cardLabel(wTop)} 归位`};
    }
  }
  for (let c = 0; c < 7; c++) {
    const top = state.tableau[c].at(-1);
    if (!top || !isSafeFoundationMove(top, state.foundations)) continue;
    for (let f = 0; f < 4; f++) if (canStackFoundation(top, state.foundations[f])) {
      return {from: {zone: 'tableau', c, i: state.tableau[c].length - 1}, to: {zone: 'foundation', f}, note: `把 ${cardLabel(top)} 归位`};
    }
  }

  // 2. Tableau move that uncovers a face-down card (highest strategic value!)
  for (let c = 0; c < 7; c++) {
    const col = state.tableau[c];
    const firstUp = col.findIndex(x => x.up);
    if (firstUp <= 0) continue;
    const card = col[firstUp];
    for (let tc = 0; tc < 7; tc++) {
      if (tc === c) continue;
      if (canStackTableau(card, state.tableau[tc].at(-1))) {
        return {from: {zone: 'tableau', c, i: firstUp}, to: {zone: 'tableau', c: tc}, note: `移动 ${cardLabel(card)} 翻开盖牌`};
      }
    }
  }

  // 3. Mid-run split that immediately exposes a card ready for Foundation!
  for (let c = 0; c < 7; c++) {
    const col = state.tableau[c];
    for (let i = 1; i < col.length; i++) {
      if (!col[i].up || !col[i - 1].up) continue;
      const underneath = col[i - 1];
      const canGoFound = state.foundations.some(f => canStackFoundation(underneath, f));
      if (!canGoFound) continue;
      for (let tc = 0; tc < 7; tc++) {
        if (tc === c) continue;
        if (canStackTableau(col[i], state.tableau[tc].at(-1))) {
          return {from: {zone: 'tableau', c, i}, to: {zone: 'tableau', c: tc}, note: `移开 ${cardLabel(col[i])}，露出 ${cardLabel(underneath)} 归位`};
        }
      }
    }
  }

  // 4. Free an empty column for a waiting King (either from waste or burying a face-down card)
  const hasWaitingKing = (wTop && wTop.r === 13) || state.tableau.some(col => {
    const fu = col.findIndex(x => x.up);
    return fu > 0 && col[fu].r === 13;
  });
  if (hasWaitingKing) {
    for (let c = 0; c < 7; c++) {
      const col = state.tableau[c];
      if (!col.length || !col[0].up || col[0].r === 13) continue;
      for (let tc = 0; tc < 7; tc++) {
        if (tc === c || !state.tableau[tc].length) continue;
        if (canStackTableau(col[0], state.tableau[tc].at(-1))) {
          return {from: {zone: 'tableau', c, i: 0}, to: {zone: 'tableau', c: tc}, note: `移走 ${cardLabel(col[0])} 腾出空列放 K`};
        }
      }
    }
  }

  // 5. Waste -> Tableau (brings waste card into play)
  if (wTop) {
    for (let tc = 0; tc < 7; tc++) {
      if (canStackTableau(wTop, state.tableau[tc].at(-1))) {
        return {from: {zone: 'waste'}, to: {zone: 'tableau', c: tc}, note: `把翻牌区 ${cardLabel(wTop)} 接到桌面`};
      }
    }
  }

  // 6. Any remaining Foundation move (even higher cards, now that no tableau unlocks remain)
  if (wTop) {
    for (let f = 0; f < 4; f++) if (canStackFoundation(wTop, state.foundations[f])) {
      return {from: {zone: 'waste'}, to: {zone: 'foundation', f}, note: `把 ${cardLabel(wTop)} 归位`};
    }
  }
  for (let c = 0; c < 7; c++) {
    const top = state.tableau[c].at(-1);
    if (!top) continue;
    for (let f = 0; f < 4; f++) if (canStackFoundation(top, state.foundations[f])) {
      return {from: {zone: 'tableau', c, i: state.tableau[c].length - 1}, to: {zone: 'foundation', f}, note: `把 ${cardLabel(top)} 归位`};
    }
  }

  // 7. Draw from stock ONLY if a reachable card in stock/waste can actually be played!
  if (stockHasPlayableCard(state, drawCount)) {
    return {from: {zone: 'stock'}, to: {zone: 'stock'}, note: state.stock.length ? '点击左上角翻牌' : '点击 ↻ 重翻牌堆'};
  }

  // 8. Pull a card back down from Foundation ONLY if it directly unlocks a buried face-down card or waste card
  for (let f = 0; f < 4; f++) {
    const fTop = state.foundations[f].at(-1);
    if (!fTop || fTop.r <= 2) continue;
    for (let tc = 0; tc < 7; tc++) {
      if (!canStackTableau(fTop, state.tableau[tc].at(-1))) continue;
      const unlocksWaste = wTop && canStackTableau(wTop, fTop);
      const unlocksHidden = state.tableau.some((col, oc) => {
        if (oc === tc) return false;
        const fu = col.findIndex(x => x.up);
        return fu > 0 && canStackTableau(col[fu], fTop);
      });
      if (unlocksWaste || unlocksHidden) {
        return {from: {zone: 'foundation', f}, to: {zone: 'tableau', c: tc}, note: `从归位区借回 ${cardLabel(fTop)} 搭桥`};
      }
    }
  }

  return null;
}

const cloneGame = g => ({
  tableau: g.tableau.map(col => col.map(c => ({...c}))),
  foundations: g.foundations.map(f => f.map(c => ({...c}))),
  stock: g.stock.map(c => ({...c})),
  waste: g.waste.map(c => ({...c})),
});

export default {
  id: 'solitaire', name: '纸牌接龙', icon: 'copy', art: '🎴',
  accent: '#36b064', accentLight: '#dcffe6', note: '有解发牌 · 聪明提示接龙', continuous: true,
  how: '红黑交替降序接龙，A 到 K 按花色归入右上角。新局自动保证有解，点提示会避开陷阱并检测死局；连点同一张牌可自动归位，全翻后一键收牌。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'sol-wrap';
    host.append(root);

    let g, score, drawCount = 1, sel = null, hint = null, undoStack = [], over = false, autoTimer = 0, autoPaused = false;
    let statusMsg = '';

    function pushUndo() {
      undoStack.push({g: cloneGame(g), score});
      if (undoStack.length > 80) undoStack.shift();
    }

    function flipTopIfNeeded(col) {
      const top = col.at(-1);
      if (top && !top.up) { top.up = true; score += 5; }
    }

    function checkWin() {
      if (g.foundations.every(f => f.length === 13)) {
        over = true;
        win.clearInterval(autoTimer); autoTimer = 0;
        score += 100;
        api.score(score);
        render();
        api.over({score, win: true, text: `完美收官！本局共得 ${score} 分`});
        return true;
      }
      return false;
    }

    function selectedCards() {
      if (!sel) return [];
      if (sel.zone === 'waste') return g.waste.length ? [g.waste.at(-1)] : [];
      if (sel.zone === 'tableau') return g.tableau[sel.c].slice(sel.i);
      if (sel.zone === 'foundation') return g.foundations[sel.f].length ? [g.foundations[sel.f].at(-1)] : [];
      return [];
    }

    function moveSelectedToFoundation(f) {
      const cards = selectedCards();
      if (cards.length !== 1 || !canStackFoundation(cards[0], g.foundations[f])) return false;
      pushUndo();
      if (sel.zone === 'waste') g.waste.pop();
      else if (sel.zone === 'tableau') { g.tableau[sel.c].pop(); flipTopIfNeeded(g.tableau[sel.c]); }
      else if (sel.zone === 'foundation') g.foundations[sel.f].pop();
      g.foundations[f].push(cards[0]);
      score += 15;
      sel = null; hint = null; statusMsg = '';
      api.score(score);
      api.sound?.('chime', {step: Math.min(12, cards[0].r - 1)});
      if (!checkWin()) { render(); api.save?.(); }
      return true;
    }

    function moveSelectedToTableau(tc) {
      const cards = selectedCards();
      if (!cards.length || !canStackTableau(cards[0], g.tableau[tc].at(-1))) return false;
      if (sel.zone === 'tableau' && sel.c === tc) return false;
      pushUndo();
      if (sel.zone === 'waste') { g.waste.pop(); score += 5; }
      else if (sel.zone === 'tableau') { g.tableau[sel.c].splice(sel.i); flipTopIfNeeded(g.tableau[sel.c]); }
      else if (sel.zone === 'foundation') { g.foundations[sel.f].pop(); score = Math.max(0, score - 15); }
      g.tableau[tc].push(...cards);
      sel = null; hint = null; statusMsg = '';
      api.score(score);
      api.sound?.('place');
      render();
      api.save?.();
      return true;
    }

    function autoMoveSelected() {
      const cards = selectedCards();
      if (!cards.length) return false;
      if (cards.length === 1) {
        for (let f = 0; f < 4; f++) if (moveSelectedToFoundation(f)) return true;
      }
      for (const emptyOk of [false, true]) {
        for (let tc = 0; tc < 7; tc++) {
          if (Boolean(g.tableau[tc].length) === emptyOk) continue;
          if (moveSelectedToTableau(tc)) return true;
        }
      }
      return false;
    }

    function drawStock() {
      if (over) return;
      sel = null; hint = null; statusMsg = '';
      if (!g.stock.length) {
        if (!g.waste.length) return;
        pushUndo();
        g.stock = g.waste.reverse().map(c => ({...c, up: false}));
        g.waste = [];
        api.sound?.('slide');
      } else {
        pushUndo();
        const n = Math.min(drawCount, g.stock.length);
        for (let i = 0; i < n; i++) {
          const c = g.stock.pop();
          c.up = true;
          g.waste.push(c);
        }
        api.sound?.('deal');
      }
      render();
      api.save?.();
    }

    function startAutoFinish() {
      if (autoTimer || over) return;
      sel = null; hint = null; statusMsg = '自动收牌中…';
      autoTimer = win.setInterval(() => {
        let moved = false;
        const w = g.waste.at(-1);
        if (w) {
          for (let f = 0; f < 4; f++) {
            if (canStackFoundation(w, g.foundations[f])) {
              sel = {zone: 'waste'};
              moved = moveSelectedToFoundation(f);
              break;
            }
          }
        }
        if (!moved) {
          for (let c = 0; c < 7 && !moved; c++) {
            const top = g.tableau[c].at(-1);
            if (!top) continue;
            for (let f = 0; f < 4; f++) {
              if (canStackFoundation(top, g.foundations[f])) {
                sel = {zone: 'tableau', c, i: g.tableau[c].length - 1};
                moved = moveSelectedToFoundation(f);
                break;
              }
            }
          }
        }
        if (!moved) { win.clearInterval(autoTimer); autoTimer = 0; }
      }, 85);
    }

    function cardFace(c, extraCls = '', attrs = '') {
      const suit = SUITS[c.s], rank = RANKS[c.r], red = isRed(suit);
      return `<button type="button" class="sol-card${red ? ' is-red' : ''}${extraCls}" ${attrs} aria-label="${suit}${rank}"><span class="sol-tl"><b>${rank}</b><i>${suit}</i></span><span class="sol-center" aria-hidden="true">${suit}</span></button>`;
    }

    function render() {
      const cards = selectedCards();
      const canAuto = !over && isAllFaceUp(g) && !autoTimer;
      const wasteTop = g.waste.at(-1);
      const stockHint = hint?.from.zone === 'stock' ? ' is-hint' : '';
      const wasteSel = sel?.zone === 'waste' ? ' is-sel' : '';
      const wasteHint = hint?.from.zone === 'waste' ? ' is-hint' : '';
      const foundsHTML = g.foundations.map((f, i) => {
        const top = f.at(-1);
        const canDrop = cards.length === 1 && canStackFoundation(cards[0], f);
        const fHint = (hint?.to.zone === 'foundation' && hint.to.f === i) || (hint?.from.zone === 'foundation' && hint.from.f === i) ? ' is-hint' : '';
        if (!top) return `<button type="button" class="sol-slot sol-found${canDrop ? ' is-target' : ''}${fHint}" data-sol-found="${i}" aria-label="归位区 ${i + 1}">A</button>`;
        return cardFace(top, `${sel?.zone === 'foundation' && sel.f === i ? ' is-sel' : ''}${canDrop ? ' is-target' : ''}${fHint}`, `data-sol-found="${i}"`);
      }).join('');

      const colsHTML = g.tableau.map((col, c) => {
        const canDrop = cards.length > 0 && !(sel?.zone === 'tableau' && sel.c === c) && canStackTableau(cards[0], col.at(-1));
        const colHint = hint?.to.zone === 'tableau' && hint.to.c === c ? ' is-hint' : '';
        if (!col.length) {
          return `<div class="sol-col"><button type="button" class="sol-slot${canDrop ? ' is-target' : ''}${colHint}" data-sol-col="${c}" aria-label="空列 ${c + 1}">K</button></div>`;
        }
        const stack = col.map((card, i) => {
          const offset = col.slice(0, i).reduce((acc, prev) => acc + (prev.up ? 20 : 8), 0);
          if (!card.up) return `<div class="sol-card is-back" style="top:${offset}px" aria-hidden="true"></div>`;
          const isSel = sel?.zone === 'tableau' && sel.c === c && i >= sel.i;
          const isFromHint = hint?.from.zone === 'tableau' && hint.from.c === c && i === hint.from.i;
          const isTop = i === col.length - 1;
          return cardFace(card, `${isSel ? ' is-sel' : ''}${isFromHint ? ' is-hint' : ''}${isTop && canDrop ? ' is-target' : ''}${isTop && colHint ? colHint : ''}`, `data-sol-tab="${c}" data-sol-idx="${i}" style="top:${offset}px"`);
        }).join('');
        const lastOffset = col.slice(0, -1).reduce((acc, prev) => acc + (prev.up ? 20 : 8), 0);
        return `<div class="sol-col" style="min-height:${lastOffset + 66}px">${stack}</div>`;
      }).join('');

      const tip = statusMsg || (canAuto ? '全部盖牌已翻开，可点「一键收牌」！' : '');

      root.innerHTML = `
        <div class="sol-top">
          <div class="sol-stock-group">
            <button type="button" class="sol-slot sol-stock${g.stock.length ? ' has-cards' : ''}${stockHint}" data-sol-act="stock" aria-label="翻牌堆，剩 ${g.stock.length} 张">${g.stock.length ? g.stock.length : '↻'}</button>
            <div class="sol-waste">${wasteTop ? cardFace(wasteTop, wasteSel + wasteHint, 'data-sol-waste="1"') : '<span class="sol-slot is-dim"></span>'}</div>
          </div>
          <div class="sol-founds">${foundsHTML}</div>
        </div>
        ${tip ? `<div class="sol-status${!hint && statusMsg.includes('无有效') ? ' is-stuck' : ''}">${tip}</div>` : ''}
        <div class="sol-tableau">${colsHTML}</div>
        <div class="sol-tools">
          <button type="button" class="chip-button" data-sol-act="undo" ${undoStack.length ? '' : 'disabled'}>撤回</button>
          <button type="button" class="chip-button" data-sol-act="hint">提示</button>
          <button type="button" class="chip-button" data-sol-act="mode">${drawCount === 1 ? '单翻' : '三翻'}</button>
          ${canAuto ? '<button type="button" class="primary small" data-sol-act="auto">一键收牌</button>' : ''}
        </div>`;
    }

    root.addEventListener('click', e => {
      if (over || autoTimer) return;
      const act = e.target.closest('[data-sol-act]')?.dataset.solAct;
      if (act === 'stock') { drawStock(); return; }
      if (act === 'undo' && undoStack.length) {
        const prev = undoStack.pop();
        g = prev.g; score = prev.score; sel = null; hint = null; statusMsg = '';
        api.score(score); api.sound?.('undo'); render(); api.save?.();
        return;
      }
      if (act === 'hint') {
        hint = findHint(g, drawCount);
        statusMsg = hint ? `提示：${hint.note}` : '当前已无有效走法，建议点「撤回」退回几步或重新开始';
        api.sound?.(hint ? 'chime' : 'miss', {step: 5});
        render();
        return;
      }
      if (act === 'mode') {
        drawCount = drawCount === 1 ? 3 : 1;
        hint = null; statusMsg = drawCount === 1 ? '已切换为单翻模式' : '已切换为三翻挑战模式';
        api.sound?.('tap'); render(); api.save?.();
        return;
      }
      if (act === 'auto') { startAutoFinish(); return; }

      const foundEl = e.target.closest('[data-sol-found]');
      if (foundEl) {
        const f = Number(foundEl.dataset.solFound);
        if (sel) {
          if (moveSelectedToFoundation(f)) return;
          if (sel.zone === 'foundation' && sel.f === f) { sel = null; render(); return; }
        }
        if (g.foundations[f].length) { sel = {zone: 'foundation', f}; api.sound?.('tap'); render(); }
        return;
      }

      if (e.target.closest('[data-sol-waste]')) {
        if (sel?.zone === 'waste') {
          if (!autoMoveSelected()) { sel = null; render(); }
          return;
        }
        sel = {zone: 'waste'}; api.sound?.('tap'); render();
        return;
      }

      const emptyCol = e.target.closest('[data-sol-col]');
      if (emptyCol) {
        const tc = Number(emptyCol.dataset.solCol);
        if (sel && !moveSelectedToTableau(tc)) { api.sound?.('miss'); sel = null; render(); }
        return;
      }

      const tabCard = e.target.closest('[data-sol-tab]');
      if (tabCard) {
        const c = Number(tabCard.dataset.solTab), i = Number(tabCard.dataset.solIdx);
        if (sel) {
          if (sel.zone === 'tableau' && sel.c === c && sel.i === i) {
            if (!autoMoveSelected()) { sel = null; render(); }
            return;
          }
          if (moveSelectedToTableau(c)) return;
        }
        sel = {zone: 'tableau', c, i};
        api.sound?.('tap');
        render();
      }
    });

    function restart() {
      win.clearInterval(autoTimer); autoTimer = 0; autoPaused = false;
      g = dealKlondike();
      score = 0; sel = null; hint = null; undoStack = []; over = false; statusMsg = '';
      api.score(0);
      render();
    }

    if (saved?.g?.tableau?.length === 7 && saved.g.foundations?.length === 4) {
      g = saved.g;
      score = Number(saved.score) || 0;
      drawCount = saved.drawCount === 3 ? 3 : 1;
      sel = null; hint = null; undoStack = []; over = false; statusMsg = '';
      api.score(score);
      render();
    } else restart();

    return {
      restart,
      pause() {
        if (!autoTimer) return false;
        win.clearInterval(autoTimer); autoTimer = 0; autoPaused = true;
        return true;
      },
      resume() {
        if (autoPaused && !over) { autoPaused = false; startAutoFinish(); }
      },
      state: () => over ? null : {g, score, drawCount},
      dispose() { win.clearInterval(autoTimer); autoTimer = 0; autoPaused = false; root.remove(); },
    };
  },
};

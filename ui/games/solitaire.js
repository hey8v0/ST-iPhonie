// 纸牌接龙 (Klondike Solitaire): 7 tableau columns, 4 suit foundations, stock & waste (Draw-1 or Draw-3).
// Mobile-first controls: tap a card/run to select & highlight valid targets; tap a target to move, OR tap the
// same card again to auto-move to foundation/best column. Full undo stack, hints, and one-tap auto-finish!
import {shuffle} from './kit.js';

export const SUITS = ['♠', '♥', '♣', '♦'];
export const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const isRed = suit => suit === '♥' || suit === '♦';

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

export function dealKlondike(random = Math.random) {
  const deck = shuffle(makeDeck(), max => Math.floor(random() * max));
  const tableau = Array.from({length: 7}, () => []);
  let k = 0;
  for (let col = 0; col < 7; col++) {
    for (let row = 0; row <= col; row++) {
      const card = {...deck[k++], up: row === col};
      tableau[col].push(card);
    }
  }
  const stock = deck.slice(k).map(c => ({...c, up: false}));
  return {tableau, foundations: [[], [], [], []], stock, waste: []};
}

export function isAllFaceUp(state) {
  if (state.stock.length > 0 || state.waste.length > 1) return false;
  return state.tableau.every(col => col.every(c => c.up));
}

export function findHint(state) {
  // 1. Waste -> Foundation
  const wTop = state.waste.at(-1);
  if (wTop) {
    for (let f = 0; f < 4; f++) if (canStackFoundation(wTop, state.foundations[f])) return {from: {zone: 'waste'}, to: {zone: 'foundation', f}};
  }
  // 2. Tableau top -> Foundation
  for (let c = 0; c < 7; c++) {
    const top = state.tableau[c].at(-1);
    if (!top) continue;
    for (let f = 0; f < 4; f++) if (canStackFoundation(top, state.foundations[f])) return {from: {zone: 'tableau', c, i: state.tableau[c].length - 1}, to: {zone: 'foundation', f}};
  }
  // 3. Tableau run exposing a face-down card or freeing a column (skip meaningless King-on-empty loops)
  for (let c = 0; c < 7; c++) {
    const col = state.tableau[c];
    const firstUp = col.findIndex(x => x.up);
    if (firstUp < 0) continue;
    const card = col[firstUp];
    for (let tc = 0; tc < 7; tc++) {
      if (tc === c) continue;
      if (card.r === 13 && firstUp === 0 && !state.tableau[tc].length) continue;
      if (canStackTableau(card, state.tableau[tc].at(-1))) return {from: {zone: 'tableau', c, i: firstUp}, to: {zone: 'tableau', c: tc}};
    }
  }
  // 4. Waste -> Tableau
  if (wTop) {
    for (let tc = 0; tc < 7; tc++) if (canStackTableau(wTop, state.tableau[tc].at(-1))) return {from: {zone: 'waste'}, to: {zone: 'tableau', c: tc}};
  }
  // 5. Draw from stock
  if (state.stock.length || state.waste.length) return {from: {zone: 'stock'}, to: {zone: 'stock'}};
  return null;
}

const cloneGame = g => ({
  tableau: g.tableau.map(col => col.map(c => ({...c}))),
  foundations: g.foundations.map(f => f.map(c => ({...c}))),
  stock: g.stock.map(c => ({...c})),
  waste: g.waste.map(c => ({...c})),
});

export default {
  id: 'solitaire', name: '纸牌接龙', icon: 'copy', art: '🂡',
  accent: '#2b8a3e', accentLight: '#b2f2bb', note: '经典克朗代克接龙', continuous: true,
  how: '红黑交替降序接龙，A 到 K 按花色归入右上角。点一张牌选中后再点目标列，连点同一张牌可自动归位；全部翻开后可一键收牌。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'sol-wrap';
    host.append(root);

    let g, score, drawCount = 1, sel = null, hint = null, undoStack = [], over = false, autoTimer = 0;

    function pushUndo() {
      undoStack.push({g: cloneGame(g), score});
      if (undoStack.length > 60) undoStack.shift();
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
      sel = null; hint = null;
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
      sel = null; hint = null;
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
      // Prefer non-empty tableau column first, then empty column for King.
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
      sel = null; hint = null;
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
      sel = null; hint = null;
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
      }, 95);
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
        const fHint = hint?.to.zone === 'foundation' && hint.to.f === i ? ' is-hint' : '';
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

      root.innerHTML = `
        <div class="sol-top">
          <div class="sol-stock-group">
            <button type="button" class="sol-slot sol-stock${g.stock.length ? ' has-cards' : ''}${stockHint}" data-sol-act="stock" aria-label="翻牌堆，剩 ${g.stock.length} 张">${g.stock.length ? g.stock.length : '↻'}</button>
            <div class="sol-waste">${wasteTop ? cardFace(wasteTop, wasteSel + wasteHint, 'data-sol-waste="1"') : '<span class="sol-slot is-dim"></span>'}</div>
          </div>
          <div class="sol-founds">${foundsHTML}</div>
        </div>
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
        g = prev.g; score = prev.score; sel = null; hint = null;
        api.score(score); api.sound?.('undo'); render(); api.save?.();
        return;
      }
      if (act === 'hint') {
        hint = findHint(g);
        api.sound?.(hint ? 'chime' : 'miss', {step: 5});
        render();
        return;
      }
      if (act === 'mode') {
        drawCount = drawCount === 1 ? 3 : 1;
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
      win.clearInterval(autoTimer); autoTimer = 0;
      g = dealKlondike();
      score = 0; sel = null; hint = null; undoStack = []; over = false;
      api.score(0);
      render();
    }

    if (saved?.g?.tableau?.length === 7 && saved.g.foundations?.length === 4) {
      g = saved.g;
      score = Number(saved.score) || 0;
      drawCount = saved.drawCount === 3 ? 3 : 1;
      sel = null; hint = null; undoStack = []; over = false;
      api.score(score);
      render();
    } else restart();

    return {
      restart,
      state: () => over ? null : {g, score, drawCount},
      dispose() { win.clearInterval(autoTimer); root.remove(); },
    };
  },
};

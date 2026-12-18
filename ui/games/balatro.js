// 小丑牌迷你版 (Mini Balatro): vertical portrait poker-hand roguelike.
// Play 1-5 cards to form poker hands, stack Joker card multipliers & chips, upgrade hand levels in the shop,
// and clear escalating Blinds. Pure scoring engine exported for unit testing.

const SUITS = ['♠', '♥', '♣', '♦'];
const RANK_LABEL = {11: 'J', 12: 'Q', 13: 'K', 14: 'A'};
const rankText = r => RANK_LABEL[r] || String(r);
const cardChipVal = r => (r === 14 ? 11 : r >= 10 ? 10 : r);

export const HAND_SPECS = Object.freeze({
  straight_flush: {name: '同花顺', chips: 100, mult: 8},
  four:           {name: '四条',   chips: 60,  mult: 7},
  full_house:     {name: '葫芦',   chips: 40,  mult: 4},
  flush:          {name: '同花',   chips: 35,  mult: 4},
  straight:       {name: '顺子',   chips: 30,  mult: 4},
  three:          {name: '三条',   chips: 30,  mult: 3},
  two_pair:       {name: '两对',   chips: 20,  mult: 2},
  pair:           {name: '一对',   chips: 10,  mult: 2},
  high:           {name: '高牌',   chips: 5,   mult: 1},
});

export const JOKERS = Object.freeze([
  {id: 'heart',      name: '红桃大师', cost: 4, art: '♥', desc: '每张计分 ♥ +4 倍'},
  {id: 'spade',      name: '黑桃筹码', cost: 4, art: '♠', desc: '每张计分 ♠ +35 筹'},
  {id: 'club',       name: '梅花连击', cost: 4, art: '♣', desc: '每张计分 ♣ +3 倍'},
  {id: 'diamond',    name: '方块赏金', cost: 5, art: '♦', desc: '每张计分 ♦ +25 筹且 +$1'},
  {id: 'face',       name: '宫廷狂热', cost: 5, art: '♛', desc: '每张计分 J/Q/K +5 倍'},
  {id: 'ace',        name: '王牌猎手', cost: 5, art: 'A', desc: '每张计分 A +45 筹 +4 倍'},
  {id: 'pair_x',     name: '双子倍率', cost: 6, art: '×2', desc: '一对/两对/葫芦 总倍率 ×2'},
  {id: 'flush_b',    name: '同花秘籍', cost: 5, art: '✿', desc: '同花/同花顺 +14 倍'},
  {id: 'straight_x', name: '顺风疾行', cost: 6, art: '⚡', desc: '顺子/同花顺 总倍率 ×2.5'},
  {id: 'odd',        name: '奇数法师', cost: 4, art: '奇', desc: 'A/3/5/7/9 每张 +30 筹'},
  {id: 'even',       name: '偶数节拍', cost: 4, art: '偶', desc: '2/4/6/8/10 每张 +3 倍'},
  {id: 'frugal',     name: '弃牌储蓄', cost: 5, art: '匣', desc: '每余 1 次弃牌 +25 筹'},
  {id: 'final',      name: '绝境反击', cost: 6, art: '×3', desc: '本关最后一手 总倍率 ×3'},
  {id: 'greedy',     name: '黄金小丑', cost: 6, art: '$', desc: '每有 $2 现金 +1 倍'},
]);

const BLIND_TARGETS = [300, 500, 800, 1250, 2000, 3200, 5200, 8400];
export const blindTarget = round => round < BLIND_TARGETS.length ? BLIND_TARGETS[round] : Math.round(BLIND_TARGETS.at(-1) * (1.55 ** (round - BLIND_TARGETS.length + 1)));

export function makeFullDeck(rand = Math.random) {
  const out = [];
  let uid = 1;
  for (const s of SUITS) for (let r = 2; r <= 14; r++) out.push({id: uid++, r, s});
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Evaluates 1–5 cards into `{key, name, scoring}` where `scoring` is the subset of cards that contribute chips. */
export function evaluatePokerHand(cards) {
  if (!cards?.length) return null;
  const sorted = [...cards].sort((a, b) => b.r - a.r);
  const byRank = new Map();
  for (const c of sorted) byRank.set(c.r, [...(byRank.get(c.r) || []), c]);
  const groups = [...byRank.values()].sort((a, b) => b.length - a.length || b[0].r - a[0].r);

  const isFlush = sorted.length === 5 && sorted.every(c => c.s === sorted[0].s);
  let isStraight = false;
  if (sorted.length === 5 && groups.length === 5) {
    const hi = sorted[0].r, lo = sorted[4].r;
    if (hi - lo === 4) isStraight = true;
    else if (sorted[0].r === 14 && sorted[1].r === 5 && sorted[2].r === 4 && sorted[3].r === 3 && sorted[4].r === 2) isStraight = true;
  }

  let key = 'high', scoring = [sorted[0]];
  if (isFlush && isStraight) { key = 'straight_flush'; scoring = sorted; }
  else if (groups[0].length === 4) { key = 'four'; scoring = groups[0]; }
  else if (groups[0].length === 3 && groups[1]?.length === 2) { key = 'full_house'; scoring = sorted; }
  else if (isFlush) { key = 'flush'; scoring = sorted; }
  else if (isStraight) { key = 'straight'; scoring = sorted; }
  else if (groups[0].length === 3) { key = 'three'; scoring = groups[0]; }
  else if (groups[0].length === 2 && groups[1]?.length === 2) { key = 'two_pair'; scoring = [...groups[0], ...groups[1]]; }
  else if (groups[0].length === 2) { key = 'pair'; scoring = groups[0]; }
  return {key, name: HAND_SPECS[key].name, scoring};
}

/** Computes exact final `{key, name, chips, mult, total, bonusMoney, scoringIds}` with hand levels and active Jokers. */
export function scorePokerPlay(cards, {jokers = [], levels = {}, discardsLeft = 0, handsLeft = 1, money = 0} = {}) {
  const ev = evaluatePokerHand(cards);
  if (!ev) return null;
  const base = HAND_SPECS[ev.key];
  const lv = Number(levels[ev.key]) || 0;
  let chips = base.chips + lv * 15;
  let mult = base.mult + lv * 2;
  let bonusMoney = 0;

  for (const c of ev.scoring) chips += cardChipVal(c.r);
  const jokerIds = jokers.map(j => typeof j === 'string' ? j : j.id);
  for (const jid of jokerIds) {
    if (jid === 'heart') for (const c of ev.scoring) if (c.s === '♥') mult += 4;
    else if (jid === 'spade') for (const c of ev.scoring) if (c.s === '♠') chips += 35;
    else if (jid === 'club') for (const c of ev.scoring) if (c.s === '♣') mult += 3;
    else if (jid === 'diamond') for (const c of ev.scoring) if (c.s === '♦') { chips += 25; bonusMoney += 1; }
    else if (jid === 'face') for (const c of ev.scoring) if (c.r >= 11 && c.r <= 13) mult += 5;
    else if (jid === 'ace') for (const c of ev.scoring) if (c.r === 14) { chips += 45; mult += 4; }
    else if (jid === 'odd') for (const c of ev.scoring) if (c.r === 14 || (c.r <= 9 && c.r % 2 === 1)) chips += 30;
    else if (jid === 'even') for (const c of ev.scoring) if (c.r <= 10 && c.r % 2 === 0) mult += 3;
    else if (jid === 'pair_x' && ['pair', 'two_pair', 'full_house'].includes(ev.key)) mult *= 2;
    else if (jid === 'flush_b' && ['flush', 'straight_flush'].includes(ev.key)) mult += 14;
    else if (jid === 'straight_x' && ['straight', 'straight_flush'].includes(ev.key)) mult = Math.round(mult * 2.5);
    else if (jid === 'frugal') chips += discardsLeft * 25;
    else if (jid === 'final' && handsLeft <= 1) mult *= 3;
    else if (jid === 'greedy') mult += Math.floor(money / 2);
  }
  const total = Math.round(chips * mult);
  return {key: ev.key, name: ev.name, chips, mult, total, bonusMoney, scoringIds: new Set(ev.scoring.map(c => c.id))};
}

function rollShop(ownedIds, rand = Math.random) {
  const owned = new Set(ownedIds);
  const avail = JOKERS.filter(j => !owned.has(j.id));
  const pool = avail.slice();
  const picks = [];
  while (picks.length < 3 && pool.length) {
    const i = Math.floor(rand() * pool.length);
    picks.push(pool.splice(i, 1)[0].id);
  }
  const handKeys = ['pair', 'two_pair', 'three', 'straight', 'flush', 'full_house'];
  const planet = handKeys[Math.floor(rand() * handKeys.length)];
  return {jokers: picks, planet, planetBought: false};
}

export default {
  id: 'balatro', name: '小丑牌', icon: 'star', art: '🤡',
  accent: '#ec4d7a', accentLight: '#ffebc2', continuous: true,
  note: '凑牌型叠倍率卡牌肉鸽',
  how: '选 1–5 张牌组成扑克牌型打出得分，在出牌次数用完前达标过关！过关后进商店购买小丑卡叠加筹码与倍率，也可升级牌型。',
  make({doc, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'bal-wrap';
    host.append(root);

    let round, target, roundScore, totalScore, money, handsLeft, discardsLeft;
    let deck, hand, selected, jokers, levels, phase, shop, sortBy = 'rank', lastLog = '', over = false;

    function sortHand() {
      if (sortBy === 'suit') hand.sort((a, b) => SUITS.indexOf(a.s) - SUITS.indexOf(b.s) || b.r - a.r);
      else hand.sort((a, b) => b.r - a.r || SUITS.indexOf(a.s) - SUITS.indexOf(b.s));
    }

    function drawTo8() {
      while (hand.length < 8 && deck.length) hand.push(deck.pop());
      sortHand();
    }

    function startRound(r) {
      round = r;
      target = blindTarget(r);
      roundScore = 0;
      handsLeft = 4;
      discardsLeft = 3;
      deck = makeFullDeck();
      hand = [];
      selected = [];
      phase = 'play';
      lastLog = `第 ${r + 1} 关目标：${target} 分`;
      drawTo8();
      render();
      api.save();
    }

    function playSelected() {
      if (over || phase !== 'play' || !selected.length || handsLeft <= 0) return;
      const cards = hand.filter(c => selected.includes(c.id));
      const res = scorePokerPlay(cards, {jokers, levels, discardsLeft, handsLeft, money});
      if (!res) return;
      roundScore += res.total;
      totalScore += res.total;
      money += res.bonusMoney;
      handsLeft--;
      api.score(totalScore);
      lastLog = `${res.name}：${res.chips} × ${res.mult} = +${res.total}${res.bonusMoney ? `（+$${res.bonusMoney}）` : ''}`;
      hand = hand.filter(c => !selected.includes(c.id));
      selected = [];

      if (roundScore >= target) {
        const reward = 4 + handsLeft;
        money += reward;
        phase = 'shop';
        shop = rollShop(jokers);
        lastLog = `第 ${round + 1} 关通关！获得赏金 $${reward}`;
        api.sound(round >= 7 ? 'clear' : 'jackpot');
        render();
        api.save();
        return;
      }
      if (handsLeft <= 0) {
        over = true;
        api.sound('lose');
        render();
        api.over({score: totalScore, win: round >= 3, text: `止步第 ${round + 1} 关（${roundScore}/${target}），累计得分 ${totalScore}`});
        return;
      }
      api.sound(res.total >= target * 0.45 ? 'combo' : 'deal', {step: Math.min(8, Math.floor(res.mult / 3) + 1)});
      drawTo8();
      render();
      api.save();
    }

    function discardSelected() {
      if (over || phase !== 'play' || !selected.length || discardsLeft <= 0) return;
      discardsLeft--;
      const n = selected.length;
      hand = hand.filter(c => !selected.includes(c.id));
      selected = [];
      drawTo8();
      lastLog = `弃掉 ${n} 张并补牌`;
      api.sound('deal');
      render();
      api.save();
    }

    function render() {
      const pct = Math.min(100, Math.round((roundScore / Math.max(1, target)) * 100));
      const selCards = hand.filter(c => selected.includes(c.id));
      const preview = phase === 'play' && selCards.length
        ? scorePokerPlay(selCards, {jokers, levels, discardsLeft, handsLeft, money})
        : null;

      const jokerStrip = `<div class="bal-jokers">${jokers.length
        ? jokers.map(id => {
          const j = JOKERS.find(x => x.id === id);
          if (!j) return '';
          return `<button type="button" class="bal-joker" data-sell="${j.id}" title="${j.desc}（点选出售 +$2）"><b>${j.art}</b><span>${j.name}</span><em>${j.desc}</em></button>`;
        }).join('')
        : '<span class="bal-joker-empty">小丑槽（0/5）· 过关进商店购买</span>'}</div>`;

      let body = '';
      if (phase === 'shop') {
        const pSpec = HAND_SPECS[shop.planet];
        const pLv = (levels[shop.planet] || 0) + 1;
        body = `<div class="bal-shop">
          <div class="bal-shop-head"><strong>小丑商店</strong><span>点击已有小丑可售出 +$2</span></div>
          <div class="bal-shop-grid">
            ${shop.jokers.map(id => {
              const j = JOKERS.find(x => x.id === id);
              const bought = jokers.includes(id);
              const canBuy = !bought && jokers.length < 5 && money >= j.cost;
              return `<button type="button" class="bal-shop-item" data-buy="${j.id}"${canBuy ? '' : ' disabled'}>
                <span class="bal-shop-top"><b>${j.art}</b><strong>${j.name}</strong><em>${bought ? '已买' : `$${j.cost}`}</em></span>
                <small>${j.desc}</small>
              </button>`;
            }).join('')}
            <button type="button" class="bal-shop-item is-planet" data-act="planet"${!shop.planetBought && money >= 4 ? '' : ' disabled'}>
              <span class="bal-shop-top"><b>✦</b><strong>升级「${pSpec.name}」Lv.${pLv + 1}</strong><em>${shop.planetBought ? '已买' : '$4'}</em></span>
              <small>永久 +15 筹码、+2 倍率</small>
            </button>
          </div>
          <div class="bal-acts">
            <button type="button" class="chip-button" data-act="reroll"${money >= 2 ? '' : ' disabled'}>刷新商店 ($2)</button>
            <button type="button" class="primary" data-act="next-round">第 ${round + 2} 关（目标 ${blindTarget(round + 1)}）</button>
          </div>
        </div>`;
      } else {
        const handHTML = hand.map(c => {
          const isSel = selected.includes(c.id);
          const isRed = c.s === '♥' || c.s === '♦';
          return `<button type="button" class="bal-card${isRed ? ' is-red' : ''}${isSel ? ' is-sel' : ''}" data-cid="${c.id}" aria-pressed="${isSel}">
            <span class="bal-cr"><b>${rankText(c.r)}</b><i>${c.s}</i></span>
            <span class="bal-cp">${c.s}</span>
          </button>`;
        }).join('');
        body = `<div class="bal-preview">
          ${preview ? `<strong>${preview.name}</strong><span class="bal-eq"><em>${preview.chips}</em> × <i>${preview.mult}</i> = <b>${preview.total}</b></span>` : `<span>${lastLog || '点选 1–5 张牌组成牌型'}</span>`}
        </div>
        <div class="bal-hand">${handHTML}</div>
        <div class="bal-acts">
          <button type="button" class="primary" data-act="play"${selCards.length ? '' : ' disabled'}>出牌 (${handsLeft})</button>
          <button type="button" class="secondary" data-act="discard"${selCards.length && discardsLeft > 0 ? '' : ' disabled'}>弃牌 (${discardsLeft})</button>
          <button type="button" class="chip-button" data-act="sort">${sortBy === 'rank' ? '按花色' : '按点数'}</button>
        </div>`;
      }

      root.innerHTML = `<div class="bal-hud">
        <div class="bal-goal">
          <div class="bal-goal-top"><span>第 ${round + 1} 关</span><b>${roundScore} / ${target}</b><em class="bal-money">$${money}</em></div>
          <div class="bal-bar"><i style="width:${pct}%"></i></div>
        </div>
      </div>
      ${jokerStrip}
      ${body}`;
    }

    root.addEventListener('click', e => {
      const cardEl = e.target.closest('[data-cid]');
      if (cardEl && phase === 'play' && !over) {
        const id = Number(cardEl.dataset.cid);
        const idx = selected.indexOf(id);
        if (idx >= 0) selected.splice(idx, 1);
        else if (selected.length < 5) selected.push(id);
        else { api.sound('warn'); return; }
        api.sound('tap');
        render();
        return;
      }
      const buyId = e.target.closest('[data-buy]')?.dataset.buy;
      if (buyId && phase === 'shop') {
        const j = JOKERS.find(x => x.id === buyId);
        if (j && jokers.length < 5 && !jokers.includes(j.id) && money >= j.cost) {
          money -= j.cost;
          jokers.push(j.id);
          api.sound('chip');
          render();
          api.save();
        }
        return;
      }
      const sellId = e.target.closest('[data-sell]')?.dataset.sell;
      if (sellId && phase === 'shop') {
        const idx = jokers.indexOf(sellId);
        if (idx >= 0) {
          jokers.splice(idx, 1);
          money += 2;
          api.sound('chip');
          render();
          api.save();
        }
        return;
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'play') playSelected();
      else if (act === 'discard') discardSelected();
      else if (act === 'sort') { sortBy = sortBy === 'rank' ? 'suit' : 'rank'; sortHand(); api.sound('tap'); render(); }
      else if (act === 'planet' && phase === 'shop' && !shop.planetBought && money >= 4) {
        money -= 4;
        levels[shop.planet] = (levels[shop.planet] || 0) + 1;
        shop.planetBought = true;
        api.sound('combo', {step: 4});
        render();
        api.save();
      } else if (act === 'reroll' && phase === 'shop' && money >= 2) {
        money -= 2;
        shop = rollShop(jokers);
        api.sound('reel');
        render();
        api.save();
      } else if (act === 'next-round' && phase === 'shop') {
        api.sound('deal');
        startRound(round + 1);
      }
    });

    function reset(restore) {
      over = false;
      if (restore && saved && Array.isArray(saved.hand)) {
        round = Number(saved.round) || 0;
        target = Number(saved.target) || blindTarget(round);
        roundScore = Number(saved.roundScore) || 0;
        totalScore = Number(saved.totalScore) || 0;
        money = Number(saved.money) || 4;
        handsLeft = Number(saved.handsLeft) || 4;
        discardsLeft = Number(saved.discardsLeft) || 0;
        deck = Array.isArray(saved.deck) ? saved.deck : makeFullDeck();
        hand = saved.hand;
        selected = [];
        jokers = Array.isArray(saved.jokers) ? saved.jokers : [];
        levels = saved.levels && typeof saved.levels === 'object' ? {...saved.levels} : {};
        phase = saved.phase === 'shop' ? 'shop' : 'play';
        shop = saved.shop || rollShop(jokers);
        lastLog = saved.lastLog || '';
        api.score(totalScore);
        render();
      } else {
        totalScore = 0; money = 4; jokers = []; levels = {};
        api.score(0);
        startRound(0);
      }
    }

    reset(true);
    return {
      restart: () => reset(false),
      state: () => over ? null : {round, target, roundScore, totalScore, money, handsLeft, discardsLeft, deck, hand, jokers, levels, phase, shop, lastLog},
    };
  },
};

// 21 点 (Blackjack): player vs AI dealer on a green felt table. Natural 21 pays 3:2, Double Down supported,
// dealer draws to 17. Tracks current chips (continuous high score) and win streaks.

const SUITS = ['♠', '♥', '♣', '♦'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const BET_STEPS = [25, 50, 100, 200];

export function createDeck(decks = 2, rand = Math.random) {
  const cards = [];
  for (let d = 0; d < decks; d++) {
    for (const s of SUITS) for (const r of RANKS) cards.push({r, s});
  }
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

/** Evaluates a Blackjack hand: `{total, soft, bust, blackjack}`. */
export function handValue(cards) {
  let total = 0, aces = 0;
  for (const c of cards || []) {
    if (c.r === 'A') { total += 11; aces++; }
    else if (c.r === 'K' || c.r === 'Q' || c.r === 'J') total += 10;
    else total += Number(c.r) || 0;
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return {
    total,
    soft: aces > 0 && total <= 21,
    bust: total > 21,
    blackjack: cards.length === 2 && total === 21,
  };
}

/** Resolves outcome after dealer finishes drawing: `{result: 'bj'|'win'|'push'|'lose', payout}` (payout returned to chips). */
export function settleHand(playerCards, dealerCards, bet) {
  const p = handValue(playerCards), d = handValue(dealerCards);
  if (p.bust) return {result: 'lose', payout: 0, text: `爆牌（${p.total} 点），输掉 ${bet} 筹码`};
  if (p.blackjack && !d.blackjack) {
    const win = Math.floor(bet * 2.5);
    return {result: 'bj', payout: win, text: `黑杰克 21 点！按 3:2 赢得 ${win - bet} 筹码`};
  }
  if (d.blackjack && !p.blackjack) return {result: 'lose', payout: 0, text: `庄家天生 21 点，输掉 ${bet} 筹码`};
  if (d.bust) return {result: 'win', payout: bet * 2, text: `庄家爆牌（${d.total} 点），赢得 ${bet} 筹码`};
  if (p.total > d.total) return {result: 'win', payout: bet * 2, text: `${p.total} 比 ${d.total}，赢得 ${bet} 筹码`};
  if (p.total < d.total) return {result: 'lose', payout: 0, text: `${p.total} 不敌庄家 ${d.total}，输掉 ${bet} 筹码`};
  return {result: 'push', payout: bet, text: `同为 ${p.total} 点，平局退还筹码`};
}

function cardHTML(card, hidden = false) {
  if (hidden) return '<div class="bj-card is-back" aria-label="暗牌"><i></i></div>';
  const red = card.s === '♥' || card.s === '♦';
  return `<div class="bj-card${red ? ' is-red' : ''}" aria-label="${card.s}${card.r}"><span class="bj-corner"><b>${card.r}</b><i>${card.s}</i></span><span class="bj-pip">${card.s}</span></div>`;
}

export default {
  id: 'blackjack', name: '21 点', icon: 'dice', art: '🎰',
  accent: '#34ad58', accentLight: '#edffc7', continuous: true,
  note: '和 AI 庄家比点数',
  how: '选好筹码后发牌：点数尽量接近 21 且不能超过。A 可算 1 或 11，庄家小于 17 点必补牌；起手 21 点按 3:2 派彩。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'bj-wrap';
    host.append(root);

    let deck = [], chips = 500, peak = 500, bet = 50, activeBet = 0;
    let player = [], dealer = [], phase = 'bet', streak = 0, banner = '', outcome = '', timer = 0;

    function drawCard() {
      if (deck.length < 18) deck = createDeck(2);
      return deck.pop();
    }

    function updatePeak() {
      if (chips > peak) peak = chips;
      api.score(chips);
    }

    function finishRound() {
      const res = settleHand(player, dealer, activeBet);
      chips += res.payout;
      outcome = res.result;
      banner = res.text;
      if (res.result === 'bj') {
        streak++;
        api.sound('blackjack');
      } else if (res.result === 'win') {
        streak++;
        api.sound('jackpot');
      } else if (res.result === 'push') {
        api.sound('chip');
      } else {
        streak = 0;
        api.sound('lose');
      }
      updatePeak();
      phase = 'result';
      if (chips <= 0) {
        render();
        api.over({score: peak, win: peak > 500, text: `筹码归零，本局最高曾攒到 ${peak} 筹码！`});
        return;
      }
      if (bet > chips) bet = Math.min(chips, BET_STEPS.find(x => x <= chips) || chips);
      render();
      api.save();
    }

    function runDealer() {
      phase = 'dealer';
      render();
      const step = () => {
        const dv = handValue(dealer);
        if (dv.total < 17) {
          dealer.push(drawCard());
          api.sound('deal');
          render();
          timer = win.setTimeout(step, 340);
        } else {
          timer = 0;
          finishRound();
        }
      };
      timer = win.setTimeout(step, 260);
    }

    function deal() {
      if (phase !== 'bet' && phase !== 'result') return;
      const wager = Math.max(1, Math.min(bet, chips));
      if (wager <= 0) return;
      chips -= wager;
      activeBet = wager;
      player = [drawCard(), drawCard()];
      dealer = [drawCard(), drawCard()];
      outcome = '';
      banner = '要牌、停牌还是加倍？';
      phase = 'play';
      api.sound('deal');
      api.score(chips);
      const pv = handValue(player), dv = handValue(dealer);
      if (pv.blackjack || dv.blackjack) {
        finishRound();
        return;
      }
      render();
      api.save();
    }

    function hit() {
      if (phase !== 'play') return;
      player.push(drawCard());
      api.sound('deal');
      const pv = handValue(player);
      if (pv.bust) {
        finishRound();
      } else if (pv.total === 21) {
        runDealer();
      } else {
        banner = `当前 ${pv.soft ? '软 ' : ''}${pv.total} 点`;
        render();
        api.save();
      }
    }

    function stand() {
      if (phase !== 'play') return;
      api.sound('tap');
      runDealer();
    }

    function doubleDown() {
      if (phase !== 'play' || player.length !== 2 || chips < activeBet) return;
      chips -= activeBet;
      activeBet *= 2;
      player.push(drawCard());
      api.sound('chip');
      api.score(chips);
      const pv = handValue(player);
      if (pv.bust) finishRound();
      else runDealer();
    }

    function render() {
      const hideHole = phase === 'play';
      const pv = handValue(player);
      const dv = hideHole && dealer.length ? handValue([dealer[0]]) : handValue(dealer);
      const canDouble = phase === 'play' && player.length === 2 && chips >= activeBet;
      const pLabel = player.length ? `${pv.soft ? '软 ' : ''}${pv.total} 点${pv.blackjack ? ' · BJ' : pv.bust ? ' · 爆牌' : ''}` : '—';
      const dLabel = dealer.length ? (hideHole ? `${dv.total} + ?` : `${dv.total} 点${dv.blackjack ? ' · BJ' : dv.bust ? ' · 爆牌' : ''}`) : '—';

      const controls = phase === 'play'
        ? `<div class="bj-acts">
            <button type="button" class="primary" data-act="hit">要牌</button>
            <button type="button" class="secondary" data-act="stand">停牌</button>
            <button type="button" class="chip-button" data-act="double"${canDouble ? '' : ' disabled'}>加倍</button>
          </div>`
        : phase === 'dealer'
          ? '<div class="bj-acts"><span class="bj-wait">庄家补牌中……</span></div>'
          : `<div class="bj-bet-row">
              ${BET_STEPS.map(v => `<button type="button" class="chip-button" data-bet="${v}" aria-pressed="${bet === v}"${chips < v ? ' disabled' : ''}>${v}</button>`).join('')}
              <button type="button" class="chip-button" data-bet="all" aria-pressed="${bet === chips && !BET_STEPS.includes(chips)}"${chips <= 0 ? ' disabled' : ''}>全押</button>
            </div>
            <div class="bj-acts">
              <button type="button" class="primary" data-act="deal"${chips <= 0 ? ' disabled' : ''}>${phase === 'result' ? `再来一把（押 ${Math.min(bet, chips)}）` : `发牌（押 ${Math.min(bet, chips)}）`}</button>
            </div>`;

      root.innerHTML = `<div class="bj-hud">
        <span class="bj-chip-pill">筹码 <b>${chips}</b></span>
        <span class="bj-chip-pill">押注 <b>${phase === 'play' || phase === 'dealer' ? activeBet : Math.min(bet, chips)}</b></span>
        <span class="bj-chip-pill">连胜 <b>${streak}</b></span>
      </div>
      <div class="bj-table">
        <div class="bj-zone">
          <div class="bj-zone-head"><span>庄家</span><b>${dLabel}</b></div>
          <div class="bj-cards">${dealer.length ? dealer.map((c, i) => cardHTML(c, hideHole && i === 1)).join('') : '<span class="bj-empty">等待发牌</span>'}</div>
        </div>
        <div class="bj-banner${outcome ? ` is-${outcome}` : ''}">${banner || '选好筹码后点击发牌'}</div>
        <div class="bj-zone">
          <div class="bj-zone-head"><span>你</span><b>${pLabel}</b></div>
          <div class="bj-cards">${player.length ? player.map(c => cardHTML(c, false)).join('') : '<span class="bj-empty">等待发牌</span>'}</div>
        </div>
      </div>
      ${controls}`;
    }

    root.addEventListener('click', e => {
      const b = e.target.closest('[data-bet]');
      if (b && !b.disabled) {
        bet = b.dataset.bet === 'all' ? chips : Number(b.dataset.bet);
        api.sound('chip');
        render();
        return;
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'deal') deal();
      else if (act === 'hit') hit();
      else if (act === 'stand') stand();
      else if (act === 'double') doubleDown();
    });

    function reset(restore) {
      win.clearTimeout(timer); timer = 0;
      if (restore && saved && Number(saved.chips) > 0) {
        deck = Array.isArray(saved.deck) && saved.deck.length >= 10 ? saved.deck : createDeck(2);
        chips = Number(saved.chips);
        peak = Math.max(chips, Number(saved.peak) || chips);
        bet = Math.min(chips, Math.max(1, Number(saved.bet) || 50));
        activeBet = Number(saved.activeBet) || 0;
        player = Array.isArray(saved.player) ? saved.player : [];
        dealer = Array.isArray(saved.dealer) ? saved.dealer : [];
        phase = saved.phase === 'play' ? 'play' : 'bet';
        streak = Number(saved.streak) || 0;
        outcome = '';
        banner = phase === 'play' ? '继续刚才这手牌' : '选好筹码后点击发牌';
      } else {
        deck = createDeck(2);
        chips = 500; peak = 500; bet = 50; activeBet = 0;
        player = []; dealer = []; phase = 'bet'; streak = 0; outcome = '';
        banner = '起始 500 筹码，选好下注开始';
      }
      api.score(chips);
      render();
    }

    reset(true);
    return {
      restart: () => reset(false),
      state: () => chips <= 0 ? null : {deck, chips, peak, bet, activeBet, player, dealer, phase: phase === 'dealer' ? 'bet' : phase, streak},
      dispose: () => win.clearTimeout(timer),
    };
  },
};

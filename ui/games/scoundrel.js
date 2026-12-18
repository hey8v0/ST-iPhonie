// 单人扑克地牢 (Scoundrel): 44-card solo dungeon crawler.
// Spades & Clubs (2..A) are Monsters (2..14 dmg); Diamonds (2..10) are Weapons; Hearts (2..10) are Potions (max 1/room).
// Resolve 3 of 4 room cards to advance (the 4th carries forward), or Flee (not twice in a row).

export const MAX_HP = 20;
const RANK_TEXT = {11: 'J', 12: 'Q', 13: 'K', 14: 'A'};
const SUIT_SYM = {S: '♠', C: '♣', D: '♦', H: '♥'};

function cardArtwork(card) {
  if (card.kind === 'weapon') {
    return `<svg class="sc-art" viewBox="0 0 40 40" aria-hidden="true"><path d="M29 6l5 5-16 16-5-5L29 6z" fill="#ffd43b" stroke="#c27803" stroke-width="1.8" stroke-linejoin="round"/><path d="M10 21l9 9M13 27l-5 5" stroke="#c27803" stroke-width="2.6" stroke-linecap="round"/><circle cx="8" cy="32" r="2.2" fill="#f59f00"/></svg>`;
  }
  if (card.kind === 'potion') {
    return `<svg class="sc-art" viewBox="0 0 40 40" aria-hidden="true"><rect x="16" y="6" width="8" height="5" rx="1.5" fill="#adb5bd"/><path d="M17 11v5l-7 10a7 7 0 005.8 10h8.4A7 7 0 0030 26l-7-10v-5z" fill="#ff6b81" stroke="#c92a49" stroke-width="1.8" stroke-linejoin="round"/><path d="M13 26c2 2 5 2 7 0s5-2 7 0" stroke="#ffd8df" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>`;
  }
  const boss = card.value >= 11;
  return `<svg class="sc-art" viewBox="0 0 40 40" aria-hidden="true"><path d="M11 16L8 7l8 6M29 16l3-9-8 6" fill="${boss ? '#d6336c' : '#495057'}"/><circle cx="20" cy="22" r="11.5" fill="${boss ? '#3b1633' : '#252b3b'}" stroke="${boss ? '#ff6b81' : '#748ffc'}" stroke-width="1.8"/><circle cx="15.5" cy="20.5" r="2.2" fill="${boss ? '#ffd43b' : '#ff8787'}"/><circle cx="24.5" cy="20.5" r="2.2" fill="${boss ? '#ffd43b' : '#ff8787'}"/><path d="M15 27q5-2.5 10 0" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>`;
}

export function rankLabel(value) {
  return RANK_TEXT[value] || String(value);
}

/** Builds and shuffles a standard 44-card Scoundrel dungeon deck (no red face cards or red Aces). */
export function buildScoundrelDeck(rng = Math.random) {
  const deck = [];
  let id = 1;
  for (const suit of ['S', 'C']) {
    for (let v = 2; v <= 14; v++) deck.push({id: id++, suit, kind: 'monster', value: v});
  }
  for (let v = 2; v <= 10; v++) deck.push({id: id++, suit: 'D', kind: 'weapon', value: v});
  for (let v = 2; v <= 10; v++) deck.push({id: id++, suit: 'H', kind: 'potion', value: v});
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Authentic Scoundrel weapon degradation rule: after slaying a monster of value X, only monsters < X may be fought with it. */
export function canUseWeaponOn(weapon, monsterValue) {
  if (!weapon) return false;
  return weapon.lastSlain == null || monsterValue < weapon.lastSlain;
}

/** Computes damage taken when fighting a monster with optional weapon. */
export function resolveMonsterFight(monsterValue, weapon, barehand = false) {
  const armed = !barehand && canUseWeaponOn(weapon, monsterValue);
  if (!armed) return {damage: monsterValue, usedWeapon: false};
  return {damage: Math.max(0, monsterValue - weapon.value), usedWeapon: true};
}

export function buildRunSummary({won, hp, maxHp = MAX_HP, roomNum, slain, clearedCards, healedTotal, dmgTaken, score}) {
  const rank = !won ? (clearedCards >= 30 ? 'B' : clearedCards >= 18 ? 'C' : 'D') : (hp >= 15 ? 'S' : hp >= 9 ? 'A' : 'B');
  return {
    rank,
    title: won ? `地牢通关 · ${rank} 级冒险者！` : `倒在地牢中 · ${rank} 级`,
    stats: [
      {label: '评级', val: rank},
      {label: '通关房间', val: `${roomNum} 间`},
      {label: '斩杀怪物', val: `${slain} 只`},
      {label: '累计回血', val: `+${healedTotal}`},
      {label: '承受伤害', val: `-${dmgTaken}`},
      {label: '总分', val: String(score)},
    ],
    note: won
      ? `剩余生命 ${hp}/${maxHp} · 斩杀 ${slain} 只 · 回血 +${healedTotal} · 受伤 -${dmgTaken}`
      : `倒在第 ${roomNum} 间 · 斩杀 ${slain} 只 · 回血 +${healedTotal} · 受伤 -${dmgTaken}`,
  };
}

export default {
  id: 'scoundrel', name: '单人扑克地牢', icon: 'crown', art: '🗡️',
  accent: '#a855d4', accentLight: '#ffe0f0',
  note: '一副扑克闯地牢，算血算耐久',
  how: '黑桃/梅花是怪物，方块是武器（砍怪后会变钝，只能砍更弱的怪），红桃是血瓶（每房限喝一次）。每间 4 张牌解 3 张留 1 张进下间，可点「逃离」跳过整间但不能连逃。',
  make({doc, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'sc-wrap';
    host.append(root);

    let deck = [], room = [null, null, null, null], hp = MAX_HP, weapon = null;
    let roomNum = 1, resolvedInRoom = 0, usedPotionInRoom = false, fledLast = false;
    let barehand = false, slain = 0, clearedCards = 0, healedTotal = 0, dmgTaken = 0, score = 0, over = false, won = false;
    let banner = '挑一张牌开始探索这间地牢', bannerTone = '', dealTick = 0, hpDelta = null, runSummary = null;
    const reduced = api.lightMotion || (() => doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    function calcScore() {
      return clearedCards * 8 + slain * 12 + (won ? 120 + hp * 10 : 0);
    }

    function dungeonRank() {
      if (!won) return clearedCards >= 30 ? 'B' : clearedCards >= 18 ? 'C' : 'D';
      if (hp >= 15) return 'S';
      if (hp >= 9) return 'A';
      return 'B';
    }

    function fillRoom() {
      for (let i = 0; i < 4; i++) {
        if (!room[i] && deck.length) room[i] = deck.shift();
      }
      resolvedInRoom = 0;
      usedPotionInRoom = false;
      dealTick++;
      const alive = room.filter(Boolean).length;
      if (alive === 0 && deck.length === 0) {
        finish(true);
      }
    }

    function finish(victory) {
      over = true;
      won = victory;
      score = calcScore();
      runSummary = buildRunSummary({won: victory, hp, roomNum, slain, clearedCards, healedTotal, dmgTaken, score});
      api.score(score);
      api.sound(victory ? 'win' : 'lose');
      render();
      api.save();
      api.over({
        score,
        title: runSummary.title,
        note: runSummary.note,
      });
    }

    function checkAdvance() {
      const remaining = room.filter(Boolean).length;
      if (remaining === 0 && deck.length === 0) {
        finish(true);
        return;
      }
      if ((resolvedInRoom >= 3 || remaining <= 1) && deck.length > 0) {
        roomNum++;
        fledLast = false;
        fillRoom();
        api.sound('roomClear');
      }
    }

    function pickSlot(slot) {
      if (over) return;
      const card = room[slot];
      if (!card) return;
      room[slot] = null;
      resolvedInRoom++;
      clearedCards++;

      if (card.kind === 'weapon') {
        weapon = {value: card.value, suit: card.suit, lastSlain: null};
        barehand = false;
        banner = `装备武器 ♦${rankLabel(card.value)}（攻击 ${card.value}）`;
        bannerTone = 'is-good';
        api.sound('equip');
      } else if (card.kind === 'potion') {
        if (usedPotionInRoom) {
          banner = `本房已喝过药水，弃置 ♥${rankLabel(card.value)}`;
          bannerTone = '';
          api.sound('flip');
        } else {
          usedPotionInRoom = true;
          const before = hp;
          hp = Math.min(MAX_HP, hp + card.value);
          const gain = hp - before;
          healedTotal += gain;
          hpDelta = gain > 0 ? {text: `+${gain}♥`, tone: 'is-heal'} : null;
          banner = `喝下血瓶 ♥${rankLabel(card.value)}，恢复 +${gain} 血`;
          bannerTone = 'is-heal';
          api.sound('potion');
        }
      } else {
        const res = resolveMonsterFight(card.value, weapon, barehand);
        if (res.usedWeapon) {
          weapon.lastSlain = card.value;
          if (res.damage === 0) {
            hpDelta = null;
            banner = `持械无伤斩杀 ${SUIT_SYM[card.suit]}${rankLabel(card.value)}！（限斩 < ${card.value}）`;
            bannerTone = 'is-good';
            api.sound('sword');
          } else {
            hp = Math.max(0, hp - res.damage);
            dmgTaken += res.damage;
            hpDelta = {text: `-${res.damage}♥`, tone: 'is-dmg'};
            banner = `持械斩杀 ${SUIT_SYM[card.suit]}${rankLabel(card.value)}，受 -${res.damage} 伤（限斩 < ${card.value}）`;
            bannerTone = 'is-dmg';
            api.sound('sword');
            api.sound('hurt');
          }
        } else {
          hp = Math.max(0, hp - res.damage);
          dmgTaken += res.damage;
          hpDelta = {text: `-${res.damage}♥`, tone: 'is-dmg'};
          banner = `徒手硬抗 ${SUIT_SYM[card.suit]}${rankLabel(card.value)}，失去 -${res.damage} 血`;
          bannerTone = 'is-dmg';
          api.sound('punch');
        }
        slain++;
        if (hp <= 0) {
          finish(false);
          return;
        }
      }

      score = calcScore();
      api.score(score);
      checkAdvance();
      if (!over) {
        render();
        api.save();
      }
    }

    function fleeRoom() {
      if (over || fledLast || resolvedInRoom > 0) return;
      const cards = room.filter(Boolean);
      if (cards.length < 2 || deck.length === 0) return;
      deck.push(...cards);
      room = [null, null, null, null];
      fledLast = true;
      roomNum++;
      fillRoom();
      banner = '战术逃离！整间 4 张牌已洗入牌堆底部';
      api.sound('flee');
      render();
      api.save();
    }

    function cardPreview(card) {
      if (card.kind === 'weapon') return weapon ? `替换 ♦${weapon.value}` : `装备 ${card.value} 攻`;
      if (card.kind === 'potion') return usedPotionInRoom ? '本房限喝一次 · 弃' : `回血 +${Math.min(MAX_HP - hp, card.value)}`;
      const res = resolveMonsterFight(card.value, weapon, barehand);
      if (res.usedWeapon) return res.damage === 0 ? '持械 · 无伤斩' : `持械 · -${res.damage} 血`;
      return `徒手 · -${res.damage} 血`;
    }

    function render() {
      const hpPct = Math.round((hp / MAX_HP) * 100);
      const lowHp = hp <= 6;
      const canFlee = !over && !fledLast && resolvedInRoom === 0 && deck.length > 0 && room.filter(Boolean).length >= 2;
      const weaponDesc = weapon
        ? `♦${rankLabel(weapon.value)}${weapon.lastSlain != null ? ` · 限斩 <${weapon.lastSlain}` : ' · 崭新'}`
        : '空手';
      const wepCapPct = weapon ? Math.round(((weapon.lastSlain != null ? Math.max(1, weapon.lastSlain - 1) : 14) / 14) * 100) : 0;
      const cardsHTML = room.map((card, i) => {
        if (!card) return '<div class="sc-slot is-empty" aria-hidden="true"><span>已清理</span></div>';
        const sym = SUIT_SYM[card.suit];
        const rk = rankLabel(card.value);
        const isRed = card.suit === 'H' || card.suit === 'D';
        const role = card.kind === 'monster' ? `怪物 · ${card.value} 攻` : card.kind === 'weapon' ? `武器 · ${card.value} 攻` : `血瓶 · +${card.value} 血`;
        const prev = cardPreview(card);
        const dull = card.kind === 'monster' && weapon && !barehand && !canUseWeaponOn(weapon, card.value);
        return `<button type="button" class="sc-card is-${card.kind}${isRed ? ' is-red' : ''}${dull ? ' is-dull' : ''}${!reduced() && resolvedInRoom === 0 ? ' is-deal-flip' : ''}" style="--sc-i:${i}" data-sc-slot="${i}" data-deal="${dealTick}"${over ? ' disabled' : ''}>
          <span class="sc-corner"><b>${rk}</b><i>${sym}</i></span>
          <span class="sc-emblem">${cardArtwork(card)}</span>
          <span class="sc-role">${role}</span>
          <span class="sc-hint">${prev}</span>
        </button>`;
      }).join('');

      const deltaHTML = hpDelta ? `<em class="sc-hp-delta ${hpDelta.tone}">${hpDelta.text}</em>` : '';
      const summaryHTML = over && runSummary ? `<div class="sc-summary" role="status">
        <div class="sc-summary-head"><strong>${runSummary.title}</strong></div>
        <div class="sc-summary-grid">${runSummary.stats.map(s => `<span><small>${s.label}</small><b>${s.val}</b></span>`).join('')}</div>
      </div>` : '';

      root.innerHTML = `<div class="sc-hud">
        <div class="sc-hp${lowHp ? ' is-low' : ''}">
          <div class="sc-hp-top"><span>生命${deltaHTML}</span><b>${hp} / ${MAX_HP}</b></div>
          <div class="sc-hp-bar"><i style="width:${hpPct}%"></i></div>
        </div>
        <div class="sc-meta">
          <span class="sc-pill">第 <b>${roomNum}</b> 间</span>
          <span class="sc-pill">牌堆 <b>${deck.length}</b></span>
        </div>
      </div>
      <div class="sc-equip">
        <div class="sc-wep-col">
          <span class="sc-wep-info">武器：<b>${weaponDesc}</b></span>
          ${weapon ? `<span class="sc-wep-bar" aria-hidden="true"><i style="width:${wepCapPct}%"></i></span>` : ''}
        </div>
        ${weapon ? `<button type="button" class="chip-button sc-mode-btn" data-act="barehand" aria-pressed="${barehand}">${barehand ? '当前：徒手' : '当前：持械'}</button>` : ''}
      </div>
      <div class="sc-banner${bannerTone ? ` ${bannerTone}` : ''}">${banner}</div>
      ${summaryHTML}
      <div class="sc-room">${cardsHTML}</div>
      <div class="sc-tools">
        <button type="button" class="chip-button" data-act="flee"${canFlee ? '' : ' disabled'}>${fledLast ? '不可连逃' : '逃离房间'}</button>
        <span class="sc-progress">本房已解 ${Math.min(3, resolvedInRoom)}/3 · 已斩 ${slain}</span>
      </div>`;
      hpDelta = null;
    }

    root.addEventListener('click', e => {
      const slot = e.target.closest('[data-sc-slot]')?.dataset.scSlot;
      if (slot != null) { pickSlot(Number(slot)); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'flee') fleeRoom();
      else if (act === 'barehand' && weapon && !over) {
        barehand = !barehand;
        api.sound('select');
        render();
      }
    });

    function reset(restore) {
      if (restore && saved && Array.isArray(saved.room) && Array.isArray(saved.deck) && !saved.over) {
        deck = saved.deck.map(c => ({...c}));
        room = saved.room.map(c => c ? {...c} : null);
        hp = Math.max(1, Math.min(MAX_HP, Number(saved.hp) || MAX_HP));
        weapon = saved.weapon ? {...saved.weapon} : null;
        roomNum = Math.max(1, Number(saved.roomNum) || 1);
        resolvedInRoom = Number(saved.resolvedInRoom) || 0;
        usedPotionInRoom = !!saved.usedPotionInRoom;
        fledLast = !!saved.fledLast;
        barehand = !!saved.barehand;
        slain = Number(saved.slain) || 0;
        clearedCards = Number(saved.clearedCards) || 0;
        healedTotal = Number(saved.healedTotal) || 0;
        dmgTaken = Number(saved.dmgTaken) || 0;
        over = false;
        won = false;
        hpDelta = null;
        runSummary = null;
        banner = saved.banner || '继续探索地牢';
      } else {
        deck = buildScoundrelDeck();
        room = [null, null, null, null];
        hp = MAX_HP;
        weapon = null;
        roomNum = 1;
        resolvedInRoom = 0;
        usedPotionInRoom = false;
        fledLast = false;
        barehand = false;
        slain = 0;
        clearedCards = 0;
        healedTotal = 0;
        dmgTaken = 0;
        over = false;
        won = false;
        hpDelta = null;
        runSummary = null;
        banner = '挑一张牌开始探索这间地牢';
        fillRoom();
      }
      score = calcScore();
      api.score(score);
      render();
      api.save();
    }

    reset(true);
    return {
      restart: () => reset(false),
      state: () => ({deck, room, hp, weapon, roomNum, resolvedInRoom, usedPotionInRoom, fledLast, barehand, slain, clearedCards, healedTotal, dmgTaken, over, won, banner}),
    };
  },
};

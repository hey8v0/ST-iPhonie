// 单人扑克地牢 (Scoundrel): 44-card solo dungeon crawler.
// Spades & Clubs (2..A) are Monsters (2..14 dmg); Diamonds (2..10) are Weapons; Hearts (2..10) are Potions (max 1/room).
// Resolve 3 of 4 room cards to advance (the 4th carries forward), or Flee (not twice in a row).

export const MAX_HP = 20;
const RANK_TEXT = {11: 'J', 12: 'Q', 13: 'K', 14: 'A'};
const SUIT_SYM = {S: '♠', C: '♣', D: '♦', H: '♥'};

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

export default {
  id: 'scoundrel', name: '单人扑克地牢', icon: 'crown', art: '🗡️',
  accent: '#9c36b5', accentLight: '#eebefa',
  note: '一副扑克闯地牢，算血算耐久',
  how: '黑桃/梅花是怪物，方块是武器（砍怪后会变钝，只能砍更弱的怪），红桃是血瓶（每房限喝一次）。每间 4 张牌解 3 张留 1 张进下间，可点「逃离」跳过整间但不能连逃。',
  make({doc, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'sc-wrap';
    host.append(root);

    let deck = [], room = [null, null, null, null], hp = MAX_HP, weapon = null;
    let roomNum = 1, resolvedInRoom = 0, usedPotionInRoom = false, fledLast = false;
    let barehand = false, slain = 0, clearedCards = 0, score = 0, over = false, won = false;
    let banner = '挑一张牌开始探索这间地牢';

    function calcScore() {
      return clearedCards * 8 + slain * 12 + (won ? 120 + hp * 10 : 0);
    }

    function fillRoom() {
      for (let i = 0; i < 4; i++) {
        if (!room[i] && deck.length) room[i] = deck.shift();
      }
      resolvedInRoom = 0;
      usedPotionInRoom = false;
      const alive = room.filter(Boolean).length;
      if (alive === 0 && deck.length === 0) {
        finish(true);
      }
    }

    function finish(victory) {
      over = true;
      won = victory;
      score = calcScore();
      api.score(score);
      api.sound(victory ? 'win' : 'lose');
      render();
      api.save();
      api.over({
        score,
        title: victory ? '地牢通关！' : '倒在地牢中',
        note: victory ? `剩余生命 ${hp}/${MAX_HP} · 斩杀 ${slain} 只怪物 · 闯过 ${roomNum} 间` : `倒在第 ${roomNum} 间 · 斩杀 ${slain} 只怪物 · 剩余 ${deck.length + room.filter(Boolean).length} 张牌`,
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
        api.sound('equip');
      } else if (card.kind === 'potion') {
        if (usedPotionInRoom) {
          banner = `本房已喝过药水，弃置 ♥${rankLabel(card.value)}`;
          api.sound('flip');
        } else {
          usedPotionInRoom = true;
          const before = hp;
          hp = Math.min(MAX_HP, hp + card.value);
          banner = `喝下血瓶 ♥${rankLabel(card.value)}，恢复 ${hp - before} 点生命`;
          api.sound('potion');
        }
      } else {
        const res = resolveMonsterFight(card.value, weapon, barehand);
        if (res.usedWeapon) {
          weapon.lastSlain = card.value;
          if (res.damage === 0) {
            banner = `持械无伤斩杀 ${SUIT_SYM[card.suit]}${rankLabel(card.value)}！（武器上限降为 < ${card.value}）`;
            api.sound('sword');
          } else {
            hp = Math.max(0, hp - res.damage);
            banner = `持械斩杀 ${SUIT_SYM[card.suit]}${rankLabel(card.value)}，受 ${res.damage} 点伤（武器上限 < ${card.value}）`;
            api.sound('sword');
            api.sound('hurt');
          }
        } else {
          hp = Math.max(0, hp - res.damage);
          banner = `徒手硬抗 ${SUIT_SYM[card.suit]}${rankLabel(card.value)}，失去 ${res.damage} 点生命`;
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
      const canFlee = !over && !fledLast && resolvedInRoom === 0 && deck.length > 0 && room.filter(Boolean).length >= 2;
      const weaponDesc = weapon
        ? `♦${rankLabel(weapon.value)}${weapon.lastSlain != null ? ` · 限斩 <${weapon.lastSlain}` : ' · 崭新'}`
        : '空手';
      const cardsHTML = room.map((card, i) => {
        if (!card) return '<div class="sc-slot is-empty" aria-hidden="true"><span>已清理</span></div>';
        const sym = SUIT_SYM[card.suit];
        const rk = rankLabel(card.value);
        const isRed = card.suit === 'H' || card.suit === 'D';
        const role = card.kind === 'monster' ? `怪物 · ${card.value} 攻` : card.kind === 'weapon' ? `武器 · ${card.value} 攻` : `血瓶 · +${card.value} 血`;
        const prev = cardPreview(card);
        const dull = card.kind === 'monster' && weapon && !barehand && !canUseWeaponOn(weapon, card.value);
        return `<button type="button" class="sc-card is-${card.kind}${isRed ? ' is-red' : ''}${dull ? ' is-dull' : ''}" data-slot="${i}"${over ? ' disabled' : ''}>
          <span class="sc-corner"><b>${rk}</b><i>${sym}</i></span>
          <span class="sc-emblem">${sym}</span>
          <span class="sc-role">${role}</span>
          <span class="sc-hint">${prev}</span>
        </button>`;
      }).join('');

      root.innerHTML = `<div class="sc-hud">
        <div class="sc-hp">
          <div class="sc-hp-top"><span>生命</span><b>${hp} / ${MAX_HP}</b></div>
          <div class="sc-hp-bar"><i style="width:${hpPct}%"></i></div>
        </div>
        <div class="sc-meta">
          <span class="sc-pill">第 <b>${roomNum}</b> 间</span>
          <span class="sc-pill">牌堆 <b>${deck.length}</b></span>
        </div>
      </div>
      <div class="sc-equip">
        <span class="sc-wep-info">武器：<b>${weaponDesc}</b></span>
        ${weapon ? `<button type="button" class="chip-button sc-mode-btn" data-act="barehand" aria-pressed="${barehand}">${barehand ? '当前：徒手' : '当前：持械'}</button>` : ''}
      </div>
      <div class="sc-banner">${banner}</div>
      <div class="sc-room">${cardsHTML}</div>
      <div class="sc-tools">
        <button type="button" class="chip-button" data-act="flee"${canFlee ? '' : ' disabled'}>${fledLast ? '不可连逃' : '逃离房间'}</button>
        <span class="sc-progress">本房已解 ${Math.min(3, resolvedInRoom)}/3 · 已斩 ${slain}</span>
      </div>`;
    }

    root.addEventListener('click', e => {
      const slot = e.target.closest('[data-slot]')?.dataset.slot;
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
        over = false;
        won = false;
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
        over = false;
        won = false;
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
      state: () => ({deck, room, hp, weapon, roomNum, resolvedInRoom, usedPotionInRoom, fledLast, barehand, slain, clearedCards, over, won, banner}),
    };
  },
};

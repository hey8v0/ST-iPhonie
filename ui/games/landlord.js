// 幸运房客 (Mini Luck be a Landlord): turn-based roguelike symbol deckbuilder on a 4×5 board.
// Spin the reels, watch neighbor synergies fire (cat drinks milk, bee & sun multiply flowers,
// miner smashes ore into gems, key unlocks chests, piggy bank saves for hammer...), draft 1 of 3
// new symbols after each spin, earn relics & removal tokens on rent day, and survive 8 rent cycles + Endless!
import {rand, shuffle} from './kit.js';

export const ROWS = 4, COLS = 5, CELLS = ROWS * COLS;

export const RENTS = [
  {rent: 25, spins: 5},
  {rent: 55, spins: 5},
  {rent: 110, spins: 6},
  {rent: 190, spins: 6},
  {rent: 300, spins: 6},
  {rent: 450, spins: 7},
  {rent: 650, spins: 7},
  {rent: 920, spins: 7},
];

export const SYMBOLS = {
  coin:   {id: 'coin',   art: '🪙', name: '硬币',   rarity: 1, base: 1, desc: '朴素的 1 金币'},
  cherry: {id: 'cherry', art: '🍒', name: '樱桃',   rarity: 1, base: 1, desc: '基础 1 金；农夫邻格×2'},
  cat:    {id: 'cat',    art: '🐱', name: '小猫',   rarity: 1, base: 1, desc: '喝掉相邻牛奶 +9、吃掉鱼干 +10'},
  milk:   {id: 'milk',   art: '🥛', name: '牛奶',   rarity: 1, base: 1, desc: '给相邻小猫喝掉，额外 +9 金'},
  fish:   {id: 'fish',   art: '🐟', name: '小鱼干', rarity: 1, base: 2, desc: '被相邻小猫吃掉，额外 +10 金'},
  flower: {id: 'flower', art: '🌸', name: '花朵',   rarity: 1, base: 1, desc: '遇蜜蜂×2、遇太阳×3、遇雨滴+2'},
  rain:   {id: 'rain',   art: '💧', name: '雨滴',   rarity: 1, base: 1, desc: '让相邻花朵 +2；浇灌种子开花'},
  seed:   {id: 'seed',   art: '🌱', name: '种子',   rarity: 1, base: 1, desc: '遇雨滴/太阳长成花朵或草莓'},
  ore:    {id: 'ore',    art: '🪨', name: '矿石',   rarity: 1, base: 1, desc: '被矿工敲碎爆 12 金并掉一颗宝石'},
  bee:    {id: 'bee',    art: '🐝', name: '蜜蜂',   rarity: 2, base: 1, desc: '每相邻 1 朵花 +2，并让相邻花朵×2'},
  cow:    {id: 'cow',    art: '🐮', name: '奶牛',   rarity: 2, base: 2, desc: '每回合 30% 产出 1 瓶牛奶进背包'},
  miner:  {id: 'miner',  art: '⛏️', name: '矿工',   rarity: 2, base: 2, desc: '敲碎相邻矿石(+12+宝石)与珍珠贝(+16)'},
  pearl:  {id: 'pearl',  art: '🦪', name: '珍珠贝', rarity: 2, base: 1, desc: '被矿工打开爆 16 金并掉一颗珍珠'},
  berry:  {id: 'berry',  art: '🍓', name: '草莓',   rarity: 2, base: 2, desc: '场上至少 3 颗草莓时，每颗额外 +2'},
  star:   {id: 'star',   art: '⭐', name: '星星',   rarity: 2, base: 2, desc: '同行每多 1 颗星星额外 +2'},
  chest:  {id: 'chest',  art: '🧰', name: '宝箱',   rarity: 2, base: 0, desc: '遇相邻钥匙打开，直接爆 36 金！'},
  key:    {id: 'key',    art: '🔑', name: '钥匙',   rarity: 2, base: 1, desc: '打开相邻宝箱爆 36 金（同时消耗）'},
  piggy:  {id: 'piggy',  art: '🐷', name: '存钱罐', rarity: 2, base: 0, desc: '每次上场存 +3 金，遇锤子砸破爆 2.5 倍'},
  hammer: {id: 'hammer', art: '🔨', name: '小锤子', rarity: 2, base: 2, desc: '砸破相邻存钱罐提现 2.5 倍存款'},
  farmer: {id: 'farmer', art: '🧑‍🌾', name: '农夫', rarity: 3, base: 3, desc: '让相邻花朵、樱桃、草莓与奶牛产出 ×2'},
  sun:    {id: 'sun',    art: '☀️', name: '太阳',   rarity: 3, base: 3, desc: '让相邻花朵产出 ×3，催化种子成长'},
  moon:   {id: 'moon',   art: '🌙', name: '月亮',   rarity: 3, base: 3, desc: '让相邻星星产出 ×2，并自身每相邻星 +2'},
  gem:    {id: 'gem',    art: '💎', name: '蓝宝石', rarity: 3, base: 4, desc: '相邻每多一颗宝石/钻石，额外 +3'},
  joker:  {id: 'joker',  art: '🃏', name: '小丑',   rarity: 3, base: 2, desc: '让相邻全部符号产出额外 +2'},
  clover: {id: 'clover', art: '🍀', name: '四叶草', rarity: 4, base: 3, desc: '大幅提升高稀有度抽卡概率'},
  diamond:{id: 'diamond',art: '💠', name: '星钻',   rarity: 4, base: 6, desc: '同行每有 1 个高稀有符号额外 +3'},
};

const SYMBOL_LIST = Object.values(SYMBOLS);
const RARITY_LABEL = {1: '普通', 2: '稀有', 3: '史诗', 4: '传说'};

export const RELICS = [
  {id: 'catnip',  art: '🌿', name: '猫薄荷',     desc: '所有小猫基础产出 +2，喝牛奶额外 +4'},
  {id: 'pickaxe', art: '🥇', name: '黄金稿头',   desc: '矿工敲矿与珍珠贝额外 +8 金'},
  {id: 'greenhouse', art: '🏡', name: '阳光花房', desc: '所有花朵基础产出 +2'},
  {id: 'bankbook',art: '📒', name: '复利存折',   desc: '每次交完房租立刻返还 20% 房租'},
  {id: 'dice',    art: '🎲', name: '幸运骰',     desc: '抽卡高稀有概率大幅提升，且每轮免费 +1 重随'},
  {id: 'clock',   art: '⏱️', name: '宽限怀表',   desc: '此后每轮房租额外 +1 次旋转机会'},
];

const STARTER_DECK = ['coin', 'cat', 'flower', 'ore', 'cherry'];

function neighbors(idx) {
  const r = Math.floor(idx / COLS), c = idx % COLS, out = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS) out.push(nr * COLS + nc);
    }
  }
  return out;
}

/**
 * Pure board evaluation for one spin: computes per-cell earnings, consumed items, newly spawned items,
 * and updated metadata (e.g. piggy bank savings).
 * `deck`: [{uid, id, bank?}]
 */
export function evaluateBoard(deck, relicIds = [], random = Math.random) {
  const relics = new Set(relicIds);
  const placed = shuffle(deck.map(item => ({...item})), max => Math.floor(random() * max)).slice(0, CELLS);
  const grid = Array(CELLS).fill(null);
  const positions = shuffle(Array.from({length: CELLS}, (_, i) => i), max => Math.floor(random() * max));
  placed.forEach((item, i) => { grid[positions[i]] = item; });

  const gains = Array(CELLS).fill(0);
  const mults = Array(CELLS).fill(1);
  const consumed = new Set(); // uids to remove from deck
  const added = []; // new symbol ids to add to deck
  const bankUpdates = new Map(); // uid -> new bank
  const logs = [];

  const berryCount = grid.filter(x => x?.id === 'berry').length;

  // Step 1: Base values + relic base buffs
  for (let i = 0; i < CELLS; i++) {
    const it = grid[i];
    if (!it) continue;
    const def = SYMBOLS[it.id];
    let v = def ? def.base : 0;
    if (it.id === 'cat' && relics.has('catnip')) v += 2;
    if (it.id === 'flower' && relics.has('greenhouse')) v += 2;
    if (it.id === 'berry' && berryCount >= 3) v += 2;
    if (it.id === 'piggy') {
      const nextBank = (it.bank || 0) + 3;
      it.bank = nextBank;
      bankUpdates.set(it.uid, nextBank);
    }
    gains[i] = v;
  }

  // Step 2: Row & neighbor synergies
  for (let i = 0; i < CELLS; i++) {
    const it = grid[i];
    if (!it || consumed.has(it.uid)) continue;
    const adj = neighbors(i);
    const r = Math.floor(i / COLS);

    if (it.id === 'star') {
      let rowStars = 0;
      for (let c = 0; c < COLS; c++) if (c !== i % COLS && grid[r * COLS + c]?.id === 'star') rowStars++;
      gains[i] += rowStars * 2;
    }
    if (it.id === 'diamond') {
      let rowRare = 0;
      for (let c = 0; c < COLS; c++) {
        const o = grid[r * COLS + c];
        if (o && c !== i % COLS && (SYMBOLS[o.id]?.rarity || 1) >= 3) rowRare++;
      }
      gains[i] += rowRare * 3;
    }
    if (it.id === 'gem') {
      for (const n of adj) if (grid[n] && (grid[n].id === 'gem' || grid[n].id === 'diamond')) gains[i] += 3;
    }
    if (it.id === 'cat') {
      for (const n of adj) {
        const o = grid[n];
        if (!o || consumed.has(o.uid)) continue;
        if (o.id === 'milk') {
          const bonus = 9 + (relics.has('catnip') ? 4 : 0);
          consumed.add(o.uid); gains[i] += bonus;
          logs.push(`🐱 喝掉牛奶 +${bonus}`);
        } else if (o.id === 'fish') {
          consumed.add(o.uid); gains[i] += 10;
          logs.push('🐱 吃掉小鱼干 +10');
        }
      }
    }
    if (it.id === 'bee') {
      for (const n of adj) {
        if (grid[n]?.id === 'flower') { gains[i] += 2; mults[n] *= 2; }
      }
    }
    if (it.id === 'rain') {
      for (const n of adj) {
        const o = grid[n];
        if (!o || consumed.has(o.uid)) continue;
        if (o.id === 'flower') gains[n] += 2;
        if (o.id === 'seed') { consumed.add(o.uid); added.push(random() < 0.6 ? 'flower' : 'berry'); logs.push('💧 浇灌种子成长！'); }
      }
    }
    if (it.id === 'sun') {
      for (const n of adj) {
        const o = grid[n];
        if (!o || consumed.has(o.uid)) continue;
        if (o.id === 'flower') mults[n] *= 3;
        if (o.id === 'seed') { consumed.add(o.uid); added.push('flower'); logs.push('☀️ 催生花朵！'); }
      }
    }
    if (it.id === 'moon') {
      for (const n of adj) {
        if (grid[n]?.id === 'star') { mults[n] *= 2; gains[i] += 2; }
      }
    }
    if (it.id === 'farmer') {
      for (const n of adj) {
        if (['flower', 'cherry', 'berry', 'cow'].includes(grid[n]?.id)) mults[n] *= 2;
      }
    }
    if (it.id === 'joker') {
      for (const n of adj) if (grid[n]) gains[n] += 2;
    }
    if (it.id === 'miner') {
      const extra = relics.has('pickaxe') ? 8 : 0;
      for (const n of adj) {
        const o = grid[n];
        if (!o || consumed.has(o.uid)) continue;
        if (o.id === 'ore') {
          consumed.add(o.uid); gains[i] += 12 + extra; added.push('gem');
          logs.push(`⛏️ 敲碎矿石 +${12 + extra} 并发现蓝宝石`);
        } else if (o.id === 'pearl') {
          consumed.add(o.uid); gains[i] += 16 + extra; added.push('gem');
          logs.push(`⛏️ 打开珍珠贝 +${16 + extra}`);
        }
      }
    }
    if (it.id === 'key') {
      for (const n of adj) {
        const o = grid[n];
        if (!o || consumed.has(o.uid)) continue;
        if (o.id === 'chest') {
          consumed.add(o.uid); consumed.add(it.uid);
          gains[i] += 36;
          logs.push('🔑 打开宝箱爆出 +36 金！');
          break;
        }
      }
    }
    if (it.id === 'hammer') {
      for (const n of adj) {
        const o = grid[n];
        if (!o || consumed.has(o.uid)) continue;
        if (o.id === 'piggy') {
          const payout = Math.round(Math.max(6, (o.bank || 3)) * 2.5);
          consumed.add(o.uid);
          gains[i] += payout;
          logs.push(`🔨 砸破存钱罐提现 +${payout} 金！`);
        }
      }
    }
    if (it.id === 'cow' && random() < 0.32) {
      added.push('milk');
      logs.push('🐮 产出一瓶牛奶');
    }
  }

  let total = 0;
  const finalGains = gains.map((g, i) => {
    if (!grid[i]) return 0;
    const val = Math.round(g * mults[i]);
    total += val;
    return val;
  });

  return {grid, gains: finalGains, mults, total, consumed: [...consumed], added, bankUpdates, logs};
}

export function rollDraft(deck, relicIds = [], rentIdx = 0, random = Math.random) {
  const clovers = deck.filter(d => d.id === 'clover').length;
  const luck = clovers * 0.14 + (relicIds.includes('dice') ? 0.16 : 0) + Math.min(0.24, rentIdx * 0.03);
  const pickRarity = () => {
    const r = random();
    if (r < 0.03 + luck * 0.25) return 4;
    if (r < 0.16 + luck * 0.55) return 3;
    if (r < 0.48 + luck * 0.45) return 2;
    return 1;
  };
  const chosen = [], seen = new Set();
  for (let i = 0; i < 3; i++) {
    let rarity = pickRarity();
    let pool = SYMBOL_LIST.filter(s => s.rarity === rarity && !seen.has(s.id));
    if (!pool.length) pool = SYMBOL_LIST.filter(s => !seen.has(s.id));
    const pick = pool[Math.floor(random() * pool.length)];
    seen.add(pick.id);
    chosen.push(pick.id);
  }
  return chosen;
}

export function rentSpec(cycle, relicIds = []) {
  const extraSpin = relicIds.includes('clock') ? 1 : 0;
  if (cycle < RENTS.length) return {rent: RENTS[cycle].rent, spins: RENTS[cycle].spins + extraSpin};
  const over = cycle - RENTS.length + 1;
  return {rent: Math.round(920 * Math.pow(1.36, over)), spins: 7 + extraSpin};
}

export default {
  id: 'landlord', name: '幸运房客', icon: 'bag', art: '🎰',
  accent: '#f59f00', accentLight: '#ffec99', note: '轻肉鸽符号构筑交房租', continuous: true,
  how: '点「旋转」触发 4×5 符号连携（小猫喝牛奶、太阳蜜蜂翻倍花朵、矿工砸矿爆宝石……），每回合 3 选 1 扩充背包，在旋转次数用完前凑够房租！交完 8 期通关并可继续无尽。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'll-wrap';
    host.append(root);

    let uidSeq = 1, deck, coins, totalEarned, cycle, spinsLeft, relics, removals, rerolls, phase, draft, relicDraft, lastEval, bagOpen, over, endless, spinAnim = 0;

    const makeItem = id => ({uid: `s${uidSeq++}`, id});

    function currentRent() { return rentSpec(cycle, relics); }

    function doSpin() {
      if (over || phase !== 'ready' || spinsLeft <= 0) return;
      spinsLeft--;
      const ev = evaluateBoard(deck, relics);
      lastEval = ev;
      // Apply deck mutations (consume, bank update, spawns)
      const gone = new Set(ev.consumed);
      deck = deck.filter(item => !gone.has(item.uid));
      for (const item of deck) {
        if (ev.bankUpdates.has(item.uid)) item.bank = ev.bankUpdates.get(item.uid);
      }
      for (const newId of ev.added) deck.push(makeItem(newId));
      coins += ev.total;
      totalEarned += ev.total;
      api.score(totalEarned);
      api.sound?.(ev.total >= 25 ? 'jackpot' : 'coin', {combo: Math.min(8, Math.floor(ev.total / 10))});

      if (spinsLeft === 0) {
        phase = 'rent';
      } else {
        draft = rollDraft(deck, relics, cycle);
        phase = 'draft';
      }
      spinAnim++;
      render();
      api.save?.();
    }

    function payRent() {
      const {rent} = currentRent();
      if (coins < rent) {
        over = true;
        phase = 'over';
        render();
        api.over({score: totalEarned, text: `第 ${cycle + 1} 期房租需要 ${rent} 金，手头只有 ${coins} 金`});
        return;
      }
      coins -= rent;
      if (relics.includes('bankbook')) coins += Math.round(rent * 0.2);
      removals += 1;
      rerolls += relics.includes('dice') ? 2 : 1;
      cycle++;
      api.sound?.('win');
      if (cycle === RENTS.length && !endless) {
        endless = true;
        api.over({score: totalEarned, win: true, goOn: true, text: `成功熬过全部 8 期房租！共赚 ${totalEarned} 金，可点「接着玩」挑战无尽模式`});
      }
      // Offer a relic if any unowned remain
      const unowned = RELICS.filter(r => !relics.includes(r.id));
      if (unowned.length) {
        relicDraft = shuffle(unowned).slice(0, 3).map(r => r.id);
        phase = 'relic';
      } else {
        const next = currentRent();
        spinsLeft = next.spins;
        phase = 'ready';
      }
      render();
      api.save?.();
    }

    function pickDraft(symId) {
      if (phase !== 'draft') return;
      if (symId) deck.push(makeItem(symId));
      else { coins += 1; totalEarned += 1; api.score(totalEarned); }
      draft = [];
      phase = 'ready';
      api.sound?.('place');
      render();
      api.save?.();
    }

    function pickRelic(relicId) {
      if (phase !== 'relic') return;
      if (relicId && !relics.includes(relicId)) relics.push(relicId);
      relicDraft = [];
      spinsLeft = currentRent().spins;
      phase = 'ready';
      api.sound?.('star');
      render();
      api.save?.();
    }

    function render() {
      const {rent} = currentRent();
      const grid = lastEval?.grid || Array(CELLS).fill(null);
      const gains = lastEval?.gains || Array(CELLS).fill(0);
      const mults = lastEval?.mults || Array(CELLS).fill(1);
      const cellsHTML = grid.map((item, i) => {
        if (!item) return '<div class="ll-cell is-empty"></div>';
        const def = SYMBOLS[item.id] || SYMBOLS.coin;
        const g = gains[i];
        const cls = mults[i] > 1 ? ' is-boost' : g >= 10 ? ' is-big' : '';
        return `<div class="ll-cell r${def.rarity}${cls}" title="${def.name}：${def.desc}"><span class="ll-art">${def.art}</span>${g > 0 ? `<em class="ll-pop">+${g}</em>` : item.bank ? `<em class="ll-bank">${item.bank}</em>` : ''}</div>`;
      }).join('');

      let panelHTML = '';
      if (bagOpen) {
        const grouped = deck.map(item => {
          const def = SYMBOLS[item.id] || SYMBOLS.coin;
          return `<div class="ll-bag-row"><span><b>${def.art} ${def.name}</b><small>${def.desc}${item.bank ? `（已存 ${item.bank}）` : ''}</small></span>${removals > 0 && deck.length > 3 ? `<button type="button" class="chip-button" data-ll-remove="${item.uid}">移除</button>` : ''}</div>`;
        }).join('');
        panelHTML = `<div class="ll-panel"><div class="ll-panel-head"><strong>背包（${deck.length} 个符号 · 可移除 ${removals} 次）</strong><button type="button" class="chip-button" data-ll-act="bag">返回</button></div><div class="ll-bag-list">${grouped}</div></div>`;
      } else if (phase === 'draft') {
        panelHTML = `<div class="ll-panel">
          <div class="ll-panel-head"><strong>选 1 个加入背包</strong><span class="ll-mini-acts">${rerolls > 0 ? `<button type="button" class="chip-button" data-ll-act="reroll">重随 (${rerolls})</button>` : ''}<button type="button" class="chip-button" data-ll-act="skip">跳过 +1金</button></span></div>
          <div class="ll-choices">${draft.map(id => {
            const s = SYMBOLS[id];
            return `<button type="button" class="ll-choice r${s.rarity}" data-ll-pick="${id}"><span class="ll-c-top"><i>${s.art}</i><b>${s.name}</b><em>${RARITY_LABEL[s.rarity]}</em></span><small>${s.desc}</small></button>`;
          }).join('')}</div></div>`;
      } else if (phase === 'relic') {
        panelHTML = `<div class="ll-panel">
          <div class="ll-panel-head"><strong>房租已结清！挑 1 个遗物</strong></div>
          <div class="ll-choices">${relicDraft.map(id => {
            const r = RELICS.find(x => x.id === id);
            return `<button type="button" class="ll-choice r4" data-ll-relic="${id}"><span class="ll-c-top"><i>${r.art}</i><b>${r.name}</b><em>遗物</em></span><small>${r.desc}</small></button>`;
          }).join('')}</div></div>`;
      } else if (phase === 'rent') {
        const ok = coins >= rent;
        panelHTML = `<div class="ll-panel ll-rent-box">
          <strong>第 ${cycle + 1} 期房租到期：需 ${rent} 金</strong>
          <small>当前持有 ${coins} 金${ok ? '，足够缴纳！交租送 1 张移除券与 1 个遗物。' : '，还差 ' + (rent - coins) + ' 金…'}</small>
          <button type="button" class="${ok ? 'primary' : 'danger'}" data-ll-act="pay">${ok ? `交房租 (-${rent} 金)` : '交不起房租'}</button>
        </div>`;
      } else {
        panelHTML = `<div class="ll-actions">
          <button type="button" class="primary ll-spin" data-ll-act="spin" ${over ? 'disabled' : ''}>旋转（剩 ${spinsLeft} 次）</button>
          <button type="button" class="chip-button" data-ll-act="bag">背包 ${deck.length}</button>
        </div>`;
      }

      const relicBar = relics.length
        ? `<div class="ll-relics">${relics.map(id => { const r = RELICS.find(x => x.id === id); return r ? `<span class="ll-relic" title="${r.name}：${r.desc}">${r.art} ${r.name}</span>` : ''; }).join('')}</div>`
        : '';

      const logLine = lastEval?.logs?.length ? `<div class="ll-log">${lastEval.logs.slice(0, 2).join(' · ')}</div>` : lastEval ? `<div class="ll-log">本回合收获 +${lastEval.total} 金</div>` : '<div class="ll-log">点击旋转，凑出高倍率连携交房租</div>';

      root.innerHTML = `
        <div class="ll-hud">
          <span><b>🪙 ${coins}</b><small>持有</small></span>
          <span><b>🏠 ${rent}</b><small>第${cycle + 1}期房租</small></span>
          <span><b>🔄 ${spinsLeft}</b><small>剩余次数</small></span>
        </div>
        ${relicBar}
        <div class="ll-grid" data-spin="${spinAnim}">${cellsHTML}</div>
        ${logLine}
        ${panelHTML}`;
    }

    root.addEventListener('click', e => {
      if (over) return;
      const pick = e.target.closest('[data-ll-pick]');
      if (pick) { pickDraft(pick.dataset.llPick); return; }
      const rel = e.target.closest('[data-ll-relic]');
      if (rel) { pickRelic(rel.dataset.llRelic); return; }
      const rem = e.target.closest('[data-ll-remove]');
      if (rem && removals > 0 && deck.length > 3) {
        deck = deck.filter(x => x.uid !== rem.dataset.llRemove);
        removals--;
        api.sound?.('tap'); render(); api.save?.();
        return;
      }
      const act = e.target.closest('[data-ll-act]')?.dataset.llAct;
      if (act === 'spin') doSpin();
      else if (act === 'pay') payRent();
      else if (act === 'skip') pickDraft('');
      else if (act === 'reroll' && rerolls > 0 && phase === 'draft') {
        rerolls--; draft = rollDraft(deck, relics, cycle); api.sound?.('reel'); render(); api.save?.();
      } else if (act === 'bag') { bagOpen = !bagOpen; api.sound?.('tap'); render(); }
    });

    function restart() {
      uidSeq = 1;
      deck = STARTER_DECK.map(makeItem);
      coins = 0; totalEarned = 0; cycle = 0; relics = []; removals = 0; rerolls = 1;
      spinsLeft = currentRent().spins;
      phase = 'ready'; draft = []; relicDraft = []; lastEval = null; bagOpen = false; over = false; endless = false;
      api.score(0);
      render();
    }

    if (saved?.deck?.length && !saved.over) {
      uidSeq = Number(saved.uidSeq) || 100;
      deck = saved.deck; coins = Number(saved.coins) || 0; totalEarned = Number(saved.totalEarned) || 0;
      cycle = Number(saved.cycle) || 0; spinsLeft = Number(saved.spinsLeft) || 1;
      relics = Array.isArray(saved.relics) ? saved.relics : [];
      removals = Number(saved.removals) || 0; rerolls = Number(saved.rerolls) || 0;
      phase = saved.phase || 'ready'; draft = saved.draft || []; relicDraft = saved.relicDraft || [];
      endless = !!saved.endless; lastEval = null; bagOpen = false; over = false;
      api.score(totalEarned);
      render();
    } else restart();

    return {
      restart,
      resume() { over = false; render(); },
      state: () => over ? null : {uidSeq, deck, coins, totalEarned, cycle, spinsLeft, relics, removals, rerolls, phase, draft, relicDraft, endless},
      dispose() { root.remove(); },
    };
  },
};

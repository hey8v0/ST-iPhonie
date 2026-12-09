// Lazy-loaded wallet, shop, gifts, red packets, transfers, per-contact look, and pet sheets for ui/chat.js.
import {esc, btn, field, input, toggle, groupTitle, avatar} from './common.js';
import {icon} from './icons.js';
import {BACKGROUNDS} from '../core/chat.js';
import {BLESSING} from './chat-preview.js';
import {pendant} from './pendants.js';
import {sceneArt} from './chat-scenes.js';
import {PREMIUM, yuan} from '../core/wallet.js';
import {petStrip} from './pet-sprites.js';
import {PET_KINDS, PET_LIMITS, adoptPet} from '../core/pets.js';
import {syncBubbleCss, bubblePreview} from './chat-bubbles.js';

export function createCommerceSheets(h) {
  const {ctx, api, sheet, value, ownKey, shown, you, engine, profile, pets, bubbleSets, bubbleLook, render, getThread, getThreadId, setStick} = h;

  const when = at => { if (!at) return ''; const t = new Date(at); return `${t.getMonth() + 1}月${t.getDate()}日 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
  const newest = list => list.slice().sort((a, b) => (b.at || 0) - (a.at || 0));
  const ledgerRow = (e, kinds) => `<div class="setting-row ledger-row"><span><strong>${esc(kinds[e.kind] || e.kind)}${e.who ? ' · ' + esc(e.who) : ''}</strong><small>${esc([e.note, when(e.at)].filter(Boolean).join(' · '))}</small></span><b class="${e.amount > 0 ? 'in' : 'out'}">${e.amount > 0 ? '+' : '−'}¥${esc(yuan(Math.abs(e.amount)))}</b></div>`;
  const decoSample = (kind, key) => `<span class="deco-sample" aria-hidden="true">${kind === 'frame' ? `<span class="me-av" data-frame="${esc(key)}" style="--s:36px"><span class="avatar none" style="--s:36px"></span>${pendant(key)}</span>` : kind === 'background' ? sceneArt(key) : ''}</span>`;
  const petFace = (p, size = 40) => `<span class="pet-face" style="--s:${size}px${petStrip(p.kind) ? `;background-image:url(&quot;${petStrip(p.kind)}&quot;)` : ''}" aria-hidden="true"></span>`;

  function personLookSheet(name) {
    const key = ownKey(name), look = bubbleLook();
    const draw = () => {
      const chat = api.getState().chat, sets = bubbleSets(), mine = chat.bubbleOf?.[key] || '', bg = chat.bgOf?.[key] || '', w = api.wallet();
      syncBubbleCss(ctx.doc, sets);
      const bgs = [...Object.entries(BACKGROUNDS), ...Object.entries(PREMIUM.background || {}).filter(([k]) => w.owned.includes('background:' + k)).map(([k, [l]]) => [k, l])];
      return groupTitle('聊天气泡') + `<div class="group bubble-sets">${[`<button type="button" class="list-row bubble-set-main" data-look-bubble="" aria-pressed="${!mine}"><span class="bubble-set-name"><strong>跟我的一样</strong></span></button>`,
        ...sets.map(s => `<button type="button" class="list-row bubble-set-main" data-look-bubble="${esc(s.id)}" aria-pressed="${mine === s.id}">${bubblePreview(s.id, look, {mini: true})}<span class="bubble-set-name"><strong>${esc(s.name)}</strong></span></button>`)].join('')}</div>`
        + (sets.length ? '' : '<p class="hint">还没有自定义的气泡：在「我 → 个性装扮 → 聊天气泡 → 自定义」里做一套。</p>')
        + groupTitle('聊天背景') + `<div class="deco-row"><button type="button" class="deco" data-look-bg="" data-background="" aria-pressed="${!bg}"><span class="deco-sample look-same" aria-hidden="true">${icon('person')}</span><span>跟我的一样</span></button>${bgs.map(([k, l]) => `<button type="button" class="deco" data-look-bg="${esc(k)}" data-background="${esc(k)}" aria-pressed="${bg === k}"><span class="deco-sample" aria-hidden="true">${sceneArt(k)}</span><span>${esc(l)}</span></button>`).join('')}<button type="button" class="deco" data-look-photo data-background="" aria-pressed="${bg.startsWith('photo:')}"><span class="deco-sample look-same" aria-hidden="true">${icon('image')}</span><span>相册照片</span></button></div>`;
    };
    const d = ctx.dialog(`和${shown(name)}聊天的装扮`, draw());
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-look-bubble], [data-look-bg], [data-look-photo]');
      if (!b) return;
      try {
        if (b.hasAttribute('data-look-photo')) { d.close(); await pickPersonPhoto(name); return; }
        if (b.hasAttribute('data-look-bubble')) api.saveChatOptions({bubbleOf: {[key]: b.dataset.lookBubble || null}});
        else api.saveChatOptions({bgOf: {[key]: b.dataset.lookBg || null}});
        d.body.innerHTML = draw();
        render();
      } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }

  async function pickPersonPhoto(name) {
    const {pickReplacement} = await import('./replacement-album.js');
    const id = await pickReplacement(ctx, api, {title:`选一张和${shown(name)}聊天的背景`, device:false});
    if (!id) return;
    api.saveChatOptions({bgOf: {[ownKey(name)]: 'photo:' + id}});
    render();
    personLookSheet(name);
  }

  function openPacket(m) {
    const threadId = getThreadId();
    const mine = m.from === 'me', opened = m.state === 'opened';
    const status = opened ? (m.openedBy === 'me' ? '已存入零钱' : `${esc(you(m.openedBy))} 已领取`) : mine ? '等对方领取' : '';
    const d = sheet(`${you(m.from)}的红包`, `<div class="packet-open${opened || mine ? ' shown' : ''}">${avatar(m.from === 'me' ? '我' : m.from, mine ? 'none' : engine(m.from), 54)}
      <p class="po-from">${esc(mine ? '你发出的红包' : m.from + ' 发出的红包')}</p><p class="po-wish">${esc(m.text || BLESSING)}</p>
      ${opened || mine ? `<p class="po-amount">¥${esc(m.amount)}</p><p class="po-state">${status}</p>` : btn('packet-open', '開', 'packet-coin', 'aria-label="拆开红包"')}</div>`, {
      'packet-open': async () => {
        d.close();
        await api.takeSent(threadId, m.id, true);
        ctx.notify(`领到 ¥${m.amount}，已存入零钱`);
      }
    });
  }

  function openTransfer(m) {
    const threadId = getThreadId();
    const mine = m.from === 'me', waiting = m.state === 'sent';
    const state = {sent: mine ? '等对方收款' : '待你收款', accepted: mine ? '对方已收款' : '你已收款', returned: mine ? '对方已退还' : '你已退还'}[m.state];
    const settle = next => async () => {
      d.close();
      await api.takeSent(threadId, m.id, next === 'accepted');
      if (next === 'accepted') ctx.notify(`收下 ¥${m.amount}，已存入零钱`);
    };
    const d = sheet(mine ? '转账' : `${m.from}的转账`, `<div class="transfer-open"><span class="to-ico">${icon(waiting ? 'swap' : m.state === 'accepted' ? 'check' : 'undo')}</span><p class="po-state">${esc(state)}</p><p class="po-amount">¥${esc(m.amount)}</p>${m.text ? `<p class="po-wish">${esc(m.text)}</p>` : ''}</div>
      ${!mine && waiting ? `<div class="actions">${btn('transfer-accept', '收款', 'primary')}</div><div class="actions">${btn('transfer-return', '退还', 'text-button')}</div>` : ''}`, {
      'transfer-accept': settle('accepted'),
      'transfer-return': settle('returned')
    });
  }

  function sendGift() {
    const thread = getThread(), threadId = getThreadId();
    const w = api.wallet(), gifts = api.shopCatalog().gifts;
    let picked = null;
    const d = sheet(`送礼物给${thread.members[0]}`, `<p class="wallet-line">${icon('wallet')}零钱 ¥${esc(yuan(w.balance))}</p>
      <div class="gift-grid">${gifts.map(g => `<button type="button" class="gift-item" data-action="gift-pick" data-id="${esc(g.id)}" aria-pressed="false"${g.price > w.balance ? ' data-short' : ''}><span class="gi-emoji" aria-hidden="true">${esc(g.emoji)}</span><strong>${esc(g.name)}</strong><small>¥${esc(yuan(g.price))}</small></button>`).join('')}</div>
      ${field('附言', input('note', '', 'text', 'maxlength="60" placeholder="可以不写"'))}
      ${toggle('bring', '带进剧情', false, '打开后，下一次正文回复会知道你送了这份礼物（和聊天里的「带进剧情」一样，用一次）。')}
      <div class="actions">${btn('gift-send', icon('gift') + '买下并送出', 'primary')}</div>
      <div class="actions">${btn('gift-shop', icon('shop') + '去商城加自己的礼物', 'text-button')}</div>`, {
      'gift-pick': b => { picked = b.dataset.id; for (const x of d.body.querySelectorAll('.gift-item')) x.setAttribute('aria-pressed', String(x === b)); },
      'gift-send': async () => {
        if (!picked) throw Error('先选一件礼物');
        const note = value(d, 'note'), bring = !!d.body.querySelector('[data-field=bring]')?.checked;
        const saved = await api.sendPaid(threadId, {kind: 'gift', giftId: picked, text: note});
        d.close();
        setStick(true);
        const sent = saved?.messages?.findLast?.(m => m.from === 'me' && m.kind === 'gift');
        if (bring && sent) await api.chatBring(threadId, [sent.id]);
      },
      'gift-shop': () => { d.close(); openShop('gifts'); }
    });
  }

  function openGift(m) {
    const threadId = getThreadId();
    const mine = m.from === 'me', waiting = m.state === 'sent', g = m.gift || {};
    const state = {sent: mine ? '等对方收下' : '要收下吗？', accepted: mine ? '对方收下了' : '你收下了', returned: mine ? '对方退还了，钱已退回零钱' : '你退还了'}[m.state] || '';
    const d = sheet(mine ? '你送的礼物' : `${m.from}送的礼物`, `<div class="gift-open"><span class="go-emoji" aria-hidden="true">${esc(g.emoji || '🎁')}</span><p class="go-name">${esc(g.name)}</p>${mine && g.price ? `<p class="po-amount">¥${esc(yuan(g.price))}</p>` : ''}${m.text ? `<p class="po-wish">${esc(m.text)}</p>` : ''}<p class="po-state">${esc(state)}</p></div>
      ${!mine && waiting ? `<div class="actions">${btn('gift-accept', '收下', 'primary')}</div><div class="actions">${btn('gift-return', '退还', 'text-button')}</div>` : ''}`, {
      'gift-accept': async () => { d.close(); await api.takeSent(threadId, m.id, true); ctx.notify(`收下了「${g.name}」，在钱包的「收到的礼物」里`); },
      'gift-return': async () => { d.close(); await api.takeSent(threadId, m.id, false); }
    });
  }

  function openWallet() {
    const w = api.wallet(), kinds = api.shopCatalog().ledgerKinds;
    const d = sheet('钱包', `<div class="wallet-card"><small>零钱</small><strong>¥${esc(yuan(w.balance))}</strong><span>领到的红包、收下的转账存进来；发红包、转账、买装扮和礼物从这里出。</span></div>
      <div class="actions">${btn('wallet-shop', icon('shop') + '去商城', 'secondary')}</div>
      ${groupTitle('收到的礼物')}${w.received.length ? `<div class="gift-grid received">${w.received.map(r => `<div class="gift-item"><span class="gi-emoji" aria-hidden="true">${esc(r.emoji)}</span><strong>${esc(r.name)}</strong><small>${esc(r.from)} 送的</small></div>`).join('')}</div>` : '<p class="hint">还没有收到礼物。角色送的礼物，点开收下就会放在这里。</p>'}
      ${groupTitle('明细')}${w.ledger.length ? `<div class="group">${newest(w.ledger).slice(0, 5).map(e => ledgerRow(e, kinds)).join('')}${w.ledger.length > 5 ? `<button type="button" class="list-row" data-action="wallet-all"><span><strong>全部明细</strong><small>${w.ledger.length} 条，按月分开</small></span>${icon('next')}</button>` : ''}</div>` : '<p class="hint">还没有收支。</p>'}`, {
      'wallet-shop': () => { d.close(); openShop(); },
      'wallet-all': () => ledgerSheet(w.ledger, kinds)
    });
  }

  function ledgerSheet(ledger, kinds) {
    const months = [];
    for (const e of newest(ledger)) {
      const t = new Date(e.at || 0), key = `${t.getFullYear()}-${t.getMonth()}`;
      let m = months.at(-1);
      if (m?.key !== key) months.push(m = {key, title: t.getFullYear() === new Date().getFullYear() ? `${t.getMonth() + 1}月` : `${t.getFullYear()}年${t.getMonth() + 1}月`, list: [], inn: 0, out: 0});
      m.list.push(e); if (e.amount > 0) m.inn += e.amount; else m.out -= e.amount;
    }
    let shownCount = 0;
    const d = sheet('全部明细', '', {'ledger-more': () => draw()}, {over: true});
    function draw() {
      const next = [];
      for (let n = 0; shownCount < months.length && (n < 40 || !next.length); shownCount++) { next.push(months[shownCount]); n += months[shownCount].list.length; }
      d.body.querySelector('[data-action=ledger-more]')?.remove();
      d.body.insertAdjacentHTML('beforeend', next.map(m => `<div class="ledger-month"><h3>${esc(m.title)}</h3><small>收入 ¥${esc(yuan(m.inn))} · 支出 ¥${esc(yuan(m.out))}</small></div><div class="group">${m.list.map(e => ledgerRow(e, kinds)).join('')}</div>`).join('')
        + (shownCount < months.length ? btn('ledger-more', '看更早的', 'text-button') : ''));
    }
    draw();
  }

  function openShop(start = 'decor') {
    let tab = start;
    const d = sheet('商城', '', {
      'shop-tab': b => { tab = b.dataset.tab; draw(); },
      'shop-buy': async b => {
        if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = '再点一下买下'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = b.dataset.label; } }, 3000); return; }
        await api.buyDecoration(b.dataset.kind, b.dataset.key);
        ctx.notify('买下了，在「我」的个性装扮里换上');
        draw();
      },
      'shop-wear': async b => { api.saveChatOptions({profile: {[b.dataset.kind]: b.dataset.key}}); ctx.notify('换上了'); draw(); render(); },
      'gift-new': () => { d.close(); editGift(null); },
      'gift-edit': b => { d.close(); editGift(api.wallet().gifts.find(g => g.id === b.dataset.id)); },
      'gift-delete': async b => {
        if (!await ctx.confirm('删除这份自制礼物？', '礼物会从商城的自制礼物列表移除。', {over: true}) || !d.live) return;
        api.deleteGift(b.dataset.id); draw();
      }
    });
    function draw() {
      if (!d.live) return;
      const w = api.wallet(), c = api.shopCatalog(), p = profile();
      const decor = Object.entries(c.premium).map(([kind, items]) => groupTitle(c.kinds[kind]) + `<div class="shop-grid">${Object.entries(items).map(([key, [name, price]]) => {
        const owned = w.owned.includes(kind + ':' + key), wearing = p[kind] === key, label = `¥${price} 买下`;
        return `<div class="deco shop-deco premium" data-${kind}="${esc(key)}">${decoSample(kind, key)}<span>${esc(name)}</span>${owned ? (wearing ? '<small class="deco-price">使用中</small>' : btn('shop-wear', '换上', 'chip-button', `data-kind="${kind}" data-key="${esc(key)}"`)) : btn('shop-buy', label, 'chip-button', `data-kind="${kind}" data-key="${esc(key)}" data-label="${label}"${price > w.balance ? ' data-short' : ''}`)}</div>`;
      }).join('')}</div>`).join('');
      const gifts = `<div class="gift-grid">${c.gifts.map(g => `<div class="gift-item${g.own ? ' own' : ''}"><span class="gi-emoji" aria-hidden="true">${esc(g.emoji)}</span><strong>${esc(g.name)}</strong><small>¥${esc(yuan(g.price))}</small>${g.note ? `<small class="gi-note">${esc(g.note)}</small>` : ''}${g.own ? `<span class="gi-tools">${btn('gift-edit', '改', 'text-button', `data-id="${esc(g.id)}"`)}${btn('gift-delete', '删除', 'text-button', `data-id="${esc(g.id)}"`)}</span>` : ''}</div>`).join('')}</div>
        <div class="actions">${btn('gift-new', icon('add') + '自定义礼物', 'secondary')}</div><p class="hint">送礼物：在私聊里点「+」→「礼物」。</p>`;
      d.body.innerHTML = `<p class="wallet-line">${icon('wallet')}零钱 ¥${esc(yuan(w.balance))}</p><div class="segmented" style="margin:0 0 10px">${[['decor', '装扮'], ['gifts', '礼物']].map(([k, l]) => `<button data-action="shop-tab" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>${tab === 'gifts' ? gifts : decor}`;
    }
    draw();
  }

  function editGift(gift) {
    const g = gift || {name: '', emoji: '🎁', price: 20, note: ''};
    const d = sheet(gift ? '改礼物' : '自定义礼物', `${field('名字', input('gift-name', g.name, 'text', 'maxlength="20" placeholder="比如：手写贺卡、演唱会门票"'))}
      ${field('图标', input('gift-emoji', g.emoji, 'text', 'maxlength="4" placeholder="一个表情，比如 🎫"'))}
      ${field('价格（元）', input('gift-price', g.price, 'text', 'inputmode="decimal" maxlength="8"'))}
      ${field('说明', input('gift-note', g.note, 'text', 'maxlength="60" placeholder="可以不写"'))}
      <div class="actions">${btn('gift-save', '保存', 'primary')}</div>`, {
      'gift-save': async () => {
        const price = Number(value(d, 'gift-price').replace(/[¥￥,，\s元]/g, ''));
        if (!Number.isFinite(price) || price < 0 || price > 99999) throw Error('价格填 0 到 99999');
        api.saveGift({id: gift?.id, name: value(d, 'gift-name'), emoji: value(d, 'gift-emoji'), price, note: value(d, 'gift-note')});
        d.close();
        openShop('gifts');
      }
    });
  }

  function petsSheet() {
    const d = sheet('我的宠物', '', {
      'pet-adopt': () => adoptSheet(() => paint(), {over: true}),
      'pet-card': x => petCard(x.dataset.id, () => paint(), {over: true})
    });
    function paint() {
      if (!d.live) return;
      const p = pets();
      d.body.innerHTML = (p.list.length ? `<div class="group">${p.list.map(x => `<button type="button" class="list-row pet-row" data-action="pet-card" data-id="${esc(x.id)}">${petFace(x)}<span><strong>${esc(x.name)}</strong><small>${esc(PET_KINDS[x.kind].name)}</small></span>${icon('next')}</button>`).join('')}</div>`
        : '<p class="hint">领养一只，让它陪你聊天：走走停停、玩小球，还会跑去看新消息。</p>')
        + `<div class="actions">${p.list.length < PET_LIMITS.pets ? btn('pet-adopt', icon('add') + '领养', 'primary') : ''}</div>`
        + `<div class="group pad">${toggle('pets-show', '在聊天里出现', p.show !== false, '点一下、双击或在身上来回摸摸，会有不同反应；也可以拖起来放到气泡上。它们会自己玩、贴贴、一起打盹。关掉后暂时藏起来。')}</div>`;
    }
    paint();
    d.body.addEventListener('change', e => { if (e.target.dataset.field === 'pets-show') { api.saveChatOptions({pets: {...pets(), show: e.target.checked}}); paint(); } });
  }

  function adoptSheet(done = () => {}, {over = false} = {}) {
    let kind = 'cat';
    const d = sheet('领养', `<div class="pet-kinds" role="group" aria-label="领养哪一种">${Object.entries(PET_KINDS).map(([k, x]) => `<button type="button" class="pet-kind" data-pet-kind="${k}" aria-pressed="${k === kind}">${petFace({kind: k}, 56)}<span>${esc(x.name)}</span></button>`).join('')}</div>
      ${field('名字', input('pet-name', '', 'text', `maxlength="${PET_LIMITS.name}" placeholder="比如：团子"`))}<div class="actions">${btn('pet-adopt-go', '带回家', 'primary')}</div>`, {
      'pet-adopt-go': () => {
        const p = pets();
        if (p.list.length >= PET_LIMITS.pets) { ctx.notify(`最多养 ${PET_LIMITS.pets} 只`); return; }
        const pet = adoptPet(kind, value(d, 'pet-name'));
        api.saveChatOptions({pets: {...p, list: [...p.list, pet]}});
        d.close();
        ctx.notify(`${pet.name}到家了，去聊天里看看它`);
        done();
      }
    }, {over});
    d.body.addEventListener('click', e => {
      const x = e.target.closest('[data-pet-kind]');
      if (!x) return;
      kind = x.dataset.petKind;
      for (const y of d.body.querySelectorAll('[data-pet-kind]')) y.setAttribute('aria-pressed', String(y === x));
    });
  }

  function petCard(id, done = () => {}, {over = false} = {}) {
    const find = () => pets().list.find(x => x.id === id);
    if (!find()) return;
    const d = sheet(find().name, '', {
      'pet-rename': () => {
        const r = sheet('改名字', `${field('名字', input('pet-rename', find()?.name || '', 'text', `maxlength="${PET_LIMITS.name}"`))}<div class="actions">${btn('pet-rename-go', '保存', 'primary')}</div>`, {
          'pet-rename-go': () => { const name = value(r, 'pet-rename'), p = pets(); if (!name) return; api.saveChatOptions({pets: {...p, list: p.list.map(y => y.id === id ? {...y, name} : y)}}); r.close(); paint(); done(); }
        }, {over: true});
      },
      'pet-release': async () => {
        const pet = find();
        if (!pet || !await ctx.confirm(`把${pet.name}送养？`, '送走就回不来了。')) return;
        const p = pets();
        api.saveChatOptions({pets: {...p, list: p.list.filter(y => y.id !== id)}});
        d.close(); done();
      }
    }, {over});
    function paint() {
      const pet = find();
      if (!d.live || !pet) return;
      d.overlay.querySelector('.sheet-header h2').textContent = pet.name;
      d.body.innerHTML = `<div class="pet-card">${petFace(pet, 80)}<p><strong>${esc(PET_KINDS[pet.kind].name)}</strong></p><p class="hint">点点、摸摸，或者拖起来玩。长按可以打开这张卡片。</p></div>`
        + `<div class="actions">${btn('pet-rename', icon('edit') + '改名字', 'secondary')}${btn('pet-release', '送养', 'danger')}</div>`;
    }
    paint();
  }

  return {openPacket, openTransfer, sendGift, openGift, openWallet, ledgerSheet, openShop, editGift, personLookSheet, pickPersonPhoto, petsSheet, adoptSheet, petCard};
}

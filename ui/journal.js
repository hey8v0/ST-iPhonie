// Journal (手账) — Ground-Up Portrait JRPG Game Menu & Character Showcase UI.
// Breaks out of generic stacked card lists into a true RPG HUD:
//   01 营地 (Camp HUD: standing featured character + Hero stats + battle deltas + quest tracker + 2x2 RPG command menu)
//   02 人物 (Party Showcase: character standing on the left + affinity, wear, held items & dossier right beside them + Star Orbit Graph)
//   03 背包 (Inventory: Relic Inspect Pedestal + 4-column RPG Item Grid with empty slot padding + Photo/Draw binding)
//   04 星图 (World: RPG Quest Bounty Board + Vertical Waypoint Fast-Travel Map)

import { createView, esc, btn, field, input, select, textArea, heading, empty, help, avatar } from './common.js';
import { icon, spark } from './icons.js';
import { currentDm } from '../core/chat-windows.js';
import { buildBondGraph } from '../core/journal/bond-graph.js';
import { pickReplacement } from './replacement-album.js';
import { objectURLs } from './object-urls.js';
import { createJournalCalendarController } from './journal-calendar.js';

const openJournalDraw = (ctx, opts) => import('./journal-draw.js').then(({ openJournalDrawDialog }) => openJournalDrawDialog(ctx, opts));

const PORTRAIT_KEY = 'st-iphonie-journal-portrait';
const HERO_LOOKS_KEY = 'st-iphonie-journal-hero-looks';
const HERO_RECENT_LIMIT = 8;
const HERO_CHATS_LIMIT = 60;
const HELP = '手账是面向游玩的 RPG 随身游戏面板，自动融合四个数据源：\n'
  + '1. 酒馆 MVU / 楼层变量（自动算本楼 +N/-N 变动与新增物品）；\n'
  + '2. 最新楼层的常见状态栏与角色/立绘/衣柜「正在穿」；\n'
  + '3. 开启「剧情 App」时自动合并本聊天的事实卡与人物关系网；\n'
  + '4. 不用剧情 App 或用第三方记忆插件也能顺畅使用：可随时点右上角「⋯ → 从最近正文更新手账」按需整理，或手动记一笔，绝不向正文注入记忆摘要。\n\n'
  + '点背包里的「出示/使用」、路标里的「前往」或委托里的「推进」，会把行动挂起并在下一次真正发送正文时一次性带入，发完自动清空；打开「手机聊天参考手账状态」后，聊天里的角色也能同步感知当前时间、地点与好感。';

const SOURCE_LABELS = { mvu: 'MVU', status: '状态栏', story: '剧情', manual: '手账', extract: '整理', card: '角色卡', role: '角色' };
const QUEST_STATUS_LABELS = { active: '进行中', done: '已了结', failed: '已失效' };
const ACTION_PREFIX = { item: '出示/使用', place: '前往', quest: '推进', calendar: '事件', plotline: '暗线', invite: '赴约', timeskip: '时间' };
const STAGE_ORBIT_SVG = `<svg class="jn-stage-orbit" viewBox="0 0 220 220" fill="none" aria-hidden="true">
  <circle cx="110" cy="110" r="88" stroke="currentColor" stroke-width="1" stroke-dasharray="4 6" opacity=".45"/>
  <circle cx="110" cy="110" r="62" stroke="currentColor" stroke-width="1" opacity=".28"/>
  <path d="M110 12 L116 24 L110 30 L104 24 Z M110 190 L116 196 L110 208 L104 196 Z M12 110 L24 104 L30 110 L24 116 Z M190 110 L196 104 L208 110 L196 116 Z" fill="currentColor" opacity=".32"/>
</svg>`;

function meterPercent(m) {
  const min = Number.isFinite(m.min) ? m.min : 0;
  const max = Number.isFinite(m.max) && m.max > min ? m.max : 100;
  return Math.max(0, Math.min(100, Math.round(((m.value - min) / (max - min)) * 100)));
}

function itemGlyph(name = '', desc = '') {
  const s = `${name} ${desc}`;
  if (/钥匙|门卡|通行证|令牌|key|card|pass/i.test(s)) return 'key';
  if (/信|纸条|明信片|密函|手令|letter|mail|note/i.test(s)) return 'mail';
  if (/药|剂|瓶|魔药|香|酒|茶|potion|vial|elixir/i.test(s)) return 'vial';
  if (/书|日记|笔记|典籍|卷轴|手册|地图|book|diary|map/i.test(s)) return 'book';
  if (/钱|币|金|银|钻|宝石|支票|卡|coin|gold|wallet/i.test(s)) return 'wallet';
  if (/衣|裙|披风|外套|鞋|帽|围巾|dress|coat|cloak/i.test(s)) return 'hanger';
  if (/礼|盒|花|戒|链|坠|饰|环|gift|ring|necklace/i.test(s)) return 'gift';
  if (/相机|照片|画|图|photo|camera/i.test(s)) return 'image';
  if (/手机|通讯|电话|phone/i.test(s)) return 'phone';
  return 'bag';
}

export function journalApp(ctx) {
  const { api, win } = ctx;
  const v = createView(ctx, 'journal');

  let snap = null;
  let tab = 'overview'; // 'overview' | 'bonds' | 'bag' | 'world'
  let bondsView = 'deck'; // 'deck' | 'graph'
  let graphFocus = 'me';
  let worldSub = 'quests'; // 'quests' | 'places'
  let activeCharId = ''; // selected character standing in the Party showcase
  let detailCharId = ''; // focused deep-dossier subpage
  let selectedItemId = '';
  let lastChatKey = '';
  let bagFilter = 'all';
  let query = '';
  let loading = false;
  let loadEpoch = 0;
  const itemUrls = objectURLs(win, { max: 80 });

  const scopedKey = base => {
    const sc = String(api.getState?.()?.scope || '').trim();
    return sc ? `${base}:${sc}` : base;
  };
  const readPortraitMode = () => {
    try {
      const k = scopedKey(PORTRAIT_KEY);
      const val = win.localStorage.getItem(k) ?? (k !== PORTRAIT_KEY ? win.localStorage.getItem(PORTRAIT_KEY) : null);
      return val === 'avatar' ? 'avatar' : 'sprite';
    } catch { return 'sprite'; }
  };
  let portraitMode = readPortraitMode();
  const setPortraitMode = mode => {
    portraitMode = mode === 'avatar' ? 'avatar' : 'sprite';
    try { win.localStorage.setItem(scopedKey(PORTRAIT_KEY), portraitMode); } catch { /* ignore */ }
  };

  const normalizeLook = raw => {
    if (!raw || typeof raw !== 'object') return null;
    const kind = raw.kind === 'photo' || raw.kind === 'url' || raw.kind === 'avatar' ? raw.kind : '';
    const value = String(raw.value || '').trim();
    if (!kind || (kind !== 'avatar' && !value)) return null;
    return { kind, value, label: String(raw.label || '').slice(0, 32), at: Number(raw.at) || 0 };
  };
  const readHeroLooks = () => {
    try {
      const k = scopedKey(HERO_LOOKS_KEY);
      const raw = win.localStorage.getItem(k) ?? (k !== HERO_LOOKS_KEY ? win.localStorage.getItem(HERO_LOOKS_KEY) : null);
      const parsed = JSON.parse(raw || '{}');
      const byChat = {};
      if (parsed?.byChat && typeof parsed.byChat === 'object') {
        for (const [ck, val] of Object.entries(parsed.byChat)) {
          const clean = normalizeLook(val);
          if (ck && clean) byChat[ck] = clean;
        }
      }
      const recent = Array.isArray(parsed?.recent)
        ? parsed.recent.map(normalizeLook).filter(x => x && x.kind !== 'avatar').slice(0, HERO_RECENT_LIMIT)
        : [];
      return { default: normalizeLook(parsed?.default), byChat, recent };
    } catch {
      return { default: null, byChat: {}, recent: [] };
    }
  };
  const saveHeroLooks = state => {
    const entries = Object.entries(state.byChat || {});
    if (entries.length > HERO_CHATS_LIMIT) {
      entries.sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0));
      state.byChat = Object.fromEntries(entries.slice(0, HERO_CHATS_LIMIT));
    }
    state.recent = (state.recent || []).filter(x => x && x.kind !== 'avatar').slice(0, HERO_RECENT_LIMIT);
    try { win.localStorage.setItem(scopedKey(HERO_LOOKS_KEY), JSON.stringify(state)); } catch { /* ignore */ }
  };
  const activeChatKey = () => String(snap?.chatKey || lastChatKey || '').trim();
  const lookUrlOf = entry => {
    if (!entry) return '';
    if (entry.kind === 'url') return entry.value;
    if (entry.kind === 'photo') return itemUrls.get(entry.value) || '';
    return '';
  };
  const resolveHeroLook = () => {
    const looks = readHeroLooks();
    const ck = activeChatKey();
    const chatEntry = ck ? looks.byChat[ck] || null : null;
    if (chatEntry) {
      return { entry: chatEntry, source: 'chat', url: lookUrlOf(chatEntry), hasChatOverride: true, looks };
    }
    const vnSprite = portraitMode === 'sprite' ? String(snap?.hero?.sprite || '').trim() : '';
    if (vnSprite) {
      return { entry: { kind: 'url', value: vnSprite, label: '视觉小说立绘', at: 0 }, source: 'vn', url: vnSprite, hasChatOverride: false, looks };
    }
    if (looks.default) {
      return { entry: looks.default, source: 'default', url: lookUrlOf(looks.default), hasChatOverride: false, looks };
    }
    return { entry: null, source: 'avatar', url: '', hasChatOverride: false, looks };
  };
  const applyHeroLook = (entry, scope = 'chat') => {
    const looks = readHeroLooks();
    const ck = activeChatKey();
    const clean = entry ? normalizeLook({ ...entry, at: Date.now() }) : null;
    if (scope === 'global' || !ck) {
      looks.default = clean;
      if (ck && looks.byChat[ck]) delete looks.byChat[ck];
    } else if (clean) {
      looks.byChat[ck] = clean;
    } else {
      delete looks.byChat[ck];
    }
    if (clean && clean.kind !== 'avatar') {
      const sig = `${clean.kind}:${clean.value}`;
      looks.recent = [clean, ...looks.recent.filter(r => `${r.kind}:${r.value}` !== sig)].slice(0, HERO_RECENT_LIMIT);
    }
    saveHeroLooks(looks);
    hydrateItemPhotos();
    render();
  };

  v.pagePath = () => detailCharId ? ['char', detailCharId] : [];
  v.back = () => {
    if (!detailCharId) return false;
    detailCharId = '';
    render();
    return true;
  };

  const pendingAction = (kind, label) => {
    const id = `${kind}:${String(label || '').trim().toLowerCase()}`;
    return (snap?.pendingActions || []).find(a => a.id === id) || null;
  };

  const calCtrl = createJournalCalendarController({
    ctx,
    api,
    getSnap: () => snap,
    setSnap: next => { snap = next; },
    render: () => render(),
    pendingAction,
    setPendingActions: next => { if (snap) snap = { ...snap, pendingActions: next }; },
  });

  /** Picks the active standing character (currently selected in this chat, else highest-ranked character). */
  function pickActiveChar(list = snap?.characters || []) {
    if (!list.length) return null;
    const hit = list.find(c => c.id === activeCharId);
    if (hit) return hit;
    const best = list[0];
    activeCharId = best.id;
    return best;
  }

  /** Items held by or linked to a character, for the side-by-side RPG character showcase. */
  function charItemsFor(c) {
    if (!c) return [];
    const allItems = snap?.items || [];
    const linkedIds = new Set((c.relations || []).filter(r => r.targetKind === 'item').map(r => r.targetId || r.target));
    const owned = allItems.filter(it => it.owner === c.name);
    const linked = allItems.filter(it => it.owner !== c.name && (linkedIds.has(it.id) || linkedIds.has(it.name)));
    return [...owned, ...linked];
  }

  async function hydrateItemPhotos() {
    const looks = readHeroLooks();
    const ck = activeChatKey();
    const heroPhotoIds = [
      looks.default,
      ck ? looks.byChat[ck] : null,
      ...(looks.recent || []),
    ].filter(x => x?.kind === 'photo' && x.value).map(x => x.value);
    const ids = [...new Set([
      ...(snap?.items || []).map(it => it.photoId).filter(Boolean),
      ...(snap?.characters || []).map(c => c.customPhotoId).filter(Boolean),
      ...heroPhotoIds,
    ])];
    let changed = false;
    for (const pid of ids) {
      if (itemUrls.has(pid)) continue;
      try {
        const photo = await api.getPhoto?.(pid);
        if (v.disposed) return;
        if (photo?.blob) {
          itemUrls.put(pid, photo.blob);
          changed = true;
        }
      } catch { /* ignore missing photo */ }
    }
    if (changed && !v.disposed && (tab === 'overview' || tab === 'bag' || tab === 'bonds' || detailCharId)) render();
  }

  async function load() {
    const ticket = ++loadEpoch;
    loading = true;
    try {
      const next = await api.journalSnapshot?.();
      if (v.disposed || ticket !== loadEpoch) return;
      const nextChatKey = String(next?.chatKey || '');
      if (nextChatKey && lastChatKey && nextChatKey !== lastChatKey) {
        activeCharId = '';
        detailCharId = '';
        graphFocus = 'me';
        selectedItemId = '';
        query = '';
        itemUrls.clear();
      }
      if (nextChatKey) lastChatKey = nextChatKey;
      snap = next || null;
      hydrateItemPhotos();
    } catch (error) {
      if (v.disposed || ticket !== loadEpoch) return;
      ctx.notify(error?.message || '读取手账失败', { error: true });
    } finally {
      if (ticket === loadEpoch) loading = false;
      if (!v.disposed) render();
    }
  }

  function gaugeHTML(m, mini = false) {
    const pct = meterPercent(m);
    const diff = m.delta !== null && m.delta !== undefined && m.delta !== 0
      ? `<span class="jn-meter-diff${m.delta < 0 ? ' down' : ''}">${m.delta > 0 ? `+${m.delta}` : m.delta}</span>`
      : '';
    return `<div class="jn-meter${mini ? ' mini' : ''}">
      <div class="jn-meter-top"><span class="jn-meter-label">${esc(m.label)}</span><span class="jn-meter-val">${esc(m.display)}${diff}</span></div>
      <div class="jn-gauge" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div class="jn-gauge-fill" style="width:${pct}%"></div></div>
      ${!mini && m.note ? `<div class="jn-meter-note">${esc(m.note)}</div>` : ''}
    </div>`;
  }

  function pendingBannerHTML() {
    const list = snap?.pendingActions || [];
    if (!list.length) return '';
    return `<div class="jn-pending" role="region" aria-label="下一轮待带入行动">
      <div class="jn-pending-head">
        <span class="jn-pending-title">${icon('flag')}下一轮指令队列（${list.length}）</span>
        ${btn('clear-actions', '清空', 'text-button')}
      </div>
      <div class="jn-pending-chips">${list.map(a => `<button type="button" class="jn-pending-chip" data-action="remove-action" data-kind="${esc(a.kind)}" data-label="${esc(a.label)}" aria-label="取消 ${esc(a.label)}"><span>${esc(ACTION_PREFIX[a.kind] || '')}「${esc(a.label)}」${a.note ? ' · ' + esc(a.note) : ''}</span>${icon('close')}</button>`).join('')}</div>
      <div class="jn-pending-hint">下一次在酒馆发送正文时自动一次性带入，发完清空；点单条可取消。</div>
    </div>`;
  }

  function topHudHTML() {
    const w = snap?.world || {};
    const actNum = snap?.totalFloors ? `ACT ${String(snap.totalFloors).padStart(2, '0')}` : 'RPG HUD';
    const chapter = w.chapter || (snap?.totalFloors ? `第 ${snap.totalFloors} 幕` : '冒险手账');
    const loc = w.location || '尚未标定地点';
    const metaParts = [w.time, w.weather].filter(Boolean).join(' · ');
    const calShort = snap?.calendar?.shortDate || '日历';
    return `<div class="jn-hud-bar" role="region" aria-label="当前场景坐标">
      <div class="jn-hud-brand">
        <span class="jn-hud-act">${esc(actNum)}</span>
        <div class="jn-hud-loc">
          <span class="jn-hud-chapter">${esc(chapter)}</span>
          <strong>${icon('pin')}<span>${esc(loc)}</span>${metaParts ? `<em>${esc(metaParts)}</em>` : ''}</strong>
        </div>
      </div>
      ${!(tab === 'world' && worldSub === 'calendar') ? `<button type="button" class="jn-hud-cal-btn" data-action="go-calendar" aria-label="打开剧情日历">${icon('calendar')}<span>${esc(calShort)}</span></button>` : ''}
    </div>`;
  }

  /* ---------- Screen 1: JRPG Camp Main Interface (总览) ---------- */
  function overviewHTML() {
    const s = snap;
    if (!s) return empty(loading ? '正在载入冒险面板…' : '暂时无法读取当前聊天', '', 'book');
    const w = s.world || {}, h = s.hero || {};
    const chars = s.characters || [];
    const lead = pickActiveChar(chars);
    const activeQuests = (s.quests || []).filter(q => q.status === 'active');
    const items = s.items || [];
    const places = s.places || [];
    const heroLook = resolveHeroLook();
    const hasHeroImg = !!heroLook.url;
    const heroLookCaption = heroLook.source === 'chat' && hasHeroImg
      ? '本聊天立绘'
      : heroLook.source === 'vn'
      ? '视觉小说立绘'
      : heroLook.source === 'default' && hasHeroImg
      ? '全局默认立绘'
      : '主角';

    // Left standing figure in the Camp Hero Stage — Protagonist (User)
    const standee = `<button type="button" class="jn-camp-figure is-hero-stage${hasHeroImg ? ' has-sprite' : ''}" data-action="hero-look" aria-label="设置主角立绘 · ${esc(h.name || '我')}">
      ${STAGE_ORBIT_SVG}
      <span class="jn-hero-edit-tag" aria-hidden="true">${icon('image')}<span>${hasHeroImg ? '换形象' : '设立绘'}</span></span>
      ${hasHeroImg
        ? `<img class="jn-camp-sprite" src="${esc(heroLook.url)}" alt="${esc(h.name || '主角')} 立绘" draggable="false">`
        : `<span class="jn-camp-standee">${avatar(h.name || '我', 'none', 68, 'me')}</span>`}
      <span class="jn-camp-plate">
        <strong>${esc(h.name || '冒险者')}</strong>
        <small>${esc(heroLookCaption)}</small>
      </span>
    </button>`;

    const cleanExtras = (w.extras || []).filter(e => e?.value && String(e.value).length <= 28);
    const myBagCount = items.filter(it => it.owner === 'me').length;
    const fallbackHeroChips = (!h.meters?.length && !h.stats?.length && !h.tags?.length && !h.wear && !cleanExtras.length && s.hasContent)
      ? `<div class="jn-camp-stats">
          <div class="jn-stat-chip"><small>随身行囊</small><b>${myBagCount} 件</b></div>
          <div class="jn-stat-chip"><small>当前事项</small><b>${activeQuests.length} 项</b></div>
        </div>`
      : '';
    // Hero RPG Stage (Side-by-Side: Left Character Standee + Right Protagonist HUD)
    const campStage = `<section class="jn-camp-stage jn-scene">${spark()}
      <div class="jn-camp-split">
        ${standee}
        <div class="jn-camp-hud">
          <div class="jn-camp-hero-head">
            <span class="jn-tag-diamond"><i></i>PLAYER</span>
            <strong>${esc(h.name || '我')}</strong>
          </div>
          ${h.meters?.length ? `<div class="jn-meters">${h.meters.slice(0, 3).map(m => gaugeHTML(m, true)).join('')}</div>` : ''}
          ${h.stats?.length ? `<div class="jn-camp-stats${h.stats.length === 1 ? ' is-single' : ''}">${h.stats.slice(0, 4).map(st => `<div class="jn-stat-chip"><small>${esc(st.label)}</small><b>${esc(st.value)}</b></div>`).join('')}</div>` : ''}
          ${h.tags?.length ? `<div class="jn-camp-extras">${h.tags.slice(0, 2).map(t => `<span class="jn-pill">${esc(t)}</span>`).join('')}</div>` : ''}
          ${h.wear ? `<button type="button" class="jn-camp-wear" data-action="open-wardrobe">${icon('hanger')}<span>${esc(h.wear)}</span>${icon('next')}</button>` : ''}
          ${cleanExtras.length ? `<div class="jn-camp-extras">${cleanExtras.slice(0, 2).map(e => `<span class="jn-pill">${esc(e.label)}：${esc(e.value)}</span>`).join('')}</div>` : ''}
          ${fallbackHeroChips}
        </div>
      </div>
      <div class="jn-camp-foot">
        ${lead ? `<button type="button" class="jn-pill accent jn-camp-lead-pill" data-action="go-party" data-id="${esc(lead.id)}">${icon('person')}同行 · ${esc(lead.name)}${lead.primaryMeter ? ` · ${esc(String(lead.primaryMeter.value))}` : ''}</button>` : ''}
        ${s.sources?.length ? s.sources.map(src => `<span class="jn-pill accent">${esc(src.label)}</span>`).join('') : '<span class="jn-pill">等待 MVU / 剧情同步</span>'}
        ${s.chatSync ? '<span class="jn-pill">聊天感知 · ON</span>' : ''}
        ${s.extracting ? '<span class="jn-pill solid">正在整理…</span>' : ''}
      </div>
    </section>`;

    if (!s.hasContent && !(h.meters?.length || h.stats?.length || h.wear || chars.length)) {
      return campStage + empty(
        '这一页冒险手账还是空白的',
        '玩带 MVU 变量的卡或开启「剧情 App」会自动填满；如果你用其他记忆插件，可以直接点下方按需整理最近正文，或手动记一笔。',
        'book',
      ) + `<div class="jn-empty-acts">
        ${btn('extract', icon('wand') + (s.extracting ? '整理中…' : '从最近正文更新手账'), 'primary', s.extracting ? 'disabled' : '')}
        ${btn('add-manual', icon('plus') + '手动记一笔', 'secondary')}
        ${btn('open-story', '去剧情 App', 'text-button')}
      </div>`;
    }

    // Tactical Floor Delta Strip
    const deltaBar = s.deltas?.length ? `<section class="jn-battle-log" aria-label="本幕变动">
      <span class="jn-log-tag">LOG</span>
      <div class="jn-deltas">${s.deltas.map(d => `<span class="jn-delta${d.diff > 0 ? ' up' : d.diff < 0 ? ' down' : d.kind === 'added' ? ' up' : ''}">${esc(d.text)}</span>`).join('')}</div>
    </section>` : '';

    // Active Objective Tracker (like an RPG screen objective HUD)
    const topQuest = activeQuests[0];
    const questHud = topQuest ? `<button type="button" class="jn-quest-tracker" data-action="go-quests">
      <span class="jn-quest-beacon" aria-hidden="true"></span>
      <div class="jn-quest-tracker-body">
        <span class="jn-quest-tracker-eyebrow">MAIN OBJECTIVE${topQuest.deadline ? ` · ${esc(topQuest.deadline)}` : ''}</span>
        <strong>${esc(topQuest.name)}</strong>
        ${topQuest.description ? `<small>${esc(topQuest.description)}</small>` : ''}
      </div>
      <span class="jn-quest-tracker-count">${activeQuests.length > 1 ? `+${activeQuests.length - 1}` : icon('next')}</span>
    </button>` : '';

    // 2x2 JRPG Command Menu Grid
    const cmdGrid = `<div class="jn-cmd-grid" role="navigation" aria-label="RPG 菜单入口">
      <button type="button" class="jn-cmd-tile" data-action="tab" data-tab="bonds">
        <span class="jn-cmd-num">01 · PARTY</span>
        <span class="jn-cmd-icon">${icon('heart')}</span>
        <strong>人物立绘</strong>
        <small>${chars.length} 位同伴 · 立绘与档案</small>
      </button>
      <button type="button" class="jn-cmd-tile" data-action="tab" data-tab="bag">
        <span class="jn-cmd-num">02 · BAG</span>
        <span class="jn-cmd-icon">${icon('bag')}</span>
        <strong>格子背包</strong>
        <small>${items.length} 件道具 · 检视与出示</small>
      </button>
      <button type="button" class="jn-cmd-tile" data-action="go-quests">
        <span class="jn-cmd-num">03 · QUEST</span>
        <span class="jn-cmd-icon">${icon('flag')}</span>
        <strong>委托悬赏</strong>
        <small>${activeQuests.length} 条进行中</small>
      </button>
      <button type="button" class="jn-cmd-tile" data-action="go-places">
        <span class="jn-cmd-num">04 · MAP</span>
        <span class="jn-cmd-icon">${icon('compass')}</span>
        <strong>探索路标</strong>
        <small>${places.length} 处坐标点亮</small>
      </button>
    </div>`;

    const rawFold = s.otherGroups?.length ? `<details class="jn-raw-fold" data-group="mvu-raw">
      <summary><span>其他 MVU 状态变量（${s.otherGroups.length} 组）</span>${icon('down')}</summary>
      <div class="jn-raw-body">${s.otherGroups.map(g => `<div class="jn-raw-group"><h4>${esc(g.title)}</h4>${g.entries.map(e => `<div class="jn-raw-row"><span>${esc(e.key)}</span><span>${esc(e.value)}${e.delta ? ` (${e.delta > 0 ? '+' + e.delta : e.delta})` : ''}</span></div>`).join('')}</div>`).join('')}</div>
    </details>` : '';

    return campStage + deltaBar + questHud + cmdGrid + rawFold;
  }

  /* ---------- Interactive Star-Orbit Bond Graph ---------- */
  function bondGraphHTML() {
    const g = buildBondGraph(snap, graphFocus);
    const cx = 160, cy = 135, radius = 92;
    const n = g.nodes.length;
    const placed = g.nodes.map((node, i) => {
      const angle = (-Math.PI / 2) + (i * 2 * Math.PI) / Math.max(1, n);
      return { ...node, x: Math.round(cx + Math.cos(angle) * radius), y: Math.round(cy + Math.sin(angle) * radius), rel: g.edges[i]?.rel || '' };
    });
    const svg = `<svg class="jn-graph-svg" viewBox="0 0 320 270" role="img" aria-label="星轨羁绊关系图">
      <circle class="jn-graph-orbit" cx="${cx}" cy="${cy}" r="52"/>
      <circle class="jn-graph-orbit" cx="${cx}" cy="${cy}" r="${radius}"/>
      ${placed.map(p => {
        const mx = Math.round((cx + p.x) / 2), my = Math.round((cy + p.y) / 2);
        const w = Math.min(72, Math.max(30, p.rel.length * 10 + 12));
        return `<line class="jn-graph-edge" x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}"/>
          ${p.rel ? `<rect class="jn-graph-rel-bg" x="${mx - w / 2}" y="${my - 9}" width="${w}" height="18" rx="9"/><text class="jn-graph-rel-text" x="${mx}" y="${my}">${esc(p.rel.slice(0, 6))}</text>` : ''}`;
      }).join('')}
      <g class="jn-graph-node is-center" data-action="graph-center" data-kind="${esc(g.center.kind)}" data-id="${esc(g.center.id)}">
        <circle class="jn-graph-circle" cx="${cx}" cy="${cy}" r="28"/>
        <text class="jn-graph-label" x="${cx}" y="${cy}">${esc(g.center.label.slice(0, 4))}</text>
      </g>
      ${placed.map(p => `<g class="jn-graph-node kind-${esc(p.kind)}" data-action="graph-node" data-kind="${esc(p.kind)}" data-id="${esc(p.id)}" data-label="${esc(p.label)}">
        <circle class="jn-graph-circle" cx="${p.x}" cy="${p.y}" r="22"/>
        <text class="jn-graph-label" x="${p.x}" y="${p.y}">${esc(p.label.slice(0, 4))}</text>
        ${p.sub ? `<text class="jn-graph-sub" x="${p.x}" y="${p.y + 32}">${esc(p.sub.slice(0, 10))}</text>` : ''}
      </g>`).join('')}
    </svg>`;

    const focusChips = `<div class="jn-graph-focus-bar">
      <button type="button" class="jn-chip" data-action="graph-focus" data-id="me" aria-pressed="${graphFocus === 'me'}">${esc(snap?.userName || '我')}</button>
      ${(snap?.characters || []).slice(0, 6).map(c => `<button type="button" class="jn-chip" data-action="graph-focus" data-id="${esc(c.id)}" aria-pressed="${graphFocus === c.id}">${esc(c.name)}</button>`).join('')}
    </div>`;

    return `<section class="jn-constellation">
      ${svg}
      ${focusChips}
      <p class="jn-pending-hint" style="text-align:center;margin:0">点人物节点切换星轨中心，再点中心进入人物台；点道具或地点节点直达对应界面。</p>
    </section>`;
  }

  /* ---------- Shared Side-by-Side JRPG Character Stage (Left Sprite + Right Stats/Intro/Held Items) ---------- */
  function characterStageHTML(c, { isSubpage = false } = {}) {
    const customCharUrl = c.customPhotoId ? (itemUrls.get(c.customPhotoId) || '') : '';
    const effectiveSprite = customCharUrl || c.sprite;
    const showSprite = portraitMode === 'sprite' && !!effectiveSprite;
    const heldItems = charItemsFor(c);
    const orderedKeys = ['处境', '目标', '认知', '态度', '性格', '偏好', '持有', '外貌', '备注', '手账备注'];
    const factEntries = [];
    if (c.situation && !c.facts?.['处境']) factEntries.push(['处境', c.situation]);
    for (const k of orderedKeys) if (c.facts?.[k]) factEntries.push([k, c.facts[k]]);
    for (const [k, val] of Object.entries(c.facts || {})) if (val && !orderedKeys.includes(k)) factEntries.push([k, val]);

    const heldGrid = heldItems.length
      ? `<div class="jn-char-bag-grid">${heldItems.slice(0, 4).map(it => {
          const url = it.photoId ? itemUrls.get(it.photoId) : '';
          return `<button type="button" class="jn-mini-slot" data-action="jump-item" data-id="${esc(it.id)}" title="${esc(it.name)}">
            <span class="jn-mini-slot-art">${url ? `<img src="${esc(url)}" alt="">` : icon(itemGlyph(it.name, it.description))}</span>
            ${it.count > 1 ? `<em class="jn-mini-qty">×${it.count}</em>` : ''}
            <span class="jn-mini-name">${esc(it.name)}</span>
          </button>`;
        }).join('')}</div>`
      : `<button type="button" class="jn-mini-empty" data-action="add-item-for" data-owner="${esc(c.name)}">${icon('plus')}<span>给 ${esc(c.name)} 记一件持有物</span></button>`;

    const hasMetaPills = !!(c.mood || c.location || c.tags?.length);
    const hasVitalStats = !!(c.meters?.length || c.stats?.length);
    const profileBriefs = [];
    if (!hasVitalStats) {
      const seenBrief = new Set();
      const pushBrief = (label, text) => {
        const clean = String(text || '').trim();
        if (!clean || seenBrief.has(clean)) return;
        seenBrief.add(clean);
        profileBriefs.push({ label, text: clean });
      };
      if (c.relation) pushBrief('关系', c.relation);
      if (c.facts?.['处境'] || c.situation) pushBrief('处境', c.facts?.['处境'] || c.situation);
      if (c.facts?.['态度']) pushBrief('态度', c.facts['态度']);
      if (c.facts?.['目标']) pushBrief('目标', c.facts['目标']);
      if (c.facts?.['性格'] || c.facts?.['手账备注'] || c.facts?.['备注'] || c.persona) {
        pushBrief('印象', c.facts?.['性格'] || c.facts?.['手账备注'] || c.facts?.['备注'] || c.persona);
      }
      for (const [k, val] of factEntries) {
        if (profileBriefs.length >= 3) break;
        if (k === '认知') continue;
        pushBrief(k, val);
      }
    }
    const briefLimit = (hasMetaPills || c.wear) ? 2 : 3;
    const shownBriefs = profileBriefs.slice(0, briefLimit);
    const profileFillHTML = !hasVitalStats
      ? (shownBriefs.length
        ? `<div class="jn-profile-cards${shownBriefs.length === 1 ? ' is-single' : ''}">${shownBriefs.map(b => `<div class="jn-profile-card"><small>${esc(b.label)}</small><p>${esc(b.text)}</p></div>`).join('')}</div>`
        : (!hasMetaPills && !c.wear
          ? `<div class="jn-profile-empty">
              <p>暂无状态与印象记录</p>
              <div class="jn-profile-empty-acts">
                <button type="button" class="jn-act-btn" data-action="edit-char-note" data-name="${esc(c.name)}">${icon('edit')}记印象</button>
                <button type="button" class="jn-act-btn" data-action="extract">${icon('wand')}整理</button>
              </div>
            </div>`
          : ''))
      : '';

    // Left standing portrait + Right specs & held items
    const stageCard = `<section class="jn-rpg-stage jn-bond-card${showSprite ? ' has-sprite' : ''}">${spark()}
      <div class="jn-rpg-left${showSprite ? ' jn-portrait' : ''}">
        ${STAGE_ORBIT_SVG}
        ${isSubpage ? `<button type="button" class="jn-char-draw-tag" data-action="draw-char" data-name="${esc(c.name)}" aria-label="一键画 ${esc(c.name)} 立绘">${icon('paint')}<span>${showSprite ? '换立绘' : '画立绘'}</span></button>` : ''}
        ${showSprite
          ? `<button type="button" class="jn-standing-btn" data-action="preview-sprite" data-url="${esc(effectiveSprite)}" data-name="${esc(c.name)}" aria-label="放大查看 ${esc(c.name)} 立绘"><img src="${esc(effectiveSprite)}" alt="${esc(c.name)} 立绘" draggable="false"></button>`
          : `<div class="jn-standee-avatar">${avatar(c.name, c.engine || 'none', 72)}</div>`}
        <div class="jn-standing-plate">
          <div class="jn-standing-name"><strong>${esc(c.name)}</strong>${c.present ? '<i class="jn-present-dot" aria-label="当前在场"></i>' : ''}</div>
          ${c.relation ? `<span class="jn-standing-role">${esc(c.relation)}</span>` : ''}
        </div>
      </div>
      <div class="jn-rpg-right">
        <div class="jn-rpg-head-row">
          <span class="jn-tag-diamond"><i></i>PROFILE</span>
          <div class="jn-rpg-head-acts">
            ${!isSubpage ? `<button type="button" class="jn-expand-btn" data-action="open-char" data-id="${esc(c.id)}">全屏志${icon('next')}</button>` : ''}
            <button type="button" class="jn-expand-btn jn-hide-char-btn" data-action="hide-char" data-name="${esc(c.name)}" title="移出手账" aria-label="将 ${esc(c.name)} 移出手账">${icon('eyeClosed')}${isSubpage ? '<span>移出手账</span>' : ''}</button>
          </div>
        </div>
        ${c.meters?.length ? `<div class="jn-meters">${c.meters.slice(0, 2).map(m => gaugeHTML(m, false)).join('')}</div>` : ''}
        ${hasMetaPills ? `<div class="jn-rpg-meta">
          ${c.mood ? `<span class="jn-pill">情绪：${esc(c.mood)}</span>` : ''}
          ${c.location ? `<span class="jn-pill">${icon('pin')}${esc(c.location)}</span>` : ''}
          ${(c.tags || []).slice(0, 3).map(t => `<span class="jn-pill accent">${esc(t)}</span>`).join('')}
        </div>` : ''}
        ${c.stats?.length ? `<div class="jn-camp-stats${c.stats.length === 1 ? ' is-single' : ''}">${c.stats.slice(0, 4).map(st => `<div class="jn-stat-chip"><small>${esc(st.label)}</small><b>${esc(st.value)}</b></div>`).join('')}</div>` : ''}
        ${profileFillHTML}
        ${c.wear ? `<button type="button" class="jn-camp-wear" data-action="open-wardrobe">${icon('hanger')}<span>${esc(c.wear)}</span>${icon('next')}</button>` : ''}
        <div class="jn-char-bag">
          <div class="jn-char-bag-head"><span>持有 / 关联物品</span><small>${heldItems.length} 件</small></div>
          ${heldGrid}
        </div>
      </div>
    </section>`;

    const quickActs = `<div class="jn-hero-acts">
      ${btn('chat-char', icon('chat') + '发消息', 'primary', `data-name="${esc(c.name)}"`)}
      ${btn('open-wardrobe', icon('hanger') + '看衣柜', 'secondary')}
      ${btn('edit-char-note', icon('edit') + '记备注', 'secondary', `data-name="${esc(c.name)}"`)}
    </div>`;

    const dossierCard = factEntries.length ? `<section class="jn-dossier">
      <div class="jn-section-head"><h3>人物志 · 情报档案</h3><div class="jn-src-tags">${(c.sources || []).map(src => `<span class="jn-pill">${esc(SOURCE_LABELS[src] || src)}</span>`).join('')}</div></div>
      <div class="jn-fact-rows">${factEntries.map(([k, val]) => `<div class="jn-fact-row${k === '认知' ? ' secret' : ''}"><small>${esc(k === '认知' ? '认知秘密 / 信息差' : k)}</small><p>${esc(val)}</p></div>`).join('')}</div>
    </section>` : '';

    const relCard = c.relations?.length ? `<section class="jn-dossier">
      <div class="jn-section-head"><h3>关联星轨</h3></div>
      <div class="jn-rel-chips">${c.relations.map(r => `<button type="button" class="jn-rel-chip" data-action="jump-rel" data-kind="${esc(r.targetKind)}" data-id="${esc(r.targetId)}" data-target="${esc(r.target)}"><em>${esc(r.rel)}</em><span>${esc(r.target)}</span></button>`).join('')}</div>
    </section>` : '';

    return stageCard + quickActs + dossierCard + relCard;
  }

  /* ---------- Screen 2: Party Character Showcase (人物) ---------- */
  function bondsHTML() {
    const all = snap?.characters || [];
    const modeBar = `<div class="jn-party-topbar">
      <div class="jn-view-switch" role="group" aria-label="人物视图">
        <button type="button" data-action="bonds-view" data-value="deck" aria-pressed="${bondsView === 'deck'}">人物台</button>
        <button type="button" data-action="bonds-view" data-value="graph" aria-pressed="${bondsView === 'graph'}">星轨图</button>
      </div>
      <button type="button" class="jn-portrait-toggle" data-action="toggle-portrait" aria-label="切换立绘或头像">${icon('image')}<span>${portraitMode === 'sprite' ? '立绘模式' : '头像模式'}</span></button>
    </div>`;
    if (bondsView === 'graph') return modeBar + bondGraphHTML();

    if (!all.length) {
      return modeBar + empty(
        '人物台还没有同伴',
        '在角色 App 添加角色、使用 MVU 卡，或点右上角「⋯ → 从最近正文更新手账」。',
        'person',
      );
    }

    const active = pickActiveChar(all);
    // Horizontal JRPG Party Character Selector Strip
    const roster = `<div class="jn-party-roster" role="tablist" aria-label="切换展示人物" data-keep-scroll="jn-party-roster">${all.map(c => {
      const sel = c.id === active.id;
      const m = c.primaryMeter;
      return `<button type="button" class="jn-roster-tile" role="tab" data-action="select-char" data-id="${esc(c.id)}" aria-selected="${sel}" aria-pressed="${sel}">
        <span class="jn-roster-pic">${c.sprite && portraitMode === 'sprite' ? `<img src="${esc(c.sprite)}" alt="" loading="lazy" draggable="false">` : avatar(c.name, c.engine || 'none', 38)}</span>
        ${c.present ? '<i class="jn-present-dot" aria-label="在场"></i>' : ''}
        <span class="jn-roster-name">${esc(c.name)}</span>
        ${m ? `<small class="jn-roster-val">${icon('heart', true)}${esc(String(m.value))}</small>` : ''}
      </button>`;
    }).join('')}</div>`;

    return modeBar + roster + characterStageHTML(active, { isSubpage: false });
  }

  function charDetailHTML() {
    const c = (snap?.characters || []).find(x => x.id === detailCharId);
    if (!c) { detailCharId = ''; return bondsHTML(); }
    return characterStageHTML(c, { isSubpage: true });
  }

  /* ---------- Screen 3: JRPG Relic Inspect & 4-Column Slot Bag (背包) ---------- */
  function bagHTML() {
    const all = snap?.items || [];
    const q = query.trim().toLowerCase();
    const list = all.filter(it => {
      if (bagFilter === 'me' && it.owner !== 'me') return false;
      if (bagFilter === 'others' && it.owner === 'me') return false;
      if (!q) return true;
      return it.name.toLowerCase().includes(q)
        || String(it.description || '').toLowerCase().includes(q)
        || String(it.owner || '').toLowerCase().includes(q);
    });
    const tools = `<div class="jn-toolbar">
      <input class="search" type="search" data-jn-search value="${esc(query)}" placeholder="搜索道具或持有者" aria-label="搜索道具">
      ${btn('add-item', icon('plus') + '记一件', 'chip-button')}
    </div>
    <div class="jn-filters" role="group" aria-label="按持有者筛选" data-keep-scroll="jn-bag-filters">
      ${[['all', `全部 ${all.length}`], ['me', `我持有 ${all.filter(x => x.owner === 'me').length}`], ['others', `他人持有 ${all.filter(x => x.owner !== 'me').length}`]].map(([k, l]) => `<button type="button" class="jn-chip" data-action="bag-filter" data-value="${k}" aria-pressed="${bagFilter === k}">${l}</button>`).join('')}
    </div>`;
    if (!list.length) return tools + empty(all.length ? '没有匹配的道具' : '背包格子还是空的', all.length ? '试试切换筛选或搜索词。' : 'MVU 背包与剧情物品卡会自动装进格子，也可以点「记一件」手动收录。', 'bag');

    const picked = list.find(x => x.id === selectedItemId) || list[0];
    selectedItemId = picked.id;
    const queued = !!pendingAction('item', picked.name);
    const pickedUrl = picked.photoId ? itemUrls.get(picked.photoId) : '';
    const ownerLabel = picked.owner === 'me' ? `${snap.userName || '我'}持有` : `${picked.owner}持有`;

    const inspectTray = `<section class="jn-inspect">${spark()}
      <div class="jn-inspect-head">
        <button type="button" class="jn-inspect-icon" data-action="item-art" data-name="${esc(picked.name)}" data-desc="${esc(picked.description || '')}" data-photo="${esc(picked.photoId || '')}" aria-label="更换 ${esc(picked.name)} 配图">
          ${pickedUrl ? `<img src="${esc(pickedUrl)}" alt="">` : icon(itemGlyph(picked.name, picked.description))}
          ${picked.count > 1 ? `<span class="jn-inspect-qty">×${picked.count}</span>` : ''}
        </button>
        <div class="jn-inspect-meta">
          <div class="jn-entry-title">
            <strong>${esc(picked.name)}</strong>
            ${picked.isNew ? '<span class="jn-pill solid">NEW</span>' : ''}
          </div>
          <div class="jn-pass-meta">
            <span class="jn-pill accent">${esc(ownerLabel)}</span>
            ${picked.sources.map(src => `<span class="jn-pill">${esc(SOURCE_LABELS[src] || src)}</span>`).join('')}
          </div>
        </div>
      </div>
      ${picked.description ? `<p class="jn-entry-desc">${esc(picked.description)}</p>` : ''}
      ${picked.significance ? `<p class="jn-entry-desc jn-item-lore">◆ 意义：${esc(picked.significance)}</p>` : ''}
      <div class="jn-entry-foot">
        <button type="button" class="jn-act-btn primary-act${queued ? ' queued' : ''}" data-action="toggle-action" data-kind="item" data-label="${esc(picked.name)}">${icon(queued ? 'check' : 'flag')}${queued ? '已挂起 · 取消' : '下一轮出示 / 使用'}</button>
        <button type="button" class="jn-act-btn" data-action="item-art" data-name="${esc(picked.name)}" data-desc="${esc(picked.description || '')}" data-photo="${esc(picked.photoId || '')}">${icon('image')}配图</button>
        ${picked.evidenceFloors?.[0] !== undefined ? `<button type="button" class="jn-act-btn" data-action="jump-floor" data-floor="${picked.evidenceFloors[0]}">第 ${picked.evidenceFloors[0] + 1} 楼</button>` : ''}
        ${picked.manualId ? `<button type="button" class="jn-act-btn danger" data-action="delete-manual" data-kind="item" data-id="${esc(picked.manualId)}" aria-label="删除 ${esc(picked.name)}">${icon('trash')}</button>` : ''}
      </div>
    </section>`;

    // Pad with subtle empty RPG bag slots up to 8 so the inventory genuinely reads as an RPG grid
    const emptyCount = Math.max(0, 8 - list.length);
    const emptySlots = Array.from({ length: emptyCount }, () => '<span class="jn-slot-empty" aria-hidden="true"></span>').join('');
    const grid = `<div class="jn-inv-grid" role="grid" aria-label="行囊道具格">${list.map(it => {
      const url = it.photoId ? itemUrls.get(it.photoId) : '';
      const isQueued = !!pendingAction('item', it.name);
      const badge = isQueued ? '<span class="jn-slot-flag">待用</span>' : it.isNew ? '<span class="jn-slot-flag">NEW</span>' : '';
      return `<button type="button" class="jn-slot" data-action="pick-item" data-id="${esc(it.id)}" aria-pressed="${it.id === picked.id}" aria-label="${esc(it.name)}">
        ${badge}
        <span class="jn-slot-art">${url ? `<img src="${esc(url)}" alt="">` : icon(itemGlyph(it.name, it.description))}</span>
        ${it.count > 1 ? `<span class="jn-slot-qty">×${it.count}</span>` : ''}
        <span class="jn-slot-name">${esc(it.name)}</span>
      </button>`;
    }).join('')}${emptySlots}</div>`;

    return tools + inspectTray + grid;
  }

  /* ---------- Screen 4: Living World Calendar, RPG Quest Bounty Board & Waypoint Trail ---------- */
  function worldHTML() {
    const quests = snap?.quests || [];
    const places = snap?.places || [];
    const header = `<div class="jn-subtabs">
      <div class="segmented" role="group" aria-label="日历、委托或路标">
        <button type="button" data-action="world-sub" data-value="calendar" aria-pressed="${worldSub === 'calendar'}">日历</button>
        <button type="button" data-action="world-sub" data-value="quests" aria-pressed="${worldSub === 'quests'}">委托 ${quests.length}</button>
        <button type="button" data-action="world-sub" data-value="places" aria-pressed="${worldSub === 'places'}">路标 ${places.length}</button>
      </div>
      ${worldSub !== 'calendar' ? btn(worldSub === 'quests' ? 'add-quest' : 'add-place', icon('plus') + '新增', 'chip-button') : ''}
    </div>`;

    if (worldSub === 'calendar') {
      return header + calCtrl.renderHTML();
    }

    if (worldSub === 'quests') {
      if (!quests.length) return header + empty('委托板还是空的', 'MVU 任务栏与剧情线索卡会自动贴在这里，也可以手动新增一条想推进的目标。', 'flag');
      return header + `<div class="jn-item-list">${quests.map(q => {
        const queued = !!pendingAction('quest', q.name);
        const pillClass = q.status === 'active' ? 'accent' : q.status === 'failed' ? 'danger' : '';
        return `<article class="jn-entry quest is-${esc(q.status)}">
          <div class="jn-entry-top">
            <div class="jn-entry-title">
              <span class="jn-quest-diamond is-${esc(q.status)}" aria-hidden="true"></span>
              <strong>${esc(q.name)}</strong>
              <span class="jn-pill ${pillClass}">${esc(QUEST_STATUS_LABELS[q.status] || '进行中')}</span>
              ${q.deadline ? `<span class="jn-pill danger">${icon('clock')}${esc(q.deadline)}</span>` : ''}
            </div>
            ${q.status === 'done' ? '<span class="jn-stamp">CLEAR</span>' : ''}
          </div>
          ${q.description ? `<p class="jn-entry-desc">${esc(q.description)}</p>` : ''}
          ${q.cause ? `<div class="jn-entry-meta">起因：${esc(q.cause)}</div>` : ''}
          ${q.result ? `<div class="jn-entry-meta">结果：${esc(q.result)}</div>` : ''}
          ${q.participants?.length ? `<div class="jn-entry-meta">相关：${q.participants.map(p => `<span class="jn-pill">${esc(p)}</span>`).join('')}</div>` : ''}
          <div class="jn-entry-foot">
            ${q.status === 'active' ? `<button type="button" class="jn-act-btn primary-act${queued ? ' queued' : ''}" data-action="toggle-action" data-kind="quest" data-label="${esc(q.name)}">${icon(queued ? 'check' : 'flag')}${queued ? '已挂起 · 取消' : '下一轮推进'}</button>` : ''}
            ${q.evidenceFloors?.[0] !== undefined ? `<button type="button" class="jn-act-btn" data-action="jump-floor" data-floor="${q.evidenceFloors[0]}">跳回第 ${q.evidenceFloors[0] + 1} 楼</button>` : ''}
            ${q.manualId ? `<button type="button" class="jn-act-btn danger" data-action="delete-manual" data-kind="quest" data-id="${esc(q.manualId)}" aria-label="删除任务">${icon('trash')}</button>` : ''}
            ${q.sources.map(src => `<span class="jn-pill">${esc(SOURCE_LABELS[src] || src)}</span>`).join('')}
          </div>
        </article>`;
      }).join('')}</div>`;
    }

    if (!places.length) return header + empty('还没有点亮的路标', '正文出现新地点或剧情整理出地点卡后会自动生成旅行路标。', 'compass');
    const charByName = new Map((snap?.characters || []).map(c => [c.name, c.id]));
    return header + `<div class="jn-trail">${places.map(p => {
      const queued = !!pendingAction('place', p.name);
      return `<article class="jn-entry waypoint${p.isCurrent ? ' current' : ''}">
        <span class="jn-trail-node" aria-hidden="true"></span>
        <div class="jn-entry-top">
          <div class="jn-entry-title">
            <strong>${esc(p.name)}</strong>
          </div>
          ${p.isCurrent ? '<span class="jn-stamp">HERE</span>' : ''}
        </div>
        ${p.description ? `<p class="jn-entry-desc">${esc(p.description)}</p>` : ''}
        ${p.people?.length ? `<div class="jn-rel-chips">${p.people.map(name => {
          const cid = charByName.get(name) || '';
          return cid
            ? `<button type="button" class="jn-rel-chip" data-action="go-party" data-id="${esc(cid)}"><span>${esc(name)}</span></button>`
            : `<span class="jn-pill">${esc(name)}</span>`;
        }).join('')}</div>` : ''}
        <div class="jn-entry-foot">
          ${!p.isCurrent ? `<button type="button" class="jn-act-btn primary-act${queued ? ' queued' : ''}" data-action="toggle-action" data-kind="place" data-label="${esc(p.name)}">${icon(queued ? 'check' : 'pin')}${queued ? '已挂起 · 取消' : '下一轮前往'}</button>` : '<span class="jn-pill accent">当前所在</span>'}
          ${p.evidenceFloors?.[0] !== undefined ? `<button type="button" class="jn-act-btn" data-action="jump-floor" data-floor="${p.evidenceFloors[0]}">第 ${p.evidenceFloors[0] + 1} 楼</button>` : ''}
          ${p.manualId ? `<button type="button" class="jn-act-btn danger" data-action="delete-manual" data-kind="place" data-id="${esc(p.manualId)}" aria-label="删除地点">${icon('trash')}</button>` : ''}
          ${p.sources.map(src => `<span class="jn-pill">${esc(SOURCE_LABELS[src] || src)}</span>`).join('')}
        </div>
      </article>`;
    }).join('')}</div>`;
  }

  function openHiddenCharsDialog() {
    const list = snap?.hiddenCharacters || [];
    if (!list.length) {
      ctx.notify('当前聊天手账里没有已隐藏的人物');
      return;
    }
    const d = ctx.dialog('已隐藏人物', `<div class="pick-list">
      ${list.map(name => `<button type="button" class="list-row" data-restore-char="${esc(name)}">${icon('person')}<span><strong>${esc(name)}</strong><small>点此恢复到当前聊天的手账人物台</small></span></button>`).join('')}
      ${list.length > 1 ? `<button type="button" class="list-row" data-restore-char="*">${icon('refresh')}<span><strong>恢复全部已隐藏人物</strong><small>将以上 ${list.length} 项全部放回手账</small></span></button>` : ''}
    </div>`);
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-restore-char]');
      if (!b) return;
      const target = b.dataset.restoreChar || '';
      d.close();
      try {
        snap = await api.journalSaveManual?.({ kind: 'restore-character', name: target });
        ctx.notify(target === '*' ? '已恢复全部隐藏人物' : `已将「${target}」恢复到手账`);
        render();
      } catch (error) {
        ctx.notify(error?.message || '恢复失败', { error: true });
      }
    });
  }

  function openMenu() {
    const syncOn = snap?.chatSync === true;
    const hiddenCount = (snap?.hiddenCharacters || []).length;
    const d = ctx.dialog('手账选项', `<div class="pick-list">
      <button type="button" class="list-row" data-menu="cal-config">
        ${icon('calendar')}<span><strong>剧情日历与历法设置</strong><small>切换公历/架空历法/副本倒计时，控制是否影响正文</small></span>
      </button>
      <button type="button" class="list-row" data-menu="cal-dice">
        ${icon('dice')}<span><strong>世界事件骰子</strong><small>免接口本地摇 3 条偶发事件，或让 AI 结合剧情定制</small></span>
      </button>
      <button type="button" class="list-row" data-menu="hero-look">
        ${icon('person')}<span><strong>主角立绘设置</strong><small>支持全局默认或按当前聊天单独设置，换卡互不干扰</small></span>
      </button>
      <button type="button" class="list-row" data-menu="portrait">
        ${icon('image')}<span><strong>人物形象显示</strong><small>当前：${portraitMode === 'sprite' ? '优先视觉小说立绘（无立绘用头像）' : '仅用圆形头像'}</small></span>
      </button>
      <button type="button" class="list-row" data-menu="chat-sync">
        ${icon('chat')}<span><strong>手机聊天参考手账状态</strong><small>当前：${syncOn ? '已开启 · 聊天同步感知时间、地点与好感' : '已关闭'}</small></span>
      </button>
      <button type="button" class="list-row" data-menu="extract"${snap?.extracting ? ' disabled' : ''}>
        ${icon('wand')}<span><strong>从最近正文更新手账</strong><small>独立按需整理，不依赖剧情 App、不注入记忆</small></span>
      </button>
      <button type="button" class="list-row" data-menu="add-item">${icon('plus')}<span><strong>手动记一件道具</strong><small>放进当前聊天的背包格子</small></span></button>
      <button type="button" class="list-row" data-menu="add-quest">${icon('flag')}<span><strong>手动记一条委托 / 线索</strong><small>贴到当前聊天的委托板</small></span></button>
      <button type="button" class="list-row" data-menu="add-place">${icon('pin')}<span><strong>手动记一个路标地点</strong><small>加入当前聊天的探索路标</small></span></button>
      ${hiddenCount ? `<button type="button" class="list-row" data-menu="hidden-chars">${icon('eyeClosed')}<span><strong>已隐藏人物（${hiddenCount}）</strong><small>查看或恢复已移出手账的人物</small></span></button>` : ''}
      <button type="button" class="list-row" data-menu="refresh">${icon('refresh')}<span><strong>立即重新读取</strong><small>同步当前楼层 MVU 与剧情事实</small></span></button>
      <button type="button" class="list-row" data-menu="story">${icon('story')}<span><strong>打开剧情 App</strong><small>管理摘要、事实卡与向量检索</small></span></button>
      <button type="button" class="list-row" data-menu="reset-journal">${icon('trash')}<span><strong>清空本聊天手账</strong><small>重置手账记录、日历与隐藏人物，不影响酒馆聊天与角色 App</small></span></button>
    </div>`);
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-menu]');
      if (!b) return;
      const act = b.dataset.menu;
      d.close();
      if (act === 'cal-config') {
        tab = 'world'; worldSub = 'calendar'; render(); calCtrl.openConfigDialog();
      } else if (act === 'cal-dice') {
        tab = 'world'; worldSub = 'calendar'; render(); await calCtrl.openDiceDialog();
      } else if (act === 'hero-look') {
        openHeroLookDialog();
      } else if (act === 'portrait') {
        setPortraitMode(portraitMode === 'sprite' ? 'avatar' : 'sprite');
        ctx.notify(portraitMode === 'sprite' ? '已切回「优先视觉小说立绘」' : '已切换为「仅用头像」');
        render();
      } else if (act === 'chat-sync') {
        const next = api.journalSetChatSync?.(!syncOn);
        if (snap) snap = { ...snap, chatSync: !!next };
        ctx.notify(next ? '手机聊天将参考当前手账状态' : '已关闭手机聊天参考手账状态');
        render();
      } else if (act === 'extract') {
        await runExtract();
      } else if (act === 'add-item') openManualDialog('item');
      else if (act === 'add-quest') openManualDialog('quest');
      else if (act === 'add-place') openManualDialog('place');
      else if (act === 'hidden-chars') openHiddenCharsDialog();
      else if (act === 'refresh') { await load(); ctx.notify('手账已刷新'); }
      else if (act === 'story') ctx.open('story');
      else if (act === 'reset-journal') {
        if (!await ctx.confirm('清空当前聊天的手账记录？', '只重置当前聊天在手账里保存的物品、任务、地点、备注、日历与隐藏人物，不影响酒馆原聊天、MVU 变量与角色 App。')) return;
        const ck = activeChatKey();
        if (ck) {
          const looks = readHeroLooks();
          if (looks.byChat && Object.hasOwn(looks.byChat, ck)) {
            delete looks.byChat[ck];
            saveHeroLooks(looks);
          }
        }
        snap = await api.journalDeleteManual?.('reset', '');
        activeCharId = '';
        detailCharId = '';
        graphFocus = 'me';
        selectedItemId = '';
        ctx.notify('已清空当前聊天手账');
        render();
      }
    });
  }

  function openHeroLookDialog() {
    const heroName = snap?.hero?.name || snap?.userName || '我';
    const ck = activeChatKey();
    const current = resolveHeroLook();
    const { looks, hasChatOverride } = current;
    let scope = hasChatOverride ? 'chat' : (looks.default && ck ? 'chat' : 'global');
    const curSig = current.entry ? `${current.entry.kind}:${current.entry.value}` : '';
    const recentItems = (looks.recent || []).map((entry, idx) => ({ entry, idx, url: lookUrlOf(entry) }));
    const scopeHint = sc => sc === 'global'
      ? '作为所有未单独设过立绘的聊天的默认主角形象。'
      : '只给当前聊天（角色卡）单独使用，切到别的卡不会跟着变。';

    const recentHTML = recentItems.length
      ? `<div class="jn-hero-recent">
          <div class="jn-hero-recent-head"><span>最近用过 · 点一下快切</span><small>${recentItems.length} 张</small></div>
          <div class="jn-hero-recent-strip">${recentItems.map(({ entry, idx, url }) => {
            const active = `${entry.kind}:${entry.value}` === curSig;
            return `<button type="button" class="jn-hero-thumb" data-hero-recent="${idx}" aria-pressed="${active}" aria-label="${esc(entry.label || '最近立绘')}">${url ? `<img src="${esc(url)}" alt="" draggable="false">` : icon('image')}</button>`;
          }).join('')}</div>
        </div>`
      : '';

    const d = ctx.dialog(`${heroName} · 主角立绘`, `<div class="jn-hero-picker">
      ${ck ? `<div class="jn-hero-scope">
        <div class="segmented" role="group" aria-label="立绘生效范围">
          <button type="button" data-hero-scope="chat" aria-pressed="${scope === 'chat'}">仅本聊天</button>
          <button type="button" data-hero-scope="global" aria-pressed="${scope === 'global'}">设为全局默认</button>
        </div>
        <p class="hint" data-hero-scope-hint style="margin:6px 0 0;padding:0">${esc(scopeHint(scope))}</p>
      </div>` : ''}
      ${recentHTML}
      <div class="pick-list">
        <button type="button" class="list-row" data-hero-act="album">${icon('album')}<span><strong>从相册 / 设备选一张立绘</strong><small>支持图库、相簿或直接上传本地图片</small></span></button>
        <button type="button" class="list-row" data-hero-act="draw">${icon('paint')}<span><strong>一键生成主角立绘</strong><small>V5 直出透明底，其余自动抠图并直接写回主角立绘</small></span></button>
        ${current.url ? `<button type="button" class="list-row" data-hero-act="preview">${icon('image')}<span><strong>放大查看当前立绘</strong><small>全屏欣赏当前展示的主角形象</small></span></button>` : ''}
        ${hasChatOverride ? `<button type="button" class="list-row" data-hero-act="clear-chat">${icon('refresh')}<span><strong>恢复跟随全局默认 / 视觉小说</strong><small>清除当前聊天的单独设定</small></span></button>` : ''}
        ${current.url ? `<button type="button" class="list-row" data-hero-act="use-avatar">${icon('person')}<span><strong>暂用圆形头像</strong><small>${scope === 'global' ? '清空全局默认立绘，改用头像' : '本聊天改用圆形头像显示'}</small></span></button>` : ''}
      </div>
    </div>`);

    d.body.addEventListener('click', async e => {
      const scopeBtn = e.target.closest('[data-hero-scope]');
      if (scopeBtn) {
        scope = scopeBtn.dataset.heroScope === 'global' ? 'global' : 'chat';
        for (const b of d.body.querySelectorAll('[data-hero-scope]')) b.setAttribute('aria-pressed', String(b === scopeBtn));
        const hintEl = d.body.querySelector('[data-hero-scope-hint]');
        if (hintEl) hintEl.textContent = scopeHint(scope);
        const avSub = d.body.querySelector('[data-hero-act=use-avatar] small');
        if (avSub) avSub.textContent = scope === 'global' ? '清空全局默认立绘，改用头像' : '本聊天改用圆形头像显示';
        return;
      }
      const recentBtn = e.target.closest('[data-hero-recent]');
      if (recentBtn) {
        const picked = recentItems[Number(recentBtn.dataset.heroRecent)]?.entry;
        if (picked) {
          applyHeroLook(picked, scope);
          d.close();
          ctx.notify(scope === 'global' ? '已切换全局默认主角立绘' : '已切换本聊天主角立绘');
        }
        return;
      }
      const actBtn = e.target.closest('[data-hero-act]');
      if (!actBtn) return;
      const act = actBtn.dataset.heroAct;
      if (act === 'album') {
        const selected = await pickReplacement(ctx, api, {
          title: `为「${heroName}」选一张立绘`,
          accept: 'image/*',
          over: true,
          selected: current.entry?.kind === 'photo' ? current.entry.value : '',
        });
        if (!selected || v.disposed) return;
        let pid = '';
        let label = '';
        if (typeof selected === 'string') {
          pid = selected;
        } else if (selected instanceof Blob || (selected && typeof selected === 'object' && 'type' in selected)) {
          if (selected.type && !/^image\//.test(selected.type)) { ctx.notify('请选择图片文件', { error: true }); return; }
          const added = await api.addPhoto?.({ name: selected.name || `${heroName}-立绘.png`, blob: selected });
          pid = added?.id || '';
          label = selected.name || '';
        }
        if (!pid) return;
        applyHeroLook({ kind: 'photo', value: pid, label }, scope);
        d.close();
        ctx.notify(scope === 'global' ? '已设为全局默认主角立绘' : '已设为本聊天主角立绘');
      } else if (act === 'draw') {
        d.close();
        const heroRoute = (api.getState?.()?.routes || []).find(r => r.name === heroName || (r.aliases || []).includes(heroName));
        openJournalDraw(ctx, {
          target: 'hero',
          name: heroName,
          appearance: heroRoute?.appearance || '',
          wear: snap?.hero?.wear || '',
          onOpenFullDraw: prompt => ctx.openDraw?.({ prompt }),
          onApply: async ({ blob }) => {
            const added = await api.addPhoto?.({ name: `${heroName}-手账立绘.png`, blob });
            const pid = added?.id || '';
            if (!pid) throw Error('未能保存到相册');
            applyHeroLook({ kind: 'photo', value: pid, label: `${heroName}立绘` }, scope);
            api.recordLifeEvent?.({ kind: 'photo', scope: 'public', text: `在手账给自己画了一张新立绘`, dedupKey: `hero-draw:${heroName}` });
            ctx.notify(scope === 'global' ? '已设为全局默认主角立绘（已加入相册保护）' : '已设为本聊天主角立绘（已加入相册保护）');
          },
        }).catch(err => ctx.notify(err?.message || '绘图窗口加载失败', { error: true }));
      } else if (act === 'preview') {
        d.close();
        ctx.dialog(`${heroName} · 主角立绘`, `<img class="jn-sprite-preview" src="${esc(current.url)}" alt="${esc(heroName)}">`);
      } else if (act === 'clear-chat') {
        applyHeroLook(null, 'chat');
        d.close();
        ctx.notify('已恢复跟随全局默认 / 视觉小说立绘');
      } else if (act === 'use-avatar') {
        if (scope === 'global') applyHeroLook(null, 'global');
        else applyHeroLook({ kind: 'avatar', value: '' }, 'chat');
        d.close();
        ctx.notify('已切换为圆形头像显示');
      }
    });
  }

  function openItemArtMenu(name, desc, photoId) {
    const d = ctx.dialog(`「${name}」道具配图`, `<div class="pick-list">
      <button type="button" class="list-row" data-art="album">${icon('album')}<span><strong>从相册选一张图</strong><small>作为背包格子与检视台的专属图标</small></span></button>
      <button type="button" class="list-row" data-art="draw">${icon('paint')}<span><strong>一键生成 RPG 道具图标</strong><small>V5 直出透明底，其余自动抠图并直接写回背包格子</small></span></button>
      ${photoId ? `<button type="button" class="list-row" data-art="clear">${icon('trash')}<span><strong>恢复默认纹章</strong><small>取消当前绑定的相册图片</small></span></button>` : ''}
    </div>`);
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-art]');
      if (!b) return;
      const mode = b.dataset.art;
      d.close();
      if (mode === 'album') {
        const picked = await pickReplacement(ctx, api, { title: `为「${name}」选一张图标`, device: false, selected: photoId || '' });
        const pid = typeof picked === 'string' ? picked : picked?.id || '';
        if (!pid) return;
        snap = await api.journalSetItemPhoto?.(name, pid);
        hydrateItemPhotos();
        ctx.notify(`已为「${name}」绑定道具图标`);
        render();
      } else if (mode === 'draw') {
        openJournalDraw(ctx, {
          target: 'item',
          name,
          desc,
          onOpenFullDraw: prompt => ctx.openDraw?.({ prompt }),
          onApply: async ({ blob }) => {
            const added = await api.addPhoto?.({ name: `手账道具-${name}.png`, blob });
            const pid = added?.id || '';
            if (!pid) throw Error('未能保存到相册');
            snap = await api.journalSetItemPhoto?.(name, pid);
            hydrateItemPhotos();
            api.recordLifeEvent?.({ kind: 'photo', scope: 'public', text: `在手账给道具「${name.slice(0, 20)}」画了专属图标`, dedupKey: `item-draw:${name}` });
            ctx.notify(`已为「${name}」应用透明底道具图标（已加入相册保护）`);
            render();
          },
        }).catch(err => ctx.notify(err?.message || '绘图窗口加载失败', { error: true }));
      } else if (mode === 'clear') {
        snap = await api.journalSetItemPhoto?.(name, '');
        ctx.notify('已恢复默认纹章');
        render();
      }
    });
  }

  function openManualDialog(kind, preset = {}) {
    const titles = { item: '记一件道具', quest: '记一条委托 / 线索', place: '记一个路标地点', note: `给「${preset.name || '角色'}」记备注` };
    const body = kind === 'item'
      ? `${field('道具名称', input('m-name', preset.name || '', 'text', 'maxlength="60" placeholder="例如：锈钥匙"'))}
         ${field('数量', input('m-count', String(preset.count || 1), 'number', 'min="1" max="9999"'))}
         ${field('持有者', input('m-owner', preset.owner || 'me', 'text', 'maxlength="40" placeholder="填 me 代表自己，或填角色名"'))}
         ${field('描述（选填）', textArea('m-desc', preset.description || '', 'rows="3" maxlength="240" placeholder="外观、来历或用途"'))}`
      : kind === 'quest'
      ? `${field('委托 / 线索标题', input('m-name', preset.name || '', 'text', 'maxlength="80" placeholder="例如：查明城门封锁原因"'))}
         ${field('状态', select('m-status', preset.status || 'active', [['active', '进行中'], ['done', '已了结'], ['failed', '已失效']]))}
         ${field('期限（选填）', input('m-deadline', preset.deadline || '', 'text', 'maxlength="40" placeholder="例如：明天日落前"'))}
         ${field('内容（选填）', textArea('m-desc', preset.description || '', 'rows="3" maxlength="260" placeholder="具体目标或线索细节"'))}`
      : kind === 'place'
      ? `${field('地点名称', input('m-name', preset.name || '', 'text', 'maxlength="50" placeholder="例如：青石城门"'))}
         ${field('描述（选填）', textArea('m-desc', preset.description || '', 'rows="3" maxlength="220" placeholder="环境特点或印象"'))}
         ${field('常在此处的人物（选填）', input('m-people', preset.people || '', 'text', 'maxlength="120" placeholder="多人用顿号隔开"'))}`
      : `${field('当前处境', input('m-situation', preset.situation || '', 'text', 'maxlength="180" placeholder="在哪里、正在做什么"'))}
         ${field('对主角的态度 / 关系', input('m-attitude', preset.attitude || '', 'text', 'maxlength="120" placeholder="例如：嘴硬心软的盟友"'))}
         ${field('当前目标', input('m-goal', preset.goal || '', 'text', 'maxlength="140"'))}
         ${field('认知秘密（选填）', input('m-secret', preset.secret || '', 'text', 'maxlength="160" placeholder="TA 知道但别人不知道的事"'))}
         ${field('手账备注', textArea('m-memo', preset.memo || '', 'rows="3" maxlength="240"'))}`;

    const d = ctx.dialog(titles[kind] || '记一笔', `<div class="group pad">${body}</div><div class="actions">${btn('m-save', '保存', 'primary')}</div>`);
    d.body.addEventListener('click', async e => {
      if (!e.target.closest('[data-action=m-save]')) return;
      const val = k => d.body.querySelector(`[data-field=${k}]`)?.value ?? '';
      try {
        const payload = kind === 'item'
          ? { kind, name: val('m-name'), count: Number(val('m-count')) || 1, owner: val('m-owner') || 'me', description: val('m-desc') }
          : kind === 'quest'
          ? { kind, name: val('m-name'), status: val('m-status'), deadline: val('m-deadline'), description: val('m-desc') }
          : kind === 'place'
          ? { kind, name: val('m-name'), description: val('m-desc'), people: val('m-people') }
          : { kind, name: preset.name, situation: val('m-situation'), attitude: val('m-attitude'), goal: val('m-goal'), secret: val('m-secret'), memo: val('m-memo') };
        snap = await api.journalSaveManual?.(payload);
        d.close();
        ctx.notify('已记入手账');
        render();
      } catch (error) {
        ctx.notify(error?.message || '保存失败', { error: true });
      }
    });
  }

  async function runExtract() {
    try {
      ctx.notify('正在根据最近正文整理手账…');
      snap = await api.journalExtractFromStory?.();
      render();
    } catch (error) {
      ctx.notify(error?.message || '整理手账失败', { error: true });
      await load();
    }
  }

  async function openChatWith(name) {
    try {
      const threads = await api.listThreads();
      const existing = currentDm(threads, name) || await api.createThread({ type: 'dm', members: [name] });
      ctx.openThread(existing.id);
    } catch (error) {
      ctx.notify(error?.message || '打开聊天失败', { error: true });
    }
  }

  function render() {
    if (v.disposed) return;
    if (detailCharId) {
      const c = (snap?.characters || []).find(x => x.id === detailCharId);
      v.draw(heading(c?.name || '角色志', btn('menu', icon('more'), 'round-button', 'aria-label="手账选项"'), 'Party Dossier')
        + pendingBannerHTML()
        + charDetailHTML());
      return;
    }
    const tools = help(HELP) + btn('menu', icon('more'), 'round-button', 'aria-label="手账选项" aria-haspopup="dialog"');
    const sub = snap?.totalFloors ? `Adventure Journal · 第 ${snap.totalFloors} 幕` : 'Adventure Journal';
    const body = tab === 'overview' ? overviewHTML() : tab === 'bonds' ? bondsHTML() : tab === 'bag' ? bagHTML() : worldHTML();
    v.draw(heading('手账', tools, sub)
      + topHudHTML()
      + `<nav class="jn-game-nav" role="tablist" aria-label="RPG 菜单">${[
        ['overview', '01', '营地'],
        ['bonds', '02', '人物'],
        ['bag', '03', '背包'],
        ['world', '04', '星图'],
      ].map(([k, num, l]) => `<button type="button" class="jn-nav-btn" role="tab" data-action="tab" data-tab="${k}" aria-pressed="${tab === k}" aria-selected="${tab === k}"><em>${num}</em><span>${l}</span></button>`).join('')}</nav>`
      + pendingBannerHTML()
      + body);
  }

  v.on('input', '[data-jn-search]', el => {
    query = el.value;
    const pos = el.selectionStart;
    render();
    const again = v.root.querySelector('[data-jn-search]');
    if (again) {
      again.focus({ preventScroll: true });
      try { again.setSelectionRange(pos, pos); } catch { /* ignore */ }
    }
  });

  v.on('click', '[data-action]', async el => {
    switch (el.dataset.action) {
      case 'menu': openMenu(); break;
      case 'hero-look': openHeroLookDialog(); break;
      case 'tab': tab = el.dataset.tab; query = ''; render(); break;
      case 'bonds-view': bondsView = el.dataset.value; render(); break;
      case 'toggle-portrait':
        setPortraitMode(portraitMode === 'sprite' ? 'avatar' : 'sprite');
        ctx.notify(portraitMode === 'sprite' ? '已切回「立绘模式」' : '已切换为「头像模式」');
        render();
        break;
      case 'select-char': activeCharId = el.dataset.id; render(); break;
      case 'go-party':
        activeCharId = el.dataset.id || activeCharId;
        tab = 'bonds';
        bondsView = 'deck';
        detailCharId = '';
        render();
        break;
      case 'jump-item':
        detailCharId = '';
        tab = 'bag';
        selectedItemId = el.dataset.id || '';
        render();
        break;
      case 'add-item-for': openManualDialog('item', { owner: el.dataset.owner || 'me' }); break;
      case 'graph-focus': graphFocus = el.dataset.id || 'me'; render(); break;
      case 'graph-center':
        if (el.dataset.kind === 'char' && el.dataset.id) { activeCharId = el.dataset.id; detailCharId = el.dataset.id; render(); }
        break;
      case 'graph-node': {
        const k = el.dataset.kind, id = el.dataset.id;
        if (k === 'hero') { graphFocus = 'me'; render(); }
        else if (k === 'char' && id) { graphFocus = id; render(); }
        else if (k === 'item') { tab = 'bag'; selectedItemId = id; render(); }
        else if (k === 'place') { tab = 'world'; worldSub = 'places'; render(); }
        else ctx.notify(`关联：${el.dataset.label || ''}`);
        break;
      }
      case 'world-sub': worldSub = el.dataset.value; render(); break;
      case 'bag-filter': bagFilter = el.dataset.value; render(); break;
      case 'pick-item': selectedItemId = el.dataset.id; render(); break;
      case 'item-art': openItemArtMenu(el.dataset.name, el.dataset.desc, el.dataset.photo); break;
      case 'draw-char': {
        const cname = el.dataset.name || '';
        const ch = (snap?.characters || []).find(x => x.name === cname);
        const route = (api.getState?.()?.routes || []).find(r => r.name === cname || (r.aliases || []).includes(cname));
        openJournalDraw(ctx, {
          target: 'character',
          name: cname,
          appearance: route?.appearance || '',
          wear: ch?.wear || '',
          onOpenFullDraw: prompt => ctx.openDraw?.({ prompt }),
          onApply: async ({ blob, seed }) => {
            let appliedViaVn = false;
            if (typeof api.vnSprite === 'function') {
              try {
                await api.vnSprite(cname, blob, { look: '', outfit: '', seed, add: false });
                appliedViaVn = true;
                if (ch?.customPhotoId) await api.journalSetItemPhoto?.(`char_${cname}`, '').catch(() => {});
                await load();
              } catch { /* fallback to local protected album photo below */ }
            }
            if (!appliedViaVn) {
              const added = await api.addPhoto?.({ name: `手账立绘-${cname}.png`, blob });
              const pid = added?.id || '';
              if (!pid) throw Error('未能保存到相册');
              snap = await api.journalSetItemPhoto?.(`char_${cname}`, pid);
              hydrateItemPhotos();
              render();
            }
            api.recordLifeEvent?.({ kind: 'photo', scope: 'direct', actors: [cname], text: `在手账为${cname}画了一张新立绘`, dedupKey: `char-draw:${cname}` });
            ctx.notify(`已为「${cname}」应用新立绘`);
          },
        }).catch(err => ctx.notify(err?.message || '绘图窗口加载失败', { error: true }));
        break;
      }
      case 'open-char': detailCharId = el.dataset.id; activeCharId = el.dataset.id; render(); break;
      case 'hide-char': {
        const name = String(el.dataset.name || '').trim();
        if (!name) break;
        if (!await ctx.confirm(`将「${name}」移出手账？`, '只在当前聊天的手账里隐藏，不影响酒馆原聊天和角色 App；之后可在右上角「⋯ → 已隐藏人物」里随时恢复。')) break;
        snap = await api.journalDeleteManual?.('character', name);
        const remaining = snap?.characters || [];
        if (detailCharId && !remaining.some(x => x.id === detailCharId)) detailCharId = '';
        if (activeCharId && !remaining.some(x => x.id === activeCharId)) activeCharId = remaining[0]?.id || '';
        if (graphFocus !== 'me' && !remaining.some(x => x.id === graphFocus)) graphFocus = 'me';
        ctx.notify(`已将「${name}」移出手账`);
        render();
        break;
      }
      case 'go-calendar': tab = 'world'; worldSub = 'calendar'; detailCharId = ''; render(); break;
      case 'go-quests': tab = 'world'; worldSub = 'quests'; render(); break;
      case 'go-places': tab = 'world'; worldSub = 'places'; render(); break;
      case 'open-wardrobe': ctx.open('wardrobe'); break;
      case 'open-story': ctx.open('story'); break;
      case 'chat-char': await openChatWith(el.dataset.name); break;
      case 'extract': await runExtract(); break;
      case 'add-manual': openManualDialog(tab === 'bag' ? 'item' : tab === 'world' && worldSub === 'places' ? 'place' : 'quest'); break;
      case 'add-item': openManualDialog('item'); break;
      case 'add-quest': openManualDialog('quest'); break;
      case 'add-place': openManualDialog('place'); break;
      case 'edit-char-note': {
        const c = (snap?.characters || []).find(x => x.name === el.dataset.name);
        openManualDialog('note', {
          name: el.dataset.name,
          situation: c?.situation || c?.facts?.['处境'] || '',
          attitude: c?.relation || '',
          goal: c?.facts?.['目标'] || '',
          secret: c?.facts?.['认知'] || '',
          memo: c?.facts?.['手账备注'] || '',
        });
        break;
      }
      case 'preview-sprite': {
        const url = el.dataset.url;
        if (url) ctx.dialog(`${el.dataset.name || '角色'} · 立绘`, `<img class="jn-sprite-preview" src="${esc(url)}" alt="${esc(el.dataset.name || '')}">`);
        break;
      }
      case 'jump-rel': {
        const kind = el.dataset.kind, id = el.dataset.id;
        if (kind === 'char' && id) { activeCharId = id; detailCharId = id; render(); }
        else if (kind === 'item') { detailCharId = ''; tab = 'bag'; selectedItemId = id; render(); }
        else if (kind === 'place') { detailCharId = ''; tab = 'world'; worldSub = 'places'; render(); }
        else ctx.notify(`关联：${el.dataset.target}`);
        break;
      }
      case 'toggle-action': {
        const kind = el.dataset.kind, label = el.dataset.label;
        const already = !!pendingAction(kind, label);
        const next = api.journalSetAction?.({ kind, label, remove: already }) || [];
        if (snap) snap = { ...snap, pendingActions: next };
        ctx.notify(already ? `已取消「${label}」` : `已加入下一轮正文：${ACTION_PREFIX[kind] || ''}「${label}」`);
        render();
        break;
      }
      case 'remove-action': {
        const next = api.journalSetAction?.({ kind: el.dataset.kind, label: el.dataset.label, remove: true }) || [];
        if (snap) snap = { ...snap, pendingActions: next };
        render();
        break;
      }
      case 'clear-actions': {
        const next = api.journalClearActions?.() || [];
        if (snap) snap = { ...snap, pendingActions: next };
        ctx.notify('已清空待带入行动');
        render();
        break;
      }
      case 'delete-manual': {
        if (!await ctx.confirm('删除这条手账记录？', '只删除手账里手动或整理保存的记录，不影响酒馆原聊天和 MVU 变量。')) break;
        snap = await api.journalDeleteManual?.(el.dataset.kind, el.dataset.id);
        render();
        break;
      }
      case 'jump-floor': {
        const floor = Number(el.dataset.floor);
        const ok = api.journalJumpFloor?.(floor);
        ctx.notify(ok ? `已定位到第 ${floor + 1} 楼` : `当前页面未渲染第 ${floor + 1} 楼`, { error: !ok });
        break;
      }
    }
  });

  v.on('click', '[data-cal-act]', async el => {
    await calCtrl.handleClick(el);
  });

  const unsub = api.subscribe?.(event => {
    if (!event || v.disposed) return;
    if (['journal', 'story', 'wardrobe', 'partition'].includes(event.type)) load();
  });
  const baseDispose = v.dispose;
  v.dispose = () => {
    try { unsub?.(); } catch { /* ignore */ }
    itemUrls.dispose();
    baseDispose();
  };

  v.refresh = () => { load(); };
  render();
  load();
  return v;
}

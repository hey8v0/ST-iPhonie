// Multi-source fusion model for the Journal (手账) RPG HUD.
// Combines: (1) Tavern MVU / prose status blocks, (2) Story App fact cards (optional),
// (3) Role avatars, Visual Novel sprites & Wardrobe active wears, and (4) Independent Journal manual/extracted store.
// Pure module: zero DOM, zero network.

import { extractJsonObjectSlice, hasUnclosedReasoningBlock, parseLooseObject } from '../story/shared/loose-json.js';
import { isPlaceholderRole } from '../protocol.js';
import { filterTextForAudience } from '../story/temporal/audience-filter.js';
import { buildBondGraph } from './bond-graph.js';
export { buildBondGraph };
import {
  emptyCalendarStore,
  normalizeCalendarStore,
  formatCalendarDirectorLine,
  formatCalendarDate,
  makeDateKey,
  itemsForDate,
} from './calendar.js';

const normName = s => String(s || '').trim().toLowerCase().replace(/[\s「」『』“”"'·・•‧,，。.、()（）【】[\]]+/g, '');
const PLACEHOLDER_CHAR_NAMES = new Set([
  '名字', '姓名', '名称', '角色', '角色名', '角色名称', '人物', '人物名', '人物名称',
  '对方', '对象', '说话者', '说话人', '未配置角色', '旁白', '未知', '未知角色', '未知人物',
  '暂无', '无', '空', 'name', 'character', 'char', 'role', 'speaker', 'narrator', 'unknown', 'none', 'null', 'na',
]);
const PLACEHOLDER_ENTITY_NAMES = new Set([
  '物品名', '道具名', '物品', '道具', '任务名', '线索名', '任务或未了线索', '地点名', '场景名',
  '名称', '名字', '未知', '暂无', '无', '空', 'item', 'quest', 'place', 'location', 'name', 'unknown', 'none', 'null', 'na',
]);
const TEMPLATE_TOKEN_RE = /^(?:\{\{?[^}]{1,28}\}?\}|<[^>]{1,28}>)$/;
const NON_PERSON_CARD_EXACT_RE = /^(?:系统|旁白|主持人|叙事者|叙述者|裁判|上帝视角|世界|世界观|模拟器|剧场|小剧场|跑团|沙盒|游戏|剧本|规则|面板|助手|gm|dm|kp|pl|system|narrator|world|sandbox|simulator|game\s*master)$/i;
const NON_PERSON_CARD_SUFFIX_RE = /(?:模拟器|仿真器|生成器|养成器|世界观|小剧场|文字冒险|冒险手册|角色扮演|扮演系统|攻略系统|养成系统|游戏系统|跑团系统|状态系统|系统面板|游戏面板|世界书|剧本杀|沙盒世界|rpg|trpg|simulator|emulator|sandbox|scenario|narrator|game\s*master)$/i;

export function isNonPersonCardName(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  const cleaned = s.replace(/[（(][^）)]*[）)]/g, '').replace(/[「」『』“”"'【】[\]·・\s]+/g, '');
  if (!cleaned) return false;
  return NON_PERSON_CARD_EXACT_RE.test(cleaned) || NON_PERSON_CARD_SUFFIX_RE.test(cleaned);
}

export function isPlaceholderJournalName(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (isPlaceholderRole(s) || TEMPLATE_TOKEN_RE.test(s)) return true;
  const k = normName(s);
  return !k || PLACEHOLDER_CHAR_NAMES.has(k);
}

export function isPlaceholderEntityName(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (TEMPLATE_TOKEN_RE.test(s)) return true;
  const k = normName(s);
  return !k || PLACEHOLDER_ENTITY_NAMES.has(k);
}
const clip = (s, max = 260) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
};

/** Splits a character name into normalized tokens (e.g. "夏尔·凡多姆海恩" -> ["夏尔", "凡多姆海恩"]). */
function nameTokens(raw) {
  const cleaned = String(raw || '').trim()
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/[「」『』“”"'【】[\]]+/g, ' ');
  return cleaned.split(/[\s·・•‧\-—_,，/]+/).map(t => normName(t)).filter(Boolean);
}

/** True when a short given/surname unambiguously refers to a multi-part full name (or exact normalized match). */
function isAliasMatch(aRaw, bRaw) {
  const a = normName(aRaw), b = normName(bRaw);
  if (!a || !b) return false;
  if (a === b) return true;
  const ta = nameTokens(aRaw), tb = nameTokens(bRaw);
  if (!ta.length || !tb.length) return false;
  if (ta.length === 1 && tb.length >= 2 && ta[0].length >= 2 && (tb[0] === ta[0] || tb[tb.length - 1] === ta[0])) return true;
  if (tb.length === 1 && ta.length >= 2 && tb[0].length >= 2 && (ta[0] === tb[0] || ta[ta.length - 1] === tb[0])) return true;
  return false;
}

/** Prefers the fuller display name when merging a short alias with a full name (e.g. "夏尔" + "夏尔·凡多姆海恩"). */
function pickDisplayName(currentName, incomingName) {
  const a = clip(currentName, 40), b = clip(incomingName, 40);
  if (!a) return b;
  if (!b) return a;
  const ta = nameTokens(a), tb = nameTokens(b);
  if (tb.length > ta.length) return b;
  if (ta.length > tb.length) return a;
  return b.length > a.length ? b : a;
}

export const JOURNAL_ACTION_MAX = 3;

export function emptyManualStore() {
  return { version: 1, updatedAt: 0, extractedFloor: -1, world: { time: '', weather: '', location: '' }, items: [], quests: [], places: [], notes: {}, hiddenCharacters: [], itemPhotos: {}, calendar: emptyCalendarStore() };
}

export function normalizeManualStore(raw) {
  const base = emptyManualStore();
  if (!raw || typeof raw !== 'object') return base;
  const cleanId = v => String(v || '').trim().slice(0, 64) || `j_${Math.random().toString(36).slice(2, 10)}`;
  const items = Array.isArray(raw.items) ? raw.items.filter(x => x && String(x.name || '').trim() && (x.from !== 'extract' || !isPlaceholderEntityName(x.name))).slice(0, 80).map(x => ({
    id: cleanId(x.id),
    name: clip(x.name, 60),
    count: Math.max(1, Math.min(9999, Math.round(Number(x.count) || 1))),
    owner: clip(x.owner || 'me', 40) || 'me',
    description: clip(x.description || '', 240),
    from: x.from === 'extract' ? 'extract' : 'manual',
    at: Number(x.at) || 0,
  })) : [];
  const quests = Array.isArray(raw.quests) ? raw.quests.filter(x => x && String(x.name || '').trim() && (x.from !== 'extract' || !isPlaceholderEntityName(x.name))).slice(0, 80).map(x => ({
    id: cleanId(x.id),
    name: clip(x.name, 80),
    status: ['active', 'done', 'failed'].includes(x.status) ? x.status : 'active',
    description: clip(x.description || '', 260),
    deadline: clip(x.deadline || '', 40),
    participants: Array.isArray(x.participants) ? x.participants.map(p => clip(p, 30)).filter(p => p && !isPlaceholderJournalName(p)).slice(0, 8) : [],
    ...(x.visibility === 'public' || x.visibility === 'private' || x.visibility === 'participants' ? { visibility: x.visibility } : {}),
    ...(x.public === true ? { public: true } : {}),
    ...(x.isSecret === true ? { isSecret: true } : {}),
    from: x.from === 'extract' ? 'extract' : 'manual',
    at: Number(x.at) || 0,
  })) : [];
  const places = Array.isArray(raw.places) ? raw.places.filter(x => x && String(x.name || '').trim() && (x.from !== 'extract' || !isPlaceholderEntityName(x.name))).slice(0, 60).map(x => ({
    id: cleanId(x.id),
    name: clip(x.name, 50),
    description: clip(x.description || '', 220),
    isCurrent: !!x.isCurrent,
    people: Array.isArray(x.people) ? x.people.map(p => clip(p, 30)).filter(p => p && !isPlaceholderJournalName(p)).slice(0, 8) : [],
    from: x.from === 'extract' ? 'extract' : 'manual',
    at: Number(x.at) || 0,
  })) : [];
  const notes = {};
  if (raw.notes && typeof raw.notes === 'object') {
    for (const [k, v] of Object.entries(raw.notes)) {
      const name = clip(k, 40);
      if (!name || !v || typeof v !== 'object') continue;
      if (v.from === 'extract' && isPlaceholderJournalName(name)) continue;
      notes[name] = {
        situation: clip(v.situation || '', 180),
        attitude: clip(v.attitude || '', 120),
        goal: clip(v.goal || '', 140),
        secret: clip(v.secret || '', 160),
        memo: clip(v.memo || '', 240),
        from: v.from === 'extract' ? 'extract' : 'manual',
      };
    }
  }
  const hiddenCharacters = [];
  const seenHidden = new Set();
  for (const h of (Array.isArray(raw.hiddenCharacters) ? raw.hiddenCharacters : [])) {
    const name = clip(h, 40);
    const k = normName(name);
    if (!k || seenHidden.has(k)) continue;
    seenHidden.add(k);
    hiddenCharacters.push(name);
    if (hiddenCharacters.length >= 120) break;
  }
  const itemPhotos = {};
  if (raw.itemPhotos && typeof raw.itemPhotos === 'object') {
    for (const [k, v] of Object.entries(raw.itemPhotos)) {
      const key = normName(k), pid = clip(v, 80);
      if (key && pid) itemPhotos[key] = pid;
    }
  }
  return {
    version: 1,
    updatedAt: Number(raw.updatedAt) || 0,
    extractedFloor: Number.isInteger(raw.extractedFloor) ? raw.extractedFloor : -1,
    world: {
      time: clip(raw.world?.time || '', 60),
      weather: clip(raw.world?.weather || '', 40),
      location: clip(raw.world?.location || '', 60),
    },
    items, quests, places, notes, hiddenCharacters, itemPhotos,
    calendar: normalizeCalendarStore(raw.calendar),
  };
}

function resolveVnSprite(name, vnCast = [], vnWear = {}) {
  const key = normName(name);
  if (!key || !Array.isArray(vnCast)) return '';
  const entry = vnCast.find(c => normName(c?.name) === key || normName(c?.key) === key)
    || vnCast.find(c => isAliasMatch(name, c?.name) || isAliasMatch(name, c?.key));
  if (!entry) return '';
  const wornId = vnWear?.[entry.name] || vnWear?.[entry.key] || '';
  if (wornId && Array.isArray(entry.outfits)) {
    const outfit = entry.outfits.find(o => o?.id === wornId);
    const outfitSprite = outfit?.sprite || Object.values(outfit?.looks || {}).find(l => l?.sprite)?.sprite;
    if (outfitSprite) return outfitSprite;
  }
  if (entry.sprite) return entry.sprite;
  const firstLook = Object.values(entry.looks || {}).find(l => l?.sprite)?.sprite;
  if (firstLook) return firstLook;
  if (Array.isArray(entry.outfits)) {
    for (const o of entry.outfits) {
      const s = o?.sprite || Object.values(o?.looks || {}).find(l => l?.sprite)?.sprite;
      if (s) return s;
    }
  }
  return '';
}

function isUserName(name, userName) {
  const n = normName(name);
  if (!n) return false;
  return n === 'me' || n === '我' || n === '主角' || n === '玩家' || (!!userName && n === normName(userName));
}

function questStatusFromText(raw) {
  const s = String(raw || '');
  if (/失效|失败|放弃|过期|failed|expired|abandoned/i.test(s)) return 'failed';
  if (/已了|完成|已完成|达成|结束|done|completed|resolved/i.test(s)) return 'done';
  return 'active';
}

/** Merges MVU, prose status, Story facts (optional), phone assets & manual entries into one clean RPG HUD snapshot. */
export function buildJournalView({
  mvu = null,
  economyView = null,
  facts = [],
  manual = null,
  roles = [],
  vnCast = [],
  vnWear = {},
  spriteOf = name => resolveVnSprite(name, vnCast, vnWear),
  wears = [],
  chatNames = [],
  userName = '我',
  cardName = '',
  isGroupChat = false,
  pendingActions = [],
  totalFloors = 0,
} = {}) {
  const m = mvu?.hasData ? mvu : null;
  const eco = economyView?.hasData ? economyView : null;
  const store = normalizeManualStore(manual);
  const factCards = Array.isArray(facts) ? facts : [];
  const roleList = Array.isArray(roles) ? roles : [];
  const wearList = Array.isArray(wears) ? wears : [];

  const sources = [];
  if (eco) sources.push({ id: 'economy', label: `资产账本 · r${Number(eco.revision || 0)}` });
  if (m?.source === 'mvu') sources.push({ id: 'mvu', label: m.floor >= 0 ? `MVU · 第 ${m.floor + 1} 楼` : 'MVU 变量' });
  else if (m?.source === 'status') sources.push({ id: 'status', label: m.floor >= 0 ? `状态栏 · 第 ${m.floor + 1} 楼` : '正文状态栏' });
  if (factCards.length) sources.push({ id: 'story', label: `剧情 · ${factCards.length} 卡` });
  if (store.items.length || store.quests.length || store.places.length || Object.keys(store.notes).length) {
    sources.push({ id: 'manual', label: store.extractedFloor >= 0 ? `手账整理 · 第 ${store.extractedFloor + 1} 楼` : '手账记录' });
  }

  // World & Hero
  const heroWear = wearList.find(w => w?.owner === 'me')?.text || m?.hero?.outfit || '';
  const world = {
    time: m?.world?.time || store.world.time || '',
    weather: m?.world?.weather || store.world.weather || '',
    location: m?.world?.location || store.world.location || '',
    chapter: m?.world?.chapter || '',
    extras: m?.world?.extras || [],
  };
  const lookupSprite = candidates => {
    const tried = new Set();
    for (const raw of candidates) {
      const s = clip(raw, 40);
      if (!s || tried.has(s)) continue;
      tried.add(s);
      const hit = spriteOf(s);
      if (hit) return hit;
      const first = nameTokens(s)[0];
      if (first && first.length >= 2 && !tried.has(first)) {
        tried.add(first);
        const byFirst = spriteOf(first);
        if (byFirst) return byFirst;
      }
    }
    return '';
  };
  const hero = {
    name: userName || '我',
    sprite: lookupSprite([userName, 'me', '主角']),
    wear: heroWear,
    meters: m?.hero?.meters || [],
    stats: m?.hero?.stats || [],
    tags: m?.hero?.tags || [],
  };

  // Characters / Bonds (with smart short/full name alias merging — e.g. 夏尔 + 夏尔·凡多姆海恩)
  const hiddenCharKeys = new Set((store.hiddenCharacters || []).map(normName).filter(Boolean));
  const isHiddenChar = (name, aliases = null) => {
    if (!hiddenCharKeys.size) return false;
    const key = normName(name);
    if (key && hiddenCharKeys.has(key)) return true;
    if (aliases) {
      for (const a of aliases) if (hiddenCharKeys.has(a)) return true;
    }
    return false;
  };
  const charMap = new Map();
  const findRole = candidate => roleList.find(r => normName(r?.name) === normName(candidate))
    || roleList.find(r => isAliasMatch(candidate, r?.name))
    || null;
  const findWear = candidate => wearList.find(w => {
    const owner = String(w?.owner || '').replace(/^role:/, '');
    return owner && (normName(owner) === normName(candidate) || isAliasMatch(candidate, owner));
  })?.text || '';
  const findExistingChar = clean => {
    const key = normName(clean);
    if (charMap.has(key)) return charMap.get(key);
    for (const c of charMap.values()) {
      if (c.aliases.has(key)) return c;
    }
    const aliasHits = [];
    for (const c of charMap.values()) {
      if (isAliasMatch(clean, c.name) || [...c.aliasNames].some(al => isAliasMatch(clean, al))) {
        aliasHits.push(c);
      }
    }
    return aliasHits.length === 1 ? aliasHits[0] : null;
  };
  const ensureChar = name => {
    const clean = clip(name, 40);
    const key = normName(clean);
    if (!key || isUserName(clean, userName) || isPlaceholderJournalName(clean)) return null;
    const existing = findExistingChar(clean);
    if (existing) {
      existing.aliases.add(key);
      existing.aliasNames.add(clean);
      existing.name = pickDisplayName(existing.name, clean);
      if (existing.engine === 'none' || !existing.persona) {
        const route = findRole(clean);
        if (existing.engine === 'none' && route?.voice) existing.engine = route.engine;
        if (!existing.persona && route?.persona) existing.persona = clip(route.persona, 240);
      }
      if (!existing.wear) existing.wear = findWear(clean);
      if (!existing.sprite) existing.sprite = lookupSprite([existing.name, clean, ...existing.aliasNames]);
      return existing;
    }
    const route = findRole(clean);
    const displayName = pickDisplayName(clean, route?.name || '');
    const aliasNames = new Set([clean, displayName].filter(Boolean));
    const aliases = new Set([...aliasNames].map(normName).filter(Boolean));
    const entry = {
      id: key,
      name: displayName,
      aliases,
      aliasNames,
      engine: route?.voice ? route.engine : 'none',
      sprite: lookupSprite([displayName, clean, route?.name || '']),
      persona: clip(route?.persona || '', 240),
      meters: [],
      stats: [],
      tags: [],
      wear: findWear(displayName) || findWear(clean),
      location: '',
      mood: '',
      relation: '',
      situation: '',
      facts: {},
      relations: [],
      evidenceFloors: [],
      sources: new Set(),
      present: false,
    };
    charMap.set(key, entry);
    return entry;
  };

  // Seed from MVU characters
  for (const mc of (m?.characters || [])) {
    const c = ensureChar(mc.name);
    if (!c) continue;
    c.sources.add(m.source || 'mvu');
    c.meters.push(...(mc.meters || []));
    c.stats.push(...(mc.stats || []));
    c.tags.push(...(mc.tags || []));
    if (mc.location) c.location = mc.location;
    if (mc.outfit && !c.wear) c.wear = mc.outfit;
    if (mc.mood) c.mood = mc.mood;
    if (mc.relation) c.relation = mc.relation;
    if (mc.note) c.facts['备注'] = mc.note;
    if (mc.location && world.location && normName(mc.location) === normName(world.location)) c.present = true;
  }

  // Merge Story person & relationship cards
  const relCards = [];
  for (const card of factCards) {
    if (!card || !card.name) continue;
    if (card.kind === 'person') {
      if (isUserName(card.name, userName)) {
        if (!hero.tags.length && card.fields?.['处境']) hero.tags.push(clip(card.fields['处境'], 60));
        if (!hero.stats.length) {
          for (const fk of ['身份', '目标', '状态']) {
            if (card.fields?.[fk]) hero.stats.push({ key: fk, label: fk, value: clip(card.fields[fk], 28), note: '', delta: null });
          }
        }
        continue;
      }
      const c = ensureChar(card.name);
      if (!c) continue;
      for (const al of (Array.isArray(card.aliases) ? card.aliases : [])) {
        const cleanAl = clip(al, 40);
        const normAl = normName(cleanAl);
        if (normAl) {
          c.aliases.add(normAl);
          c.aliasNames.add(cleanAl);
        }
      }
      c.sources.add('story');
      for (const [fk, fv] of Object.entries(card.fields || {})) {
        if (fv && !c.facts[fk]) c.facts[fk] = String(fv);
      }
      if (!c.situation && card.fields?.['处境']) c.situation = String(card.fields['处境']);
      if (Array.isArray(card.evidenceFloors)) c.evidenceFloors.push(...card.evidenceFloors);
      for (const rel of (card.relations || [])) {
        if (rel?.target && rel?.rel) c.relations.push({ target: rel.target, rel: rel.rel });
      }
    } else if (card.kind === 'relationship') {
      relCards.push(card);
    }
  }
  for (const rc of relCards) {
    const pair = String(rc.fields?.['双方'] || rc.name || '');
    const currentRel = String(rc.fields?.['当前关系'] || rc.fields?.['基础关系'] || '');
    const attitude = String(rc.fields?.['态度'] || '');
    const matchInPair = c => [...c.aliasNames].find(an => an && pair.includes(an)) || '';
    for (const c of charMap.values()) {
      const matchedName = matchInPair(c);
      if (!matchedName) continue;
      if (isUserName(pair.replace(matchedName, '').replace(/[与和及&×\-—·\s]/g, ''), userName) || pair.includes(userName) || pair.includes('我')) {
        if (currentRel && !c.relation) c.relation = clip(currentRel, 36);
        if (attitude && !c.facts['态度']) c.facts['态度'] = attitude;
      } else {
        const other = [...charMap.values()].find(o => o !== c && matchInPair(o));
        if (other) c.relations.push({ target: other.name, rel: clip(currentRel || '关联', 24) });
      }
    }
  }

  // Merge independent journal notes/extracts for characters
  for (const [name, note] of Object.entries(store.notes)) {
    const c = ensureChar(name);
    if (!c) continue;
    c.sources.add(note.from || 'manual');
    if (note.situation && !c.situation) c.situation = note.situation;
    if (note.attitude && !c.relation) c.relation = note.attitude;
    if (note.goal && !c.facts['目标']) c.facts['目标'] = note.goal;
    if (note.secret && !c.facts['认知']) c.facts['认知'] = note.secret;
    if (note.memo) c.facts['手账备注'] = note.memo;
  }

  // Seed from current chat speakers / mentioned roles (strictly scoped to THIS chat, never global VN cast)
  const mentionedList = Array.isArray(chatNames) ? chatNames : [];
  for (const raw of mentionedList) {
    const c = ensureChar(raw);
    if (c && !c.sources.size) c.sources.add('role');
  }
  const isCardMainName = name => !!(cardName && !isGroupChat && !isUserName(cardName, userName)
    && !isNonPersonCardName(cardName)
    && (normName(name) === normName(cardName) || isAliasMatch(name, cardName)));
  // Ensure the active solo card's main character appears when present or when no MVU/story cast has superseded it,
  // unless the card name is clearly a simulator/system/world title rather than a character.
  if (cardName && !isGroupChat && !isUserName(cardName, userName)) {
    const existing = findExistingChar(cardName);
    const isWorldPlace = normName(cardName) === normName(world.location);
    const isNonPerson = isNonPersonCardName(cardName) && !findRole(cardName);
    if (existing) {
      ensureChar(cardName);
    } else if (!isNonPerson && (!charMap.size || (!m && !factCards.length && !isWorldPlace))) {
      const c = ensureChar(cardName);
      if (c && !c.sources.size) c.sources.add('card');
    }
  }
  // Remove characters explicitly hidden from this chat's Journal (never deletes Role App or tavern data),
  // and absorb their canonical/alias keys into hiddenCharKeys so places.people & bond-graph stay completely consistent.
  const hiddenCharDisplay = [...(store.hiddenCharacters || [])];
  if (hiddenCharKeys.size) {
    for (const [ck, c] of [...charMap.entries()]) {
      if (isHiddenChar(c.name, c.aliases)) {
        const nk = normName(c.name);
        if (nk) hiddenCharKeys.add(nk);
        if (c.name && !hiddenCharDisplay.includes(c.name)) hiddenCharDisplay.push(c.name);
        for (const al of c.aliases || []) {
          const ak = normName(al);
          if (ak) hiddenCharKeys.add(ak);
        }
        for (const al of c.aliasNames || []) {
          const ak = normName(al);
          if (ak) hiddenCharKeys.add(ak);
          if (al && !hiddenCharDisplay.includes(al)) hiddenCharDisplay.push(al);
        }
        charMap.delete(ck);
      }
    }
  }

  // Items / Bag (Phase D: separate by holder & container, preserve 0 & unknown, respect authority precedence)
  const itemMap = new Map();
  const authorityRankOf = src => (src === 'economy' ? 3 : src === 'mvu' ? 2 : src === 'status' ? 1 : 0);
  const normalizeItemCount = (rawCount, fallback = 1) => {
    if (rawCount === null) return null;
    if (rawCount === undefined || rawCount === '') return fallback;
    const n = Number(rawCount);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return Math.floor(n);
  };
  const addItem = ({
    id,
    name,
    count,
    owner = 'me',
    holder = '',
    container = '背包',
    containerId = 'bag',
    kind = 'stack',
    loan = null,
    authority = '',
    syncStatus = '',
    sourceFloor = -1,
    description = '',
    significance = '',
    isNew = false,
    source = 'mvu',
    manualId = '',
    evidenceFloors = [],
  }) => {
    const clean = clip(name, 60);
    const key = normName(clean);
    if (!key || (source !== 'manual' && isPlaceholderEntityName(clean))) return;
    const rawOwner = isUserName(owner, userName) ? 'me' : clip(owner, 40);
    const ownerChar = rawOwner && rawOwner !== 'me' ? findExistingChar(rawOwner) : null;
    const ownerNorm = (ownerChar ? ownerChar.name : rawOwner) || 'me';
    const rawHolder = holder ? (isUserName(holder, userName) ? 'me' : clip(holder, 40)) : ownerNorm;
    const holderChar = rawHolder && rawHolder !== 'me' ? findExistingChar(rawHolder) : null;
    const holderNorm = (holderChar ? holderChar.name : rawHolder) || ownerNorm;
    const containerNorm = normName(containerId || container) || 'bag';
    const mapKey = kind === 'instance' && id
      ? `inst:${String(id)}`
      : `${key}|${normName(holderNorm)}|${containerNorm}`;
    const incomingRank = authorityRankOf(source);
    const parsedCount = normalizeItemCount(count, source === 'story' ? null : 1);

    const existing = itemMap.get(mapKey);
    if (existing) {
      if (incomingRank > existing._authorityRank && parsedCount !== undefined) {
        existing.count = parsedCount;
        existing.unknown = parsedCount === null;
        existing.exhausted = parsedCount === 0;
        existing.usable = parsedCount !== null && parsedCount > 0;
        existing._authorityRank = incomingRank;
        if (authority) existing.authority = authority;
        if (syncStatus) existing.syncStatus = syncStatus;
        if (loan !== undefined) existing.loan = loan;
      } else if (source === 'manual' && parsedCount !== null && existing.count !== parsedCount) {
        // Preserve old manual record metadata without letting it overwrite an authoritative confirmed balance!
        existing.manualRecordCount = parsedCount;
      }
      if (!existing.description && description) existing.description = clip(description, 220);
      if (!existing.significance && significance) existing.significance = clip(significance, 160);
      if (isNew) existing.isNew = true;
      if (manualId) existing.manualId = manualId;
      existing.sources.add(source);
      if (evidenceFloors.length) existing.evidenceFloors.push(...evidenceFloors);
      return;
    }

    // P1-4 (D-04): When a narrative story item card describes lore for an item already tracked by one or more
    // high-authority entries (`economy` / `mvu`), enrich those entries instead of fabricating a fake `me count=1` row!
    if (source === 'story') {
      const highAuthSameName = [...itemMap.values()].filter(it => normName(it.name) === key && it._authorityRank >= 2);
      if (highAuthSameName.length > 0) {
        const holderMatches = highAuthSameName.filter(it => normName(it.holder || it.owner) === normName(holderNorm));
        const targets = holderMatches.length > 0 ? holderMatches : highAuthSameName;
        for (const target of targets) {
          if (!target.description && description) target.description = clip(description, 220);
          if (!target.significance && significance) target.significance = clip(significance, 160);
          target.sources.add('story');
          if (evidenceFloors.length) target.evidenceFloors.push(...evidenceFloors);
        }
        return;
      }
    }

    const finalCount = parsedCount === null && source === 'story' ? 1 : parsedCount;
    itemMap.set(mapKey, {
      id: id || mapKey,
      name: clean,
      kind,
      count: finalCount,
      unknown: finalCount === null,
      exhausted: finalCount === 0,
      usable: finalCount !== null && finalCount > 0,
      owner: ownerNorm,
      holder: holderNorm,
      container: clip(container || '背包', 40) || '背包',
      containerId: containerNorm,
      ...(loan ? { loan } : {}),
      ...(authority ? { authority } : {}),
      ...(syncStatus ? { syncStatus } : {}),
      ...(Number.isInteger(sourceFloor) && sourceFloor >= 0 ? { sourceFloor } : {}),
      description: clip(description, 220),
      significance: clip(significance, 160),
      isNew: !!isNew,
      manualId,
      evidenceFloors: [...evidenceFloors],
      sources: new Set([source]),
      _authorityRank: incomingRank,
    });
  };
  for (const it of (eco?.items || [])) addItem({ ...it, source: 'economy' });
  for (const it of (m?.items || [])) addItem({ ...it, source: m.source || 'mvu' });
  for (const card of factCards.filter(c => c?.kind === 'item')) {
    addItem({
      name: card.name,
      owner: card.fields?.['持有者'] || 'me',
      description: card.fields?.['描述'] || '',
      significance: card.fields?.['意义'] || '',
      source: 'story',
      evidenceFloors: card.evidenceFloors || [],
    });
  }
  for (const it of store.items) addItem({ ...it, manualId: it.id, source: it.from || 'manual' });

  // Quests / Threads
  const questMap = new Map();
  const addQuest = ({ id, name, status = 'active', description = '', deadline = '', cause = '', result = '', participants = [], visibility = '', public: isPublic = false, isSecret = false, source = 'mvu', manualId = '', evidenceFloors = [] }) => {
    const clean = clip(name, 80);
    const key = normName(clean);
    if (!key || (source !== 'manual' && isPlaceholderEntityName(clean))) return;
    const existing = questMap.get(key);
    if (existing) {
      if (!existing.description && description) existing.description = description;
      if (!existing.deadline && deadline) existing.deadline = deadline;
      if (!existing.cause && cause) existing.cause = cause;
      if (!existing.result && result) existing.result = result;
      existing.participants = [...new Set([...existing.participants, ...participants])];
      if (!existing.visibility && visibility) existing.visibility = visibility;
      if (isPublic) existing.public = true;
      if (isSecret) existing.isSecret = true;
      if (manualId) existing.manualId = manualId;
      existing.sources.add(source);
      if (evidenceFloors.length) existing.evidenceFloors.push(...evidenceFloors);
      return;
    }
    questMap.set(key, {
      id: id || key,
      name: clean,
      status,
      description: clip(description, 260),
      deadline: clip(deadline, 40),
      cause: clip(cause, 140),
      result: clip(result, 140),
      participants: participants.filter(Boolean),
      ...(visibility ? { visibility } : {}),
      ...(isPublic ? { public: true } : {}),
      ...(isSecret ? { isSecret: true } : {}),
      manualId,
      evidenceFloors: [...evidenceFloors],
      sources: new Set([source]),
    });
  };
  for (const q of (m?.quests || [])) addQuest({ ...q, source: m.source || 'mvu' });
  for (const card of factCards.filter(c => c?.kind === 'thread')) {
    const parts = String(card.fields?.['参与者'] || '').split(/[、,，;；\s]+/).map(s => s.trim()).filter(Boolean);
    addQuest({
      name: card.name,
      status: questStatusFromText(card.fields?.['状态']),
      description: card.fields?.['内容'] || '',
      deadline: card.fields?.['期限'] || '',
      cause: card.fields?.['起因'] || '',
      result: card.fields?.['结果'] || '',
      participants: parts,
      source: 'story',
      evidenceFloors: card.evidenceFloors || [],
    });
  }
  for (const q of store.quests) addQuest({ ...q, manualId: q.id, source: q.from || 'manual' });

  // Places / World
  const placeMap = new Map();
  const filterVisiblePeople = list => (Array.isArray(list) ? list : [])
    .filter(Boolean)
    .filter(name => !hiddenCharKeys.has(normName(name)));
  const addPlace = ({ id, name, description = '', isCurrent = false, people = [], source = 'mvu', manualId = '', evidenceFloors = [] }) => {
    const clean = clip(name, 50);
    const key = normName(clean);
    if (!key || (source !== 'manual' && isPlaceholderEntityName(clean))) return;
    const cur = isCurrent || (!!world.location && normName(world.location) === key);
    const visiblePeople = filterVisiblePeople(people);
    const existing = placeMap.get(key);
    if (existing) {
      if (!existing.description && description) existing.description = description;
      if (cur) existing.isCurrent = true;
      existing.people = [...new Set([...existing.people, ...visiblePeople])];
      if (manualId) existing.manualId = manualId;
      existing.sources.add(source);
      if (evidenceFloors.length) existing.evidenceFloors.push(...evidenceFloors);
      return;
    }
    placeMap.set(key, {
      id: id || key,
      name: clean,
      description: clip(description, 220),
      isCurrent: cur,
      people: visiblePeople,
      manualId,
      evidenceFloors: [...evidenceFloors],
      sources: new Set([source]),
    });
  };
  for (const p of (m?.places || [])) addPlace({ ...p, source: m.source || 'mvu' });
  for (const card of factCards.filter(c => c?.kind === 'place')) {
    const people = String(card.fields?.['常在此处'] || '').split(/[、,，;；\s]+/).map(s => s.trim()).filter(Boolean);
    addPlace({
      name: card.name,
      description: card.fields?.['描述'] || '',
      people,
      source: 'story',
      evidenceFloors: card.evidenceFloors || [],
    });
  }
  for (const p of store.places) addPlace({ ...p, manualId: p.id, source: p.from || 'manual' });
  // Backfill characters currently at a known place
  for (const c of charMap.values()) {
    if (!c.location || hiddenCharKeys.has(normName(c.name))) continue;
    const pk = normName(c.location);
    if (!placeMap.has(pk)) addPlace({ name: c.location, people: [c.name], source: 'mvu' });
    else if (!placeMap.get(pk).people.includes(c.name)) placeMap.get(pk).people.push(c.name);
  }

  // Finalize arrays & resolve cross-links on characters
  const items = [...itemMap.values()].map(x => {
    const { _authorityRank: _rank, ...rest } = x;
    return {
      ...rest,
      photoId: store.itemPhotos?.[normName(x.name)] || '',
      sources: [...x.sources],
      evidenceFloors: [...new Set(x.evidenceFloors)].sort((a, b) => b - a),
    };
  });
  const itemNamesSet = new Set(items.map(it => normName(it.name)).filter(Boolean));
  const quests = [...questMap.values()].map(x => ({
    ...x,
    sources: [...x.sources],
    evidenceFloors: [...new Set(x.evidenceFloors)].sort((a, b) => b - a),
  })).sort((a, b) => ({ active: 0, done: 1, failed: 2 }[a.status] ?? 9) - ({ active: 0, done: 1, failed: 2 }[b.status] ?? 9));
  const places = [...placeMap.values()].map(x => ({
    ...x,
    sources: [...x.sources],
    evidenceFloors: [...new Set(x.evidenceFloors)].sort((a, b) => b - a),
  })).sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));

  const dedupeByKey = list => {
    const out = [], seen = new Set();
    for (const entry of (list || [])) {
      const k = normName(entry?.key || entry?.label || '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(entry);
    }
    return out;
  };
  const characters = [...charMap.values()].map(c => {
    const { aliases: _aliases, aliasNames: _aliasNames, ...plain } = c;
    const uniqueRels = [];
    const seenRel = new Set();
    for (const r of c.relations) {
      const resolvedChar = findExistingChar(r.target);
      const targetName = resolvedChar ? resolvedChar.name : r.target;
      const tk = resolvedChar ? resolvedChar.id : normName(r.target);
      if (resolvedChar === c) continue;
      const k = `${tk}:${r.rel}`;
      if (seenRel.has(k)) continue;
      seenRel.add(k);
      const targetKind = resolvedChar ? 'char' : itemNamesSet.has(tk) ? 'item' : placeMap.has(tk) ? 'place' : '';
      uniqueRels.push({ target: targetName, rel: r.rel, targetKind, targetId: targetKind ? tk : '' });
    }
    const meters = dedupeByKey(c.meters);
    const stats = dedupeByKey(c.stats);
    return {
      ...plain,
      meters,
      stats,
      tags: [...new Set(c.tags)].slice(0, 6),
      relations: uniqueRels.slice(0, 10),
      sources: [...c.sources],
      evidenceFloors: [...new Set(c.evidenceFloors)].sort((a, b) => b - a),
      primaryMeter: meters[0] || null,
    };
  }).sort((a, b) => {
    const score = x => (x.present ? 40 : 0)
      + (x.meters.length ? 30 : 0)
      + (isCardMainName(x.name) ? 22 : 0)
      + (x.sources.includes('mvu') || x.sources.includes('story') ? 15 : 0)
      + (x.sprite ? 5 : 0);
    return score(b) - score(a);
  });

  const hasContent = !!(eco || m || factCards.length || store.items.length || store.quests.length || store.places.length || Object.keys(store.notes).length);

  return {
    hasContent,
    totalFloors,
    userName: userName || '我',
    sources,
    world,
    hero,
    deltas: m?.deltas || [],
    otherGroups: m?.otherGroups || [],
    characters,
    hiddenCharacters: hiddenCharDisplay,
    items,
    quests,
    places,
    ...(eco ? { economy: { wallets: eco.wallets, pending: eco.pending, recentChanges: eco.recentChanges, revision: eco.revision } } : {}),
    pendingActions: Array.isArray(pendingActions) ? pendingActions : [],
  };
}

const JOURNAL_PUBLIC_PARTICIPANT_RE = /^(?:全员|所有人|全体|大家|众人|公开|公共|全体成员|everyone|all|public)$/i;
const JOURNAL_PUBLIC_SCOPE_RE = /(?:全城|公开|公告|全员|众人|大家|庙会|集市|庆典|祭典|公开活动|广播|通告)/;
const JOURNAL_SECRET_QUEST_RE = /(?:暗中|偷偷|私下|悄悄|秘密|隐瞒|瞒着|密室|潜入|暗语|密信|密谋|第四面墙|不知情|仅.{1,10}(?:知情|知道|知晓)|偷取|灭口)/;

/** Compact RPG status snippet fed into phone chat replies so contacts stay aware of MVU affection, time & place. */
export function journalChatContext(view, memberNames = [], options = {}) {
  if (!view || !view.hasContent) return '';
  const members = [...new Set((Array.isArray(memberNames) ? memberNames : []).map(n => String(n || '').trim()).filter(Boolean))];
  const viewCharNames = (view.characters || []).map(c => String(c?.name || '').trim()).filter(Boolean);
  const knownPeople = [...new Set([...viewCharNames, ...(Array.isArray(options?.knownPeople) ? options.knownPeople : [])])];
  const aliasesByName = options?.aliasesByName instanceof Map ? options.aliasesByName : new Map();
  const homonymNames = options?.homonymNames instanceof Set
    ? options.homonymNames
    : new Set(Array.isArray(options?.homonymNames) ? options.homonymNames : []);
  const boundNames = options?.boundNames instanceof Set
    ? options.boundNames
    : new Set([...viewCharNames.map(normName).filter(Boolean), ...(Array.isArray(options?.boundNames) ? options.boundNames : [])]);

  const memberTokensFor = name => {
    const norm = normName(name);
    if (!norm) return new Set();
    if (homonymNames.has(norm)) return new Set();
    const list = aliasesByName.get(norm) || [name];
    return new Set([norm, ...list.map(normName).filter(Boolean)]);
  };
  const memberTokenSets = members.map(name => ({ name, norm: normName(name), tokens: memberTokensFor(name), bound: boundNames.has(normName(name)) }));
  const wanted = new Set(memberTokenSets.flatMap(m => [m.norm, ...m.tokens]).filter(Boolean));
  const audienceMode = !members.length
    ? 'omniscient'
    : (options?.mode || (members.length > 1 ? 'group_intersection' : 'character'));
  const audience = audienceMode === 'omniscient'
    ? null
    : { mode: audienceMode, character: members[0], characters: members };
  const peopleInfo = { knownPeople, aliasesByName, homonymNames, boundNames };

  const parts = [];
  const env = [
    view.world?.time ? `时间：${view.world.time}` : '',
    view.world?.weather ? `天气：${view.world.weather}` : '',
    view.world?.location ? `地点：${view.world.location}` : '',
  ].filter(Boolean);
  if (env.length) parts.push(env.join(' · '));
  if (view.calendar?.configured) {
    const cfg = view.calendar.config;
    const todayKey = makeDateKey(cfg);
    const calLine = `当前历法日期：${formatCalendarDate(cfg, todayKey, { includePeriod: true })}`;
    const todayItems = itemsForDate(view.calendar, todayKey);
    const visibleSchedules = todayItems.schedules.filter(s => {
      if (s.done) return false;
      if (!audience) return true;
      const whoRaw = String(s.who || '').trim();
      if (whoRaw && !JOURNAL_PUBLIC_PARTICIPANT_RE.test(whoRaw)) {
        const userNorm = normName(view.userName || '我');
        const knownTokenPool = new Set([
          userNorm, normName('我'), normName('你'),
          ...knownPeople.map(normName).filter(Boolean),
          ...memberTokenSets.flatMap(m => [...m.tokens]),
        ]);
        const rawTokens = whoRaw
          .split(/[、,，;；|｜/／&＆+＋\s]+/)
          .map(s => s.trim())
          .filter(Boolean);
        // Only split on Chinese conjunctions (和/与/跟/同) when BOTH halves match known person names,
        // so single names containing those characters (e.g. 金和、和泉、周同、陆与) are never mangled.
        const splitWho = [];
        for (const tok of rawTokens) {
          const wholeNorm = normName(tok);
          if (knownTokenPool.has(wholeNorm)) {
            splitWho.push(wholeNorm);
            continue;
          }
          const conjParts = tok.split(/[和与跟同]/).map(normName).filter(Boolean);
          if (conjParts.length >= 2 && conjParts.every(p => knownTokenPool.has(p))) {
            splitWho.push(...conjParts);
          } else if (wholeNorm) {
            splitWho.push(wholeNorm);
          }
        }
        const whoParties = splitWho.filter(n => n && n !== userNorm && n !== normName('我') && n !== normName('你'));
        if (whoParties.length) {
          if (!memberTokenSets.length) return false;
          const allInvolved = memberTokenSets.every(m => m.tokens.size > 0 && whoParties.some(p => m.tokens.has(p)));
          if (!allInvolved) return false;
        }
      }
      return filterTextForAudience(`${s.title || ''} ${s.note || ''}`, audience, peopleInfo).allowed;
    }).slice(0, 2);
    const visibleInvites = todayItems.invites.filter(iv => {
      if (iv.status !== 'pending' && iv.status !== 'accepted') return false;
      if (!memberTokenSets.length) return true;
      const fromNorm = normName(iv.from || '');
      const toNorm = normName(iv.to || '');
      const userNorm = normName(view.userName || '我');
      const otherParties = [fromNorm, toNorm].filter(n => n && n !== userNorm && n !== normName('我') && n !== normName('你'));
      if (!otherParties.length) {
        return filterTextForAudience(`${iv.title || ''} ${iv.note || ''}`, audience, peopleInfo).allowed;
      }
      // Every member in this DM / group must be party to the invite so private invites never leak across contacts.
      return memberTokenSets.every(m => m.tokens.size > 0 && otherParties.some(p => m.tokens.has(p)))
        && filterTextForAudience(`${iv.title || ''} ${iv.note || ''}`, audience, peopleInfo).allowed;
    }).slice(0, 2);
    const pub = [
      ...visibleSchedules.map(s => s.title),
      ...visibleInvites.map(iv => `约定：${iv.title}`),
    ];
    parts.push(pub.length ? `${calLine}（今日相关日程：${pub.join('、')}）` : calLine);
  }
  const chars = (view.characters || []).filter(c => !wanted.size || wanted.has(normName(c.name))).slice(0, 4);
  for (const c of chars) {
    const bits = [];
    if (c.primaryMeter) bits.push(`${c.primaryMeter.label} ${c.primaryMeter.display}`);
    if (c.relation) {
      const relCheck = audience ? filterTextForAudience(c.relation, audience, peopleInfo) : { allowed: true, text: c.relation };
      if (relCheck.allowed && relCheck.text) bits.push(relCheck.text);
    }
    if (c.mood) bits.push(`情绪：${c.mood}`);
    if (c.situation) {
      const sitCheck = audience ? filterTextForAudience(c.situation, audience, peopleInfo) : { allowed: true, text: c.situation };
      if (sitCheck.allowed && sitCheck.text) bits.push(clip(sitCheck.text, 48));
    }
    if (bits.length) parts.push(`${c.name}（${bits.join('，')}）`);
  }

  const questAllowedForMembers = q => {
    if (!memberTokenSets.length) return true;
    const questFullText = [q.name, q.description, q.cause, q.result].filter(Boolean).join('；');
    const rawParts = (Array.isArray(q.participants) ? q.participants : []).map(p => String(p || '').trim()).filter(Boolean);
    const isExplicitPublic = q.visibility === 'public' || q.public === true || rawParts.some(p => JOURNAL_PUBLIC_PARTICIPANT_RE.test(p));
    const isExplicitPrivate = q.visibility === 'private' || q.isSecret === true;

    if (rawParts.length > 0) {
      if (isExplicitPublic && !isExplicitPrivate) {
        return !audience || filterTextForAudience(questFullText, audience, peopleInfo).allowed;
      }
      const partNorms = new Set(rawParts.map(normName).filter(Boolean));
      const allParticipating = memberTokenSets.every(m => m.tokens.size > 0 && [...m.tokens].some(tok => partNorms.has(tok)));
      if (!allParticipating) return false;
      if (!audience) return true;
      // Members are explicitly listed as participants: pass participant context so legitimate shared
      // covert quests (e.g. "暗中护送...") stay visible to their own participants while still blocking
      // explicit exclusions like "瞒着林晚".
      return filterTextForAudience(`${rawParts.join('、')}共同参与并知情：${questFullText}`, audience, peopleInfo).allowed;
    }

    if (audience) {
      const textCheck = filterTextForAudience(questFullText, audience, peopleInfo);
      if (!textCheck.allowed) return false;
    }

    // Empty `participants`: NEVER blindly infer public! Check explicit visibility, secrecy cues,
    // character mentions, and legacy bound-scene linkage conservatively.
    if (isExplicitPrivate) return false;
    if (isExplicitPublic) return !JOURNAL_SECRET_QUEST_RE.test(questFullText);
    if (JOURNAL_SECRET_QUEST_RE.test(questFullText)) return false;

    const normText = normName(questFullText);
    const textMentionsMember = m => m.tokens.size > 0 && [...m.tokens].some(tok => tok.length >= 2 && normText.includes(tok));
    const allMembersMentioned = memberTokenSets.every(textMentionsMember);
    if (allMembersMentioned) return true;

    // Reject if quest text explicitly names other story characters not in this chat/group.
    const otherKnownNames = knownPeople.filter(n => {
      const nn = normName(n);
      return nn.length >= 2 && !wanted.has(nn);
    });
    if (otherKnownNames.some(n => normText.includes(normName(n)))) return false;

    // Unbound contacts (not present in story cast) never receive unattributed quests without explicit public scope.
    if (memberTokenSets.some(m => !m.bound || m.tokens.size === 0)) return false;

    // Explicit public world-level event wording without secrecy cues.
    if (JOURNAL_PUBLIC_SCOPE_RE.test(questFullText)) return true;

    // Legacy MVU / extracted scene-linked non-secret quest: allow only when EVERY member is linked
    // to a place/location named in the quest (e.g. legacy "查清仓库异响" while member is at "旧仓库").
    const places = Array.isArray(view.places) ? view.places : [];
    const currentLoc = normName(view.world?.location || '');
    const memberPlaces = m => {
      const set = new Set();
      for (const p of places) {
        const pPeople = (Array.isArray(p.people) ? p.people : []).map(normName);
        if (pPeople.some(pn => m.tokens.has(pn))) {
          const pn = normName(p.name);
          if (pn.length >= 2) set.add(pn);
        }
      }
      const ch = (view.characters || []).find(c => m.tokens.has(normName(c.name)));
      if (ch?.location) {
        const ln = normName(ch.location);
        if (ln.length >= 2) set.add(ln);
      }
      if (ch?.present && currentLoc.length >= 2) set.add(currentLoc);
      return set;
    };
    const placeOverlap = (placeNorm, textNorm) => {
      if (textNorm.includes(placeNorm)) return true;
      // Match meaningful 2+ char suffix/stem of place name (e.g., "旧仓库" <-> "仓库")
      if (placeNorm.length >= 3 && textNorm.includes(placeNorm.slice(1))) return true;
      return false;
    };
    return memberTokenSets.every(m => {
      if (textMentionsMember(m)) return true;
      const pSet = memberPlaces(m);
      return [...pSet].some(pNorm => placeOverlap(pNorm, normText));
    });
  };

  const activeQuests = (view.quests || []).filter(q => q.status === 'active' && questAllowedForMembers(q)).slice(0, 2);
  if (activeQuests.length) parts.push(`进行中目标：${activeQuests.map(q => q.name).join('、')}`);
  if (!parts.length) return '';
  return `【当前手账状态 · 仅作背景参考】\n${parts.join('\n')}`;
}

/** One-shot system prompt injected into the next genuine story reply when the user queues actions from Journal. */
export function journalActionPrompt(actions = [], userName = '我') {
  const list = (Array.isArray(actions) ? actions : []).filter(a => a && a.label);
  if (!list.length) return '';
  const lines = list.map(a => {
    const note = a.note ? `（${clip(a.note, 80)}）` : '';
    if (a.kind === 'item') return `- ${userName}打算在接下来的互动中出示或使用「${clip(a.label, 60)}」${note}`;
    if (a.kind === 'place') return `- ${userName}打算前往「${clip(a.label, 50)}」${note}`;
    if (a.kind === 'quest') return `- ${userName}打算推进线索/任务「${clip(a.label, 80)}」${note}`;
    if (['calendar', 'plotline', 'invite', 'timeskip'].includes(a.kind)) return formatCalendarDirectorLine(a, userName);
    return `- ${userName}打算推进线索/任务「${clip(a.label, 80)}」${note}`;
  });
  return `【手账行动意向（仅本轮参考）】\n${lines.join('\n')}\n请自然地把以上行动融入本轮剧情发展，无需生硬复述本提示。`;
}

/** On-demand extraction prompt for users who don't use Story App and play non-MVU prose cards. */
export function buildJournalExtractPrompt({ recentMessages = [], userName = '我', cardName = '' } = {}) {
  const transcript = recentMessages.map(m => `[第 ${m.floor + 1} 楼 · ${m.speaker}] ${clip(m.text, 900)}`).join('\n\n');
  return [
    {
      role: 'system',
      content: [
        '你是 RPG 手账整理助手。根据提供的最近剧情，提取当前客观状态并只输出一个合法 JSON 对象，不要输出任何额外说明或 Markdown 之外的废话。',
        'JSON 结构如下（没有信息的数组留空 []，字符串留空 ""）：',
        '{"world":{"time":"","weather":"","location":""},"characters":[{"name":"角色名","situation":"当前处境与位置","attitude":"对主角的关系或态度","goal":"当前目标","secret":"已知的秘密或误解"}],"items":[{"name":"物品名","count":1,"owner":"me 或持有者名","description":"简短描述"}],"quests":[{"name":"任务或未了线索","status":"active|done|failed","description":"内容","deadline":"期限"}],"places":[{"name":"地点名","description":"简短描述","isCurrent":false,"people":["常在角色"]}]}',
        `注意：主角是「${userName}」，不要把主角放进 characters；物品如果是主角随身携带的，owner 填 "me"。只写正文里明确出现过的真实对象，不要抄写示例占位词（如“角色名/名字/物品名/地点名”），没有真实内容就留空数组 []。`,
      ].join('\n'),
    },
    {
      role: 'user',
      content: `角色卡：${cardName || '当前故事'}\n\n最近剧情：\n${transcript}`,
    },
  ];
}

export function parseJournalExtractReply(raw) {
  const source = String(raw || '').trim();
  const extracted = extractJsonObjectSlice(source);
  if (!extracted.json) {
    if (hasUnclosedReasoningBlock(source) || extracted.truncated) {
      throw Error('手账整理的模型回复在中途截断（可能达到输出上限），本次未改动已有手账，请重试');
    }
    throw Error('模型返回里没有找到可解析的 JSON，请重试');
  }
  let parsed;
  try {
    parsed = JSON.parse(extracted.json);
  } catch {
    try {
      parsed = parseLooseObject(extracted.json);
    } catch {
      if (hasUnclosedReasoningBlock(source) || extracted.truncated) {
        throw Error('手账整理的模型回复在中途截断（可能达到输出上限），本次未改动已有手账，请重试');
      }
      throw Error('手账整理返回的 JSON 格式有误，请重试');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('手账整理结果格式无效');
  const notes = {};
  for (const c of (Array.isArray(parsed.characters) ? parsed.characters : [])) {
    const cname = clip(c?.name || '', 40);
    if (!cname || isPlaceholderJournalName(cname)) continue;
    notes[cname] = {
      situation: clip(c.situation || '', 180),
      attitude: clip(c.attitude || '', 120),
      goal: clip(c.goal || '', 140),
      secret: clip(c.secret || '', 160),
      memo: '',
      from: 'extract',
    };
  }
  return normalizeManualStore({
    updatedAt: Date.now(),
    world: parsed.world || {},
    items: (Array.isArray(parsed.items) ? parsed.items : []).map(x => ({ ...x, from: 'extract', at: Date.now() })),
    quests: (Array.isArray(parsed.quests) ? parsed.quests : []).map(x => ({ ...x, from: 'extract', at: Date.now() })),
    places: (Array.isArray(parsed.places) ? parsed.places : []).map(x => ({ ...x, from: 'extract', at: Date.now() })),
    notes,
  });
}

// Cross-App Shared Life Memory Feed (0-API, space-isolated, strict awareness boundary).
// Pure module: zero DOM, zero network.
// Records lightweight phone life events (board game wins, wardrobe outfits, bookshelf co-reading,
// music/Bilibili co-watching, calendar invites, mini-game & Antarctic milestones, drawn art)
// and filters them strictly by 知情范围 before injecting into Chat, Calls, Moments, or Peek Phone.

const STORAGE_KEY = 'st-iphonie-life-memory-v1';
const MAX_EVENTS_PER_SPACE = 36;
const MAX_SPACES = 24;
const DEDUP_WINDOW_MS = 3 * 60 * 1000;

export const LIFE_EVENT_KINDS = Object.freeze({
  game: '小游戏',
  outfit: '衣柜穿搭',
  bookshelf: '书架共读',
  music: '音乐共听',
  bilibili: '一起看视频',
  calendar: '日历邀约',
  photo: '手账与绘图',
  antarctic: '南极结界',
});

const clip = (s, max = 96) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
};

const normActor = s => String(s || '')
  .trim()
  .toLowerCase()
  .replace(/[\s「」『』“”"'·・•‧,，。.、()（）【】[\]]+/g, '');

function actorMatches(eventActor, memberName) {
  const a = normActor(eventActor);
  const b = normActor(memberName);
  if (!a || !b) return false;
  return a === b;
}

function relativeTimeLabel(at, now = Date.now()) {
  const diffSec = Math.max(0, Math.floor((now - (Number(at) || now)) / 1000));
  if (diffSec < 120) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const days = Math.floor(hrs / 24);
  return `${days} 天前`;
}

export function normalizeLifeEvent(raw, { space = 'default', now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const text = clip(raw.text || '', 96);
  if (!text) return null;
  const kind = LIFE_EVENT_KINDS[raw.kind] ? raw.kind : 'game';
  const scope = ['direct', 'public', 'private'].includes(raw.scope) ? raw.scope : 'public';
  const actors = Array.isArray(raw.actors)
    ? [...new Set(raw.actors.map(x => clip(x, 36)).filter(Boolean))].slice(0, 8)
    : [];
  const cleanSpace = clip(raw.space || space || 'default', 96) || 'default';
  return {
    id: String(raw.id || '').trim().slice(0, 48) || `lm_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    at: Number.isFinite(Number(raw.at)) && Number(raw.at) > 0 ? Number(raw.at) : now,
    space: cleanSpace,
    kind,
    scope,
    actors,
    text,
    dedupKey: clip(raw.dedupKey || '', 72),
  };
}

/**
 * Space-scoped ring-buffered life memory store backed by optional Web Storage (with safe memory fallback).
 */
export function createLifeMemoryStore({ storage = null, scope = '', now = () => Date.now() } = {}) {
  const cleanScope = String(scope || '').trim();
  const storageKey = cleanScope ? `${STORAGE_KEY}:${cleanScope}` : STORAGE_KEY;
  const spaces = new Map(); // spaceKey -> { updatedAt, events: LifeEvent[] }

  function ingestObject(parsed, { replace = false } = {}) {
    if (replace) spaces.clear();
    if (!parsed || typeof parsed !== 'object') return;
    for (const [k, entry] of Object.entries(parsed)) {
      if (!entry || !Array.isArray(entry.events)) continue;
      const cleanEvents = entry.events
        .map(e => normalizeLifeEvent(e, { space: k, now: e?.at || now() }))
        .filter(Boolean)
        .slice(-MAX_EVENTS_PER_SPACE);
      if (!cleanEvents.length) continue;
      const prev = spaces.get(k);
      if (!prev || replace) {
        spaces.set(k, { updatedAt: Number(entry.updatedAt) || cleanEvents.at(-1).at, events: cleanEvents });
      } else {
        const byId = new Map(prev.events.map(e => [e.id, e]));
        for (const e of cleanEvents) byId.set(e.id, e);
        const merged = [...byId.values()].sort((a, b) => a.at - b.at).slice(-MAX_EVENTS_PER_SPACE);
        spaces.set(k, { updatedAt: Math.max(prev.updatedAt || 0, Number(entry.updatedAt) || 0, merged.at(-1)?.at || 0), events: merged });
      }
    }
  }

  function load() {
    if (!storage) return;
    try {
      let raw = storage.getItem(storageKey);
      let migrated = false;
      if (!raw && cleanScope) {
        // Seamless one-time migration from legacy unscoped key when scoped key does not exist yet.
        const legacy = storage.getItem(STORAGE_KEY);
        if (legacy) { raw = legacy; migrated = true; }
      }
      if (!raw) return;
      ingestObject(JSON.parse(raw), { replace: true });
      if (migrated && spaces.size) persist();
    } catch { /* ignore corrupted storage */ }
  }

  function persist() {
    if (!storage) return;
    try {
      if (spaces.size > MAX_SPACES) {
        const sorted = [...spaces.entries()].sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
        spaces.clear();
        for (const [k, v] of sorted.slice(0, MAX_SPACES)) spaces.set(k, v);
      }
      const out = {};
      for (const [k, v] of spaces.entries()) out[k] = v;
      storage.setItem(storageKey, JSON.stringify(out));
    } catch { /* ignore quota / private-mode storage failures */ }
  }

  function exportData() {
    const out = {};
    for (const [k, v] of spaces.entries()) {
      out[k] = { updatedAt: v.updatedAt, events: v.events.map(e => ({ ...e, actors: [...e.actors] })) };
    }
    return out;
  }

  function importData(data, { replace = false } = {}) {
    ingestObject(data, { replace });
    persist();
    return spaces.size;
  }

  load();

  function record(raw, space = 'default') {
    const ts = now();
    const ev = normalizeLifeEvent(raw, { space, now: ts });
    if (!ev) return null;
    const bucket = spaces.get(ev.space) || { updatedAt: ts, events: [] };
    if (ev.dedupKey) {
      const recentIdx = bucket.events.findIndex(
        x => x.dedupKey === ev.dedupKey && Math.abs(ts - x.at) <= DEDUP_WINDOW_MS,
      );
      if (recentIdx >= 0) {
        bucket.events[recentIdx] = { ...bucket.events[recentIdx], ...ev, id: bucket.events[recentIdx].id };
        bucket.updatedAt = ts;
        spaces.set(ev.space, bucket);
        persist();
        return bucket.events[recentIdx];
      }
    }
    bucket.events.push(ev);
    if (bucket.events.length > MAX_EVENTS_PER_SPACE) {
      bucket.events.splice(0, bucket.events.length - MAX_EVENTS_PER_SPACE);
    }
    bucket.updatedAt = ts;
    spaces.set(ev.space, bucket);
    persist();
    return ev;
  }

  function list(space = 'default', { limit = 24 } = {}) {
    const bucket = spaces.get(clip(space || 'default', 96) || 'default');
    if (!bucket?.events?.length) return [];
    return bucket.events.slice(-Math.max(1, limit)).reverse();
  }

  function clear(space = 'default') {
    const key = clip(space || 'default', 96) || 'default';
    if (!spaces.has(key)) return false;
    spaces.delete(key);
    persist();
    return true;
  }

  /**
   * Filters recorded events strictly by 知情范围 (Awareness Boundary) for a target social audience.
   */
  function forAudience(space = 'default', {
    audience = 'chat', // 'chat' | 'call' | 'moments' | 'peek'
    members = [],
    maxItems = 6,
    maxAgeHours = 72,
  } = {}) {
    const ts = now();
    const cutoff = ts - Math.max(1, maxAgeHours) * 3600 * 1000;
    const all = list(space, { limit: MAX_EVENTS_PER_SPACE }).filter(ev => ev.at >= cutoff);
    if (!all.length) return [];
    const memberList = (Array.isArray(members) ? members : []).map(x => String(x || '').trim()).filter(Boolean);
    const directAllowed = ev => {
      if (!memberList.length || !ev.actors.length) return false;
      if (memberList.length === 1) return ev.actors.some(a => actorMatches(a, memberList[0]));
      // Group / multi-member audience: EVERY member present must be a participant of this direct private event.
      return memberList.every(m => ev.actors.some(a => actorMatches(a, m)));
    };

    const picked = [];
    let publicCount = 0;
    const maxPublicForPeek = 2;

    for (const ev of all) {
      if (picked.length >= maxItems) break;
      if (ev.scope === 'private') continue;

      if (audience === 'peek') {
        if (ev.scope === 'direct' && directAllowed(ev)) {
          picked.push(ev);
        } else if (ev.scope === 'public' && publicCount < maxPublicForPeek) {
          picked.push(ev);
          publicCount++;
        }
        continue;
      }

      if (audience === 'moments') {
        if (ev.scope === 'public' || (ev.scope === 'direct' && directAllowed(ev))) {
          picked.push(ev);
        }
        continue;
      }

      // 'chat' | 'call'
      if (ev.scope === 'direct') {
        if (directAllowed(ev)) picked.push(ev);
      } else if (ev.scope === 'public') {
        picked.push(ev);
      }
    }
    return picked;
  }

  return { record, list, clear, forAudience, exportData, importData, storageKey };
}

/**
 * Formats filtered life events into a concise, low-token natural memory block.
 */
export function formatLifeMemoryForPrompt(events = [], { audience = 'chat', now = Date.now() } = {}) {
  const list = (Array.isArray(events) ? events : []).filter(e => e && e.text);
  if (!list.length) return '';
  const heading = audience === 'peek'
    ? '【近期与你的手机互动记忆（可自然体现在备忘录、搜索或聊天里）】'
    : audience === 'moments'
      ? '【近期手机里的生活动态（可自然化作朋友圈话题或评论，勿生硬照搬）】'
      : '【近期手机里的共同生活（仅作自然记忆背景，勿生硬复述）】';
  const lines = list.map(ev => `- ${relativeTimeLabel(ev.at, now)}：${ev.text}`);
  return `${heading}\n${lines.join('\n')}`;
}

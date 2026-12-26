const engines=['fish','mini','eleven','mimo','doubao','custom'];
const MAX_APPEARANCE_PRESETS = 20;
export const ROLE_PROMPT_LIMITS = Object.freeze({appearance: 32768, negative: 32768});
const makePresetId = () => 'ap-' + Math.random().toString(36).slice(2, 10);

export function assertRoutePrompts(route) {
  if (!route || typeof route !== 'object') return;
  if (typeof route.appearance === 'string' && route.appearance.length > ROLE_PROMPT_LIMITS.appearance) {
    throw Error(`角色外貌 tag 超出本地保存上限（当前 ${route.appearance.length} 字符，上限 ${ROLE_PROMPT_LIMITS.appearance} 字符），已保留原内容未覆盖`);
  }
  if (typeof route.negative === 'string' && route.negative.length > ROLE_PROMPT_LIMITS.negative) {
    throw Error(`角色固定负面超出本地保存上限（当前 ${route.negative.length} 字符，上限 ${ROLE_PROMPT_LIMITS.negative} 字符），已保留原内容未覆盖`);
  }
  if (Array.isArray(route.appearances)) {
    for (const preset of route.appearances) {
      if (!preset || typeof preset !== 'object') continue;
      const label = String(preset.name || '').trim() ? `外貌方案「${String(preset.name).trim()}」` : '外貌方案';
      if (typeof preset.appearance === 'string' && preset.appearance.length > ROLE_PROMPT_LIMITS.appearance) {
        throw Error(`${label}的外貌 tag 超出本地保存上限（当前 ${preset.appearance.length} 字符，上限 ${ROLE_PROMPT_LIMITS.appearance} 字符），已保留原内容未覆盖`);
      }
      if (typeof preset.negative === 'string' && preset.negative.length > ROLE_PROMPT_LIMITS.negative) {
        throw Error(`${label}的固定负面超出本地保存上限（当前 ${preset.negative.length} 字符，上限 ${ROLE_PROMPT_LIMITS.negative} 字符），已保留原内容未覆盖`);
      }
    }
  }
}

/** Sanitizes a role's saved appearance presets list (up to 20 entries). */
export function cleanAppearancePresets(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim().slice(0, 40) || makePresetId();
    if (seen.has(id)) continue;
    seen.add(id);
    const name = String(raw.name || '').trim().slice(0, 40) || `外貌 ${out.length + 1}`;
    const appearance = String(raw.appearance ?? '').slice(0, ROLE_PROMPT_LIMITS.appearance);
    const negative = String(raw.negative ?? '').slice(0, ROLE_PROMPT_LIMITS.negative);
    out.push({id, name, appearance, ...(negative.trim() ? {negative} : {})});
    if (out.length >= MAX_APPEARANCE_PRESETS) break;
  }
  return out;
}

/** Keeps the active preset entry aligned with route.appearance / route.negative after inline edits. */
export function syncActiveAppearancePreset(route) {
  if (!route || !Array.isArray(route.appearances) || !route.activeAppearance) return route;
  const active = route.appearances.find(p => p.id === route.activeAppearance);
  if (!active) return route;
  active.appearance = String(route.appearance ?? '');
  const neg = String(route.negative ?? '');
  if (neg.trim()) active.negative = neg;
  else delete active.negative;
  return route;
}

/** Returns the active appearance preset object, or null when none is selected. */
export function activeAppearancePreset(route) {
  if (!route?.activeAppearance || !Array.isArray(route.appearances)) return null;
  return route.appearances.find(p => p.id === route.activeAppearance) || null;
}

/** Switches a role to another saved appearance preset, syncing edits from the previous preset first. */
export function selectAppearancePreset(route, presetId) {
  if (!route || !Array.isArray(route.appearances)) return null;
  syncActiveAppearancePreset(route);
  const target = route.appearances.find(p => p.id === presetId);
  if (!target) return null;
  route.activeAppearance = target.id;
  route.appearance = target.appearance || '';
  route.negative = target.negative || '';
  return target;
}

/**
 * Adds a new appearance preset to a role and switches to it.
 * When creating the first preset for a role that already has appearance/negative text,
 * automatically preserves the existing look as 「默认外貌」 so nothing is lost.
 */
export function addAppearancePreset(route, {name = '', appearance, negative, copyCurrent = false} = {}) {
  if (!route) return null;
  assertRoutePrompts({appearance: appearance !== undefined ? String(appearance) : route.appearance, negative: negative !== undefined ? String(negative) : route.negative});
  route.appearances = cleanAppearancePresets(route.appearances);
  if (route.appearances.length >= MAX_APPEARANCE_PRESETS) throw Error(`最多保存 ${MAX_APPEARANCE_PRESETS} 套外貌方案`);
  syncActiveAppearancePreset(route);
  if (!route.appearances.length && (String(route.appearance || '').trim() || String(route.negative || '').trim())) {
    route.appearances.push({
      id: makePresetId(),
      name: '默认外貌',
      appearance: String(route.appearance || '').slice(0, ROLE_PROMPT_LIMITS.appearance),
      ...(String(route.negative || '').trim() ? {negative: String(route.negative).slice(0, ROLE_PROMPT_LIMITS.negative)} : {}),
    });
  }
  const taken = new Set(route.appearances.map(p => p.name));
  let finalName = String(name || '').trim().slice(0, 40);
  if (!finalName) {
    for (let n = route.appearances.length + 1; ; n++) {
      const cand = `外貌 ${n}`;
      if (!taken.has(cand)) { finalName = cand; break; }
    }
  }
  const nextAppearance = appearance !== undefined ? String(appearance).slice(0, ROLE_PROMPT_LIMITS.appearance) : (copyCurrent ? String(route.appearance || '').slice(0, ROLE_PROMPT_LIMITS.appearance) : '');
  const nextNegative = negative !== undefined ? String(negative).slice(0, ROLE_PROMPT_LIMITS.negative) : (copyCurrent ? String(route.negative || '').slice(0, ROLE_PROMPT_LIMITS.negative) : '');
  const created = {
    id: makePresetId(),
    name: finalName,
    appearance: nextAppearance,
    ...(nextNegative.trim() ? {negative: nextNegative} : {}),
  };
  route.appearances.push(created);
  route.activeAppearance = created.id;
  route.appearance = created.appearance;
  route.negative = created.negative || '';
  return created;
}

/** Renames one saved appearance preset. */
export function renameAppearancePreset(route, presetId, name) {
  const clean = String(name || '').trim().slice(0, 40);
  if (!clean) throw Error('请填写方案名称');
  const target = (route?.appearances || []).find(p => p.id === presetId);
  if (!target) return null;
  target.name = clean;
  return target;
}

/** Deletes one saved appearance preset; activates the nearest remaining one if it was active. */
export function deleteAppearancePreset(route, presetId) {
  if (!route || !Array.isArray(route.appearances)) return false;
  const idx = route.appearances.findIndex(p => p.id === presetId);
  if (idx < 0) return false;
  const wasActive = route.activeAppearance === presetId;
  route.appearances.splice(idx, 1);
  if (!route.appearances.length) {
    delete route.appearances;
    delete route.activeAppearance;
    return true;
  }
  if (wasActive) {
    const next = route.appearances[Math.min(idx, route.appearances.length - 1)];
    route.activeAppearance = next.id;
    route.appearance = next.appearance || '';
    route.negative = next.negative || '';
  }
  return true;
}

/** Per-character playback volume multiplier (0.2–2.0, default 1). */
export function roleVolume(route) {
  const n = Number(route?.volume);
  if (!Number.isFinite(n) || n < 0.2 || n > 2) return 1;
  return Math.round(n * 100) / 100;
}

export function normalizeRoute(value) {
 const route = structuredClone(value);
 if (route.storyAppearance !== true) delete route.storyAppearance;
 if (route.volume !== undefined) {
  const n = Number(route.volume);
  if (Number.isFinite(n) && n >= 0.2 && n <= 2 && Math.abs(n - 1) > 0.001) route.volume = Math.round(n * 100) / 100;
  else delete route.volume;
 }
 if (route.appearances !== undefined) {
  const presets = cleanAppearancePresets(route.appearances);
  if (presets.length) {
   route.appearances = presets;
   const active = presets.find(p => p.id === route.activeAppearance);
   if (active) route.activeAppearance = active.id;
   else delete route.activeAppearance;
  } else {
   delete route.appearances;
   delete route.activeAppearance;
  }
 } else {
  delete route.activeAppearance;
 }
 if (route.aliases !== undefined) {
  const list = cleanAliases(route.aliases, route.name);
  if (list.length) route.aliases = list;
  else delete route.aliases;
 }
 if (route.pronunciationGroups !== undefined) {
  const clean = {};
  if (route.pronunciationGroups && typeof route.pronunciationGroups === 'object' && !Array.isArray(route.pronunciationGroups)) {
   for (const [gid, mode] of Object.entries(route.pronunciationGroups)) {
    const id = String(gid ?? '').trim().slice(0, 80);
    if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
    if (mode !== 'on' && mode !== 'off') continue;
    clean[id] = mode;
    if (Object.keys(clean).length >= 120) break;
   }
  }
  if (Object.keys(clean).length) route.pronunciationGroups = clean;
  else delete route.pronunciationGroups;
 }
 route.bindings = {};
 for (const engine of engines) {
  const binding = value.bindings?.[engine];
  if (!binding) continue;
  const {speed} = binding;
  route.bindings[engine] = {voice: String(binding.voice || ''), model: String(binding.model || ''),
   ...(Number.isFinite(speed) && speed >= 0.5 && speed <= 2 ? {speed: Math.round(speed * 100) / 100} : {})};
 }
 if (engines.includes(route.engine)) {
  const binding = route.bindings[route.engine];
  route.voice = String(route.voice ?? binding?.voice ?? '');
  route.model = String(route.model ?? binding?.model ?? '');
  route.bindings[route.engine] = {...binding, voice: route.voice, model: route.model};
 }
 return route;
}
export function switchRouteEngine(value,engine){if(!engines.includes(engine))throw Error('引擎无效');const route=normalizeRoute(value);if(engine===route.engine)return route;route.engine=engine;route.voice=route.bindings[engine]?.voice||'';route.model=route.bindings[engine]?.model||'';return route;}
export function removeRoute(settings,id){const next=structuredClone(settings),index=next.routes.findIndex(r=>r.id===id);if(index<0)return next;next.routes.splice(index,1);if(next.selected===id)next.selected=next.routes[Math.min(index,next.routes.length-1)]?.id||'';return next;}
// ---------- 别名 ----------
// The story calls a role by other names too (夏尔 / 夏尔·凡多姆海恩, a surname alone…): they are one role, one voice.
const SEP=/[·・•‧．.\s]+/;
/** A role's other names: typed with commas (or 、 ; and new lines) or as a list; not its own name, each once. */
export function cleanAliases(value,name=''){const list=(Array.isArray(value)?value:String(value??'').split(/[,，、;；\n]+/)).map(x=>String(x??'').trim().slice(0,40)).filter(Boolean);return [...new Set(list)].filter(x=>x!==String(name||'').trim()).slice(0,20);}
/**
 * The role a name in the story means: one named so, else one with it as an 别名, else — for a full name written with a
 * separator (夏尔·凡多姆海恩) — the one role named as one of its parts, or whose full name has it as a part. Else the name.
 */
export function roleName(routes,name){const n=String(name??'').trim(),list=(routes||[]).filter(r=>typeof r?.name==='string'&&r.name.trim());if(!n||list.some(r=>r.name===n))return n;
 const alias=list.find(r=>Array.isArray(r.aliases)&&r.aliases.includes(n));if(alias)return alias.name;
 const parts=s=>s.split(SEP).filter(p=>p.length>=2),mine=parts(n);
 const hits=list.filter(r=>{const theirs=parts(r.name);return mine.length>1&&mine.includes(r.name)||theirs.length>1&&theirs.includes(n);});
 return hits.length===1?hits[0].name:n;}
/** The role (route) a name in the story means, or undefined. */
export function findRoute(routes,name){const n=roleName(routes,name);return (routes||[]).find(r=>r.name===n);}
/** The lines of a reply with their speakers as roles: the 别名 a line was written with becomes the role's name. */
export function withRoles(routes,lines){return lines.map(l=>{if(!l.role)return l;const role=roleName(routes,l.role);return role===l.role?l:{...l,role,said:l.role};});}
// ---------- 同名 ----------
// Two cards can each have their own 林晚: a name can be shared by roles of different cards, and each card sees its own.
const keysOf=r=>Array.isArray(r?.cards)?r.cards:[];
/**
 * The roles as a card sees them: of those sharing a name, the one that belongs to it, else the one that belongs to no card, else the
 * first. With nobody sharing a name this is the list itself, the same array: nothing changes for anyone who never does this.
 */
export function rolesSeen(routes,card=''){
 const names=new Set();let shared=false;
 for(const r of routes||[]){if(names.has(r?.name)){shared=true;break;}names.add(r?.name);}
 if(!shared)return routes;
 const rank=r=>card&&keysOf(r).includes(card)?2:keysOf(r).length?0:1,best=new Map();
 for(const r of routes){const was=best.get(r.name);if(!was||rank(r)>rank(was))best.set(r.name,r);}
 return routes.filter(r=>best.get(r.name)===r);
}
/** A name two roles cannot share: both of no card, or of the same card. '' when there is none. */
export function rolesClash(routes){
 const by=new Map();
 for(const r of routes||[]){const name=String(r?.name??'').trim();for(const other of by.get(name)||[]){const mine=keysOf(r),theirs=keysOf(other);if(!mine.length&&!theirs.length||mine.some(k=>theirs.includes(k)))return name;}by.set(name,[...(by.get(name)||[]),r]);}
 return '';
}
/** What a role's own things (立绘, avatar, 备注) are kept under: its name, or a key of its own for one made where the name was taken. */
export const roleStore=r=>r?.ownKey||r?.name||'';
export const ownKeyFor=(name,id)=>`${String(name).slice(0,30)}#${String(id).replace(/[^0-9a-z]/gi,'').slice(0,8)}`;
/** The person a key of roleStore is about. */
export const storeName=key=>String(key).replace(/#[0-9a-z]{1,8}$/i,'');
/** Whether a role sits inside a manually created non-card group (e.g. a drawing-only group like 「群u画图」). */
export function isCustomRoleGroup(route, roleGroups = []) {
  if (!route?.group || !Array.isArray(roleGroups) || !roleGroups.length) return false;
  const g = roleGroups.find(x => x && x.id === route.group);
  return Boolean(g && !g.card);
}
/**
 * Whether a role is a drawing/non-story entry (placed in a manual non-card group, or an uncarded appearance-only
 * entry with neither voice nor chat persona) so prose substring scans and default story phone rules never pull it
 * into unrelated cards unless it is a card member, spoke in the story, or has an active phone chat.
 */
export function isNonStoryRole(route, roleGroups = []) {
  if (!route) return false;
  if (isCustomRoleGroup(route, roleGroups)) return true;
  const hasCards = Array.isArray(route.cards) && route.cards.length > 0;
  const hasVoice = Boolean(String(route.voice || '').trim());
  const hasPersona = Boolean(String(route.persona || '').trim());
  const hasLook = Boolean(String(route.appearance || '').trim());
  return !hasCards && !hasVoice && !hasPersona && hasLook;
}

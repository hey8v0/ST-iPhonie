const engines=['fish','mini','eleven','mimo','doubao','custom'];
export function normalizeRoute(value) {
 const route = structuredClone(value);
 if (route.storyAppearance !== true) delete route.storyAppearance;
 if (route.aliases !== undefined) {
  const list = cleanAliases(route.aliases, route.name);
  if (list.length) route.aliases = list;
  else delete route.aliases;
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

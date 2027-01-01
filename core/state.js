import {promptText, normalizePromptRules} from './prompt-rules.js';
import { normalizeRoute, rolesClash, ROLE_PROMPT_LIMITS } from './routes.js';
import { normalizeCustomSets, customSetOf, customParams } from './custom-voice.js';
import { tidyGroups } from './layers.js';
import { defaultPronunciation, normalizePronunciation } from './pronunciation.js';
import { TTSParameters } from './parameters.js';
import { isDoubaoV3 } from './doubao.js';
import { DEFAULT_FORMAT,builtinVoiceFormat,shortVoiceFormat,DEFAULT_PROMPT,LEGACY_FORMATS,validatePreset,isPlaceholderRole,CONTRACT_PROMPT,READING_PROMPT,CONTRACT_OLD_END,CONTRACT_NEW_END } from './protocol.js';
import { EFFECTS_PROMPT,normalizeMarks } from './voice-fx.js';
import { defaultDraw,normalizeDraw,validateDrawPreset,normalizeRoleRef } from './draw.js';
import { defaultChat,normalizeChat,validateChatPreset } from './chat.js';
import { defaultMoments,normalizeMoments } from './moments.js';
import {defaultForum,normalizeForum} from './forum.js';
import { defaultCalls,normalizeCalls } from './call.js';
import { defaultText,normalizeText } from './llm.js';
import { defaultEmbed,normalizeEmbed } from './embed.js';
import { defaultSync,normalizeSync } from './sync.js';
import { normalizePool } from './auto-voice.js';
import { defaultSounds,normalizeSounds } from './sounds.js';
import { defaultAssistant,normalizeAssistant } from './assistant.js';
import { defaultMusic,normalizeMusic } from './music.js';
import { defaultNarration,normalizeNarration } from './narration.js';
import { defaultVn,normalizeVn } from './vn.js';
import { defaultCompanion,normalizeCompanion } from './companion.js';
import { KEY_ENGINES } from './keys.js';
export const NAMESPACE='stTtsDialogue';
function normalizeKeyNotes(value){
 const out={};if(!value||typeof value!=='object'||Array.isArray(value))return out;
 for(const engine of KEY_ENGINES){
  const map=value[engine];if(!map||typeof map!=='object'||Array.isArray(map))continue;
  const clean={};let n=0;
  for(const [fp,raw] of Object.entries(map)){
   if(!/^[\w-]{2,48}$/.test(fp))continue;
   const note=String(raw??'').replace(/[\r\n]+/g,' ').trim().slice(0,40);
   if(!note)continue;
   clean[fp]=note;if(++n>=100)break;
  }
  if(n)out[engine]=clean;
 }
 return out;
}
// 朗读规则 and 对白输出硬性规则 as entries of the voice preset, so they can be edited (both were added to the first entry before 0.7.58).
const RULE_ENTRIES=()=>[{id:'reading',title:'朗读规则（按角色的引擎自动生成）',enabled:true,text:READING_PROMPT},{id:'contract',title:'对白输出硬性规则',enabled:true,text:CONTRACT_PROMPT}];
export function freshState(){return {version:1,promptRules:{},scope:crypto.randomUUID(),enabled:true,theme:'system',general:{shortTags:true,defaultLanguage:'zh',voiceEnabled:true,hideStoryWaves:false,storyTools:true,selectionCollect:true,summaryCard:true,cacheEnabled:true,floatingEnabled:true,waveformEnabled:true,wallpaperMotion:true,motionLevel:'system',stripVoice:true,voiceExample:false,autoVoice:false,voiceIsland:false,voiceMode:'inline',pregenerate:false,manualVoiceBundleAudio:false,separateRequireTag:''},selected:'',activePreset:'default',routes:[],roleGroups:[],voicePool:[],voicePoolGroups:[],pronunciation:defaultPronunciation(),keyNotes:{},connections:Object.fromEntries(Object.entries(TTSParameters.catalogs).map(([key,c])=>[key,{model:c.model,region:key==='mini'?'cn':undefined,params:TTSParameters.defaults(key),parametersVersion:1}])),presets:[{id:'default',name:'默认双语',format:shortVoiceFormat(DEFAULT_FORMAT),injection:{position:'in_chat',depth:0,role:'system'},entries:[{id:'dialogue',title:'台词生成规则',enabled:true,text:DEFAULT_PROMPT},...RULE_ENTRIES(),{id:'effects',title:'心声和电话',enabled:true,text:EFFECTS_PROMPT}],marks:{inner:[],phone:[]},effectsAdded:true,rulesAdded:true}],draw:defaultDraw(),chat:defaultChat(),moments:defaultMoments(),forum:defaultForum(),calls:defaultCalls(),text:defaultText(),embed:defaultEmbed(),sync:defaultSync(),sounds:defaultSounds(),assistant:defaultAssistant(),music:defaultMusic(),narration:defaultNarration(),vn:defaultVn(),companion:defaultCompanion()};}
// Nothing kept yet (a first install) is the fresh state normalized like any other: it used to come back as it was, without
// the parts only normalizing adds (自己的接口's sets: its card threw until the settings had been saved once).
export function normalizeSettings(value){const base=freshState();if(!value)value=base;const out=structuredClone(value);out.version=1;out.promptRules=normalizePromptRules(out.promptRules);out.scope=out.scope||base.scope;out.enabled=out.enabled!==false;out.theme=['system','light','dark'].includes(out.theme)?out.theme:'system';out.general={...base.general,...out.general,shortTags:out.general?.shortTags===true,manualVoiceBundleAudio:out.general?.manualVoiceBundleAudio===true,selectionCollect:out.general?.selectionCollect!==false,summaryCard:out.general?.summaryCard!==false,separateRequireTag:String(out.general?.separateRequireTag??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g,'').trim().slice(0,200)};if(!['inline','separate','manual'].includes(out.general.voiceMode))out.general.voiceMode='inline';if(!['system','full','light'].includes(out.general.motionLevel))out.general.motionLevel='system';out.routes=Array.isArray(out.routes)?out.routes.map(normalizeRoute):[];[out.routes,out.roleGroups]=tidyGroups(out.routes,out.roleGroups);out.voicePool=normalizePool(out.voicePool);[out.voicePool,out.voicePoolGroups]=tidyGroups(out.voicePool,out.voicePoolGroups);out.pronunciation=normalizePronunciation(out.pronunciation);out.keyNotes=normalizeKeyNotes(out.keyNotes);out.draw=normalizeDraw(out.draw);out.chat=normalizeChat(out.chat);out.moments=normalizeMoments(out.moments);out.forum=normalizeForum(out.forum);out.calls=normalizeCalls(out.calls);out.text=normalizeText(out.text);out.embed=normalizeEmbed(out.embed);out.sync=normalizeSync(out.sync);out.sounds=normalizeSounds(out.sounds);out.assistant=normalizeAssistant(out.assistant);out.music=normalizeMusic(out.music);out.narration=normalizeNarration(out.narration);out.vn=normalizeVn(out.vn);out.companion=normalizeCompanion(out.companion);for(const r of out.routes){if(r.appearance!==undefined)r.appearance=String(r.appearance).slice(0,ROLE_PROMPT_LIMITS.appearance);if(typeof r.negative==='string')r.negative=r.negative.slice(0,ROLE_PROMPT_LIMITS.negative);}for(const r of out.routes)if(r.ref!==undefined){const ref=normalizeRoleRef(r.ref);if(ref)r.ref=ref;else delete r.ref;}out.presets=out.presets?.length?out.presets:base.presets;for(const p of out.presets)p.format=builtinVoiceFormat(p.format===LEGACY_FORMATS[0]?DEFAULT_FORMAT:p.format,out.general.shortTags);out.activePreset=out.presets.some(p=>p.id===out.activePreset)?out.activePreset:out.presets[0].id;out.selected=out.routes.some(r=>r.id===out.selected)?out.selected:(out.routes[0]?.id||'');out.connections??={};for(const key of Object.keys(base.connections)){out.connections[key]={...base.connections[key],...out.connections[key],params:{...base.connections[key].params,...out.connections[key]?.params}};TTSParameters.normalize(key,out.connections[key]);}out.connections.custom.configs=normalizeCustomSets(out.connections.custom,TTSParameters.defaults('custom'));for(const p of out.presets){p.injection={...base.presets[0].injection,...p.injection};p.entries??=[{id:crypto.randomUUID(),title:'台词规则',enabled:true,text:p.prompt||''}];if(!p.effectsAdded){if(!p.entries.some(e=>e.id==='effects'))p.entries.push({id:'effects',title:'心声和电话',enabled:true,text:EFFECTS_PROMPT});p.effectsAdded=true;}if(!p.rulesAdded){if(!p.entries.some(e=>e.id==='contract'||e.id==='reading'||/\{\{朗读规则\}\}/.test(e.text||'')))p.entries.splice(1,0,...RULE_ENTRIES());p.rulesAdded=true;}for(const e of p.entries)if(e.id==='contract'&&typeof e.text==='string')e.text=e.text.replace(CONTRACT_OLD_END,CONTRACT_NEW_END);p.marks=normalizeMarks(p.marks);}return out;}
export function validateSettings(s){if(JSON.stringify(s).length>8_000_000)throw Error('设置内容过大');if(s.routes.some(r=>!r.name?.trim()||!['fish','mini','eleven','mimo','doubao','custom'].includes(r.engine)))throw Error('角色配音设置无效');if(rolesClash(s.routes))throw Error('角色名不可重复');for(const p of s.presets)validatePreset(p);if(s.chat){for(const p of s.chat.presets)validateChatPreset(p);if(new Set(s.chat.presets.map(p=>p.id)).size!==s.chat.presets.length||new Set(s.chat.contacts.map(c=>[c.name,c.space||'',c.save||''].join('\u0001'))).size!==s.chat.contacts.length)throw Error('聊天预设 ID 或联系人名字重复');}if(s.draw){for(const p of s.draw.presets)validateDrawPreset(p);if(new Set(s.draw.presets.map(p=>p.id)).size!==s.draw.presets.length||new Set(s.draw.styles.map(p=>p.id)).size!==s.draw.styles.length)throw Error('绘图预设 ID 不可重复');}for(const [key,c] of Object.entries(s.connections)){if(!TTSParameters.catalogs[key])continue;const err=TTSParameters.validate(key,c);if(err)throw Error(TTSParameters.catalogs[key].model+'：'+err);}return s;}
// Reading rules for the story model, one line per speaker, following each engine's official tag syntax (2026-09-30).
// The 情绪 field is used by the plugin: MiniMax gets it as its emotion setting, Fish and Eleven v3/v4 as an opening tag.
const ENGINE_NAMES={fish:'Fish Audio',mini:'MiniMax',eleven:'ElevenLabs',mimo:'小米 MiMo',doubao:'豆包语音',custom:'自己的接口'};
/** Roles to write rules for: those named in `only` (the speakers of this chat) when any of them is known, else all. */
// only: the speakers of the current story (null: every role, for previews). Roles not in the story are never named in
// a story request, or the model takes them as the cast (a new chat of a world card kept bringing back saved roles).
export function speakingRoutes(s,only=null){const configured=s.routes.filter(r=>!isPlaceholderRole(r.name));if(!Array.isArray(only))return configured;const wanted=new Set(only.map(n=>String(n).trim()));return configured.filter(r=>wanted.has(r.name));}
export function modelRules(s,only=null){const {FISH_DRAMA_PAIRS,FISH_DRAMA_SOUNDS,FISH_S1_EMOTIONS,FISH_S2_TONES,FISH_S2_SOUNDS,FISH_S1_TONES,FISH_S1_SOUNDS,MINI_SOUNDS,ELEVEN_TAGS,MIMO_STYLES,MIMO_SOUNDS}=TTSParameters.vocab;const output=[];const configured=speakingRoutes(s,only);const registered=s.routes.filter(r=>!isPlaceholderRole(r.name));
 // Nobody registered in the story yet: the rules of the engines in use, without names.
 const nameless=!configured.length&&registered.length,routes=configured.length?configured:nameless?[...new Map(registered.map(r=>[r.engine+'|'+(r.model||''),{...r,name:'说话者'}])).values()]:[{name:'未配置角色',engine:'fish',model:s.connections.fish.model}];
 for(const r of routes){const model=r.model||s.connections[r.engine]?.model||TTSParameters.catalogs[r.engine]?.model||'';let rule,customLabel='';
  const V=(part,values)=>promptText(s.promptRules,'voice-rules',part,values);
  if(r.engine==='custom'){
   const setId=customSetOf(s.connections?.custom,r.model),cp=customParams(s.connections?.custom,setId);
   const setRow=s.connections?.custom?.configs?.presets?.find(p=>p.id===setId);
   const customRule=String(cp?.emotionRule||'').trim();
   rule=customRule||V('custom');
   customLabel=String(setRow?.name||cp?.service||'').trim();
  }
  else if(r.engine==='doubao')rule=isDoubaoV3(model)?V('doubao3',{'标签':TTSParameters.tags('doubao',model).join('、')}):V('doubao');
  else if(r.engine==='mimo')rule=V('mimo',{'情绪':MIMO_STYLES.join('、'),'声音':MIMO_SOUNDS.map(x=>'['+x+']').join('、')});
  else if(r.engine==='mini')rule=V('mini',{'情绪':TTSParameters.tags('mini',model).join('、'),'语气声':model.startsWith('speech-2.8')?MINI_SOUNDS.map(x=>'('+x+')').join('、'):''});
  else if(r.engine==='eleven')rule=V('eleven',{'标签':/^eleven_v[34]/.test(model)?ELEVEN_TAGS.map(x=>'['+x+']').join('、'):''});
  else if(['drama-3','s3-pro','s3-pro-free'].includes(model))rule=V('drama',{'声音':FISH_DRAMA_SOUNDS.map(x=>'['+x+']').join('、'),'标签':FISH_DRAMA_PAIRS.map(x=>'<'+x+'>…</'+x+'>').join('、')});
  else if(model==='s1')rule=V('s1',{'情绪':FISH_S1_EMOTIONS.join('、'),'声音':[...FISH_S1_TONES,...FISH_S1_SOUNDS].map(x=>'('+x+')').join('、')});
  else rule=V('fish',{'情绪':FISH_S1_EMOTIONS.join('、'),'声音':[...FISH_S2_TONES,...FISH_S2_SOUNDS].map(x=>'['+x+']').join('、')});
  // Speakers that share a rule share one entry: the rule is written once, with every name and model in front.
  const same=output.find(o=>o.rule===rule),who=String(r.name),label=r.engine==='custom'?(customLabel?`${ENGINE_NAMES.custom} · ${customLabel}`:`${ENGINE_NAMES.custom} ${model}`):(ENGINE_NAMES[r.engine]||r.engine)+' '+model;
  if(same){const group=same.groups.find(g=>g.label===label);if(group){if(!group.names.includes(who))group.names.push(who);}else same.groups.push({label,names:[who]});}
  else output.push({rule,groups:[{label,names:[who]}]});}
 return promptText(s.promptRules,'voice-rules','wrapper',{'规则':output.map(o=>'· '+o.groups.map(g=>g.names.join('、')+'（'+g.label+'）').join('、')+'：\n  '+o.rule).join('\n')});}

import {createChatSaveIdentity} from './core/chat-save-identity.js';
import {chatSaveHost} from './host-chat-save.js';
import {replyRevision, settledReply} from './core/reply-revision.js';
import {installDiagnostics} from './core/runtime-diagnostics.js';
import {storyIdle} from './core/story-idle.js';
import {probeStorage} from './core/idb.js';
import {createStoryTools} from './host-tools.js';
import {selectionMessage, validSelectionMessage} from './host-selection.js';
import {findChatScroller, preserveChatScroll} from './host-scroll.js';
import {collectChangedFloorIds, createViewportDecorator, createLongTaskMonitor, measureChatPerf, scheduleIdleTask} from './core/chat-perf.js';
import {buildContextXray, normalizeWorldInfoEntries} from './core/context-xray.js';
import './core/compat.js';
import {withRoles, isNonStoryRole} from './core/routes.js';
import {roleInSpace} from './core/chat.js';
import {readingPlan,browserSpeech,NARRATOR} from './core/narration.js';
import {createNoteIsland,watchMoments} from './note-island.js';
import { TTSBackend } from './core/backend.js';
import { modelRules, NAMESPACE } from './core/state.js';
import { DEFAULT_FORMAT, parseDialogue, renderDialogue, plainDialogue, promptPlan, isPlaceholderRole, knownFormats, dialogueProblems, escapeHTML, unwaveFramed, markDialogue, waveMarks, unmark, KEEP_REPLY } from './core/protocol.js';
import { FloatingPlayer } from './core/floating.js';
import { renderPictures, parsePictures, markPictures, pictureMarks, unmarkPictures, unframePictures, withoutPictures, hasSavedPicture, drawPromptPlan, tavernPicture } from './core/draw.js';
import { outgoingChat, storyReply, unbakeStaleDom } from './core/outgoing.js';
import {renderPhoneNotes} from './core/phone-tags.js';
import { createPictureHost } from './host-pictures.js';
import { audioPlanRule } from './core/voice-plan.js';
import {publicApi, closePublicApi, registerDrawCommand} from './host-public.js';
import { createChatHost } from './host-chat.js';
import { createMomentsHost } from './host-moments.js'; import { createWardrobeHost } from './host-wardrobe.js'; import { withoutOutfits } from './core/wardrobe.js'; import { createGeneratorHost } from './host-generator.js';
import { loreBooks, loreNames } from './host-lore.js';
import { createAppsHost } from './host-apps.js';
import { createAssistantHost } from './host-assistant.js';
import { createCallHost } from './host-call.js';
import { createMemoryHost } from './host-memory.js';
import { createVoiceHost } from './host-voices.js';
import { createSoundHost } from './host-sounds.js';
import { renderSounds, parseSounds } from './core/sounds.js';
import { withMarks, lineEffect } from './core/voice-fx.js';
import { createCallIsland } from './call-island.js';
import { createMessageIsland } from './msg-island.js';
import { createMusicHost } from './host-music.js';
import { createHostBiliPlayer } from './host-bili-player.js';
import { createMusicIsland } from './music-island.js';
import { createVoiceIsland } from './voice-island.js';
import { renderBgm, parseBgm } from './core/music.js';
import { TIER_NAMES } from './core/novelai.js';
import { createVnHost } from './host-vn.js';
import { createBookHost } from './host-book.js';
import { createBedtimeHost } from './host-bedtime.js';
let bedtimeHost = null, stopChatClock = null;
import { createStoryHost } from './host-story.js';
import { createJournalHost } from './host-journal.js';
import { extractStoryTimeDetail, resolveStoryClock } from './core/story/facts/scene-frame.js';
const RUNTIME_VERSION='1.1.60';
const base=new URL('.',import.meta.url),marker=globalThis.crypto?.randomUUID?.()||'unavailable';
let stopDiagnostics=null,storyWork=null,viewportDecorator=null,longTaskMonitor=null,cancelIdleCover=null,lastContextCapture=null;
function cleanupPerfAndXray(){viewportDecorator?.dispose?.();viewportDecorator=null;longTaskMonitor?.dispose?.();longTaskMonitor=null;cancelIdleCover?.();cancelIdleCover=null;lastContextCapture=null;}
function captureWorldInfo(payload){const entries=normalizeWorldInfoEntries(payload);const cur=lastContextCapture||{at:0,raw:null,worldInfo:[],model:'',maxContext:0};lastContextCapture={...cur,worldInfo:entries,wiAt:Date.now()};}
function captureMainPrompt(payload){if(!payload||payload.dryRun)return;const raw=Array.isArray(payload)?payload:Array.isArray(payload.chat)?payload.chat:Array.isArray(payload.messages)?payload.messages:typeof payload.prompt==='string'?payload.prompt:typeof payload==='string'?payload:null;if(!raw||(Array.isArray(raw)&&!raw.length)||(typeof raw==='string'&&!raw.trim()))return;const cur=lastContextCapture||{};const freshWi=cur.wiAt&&Date.now()-cur.wiAt<15000?cur.worldInfo||[]:[];lastContextCapture={at:Date.now(),raw:structuredClone(raw),worldInfo:freshWi,wiAt:cur.wiAt||0,model:String(payload.model||cur.model||''),maxContext:Number(payload.max_context||payload.maxContext||cur.maxContext||0)};}
function captureMainSettings(payload){if(!payload||payload.type==='quiet')return;const cur=lastContextCapture||{at:0,raw:null,worldInfo:[]};lastContextCapture={...cur,model:String(payload.model||cur.model||''),maxContext:Number(payload.max_context||payload.maxContext||cur.maxContext||0)};}
function collectPhonePrompts(){const ctx=context(),ext=ctx?.extensionPrompts||{};const out=[];for(const [key,entry] of Object.entries(ext)){if(!key.startsWith('sttts.entry.')&&key!=='stTtsBiliWatch')continue;const text=String(entry?.value||'').trim();if(!text)continue;const title=promptTitles.get(key)||'';out.push(title?{key,text,title}:{key,text});}return out;}
function inspectContextXray(){const ctx=context(),ch=ctx?.characters?.[ctx?.characterId]||null;const storyInfo=storyHost?.getXraySources?.()||{storyActivated:false,storySources:null,sendTrim:null,maxContext:0,capturedLastPrompt:null};const rawPrompts=ctx?.itemizedPrompts,lastEntry=Array.isArray(rawPrompts)&&rawPrompts.length?rawPrompts.at(-1):null;const capturedRaw=lastContextCapture?.raw??storyInfo.capturedLastPrompt?.raw??null;const itemizedRaw=lastEntry?.rawPrompt??lastEntry?.prompt??lastEntry?.messages??null;const raw=capturedRaw??itemizedRaw??null;const captureSource=capturedRaw?'captured':(itemizedRaw?'itemized':'none');const maxCtx=lastContextCapture?.maxContext||storyInfo.maxContext||Number(ctx?.maxContext||ctx?.chatCompletionSettings?.openai_max_context||0);return buildContextXray({rawPrompt:raw,capturedAt:lastContextCapture?.at||storyInfo.capturedLastPrompt?.at||0,captureSource,model:lastContextCapture?.model||String(ctx?.chatCompletionSettings?.openai_model||''),maxContext:maxCtx,worldInfoEntries:lastContextCapture?.worldInfo||[],storyActivated:storyInfo.storyActivated,storySources:storyInfo.storySources,sendTrim:storyInfo.sendTrim,phonePrompts:collectPhonePrompts(),chat:Array.isArray(ctx?.chat)?ctx.chat:[],characterName:String(ch?.name||ctx?.name2||''),characterDescription:String(ch?.description||ch?.data?.description||''),userName:String(ctx?.name1||'')});}
let active=false,hooked=false,settings,player,panel,frame,observer,bodyObserver,renderTimer,floating,lineRaf,lineMedia,playbackMessage,selectedMessage,backend,enabling;
let songHost=null,musicHost=null,biliPlayerHost=null,musicIsland=null,voiceIsland=null,pendingApp=null,renderEpoch=0,pictures=null,chats=null,momentsHost=null,wardrobeHost=null,generatorHost=null,appsHost=null,assistantHost=null,callHost=null,callIsland=null,msgIsland=null,pendingThread=null,memoryHost=null,voiceHost=null,soundHost=null,pendingDraw=null,legacy=false;
let voiceWindowMessage=null,voiceWindowTail=null;
let dialogueMessage=null,dialogueRevision=0,speech=null,noteIsland=null,momentsWatch=null,vnHost=null,bookHost=null,storyTools=null,storyHost=null,journalHost=null,roleExtractHost=null,songHostPromise=null,roleExtractHostPromise=null;
async function ensureSongHost(){
 if(songHost)return songHost;
 if(!songHostPromise){const owner=backend;songHostPromise=import('./host-song.js').then(({createSongHost})=>{if(backend!==owner||!active)return null;songHost=createSongHost({context,settings:seen,backend,memory:memoryHost});return songHost;}).catch(err=>{songHostPromise=null;throw err;});}
 const host=await songHostPromise;if(!host)throw Error('写歌服务未就绪');return host;
}
async function ensureRoleExtractHost(){
 if(roleExtractHost)return roleExtractHost;
 if(!roleExtractHostPromise){const owner=backend;roleExtractHostPromise=import('./host-role-extract.js').then(({createRoleExtractHost})=>{if(backend!==owner||!active)return null;roleExtractHost=createRoleExtractHost({context,settings:seen,backend});return roleExtractHost;}).catch(err=>{roleExtractHostPromise=null;throw err;});}
 const host=await roleExtractHostPromise;if(!host)throw Error('角色提取服务未就绪');return host;
}
 const listeners=[],prompts=new Set(),promptTitles=new Map();
const MANUAL_STORY_TIME_KEY='stIphonieManualStoryTime';
const storyClock={
 floor(){const chat=context()?.chat;return Array.isArray(chat)&&chat.length?chat.length-1:-1;},
 floorDetail(floor){if(!Number.isInteger(floor)||floor<0)return {time:'',snippet:''};const chat=context()?.chat;const msg=Array.isArray(chat)?chat[floor]:null;if(msg?.mes){const live=extractStoryTimeDetail(msg.mes);if(live.time)return live;}return storyHost?.floorStoryTimeDetail?.(floor)||{time:storyHost?.floorStoryTime?.(floor)||'',snippet:''};},
 floorTime(floor){return storyClock.floorDetail(floor).time;},
 readManual(){const meta=context()?.chatMetadata||context()?.chat_metadata;const m=meta?.[MANUAL_STORY_TIME_KEY];return m&&typeof m==='object'&&typeof m.text==='string'&&m.text.trim()?m:null;},
 writeManual(entry){const ctx=context();const meta=ctx?.chatMetadata||ctx?.chat_metadata;if(!meta)return;if(entry){meta[MANUAL_STORY_TIME_KEY]=entry;}else{delete meta[MANUAL_STORY_TIME_KEY];}try{ctx?.saveMetadataDebounced?.();}catch{}},
 info(){const chat=context()?.chat||[];return resolveStoryClock(chat,{floorDetail:i=>storyClock.floorDetail(i),manual:storyClock.readManual(),onClearManual:()=>storyClock.writeManual(null)});},
 setManual(raw,options={}){const input=raw&&typeof raw==='object'?raw:{text:raw,locked:options?.locked};const clean=String(input.text||'').replace(/[\r\n]+/g,' ').replace(/\s+/g,' ').trim().slice(0,48);if(!clean){storyClock.writeManual(null);return storyClock.info();}const detected=resolveStoryClock(context()?.chat||[],{floorDetail:i=>storyClock.floorDetail(i)});const entry={text:clean,locked:input.locked===true,setAtFloor:Math.max(storyClock.floor(),detected.detectedFloor),baselineTime:detected.detectedTime||'',at:Date.now()};storyClock.writeManual(entry);return storyClock.info();},
 latestTime(){return storyClock.info().time;},
 stamp(messages){const floor=storyClock.floor(),time=storyClock.latestTime();if(floor<0&&!time)return messages;return (Array.isArray(messages)?messages:[]).map(m=>m&&typeof m==='object'&&m.kind!=='system'?{...m,...(floor>=0&&m.storyFloor===undefined&&m.story===undefined?{storyFloor:floor}:{}),...(time&&m.storyTime===undefined?{storyTime:time}:{})}:m);}
};
// Every copy of the plugin that loads adds its folder here, so the self-check can tell when it is installed twice.
(globalThis.__stIphonieCopies??=new Set()).add(decodeURIComponent(base.pathname.replace(/\/$/,'').split('/').pop()));
// The latest notices and errors, for the self-check.
const recent=[];function remember(message,kind='notice'){recent.push({at:Date.now(),kind,message:String(message||'').slice(0,300)});if(recent.length>12)recent.shift();}
const context=()=>globalThis.SillyTavern?.getContext();
// The settings as the open card sees them (core/backend.js seen): whoever finds a role by its name reads these.
const seen=()=>backend?.seen||settings;
// Generation interceptor (manifest generate_interceptor): picture blocks and voice tags stay in the chat but are left
// out of the messages sent to the model, so they cost no tokens and users need no regex. The newest voiced reply keeps
// its tags while voice is on, as an example of the format. Replaced, never mutated.
globalThis.stIphonieInterceptor=async function(chat,contextSize,abort,type){if(!active)return;if(spaceSig()!==injectedSpaceKey){try{backend?.setSpace?.(openSpace());}catch{}inject();}let list=[];try{list=formats();}catch{}outgoingChat(chat,{pictures:settings?.draw?.strip!==false,picturesOnlySaved:!drawOn(),voice:settings?.general?.stripVoice!==false,keepLatest:voiceOn()&&settings.general.voiceMode!=='manual'&&settings?.general?.voiceExample===true,formats:list});if(storyHost)await storyHost.intercept(chat,contextSize,abort,type);};
// A call while the phone is closed: a note that stays until answered, and a tap on it opens the phone on the call.
function ringing(name){if(panel?.open)return;const title=`${name} 来电`;remember(title);const open=()=>openPanel();if(globalThis.toastr)globalThis.toastr.info('点这里打开小手机接听',title,{timeOut:settings?.calls?.ring*1000||30000,extendedTimeOut:0,tapToDismiss:true,onclick:open});else console.info('[ST-iPhonie]',title);}
// The tavern's own avatars, for the phone: each character card's picture by name, and the current persona's.
let personas=null;import(new URL('../../../personas.js',import.meta.url).href).then(m=>{personas=m;}).catch(()=>{});
/** 分区: the character card (or group) open in the tavern, {key, name, members}; key '' when none is open. */
/** 分区 按聊天: this tavern chat's own mark, kept in the chat itself so that renaming it changes nothing and a new chat has none. */
let chatIdentity=null,chatIdentityHost=null;
function chatSave(){return chatIdentity?.read()||'';}
function openSpace(){const card=openCard(),save=card.key&&settings?.chat?.partition==='chat'?chatSave():'';return save?{...card,save}:card;}
function openCard(){const ctx=context();if(ctx?.groupId!==undefined&&ctx?.groupId!==null&&ctx.groupId!==''){const g=ctx.groups?.find(x=>String(x?.id)===String(ctx.groupId));const members=(g?.members||[]).map(a=>ctx.characters?.find(c=>c?.avatar===a)?.name).filter(Boolean);return {key:'group:'+ctx.groupId,name:g?.name||'群聊',members};}
 const c=ctx?.characters?.[ctx?.characterId];return c?.avatar?{key:'card:'+c.avatar,name:c.name||'',members:[c.name].filter(Boolean)}:{key:'',name:'',members:[]};}
/** The roles speaking in these story messages belong to the open card's contacts. */
// Characters met in a new reply without a voice get one picked ahead of playing (自动挑音色 on, voice on).
function voiceAhead(messages){if(!active||!voiceHost||settings.general.autoVoice!==true||!voiceOn())return Promise.resolve();const names=new Set();for(const m of messages){if(!storyReply(m))continue;for(const line of parsed(String(m.mes||''))?.lines||[])if(line.role&&!isPlaceholderRole(line.role)&&!seen().routes.find(r=>r.name===line.role)?.voice)names.add(line.role);}return Promise.allSettled([...names].map(name=>voiceHost.pick(name).then(r=>notice(`给「${name}」挑好了音色：${r.autoName||r.voice}（自动挑的，在角色 App 里可以换）`))));}
// 提前生成: a new reply's lines are made one after another in the background and kept in the cache; nothing plays
// until a wave is tapped (then it is ready). picks: voices still being picked for its new characters, waited for.
let preparing=null;
async function prepareReply(id,picks=Promise.resolve()){if(!active||settings.general.pregenerate!==true||!voiceOn()||!settings.general.cacheEnabled)return;preparing?.abort();const control=new AbortController();preparing=control;
 const snap=currentMessage(Number(id));control.snap=snap;try{await picks;}catch{}if(control.signal.aborted)return;const lines=snap&&unchanged(snap)?messageLines(snap):[];if(!lines.length){if(preparing===control)preparing=null;return;}
 try{await player.prepare(lines,{signal:control.signal,valid:()=>active&&preparing===control&&unchanged(snap),each:()=>queueRender([snap.id])});}
 catch(error){if(!control.signal.aborted&&error?.name!=='AbortError')notice('提前生成语音没做完：'+error.message);}finally{if(preparing===control)preparing=null;}}
/** What a character said in the story lately (their lines' translations), for picking their voice. */
function saidBy(name){const out=[];for(const m of (context()?.chat||[]).slice(-40)){if(!m||m.is_user||m.is_system)continue;for(const line of parsed(String(m.mes||''))?.lines||[])if(line.role===name)out.push(line.translation||line.text);}return out.slice(-8);}
const THOUGHT_STRIP_RE = /<(think_nya|report_nya|think|thinking|reasoning|thought|analysis)~?(?:\s[^<>]*)?>[\s\S]*?(?:<\/\1~?\s*>|$)/gi;
const proseForMentionScan = text => String(text || '').replace(THOUGHT_STRIP_RE, '');
function canMentionMatchRole(r, open, here, roleGroups) {
  if (!r || !r.name || r.name.length < 2 || isPlaceholderRole(r.name)) return false;
  if (isNonStoryRole(r, roleGroups)) return false;
  if (here && !here.pending) return (here.members || []).includes(r.name) || roleInSpace(r, here);
  const card = open?.key || '';
  if (card && Array.isArray(r.cards) && r.cards.length > 0) {
    return r.cards.includes(card) || r.cards.some(k => String(k).startsWith(card + '#'));
  }
  return true;
}
// Without voice tags a role is still met when the story names it (names of 2+ characters), without hijacking other cards' or drawing-only roles.
function tagSpeakers(messages){if(!active||backend?.here()?.pending)return;const open=openSpace(),key=open.save?`${open.key}#${open.save}`:open.key,here=backend?.here?.(),roleGroups=settings?.roleGroups||[],names=new Set();if(!key)return;const unmet=(seen().routes||[]).filter(r=>!(Array.isArray(r.cards)&&r.cards.includes(key))&&canMentionMatchRole(r,open,here,roleGroups)).map(r=>r.name);for(const m of messages){if(!m||m.is_user||m.is_system)continue;const raw=String(m.mes||''),text=proseForMentionScan(raw);for(const line of parsed(raw)?.lines||[])if(line.role)names.add(line.role);for(const name of unmet)if(text.includes(name))names.add(name);}try{backend.tagRoles([...names],key);}catch{}}
/** A chat was opened: close the old scope at once. Some hosts publish CHAT_CHANGED before metadata is ready. */
let spaceRetry=0,spaceTurn=0,injectedSpaceKey='';
const spaceSig=()=>{try{const s=openSpace();return `${s.key||''}#${s.save||''}`;}catch{return '';}};
function refreshSpace(){if(!active||!backend)return;clearTimeout(spaceRetry);const turn=++spaceTurn;
 const follow=(attempt=0)=>{if(!active||!backend||turn!==spaceTurn)return;try{backend.setSpace(openSpace());if(!backend.here()?.pending){for(const id of [...awaitingStoryReplies.keys()]) processReceivedStoryReply(id);memoryHost?.refreshStory();tagSpeakers((context()?.chat||[]).slice(-200));inject();return;}}catch{backend.setSpace({key:'',name:'',members:[]});}
  // Bounded retries only; later host render/receive events can also finish loading the identity. Never invent a fallback key.
  if(attempt<20)spaceRetry=setTimeout(()=>follow(attempt+1),100);};follow();}
function spaceChanged(){clearPrompts();injectedSpaceKey='';storyGeneration.drawTurn=null;awaitingStoryReplies.clear();for(const t of settleTimers)clearTimeout(t);settleTimers.clear();settleRetries.clear();for(const t of phoneSyncTimers.values())clearTimeout(t);phoneSyncTimers.clear();for(const t of healTimers.values())clearTimeout(t);healTimers.clear();viewportDecorator?.reset?.();lastContextCapture=null;chatIdentity?.change();chatIdentityHost?.change();refreshSpace();momentsHost?.storyReady?.().then(()=>{if(active)inject();}).catch(()=>{});}
function pendingSpace(){if(backend?.here()?.pending)refreshSpace();}
function tavernAvatars(){const ctx=context(),thumb=(type,file)=>typeof ctx?.getThumbnailUrl==='function'?ctx.getThumbnailUrl(type,file):`/thumbnail?type=${type}&file=${encodeURIComponent(file)}`,characters={};
 for(const c of ctx?.characters||[])if(c?.name&&c.avatar&&c.avatar!=='none'&&!characters[c.name])characters[c.name]=thumb('avatar',c.avatar);
 const open=ctx?.characters?.[ctx?.characterId];if(open?.name&&open.avatar&&open.avatar!=='none')characters[open.name]=thumb('avatar',open.avatar);
 const persona=personas?.user_avatar;return {me:persona?thumb('persona',persona):'',characters};}
/** What a ComfyUI workflow written for the tavern's image generation may use: this chat's avatars, its own placeholders. */
function comfyPictures(){const ctx=context(),file=ctx?.characters?.[ctx?.characterId]?.avatar,persona=personas?.user_avatar;
 return {character:file&&file!=='none'?'/characters/'+encodeURIComponent(file):'',user:persona?'/User Avatars/'+encodeURIComponent(persona):'',placeholders:(ctx?.extensionSettings?.sd?.comfy_placeholders||[]).map(p=>({find:p?.find,replace:ctx.substituteParams?.(String(p?.replace??''))??p?.replace}))};}
// 保存到酒馆: the tavern user's own files (data/<user>/user/files), through the tavern's file API with its request headers.
function tavernFiles(){const headers=()=>({'Content-Type':'application/json',...(context()?.getRequestHeaders?.()||{})});
 const base64=async blob=>{const bytes=new Uint8Array(await blob.arrayBuffer());let text='';for(let i=0;i<bytes.length;i+=0x8000)text+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(text);};
 return {async read(name,{blob=false}={}){const r=await fetch('/user/files/'+encodeURIComponent(name),{cache:'no-store'});if(r.status===404)return null;if(!r.ok)throw Error(`读不到酒馆里的 ${name}（${r.status}）`);return blob?r.blob():r.text();},
  async write(name,data){const r=await fetch('/api/files/upload',{method:'POST',headers:headers(),body:JSON.stringify({name,data:await base64(data instanceof Blob?data:new Blob([data]))})});if(!r.ok)throw Error(`酒馆没有存上 ${name}（${r.status}${r.status===413?'，文件太大':''}）`);},
  async remove(name){const r=await fetch('/api/files/delete',{method:'POST',headers:headers(),body:JSON.stringify({path:'user/files/'+name})});if(!r.ok&&r.status!==404)throw Error(`删不掉酒馆里的 ${name}（${r.status}）`);},
  // 视觉小说的立绘 (user/images) and 模型 (user/files) by their path, for backups. writePath puts a file back where it was
  // when the tavern lets it, and returns where it landed.
  async readPath(path){const r=await fetch('/'+String(path).replace(/^\//,''),{cache:'no-store'});if(r.status===404)return null;if(!r.ok)throw Error(`读不到酒馆里的 ${path}（${r.status}）`);return r.blob();},
  async hasPath(path){const url='/'+String(path).replace(/^\//,'');let r=await fetch(url,{method:'HEAD',cache:'no-store'});if(r.status===405)r=await fetch(url,{cache:'no-store'});return r.ok;},
  async removePath(path){const r=await fetch('/api/images/delete',{method:'POST',headers:headers(),body:JSON.stringify({path})});if(!r.ok&&r.status!==404)throw Error(`删不掉酒馆里的 ${path}（${r.status}）`);},
  async writePath(path,blob){const p=String(path).replace(/^\//,''),parts=p.split('/'),file=parts.pop();
   if(/^user\/files\//.test(p)){await this.write(file,blob);return p;}
   const ext=(file.match(/\.(\w+)$/)||[])[1]?.toLowerCase()||'png',folder=parts.slice(2).join('/');
   const r=await fetch('/api/images/upload',{method:'POST',headers:headers(),body:JSON.stringify({image:await base64(blob),format:ext==='jpeg'?'jpg':ext,filename:file.replace(/\.\w+$/,''),...(folder?{ch_name:folder}:{})})});
   if(!r.ok)throw Error(`立绘没能存回酒馆（${r.status}${r.status===413?'，文件太大':''}）`);return tavernPicture((await r.json()).path);}};}
const deviceName=()=>(/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent||'')?'手机':'电脑')+' · '+browserName();
// Leaving the page (or switching away on a phone) saves what is waiting, so the other device sees it.
function flushSync(){if(document.visibilityState==='visible'){storyHost?.foregroundResume();return;}if(document.visibilityState!=='hidden'||!backend)return;backend.ledger?.flush().catch(()=>{});storyHost?.flushVectorSidecar?.()?.catch?.(()=>{});if(backend.syncState?.pending||backend.vaultState?.pendingPush)backend.syncNow().catch(()=>{});}
function notice(message){remember(message);if(globalThis.toastr)globalThis.toastr.info(message,'ST-iPhonie');else console.info('[ST-iPhonie]',message);}
function formats(){return knownFormats(settings);}
// 回复后单独配音 (core/voice-plan.js, run by the picture host with 回复后单独配图): the story request carries no voice rule;
// the lines are voiced after the reply, with the voice preset's prompt for the speakers of this chat.
const storyFormat=()=>settings.presets.find(p=>p.id===settings.activePreset)?.format||DEFAULT_FORMAT;
const voicePlan={wanted:()=>voiceOn()&&settings.general.voiceMode==='separate',has:text=>parsed(text).lines.length>0,format:storyFormat,
 rules:()=>{const only=speakers();return promptPlan(seen(),modelRules(seen(),only),only).map(p=>p.text).join('\n\n');},
 strip:text=>{const {lines}=parsed(text);let out='',at=0;for(const l of lines){out+=text.slice(at,l.start)+(l.tagOnly?'':'“'+l.translation+'”');at=l.end;}return out+text.slice(at);}};
// What a reply shows: picture tags become placeholders, sound tags small chips (left out while 音效 is off), voice lines
// become waves (or plain lines when voice is off).
const soundsOn=()=>settings?.sounds?.enabled===true;
// marks: the lines and pictures become invisible PUA marks now and expand after the card's regex and Markdown.
let lastRoles=[],lastInner=[],lastPics=[];
const phoneNote = text => {
  if (!/<(?:i?phone|iphonie)\b/i.test(String(text ?? ''))) return renderPhoneNotes(text, context()?.powerUserSettings?.reasoning, null);
  if (!settings?.chat?.proactive?.on) return renderPhoneNotes(text, context()?.powerUserSettings?.reasoning, {disabled: true});
  return renderPhoneNotes(text, context()?.powerUserSettings?.reasoning,
    backend ? {token:marker,known:new Set(backend.contacts().map(c=>c.name)),resolve:name=>chats?.resolveContactName?.(name)||''} : null);
};
const drawOn = () => settings?.draw?.enabled === true;
const savedPicFilter = id => {
  if (drawOn()) return null;
  const pics = context()?.chat?.[id]?.extra?.sttts_pics;
  return tag => tag.tagName === 'i-img' || hasSavedPicture(pics, tag.hash);
};
function transform(text,marks=false,id){const cleanInput=typeof text==='string'&&text.includes('sttts-')?unbakeStaleDom(text):text;const hidden=settings?.general?.hideStoryWaves===true,compatGallery=settings?.draw?.compatGallery===true,keepPic=savedPicFilter(id);const prePic=phoneNote(withoutOutfits(cleanInput));let picOut;if(compatGallery){const all=parsePictures(prePic);lastPics=keepPic?all.filter(keepPic):all;picOut=keepPic?withoutPictures(prePic,{keep:keepPic}):withoutPictures(prePic);}else if(marks){const mp=markPictures(prePic,keepPic?{keep:keepPic}:undefined);lastPics=mp.tags;picOut=mp.text;}else{lastPics=[];picOut=renderPictures(prePic,marker,{passive:hidden,pictures:context()?.chat?.[id]?.extra?.sttts_pics||{},keep:keepPic});}const out=renderBgm(renderSounds(picOut,marker,!hidden&&soundsOn()),marker,!hidden&&settings?.music?.bgm&&settings.music.bgm!=='off');const p=parsed(out);lastRoles=p.lines.map(l=>l.role);
 // 心声 (its emotion says so, or the preset's marks wrap it) is shown in the story's italics, not as a quoted line.
 lastInner=withMarks(out,p.lines,settings.presets.find(x=>x.id===settings.activePreset)?.marks).map(l=>lineEffect(l)==='inner');
 return p.lines.length?(storyWavesOn()?(marks?markDialogue(out,p.format,lastInner):renderDialogue(out,p.format,marker,lastInner)):plainDialogue(out,p.format)):out;}
// Remembered by text: every redraw of the chat reads each reply again, and long replies (HTML 小剧场) are slow to read.
const readings=new Map();function remembered(key,kind,fn){const list=formats().join('|'),hit=readings.get(key);if(hit&&hit.list===list&&kind in hit){readings.delete(key);readings.set(key,hit);return hit[kind];}const entry=hit&&hit.list===list?hit:{list};entry[kind]=fn();readings.delete(key);readings.set(key,entry);if(readings.size>1200)readings.delete(readings.keys().next().value);return entry[kind];}
// 别名: a line's speaker is the role it means (夏尔·凡多姆海恩 is 夏尔's), so one role has one voice. The roles' names are part of the key.
const roleKey = () => (seen()?.routes || []).map(r => r.name + '=' + (r.aliases || []).join(',')).join('|');
function parsed(message){return remembered(String(message)+'\u0001'+roleKey(),'parsed',()=>{for(const format of formats()){try{const lines=withRoles(seen()?.routes,parseDialogue(message,format));if(lines.length)return {format,lines};}catch{}}return {format:formats()[0],lines:[]};});}
function clearPrompts(){const ctx=context();if(!ctx)return;for(const key of Object.keys(ctx.extensionPrompts||{})){if(key.startsWith('sttts.entry.'))ctx.setExtensionPrompt(key,'',-1,0);}prompts.clear();promptTitles.clear();}
// Who may speak in this reply: the chat's character (all members in a group), anyone who spoke with a voice tag in the
// last 8 messages, and anyone named in the last 3. Reading rules and the language line are written only for them.
function speakers(){const ctx=context(),names=new Set(),add=n=>{if(n&&String(n).trim())names.add(String(n).trim());};if(!ctx)return [];add(ctx.name2);
 if(ctx.groupId){const group=ctx.groups?.find(g=>g.id===ctx.groupId);for(const member of group?.members||[])add(ctx.characters?.find(c=>c.avatar===member)?.name);}
 const recent=(ctx.chat||[]).filter(m=>m&&!m.is_system).slice(-8);for(const m of recent){if(!m.is_user)add(m.name);for(const line of parsed(m.mes||'').lines)add(line.role);}
 const text=proseForMentionScan(recent.slice(-3).map(m=>m.mes||'').join('\n')),open=openSpace(),here=backend?.here?.(),roleGroups=settings?.roleGroups||[];for(const r of seen().routes)if(canMentionMatchRole(r,open,here,roleGroups)&&text.includes(r.name))add(r.name);return [...names];}
function inject(type,options,dryRun){clearPrompts();if(!active)return;const only=speakers();injectedSpaceKey=spaceSig();for(const p of [...(voiceOn()&&settings.general.voiceMode==='inline'?promptPlan(seen(),modelRules(seen(),only),only):[]),...drawPromptPlan(seen(),undefined,backend.drawCast(only,{strict:true})),...(chats?.bringPlan(typeof type==='string'?type:'',dryRun===true)||[]),...(chats?.storyPlan(only)||[]),...(momentsHost?.storyPlan(typeof type==='string'?type:'',dryRun===true)||[]),...(wardrobeHost?.storyPlan(typeof type==='string'?type:'',dryRun===true)||[]),...(journalHost?.storyPlan(typeof type==='string'?type:'',dryRun===true)||[]),...(generatorHost?.storyPlan(typeof type==='string'?type:'',dryRun===true)||[]),...(memoryHost?.storyPlan()||[]),...(soundHost?.promptPlan()||[]),...(musicHost?.promptPlan()||[])]){context().setExtensionPrompt(p.key,p.text,p.position,p.depth,false,p.role);prompts.add(p.key);if(p.title)promptTitles.set(p.key,String(p.title).trim());}
 // Last of all: the rules add to the reply and never cut it down (a card's thinking, 状态栏 and 选项 stay).
 if(prompts.size){context().setExtensionPrompt(KEEP_KEY,KEEP_REPLY,1,0,false,0);prompts.add(KEEP_KEY);}}
const KEEP_KEY='sttts.entry.zz-keep';
function persist(next){return backend.save(next);}
const voiceOn=()=>settings?.general?.voiceEnabled!==false;
const storyWavesOn=()=>voiceOn()&&settings?.general?.hideStoryWaves!==true;
function storeSettings(next){const voiced=voiceOn(),waves=storyWavesOn(),sounded=soundsOn(),drawn=drawOn(),compatGal=settings?.draw?.compatGallery===true,oldFormats=formats().join('\n'),reading=settings?.narration?.enabled===true;settings=next;syncPanelTheme();if(reading&&next.narration?.enabled!==true)player?.dropNarration();context().extensionSettings[NAMESPACE]=structuredClone(next);context().saveSettingsDebounced();if(active){memoryHost?.refreshStory();momentsHost?.storyReady?.().then(()=>{if(active)inject();}).catch(()=>{});inject();syncFloating();vnHost?.refresh();if(voiced!==voiceOn()){player.stop();rerender();}else if(waves!==storyWavesOn()||sounded!==soundsOn()||drawn!==drawOn()||compatGal!==(next?.draw?.compatGallery===true)||oldFormats!==formats().join('\n'))rerender();else scheduleRender();}}
// Hidden floors (/hide) are still the story: their waves play, and they can be voiced again.
function currentMessage(id){const ctx=context(),message=ctx.chat[id];if(!storyReply(message))return null;return {message,chat:ctx.getCurrentChatId?.()??ctx.chatId,id,raw:message.mes,swipe:message.swipe_id};}
// The same lines as when the reply was taken: another plugin writing into it around them (柏宝绘 adding its
// <bbi_image> prompt after the reply, say) leaves what plays, and where each line is, as it was.
function sameLines(now,snap){if(now.raw===snap.raw||now.raw===snap.alike)return true;const key=s=>JSON.stringify(messageLines(s).map(l=>[l.role||'',l.text||'',l.translation||'',l.emotion||'']));if((snap.linesKey??=key(snap))!==key(now))return false;snap.alike=now.raw;return true;}
function unchanged(snap){const now=currentMessage(snap.id);if(!active||!now||!sameTurnChat(now.chat,snap.chat)||now.swipe!==snap.swipe)return false;const a=now.message,b=snap.message;return (a===b||!!b?.send_date&&a.send_date===b.send_date&&a.name===b.name)&&sameLines(now,snap);}
/** 台词小窗: the latest reply (of the last few) that has voiced lines, as {id, name, lines}. */
function latestLines(){const chat=context()?.chat||[];for(let i=chat.length-1,seen=0;i>=0&&seen<6;i--){const snap=currentMessage(i);if(!snap)continue;seen++;const lines=messageLines(snap);if(lines.length)return {id:i,name:snap.message.name||'',lines:lines.map(l=>({role:l.role||'',text:l.text||'',translation:l.translation||''}))};}return null;}
function voiceWindowLines(){if(voiceWindowMessage){if(!unchanged(voiceWindowMessage)||context()?.chat?.at(-1)!==voiceWindowTail)voiceWindowMessage=null;else return {id:voiceWindowMessage.id,name:voiceWindowMessage.message.name||'',lines:messageLines(voiceWindowMessage)};}return latestLines();}
function openVoiceWindow(id){if(!voiceOn())throw Error('请先打开正文语音');const snap=currentMessage(id);if(!snap||!messageLines(snap).length)throw Error('这层楼还没有配音台词');voiceWindowMessage=snap;voiceWindowTail=context()?.chat?.at(-1);if(!settings.general.voiceIsland)backend.updateGeneral({voiceIsland:true});voiceIsland?.open();}

function messageLines(snap){return withMarks(snap.raw,parsed(snap.raw).lines,settings.presets.find(p=>p.id===settings.activePreset)?.marks);}
function voicedFloors({from=0,to}={}){const chat=context()?.chat;if(!Array.isArray(chat)||!chat.length)return [];const lo=Math.max(0,Number.isFinite(Number(from))?Math.floor(Number(from)):0);const hi=Math.min(chat.length-1,to===undefined||to===null?chat.length-1:Math.floor(Number(to)));if(!Number.isFinite(hi)||hi<lo)return [];const out=[];for(let id=lo;id<=hi;id++){const snap=currentMessage(id);if(snap&&messageLines(snap).length>0)out.push(id);}return out;}
// Social refresh reads the completed reply, including separately inserted voice and picture tags.
const receivedReplies = new WeakMap();
const normTurnChat = v => String(v ?? '').replace(/\.jsonl$/i, '');
const sameTurnChat = (a, b) => normTurnChat(a) === normTurnChat(b);
const awaitingStoryReplies = new Map();
const settleRetries = new Map(), settleTimers = new Set(), phoneSyncTimers = new Map();
const storyGeneration = {running:false,stopped:false};
function schedulePhoneSync(id) {
  if (!active || !Number.isInteger(id) || id < 0 || !settings?.chat?.proactive?.on) return;
  const old = phoneSyncTimers.get(id); if (old) clearTimeout(old);
  const timer = setTimeout(() => {
    phoneSyncTimers.delete(id);
    if (!active || storyGeneration.running || backend?.here?.()?.pending) return;
    const msg = context()?.chat?.[id];
    if (!msg || !storyReply(msg) || msg.is_system) return;
    tagSpeakers([msg]);
    chats?.deliver(id).catch(error => backend?.reportDiagnostic?.('正文手机接收', error, 'warn'));
  }, 150);
  phoneSyncTimers.set(id, timer);
}
function startStoryGeneration(type, options, dryRun) { if(!dryRun&&type!=='quiet'&&type!=='impersonate'){const ctx=context(), chat=ctx.chat || [], last=chat.at(-1);
 storyGeneration.drawTurn={chat:ctx.getCurrentChatId?.()??ctx.chatId,length:chat.length,lastText:last?.mes,lastSwipe:last?.swipe_id,lastIsUser:Boolean(last?.is_user),type,enabled:!!settings.draw?.enabled && settings.draw.mode!=='manual'};
 storyGeneration.running=true;storyGeneration.stopped=false;} }
function finishStoryGeneration(stopped=false) {
 const wasRunning=storyGeneration.running;
 storyGeneration.running=false;
 if(stopped)storyGeneration.stopped=true;
 if(storyGeneration.stopped){awaitingStoryReplies.clear();return;}
 // Streaming hosts may finish a genuine new reply without emitting MESSAGE_RECEIVED.
 const turn=storyGeneration.drawTurn, ctx=context(), id=(ctx.chat?.length || 0)-1, last=ctx.chat?.[id];
 if(wasRunning && turn && !turn.claimed && sameTurnChat(turn.chat,ctx.getCurrentChatId?.()??ctx.chatId) && id>0 && last && !last.is_user && !last.is_system &&
    (id>=turn.length || (id===turn.length-1 && (turn.lastIsUser || (['swipe','regenerate','continue'].includes(turn.type) &&
      (last.swipe_id!==turn.lastSwipe || last.mes!==turn.lastText)))))) markStoryReply(id);
 for(const id of [...awaitingStoryReplies.keys()]) processReceivedStoryReply(id);
 if(wasRunning && id>=0 && typeof scheduleRender==='function') { scheduleRender([id]); const endTimer=setTimeout(()=>{settleTimers.delete(endTimer);if(active&&(typeof streaming!=='function'||!streaming()))scheduleRender([id]);},180); settleTimers.add(endTimer); }
}
function markStoryReply(id) {
 const ctx=context(), message=ctx?.chat?.[id];if(!message||!storyReply(message))return;
 awaitingStoryReplies.set(Number(id),{message,chat:ctx.getCurrentChatId?.()??ctx.chatId,swipe:message.swipe_id,date:message.send_date,name:message.name});
 if(awaitingStoryReplies.size>32)awaitingStoryReplies.delete(awaitingStoryReplies.keys().next().value);
}
function takeStoryReply(id,message) {
 const old=awaitingStoryReplies.get(Number(id));awaitingStoryReplies.delete(Number(id));const ctx=context();
 return !!old&&sameTurnChat(old.chat,ctx.getCurrentChatId?.()??ctx.chatId)&&message.swipe_id===old.swipe&&(message===old.message||!!old.date&&message.send_date===old.date&&message.name===old.name);
}
// A render can come from reopening, scrolling, editing, or a brand-new reply.
function processReceivedStoryReply(id) {
 const message=context()?.chat?.[id];
 if(storyGeneration.running || storyGeneration.stopped || backend?.here?.()?.pending || !message || !takeStoryReply(id,message)) return;
 return afterStoryReply(id);
}
function hasActiveGenerationTurn(id) {
 const ctx=context(), chat=ctx?.getCurrentChatId?.()??ctx?.chatId, turn=storyGeneration.drawTurn, n=Number(id);
 if(!turn || !sameTurnChat(turn.chat,chat) || !Number.isInteger(n) || n<0) return false;
 if(storyGeneration.running) return true;
 const msg=ctx?.chat?.[n];
 return n>=turn.length || (n===turn.length-1 && ((turn.lastIsUser && msg && !msg.is_user) || ['swipe','regenerate','continue'].includes(turn.type) || n===0));
}
function receiveStoryReply(id) {
 if (!storyGeneration.running && storyGeneration.stopped) storyGeneration.stopped = false;
 if (storyGeneration.stopped || !hasActiveGenerationTurn(id)) return;
 markStoryReply(id);
 return processReceivedStoryReply(id);
}
async function afterStoryReply(id) {
 const owner=backend, host=pictures, ctx=context(), message=ctx?.chat?.[id];
 if(!message || !storyReply(message) || message.is_system) return;
 const chat=ctx.getCurrentChatId?.()??ctx.chatId, swipe=message.swipe_id, date=message.send_date, name=message.name;
 const turn=storyGeneration.drawTurn;
 const eligible=turn && !turn.claimed && sameTurnChat(chat,turn.chat) && id>0 && id===ctx.chat.length-1 &&
   (id>=turn.length || (id===turn.length-1 && (turn.lastIsUser || (['swipe','regenerate','continue'].includes(turn.type) && (swipe!==turn.lastSwipe || message.mes!==turn.lastText)))));
 if(eligible) turn.claimed=true;
 const canDraw=()=>!!eligible && same() && storyGeneration.drawTurn===turn && !storyGeneration.stopped && turn.enabled && settings.draw?.enabled && settings.draw.mode!=='manual';
 const last=receivedReplies.get(message);
 if(last && sameTurnChat(last.chat,chat) && last.swipe===swipe) return;
 const entry={chat,swipe};
 receivedReplies.set(message,entry);
 const same=()=>{
   const now=context(), current=now?.chat?.[id];
   return active && backend===owner && pictures===host && current && current.swipe_id===swipe &&
     sameTurnChat(now.getCurrentChatId?.()??now.chatId,chat) && (current===message || !!date && current.send_date===date && current.name===name);
 };
 try {
   if(!await settledReply(context,id,settings.narration)) {
     if(receivedReplies.get(message)===entry) receivedReplies.delete(message);
     if(same()) {
       if(eligible) turn.claimed=false;
       markStoryReply(id);
       const retryKey = `${chat}|${id}|${swipe ?? ''}`, tries = (settleRetries.get(retryKey) || 0) + 1;
       if (tries <= 4) {
         settleRetries.set(retryKey, tries);
         if (settleRetries.size > 64) settleRetries.delete(settleRetries.keys().next().value);
         const timer = setTimeout(() => { settleTimers.delete(timer); if (active) processReceivedStoryReply(id); }, 350);
         settleTimers.add(timer);
       }
     }
     return;
   }
   settleRetries.delete(`${chat}|${id}|${swipe ?? ''}`);
   if(!same()) return;
   const prep = await host?.prepareReply(id,{canDraw});
   if(prep?.reason==='missing_tag'){
     if(receivedReplies.get(message)===entry) receivedReplies.delete(message);
     if(eligible) turn.claimed=false;
     return;
   }
 } catch(error) { if(error?.name!=='AbortError') notice(error.message); }
 if(!same()) return;
 receivedReplies.set(context().chat[id],entry);
 await chats?.storyReplied(id).catch(error=>owner.reportDiagnostic?.('正文手机接收',error,'warn'));
 if(!same()) return;
 if(canDraw()) host?.autoPictures(id,canDraw).catch(e=>notice(e.message));momentsHost?.storyReplied();appsHost?.storyReplied(id).catch(()=>{});
}
let floorVoiceJob = null, interruptedReply = null;
function interruptedAt(id) {
 if (interruptedReply && !unchanged(interruptedReply.snap)) interruptedReply = null;
 return interruptedReply?.snap.id === id ? interruptedReply : null;
}
function resumeLine(id) {
 const stopped = interruptedAt(id);
 return stopped ? stopped.queue[stopped.index]?.uiIndex ?? -1 : undefined;
}
function floorVoiceLabel(id) {
 const job = floorVoiceJob;
 if (job?.id !== id || job.signal.aborted) return '整楼生成语音';
 if (!job.total) return '正在标注台词…';
 return `正在生成语音 · ${job.ready}/${job.total}`;
}
async function generateFloorVoice(id) {
 if (!voiceOn()) throw Error('请先打开正文语音');
 if (!settings.general.cacheEnabled) throw Error('请先到「存储空间」打开「保存语音缓存」');
 if (floorVoiceJob && !floorVoiceJob.signal.aborted) { notice('已有一楼正在生成语音'); return; }
 let snap = currentMessage(id);
 if (!snap) throw Error('楼层内容已变化');
 let lines = messageLines(snap);
 const controller = new AbortController(), {signal} = controller;
 const job = {id, controller, signal, snap: lines.length ? snap : null, total: lines.length, ready: 0, skipped: 0};
 floorVoiceJob = job;
 notice(lines.length ? '开始生成这层的语音' : '正在标注这层的台词');
 try {
  if (!lines.length) {
   const revision = replyRevision(context, id, settings.narration);
   await pictures.voiceMessage(id);
   if (signal.aborted || !revision?.current()) return;
   snap = currentMessage(id);
   if (!snap) return;
   lines = messageLines(snap);
   if (!lines.length) throw Error('这层还没有可配音的台词');
   job.snap = snap;
   job.total = lines.length;
  }
  await voiceAhead([snap.message]);
  const valid = () => voiceOn() && unchanged(snap) && floorVoiceJob === job;
  const made = await player.prepare(lines, {signal, valid, each: () => queueRender([id]),
   progress: counts => Object.assign(job, counts)});
  if (signal.aborted || !valid()) return;
  if (job.ready + job.skipped < job.total) { notice(`已准备 ${job.ready}/${job.total} 句，可从楼层工具继续生成`); return; }
  const skipped = job.skipped ? `，跳过 ${job.skipped} 句未配置音色的台词` : '';
  notice(job.ready ? (made ? `已准备 ${job.ready} 句语音` : '这层的语音已就绪') + skipped : '这层台词还没有配置音色');
 } catch (error) {
  if (!signal.aborted) throw Error(`整楼语音未完成（${job.ready}/${job.total || '—'}） · ${error.message}`);
 } finally { if (floorVoiceJob === job) floorVoiceJob = null; }
}

function latestMessage(){const chat=context().chat;for(let id=chat.length-1;id>=0;id--){const snap=currentMessage(id);if(snap&&parsed(snap.raw).lines.length)return snap;}return null;}
function selectedDialogue(){if(selectedMessage&&!unchanged(selectedMessage))selectedMessage=null;return selectedMessage||latestMessage();}
// A revision also distinguishes identical lines in different chats or swipes. The panel can reject a stale action.
function currentDialogue(){const snap=selectedDialogue();if(snap?(!dialogueMessage||!unchanged(dialogueMessage)||dialogueMessage.id!==snap.id):!!dialogueMessage){dialogueMessage=snap;dialogueRevision++;}return {id:snap?.id??-1,lines:snap?messageLines(snap):[],revision:dialogueRevision,resumeAt:snap?resumeLine(snap.id):undefined};}
// Menu entries retain the exact message/chat/swipe seen when the picker opened.
const dialogueChoices=new Map();
function listDialogueReplies(){dialogueChoices.clear();const rows=[];for(let id=context().chat.length-1;id>=0;id--){const snap=currentMessage(id);if(!snap)continue;const lines=parsed(snap.raw).lines;if(!lines.length)continue;const token=crypto.randomUUID();dialogueChoices.set(token,snap);rows.push({id,token,name:String(snap.message.name||lines[0].role||''),count:lines.length,preview:lines[0].translation.slice(0,80)});}return rows;}
function selectDialogue(id,token){const snap=dialogueChoices.get(token);if(!snap||snap.id!==id||!unchanged(snap)||!parsed(snap.raw).lines.length){dialogueChoices.clear();throw Error('楼层内容已变化，请重新展开选择');}const previous=selectedDialogue();selectedMessage=snap;dialogueChoices.clear();if(!previous||previous.id!==snap.id||!unchanged(previous)){playbackMessage=null;player.stop('等待播放');}return currentDialogue();}
async function playMessage(id, index) {
 let snap = currentMessage(id);
 if (!snap) return;
 if (index === undefined && voicePlan.wanted() && !messageLines(snap).length) {
  const before = snap;
  try { await pictures.prepareReply(id, {retry:true, canDraw:()=>false, respectRequireTag:false}); }
  catch (error) { notice(error.message); return; }
  snap = currentMessage(id);
  if (!snap || snap.chat !== before.chat || snap.swipe !== before.swipe
    || (snap.message !== before.message && !(before.message.send_date && snap.message.send_date === before.message.send_date && snap.message.name === before.message.name))) return;
  if (!messageLines(snap).length) { notice('这层回复还没有配上音，请用「整楼生成语音」重试'); return; }
 }
 const current = player.queue[player.index], whole = index === undefined;
 if (!whole && !player.boundary && playbackMessage && unchanged(playbackMessage) && playbackMessage.id === id
   && current?.uiIndex === index && ['playing','generating','paused'].includes(player.phase)) {
  selectedMessage = snap; player.toggle(); return;
 }
 const lines = messageLines(snap).map((line, uiIndex) => ({...line, uiIndex}));
 if (!whole && !lines[index]) {
  healed.delete(id); redrawMessage(id,snap.message); scheduleRender(); notice('这句台词和消息内容对不上了，已经重新画好，请再点一次'); return;
 }
 selectedMessage = playbackMessage = snap;
 if (!whole) return player.start([lines[index]], () => unchanged(snap));
 const stopped = interruptedAt(id);
 interruptedReply = null;
 const narration = settings.narration;
 let queue = stopped?.queue ?? lines, startAt = stopped?.index ?? 0;
 if (!stopped && narration?.enabled) {
  queue = readingPlan(snap.raw,lines,narration.skip,narration.body).map(x=>x.narration!==undefined
    ? {role:NARRATOR,narration:true,emotion:'calm',text:x.narration,translation:x.narration} : lines[x.line]);
 } else if (stopped && !narration?.enabled) {
  startAt = queue.slice(0,startAt).filter(line => !line.narration).length;
  queue = queue.filter(line => !line.narration);
  if (startAt >= queue.length) { player.stop('播放完成'); return; }
 }
 if (queue.some(line => line.narration) && narration?.voice !== 'role') speech?.prime();
 return player.start(queue, () => unchanged(snap), null, {ahead:true, startAt,
  onFailure:(failedAt, keptQueue)=>{ interruptedReply = {snap, index:failedAt, queue:keptQueue}; }});
}
function playStepMessage(id){const snap=currentMessage(id);if(!snap)return;const same=playbackMessage&&unchanged(playbackMessage)&&playbackMessage.id===id;if(same&&player.stepwise&&['playing','generating','paused'].includes(player.phase))return player.toggle();const current=same?player.queue[player.index]?.uiIndex:0,lines=messageLines(snap).map((line,uiIndex)=>({...line,uiIndex}));selectedMessage=playbackMessage=snap;return player.start(lines.slice(Number.isInteger(current)?current:0),()=>unchanged(snap),null,{ahead:true,stepwise:true});}
// 视觉小说: one line of a message, only when it has a voice (the stage never stops to ask for one).
const lineVoiced=line=>{if(!line)return false;const r=seen().routes.find(x=>x.name===line.role),c=settings.connections;return !!(r&&(r.voice?.trim()||(r.engine==='fish'&&c.fish?.params?.references?.length)||(r.engine==='mini'&&c.mini?.params?.timbre_weights?.length)));};
// playbackMessage stays empty: the stage plays the story's sounds itself (the voice would play them again).
function playLine(id,index){const snap=currentMessage(id);if(!snap)return;const lines=messageLines(snap).map((line,uiIndex)=>({...line,uiIndex}));if(!lineVoiced(lines[index]))return;selectedMessage=snap;playbackMessage=null;player.start([lines[index]],()=>unchanged(snap));}
// 旁白 on the stage: 整篇朗读's voice (the system's, or the 旁白 role when it has one).
function narrateLine(text){if(settings.narration?.voice==='role'?!lineVoiced({role:NARRATOR}):!speech)return;if(settings.narration?.voice!=='role')speech.prime();playbackMessage=null;player.start([{role:NARRATOR,narration:true,emotion:'calm',text,translation:text}],()=>active);}
function playSelected(){const snap=selectedDialogue();if(snap)return playMessage(snap.id);notice('当前聊天还没有可朗读的台词');}
let lastStatusFloorId = null;
function status(value){const inVn=!!vnHost?.showing;vnHost?.status(value.phase);try{soundHost?.voice(value,playbackMessage,playbackMessage?parsed(playbackMessage.raw).lines:[]);}catch{}try{musicHost?.voice(value.phase);}catch{}if(!inVn)floating?.update(value);const label=document.querySelector('#sttts-extension-entry .sttts-status');if(label)label.textContent=value.message;const toggle=document.querySelector('#sttts-toggle');if(toggle){toggle.textContent=value.phase==='paused'?'继续':'暂停';toggle.disabled=!['playing','generating','paused'].includes(value.phase);}const stop=document.querySelector('#sttts-stop');if(stop)stop.disabled=['idle','error'].includes(value.phase);frame?.contentWindow?.stTtsUpdate?.(value);if(value.phase==='error'&&!panel?.open)notice(value.message);const ids=new Set();if(Number.isInteger(playbackMessage?.id))ids.add(playbackMessage.id);if(Number.isInteger(lastStatusFloorId))ids.add(lastStatusFloorId);lastStatusFloorId=Number.isInteger(playbackMessage?.id)?playbackMessage.id:null;if(ids.size)scheduleRender(ids);else if(Number.isInteger(selectedMessage?.id)&&['idle','error'].includes(value.phase))scheduleRender([selectedMessage.id]);}
// A reply whose voice lines were not turned into waves when it was first drawn (seen once after a generation) is redrawn once.
const healed=new Map(),framed=new Set(),markRoles=new Map(),streaming=()=>{const p=context()?.streamingProcessor;return !!p&&!p.isFinished;};
// Throttled, not debounced: other extensions that keep changing #chat cannot postpone the waves forever.
// 酒馆助手 and the like turn code blocks into live frontends after a message is drawn (wrapping its <pre>) and do not watch later redraws.
// Our redraws never change code blocks, so the wrappers go back onto the same blocks; if they cannot be matched, that one message is announced as updated.
const isFrontendPre=pre=>/<!doctype\s+html|<html\b|html>|<head\b|<body\b/i.test(pre?.textContent||'');
const UNSAFE_WAVE_HTML_RE=/<(script|style|pre|code|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
const safeWaveMarks=(html,roles,inner)=>{const cleaned=String(html??'').replace(UNSAFE_WAVE_HTML_RE,m=>unmark(m));return storyWavesOn()?waveMarks(cleaned,marker,roles,inner):unmark(cleaned);};
function keepFrontends(id,redraw){const box=()=>document.querySelector(`#chat .mes[mesid="${id}"] .mes_text`),before=box();
 const wraps=[];
 if(before){const seenWraps=new Set();for(const child of before.children){if(child.querySelector?.('[data-sttts-line],[data-sttts-pic]'))continue;if(child.tagName==='PRE'){wraps.push(null);continue;}if((child.matches?.('.TH-render')||child.querySelector?.('iframe'))&&!seenWraps.has(child)){seenWraps.add(child);wraps.push(child);}}}
 const had=before?before.querySelectorAll('iframe').length:0,hadTh=before?before.querySelectorAll('.TH-render').length:0;
 redraw();const after=box();if(!after)return;
 const pres=[...after.querySelectorAll('pre')];
 if(had&&pres.length===wraps.length)wraps.forEach((w,i)=>{if(w&&pres[i].parentElement===after)pres[i].replaceWith(w);});
 const ctx=context();
 const lostIframe=had>0&&after.querySelectorAll('iframe').length<had;
 const lostTh=hadTh>0&&after.querySelectorAll('.TH-render').length<hadTh;
 const pendingFrontend=!after.querySelector('iframe,.TH-render')&&pres.some(isFrontendPre);
 if(lostIframe||lostTh||pendingFrontend){
  const hasTh=Boolean(ctx?.eventSource?.events?.TH_REQUEST_RENDER_MESSAGE?.length||(typeof ctx?.eventSource?.listeners==='function'&&ctx.eventSource.listeners('TH_REQUEST_RENDER_MESSAGE').length));
  if(hasTh)ctx.eventSource.emit('TH_REQUEST_RENDER_MESSAGE',id);
  if(lostIframe&&(!hasTh||!hadTh))ctx?.eventSource?.emit?.(ctx.eventTypes.MESSAGE_UPDATED,id);
 }}
function redrawMessage(id,message){const mes=document.querySelector(`#chat .mes[mesid="${id}"]`);if(editing(mes))return;preserveChatScroll(findChatScroller(document,mes),()=>keepFrontends(id,()=>context().updateMessageBlock(id,message)),{avoid:mes,holdMs:140});}
// Changes inside one reply (a streamed chunk, a frontend drawn by 酒馆助手) redraw only that reply; anything else redraws
// all of them. While a long reply streams in, going through every earlier reply each time made phones freeze.
let renderAll=false,vnRenderPending=false;const renderIds=new Set();
const hostCovered=()=>!!vnHost?.showing||(!!panel?.open&&!panel.classList.contains('floating'));
const KEEP_HOST_TAGS=new Set(['SCRIPT','STYLE','LINK','META','TITLE','TEMPLATE','NOSCRIPT','AUDIO','VIDEO']);
const isolatedHostEls=new Map();
function shouldIsolateHostChild(el){
 if(!el||el.nodeType!==1||el===panel)return false;
 if(KEEP_HOST_TAGS.has(el.tagName))return false;
 if(el.id==='sttts-panel'||el.id==='sttts-floating'||el.id==='toast-container')return false;
 if(el.dataset?.stttsOwned!=null)return false;
 if(el.matches?.('.sttts-viewer,.sttts-ask,.sttts-vn,.sttts-cutout,.sttts-context-menu,.sttts-selection-actions,.st-bili-dock'))return false;
 return true;
}
function isolateHostEl(el){
 if(!shouldIsolateHostChild(el)||!el.style||isolatedHostEls.has(el))return;
 isolatedHostEls.set(el,{
  cv:el.style.getPropertyValue('content-visibility'),cvPri:el.style.getPropertyPriority('content-visibility'),
  vis:el.style.getPropertyValue('visibility'),visPri:el.style.getPropertyPriority('visibility'),
  op:el.style.getPropertyValue('opacity'),opPri:el.style.getPropertyPriority('opacity'),
  pe:el.style.getPropertyValue('pointer-events'),pePri:el.style.getPropertyPriority('pointer-events'),
 });
 el.setAttribute('data-sttts-panel-hidden','1');
 el.style.setProperty('content-visibility','hidden','important');
 el.style.setProperty('visibility','hidden','important');
 el.style.setProperty('opacity','0','important');
 el.style.setProperty('pointer-events','none','important');
}
function restoreIsolatedHost(){
 for(const [el,prev] of isolatedHostEls){
  if(!el?.style)continue;
  el.removeAttribute('data-sttts-panel-hidden');
  const put=(prop,val,pri)=>val?el.style.setProperty(prop,val,pri):el.style.removeProperty(prop);
  put('content-visibility',prev.cv,prev.cvPri);
  put('visibility',prev.vis,prev.visPri);
  put('opacity',prev.op,prev.opPri);
  put('pointer-events',prev.pe,prev.pePri);
 }
 isolatedHostEls.clear();
}
function syncPanelHostIsolation(){
 const covered=!!panel?.open&&!panel.classList.contains('floating');
 if(!covered){restoreIsolatedHost();return;}
 for(const child of document.body?.children||[])isolateHostEl(child);
}
function syncHostCover(){syncPanelHostIsolation();if(hostCovered()){if(renderTimer){clearTimeout(renderTimer);renderTimer=0;vnRenderPending=true;}cancelAnimationFrame(lineRaf);return;}if(vnRenderPending&&(renderAll||renderIds.size)){vnRenderPending=false;queueRender([]);}else vnRenderPending=false;animateLines();}
function scheduleRender(ids=null){if(typeof ids==='number'&&Number.isInteger(ids))return queueRender([ids]);if(ids&&typeof ids[Symbol.iterator]==='function'&&typeof ids!=='string')return queueRender(ids);queueRender(null);}
function queueRender(ids){if(ids)for(const id of ids)renderIds.add(id);else renderAll=true;if(hostCovered()){vnRenderPending=true;if(renderTimer){clearTimeout(renderTimer);renderTimer=0;}return;}if(renderTimer)return;renderTimer=setTimeout(()=>{renderTimer=0;if(hostCovered()){vnRenderPending=true;return;}const wait=storyWork?.remaining()||0;if(wait){renderTimer=setTimeout(()=>{renderTimer=0;queueRender([]);},Math.ceil(wait));return;}const only=renderAll?null:new Set(renderIds);renderAll=false;renderIds.clear();vnRenderPending=false;decorate(only);voiceIsland?.refresh();},40);}
function syncVnStage(showing){if(showing){renderEpoch++;if(renderTimer){clearTimeout(renderTimer);renderTimer=0;vnRenderPending=true;}cancelAnimationFrame(lineRaf);floating?.cover(true);floating?.update({phase:'idle',message:'',engine:player?.engine||'',speaker:''});return;}floating?.cover(!!panel?.open&&!panel.classList.contains('floating'));if(player)floating?.update({phase:player.phase,message:player.message,engine:player.engine,speaker:player.speaker});syncHostCover();}
/** Only changes that bring in (or take away) messages or our own marks are worth a redraw. */
const isOwnGallery=node=>node.nodeType===1&&node.dataset?.stttsOwned==='pic-gallery';
const isOwnMesChild=node=>node.nodeType===1&&(node.dataset?.stttsOwned!=null||node.hasAttribute?.('data-sttts-pic')||node.hasAttribute?.('data-sttts-drawn'));
const ours=node=>node.nodeType===1&&!isOwnGallery(node)&&(node.matches?.('.mes,[data-sttts-token],[data-sttts-line],[data-sttts-pic]')||!!node.querySelector?.('[data-sttts-token],[data-sttts-line],[data-sttts-pic],.mes'));
const picMesRedrawn=r=>{if(!redrawn(r.target))return false;const nodes=[...r.addedNodes,...r.removedNodes];if(!nodes.length||nodes.every(isOwnMesChild))return false;const id=Number(r.target.closest('.mes[mesid]')?.getAttribute('mesid')),msg=context()?.chat?.[id],raw=String(msg?.mes||'');return !!(msg&&storyReply(msg)&&/(?:<|&lt;)(?:i-img|img)\b/i.test(raw)&&(drawOn()||/(?:<|&lt;)i-img\b/i.test(raw)||Object.keys(msg.extra?.sttts_pics||{}).length>0));};
// While a reply streams in, the tavern draws the whole message again for every new chunk, so the waves and pictures in
// it are brand new each time: blank until decorate() fills them 40 ms later, which made them flash on every chunk. The
// observer runs before the browser paints, so there the new ones take over what the old ones showed (a finished picture
// is moved over as it is, and its image never reloads).
const drawnIn=r=>r.target.closest?.('.mes[mesid]')?.getAttribute('mesid');
const ownedIn=n=>n.nodeType!==1?[]:[n,...n.querySelectorAll('[data-sttts-pic],[data-sttts-line]')].filter(el=>el.dataset?.stttsToken===marker);
const waveKey=(id,el)=>id+':'+el.dataset.stttsLine+':'+el.textContent;
function carryOver(records){const pics=new Map(),waves=new Map();
 for(const r of records){const id=drawnIn(r);if(id==null)continue;for(const n of r.removedNodes)for(const el of ownedIn(n)){if(el.hasAttribute('data-sttts-pic')){if(el.dataset.stttsRendered)pics.set(id+':'+el.dataset.stttsHash,el);}else{const b=el.querySelector('[data-sttts-action="line"]');if(b)waves.set(waveKey(id,el),b);}}}
 if(!pics.size&&!waves.size)return;
 for(const r of records){const id=drawnIn(r);if(id==null)continue;for(const n of r.addedNodes){if(!n.isConnected)continue;for(const el of ownedIn(n)){if(el.hasAttribute('data-sttts-pic')){const key=id+':'+el.dataset.stttsHash,old=pics.get(key);if(old&&!el.dataset.stttsRendered){pics.delete(key);el.replaceWith(old);}}else{const old=waves.get(waveKey(id,el)),b=el.querySelector('[data-sttts-action="line"]');if(old&&b)for(const k of ['data-sttts-state','title','aria-label','aria-busy'])old.hasAttribute(k)?b.setAttribute(k,old.getAttribute(k)):b.removeAttribute(k);}}}}}
function chatChanged(records){if(hostCovered()){renderAll=true;vnRenderPending=true;return;}try{carryOver(records);}catch{}const res=collectChangedFloorIds(records,{drawnIn,ours,legacy,redrawn,picMesRedrawn});if(res.mode==='none')return;if(res.mode==='full'){queueRender(null);return;}queueRender(res.ids);}
// SillyTavern before 1.19 has no message formatter hook. There a reply is drawn again after the tavern draws it: the
// transformed text goes through the tavern's own formatting (the steps the hook runs in), and the first node drawn is
// remembered, so a later redraw by the tavern (edit, swipe, other extensions) is noticed and drawn again.
const liveId=()=>streaming()||storyGeneration.running?(context()?.chat?.length||0)-1:-1;
const placeholderReply=element=>{const box=element?.querySelector?.('.mes_text');if(!box)return true;if(box.querySelector?.('.typing_indicator'))return true;if(hasFrontendFrame(element)||box.querySelector?.('img,svg,video,audio,canvas,[data-sttts-pic],[data-sttts-line]'))return false;const text=String(box.textContent||'').trim();return !text||text==='...'||text==='…';};
const redrawn=t=>t.nodeType===1&&t.classList.contains('mes_text')&&Number(t.closest('.mes')?.getAttribute('mesid'))!==liveId();
const needsLegacyBodyTransform=raw=>parsed(raw).lines.length>0||parseSounds(raw).length>0||parseBgm(raw).length>0||/<(?:i?phone|iphonie|i-outfit|outfit)\b/i.test(raw);
function legacyFormat(only=null){if(!legacy)return;const ctx=context(),live=liveId(),compatGallery=settings?.draw?.compatGallery===true,hidden=settings?.general?.hideStoryWaves===true,drawnOn=drawOn();const nodes=only?[...only].map(id=>document.querySelector(`#chat .mes[mesid="${id}"]`)).filter(Boolean):document.querySelectorAll('#chat .mes[mesid]');for(const element of nodes){const id=Number(element.getAttribute('mesid')),message=ctx.chat[id],box=element.querySelector('.mes_text');if(!box||!storyReply(message)||id===live||placeholderReply(element)||box.querySelector('textarea'))continue;const mesRaw=message.mes||'',dispRaw=message.extra?.display_text||'',raw=dispRaw&&!(/(?:<|&lt;)(?:i-img|img)\b/i.test(mesRaw)&&!/(?:<|&lt;)(?:i-img|img)\b/i.test(dispRaw))?dispRaw:mesRaw,drawn=box.stttsDrawn;if(drawn&&drawn.raw===raw&&drawn.voice===storyWavesOn()&&drawn.compat===compatGallery&&drawn.draw===drawnOn&&(drawn.skipped||drawn.anchor?.isConnected&&box.contains(drawn.anchor)))continue;if(!needsLegacyBodyTransform(raw)){box.stttsDrawn={raw,voice:storyWavesOn(),compat:compatGallery,draw:drawnOn,skipped:true};continue;}let out;try{out=transform(raw,true,id);}catch{continue;}if(out===raw)continue;const roles=lastRoles.slice(),inner=lastInner.slice(),pics=lastPics.slice();preserveChatScroll(findChatScroller(document,element),()=>keepFrontends(id,()=>{const formatted=ctx.messageFormatting(out,message.name,message.is_system,message.is_user,id,message.extra?.uses_system_ui?{MESSAGE_ALLOW_SYSTEM_UI:true}:{},false);const withWaves=safeWaveMarks(formatted,roles,inner);const finalHtml=compatGallery?unmarkPictures(withWaves):pictureMarks(withWaves,pics,marker,{passive:hidden,pictures:message.extra?.sttts_pics||{}});if(!hidden&&!compatGallery&&pics.length&&(finalHtml.match(/data-sttts-pic="/g)||[]).length<pics.length)framed.add(id);else if(!compatGallery)framed.delete(id);box.innerHTML=finalHtml;}),{avoid:element,holdMs:100});const anchor=document.createElement('span');anchor.hidden=true;anchor.dataset.stttsDrawn=marker;box.append(anchor);box.stttsDrawn={raw,voice:storyWavesOn(),compat:compatGallery,draw:drawnOn,anchor};}}
function animateLines(){cancelAnimationFrame(lineRaf);document.querySelectorAll('[data-sttts-bar]').forEach(el=>el.style.removeProperty('transform'));if(!active||hostCovered()||player.phase!=='playing'||!settings.general.waveformEnabled||lineMedia?.matches||document.hidden)return;// Scope bar lookup to the active playback message instead of scanning all 1,000 floors every 400 ms.
let previous=0,looked=-1e9,bars=[];const draw=now=>{if(now-previous>=32){if(now-looked>400){const scope=Number.isInteger(playbackMessage?.id)?document.querySelector(`#chat .mes[mesid="${playbackMessage.id}"]`)||document:document;const playing=[...scope.querySelectorAll('[data-sttts-state="playing"] [data-sttts-bar]')];for(const bar of bars)if(!playing.includes(bar))bar.style.removeProperty('transform');bars=playing;looked=now;}const levels=player.sink.levels();bars.forEach((bar,i)=>bar.style.transform='scaleY('+(.2+.8*(levels[i%5]||0))+')');previous=now;}lineRaf=requestAnimationFrame(draw);};lineRaf=requestAnimationFrame(draw);}
// A reply drawn without its waves (another extension or a card's script drew it again on its own) is drawn again, a few
// times at most per text: a tag the tavern meets unread shows its original text, so the line would appear twice.
const healTimers=new Map();
function healable(id,raw){const h=healed.get(id),now=Date.now();if(h?.raw===raw){if(h.n>=3)return false;const left=1500-(now-h.at);if(left>0){if(!healTimers.has(id)){const t=setTimeout(()=>{healTimers.delete(id);if(active)scheduleRender([id]);},left+30);healTimers.set(id,t);}return false;}}const old=healTimers.get(id);if(old){clearTimeout(old);healTimers.delete(id);}healed.set(id,{raw,n:h?.raw===raw?h.n+1:1,at:now});return true;}
// A reply open in the tavern's editor: its editing box sits inside .mes_text, so drawing the reply again (or adding a
// note there) would throw the box away mid-edit (the pencil seemed to open and close at once). Left alone until saved.
const editing=element=>!!element?.querySelector?.('.edit_textarea,#curEditTextarea');
const RAW_STTTS_ATTR=/\bdata-sttts-(?:token|line|pic|sound|bgm)\b/i;
const STALE_SEL=()=>`[data-sttts-line]:not([data-sttts-token="${marker}"]),[data-sttts-pic]:not([data-sttts-token="${marker}"]),[data-sttts-sound]:not([data-sttts-token="${marker}"]),[data-sttts-bgm]:not([data-sttts-token="${marker}"])`;
const hasStaleDom=el=>!!el?.querySelector?.(STALE_SEL());
// When a third-party floor beautification script owns .mes_text and renders ST-iPhonie placeholders with a fallback
// token (e.g. "st-token") after our redraw, verify every element strictly against parsed tags in ctx.chat[id].mes
// before stamping the live session marker in-place, never trusting raw data-sttts-* attributes inside message.mes.
function adoptVerifiedStaleDom(element,id,snap,lines=null,pics=null){
 if(!element||!snap||!element.matches?.(`.mes[mesid="${id}"]`))return {adopted:0,pics:false};
 const raw=String(snap.raw||'');
 if(!raw||RAW_STTTS_ATTR.test(raw))return {adopted:0,pics:false};
 const hidden=settings?.general?.hideStoryWaves===true;
 const liveLines=lines??parsed(raw).lines;
 const keepPic=savedPicFilter(id);
 const rawPics=!hidden&&/(?:<|&lt;)(?:i-img|img)\b/i.test(raw)?remembered(raw,'pics',()=>parsePictures(raw)):[];
 const livePics=pics??(keepPic?rawPics.filter(keepPic):rawPics);
 let adopted=0,adoptedPics=false;
 if(storyWavesOn()&&liveLines.length){
  for(const el of element.querySelectorAll(`[data-sttts-line]:not([data-sttts-token="${marker}"])`)){
   const idx=Number(el.dataset.stttsLine);
   if(Number.isInteger(idx)&&idx>=0&&idx<liveLines.length&&el.querySelector('[data-sttts-action="line"]')){el.dataset.stttsToken=marker;adopted++;}
  }
 }
 if(!hidden&&livePics.length){
  const hashes=new Set(livePics.map(t=>t.hash));
  for(const el of element.querySelectorAll(`[data-sttts-pic]:not([data-sttts-token="${marker}"])`)){
   const hash=el.dataset.stttsHash;
   if(hash&&hashes.has(hash)){el.dataset.stttsToken=marker;adopted++;adoptedPics=true;continue;}
   const idx=Number(el.dataset.stttsPic);
   if(!hash&&Number.isInteger(idx)&&idx>=0&&idx<livePics.length){el.dataset.stttsHash=livePics[idx].hash;el.dataset.stttsToken=marker;adopted++;adoptedPics=true;}
  }
 }
 if(!hidden&&soundsOn()){
  const sNodes=element.querySelectorAll(`[data-sttts-sound]:not([data-sttts-token="${marker}"])`);
  if(sNodes.length){const tags=parseSounds(raw);for(const el of sNodes){const idx=Number(el.dataset.stttsSound);if(Number.isInteger(idx)&&idx>=0&&idx<tags.length){el.dataset.stttsToken=marker;adopted++;}}}
 }
 if(!hidden&&settings?.music?.bgm&&settings.music.bgm!=='off'){
  const bNodes=element.querySelectorAll(`[data-sttts-bgm]:not([data-sttts-token="${marker}"])`);
  if(bNodes.length){const tags=parseBgm(raw);for(const el of bNodes){const idx=Number(el.dataset.stttsBgm);if(Number.isInteger(idx)&&idx>=0&&idx<tags.length){el.dataset.stttsToken=marker;adopted++;}}}
 }
 return {adopted,pics:adoptedPics};
}
const hasFrontendFrame=el=>{if(!el)return false;if(el.querySelector?.('.mes_text iframe,.mes_text [data-iframe-wrapper],.mes_text .TH-render,.mes_text style'))return true;for(const pre of el.querySelectorAll?.('.mes_text pre')||[])if(isFrontendPre(pre))return true;return false;};
async function decorate(only=null){if(!active)return;let targetIds=only;if(!only){const allEls=document.querySelectorAll('#chat .mes[mesid]');if(viewportDecorator&&allEls.length){const {immediate,deferred}=viewportDecorator.partition(allEls);if(deferred.length){targetIds=new Set(immediate.map(el=>Number(el.getAttribute('mesid'))).filter(Number.isInteger));}}else viewportDecorator?.reset?.();}else viewportDecorator?.markDecorated?.(only);legacyFormat(targetIds);const live=liveId(),picOpts={allowExternal:(id,el)=>framed.has(id)||hasFrontendFrame(el)||(healed.get(id)?.n||0)>=3,isEditing:editing,isLive:(id,el)=>id===live||placeholderReply(el)};pictures?.decorate(currentMessage,targetIds,picOpts);storyTools?.buttons(targetIds);const epoch=++renderEpoch,livePlayer=player,generating=streaming()||storyGeneration.running;if(!only)document.querySelectorAll('#chat [data-sttts-owned="toolbar"]').forEach(el=>el.remove());const jobs=[],adoptedPicIds=new Set();let worked=0;const routeByName=new Map((seen()?.routes||[]).map(r=>[r.name,r]));const elements=targetIds?[...targetIds].map(id=>document.querySelector(`#chat .mes[mesid="${id}"]`)).filter(Boolean):document.querySelectorAll('#chat .mes[mesid]');for(const element of elements){const id=Number(element.getAttribute('mesid'));if(editing(element))continue;const snap=currentMessage(id);if(!snap)continue;const lines=parsed(snap.raw).lines;lint(element,snap.raw,lines);const keepPic=savedPicFilter(id);const rawPics=settings?.general?.hideStoryWaves!==true&&/(?:<|&lt;)(?:i-img|img)\b/i.test(snap.raw)?remembered(String(snap.raw),'pics',()=>parsePictures(snap.raw)):[];const pics=keepPic?rawPics.filter(keepPic):rawPics;let target=element,staleDom=hasStaleDom(target);const canHeal=!generating&&id!==live&&!placeholderReply(target),protectedFrame=framed.has(id)||hasFrontendFrame(target);if(staleDom&&canHeal){const prior=healed.get(id);if(legacy||protectedFrame||(prior?.raw===snap.raw&&prior.n>=1)){const res=adoptVerifiedStaleDom(target,id,snap,lines,pics);if(res.pics)adoptedPicIds.add(id);if(res.adopted)staleDom=hasStaleDom(target);}else if(healable(id,snap.raw)){redrawMessage(id,snap.message);const refreshed=document.querySelector(`#chat .mes[mesid="${id}"]`);if(refreshed&&hasStaleDom(refreshed)){target=refreshed;const res=adoptVerifiedStaleDom(target,id,snap,lines,pics);if(res.pics)adoptedPicIds.add(id);if(res.adopted)staleDom=hasStaleDom(target);else continue;}else continue;}}const missingWaves=!legacy&&storyWavesOn()&&lines.length&&!target.querySelector(`[data-sttts-line][data-sttts-token="${marker}"]`);if((staleDom||(missingWaves&&!protectedFrame))&&canHeal){if(healable(id,snap.raw)){redrawMessage(id,snap.message);continue;}}for(const button of target.querySelectorAll('[data-sttts-action="line"]')){const owner=button.closest('[data-sttts-token]'),index=Number(owner?.dataset.stttsLine),line=lines[index];if(owner?.dataset.stttsToken!==marker||!line)continue;if(++worked%6===0){await storyWork?.yield();if(!active||livePlayer!==player||epoch!==renderEpoch){await Promise.all(jobs);return;}}const ticket=button.stttsTicket=(button.stttsTicket||0)+1;jobs.push((async()=>{let state=await livePlayer.lineState(line);const route=routeByName.get(line.role);if(state==='ungenerated'&&!route?.voice)state='unbound';if(button.stttsTicket!==ticket||!active||livePlayer!==player||!unchanged(snap)||!button.isConnected)return;const current=player.queue[player.index];if(playbackMessage&&unchanged(playbackMessage)&&playbackMessage.id===id&&current?.uiIndex===index&&['playing','generating','paused','waiting'].includes(player.phase))state=player.phase;const labels={unbound:'还没有配音，点击选择音色',ungenerated:'未生成，点击生成并播放',ready:'可以播放',played:'已播放，点击再次朗读',generating:'正在生成，点击暂停',playing:'正在播放，点击暂停',paused:'已暂停，点击继续',waiting:'等待选择音色'};for(const [key,value] of Object.entries({'data-sttts-state':state,title:labels[state],'aria-label':line.role+'：'+labels[state],'aria-busy':String(state==='generating')}))if(button.getAttribute(key)!==value)button.setAttribute(key,value);})());}}
if(adoptedPicIds.size)pictures?.decorate(currentMessage,adoptedPicIds,picOpts);
await Promise.all(jobs);if(epoch===renderEpoch&&active){animateLines();cancelIdleCover?.();cancelIdleCover=scheduleIdleTask(window,()=>{cancelIdleCover=null;if(active&&!hostCovered())lookForCover(!only);});}}
// A reply whose voice tags could not all be read gets a small note under it: which ones and why. Drawn again only when
// the problems change, so it never keeps the chat redrawing.
function lint(element,raw,lines){const box=element.querySelector('.mes_text');if(!box)return;const old=box.querySelector(':scope>[data-sttts-owned="lint"]');const problems=storyWavesOn()&&Number(element.getAttribute('mesid'))!==liveId()&&!box.querySelector('textarea')?remembered(String(raw),'problems',()=>dialogueProblems(raw,lines)):[];const key=problems.length?JSON.stringify(problems.map(p=>[p.at,p.reason])):'';if((old?.dataset.key||'')===key)return;old?.remove();if(!key)return;const note=document.createElement('details');note.className='sttts-lint';note.dataset.stttsOwned='lint';note.dataset.key=key;note.innerHTML=`<summary>有 ${problems.length} 句台词格式不对，没有声波</summary><ul>${problems.map(p=>`<li><b>${escapeHTML(p.role||'未写角色')}</b>：${escapeHTML(p.reason)}<code>${escapeHTML(p.snippet)}</code></li>`).join('')}</ul><p>可以重新生成这条回复，或者编辑成 “译文”${escapeHTML(backend.voiceFormat().replace('{译文}','译文').replace(/^“译文”/,'').replace('{角色}','角色').replace('{情绪}','情绪').replace('{文本}','原文'))}。</p>`;box.append(note);}
/** How much of localStorage (≈5 MB per address, shared by the tavern and every extension) is used; null when it cannot be read. */
function localStorageSize(){try{let bytes=0;for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);bytes+=(k.length+(localStorage.getItem(k)||'').length)*2;}return {bytes,items:localStorage.length};}catch{return null;}}
/** Facts for the self-check (core/diagnostics.js makes the report). Keys are only asked whether they work, never read. */
async function diagnose(){const ctx=context(),s=settings,json=url=>fetch(url,{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);
 const [manifest,version,storage]=await Promise.all([json(new URL('manifest.json',base)),json('/version'),navigator.storage?.estimate?.().catch(()=>null)]);
 const preset=s.presets.find(p=>p.id===s.activePreset),voiced=r=>!!(r.voice?.trim()||(r.engine==='fish'&&s.connections.fish?.params?.references?.length)||(r.engine==='mini'&&s.connections.mini?.params?.timbre_weights?.length));
 const keys={};for(const engine of ['fish','mini','eleven','mimo','doubao','nai','gpt']){const image=engine==='nai'||engine==='gpt',users=image?[]:s.routes.filter(r=>r.engine===engine).map(r=>r.name),k={set:!!backend.keyStatus(engine),needed:image?(s.draw?.enabled&&s.draw.engine===engine?'正文出图开着，绘图用的是它':''):users.length?'有角色在用：'+users.join('、'):''};
  if(k.set&&engine!=='mini'&&engine!=='gpt'&&engine!=='doubao'){try{if(engine==='nai'){const sub=await backend.naiSubscription();k.detail=sub?`${TIER_NAMES[sub.tier]||'订阅'}${sub.active?'':'（未激活）'}${sub.anlas!==undefined?' · Anlas '+sub.anlas:''}`:'';}else{const b=await backend.voiceBalance(engine);k.detail=b?.kind==='characters'?`剩余 ${b.left} / ${b.limit} 字符`:b?.kind==='credit'?`余额 ${b.credit}`:'';}k.check='ok';}catch(e){k.check='error';k.detail=e.message;}}
  if(k.set||k.needed)keys[engine]=k;}
 const chatList=Array.isArray(ctx?.chat)?ctx.chat:[],chatMeta=ctx?.chatMetadata||null,cardNow=openCard();
 const chatOpen=Boolean(cardNow.key&&(ctx?.getCurrentChatId?.()??ctx?.chatId));
 const hiddenReplies=chatList.filter(m=>m&&!m.is_user&&m.is_system).length;
 let reply=null;for(let i=chatList.length-1;i>=0&&!reply;i--){const m=chatList[i];if(!m||m.is_user||m.is_system)continue;const raw=m.mes||'',lines=parsed(raw).lines,element=document.querySelector(`#chat .mes[mesid="${i}"]`),ours=element?element.querySelectorAll(`[data-sttts-line][data-sttts-token="${marker}"]`).length:0,all=element?element.querySelectorAll('[data-sttts-line]').length:0;
  reply={id:i,name:m.name||'',lines:lines.length,tags:/<(?:i-tts|tts)(?=[\s/>])/i.test(raw),problems:dialogueProblems(raw,lines),inChat:!!element,waves:ours,stale:all-ours,iframes:element?element.querySelectorAll('iframe').length:0,framed:framed.has(i),thRender:Boolean(element?.querySelector?.('.TH-render,iframe[srcdoc]')),covered:coverSeen?.id===i?coverSeen.what:'',streaming:i===liveId()};}
 const where={in_chat:'聊天中',in_prompt:'系统提示后',before_prompt:'系统提示前'};
 const hostKind=(globalThis.__TAURITAVERN__||globalThis.__TAURI_RUNNING__||globalThis.__TAURITAVERN_HOST__)?'tauri':(!ctx?.eventTypes?.CHAT_CHANGED?'no-chat-changed':'standard');
 const thRender=Boolean(document.querySelector?.('#chat .TH-render, #chat iframe[srcdoc]'));
 return {at:Date.now(),plugin:{version:manifest?.version||'',runtime:RUNTIME_VERSION,copies:[...globalThis.__stIphonieCopies],oldCopy:!!globalThis.__stTtsPanelBridge},
  tavern:{version:version?.pkgVersion||'',mode:legacy?'legacy':'hook',host:hostKind,hasChatChanged:Boolean(ctx?.eventTypes?.CHAT_CHANGED),hasIntegrity:chatOpen?Boolean(chatMeta?.integrity):null,thRender},
  chat:{open:chatOpen,partition:s.chat?.partition||'none',spacePending:Boolean(backend?.here?.()?.pending),branch:Boolean(chatMeta?.main_chat),mainChat:String(chatMeta?.main_chat||''),floors:chatList.length,hiddenReplies,storyActivated:Boolean(storyHost?.isActivated?.()),storyConflicted:Boolean(storyHost?.isConflicted?.())},
  browser:{secure:globalThis.isSecureContext!==false,audio:!!globalThis.AudioContext,indexedDB:!!globalThis.indexedDB,probe:await probeStorage().catch(()=>null),storage:storage?.quota?{usage:storage.usage,quota:storage.quota}:null,localStorage:localStorageSize(),keys:backend?.keyStore?.fallback?'localStorage':'indexedDB',agent:browserName()},extensions:thirdParty(),
  voice:{enabled:voiceOn(),wavesHidden:settings.general.hideStoryWaves===true,preset:preset?.name||'',format:preset?.format||'',injection:preset?.injection?`${where[preset.injection.position]||preset.injection.position}${preset.injection.position==='in_chat'?' · 深度 '+preset.injection.depth:''}`:'',roles:s.routes.map(r=>({name:r.name,voice:voiced(r)}))},
  keys,draw:{engine:s.draw?.engine||'nai',enabled:!!s.draw?.enabled,comfy:s.draw?.engine==='comfy'?{url:s.draw.comfy.url,model:s.draw.comfy.model,workflow:!!s.draw.comfy.workflow}:null},reply,perf:measureChatPerf({doc:document,win:window,chat:chatList,lazyPending:viewportDecorator?.pendingCount?.()||0,longTasks:longTaskMonitor?.snapshot?.()||null}),errors:recent.slice()};}
// What sits on top of a currently visible wave, when something other than the wave would take the click. Looked at
// while the chat is drawn, the phone is closed and no reply is streaming in (it makes the browser lay the page out).
// Waves clipped above/below #chat are skipped so the tavern's normal top bar/background is not mistaken for an overlay.
// Every pass with the phone closed clears the previous result, so old hits cannot linger; with it open the last result
// is kept for the self-check.
let coverSeen=null,lastCoverAt=0;
function lookForCover(force=false){if(panel?.open||vnHost?.showing||streaming()||storyGeneration.running)return;const now=Date.now();if(!force&&now-lastCoverAt<1500)return;lastCoverAt=now;coverSeen=null;const chat=context()?.chat||[];for(let i=chat.length-1,checked=0;i>=0&&checked<6;i--){const m=chat[i];if(!m||m.is_user||m.is_system)continue;checked++;const element=document.querySelector(`#chat .mes[mesid="${i}"]`),what=covering(element);if(what===null)continue;coverSeen={id:i,what};return;}}
function covering(element){if(!element||!document.elementsFromPoint)return null;const chat=document.querySelector('#chat'),clip=chat?.getBoundingClientRect?.(),buttons=[...element.querySelectorAll(`[data-sttts-token="${marker}"] [data-sttts-action="line"]`)];for(const button of buttons){const r=button.getBoundingClientRect();if(!r.width||!r.height)continue;const left=Math.max(r.left,clip?.left??0,0),right=Math.min(r.right,clip?.right??innerWidth,innerWidth),top=Math.max(r.top,clip?.top??0,0),bottom=Math.min(r.bottom,clip?.bottom??innerHeight,innerHeight);if(right-left<2||bottom-top<2)continue;const x=(left+right)/2,y=(top+bottom)/2,hit=document.elementsFromPoint(x,y).find(el=>!el.closest('#sttts-panel,#sttts-floating')&&el!==document.documentElement&&el!==document.body);if(!hit)continue;if(hit===button||button.contains(hit)||hit.closest?.('[data-sttts-action="line"]')===button)return '';return hit.tagName.toLowerCase()+(hit.id?'#'+hit.id:'')+[...hit.classList].slice(0,3).map(c=>'.'+c).join('');}return null;}
function thirdParty(){const names=new Set();for(const el of document.querySelectorAll('script[src*="/extensions/third-party/"],link[href*="/extensions/third-party/"]')){const m=/\/extensions\/third-party\/([^/]+)\//.exec(el.src||el.href);if(m)names.add(decodeURIComponent(m[1]));}return [...names];}
function browserName(){const ua=navigator.userAgent||'',b=(/(Edg|OPR|Firefox|Chrome)\/(\d+)/.exec(ua)||[]).slice(1).join(' ')||(/Version\/(\d+).*Safari/.test(ua)?'Safari '+/Version\/(\d+)/.exec(ua)[1]:''),os=/Android/.test(ua)?'Android':/iPhone|iPad/.test(ua)?'iOS':/Windows/.test(ua)?'Windows':/Mac OS/.test(ua)?'macOS':/Linux/.test(ua)?'Linux':'';return [b.replace('Edg','Edge').replace('OPR','Opera'),os].filter(Boolean).join(' · ');}
function rerender(){const ctx=context();document.querySelectorAll('#chat .mes[mesid]').forEach(el=>{const id=Number(el.getAttribute('mesid'));if(ctx.chat[id])redrawMessage(id,ctx.chat[id]);});scheduleRender();}
function unknown(name){if(isPlaceholderRole(name)){player.stop('请在台词中填写实际角色名');return;}
 // 自动挑音色: the text model picks one (候选池 first), then the reading goes on; if it cannot, the 角色 App opens as before.
 if(settings.general.autoVoice===true&&voiceHost&&!seen().routes.find(r=>r.name===name)?.voice){notice(`正在给「${name}」挑音色……`);voiceHost.pick(name).then(r=>{notice(`给「${name}」挑好了音色：${r.autoName||r.voice}（自动挑的，在角色 App 里可以换）`);player.continuePending();}).catch(e=>{notice(e.message);const route=seen().routes.find(r=>r.name===name);if(route){settings.selected=route.id;persist(settings);}openPanel(route?.id);});return;}let route=seen().routes.find(r=>r.name===name);if(!route){route={id:crypto.randomUUID(),name,engine:'fish',voice:'',language:''};settings.routes.push(route);}settings.selected=route.id;persist(settings);openPanel(route.id);}
// On a computer the phone floats beside the story: no backdrop, the story stays readable and clickable, the phone is
// dragged by its top bar, comes in three sizes, and stays where it was left. On a phone it is full screen as before.
// Sizes: a share of the window's height, at most this tall, so 小/中/大 differ on any screen.
const PANEL_KEY='st-iphonie-panel',PANEL_SIZES={s:[600,.7],m:[740,.85],l:[880,1]},PANEL_NAMES={s:'小',m:'中',l:'大'};
function appleTouch() {
 const nav = globalThis.navigator;
 return nav?.maxTouchPoints > 1 && /Mac|iPad|iPhone/i.test(`${nav.platform} ${nav.userAgent}`);
}
function iosTavern() {
 const platform = globalThis.__TAURITAVERN_HOST__?.platform;
 return platform ? platform === 'ios' : !!(globalThis.__TAURITAVERN__ || globalThis.__TAURI_RUNNING__) && appleTouch();
}
function phoneViewportHeight() {
 const width = Math.round(innerWidth), height = Math.round(innerHeight);
 if (iosTavern()) return Math.max(height, tavernWindowHeight(width));
 if (floatingRest && Math.abs(floatingRest.width - width) <= 32 && (floatingKeyboard || panelEditing())) {
  return Math.max(height, floatingRest.height);
 }
 return height;
}
function isTouchOrMobileHost() {
 const ua = globalThis.navigator?.userAgent || '';
 const mobileUa = /Android|iPhone|iPod|Mobile|HarmonyOS|MicroMessenger|QQBrowser/i.test(ua);
 const pwaMobile = (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || globalThis.navigator?.standalone === true)
  && Math.min(innerWidth, innerHeight) <= 540;
 return matchMedia('(pointer: coarse)').matches
  || matchMedia('(any-pointer: coarse)').matches
  || appleTouch()
  || iosTavern()
  || (globalThis.navigator?.maxTouchPoints > 0)
  || mobileUa
  || pwaMobile;
}
const fullScreen = () => {
 const w = Math.round(innerWidth), effH = phoneViewportHeight();
 if (matchMedia('(pointer: coarse) and (max-width: 540px), (max-width: 360px)').matches) return true;
 if (matchMedia('(pointer: coarse) and (max-height: 540px), (max-height: 360px)').matches && effH <= 540) return true;
 if (effH <= 440) return true;
 if (isTouchOrMobileHost() && (w <= 540 || effH <= 540)) return true;
 return false;
};
let place=(()=>{try{return JSON.parse(localStorage.getItem(PANEL_KEY)||'null')||{};}catch{return {};}})(),drag=null;
const keepPlace=()=>{try{localStorage.setItem(PANEL_KEY,JSON.stringify(place));}catch{}};
// The phone inside is always laid out at one design size and scaled to the chosen size, so a small phone is the same
// phone, smaller, instead of a squeezed one.
const DESIGN_H=760,DESIGN_W=Math.round((DESIGN_H-54)*390/844+18);
// Visual viewport changes (keyboard, browser UI, foreground restoration) do not always resize the layout viewport.
// Leave pinch zoom to the browser instead of shrinking the phone to cancel the user's zoom.
function panelBounds(){const v=globalThis.window?.visualViewport,use=v&&Math.abs((v.scale||1)-1)<.01&&v.width>0&&v.height>0;
 return use?{left:Math.max(0,Math.round(v.offsetLeft||0)),top:Math.max(0,Math.round(v.offsetTop||0)),width:Math.round(v.width),height:Math.round(v.height)}:{left:0,top:0,width:Math.round(innerWidth),height:Math.round(innerHeight)};}
function syncPanelTheme(){
 if(!panel?.dataset)return;
 const theme=typeof settings!=='undefined'&&settings?.theme;
 const next=theme==='dark'||theme==='light'?theme:undefined;
 if(panel.dataset.theme===next)return;
 if(next)panel.dataset.theme=next;else delete panel.dataset.theme;
}
// 画画 全屏: the floating phone opens up to the whole window (the phone inside drops its frame), until asked back.
let panelExpanded=false, imageExpanded=false;
function panelFull(on, source){
 if(source==='image')imageExpanded=!!on&&!!panel?.open;
 else panelExpanded=!!on&&!!panel?.classList.contains('floating');
 placePanel();
 return source==='image'?imageExpanded:panelExpanded;
}
// TT resizes the native WebView on docked keyboard changes. Its window background tracks the whole
// native window, including on split-screen and Stage Manager. Older TT builds can use the screen size.
function tavernWindowHeight(width) {
 const style = document.getElementById?.('bg1')?.style;
 const hostWidth = parseFloat(style?.getPropertyValue('--tt-window-width'));
 const hostHeight = parseFloat(style?.getPropertyValue('--tt-window-height'));
 if (Math.abs(hostWidth - width) <= 32 && hostHeight > 0) return hostHeight;
 const win = globalThis.window, screen = win?.screen;
 if (!(screen?.width > 0 && screen.height > 0)) return DESIGN_H;
 const short = Math.min(screen.width, screen.height), long = Math.max(screen.width, screen.height);
 const orientation = screen.orientation?.type;
 const landscape = orientation ? orientation.startsWith('landscape')
  : Number.isFinite(win.orientation) ? Math.abs(win.orientation) === 90
  : screen.width > screen.height || width > short + 32;
 return landscape ? short : long;
}
// A touch keyboard can shrink innerHeight as well as visualViewport on some tablet hosts.
let floatingRest = null, floatingKeyboard = false;
function panelEditing() {
 try {
  return !!frame?.contentDocument?.activeElement?.matches(
   'textarea:not([readonly],:disabled), input:is([type=text],[type=search],[type=url],[type=email],[type=password],[type=tel],[type=number],:not([type])):not([readonly],:disabled), [contenteditable]:not([contenteditable=false])');
 } catch { return false; }
}
function floatingRoom(bounds) {
 const width = Math.round(innerWidth), height = Math.round(innerHeight);
 const visibleHeight = Math.min(height, bounds.height);
 if (iosTavern()) return {...bounds, height:visibleHeight, fitHeight:tavernWindowHeight(width)};
 if (!(matchMedia('(pointer: coarse)').matches || appleTouch())) return {left:0, top:0, width, height, fitHeight:height};
 const editing = panelEditing();
 const layoutHeight = Math.max(height, bounds.height, document.documentElement?.clientHeight || 0);
 if (!floatingRest || Math.abs(floatingRest.width - width) > 32) {
  floatingRest = {width, height:layoutHeight}; floatingKeyboard = false;
 }
 const fullHeight = Math.max(layoutHeight, floatingRest.height);
 floatingKeyboard = (editing || floatingKeyboard) && fullHeight - visibleHeight > (floatingKeyboard ? 34 : 65);
 if (!editing && !floatingKeyboard) floatingRest = {width, height:layoutHeight};
 return floatingKeyboard ? {...bounds, height:visibleHeight, fitHeight:fullHeight} : {left:0, top:0, width, height, fitHeight:editing ? fullHeight : height};
}
function placePanel() {
 if (!panel) return;
 const float = !fullScreen();
 panel.classList.toggle('floating', float);
 if (!float) panelExpanded = false;
 panel.classList.toggle('expanded', panelExpanded || imageExpanded);
 syncPanelTheme();
 const bounds = panelBounds();
 if (!float || panelExpanded || imageExpanded) {
  // The browser can briefly pan the layout viewport to keep the active editor in reach.
  // Fighting that pan while it is moving makes the keyboard and panel bounce.
  if (!float && panel.open && (window.scrollX || window.scrollY) && !panelEditing()) try { window.scrollTo?.(0, 0); } catch {}
  for (const k of ['left','top','width','height']) {
   const next = bounds[k] + 'px';
   if (panel.style[k] !== next) panel.style[k] = next;
  }
  if (frame) for (const k of ['width','height','transform']) if (frame.style[k]) frame.style.removeProperty(k);
  return;
 }
 const room = floatingRoom(bounds);
 const [most, share] = PANEL_SIZES[place.size] || PANEL_SIZES.m;
 const fitted = Math.round(Math.min(most, (room.fitHeight - 16) * share));
 const scale = fitted / DESIGN_H, w = Math.round(DESIGN_W * scale);
 const h = Math.min(fitted, room.height - 16);
 const x = Math.min(Math.max(room.left + 8, place.x ?? room.left + room.width - w - 24), Math.max(room.left + 8, room.left + room.width - w - 8));
 const y = Math.min(Math.max(room.top + 8, place.y ?? room.top + (room.height - h) / 2), Math.max(room.top + 8, room.top + room.height - h - 8));
 const set = (el, styles) => {
  for (const [key, value] of Object.entries(styles)) if (el.style[key] !== value) el.style[key] = value;
 };
 if (frame) set(frame, {width:DESIGN_W + 'px', height:Math.round(h / scale) + 'px', transform:'scale(' + scale + ')'});
 set(panel, {width:w + 'px', height:h + 'px', left:Math.round(x) + 'px', top:Math.round(y) + 'px'});
}
/** Dragging from the phone's top bar (inside the frame), in screen coordinates so the moving frame does not matter. */
function panelDrag(phase,sx,sy){if(!panel?.classList.contains('floating')||panelExpanded||imageExpanded)return false;
 if(phase==='start'){const r=panel.getBoundingClientRect(),x=Number.isFinite(parseFloat(panel.style.left))?parseFloat(panel.style.left):r.left,y=Number.isFinite(parseFloat(panel.style.top))?parseFloat(panel.style.top):r.top,w=parseFloat(panel.style.width)||r.width,h=parseFloat(panel.style.height)||r.height;drag={sx,sy,x,y,w,h,dx:0,dy:0};}
 else if(phase==='move'&&drag){const nx=Math.min(Math.max(8,drag.x+sx-drag.sx),Math.max(8,innerWidth-drag.w-8)),ny=Math.min(Math.max(8,drag.y+sy-drag.sy),Math.max(8,innerHeight-drag.h-8));drag.dx=Math.round(nx-drag.x);drag.dy=Math.round(ny-drag.y);panel.style.transform=`translate3d(${drag.dx}px,${drag.dy}px,0)`;}
 else if(phase==='end'){if(drag){place.x=drag.x+drag.dx;place.y=drag.y+drag.dy;drag=null;panel.style.transform='';placePanel();keepPlace();}}
 else if(phase==='reset'){drag=null;panel.style.transform='';delete place.x;delete place.y;keepPlace();placePanel();}
 return true;}
function panelSize(){const order=['s','m','l'],next=order[(order.indexOf(place.size||'m')+1)%3],r=panel?.getBoundingClientRect();
 // Grows and shrinks around the top-right corner, so the phone does not jump away from where it was put.
 if(r){const before=r.right;place.size=next;placePanel();const after=panel.getBoundingClientRect();place.x=after.left-(after.right-before);place.y=r.top;}else place.size=next;
 placePanel();keepPlace();return PANEL_NAMES[next];}
function panelResized(){if(!panel?.open)return;const wasFloating=panel.classList.contains('floating');placePanel();if(wasFloating!==panel.classList.contains('floating')){floating?.cover(wasFloating);if(typeof syncHostCover==='function')syncHostCover();}}
let panelLayoutRaf=0,panelLayoutTimers=[],panelViewport=null;
function queuePanelLayout(){if(!panel?.open||document.hidden||panelLayoutRaf)return;panelLayoutRaf=requestAnimationFrame(()=>{panelLayoutRaf=0;panelResized();});}
function restorePanelLayout(){for(const id of panelLayoutTimers)clearTimeout(id);panelLayoutTimers=[];if(document.hidden||!panel?.open)return;queuePanelLayout();
 // Some mobile WebViews report the old viewport until the system transition finishes. Bounded retries, no polling.
 panelLayoutTimers=[180,500].map(ms=>setTimeout(queuePanelLayout,ms));}
// Right after the phone opens, the late checks for WebViews that report the old viewport wait for an idle moment:
// the page is laid out by then, so reading its size costs nothing. Read during the opening, each made the browser lay
// out the whole tavern page first (20–47 ms, three times). The phone was already placed before it was shown.
function settlePanelLayout(){for(const id of panelLayoutTimers)clearTimeout(id);const idle=globalThis.requestIdleCallback,check=()=>{if(!document.hidden&&panel?.open)panelResized();};
 panelLayoutTimers=[180,500].map(ms=>setTimeout(()=>idle?idle(check,{timeout:400}):check(),ms));}
function watchPanelLayout(on){const w=globalThis.window,method=on?'addEventListener':'removeEventListener';if(on)panelViewport=w?.visualViewport;
 w?.[method]?.('resize',queuePanelLayout);for(const type of ['orientationchange','pageshow','focus'])w?.[method]?.(type,restorePanelLayout);
 if(!on||iosTavern())w?.[method]?.('tt-window-changed',queuePanelLayout);
 document[method]('visibilitychange',restorePanelLayout);for(const type of ['resize','scroll'])panelViewport?.[method]?.(type,queuePanelLayout);
 if(!on){cancelAnimationFrame(panelLayoutRaf);panelLayoutRaf=0;for(const id of panelLayoutTimers)clearTimeout(id);panelLayoutTimers=[];panelViewport=null;}}
// The phone's dialog and frame: made on the first opening, or a moment before it when the entry is brought out.
function createPanel(){panel=document.createElement('dialog');
 // A modeless panel (as on browsers with native dialog), also on older WebViews without HTMLDialogElement.
 if(typeof panel.show!=='function'){
  const d=panel;Object.defineProperty(d,'open',{get:()=>d.hasAttribute('open')});
  d.show=()=>{d.setAttribute('open','');};d.close=()=>{if(!d.open)return;d.removeAttribute('open');d.dispatchEvent(new window.Event('close'));};
 }
 panel.id='sttts-panel';panel.setAttribute('aria-label','ST-iPhonie');panel.setAttribute('role','dialog');frame=document.createElement('iframe');frame.title='ST-iPhonie';frame.allow='microphone; on-device-speech-recognition; fullscreen; autoplay; picture-in-picture';frame.allowFullscreen=true;frame.src=new URL('ui/index.html',base).href;
 // Made ahead and still closed: the phone is told it is not on screen yet, so opening it comes in the usual way.
 frame.addEventListener('load',()=>{
  try{
   const win=frame.contentWindow;
   listenTouches(win);
   win.addEventListener('focusout',queuePanelLayout);
   if(!panel?.open)win.stTtsPanelVisibility?.(false);
  }catch{}
 });
 panel.append(frame);panel.addEventListener('close',()=>{bedtimeHost?.stop();setTimeout(syncBack,0);floating?.cover(!!vnHost?.showing);frame?.contentWindow?.stTtsPanelVisibility?.(false);if(panelExpanded||imageExpanded){panelExpanded=false;imageExpanded=false;placePanel();}callIsland?.refresh();musicIsland?.refresh();voiceIsland?.refresh();if(typeof syncHostCover==='function')syncHostCover();});panel.addEventListener('cancel',()=>{if(['playing','generating'].includes(player.phase))player.toggle();});document.body.append(panel);}
// The entry was brought out (its first tap): the phone is likely next, so its page loads now, once the entry has
// moved and the page is idle, and the tap that opens it finds it ready (loading it then held the phone back ~0.5 s).
function preparePanel(){if(panel||!active)return;const make=()=>{if(!panel&&active)createPanel();},idle=globalThis.requestIdleCallback;setTimeout(()=>idle?idle(make,{timeout:1500}):make(),450);}
// Opening, the phone is shown as a plain dialog, also full screen: a modal one makes the whole tavern page inert, and
// working out the styles of all its elements again took 30–80 ms each time (style.css puts it above everything).
// Saving to the tavern waits until the phone is up: done while it opened, it held up the first frames.
// Older ST-TTS copies publish __stTtsPanelBridge (this one no longer does): both running doubles the waves and prompts.
let oldCopyNoted=false;
function openPanel(roleId,preserveView=false){setTimeout(()=>{callIsland?.refresh();msgIsland?.refresh();noteIsland?.refresh();musicIsland?.refresh();voiceIsland?.refresh();},0);floating?.setMode('docked');if(globalThis.__stTtsPanelBridge&&!oldCopyNoted){oldCopyNoted=true;notice('这个酒馆里还装着旧版「ST-TTS · 角色对白」，会和 ST-iPhonie 互相干扰：请在扩展管理里删除它，然后刷新页面');}if(settings?.sync?.enabled&&!panel?.open)setTimeout(()=>{const run=()=>backend?.syncNow().catch(()=>{}),idle=globalThis.requestIdleCallback;idle?idle(run,{timeout:1500}):run();},900);if(!panel)createPanel();if(!panel.open){placePanel();panel.show();if(!panel.classList.contains('floating')){floating?.cover(true);if(typeof syncHostCover==='function')syncHostCover();requestAnimationFrame(()=>{if(panel?.open)try{frame.focus({preventScroll:true});}catch{}});}frame.contentWindow?.stTtsPanelVisibility?.(true,{preserveView});settlePanelLayout();}armBack();if(roleId)frame.contentWindow?.stTtsOpenRole?.(roleId);}
// 手机上从屏幕边缘滑（浏览器的返回）: while something of ours is open over the tavern (the phone, the 视觉小说 stage,
// a 大游戏, a picture or the 改提示词 box on the tavern page) a single reusable history slot lies on top, so the browser's
// back (the edge swipe, Android's back) steps back inside it — the way Esc does, one layer at a time.
// Never call history.go(-n) or history.back() to unwind: if the tavern, a beautification theme, or an iframe pushed or
// navigated anything in joint session history, programmatic back jumps can overshoot to a previous URL and reload the
// whole tavern page. Keeping at most 1 reusable slot avoids history bloat and makes accidental reloads impossible.
const BACK_SPARE=1,OVER='.sttts-vn,.sttts-viewer,.sttts-ask,.sttts-cutout,[data-sttts-owned=game]';
// A touch screen. Some Android browsers and app web views do not say (pointer: coarse): any touch point counts too.
const touchBack=()=>!!(globalThis.matchMedia?.('(pointer: coarse)').matches||globalThis.matchMedia?.('(any-pointer: coarse)').matches||globalThis.navigator?.maxTouchPoints>0||'ontouchstart' in globalThis);
// Live class collections stay current without querying the whole chat on every
// pointerdown/up, touchend, click and dblclick. A long TTS chat made those repeated
// full-page selector scans slow enough to interfere with other gesture handlers.
const overlayLayers=['sttts-vn','sttts-viewer','sttts-ask','sttts-cutout','sttts-game'].map(name=>document.getElementsByClassName?.(name)||[]);
const oursOpen=()=>!!panel?.open||overlayLayers.some(list=>list.length>0);
const backSlotReady=()=>history.state?.stttsPhone===marker;
function armBack(force=false){if(!(force||oursOpen())||!touchBack()||backSlotReady())return;try{history.pushState({...(history.state&&typeof history.state==='object'?history.state:{}),stttsPhone:marker},'');}catch{}}
// Something of ours opened: lay the single reusable slot if not already on top. Closing never calls history.go/back.
function syncBack(){if(oursOpen())armBack();}
/** One step back in what is on top: the stage, a picture or the box on the tavern page, a game, else the phone. */
function stepBack(){
 const over=[...document.querySelectorAll(OVER)].at(-1);
 if(over?.matches('[data-sttts-owned=game]')){try{const d=over.querySelector('iframe')?.contentDocument;d?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));}catch{}return;}
 if(over?.matches('.sttts-cutout')){over.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return;}
 if(over){document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return;}
 if(!panel?.open)return;
 let inside=false;try{inside=!!frame?.contentWindow?.stTtsBack?.();}catch{}
 if(!inside)panel.close();
}
globalThis.addEventListener?.('popstate',()=>{
 if(!oursOpen())return;
 stepBack();
 if(oursOpen())armBack();
});
// Touch inside our open phone/overlay keeps the single reusable slot armed (with fresh user activation for Chrome/Safari).
// Pre-arming on #sttts-floating skips the docked edge bar (first tap only expands the bar and preloads the iframe).
const OPENERS='.sttts-pic,.sttts-pic-zoom,[data-sttts-pic-action],[data-sttts-action],[data-sttts-tools],.sttts-context-menu,#sttts-open,#sttts-wand-entry,#sttts-floating,[data-sttts-owned]';
const touched=e=>{
 const opened=oursOpen();
 if(e?.type==='pointerdown'&&!opened&&!backSlotReady()){
  const opener=e.target?.closest?.(OPENERS);
  if(opener&&!(opener.id==='sttts-floating'&&opener.querySelector?.('.float')?.dataset?.mode==='docked'))armBack(true);
  return;
 }
 if(opened&&!backSlotReady()){armBack();setTimeout(armBack,0);}
};
// touchend too: on a touch screen it is the lifting of the finger that counts as the user's own touch for the browser.
function listenTouches(win){for(const type of ['pointerdown','pointerup','touchend','click','dblclick','keydown'])win.addEventListener?.(type,touched,{capture:false,passive:true});}
listenTouches(globalThis);
// The stage, the pictures, the box and the game come and go as children of the page (observed while enabled).
function attachBodyObserver(){bodyObserver?.disconnect();bodyObserver=null;if(!globalThis.MutationObserver||!document.body)return;bodyObserver=new MutationObserver(list=>{let back=false;const isolated=!!panel?.open&&!panel.classList.contains('floating');for(const m of list){for(const n of m.addedNodes){if(n.nodeType!==1)continue;if(n.matches(OVER))back=true;else if(isolated&&typeof isolateHostEl==='function')isolateHostEl(n);}if(!back)for(const n of m.removedNodes)if(n.nodeType===1&&n.matches(OVER)){back=true;break;}}if(back)syncBack();});bodyObserver.observe(document.body,{childList:true});}
// 大游戏 over the whole tavern page: the game in a frame of its own (ui/indie/<name>/play.html), the phone closed meanwhile.
// The game asks to leave with a message {type:'st-iphonie-game:close'}. 南极结界 keeps its save in the browser and hands it
// to the phone as well ({type:'st-iphonie-game:save', id, data, savedAt}, answered 'saved'), and on starting asks for the
// phone's copy ('load' → 'loaded' {save}), which 保存到酒馆 and backups carry between devices.
let gameOverlay=null;
const GAMES=new Set(['antarctic','blocks']);
function closeGame(){if(!gameOverlay)return;gameOverlay.stop();gameOverlay.el.remove();gameOverlay=null;}
// the phone's copy of a game's save: with 保存到酒馆 on, what the other devices saved is fetched first (a few seconds at most)
async function gameSaveOf(name){if(!backend)return null;if(backend.settings?.sync?.enabled)await Promise.race([backend.syncNow().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,6000))]);return backend.gameSave?.(name).catch(()=>null)??null;}
async function saveGameFromFrame(name, request) {
 try {
  if (!backend) throw Error('小手机没有连接');
  const saved = await backend.putGameSave(name, request.data, request.savedAt);
  if (saved !== true) throw Error('小手机已有较新的存档，本次没有覆盖');
  return {type: 'st-iphonie-game:saved', id: request.id};
 } catch (error) {
  const message = error?.message || '保存失败，请重试';
  notice('游戏存档没有交给小手机：' + message + '。游戏本机存档不受这次转存影响。');
  return {type: 'st-iphonie-game:save-failed', id: request.id, error: message};
 }
}
function openGame(name){
 if(!GAMES.has(name))throw Error('没有这个游戏');
 closeGame();if(panel?.open)panel.close();
 const el=document.createElement('div');el.dataset.stttsOwned='game';el.className='sttts-game';el.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;height:100dvh;z-index:32010;overflow:hidden;background:#0c0b12;';
 const f=document.createElement('iframe');f.src=new URL(`ui/indie/${name}/play.html`,base).href;f.allow='fullscreen; gamepad';f.allowFullscreen=true;f.style.cssText='border:0;width:100%;height:100%;display:block;';
 const answer=reply=>f.contentWindow?.postMessage(reply,location.origin);
 const message=e=>{if(e.source!==f.contentWindow)return;const d=e.data;
  if(d?.type==='st-iphonie-game:close')closeGame();
  else if(d?.type==='st-iphonie-game:load')gameSaveOf(name).then(save=>answer({type:'st-iphonie-game:loaded',id:d.id,save}));
  else if(d?.type==='st-iphonie-game:save')saveGameFromFrame(name,d).then(answer);};
 window.addEventListener('message',message);f.addEventListener('load',()=>f.contentWindow?.focus());
 el.append(f);document.body.append(el);
 gameOverlay={el,stop:()=>window.removeEventListener('message',message)};return true;}
function connect(source){
 if(!active||source!==frame?.contentWindow)throw Error('设置页面未连接');
 const owner=backend,api=owner.api();
 const check=()=>{if(!active||backend!==owner||owner.closed||source!==frame?.contentWindow)throw Error('设置页面已失效，请重新打开');};
 return Object.freeze({...api,
  get defaultFormat(){return api.defaultFormat;},
  get defaultVoicePreset(){return api.defaultVoicePreset;},
  get picTagFormat(){return api.picTagFormat;},
  save:(next,revision)=>{check();return api.save({...next,floating:settings.floating},revision);},
  appendChat:(id,messages,options)=>{check();return api.appendChat(id,storyClock.stamp(messages),options);},
  sendChatRecording:(id,value)=>{check();const stamped=storyClock.stamp([value||{kind:'voice'}])[0]||{};return api.sendChatRecording(id,{...(value||{}),...(Number.isInteger(stamped.storyFloor)?{storyFloor:stamped.storyFloor}:{}),...(stamped.storyTime?{storyTime:stamped.storyTime}:{})});},
  close:()=>{check();panel?.close();},
  latest:()=>{check();const snap=latestMessage();return {id:snap?.id??-1,lines:snap?parsed(snap.raw).lines:[]};},
  currentDialogue:()=>{check();return currentDialogue();},
  listDialogueReplies:()=>{check();return listDialogueReplies();},
  selectDialogue:(id,token)=>{check();return selectDialogue(id,token);},
  assistantPresets:()=>{check();return assistantHost.presets();},
  tavernConnectionProfiles:()=>{check();try{const svc=context()?.ConnectionManagerRequestService;if(!svc?.getSupportedProfiles)return {available:false,profiles:[]};return {available:true,profiles:(svc.getSupportedProfiles()||[]).map(p=>({id:String(p?.id||''),name:String(p?.name||p?.id||''),api:String(p?.api||''),model:String(p?.model||'')})).filter(p=>p.id)};}catch{return {available:false,profiles:[]};}},
  assistantReasoningFormat:()=>{check();return assistantHost.reasoningFormat();},
  assistantDisplay:(text,role,depth)=>{check();return assistantHost.display(text,role,depth);},
  assistantContext:()=>{check();return assistantHost.context();},
  assistantMemoryTidy:id=>{check();return assistantHost.memoryTidy(id,{force:true});},
  assistantMemoryStatus:id=>{check();return assistantHost.memoryStatus(id);},
  assistantMemoryEdit:(id,node,text)=>{check();assistantHost.memoryCancel(id);return api.assistantMemoryEdit(id,node,text);},
  assistantMemoryRemove:(id,node)=>{check();assistantHost.memoryCancel(id);return api.assistantMemoryRemove(id,node);},
  assistantMemoryForget:id=>{check();assistantHost.memoryCancel(id);return api.assistantMemoryForget(id);},
  assistantReply:(id,text,options)=>{check();return assistantHost.reply(id,text,options);},
  assistantReroll:(id,mid,options)=>{check();return assistantHost.reroll(id,mid,options);},
  assistantRedraw:(id,mid,options)=>{check();return assistantHost.redraw(id,mid,options);},
  assistantReadFiles:async (files,options)=>{check();const {readAssistantFiles}=await import('./assistant-files.js');return readAssistantFiles(files,{chat:options?.chat===true});},
  editAssistantMessage:(id,mid,text,expectedText)=>{check();assistantHost.cancel(id);return api.editAssistantMessage(id,mid,text,expectedText);},
  deleteAssistantMessage:(id,mid)=>{check();assistantHost.cancel(id);return api.deleteAssistantMessage(id,mid);},
  selectAssistantVariant:(id,mid,selected)=>{check();assistantHost.cancel(id);return api.selectAssistantVariant(id,mid,selected);},
  assistantProgress:id=>{check();return assistantHost.progress(id);},
  assistantBusy:id=>{check();return assistantHost.busy(id);},
  assistantCancel:id=>{check();assistantHost.cancel(id);},
  assistantDrawBlock:(id,block,options)=>{check();return assistantHost.drawBlock(id,block,options);},
  deleteAssistantThread:id=>{check();assistantHost.cancel(id);return api.deleteAssistantThread(id);},
  clearAssistantThread:id=>{check();assistantHost.cancel(id);return api.clearAssistantThread(id);},
  speak:lines=>{check();playbackMessage=null;return api.speak(lines);},
  songWrite:async form=>{check();return (await ensureSongHost()).write(form);},
  songRewrite:async (id,wish)=>{check();return (await ensureSongHost()).rewrite(id,wish);},
  songWriteFor:async (id,form)=>{check();return (await ensureSongHost()).writeFor(id,form);},
  songBusy:()=>!!songHost?.busy(),
  musicStatus:()=>{check();return musicHost.status();},
  musicPlayList:(list,at,which)=>{check();return musicHost.playList(list,at,which);},
  musicPlayFrom:which=>{check();return musicHost.playFrom(which);},
  musicMode:mode=>{check();musicHost.setMode(mode);},
  musicPlay:track=>{check();return musicHost.play(track);},
  musicToggle:()=>{check();return musicHost.toggle();},
  musicNext:()=>{check();return musicHost.next();},
  musicPrev:()=>{check();return musicHost.prev();},
  musicStop:()=>{check();musicHost.stop();},
  musicSeek:seconds=>{check();musicHost.seek(Number(seconds));},
  play:(id,line)=>{check();playMessage(id,line);},
  audition:(route,options)=>{check();playbackMessage=null;api.audition(route,options);},
  tavernCards:()=>{check();const ctx=context();return [...(ctx?.characters||[]).filter(c=>c?.avatar).map(c=>({key:'card:'+c.avatar,name:c.name||''})),...(ctx?.groups||[]).filter(g=>g?.id).map(g=>({key:'group:'+g.id,name:g.name||''}))];},
  recentMessages:limit=>{check();return pictures.recentMessages(Math.min(60,Math.max(1,Number(limit)||8)));},
  insertImage:(id,photoId)=>{check();return pictures.insertImage(id,photoId);},
  suggestPrompt:()=>{check();return pictures.suggestPrompt();},
  writePrompt:(idea,cast,options)=>{check();return pictures.writePrompt(idea,cast,options);},
  chatDrawPersona:()=>{check();return String(context()?.powerUserSettings?.persona_description||'').trim().slice(0,1500);},
  autoPickVoice:name=>{check();return voiceHost.pick(String(name||''),{force:true});},
  roleExtractSources:async ()=>{check();return (await ensureRoleExtractHost()).sources();},
  roleExtractRun:async options=>{check();return (await ensureRoleExtractHost()).extract(options||{});},
  groupSuggestRun:async options=>{check();return (await ensureRoleExtractHost()).suggestGroups(options||{});},
  soundState:()=>{check();return soundHost.state();},
  soundListen:id=>{check();return soundHost.listen(String(id||''));},soundTakeListen:(key,blob)=>{check();return soundHost.listenTake(String(key||''),blob);},soundPrompt:input=>{check();return soundHost.prompt({text:String(input?.text||''),mode:input?.mode==='apply'?'apply':'english',hint:String(input?.hint||'')});},
  soundStopAmbience:()=>{check();soundHost.stopAmbience();},
  chatPictureStats:()=>{check();return pictures.pictureStats();},
  restoreLatestPhoneText:()=>{check();return chats.restoreLatestPhoneText();},
  planLatestPictures:()=>{check();return pictures.planLatest();},planLatestVoice:()=>{check();return pictures.voiceLatest();},
  clearChatPictures:()=>{check();return pictures.clearPictures();},
  takeDraw:()=>{check();const value=pendingDraw;pendingDraw=null;return value;},
  summarizeReading:prompt=>{check();return backend.generateText(context(),{use:"memory",prompt,trimNames:false,responseLength:1200});},theaterRefineCast:prompt=>{check();return backend.generateText(context(),{use:"memory",prompt,trimNames:false,responseLength:2048});},readingReply:options=>{check();return chats.readingReply(options);},readingNote:options=>{check();return chats.readingNote(options||{});},chatReply:(threadId,options)=>{check();return chats.reply(threadId,{reading:String(options?.reading||'').slice(0,6000),sources:options?.sources,pageKey:options?.pageKey});},chatReroll:threadId=>{check();return chats.reroll(threadId);},bubbleRewrite:options=>{check();return chats.bubbleRewrite(options||{});},drawRoleSticker:options=>{check();return chats.drawRoleSticker(options||{});},chatCancel:threadId=>{check();chats.cancel(threadId);},
  chatDrawPhoto:(threadId,messageId,allowPaid)=>{check();return chats.drawPhoto(threadId,messageId,{allowPaid:allowPaid===true});},
  chatBring:(threadId,ids)=>{check();return chats.bring(threadId,ids);},
  chatPendingBring:()=>{check();return chats.pendingBring();},
  chatCancelBring:()=>{check();return chats.cancelBring();},
  storyClockInfo:()=>{check();return storyClock.info();},
  setManualStoryTime:(value,options)=>{check();return storyClock.setManual(value,options);},
  storyFriendsStatus:()=>{check();return chats.storyFriendsStatus(speakers());},
  chatTyping:threadId=>{check();return chats.typing(threadId);},
  chatAskFriend:(threadId,text)=>{check();return chats.askFriend(threadId,text);},
  chatSeesPictures:()=>{check();return chats.seesPictures();},
  momentsRefresh:()=>{check();return momentsHost.refresh();},wardrobeInspect:options=>{check();return wardrobeHost.inspect(options);},wardrobeRecognizeBatch:ids=>{check();return wardrobeHost.recognizeBatch(ids);},wardrobeRecognize:(id,options)=>{check();return wardrobeHost.recognize(id,options);},wardrobeSuggest:options=>{check();return wardrobeHost.suggest(options||{});},wardrobeSaveOutfit:options=>{check();return wardrobeHost.saveOutfit(options||{});},wardrobeCardKey:()=>{check();const c=context();return c?.groupId ? "group:"+c.groupId : "card:"+(c?.characters?.[c.characterId]?.avatar || c?.name2 || "");},wardrobePresent:()=>{check();return wardrobeHost.present();},wardrobeStorySettings:enabled=>{check();return wardrobeHost.storySettings(enabled);},wardrobeDrawItems:options=>{check();return wardrobeHost.drawItems(options);},wardrobeDrawItem:options=>{check();return wardrobeHost.drawItem(options||{});},wardrobeTryOn:options=>{check();return wardrobeHost.tryOn(options||{});},generatorCard:()=>{check();return generatorHost.cardInfo();},generatorBusy:()=>{check();return generatorHost.busy();},generatorOpening:form=>{check();return generatorHost.opening(form||{});},generatorWriteOpening:(text,options)=>{check();return generatorHost.writeOpening(text,options||{});},generatorPersona:form=>{check();return generatorHost.persona(form||{});},generatorSavePersona:value=>{check();return generatorHost.savePersona(value||{});},generatorUsePersona:id=>{check();return generatorHost.usePersona(id);},generatorDirections:form=>{check();return generatorHost.directions(form||{});},generatorSteer:direction=>{check();return generatorHost.steer(direction||null);},generatorSteering:()=>{check();return generatorHost.steering();},generatorTheater:form=>{check();return generatorHost.theater(form||{});},generatorPlay:id=>{check();return generatorHost.playTheater(id);},
  momentsReact:id=>{check();return momentsHost.react(id);},
  momentsReply:(id,commentId)=>{check();return momentsHost.reply(id,commentId);},
  momentsDrawImage:(id,allowPaid,tags)=>{check();return momentsHost.drawImage(id,{allowPaid,tags:typeof tags==='string'?tags:''});},
  momentsBring:id=>{check();return momentsHost.bring(id);},
  momentsPendingBring:()=>{check();return momentsHost.pendingBring();},
  momentsCancelBring:()=>{check();return momentsHost.cancelBring();},
  momentsBusy:()=>{check();return momentsHost.busy();},
  forumRefresh:()=>{check();return appsHost.forumRefresh();},
  forumReact:id=>{check();return appsHost.forumReact(id);},
  forumReply:(id,replyId)=>{check();return appsHost.forumReply(id,replyId);},
  forumDrawImage:(id,allowPaid,tags)=>{check();return appsHost.forumDrawImage(id,{allowPaid,tags:typeof tags==='string'?tags:''});},
  forumBusy:()=>{check();return appsHost.busy('forum');},
  peekLook:(name,keep)=>{check();return appsHost.peekLook(name,{keep:keep===true});},
  memoryTidy:threadId=>{check();return memoryHost.tidy(threadId,{force:true});},
  memoryStatus:threadId=>{check();return memoryHost.status(threadId);},
  storyExactInfo:async preset=>{check();const {readStoryExact}=await import('./story-exact.js');const r=await readStoryExact(context,{...preset,lore:false});return {available:r.available,reason:r.reason,presetName:r.presetName,entries:r.entries.map(e=>({id:e.id,title:e.title,text:e.text.slice(0,160)}))};},
  storySources:()=>{check();return memoryHost.storySources();},
  storySnapshot:()=>{check();return storyHost.snapshot();},
  storyActivate:mode=>{check();return storyHost.activate(mode);},
  storyApplyMode:mode=>{check();return storyHost.applyMode(mode);},
  storyDisable:()=>{check();return storyHost.disableForChat();},
  storyCarryOverNewChat:options=>{check();return storyHost.carryOverToNewChat(options||{});},
  storyPackCarryOver:options=>{check();return storyHost.packCarryOverCapsule(options||{});},
  storyApplyCarryOver:options=>{check();return storyHost.applyCarryOverCapsule(options||{});},
  storyClearCarryOver:()=>{check();return storyHost.clearCarryOverCapsule();},
  storySaveSettings:patch=>{check();return storyHost.saveSettings(patch||{});},
  storySavePreset:options=>{check();return storyHost.savePreset(options||{});},
  storyApplyPreset:options=>{check();return storyHost.applyPreset(options||{});},
  storyDeletePreset:id=>{check();return storyHost.deletePreset(String(id||''));},
  storyScan:()=>{check();return storyHost.scanNow();},
  storyPreviewGeneration:options=>{check();return storyHost.previewGeneration(options||{});},
  storyGenerate:options=>{check();return storyHost.generateSummary(options||{});},
  storyFetchModels:options=>{check();return storyHost.fetchModels(options||{});},
        storyPreviewTags:options=>{check();return storyHost.previewTagRules(options);},
        storySendPlan:()=>{check();return storyHost.sendPlan();},
        storyTestModel:kind=>{check();return storyHost.testStoryModel(kind);},
  storyPreviewBackfill:options=>{check();return storyHost.previewBackfill(options||{});},
  storyBackfill:options=>{check();return storyHost.backfill(options||{});},
  storyImportExternal:options=>{check();return storyHost.importExternalMemory(options||{});},
  storyReviewDraft:options=>{check();return storyHost.reviewDraft(options||{});},
  storyQueueAction:options=>{check();return storyHost.queueAction(options||{});},
  storyEditSummary:options=>{check();return storyHost.editSummary(options||{});},
  storyDeleteSummary:options=>{check();return storyHost.deleteSummary(options||{});},
  storyUndoSummary:()=>{check();return storyHost.undoSummary();},
  storyHideFloors:options=>{check();return storyHost.hideFloors(options||{});},
  storyConsolidateFacts:options=>{check();return storyHost.consolidateFacts(options||{});},
  storySaveFactCard:card=>{check();return storyHost.saveFactCard(card||{});},
  storyDeleteFactCard:id=>{check();return storyHost.deleteFactCard(String(id||''));},
  storyMergeFactCards:(targetId,sourceId)=>{check();return storyHost.mergeFactCards(String(targetId||''),String(sourceId||''));},
  storyResolveFactConflict:(id,choice)=>{check();return storyHost.resolveFactConflict(String(id||''),choice);},
  storyUndoFacts:()=>{check();return storyHost.undoFacts();},
  storyFactCardHistory:id=>{check();return storyHost.factCardHistory(String(id||''));},
  storyImportLegacyFacts:()=>{check();return storyHost.importLegacyFacts();},
  storyVectorIndex:options=>{check();return storyHost.vectorIndex(options||{});},
  storyVectorSearch:query=>{check();return storyHost.vectorSearch(String(query||''),{previewOnly:true});},
  storyLocalSearch:query=>{check();return storyHost.localSearch(String(query||''));},
  storyGetCardDossier:id=>{check();return storyHost.getCardDossier(String(id||''));},
  storyToggleArchiveBookmark:options=>{check();return storyHost.toggleArchiveBookmark(options||{});},
  storySetArchiveMotif:options=>{check();return storyHost.setArchiveMotif(options||{});},
  storyInspectPrompt:()=>{check();return storyHost.inspectPrompt({rawPrompt:lastContextCapture?.raw,capturedAt:lastContextCapture?.at||0,model:lastContextCapture?.model||'',maxContext:lastContextCapture?.maxContext||0,worldInfoEntries:lastContextCapture?.worldInfo||[],phonePrompts:collectPhonePrompts()});},
  inspectContextXray:()=>{check();return inspectContextXray();},
  storyGetFloor:floor=>{check();return storyHost.getFloorExcerpt(Number(floor));},
  storyScrollFloor:floor=>{check();return storyHost.scrollToFloor(Number(floor));},
  storyEconomyInspector:()=>{check();return storyHost.getEconomyInspector();},
  storyEconomyCommit:(input,options)=>{check();return storyHost.commitEconomyAction(input||{},options||{});},
  storyEconomyRetract:(eventId,options)=>{check();return storyHost.retractEconomyEvent(String(eventId||''),options||{});},
  storyEconomySetLock:(fieldKey,locked,options)=>{check();return storyHost.setEconomyFieldLock(String(fieldKey||''),locked!==false,options||{});},
  storyEconomyResolvePending:(pendingId,options)=>{check();return storyHost.resolvePendingEconomyItem(String(pendingId||''),options||{});},
  storyEconomyExport:()=>{check();return storyHost.exportEconomyBackup();},
  storyEconomyImport:payload=>{check();return storyHost.importEconomyBackup(payload);},
  storyGetSummaryVeins:(hash,opts)=>{check();return storyHost.getSummaryVeins(String(hash||''),opts||{});},
  storyRejectVeinLink:(linkId,opts)=>{check();return storyHost.rejectSummaryVeinLink(String(linkId||''),opts||{});},
  storyCorrectVeinLink:(linkId,patch)=>{check();return storyHost.correctSummaryVeinLink(String(linkId||''),patch||{});},
  storyExportConfig:()=>{check();return storyHost.exportConfig();},
  storyImportConfig:json=>{check();return storyHost.importConfig(json);},
  journalSnapshot:()=>{check();return journalHost.snapshot();},
  journalSetAction:options=>{check();return journalHost.setAction(options||{});},
  journalClearActions:()=>{check();return journalHost.clearActions();},
  journalSaveManual:payload=>{check();return journalHost.saveManual(payload||{});},
  journalDeleteManual:(kind,id)=>{check();return journalHost.deleteManual(String(kind||''),String(id||''));},
  journalSetItemPhoto:(name,photoId)=>{check();return journalHost.setItemPhoto(String(name||''),String(photoId||''));},
  journalSetChatSync:enabled=>{check();return journalHost.setChatSync(enabled!==false);},
  journalExtractFromStory:()=>{check();return journalHost.extractFromStory();},
  journalCalendarSaveConfig:patch=>{check();return journalHost.calendarSaveConfig(patch||{});},
  journalCalendarAdvance:opts=>{check();return journalHost.calendarAdvance(opts||{});},
  journalCalendarSaveSchedule:item=>{check();return journalHost.calendarSaveSchedule(item||{});},
  journalCalendarDeleteSchedule:id=>{check();return journalHost.calendarDeleteSchedule(String(id||''));},
  journalCalendarToggleSchedule:id=>{check();return journalHost.calendarToggleSchedule(String(id||''));},
  journalCalendarSavePlotline:item=>{check();return journalHost.calendarSavePlotline(item||{});},
  journalCalendarDeletePlotline:id=>{check();return journalHost.calendarDeletePlotline(String(id||''));},
  journalCalendarSaveInvite:item=>{check();return journalHost.calendarSaveInvite(item||{});},
  journalCalendarUpdateInvite:(id,patch)=>{check();return journalHost.calendarUpdateInvite(String(id||''),patch||{});},
  journalCalendarDeleteInvite:id=>{check();return journalHost.calendarDeleteInvite(String(id||''));},
  journalCalendarSaveDateNote:(dateKey,note)=>{check();return journalHost.calendarSaveDateNote(String(dateKey||''),String(note||''));},
  journalCalendarRollEvents:opts=>{check();return journalHost.calendarRollWorldEvents(opts||{});},
  journalCalendarAiSetup:()=>{check();return journalHost.calendarAiSetup();},
  journalJumpFloor:floor=>{check();return journalHost.jumpFloor(floor);},
  peekBusy:()=>{check();return appsHost.busy('peek');},
  peekDraw:(name,index,allowPaid,options={})=>{check();return appsHost.peekDraw(name,index,{...options,allowPaid:allowPaid===true});},
  callStatus:()=>{check();return callHost.status();},
  callDial:name=>{check();return callHost.dial(name);},
  callAnswer:()=>{check();return callHost.answer();},
  callDecline:()=>{check();return callHost.decline();},
  callHangup:()=>{check();return callHost.hangup();},
  callSay:text=>{check();return callHost.say(text);},
  callReply:()=>{check();return callHost.reply();},
  callRetry:()=>{check();return callHost.retry();},
  callReplay:index=>{check();return callHost.replay(index);},
  callLevel:()=>{check();return player?.sink?.loudness?.()??0;},
  takeThread:()=>{check();const id=pendingThread;pendingThread=null;return id;},
  takeApp:()=>{check();const name=pendingApp;pendingApp=null;return name;},
   playFavorite:id=>{check();playbackMessage=null;return api.playFavorite(id);},
  diagnose:()=>{check();return diagnose();},
  tavernAvatars:()=>{check();return tavernAvatars();},
  loreBooks:async options=>{check();return loreBooks(context,undefined,{full:options?.full===true,extra:Array.isArray(options?.extra)?options.extra:[]});},loreNames:async()=>{check();return loreNames();},loreTry:async input=>{check();return chats.loreTest(input&&typeof input==='object'?input:{});},
  panelFloating:()=>{check();return !!panel?.classList.contains('floating');},
  panelDrag:(phase,sx,sy)=>{check();return panelDrag(phase,sx,sy);},
  panelSize:()=>{check();return panelSize();},
  panelFull:(on,source)=>{check();return panelFull(on,source);},
  panelSizeName:()=>{check();return PANEL_NAMES[place.size||'m'];},
  userName:()=>{check();return context()?.name1||'';},
  exportBackup:async(parts,options)=>{check();const manifest=await fetch(new URL('manifest.json',base)).then(r=>r.ok?r.json():null).catch(()=>null);return api.exportBackup(parts,manifest?.version||'',options);},
  vnStart:from=>{check();return vnHost.open(from);},
  // 绘本 (host-book.js): the open chat, its story, the text model, reading a page, a page's sound for an export.
  bedtimeCreate:form=>{check();return bedtimeHost.create(form||{});},bedtimeSource:(id,chapter)=>{check();return bedtimeHost.source(id,chapter);},bedtimeRoles:()=>{check();return bedtimeHost.roles();},bedtimeStatus:()=>{check();return bedtimeHost.status();},bedtimePlay:(id,options)=>{check();return bedtimeHost.play(id,options);},bedtimeMix:options=>{check();return bedtimeHost.adjust(options);},bedtimeStop:()=>{check();return bedtimeHost.stop();},bedtimeAudio:id=>{check();return bedtimeHost.audio(id);},
  bookInfo:()=>{check();return bookHost.info();},bookSource:(from,to)=>{check();return bookHost.source(Number(from)||0,to==null?Infinity:Number(to));},bookWrite:(system,user,options)=>{check();return bookHost.write(system,user,options||{});},bookMessages:()=>{check();return bookHost.messages();},bookReferences:options=>{check();return bookHost.references(options||{});},
  bookRead:(lines,onLine)=>{check();playbackMessage=null;return bookHost.read(Array.isArray(lines)?structuredClone(lines):[],{onLine:typeof onLine==='function'?onLine:null});},bookSound:(kind,name)=>{check();return bookHost.sound(String(kind||''),String(name||''));},bookSounds:()=>{check();return bookHost.soundList();},bookAudio:lines=>{check();return bookHost.audio(Array.isArray(lines)?structuredClone(lines):[]);},bookNarration:()=>{check();return bookHost.narration();},bookStage:(id,at)=>{check();return bookHost.open(String(id||''),Number(at)||0);},
  gameStart:name=>{check();return openGame(String(name));},
  biliDock:payload=>{check();const snap=biliPlayerHost?.open(payload&&typeof payload==='object'?structuredClone(payload):{})||null;if(snap?.open&&panel?.open&&!panel.classList.contains('floating'))panel.close();return snap;},
  biliState:()=>{check();return biliPlayerHost?.state()||null;},
  biliControl:(action,value)=>{check();return biliPlayerHost?.control(String(action||''),value)||null;},
  vnSprite:(name,blob,options)=>{check();const o=options||{};return vnHost.setSprite(name,blob,{look:String(o.look||''),outfit:String(o.outfit||''),seed:Number(o.seed),add:o.add===true,use:String(o.use||''),drop:typeof o.drop==='string'?o.drop:'',mix:typeof o.mix==='boolean'?o.mix:undefined,dropOutfit:o.dropOutfit===true});},
  vnWear:()=>{check();return vnHost.wear();},
  vnSetWear:(name,id)=>{check();return vnHost.setWear(name,id);},vnMoveFile:(blob,options)=>{check();const o=options||{};return vnHost.setMoveFile(blob||null,{id:String(o.id||''),...(o.label!=null?{label:String(o.label)}:{}),...(o.words!=null?{words:Array.isArray(o.words)?o.words.map(String):String(o.words)}:{}),remove:o.remove===true});},vnModel:(name,blob,options)=>{check();const o=options||{};return vnHost.setModel(name,blob||null,{id:String(o.id||''),...(o.use!==undefined?{use:String(o.use||'')}:{}),remove:o.remove===true,...(o.frame!=null?{frame:String(o.frame)}:{}),...(o.zoom!=null?{zoom:Number(o.zoom)}:{}),...(o.lift!=null?{lift:Number(o.lift)}:{}),...(o.map&&typeof o.map==='object'?{map:structuredClone(o.map)}:{}),...(Array.isArray(o.keep)?{keep:o.keep.map(String)}:{}),...(o.acts&&typeof o.acts==='object'?{acts:structuredClone(o.acts)}:{})});},
  vnLastPick:name=>{check();return vnHost.lastPick(String(name||''));},
  tagText:(text,mode,wish)=>{check();if(!['translate','revise'].includes(mode))throw Error('不认识的改法');return pictures.tagText(String(text||''),mode,String(wish||''));},
  noteError:text=>{check();remember(text,'error');}
 });
}
// Listened to in the capture phase, so a theme or extension that stops clicks inside messages cannot swallow it.
// A click on a wave that cannot be played always says why instead of doing nothing.
function click(event){if(!active)return;soundHost?.unlock();if(pictures?.click(event))return;const button=event.target.closest?.('[data-sttts-action]');if(!button)return;const owner=button.closest('[data-sttts-token]'),mes=button.closest('.mes[mesid]'),id=Number(mes?.getAttribute('mesid')),action=button.dataset.stttsAction;
 if(owner?.dataset.stttsToken!==marker){if(action!=='line'||!owner)return;event.preventDefault();
  // Drawn before this page load (kept by another extension), or rendered by a floor beautification script with a fallback token.
  if(mes&&currentMessage(id)){
   const clickedLine=Number(owner.dataset.stttsLine);
   healed.delete(id);redrawMessage(id,context().chat[id]);
   const liveMes=document.querySelector(`#chat .mes[mesid="${id}"]`),snapNow=currentMessage(id);
   if(liveMes&&snapNow&&hasStaleDom(liveMes)){
    const res=adoptVerifiedStaleDom(liveMes,id,snapNow);
    scheduleRender(id);
    if(res.adopted&&Number.isInteger(clickedLine)&&clickedLine>=0&&clickedLine<parsed(snapNow.raw).lines.length){playMessage(id,clickedLine);return;}
   }
   scheduleRender();notice('这段声波是刷新前画的，已经重新画好，请再点一次');
  }
  else notice('这段声波不在酒馆的消息里（可能被美化主题或别的插件搬动过），没法播放。可以关掉它们再刷新试试');return;}
 event.preventDefault();if(action==='settings')openPanel();else if(action==='stop')player.stop();else if(action==='toggle')player.toggle();
 else if(!mes||!currentMessage(id))notice('找不到这段声波所在的消息（可能被美化主题或别的插件改动过），请刷新页面再试');
 else if(action==='phone-text'){
   const sender=button.dataset.stttsSender, part=Number(button.dataset.stttsPart);
   const capture=chats?.phoneTextTarget(id,part,sender);
   if(!capture){notice('这条消息已变化，或没有可接收的私聊文字');return;}
   const contacts=backend.contacts(), resolved=chats?.resolveContactName?.(sender)||'';
   const choose=async()=>{
     if(resolved)return resolved;
     if(contacts.some(c=>c.name===sender))return sender;
     const ctx=context();
     if(!ctx.callGenericPopup)return window.prompt('添加并接收，或输入已有联系人名字',sender)?.trim();
     const label=document.createElement('label'), select=document.createElement('select');
     label.textContent='接收「'+sender+'」的手机消息';
     select.append(new window.Option('添加「'+sender+'」并接收',sender));
     for(const c of contacts)select.append(new window.Option('收到「'+c.name+'」的私聊',c.name));
     label.append(select);
     const result=await ctx.callGenericPopup(label,ctx.POPUP_TYPE.CONFIRM);
     return result===ctx.POPUP_RESULT.AFFIRMATIVE?select.value:'';
   };
   choose().then(async name=>{
     if(!name)return;
     const thread=await capture(name);
     if(!thread){notice('本条没有可接收的聊天消息，或当前好友关系不允许接收');return;}
     button.textContent='📱 '+sender+' · 已送达';pendingThread=thread;openPanel();frame?.contentWindow?.stTtsOpenThread?.();
   }).catch(error=>notice(error.message));
 }
 else if(action==='all')playMessage(id);else if(action==='line')playMessage(id,Number(owner.dataset.stttsLine));else if(action==='sound')soundHost?.tap(id,Number(owner.dataset.stttsSound)).catch(e=>notice(e.message));else if(action==='bgm')musicHost?.tap(id,Number(owner.dataset.stttsBgm)).catch(e=>notice('背景音乐：'+e.message));}
const keyUnlock=()=>{if(active)soundHost?.unlock();};
function mountEntry(){const mount=document.querySelector('#extensions_settings');if(!mount)return;const entry=document.createElement('div');entry.id='sttts-extension-entry';entry.innerHTML='<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header" id="sttts-entry-header" tabindex="0"><b>ST-iPhonie</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><div class="sttts-entry-controls"><button type="button" id="sttts-all" class="menu_button">整条播放</button><button type="button" id="sttts-toggle" class="menu_button" disabled>暂停</button><button type="button" id="sttts-stop" class="menu_button" disabled>停止</button></div><span class="sttts-status" role="status">等待播放</span><button type="button" id="sttts-open" class="menu_button">打开小手机</button></div></div>';entry.querySelector('#sttts-all').addEventListener('click',playSelected);entry.querySelector('#sttts-toggle').addEventListener('click',()=>player.toggle());entry.querySelector('#sttts-stop').addEventListener('click',()=>player.stop());entry.querySelector('#sttts-open').addEventListener('click',()=>openPanel());entry.querySelector('#sttts-entry-header').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.currentTarget.click();}});mount.append(entry);}
// The tavern's 魔法棒 menu (left of the input) gets a 小手机 item too: a way in without the floating ball or the extensions panel.
// The menu is made when the tavern starts; an extension enabled before that waits for it a little.
function mountWand(tries=0){if(!active||document.querySelector('#sttts-wand-entry'))return;const menu=document.querySelector('#extensionsMenu');if(!menu){if(tries<40)setTimeout(()=>mountWand(tries+1),500);return;}const item=document.createElement('div');item.id='sttts-wand-entry';item.className='list-group-item flex-container flexGap5';item.title='打开 ST-iPhonie 小手机';item.innerHTML='<div class="fa-solid fa-mobile-screen-button extensionsMenuExtensionButton"></div><span>小手机</span>';item.addEventListener('click',()=>openPanel());menu.append(item);}
function syncFloating(){
 if(!active)return;
 if(!settings.general.floatingEnabled){floating?.destroy();floating=null;return;}
 if(floating){floating.applyTheme();floating.animate();return;}
 floating=new FloatingPlayer({openSettings:()=>openPanel(),prepare:()=>preparePanel(),position:settings.floating,savePosition:p=>{settings.floating=p;persist(settings);},levels:()=>player.sink.levels(),loudness:()=>player.sink.loudness?.()??0,theme:()=>settings.theme,motion:()=>settings.general.waveformEnabled});
 floating.cover(!!panel?.open&&!panel.classList.contains('floating'));
 floating.update({phase:player.phase,message:player.message,engine:player.engine,speaker:player.speaker});
}
async function enableInternal(){if(active || window.frameElement?.hasAttribute('data-stip-tavern'))return;const ctx=context();// generateRaw joined the context in 1.13.2, which also ignores minimum_client_version: this keeps older taverns out.
 if(!ctx?.setExtensionPrompt||!ctx.generateRaw||!(ctx.messageFormatter?.addHook||ctx.messageFormatting)||!ctx.updateMessageBlock||!ctx.eventSource?.on||!ctx.eventSource?.removeListener||!ctx.eventTypes||!ctx.extensionSettings||!ctx.saveSettingsDebounced){notice('ST-iPhonie 需要 SillyTavern 1.13.2 或更新版本');return;}if(!globalThis.crypto?.getRandomValues||!globalThis.crypto?.randomUUID){notice('当前浏览器缺少随机数功能，请更新浏览器');return;}if(!globalThis.AudioContext){notice('当前浏览器没有网页音频（Web Audio）功能，不能播放语音；iPhone 需要 iOS 14.5 或更新');return;}speech=browserSpeech(window);backend=new TTSBackend({settings:ctx.extensionSettings[NAMESPACE],soundPack:new URL('sounds/',base).href,persist:storeSettings,notify:notice,change:status,unknown,speech,comfyPictures});stopDiagnostics?.();stopDiagnostics=installDiagnostics(window,(...args)=>backend?.reportDiagnostic(...args),{source:'小手机主页面',owned:text=>text.includes(base.href)});storyWork?.dispose();storyWork=storyIdle(window);cleanupPerfAndXray();longTaskMonitor=createLongTaskMonitor(window);viewportDecorator=createViewportDecorator({doc:document,win:window,scrollerOf:()=>findChatScroller(document,document.querySelector('#chat'))||document.querySelector('#chat'),onReveal:ids=>{if(active&&ids.size)queueRender(ids);}});settings=backend.settings;player=backend.player;chatIdentityHost=chatSaveHost({doc:document});chatIdentity=createChatSaveIdentity({context,card:openCard,readHeader:chatIdentityHost.readHeader,readPeers:chatIdentityHost.readPeers,chooseLegacy:chatIdentityHost.chooseLegacy,ready:()=>refreshSpace(),error:e=>{if(e?.code!=='CHAT_IDENTITY_CANCELLED')notice(e.message);}});pictures=createPictureHost({context,redrawMessage,settings:seen,backend,marker,scheduleRender,notice,voice:voicePlan,speakers,voiced:id=>{if(floorVoiceJob?.id!==id || floorVoiceJob.signal.aborted)prepareReply(id,voiceAhead([context()?.chat?.[id]]));},wardrobeTags:()=>wardrobeHost?.clothingTags?.()||null,wardrobeReady:()=>wardrobeHost?.ready?.()||Promise.resolve(null),phone:{wanted:()=>!!chats?.phoneAfter(),rule:()=>chats.phoneAfterPlan(speakers()),deliver:id=>chats.deliver(id)},audio:{soundsWanted:()=>soundsOn()&&settings?.sounds?.tagMode==='separate',bgmWanted:()=>!!(settings?.music?.bgm&&settings.music.bgm!=='off'&&settings?.music?.bgmTagMode==='separate'),soundsAvailable:()=>soundsOn(),bgmAvailable:()=>!!(settings?.music?.bgm&&settings.music.bgm!=='off'),rule:async({sounded,bgmed})=>{if(sounded&&soundHost?.reload)await soundHost.reload();return audioPlanRule({soundRule:sounded?(soundHost?.ruleText?.()||''):'',bgmRule:bgmed?(musicHost?.ruleText?.()||''):''});},applied:(id,{bgm,sounds})=>{if(sounds&&!vnHost?.showing){soundHost?.received?.(id);soundHost?.rendered?.(id);}if(bgm)musicHost?.rendered?.(id)?.catch?.(()=>{});}},openDraw:payload=>{pendingDraw=payload;openPanel();frame?.contentWindow?.stTtsOpenDraw?.();}});globalThis.stIphonie=publicApi({pictures,backend,open:app=>{pendingApp=app||null;openPanel();if(app)frame?.contentWindow?.stTtsOpenApp?.();},ask:async(title,text)=>{const c=SillyTavern.getContext?.();if(typeof c?.callGenericPopup!=='function')return globalThis.confirm(`${title}\n\n${text}`);const box=document.createElement('div');const h=document.createElement('h3');h.textContent=title;const p=document.createElement('p');p.textContent=text;box.append(h,p);return await c.callGenericPopup(box,c.POPUP_TYPE.CONFIRM)===c.POPUP_RESULT.AFFIRMATIVE;},voicedFloors});registerDrawCommand(ctx,()=>globalThis.stIphonie||null,notice);memoryHost=createMemoryHost({context,settings:()=>({...seen(),promptRules:settings.promptRules}),backend,notice,storyHost:()=>storyHost});voiceHost=createVoiceHost({context,settings:seen,backend,saidBy});soundHost=createSoundHost({context,settings:seen,backend,notice});callHost=createCallHost({context,settings:seen,backend,notice,ringing,memory:memoryHost,journal:{chatContextFor:(names,opts)=>journalHost?.chatContextFor?.(names,opts)||''},storyClock});callIsland=createCallIsland({status:()=>callHost.status(),phoneOpen:()=>!!panel?.open,open:()=>openPanel(),hangup:c=>c.state==='ringing'&&c.dir==='in'?callHost.decline():callHost.hangup(),say:text=>callHost.say(text),reply:()=>callHost.reply(),avatar:name=>{const ch=context()?.characters?.find(x=>x?.name===name);return ch?.avatar&&ch.avatar!=='none'?'/thumbnail?type=avatar&file='+encodeURIComponent(ch.avatar):'';}});backend.subscribe(e=>{if(e?.type==='call')callIsland?.refresh(e.call);});const tavernPic=name=>{const ch=context()?.characters?.find(x=>x?.name===name);return ch?.avatar&&ch.avatar!=='none'?'/thumbnail?type=avatar&file='+encodeURIComponent(ch.avatar):'';};msgIsland=createMessageIsland({load:id=>backend.getChatThread(id),phoneOpen:()=>!!panel?.open,openChat:id=>{pendingThread=id;openPanel();frame?.contentWindow?.stTtsOpenThread?.();},send:(id,text)=>backend.chatMutate(id,()=>backend.chats.append(id,storyClock.stamp([{from:'me',kind:'text',text}]),{read:true})),ask:id=>chats.reply(id),read:id=>backend.chatMutate(id,()=>backend.chats.markRead(id)),avatar:tavernPic,label:name=>settings?.chat?.remarks?.[name]||name});// 动态小窗: what is new in 朋友圈 while the phone is away; a tap opens the phone on 动态.
 noteIsland=createNoteIsland({phoneOpen:()=>!!panel?.open,open:()=>{pendingApp='chat:moments';openPanel();frame?.contentWindow?.stTtsOpenApp?.();},avatar:tavernPic,label:name=>settings?.chat?.remarks?.[name]||name});momentsWatch=watchMoments({backend,notify:notes=>noteIsland?.show(notes)});
 backend.subscribe(e=>{if(e?.type==='partition')spaceChanged();});backend.subscribe(e=>{if(e?.type==='chat'&&e.friend)chats?.friendsReady?.().then(()=>{if(active)inject();}).catch(()=>{});if(e?.type!=='chat'||!msgIsland)return;if(e.incoming)msgIsland.show(e.threadId);else if(e.typing!==undefined)msgIsland.typing(e.threadId,e.typing);else msgIsland.changed(e.threadId);});chats=createChatHost({context,settings:seen,backend,notice,memory:memoryHost,journal:{chatContextFor:(names,opts)=>journalHost?.chatContextFor?.(names,opts)||''},storyClock,onPosts:posts=>momentsHost?.drawNew(posts),onCall:(name,reason)=>{try{callHost.ring(name,{reason});}catch{}}});stopChatClock=chats.startClock();momentsHost=createMomentsHost({context,settings:seen,backend,notice,memory:memoryHost,onStoryChange:()=>{if(active)inject();}});wardrobeHost=createWardrobeHost({context,settings:seen,backend,notice,onChange:list=>{chats?.outfitChanged(list).catch(()=>{});}});generatorHost=createGeneratorHost({context,settings:seen,backend,notice,memory:memoryHost});appsHost=createAppsHost({context,settings:seen,backend,memory:memoryHost,notice});musicHost=createMusicHost({context,settings:seen,backend,notice});biliPlayerHost=createHostBiliPlayer({context,settings:seen,backend,notice,openPhone:app=>{pendingApp=app||'browser';openPanel();frame?.contentWindow?.stTtsOpenApp?.();}});musicIsland=createMusicIsland({status:()=>musicHost.status(),phoneOpen:()=>!!panel?.open,callShown:()=>!!callIsland?.shown,open:()=>{pendingApp='music';openPanel();frame?.contentWindow?.stTtsOpenApp?.();},prev:()=>musicHost.prev(),toggle:()=>musicHost.toggle(),next:()=>musicHost.next()});backend.subscribe(e=>{if(e?.type==='music'||e?.type==='call'){musicIsland?.refresh();voiceIsland?.refresh();}});voiceIsland=createVoiceIsland({enabled:()=>settings.general.voiceIsland===true&&voiceOn(),latest:voiceWindowLines,now:()=>({id:playbackMessage?.id,index:player.queue[player.index]?.uiIndex,narration:player.queue[player.index]?.narration?player.queue[player.index].text:'',phase:player.phase,stepwise:!!player.stepwise,boundary:!!player.boundary}),playStep:playStepMessage,play:(id,i)=>playMessage(id,i),playAll:id=>playMessage(id),toggle:()=>player.toggle(),phoneOpen:()=>!!panel?.open,callShown:()=>!!callIsland?.shown});vnHost=createVnHost({context,settings:seen,backend,linesOf:id=>{const snap=currentMessage(id);return snap?messageLines(snap):[];},voiced:lineVoiced,play:playLine,narrate:narrateLine,sound:(id,index,o)=>soundHost?.stage(id,index,o).catch(()=>{}),music:(id,index)=>musicHost?.stage(id,index),sounds:soundsOn,musicOn:()=>settings?.music?.bgm==='auto',stop:()=>{if(['playing','generating','paused','waiting'].includes(player.phase))player.stop();},voiceOn,avatars:tavernAvatars,notice,closePanel:()=>{if(panel?.open)panel.close();},mouth:()=>player.sink.mouth?.()||null,onStageChange:syncVnStage});bedtimeHost=createBedtimeHost({context,settings:seen,backend,memory:memoryHost,storyContext:(ctx,options)=>assistantHost.storyContext(ctx,options)});bookHost=createBookHost({context,settings:seen,backend,sprite:(name,emotion)=>vnHost.bookSprite(name,emotion),sounds:()=>soundHost,closePanel:()=>{if(panel?.open)panel.close();},steps:id=>vnHost.bookSteps(id),lines:id=>{const snap=currentMessage(id);return snap?messageLines(snap).map((line,uiIndex)=>({...line,uiIndex})):[];},voiced:lineVoiced,speech,active:()=>active});assistantHost=createAssistantHost({context,settings:seen,backend,regex:await import('/scripts/extensions/regex/engine.js').catch(()=>null)});storyHost=createStoryHost({context,backend,notice});journalHost=createJournalHost({context,settings:seen,backend,storyHost:()=>storyHost,vnHost:()=>vnHost,storyClock,notice});backend.extraProtectedPhotos=()=>journalHost?.protectedPhotoIds?.()||[];await backend.initialize();memoryHost.refreshStory();momentsHost.storyReady().catch(()=>{});storyHost.initialize();chats.tidyNotes().catch(()=>{});backend.setSyncFiles(tavernFiles());backend.syncDeviceName=deviceName();if(backend.settings.sync.enabled)backend.syncNow().catch(()=>{});document.addEventListener('visibilitychange',flushSync);watchPanelLayout(true);ctx.extensionSettings[NAMESPACE]=structuredClone(settings);ctx.saveSettingsDebounced();active=true;lineMedia=matchMedia('(prefers-reduced-motion: reduce)');lineMedia.addEventListener('change',animateLines);document.addEventListener('visibilitychange',animateLines);globalThis.__stIphoniePanelBridge={connect};
 legacy=!ctx.messageFormatter?.addHook;
 if(!hooked&&!legacy){const late=!!ctx.messageFormatter.stage?.AFTER_MARKDOWN;const allowMeta=meta=>{if(!active||meta.isUser||meta.isReasoning||meta.messageId<0)return false;const msg=context()?.chat?.[meta.messageId];return msg?storyReply(msg):!meta.isSystem;};ctx.messageFormatter.addHook((text,meta)=>{if(!allowMeta(meta))return text;try{const out=transform(text,late,Number(meta.messageId));if(late)markRoles.set(Number(meta.messageId),{roles:lastRoles,inner:lastInner,pics:lastPics});return out;}catch{return text;}},{stage:ctx.messageFormatter.stage.BEFORE_REGEX,order:ctx.messageFormatter.order?.EARLY??10});
 // A 前端美化 card's regex wraps runs of text: before it lines and pictures are invisible PUA marks, after Markdown they become waves and safe picture placeholders.
 if(late)ctx.messageFormatter.addHook((text,meta)=>{if(!allowMeta(meta))return text;try{const id=Number(meta.messageId),m=markRoles.get(id);const withWaves=safeWaveMarks(text,m?.roles||[],m?.inner||[]);if(settings?.draw?.compatGallery===true)return unmarkPictures(withWaves);const hidden=settings?.general?.hideStoryWaves===true,keepPic=savedPicFilter(id);const picTags=m?(m.pics||[]):((keepPic?parsePictures(context()?.chat?.[id]?.mes||'').filter(keepPic):parsePictures(context()?.chat?.[id]?.mes||'')));const out=pictureMarks(withWaves,picTags,marker,{passive:hidden,pictures:context()?.chat?.[id]?.extra?.sttts_pics||{}});if(!hidden&&picTags.length&&(out.match(/data-sttts-pic="/g)||[]).length<picTags.length)framed.add(id);return out;}catch{return unmarkPictures(unmark(text));}},{stage:ctx.messageFormatter.stage.AFTER_MARKDOWN,order:100});
 // After a 前端美化 card's regex: waves and picture marks that landed inside a code block or a whole HTML page come back out
 // (pictures render safely in the external floor gallery instead), and legacy stripped spans are still restored.
 const restorePics=s=>s.replace(/(^|[^<])span class="sttts-pic"([^<>]*data-sttts-token="[^"]*")\s*\/span(?![^<]*>)/g,'$1<span class="sttts-pic"$2></span>');
 if(ctx.messageFormatter.stage.AFTER_REGEX)ctx.messageFormatter.addHook((text,meta)=>{if(!allowMeta(meta))return text;try{const cleaned=restorePics(text),out=unframePictures(unwaveFramed(cleaned));if(out!==cleaned)framed.add(Number(meta.messageId));else framed.delete(Number(meta.messageId));return out;}catch{return text;}},{stage:ctx.messageFormatter.stage.AFTER_REGEX,order:100});
 hooked=true;}
 const subscribe=(name,fn)=>{if(!name)return;ctx.eventSource.on(name,fn);listeners.push([ctx.eventSource,name,fn]);};subscribe(ctx.eventTypes.GENERATION_STARTED,(type,options,dryRun)=>{startStoryGeneration(type,options,dryRun);storyHost?.generationStarted?.(type,options,dryRun);});subscribe(ctx.eventTypes.GENERATION_ENDED,()=>{finishStoryGeneration();storyHost?.generationEnded?.();});subscribe(ctx.eventTypes.GENERATION_STOPPED,()=>finishStoryGeneration(true));if(ctx.eventTypes.CHAT_COMPLETION_SETTINGS_READY)subscribe(ctx.eventTypes.CHAT_COMPLETION_SETTINGS_READY,payload=>{captureMainSettings(payload);storyHost?.noteCompletionSettingsReady?.(payload);});if(ctx.eventTypes.WORLD_INFO_ACTIVATED)subscribe(ctx.eventTypes.WORLD_INFO_ACTIVATED,payload=>captureWorldInfo(payload));for(const event of ['MESSAGE_RECEIVED','CHARACTER_MESSAGE_RENDERED','GENERATION_ENDED'])subscribe(ctx.eventTypes[event],pendingSpace);subscribe(ctx.eventTypes.GENERATION_AFTER_COMMANDS,async(type,options,dryRun)=>{await Promise.allSettled([memoryHost?.storyReady(),momentsHost?.storyReady?.(),wardrobeHost?.storySettings(),chats?.friendsReady?.()]);inject(type,options,dryRun);});
 // Each new story reply counts toward automatic 朋友圈 posts (off unless the user turns it on).
 subscribe(ctx.eventTypes.MESSAGE_RECEIVED,id=>{const floorId=Number(id??(context()?.chat||[]).length-1);tagSpeakers((context()?.chat||[]).slice(-1));journalHost?.notifyStoryChanged();if(!hasActiveGenerationTurn(floorId))return;if(!vnHost?.showing)soundHost?.received(id??(context()?.chat||[]).length-1);if(settings.general.voiceMode!=='manual')prepareReply(id??(context()?.chat||[]).length-1,voiceAhead((context()?.chat||[]).slice(-1)));receiveStoryReply(id??(context()?.chat||[]).length-1);callHost?.storyReplied();wardrobeHost?.storyReplied(id??(context()?.chat||[]).length-1).catch(()=>{});storyHost?.scheduleMessageReceived?.();});subscribe(ctx.eventTypes.MESSAGE_SENT,()=>{storyHost?.messageSent().catch(error=>backend?.reportDiagnostic?.('剧情自动整理',error,'warn'));});subscribe(ctx.eventTypes.CHAT_CHANGED,()=>{spaceChanged();wardrobeHost?.refresh?.();storyHost?.chatChanged();journalHost?.notifyStoryChanged();});if(ctx.eventTypes.CHAT_LOADED)subscribe(ctx.eventTypes.CHAT_LOADED,()=>{storyHost?.chatLoaded();journalHost?.notifyStoryChanged();});spaceChanged();subscribe(ctx.eventTypes.CHAT_CHANGED,()=>soundHost?.chatChanged());soundHost.chatChanged();for(const event of ['MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_UPDATED','MESSAGE_DELETED'])subscribe(ctx.eventTypes[event],(...args)=>{if(event!=='MESSAGE_UPDATED')soundHost?.messageChanged(event==='MESSAGE_DELETED'?undefined:args[0]);storyHost?.messageChanged(event,args);journalHost?.notifyStoryChanged();});subscribe(ctx.eventTypes.GENERATION_STOPPED,()=>storyHost?.generationStopped());for(const event of ['CHAT_COMPLETION_PROMPT_READY','GENERATE_AFTER_COMBINE_PROMPTS'])if(ctx.eventTypes[event])subscribe(ctx.eventTypes[event],payload=>{if(payload&&!payload.dryRun){if(event==='CHAT_COMPLETION_PROMPT_READY')storyHost?.finalizeChatPrompt?.(payload);captureMainPrompt(payload);storyHost?.recordLastPrompt(payload);}});
 // A message changed: what plays from a reply whose lines changed stops (the player's own check would at the next line);
 // an edit that left them (another plugin writing into the reply) and what plays from elsewhere (a call, a favourite) go on.
 for(const event of ['CHAT_CHANGED','MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_UPDATED','MESSAGE_DELETED'])subscribe(ctx.eventTypes[event],arg=>{storyTools?.close();if(event==='CHAT_CHANGED'||(floorVoiceJob?.snap&&!unchanged(floorVoiceJob.snap)))floorVoiceJob?.controller.abort();if(event==='CHAT_CHANGED')interruptedReply=null;if(event==='CHAT_CHANGED'||player.phase!=='idle'&&!player.valid?.())player.stop('消息已变化');if(preparing&&(event==='CHAT_CHANGED'||(preparing.snap?!unchanged(preparing.snap):event!=='MESSAGE_EDITED'&&event!=='MESSAGE_UPDATED')))preparing.abort();const parsedArg=arg!==null&&arg!==undefined&&arg!==''&&typeof arg!=='boolean'?Number(arg):NaN;const targetId=(event==='MESSAGE_SWIPED'||event==='MESSAGE_EDITED'||event==='MESSAGE_UPDATED')&&Number.isInteger(parsedArg)&&parsedArg>=0?parsedArg:null;scheduleRender(targetId);if(targetId!==null)schedulePhoneSync(targetId);});for(const event of ['CHARACTER_MESSAGE_RENDERED','MESSAGE_RECEIVED'])subscribe(ctx.eventTypes[event],scheduleRender);subscribe(ctx.eventTypes.CHAT_CHANGED,()=>vnHost?.close());for(const event of ['GENERATION_STOPPED','GENERATION_ENDED'])subscribe(ctx.eventTypes[event],()=>vnHost?.ended());subscribe(ctx.eventTypes.CHARACTER_MESSAGE_RENDERED,id=>{const staged=!!vnHost?.showing;vnHost?.rendered(id);if(!staged){soundHost?.rendered(id);musicHost?.rendered(id);}processReceivedStoryReply(Number(id));});
 // Which line of the reply a wave plays (-1: not one of this page's waves).
 const waveIndex=button=>{const owner=button.closest('[data-sttts-token]');return owner?.dataset.stttsToken===marker?Number(owner.dataset.stttsLine):-1;};
 storyTools=createStoryTools({selectionEnabled:()=>settings.draw.selectionDraw!==false,collectEnabled:()=>settings.general.selectionCollect!==false,hidden:()=>settings.general.hideStoryWaves===true,entry:()=>settings.general.storyTools!==false,message:currentMessage,valid:unchanged,selectionMessage:id=>selectionMessage(context(),id),
 selectionValid:snap=>active&&validSelectionMessage(snap,selectionMessage(context(),snap.id)),notice,narration:()=>settings.narration,
 wave:(button,snap)=>{const index=waveIndex(button);return index>=0?messageLines(snap)[index]:null;},
 actions:{download:async line=>{const [file,{saveFile}]=await Promise.all([backend.audioFile({line}),import('./download.js')]);await saveFile(document,file.blob,file.name);},favorite:async line=>{const key=await player.lineKey(line);if(!key)throw Error('这句还没有生成语音，先播放一次');await backend.favoriteAudio(key);notice('已收藏');},
 // 重新配音: the line's kept audio let go, and the line played: made anew.
 retake:async(line,snap,button)=>{await player.retake(line);playLine(snap.id,waveIndex(button));},
 // 给这层楼配音: any reply voiced again by the request 回复后单独配音 makes (not only the newest).
 canVoice:voiceOn,generateVoice:generateFloorVoice,voiceLabel:floorVoiceLabel,voice:async id=>{if(!voiceOn())throw Error('请先打开正文语音');const n=await pictures.voiceMessage(id);notice(n?`配好了 ${n} 句台词`:'这层楼里没有找到台词');},
 dialogue:openVoiceWindow,drawLabel:()=>settings.draw.mode==='manual'?'给这层楼配图':'给这层楼生图',draw:id=>pictures.drawMessage(id),drawSelection:selected=>pictures.drawSelection(selected),drawState:()=>settings?.draw,pickStyle:(id,opts)=>{const next=backend.saveDraw({activeStyle:id,randomStyle:false});const s=next.styles.find(x=>x.id===id);if(s)notice(`${opts?.rolled?'随机抽到':'已切换'}画风：${s.name}`);return next;},toggleRandomStyle:on=>{const next=backend.saveDraw({randomStyle:!!on});notice(on?'已开启：每次正文生图随机换画风':'已关闭每次随机换画风');return next;},collectSelection:async ({snap, text})=>{
   await backend.mutateLibrary('notes','saveNote',{text,source:snap.source});
   notice('已收录到备忘录');
 },vn:id=>vnHost.open(id),resumeAt:resumeLine,playing:id=>playbackMessage?.id===id&&['playing','generating','paused','waiting'].includes(player.phase),stop:()=>player.stop(),play:id=>{if(!voiceOn())throw Error('请先打开正文语音');const snap=currentMessage(id);if(!snap||!messageLines(snap).length)throw Error('这层楼还没有配音台词');return playMessage(id);}}});
 document.addEventListener('click',click,true);document.addEventListener('keydown',keyUnlock,true);mountEntry();mountWand();syncFloating();attachBodyObserver();observer=new MutationObserver(chatChanged);const chat=document.querySelector('#chat');if(chat)observer.observe(chat,{childList:true,subtree:true});inject();rerender();}
export function enable(){if(enabling)return enabling;enabling=enableInternal().finally(()=>{enabling=null;});return enabling;}
export async function disable(){if(enabling)await enabling;stopDiagnostics?.();stopDiagnostics=null;if(!active)return;active=false;if(typeof cleanupPerfAndXray==='function')cleanupPerfAndXray();chatIdentity?.close();chatIdentity=null;chatIdentityHost?.close();chatIdentityHost=null;storyGeneration.running=false;storyGeneration.stopped=false;storyGeneration.drawTurn=null;awaitingStoryReplies.clear();for(const t of settleTimers)clearTimeout(t);settleTimers.clear();settleRetries.clear();for(const t of phoneSyncTimers.values())clearTimeout(t);phoneSyncTimers.clear();for(const t of healTimers.values())clearTimeout(t);healTimers.clear();storyWork?.dispose();storyWork=null;clearTimeout(spaceRetry);spaceTurn++;bedtimeHost?.close();bedtimeHost=null;bookHost?.close();bookHost=null;stopChatClock?.();stopChatClock=null;msgIsland?.dispose();msgIsland=null;callIsland?.dispose();callIsland=null;closeGame();renderEpoch++;cancelAnimationFrame(lineRaf);lineMedia?.removeEventListener('change',animateLines);document.removeEventListener('visibilitychange',animateLines);voiceWindowMessage=voiceWindowTail=null;playbackMessage=selectedMessage=dialogueMessage=null;dialogueRevision++;dialogueChoices.clear();healed.clear();readings.clear();framed.clear();markRoles.clear();player?.stop();clearPrompts();for(const [source,event,fn] of listeners)source.removeListener(event,fn);listeners.length=0;observer?.disconnect();observer=null;bodyObserver?.disconnect();bodyObserver=null;clearTimeout(renderTimer);renderTimer=0;if(typeof renderIds!=='undefined'){renderAll=false;vnRenderPending=false;renderIds.clear();}document.removeEventListener('click',click,true);document.removeEventListener('keydown',keyUnlock,true);document.removeEventListener('visibilitychange',flushSync);watchPanelLayout(false);document.querySelector('#sttts-extension-entry')?.remove();document.querySelector('#sttts-wand-entry')?.remove();floating?.destroy();floating=null;document.querySelectorAll('[data-sttts-owned="toolbar"]').forEach(el=>el.remove());panel?.remove();panel=frame=null;if(typeof restoreIsolatedHost==='function')restoreIsolatedHost();delete globalThis.__stIphoniePanelBridge;storyTools?.dispose();storyTools=null;preparing?.abort();floorVoiceJob?.controller.abort();floorVoiceJob=interruptedReply=null;vnHost?.dispose();vnHost=null;pictures=null;closePublicApi(globalThis.stIphonie);delete globalThis.stIphonie;chats?.dispose?.();chats=null;momentsHost?.dispose?.();momentsHost=null;wardrobeHost=null;generatorHost=null;appsHost=null;assistantHost?.close();assistantHost=null;songHost=null;songHostPromise=null;musicHost?.close();musicHost=null;biliPlayerHost?.dispose();biliPlayerHost=null;musicIsland?.dispose();musicIsland=null;voiceIsland?.dispose();voiceIsland=null;momentsWatch?.dispose();momentsWatch=null;noteIsland?.dispose();noteIsland=null;callHost?.dispose();callHost=null;memoryHost?.close();memoryHost=null;storyHost?.dispose();storyHost=null;journalHost?.dispose();journalHost=null;roleExtractHost=null;roleExtractHostPromise=null;voiceHost=null;soundHost?.close();soundHost=null;pendingDraw=null;const closingBackend=backend;backend=null;player=null;await closingBackend?.close();rerender();}
export const dispose=disable;
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>enable().catch(e=>notice(e.message)),{once:true});else enable().catch(e=>notice(e.message));

import {parseVoiceModels, mergeVoiceModels, voiceModelId, voiceTransport} from './model-catalog.js';
import {elevenTurboSpeech} from './eleven-dialogue.js';
import {buildDoubaoRequest,doubaoAudio,DOUBAO_VOICES,DOUBAO_V3_VOICES,isDoubaoV3} from './doubao.js';
import {proxyAddress, proxyUpstream, noTavernProxy, tavernLogin, isTavernLoginResponse} from './proxy-url.js';
import { validateKey, MULTI_KEY, keyTail, parseTextKeys } from './keys.js';
import { languageCode } from './languages.js';
import { TTSParameters as P, CUSTOM_NO_PROXY, FISH_PROXY_NOTE, FISH_NATIVE_REFS, FISH_API, FISH_TAURI_NOTE, FISH_PROXY_PAGE, FISH_CHANNEL_NOTE, DOUBAO_PROXY_NOTE, DOUBAO_DIRECT_NOTE, DOUBAO_RELAY_NOTE, DOUBAO_PROXY_PAGE, tauriTavern, setFishCompat, roleSpeechSpeed } from './parameters.js';
import { speakable } from './voice-fx.js';
import { applyPronunciation } from './pronunciation.js';
import { buildCustomRequest, customInit, customAuthHeaders, readCustomAnswer, customVoices, catalogOptions, catalogPage, gradioRoot, referenceFile, serviceSaid, usesId, customSetOf, customParams, CUSTOM_DEFAULT } from './custom-voice.js';
import { checkCustomKeyAuthorization, customUpstreamOrigin, parseBalanceCatalog, readCustomBalance } from './custom-preset.js';
import { unpacked, audioKind } from './audio-bytes.js';
const names={fish:'Fish Audio',mini:'MiniMax',eleven:'ElevenLabs',mimo:'小米 MiMo',doubao:'豆包语音',custom:'自己的接口'};
export const miniBase=c=>'https://'+(c.region==='cn'?'api.minimaxi.com':c.region==='uw'?'api-uw.minimax.io':'api.minimax.io');
const object=value=>Object.prototype.toString.call(value)==='[object Object]';
function checkedConnection(engine,connection,route,line,references,options){
 if(!Object.hasOwn(P.catalogs,engine))throw Error('引擎无效');
 if(!object(connection)||!object(connection.params))throw Error('引擎设置格式无效，请重新保存引擎设置');
 if(!object(route)||route.voice!==undefined&&typeof route.voice!=='string'||route.model!==undefined&&typeof route.model!=='string'||route.language!==undefined&&typeof route.language!=='string')throw Error('角色配音设置无效');
 if(!object(line)||typeof line.text!=='string'||!line.text.trim())throw Error('朗读文本不能为空');
 if(!references||typeof references.get!=='function')throw Error('参考音频数据无效，请重新选择文件');
 const model=route.model||connection.model;
 if(typeof model!=='string'||!voiceModelId(engine, model))throw Error('请选择当前引擎支持的模型');
 let c;try{c=structuredClone(connection);}catch{throw Error('引擎设置格式无效，请重新保存引擎设置');}
 c.model=model;c.params={...P.defaults(engine),...c.params};
 if (Number.isFinite(route.bindings?.[engine]?.speed)) {
  const speed = roleSpeechSpeed({...route, engine, model}, c, options);
  if (speed && speed.mode !== 'playback') c.params[speed.key] = engine === 'doubao' ? Math.round((speed.value - 1) * 100) : speed.value;
 }
 for(const field of P.catalogs[engine].groups.flatMap(group=>group.fields)){
  const value=c.params[field.key],invalid=()=>{throw Error(field.label+'格式无效，请检查此项设置');};
  if(field.type==='rows'){
   if(!Array.isArray(value))invalid();
   for(const row of value){
    if(!object(row))invalid();
    for(const column of field.columns){
     const cell=row[column.key];
     if(cell===undefined&&column.optional)continue;
     if(column.type==='boolean'&&typeof cell!=='boolean'||column.type==='number'&&typeof cell!=='number'||!['number','boolean'].includes(column.type)&&typeof cell!=='string')invalid();
    }
   }
  }else if(field.type==='boolean'&&typeof value!=='boolean'||field.type==='number'&&typeof value!=='number'&&value!==''||field.type==='select'&&!['string','number'].includes(typeof value)||['text','textarea','lines'].includes(field.type)&&typeof value!=='string')invalid();
 }
 return c;
}
export function buildRequest(engine,connection,route,line,references=new Map(),options={}){line=speakable(line);// 心声/电话 are played, not read: off the emotion before the engine sees it.
 if(options?.pronunciation?.entries?.length&&typeof line?.text==='string'){const spoken=applyPronunciation(line.text,options.pronunciation,{role:route?.name||line?.role||'',language:route?.language||options.language||'',groupOverrides:route?.pronunciationGroups||null});if(spoken!==line.text&&spoken.trim())line={...line,text:spoken};}
 // 自己的接口: the user's templates (core/custom-voice.js).
 // One of several sets: the role's own, else the one in use. A set other than the first says which (its key is its own),
 // so a request of the first set is what it always was and its saved audio is still found.
 if(engine==='custom'){if(!object(connection)||!object(connection.params))throw Error('引擎设置格式无效，请重新保存引擎设置');const set=customSetOf(connection,route?.model),request=buildCustomRequest({...connection,params:{...P.defaults('custom'),...customParams(connection,set)}},route,line);return set===CUSTOM_DEFAULT?request:{...request,config:set};}
 const c=checkedConnection(engine,connection,route,line,references,options);
 if(engine==='doubao'){P.normalize(engine,c);const error=P.validate(engine,c);if(error)throw Error(error);return buildDoubaoRequest(c,route,line);}
 // MiMo's preset model knows only its own voices. A 音色 that names a clone sample is drawn with the clone model;
 // any other name is explained here instead of MiMo's English "Unknown voice".
 if(engine==='mimo'&&P.mimoMode(c.model)==='preset'&&route.voice?.trim()){const v=route.voice.trim();if(!P.vocab.MIMO_VOICES.some(([id])=>id===v)){if((c.params.samples||[]).some(x=>String(x.name).trim()===v))c.model=P.catalogs.mimo.models.find(m=>P.mimoMode(m)==='clone');else throw Error('小米 MiMo：「'+v+'」不是预置音色（预置音色有：'+P.vocab.MIMO_VOICES.map(([id])=>id).join('、')+'）。想用自己的声音，就在 MiMo 引擎的「克隆样本」里上传一段，名字填「'+v+'」；想用文字描述声音，就把这个角色的模型换成 voicedesign，音色里写描述。');}}
 P.normalize(engine,c);const error=P.validate(engine,c);if(error)throw Error(error);
 if(engine==='mimo'&&!route.voice?.trim()){const mode=P.mimoMode(c.model);throw Error(mode==='design'?'请先在角色里填写音色描述':mode==='clone'?'请先在角色里填写克隆样本的名字':'请先选择角色音色');}
 if(!route.voice?.trim()&&!(engine==='fish'&&c.params.references.length)&&!(engine==='mini'&&c.params.timbre_weights.length))throw Error('请先选择角色音色');
 // The 情绪 field becomes the model's own opening tag (Fish, Eleven v3/v4) unless the text already starts with one.
 const request=P.requestPreview(engine,c,route.voice,P.emotionTag(engine,c.model,line.emotion,line.text),c.model);
 if(engine==='fish'&&request.native&&c.params.references.length)throw Error(FISH_NATIVE_REFS);
 if(engine==='fish'&&c.params.references.length){request.body.provider.options['fish-audio'].references=c.params.references.map(r=>{const audio=references.get(r.audio);if(typeof audio!=='string'||!audio)throw Error('请在引擎设置重新选择参考音频：'+r.audio);return {audio,text:r.text};});}
 // MiniMax takes a fixed emotion list: Chinese or English words map onto it; anything else lets the model choose.
 if(engine==='mini'&&!request.body.voice_setting.emotion){const emotion=P.miniEmotion(c.model,line.emotion);if(emotion)request.body.voice_setting.emotion=emotion;else delete request.body.voice_setting.emotion;}
 // MiMo voice clone: the role's 音色 names an uploaded sample, sent as a data URI (mp3 or wav, at most 10 MB once encoded).
 if(engine==='mimo'&&P.mimoMode(c.model)==='clone'){const name=route.voice.trim(),sample=c.params.samples.find(x=>String(x.name).trim()===name);if(!sample)throw Error('找不到名叫「'+name+'」的克隆样本，请在 MiMo 引擎里上传');const audio=references.get(sample.audio);if(typeof audio!=='string'||!audio)throw Error('请在引擎设置重新选择克隆样本：'+name);if(audio.length>10*1024*1024)throw Error('克隆样本「'+name+'」太大：编码后不能超过 10 MB，换一段短一点的');const type=audio.startsWith('UklGR')?'audio/wav':/^(SUQz|\/\/)/.test(audio)?'audio/mpeg':'';if(!type)throw Error('克隆样本「'+name+'」不是 mp3 或 wav');request.body.audio.voice='data:'+type+';base64,'+audio;}
 if(engine==='eleven'&&!request.body.language_code&&c.model!=='eleven_multilingual_v2'){const code=languageCode(route.language).split('-')[0];if(/^[a-z]{2,3}$/.test(code))request.body.language_code=code;}
 // A relay in OpenAI's form (/v1/audio/speech): the standard fields only. What Fish itself would get is kept, so the
 // cache (core/cache.js requestHash) finds the same line whichever way it went.
 let official=null,extra={};
 if(request.native){official=request.compat;extra={headers:request.headers,...(P.fishBase(c)===FISH_API?{viaTavern:true}:{})};}
 if(engine==='fish'&&P.fishOpenAI(c)){
  if(c.params.references.length)throw Error('这个中转是 OpenAI 格式，不能带参考音频：在 Fish 引擎里去掉参考音频，角色的「音色」填 Fish 的音色 ID');
  const fish=request.body.provider?.options?.['fish-audio']||{},speed=Number(fish.prosody?.speed);
  official={url:request.url,body:request.body};
  request.url=P.openaiSpeech(P.fishBase(c));
  request.body={model:c.model,input:request.body.input,voice:request.body.voice,response_format:request.body.response_format,...(Number.isFinite(speed)&&speed!==1?{speed}:{})};
 }
 const transport=voiceTransport(engine,c.model);
 const url=new URL(request.url,globalThis.location?.href);for(const [k,v] of Object.entries(request.query||{}))url.searchParams.set(k,String(v));
 // The channel a Fish line is paid through goes into the request, so the cache tells a subscription take from an API
 // one (a cached take must not stand in for the other after the channel is switched) and synthesize() sends it the
 // way it was built, whichever entry asked for it.
 return {engine,transport,url:url.href,body:request.body,voice:route.voice,...(official?{official}:{}),...extra,...(engine==='fish'&&options.channel?{channel:options.channel}:{}),format:engine==='mimo'?'wav':engine==='fish'?c.params.format:engine==='mini'?c.params['audio_setting.format']:c.params.output_format,sampleRate:engine==='mimo'?24000:engine==='fish'?c.params.sample_rate:engine==='mini'?c.params['audio_setting.sample_rate']:Number(c.params.output_format.split('_')[1]),channels:engine==='mini'?c.params['audio_setting.channel']:1};
}
export function hexBytes(hex){if(typeof hex!=='string'||!hex.length||hex.length%2||!/^[\da-f]+$/i.test(hex))throw Error('返回的音频数据无效');return Uint8Array.from(hex.match(/../g),x=>parseInt(x,16));}
export function wavePCM(bytes,rate=24000,channels=1){if(bytes.length%2||!Number.isFinite(rate)||rate<8000||rate>192000||![1,2].includes(channels))throw Error('PCM 音频参数无效');const out=new Uint8Array(44+bytes.length),v=new DataView(out.buffer),ascii=(p,s)=>[...s].forEach((x,i)=>v.setUint8(p+i,x.charCodeAt(0)));ascii(0,'RIFF');v.setUint32(4,36+bytes.length,true);ascii(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,channels,true);v.setUint32(24,rate,true);v.setUint32(28,rate*channels*2,true);v.setUint16(32,channels*2,true);v.setUint16(34,16,true);ascii(36,'data');v.setUint32(40,bytes.length,true);out.set(bytes,44);return out;}
function g711(bytes,alaw){const out=new Uint8Array(bytes.length*2),v=new DataView(out.buffer);bytes.forEach((b,i)=>{let n;if(alaw){b^=0x55;const seg=(b&112)>>4;n=(b&15)<<4;if(seg===0)n+=8;else{n+=264;if(seg>1)n<<=seg-1;}n=b&128?n:-n;}else{b=~b&255;n=(((b&15)<<3)+132)<<((b&112)>>4);n=(b&128)?132-n:n-132;}v.setInt16(i*2,n,true);});return out;}
export function audioBlob(bytes,request){let format=request.format.split('_')[0];if(request.format==='pcmu_raw'||format==='ulaw'||format==='alaw'){bytes=g711(bytes,format==='alaw');format='pcm';}if(format==='pcm'){bytes=wavePCM(bytes,request.sampleRate,request.channels);format='wav';}if(!bytes.length)throw Error('语音接口没有返回音频');return new Blob([bytes],{type:({mp3:'audio/mpeg',wav:'audio/wav',pcmu:'audio/wav',opus:'audio/ogg',ogg:'audio/ogg',flac:'audio/flac'})[format]||'application/octet-stream'});}
const limit=64*1024*1024;
export async function limitedBytes(response){const reader=response.body?.getReader();if(!reader){const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>limit)throw Error('单段音频过大，请缩短台词');return bytes;}const chunks=[];let size=0;try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw Error('单段音频过大，请缩短台词');chunks.push(value);}}catch(e){await reader.cancel().catch(()=>{});throw e;}const out=new Uint8Array(size);let at=0;for(const c of chunks){out.set(c,at);at+=c.length;}return out;}
async function fetchWithPolicy(fetcher,url,init,signal){const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(120000)]):AbortSignal.timeout(20000);try{return await fetcher(url,{...init,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:requestSignal});}catch(e){if(signal?.aborted)throw new DOMException('已停止','AbortError');if(e.name==='TimeoutError'||requestSignal.reason?.name==='TimeoutError')throw Error('请求超时，请稍后手动重试');throw Error('无法连接语音服务，请检查网络或浏览器跨域限制');}}
function checkMini(json){const code=json.base_resp?.status_code;if(code!==undefined&&code!==0)throw Error('MiniMax 返回错误 '+code+'；请检查账户、模型与音色设置');}
export async function decodeMini(response,request,fetcher,signal){
 const raw=new TextDecoder().decode(await limitedBytes(response));let chunks=[],last;
 if(request.body.stream){for(const event of raw.split(/\r?\n\r?\n/)){const data=event.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('\n');if(!data||data==='[DONE]')continue;let item;try{item=JSON.parse(data);}catch{throw Error('MiniMax 流式响应不完整');}checkMini(item);last=item;if(item.data?.audio){const bytes=hexBytes(item.data.audio);if(item.data.status===2&&!request.body.stream_options?.exclude_aggregated_audio)chunks=[bytes];else chunks.push(bytes);}}if(last?.data?.status!==2)throw Error('MiniMax 音频流未完整结束');}
 else{let json;try{json=JSON.parse(raw);}catch{throw Error('MiniMax 返回了无效响应');}checkMini(json);if(request.body.output_format==='url'){let url;try{url=new URL(json.data?.audio);}catch{throw Error('MiniMax 未返回音频地址');}if(url.protocol!=='https:')throw Error('音频下载地址必须使用 HTTPS');const downloaded=await fetchWithPolicy(fetcher,url.href,{},signal);if(!downloaded.ok)throw Error('音频下载失败：HTTP '+downloaded.status);return audioBlob(await limitedBytes(downloaded),request);}chunks=[hexBytes(json.data?.audio)];}
 const bytes=new Uint8Array(chunks.reduce((n,c)=>n+c.length,0));let at=0;for(const c of chunks){bytes.set(c,at);at+=c.length;}return audioBlob(bytes,request);
}
/** MiMo answers like OpenAI chat completions: the audio is base64 in choices[0].message.audio.data. */
export async function decodeMimo(response,request){let json;try{json=JSON.parse(new TextDecoder().decode(await limitedBytes(response)));}catch{throw Error('小米 MiMo 返回了无效响应');}
 if(json.error)throw Error('小米 MiMo：'+(json.error.message||'请求失败'));const message=json.choices?.[0]?.message,data=message?.audio?.data;
 if(typeof data!=='string'||!data)throw Error('小米 MiMo 没有返回音频'+(typeof message?.content==='string'&&message.content?'：'+message.content.slice(0,100):''));
 let bytes;try{bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));}catch{throw Error('小米 MiMo 返回的音频数据无效');}return audioBlob(bytes,request);}
// What a failed request means, from the error code the service sends back (ElevenLabs: detail.code / detail.status).
const REASONS={
 detected_unusual_activity:'免费账户被判定为异常使用（最常见的原因是开着 VPN 或代理），ElevenLabs 停用了这个账户的免费 API。换一个网络环境再试，或者升级到付费档。',
 missing_permissions:'这把密钥没有开对应的权限：试听要「文字转语音」，读取音色列表要「音色」读取，查额度要「用户」读取。在 ElevenLabs 的 API Keys 页面编辑这把密钥的权限，或者新建一把不限权限的密钥。',
 insufficient_permissions:'这把密钥没有开对应的权限：试听要「文字转语音」，读取音色列表要「音色」读取，查额度要「用户」读取。在 ElevenLabs 的 API Keys 页面编辑这把密钥的权限，或者新建一把不限权限的密钥。',
 invalid_api_key:'密钥无效。请重新完整复制密钥，注意不要带空格。',
 invalid_key:'密钥无效。请重新完整复制密钥，注意不要带空格。',
 missing_api_key:'没有带上密钥，请在引擎卡片里重新保存密钥。',
 paid_plan_required:'免费账户不能通过 API 使用音色库（Voice Library）里的音色。换成「我的音色」里自己的或默认的音色，或者升级到付费档。',
 payment_required:'这个功能或音色需要付费档。免费账户不能通过 API 使用音色库里的音色，换成自己的或默认的音色试试。',
 subscription_required:'这个功能需要付费档。',
 feature_not_available:'当前档位不能用这个功能。',
 voice_access_denied:'这个账户没有这个音色的使用权限，换一个音色试试。',
 model_access_denied:'这个账户不能用这个模型，换一个模型试试。',
 unsupported_model:'这个模型不支持请求里的某个模型或设置，看括号里的说明。',
 quota_exceeded:'额度用完了。',
 insufficient_credits:'额度用完了。',
 voice_not_found:'找不到这个音色：音色 ID 填错了、已经删除，或者不属于这个密钥的账号。',
 invalid_voice_id:'音色 ID 格式不对，请重新选择音色。',
 invalid_voice_settings:'音色设置里有这个模型不接受的数值。eleven_v3 的稳定性只能是 0、0.5 或 1。',
 text_too_long:'这句台词太长了。',
 max_character_limit_exceeded:'这句台词太长了。',
 rate_limit_exceeded:'请求太频繁，稍等一会儿再试。',
 concurrent_limit_exceeded:'同时生成的太多了，等前面的生成完再试。',
 too_many_concurrent_requests:'同时生成的太多了，等前面的生成完再试。',
 system_busy:'服务正忙，稍后再试。'
};
const FALLBACK={400:'请求里有服务不接受的内容',401:'密钥没有通过验证。请回官网重新复制密钥，粘贴后点「保存密钥」；卡片上显示已保存密钥的末尾 4 位，可以和官网的对一下',402:'需要付费档或额度不足',403:'这个账户没有权限',404:'找不到这个音色或模型',422:'请求里有服务不接受的内容',429:'请求太频繁或额度不足，稍后再试'};
/**
 * An Error that says what the service reported: our explanation of its code, then its own code and message.
 * The service's text never shows a key: `secrets` and anything shaped like a key are replaced with ***.
 */
/** A Fish request that went through a relay (not to api.fish.audio itself). */
const viaRelay=(engine,url)=>engine==='fish'&&typeof url==='string'&&!url.startsWith('https://api.fish.audio/');
export async function httpError(engine,response,what='',secrets=[],relay=false){
 let detail={};
 try{const text=(await response.text()).slice(0,4000);try{const json=JSON.parse(text);const d=json.detail??json.error??json;detail=typeof d==='string'?{message:d}:Array.isArray(d)?{message:d.map(x=>x.msg||x.message).filter(Boolean).join('；')}:d||{};if(!detail.message&&json.message)detail.message=json.message;}catch{detail={message:text.trim()};}}catch{}
 const code=[detail.code,detail.status,detail.type].find(x=>typeof x==='string'&&REASONS[x])||(typeof detail.code==='string'?detail.code:typeof detail.status==='string'?detail.status:'');
 // 「Providing X is not supported with the 'M' model」names the field: say that plainly.
 const refused=typeof detail.message==='string'&&detail.message.match(/Providing (\S+) is not supported with the '([^']+)' model/);
 if(/CORS proxy is disabled/i.test(detail.message||''))return Error(engine==='doubao'?DOUBAO_PROXY_NOTE:'酒馆的跨域代理未开启：把 config.yaml 的 enableCorsProxy 改成 true 后重启酒馆');
 const reason=refused?`${refused[2]} 不接受 ${refused[1]} 这一项设置`:REASONS[code]||FALLBACK[response.status]||'请求失败';
 const hide=text=>secrets.filter(k=>typeof k==='string'&&k.length>=4).reduce((t,k)=>t.split(k).join('***'),String(text)).replace(/[A-Za-z0-9_-]{24,}/g,t=>/\d/.test(t)&&/[A-Za-z]/.test(t)?'***':t);
 const said=hide([code,typeof detail.message==='string'?detail.message.slice(0,200):'',detail.param?'参数 '+detail.param:''].filter(Boolean).join('：'));
 // Through a relay its own words are the reason ("no key left in the shared pool"): a general explanation of the
 // status would point at the wrong thing.
 const relayWords=relay&&typeof detail.message==='string'&&detail.message.trim()?hide(detail.message.trim().slice(0,300)):'';
 // Fish cannot find the voice id: a wrong id, a deleted voice, or someone's private voice (a relay asks with its own key).
 if(engine==='fish'&&/reference not found/i.test(String(detail.message||'')))return Object.assign(Error(names[engine]+(relay?' 中转':'')+'：找不到这个音色（Reference not found）。音色 ID 填错了，或者这个音色已经删掉、是别人账号的私有音色'+(relay?'；用中转时，私有音色只有中转用你自己的密钥才看得到':'')+'。换一个公开音色试试就知道是不是这个原因'),{status:response.status,code:'reference_not_found',refusedField:'',relay});
 if(relayWords)return Object.assign(Error(names[engine]+' 中转'+(what?' '+what:'')+'：HTTP '+response.status+' · 中转说：'+relayWords),{status:response.status,code,refusedField:'',relay:true});
 return Object.assign(Error(names[engine]+(what?' '+what:'')+'：HTTP '+response.status+' · '+reason+(said?'（'+said+'）':'')),{status:response.status,code,refusedField:refused?.[1]||''});
}
const KEY_SWITCH=new Set([401,402,403,429]);
const KEY_BEHIND_LOGIN='这个酒馆开了密码登录：带密钥的请求经酒馆转发会顶掉登录（浏览器会一直要密码），所以没有转发。这个服务要自己允许网页直接访问（跨域 CORS），或者换一个没开密码登录的酒馆';
const originOf=target=>{try{return new URL(target,globalThis.location?.href).origin;}catch{return '';}};
const upstreamOriginOf=target=>{const up=proxyUpstream(target);return originOf(up||target);};
const hasAuthorizationHeader=headers=>Object.keys(headers||{}).some(h=>/^authorization$/i.test(h));
/** A pause that ends early, as stopped, when the signal says so. */
const pause=(ms,signal)=>new Promise((resolve,reject)=>{if(signal?.aborted){reject(new DOMException('已停止','AbortError'));return;}const t=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms),stop=()=>{clearTimeout(t);reject(new DOMException('已停止','AbortError'));};signal?.addEventListener('abort',stop,{once:true});});
export class Providers{
 // refused: fields a model said it does not take (model -> Set), left out of later requests while the page is open.
 constructor(fetcher=globalThis.fetch.bind(globalThis)){this.fetcher=fetcher;this.keys=new Map();this.references=new Map();this.refused=new Map();this.pools=new Map();
  // 自己的接口: the {{id}} of lines that got no answer (sent again with it), the services only the tavern's proxy reaches.
  this.unsettled=new Map();this.customVia=new Set();this.page=globalThis.location;
  // 自己的接口's keys and bound authorized origins, one per set (the backend keeps them).
  this.customKeys=new Map();this.customKeyOrigins=new Map();this.modelCache=new Map();}
 setKey(engine,key){key=validateKey(engine,key);
  // 自己的接口: one key a set (lines of "<set id><tab><key>"); a plain key is the first set's, as one saved before sets.
  if(engine==='custom'){this.customKeys=key.includes('	')?parseTextKeys(key):key?new Map([[CUSTOM_DEFAULT,key]]):new Map();return;}
  if(key)this.keys.set(engine,key);else{this.keys.delete(engine);this.pools.delete(engine);}}
 // Several keys (one per line): the one in use and those refused while this page is open, remembered by the keys
 // themselves, so adding or deleting a key keeps both.
 pool(engine){const keys=(this.keys.get(engine)||'').split('\n').filter(Boolean);let p=this.pools.get(engine);if(!p){p={current:'',refused:new Set()};this.pools.set(engine,p);}
  for(const key of p.refused)if(!keys.includes(key))p.refused.delete(key);if(!keys.includes(p.current))p.current=keys.find(key=>!p.refused.has(key))||keys[0]||'';return {keys,p};}
 currentKey(engine){return this.pool(engine).p.current;}
 /** 自己的接口: a set's key ('' without one) and its bound authorized upstream origin ('' if legacy unbound). */
 customKey(set=CUSTOM_DEFAULT){return this.customKeys.get(set||CUSTOM_DEFAULT)||'';}
 customKeyOrigin(set=CUSTOM_DEFAULT,params=null){return String(params?.keyOrigin||this.customKeyOrigins.get(set||CUSTOM_DEFAULT)||'').trim().toLowerCase();}
 /** {count, current (1-based), refused} for an engine with keys, else null. */
 keyPool(engine){const {keys,p}=this.pool(engine);return keys.length?{count:keys.length,current:keys.indexOf(p.current)+1,refused:p.refused.size}:null;}
 /** Each saved key as the UI may show it: its last characters, whether it is in use, whether it was refused this time. */
 keyList(engine){const {keys,p}=this.pool(engine);return keys.map(key=>({tail:keyTail(key)||'••••',current:key===p.current,refused:p.refused.has(key)}));}
 /** Marks the key in use as refused and moves to the next one not refused yet; false when every key has been refused (they are all tried again next time). */
 nextKey(engine){const {keys,p}=this.pool(engine);p.refused.add(p.current);const at=keys.indexOf(p.current);for(let i=1;i<keys.length;i++){const key=keys[(at+i)%keys.length];if(!p.refused.has(key)){p.current=key;try{this.onKeySwitch?.(engine);}catch{}return true;}}p.refused.clear();return false;}
 /** Uses this saved key from now on (the user picked it); it is no longer counted as refused. */
 useKey(engine,key){const {keys,p}=this.pool(engine);if(!keys.includes(key))throw Error('这个密钥已经不在了');p.refused.delete(key);if(p.current!==key){p.current=key;try{this.onKeySwitch?.(engine);}catch{}}}
 headers(engine){const key=this.currentKey(engine);if(!key)throw Error('请先填写 '+names[engine]+' 的 API Key');return engine==='eleven'?{'xi-api-key':key}:engine==='doubao'?{'X-Api-Key':key}:{Authorization:'Bearer '+key};}
 async fetch(url,init,signal){return fetchWithPolicy(this.fetcher,url,init,signal);}
 /**
  * One synthesis request. When ElevenLabs answers 400 「Providing X is not supported with the 'M' model」 for a field
  * we sent, that field is dropped and the request is sent once more; the model is remembered so later lines skip it.
  */
 async synthesize(request,signal){
  // Fish is paid for one of two ways, and the request says which: built for the subscription, it goes through Fish's
  // own MCP tool; built for the API, it goes to the API or the relay — even while a Fish account stays connected, so
  // that choosing API never costs subscription credits and choosing the subscription never costs API money. A
  // channel that cannot be used is reported, never swapped for the other one.
  if(request.engine==='fish'&&request.channel==='subscription'){
   if(!this.fishMcp?.status().connected)throw Error(FISH_CHANNEL_NOTE);
   const blob=await this.fishMcp.speak(request,signal);this.onSpend?.('fish');return blob;
  }
  if(request.engine==='custom')return this.speakCustom(request,signal);
  if(request.engine==='eleven' && request.transport==='eleven-dialogue-ws'){
   const blob=await elevenTurboSpeech(request,this.currentKey('eleven'),signal);
   try{this.onSpend?.('eleven');}catch{}
   return blob;
  }
  const model=request.body?.model_id,body={...request.body};
  for(const field of this.refused.get(model)||[])delete body[field];
  let response=await this.post(request,body,signal);
  // Several keys: a key that is refused (401/403), out of credit (402) or rate-limited (429) gives way to the next one.
  const count=MULTI_KEY.has(request.engine)?this.keyPool(request.engine)?.count||0:0;let tried=1,exhausted=false;
  while(!response.ok&&count>1&&KEY_SWITCH.has(response.status)){if(!this.nextKey(request.engine)){exhausted=true;break;}await response.body?.cancel?.().catch(()=>{});tried++;response=await this.post(request,body,signal);}
  // Keys refused earlier while the page is open are not tried again in the same go: say that every key is used up.
  if(!response.ok&&(tried>1||exhausted)){const error=await httpError(request.engine,response,'',this.keys.get(request.engine).split('\n'),viaRelay(request.engine,request.url));error.message+=tried>=count?'（'+count+' 个密钥都试过了）':'（'+count+' 个密钥这次都被拒过了，下次会全部重新试）';throw error;}
  if(!response.ok){
   const error=await httpError(request.engine,response,'',this.keys.get(request.engine).split('\n'),viaRelay(request.engine,request.url));
   const field=error.refusedField;
   if(request.engine!=='eleven'||response.status!==400||!field||!Object.hasOwn(body,field)||field==='text'||field==='model_id')throw error;
   if(!this.refused.has(model))this.refused.set(model,new Set());
   this.refused.get(model).add(field);
   delete body[field];
   response=await this.post(request,body,signal);
   if(!response.ok)throw await httpError(request.engine,response,'',this.keys.get(request.engine).split('\n'),viaRelay(request.engine,request.url));
  }
  // A new audio was paid for: the balance shown on the engine card is out of date.
  try{this.onSpend?.(request.engine);}catch{}
  // A tavern without a proxy (an app tavern) answers /proxy/ with its own page.
  if(request.engine==='doubao'&&proxyAddress(request.url)&&/text\/html/i.test(response.headers.get('Content-Type')||'')){await response.body?.cancel?.().catch(()=>{});throw Error(DOUBAO_PROXY_PAGE);}
  if(request.engine==='doubao'){try{return audioBlob(doubaoAudio(await limitedBytes(response)),request);}catch(error){for(const key of (this.keys.get('doubao')||'').split('\n').filter(Boolean))error.message=error.message.split(key).join('***');throw error;}}
  if(request.engine==='mimo')return decodeMimo(response,request);
  if(request.engine==='mini')return decodeMini(response,request,this.fetcher,signal);if(response.headers.get('Content-Type')?.includes('json'))throw Error(names[request.engine]+' 未返回音频');const bytes=await limitedBytes(response);return audioBlob(await unpacked(bytes)||bytes,request);}
 /**
  * 自己的接口: the request as the templates say, the key (optional) put in now. A service that does not let web pages
  * ask it (no CORS) is asked again through the tavern's own proxy (this.proxy, set by the backend), and there at once
  * from then on.
  */
 async speakCustom(request,signal){
  // One at a time: a model is switched for this line and must not be switched again by another before it is said.
  const turn=(this.customTurn||Promise.resolve()).catch(()=>{}).then(()=>this.speakCustomNow(request,signal));
  this.customTurn=turn;return turn;
 }
 /** Checks a tavern proxy response for login redirect/page, disabled proxy, or tavern without /proxy/. */
 async checkCustomProxyResponse(r){
  if(isTavernLoginResponse(r))throw Object.assign(Error('酒馆转发返回了登录页面，可能是酒馆登录失效或转发接口受限；请先重新登录酒馆后再试'),{code:'TAVERN_AUTH',status:r.status});
  const said=await r.clone().text().catch(()=>'');
  if(/CORS proxy is disabled/i.test(said))throw Error('自己的接口不让网页直接访问：在酒馆的 config.yaml 里把 enableCorsProxy 改成 true 再重启酒馆');
  if(noTavernProxy(said))throw Object.assign(Error(CUSTOM_NO_PROXY),{code:'TAVERN_PROXY'});
  return r;
 }
 async speakCustomNow(request,signal){
  const setId=request.config||CUSTOM_DEFAULT,key=this.customKey(setId),keyOrigin=this.customKeyOrigin(setId);
  const audio=request.refFile?this.references.get(request.refFile):'';
  if(request.refFile&&!audio)throw Error('参考音频读不出来了：在引擎 App「自己的接口」的音色里重新上传一段');
  const uploaded=audio&&request.answer==='gradio'?await this.gradioUpload(request,audio,signal):'';
  // {{id}}: a line that got no answer last time goes again with the same one, so a service that keeps them
  // (Idempotency-Key) answers with what it made instead of making and charging it twice. An answered line gets a new one.
  const which=JSON.stringify([request.url,request.headers,request.body??null]),id=this.unsettled.get(which)||crypto.randomUUID();
  const {url,init}=customInit(request,key,{audio,uploaded,id,keyOrigin});
  // Links and later steps are read with the same headers, less the head of a body they do not have.
  const asked=Object.fromEntries(Object.entries(init.headers).filter(([h])=>h.toLowerCase()!=='content-type'));
  const passed=r=>this.checkCustomProxyResponse(r);
  const tavern=async(target,how)=>{
   // The tavern's proxy passes JSON on and nothing else.
   if(how.body&&typeof how.body!=='string')throw Error('连不上自己的接口。这种接口收表单或文件，酒馆的转发传不了：服务开着吗？地址和端口对吗？它要自己允许跨域');
   const relayed=await this.tavern(target,how,signal).catch(error=>{if(error?.login||signal?.aborted)throw error;return null;});if(!relayed)throw Error('连不上自己的接口：地址不对、服务没开，或者它不让网页直接访问（可以在酒馆的 config.yaml 里把 enableCorsProxy 改成 true 再重启酒馆）');
   return passed(relayed);};
  // A service only the tavern's proxy reaches is asked there at once from then on (while the page is open).
  // Manual /proxy/ URLs never double-wrap through this.tavern and apply the same Basic Auth & proxy response checks.
  const send=async(target,how=init)=>{
   const manualProxy=!!proxyAddress(target);
   if(manualProxy){
    if(hasAuthorizationHeader(how?.headers)&&await(this.behindLogin??=tavernLogin(this.fetcher,this.page)))throw Object.assign(Error(KEY_BEHIND_LOGIN),{login:true});
    let r;try{r=await fetchWithPolicy(this.fetcher,target,how,signal);}catch(error){if(signal?.aborted)throw error;throw Error('连不上酒馆的转发：'+error.message);}
    return passed(r);
   }
   const at=upstreamOriginOf(target);if(this.proxy&&at&&this.customVia.has(at))return tavern(target,how);
   let r;try{r=await fetchWithPolicy(this.fetcher,target,how,signal);}catch(error){if(signal?.aborted||!this.proxy||!/无法连接/.test(error.message))throw error;const relayed=await tavern(target,how);if(at)this.customVia.add(at);return relayed;}
   return r;};
  // 换模型: only when this voice's model is not the one loaded last.
  const loaded=(request.before||[]).join('\n');
  if(loaded&&this.customLoaded!==loaded){this.customLoaded='';for(const step of request.before){const {url:target,init:get}=customInit({...request,url:step,method:'GET',body:undefined},key,{id,keyOrigin});const r=await send(target,get).catch(e=>{throw Error('换模型失败：'+e.message);});
   if(!r.ok){const said=serviceSaid(await r.text().catch(()=>''),key?[key]:[]).slice(0,160);throw Error('换模型失败（HTTP '+r.status+'）'+(said?'：'+said:'')+'：检查音色里模型的路径');}await r.body?.cancel?.().catch(()=>{});}this.customLoaded=loaded;}
  let answered=false;
  try{
   let response=await send(url);
   // Given up on by the service while it was still being made (504): with an id it is asked again after a pause, and a
   // service that keeps ids answers with what it made.
   for(const wait of this.retryWaits||[5000,10000,20000,40000]){if(response.status!==504||!usesId(request))break;await response.body?.cancel?.().catch(()=>{});await pause(wait,signal);response=await send(url);}
   if(response.status===504&&usesId(request)){await response.body?.cancel?.().catch(()=>{});throw Error('自己的接口那边排队太久：等了好几分钟还没做好，这句先跳过。过一会儿再播，会用同一个编号去要，不用重做');}
   answered=true;
   // A signed download URL can point at a separate media host. Service credentials belong to the API origin only.
   const reqOrigin = customUpstreamOrigin(url);
   const load = link => {
    const linkOrigin = customUpstreamOrigin(link);
    return send(link, {method: 'GET', headers: reqOrigin && linkOrigin && linkOrigin === reqOrigin ? asked : {}});
   };
   const blob=await readCustomAnswer(response,request,{read:limitedBytes,load,wave:wavePCM,secrets:key?[key]:[]});
   this.unsettled.delete(which);
   try{this.onSpend?.('custom',setId);}catch{}
   return blob;
  }catch(error){
   if(request.answer==='gradio')this.gradioFiles?.clear();
   // No answer, or not the end of one (cut off, stopped, still being made): the same id next time.
   this.unsettled.delete(which);if(!answered){this.unsettled.set(which,id);if(this.unsettled.size>100)this.unsettled.delete(this.unsettled.keys().next().value);}
   throw error;
  }
 }
 /**
  * The tavern's proxy, for 自己的接口. A key sent as Authorization through a tavern behind a password login takes the
  * login's place, and the browser asks for the tavern's password again and again: such a request is not sent.
  */
 async tavern(url,init,signal){if(hasAuthorizationHeader(init?.headers)&&await(this.behindLogin??=tavernLogin(this.fetcher,this.page)))throw Object.assign(Error(KEY_BEHIND_LOGIN),{login:true});return this.proxy(url,init,signal);}
 /** How a service is asked while it is being set up (core/custom-detect.js): quickly, with the configured auth header if authorized. */
 customTools(set,headerTemplate=''){
  const key=this.customKey(set),keyOrigin=this.customKeyOrigin(set);
  const authFor=target=>{
   if(!key)return {};
   const auth=checkCustomKeyAuthorization({keyOrigin},target,true);
   if(!auth.ok){
    if(auth.code==='KEY_ORIGIN_INVALID')throw Object.assign(Error(auth.message),{code:auth.code});
    return {};
   }
   return customAuthHeaders(headerTemplate,key);
  };
  return {direct:(url,init={})=>this.fetcher(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(init.mode?2500:6000),...init,...(init.mode?{}:{headers:{...authFor(url),...init.headers}})}),
   proxy:this.proxy?(url,init={})=>this.tavern(url,{method:'GET',...init,headers:{...authFor(url),...init.headers}},AbortSignal.timeout(8000)):null};}
 /** A Gradio app takes a reference audio by where it keeps it: uploaded once a page, asked again after anything failed. */
 async gradioUpload(request,audio,signal){
  const root=gradioRoot(request.url),slot=root+'|'+request.refFile;this.gradioFiles??=new Map();
  if(this.gradioFiles.has(slot))return this.gradioFiles.get(slot);
  const form=new FormData();form.append('files',referenceFile(audio));
  const r=await fetchWithPolicy(this.fetcher,root+'/upload',{method:'POST',body:form},signal).catch(()=>{throw Error('参考音频传不上去：连不上 Gradio 的上传地址，它要能被网页直接访问（这一步酒馆转发不了）');});
  if(!r.ok)throw Error(`参考音频传不上去（HTTP ${r.status}）：${serviceSaid(await r.text().catch(()=>''))}`);
  const path=(await r.json().catch(()=>[]))?.[0];if(typeof path!=='string'||!path)throw Error('参考音频传上去了，但 Gradio 没说放在哪');
  this.gradioFiles.set(slot,path);return path;
 }
 /** 自己的接口's voices: the ones added by hand, and (音色列表地址) the ones the service lists. */
 async customVoiceList(connection,search='',page=0,token='',kind='voice'){
  const models=kind==='model',set=customSetOf(connection,connection?.model);
  const params={...P.defaults('custom'),...customParams(connection,set)};
  const local=models ? String(params.modelChoices||'').split(/[,\s]+/).filter(Boolean).map(id=>({id,name:id}))
    : customVoices({params});
  const address=models?params.modelUrl:params.listUrl;
  const label=models?'模型列表':'音色列表';
  let result={voices:[],more:false,token:''},note='',failed=false,remoteSearch=false;
  if(address){
    try {
      const options=catalogOptions(models?params.modelCatalog:params.voiceCatalog);
      const query=new URLSearchParams();
      if(options.search && search){query.set(options.search,search);remoteSearch=true;}
      if(options.cursor && token)query.set(options.cursor,token);
      if(options.page)query.set(options.page,String(page+1));
      const suffix=query.size?(address.includes('?')?'&':'?')+query:'';
      const baseOrigin=customUpstreamOrigin(params.url);
      const targetOrigin=customUpstreamOrigin(address+suffix);
      // Never forward API credentials unless both main and catalog URLs resolve to the same valid HTTP(S) origin.
      const sameOrigin=Boolean(baseOrigin && targetOrigin && baseOrigin===targetOrigin);
      const headers=sameOrigin ? String(params.headers||'').split('\n').filter(line=>!/\{\{\s*model\??\s*\}\}/i.test(line)).join('\n') : '';
      const key=sameOrigin ? this.customKey(set) : '';
      const keyOrigin=sameOrigin ? this.customKeyOrigin(set,params) : '';
      const {url,init}=customInit({url:address+suffix,method:'GET',headers},key,{keyOrigin});
      const manualProxy=!!proxyAddress(url);
      let response=null;
      if(manualProxy){
        if(hasAuthorizationHeader(init.headers)&&await(this.behindLogin??=tavernLogin(this.fetcher,this.page)))throw Object.assign(Error(KEY_BEHIND_LOGIN),{login:true});
        response=await fetchWithPolicy(this.fetcher,url,init).catch(()=>null);
        if(!response)throw Error(label+'地址连不上');
        try{await this.checkCustomProxyResponse(response);}catch(err){if(err?.code==='TAVERN_PROXY')throw Error(label+'地址连不上：当前酒馆没有可用的转发功能');throw err;}
      }else{
        const at=upstreamOriginOf(url);
        const viaTavern=async()=>{
          const relayed=await this.tavern(url,init);
          try{await this.checkCustomProxyResponse(relayed);}catch(err){if(err?.code==='TAVERN_PROXY')throw Error(label+'地址连不上：当前酒馆没有可用的转发功能');throw err;}
          return relayed;
        };
        if(this.proxy && at && this.customVia.has(at)){
          response=await viaTavern().catch(err=>{if(err?.login||err?.code==='TAVERN_AUTH'||/enableCorsProxy|没有可用的转发功能/.test(err?.message||''))throw err;return null;});
        }else{
          response=await fetchWithPolicy(this.fetcher,url,init).catch(()=>null);
          if(!response && this.proxy){
            response=await viaTavern().catch(err=>{if(err?.login||err?.code==='TAVERN_AUTH'||/enableCorsProxy|没有可用的转发功能/.test(err?.message||''))throw err;return null;});
            if(response && at)this.customVia.add(at);
          }
        }
      }
      if(!response)throw Error(label+'地址连不上');
      if(!response.ok){
        const said=serviceSaid(await response.text().catch(()=>''),key?[key]:[]);
        throw Error([401,403].includes(response.status)?'目录访问被拒绝，请检查密钥和读取权限（HTTP '+response.status+'）'+(said?'：'+said:''):'读取目录失败（HTTP '+response.status+'）'+(said?'：'+said:''));
      }
      let json;
      try {json=await response.json();} catch {throw Error('目录返回的内容不是 JSON');}
      result=catalogPage(json,models?'':params.listPath,options,{token});
    } catch(error){note=error.message;failed=true;}
  }else if(!local.length){note=models?'服务没有配置模型目录，可以手填模型 ID':'还没有音色：可以手填音色 ID，或在自己的接口里配置音色列表地址';}
  const all=new Map();
  const q=search.trim().toLowerCase();
  const matches=row=>!q || [row.id,row.name,row.info].join(' ').toLowerCase().includes(q);
  if(models){
    for(const row of result.voices)if(remoteSearch || matches(row))all.set(row.id,row);
    for(const row of page?[]:local)if(matches(row) && !all.has(row.id))all.set(row.id,row);
  }else{
    for(const row of page?[]:local)if(matches(row))all.set(row.id,row);
    for(const row of result.voices)if((remoteSearch || matches(row)) && !all.has(row.id))all.set(row.id,row);
  }
  const voices=[...all.values()];
  return {...result,voices,...(failed?{error:note}:{}),note:note||(!voices.length?'没有找到匹配项':models?'':`自己添加的 ${local.length} 个，服务列出的 ${result.voices.length} 个`)};
 }
 /** ElevenLabs 音效 (text to sound effects): an English description to an MP3. seconds 0: ElevenLabs picks; loop: an ambience that loops seamlessly. */
 async soundEffect(options,signal=new AbortController().signal){return (await this.soundEffectTake(options,signal)).blob;}
 /**
  * One take of an effect, and what it cost (the character-cost header, when ElevenLabs lets the page read it; else null).
  * model: eleven_text_to_sound_v3 unless said (v2 goes on 2027-03-01); influence: how closely it follows the prompt (0–1);
  * format: an output_format (mp3_44100_192 needs Creator, wav_48000 Pro).
  */
 async soundEffectTake({text,seconds=0,loop=false,influence=.3,model='eleven_text_to_sound_v3',format='mp3_44100_128'},signal=new AbortController().signal){
  const weight=Number(influence);
  const body={text:String(text||'').slice(0,450),model_id:String(model||'eleven_text_to_sound_v3'),prompt_influence:Number.isFinite(weight)?Math.min(1,Math.max(0,weight)):.3,...(seconds?{duration_seconds:Math.min(30,Math.max(.5,Number(seconds)))}:{}),...(loop?{loop:true}:{})};
  if(!body.text.trim())throw Error('音效描述是空的');
  const url=P.elevenBase(this.elevenConnection?.() || {})+'/v1/sound-generation?output_format='+encodeURIComponent(String(format||'mp3_44100_128')),send=()=>this.fetch(url,{method:'POST',headers:{...this.headers('eleven'),'Content-Type':'application/json'},body:JSON.stringify(body)},signal);
  let response=await send();const count=this.keyPool('eleven')?.count||0;
  for(let tried=1;!response.ok&&count>1&&tried<count&&KEY_SWITCH.has(response.status);tried++){if(!this.nextKey('eleven'))break;await response.body?.cancel?.().catch(()=>{});response=await send();}
  if(!response.ok)throw await httpError('eleven',response,'音效生成失败',[this.currentKey('eleven')]);
  try{this.onSpend?.('eleven');}catch{}
  const cost=Number(response.headers?.get?.('character-cost'));
  const bytes=await limitedBytes(response);if(!bytes.length)throw Error('ElevenLabs 没有返回声音');
  return {blob:new Blob([bytes],{type:/^wav_/.test(String(format))?'audio/wav':/^opus_/.test(String(format))?'audio/ogg':'audio/mpeg'}),cost:Number.isFinite(cost)&&cost>=0?cost:null};}
 post(request,body,signal){if(request.engine==='doubao'){const key=this.currentKey('doubao');if(!key)throw Error('请先填写豆包语音的 API Key');const headers=request.v3?{'Content-Type':'application/json','X-Api-Key':key,'X-Request-Id':crypto.randomUUID()}:{'Content-Type':'application/json','X-Api-Resource-Id':request.resourceId,'X-Api-Request-Id':crypto.randomUUID(),...(request.appId?{'X-Api-App-Id':request.appId,'X-Api-Access-Key':key}:{'X-Api-Key':key})};return this.fetch(request.url,{method:'POST',headers,body:JSON.stringify(body)},signal).catch(error=>{if(!/无法连接/.test(error.message)||proxyAddress(request.url))throw error;throw Error(/^https?:\/\/(?:openspeech\.bytedance\.com|voice\.cn-beijing\.volces\.com)\//i.test(request.url)?DOUBAO_DIRECT_NOTE:DOUBAO_RELAY_NOTE);});}
 const init={method:'POST',headers:{...this.headers(request.engine),'Content-Type':'application/json',...request.headers},body:JSON.stringify(body)};return request.viaTavern?this.viaTavern(request.url,init,signal):this.fetch(request.url,init,signal);}
 /** Fish's own /v1/tts lets no web page call it: asked through the tavern's proxy, which must be switched on. */
 async viaTavern(url,init,signal){if(!this.proxy)throw Error(FISH_PROXY_NOTE);const r=await this.proxy(url,init,signal).catch(error=>{if(signal?.aborted)throw error;throw Error('连不上酒馆的转发。'+FISH_PROXY_NOTE);});
  if(r.redirected||r.status===401&&/text\/html/i.test(r.headers?.get('content-type')||''))throw Object.assign(Error('酒馆转发返回了登录页面，可能是云酒馆登录失效或转发接口限制；这不是音色不存在。请先重新登录酒馆，仍失败时查看日志中的酒馆转发请求'),{code:'TAVERN_AUTH',status:r.status});
  // TauriTavern is asked all the same: once it has a /proxy/ of its own, drama-3 works there without an update.
  const none=Object.assign(Error(tauriTavern()?FISH_TAURI_NOTE:FISH_PROXY_PAGE),{code:'TAVERN_PROXY'});
  if(!r.ok){const said=await r.clone().text().catch(()=>'');if(/CORS proxy is disabled/i.test(said))throw Error(FISH_PROXY_NOTE);if(tauriTavern()&&/Unsupported endpoint/i.test(said))throw none;}
  // A tavern without the proxy (an app's tavern) answers its own page or script instead: words, not a sound (JSON is
  // Fish's own answer, said as such further on).
  if(r.ok&&!/json/i.test(r.headers?.get('content-type')||'')&&audioKind(new Uint8Array(await r.clone().arrayBuffer().catch(()=>new ArrayBuffer(0))).subarray(0,64))==='text')throw none;
  return r;}
 /** Shared discovery entry: official catalog when it exists, otherwise verified presets.
  * In-memory caching avoids repeated requests; failure never destroys the last useful list. */
 async voiceModels(engine, connection = {}, refresh = false) {
  if(!['fish','mini','eleven','mimo','doubao'].includes(engine)) throw Error('引擎不支持模型发现');
  const fallback=P.catalogs[engine].models;
  const saved=connection.model||'';
  const cached=this.modelCache.get(engine);
  if(!refresh && cached && Date.now()-cached.at<30*60*1000)
    return {...cached, models:mergeVoiceModels(engine,fallback,cached.models,saved)};
  if(engine!=='fish' && engine!=='eleven')
    return {models:mergeVoiceModels(engine,fallback,[],saved),source:'preset',note:'服务暂无已适配的模型目录接口，可手动填写新模型 ID'};
  try {
   const base=engine==='eleven'?P.elevenBase(connection):P.fishBase(connection);
   if(engine==='fish' && P.fishOpenAI(connection))
     throw Error('OpenAI 格式中转不提供 Fish 官方模型目录');
   const url=base+(engine==='eleven'?'/v1/models':'/compat/v1/models');
   const headers=engine==='eleven'?this.headers('eleven'):{};
   const response=await this.fetch(url,{headers});
   if(!response.ok)throw Error('HTTP '+response.status);
   const models=parseVoiceModels(engine,await response.json());
   if(!models.length)throw Error('未返回可识别的语音模型');
   const entry={models,source:'official',at:Date.now(),note:''};
   this.modelCache.set(engine,entry);
   return {...entry,models:mergeVoiceModels(engine,fallback,models,saved)};
  } catch(error) {
   const previous=cached?.models||[];
   return {models:mergeVoiceModels(engine,fallback,previous,saved),source:cached?'cache':'preset',note:'模型目录读取失败：'+error.message};
  }
 }
 /** The models Fish's compat endpoint serves (no key needed), read once a page and again after half an hour; true when what goes where changed. */
 fishCatalog(){const now=Date.now();if(this.catalogRead&&now-this.catalogAt<30*60*1000)return this.catalogRead;this.catalogAt=now;
  return this.catalogRead=fetchWithPolicy(this.fetcher,FISH_API+'/compat/v1/models',{}).then(async r=>{if(!r.ok)throw Error('HTTP '+r.status);const json=await r.json();return setFishCompat((json?.data||[]).map(m=>m?.id).filter(id=>typeof id==='string'));}).catch(()=>{this.catalogRead=null;return false;});}
 /** What a voice list says about a voice besides its name (description, tags, gender and age, languages), for picking one. */
 static voiceInfo(engine,v){const list=x=>Array.isArray(x)?x.filter(y=>typeof y==='string'):[];const parts=engine==='fish'?[v.description,list(v.tags).join(' '),list(v.languages).join('/')]:engine==='mini'?[Array.isArray(v.description)?list(v.description).join('；'):v.description]:[Object.values(v.labels&&typeof v.labels==='object'?v.labels:{}).filter(x=>typeof x==='string').join(' '),v.description];return parts.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().replace(/\s+/g,' ')).join(' · ').slice(0,240);}
 async voices(engine,c,{search='',page=0,token='',kind='voice'}={}){
  if(engine==='doubao'){const q=search.trim().toLowerCase(),saved=(c.params.voices||[]).filter(v=>v.id?.trim()).map(v=>({id:v.id.trim(),name:v.name.trim()||v.id.trim()})),presets=isDoubaoV3(c.model)?DOUBAO_V3_VOICES:c.model==='seed-tts-2.0'?DOUBAO_VOICES:[],all=[...saved,...presets].filter((v,i,rows)=>rows.findIndex(x=>x.id===v.id)===i);return {voices:all.filter(v=>!q||(v.id+' '+v.name).toLowerCase().includes(q)),more:false,token:'',note:isDoubaoV3(c.model)?'豆包 3.0 预置与本地音色列表（3.0 仅支持 3.0 专属音色或 3.0 复刻音色）；可直接粘贴控制台的音色 ID':'本地音色列表；可直接粘贴控制台的音色 ID，这里不校验密钥或音色授权'};}
  if(engine==='custom')return this.customVoiceList(c,search,page,token,kind);
  if(engine==='fish'&&P.fishOpenAI(c))throw Error('这个中转（OpenAI 格式）没有音色列表：在角色的「音色」里直接填 Fish 的音色 ID（fish.audio 网站上音色页面地址里那串字母数字）');
  if(engine==='mimo'){const mode=P.mimoMode(c.model),q=search.trim().toLowerCase();const all=mode==='preset'?P.vocab.MIMO_VOICES.map(([id,name])=>({id,name})):mode==='clone'?c.params.samples.filter(x=>String(x.name).trim()).map(x=>({id:String(x.name).trim(),name:String(x.name).trim()+' · 克隆样本'})):[];
   return {voices:q?all.filter(v=>v.name.toLowerCase().includes(q)):all,more:false,token:'',note:mode==='design'?'音色设计模型没有音色列表：在「音色」一栏写音色描述':mode==='clone'?'克隆样本在 MiMo 引擎里上传':'MiMo 内置音色'};}
  const headers=this.headers(engine);let url,init={headers};if(engine==='fish'){url=new URL(P.fishBase(c)+'/model');url.searchParams.set('page_size','50');url.searchParams.set('page_number',String(page+1));if(search)url.searchParams.set('title',search);}else if(engine==='mini'){url=miniBase(c)+'/v1/get_voice';init={method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({voice_type:'all'})};}else{url=new URL(P.elevenBase(c)+'/v2/voices');url.searchParams.set('page_size','100');if(search)url.searchParams.set('search',search);if(token)url.searchParams.set('next_page_token',token);}
 const response=await this.fetch(String(url),init);if(!response.ok)throw await httpError(engine,response,'音色读取失败',[this.currentKey(engine)],viaRelay(engine,String(url)));const data=await response.json();if(engine==='mini')checkMini(data);const source=engine==='fish'?data.items:engine==='mini'?[...(data.system_voice||[]),...(data.voice_cloning||[]),...(data.voice_generation||[])]:data.voices;if(!Array.isArray(source))throw Error('音色列表格式不符');return {voices:source.map(v=>({id:v._id||v.voice_id,name:v.title||v.voice_name||v.name||v.voice_id,info:Providers.voiceInfo(engine,v),likes:Number(v.like_count)||0})).filter(v=>typeof v.id==='string'),more:engine==='fish'?source.length===50:!!data.has_more,token:data.next_page_token||'',note:engine==='fish'?'已读取公开音色；此结果不能确认密钥有效':'音色列表已读取'};}
 /**
  * Universal declarative balance/quota/usage query for 自己的接口 (balanceUrl + balanceCatalog).
  * Enforces same-origin & bound keyOrigin checks (including through /proxy/) and never affects synthesis.
  */
 async customBalance(connection={}){
  const set=customSetOf(connection,connection?.model);
  const params={...P.defaults('custom'),...customParams(connection,set)};
  const address=String(params.balanceUrl||'').trim();
  const spec=parseBalanceCatalog(params.balanceCatalog);
  if(!address||!spec)return {engine:'custom',setId:set,kind:'unsupported',note:'当前接口不支持余额查询'};
  const baseOrigin=customUpstreamOrigin(params.url);
  const targetOrigin=customUpstreamOrigin(address);
  if(!baseOrigin||!targetOrigin||baseOrigin!==targetOrigin)throw Error('余额查询地址与主接口域名不一致或格式不安全，为保护密钥未发送请求');
  const key=this.customKey(set),keyOrigin=this.customKeyOrigin(set,params);
  const headers=String(params.headers||'').split('\n').filter(line=>!/\{\{\s*model\??\s*\}\}/i.test(line)).join('\n');
  const {url,init}=customInit({url:address,method:'GET',headers},key,{keyOrigin});
  const manualProxy=!!proxyAddress(url);
  let response=null;
  if(manualProxy){
   if(hasAuthorizationHeader(init.headers)&&await(this.behindLogin??=tavernLogin(this.fetcher,this.page)))throw Object.assign(Error(KEY_BEHIND_LOGIN),{login:true});
   response=await fetchWithPolicy(this.fetcher,url,init).catch(()=>null);
   if(!response)throw Error('余额查询地址连不上');
   try{await this.checkCustomProxyResponse(response);}catch(err){if(err?.code==='TAVERN_PROXY')throw Error('余额查询地址连不上：当前酒馆没有可用的转发功能');throw err;}
  }else{
   const at=upstreamOriginOf(url);
   const viaTavern=async()=>{
    const relayed=await this.tavern(url,init);
    try{await this.checkCustomProxyResponse(relayed);}catch(err){if(err?.code==='TAVERN_PROXY')throw Error('余额查询地址连不上：当前酒馆没有可用的转发功能');throw err;}
    return relayed;
   };
   if(this.proxy&&at&&this.customVia.has(at)){
    response=await viaTavern().catch(err=>{if(err?.login||err?.code==='TAVERN_AUTH'||/enableCorsProxy|没有可用的转发功能/.test(err?.message||''))throw err;return null;});
   }else{
    response=await fetchWithPolicy(this.fetcher,url,init).catch(()=>null);
    if(!response&&this.proxy){
     response=await viaTavern().catch(err=>{if(err?.login||err?.code==='TAVERN_AUTH'||/enableCorsProxy|没有可用的转发功能/.test(err?.message||''))throw err;return null;});
     if(response&&at)this.customVia.add(at);
    }
   }
  }
  if(!response)throw Error('余额查询地址连不上');
  if(!response.ok){
   const said=serviceSaid(await response.text().catch(()=>''),key?[key]:[]);
   throw Error([401,403].includes(response.status)?'余额查询被拒绝，请检查密钥或查询权限（HTTP '+response.status+'）'+(said?'：'+said:''):'余额读取失败（HTTP '+response.status+'）'+(said?'：'+said:''));
  }
  let json;
  try{json=await response.json();}catch{throw Error('余额接口返回的内容不是 JSON');}
  return {...readCustomBalance(json,spec),setId:set};
 }
 /**
  * What is left on a account. ElevenLabs: {kind:'characters', used, limit, left, resetAt, tier, status} from
  * /v1/user/subscription (credits of the current period). Fish: {kind:'credit', credit, free} from /wallet/self/api-credit.
  * Custom: declarative balanceUrl + balanceCatalog (balance / quota / usage / unsupported).
  */
 async balance(engine,c={}){
  if(engine==='custom')return this.customBalance(c);
  if(!['eleven','fish'].includes(engine))throw Error('这家引擎没有提供余额查询');
  const headers=this.headers(engine),key=this.currentKey(engine);
  if(engine==='eleven'){
   const response=await this.fetch(P.elevenBase(c)+'/v1/user/subscription',{headers});
   if(!response.ok)throw await httpError(engine,response,'额度读取失败',[key]);
   const d=await response.json(),used=Number(d.character_count)||0,limit=Number(d.character_limit)||0;
   return {engine,kind:'characters',used,limit,left:Math.max(0,limit-used),resetAt:Number(d.next_character_count_reset_unix)>0?Number(d.next_character_count_reset_unix)*1000:null,tier:String(d.tier||''),status:String(d.status||'')};
  }
  if(engine==='fish'){
   if(P.fishOpenAI(c))throw Error('这个中转不提供余额查询，额度以中转网站上显示的为准');
   const response=await this.fetch(P.fishBase(c)+'/wallet/self/api-credit?check_free_credit=true',{headers});
   if(!response.ok)throw await httpError(engine,response,'余额读取失败',[key],viaRelay(engine,P.fishBase(c)+'/'));
   const d=await response.json(),credit=Number(d.credit);
   if(!Number.isFinite(credit))throw Error('Fish Audio 返回的余额格式不符');
   return {engine,kind:'credit',credit,free:d.has_free_credit===true};
  }
 }
 /**
  * Checks a Fish relay (or Fish itself): the speech path with an empty request (400/422 means it is there and read the
  * request) and the voice list. status 0: no answer at all (wrong address, no CORS, http from an https page).
  */
 async probeFish(c){
  const base=P.fishBase(c),headers=this.headers('fish'),status=async(url,init)=>{try{const r=await this.fetch(url,init);return {status:r.status,ok:r.ok};}catch{return {status:0,ok:false};}};
  const post=path=>status(path.startsWith('http')?path:base+path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'}),there=r=>r.status!==0&&r.status!==404;
  const compat=await post('/compat/v1/audio/speech'),relay=base!==P.fishBase({});
  // A relay without Fish's path may speak OpenAI's: /v1/audio/speech.
  const openai=relay&&!there(compat)?await post(P.openaiSpeech(base)):{status:0,ok:false};
  const detected=there(compat)?'fish':there(openai)?'openai':'';
  const voices=detected==='openai'?{status:0,ok:false}:await status(base+'/model?page_size=1',{headers});
  return {relay,base,openaiUrl:P.openaiSpeech(base),api:P.fishOpenAI(c)?'openai':'fish',detected,speech:detected==='openai'?openai:compat,compat,openai,voices};
 }
 clear(){this.keys.clear();this.customKeys.clear();this.customKeyOrigins.clear();this.references.clear();this.refused.clear();this.pools.clear();this.modelCache.clear();}
}

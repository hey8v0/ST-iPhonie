// Voice engines, NovelAI for drawing, and llm: the phone's own text model (an OpenAI-compatible API).
import {connectionLost, IDB_TX_TIMEOUT_MS, withIdbTimeout} from './idb.js';
export const KEY_ENGINES=Object.freeze(['fish','mini','eleven','mimo','doubao','custom','nai','llm','gpt','embed','brave','stepfun','lyria','replicate','companion']);
const engines=KEY_ENGINES;
// Keys copied from web pages and chat apps often carry invisible characters (zero-width spaces, line breaks), full-width
// letters typed with a Chinese input method, quotes, or a "Bearer " prefix. No key contains any of these, and a service
// answers such a key with 401 although the key itself is valid, so they are taken out before the key is kept or sent.
export function cleanKey(value){
 let key=String(value??'').normalize('NFKC').replace(/[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,'');
 key=key.trim().replace(/^bearer\s+/i,'').replace(/\s+/g,'').replace(/^["'`“”‘’「」]+|["'`“”‘’「」]+$/g,'');
 return key;
}
// Engines that take several keys, one per line: when one is refused or used up, the next one is used (core/providers.js).
export const MULTI_KEY=new Set(['fish','mini','eleven','mimo','doubao']);
function checkKey(key){if(key.length>4096)throw Error('密钥格式无效');if(/[^\x21-\x7E]/.test(key))throw Error('密钥里有不是英文字母、数字或符号的字，请回到官网重新复制一次');return key;}
// Text and image models keep one key per connection preset: lines of "<preset id><tab><key>". A key saved before presets
// (a line without a tab) belongs to the first preset, 'default'.
export function parseTextKeys(value){const out=new Map();for(const line of String(value??'').split('\n')){if(!line.trim())continue;const at=line.indexOf('\t'),id=at<0?'default':line.slice(0,at).trim(),key=checkKey(cleanKey(at<0?line:line.slice(at+1)));if(/^[\w-]{1,64}$/.test(id)&&key)out.set(id,key);}return out;}
export const joinTextKeys=map=>[...map].filter(([,key])=>key).map(([id,key])=>id+'\t'+key).join('\n');
export function validateKey(engine,value){if(!engines.includes(engine))throw Error('引擎无效');
 if(engine==='llm'||(['nai','gpt','custom','embed'].includes(engine)&&String(value??'').includes('\t')))return joinTextKeys(parseTextKeys(value));
 // Several keys come one per line (commas, semicolons and spaces also separate them); repeats are kept once, in order.
 if(MULTI_KEY.has(engine)){const keys=[...new Set(String(value??'').normalize('NFKC').split(/[\s,;，；、]+/).map(cleanKey).filter(part=>part&&!/^bearer$/i.test(part)))];if(keys.length>50)throw Error('最多填 50 个密钥');return keys.map(checkKey).join('\n');}
 return checkKey(cleanKey(value));}
/** The last characters of a key, to tell which key is saved without showing it. */
export const keyTail=key=>key&&key.length>=8?key.slice(-4):'';
/** Non-reversible short fingerprint of one key (for user-defined key notes without storing secrets). */
export function keyFingerprint(key){
 const s=String(key??'');if(!s)return '';
 let h1=0x811c9dc5,h2=0x9e3779b1;
 for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);h1=Math.imul(h1^c,0x01000193)>>>0;h2=Math.imul(h2^(c+i),0x85ebca6b)>>>0;}
 return h1.toString(36)+'_'+h2.toString(36);
}
export class LocalKeyStore{
 constructor(scope,storage=()=>globalThis.localStorage){this.prefix='sttts.keys.v1:'+encodeURIComponent(scope)+':';this.storage=storage;}
 load(){const result=new Map();let storage;try{storage=this.storage();for(const engine of engines){const value=storage.getItem(this.prefix+engine);if(value){try{const key=validateKey(engine,value);if(key)result.set(engine,key);}catch{}}}}catch{throw Error('浏览器无法读取已保存的密钥，请在引擎设置重新填写');}return result;}
 save(engine,value){const key=validateKey(engine,value);try{const storage=this.storage();if(key)storage.setItem(this.prefix+engine,key);else storage.removeItem(this.prefix+engine);}catch(error){throw Error(storageFailure(error));}return key;}
 /** Removes a key without checking it (moving keys elsewhere). */
 drop(engine){try{this.storage().removeItem(this.prefix+engine);}catch{}}
 async loadVaultMaterial(){return this._vaultMaterial||null;}
 async saveVaultMaterial(material){this._vaultMaterial=material||null;}
 async clearVaultMaterial(){this._vaultMaterial=null;}
 status(){let count=0;try{count=this.load().size;}catch{}return {mode:'local',fallback:false,canRetry:false,reason:'',failedEngines:[],count};}
}
/** Why the browser would not keep something: full, or site data not allowed (private window, blocked cookies). */
export function storageFailure(error){
 const full=error?.name==='QuotaExceededError'||/quota|full|space/i.test(String(error?.message||''));
 return full?'浏览器的网站存储满了，密钥没有存上：先在 设置 → 备份与恢复 备份一次，再清理这个酒馆地址的网站数据，或者删掉占地方的插件数据'
  :'浏览器不让保存密钥：可能是无痕窗口，或者禁用了这个网站的数据（Cookie 和网站数据）';
}
const KEY_DB='st-iphonie-keys',KEY_STORE='keys';
const DEFAULT_OPEN_RETRIES=Object.freeze([120,280]),DEFAULT_OPEN_TIMEOUT=2500;
const PERMANENT_OPEN_ERRORS=new Set(['SecurityError','NotAllowedError','Timeout','TimeoutError']);
const wait=ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);t.unref?.();});
/**
 * Keys in their own IndexedDB database (not in localStorage: its ~5 MB per address is shared with the tavern and every
 * other extension, and once another one fills it nothing can be saved). open() reads this account's keys into memory
 * and moves keys saved by older versions out of localStorage; load() and save() then work at once, and save() writes
 * in the background, in order. Without IndexedDB (or when it will not open) keys stay in localStorage as before.
 * A key that could not be written still works until the page is closed; onError says so.
 */
export class KeyStore{
 constructor(scope,{indexedDB=globalThis.indexedDB,storage=()=>globalThis.localStorage,onError=()=>{},retryDelays=DEFAULT_OPEN_RETRIES,openTimeout=DEFAULT_OPEN_TIMEOUT,txTimeout=IDB_TX_TIMEOUT_MS}={}){this.scope=String(scope);this.factory=indexedDB;this.legacy=new LocalKeyStore(scope,storage);this.onError=onError;this.retryDelays=Array.isArray(retryDelays)?retryDelays.filter(n=>Number.isFinite(n)&&n>=0):DEFAULT_OPEN_RETRIES;this.openTimeout=Number.isFinite(openTimeout)&&openTimeout>=0?openTimeout:DEFAULT_OPEN_TIMEOUT;this.txTimeout=Number.isFinite(txTimeout)&&txTimeout>=0?txTimeout:IDB_TX_TIMEOUT_MS;this.keys=new Map();this.failures=new Map();this.touched=new Set();this.db=null;this.opening=null;this.recovering=null;this.writing=Promise.resolve();this.fallback=false;this.fallbackReason='';this.closed=false;this.vaultMaterial=null;this.vaultLoaded=false;}
 open(){return this.opening??=this.#open();}
 status(){return {mode:this.fallback?'fallback':this.db?'indexedDB':'pending',fallback:this.fallback,canRetry:Boolean(this.factory?.open),reason:this.fallbackReason,failedEngines:[...this.failures.keys()],count:this.keys.size};}
 #connectOnce(version){
  return new Promise((resolve,reject)=>{
   if(!this.factory?.open){reject(Error('当前环境不支持浏览器数据库'));return;}
   let settled=false,timer=0,req;
   const finish=(fn,value)=>{if(settled)return false;settled=true;if(timer)clearTimeout(timer);fn(value);return true;};
   if(this.openTimeout>0){timer=setTimeout(()=>finish(reject,Object.assign(Error('打开密钥库超时'),{name:'Timeout'})),this.openTimeout);timer.unref?.();}
   try{req=version?this.factory.open(KEY_DB,version):this.factory.open(KEY_DB);}
   catch(error){finish(reject,error);return;}
   req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(KEY_STORE))req.result.createObjectStore(KEY_STORE,{keyPath:'id'});};
   req.onsuccess=()=>{if(settled||this.closed){try{req.result.close();}catch{}return;}finish(resolve,req.result);};
   req.onerror=()=>finish(reject,req.error||Error('无法打开密钥库'));
   req.onblocked=()=>finish(reject,Error('blocked'));
  });
 }
 async #open({silent=false}={}){
  if(this.closed)return this;
  if(!this.factory?.open)return this.#fallback(Error('当前环境不支持浏览器数据库'),{silent});
  const delays=this.retryDelays;
  let rows,lastError=null;
  // Mobile WebViews (e.g. TauriTavern after force-kill) may briefly reject or block IndexedDB while restarting its storage process.
  for(let attempt=0;attempt<=delays.length;attempt++){
   if(this.closed)return this;
   if(attempt>0){await wait(delays[attempt-1]);if(this.closed)return this;}
   try{
    this.db=await this.#connectOnce(0);
    if(this.closed){try{this.db.close();}catch{}this.db=null;return this;}
    if(!this.db.objectStoreNames.contains(KEY_STORE)){const next=this.db.version+1;this.db.close();this.db=null;this.db=await this.#connectOnce(next);}
    if(this.closed){try{this.db.close();}catch{}this.db=null;return this;}
    this.#watch(this.db);
    const openReadTimeout=this.openTimeout>0?Math.min(this.txTimeout||this.openTimeout,this.openTimeout):this.txTimeout;
    rows=await this.#run('readonly',store=>store.getAll(),openReadTimeout);
    lastError=null;
    break;
   }catch(error){
    try{this.db?.close();}catch{}
    this.db=null;
    lastError=error;
    if(PERMANENT_OPEN_ERRORS.has(error?.name)||error?.code==='STORAGE_TIMEOUT'||attempt===delays.length)break;
   }
  }
  if(lastError)return this.#fallback(lastError,{silent});
  this.fallback=false;this.fallbackReason='';
  for(const row of rows||[])if(row?.scope===this.scope&&engines.includes(row.engine)&&!this.touched.has(row.engine)){try{const key=validateKey(row.engine,row.key);if(key)this.keys.set(row.engine,key);}catch{}}
  let old=new Map(),pending=new Map();
  try { old=this.legacy.load(); pending=this.#pending(); }
  catch(error) { if(!silent)this.onError(error.message); }
  const moving=new Map([...old].filter(([engine])=>!this.keys.has(engine)&&!this.touched.has(engine)));
  // Explicit fallback writes (including a cleared key) are newer than the database copy.
  // Entries touched during fallback in this same session are flushed to IDB on recovery as well.
  for(const [engine,key] of pending){
   if(this.touched.has(engine))moving.set(engine,this.keys.get(engine)||'');
   else{moving.set(engine,key);if(key)this.keys.set(engine,key);else this.keys.delete(engine);}
  }
  for(const [engine,key] of moving)if(!this.touched.has(engine)){if(key)this.keys.set(engine,key);else this.keys.delete(engine);}
  if(old.size||pending.size){try{
    await this.#run('readwrite',store=>{for(const [engine,key] of moving){const id=this.scope+':'+engine;if(key)store.put({id,scope:this.scope,engine,key});else store.delete(id);}});
    for(const engine of old.keys())this.legacy.drop(engine);
    for(const [engine,key] of pending)this.#dropPending(engine,key);
    for(const engine of moving.keys())this.failures.delete(engine);
  }catch(error){if(!silent)this.onError('密钥还保留在备用存储里，下次打开会再尝试恢复。'+storageFailure(error));}}
  return this;
 }
 /** Re-attempts opening IndexedDB after a transient fallback, and retries flushing any keys whose write failed earlier. */
 recover(){
  if(this.recovering)return this.recovering;
  this.recovering=(async()=>{
   if(this.closed)return {recovered:false,...this.status()};
   if(!this.fallback&&this.db&&this.failures.size===0)return {recovered:false,...this.status()};
   if(!this.factory?.open)return {recovered:false,...this.status()};
   const hadFallback=this.fallback,hadFailures=this.failures.size>0;
   await Promise.resolve(this.opening).catch(()=>{});
   await this.writing.catch(()=>{});
   if(this.closed)return {recovered:false,...this.status()};
   if(this.fallback||!this.db){
    try{this.db?.close();}catch{}
    this.db=null;
    this.fallback=false;
    this.fallbackReason='';
    this.opening=this.#open({silent:true});
    await this.opening;
    if(!this.fallback&&!this.vaultMaterial)this.vaultLoaded=false;
   }
   let flushed=false;
   if(!this.fallback&&this.db&&this.failures.size>0){
    const retryEngines=[...this.failures.keys()];
    for(const engine of retryEngines){
     const key=this.keys.get(engine)||'',id=this.scope+':'+engine;
     let pending;try{pending=this.#pending().get(engine);}catch{}
     try{
      await this.#run('readwrite',store=>key?store.put({id,scope:this.scope,engine,key}):store.delete(id));
      this.legacy.drop(engine);if(pending!==undefined)this.#dropPending(engine,pending);
      this.failures.delete(engine);
      flushed=true;
     }catch(error){this.failures.set(engine,error);}
    }
   }
   const recovered=(hadFallback&&!this.fallback)||(hadFailures&&!this.fallback&&this.failures.size===0);
   return {recovered,...this.status()};
  })().finally(()=>{this.recovering=null;});
  return this.recovering;
 }
 #pending(){const out=new Map(),storage=this.legacy.storage();for(const engine of engines){const raw=storage.getItem(this.legacy.prefix+'pending:'+engine);if(raw!==null){const value=JSON.parse(raw);if(typeof value!=='string')throw Error('备用密钥记录损坏，请重新填写密钥');out.set(engine,validateKey(engine,value));}}return out;}
 #keepPending(engine,key){try{this.legacy.storage().setItem(this.legacy.prefix+'pending:'+engine,JSON.stringify(key));}catch(error){throw Error(storageFailure(error));}}
 #dropPending(engine,key){try{const storage=this.legacy.storage(),name=this.legacy.prefix+'pending:'+engine;if(storage.getItem(name)===JSON.stringify(key))storage.removeItem(name);}catch{}}
 #fallback(error,{silent=false}={}){
  this.fallback=true;
  this.fallbackReason=String(error?.message||error?.name||'');
  if(!silent)this.onError('密钥数据库暂时读不到，正在使用备用存储；数据库里的密钥没有被清空。'+this.fallbackReason);
  try{const old=this.legacy.load(),pending=this.#pending();for(const [engine,key] of new Map([...old,...pending]))if(!this.touched.has(engine)){if(key)this.keys.set(engine,key);else this.keys.delete(engine);}}
  catch(error){if(!silent)this.onError(error.message);}
  return this;
 }
 load(){return new Map(this.keys);}
 save(engine,value){
  if(this.fallback){const key=validateKey(engine,value);this.#keepPending(engine,key);this.touched.add(engine);if(key)this.keys.set(engine,key);else this.keys.delete(engine);this.failures.delete(engine);return key;}
  const key=validateKey(engine,value);if(key)this.keys.set(engine,key);else this.keys.delete(engine);
  this.touched.add(engine);
  const id=this.scope+':'+engine;
  // An old copy left in localStorage (a move that failed) is dropped too, so a cleared key cannot come back.
  this.writing=this.writing.then(()=>this.open()).then(async()=>{
    if(this.fallback){this.#keepPending(engine,key);this.failures.delete(engine);return;}
    let pending;try{pending=this.#pending().get(engine);}catch{/* The primary database does not depend on localStorage being readable. */}
    await this.#run('readwrite',store=>key?store.put({id,scope:this.scope,engine,key}):store.delete(id));
    this.legacy.drop(engine);if(pending!==undefined)this.#dropPending(engine,pending);this.failures.delete(engine);
  }).catch(error=>{
    this.failures.set(engine,error);
    let backedUp=false;
    if(error?.name!=='QuotaExceededError'){try{this.#keepPending(engine,key);backedUp=true;}catch{}}
    this.onError(backedUp?'密钥数据库暂时写不进去，已先暂存到备用存储，下次打开会自动恢复。'+storageFailure(error):'密钥这次能用，但没有存进浏览器，刷新以后要重新填。'+storageFailure(error));
  });
  return key;
 }
 /** Resolves when every save so far has been written. */
 async flush({strict=false,engines:wanted=engines}={}){await this.writing;if(strict){const engine=wanted.find(name=>this.failures.has(name));if(engine)throw Error(`密钥没有存上（${engine}）：`+storageFailure(this.failures.get(engine)));}}
 /** Non-extractable CryptoKey material cached in this browser's IndexedDB (wiped when site data is cleared). */
 async loadVaultMaterial(){
  if(this.vaultLoaded)return this.vaultMaterial;
  await this.open();
  if(this.vaultLoaded)return this.vaultMaterial;
  this.vaultLoaded=true;
  if(this.fallback||!this.db)return this.vaultMaterial;
  try{
   const row=await this.#run('readonly',store=>store.get(this.scope+':__vault__'));
   if(row?.material?.key&&row.material.saltB64)this.vaultMaterial=row.material;
  }catch{ /* non-fatal: session will prompt for master password */ }
  return this.vaultMaterial;
 }
 async saveVaultMaterial(material){
  this.vaultMaterial=material||null;this.vaultLoaded=true;
  await this.open();
  if(this.fallback||!this.db)return;
  const id=this.scope+':__vault__';
  try{
   await this.#run('readwrite',store=>material?store.put({id,scope:this.scope,engine:'__vault__',material}):store.delete(id));
  }catch{ /* fake IDB or restricted environments keep material in memory for this session only */ }
 }
 async clearVaultMaterial(){return this.saveVaultMaterial(null);}
 close(){this.closed=true;this.db?.close();this.db=null;this.vaultMaterial=null;this.vaultLoaded=false;}
 #watch(db){db.onversionchange=()=>{db.close();if(this.db===db)this.db=null;};db.onclose=()=>{if(this.db===db)this.db=null;};}
 // A dropped connection (iPhone Safari or mobile WebView after backgrounding) is reopened once after a brief breath; nothing was written.
 async #run(mode,work,timeoutMs=this.txTimeout){
  if(!this.db&&!this.fallback)await this.#reconnect().catch(()=>{});
  try{return await this.#once(mode,work,timeoutMs);}
  catch(error){if((!connectionLost(error)&&this.db)||error?.code==='STORAGE_TIMEOUT'||error?.name==='TimeoutError')throw error;try{this.db?.close();}catch{}this.db=null;const pause=this.retryDelays[0]??0;if(pause>0)await wait(pause);await this.#reconnect();return this.#once(mode,work,timeoutMs);}
 }
 async #reconnect(){
  if(this.closed)throw Error('密钥库已关闭');
  const db=await this.#connectOnce(0);
  if(this.closed||!db.objectStoreNames.contains(KEY_STORE)){try{db.close();}catch{}throw Error('密钥库没有打开');}
  this.db=db;this.#watch(db);return db;
 }
 #once(mode,work,timeoutMs=this.txTimeout){
  const db=this.db;
  if(!db)return Promise.reject(Error('密钥库没有打开'));
  const txHolder={tx:null};
  const promise=new Promise((resolve,reject)=>{
   let tx,result;
   try{tx=db.transaction(KEY_STORE,mode);txHolder.tx=tx;const r=work(tx.objectStore(KEY_STORE));if(r&&'onsuccess' in r)r.onsuccess=()=>{result=r.result;};}
   catch(error){reject(error);return;}
   tx.oncomplete=()=>resolve(result);
   tx.onabort=tx.onerror=()=>reject(tx.error||Error('密钥读写失败'));
  });
  return withIdbTimeout(promise,timeoutMs,{
   label:'密钥库',
   onTimeout:()=>{try{txHolder.tx?.abort?.();}catch{}if(this.db===db){try{db.close();}catch{}this.db=null;}},
  });
 }
}

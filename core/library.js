/** Persistent, account-scoped data for the ST-TTS phone UI. No DOM or network access.
 * Public rows never expose the account scope or internal size accounting.
 * Notes: {id,title,text,createdAt,updatedAt,remind?:{at,from,done}} (remind, 0.9.35: when a contact's note is reminded).
 * Photos/references: {id,name,type,size,createdAt,updatedAt,blob}; lists omit blob.
 * Favorites: {id,requestKey,role,text,translation,engine,model,voice,type,size,
 *             createdAt,updatedAt,blob}; listFavorites omits blob.
 * Phone: {wallpaper:{kind:'builtin',key}|{kind:'photo',photoId}|{kind:'look',id} (a picture of a 主题, core/looks.js),
 *         icons:{[appId]:{kind:'glyph',key}|{kind:'photo',photoId}|{kind:'look',id}}, look?:{id,at}|null (the 主题 last put on),
 *         iconStyle:'color'|'glass'|'mono',skin:PHONE_SKINS[number],lockOnOpen:boolean,volume:number (0..1),
 *         monoHue?:number (0..360)|'theme'|null (the colour of 单色 icons; none: grey), customTheme?: core/theme-colors.js,
 *         widgets:[{id,kind,size}] (the 今天 page, core/widgets.js)}.
 * savePhone merges icon entries; null resets an individual icon. Theme stays in
 * the existing extension settings and is composed by the backend facade.
 * Vibes: {id,name,size,createdAt,updatedAt,meta,blob}: the blob is the vibe in NovelAI's .naiv4vibe JSON (core/vibes.js),
 *        meta its summary (name, thumbnail, strength, which models are encoded); listVibes omits blob.
 * getPhoto/getReference/getFavorite return null for missing IDs; deletes return
 * whether an owned row existed. Every write resolves only after transaction commit.
 * The lists of photos, favorites, references and vibes read 'meta' (each row without its file), not the files.
 * A photo's small picture for grids is kept apart (saveThumb, getThumbs; core/thumbnail.js makes them).
 * A photo's middle-sized picture for chat bubbles and posts is kept apart (savePreview), so no list reads it.
 */
import {connectionLost, lostError, breath, IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from './idb.js';
import {normalizeWidgets} from './widgets.js';
import {normalizeBook} from './book.js';
import {cleanTheme} from './theme-colors.js';
export const LIBRARY_LIMITS = Object.freeze({total:256*1024*1024,photo:12*1024*1024,reference:20*1024*1024,vibe:40*1024*1024});
export const PHONE_APPS = Object.freeze(['roles','engines','presets','library','gallery','notes','listen','settings','draw','chat','forum','peek','sounds','assistant','music','picbook','games','paint','vn','logs','indie','ledger','wardrobe','generator','bookshelf','browser','story','journal']);
export const PHONE_WALLPAPERS = Object.freeze(['sky','silver','midnight','rose','sand','aero','fresh','custom']);
export const PHONE_SKINS = Object.freeze(['sky','aero','fresh','custom']);
export const PHONE_GLYPHS = Object.freeze([...new Set(['default',...PHONE_APPS,'wave','book','music','camera','sliders','note','person','microphone','star','headphones'])]);
const STORES = ['notes','photos','favorites','phone','references','vibes','books'];
// The stores whose rows carry a file (a picture or a recording): their lists come from 'meta'.
const MEDIA = ['photos','favorites','references','vibes'];
const sizeText=n=>n>=1024**3?`${(n/1024**3).toFixed(1).replace(/\.0$/,'')} GB`:`${Math.round(n/1024**2)} MB`;
const IMAGE_TYPES = new Set(['image/jpeg','image/png','image/webp','image/avif','image/gif']);
const encoder = new TextEncoder();
const defaults = () => ({wallpaper:{kind:'builtin',key:'sky'},icons:{},iconStyle:'color',skin:'sky',lockOnOpen:false,volume:1});
const fail = (message,code='INVALID') => Object.assign(new Error(message),{code});
const validHue=value=>value===null||value==='theme'||(typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=360);
const validLook=value=>value===null||(!!value&&typeof value.id==='string'&&value.id.length<=512&&Number.isFinite(value.at));
// A 主题 can bring an icon for an app this version does not have: it stays, and shows once the plugin has that app.
const iconFields=icons=>fields(icons,[...PHONE_APPS,...Object.keys(Object(icons)).filter(app=>/^[a-z][a-z0-9_-]{0,39}$/.test(app)&&(icons[app]===null||icons[app]?.kind==='look'))]);
/** A note's reminder, checked: {at, from, done}; null when there is none. */
function noteRemind(value){
 if(!value||typeof value!=='object')return null;
 const at=Number(value.at);if(!Number.isFinite(at)||at<=0)return null;
 return {at,from:String(value.from??'').slice(0,40).trim(),done:value.done===true};
}
function noteSource(value) {
 if (value == null) return null;
 fields(value, ['chatId', 'chat', 'characterId', 'character', 'messageId', 'sentAt']);
 const label = (key, max = 512) => string(String(value[key] ?? '').replace(/\u0000/g, '').trim().slice(0, max), '收录来源', max);
 const {messageId, sentAt} = value;
 if (!Number.isSafeInteger(messageId) || messageId < 0) throw fail('收录楼层无效');
 return {chatId: label('chatId'), chat: label('chat'), characterId: label('characterId'), character: label('character'),
  messageId, ...(Number.isFinite(sentAt) || (typeof sentAt === 'string' && sentAt.trim()) ? {sentAt: typeof sentAt === 'string' ? label('sentAt', 240) : sentAt} : {})};
}
function fields(value, allowed) {
 if(!value||Object.prototype.toString.call(value)!=='[object Object]')throw fail('请提供有效的设置内容');
 for(const key of Object.keys(value))if(!allowed.includes(key))throw fail('不支持的字段：'+key);
 return value;
}
function string(value,label,max,required=false) {
 if(typeof value!=='string'||value.length>max||value.includes('\u0000')||(required&&!value.trim()))throw fail(label+'无效或过长');
 return value;
}
function identifier(value) {return string(value,'条目编号',512,true);}
function blobValue(blob,max,label,kind,name='') {
 try{blob=Blob.prototype.slice.call(blob,0,blob.size,blob.type);}catch{throw fail('请选择有效的'+label);}
 if(blob.size<=0)throw fail('请选择有内容的'+label);
 if(blob.size>max)throw fail(label+'不能超过 '+Math.round(max/1024/1024)+' MB','ITEM_TOO_LARGE');
 if(kind==='image'&&!IMAGE_TYPES.has(blob.type.toLowerCase()))throw fail('图片只支持 JPEG、PNG、WebP、AVIF 和 GIF');
 if(kind==='audio'){
  const type=blob.type.toLowerCase();
  const binary=type===''||type==='application/octet-stream';
  if(!/^audio\/[a-z0-9.+-]+$/.test(type)&&!binary)throw fail('请选择音频文件');
  if(binary&&name&&!/\.(mp3|wav|ogg|m4a|aac|flac|webm|opus|aiff|aif|pcm)$/i.test(name))throw fail('无法识别这个参考音频格式');
 }
 return blob;
}
/** How a drawn picture was made, [[label, value]], as kept with a photo. */
const infoRows=list=>(Array.isArray(list)?list:[]).filter(r=>Array.isArray(r)&&r[1]!==undefined&&r[1]!==null&&String(r[1]).trim()).slice(0,20).map(([k,v])=>[String(k).slice(0,20),String(v).slice(0,65536)]);
/** 压缩旧图's mark on a photo: {at, size} (when, and how big the original was), or null. */
const packedMark=p=>p&&Number.isFinite(p.at)&&p.at>0?{at:p.at,size:Number.isFinite(p.size)&&p.size>=0?p.size:0}:null;
const PICTURE_EXT={'image/webp':'.webp','image/jpeg':'.jpg','image/png':'.png'};
function publicRow(row,metadata=false){
 if(!row)return null;
 const result=structuredClone(row);delete result.scope;delete result._bytes;
 if(metadata)delete result.blob;
 return result;
}
function bytes(row){const metadata={...row};delete metadata.blob;delete metadata._bytes;return encoder.encode(JSON.stringify(metadata)).byteLength+(row.blob?.size||0);}
// The size worked out when the row was saved: adding up the whole library on every save no longer turns every note
// and 绘本 into text again.
const sizeOf=row=>Number.isFinite(row._bytes)?row._bytes:bytes(row);
// A picture's or recording's row without its file, as the lists read it ('meta').
function metaRow(scope,store,row){const data={...row};delete data.blob;delete data.scope;delete data._bytes;return {scope,store,id:row.id,data};}
/** The rows of one store as a change sees them: every id (has, keys), and the rows it asked for (get, values). */
class RowView {
 #ids=new Set();#rows=new Map();
 know(id){this.#ids.add(id);}
 load(row){this.#ids.add(row.id);this.#rows.set(row.id,row);}
 has(id){return this.#ids.has(id);}
 get(id){return this.#rows.get(id);}
 set(id,row){this.#ids.add(id);this.#rows.set(id,row);return this;}
 delete(id){this.#rows.delete(id);return this.#ids.delete(id);}
 keys(){return this.#ids.values();}
 values(){return this.#rows.values();}
 get size(){return this.#ids.size;}
}
function friendly(error){
 if(error?.code&&typeof error.code==='string'&&!(error instanceof DOMException))return error;
 if(connectionLost(error))return lostError(error);
 if(error?.name==='QuotaExceededError')return fail('设备存储空间不足，内容没有保存；请先释放空间','STORAGE_FULL');
 if(error?.name==='AbortError')return fail('保存被中止，内容没有更新，请重试','STORAGE_ABORTED');
 return fail('无法读写本地资料，请检查浏览器的存储权限后重试','STORAGE_UNAVAILABLE');
}
export class LocalLibrary {
 #scope; #factory; #now; #id; #limit; #keep; #openTimeoutMs; #txTimeoutMs; #db=null; #opening=null; #closed=false;
 // limit(): the bytes it may hold (core/storage-budget.js; LIBRARY_LIMITS.total when not told); keep(): asks the browser to keep it.
 constructor(scope,{indexedDB=globalThis.indexedDB,now=Date.now,id=()=>globalThis.crypto.randomUUID(),limit=async()=>LIBRARY_LIMITS.total,keep=()=>{},openTimeoutMs=IDB_OPEN_TIMEOUT_MS,txTimeoutMs=IDB_TX_TIMEOUT_MS}={}){
  this.#scope=string(scope,'账户编号',512,true);this.#factory=indexedDB;this.#now=now;this.#id=id;this.#limit=limit;this.#keep=keep;
  this.#openTimeoutMs=openTimeoutMs;this.#txTimeoutMs=txTimeoutMs;
  if(typeof now!=='function'||typeof id!=='function')throw fail('本地资料配置无效');
 }
 #time(){const n=this.#now();if(!Number.isFinite(n)||n<0)throw fail('设备时间无效');return n;}
 #key(id){return [this.#scope,identifier(id)];}
 #makeId(id){return identifier(id??this.#id());}
 async #open(){
  if(this.#closed)throw fail('本地资料已关闭','CLOSED');
  if(this.#db)return this.#db;
  if(!this.#factory?.open)throw fail('浏览器不支持本地资料保存，请检查存储权限','STORAGE_UNAVAILABLE');
  if(!this.#opening){
   let settled=false;
   const rawOpen=new Promise((resolve,reject)=>{
    let req;
    const rejectOnce=e=>{if(!settled){settled=true;reject(friendly(e));}};
    // Version 2 added the vibes store, 3 the books (绘本): an upgrade only creates the stores that are missing, the others keep their rows.
    // 4 added 'sizes', each row's size on its own ({scope, store, id, bytes}), so a save no longer reads every picture and recording.
    // 5 added 'meta', the picture and recording rows without their files ({scope, store, id, data}), so a list reads no
    // files, and 'thumbs', the photos' small pictures for grids ({scope, id, type, bytes, w, h}).
    // 6 added 'previews', the photos' middle-sized pictures for chat bubbles and posts ({scope, id, type, bytes, w, h}, or
    // {scope, id, same: true} when the photo itself does as well), made when a photo is first shown there.
    try{req=this.#factory.open('st-tts-library-v1',6);}catch(e){rejectOnce(e);return;}
    req.onupgradeneeded=event=>{
     const db=req.result,tx=req.transaction,old=event.oldVersion;
     for(const name of STORES){if(db.objectStoreNames.contains(name))continue;const store=db.createObjectStore(name,{keyPath:['scope','id']});store.createIndex('scope','scope');}
     // the rows there were, read once
     const each=(names,fn)=>{for(const name of names){const cursor=tx.objectStore(name).openCursor();cursor.onsuccess=()=>{const c=cursor.result;if(!c)return;const row=c.value;if(typeof row?.scope==='string'&&typeof row.id==='string')fn(name,row);c.continue();};}};
     if(!db.objectStoreNames.contains('sizes')){
      const sizes=db.createObjectStore('sizes',{keyPath:['scope','store','id']});sizes.createIndex('scope','scope');
      if(old)each(STORES,(name,row)=>sizes.put({scope:row.scope,store:name,id:row.id,bytes:sizeOf(row)}));
     }
     if(!db.objectStoreNames.contains('meta')){
      db.createObjectStore('meta',{keyPath:['scope','store','id']}).createIndex('store',['scope','store']);
      db.createObjectStore('thumbs',{keyPath:['scope','id']}).createIndex('scope','scope');
      const meta=tx.objectStore('meta');
      if(old)each(MEDIA,(name,row)=>meta.put(metaRow(row.scope,name,row)));
     }
     if(!db.objectStoreNames.contains('previews'))db.createObjectStore('previews',{keyPath:['scope','id']}).createIndex('scope','scope');
    };
    req.onerror=()=>rejectOnce(req.error);
    req.onblocked=()=>rejectOnce(fail('另一个页面占用了本地资料，请关闭旧页面后重试','STORAGE_BLOCKED'));
    req.onsuccess=()=>{
     if(settled||this.#closed){req.result.close();rejectOnce(fail('本地资料已关闭','CLOSED'));return;}
     settled=true;this.#db=req.result;
     const db=this.#db;db.onversionchange=()=>{db.close();if(this.#db===db)this.#db=null;};db.onclose=()=>{if(this.#db===db)this.#db=null;};
     resolve(db);
    };
   });
   const pending=withIdbTimeout(rawOpen,this.#openTimeoutMs,{
    label:'本地资料存储',
    onTimeout:()=>{settled=true;if(this.#opening===pending)this.#opening=null;},
    onLate:db=>{try{db?.close?.();}catch{}},
   }).finally(()=>{if(this.#opening===pending)this.#opening=null;});
   this.#opening=pending;
  }
  return this.#opening;
 }
 // A dropped connection (iPhone Safari after the page sat in the background) is reopened once; nothing was written.
 async #run(work,again=true,timeoutMs=this.#txTimeoutMs){
  const db=await this.#open();
  try{
   const txHolder={tx:null};
   const trackTx=tx=>{txHolder.tx=tx;return tx;};
   return await withIdbTimeout(work(db,trackTx),timeoutMs,{
    label:'本地资料存储',
    onTimeout:()=>{try{txHolder.tx?.abort?.();}catch{}if(this.#db===db){try{db.close();}catch{}this.#db=null;}},
   });
  }
  catch(error){if(error?.code!=='STORAGE_LOST'||this.#closed)throw error;if(this.#db===db){try{db.close();}catch{}this.#db=null;}if(again){await breath();return this.#run(work,false,timeoutMs);}throw error;}
 }
 async #read(name,id,keysOnly=false,timeoutMs=this.#txTimeoutMs){
  return this.#run((db,trackTx)=>new Promise((resolve,reject)=>{
   let tx,result;
   try{
    tx=trackTx(db.transaction(name,'readonly'));const store=tx.objectStore(name);
    const req=keysOnly?store.index('scope').getAllKeys(this.#scope):id===undefined?store.index('scope').getAll(this.#scope):store.get(this.#key(id));
    req.onsuccess=()=>{result=req.result;};
   }
   catch(e){reject(friendly(e));return;}
   tx.oncomplete=()=>resolve(result);
   tx.onabort=()=>reject(friendly(tx.error));tx.onerror=()=>{};
  }),true,timeoutMs);
 }
 /**
  * One change, all or nothing. change({rows, put, remove}) sees rows[store]: has(id) for every row, get(id) for the rows
  * named in `need` ({store: [id, …]}; 'all' reads every row, for imports). The total size comes from 'sizes', so a
  * save reads only the rows it changes, not every picture and recording.
  */
 async #mutate(change,need='all',timeoutMs=this.#txTimeoutMs){
  const limit=await this.#room();this.#keep();
  return this.#run((db,trackTx)=>new Promise((resolve,reject)=>{
   let tx,result,ownError,pending=1;const rows={},ops=[],ledger=new Map(),key=(name,id)=>name+'\n'+id;
   try{tx=trackTx(db.transaction([...STORES,'sizes','meta','thumbs','previews'],'readwrite'));}catch(e){reject(friendly(e));return;}
   tx.oncomplete=()=>resolve(structuredClone(result));
   tx.onabort=()=>reject(ownError||friendly(tx.error));tx.onerror=()=>{};
   for(const name of STORES)rows[name]=new RowView();
   const sizes=tx.objectStore('sizes');
   const apply=()=>{
    try{
     const put=(name,row)=>{const old=rows[name].get(row.id),samePhoto=name==='photos'&&old&&old.updatedAt===row.updatedAt&&old.size===row.size&&old.type===row.type&&JSON.stringify(old.packed)===JSON.stringify(row.packed);const stored={...row,scope:this.#scope};stored._bytes=bytes(stored);rows[name].set(stored.id,stored);ops.push(['put',name,stored,!samePhoto]);};
     const remove=(name,id)=>{const existed=rows[name].delete(id);if(existed)ops.push(['delete',name,id]);return existed;};
     result=change({rows,put,remove});
     const after=new Map(ledger);
     for(const [op,name,x] of ops){if(op==='put')after.set(key(name,x.id),x._bytes);else after.delete(key(name,x));}
     let total=0;for(const n of after.values())total+=n;
     let before=0;for(const n of ledger.values())before+=n;
     // A lowered browser quota must still let a deletion or compression free space.
     if(total>limit&&total>=before)throw fail(`本地资料已达到 ${sizeText(limit)} 上限（这个浏览器给小手机的空间），请删除不需要的内容后再保存`,'LIBRARY_FULL');
     // 'meta' follows every picture and recording; a photo saved again or deleted loses its smaller pictures
     const meta=tx.objectStore('meta'),thumbs=tx.objectStore('thumbs'),previews=tx.objectStore('previews');
     for(const [op,name,x,invalidate] of ops){
      if(op==='put'){tx.objectStore(name).put(x);sizes.put({scope:this.#scope,store:name,id:x.id,bytes:x._bytes});if(MEDIA.includes(name))meta.put(metaRow(this.#scope,name,x));if(name==='photos'&&invalidate){thumbs.delete([this.#scope,x.id]);previews.delete([this.#scope,x.id]);}}
      else{tx.objectStore(name).delete([this.#scope,x]);sizes.delete([this.#scope,name,x]);if(MEDIA.includes(name))meta.delete([this.#scope,name,x]);if(name==='photos'){thumbs.delete([this.#scope,x]);previews.delete([this.#scope,x]);}}
     }
    }catch(e){ownError=friendly(e);tx.abort();}
   };
   const done=()=>{if(--pending===0)apply();};
   // a row found that the sizes did not know (written before them): counted now
   const found=(name,row)=>{rows[name].load(row);const k=key(name,row.id);if(!ledger.has(k)){ledger.set(k,sizeOf(row));sizes.put({scope:this.#scope,store:name,id:row.id,bytes:sizeOf(row)});}};
   pending++;
   const all=sizes.index('scope').getAll(this.#scope);
   all.onsuccess=()=>{for(const r of all.result)if(rows[r.store]){ledger.set(key(r.store,r.id),r.bytes);rows[r.store].know(r.id);}done();};
   for(const name of STORES){
    const ids=need==='all'?null:need[name];
    if(need!=='all'&&!ids?.length)continue;
    if(!ids){pending++;const req=tx.objectStore(name).index('scope').getAll(this.#scope);req.onsuccess=()=>{for(const row of req.result)found(name,row);done();};continue;}
    for(const id of ids){pending++;const req=tx.objectStore(name).get(this.#key(id));req.onsuccess=()=>{if(req.result)found(name,req.result);done();};}
   }
   done();
  }),true,timeoutMs);
 }
 async #list(name,metadata=false){
  const rows=metadata&&MEDIA.includes(name)?await this.#metaRows(name):(await this.#read(name)).map(row=>publicRow(row,metadata));
  return rows.sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
 }
 /** The rows of a picture or recording store without their files ('meta'). */
 async #metaRows(name){
  return this.#run((db,trackTx)=>new Promise((resolve,reject)=>{
   let tx,rows=[];
   try{
    tx=trackTx(db.transaction(['meta'],'readonly'));
    const req=tx.objectStore('meta').index('store').getAll([this.#scope,name]);req.onsuccess=()=>{rows=req.result.map(r=>r.data);};
   }catch(e){reject(friendly(e));return;}
   tx.oncomplete=()=>resolve(rows);
   tx.onabort=()=>reject(friendly(tx.error));tx.onerror=()=>{};
  }));
 }
 async #remove(name,id){identifier(id);return this.#mutate(({remove})=>remove(name,id),{});}
 async listNotes(){return this.#list('notes');}
 async saveNote(input){
  fields(input,['id','title','text','remind','source','space','save']);
  const id=this.#makeId(input.id),title=string(input.title??'','标题',200),text=string(input.text??'','备忘录',1_000_000);
  const remind=input.remind===undefined?undefined:noteRemind(input.remind), source=noteSource(input.source);
  const space=input.space===undefined?undefined:string(String(input.space??''),'分区',300);
  const save=input.save===undefined?undefined:string(String(input.save??''),'聊天存档',400);
  return this.#mutate(({rows,put})=>{
   const now=this.#time(),had=rows.notes.get(id),kept=remind===undefined?had?.remind:remind,origin=had?.source??source;
   const keptSpace=space===undefined?had?.space:(space||undefined),keptSave=save===undefined?had?.save:(save||undefined);
   const row={id,title,text,createdAt:had?.createdAt??now,updatedAt:now,...(kept?{remind:kept}:{}),...(origin?{source:origin}:{}),...(keptSpace?{space:keptSpace}:{}),...(keptSave?{save:keptSave}:{})};
   put('notes',row);return row;
  },{notes:[id]});
 }
 async deleteNote(id){return this.#remove('notes',id);}
 /** 绘本 (core/book.js): the books on the shelf, newest first; one; kept (made or changed); thrown away (its drawn pictures stay in 相册). */
 async listBooks(){return (await this.#list('books')).map(row=>normalizeBook(row.book));}
 async getBook(id){const row=await this.#read('books',identifier(id));return row?.book?normalizeBook(row.book):null;}
 /** Content editors can preserve the latest reader notes in this transaction; full saves keep replacement semantics. */
 async saveBook(input,{fields:patchFields,preserveReaders=false}={}){
  if(!input||typeof input!=='object')throw fail('绘本格式无效');const book=normalizeBook(input);identifier(book.id);
  if(patchFields&&(!Array.isArray(patchFields)||patchFields.some(key=>!['title','subtitle'].includes(key))))throw fail('绘本修改字段无效');
  return this.#mutate(({rows,put})=>{const old=rows.books.get(book.id);if((patchFields||preserveReaders)&&!old)throw fail('这本绘本已经不在了');const next=patchFields?normalizeBook({...old.book,...Object.fromEntries(patchFields.map(key=>[key,book[key]]))}):book;if(preserveReaders)next.readers=structuredClone(old.book.readers||[]);const now=this.#time(),row={id:book.id,book:{...next,at:now},createdAt:rows.books.get(book.id)?.createdAt??now,updatedAt:now};put('books',row);return structuredClone(row.book);},{books:[book.id]});
 }
 async deleteBook(id){return this.#remove('books',id);}
 async listPhotos(){return this.#list('photos',true);}
 async backupPhotoIds(){return (await this.#read('photos',undefined,true)).map(key=>key[1]);}
 /** info: how a drawn picture was made, [[label, value]] (shown under 参数 when it is opened). */
 async addPhoto(input){
  fields(input,['name','blob','info']);const name=string(input.name??'图片','图片名称',512,true),blob=blobValue(input.blob,LIBRARY_LIMITS.photo,'图片','image');
  const info=infoRows(input.info);
  // A File picked by a WebView may refer to a temporary external file.
  const owned=Object.prototype.toString.call(input.blob)==='[object File]'?new Blob([await blob.arrayBuffer()],{type:blob.type}):blob;
  return this.#saveMedia('photos',{id:this.#makeId(),name,blob:owned,info});
 }
 async #saveMedia(store,{id,name,blob,info}){
  return this.#mutate(({rows,put})=>{const now=this.#time(),row={id,name,blob,type:blob.type,size:blob.size,...(info?.length?{info}:{}),createdAt:rows[store].get(id)?.createdAt??now,updatedAt:now};put(store,row);return publicRow(row);},{[store]:[id]});
 }
 async getPhoto(id){
  const row=await this.#read('photos',identifier(id));if(!row)return null;
  // IndexedDB already returned a detached row. Keep the original Blob handle.
  delete row.scope;delete row._bytes;return row;
 }
 /** A photo's small picture for grids, {blob, w, h}, or null when none was made yet. */
 async getThumb(id){const row=await this.#read('thumbs',identifier(id));return row?{blob:new Blob([row.bytes],{type:row.type}),w:row.w,h:row.h}:null;}
 /** The small pictures of these photos, those made so far, read in one go: [{id, blob}]. */
 async getThumbs(ids){
  const list=[...ids].map(identifier);
  return this.#run((db,trackTx)=>new Promise((resolve,reject)=>{
   let tx;const out=[];
   try{
    tx=trackTx(db.transaction(['thumbs'],'readonly'));const store=tx.objectStore('thumbs');
    for(const id of list){const req=store.get([this.#scope,id]);req.onsuccess=()=>{if(req.result)out.push({id,blob:new Blob([req.result.bytes],{type:req.result.type})});};}
   }catch(e){reject(friendly(e));return;}
   tx.oncomplete=()=>resolve(out);
   tx.onabort=()=>reject(friendly(tx.error));tx.onerror=()=>{};
  }));
 }
 /** Keeps a photo's small picture; a photo that is gone keeps none. It is not counted in the library's size (it is made
  *  again whenever it is missing). Resolves whether it was kept. */
 async saveThumb(id,{blob,w,h}={}){
  identifier(id);
  if(typeof blob?.arrayBuffer!=='function'||!blob.size||blob.size>2*1024*1024)throw fail('缩略图无效');
  return this.#keepFor(id,'thumbs',{type:blob.type||'image/jpeg',bytes:await blob.arrayBuffer(),w:Math.round(w)||0,h:Math.round(h)||0});
 }
 /** A photo's middle-sized picture for chat bubbles and posts: {blob, w, h}; {same: true} when the photo itself does
  *  as well; null when none was made yet. */
 async getPreview(id){const row=await this.#read('previews',identifier(id));return !row?null:row.same?{same:true}:{blob:new Blob([row.bytes],{type:row.type}),w:row.w,h:row.h};}
 /** Keeps a photo's middle-sized picture ({blob, w, h}), or that it needs none ({same: true}); as saveThumb. */
 async savePreview(id,made={}){
  identifier(id);
  if(made?.same===true)return this.#keepFor(id,'previews',{same:true});
  const {blob,w,h}=made||{};
  if(typeof blob?.arrayBuffer!=='function'||!blob.size||blob.size>4*1024*1024)throw fail('预览图无效');
  return this.#keepFor(id,'previews',{type:blob.type||'image/jpeg',bytes:await blob.arrayBuffer(),w:Math.round(w)||0,h:Math.round(h)||0});
 }
 /** Puts a photo's smaller picture into `store` while the photo is there; resolves whether it was kept. */
 #keepFor(id,store,row){
  return this.#run((db,trackTx)=>new Promise((resolve,reject)=>{
   let tx,kept=false;
   try{tx=trackTx(db.transaction(['meta',store],'readwrite'));const photo=tx.objectStore('meta').get([this.#scope,'photos',id]);photo.onsuccess=()=>{if(!photo.result)return;tx.objectStore(store).put({...row,scope:this.#scope,id});kept=true;};}
   catch(e){reject(friendly(e));return;}
   tx.oncomplete=()=>resolve(kept);tx.onabort=()=>reject(friendly(tx.error));tx.onerror=()=>{};
  }));
 }
 /** 压缩旧图: the photo's file swapped for a smaller copy (core/thumbnail.js packPicture); its name takes the new type's
  *  ending, and it keeps its dates (the album's order), what it was drawn with, and its small and middle-sized pictures
  *  (they look the same). It is marked packed: {at, size of the original}. input null: it was not worth it, and that is
  *  kept (packTried: its size then), so it is not offered again. Resolves the row, or null when it is gone. */
 async packPhoto(id,input){
  identifier(id);const blob=input===null?null:blobValue(input,LIBRARY_LIMITS.photo,'图片','image');
  const kept=await Promise.all(['thumbs','previews'].map(store=>this.#read(store,id)));
  const row=await this.#mutate(({rows,put})=>{
   const old=rows.photos.get(id);if(!old)return null;
   if(!blob){const next={...publicRow(old),packTried:old.size};put('photos',next);return publicRow(next);}
   const name=String(old.name||'图片').replace(/\.(png|jpe?g|webp)$/i,'')+(PICTURE_EXT[blob.type]||'');
   const next={...publicRow(old),name,blob,type:blob.type,size:blob.size,packed:{at:this.#time(),size:old.packed?.size||old.size||0}};
   put('photos',next);return publicRow(next);
  },{photos:[id]});
  if(row)for(const [i,store] of ['thumbs','previews'].entries())if(kept[i]){const {scope,id:_,...rest}=kept[i];await this.#keepFor(id,store,rest);}
  return row;
 }
 async deletePhoto(id){
  identifier(id);return this.#mutate(({rows,put,remove})=>{
   const removed=remove('photos',id),phone=rows.phone.get('preferences');
   if(phone){let changed=false;const next=structuredClone(phone);
    // The theme's own wallpaper comes back, not always 晴空.
    if(next.wallpaper.kind==='photo'&&next.wallpaper.photoId===id){next.wallpaper={kind:'builtin',key:PHONE_WALLPAPERS.includes(next.skin)?next.skin:'sky'};changed=true;}
    if(next.wallpaperNight?.kind==='photo'&&next.wallpaperNight.photoId===id){delete next.wallpaperNight;changed=true;}
    for(const [app,icon] of Object.entries(next.icons))if(icon.kind==='photo'&&icon.photoId===id){delete next.icons[app];changed=true;}
    if(changed){next.updatedAt=this.#time();put('phone',next);}
   }
   return removed;
  },{phone:['preferences']});
 }
 async listFavorites({role}={}){if(role!==undefined)string(role,'角色名',200,true);const rows=await this.#list('favorites',true);return role===undefined?rows:rows.filter(row=>row.role===role);}
 async saveFavorite(input){
  fields(input,['id','requestKey','role','text','translation','engine','model','voice','blob']);
  const id=this.#makeId(input.id),requestKey=string(input.requestKey,'音频编号',512,true),role=string(input.role,'角色名',200,true),text=string(input.text,'原文',1_000_000,true),translation=string(input.translation??'','译文',1_000_000),engine=input.engine,model=string(input.model??'','模型',200),voice=string(input.voice??'','音色',512),blob=blobValue(input.blob,LIBRARY_LIMITS.total,'音频','audio');
  if(!['fish','mini','eleven','mimo','doubao','custom'].includes(engine))throw fail('语音引擎无效');
  return this.#mutate(({rows,put})=>{const now=this.#time(),row={id,requestKey,role,text,translation,engine,model,voice,blob,type:blob.type,size:blob.size,createdAt:rows.favorites.get(id)?.createdAt??now,updatedAt:now};put('favorites',row);return publicRow(row);},{favorites:[id]});
 }
 async getFavorite(id){return publicRow(await this.#read('favorites',identifier(id)));}
 async deleteFavorite(id){return this.#remove('favorites',id);}
 async getPhone(){const row=await this.#read('phone','preferences');if(!row)return {...defaults(),widgets:normalizeWidgets()};const result={...defaults(),...publicRow(row)};delete result.id;delete result.createdAt;delete result.updatedAt;if(!PHONE_SKINS.includes(result.skin))result.skin='sky';if(result.wallpaper?.kind==='builtin'&&!PHONE_WALLPAPERS.includes(result.wallpaper.key))result.wallpaper=defaults().wallpaper;if(result.wallpaperNight?.kind==='builtin'&&!PHONE_WALLPAPERS.includes(result.wallpaperNight.key))delete result.wallpaperNight;result.widgets=normalizeWidgets(result.widgets);return result;}
 async savePhone(patch){
  fields(patch,['wallpaper','wallpaperNight','icons','iconStyle','skin','lockOnOpen','volume','widgets','monoHue','customTheme','look']);
  let clean;try{clean=structuredClone(patch);}catch{throw fail('手机设置包含无法保存的内容');}
  if('iconStyle'in clean&&!['color','glass','mono'].includes(clean.iconStyle))throw fail('图标样式无效');
  if('skin'in clean&&!PHONE_SKINS.includes(clean.skin))throw fail('主题风格无效');
  if('monoHue'in clean&&!validHue(clean.monoHue))throw fail('单色图标的颜色无效');
  if('look'in clean&&!validLook(clean.look))throw fail('主题无效');
  if('customTheme'in clean&&clean.customTheme!==null){clean.customTheme=cleanTheme(clean.customTheme);if(!clean.customTheme)throw fail('配色无效');}
  if('lockOnOpen'in clean&&typeof clean.lockOnOpen!=='boolean')throw fail('锁屏设置无效');
  if('volume'in clean&&(typeof clean.volume!=='number'||!Number.isFinite(clean.volume)||clean.volume<0||clean.volume>1))throw fail('音量必须在 0 到 1 之间');
  if('widgets'in clean){if(!Array.isArray(clean.widgets))throw fail('小组件列表无效');clean.widgets=normalizeWidgets(clean.widgets);}
  if('wallpaper'in clean)this.#appearance(clean.wallpaper,'wallpaper');
  if('wallpaperNight'in clean&&clean.wallpaperNight!==null)this.#appearance(clean.wallpaperNight,'wallpaper');
  if('icons'in clean){iconFields(clean.icons);for(const value of Object.values(clean.icons))if(value!==null)this.#appearance(value,'icon');}
  return this.#mutate(({rows,put})=>{
   const existing=rows.phone.get('preferences'),now=this.#time(),next={...defaults(),...(existing?publicRow(existing):{}),...clean};
   if(next.wallpaperNight===null)delete next.wallpaperNight;
   next.icons={...(existing?.icons||{})};for(const [key,value] of Object.entries(clean.icons||{})){if(value===null)delete next.icons[key];else next.icons[key]=value;}
   for(const item of [next.wallpaper,next.wallpaperNight,...Object.values(next.icons)])if(item?.kind==='photo'&&!rows.photos.has(item.photoId))throw fail('找不到这张图片，请重新选择','PHOTO_MISSING');
   const row={...next,id:'preferences',createdAt:existing?.createdAt??now,updatedAt:now};put('phone',row);
   const result={...next};delete result.id;delete result.createdAt;delete result.updatedAt;return result;
  },{phone:['preferences']});
 }
 #appearance(value,target){
  if(value?.kind==='photo'){fields(value,['kind','photoId']);identifier(value.photoId);}
  else if(value?.kind==='look'){fields(value,['kind','id']);identifier(value.id);}
  else if(target==='wallpaper'&&value?.kind==='builtin'){fields(value,['kind','key']);if(!PHONE_WALLPAPERS.includes(value.key))throw fail('壁纸选项无效');}
  else if(target==='icon'&&value?.kind==='glyph'){fields(value,['kind','key']);if(!PHONE_GLYPHS.includes(value.key))throw fail('图标选项无效');}
  else throw fail(target==='wallpaper'?'壁纸设置无效':'图标设置无效');
 }
 async listReferences(){return this.#list('references',true);}
 async getReference(id){return publicRow(await this.#read('references',identifier(id)));}
 async saveReference(input){
  fields(input,['id','name','blob']);const id=this.#makeId(input.id),name=string(input.name??'reference.wav','音频名称',512,true),blob=blobValue(input.blob,LIBRARY_LIMITS.reference,'参考音频','audio',name);
  return this.#saveMedia('references',{id,name,blob});
 }
 async deleteReference(id){return this.#remove('references',id);}
 async listVibes(){return this.#list('vibes',true);}
 async getVibe(id){return publicRow(await this.#read('vibes',identifier(id)));}
 /** Saves a vibe (new or replacing the one with the same id): {id, name, meta, blob}. */
 async saveVibe(input){
  const v=fields(input,['id','name','meta','blob']),id=identifier(v.id),name=string(v.name,'Vibe 名字',80,true);
  if(!v.meta||typeof v.meta!=='object')throw fail('Vibe 信息无效');
  const blob=blobValue(v.blob,LIBRARY_LIMITS.vibe,'Vibe 文件','data'),time=this.#time();
  return publicRow(await this.#mutate(({rows,put})=>{const old=rows.vibes.get(id);const row={id,name,meta:structuredClone(v.meta),size:blob.size,createdAt:old?.createdAt??time,updatedAt:time,blob};put('vibes',row);return row;},{vibes:[id]}),true);
 }
 async deleteVibe(id){return this.#remove('vibes',id);}
 /** Every row of the given stores with its blob, for a backup. */
 async exportRows(names=STORES){const out={},bulkTimeout=Math.max(this.#txTimeoutMs,60000);for(const name of names){if(!STORES.includes(name))throw fail('未知的资料类型：'+name);out[name]=(await this.#read(name,undefined,false,bulkTimeout)).map(row=>publicRow(row));}return out;}
 /** Puts backup rows back with their ids and dates, checked like new ones, in one transaction (all or nothing).
  *  replace: the given stores are emptied first. A phone appearance pointing at a photo that is not there falls back
  *  to the default. Returns how many rows each store received. */
 checkImport(data){for(const [name,list] of Object.entries(data||{})){if(!STORES.includes(name)||!Array.isArray(list))throw fail('备份内容无效：'+name);for(const row of list)this.#backupRow(name,row);}}
 async importRows(data,{replace=false,merge}={}){
  const clean={};for(const [name,list] of Object.entries(data||{})){if(!STORES.includes(name))throw fail('备份里有未知的资料类型：'+name);if(!Array.isArray(list))throw fail('备份内容无效：'+name);clean[name]=list.map(row=>this.#backupRow(name,row));}
  return this.#mutate(({rows,put,remove})=>{
   const counts={};
   for(const [name,incoming] of Object.entries(clean)){if(name==='phone')continue;const list=replace&&merge?merge([...rows[name].values()].map(row=>publicRow(row)),name).map(row=>this.#backupRow(name,row)):incoming;const ids=new Set(list.map(row=>row.id));if(replace)for(const id of [...rows[name].keys()])if(!ids.has(id))remove(name,id);for(const row of list){put(name,row);}counts[name]=list.length;}
   let phoneIncoming=clean.phone;
   if(phoneIncoming&&replace&&merge){phoneIncoming=merge([...rows.phone.values()].map(row=>publicRow(row)),'phone').map(row=>this.#backupRow('phone',row));}
   const phone=phoneIncoming?.at(-1)||(!clean.phone&&replace&&clean.photos&&rows.phone.get('preferences'));
   if(phone){const next={...publicRow(phone)};delete next.id;if(next.wallpaper.kind==='photo'&&!rows.photos.has(next.wallpaper.photoId))next.wallpaper=defaults().wallpaper;if(next.wallpaperNight?.kind==='photo'&&!rows.photos.has(next.wallpaperNight.photoId))delete next.wallpaperNight;next.icons={...next.icons};for(const [app,icon] of Object.entries(next.icons))if(icon.kind==='photo'&&!rows.photos.has(icon.photoId))delete next.icons[app];put('phone',{...next,id:'preferences'});if(clean.phone)counts.phone=1;}
   else if(clean.phone&&replace){remove('phone','preferences');counts.phone=0;}
   return counts;
  },'all',Math.max(this.#txTimeoutMs,60000));
 }
 #backupRow(name,row){
  if(!row||typeof row!=='object')throw fail('备份内容无效：'+name);
  const now=this.#time(),time=v=>Number.isFinite(v)&&v>0?v:now,dates={createdAt:time(row.createdAt),updatedAt:time(row.updatedAt)};
  if(name==='notes'){const remind=noteRemind(row.remind),source=noteSource(row.source),space=row.space?string(String(row.space),'分区',300):'',save=row.save?string(String(row.save),'聊天存档',400):'';return {id:identifier(row.id),title:string(row.title??'','标题',200),text:string(row.text??'','备忘录',1_000_000),...(remind?{remind}:{}),...(source?{source}:{}),...(space?{space}:{}),...(save?{save}:{}),...dates};}
  if(name==='books'){const book=normalizeBook(row.book);return {id:identifier(book.id),book,...dates};}
  if(name==='photos'||name==='references'){const media=name==='photos',blob=blobValue(row.blob,media?LIBRARY_LIMITS.photo:LIBRARY_LIMITS.reference,media?'图片':'参考音频',media?'image':'audio',row.name);return {id:identifier(row.id),name:string(row.name??(media?'图片':'reference.wav'),media?'图片名称':'音频名称',512,true),blob,type:blob.type,size:blob.size,...dates,...(media&&infoRows(row.info).length?{info:infoRows(row.info)}:{}),...(media&&packedMark(row.packed)?{packed:packedMark(row.packed)}:{}),...(media&&Number.isSafeInteger(row.packTried)&&row.packTried>0?{packTried:row.packTried}:{})};}
  if(name==='favorites'){if(!['fish','mini','eleven','mimo','doubao','custom'].includes(row.engine))throw fail('备份里的收藏语音引擎无效');const blob=blobValue(row.blob,LIBRARY_LIMITS.total,'音频','audio');return {id:identifier(row.id),requestKey:string(row.requestKey,'音频编号',512,true),role:string(row.role,'角色名',200,true),text:string(row.text,'原文',1_000_000,true),translation:string(row.translation??'','译文',1_000_000),engine:row.engine,model:string(row.model??'','模型',200),voice:string(row.voice??'','音色',512),blob,type:blob.type,size:blob.size,...dates};}
  if(name==='vibes'){if(!row.meta||typeof row.meta!=='object'||Array.isArray(row.meta))throw fail('备份里的 Vibe 信息无效');const blob=blobValue(row.blob,LIBRARY_LIMITS.vibe,'Vibe 文件','data');return {id:identifier(row.id),name:string(row.name,'Vibe 名字',80,true),meta:structuredClone(row.meta),blob,size:blob.size,...dates};}
  const {wallpaper,wallpaperNight,icons,iconStyle,skin,lockOnOpen,volume,widgets,monoHue,customTheme,look}={...defaults(),...row};
  this.#appearance(wallpaper,'wallpaper');if(wallpaperNight!==undefined&&wallpaperNight!==null)this.#appearance(wallpaperNight,'wallpaper');iconFields(icons);for(const icon of Object.values(icons))this.#appearance(icon,'icon');
  return {id:'preferences',wallpaper,...(wallpaperNight?{wallpaperNight}:{}),icons,iconStyle:['color','glass','mono'].includes(iconStyle)?iconStyle:'color',skin:PHONE_SKINS.includes(skin)?skin:'sky',lockOnOpen:lockOnOpen===true,volume:Number.isFinite(volume)?Math.min(1,Math.max(0,volume)):1,...(monoHue!==undefined&&validHue(monoHue)?{monoHue}:{}),...(cleanTheme(customTheme)?{customTheme:cleanTheme(customTheme)}:{}),...(look&&validLook(look)?{look}:{}),...(Array.isArray(widgets)?{widgets:normalizeWidgets(widgets)}:{}),...dates};
 }
 async #room(){try{const n=await this.#limit();return Number.isFinite(n)&&n>0?n:LIBRARY_LIMITS.total;}catch{return LIBRARY_LIMITS.total;}}
 async stats(){
  const limit=await this.#room();
  return this.#run((db,trackTx)=>new Promise((resolve,reject)=>{
   let tx;const result={bytes:0,limit,notes:0,photos:0,favorites:0,references:0,vibes:0,books:0,sizes:Object.fromEntries(STORES.map(name=>[name,0]))};
   // from the sizes alone: the pictures and recordings are not read
   try{tx=trackTx(db.transaction('sizes','readonly'));const req=tx.objectStore('sizes').index('scope').getAll(this.#scope);req.onsuccess=()=>{for(const r of req.result){if(!STORES.includes(r.store))continue;if(r.store!=='phone')result[r.store]++;result.sizes[r.store]+=r.bytes;result.bytes+=r.bytes;}};}
   catch(e){reject(friendly(e));return;}
   tx.oncomplete=()=>resolve(structuredClone(result));tx.onabort=()=>reject(friendly(tx.error));tx.onerror=()=>{};
  }));
 }
 async close(){this.#closed=true;const db=this.#db||await this.#opening?.catch(()=>null);db?.close();this.#db=null;}
}

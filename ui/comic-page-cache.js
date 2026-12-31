// Only derived book pages live here. Metadata scans never load image blobs.
import {IDB_OPEN_TIMEOUT_MS, IDB_TX_TIMEOUT_MS, withIdbTimeout} from '../core/idb.js';

let activeDb = null, opening = null;
function open(){
  if(activeDb)return Promise.resolve(activeDb);
  if(!globalThis.indexedDB?.open)return Promise.reject(Error('当前环境不支持页面缓存'));
  if(!opening){
    let abandoned=false;
    const raw=new Promise((resolve,reject)=>{
      let req;
      try{req=indexedDB.open('iphonie-comic-pages',1);}catch(e){reject(e);return;}
      req.onupgradeneeded=()=>{req.result.createObjectStore('pages');req.result.createObjectStore('entries',{keyPath:'key'});};
      req.onerror=()=>reject(req.error);
      req.onblocked=()=>{abandoned=true;reject(Error('页面缓存被占用'));};
      req.onsuccess=()=>{
        const db=req.result;
        if(abandoned){try{db.close();}catch{}reject(Error('页面缓存打开超时'));return;}
        activeDb=db;
        db.onversionchange=()=>{try{db.close();}catch{}if(activeDb===db)activeDb=null;};
        db.onclose=()=>{if(activeDb===db)activeDb=null;};
        resolve(db);
      };
    });
    const pending=withIdbTimeout(raw,IDB_OPEN_TIMEOUT_MS,{
      label:'漫画页面缓存',
      onTimeout:()=>{abandoned=true;if(opening===pending)opening=null;},
      onLate:db=>{try{db?.close?.();}catch{}},
    }).finally(()=>{if(opening===pending)opening=null;});
    opening=pending;
  }
  return opening;
}
async function runTx(stores,mode,fn){
  const db=await open();
  const txHolder={tx:null};
  const promise=new Promise((resolve,reject)=>{
    let tx,result;
    try{tx=db.transaction(stores,mode);txHolder.tx=tx;}catch(e){if(activeDb===db){try{db.close();}catch{}activeDb=null;}reject(e);return;}
    tx.oncomplete=()=>resolve(result);
    tx.onabort=()=>reject(tx.error);
    fn(tx,v=>{result=v;});
  });
  return withIdbTimeout(promise,IDB_TX_TIMEOUT_MS,{
    label:'漫画页面缓存',
    onTimeout:()=>{try{txHolder.tx?.abort?.();}catch{}if(activeDb===db){try{db.close();}catch{}activeDb=null;}},
  });
}
export async function pageKey(key,source){
  const digest=await crypto.subtle.digest('SHA-256',await source.arrayBuffer());
  return '2/'+key+'/'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function readPage(key){
  return runTx(['pages','entries'],'readwrite',(tx,done)=>{
    const entries=tx.objectStore('entries'),meta=entries.get(key);
    meta.onsuccess=()=>{if(meta.result){
      entries.put({...meta.result,used:Date.now()});
      const get=tx.objectStore('pages').get(key);get.onsuccess=()=>done(get.result);
    }};
  });
}
export async function savePage(key,result,s){
  const limit=(s.limit||64)*1048576,size=result.blob.size;
  if(size>limit)return;
  return runTx(['pages','entries'],'readwrite',tx=>{
    const entries=tx.objectStore('entries'),pages=tx.objectStore('pages');
    const all=entries.getAll();all.onsuccess=()=>{
      const others=all.result.filter(row=>row.key!==key).sort((a,b)=>a.used-b.used);
      let sum=others.reduce((n,row)=>n+row.size,size);
      if(sum>limit){
        if(s.clean===false)return;
        const target=Math.max(size,limit*(1-(s.percent||20)/100));
        for(const row of others){entries.delete(row.key);pages.delete(row.key);sum-=row.size;if(sum<=target)break;}
      }
      pages.put(result,key);entries.put({key,size,used:Date.now()});
    };
  });
}
export async function clearPages(ids){
  return runTx(['entries','pages'],'readwrite',tx=>{
    if(ids){
      const prefixes=ids.map(id=>'2/'+JSON.stringify([id]).slice(0,-1)+',');
      const entries=tx.objectStore('entries'),all=entries.getAllKeys();
      all.onsuccess=()=>{for(const key of all.result)if(prefixes.some(prefix=>key.startsWith(prefix))){
        entries.delete(key);tx.objectStore('pages').delete(key);
      }};
    }else for(const name of ['entries','pages'])tx.objectStore(name).clear();
  });
}

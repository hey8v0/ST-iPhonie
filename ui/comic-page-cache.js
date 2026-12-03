// Only derived book pages live here. Metadata scans never load image blobs.
let opening;
function open(){
  if(!opening)opening=new Promise((resolve,reject)=>{
    const req=indexedDB.open('iphonie-comic-pages',1);
    req.onupgradeneeded=()=>{req.result.createObjectStore('pages');req.result.createObjectStore('entries',{keyPath:'key'});};
    req.onerror=()=>{opening=null;reject(req.error);};
    req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();opening=null;};resolve(db);};
  });
  return opening;
}
export async function pageKey(key,source){
  const digest=await crypto.subtle.digest('SHA-256',await source.arrayBuffer());
  return '2/'+key+'/'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function readPage(key){
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['pages','entries'],'readwrite'), entries=tx.objectStore('entries');
    const meta=entries.get(key);let result;
    meta.onsuccess=()=>{if(meta.result){
      entries.put({...meta.result,used:Date.now()});
      const get=tx.objectStore('pages').get(key);get.onsuccess=()=>{result=get.result;};
    }};
    tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(tx.error);
  });
}
export async function savePage(key,result,s){
  const limit=(s.limit||64)*1048576,size=result.blob.size;
  if(size>limit)return;
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['pages','entries'],'readwrite'),entries=tx.objectStore('entries'),pages=tx.objectStore('pages');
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
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
}
export async function clearPages(ids){
  const db=await open();return new Promise((resolve,reject)=>{
    const tx=db.transaction(['entries','pages'],'readwrite');
    if(ids){
      const prefixes=ids.map(id=>'2/'+JSON.stringify([id]).slice(0,-1)+',');
      const entries=tx.objectStore('entries'),all=entries.getAllKeys();
      all.onsuccess=()=>{for(const key of all.result)if(prefixes.some(prefix=>key.startsWith(prefix))){
        entries.delete(key);tx.objectStore('pages').delete(key);
      }};
    }else for(const name of ['entries','pages'])tx.objectStore(name).clear();
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
}

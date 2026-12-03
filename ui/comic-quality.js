// Derived pages live only in this reading session. Changing books releases the worker and cache.
export function comicQuality(ctx) {
  const {win}=ctx, cache=new Map();
  let worker=null, busy=null, bytes=0, status='本地模型 · 待运行';
  const listeners=new Set(),images=new Map();
  function imageURL(blob,warm=false){
    let entry=images.get(blob);
    if(!entry){
      entry={url:win.URL.createObjectURL(blob)};
      if(warm){entry.image=new win.Image();entry.image.src=entry.url;entry.image.decode().catch(()=>{});}
    }
    images.delete(blob);images.set(blob,entry);
    if(images.size>3){const oldest=images.keys().next().value;win.URL.revokeObjectURL(images.get(oldest).url);images.delete(oldest);}
    return entry.url;
  }
  let watchdog,sequence=0;
  function publish(message){status=message;for(const listener of listeners)listener(message);}
  function stop(message='已停止') {
    clearTimeout(watchdog);
    if(worker){worker.onmessage=null;worker.onerror=null;worker.terminate();worker=null;}
    if(busy){busy.reject(new Error(message==='已停止'?'已取消':message));busy=null;publish(message);}
  }
  function cancel(){
    if(!busy)return;
    clearTimeout(watchdog);busy.reject(Error('已取消'));busy=null;
    worker.onmessage=null;worker.postMessage({job:++sequence,cancel:true});publish('已停止');
  }
  function clear() {stop(); for(const entry of images.values())win.URL.revokeObjectURL(entry.url);images.clear();cache.clear(); bytes=0;publish('本地模型 · 待运行');}
  async function process(key,blob,s,onFrame) {
    const hit=cache.get(key);
    if(hit){if(busy && busy.key!==key)cancel();publish('已读取增强缓存');return hit;}
    if(busy?.key===key){if(!s.preload)busy.preload=false;return busy.promise;}
    if(busy){clearTimeout(watchdog);busy.reject(Error('已取消'));busy=null;}
    if(!win.Worker || !win.OffscreenCanvas) throw Error('当前浏览器不支持本地图像处理');
    worker??=new win.Worker(new URL('./comic-worker.js',import.meta.url),{type:'module'});
    const start=performance.now();
    const update=message=>publish((busy?.preload?'下一页 · ':'当前页 · ')+message+' · '+((performance.now()-start)/1000).toFixed(1)+' 秒');
    const arm=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>stop('单个步骤超过 3 分钟没有响应，已停止，可重试'),180000);};

    let resolve,reject;
    const promise=new Promise((a,b)=>{resolve=a;reject=b;});
    const job=++sequence;busy={key,promise,reject,preload:s.preload};
    update('正在读取书页');arm();
    worker.onerror=()=>{clearTimeout(watchdog);update('处理失败');busy=null;worker?.terminate();worker=null;reject(Error('图像处理失败，请重试'));};
    worker.onmessage=({data})=>{
      if(data.job!==undefined && data.job!==job){data.frame?.close();return;}
      if(data.frame){try{onFrame?.(data.frame);}finally{data.frame.close();}return;}
      if(data.progress){update(data.progress);arm();return;}
      clearTimeout(watchdog);
      if(data.error){update(data.error);busy=null;reject(Error(data.error));return;}
      update(data.disk?'已读取本机增强页':data.device?'增强完成 · '+data.device:data.hd?'按设置跳过高清原图':data.skipped?'已保留原图':'已裁切');
      busy=null;
      const limit=(s.limit||64)*1048576;
      if(!data.skipped && data.blob.size<=limit){
        if(s.clean!==false && bytes+data.blob.size>limit){
          const target=limit*(1-(s.percent||20)/100);
          for(const [k,v] of cache){bytes-=v.blob.size;cache.delete(k);if(bytes+data.blob.size<=target)break;}
        }
        if(bytes+data.blob.size<=limit){cache.set(key,data);bytes+=data.blob.size;}
      }
      // Decode the next page ahead only when its pixels fit a third of the memory budget.
      const scale=data.device?2:1;
      const decodedBytes=data.rect?data.rect[2]*data.rect[3]*scale*scale*4:Infinity;
      if(s.preload && cache.has(key) && decodedBytes<=limit/3)imageURL(data.blob,true);
      resolve(data);
    };
    try{worker.postMessage({blob,settings:{...s,preview:!!onFrame},key,job});}
    catch{stop('无法启动本页处理，请重试');}
    return promise;
  }
  return {process,clear,stop,cancel,imageURL,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},get status(){return status;},get bytes(){return bytes;}};
}

export function compareComic(ctx,before,after,host,enhanced=true,geometry) {
  const doc=host.ownerDocument, box=doc.createElement('div');
  box.className='comic-compare reading-compare';
  box.innerHTML='<img alt="处理前"><div class="comic-after"><img alt="处理后"></div><i><b>原图</b><b>处理后</b><span class="comic-knob" aria-hidden="true"></span></i><input aria-label="对比分界" type="range" min="0" max="100" value="50"><div class="comic-compare-bar"><button type="button" data-zoom aria-pressed="false">放大 2×</button><button type="button" data-done>完成</button></div>';
  box.querySelector('b:last-of-type').textContent=enhanced?'超分后':'裁边后';
  const urls=[before,after].map(blob=>ctx.win.URL.createObjectURL(blob));
  box.querySelectorAll('img').forEach((img,i)=>{img.src=urls[i];});
  const input=box.querySelector('input'), done=box.querySelector('[data-done]');
  input.oninput=()=>box.style.setProperty('--split',input.value+'%');
  function close(){if(box.parentNode){box.remove();urls.forEach(u=>ctx.win.URL.revokeObjectURL(u));}}
  const zoom=box.querySelector('[data-zoom]');
  function magnify(x,y){
    const on=zoom.getAttribute('aria-pressed')!=='true';
    box.style.setProperty('--detail-scale',on?'2':'1');
    box.style.setProperty('--detail-origin',x+'% '+y+'%');
    zoom.setAttribute('aria-pressed',String(on));zoom.textContent=on?'查看整页':'放大 2×';
  }
  zoom.onclick=()=>magnify(Number(input.value),50);
  input.ondblclick=e=>{const r=input.getBoundingClientRect();magnify(100*(e.clientX-r.left)/r.width,100*(e.clientY-r.top)/r.height);};
  if(enhanced && geometry?.rect){
    const [x,y,w,h]=geometry.rect;
    if(w!==geometry.original[0] || h!==geometry.original[1]){
      // Compare identical artwork at the same scale after trimming.
      createImageBitmap(before,x,y,w,h).then(async bmp=>{
        const canvas=new OffscreenCanvas(w,h);canvas.getContext('2d').drawImage(bmp,0,0);bmp.close();
        const cropped=await canvas.convertToBlob();
        if(box.parentNode){const url=ctx.win.URL.createObjectURL(cropped);urls.push(url);box.querySelector('img').src=url;}
      }).catch(()=>{});
    }
  }
  done.onclick=close;
  box.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();close();}};
  host.append(box);input.focus({preventScroll:true});
  return close;
}

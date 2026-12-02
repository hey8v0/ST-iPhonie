// Derived pages live only in this reading session. Changing books releases the worker and cache.
export function comicQuality(ctx) {
  const {win}=ctx, cache=new Map();
  let worker=null, busy=null, bytes=0, status='本地模型 · 待运行';
  function stop() {
    if(worker){worker.onmessage=null;worker.onerror=null;worker.terminate();worker=null;}
    busy?.reject(new Error('已取消'));busy=null;
  }
  function clear() {stop(); cache.clear(); bytes=0;}
  async function process(key,blob,s) {
    const hit=cache.get(key);
    if(hit) return hit;
    if(busy?.key===key) return busy.promise;
    if(busy)stop();
    if(!win.Worker || !win.OffscreenCanvas) throw Error('当前浏览器不支持本地图像处理');
    worker??=new win.Worker(new URL('./comic-worker.js',import.meta.url),{type:'module'});
    status='正在处理';
    let resolve,reject;
    const promise=new Promise((a,b)=>{resolve=a;reject=b;});
    busy={key,promise,reject};
    worker.onerror=()=>{status='处理失败';busy=null;worker?.terminate();worker=null;reject(Error('图像处理失败，请重试'));};
    worker.onmessage=({data})=>{
      busy=null;
      if(data.error){status=data.error;reject(Error(data.error));return;}
      status=data.device?'模型已就绪 · '+data.device:data.skipped?'已保留原图':'已裁切';
      const limit=(s.limit||64)*1048576;
      if(!data.skipped && data.blob.size<=limit){
        if(s.clean!==false && bytes+data.blob.size>limit){
          const target=limit*(1-(s.percent||20)/100);
          for(const [k,v] of cache){bytes-=v.blob.size;cache.delete(k);if(bytes+data.blob.size<=target)break;}
        }
        if(bytes+data.blob.size<=limit){cache.set(key,data);bytes+=data.blob.size;}
      }
      resolve(data);
    };
    worker.postMessage({blob,settings:s});
    return promise;
  }
  return {process,clear,stop,get status(){return status;},get bytes(){return bytes;}};
}

export function compareComic(ctx,before,after) {
  const sheet=ctx.dialog('画面对比','<div class="comic-compare"><img alt="处理前"><img alt="处理后"><i></i><input aria-label="对比分界" type="range" min="0" max="100" value="50"></div>',{over:true});
  const box=sheet.body.querySelector('.comic-compare'), input=box.querySelector('input');
  const urls=[before,after].map(blob=>ctx.win.URL.createObjectURL(blob));
  box.querySelectorAll('img').forEach((img,i)=>{img.src=urls[i];});
  input.oninput=()=>box.style.setProperty('--split',input.value+'%');
  sheet.onClose(()=>urls.forEach(u=>ctx.win.URL.revokeObjectURL(u)));
}

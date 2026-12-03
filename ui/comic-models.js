export const models={
  span:{name:'SPAN 精修 ×2',info:'深度去噪与 JPEG 修复，自动半精度加速',scale:2,size:1655053,hash:'4c088922fcb40584a95a1b98009e3042a61ada46f237a9e72e8a2ed127832004',file:'nesaorg/2xNomosUni_span_multijpg_fp32_opset17/resolve/4d030ccc64d39bcb4096e57472abe7a4aa3b4ff4/2xNomosUni_span_multijpg_fp32_opset17.onnx'}
};
const runtime={size:11246032,hash:'207d02be4591c156b0a798f024f3d58005b5b04c92274d759fb390338c63559ea',url:'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort-wasm-simd-threaded.wasm'};
const gpuRuntime={size:21663894,hash:'185b0861a6cd6cbdfb057289338090436483cc59e10a7bc83bd167b15531a51b',url:'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort-wasm-simd-threaded.jsep.wasm'};
export async function hasGpuRuntime(){return !!(await (await cache()).match(url(gpuRuntime)));}
export const installGpuRuntime=()=>download([gpuRuntime]);
const url=m=>m.url||'https://huggingface.co/'+m.file;
const cache=()=>caches.open('iphonie-comic-models-v1');
export async function installed(id){return !!(models[id] && await (await cache()).match(url(models[id])));}
export const install=id=>download([runtime,models[id]]);
async function download(files){
  const c=await cache();
  for(const m of files){
    if(!m || await c.match(url(m)))continue;
    const res=await fetch(url(m),{credentials:'omit',referrerPolicy:'no-referrer'});
    if(!res.ok)throw Error('下载失败，请重试');
    const bytes=await res.arrayBuffer(), digest=await crypto.subtle.digest('SHA-256',bytes);
    if(bytes.byteLength!==m.size || Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')!==m.hash)throw Error('下载文件校验失败');
    await c.put(url(m),new Response(bytes));
  }
}
export async function uninstall(id){
  if(!models[id])return;
  const c=await cache();await c.delete(url(models[id]));
  for(const key of Object.keys(models))if(await installed(key))return;
  await c.delete(url(runtime));await c.delete(url(gpuRuntime));
}
let active,skipSpanFast=false;
async function openSession(id,gpu){
  if(active?.id===id && active.gpu===gpu)return active;
  if(!gpu)await download([runtime]);
  const c=await cache(), weights=await c.match(url(models[id])), binary=await c.match(url(gpu?gpuRuntime:runtime));
  if(!weights || !binary)throw Error('请先在漫画画质设置里下载 SPAN 模型');
  await active?.session.release();active=null;
  const ort=gpu?await import('./ort.webgpu.min.mjs'):await import('./ort.wasm.min.mjs');
  if(gpu)ort.env.webgpu.powerPreference='high-performance';
  ort.env.wasm.numThreads=self.crossOriginIsolated?Math.min(4,self.navigator.hardwareConcurrency||1):1;
  ort.env.wasm.wasmBinary=await binary.arrayBuffer();
  const original=await weights.arrayBuffer();
  let session,half=false,fast=false;
  if(gpu && !skipSpanFast){
    try{
      const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
      const {spanHalfGraph,spanFloatGraph}=await import('./comic-span-half.js');
      const compact=adapter?.features.has('shader-f16')?await spanHalfGraph(original):null;
      const graph=compact||spanFloatGraph(original);
      session=await ort.InferenceSession.create(graph,{executionProviders:[{name:'webgpu',preferredLayout:'NHWC'}]});
      half=!!compact;fast=true;
    }catch{skipSpanFast=true;}
  }
  // SPAN exposes NCHW at its final Clip output when using the unpatched FP32 graph on WebGPU.
  session??=await ort.InferenceSession.create(original,{executionProviders:[gpu?{name:'webgpu',preferredLayout:'NCHW'}:'wasm']});
  active={ort,session,id,gpu,half,fast};return active;
}
const failedGpu=new Set(),hostTiles=new Set();
export async function upscale(id,src,x,y,w,h,preferGpu,progress,check=()=>{}){
  const m=models[id], scale=m.scale;
  // Bound the final canvas and inference cost, including unusually tall pages.
  const ratio=Math.min(1,Math.sqrt(16000000/(w*h))/scale,8192/(Math.max(w,h)*scale));
  if(ratio<1){
    const resized=new OffscreenCanvas(Math.max(1,Math.floor(w*ratio)),Math.max(1,Math.floor(h*ratio)));
    const g=resized.getContext('2d');g.imageSmoothingQuality='high';
    g.drawImage(src,x,y,w,h,0,0,resized.width,resized.height);
    src=resized;x=0;y=0;w=resized.width;h=resized.height;
  }
  progress('正在准备 SPAN 模型');
  if(preferGpu && self.navigator.gpu){
    try{await download([m,gpuRuntime]);}catch{await install(id);}
  }else await install(id);
  check();
  let gpu=preferGpu && !!self.navigator.gpu && !failedGpu.has(id) && await hasGpuRuntime();
  progress(gpu?'正在加载 WebGPU 模型':'正在加载 CPU 模型');
  let backend;
  try{backend=await openSession(id,gpu);}
  catch(error){
    if(!gpu)throw error;
    console.warn('Comic WebGPU',id,error.message);failedGpu.add(id);gpu=false;progress('WebGPU 初始化失败，切换 CPU');
    backend=await openSession(id,false);
  }
  const shape=backend.session.inputMetadata?.[0]?.shape||[];
  const pad=16;
  const work=side=>Math.ceil(w/(side-2*pad))*Math.ceil(h/(side-2*pad))*side*side;
  const side=Number(shape[3])||(gpu && work(224)<work(128)?224:128);
  const step=side-2*pad;
  if(step<1||side>512)throw Error('此模型输入尺寸不兼容');
  const ctx=src.getContext('2d');
  const rgba=ctx.getImageData(x,y,w,h).data,plane=side*side;
  const data=new Float32Array(plane*3);
  const hostTotal=Math.ceil(w/step)*Math.ceil(h/step);let total=hostTotal;
  let done=0;
  const report=()=>progress((gpu?'WebGPU':'CPU')+' · '+done+'/'+total+' 块');
  report();
  if(gpu && !hostTiles.has(id)){
    try{
      const {gpuTiles}=await import('./comic-gpu-tiles.js');
      const maxSide=320;
      const tileSide=length=>{
        const count=Math.ceil(length/(maxSide-2*pad));
        return 8*Math.ceil((Math.ceil(length/count)+2*pad)/8);
      };
      const tw=Number(shape[3])||tileSide(w),th=Number(shape[2])||tileSide(h);
      total=Math.ceil(w/(tw-2*pad))*Math.ceil(h/(th-2*pad));report();
      const canvas=await gpuTiles(backend,rgba,w,h,tw,th,pad,scale,false,()=>{done++;report();},check);
      progress('正在保存增强页');
      return {canvas,device:backend.half?'WebGPU · FP16':'WebGPU'};
    }catch(error){
      check();
      if(backend.fast){
        skipSpanFast=true;await active.session.release();active=null;
        return upscale(id,src,x,y,w,h,preferGpu,progress,check);
      }
      console.warn('Comic WebGPU tile I/O',id,error.message);hostTiles.add(id);total=hostTotal;done=0;report();
    }
  }
  const result=new OffscreenCanvas(w*scale,h*scale),dest=result.getContext('2d');
  for(let top=0;top<h;top+=step)for(let left=0;left<w;left+=step){
    if(done)await new Promise(resolve=>setTimeout(resolve,0));
    check();
    for(let j=0;j<side;j++)for(let i=0;i<side;i++){
      const p=4*(Math.min(h-1,Math.max(0,top+j-pad))*w+Math.min(w-1,Math.max(0,left+i-pad)));
      for(let k=0;k<3;k++)data[k*plane+j*side+i]=rgba[p+k]/255;
    }
    async function infer({ort,session}){
      const feeds={[session.inputNames[0]]:new ort.Tensor('float32',data,[1,3,side,side])};
      try{return (await session.run(feeds))[session.outputNames[0]];}
      finally{for(const input of Object.values(feeds))input.dispose();}
    }
    let tensor;
    try{tensor=await infer(backend);}
    catch(error){
      if(!gpu)throw error;
      console.warn('Comic WebGPU',id,error.message);failedGpu.add(id);gpu=false;progress('WebGPU 推理失败，切换 CPU');
      backend=await openSession(id,false);report();tensor=await infer(backend);
    }
    const sw=side*scale;
    if(tensor.dims[3]!==sw||tensor.dims[2]!==sw)throw Error('模型输出尺寸不匹配');
    const rgb=tensor.data;
    const tile=dest.createImageData(Math.min(step,w-left)*scale,Math.min(step,h-top)*scale);
    for(let j=0;j<tile.height;j++)for(let i=0;i<tile.width;i++){
      const p=(j+pad*scale)*sw+i+pad*scale,d=(j*tile.width+i)*4;
      for(let k=0;k<3;k++)tile.data[d+k]=255*rgb[k*sw*sw+p];
      tile.data[d+3]=rgba[4*((top+Math.floor(j/scale))*w+left+Math.floor(i/scale))+3];
    }
    dest.putImageData(tile,left*scale,top*scale);tensor.dispose();done++;report();
  }
  progress('正在保存增强页');
  return {canvas:result,device:gpu?'WebGPU':'CPU'};
}

// Keep RGB planes on the same GPUDevice as ONNX Runtime. Only the finished page is mapped.
const pipelines=new WeakMap();
function kernels(device){
  if(pipelines.has(device))return pipelines.get(device);
  const common=`struct Tile { w:u32,h:u32,x:u32,y:u32,tw:u32,th:u32,pad:u32,scale:u32 }
    @group(0) @binding(0) var<uniform> t:Tile;
    @group(0) @binding(1) var<storage,read> source:array<u32>;`;
  const compile=code=>device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code:common+code}),entryPoint:'main'}});
  const input=compile(`@group(0) @binding(2) var<storage,read_write> planes:array<f32>;
    @compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) i:vec3u){
      if(i.x>=t.tw || i.y>=t.th){return;}
      let pt=clamp(vec2i(i.xy+vec2u(t.x,t.y))-vec2i(i32(t.pad)),vec2i(0),vec2i(i32(t.w)-1,i32(t.h)-1));
      let pixel=source[u32(pt.y)*t.w+u32(pt.x)];
      for(var c=0u;c<3u;c++){planes[c*t.tw*t.th+i.y*t.tw+i.x]=f32((pixel>>(8u*c))&255u)/255.;}
    }`);
  function stitch(bytes){
    const read=bytes?'((planes[k/4u]>>(8u*(k%4u)))&255u)':'u32(round(clamp(planes[k],0.,1.)*255.))';
    return compile(`@group(0) @binding(2) var<storage,read> planes:array<${bytes?'u32':'f32'}>;
      @group(0) @binding(3) var<storage,read_write> page:array<u32>;
      @compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) i:vec3u){
        let size=min((vec2u(t.tw,t.th)-vec2u(t.pad*2u)),vec2u(t.w-t.x,t.h-t.y))*t.scale;
        if(any(i.xy>=size)){return;}
        let pt=vec2u(t.x,t.y)*t.scale+i.xy;
        let stride=t.tw*t.scale;let offset=(i.y+t.pad*t.scale)*stride+i.x+t.pad*t.scale;
        var pixel=source[(pt.y/t.scale)*t.w+pt.x/t.scale]&0xff000000u;
        for(var c=0u;c<3u;c++){let k=c*stride*t.th*t.scale+offset;pixel|=${read}<<(8u*c);}
        page[pt.y*t.w*t.scale+pt.x]=pixel;
      }`);
  }
  const ready=Promise.all([input,stitch(false),stitch(true)]);pipelines.set(device,ready);return ready;
}
export async function gpuTiles({ort,session},rgba,w,h,tw,th,pad,scale,bytes,advance,check){
  const device=ort.env.webgpu.device,dx=tw-2*pad,dy=th-2*pad;
  const [pack,floats,octets]=await kernels(device),stitch=bytes?octets:floats;
  const buffers=[],tensors=[];
  const make=(size,usage)=>{const b=device.createBuffer({size,usage});buffers.push(b);return b;};
  const U=globalThis.GPUBufferUsage;
  device.pushErrorScope('out-of-memory');device.pushErrorScope('validation');
  try{
    const n=rgba.byteLength*scale*scale;
    if(n>device.limits.maxStorageBufferBindingSize)throw Error('GPU 页面超出限制');
    const src=make(rgba.byteLength,U.STORAGE|U.COPY_DST),info=make(32,U.UNIFORM|U.COPY_DST);
    const input=make(tw*th*12,U.STORAGE|U.COPY_SRC|U.COPY_DST);
    const output=make(tw*th*scale*scale*(bytes?3:12),U.STORAGE|U.COPY_SRC|U.COPY_DST);
    const page=make(n,U.STORAGE|U.COPY_SRC),read=make(n,U.COPY_DST|U.MAP_READ);
    device.queue.writeBuffer(src,0,rgba);
    function tensor(buffer,type,factor){
      const t=ort.Tensor.fromGpuBuffer(buffer,{dataType:type,dims:[1,3,th*factor,tw*factor]});tensors.push(t);return t;
    }
    const feeds={[session.inputNames[0]]:tensor(input,'float32',1)};
    if(session.inputNames.includes('alpha')){feeds.alpha=new ort.Tensor('float32',Float32Array.of(1),[]);tensors.push(feeds.alpha);}
    const fetches={[session.outputNames[0]]:tensor(output,bytes?'uint8':'float32',scale)};
    function dispatch(pipeline,resources){
      const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:resources.map((buffer,binding)=>({binding,resource:{buffer}}))});
      return (width,height)=>{const enc=device.createCommandEncoder(),pass=enc.beginComputePass();
        pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));pass.end();device.queue.submit([enc.finish()]);};
    }
    const upload=dispatch(pack,[info,src,input]),draw=dispatch(stitch,[info,src,output,page]);
    let outstanding=0;
    async function flush(){
      await device.queue.onSubmittedWorkDone();check();
      while(outstanding>0){advance();outstanding--;}
    }
    for(let y=0;y<h;y+=dy)for(let x=0;x<w;x+=dx){
      check();device.queue.writeBuffer(info,0,new Uint32Array([w,h,x,y,tw,th,pad,scale]));
      upload(tw,th);await session.run(feeds,fetches);draw(Math.min(dx,w-x)*scale,Math.min(dy,h-y)*scale);
      if(++outstanding===2)await flush();
    }
    if(outstanding)await flush();
    const enc=device.createCommandEncoder();enc.copyBufferToBuffer(page,0,read,0,n);device.queue.submit([enc.finish()]);
    await read.mapAsync(globalThis.GPUMapMode.READ);check();
    const canvas=new OffscreenCanvas(w*scale,h*scale);
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(read.getMappedRange()),canvas.width,canvas.height),0,0);
    read.unmap();return canvas;
  }finally{
    for(const t of tensors)t.dispose();for(const b of buffers)b.destroy();
    const invalid=await device.popErrorScope(),oom=await device.popErrorScope();
    if(invalid || oom)throw Error((invalid||oom).message);
  }
}

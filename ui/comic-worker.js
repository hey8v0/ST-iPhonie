// Anime4K v3.2 CNN x2 (S & M, MIT, see bundled GLSL shaders) + optional SPAN FP16.
import {pageKey,readPage,savePage} from './comic-page-cache.js';
import {models,upscale} from './comic-models.js';
const surface = (w,h) => new OffscreenCanvas(w,h);
const SHADERS = {
  hq: './anime4k-denoise-x2-m.glsl',
  standard: './anime4k-x2-s.glsl',
  denoise: './anime4k-denoise-x2-s.glsl',
};
let weights, loadedModel;
async function model(name) {
  const key = SHADERS[name] ? name : 'hq';
  if (!weights || loadedModel !== key) {
    const response = await fetch(new URL(SHADERS[key], import.meta.url));
    if (!response.ok) throw Error('漫画超分模型读取失败');
    const source = await response.text();
    const passes = source.split('//!DESC').slice(1, -1).map(pass => {
      const bias = pass.match(/result \+= vec4\(([^)]+)\)/)[1].split(',').map(Number);
      const spatial = [...pass.matchAll(/mat4\(([^)]+)\) \* go_(\d)\(([^,]+), ([^)]+)\)/g)].map(m => ({
        matrix: m[1].split(',').map(Number), negative: m[2] === '1', x: Number(m[3]), y: Number(m[4]),
      }));
      if (spatial.length) return { kind: 'conv', taps: spatial, bias };
      const fusion = [...pass.matchAll(/mat4\(([^)]+)\) \* g_(\d+)/g)].map(m => {
        const idx = Number(m[2]);
        return { matrix: m[1].split(',').map(Number), src: idx >> 1, negative: (idx & 1) === 1 };
      });
      return { kind: 'fuse', taps: fusion, bias };
    });
    if (passes.length < 4 || passes.some((l, i) => l.kind === 'conv' ? l.taps.length !== (i ? 18 : 9) : l.taps.length < 4)) {
      throw Error('漫画模型不完整');
    }
    loadedModel = key;
    weights = passes;
  }
  return weights;
}

function bounds(data,w,h) {
  let left=w, top=h, right=-1, bottom=-1;
  for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const i=(y*w+x)*4;
    if (data[i+3]<16 || Math.min(data[i],data[i+1],data[i+2])>=245) continue;
    left=Math.min(left,x); right=Math.max(right,x); top=Math.min(top,y); bottom=y;
  }
  if(right<left) return [0,0,w,h];
  const pad=3;
  left=Math.max(0,left-pad);top=Math.max(0,top-pad);
  return [left,top,Math.min(w,right+1+pad)-left,Math.min(h,bottom+1+pad)-top];
}

function denoise(img,amount) {
  if (!amount) return;
  const {width:w,height:h,data}=img, src=data.slice();
  for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++) {
    const i=4*(y*w+x);
    for(let c=0;c<3;c++) {
      const center=src[i+c]; let sum=2*center,count=2;
      for(const off of [-4,4,-4*w,4*w]) {
        const neighbor=src[i+c+off];
        if(Math.abs(center-neighbor)<=amount*6) {sum+=neighbor;count++;}
      }
      data[i+c]=sum/count;
    }
  }
}

function cpu(pixels,layers,base) {
  const {width:w,height:h,data}=pixels, len=data.length;
  const needsHistory = layers.some(l => l.kind === 'fuse');
  let input=Float32Array.from(data,v=>v/255), output=new Float32Array(len);
  const history = [];
  for(const [index,layer] of layers.entries()) {
    if (layer.kind === 'fuse') {
      output = new Float32Array(len);
      for (let p = 0; p < len; p += 4) {
        output.set(layer.bias, p);
        for (const tap of layer.taps) {
          const src = history[tap.src];
          for (let c = 0; c < 4; c++) {
            const v = src[p + c], a = Math.max(0, tap.negative ? -v : v);
            if (a) for (let k = 0; k < 4; k++) output[p + k] += tap.matrix[c * 4 + k] * a;
          }
        }
      }
      input = output;
      continue;
    }
    if (needsHistory) output = new Float32Array(len);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const p=4*(y*w+x); output.set(layer.bias,p);
      for(const tap of layer.taps) {
        const xx=Math.min(w-1,Math.max(0,x+tap.x)), yy=Math.min(h-1,Math.max(0,y+tap.y));
        for(let c=0;c<4;c++) {
          const v=input[4*(yy*w+xx)+c], a=index?Math.max(0,tap.negative?-v:v):v;
          if(a) for(let k=0;k<4;k++) output[p+k]+=tap.matrix[c*4+k]*a;
        }
      }
    }
    if (needsHistory) { history.push(output); input = output; }
    else [input,output]=[output,input];
  }
  for(let y=0;y<2*h;y++) for(let x=0;x<2*w;x++) {
    const d=input[4*((y>>1)*w+(x>>1))+(y%2)*2+x%2]*255, i=(y*2*w+x)*4;
    for(let c=0;c<3;c++) base.data[i+c]+=d;
  }
}

let engine;
function releaseGL(){
  engine?.gl.getExtension('WEBGL_lose_context')?.loseContext();
  engine=null;
}
function gpu(pixels,layers,base,out){
  const w=pixels.width,h=pixels.height;
  if(engine?.gl.isContextLost() || (engine && engine.layers!==layers))releaseGL();
  if(!engine){
    const canvas=surface(2*w,2*h),gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:false,antialias:false});
    if(!gl)return false;
    const hasHalf = !!gl.getExtension('EXT_color_buffer_half_float');
    const hasFloat = !!gl.getExtension('EXT_color_buffer_float');
    if(!hasFloat && !hasHalf){gl.getExtension('WEBGL_lose_context')?.loseContext();return false;}
    const internalFormat = hasHalf ? gl.RGBA16F : gl.RGBA32F;
    const pixelType = hasHalf ? gl.HALF_FLOAT : gl.FLOAT;
    const hasFuse = layers.some(l => l.kind === 'fuse');
    engine={gl,canvas,layers,internalFormat,pixelType,hasFuse};
    function shader(type,source){
      const sh=gl.createShader(type);gl.shaderSource(sh,source);gl.compileShader(sh);
      if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error('shader');
      return sh;
    }
    const vertex=shader(gl.VERTEX_SHADER,'#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}');
    function program(uniforms,body){
      const fragment=shader(gl.FRAGMENT_SHADER,'#version 300 es\nprecision highp float;'+uniforms+'out vec4 color;void main(){ivec2 p=ivec2(gl_FragCoord.xy);'+body+'}');
      const prog=gl.createProgram();gl.attachShader(prog,vertex);gl.attachShader(prog,fragment);gl.linkProgram(prog);gl.deleteShader(fragment);
      if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error('program');
      return prog;
    }
    engine.programs=layers.map((layer,index)=>{
      if(layer.kind==='fuse'){
        const count=Math.max(...layer.taps.map(t=>t.src))+1;
        const uniforms='uniform highp sampler2D '+Array.from({length:count},(_,i)=>'t'+i).join(',')+';';
        const fetches=Array.from({length:count},(_,i)=>`vec4 v${i}=texelFetch(t${i},p,0);`).join('');
        const terms=layer.taps.map(t=>`mat4(${t.matrix.map(n=>n.toExponential(9)).join(',')})*max(${t.negative?'-':''}v${t.src},vec4(0))`);
        const prog=program(uniforms,`${fetches}color=vec4(${layer.bias.join(',')})+${terms.join('+')};`);
        gl.useProgram(prog);
        for(let i=0;i<count;i++)gl.uniform1i(gl.getUniformLocation(prog,'t'+i),i);
        return prog;
      }
      const terms=layer.taps.map(t=>{
        const v=`texelFetch(img,clamp(p+ivec2(${t.x},${t.y}),ivec2(0),textureSize(img,0)-1),0)`;
        return `mat4(${t.matrix.map(n=>n.toExponential(9)).join(',')})*${index?`max(${t.negative?'-':''}${v},vec4(0))`:v}`;
      });
      return program('uniform highp sampler2D img;',`color=vec4(${layer.bias.join(',')})+${terms.join('+')};`);
    });
    engine.finish=program('uniform highp sampler2D img,base;','p.y=textureSize(base,0).y-1-p.y;float d=texelFetch(img,p/2,0)[(p.y%2)*2+p.x%2];color=texelFetch(base,p,0)+vec4(d,d,d,0);');
    gl.useProgram(engine.finish);gl.uniform1i(gl.getUniformLocation(engine.finish,'img'),0);gl.uniform1i(gl.getUniformLocation(engine.finish,'base'),1);
    const makeTex=()=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);for(const filter of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,filter,gl.NEAREST);return t;};
    engine.srcTex=makeTex();
    engine.baseTex=makeTex();
    const featureCount=hasFuse?layers.length:2;
    engine.featTex=Array.from({length:featureCount},makeTex);
    engine.fb=gl.createFramebuffer();
  }
  const {gl,canvas,srcTex,baseTex,featTex,fb,programs,finish,internalFormat,pixelType,hasFuse}=engine;
  if(canvas.width!==2*w || canvas.height!==2*h){canvas.width=2*w;canvas.height=2*h;}
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,srcTex);
  const resized=engine.w!==w || engine.h!==h;
  if(resized)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,pixels.data);
  else gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels.data);
  if(resized){
    for(const t of featTex){gl.bindTexture(gl.TEXTURE_2D,t);gl.texImage2D(gl.TEXTURE_2D,0,internalFormat,w,h,0,gl.RGBA,pixelType,null);}
    engine.w=w;engine.h=h;
  }
  gl.viewport(0,0,w,h);gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  let src=srcTex;
  programs.forEach((prog,i)=>{
    const layer=layers[i];
    const dest=hasFuse?featTex[i]:featTex[i%2];
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,dest,0);
    if(layer.kind==='fuse'){
      for(let k=0;k<i;k++){gl.activeTexture(gl.TEXTURE0+k);gl.bindTexture(gl.TEXTURE_2D,featTex[k]);}
    }else{
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,src);
    }
    gl.useProgram(prog);gl.drawArrays(gl.TRIANGLES,0,3);
    src=dest;
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,src);
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,baseTex);
  if(!resized)gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,base);
  else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,base);
  gl.viewport(0,0,2*w,2*h);gl.useProgram(finish);gl.drawArrays(gl.TRIANGLES,0,3);
  if(gl.getError()!==gl.NO_ERROR || gl.isContextLost())throw Error('WebGL');
  out.save();out.globalCompositeOperation='copy';out.drawImage(canvas,0,0);out.restore();return true;
}

let latest=0,queue=Promise.resolve();
self.onmessage=({data})=>{
  latest=data.job;
  if(data.cancel)return;
  queue=queue.then(()=>latest===data.job && run(data));
};
async function run({job,blob,settings:s,key}){
  const check=()=>{if(job!==latest)throw Error('已取消');};
  async function encode(canvas){
    if(s.preview && !s.preload){
      const frame=await createImageBitmap(canvas);
      if(job!==latest){frame.close();check();}
      self.postMessage({job,frame},[frame]);
    }
    return canvas.convertToBlob();
  }
  let diskKey;
  const post=data=>{
    check();self.postMessage({...data,job});
    if(diskKey && data.blob && !data.skipped && !data.disk)savePage(diskKey,data,s).catch(()=>{});
  };
  try {
    if(s.persist){
      try{
        diskKey=await pageKey(key,blob);const cached=await readPage(diskKey);
        if(cached){post({...cached,disk:true});return;}
      }catch{/* Private mode and storage limits still allow live rendering. */}
    }
    check();const bitmap=await createImageBitmap(blob);
    try {
      const w=bitmap.width,h=bitmap.height;
      if(w*h>12000000) throw Error('本页过大，已保留原图');
      const src=surface(w,h), ctx=src.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
      const [x,y,width,height]=s.trim?bounds(ctx.getImageData(0,0,w,h).data,w,h):[0,0,w,h];
      const modelId=models[s.model]?s.model:(SHADERS[s.model]?s.model:'hq');
      const enhance=s.ai && !(s.skip && Math.min(width,height)>=1080);
      if(!enhance && width===w && height===h) { post({blob,skipped:true,hd:s.ai && !enhance});return; }
      if(enhance && !models[modelId] && width*height>4000000) throw Error('本页超出超分尺寸上限，已保留原图');
      if(enhance && models[modelId]){
        const {canvas,device}=await upscale(modelId,src,x,y,width,height,s.device!=='cpu',progress=>post({progress}),check);
        post({blob:await encode(canvas),device:device+' · '+models[modelId].name,rect:[x,y,width,height],original:[w,h]});return;
      }
      const output=surface(width*(enhance?2:1),height*(enhance?2:1)), out=output.getContext('2d');
      const pixels=ctx.getImageData(x,y,width,height);
      if(enhance && modelId!=='hq' && s.noise) {denoise(pixels,s.noise); ctx.putImageData(pixels,x,y);}
      out.drawImage(src,x,y,width,height,0,0,output.width,output.height);
      let device='';
      if(enhance) {
        const layers=await model(modelId);
        let accelerated=false;
        if(s.device!=='cpu'){try{accelerated=gpu(pixels,layers,output,out);}catch{releaseGL();}}
        if(accelerated) device=modelId==='hq'?'GPU · 高清动漫 ×2':'GPU · 轻量 ×2';
        else {const base=out.getImageData(0,0,output.width,output.height);cpu(pixels,layers,base);out.putImageData(base,0,0);device=modelId==='hq'?'CPU · 高清动漫 ×2':'CPU · 轻量 ×2';}
      }
      post({blob:await encode(output),device,rect:[x,y,width,height],original:[w,h]});
    } finally {bitmap.close();}
  } catch(error) {if(job===latest)post({error:error.message});}
};

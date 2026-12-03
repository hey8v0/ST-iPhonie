// Anime4K v3.2 CNN x2 S (MIT, see the bundled original shader).
import {models,upscale} from './comic-models.js';
const surface = (w,h) => new OffscreenCanvas(w,h);
let weights, loadedModel;
async function model(name) {
  if (!weights || loadedModel !== name) {
    const response = await fetch(new URL(name==='denoise'?'./anime4k-denoise-x2-s.glsl':'./anime4k-x2-s.glsl', import.meta.url));
    if (!response.ok) throw Error('漫画超分模型读取失败');
    const source = await response.text();
    loadedModel=name;
    weights = source.split('//!DESC').slice(1,-1).map(pass => ({
      taps: [...pass.matchAll(/mat4\(([^)]+)\) \* go_(\d)\(([^,]+), ([^)]+)\)/g)].map(m => ({
        matrix:m[1].split(',').map(Number), negative:m[2]==='1', x:Number(m[3]), y:Number(m[4])
      })),
      bias:pass.match(/result \+= vec4\(([^)]+)\)/)[1].split(',').map(Number)
    }));
    if (weights.length!==4 || weights.some((l,i)=>l.taps.length!==(i?18:9))) throw Error('漫画模型不完整');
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
  const {width:w,height:h,data}=pixels;
  let input=Float32Array.from(data,v=>v/255), output=new Float32Array(input.length);
  for(const [index,layer] of layers.entries()) {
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
    [input,output]=[output,input];
  }
  for(let y=0;y<2*h;y++) for(let x=0;x<2*w;x++) {
    const d=input[4*((y>>1)*w+(x>>1))+(y%2)*2+x%2]*255, i=(y*2*w+x)*4;
    for(let c=0;c<3;c++) base.data[i+c]+=d;
  }
}

function gpu(pixels,layers,base) {
  const {width:w,height:h}=pixels, gl=surface(w,h).getContext('webgl2');
  if(!gl) return false;
  try {
    if(!gl.getExtension('EXT_color_buffer_float')) return false;
    const shader=(type,src)=>{
      const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error('超分着色器不可用');
      return s;
    };
    const vert=shader(gl.VERTEX_SHADER,'#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}');
    const texture=(data)=>{
      const t=gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,t);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,w,h,0,gl.RGBA,gl.FLOAT,data);
      return t;
    };
    let src=texture(Float32Array.from(pixels.data,v=>v/255)), dst=texture(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,gl.createFramebuffer());
    for(const [index,layer] of layers.entries()) {
      const terms=layer.taps.map(t=>{
        const value='texelFetch(img,clamp(p+ivec2('+t.x+','+t.y+'),ivec2(0),textureSize(img,0)-1),0)';
        return 'mat4('+t.matrix.map(v=>v.toExponential(9)).join(',')+')*'+(index?'max('+ (t.negative?'-':'')+value+',vec4(0))':value);
      });
      const frag=shader(gl.FRAGMENT_SHADER,'#version 300 es\nprecision highp float;uniform highp sampler2D img;out vec4 color;void main(){ivec2 p=ivec2(gl_FragCoord.xy);color=vec4('+layer.bias.join(',')+')+'+terms.join('+')+';}');
      const prog=gl.createProgram();gl.attachShader(prog,vert);gl.attachShader(prog,frag);gl.linkProgram(prog);
      if(!gl.getProgramParameter(prog,gl.LINK_STATUS)) return false;
      gl.useProgram(prog);gl.bindTexture(gl.TEXTURE_2D,src);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,dst,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) return false;
      gl.drawArrays(gl.TRIANGLES,0,3);[src,dst]=[dst,src];
    }
    const result=new Float32Array(w*h*4);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.FLOAT,result);
    if(gl.getError()!==gl.NO_ERROR || gl.isContextLost()) return false;
    for(let y=0;y<h*2;y++) for(let x=0;x<w*2;x++) {
      const d=255*result[4*((y>>1)*w+(x>>1))+2*(y%2)+x%2], i=4*(y*w*2+x);
      for(let c=0;c<3;c++) base.data[i+c]+=d;
    }
    return true;
  } finally { gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}

self.onmessage=async({data:{blob,settings:s}})=>{
  try {
    const bitmap=await createImageBitmap(blob);
    try {
      const w=bitmap.width,h=bitmap.height;
      if(w*h>12000000) throw Error('本页过大，已保留原图');
      const src=surface(w,h), ctx=src.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
      const [x,y,width,height]=s.trim?bounds(ctx.getImageData(0,0,w,h).data,w,h):[0,0,w,h];
      const enhance=s.ai && !(s.skip && Math.min(width,height)>=1080 && s.noise<=1);
      if(!enhance && width===w && height===h) { self.postMessage({blob,skipped:true,hd:s.ai && !enhance});return; }
      if(enhance && !models[s.model] && width*height>4000000) throw Error('本页超出超分尺寸上限，已保留原图');
      if(enhance && models[s.model]){
        const {blob,device}=await upscale(s.model,src,x,y,width,height,s.device!=='cpu',progress=>self.postMessage({progress}));
        self.postMessage({blob,device:device+' · '+models[s.model].name,rect:[x,y,width,height],original:[w,h]});return;
      }
      const output=surface(width*(enhance?2:1),height*(enhance?2:1)), out=output.getContext('2d');
      const pixels=ctx.getImageData(x,y,width,height);
      if(enhance) {denoise(pixels,s.noise); ctx.putImageData(pixels,x,y);}
      out.drawImage(src,x,y,width,height,0,0,output.width,output.height);
      let device='';
      if(enhance) {
        const layers=await model(s.model), base=out.getImageData(0,0,output.width,output.height);
        let accelerated=false;
        if(s.device!=='cpu'){try{accelerated=gpu(pixels,layers,base);}catch{/* Use the same weights on CPU. */}}
        if(accelerated) device='GPU';
        else {cpu(pixels,layers,base);device='CPU';}
        out.putImageData(base,0,0);
      }
      self.postMessage({blob:await output.convertToBlob(),device,rect:[x,y,width,height],original:[w,h]});
    } finally {bitmap.close();}
  } catch(error) {self.postMessage({error:error.message});}
};

/** Build the pinned SPAN FP16 graph from its verified FP32 weights. The layout
 * contains ONNX metadata and source byte offsets, so both paths share one download. */
export async function spanHalfGraph(original){
  if(typeof Float16Array==='undefined')return null;
  const response=await fetch(new URL('./span-fp16.layout',import.meta.url));
  if(!response.ok)throw Error('SPAN 布局读取失败');
  const recipe=new Uint8Array(await response.arrayBuffer()),header=new DataView(recipe.buffer);
  const src=new DataView(original),result=new Uint8Array(header.getUint32(0,true));
  const dst=new DataView(result.buffer),half=new Float16Array(1),bits=new Uint16Array(half.buffer);
  let cursor=4,offset=0;
  function word(){const value=header.getUint32(cursor,true);cursor+=4;return value;}
  while(cursor<recipe.length){
    const size=word();result.set(recipe.subarray(cursor,cursor+size),offset);offset+=size;cursor+=size;
    if(cursor===recipe.length)break;
    const start=word(),count=word();
    for(let i=0;i<count;i++){
      const value=src.getFloat32(start+i*4,true);
      half[0]=value!==0 && Math.abs(value)<1e-7?Math.sign(value)*1e-7:value;
      dst.setUint16(offset,bits[0],true);offset+=2;
    }
  }
  if(offset!==result.length)throw Error('SPAN 布局与权重不匹配');
  return result;
}

// This export reuses the input's dimension names for a 2x output. Give the two
// output dimensions independent names before ORT applies its NHWC transform.
export function spanFloatGraph(original){
  const bytes=new Uint8Array(original.slice(0)),at=1654996;
  const record=new Uint8Array([10,6,111,117,116,112,117,116,18,43,10,41,8,1,18,37,10,12,18,10,98,97,116,99,104,95,115,105,122,101,10,2,8,3,10,8,18,6,104,101,105,103,104,116,10,7,18,5,119,105,100,116,104]);
  if(!record.every((v,i)=>bytes[at+i]===v))throw Error('SPAN 输出描述不匹配');
  const encoder=new TextEncoder();
  bytes.set(encoder.encode('out_hh'),at+38);bytes.set(encoder.encode('out_w'),at+48);
  return bytes;
}

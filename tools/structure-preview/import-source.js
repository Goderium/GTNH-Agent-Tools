// One local dispatcher for browser files, drops, pasted shapes and the command-line bridge.
function createStructureReaders(){
/* IMPORT ADAPTERS */
const maxInput=128*1024*1024;
const check=(condition,message)=>{if(!condition)throw Error(message)};
const sig=b=>String.fromCharCode(...b.subarray(0,4));
const title=name=>name.replace(/^.*[\\/]/,"").replace(/(?:\.bin)?\.[^.]+$/i,"") || "导入结构";
async function expand(bytes,format,limit=maxInput){
  const chunks=[];
  let total=0;
  try{
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
    const reader=stream.getReader();
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.length;
      if(total>limit){await reader.cancel();throw Error("超过大小限制")}
      chunks.push(value);
    }
  }catch(e){throw Error("压缩内容损坏、不完整或超出解压限制（"+format+"）")}
  const result=new Uint8Array(total);
  let at=0;
  for(const chunk of chunks){result.set(chunk,at);at+=chunk.length}
  return result;
}
function crc32(bytes){
  let c=-1;
  for(let i=0;i<bytes.length;i++){
    c^=bytes[i];
    for(let k=0;k<8;k++)c=(c>>>1)^(c&1?0xedb88320:0);
  }
  return ~c>>>0;
}
// A GT structure ZIP is just a transport for two specifically named binary members.
// Do not extract paths, follow links or load arbitrary other material from it.
async function zipMembers(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
  const ok=test=>check(test,"GT 结构 ZIP 目录不完整或格式不支持");
  let end=bytes.length-22;
  while(end>=Math.max(0,bytes.length-65557) && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length))end--;
  ok(end>=Math.max(0,bytes.length-65557) && !u32(end+4) && u16(end+8)===u16(end+10));
  let cursor=u32(end+16);
  const entries=u16(end+10),members=[];
  ok(cursor+u32(end+12)===end && entries<=4096);
  for(let i=0;i<entries;i++){
    const pos=cursor;
    ok(pos+46<=end && u32(pos)===0x02014b50);
    const size=u16(pos+28);
    cursor+=46+size+u16(pos+30)+u16(pos+32);
    ok(cursor<=end);
    const path=new TextDecoder().decode(bytes.subarray(pos+46,pos+46+size));
    const name=path.split(/[\\/]/).at(-1);
    if(!/^star_(?:that_never_was|rings)\.bin(?:\.gz)?$/i.test(name))continue;
    const compressed=u32(pos+20),length=u32(pos+24),start=u32(pos+42),method=u16(pos+10);
    ok(members.length<2 && length<=16000000 && !(u16(pos+8)&1) && [0,8].includes(method));
    ok(start+30<=end && u32(start)===0x04034b50 && u16(start+8)===method);
    const at=start+30+u16(start+26)+u16(start+28);
    ok(at+compressed<=end);
    const payload=bytes.subarray(at,at+compressed);
    const data=method===8?await expand(payload,"deflate-raw",length):payload;
    check(data.length===length && crc32(data)===u32(pos+16),"GT 结构 ZIP 成员校验失败");
    members.push({name,bytes:data});
  }
  check(members.length,"ZIP 里没有 star_that_never_was.bin.gz 或 star_rings.bin.gz");
  return members;
}
function decorate(model,opts){
  const palette=opts.palette || {},atlas=opts.tiles || {};
  let textured=0;
  const names=new Map();
  for(const [key,mat] of Object.entries(model.materials)){
    const tile=mat.vanillaTile;
    if(tile){
      const faces=typeof tile==="string"?{default:tile}:tile;
      const base=atlas[faces.default];
      if(typeof base==="string" && base.startsWith("data:image/png;base64,")){
        mat.texture=base;
        for(const [side,id] of Object.entries(faces)){
          if(side!=="default" && typeof atlas[id]==="string")(mat.faces??={})[side]=atlas[id];
        }
        if(mat.surface==="glass")mat.opacity=1;
      }
    }
    const alias=[key,mat.canonicalBlock,mat.block].find(k=>k && Object.hasOwn(palette,k));
    if(alias)Object.assign(mat,palette[alias]);
    else if(mat.block){
      const group=names.get(mat.name) || [];
      group.push([key,mat]);
      names.set(mat.name,group);
    }
    if(mat.texture || Object.keys(mat.faces || {}).length)textured++;
  }
  // Distinguish e.g. three log axes or stair directions in the inspector.
  for(const matches of names.values()){
    if(matches.length<2)continue;
    for(const [key,mat] of matches){
      const props=Object.entries(mat.properties || {}).map(([k,v])=>k+"="+v).join(", ");
      mat.name+=" · "+(props || (mat.legacyId!=null ? mat.legacyId+":"+mat.meta : key));
    }
  }
  if(textured)model.initialStyle="texture";
  return model;
}
async function assetLibrary(source){
  if(!source || typeof source!=="string")return source;
  const bytes=Uint8Array.from(atob(source),char=>char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(await expand(bytes,"gzip",16000000)));
}
async function read(entries,opts={}){
  check(entries.length>0 && entries.length<=2,"一次导入一份投影或一组 STAR / STRG 配套文件");
  check(entries.every(e=>e.bytes instanceof Uint8Array && e.bytes.length && e.bytes.length<=maxInput),
        "请选择非空文件，单个文件上限 128 MiB");
  const original=entries[0].name;
  const zip=entries.length===1 && sig(entries[0].bytes)==="PK\u0003\u0004";
  if(zip)entries=await zipMembers(entries[0].bytes);
  let main=null,rings=null,mainName;
  for(const entry of entries){
    const {name}=entry;
    let bytes=entry.bytes;
    const gzip=bytes[0]===31 && bytes[1]===139;
    const zlib=bytes[0]===120 && !(bytes[1]&32) && (bytes[0]*256+bytes[1])%31===0;
    if(gzip || zlib)bytes=await expand(bytes,gzip?"gzip":"deflate",entries.length===1 && !zip?maxInput:16000000);
    const tag=sig(bytes);
    if(tag==="STAR" || tag==="STRG"){
      if(tag==="STAR"){
        check(!main,"主体 STAR 重复，请选一份主体和一份星环");main=bytes;mainName=name;
      }else{check(!rings,"星环 STRG 重复，请选一份主体和一份星环");rings=bytes}
      continue;
    }
    check(!zip && entries.length===1,"多选仅用于配套的 STAR 和 STRG 资源");
    if((bytes[0]===10 && bytes[1]===0) || /\.(?:litematic|schematic|schem|nbt)$/i.test(name))
      return decorate(blueprintNBT.decode(bytes,title(name),{...opts,architecture:await assetLibrary(opts.architecture)}),opts);
    check(!gzip && !zlib && !/\.bin(?:\.gz)?$/i.test(name),"未知二进制结构，需要 NBT、STAR 或 STRG 签名");
    const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    // A standalone StructureLib initializer starts with two braces, including when
    // the first rows are on other lines. A JSON project always starts with a key.
    if(/^\s*\{\s*(?:"|})/.test(text) || /\.json$/i.test(name)){
      const doc=JSON.parse(text);
      const model=doc?.format==="gtnh-preview-project"?doc.structure:doc;
      if(model?.materials)blueprintShapes.attach(model,await assetLibrary(opts.architecture));
      return doc;
    }
    return decorate(gtImport.text(text,title(name),opts),opts);
  }
  const doc=gtImport.binary(main,rings,title(zip?original:mainName || original),opts);
  doc.importInfo={format:main?(rings?"STAR + STRG":"STAR"):"STRG"};
  return decorate(doc,opts);
}
return {read,maxInput,tiles:()=>blueprintMaterials.tileNames(),architecture:architectureShapes,attach:blueprintShapes.attach};
}

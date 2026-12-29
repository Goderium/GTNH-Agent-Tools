// Synthetic Java Edition inputs. No game files, packages, or filesystem writes.
"use strict";
const assert=require("node:assert/strict");
const {gzipSync,deflateSync}=require("node:zlib");
const reader=require("./import-cli.cjs")();
const join=(...parts)=>Buffer.concat(parts), byte=n=>Buffer.from([n]);
function word(value){const b=Buffer.alloc(2);b.writeInt16BE(value);return b}
function int(value){const b=Buffer.alloc(4);b.writeInt32BE(value);return b}
const str=text=>{const bytes=Buffer.from(text);return join(word(bytes.length),bytes)};
const compound=(...tags)=>join(...tags,byte(0));
const named=(type,key,value)=>join(byte(type),str(key),value);
const tag=(name,number)=>named(3,name,int(number));
const text=(name,value)=>named(8,name,str(value));
const data=(name,bytes)=>named(7,name,join(int(bytes.length),Buffer.from(bytes)));
const list=(name,items)=>named(9,name,join(byte(10),int(items.length),...items));
const group=(name,...items)=>named(10,name,compound(...items));
const vec=(name,x,y,z)=>group(name,tag("x",x),tag("y",y),tag("z",z));
const root=(...items)=>group("Schematic",...items);
const size=(w,h=1,d=1)=>join(named(2,"Width",word(w)),named(2,"Height",word(h)),named(2,"Length",word(d)));
const entry=(name,bytes)=>({name,bytes:Buffer.from(bytes)});
const read=(bytes,name="file",opts)=>reader.read([entry(name,bytes)],opts);
function packed(codes,width){
  // Independent oracle using one BigInt, including indices straddling long boundaries.
  let value=0n;
  for(let i=codes.length;i--;)value=(value<<BigInt(width))|BigInt(codes[i]);
  const n=Math.ceil(width*codes.length/64),bytes=Buffer.alloc(8*n);
  for(let i=0;i<n;i++){bytes.writeBigUInt64BE(BigInt.asUintN(64,value),8*i);value>>=64n}
  return named(12,"BlockStates",join(int(n),bytes));
}
const state=(name,...props)=>compound(text("Name",name),group("Properties",...props));
function region(label,position,dimensions,palette,codes){
  return group(label,vec("Position",...position),vec("Size",...dimensions),list("BlockStatePalette",palette),
    packed(codes,Math.max(2,Math.ceil(Math.log2(palette.length)))),
    list("Entities",[compound(tag("unused",1))]));
}
const lite=(...parts)=>root(tag("Version",7),group("Metadata",text("Name","拱廊")),group("Regions",...parts));
function expand(model){
  const cells=new Map();
  for(const [x,y,z,w,h,d,key,p] of model.boxes){
    assert.equal(w*h,1);
    for(let k=0;k<d;k++){
      const coord=[x,y,z+k].join();
      assert(!cells.has(coord));
      cells.set(coord,[key,model.parts[p].name]);
    }
  }
  return cells;
}
async function testLite(){
  for(const count of [2,5,17,33,129,301]){
    const palette=Array.from({length:count},(_,i)=>state(i?"test:m"+i:"air"));
    const codes=Array.from({length:13*4*7},(_,i)=>(i*97+3)%count);
    const source=lite(region("Entities",[8,3,2],[-13,-4,-7],palette,codes));
    const doc=await read(gzipSync(source),"arch.LITEMATIC");
    assert.equal(doc.name,"拱廊");
    assert.deepEqual(doc.importInfo.minimum,[-4,0,-4]);
    const cells=expand(doc);
    let occupied=0;
    for(const [i,code] of codes.entries()){
      const coord=[i%13-4,Math.floor(i/91),Math.floor(i/13)%7-4].join();
      if(code){assert.deepEqual(cells.get(coord),["test:m"+code,"Entities"]);occupied++}
      else assert(!cells.has(coord));
    }
    assert.equal(doc.importInfo.occupied,occupied);
    assert.equal(cells.size,occupied);
    assert.deepEqual((await read(source)).boxes,doc.boxes);
  }
  const palette=[state("air"),state("oak_log",text("axis","x")),state("oak_log",text("axis","z")),state("glass")];
  const left=region("左",[0,0,0],[4,1,1],palette,[1,1,1,1]);
  const right=region("右",[1,0,0],[3,1,1],palette,[0,2,3]);
  const doc=await read(lite(left,right),"two.litematic",{tiles:{glass:"data:image/png;base64,AA=="}});
  assert.equal(doc.importInfo.overlap,2);
  assert.equal(doc.importInfo.replaced,2);
  assert.deepEqual([...expand(doc).values()],[["minecraft:oak_log[axis=x]","左"],["minecraft:oak_log[axis=x]","左"],
    ["minecraft:oak_log[axis=z]","右"],["minecraft:glass","右"]]);
  const [x,z,glass]=Object.values(doc.materials);
  assert.notEqual(x.name,z.name);
  assert.equal(x.vanillaTile.east,"log_oak_top");
  assert.equal(glass.opacity,1);
  assert.equal(doc.initialStyle,"texture");
  const shifted=await read(lite(region("远",[40000,0,0],[1,1,1],palette,[1])));
  assert.deepEqual(shifted.importInfo.minimum,[40000,0,0]);
  assert.deepEqual(shifted.origin,[-40000,0,0]);
  assert.deepEqual(shifted.boxes[0].slice(0,3),[0,0,0]);
  for(const [part,reason] of [
    [region("空",[0,0,0],[1,1,1],palette,[0]),/非空气/],
    [region("错",[0,0,0],[1,1,1],palette.slice(0,2),[3]),/不存在/],
    [region("短",[0,0,0],[34,1,1],palette,[1]),/BlockStates/],
    [region("大",[0,0,0],[65536,65536,1],palette,[1]),/尺寸/]
  ])await assert.rejects(()=>read(lite(part)),reason);
}
async function testClassic(){
  const common=join(size(3),data("Blocks",[44,45,46]),data("Data",[1,2,3]),tag("WEOffsetX",-5),tag("WEOriginY",68));
  const mapping=group("SchematicaMapping",named(2,"example:brick",word(300)),named(2,"minecraft:glass",word(557)));
  const high=data("AddBlocks",[0x12,0x30]),low=data("AddBlocks",[0x21,3]);
  for(const [bytes,nibbles] of [[root(common,high,mapping),"auto"],[root(common,low),"auto"],
      [root(common,high),"high"],[root(common,low,mapping),"low"],[root(common,data("Add",[1,2,3])),"auto"]]){
    const doc=await read(deflateSync(bytes),"a.schematic",{nibbles});
    assert.deepEqual(doc.importInfo.worldOrigin,[0,68,0]);
    assert.deepEqual(doc.importInfo.minimum,[-5,0,0]);
    assert.deepEqual(Object.values(doc.materials).map(m=>[m.legacyId,m.meta]),[[300,1],[557,2],[814,3]]);
  }
  const mapped=await read(root(common,mapping,high));
  assert.equal(Object.values(mapped.materials)[0].block,"example:brick");
  assert.equal(Object.values(mapped.materials)[1].surface,"glass");
  const partial=await read(root(common,data("AddBlocks",[0x21])));
  assert.deepEqual(Object.values(partial.materials).map(v=>v.legacyId),[300,557,46]);
  assert.match(partial.importNotes.join(" "),/尾部/);
  const classic=root(size(2),data("Blocks",[0,1]));
  assert.equal((await read(gzipSync(classic))).importInfo.occupied,1);
  for(const [bytes,message] of [[root(size(3),data("Blocks",[1])),/Blocks/],[root(common,high,low),/同名/],
    [root(common,data("AddBlocks",[1,2,3])),/AddBlocks/],[classic.subarray(0,-1),/不完整/],
    [join(classic,byte(0)),/多余/],[gzipSync(classic).subarray(0,-4),/压缩/],
    [root(size(0)),/不包含/],[root(tag("partial",2)),/不包含/]])await assert.rejects(()=>read(bytes),message);
}
async function testSponge(){
  const palette=group("Palette",tag("minecraft:air",0),tag("minecraft:oak_log[axis=y]",300));
  const offset=named(11,"Offset",join(int(3),int(5),int(-1),int(7)));
  for(const version of [1,2,3]){
    const payload=join(tag("Version",version),size(2),offset);
    const bytes=version===3?root(group("Schematic",payload,group("Blocks",palette,data("Data",[172,2,0])))):
      root(payload,palette,data("BlockData",[172,2,0]));
    const doc=await read(gzipSync(bytes),"example.schem");
    assert.equal(doc.importInfo.version,version);
    assert.deepEqual(doc.boxes,[[5,-1,7,1,1,1,"minecraft:oak_log[axis=y]",0,1]]);
  }
  for(const bytes of [[128],[172,2,0],[1],[128,128,128,128,128]])
    await assert.rejects(()=>read(root(size(1),palette,data("BlockData",bytes))),/Sponge/);
}
async function testDispatcher(){
  const shape='String[][] a={{"A~"}}; String[][] b={{"~B"}};';
  await assert.rejects(()=>read(shape,"multi.java"),e=>e.arrays.join()==="a,b");
  const doc=await read(shape,"multi.java",{array:"b",front:"east",order:"cb"});
  assert.equal(doc.importInfo.order,"cb");
  assert.deepEqual(doc.controller,[0,0,0]);
  assert.deepEqual((await read('{{"~B"}}',"paste.txt",{front:"east",order:"cb"})).boxes,doc.boxes);
  assert.deepEqual(await read(JSON.stringify(doc),"scene.json"),doc);
  await assert.rejects(()=>reader.read([entry("a",shape),entry("b",shape)]),/多选/);
  await assert.rejects(()=>read("PK\x03\x04broken","a.zip"),/ZIP/);
  await assert.rejects(()=>read("STAR","a.bin"),/STAR/);
  await assert.rejects(()=>read(gzipSync("STRG"),"b.bin.gz"),/STRG/);
  await assert.rejects(()=>read(gzipSync("not a structure"),"x.bin.gz"),/未知二进制/);
}
// Shared browser fixtures exercise the same cells through different import paths.
function browserFixtures(){
  return {
    modern:gzipSync(lite(region("大厅",[0,0,0],[2,1,1],[state("air"),state("glass"),state("stone")],[1,2]))),
    classic:gzipSync(root(size(2),data("Blocks",[20,1]),data("Data",[0,0])))
  };
}
module.exports={browserFixtures,nbt:{join,byte,word,int,str,compound,named,tag,text,data,list,group,vec,root,size,packed,state,lite}};
if(require.main===module)(async()=>{
  await testLite();await testClassic();await testSponge();await testDispatcher();
  console.log("Litematica 2–9-bit states, signed regions, MCEdit, Schematica, Sponge, GT and malformed inputs passed");
})().catch(error=>{console.error(error);process.exitCode=1});

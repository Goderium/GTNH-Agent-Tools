// Synthetic Java NBT with a mapped 1.7.10 projection, signed Litematica
// region and Sponge 3 data. No game, archive or third-party NBT packages.
"use strict";
const assert=require("node:assert/strict");
const {gzipSync}=require("node:zlib");
const {nbt}=require("./import-source-test.cjs");
const {join,byte,word,int,compound,named,tag,text,data,list,group,vec,root,size,packed,state,lite}=nbt;
const readers=require("./import-cli.cjs")();
const xyz=(x,y,z)=>[tag("x",x),tag("y",y),tag("z",z)];
const pos=(key,x,y,z)=>named(11,key,join(int(3),int(x),int(y),int(z)));
const registry=["ForgeMultipart:block","littletiles:BlockLittleTiles","architecturecraft:shape"];
const types=["savedMultipart","LittleTilesTileEntity","gcewing.shape"];
const B=(key,v)=>named(1,key,byte(v));
const S=(key,v)=>named(2,key,word(v));
function forge(){
  return [list("parts",[compound(text("id","mcr_hllw"),B("shape",34),text("material","minecraft:quartz_block")),
    compound(text("id","mcr_cnr"),B("shape",39),text("material","minecraft:wool_14"))])];
}
function little(){
  return [tag("tilesCount",2),group("t0",text("tID","BlockTileColored"),text("block","minecraft:wool"),
    tag("color",0x22aabb),tag("meta",0),tag("bSize",1),
    ...["X","Y","Z"].flatMap((axis,i)=>[tag("bBox0min"+axis,0),tag("bBox0max"+axis,i===1?4:16)])),
    group("t1",text("tID","BlockTileBlock"),text("block","minecraft:gold_block"),tag("meta",0),
      tag("bSize",1),...["X","Y","Z"].flatMap((axis,i)=>[tag("bBox0min"+axis,i===1?4:0),
        tag("bBox0max"+axis,16),tag("cutoutSize"+axis,i===1?12:16),tag("cutoutPos"+axis,0)]),
      tag("cutoutType",1),tag("cutoutOrientation",0))];
}
function architecture(turn,window=false){
  return [B("Shape",window?30:0),B("side",0),B("turn",turn),B("offsetX",0),B("Disconnected",0),
    text("BaseName","minecraft:stonebrick"),tag("BaseData",2),text("Name2",window?"minecraft:glass":"minecraft:planks"),
    tag("Data2",window?0:2)];
}
function fixtures({missing=false,window=false,reverse=false}={}){
  const entries=[[0,forge()],[1,little()],[2,architecture(reverse?3:1)],[0,forge()]];
  if(window)entries.push([2,architecture(0,true)],[2,architecture(0,true)]);
  const width=entries.length+5,low=[-7,2,-3],ids=entries.map(([m])=>m+220).concat([53,44,85,102,102]);
  function tiles(mode){
    return list(mode===2?"BlockEntities":"TileEntities",entries.flatMap(([m,items],x)=>{
      if(missing && !x)return [];
      const nbt=[...items,text("PrivateInventoryNote","must-not-be-exported")];
      if(mode===2)return [compound(pos("Pos",x,0,0),text("Id",types[m]),group("Data",...nbt))];
      if(mode===1 && x===1)return [compound(pos("Pos",x,0,0),group("TileNBT",text("id",types[m]),...nbt))];
      return [compound(...xyz(x,0,0),text("id",types[m]),...nbt)];
    }));
  }
  const classic=gzipSync(root(size(width),...low.map((n,i)=>tag("WEOffset"+"XYZ"[i],n)),
    group("SchematicaMapping",...registry.map((k,i)=>S(k,220+i))),data("Blocks",ids),
    data("Data",entries.map(()=>0).concat([5,8,0,0,0])),tiles(0)));
  const palette=[state("minecraft:air"),...registry.map(b=>state(b)),
    state("minecraft:oak_stairs",text("facing","west"),text("half","top"),text("shape","straight")),
    state("minecraft:stone_slab",text("half","top"),text("variant","stone")),
    state("minecraft:fence"),state("minecraft:glass_pane")];
  const codes=entries.map(([m])=>m+1).concat([4,5,6,7,7]);
  const modern=gzipSync(lite(group("屋檐",vec("Position",low[0]+width-1,low[1],low[2]),
    vec("Size",-width,1,1),list("BlockStatePalette",palette),packed(codes,3),tiles(1))));
  const names=["minecraft:air",...registry,"minecraft:oak_stairs[half=top,facing=west,shape=straight]",
    "minecraft:smooth_stone_slab[type=top]","minecraft:oak_fence","minecraft:glass_pane"];
  const sponge=gzipSync(root(group("Schematic",size(width),tag("Version",3),pos("Offset",...low),
    group("Blocks",group("Palette",...names.map((key,i)=>tag(key,i))),data("Data",codes),tiles(2)))));
  return {classic,modern,sponge};
}
const read=bytes=>readers.read([{name:"demo",bytes}]);
async function test(){
  for(const [key,input] of Object.entries(fixtures())){
    const s=await read(input);
    assert.equal(s.importInfo.shapeCells,4,key);
    assert.equal(s.shapeTemplates.length,3);
    assert.deepEqual(s.shapeCells,[[-7,2,-3,0],[-6,2,-3,1],[-5,2,-3,2],[-4,2,-3,0]]);
    const [f,l,a]=s.shapeTemplates;
    assert.equal(f.boxes.length,5);
    assert.equal(l.boxes.length,1);
    assert.equal(l.triangles.length,8);
    assert.equal(s.materials[l.boxes[0][6]].tintRGB,0x22aabb);
    assert.equal(a.turn,1);assert.equal(a.shape,0);
    assert.equal(s.materials[a.base].canonicalBlock,"minecraft:cracked_stone_bricks");
    assert.equal(s.materials[a.secondary].canonicalBlock,"minecraft:birch_planks");
    assert.ok(!JSON.stringify(s).includes("must-not-be-exported"));
    assert.equal(s.importNotes.length,0,s.importNotes.join(" / "));
    const byName=Object.values(s.materials);
    assert(byName.some(m=>m.canonicalBlock==="minecraft:oak_fence" && m.vanillaTile==="planks_oak"));
    assert(byName.some(m=>m.canonicalBlock==="minecraft:smooth_stone_slab" && m.vanillaTile.default==="stone_slab_side"));
  }
  for(const input of Object.values(fixtures({missing:true}))){
    const s=await read(input);
    assert.equal(s.shapeCells.length,3);
    assert.equal(s.importInfo.missingShapes,1);
  }
  const s=await read(fixtures({window:true}).classic);
  assert.equal(s.shapeCells.length,6);
  assert(s.importNotes.some(n=>n.includes("模型资源缺失")));
  const unmapped=gzipSync(root(size(1),data("Blocks",[66]),data("Add",[9]),data("Data",[0]),
    list("TileEntities",[compound(...xyz(0,0,0),text("id","gcewing.shape"),...architecture(2))])));
  assert.equal((await read(unmapped)).shapeTemplates[0].turn,2);
  console.log("Three NBT transports: 4 mod cells / 3 unique templates, local axes, legacy IDs, missing data and privacy passed");
}
module.exports={fixtures};
if(require.main===module)test().catch(e=>{console.error(e.stack);process.exitCode=1});

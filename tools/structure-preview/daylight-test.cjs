// Compare the compact queue against an independent full-volume relaxation.
// Run with node daylight-test.cjs. No local game resources are required.
"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {make}=require("./shape-test.cjs");
const get=name=>fs.readFileSync(path.join(__dirname,name),"utf8");
const map=new Function(get("model.js")+"\n"+get("daylight.js")+"\nreturn daylightMap")();
const materials=[
  {block:"minecraft:stone"},
  {block:"minecraft:glass",surface:"glass"},
  {block:"minecraft:glowstone:0"},
  {block:"minecraft:torch"},
  {block:"minecraft:redstone_lamp",properties:{lit:"false"}},
  {block:"minecraft:furnace",properties:{lit:"true"}},
  {air:true}
];
const pass=[true,false,true,false,true,false,false,true];
const power=[0,0,0,15,14,0,13,0];
let seed=1268;
const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>5)%n;
let tested=0;
for(let trial=0;trial<75;trial++){
  const w=3+rand(15),h=3+rand(12),d=3+rand(18),length=w*h*d;
  const index=(x,y,z)=>(z*h+y)*w+x;
  const field=new Uint16Array(length),sky=new Uint8Array(length),light=new Uint8Array(length);
  for(let x=0;x<w;x++)for(let z=0;z<d;z++){
    let visible=true;
    for(let y=h-1;y>=0;y--){
      const j=index(x,y,z);
      if(x && y && z && x<w-1 && y<h-1 && z<d-1 && rand(3)===0){
        const type=trial%5===0?1:1+rand(materials.length);
        field[j]=(rand(5)<<11)|type;
        light[j]=power[type];
        if(!pass[type])visible=false;
      }
      sky[j]=visible?15:0;
    }
  }
  for(let k=0;k<15;k++){
    let changed=false;
    for(let x=0;x<w;x++)for(let y=0;y<h;y++)for(let z=0;z<d;z++){
      const j=index(x,y,z);
      if(!pass[field[j]&2047])continue;
      const neighbors=[x>0&&j-1,x+1<w&&j+1,y>0&&j-w,y+1<h&&j+w,z>0&&j-w*h,z+1<d&&j+w*h];
      for(const a of neighbors)if(a!==false){
        if(sky[a]-1>sky[j]){changed=true;sky[j]=sky[a]-1}
        if(light[a]-1>light[j]){changed=true;light[j]=light[a]-1}
      }
    }
    if(!changed)break;
  }
  const packed=map({materials},{grid:field,size:[w,h,d],matMask:2047},4096);
  assert.equal(packed.length%4096,0);
  for(let j=0;j<length;j++)assert.equal(packed[j],(sky[j]<<4)|light[j],"trial "+trial+", cell "+j);
  tested+=length;
}

async function layers(){
  const material=(block,extra={})=>({block,name:block,color:"#888888",...extra});
  const raw={name:"室内光照",tiers:["下层","合顶"],parts:[{name:"楼板"},{name:"屋面"},{name:"灯"}],
    materials:{stone:material("minecraft:stone"),glass:material("minecraft:glass",{surface:"glass"}),
      light:material("minecraft:glowstone"),micro:material("littletiles:blocklittletiles",
        {geometry:{boxes:[[4,0,4,12,12,12,"light"]]}})},
    boxes:[[-18,0,-18,37,1,37,"stone",0,1],[-18,5,-18,37,1,37,"stone",1,2],
      [1,2,0,1,1,1,"micro",2,1]]};
  const {s,model}=await make(raw);
  const sample=(opts={})=>{
    model.build({tier:2,hidden:new Set(),axis:-1,...opts});
    const bytes=map(s,model,4096);
    return (x,y,z)=>bytes[x-model.origin[0]+model.size[0]*(y-model.origin[1]+model.size[1]*(z-model.origin[2]))];
  };
  const all=sample();
  assert.equal(all(0,2,0),14);
  assert.equal(all(0,6,0),240);
  assert.equal(all(1,2,0),15);
  assert.equal(all(18,3,0)>>4,14);
  assert.equal(sample({hidden:new Set([2])})(0,2,0),0);
  assert.equal(sample({hidden:new Set([1])})(0,2,0),254);
  assert.equal(sample({tier:1})(0,2,0),254);
  assert.equal(sample({axis:1,cut:3})(0,2,0),254);
  assert.equal(sample({axis:1,cut:1})(0,2,0),240);
  assert.equal(sample()(0,2,0),14);
  console.log(tested+" sky/lamp pairs, micro light, visibility, tier and section rebuilds passed");
}
layers().catch(e=>{console.error(e);process.exitCode=1});

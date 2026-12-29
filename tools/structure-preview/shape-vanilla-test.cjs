"use strict";
const assert=require("node:assert/strict"), fs=require("node:fs"), vm=require("node:vm"), path=require("node:path");
const source=["import-materials.js","shape-vanilla.js"].map(file=>fs.readFileSync(path.join(__dirname,file),"utf8")).join("\n");
const {legacy,modern,describe,resolve}=vm.runInNewContext(source+"\n({...blueprintMaterials,...vanillaShapes})");
const old=(id,m=0)=>describe(legacy(id,m)), named=(block,props)=>describe(modern(block,props));
const directions=["north","east","south","west"], steps=[[0,-1],[1,0],[0,1],[-1,0]];
const empty=()=>null, unexpected=()=>assert.fail("explicit state should not query neighbors");
function around(desc,neighbors={}) {
  return resolve(desc,(x,y,z)=>{
    assert.equal(y,0);
    const side=steps.findIndex(([a,b])=>a===x && b===z);
    assert.notEqual(side,-1);
    return neighbors[directions[side]] ?? null;
  });
}
const filled=(v,x,y,z)=>v.boxes.some(([a,b,c,A,B,C])=>x>=a && x<A && y>=b && y<B && z>=c && z<C);
const variants=new Set();
function check(v,volume) {
  assert.ok(!variants.has(v.variant),v.variant);
  variants.add(v.variant);
  const cells=new Set();
  for (const b of v.boxes) {
    assert.equal(b.length,6);
    assert.ok(b.every(k=>Number.isInteger(k) && k>=0 && k<=16));
    const [a,bottom,c,A,top,C]=b;
    assert.ok(a<A && bottom<top && c<C);
    for (let x=a;x<A;x++) for (let y=bottom;y<top;y++) for (let z=c;z<C;z++) {
      const key=x+16*y+256*z;
      assert.ok(!cells.has(key),"boxes overlap in "+v.variant);
      cells.add(key);
    }
  }
  assert.equal(cells.size,volume,v.variant);
}
assert.equal(named("stone"),null);
assert.equal(named("example:oak_stairs"),null);
assert.equal(describe({air:true,block:"minecraft:oak_stairs"}),null);
assert.equal(describe({canonicalBlock:"minecraft:stone_slab",meta:8}).half,"top");
assert.equal(describe({block:"minecraft:stone_slab:8"}).half,"top");
for (const type of ["top","bottom","double"]) {
  const v=resolve(named("birch_slab",{type}),unexpected);
  check(v,type==="double"?4096:2048);
  assert.equal(filled(v,5,1,5),type!=="top");
  assert.equal(filled(v,5,14,5),type!=="bottom");
}
for (const id of [43,125,181,204]) for (const m of [0,8]) assert.equal(old(id,m).half,"double");
for (const id of [44,126,182,205]) for (const m of [0,8]) assert.equal(old(id,m).half,m?"top":"bottom");
assert.equal(named("wooden_slab",{variant:"birch",half:"top"}).half,"top");
assert.equal(named("double_stone_slab2",{variant:"red_sandstone"}).half,"double");
assert.equal(describe({...legacy(44,8),properties:{type:"bottom"}}).half,"bottom");

for (const [i,facing] of directions.entries()) for (const half of ["top","bottom"]) {
  const meta=[3,0,2,1][i]+(half==="top"?4:0);
  const stair=old(53,meta), [x,z]=steps[i];
  assert.equal(stair.half,half);
  assert.equal(stair.facing,facing);
  const straight=resolve(stair,empty);
  const y=half==="top"?4:12;
  for (const shape of ["straight","outer_left","outer_right","inner_left","inner_right"]) {
    const explicit=named("stone_brick_stairs",{facing,half,shape});
    const result=resolve(explicit,unexpected);
    check(result,shape==="straight"?3072:shape.startsWith("outer")?2560:3584);
    for (const sx of [-1,1]) for (const sz of [-1,1]) {
      const high=x*sx+z*sz>0, left=z*sx-x*sz>0;
      const turn=left===shape.endsWith("_left");
      const expected=shape==="straight"?high:shape.startsWith("inner")?(high||turn):(high&&turn);
      assert.equal(filled(result,8+4*sx,y,8+4*sz),expected,result.variant);
      assert.ok(filled(result,8+4*sx,16-y,8+4*sz));
    }
    if (shape==="straight") { assert.equal(result,straight); continue; }
    const outer=shape.startsWith("outer"), next=directions[outer?i:i^2];
    const side=(i+(shape.endsWith("_left")?3:1))&3;
    const neighbor=named("brick_stairs",{half,facing:directions[side]});
    assert.equal(around(stair,{[next]:neighbor}),result);
    assert.equal(around(stair,{[next]:neighbor,[directions[outer?side^2:side]]:stair}),straight);
    assert.equal(around(stair,{[next]:{...neighbor,half:half==="top"?"bottom":"top"}}),straight);
  }
}
const stone={kind:"cube",solid:true,block:"minecraft:stone"};
const glass={kind:"cube",solid:false,block:"minecraft:glass"};
const wall={kind:"cube",solid:false,block:"minecraft:cobblestone_wall"};
for (let mask=0;mask<16;mask++) {
  const props=Object.fromEntries(directions.map((d,i)=>[d,String(!!(mask&(1<<i)))]));
  const pane=resolve(named("glass_pane",props),unexpected);
  const fence=resolve(named("oak_fence",props),unexpected);
  const count=Object.values(props).filter(v=>v==="true").length;
  check(pane,64+224*count);
  check(fence,256+72*count);
  for (const [i,[x,z]] of steps.entries()) {
    const connected=!!(mask&(1<<i));
    assert.equal(filled(pane,8+7*x,10,8+7*z),connected);
    assert.equal(filled(fence,8+7*x,7,8+7*z),connected);
    assert.equal(filled(fence,8+7*x,10,8+7*z),false);
  }
}
assert.equal(around(named("glass_pane")).variant,"pane:0");
for (const id of [101,102,160]) {
  assert.equal(around(old(id)).variant,"pane:15");
  assert.equal(around(old(id),{east:old(101),south:glass,west:old(44)}).variant,"pane:6");
  assert.equal(around(old(id),{north:old(43),east:old(53,1),south:old(53,2)}).variant,"pane:3");
}
assert.equal(around(named("stained_glass_pane",{color:"silver",east:"false"}),{east:stone,west:stone}).variant,"pane:8");
assert.equal(around(old(85),{north:old(113),east:glass,south:stone,west:old(53,0)}).variant,"fence:4");
assert.equal(around(named("oak_fence"),{north:named("spruce_fence"),south:old(113)}).variant,"fence:1");
assert.equal(around(old(85),{north:old(107,0)}).variant,"fence:1");
for (const [i,facing] of directions.entries()) for (const open of [false,true]) for (const inWall of [false,true]) {
  const gate=named("oak_fence_gate",{facing,open:String(open),in_wall:String(inWall)});
  const v=resolve(gate,unexpected);
  check(v,256);
  const original=old(107,[2,3,0,1][i]+(open?4:0));
  assert.equal(original.facing,facing);
  assert.equal(around(original,inWall?{north:wall,east:wall,south:wall,west:wall}:{}),v);
  const [x,z]=steps[i], height=inWall?7:10;
  assert.equal(filled(v,8,height,8),!open);
  assert.equal(filled(v,8+6*x+7*z,height,8+6*z-7*x),open);
  const fence=named("oak_fence");
  assert.equal(around(fence,{[facing]:gate}).variant,"fence:0");
  assert.notEqual(around(fence,{[directions[(i+1)&3]]:gate}).variant,"fence:0");
}
assert.equal(variants.size,91);
console.log(JSON.stringify({variants:variants.size,stairs:40,slabs:3,panes:16,fences:16,gates:16}));

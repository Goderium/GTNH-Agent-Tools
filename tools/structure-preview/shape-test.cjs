// End-to-end CPU regression for packed geometry, hidden parts, sections,
// template remapping, shape-only revisions and picks through empty subcells.
"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const createReaders=require("./import-cli.cjs");
const {fixtures}=require("./shape-import-test.cjs");
const modules=["compact.js","shape-vanilla.js","shape-boxes.js","shapes.js","model.js","grid-ray.js",
  "shape-ray.js","surfaces.js","exchange.js","files.js","section.js","comparison.js"];
const source=modules.map(n=>fs.readFileSync(path.join(__dirname,n),"utf8")).join("\n");
const lib=vm.runInThisContext("((createStructureReaders)=>{const el=()=>({textContent:'{}'});\n"+source+
  "\nreturn {packStructure,unpackStructure,encodeShapeCells,decode,gridIndex,initialClock,cameraFor,castGrid,shapeRays,sectionPlane,diffModels,porous};})")(createReaders);
const {packStructure,unpackStructure,decode,gridIndex,cameraFor,castGrid,shapeRays,sectionPlane,diffModels,porous}=lib;
const view={tier:1,hidden:new Set(),axis:-1,clock:{time:0}};
const basic=(name,block,properties={},extra={})=>({name,color:"#e74c3c",block,properties,...extra});
const material=(name,geometry)=>basic(name,"demo:material",{}, {geometry});
function demo(){
  return {name:"构件射线",parts:[{name:"结构"},{name:"背板"},{name:"邻接"}],
    materials:{
      red:basic("砖","minecraft:brick_block"),
      deck:basic("横板","minecraft:smooth_stone_slab",{type:"bottom"}),
      step:basic("楼梯","minecraft:oak_stairs",{facing:"east",half:"bottom",shape:"straight"}),
      window:basic("窗","minecraft:glass_pane",{east:"true",west:"true",south:"false",north:"false"},
        {surface:"glass",opacity:.38,cullSame:true,color:"#21d487"}),
      rail:basic("栏","minecraft:oak_fence"),
      holes:material("镂空",{boxes:[[0,0,0,16,4,3],[0,12,0,16,16,3],[0,4,0,4,12,3],[12,4,0,16,12,3]]}),
      wedge:material("角",{kind:"architecture",shape:0,turn:1,base:"red"}),
      mix:material("混合",{boxes:[[0,0,1,16,16,3,"window"],[7,0,11,9,16,13,"red"]]}),
      blue:basic("背板","minecraft:lapis_block",{},{color:"#2946e5"})
    },
    boxes:["deck","step","holes","wedge","mix","window","window","rail","rail"].map((key,x)=>
      [x-4,0,0,1,1,1,key,x===8?2:0,1]).concat([[-4,0,1,9,1,1,"blue",1,1]])};
}
async function make(raw){
  const s=await packStructure(raw);
  const model=await decode(s),mesh=model.build(view);
  return {s,model,mesh};
}
async function run(){
  const {s,model,mesh}=await make(demo());
  assert.equal(mesh.details.count,9);
  assert.equal(mesh.details.instances.length,18);
  assert.deepEqual(s.counts,[18]);
  const at=(x,z=0)=>gridIndex(model,[x,0,z]);
  const trace=shapeRays(model,mesh.details);
  assert(trace);
  const skip=Uint8Array.from([0,...s.materials.map(porous)]);
  function pick(x,y,through=false){
    const cam=cameraFor(s,{...view,cam:{target:[x,y,0],span:1,zoom:1,yaw:0,pitch:0}},1);
    const j=castGrid(model,cam,1,1,null,0,0,through?skip:null,null,null,trace);
    return j?model.xyz(j):null;
  }
  for(const [x,y,z] of [[-4,.26,1],[-4,-.25,0],[-3.28,.22,1],[-2.71,.25,0],[-2,0,1],
    [-2,.4,0],[-1.28,.25,1],[-.7,.25,0],[0,0,0],[.33,0,0],[1,0,0],[3,.15,0],[3.33,.295,0],[3.3,.1,1]]){
    assert.deepEqual(pick(x,y),[Math.round(x),0,z],"pick "+x+","+y);
  }
  assert.deepEqual(pick(1,0,true),[1,0,1]);
  assert.deepEqual(pick(0,0,true),[0,0,0]);
  assert.deepEqual(pick(.36,0,true),[0,0,1]);
  const masks=new Map();
  for(let i=0;i<mesh.details.instances.length;i+=2)
    masks.set(mesh.details.instances[i],mesh.details.instances[i+1]&63);
  assert(masks.get(at(1))&1 && masks.get(at(2))&2,"joined glass interface");
  assert.equal(model.shapes.at(at(3)).variant,"fence:6");
  assert.equal(model.shapes.label(at(-3)),"东向 · 下半 · 直");
  assert.equal(sectionPlane(s,model,2,0).total,9);
  model.build({...view,hidden:new Set([2])});
  assert.equal(model.shapes.at(at(3)).variant,"fence:4");
  assert.equal(model.shapes.at(at(4)),null);
  model.build({...view,axis:2,cut:0});
  assert.equal(model.shapes.at(at(3)).variant,"fence:2");
  model.build(view);
  assert.equal(model.shapes.at(at(3)).variant,"fence:6");
  const read=async settings=>createReaders().read([{name:"parts.schematic",bytes:fixtures(settings).classic}]);
  const doc=await read(),a=await make(doc),b=await make(await read({reverse:true}));
  const reverse=diffModels(a.s,a.model,b.s,b.model,1);
  assert.equal(reverse.total,1);assert.deepEqual(reverse.at(0).cell,[-5,2,-3]);
  const copy=unpackStructure(a.s,a.model);
  assert.deepEqual(copy.shapeCells,doc.shapeCells);assert.deepEqual(copy.shapeTemplates,doc.shapeTemplates);
  copy.shapeTemplates.reverse();
  for(const r of copy.shapeCells)r[3]=copy.shapeTemplates.length-1-r[3];
  const again=await make(copy);
  assert.equal(diffModels(a.s,a.model,again.s,again.model,1).total,0);
  const bad=structuredClone(doc);
  bad.shapeCells.push(bad.shapeCells[0]);
  await assert.rejects(make(bad),/重复/);
  bad.shapeCells.pop();bad.shapeCells[0][1]+=1;
  await assert.rejects(make(bad),/实体格位/);
  const invalid=demo();
  invalid.materials.holes.geometry.boxes[0][6]="unknown";
  await assert.rejects(make(invalid),/未知材料/);
  const many={name:"稀疏轨道",parts:[{name:"主体"}],materials:{base:basic("基材","demo:raw")},
    boxes:[[-13,-8,-55,1,1,320,"base",0,1]],
    shapeCells:Array.from({length:320},(_,i)=>[-13,-8,264-i,319-i]),
    shapeTemplates:Array.from({length:320},(_,i)=>({boxes:[[0,0,0,16,(i+1)/20,16]]}))};
  const packed=await packStructure(many);
  packed.shapeCells=await lib.encodeShapeCells(packed);
  assert.equal(typeof packed.shapeCells,"string");
  const recovered=await decode(packed);
  assert.equal(recovered.build(view).details.count,320);
  assert.equal(recovered.shapes.at(gridIndex(recovered,[-13,-8,264])).id,320);
  assert.deepEqual(packed.shapeCells,[...many.shapeCells].reverse());
  const moving=demo();
  moving.parts[2].rotor=true;
  moving.animation={period:20,cycle:6,pivot:[0,0,0],short:.5,ramp:1};
  const separated=await make(moving);
  assert.equal(separated.model.shapes.at(at(3)).variant,"fence:4");
  assert(separated.mesh.details.groups.some(g=>g.motion===1));
  console.log(JSON.stringify({ok:true,shaped:mesh.details.count,triangles:mesh.details.triangles,
    groups:mesh.details.groups.length,tests:"picks, joins, slices, motion, NBT, compare, round-trip, invalid input"}));
}
module.exports={demo,make,modules};
if(require.main===module)run().catch(e=>{console.error(e.stack);process.exitCode=1});

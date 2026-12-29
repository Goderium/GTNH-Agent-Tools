// Run directly with Node 22+. No browser, local paths or machine data required.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),vm=require("node:vm");
const code=["compact.js","model.js","exchange.js","files.js","comparison.js"]
  .map(name=>fs.readFileSync(path.join(__dirname,name),"utf8")).join("\n");
const api=vm.runInThisContext("(()=>{const options=['ground','glow','air'],el=()=>({textContent:'{}'});\n"+
  code+"\nreturn {packStructure,decode,fromView,makeView,unpackStructure,diffModels,cameraFor,gridIndex};})()");
const raw={
  name:"合成夹具",controller:[0,0,0],tiers:["Ⅰ","Ⅱ"],anchors:{drive:[1,1,0]},
  materials:{red:{name:"甲",color:"#cd473f"},blue:{name:"乙",color:"#317799"}},
  parts:[{name:"外框",id:"case"},{name:"转件",id:"rotating",motion:"arm"}],
  animation:{groups:[{id:"arm",pivot:[1,1,0],degreesPerSecond:-30,offsetDeg:12}]},
  boxes:[[0,0,0,1,1,3,"red",0,1],[1,1,-1,1,1,2,"blue",1,2]]
};
const close=(a,b)=>assert(Math.abs(a-b)<1e-8,String(a)+" != "+b);
const styles=[["纯色","solid"]];
const initial={tier:2,style:"solid",colors:{},playing:true,hidden:new Set()};
async function fixture(scene=raw){
  const s=await api.packStructure(structuredClone(scene));
  return [s,await api.decode(s)];
}
function largeDiff(s){
  // Force several pages, an interval covering every signed Z, and gaps in X.
  const rows=10001,runs=new Int32Array((rows+1)*7);
  runs.set([-32768,32767,-32768,65536,0,0,1]);
  for(let i=0;i<rows;i++)runs.set([2*i-12000,0,17,1,i&1,0,1],7*(i+1));
  const empty={runs:new Int32Array(0)},all={runs};
  for(const remove of [false,true]){
    const diff=api.diffModels(s,remove?all:empty,s,remove?empty:all,1);
    const kind=remove?"remove":"add";
    assert.equal(diff.total,65536+rows);
    assert.equal(diff.counts[kind],diff.total);
    assert.deepEqual(diff.at(65535).cell,[-32768,32767,32767]);
    assert.equal(diff.at(diff.total),null);
    const layer=(axis,x,y,z)=>diff.onLayer({axis,cell:[x,y,z]}).changes;
    assert.equal(layer("Z",0,0,17).length,rows+1);
    assert.equal(layer("Y",0,0,0).length,rows);
    for(const i of [0,4094,4095,4096,8191,rows-1]){
      const cell=[2*i-12000,0,17],label=(i&1?"乙":"甲")+" · 外框";
      const d={kind,cell,index:65536+i,before:remove?label:undefined,after:remove?undefined:label};
      assert.deepEqual(diff.at(d.index),d);
      assert.deepEqual(layer("X",...cell),[d]);
      assert.deepEqual(layer("X",cell[0]+1,0,0),[]);
    }
  }
}
async function test(){
  const [s,model]=await fixture();
  largeDiff(s);
  s.sourceSha256="new";
  const view={format:"gtnh-preview-view",version:1,tier:2,controller:raw.controller,selection:[1,1,0],
    camera:{target:[2,3,-4],yaw:.5,pitch:-.25,span:12,zoom:4,follow:"arm",width:800,height:1200,distance:21},
    animation:{time:2,phase:.125,drive:"idle",ramp:.45,left:0},hiddenPartIds:["case"],hiddenParts:[1],
    display:{colors:{blue:"#544313"}},layers:["geometry","glass"]};
  for(const dims of [[800,1200],[1200,800],[333,333]]){
    const [width,height]=dims;
    const {next:st,warnings}=api.fromView(s,initial,{...view,camera:{...view.camera,width,height}},styles);
    assert.deepEqual(warnings,[]);
    assert.equal(st.playing,false);assert.deepEqual([...st.hidden],[0]);
    const cam=api.cameraFor(s,st,width/height);
    close(Math.min(cam.width,cam.height),12);
    close(cam.rotation,-48*Math.PI/180);
    for(let i=0;i<3;i++)close(cam.target[i],view.camera.target[i]);
    const saved=api.makeView(s,model,st,dims);
    assert.deepEqual(saved.layers,view.layers);assert.equal(saved.display.colors.blue,"#544313");
    assert.deepEqual(saved.hiddenPartIds,["case"]);assert.deepEqual(saved.hiddenParts,[0]);
    assert.deepEqual(saved.selection,view.selection);assert.equal(saved.animation.phase,.125);
    close(saved.animation.angles.arm,-48);close(saved.camera.yaw,.5);close(saved.camera.span,12);
    assert.equal(saved.camera.width,width);assert.equal(saved.camera.height,height);
    const section={format:"voxel-section",version:1,axis:"Z",anchor:"drive",cell:[0,0,-1],view:"detail"};
    const linked=api.fromView(s,st,section,styles).next;
    assert.deepEqual(linked.slice.cell,[1,1,-1]);
    assert.equal(linked.clock,st.clock);
    const shifted=api.fromView(s,st,{...section,pan:[1.25,-2.75]},styles).next;
    const savePan=api.makeView(s,model,shifted,dims);
    assert.deepEqual(savePan.section.pan,[1.25,-2.75]);
    assert.deepEqual(api.fromView(s,st,savePan,styles).next.slice,shifted.slice);
    for(const pan of [null,[],["1",2],[true,1],[Infinity,2],[0,1e20]]){
      assert.throws(()=>api.fromView(s,st,{...section,pan},styles));
    }
  }
  const legacy={...view,sourceSha256:"old"};
  delete legacy.hiddenPartIds;
  assert.equal(api.fromView(s,initial,legacy,styles).next.hidden.size,0);
  assert.equal(api.fromView(s,initial,{...legacy,sourceSha256:"new"},styles).next.hidden.size,1);
  assert.throws(()=>api.fromView(s,initial,{...view,camera:{...view.camera,span:-1}},styles));
  const [again,data]=await fixture(api.unpackStructure(s,model));
  assert.deepEqual(again.materialKeys,s.materialKeys);
  assert.deepEqual(again.animation,s.animation);assert.deepEqual(again.anchors,s.anchors);
  assert.deepEqual(data.runs,model.runs);
  assert.equal(api.gridIndex(model,[model.size[0]+1,0,0]),0);
  const changed={...raw,parts:raw.parts.slice().reverse(),materials:Object.fromEntries(Object.entries(raw.materials).reverse()),
    boxes:[[0,0,0,1,1,1,"red",1,1],[0,0,1,1,1,1,"blue",1,1],[0,0,2,1,1,1,"red",0,1],
           [1,1,-2,1,1,2,"blue",0,2]]};
  const [s2,data2]=await fixture(changed);
  const diff=api.diffModels(s,model,s2,data2,2);
  assert.deepEqual(diff.counts,{add:1,remove:1,material:1,part:1});
  assert.equal(diff.total,4);assert.deepEqual(diff.at(0).cell,[0,0,1]);
  assert.equal(diff.at(2).kind,"add");assert.equal(diff.at(3).kind,"remove");
  assert.equal(diff.onLayer({axis:"Z",cell:[0,0,-2]}).changes.length,1);
  assert.equal(api.diffModels(s,model,s2,data2,1).total,2);
  assert.equal(api.diffModels(s,model,again,data,2).total,0);
  const {modern,classic}=require("./import-source-test.cjs").browserFixtures();
  const reader=require("./import-cli.cjs")();
  const projection=(name,bytes)=>reader.read([{name,bytes}]);
  const oldFormat=await projection("old.schematic",classic),newFormat=await projection("new.litematic",modern);
  const [mc,mcData]=await fixture(oldFormat),[lit,litData]=await fixture(newFormat);
  for(const pair of [[mc,mcData,lit,litData],[lit,litData,mc,mcData]]){
    const cross=api.diffModels(...pair,1);
    assert(cross.crossFormat && cross.onePart);
    assert.equal(cross.total,0);
  }
  newFormat.boxes[0][6]="minecraft:stone";
  const [edited,editedData]=await fixture(newFormat);
  const delta=api.diffModels(mc,mcData,edited,editedData,1);
  assert.deepEqual(delta.counts,{add:0,remove:0,material:1,part:0});
  assert.deepEqual(delta.at(0).cell,[0,0,0]);
  const many={name:"高编号",parts:Array.from({length:255},(_,i)=>({id:"p"+i,name:"p"+i})),
    materials:Object.fromEntries(Array.from({length:2047},(_,i)=>["k"+i,{name:"m"+i,color:"#123456"}])),
    boxes:[[0,0,0,1,1,1,"k2046",254,1]]};
  const [aWide,dWide]=await fixture(many);
  many.boxes[0][6]="k254";
  const [aLow,dLow]=await fixture(many);
  const changes=api.diffModels(aWide,dWide,aLow,dLow,1);
  assert.equal(changes.at(0).before,"m2046 · p254");
  assert.equal(changes.at(0).after,"m254 · p254");
  await assert.rejects(()=>fixture({...raw,boxes:[...raw.boxes,raw.boxes[0]]}),/重叠/);
  await assert.rejects(()=>fixture({...raw,materials:{...raw.materials,red:{...raw.materials.red,texture:"remote.png"}}}),/内嵌 PNG/);
  console.log("View, pose, anchors, identity, project roundtrip, diff and input checks passed.");
}
test().catch(e=>{console.error(e);process.exitCode=1});

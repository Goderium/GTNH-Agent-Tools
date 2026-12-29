// Compare the workbench's first view with numerical observations from offscreen-preview.
// Read the generated HTML data only. Never execute code supplied by the page or the report.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const read=p=>fs.readFileSync(p,"utf8").replace(/^\uFEFF/,"");
const source=["compact.js","model.js","exchange.js"].map(name=>read(path.join(__dirname,name))).join("\n");
const api=vm.runInThisContext("(()=>{const options=[];\n"+source+
  "\nreturn {decode,fromView,gridIndex,poseOf,cameraFor,motionAngle,motionPivot,add,offset,turn,dot};})()");
function row(line){
  const fields=[];
  let text="",quoted=false;
  for(let i=0;i<line.length;i++){
    if(line[i]==='"'){
      if(quoted && line[i+1]==='"'){text+='"';i++}
      else quoted=!quoted;
    }else if(line[i]==="," && !quoted){fields.push(text);text=""}
    else text+=line[i];
  }
  assert(!quoted,"incomplete frame record");
  return [...fields,text];
}
function near(a,b,eps,field){
  assert(a!=="" && b!=="" && Number.isFinite(+a) && Number.isFinite(+b) && Math.abs(a-b)<=eps,
    field+" differs, "+a+" vs "+b);
}
async function compare(page,folder,override){
  assert(page && folder,"node frame-check.cjs preview.html receipt-directory [view.json]");
  const match=read(page).match(/<script type="application\/json" id="nh-data">([^<]+)<\/script>/);
  assert(match,"missing nh-data");
  const [s]=JSON.parse(match[1]);
  const v=override?JSON.parse(read(override)):s.initialPreview;
  assert(v?.format==="gtnh-preview-view","provide a view file or build with --view");
  const report=JSON.parse(read(path.join(folder,"manifest.json")));
  const [header,first]=read(path.join(folder,"frames.csv")).trim().split(/\r?\n/).map(row);
  const frame=Object.fromEntries(header.map((k,i)=>[k,first[i]]));
  const {camera,structure}=report;
  const {next:st}=api.fromView(s,{tier:s.tiers.length,hidden:new Set(),style:"solid"},v,[]);
  assert.equal(camera.projection,"orthographic");
  for(const k of ["yaw","pitch","width","height","span","distance"])near(v.camera[k],camera[k],1e-7,k);
  camera.target.forEach((n,i)=>near(n,v.camera.target[i],1e-7,"target["+i+"]"));
  if(st.clock){
    near(frame.seconds,st.clock.time,1e-6,"mechanical time");
    near(frame.phase,st.assembled?-1:st.clock.phase,1e-6,"phase");
  }
  assert.equal(structure.tier,st.tier,"tiers differ");
  assert.equal(structure.tierCells,s.counts[st.tier-1],"tier totals differ");
  assert.deepEqual(structure.controller ?? null,s.controller ?? null,"controller differs");
  const data=await api.decode(s),mesh=data.build(st);
  let cells=mesh.byMaterial.reduce((a,b)=>a+b,0);
  if(st.slice){
    const axis="XYZ".indexOf(st.slice.axis);
    cells=0;
    for(let j=0;j<data.grid.length;j++){
      if(data.grid[j] && !s.materials[(data.grid[j]&data.matMask)-1].air && data.xyz(j)[axis]===st.slice.cell[axis])cells++;
    }
  }
  assert.equal(structure.cells,cells,"visible solid count differs");
  const {width,height}=camera,cam=api.cameraFor(s,st,width/height),result=[];
  let maxPixelError=0,maxWorldError=0;
  for(const [i,t] of structure.tracks.entries()){
    if(!t.included)continue;
    const code=data.grid[api.gridIndex(data,t.cell)];
    assert(code,"missing track "+i);
    assert.equal(s.materialKeys[(code&data.matMask)-1],t.material,"track material");
    const part=s.parts[code>>data.partShift],motion=part.motion || !!part.rotor;
    const pivot=api.motionPivot(s,motion),angle=api.motionAngle(s,st,motion);
    const world=api.add(pivot,api.turn(api.offset(t.cell,pivot),angle));
    const delta=api.offset(world,cam.target);
    const pixel=[width*(.5+api.dot(cam.right,delta)/cam.width),height*(.5-api.dot(cam.up,delta)/cam.height)];
    const check=(values,labels,tolerance)=>values.map((n,k)=>{
      const field="cell"+i+labels[k];
      near(n,frame[field],tolerance,field);
      return Math.abs(n-frame[field]);
    });
    maxWorldError=Math.max(maxWorldError,...check(world,["X","Y","Z"],.002));
    maxPixelError=Math.max(maxPixelError,...check(pixel,["PixelX","PixelY"],.05));
    result.push({cell:t.cell,world,pixel});
  }
  assert(result.length,"provide at least one visible --track cell to the offscreen renderer");
  return {file:frame.file,tier:st.tier,cells,maxWorldError,maxPixelError,tracks:result};
}
if(require.main===module)compare(...process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2)))
  .catch(e=>{console.error(e.message);process.exitCode=1});
module.exports=compare;

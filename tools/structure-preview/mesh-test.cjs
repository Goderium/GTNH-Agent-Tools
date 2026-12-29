// node mesh-test.cjs [--html test.html] generates an optional standalone WebGL test.
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), zlib=require("node:zlib"), vm=require("node:vm");
const source=["compact.js","model.js","surfaces.js","grid-ray.js","renderer.js"]
  .map(name=>fs.readFileSync(path.join(__dirname,name),"utf8")).join("\n");
const {decode,motionAngle,cameraFor,readSurfaces}=vm.runInThisContext(
  "(()=>{"+source+"\nreturn {decode,motionAngle,cameraFor,readSurfaces};})()");
const encode=runs=>zlib.gzipSync(JSON.stringify(runs)).toString("base64");
const scene={
  lo:[0,0,0],hi:[3,0,1],parts:[{}, {motion:"left"}, {motion:"right"}, {rotor:true}],
  materials:[{color:"#ff0000"},{color:"#0000ff",surface:"glass",opacity:.4}],
  runs:encode([[0,0,0,1,1,0,1],[0,0,1,1,0,0,1],[2,0,0,1,0,1,1],[3,0,0,1,0,2,1]]),
  animation:{period:36,pivot:[0,0,0],groups:[
    {id:"left",pivot:[1,0,0],degreesPerSecond:15},
    {id:"right",pivot:[2,0,0],degreesPerSecond:-10,offsetDeg:5}
  ]}
};
async function testMesh(){
  const model=await decode(scene);
  const state={tier:1,axis:-1,hidden:new Set(),clock:{time:6}};
  const mesh=model.build(state);
  assert.equal(mesh.exposed,23); // Only the glass face touching its solid backing is hidden.
  assert.equal(mesh.faces[5].length,6);
  assert.equal(mesh.faces[12].length,3);
  assert.equal(mesh.faces[19].length,3);
  assert.deepEqual(model.moving,[0,2,3,1]);
  const cover=scene.materials[1];
  scene.materials[1]={color:"#0000ff"};
  assert.equal(model.build(state).exposed,22);
  scene.materials[1]=cover;
  assert.equal(model.build(state).exposed,23);
  assert.equal(motionAngle(scene,state,true),Math.PI/3);
  assert.equal(motionAngle(scene,state,"left"),Math.PI/2);
  assert.equal(motionAngle(scene,state,"right"),-55*Math.PI/180);
  state.poseOverrides={rotor:0,right:90};
  assert.equal(motionAngle(scene,state,true),0);
  state.cam={follow:"right",target:[3,0,0],yaw:0,pitch:0,span:4,zoom:1};
  const cam=cameraFor(scene,state,1);
  assert.deepEqual(cam.target,[2,0,1]);
  assert.equal(cam.rotation,Math.PI/2);
  assert(Math.abs(cam.eye[0]-1)<1e-9);
  const maps=await readSurfaces(scene);
  assert.equal(maps.table[26],2);
  assert.equal(maps.table[27],102);
  const seam={lo:[0,0,0],hi:[1,0,0],parts:[{},{}],
    materials:[{surface:"glass",cullSame:true},{surface:"glass",cullSame:true}],
    runs:encode([[0,0,0,1,0,0,1],[1,0,0,1,0,1,1]])};
  const joined=await decode(seam);
  assert.equal(joined.build(state).exposed,10);
  assert.equal(joined.build({...state,hidden:new Set([0])}).exposed,6);
  assert.equal(joined.build({...state,axis:0,cut:0}).exposed,6);
  seam.materials[0].cullSame=false;
  assert.equal(joined.build(state).exposed,12);
  seam.materials[0].cullSame=true;
  seam.parts[1].rotor=true;
  assert.equal((await decode(seam)).build(state).exposed,12);
  seam.parts[1].rotor=false;
  seam.runs=encode([[0,0,0,1,0,0,1],[1,0,0,1,1,1,1]]);
  assert.equal((await decode(seam)).build(state).exposed,12);
  const ctm=structuredClone(scene);
  ctm.compact={};
  ctm.materials[0].compact=true;
  let current=await decode(ctm);
  let faces=current.build(state).faces;
  assert.equal(faces[17][1]>>>23,0);
  assert.equal(faces[23][1]>>>23,0);
  ctm.parts[2].motion="left";
  current=await decode(ctm);
  faces=current.build(state).faces;
  assert.equal(faces[12].length,3);
  assert.equal(faces[13].length,3);
  assert.notEqual(faces[17][1]>>>23,0);
  assert.notEqual(faces[17][4]>>>23,0);
  state.hidden.add(2);
  faces=current.build(state).faces;
  assert.equal(faces[17][1]>>>23,0);
  console.log("mesh, backing, independent groups, CTM and follow passed");
}

// This function runs in the generated page, including on headless Chromium.
async function testGPU(scene){
  const canvas=document.createElement("canvas");
  const gpu=createRenderer(canvas), gl=canvas.getContext("webgl2");
  const theme={low:[0,0,0],high:[0,0,0]};
  const state={clock:{time:0,drive:1},tier:1,hidden:new Set(),axis:-1,style:"solid",colors:{},
    cam:{yaw:0,pitch:0,target:[0,0,0],zoom:1,span:2}};
  const model=await decode(scene);
  const draw=pick=>gpu.draw(scene,model,state,theme,false,pick);
  const check=(success,label)=>{if(!success)throw Error(label);};
  function pixel(){
    draw();
    const rgba=new Uint8Array(4);
    gl.readPixels(canvas.width/2,canvas.height/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(!gl.getError(),"WebGL error");
    return [...rgba];
  }
  async function upload(){
    gpu.setSurfaces(await readSurfaces(scene));
    gpu.upload(scene,model.build(state));
  }
  gpu.resize(128,128);
  await upload();
  const mixed=pixel();
  check(mixed[0]>100 && mixed[2]>65,"glass blend "+mixed);
  check(model.xyz(draw([64,64])).join()==="0,0,0","glass pick");
  const behind=draw([64,64,true]);
  check(model.xyz(behind).join()==="0,0,1","backing pick");
  function capture(exporting){
    gpu.draw(scene,model,state,theme,false,null,exporting);
    const pixels=new Uint8Array(4*canvas.width*canvas.height);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    return pixels;
  }
  state.glow=true;
  gpu.resize(192,192);
  // Compare with the same frame without guides. A solid fill or a stray triangle
  // can pass both the no-GL-error and the overlays-present checks below.
  const originalCam=state.cam;
  state.cam={...state.cam,yaw:.72,pitch:.56,span:5};
  theme.low=theme.high=[.09,.12,.17];
  const layers=[];
  for(const glow of [true,false]){
    state.glow=glow;
    state.sectionPlane=null;
    const background=capture(false);
    for(let axis=0;axis<3;axis++){
      state.sectionPlane={axis,level:0,lo:[-1,-1,-1],hi:[1,1,1]};
      const image=capture(false);
      let fill=0,border=0,unexpected=0;
      for(let i=0;i<image.length;i+=4){
        const matches=(rgb,alpha)=>rgb.every((channel,k)=>
          Math.abs(image[i+k]-background[i+k]*(1-alpha)-channel*alpha)<=2);
        if(matches([46,229.5,255],.14))fill++;
        else if(matches([46,229.5,255],1))border++;
        else if(!matches([0,0,0],0))unexpected++;
      }
      const info={axis,glow,fill,border,unexpected};
      check(fill>5000 && border>200 && border<520 && unexpected===0,
        "section fill or outline "+JSON.stringify(info));
      layers.push(info);
    }
  }
  check(!gl.getError(),"section WebGL state");
  state.sectionPlane=null;
  state.cam=originalCam;
  theme.low=theme.high=[0,0,0];
  state.glow=true;
  const plain=capture(false);
  state.sectionPlane={axis:1,level:0};
  state.selected=behind;
  state.markers=[{xyz:[1,0,0],color:"#ff8811"}];
  check(capture(false).some((v,i)=>v!==plain[i]),"missing overlays");
  check(capture(true).every((v,i)=>v===plain[i]),"overlays in export");
  state.selected=0;
  state.markers=[];
  state.sectionPlane=null;
  scene.materials[1]={color:"#0000ff",surface:"frame"};
  await upload();
  const hole=pixel();
  check(hole[0]>200 && hole[2]<4,"frame aperture "+hole);
  const tile=document.createElement("canvas");
  tile.width=tile.height=16;
  const ctx=tile.getContext("2d");
  ctx.fillStyle="#00ff00";
  ctx.fillRect(0,0,16,16);
  ctx.clearRect(4,4,8,8);
  scene.materials[1].texture=tile.toDataURL();
  state.style="texture";
  await upload();
  const alpha=pixel();
  check(alpha[0]>200 && alpha[1]<4,"transparent texel "+alpha);
  state.cam.target=[.4,0,0];
  const rim=pixel();
  check(rim[1]>200 && rim[0]<4,"opaque texel "+rim);
  state.clock.time=6;
  state.cam.target=[1,0,1];
  check(model.xyz(draw([96,96])).join()==="2,0,0","rotated pick");
  state.cam.target=[2,0,0];
  state.cam.follow="left";
  check(model.xyz(draw([96,96])).join()==="2,0,0","follow pick");
  state.hidden.add(0);
  await upload();
  pixel();

  const building={...scene,parts:[{},{},{},{}],animation:null,
    materials:[{color:"#ff0000"},{color:"#0000ff",surface:"glass",opacity:.4}]};
  const staticModel=await decode(building);
  state.hidden.clear();
  Object.assign(state,{renderer:"grid",style:"solid",glow:false,
    cam:{yaw:0,pitch:0,target:[0,0,0],span:2,zoom:1}});
  async function rebuild(){
    gpu.setSurfaces(await readSurfaces(building));
    gpu.upload(building,staticModel.build(state));
  }
  function sample(fast=false){
    const c=gpu.draw(building,staticModel,state,theme,fast);
    check(c.method===state.renderer,"incorrect static render path");
    const data=new Uint8Array(canvas.width*canvas.height*4);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,data);
    check(!gl.getError(),"static render GL error");
    return data;
  }
  function channels(pixels){
    const i=4*(canvas.width*(canvas.height>>1)+(canvas.width>>1));
    return Array.from(pixels.slice(i,i+4));
  }
  await rebuild();
  const glass=channels(sample());
  check(glass[0]>100 && glass[2]>65,"hybrid glass "+glass);
  for(const through of [false,true]){
    const j=gpu.draw(building,staticModel,state,theme,false,[96,96,through]);
    check(staticModel.xyz(j).join()===(through?"0,0,1":"0,0,0"),"static pick "+through);
  }
  building.materials[1]={color:"#0000ff",surface:"frame",texture:tile.toDataURL()};
  state.style="texture";
  await rebuild();
  check(channels(sample())[0]>200,"transparent window over grid");
  state.cam.target=[.4,0,0];
  check(channels(sample())[1]>200,"opaque texel over grid");
  // A master bypass must suppress emissive tint and postprocessing in both
  // paths, without losing the texture, alpha, user settings or material ID.
  building.materials[1].glow=.7;
  state.glow=true;
  await rebuild();
  for(const mode of ["mesh","grid"]){
    state.renderer=mode;
    for(const fast of [false,true]){
      state.lighting=false;
      const flat=channels(sample(fast));
      check(flat.slice(0,3).join()==="0,255,0","unlit tile "+mode+" "+flat);
      state.lighting=true;
      const lit=channels(sample(fast));
      check(lit[0]+lit[2]>60,"emission did not return "+mode+" "+lit);
    }
  }
  delete building.materials[1].glow;
  state.glow=false;
  await rebuild();
  // At the smallest mip levels the 75% green rim covers a red backing.
  // Filtering straight RGB alongside alpha would attenuate the rim twice.
  state.cam.target=[0,0,0];state.cam.span=150;
  for(const mode of ["mesh","grid"]){
    state.renderer=mode;
    const far=channels(sample(true));
    check(far[0]>40 && far[0]<80 && far[1]>165 && far[2]<4,"window mip "+mode+" "+far);
  }
  state.cam.span=2;state.cam.target=[.4,0,0];
  building.materials[1]={color:"#0000ff",texture:tile.toDataURL()};
  await rebuild();
  check(channels(sample())[1]>200,"solid texture in grid path");
  state.cam.target=[0,0,0];
  check(channels(sample())[2]>200,"transparent pixel on opaque voxel uses base color");
  state.hidden.add(0);
  await rebuild();
  check(channels(sample())[2]===0,"stale hits after hiding part");
  state.hidden.clear();
  state.axis=2;state.cut=0;
  await rebuild();
  check(channels(sample())[2]>200,"missing cell after cut");
  state.axis=-1;state.style="solid";
  state.cam={yaw:.49,pitch:.35,target:[1.5,0,.5],span:5,zoom:1};
  await rebuild();
  const errors=[];
  for(const fast of [true,false]){
    state.renderer="mesh";const mesh=sample(fast);
    state.renderer="grid";const rays=sample(fast);
    let covered=0,missed=0;
    for(let i=0;i<mesh.length;i+=4){
      const a=mesh[i]+mesh[i+1]+mesh[i+2]>40,b=rays[i]+rays[i+1]+rays[i+2]>40;
      if(a)covered++;
      if(a!==b)missed++;
    }
    check(covered>3000 && missed<20,"mesh vs grid coverage "+[covered,missed,fast]);
    errors.push({fast,covered,missed});
  }
  // A row of glass, a second colored pane, a backing, then a hidden pane.
  // Use the browser's own packed data format without importing any assets.
  const stack={lo:[0,0,0],hi:[0,0,39],parts:[{},{},{}],
    materials:[{color:"#0000ff",surface:"glass",opacity:.4,cullSame:true},
      {color:"#00ff00",surface:"glass",opacity:.32},{color:"#ff0000"}]};
  async function setRow(rows){
    const stream=new Blob([JSON.stringify(rows)]).stream().pipeThrough(new CompressionStream("gzip"));
    stack.runs=btoa(String.fromCharCode(...new Uint8Array(await new Response(stream).arrayBuffer())));
    const data=await decode(stack);
    gpu.setSurfaces(await readSurfaces(stack));
    gpu.upload(stack,data.build(state));
    return data;
  }
  function center(data,renderer){
    state.renderer=renderer;
    const cam=gpu.draw(stack,data,state,theme,false);
    const px=new Uint8Array(4);
    gl.readPixels(96,96,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);
    check(cam.method===renderer,"unexpected path");
    return {rgb:[...px],panes:cam.panes,drawn:cam.drawn};
  }
  function compare(data,title){
    const a=center(data,"mesh"),b=center(data,"grid");
    check(a.rgb.every((n,k)=>Math.abs(n-b.rgb[k])<=4),title+" "+JSON.stringify([a,b]));
    return b;
  }
  state.cam={yaw:0,pitch:0,target:[0,0,0],span:2,zoom:1};
  state.glow=false;
  const chain=await setRow([[0,0,0,2,0,0,1],[0,0,2,1,1,1,1],[0,0,3,1,2,2,1],[0,0,4,1,1,1,1]]);
  const panes=compare(chain,"opaque backing");
  check(panes.panes===2*96*96 && panes.drawn===0,"seams or rear panes counted "+JSON.stringify(panes));
  check(panes.rgb.slice(0,3).every(c=>c>30),"missing layer");
  state.glow=true;
  compare(chain,"bloom");
  state.glow=false;
  theme.low=[.2,.25,.1];theme.high=[.4,.5,.3];
  state.hidden.add(2);
  gpu.upload(stack,chain.build(state));
  check(compare(chain,"open sky").panes===3*96*96,"hidden backing");
  state.hidden.clear();
  state.cam.pitch=.08;state.ground=true;
  compare(chain,"ground");
  state.cam.pitch=0;
  const deep=await setRow([[0,0,0,40,1,1,1]]);
  const fallback=compare(deep,"long transparent ray");
  check(fallback.panes<0 && fallback.drawn>0,"glass was truncated");
  // Exercise material bits 8..10 with a part that needs a 32-bit grid.
  stack.materials=Array.from({length:2047},()=>({color:"#0000ff"}));
  stack.materials[2046]={color:"#123456",glow:1};
  stack.materials[256]={color:"#ff0000",surface:"glass",opacity:.4};
  stack.parts=Array.from({length:255},()=>({}));
  state.lighting=false;state.glow=true;state.ground=false;
  const wide=await setRow([[0,0,0,1,2046,254,1]]);
  check(wide.grid instanceof Uint32Array,"wide grid");
  const flat=compare(wide,"large palette");
  check(flat.rgb.slice(0,3).join()==="18,52,86","wrong material "+flat.rgb);
  for(const renderer of ["mesh","grid"]){
    state.renderer=renderer;
    gpu.draw(stack,wide,state,theme,true);
    const px=new Uint8Array(4);
    gl.readPixels(96,96,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);
    check(px.slice(0,3).join()==="18,52,86","unlit fast palette "+renderer+" "+px);
  }
  const cover=await setRow([[0,0,0,1,256,1,1],[0,0,1,1,2046,254,1]]);
  const filtered=compare(cover,"large palette glass");
  check(filtered.panes===96*96 && filtered.rgb[0]>100 && filtered.rgb[2]>40,"glass alias");
  const pick=gpu.draw(stack,cover,state,theme,false,[96,96,true]);
  check(cover.xyz(pick).join()==="0,0,1" && cover.grid[pick]>>cover.partShift===254,"wide backing pick");
  check(!gl.getError(),"final WebGL state");
  return JSON.stringify({ok:true,mixed,hole,alpha,rim,layers,glass,errors,panes,fallback,flat,filtered});
}

testMesh().then(()=>{
  if(process.argv[2]==="--html"){
    const html='<!doctype html><meta charset="utf-8"><body>running<script>'+source+"\n("+
      testGPU.toString()+")("+JSON.stringify(scene)+").then(x=>document.body.textContent=x)"+
      ".catch(e=>document.body.textContent=String(e.stack || e))</script>";
    fs.writeFileSync(process.argv[3],html,{flag:"wx"});
  }
}).catch(e=>{console.error(e);process.exitCode=1});

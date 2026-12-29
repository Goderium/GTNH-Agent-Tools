// Numeric, nonvisual WebGL checks. Compare two independent visibility paths
// on synthetic data. Optional local JAR supplies the actual window mesh.
"use strict";
const {chromium}=require("playwright");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {demo,make,modules}=require("./shape-test.cjs");
const {fixtures}=require("./shape-import-test.cjs");
const root=__dirname;
const get=name=>fs.readFileSync(path.join(root,name),"utf8");
const deps=["import-materials.js","shape-forge.js","shape-little.js","shape-architecture.js",
  "import-shapes.js","import-nbt.js","import-gt.js"].map(get).join("\n");
const readers=get("import-source.js").replace("/* IMPORT ADAPTERS */",()=>deps);
const library=[readers,...[...modules,"shape-renderer.js","daylight.js","renderer.js"].map(get)].join("\n");
async function checkGPU([s,mixed]){
  const test=(x,msg)=>{if(!x)throw Error(msg)};
  const model=await decode(s),canvas=document.createElement("canvas"),gpu=createRenderer(canvas);
  const gl=canvas.getContext("webgl2"),theme={low:[0,0,0],high:[0,0,0]};
  const st={clock:{time:0,drive:1},tier:1,hidden:new Set(),axis:-1,style:"solid",
    lighting:false,colors:{},cam:{target:[.017,.018,.32],yaw:0,pitch:0,zoom:1,span:3.13}};
  const mesh=model.build(st);
  gpu.setSurfaces(await readSurfaces(s));
  gpu.upload(s,mesh);
  const W=594,H=180;
  gpu.resize(W,H);
  function frame(renderer){
    st.renderer=renderer;
    const cam=gpu.draw(s,model,st,theme,false,null,true);
    test(cam.method===renderer,"unexpected fallback "+cam.method);
    if(renderer==="grid")test(cam.traced && cam.drawn===0,"detail rays were bypassed");
    const pixels=new Uint8Array(W*H*4);
    gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    test(!gl.getError(),"WebGL state");
    return pixels;
  }
  let worst=0,samples=0;
  const energy=[0,0];
  for(const day of [false,true])for(const [yaw,pitch] of [[0,0],[.25,.3],[-.37,.71],[-1.22,-.41],[2.61,.23],[Math.PI,.22],[0,Math.PI/2]]){
    st.cam.yaw=yaw;st.cam.pitch=pitch;
    st.lighting=day;st.lightMode="daylight";st.exposure=85;
    const a=frame("mesh"),b=frame("grid");
    let drawn=0,mismatch=0;
    for(let i=0;i<a.length;i+=4){
      if(a[i] || a[i+1] || a[i+2])drawn++;
      energy[+day]+=a[i]+a[i+1]+a[i+2];
      if(Math.abs(a[i]-b[i])>4 || Math.abs(a[i+1]-b[i+1])>4 || Math.abs(a[i+2]-b[i+2])>4)mismatch++;
    }
    test(drawn>1500 && mismatch<drawn*.007,"mesh/grid "+[yaw,pitch,drawn,mismatch].join(","));
    samples+=drawn;worst=Math.max(worst,mismatch/drawn);
  }
  test(energy[1]>0 && energy[1]<energy[0]*.85,"daylight must shade solid geometry");
  st.lighting=false;
  function pick(x,y,through,z){
    st.cam={target:[x,y,0],yaw:0,pitch:0,span:1,zoom:1};
    const j=gpu.draw(s,model,st,theme,false,[W>>1,H>>1,through]);
    test(j && model.xyz(j).join()===[Math.round(x),0,z].join(),"pick "+[x,y,through,z,j].join(","));
  }
  // Force the GPU ID pass by using the animated scene flag with a static pose.
  for(const moving of [false,true]){
    gpu.upload(moving?{...s,animation:{period:20}}:s,mesh);
    pick(-4,.25,false,1);pick(-2,0,false,1);pick(-2,.39,false,0);
    pick(-1.21,.11,false,1);pick(-.7,.1,false,0);
    pick(.3,.12,false,0);pick(.3,.12,true,1);pick(.02,.12,true,0);
    pick(1,.08,true,1);pick(1,.08,false,0);
    test(!gl.getError(),"pick WebGL state");
  }
  // A tall railing extends above the original cell. Keep its real geometry,
  // the ordinary ray path and the transparent mesh pass in the same frame.
  const other=await decode(mixed);
  gpu.setSurfaces(await readSurfaces(mixed));
  gpu.upload(mixed,other.build(st));
  st.cam={target:[4,.8,-1],yaw:0,pitch:0,span:2,zoom:1};
  for(const renderer of ["grid","mesh"]){
    st.renderer=renderer;
    const info=gpu.draw(mixed,other,st,theme,false,null,true);
    if(renderer==="grid")test(info.traced && info.drawn>0 && info.panes===-1,"hybrid overhang");
    const rgb=new Uint8Array(4);
    gl.readPixels(W>>1,H>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgb);
    test(rgb[1]>210 && rgb[0]<10,"tall railing coverage");
    const id=gpu.draw(mixed,other,st,theme,false,[W>>1,H>>1,false]);
    test(id && other.xyz(id).join()==="4,0,-1","overhang belongs to its source block");
    test(!gl.getError(),"hybrid WebGL state");
  }
  return {samples,worst,software:gpu.software,overhang:true};
}
async function checkEntry(browser,file){
  const {pathToFileURL}=require("node:url");
  const page=await browser.newPage({viewport:{width:1440,height:960}});
  const errors=[];
  try{
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.resolve(file)).href);
    const at=id=>page.locator("#nh-"+id);
    const stats=()=>at("preview").evaluate(e=>e.previewStats());
    const ready=async(old=-1)=>{
      await page.waitForFunction(n=>{
        const s=document.querySelector("#nh-preview")?.previewStats?.();
        return s?.ready && s.builds>n && s.frames>0 || !document.querySelector("#nh-error")?.hidden;
      },old);
      assert(!(await at("error").isVisible()),await at("error").textContent());
    };
    await ready();
    const initial=await stats();
    assert(initial.shaped>0);
    const hasLibrary=!!(await at("architecture").textContent());
    const payload=fixtures({window:hasLibrary});
    const attach=async(name,buffer)=>{
      const old=(await stats()).builds;
      await at("file").setInputFiles({name,mimeType:"application/octet-stream",buffer});
      await ready(old);
    };
    for(const [name,data] of [["parts.schematic",payload.classic],["parts.litematic",payload.modern],["parts.schem",payload.sponge]]){
      await attach(name,data);
      const state=await stats();
      assert.equal(state.shaped,hasLibrary?11:9);
      assert.equal(state.lightMode,"daylight");
      await at("light-mode").selectOption("studio");
      await at("exposure").evaluate(el=>{el.value=84;el.dispatchEvent(new Event("input"))});
      assert.equal((await stats()).builds,state.builds);
      await at("lighting").click();
      assert(await at("light-mode").isDisabled() && await at("exposure").isDisabled());
      await at("lighting").click();
      assert.equal((await stats()).exposure,84);
      assert.equal(state.quads,0);
      assert(state.triangles>100);
      if(hasLibrary)assert.equal(state.triangles,360);
      await at("slice").click();
      for(const axis of ["Z","X","Y"])await page.locator('[data-axis="'+axis+'"]').first().click();
      await at("slice").click();
    }
    const download=page.waitForEvent("download");
    await at("save-project").click();
    const project=JSON.parse(fs.readFileSync(await (await download).path(),"utf8"));
    assert.equal(project.structure.shapeCells.length,hasLibrary?6:4);
    if(hasLibrary)assert.equal(Object.keys(project.structure.architecture.models).length,5);
    assert(!JSON.stringify(project).includes("must-not-be-exported"));
    await attach("project.json",Buffer.from(JSON.stringify(project)));
    const saved=await stats();
    assert.equal(saved.shaped,hasLibrary?11:9);
    assert.equal(saved.lightMode,"studio");assert.equal(saved.exposure,84);
    project.structure.shapeTemplates[0].boxes[0][6]="absent";
    await at("file").setInputFiles({name:"bad.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(project))});
    await at("error").waitFor({state:"visible"});
    assert.match(await at("error").textContent(),/未知材料/);
    assert.equal((await stats()).builds,saved.builds);
    assert.equal((await stats()).shaped,saved.shaped);
    assert.equal(await at("canvas").evaluate(c=>c.getContext("webgl2").getError()),0);
    assert.deepEqual(errors,[]);
    return {initial:initial.shaped,worker:true,library:hasLibrary,roundTrip:saved.shaped,rollback:true};
  }finally{await page.close()}
}
(async()=>{
  const {s}=await make(demo());
  const other=demo();
  other.materials.post={name:"扶手",color:"#00ff00",geometry:{boxes:[[0,0,12,16,24,14]]}};
  other.boxes.push([4,0,-1,1,1,1,"post",0,1]);
  const {s:mixed}=await make(other);
  for(const software of [false,true]){
    const args=["--ignore-gpu-blocklist","--enable-unsafe-swiftshader"];
    if(software)args.push("--use-angle=swiftshader");
    const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || undefined,args});
    try{
      const page=await browser.newPage();
      page.on("pageerror",e=>console.error(e.message));
      await page.addScriptTag({content:library});
      const report=await page.evaluate(checkGPU,[s,mixed]);
      assert(!software || report.software);
      await page.close();
      console.log(JSON.stringify(report));
      if(!software && process.argv[2])console.log(JSON.stringify(await checkEntry(browser,process.argv[2])));
    }finally{await browser.close()}
  }
})().catch(e=>{console.error(e.stack);process.exitCode=1});

// Optional integration test with Node Playwright and a WebGL 2 Chromium. No machine assets.
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {pathToFileURL}=require("node:url");

async function run(dir){
  const file=name=>path.join(dir,name);
  const build=(...args)=>execFileSync(process.env.PYTHON || "python",["-B","-X","utf8","agent.py",...args],
    {cwd:__dirname,encoding:"utf8"});
  build("examples/turbine.csv","--mapping","examples/turbine.mapping.json","--save-structure",file("rig.json"));
  const rig=JSON.parse(fs.readFileSync(file("rig.json"),"utf8"));
  const old=structuredClone(rig);
  old.name="前版";
  old.boxes.find(b=>b[6]==="glass")[6]="housing";
  old.parts.reverse();
  for(const b of old.boxes)b[7]=old.parts.length-1-b[7];
  delete old.sourceSha256;
  fs.writeFileSync(file("old.json"),JSON.stringify(old),{encoding:"utf8",flag:"wx"});
  build(file("rig.json"),"--view","examples/turbine.view.json","--section","examples/turbine.section.json",
    "--compare",file("old.json"),"-o",file("edit.html"));
  build("examples/sweep.json","examples/press.json","-o",file("blank.html"));
  execFileSync(process.execPath,[path.join(__dirname,"mesh-test.cjs"),"--html",file("renderer.html")]);
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,
    args:["--ignore-gpu-blocklist","--enable-unsafe-swiftshader"],headless:true});
  try{
    const page=await browser.newPage({acceptDownloads:true,viewport:{width:1366,height:900}});
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on("pageerror",err=>errors.push(err.message));
    const at=name=>page.locator("#nh-"+name), stats=()=>at("preview").evaluate(e=>e.previewStats());
    const section=name=>page.locator('[data-ns="'+name+'"]');
    const goto=async name=>{
      await page.goto(pathToFileURL(file(name)).href);
      await page.waitForFunction(()=>document.querySelector("#nh-preview")?.previewStats?.().ready);
      assert(!(await at("error").isVisible()),await at("error").textContent());
    };
    const save=async (id,name)=>{
      const [d]=await Promise.all([page.waitForEvent("download",{timeout:60000}),at(id).click()]);
      assert.equal(await d.failure(),null);
      await d.saveAs(file(name));
      if(name.endsWith(".json"))return JSON.parse(fs.readFileSync(file(name),"utf8"));
    };
    await page.goto(pathToFileURL(file("renderer.html")).href);
    await page.waitForFunction(()=>!document.body.textContent.startsWith("running"));
    const message=await page.locator("body").textContent();
    assert(message.startsWith('{"ok":true'),message);
    await goto("edit.html");
    await page.waitForFunction(()=>document.querySelector("#nh-preview").previewStats().differences===1);
    assert.equal(await section("material").textContent(),"玻璃");
    const initial=await stats();
    const grid=at("section").locator("canvas");
    // The inline host accepts JSON values only. A reset must overwrite the
    // previous pan even when optional fields no longer have a value.
    await page.evaluate(()=>{
      window.openai={async setWidgetState(next){
        JSON.stringify(next,(_,v)=>{if(v===undefined)throw Error("undefined in snapshot");return v});
        this.widgetState=next;
      }};
    });
    const snapshot=()=>page.evaluate(()=>window.openai.widgetState.privateContent.document.section);
    const drag=async(dx,dy,cancel=false)=>{
      await grid.scrollIntoViewIfNeeded();
      const b=await grid.boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2;
      const step=await grid.evaluate(c=>(Math.min(c.clientWidth,c.clientHeight)-16)/15);
      await page.mouse.move(x,y);
      await page.mouse.down({button:"right"});
      await page.mouse.move(x+dx,y+dy,{steps:4});
      if(cancel)await page.keyboard.press("Escape");
      await page.mouse.up({button:"right"});
      assert.equal(await grid.evaluate(c=>c.classList.contains("ns-panning")),false);
      return {x:x+dx,y:y+dy,step};
    };
    const before=await save("save-view","before-pan.json");
    const p=await drag(36,21);
    const moved=await save("save-view","moved.json");
    assert.deepEqual(await snapshot(),moved.section);
    assert.deepEqual(moved.camera,before.camera);
    assert.deepEqual(moved.selection,before.selection);
    assert(Math.abs(moved.section.pan[0]*p.step+36)<.2 && Math.abs(moved.section.pan[1]*p.step-21)<.2);
    await page.mouse.click(p.x,p.y);
    assert.match(await section("position").textContent(),/XYZ \(0, 1, 0\)/);
    await page.mouse.click(p.x,p.y+p.step);
    assert.equal(await section("material").textContent(),"玻璃");
    await drag(-31,-10,true);
    assert.deepEqual((await save("save-view","cancel-pan.json")).section,moved.section);
    await section("next").click();assert.equal(await section("material").textContent(),"框架");
    await at("grip").press("ArrowDown");assert.equal(await section("material").textContent(),"玻璃");
    assert.equal((await stats()).builds,initial.builds);
    await at("hold").focus();await page.keyboard.down("Space");
    assert.equal(await section("material").textContent(),"底座");
    await page.keyboard.up("Space");
    assert.equal(await section("material").textContent(),"玻璃");
    assert.deepEqual((await save("save-view","layer-pan.json")).section,moved.section);
    await page.locator('[data-view="full"]').click();
    await drag(-28,32);
    const full=await save("save-view","full-pan.json");
    assert.equal(full.section.view,"full");
    assert(full.section.pan[0]>0 && full.section.pan[1]>0);
    assert.deepEqual(await snapshot(),full.section);
    await page.locator('[data-view="full"]').click();
    assert.equal((await save("save-view","reset-pan.json")).section.pan,undefined);
    assert.equal((await snapshot()).pan,undefined);
    await page.locator('[data-view="detail"]').click();
    await drag(18,-25);
    await at("follow").selectOption("slow");
    await at("mechanical").fill("3");
    await at("mechanical").press("Tab");
    assert.equal(await at("clock").inputValue(),"0.25");
    await at("parts").locator("input").last().uncheck();
    const project=await save("save-project","rig.project.json");
    assert.deepEqual(project.view.hiddenPartIds,["upper"]);
    assert.deepEqual(project.view.selection,[0,1,-1]);
    assert(project.view.section.pan.every(n=>n<0));
    assert.equal(project.view.camera.follow,"slow");
    assert.equal(project.view.animation.time,3);
    await at("more").locator("summary").click();
    await save("share","share.html");
    await goto("share.html");
    assert.equal(await at("machine").locator("option").count(),1);
    assert.equal(await section("material").textContent(),"玻璃");
    await goto("blank.html");
    if(await at("play").textContent()==="暂停")await at("play").click();
    await at("inspect").locator("summary").click();
    await at("check-motion").click();
    await at("check-result").locator("button").click();
    const collision=await save("save-view","collision.json");
    assert.equal(collision.animation.poseOverrides.rotor,90);
    await at("more").locator("summary").click();
    await save("png","frame.png");
    await save("gif","loop.gif");
    assert.equal(fs.readFileSync(file("loop.gif")).subarray(0,6).toString(),"GIF89a");
    assert.equal(fs.readFileSync(file("frame.png")).readUInt32BE(0),0x89504e47);
    await at("file").setInputFiles(file("rig.project.json"));
    await page.waitForFunction(()=>document.querySelector("#nh-preview").previewStats().machine==="双转子测试台");
    const view=await save("save-view","first.json");
    assert.deepEqual(view.animation,project.view.animation);
    assert.deepEqual(view.hiddenPartIds,project.view.hiddenPartIds);
    assert.deepEqual(view.section,project.view.section);
    assert(Math.abs(view.camera.yaw-project.view.camera.yaw)<1e-8);
    const wrong=structuredClone(view);wrong.camera.span=-1;
    await at("file").setInputFiles({name:"bad.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(wrong))});
    await at("error").waitFor({state:"visible"});
    assert.deepEqual(await save("save-view","after.json"),view);
    for(const width of [1440,1024,736,390,320]){
      await page.setViewportSize({width,height:820});
      await page.evaluate(()=>new Promise(requestAnimationFrame));
      const bad=await page.evaluate(()=>{
        if(document.documentElement.scrollWidth<=innerWidth+1)return [];
        return [...document.querySelectorAll("#nh-preview *")].filter(n=>n.getBoundingClientRect().right>innerWidth+1)
          .map(n=>[n.id || n.className || n.tagName,Math.round(n.getBoundingClientRect().right)]);
      });
      assert.deepEqual(bad,[],"horizontal overflow at "+width+" "+JSON.stringify(bad));
      const covered=await at("preview").evaluate(root=>{
        const box=root.getBoundingClientRect();
        return [...root.querySelectorAll("button,select,summary,input")].filter(el=>{
          const r=el.getBoundingClientRect();
          return r.width && r.height && r.top<box.top+64 && r.right>box.right-119.5;
        }).map(el=>el.id || el.textContent);
      });
      assert.deepEqual(covered,[],"host fullscreen control overlap at "+width);
    }
    assert.equal(await at("canvas").evaluate(c=>c.getContext("webgl2").getError()),0);
    // One box expands into one million cells. The browser must be able to
    // build, time and ray-pick it without baking a rotation into the camera.
    assert(await at("trial").isHidden());
    await page.setViewportSize({width:1280,height:820});
    const solid={name:"实心建筑",parts:[{name:"外墙"}],materials:{a:{name:"墙砖",color:"#eaad75"}},
      boxes:[[-50,0,-50,100,100,100,"a",0,1]]};
    await at("file").setInputFiles({name:"building.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(solid))});
    await page.waitForFunction(()=>document.querySelector("#nh-preview").previewStats().machine==="实心建筑");
    const assembled=await stats();
    assert.equal(assembled.quads,6);
    assert.equal(assembled.exposed,60000);
    assert(await at("trial").isVisible());
    await at("render-info").locator("summary").click();
    await at("renderer").selectOption("grid");
    await page.waitForFunction(()=>document.querySelector("#nh-preview").previewStats().method==="grid");
    const original=await save("save-view","start.json");
    await at("trial").click();
    await at("trial").press("Escape");
    assert.equal(await at("trial").textContent(),"试转测速");
    assert.equal((await stats()).trial,null);
    await at("trial").click();
    await at("rate").waitFor({state:"visible"});
    const result=(await stats()).trial;
    assert(result.fps>0 && result.p95>0 && result.width===480 && result.method==="grid");
    assert.equal((await stats()).builds,assembled.builds);
    assert.deepEqual((await save("save-view","finish.json")).camera,original.camera);
    await at("renderer").selectOption("mesh");
    await page.waitForFunction(()=>document.querySelector("#nh-preview").previewStats().method==="mesh");
    await at("canvas").click();
    assert((await save("save-view","picked.json")).selection?.length===3);
    assert.equal(await at("canvas").evaluate(c=>c.getContext("webgl2").getError()),0);
    const {modern,classic}=require("./import-source-test.cjs").browserFixtures();
    const fixture=(name,buffer)=>({name,mimeType:"application/octet-stream",buffer});
    const added=async action=>{
      const old=await at("machine").locator("option").count();
      await action();
      await page.waitForFunction(old=>document.getElementById("nh-machine").options.length>old &&
        document.getElementById("nh-preview").previewStats().ready || !document.getElementById("nh-error").hidden,old);
      assert(await at("error").isHidden(),await at("error").textContent());
    };
    await at("lighting").click();
    assert.equal((await stats()).lighting,false);
    assert(await at("glow").isDisabled());
    await added(()=>at("file").setInputFiles(fixture("大厅.litematic",modern)));
    const imported=await save("save-project","hall.project.json");
    assert.equal(imported.structure.importInfo.occupied,2);
    assert.equal(imported.structure.materials["minecraft:glass"].surface,"glass");
    assert.equal(imported.view.display.lighting,false);
    await added(()=>at("preview").evaluate((root,bytes)=>{
      const dataTransfer=new DataTransfer();
      dataTransfer.items.add(new File([Uint8Array.from(bytes)],"旧版.schematic"));
      root.dispatchEvent(new DragEvent("drop",{dataTransfer,bubbles:true,cancelable:true}));
    },[...classic]));
    const second=await save("save-project","classic.project.json");
    assert.deepEqual(Object.values(second.structure.materials).map(m=>m.canonicalBlock),
      Object.keys(imported.structure.materials));
    const previous=await at("machine").evaluate(el=>el.selectedIndex-1);
    await at("baseline").selectOption(String(previous));
    await page.waitForFunction(()=>document.querySelector("#nh-preview").previewStats().differences===0);
    assert.match(await at("diff-scope").textContent(),/跨格式/);
    await at("hold").focus();await page.keyboard.down("Space");await page.keyboard.up("Space");
    await at("baseline").selectOption("");
    assert.equal((await stats()).lighting,false);
    await at("lighting").click();
    await added(()=>at("file").setInputFiles(file("hall.project.json")));
    assert.equal((await stats()).lighting,false);
    await at("file").setInputFiles(fixture("broken.litematic",modern.subarray(0,-3)));
    await at("error").waitFor({state:"visible"});
    assert.match(await at("error").textContent(),/压缩/);
    assert.equal((await stats()).machine,"拱廊");
    await at("paste").click();
    await at("source").fill('String[][] first={{"~A"}}; String[][] tower={{"~B"},{" C"}};');
    await at("source").press("Control+Enter");
    await at("array").waitFor({state:"visible"});
    await at("array").selectOption("tower");
    await at("front").selectOption("west");
    await at("order").selectOption("cb");
    await added(()=>at("reread").click());
    const tower=await save("save-project","tower.project.json");
    assert.equal(tower.structure.importInfo.array,"tower");
    assert.deepEqual(tower.structure.boxes.find(b=>b[6]==="C").slice(0,3),[1,0,1]);
    await at("file").setInputFiles(fixture("old.java",Buffer.from('class A{String[][] hall={{"~D"}};}')));
    await page.waitForFunction(()=>document.querySelector("#nh-preview").previewStats().machine==="old");
    await at("paste").click();
    await at("source").fill('{{"~A"}}');
    await added(()=>at("read-source").click());
    assert.equal((await stats()).lighting,false);
    assert.equal(await at("canvas").evaluate(c=>c.getContext("webgl2").getError()),0);
    assert.deepEqual(errors,[]);
    console.log("WebGL, slice panning, comparison, collision, PNG/GIF, project, sharing, rollback, million-cell rotation, file/drop/paste and lighting passed.");
  }finally{await browser.close()}
}

const dir=fs.mkdtempSync(path.join(os.tmpdir(),"structure-preview-"));
run(dir).catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  // All fixtures are direct children of this process's dedicated scratch directory.
  for(const entry of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,entry));
  fs.rmdirSync(dir);
});

// Only pass local previews you trust. This runs their JavaScript in a fresh browser.
// node benchmark.cjs out/station.html [more.html ...] > measurements.jsonl
const {chromium}=require("playwright");
const {pathToFileURL}=require("node:url");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const frames=Number(process.env.ORBIT_FRAMES || 90);
const viewport=process.env.PREVIEW_SIZE || "1440x960";
const [width,height]=viewport.split("x").map(Number);
const sweep=process.env.PREVIEW_SWEEP===undefined?null:Number(process.env.PREVIEW_SWEEP);
const settle=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const round=n=>Math.round(n*100)/100;
const summary=values=>{
  const sorted=[...values].sort((a,b)=>a-b);
  const rank=q=>round(sorted[Math.min(sorted.length-1,Math.floor(q*sorted.length))]);
  return {p50:rank(.5),p95:rank(.95),max:rank(1)};
};
async function measure(browser,filename) {
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
  try{
    const fail=[];
    page.on("pageerror",e=>{fail.push(e.message);console.error(e.message)});
    await page.addInitScript(()=>{
      window.addEventListener("error",e=>{window.previewError=e.message});
      const raf=window.requestAnimationFrame.bind(window),probe=window.probe={
        cold:null,times:[],sync:false,px:new Uint8Array(4),pointer:null
      };
      // Without readback a timer around gl.draw... measures submission, not completion.
      window.requestAnimationFrame=fn=>raf(stamp=>{
        const root=document.getElementById("nh-preview");
        const stats=root?.previewStats;
        if(!stats || probe.cold && !probe.sync)return fn(stamp);
        const n=stats().frames,t0=performance.now();
        const result=fn(stamp);
        if(n!==stats().frames){
          const gl=document.getElementById("nh-canvas").getContext("webgl2");
          gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,probe.px);
          if(!probe.cold)probe.cold=performance.now();
          if(probe.sync)probe.times.push(performance.now()-t0);
        }
        return result;
      });
      window.addEventListener("pointerdown",e=>{probe.pointer=e.pointerId},true);
    });
    const at=id=>page.locator("#nh-"+id);
    await page.goto(pathToFileURL(path.resolve(filename)).href);
    await page.waitForFunction(()=>window.previewError || window.probe.cold!==null || !document.querySelector("#nh-error")?.hidden,null,{timeout:90000});
    assert.deepEqual(fail,[]);
    assert(!(await at("error").isVisible()),await at("error").textContent());
    // Keep loadMs comparable by applying the optional named view after the first readback.
    if(process.env.PREVIEW_VIEW)await at("camera").evaluate((menu,label)=>{
      const option=Array.from(menu.options).find(v=>v.text===label && !v.disabled);
      if(!option)throw Error("Unavailable view "+label);
      menu.value=option.value;menu.dispatchEvent(new Event("change"));
    },process.env.PREVIEW_VIEW);
    if(process.env.PREVIEW_FULL==="1")await page.evaluate(()=>{
      const boost=document.getElementById("nh-boost");
      if(boost.checked)boost.click();
    });
    if(process.env.PREVIEW_LIGHTING!==undefined)await page.evaluate(value=>{
      const button=document.getElementById("nh-lighting");
      if(!button || !["0","1"].includes(value))throw Error("Use PREVIEW_LIGHTING=0 or 1 with a lighting-enabled page");
      if((button.getAttribute("aria-pressed")==="true")!==(value==="1"))button.click();
    },process.env.PREVIEW_LIGHTING);
    if(process.env.PREVIEW_PATH)await page.evaluate(value=>{
      const field=document.getElementById("nh-renderer");
      if(!field || !["mesh","grid","auto"].includes(value))throw Error("Invalid render path");
      field.value=value;field.dispatchEvent(new Event("change"));
    },process.env.PREVIEW_PATH);
    const init=await page.evaluate(()=>{
      const gl=document.getElementById("nh-canvas").getContext("webgl2");
      const info=gl.getExtension("WEBGL_debug_renderer_info");
      const st=document.getElementById("nh-preview").previewStats();
      return {renderer:info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):"unknown",boost:document.getElementById("nh-boost").checked,
        loadMs:Math.round(probe.cold),buildMs:Math.round(st.ms),quads:st.quads,area:st.exposed,shaped:st.shaped,shapeTriangles:st.triangles,shapeGroups:st.groups,
        name:st.machine,count:document.getElementById("nh-count").textContent,lighting:st.lighting,
        style:document.getElementById("nh-style").value,camera:document.getElementById("nh-camera").selectedOptions[0].text,
        canvas:[gl.drawingBufferWidth,gl.drawingBufferHeight]};
    });
    if(process.env.PREVIEW_LIGHTING!==undefined)assert.equal(init.lighting,process.env.PREVIEW_LIGHTING==="1");
    const session=await page.context().newCDPSession(page);
    await session.send("HeapProfiler.collectGarbage");
    const usage=await session.send("Runtime.getHeapUsage");
    const mem={heapMiB:round(usage.usedSize/1048576),buffersMiB:round((usage.backingStorageSize||0)/1048576)};
    const stats=()=>at("preview").evaluate(n=>n.previewStats());
    const canvas=at("canvas");
    async function orbit(sync,count){
      const box=await canvas.boundingBox();
      const x=box.x+box.width*.25,y=box.y+box.height*.52;
      await page.mouse.move(x,y);await page.mouse.down();
      const result=await page.evaluate(async({x,y,count,sync,sweep})=>{
        const root=document.getElementById("nh-preview"),canvas=document.getElementById("nh-canvas");
        const step=()=>new Promise(requestAnimationFrame);
        const warmup=8, intervals=[], layers=[];
        // Default to the original orbit. A small sweep keeps a close-up on its facade.
        const distance=sweep===null?7.7:sweep*Math.PI/180/.008/(count+warmup);
        for(let i=1;i<=warmup+count;i++){
          if(i===warmup+1){
            probe.sync=sync;probe.times=[];
            probe.start=performance.now();probe.last=probe.start;probe.initial=root.previewStats().frames;
          }
          // A real held pointer, with one evenly spaced rotation input per frame.
          canvas.dispatchEvent(new PointerEvent("pointermove",{pointerId:probe.pointer,pointerType:"mouse",
            buttons:1,clientX:x+i*distance,clientY:y+11*Math.sin(i/17)}));
          await step();
          if(i>warmup){
            const now=performance.now();
            intervals.push(now-probe.last);probe.last=now;
            if(sweep!==null)layers.push(root.previewStats().panes);
          }
        }
        probe.sync=false;
        const info=root.previewStats();
        return {intervals,layers,times:probe.times,frames:info.frames-probe.initial,elapsed:probe.last-probe.start,
          canvas:[canvas.width,canvas.height],drawn:info.drawn,method:info.method,panes:info.panes};
      },{x,y,count,sync,sweep});
      await page.mouse.up();
      assert(result.frames>=count*.95,"missed drag frames");
      if(sync){
        assert(result.times.length>=count*.95,"missing readback");
        return {syncMs:summary(result.times)};
      }
      return {fps:round(result.frames*1000/result.elapsed),frameMs:summary(result.intervals),
        ...(result.layers.length?{sweep,paneMin:Math.min(...result.layers),paneMax:Math.max(...result.layers)}:{}),
        canvas:result.canvas,drawn:result.drawn,method:result.method,panes:result.panes};
    }
    const home=await orbit(false,frames);
    if(!process.env.NO_READBACK)Object.assign(home,await orbit(true,Math.max(18,frames>>2)));
    const report={file:path.basename(filename),bytes:fs.statSync(filename).size,viewport:[width,height],...init,...mem,home};
    if(!process.env.ORBIT_ONLY){
      await at("fit").click();
      await page.evaluate(()=>{
        for(let i=0;i<9;i++)document.getElementById("nh-plus").click();
      });
      report.close=await orbit(false,frames);
      if(!process.env.NO_READBACK)Object.assign(report.close,await orbit(true,Math.max(18,frames>>2)));
      await at("fit").click();
      await settle(300);
      const before=await stats();
      const picks=await canvas.evaluate(async c=>{
        const r=c.getBoundingClientRect(),times=[];
        for(let i=0;i<11;i++){
          const p={pointerId:1,button:0,clientX:r.left+r.width*(.4+.02*i),clientY:r.top+r.height*.5};
          // Call the installed handlers with a real mouse pointer id, without allocating another page.
          const start=performance.now();
          c.onpointerdown(p);c.onpointerup(p);times.push(performance.now()-start);
          await new Promise(requestAnimationFrame);
        }
        return times;
      });
      report.pickMs=summary(picks);
      await at("slice").click();
      await settle(300);
      const layers=await page.evaluate(async()=>{
        const button=document.querySelector('[data-ns="next"]'),back=document.querySelector('[data-ns="back"]');
        const times=[];
        for(let i=0;i<12;i++){
          const t0=performance.now();(button.disabled?back:button).click();times.push(performance.now()-t0);
          await new Promise(requestAnimationFrame);
        }
        return times;
      });
      report.layerCpuMs=summary(layers);
      const after=await stats();
      report.rebuilds=after.builds-before.builds;
      assert.equal(report.rebuilds,0);
      await at("slice").click();
      await at("axis").selectOption("1");
      report.halfBuildMs=round((await stats()).ms);
      await at("axis").selectOption("-1");
      report.restoreBuildMs=round((await stats()).ms);
    }
    assert.equal(await canvas.evaluate(c=>c.getContext("webgl2").getError()),0);
    assert.deepEqual(fail,[]);
    return report;
  }finally{await page.close()}
}
(async()=>{
  if(!process.argv[2] || !Number.isInteger(frames) || frames<10)throw Error("Pass one or more offline HTML previews, ORBIT_FRAMES >= 10");
  if(!/^\d+x\d+$/.test(viewport) || width<320 || height<320 || width>7680 || height>7680)
    throw Error("PREVIEW_SIZE should be WIDTHxHEIGHT with sides from 320 to 7680");
  if(sweep!==null && !(Math.abs(sweep)>0 && Math.abs(sweep)<=360))
    throw Error("PREVIEW_SWEEP must be a nonzero angle within ±360 degrees");
  const args=["--ignore-gpu-blocklist","--enable-unsafe-swiftshader"];
  if(process.env.PREVIEW_SOFTWARE==="1")args.push("--use-angle=swiftshader");
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,headless:true,args});
  try{
    for(const f of process.argv.slice(2))console.log(JSON.stringify({browser:browser.version(),frames,...await measure(browser,f)}));
  }finally{await browser.close()}
})().catch(e=>{console.error(e.stack);process.exitCode=1});

// Scene-wide median cut and delta-frame LZW.
function gifPalette(hist){
 const nonempty=[];
 for(let k=0;k<hist.length;k++)if(hist[k]){
  nonempty.push([((k>>12)<<2)+2,((k>>6&63)<<2)+2,((k&63)<<2)+2,Math.sqrt(hist[k])]);
 }
 const box=points=>{
  const lo=[256,256,256],hi=[0,0,0];let total=0;
  for(const p of points){
   total+=p[3];
   for(let i=0;i<3;i++){lo[i]=Math.min(lo[i],p[i]);hi[i]=Math.max(hi[i],p[i])}
  }
  const ranges=hi.map((h,i)=>(h-lo[i])*[.88,1,.84][i]);
  const extent=Math.max(...ranges);
  return {points,total,channel:ranges.indexOf(extent),score:extent*extent*Math.sqrt(total)};
 };
 const boxes=[box(nonempty)];
 while(boxes.length<255){
  boxes.sort((a,b)=>b.score-a.score);
  if(!boxes[0].score)break;
  const {points,total,channel}=boxes.shift();
  points.sort((a,b)=>a[channel]-b[channel]);
  let i=0,sum=0;
  while(i<points.length-1&&sum<total*.5)sum+=points[i++][3];
  boxes.push(box(points.slice(0,i)),box(points.slice(i)));
 }
 const palette=new Uint8Array(768);
 boxes.forEach(({points,total},n)=>{
  for(let j=0;j<3;j++)palette[3*n+j]=Math.round(points.reduce((s,p)=>s+p[j]*p[3],0)/total);
 });
 const cache=new Int16Array(1<<18).fill(-1);
 function color(k){
  if(cache[k]!==-1)return cache[k];
  const r=(k>>12)*4+2,g=((k>>6)&63)*4+2,b=(k&63)*4+2;
  let best=1e9,which=0;
  for(let i=0;i<boxes.length;i++){
   const n=i*3,dist=(r-palette[n])**2+1.25*(g-palette[n+1])**2+.85*(b-palette[n+2])**2;
   if(dist<best){best=dist;which=i}
  }
  return cache[k]=which;
 }
 return {palette,color};
}
function giftape(width,height,colors,repeat){
 const parts=[];
 const word=n=>[n&255,n>>8],bytes=(...v)=>parts.push(Uint8Array.from(v));
 const ascii=v=>parts.push(new TextEncoder().encode(v));
 ascii('GIF89a');
 bytes(...word(width),...word(height),247,0,0);
 parts.push(colors.palette);
 if(repeat){bytes(33,255,11);ascii('NETSCAPE2.0');bytes(3,1,0,0,0)}
 const prev=new Uint8Array(width*height),delta=new Uint8Array(width*height);
 const lut=new Uint16Array(4096*256),touched=new Uint32Array(4096);
 let first=true;
 function add(rgba,delay){
  let l=width,r=-1,top=height,bottom=-1;
  for(let y=0,p=0;y<height;y++)for(let x=0;x<width;x++,p++){
   const n=p*4,k=((rgba[n]>>2)<<12)|((rgba[n+1]>>2)<<6)|(rgba[n+2]>>2);
   const v=colors.color(k);
   if(!first&&v===prev[p]){delta[p]=255;continue}
   prev[p]=delta[p]=v;
   if(x<l)l=x;if(x>r)r=x;if(y<top)top=y;if(y>bottom)bottom=y;
  }
  if(r<0)l=r=top=bottom=0;
  bytes(33,249,4,first?4:5,...word(delay),255,0);
  const w=r-l+1,h=bottom-top+1;
  bytes(44,...word(l),...word(top),...word(w),...word(h),0,8);
  first=false;
  const out=new Uint8Array(w*h*2+100);
  let len=0,packet=0,bits=0,buf=0,size=9,next=258;
  function emitByte(b){
   if(packet===0){out[len++]=0;packet=len}
   out[len++]=b;
   if(len-packet===255){out[packet-1]=255;packet=0}
  }
  function emit(code){
   buf|=code<<bits;bits+=size;
   while(bits>=8){emitByte(buf&255);buf>>>=8;bits-=8}
  }
  function reset(){
   for(let i=258;i<next;i++)lut[touched[i]]=0;
   size=9;next=258;
  }
  emit(256);
  let prefix=-1;
  for(let y=top;y<=bottom;y++)for(let x=l;x<=r;x++){
   const v=delta[y*width+x];
   if(prefix<0){prefix=v;continue}
   const key=prefix*256+v,found=lut[key];
   if(found){prefix=found;continue}
   emit(prefix);
   if(next===1<<size&&size<12)size++;
   if(next===4096){emit(256);reset()}
   else{touched[next]=key;lut[key]=next++}
   prefix=v;
  }
  emit(prefix);
  if(next===1<<size&&size<12)size++;
  emit(257);
  if(bits)emitByte(buf&255);
  if(packet)out[packet-1]=len-packet;
  out[len++]=0;
  reset();parts.push(out.slice(0,len));
 }
 return {add,finish(){bytes(59);return new Blob(parts,{type:'image/gif'})}};
}

function downloadFile(blob, name){
    if(!blob)throw Error("导出失败");
    const link=document.createElement("a");
    link.href=URL.createObjectURL(blob);
    link.download=name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
function installExports(){
  const note=el("export-note");
  let cancel=false;
  function filename(){
    return scene.name.replace(/[\\/:*?"<>|]/g,"_")+"-"+scene.tiers[state.tier-1];
  }
  el("png").onclick=()=>{
    if(loading || !mesh || reviewing || exporting)return;
    const name=filename()+".png";
    draw(false,true);
    canvas.toBlob(blob=>downloadFile(blob,name));
    request();
  };
  el("gif").onclick=async()=>{
    if(exporting){cancel=true;return;}
    if(loading || !mesh || reviewing)return;
    const fx=scene.animation, duration=+el("duration").value;
    const fps=20, total=duration*fps;
    const original=state.clock, phase=Math.max(0,original.phase);
    const [width,height]=actualSize(),scale=Math.min(1,800/Math.max(width,height));
    const w=Math.max(1,Math.round(width*scale)), h=Math.max(1,Math.round(height*scale));
    const wraps=duration%fx.cycle===0 && rotations(scene).every(g=>{
      const turns=duration*g.degreesPerSecond/360;
      return Math.abs(turns-Math.round(turns))<1e-8;
    });
    const copy=document.createElement("canvas");
    copy.width=w;copy.height=h;
    const ctx=copy.getContext("2d",{willReadFrequently:true,alpha:false});
    const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
    function capture(t){
      state.clock={mode:"run",drive:1,left:0,time:original.time+t,phase:(phase+t)%fx.cycle};
      gpu.draw(scene,model,state,theme,false,null,true);
      ctx.drawImage(canvas,0,0);
      if(wraps && t>duration-.65){
        state.clock.time-=duration;
        gpu.draw(scene,model,state,theme,false,null,true);
        const x=1-(duration-t)/.65;
        ctx.globalAlpha=x*x*(3-2*x);
        ctx.drawImage(canvas,0,0);
        ctx.globalAlpha=1;
      }
      return ctx.getImageData(0,0,w,h).data;
    }
    const controls=[...root.querySelectorAll("header select,header button")].filter(b=>b!==el("gif"));
    exporting=true;cancel=false;
    root.querySelector(".workspace").inert=true;
    controls.forEach(b=>b.disabled=true);
    el("gif").textContent="取消导出";
    try{
      gpu.resize(w,h);
      note.textContent="采样调色板…";
      const histogram=new Uint32Array(1<<18);
      for(let i=0;i<16;i++){
        await pause();
        if(cancel)return;
        const rgba=capture(duration*i/16);
        for(let j=0;j<rgba.length;j+=16)
          histogram[((rgba[j]>>2)<<12)|((rgba[j+1]>>2)<<6)|(rgba[j+2]>>2)]++;
      }
      const tape=giftape(w,h,gifPalette(histogram),true);
      let mark=0;
      for(let i=0;i<total;i++){
        if(cancel)return;
        tape.add(capture(i/fps),100/fps);
        if(performance.now()-mark>75){
          note.textContent="连续加工 · "+Math.floor(100*(i+1)/total)+"%";
          await pause();
          mark=performance.now();
        }
      }
      const result=tape.finish();
      downloadFile(result,filename()+"-"+duration+"s.gif");
      note.textContent=(result.size/1048576).toFixed(1)+" MB";
    }catch(e){error(e)}
    finally{
      if(cancel)note.textContent="已取消";
      exporting=false;state.clock=original;last=0;
      el("gif").textContent="导出 GIF";
      controls.forEach(b=>b.disabled=false);
      root.querySelector(".workspace").inert=false;
      request();
    }
  };
}

function setupFinish(){
  const menu=el("finish-mat"),surface=el("surface"),opacity=el("opacity");
  menu.replaceChildren(...scene.materials.flatMap((m,i)=>m.air?[]:[new Option(m.name,i)]));
  const refresh=()=>{
    opacity.disabled=surface.value==="solid";
    el("opacity-note").textContent=opacity.value+"%";
  };
  menu.onchange=()=>{
    const m=scene.materials[+menu.value];
    if(!m)return;
    surface.value=m.surface || (m.opacity<1?"glass":"solid");
    opacity.value=Math.round(100*(m.opacity ?? (surface.value==="glass"?.32:1)));
    refresh();
  };
  surface.onchange=()=>{opacity.value=surface.value==="glass"?32:100;refresh()};
  opacity.oninput=refresh;
  menu.onchange();
  el("apply-surface").onclick=async()=>{
    const current=scene,i=+menu.value,mat=current.materials[i];
    if(!mat || exporting || loading || reviewing)return;
    const updated={...mat,surface:surface.value,opacity:+opacity.value/100};
    const candidate={...current,materials:current.materials.map((m,j)=>j===i?updated:m)};
    try{
      const maps=await readSurfaces(candidate);
      if(scene!==current || exporting || loading || reviewing)return;
      scene.materials[i]=updated;model.maps=maps;gpu.setSurfaces(maps);
      rebuild();save();notice(mat.name+" 的表面已更新，保存工程可保留这次调整");
    }catch(e){error(e)}
  };
}

function installFiles(){
  el("share").onclick=async()=>{
    if(!mesh || reviewing || loading || exporting)return;
    const {compareWith,...current}=scene;
    current.initialPreview=currentView();
    if(current.shapeCells){
      try{current.shapeCells=await encodeShapeCells(current)}catch(e){error(e);return}
    }
    const copy=offlineTemplate.cloneNode(true);
    copy.querySelector("#nh-data").textContent=JSON.stringify([current]).replace(/</g,"\\u003c");
    const content='<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
      '<meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<title>GTNH · 结构预览工作台</title><body>'+copy.outerHTML+'</body></html>';
    downloadFile(new Blob([content],{type:"text/html"}),current.name.replace(/[\\/:*?"<>|]/g,"_")+".html");
    notice("已导出当前一台机器的交互单页，包含全等级与当前视图");
  };
  for(const kind of ["view","project","structure"]){
    el("save-"+kind).onclick=()=>{
      if(loading || !mesh || reviewing || exporting)return;
      try{
        const view=currentView();
        const structure=kind==="view"?null:unpackStructure(scene,model);
        const data=kind==="view"?view:kind==="structure"?structure:{format:"gtnh-preview-project",version:1,structure,view};
        const name=scene.name.replace(/[\\/:*?"<>|]/g,"_")+"."+kind+".json";
        const blob=new Blob([JSON.stringify(data,null,kind==="view"?2:0)],{type:"application/json"});
        downloadFile(blob,name);
        notice(kind==="view"?"已保存当前机位和时钟":kind==="project"?"已保存本机全等级工程与当前视图":"已保存当前结构、贴图和运动定义");
      }catch(e){error(e)}
    };
  }
}

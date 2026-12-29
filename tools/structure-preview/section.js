const sectionChangeColors = {add:"#47dca0",remove:"#ff747d",material:"#ffc45c",part:"#a790ff"};
const sectionKinds = {add:"新增",remove:"移除",material:"材料或形状",part:"换部件"};
const sectionAxes = [[2,1],[0,2],[0,1]]; // Right, up in model coordinates.

// Read one plane of the visible grid. Never scan the entire volume on a layer change.
function sectionPlane(scene, model, axis, level) {
  const [u,v]=sectionAxes[axis], {grid,size,origin}=model;
  const stride=[1,size[0],size[0]*size[1]];
  const width=size[u]-2, height=size[v]-2;
  const counts=new Uint32Array(scene.materials.length);
  const base=(level-origin[axis])*stride[axis]+stride[u]+stride[v];
  let total=0, air=0;
  const present=level>=scene.lo[axis] && level<=scene.hi[axis];
  if(present){
    for(let y=0,row=base;y<height;y++,row+=stride[v]){
      for(let x=0,j=row;x<width;x++,j+=stride[u]){
        const m=grid[j]&model.matMask;
        if(m)counts[m-1]++;
      }
    }
    counts.forEach((n,i)=>{if(scene.materials[i].air)air+=n;else total+=n});
  }
  const left=origin[u]+1, bottom=origin[v]+1;
  function index(x,y) {
    x-=left;y-=bottom;
    return present && x>=0 && y>=0 && x<width && y<height ?
      base+x*stride[u]+y*stride[v] : 0;
  }
  const at=(x,y)=>grid[index(x,y)];
  return {u,v,counts,total,air,at,index};
}

// A layer is an orthographic view of one cell of depth. Cache the projected
// paths per shape and axis; never draw or classify an entire building here.
function projectShape(tpl,axis,u,v){
  const cache=tpl.projections??=[];
  if(cache[axis])return cache[axis];
  const a=tpl.vertices,sign=axis===0?-1:1;
  const faces=[];
  for(let i=0;i<a.length;i+=21){
    if(sign*a[i+3+axis]<=1e-7)continue;
    const depth=sign*(a[i+axis]+a[i+7+axis]+a[i+14+axis]);
    faces.push({i,depth,material:a[i+6]&2047});
  }
  faces.sort((a,b)=>a.depth-b.depth);
  const paths=[];
  for(const {i,material} of faces){
    let path=paths.at(-1)?.path;
    if(!path || paths.at(-1).material!==material)paths.push({material,path:path=new Path2D()});
    path.moveTo(a[i+u]+.5,.5-a[i+v]);
    path.lineTo(a[i+7+u]+.5,.5-a[i+7+v]);
    path.lineTo(a[i+14+u]+.5,.5-a[i+14+v]);
    path.closePath();
  }
  cache[axis]=paths;
  return paths;
}

function sectionProjection(slice, lo, hi, width, height) {
  const [u,v]=sectionAxes["XYZ".indexOf(slice.axis)], detail=slice.view==="detail";
  const scale=i=>detail ? 15 : hi[i]-lo[i]+1;
  const base=i=>detail ? (slice.pan || Math.abs(slice.cell[i]-slice.center[i])<=7 ?
    slice.center[i] : slice.cell[i]) : (lo[i]+hi[i])*.5;
  const [du,dv]=slice.pan || [0,0],cu=base(u)+du,cv=base(v)+dv;
  const step=Math.max(.001,Math.min((width-16)/scale(u),(height-16)/scale(v)));
  const x=n=>width*.5+(n-cu)*step, y=n=>height*.5-(n-cv)*step;
  function pick(px,py) {
    const p=slice.cell.slice();
    p[u]=Math.round((px-width*.5)/step+cu) || 0;
    p[v]=Math.round((height*.5-py)/step+cv) || 0;
    return p;
  }
  function shift(dx,dy) {
    // Keep a strip of the model in reach, even when dragging outside the canvas.
    const move=(i,c,span)=>clamp(c,lo[i]-span,hi[i]+span)-base(i);
    const pan=[move(u,cu-dx/step,Math.max(0,width/2-16)/step),
               move(v,cv+dy/step,Math.max(0,height/2-16)/step)];
    const center=slice.center.slice();
    if(detail){center[u]=base(u);center[v]=base(v)}
    return {...slice,center,pan};
  }
  return {x,y,step,pick,shift};
}

function createSection(host,onChange) {
  host.classList.add("nh-section");
  host.innerHTML=`
    <div class="ns-row ns-header">
      <div role="group" aria-label="截面法向">
        <button type="button" data-axis="X">X 侧切</button>
        <button type="button" data-axis="Y">Y 横切</button>
        <button type="button" data-axis="Z">Z 正切</button>
      </div>
      <div role="group" aria-label="截面范围">
        <button type="button" data-view="detail">局部</button>
        <button type="button" data-view="full">整层</button>
      </div>
    </div>
    <div class="ns-chart">
      <canvas tabindex="0" aria-label="单层正投影，右键拖动平移，点击或用方向键查格，滚轮或 Page Up、Page Down 翻层"></canvas>
    </div>
    <div class="ns-row ns-hint">
      <span data-ns="orient"></span><span>点选查格 · 右键平移 · 滚轮翻层</span>
    </div>
    <div class="ns-nav">
      <label><span data-ns="axis"></span><input type="number" step="1" aria-label="截面层号"></label>
      <button type="button" aria-label="上一层" data-ns="back">−</button>
      <input type="range" step="1" aria-label="截面位置">
      <button type="button" aria-label="下一层" data-ns="next">＋</button>
    </div>
    <div class="ns-info" aria-live="polite">
      <div class="ns-row"><strong data-ns="material"></strong><span data-ns="part"></span></div>
      <output data-ns="position"></output>
      <div data-ns="difference" hidden></div>
    </div>
    <div class="ns-summary">
      <div class="ns-row"><b data-ns="total"></b><span data-ns="bounds"></span></div>
      <div data-ns="changes" class="ns-tags"></div>
      <div data-ns="legend" class="ns-tags" tabindex="0" aria-label="本层材料统计"></div>
    </div>`;
  const item=name=>host.querySelector('[data-ns="'+name+'"]');
  const canvas=host.querySelector("canvas"), ctx=canvas.getContext("2d");
  const input=host.querySelector("input[type=number]"), range=host.querySelector("input[type=range]");
  const axes=host.querySelectorAll("[data-axis]"), views=host.querySelectorAll("[data-view]");
  let slice, axis, lo, hi, scene, plane, layerKey, source, projection, colors, changes=[];
  const within=p=>p.every((n,i)=>n>=lo[i] && n<=hi[i]);
  const format=n=>n.toLocaleString("zh-CN");
  function layer(n) {
    if(!Number.isFinite(n))n=slice.cell[axis];
    const cell=slice.cell.slice(), center=slice.center.slice();
    center[axis]=cell[axis]=Math.min(hi[axis],Math.max(lo[axis],Math.round(n)));
    input.value=cell[axis];
    if(cell[axis]!==slice.cell[axis])onChange({...slice,cell,center});
  }
  function select(cell,detail=false,keyboard=false) {
    if(!within(cell))return;
    const outside=keyboard && projection && (Math.abs(projection.x(cell[plane.u])-canvas.clientWidth/2)>canvas.clientWidth/2 ||
      Math.abs(projection.y(cell[plane.v])-canvas.clientHeight/2)>canvas.clientHeight/2);
    const recenter=detail || outside || (!slice.pan && sectionAxes[axis].some(i=>Math.abs(cell[i]-slice.center[i])>7));
    onChange({...slice,cell,pan:recenter?undefined:slice.pan,
      center:recenter?cell.slice():slice.center.slice(),view:detail?"detail":slice.view});
  }
  axes.forEach(b=>b.onclick=()=>onChange({...slice,axis:b.dataset.axis,center:slice.cell.slice(),pan:undefined}));
  views.forEach(b=>b.onclick=()=>onChange({...slice,view:b.dataset.view,center:slice.cell.slice(),pan:undefined}));
  item("back").onclick=()=>layer(slice.cell[axis]-1);
  item("next").onclick=()=>layer(slice.cell[axis]+1);
  range.oninput=()=>layer(range.valueAsNumber);
  input.onchange=()=>layer(input.valueAsNumber);
  input.onkeydown=e=>{
    if(e.key==="Enter"){e.preventDefault();layer(input.valueAsNumber);input.select()}
    if(e.key==="Escape")input.value=slice.cell[axis];
  };
  let drag=null,paintFrame=0,released=null;
  // Some browsers send the menu to the element under the release, even when
  // the canvas captured the pointer. Don't suppress other right-clicks.
  canvas.ownerDocument.addEventListener("contextmenu",e=>{
    const sameEnd=released && e.timeStamp-released.time<350 &&
      Math.abs(e.clientX-released.x)<2 && Math.abs(e.clientY-released.y)<2;
    if(e.target===canvas || drag || sameEnd)e.preventDefault();
    released=null;
  },true);
  canvas.onpointerdown=e=>{
    if(!projection || e.button!==2 || drag)return;
    e.preventDefault();
    canvas.focus({preventScroll:true});
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("ns-panning");
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,start:projection};
  };
  canvas.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return;
    if(!(e.buttons&2)){endPan(true);return}
    drag.preview=drag.start.shift(e.clientX-drag.x,e.clientY-drag.y);
    // Only the 2D projection moves. Reuse the layer, counts and the 3D mesh.
    if(!paintFrame)paintFrame=requestAnimationFrame(()=>{paintFrame=0;resize()});
  };
  function endPan(commit){
    if(!drag)return;
    const {preview,id}=drag;
    drag=null;
    if(paintFrame)cancelAnimationFrame(paintFrame);
    paintFrame=0;
    canvas.classList.remove("ns-panning");
    if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
    if(commit && preview)onChange(preview);
    if(slice!==preview)resize();
  }
  canvas.onpointerup=e=>{
    if(drag?.id!==e.pointerId)return;
    released={time:e.timeStamp,x:e.clientX,y:e.clientY};
    endPan(true);
  };
  canvas.onpointercancel=e=>{if(drag?.id===e.pointerId)endPan(false)};
  // On a release outside the embedded viewer, capture loss may be the only
  // notification the canvas receives when the pointer re-enters.
  canvas.onlostpointercapture=e=>{if(drag?.id===e.pointerId)endPan(!(e.buttons&2))};
  canvas.onblur=()=>endPan(false);
  canvas.onclick=e=>{
    if(!projection || e.button!==0 || drag)return;
    const rect=canvas.getBoundingClientRect();
    select(projection.pick(e.clientX-rect.left,e.clientY-rect.top),e.detail===2);
  };
  canvas.onkeydown=e=>{
    if(drag){if(e.key==="Escape")endPan(false);return}
    if(e.ctrlKey || e.metaKey || e.altKey)return;
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[e.key];
    if(delta){
      const p=slice.cell.slice();
      p[plane.u]+=delta[0];p[plane.v]+=delta[1];select(p,false,true);
    }else if(e.key==="PageUp" || e.key==="PageDown")layer(slice.cell[axis]+(e.key==="PageUp"?1:-1));
    else if(e.key==="Enter")select(slice.cell,true);
    else return;
    e.preventDefault();
  };
  let wheel=0, last=0;
  canvas.addEventListener("wheel",e=>{
    if(e.ctrlKey || e.metaKey || !e.deltaY)return;
    e.preventDefault();
    if(drag)return;
    if(e.timeStamp-last>150 || wheel*e.deltaY<0)wheel=0;
    last=e.timeStamp;
    wheel+=e.deltaY*(e.deltaMode===1 ? 20 : e.deltaMode===2 ? 100 : 1);
    if(Math.abs(wheel)>=40){layer(slice.cell[axis]+Math.sign(wheel));wheel=0}
  },{passive:false});

  function resize() {
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!plane || !w || !h)return;
    const ratio=Math.min(3,window.devicePixelRatio || 1);
    const sw=Math.round(w*ratio),sh=Math.round(h*ratio);
    if(canvas.width!==sw || canvas.height!==sh){canvas.width=sw;canvas.height=sh}
    ctx.setTransform(sw/w,0,0,sh/h,0,0);
    ctx.clearRect(0,0,w,h);
    const {u,v,at}=plane;
    projection=sectionProjection(drag?.preview || slice,lo,hi,w,h);
    const {step,x,y,pick}=projection;
    const start=pick(0,h),end=pick(w,0);
    const fg=getComputedStyle(canvas).color;
    ctx.strokeStyle=fg;
    if(step>=7){
      ctx.lineWidth=.8;ctx.globalAlpha=.16;
      ctx.beginPath();
      for(let i=start[u];i<=end[u];i++){ctx.moveTo(x(i-.5),0);ctx.lineTo(x(i-.5),h)}
      for(let j=start[v];j<=end[v];j++){ctx.moveTo(0,y(j-.5));ctx.lineTo(w,y(j-.5))}
      ctx.stroke();
    }
    ctx.globalAlpha=.4;ctx.setLineDash([2,4]);ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(x(0),0);ctx.lineTo(x(0),h);ctx.moveTo(0,y(0));ctx.lineTo(w,y(0));ctx.stroke();
    ctx.setLineDash([]);ctx.globalAlpha=1;
    const gap=step>=10 ? 1.4 : step>=5 ? .75 : 0;
    const n=step-gap, d=Math.max(1,Math.round(n*.08));
    // Extremely wide planes can project thousands of cells onto a single pixel.
    const tiny=step<1;
    const pixels=tiny ? new Uint8Array(w*h) : null;
    const minI=Math.max(scene.lo[u],start[u]),maxI=Math.min(scene.hi[u],end[u]);
    const minJ=Math.max(scene.lo[v],start[v]),maxJ=Math.min(scene.hi[v],end[v]);
    for(let j=minJ;j<=maxJ;j++){
      const py=y(j)-n*.5;
      for(let i=minI;i<=maxI;i++){
        const code=at(i,j)&source.matMask;
        if(!code)continue;
        if(tiny){
          const a=Math.floor(x(i)),b=Math.floor(y(j));
          if(a>=0 && a<w && b>=0 && b<h)pixels[b*w+a]=code;
          continue;
        }
        const px=x(i)-n*.5;
        const detail=step>=4 && source.shapes?.at(plane.index(i,j));
        if(detail){
          ctx.save();ctx.translate(px,py);ctx.scale(n,n);
          for(const {material,path} of projectShape(detail,axis,u,v)){
            ctx.fillStyle=colors[material];ctx.fill(path);
          }
          ctx.restore();
          continue;
        }
        ctx.fillStyle=colors[code-1];
        if(scene.materials[code-1].air)ctx.globalAlpha=.36;
        ctx.fillRect(px,py,n,n);
        ctx.globalAlpha=1;
        if(step>=11){
          ctx.fillStyle="rgba(255,255,255,.2)";ctx.fillRect(px,py,n,d);
          ctx.fillStyle="rgba(0,0,0,.23)";ctx.fillRect(px,py+n-d,n,d);
        }
      }
    }
    if(tiny)pixels.forEach((m,k)=>{
      if(m){ctx.fillStyle=colors[m-1];ctx.fillRect(k%w,Math.floor(k/w),1,1)}
    });
    function mark(cell,color,half,line) {
      const l=x(cell[u])-half,t=y(cell[v])-half;
      ctx.strokeStyle="#10151c";ctx.lineWidth=line+1.5;ctx.strokeRect(l,t,2*half,2*half);
      ctx.strokeStyle=color;ctx.lineWidth=line;ctx.strokeRect(l,t,2*half,2*half);
    }
    for(const {cell,kind} of changes)mark(cell,sectionChangeColors[kind],Math.max(1.6,step*.5-1.7),2);
    mark(slice.cell,"#fff",Math.max(5,step*.5+1.6),1.75);
    if(!plane.total && !plane.air){
      ctx.fillStyle=fg;ctx.font="13px system-ui";ctx.textAlign="center";ctx.fillText("本层为空",w/2,22);
    }
  }

  function swatch(color) {
    const dot=document.createElement("i");
    dot.style.backgroundColor=color;
    return dot;
  }
  function tag(label,color) {
    const tag=document.createElement("span");
    tag.append(swatch(color),label);
    return tag;
  }
  function update(nextScene,model,state,comparison) {
    if(drag && (state.slice!==slice || source!==model))endPan(false);
    if(!state.slice){scene=source=plane=projection=null;changes=[];return}
    scene=nextScene;
    slice=state.slice;
    lo=comparison?.lo ?? scene.lo;
    hi=comparison?.hi ?? scene.hi;
    axis="XYZ".indexOf(slice.axis);
    const {cell,view}=slice,level=cell[axis];
    const key=[axis,level,state.tier,state.air,state.axis,state.cut,...state.hidden].join(",");
    if(source!==model || layerKey!==key){
      plane=sectionPlane(scene,model,axis,level);
      source=model;layerKey=key;
    }
    const {u,v,at,counts,total,air}=plane;
    axes.forEach(b=>b.setAttribute("aria-pressed",b.dataset.axis===slice.axis));
    views.forEach(b=>b.setAttribute("aria-pressed",b.dataset.view===view));
    item("axis").textContent=slice.axis+" 层";
    for(const field of [range,input]){
      field.min=lo[axis];field.max=hi[axis];
      if(field.valueAsNumber!==level)field.value=level;
    }
    item("back").disabled=level<=lo[axis];item("next").disabled=level>=hi[axis];
    item("bounds").textContent=slice.axis+"  "+lo[axis]+" ～ "+hi[axis];
    item("orient").textContent="XYZ"[u]+" →　"+"XYZ"[v]+" ↑";
    const compact=state.style==="single" || state.style==="compact";
    const display=scene.materials.map(m=>compact && m.compact ? scene.compact : m);
    colors=scene.materials.map((m,i)=>state.style==="solid" && state.colors?.[i] || m.color);
    const code=at(cell[u],cell[v]), m=(code&model.matMask)-1;
    const shape=model.shapes?.label(plane.index(cell[u],cell[v]));
    item("material").replaceChildren(...(code ? [swatch(colors[m]),display[m].name+(shape?" · "+shape:"")] : ["空格"]));
    item("part").textContent=code ? scene.parts[code>>model.partShift].name : "";
    item("position").textContent="XYZ ("+cell.join(", ")+")"+(scene.controller ?
      "　Δ主机 ("+cell.map((n,i)=>n-scene.controller[i]).join(", ")+")" : "");
    changes=comparison?.changes?.filter(d=>d.cell[axis]===level) || [];
    const selected=changes.find(d=>d.cell[u]===cell[u] && d.cell[v]===cell[v]);
    const diff=item("difference");
    // Keep the canvas stationary while moving between changed and unchanged cells.
    diff.hidden=!changes.length;
    if(selected)diff.replaceChildren(swatch(sectionChangeColors[selected.kind]),sectionKinds[selected.kind]+
      "　"+(selected.before || "空格")+" → "+(selected.after || "空格"));
    else diff.textContent=changes.length?"此格无变动":"";
    const kinds={};
    for(const {kind} of changes)kinds[kind]=(kinds[kind] || 0)+1;
    item("changes").replaceChildren(...Object.keys(sectionKinds).filter(k=>kinds[k]).map(k=>
      tag(sectionKinds[k]+" "+format(kinds[k]),sectionChangeColors[k])));
    item("total").textContent="本层 "+format(total)+" 格"+(air ? " · 净空 "+format(air)+" 格" : "");
    const materials=new Map();
    counts.forEach((n,i)=>{
      if(!n || scene.materials[i].air)return;
      const mat=display[i];
      if(!materials.has(mat))materials.set(mat,{name:mat.name,color:colors[i],count:0});
      materials.get(mat).count+=n;
    });
    item("legend").replaceChildren(...[...materials.values()].sort((a,b)=>b.count-a.count).map(
      row=>tag(row.name+" "+format(row.count),row.color)));
    resize();
  }
  new ResizeObserver(resize).observe(canvas);
  return {update,resize};
}

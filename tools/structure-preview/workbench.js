const root = document.getElementById("nh-preview");
const el = key => root.querySelector("#nh-"+key);
const scenes = JSON.parse(el("data").textContent);
// Capture the trusted, empty UI before any controls or imported documents are applied.
const offlineTemplate=el("png")?root.cloneNode(true):null;
offlineTemplate?.querySelector("#nh-data").replaceChildren();
const canvas=el("canvas"), stage=canvas.parentElement;
let gpu, scene, model, state, mesh, theme, loading=0, frame=0, last=0, fast=false;
let active=true, exporting=false, delay, change, saveTimer, version=0, saved="";
const names=["整机","正视","侧视","俯视"];
const modes=["off","idle","once","run"];
const stats={builds:0,frames:0};
const finishes=new WeakMap();
const options=["ground","glow","player","effects","air","boost"];
const format = n => n.toFixed(2);
const error = e => {el("error").textContent=e.message;el("error").hidden=false;el("busy").hidden=true;};
const node=(type,cls,text="")=>{
  const n=document.createElement(type);
  n.className=cls;
  n.textContent=text;
  return n;
};
function buttons(key, labels, action) {
  el(key).replaceChildren(...labels.map((label,i)=>{
    const b=node("button","btn",label);
    b.type="button";
    b.onclick=()=>action(i);
    return b;
  }));
}
function pressed(key,i){
  Array.from(el(key).children).forEach((b,j)=>b.setAttribute("aria-pressed",i===j));
}
function readTheme() {
  const probe=node("span",""),ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
  root.append(probe);
  const color=name=>{
    probe.style.color="var(--"+name+")";
    ctx.fillStyle=getComputedStyle(probe).color;
    ctx.fillRect(0,0,1,1);
    return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>v/255);
  };
  const fg=color("foreground"),bg=color("background"),blue=color("blue");
  const low=dot(bg,[.3,.6,.1])<.48?bg:fg;
  const high=add(add(low,offset(blue,low),.10),[.036,.039,.05]);
  theme={dark:dot(bg,[.3,.6,.1])<.48,low:low.map(n=>n*.76),high,blue,axes:[color("red"),color("green"),blue]};
  probe.remove();
  gpu?.recolor();sectionPanel.resize();request();
}
function notice(message){
  el("notice").textContent=message;
  el("notice").hidden=!message;
}
function actualSize(quick=false){
  const w=stage.clientWidth || 800,h=stage.clientHeight || 800;
  const [x,y]=state.frame || [w*devicePixelRatio,h*devicePixelRatio];
  const limit=quick?(gpu.gridMode(state)?480:1100):state.frame?4096:2400;
  const scale=Math.min(1,limit/Math.max(x,y),state.frame?1:(quick?1:2)/devicePixelRatio);
  return [Math.max(1,Math.round(x*scale)),Math.max(1,Math.round(y*scale))];
}
function currentView(){
  return makeView(scene,model,state,actualSize());
}
// Different arrays or revisions can share a filename. Distinguish them only in
// the menus. A saved project retains the name supplied by its author.
function sceneOption(s,i){
  const label=entry=>entry.importInfo?.array?entry.name+" · "+entry.importInfo.array:entry.name;
  const title=label(s);
  let ordinal=1;
  for(let j=0;j<i;j++)if(label(scenes[j])===title)ordinal++;
  return new Option(title+(ordinal>1?" ("+ordinal+")":""),i);
}
function snapshotIndex(snapshot){
  const name=snapshot?.modelContent?.machine,stored=snapshot?.privateContent?.sceneIndex;
  if(Number.isInteger(stored) && scenes[stored]?.name===name)return stored;
  return scenes.findIndex(s=>s.name===name);
}
function save(){
  if(!state || loading || !window.openai?.setWidgetState)return;
  const {tier,view,hidden,axis,cut,clock,playing,slice}=state;
  const modelContent={machine:scene.name,tier,view,hidden:[...hidden],axis,cut,mode:clock.mode,
    lightMode:el("light-mode").hidden?undefined:state.lightMode,exposure:el("light-mode").hidden?undefined:state.exposure,
    cell:state.point || null,section:slice?.axis ?? null,previous:comparison?.source.name};
  const privateContent={document:currentView(),playing,cam:state.cam,frame:state.frame || null};
  privateContent.sceneIndex=scenes.indexOf(scene);
  if(comparison)privateContent.previousIndex=comparison.index;
  privateContent.sidebar=!root.querySelector("aside").hidden;
  privateContent.lock=el("lock").checked;privateContent.changes=el("changes").checked;
  const payload={modelContent,privateContent};
  saved=JSON.stringify(payload);
  if(new TextEncoder().encode(saved).length>16000){
    delete privateContent.document.display.colors;
    saved=JSON.stringify(payload);
    if(new TextEncoder().encode(saved).length>16000)return;
  }
  // Pass the exact JSON snapshot. The embedded host rejects optional keys
  // with undefined values (e.g. when resetting the slice pan).
  window.openai.setWidgetState(JSON.parse(saved)).catch(()=>{});
}
function restore(snapshot){
  if(!snapshot || saved===JSON.stringify(snapshot))return;
  const idx=snapshotIndex(snapshot);
  if(idx>=0)load(idx,snapshot);
}
function finishOptions(s,maps){
  const styles=[];
  styles.push(["纯色","solid"]);
  if(maps.images.length)styles.push(["已有贴图","texture"]);
  if(s.compact){
    const label=s.compact.label || s.compact.name;
    styles.push([label+" · 单块","single"],[label+" · CTM","compact"]);
  }
  return styles;
}
function initialSettings(s,styles,snapshot){
  const m=snapshot?.modelContent || {},p=snapshot?.privateContent || {};
  const viewNames=[...names,...(s.views || []).map(v=>v.name)];
  const choice=Number.isInteger(m.view) && viewNames[m.view] ? m.view : Math.max(0,viewNames.indexOf(s.initialView));
  const previous=finishes.get(s) || {},fx=s.animation;
  const requested=p.style ?? previous.style ?? s.initialStyle;
  const st={tier:s.tiers[m.tier-1]?+m.tier:s.tiers.length,view:choice,cam:preset(s,choice),
    hidden:new Set(Array.isArray(m.hidden)?m.hidden.filter(i=>s.parts[i]):[]),
    axis:[0,1,2].includes(m.axis)?m.axis:-1,cut:Math.round(m.cut || 0),selected:0,point:m.cell || null,slice:null,
    clock:initialClock(fx),playing:!!fx && (p.playing ?? !matchMedia("(prefers-reduced-motion: reduce)").matches),
    style:styles.find(x=>x[1]===requested)?.[1] || styles[0][1],colors:{...(p.colors || previous.colors)}};
  for(const key of options)st[key]=p[key] ?? key!=="air";
  st.lighting=state?.lighting!==false;
  const building=st.style==="texture" || ["Litematica","MCEdit / Schematica","Sponge"].includes(s.importInfo?.format);
  st.lightMode=previous.lightMode ?? (building?"daylight":"studio");
  st.exposure=previous.exposure ?? 100;
  if(p.cam && isTriple(p.cam.target) && [p.cam.span,p.cam.zoom,p.cam.yaw,p.cam.pitch].every(Number.isFinite)
      && p.cam.span>0 && p.cam.zoom>0)st.cam={...p.cam,follow:!!fx && p.cam.follow};
  if(fx && modes.includes(p.clock?.mode) && [p.clock.time,p.clock.drive,p.clock.phase,p.clock.left].every(Number.isFinite)
     && p.clock.phase<fx.cycle)st.clock={...p.clock};
  return st;
}
function syncLighting(){
  const enabled=state.lighting!==false;
  const adjustable=!scene.animation && !scene.parts.some(p=>p.motion || p.rotor);
  const mode=el("light-mode"),range=el("exposure");
  mode.hidden=el("exposure-row").hidden=!adjustable;
  mode.disabled=range.disabled=!enabled;
  const limited=!gpu.supportsDaylight(model);
  mode.options[0].disabled=limited;
  mode.options[0].textContent=limited?"日光超出设备容量":"日光";
  if(limited)state.lightMode="studio";
  mode.value=state.lightMode;
  range.value=state.exposure;
  el("exposure-value").textContent=state.exposure+"%";
  const button=el("lighting");
  button.setAttribute("aria-pressed",String(enabled));
  button.textContent=enabled?"关闭光效":"开启光效";
  for(const key of ["glow","effects"]){
    el(key).disabled=!enabled;
    el(key).checked=enabled && state[key];
  }
}
function setupControls(styles){
  const fx=scene.animation;
  el("trial").hidden=!!fx || scene.counts.at(-1)<=50000;
  el("machine").replaceChildren(...scenes.map(sceneOption));
  el("machine").value=scenes.indexOf(scene);
  el("style").replaceChildren(...styles.map(([label,key])=>new Option(label,key)));
  el("style").value=state.style;el("style").hidden=styles.length<2;
  const available={effects:fx?.effect==="pulse",player:!!scene.player,air:scene.materials.some(mat=>mat.air)};
  for(const key of options){
    el(key).parentElement.hidden=available[key]===false;
    el(key).checked=state[key];
  }
  el("motion").hidden=!fx;
  const moving=rotations(scene).filter(g=>scene.parts.some(p=>p.motion===g.id || g.id==="rotor"&&p.rotor));
  el("follow").hidden=!moving.length;
  el("follow").replaceChildren(new Option("固定镜头",""),...moving.map(g=>new Option("跟随"+g.name,g.id)));
  syncLighting();
  if(el("finish"))setupFinish();
  el("tiers").hidden=scene.tiers.length===1;
  buttons("tiers",scene.tiers,i=>{state.tier=i+1;rebuild();sync();save()});
  const viewNames=[...names,...(scene.views || []).map(v=>v.name)];
  el("camera").replaceChildren(...viewNames.map((name,i)=>new Option(name,i)),new Option("自定机位",-1));
  el("camera").options[viewNames.length].disabled=true;
  el("camera").value=state.view;
  el("axis").value=state.axis;
  if(el("gif-tools")){
    el("gif-tools").hidden=!fx?.durations?.length;
    el("export-note").textContent="";
    el("duration").replaceChildren(...(fx?.durations || []).map(d=>new Option(d+" 秒",d)));
  }
  if(fx){
    el("clock").max=fx.cycle;
    buttons("modes",["关机","待机","短配方 "+fx.short+" s","连续加工"],i=>{
      resumeMotion();
      command(state.clock,fx,modes[i]);state.playing=true;
      last=0;sync();request();save();
    });
  }
  versionPicker();updateCut(false);
}
async function load(index,snapshot=null,config={}){
  stopTrial();
  endReview();
  const ticket=++version, next=config.candidate || scenes[index];
  if(!next)return;
  if(!snapshot)saved="";
  loading=ticket;
  clearTimeout(change);change=0;clearTimeout(delay);clearTimeout(saveTimer);
  fast=false;el("error").hidden=true;el("busy").hidden=false;
  root.querySelector(".workspace").inert=true;
  try{
    const [data,maps]=next===scene?[model,model.maps]:await Promise.all([decode(next),readSurfaces(next)]);
    if(ticket!==version)return;
    const styles=finishOptions(next,maps);
    const initial=config.base || initialSettings(next,styles,snapshot);
    let v=config.view || snapshot?.privateContent?.document || (!snapshot && next.initialPreview);
    if(config.locked && v?.animation && next.animation && !v.animation.poseOverrides){
      const pose=poseOf(next,{clock:{time:v.animation.time}});
      const different=Object.entries(v.animation.angles || {}).filter(([id,x])=>
        Number.isFinite(pose[id]) && Math.abs(x-pose[id])>1e-8);
      if(different.length)v={...v,animation:{...v.animation,poseOverrides:Object.fromEntries(different)}};
    }
    let pending=initial,warnings=[];
    if(v){
      try{
        ({next:pending,warnings}=fromView(next,initial,v,styles));
        if(snapshot){
          pending.playing=initial.playing;
          if(snapshot.privateContent?.cam){pending.cam=initial.cam;pending.view=snapshot.modelContent?.view ?? -1}
          if(snapshot.privateContent?.frame===null)pending.frame=null;
        }
      }catch(e){
        if(config.view)throw e;
        warnings.push(e.message+"，已保留场景默认机位");
      }
    }
    // A bad custom geometry must not replace an already working preview.
    let ready;
    if(data.shapes && next!==scene){
      const start=performance.now();
      const geometry=data.build(pending);
      ready={geometry,ms:performance.now()-start};
      if(geometry.details?.missing)warnings.push(number(geometry.details.missing)+" 格建筑师模型缺失，按整格占位");
    }
    if(!config.keepComparison)clearComparison();
    if(config.locked && pending.poseOverrides && !pending.assembled)
      warnings.push("已锁定运动姿态，播放时恢复当前结构的运动参数");
    if(next!==scene)gpu.setSurfaces(maps);
    if(config.candidate)scenes[index]=next;
    scene=next;model=data;model.maps=maps;state=pending;
    state.renderer=el("renderer").value;
    state.inspectionMarks=null;
    if(!config.keepComparison){
      el("lock").checked=snapshot?.privateContent?.lock ?? (config.locked ?? (next.compareWith!==undefined));
      el("changes").checked=snapshot?.privateContent?.changes ?? true;
      if(snapshot?.privateContent?.sidebar!==undefined ||
          (!el("png") && (state.slice || (!scene.animation && scene.counts.at(-1)>=500000)))){
        const show=snapshot?.privateContent?.sidebar ?? false;
        root.querySelector("aside").hidden=!show;el("toggle").setAttribute("aria-pressed",show);
      }
    }
    setupControls(styles);
    loading=0;
    rebuild(ready);
    if(state.point && !state.selected && !state.slice)warnings.push("原选格为空、已隐藏或在范围外");
    if(typeof scene.importInfo?.format==="string"){
      const count=scene.materials.filter(m=>m.texture || Object.keys(m.faces || {}).length).length;
      const info=[scene.importInfo.format,scene.parts.length+" 个部件",scene.materials.length+" 种材料"];
      if(scene.importInfo.format==="StructureLib" && ["bc","cb"].includes(scene.importInfo.order))
        info.splice(1,0,scene.importInfo.order.toUpperCase()+" · "+scene.front);
      if(count)info.push(count+" 种有贴图");
      if(mesh.details?.count)info.push(number(mesh.details.count)+" 格异形构件");
      warnings.unshift(info.join(" · "));
    }
    if(Array.isArray(scene.importNotes))warnings.push(...scene.importNotes.filter(n=>typeof n==="string").slice(0,6));
    notice(warnings.join("　·　"));
    last=0;sync();request();
    if(!config.keepComparison){
      const previous=snapshot?.modelContent?.previous;
      const prev=snapshot?.privateContent?.previousIndex;
      const old=previous?(Number.isInteger(prev) && scenes[prev]?.name===previous?prev:
        scenes.findIndex(s=>s!==scene && s.name===previous)):config.locked?undefined:next.compareWith;
      if(old>=0)await compareWith(old);
    }
  }catch(e){
    if(ticket===version){el("machine").value=scenes.indexOf(scene);error(e)}
  }finally{
    if(ticket===version){
      loading=0;el("busy").hidden=true;root.querySelector(".workspace").inert=false;
      last=0;request();
    }
  }
}
function sync(){
  el("zoom").textContent=Math.round(state.cam.zoom*100)+"%";
  el("aspect").hidden=!state.frame;
  if(state.frame)el("aspect").textContent=state.frame.join(" × ")+" · 自适应";
  pressed("tiers",state.tier-1);
  el("follow").value=state.cam.follow===true?"rotor":state.cam.follow || "";
  if(!scene.animation)return;
  el("assembled").setAttribute("aria-pressed",!!state.assembled);
  pressed("modes",state.assembled?-1:modes.indexOf(state.clock.mode));
  el("play").textContent=state.playing?"暂停":"播放";
  clockText();
}
function clockText(){
  const c=state.clock,fx=scene.animation;
  const t=Math.max(0,c.phase);
  el("clock").value=t;
  el("time").textContent=format(t)+" / "+fx.cycle+" s";
  const field=el("mechanical");
  const rounded=+c.time.toFixed(5);
  if(document.activeElement!==field && field.valueAsNumber!==rounded)field.value=rounded;
  const status=state.assembled?"装配原位":c.mode==="run" || c.left>0 ? "加工中" : c.phase>=0 ? "本轮收尾" :
    c.mode==="off" ? (c.drive>0?"减速中":"已停机") : "待机";
  const angles=rotations(scene).map(g=>{
    const a=motionAngle(scene,state,g.id==="rotor"?true:g.id);
    const deg=+(a*180/Math.PI*(g.reportSign || 1)).toFixed(6);
    return g.name+" "+(deg>0?"+":"")+deg+"°";
  });
  el("status").textContent=[status,...angles].join(" · ");
}
function resumeMotion(){
  if(state.assembled || state.poseOverrides){
    state.assembled=false;state.poseOverrides=null;
    state.inspectionMarks=null;updateMarkers();
  }
}
function describe(){
  const list=[];
  scene.parts.forEach((part,i)=>{
    if(!mesh.totals[i] && !state.air)return;
    const row=node("div","line"), label=node("label","form-check"), box=node("input","form-check-input");
    box.type="checkbox";box.checked=!state.hidden.has(i);
    box.onchange=()=>{
      if(box.checked)state.hidden.delete(i);else state.hidden.add(i);
      rebuild();save();
      el("parts").querySelectorAll("input")[list.indexOf(row)]?.focus({preventScroll:true});
    };
    label.append(box,node("span","form-check-label",part.name));
    const solo=node("button","btn btn-ghost","独显");
    solo.setAttribute("aria-label","只显示"+part.name);
    solo.onclick=()=>{
      state.hidden=new Set(scene.parts.map((_,k)=>k).filter(k=>k!==i));
      rebuild();save();
    };
    row.append(label,node("span","push"),node("span","text-small tabular-nums",number(mesh.totals[i])),solo);
    list.push(row);
  });
  el("parts").replaceChildren(...list);
  materialRows();
}
function replacement(mat){
  return mat.compact && (state.style==="single" || state.style==="compact");
}
function materialRows(){
  const rows=[];
  let combined=null;
  mesh.byMaterial.forEach((count,i)=>{
    if(!count && !mesh.details?.usedMaterials.has(i))return;
    const mat=scene.materials[i];
    if(!replacement(mat))rows.push({count,i,mat});
    else{
      if(!combined){
        combined={count:0,i,mat:scene.compact};
        rows.push(combined);
      }
      combined.count+=count;
    }
  });
  rows.sort((a,b)=>b.count-a.count);
  const solid=state.style==="solid";
  el("revert").hidden=!solid || !Object.keys(state.colors).length;
  const actual=rows.filter(({count,i})=>!mesh.details || mesh.details.usedMaterials.has(i) ||
    count>mesh.details.cellMaterials[i]);
  const covered=actual.filter(({mat})=>mat.texture || Object.keys(mat.faces||{}).length);
  el("coverage").textContent=combined?scene.compact.name+" · "+number(combined.count)+" 格":solid?"点色块单独调色":state.style==="texture"?
    "贴图 "+covered.length+" / "+actual.length+" 种"+(covered.length<actual.length?" · 其余纯色":""):"使用场景配色";
  el("materials").replaceChildren(...rows.map(({count,i,mat})=>{
    const row=node("div","line");
    if(solid){
      const color=node("input","form-control form-control-color");
      color.type="color";color.value=state.colors[i] || mat.color;
      color.setAttribute("aria-label",mat.name+"颜色");
      color.oninput=()=>{
        state.colors[i]=color.value;
        el("revert").hidden=false;
        applyFinish();
      };
      color.onchange=save;
      row.append(color);
    }else if(state.style==="texture" && (mat.texture || Object.keys(mat.faces || {}).length)){
      row.append(node("span","text-small","图"));
    }
    row.append(node("span","",mat.name),node("span","push"),node("span","tabular-nums",count?number(count):"子材"));
    return row;
  }));
}
function rememberFinish(){
  finishes.set(scene,{style:state.style,colors:state.colors,lightMode:state.lightMode,exposure:state.exposure});
}
function applyFinish(){
  rememberFinish();
  gpu.recolor();syncSection();
  request();
}
el("style").onchange=e=>{
  state.style=e.target.value;
  syncLighting();
  applyFinish();materialRows();hitText(scene,model,state);save();
};
el("light-mode").onchange=e=>{
  if(!state || loading || reviewing || exporting)return;
  state.lightMode=e.target.value;
  rememberFinish();request();save();
};
el("exposure").oninput=e=>{
  if(!state || loading || reviewing || exporting)return;
  state.exposure=e.target.valueAsNumber;
  el("exposure-value").textContent=state.exposure+"%";
  rememberFinish();request();
};
el("exposure").onchange=save;
el("lighting").onclick=()=>{
  if(!state || loading || reviewing || exporting)return;
  state.lighting=state.lighting===false;
  syncLighting();gpu.recolor();request();save();
};
el("revert").onclick=()=>{
  state.colors={};
  applyFinish();materialRows();save();
};
function rebuild(ready){
  stopTrial();
  el("trial-stats").hidden=el("rate").hidden=true;
  stats.trial=null;
  const start=performance.now();
  mesh=ready?.geometry || model.build(state);
  gpu.upload(scene,mesh);
  const ms=performance.now()-start+(ready?.ms || 0);
  const quads=mesh.faces.reduce((a,b)=>a+b.length/3,0);
  const shaped=mesh.details?.count || 0,triangles=mesh.details?.triangles || 0,groups=mesh.details?.groups.length || 0;
  Object.assign(stats,{ms,quads,shaped,triangles,groups,exposed:mesh.exposed,builds:stats.builds+1});
  el("stats").textContent=(shaped?"整格外露面 ":"外露面 ")+number(mesh.exposed)+"\n合并后 "+number(quads)+
    (shaped?"\n异形 "+number(shaped)+" 格 · "+groups+" 批\n异形三角面 "+number(triangles):"")+
    "\n几何构建与提交 "+ms.toFixed(1)+" ms";
  const total=scene.counts[state.tier-1], visible=mesh.byMaterial.reduce((a,b)=>a+b,0);
  el("count").textContent=(visible===total?"":number(visible)+" / ")+number(total)+" 格";
  el("size").textContent=quads || shaped?mesh.hi.map((v,i)=>v-mesh.lo[i]+1).join(" × "):"未显示部件";
  for(const [i,view] of (scene.views || []).entries()){
    el("camera").options[i+4].disabled=(view.minTier || 1)>state.tier;
  }
  const selectedView=el("camera").selectedOptions[0];
  if(state.view!==-1 && selectedView?.disabled){
    // Keep the current pose when reducing a tier that drops the named preset.
    el("camera").value=state.view=-1;
  }
  describe();pressed("tiers",state.tier-1);
  resetInspection();refreshDiff();
  if(!comparison)updateMarkers();
  const j=gridIndex(model,state.point);
  state.selected=model.grid[j]?j:0;
  hitText(scene,model,state);syncSection();request();
}
function hitText(s,data,st){
  const v=data.grid[st.selected];
  if(!v){
    el("hit").textContent=st.point?"空格或未显示 ("+st.point.join(", ")+")":
      s.controller?"主机 ("+s.controller.join(", ")+")":"";
    return;
  }
  const coords=data.xyz(st.selected),mat=s.materials[(v&data.matMask)-1];
  const relative=s.controller?"  Δ("+offset(coords,s.controller).join(", ")+")":"";
  const name=mat.compact && (st.style==="single" || st.style==="compact")?s.compact.name:mat.name;
  const shape=data.shapes?.label(st.selected);
  el("hit").textContent=s.parts[v>>data.partShift].name+" · "+name+
    (shape?" · "+shape:"")+"  ("+coords.join(", ")+")"+relative;
}
function select(j){
  state.selected=j && model.grid[j]?j:0;
  state.point=state.selected?model.xyz(state.selected):null;
  if(state.slice && state.point){
    const {axis,center}=state.slice,i="XYZ".indexOf(axis);
    const next=center.map((n,k)=>state.slice.pan || k===i || Math.abs(n-state.point[k])>7?state.point[k]:n);
    state.slice={...state.slice,cell:[...state.point],center:next,pan:undefined};
  }else if(state.slice)state.point=state.slice.cell;
  hitText(scene,model,state);syncSection();request();
}
const sectionPanel=createSection(el("section"),next=>openSlice(next));
function syncSection(){
  if(!state)return;
  const slice=state.slice,host=el("section");
  host.hidden=!slice;
  host.parentElement.classList.toggle("slicing",!!slice);
  el("slice").setAttribute("aria-pressed",!!slice);
  el("slice").textContent=slice?"关闭截面":"单层截面";
  const axis=slice?"XYZ".indexOf(slice.axis):-1;
  state.sectionPlane=slice?{axis,level:slice.cell[axis]}:null;
  el("grip").hidden=el("pin").hidden=!slice;
  if(slice)el("grip").textContent=slice.axis+" "+slice.cell[axis]+" ↕";
  const diff=comparison?.diff;
  const evidence=diff && slice?(el("changes").checked?diff.onLayer(slice):{lo:diff.lo,hi:diff.hi}):null;
  sectionPanel.update(reviewing?.scene || scene,reviewing?.model || model,reviewing?.state || state,evidence);
  sizeFrame();
}
function openSlice(slice,commit=true){
  if(reviewing || !scene)return;
  const changed=state.axis!==-1;
  clearTimeout(change);change=0;
  state.axis=-1;el("axis").value=-1;updateCut(false);
  state.slice=slice;state.point=slice.cell;
  if(changed)rebuild();
  else{
    const j=gridIndex(model,state.point);
    state.selected=model.grid[j]?j:0;
    hitText(scene,model,state);syncSection();request();
  }
  if(commit)save();
}
function closeSlice(restoreCut=true){
  state.slice=null;
  if(restoreCut && state.lastCut){
    const {axis,cut}=state.lastCut;
    state.axis=axis;state.cut=cut;state.lastCut=null;
    el("axis").value=axis;updateCut(false);rebuild();
  }else{state.lastCut=null;syncSection();request()}
}
function sizeFrame(){
  if(!state)return;
  const [x,y]=state.frame || [0,0];
  const box=stage.parentElement;
  if(!x || !y){stage.style.width=stage.style.height="100%";return}
  const ratio=Math.min(box.clientWidth/x,box.clientHeight/y);
  stage.style.width=Math.max(1,Math.round(x*ratio))+"px";
  stage.style.height=Math.max(1,Math.round(y*ratio))+"px";
}
// Project the slice axis to CSS pixels. The handle keeps the camera gestures on the model free.
const grip=el("grip"),pin=el("pin");
let handleVector=[0,-6],dragSlice=null;
function positionSlice(camera){
  if(!state.slice)return;
  const w=stage.clientWidth,h=stage.clientHeight;
  const axis=state.sectionPlane.axis;
  const s=reviewing?.scene || scene;
  const center=s.lo.map((n,i)=>i===axis?state.slice.cell[i]:(s.hi[i]+n)/2);
  const project=p=>{
    const d=offset(p,camera.target);
    return [w*(.5+dot(camera.right,d)/camera.width),h*(.5-dot(camera.up,d)/camera.height)];
  };
  const [px,py]=project(state.slice.cell);
  pin.style.transform="translate("+(px-5)+"px,"+(py-5)+"px)";
  const [x,y]=project(center);
  const dx=w*camera.right[axis]/camera.width,dy=-h*camera.up[axis]/camera.height;
  const length=Math.hypot(dx,dy);
  const a=length<.5?0:dx/length,b=length<.5?-1:dy/length;
  const unit=clamp(length,2,45);
  handleVector=[a*unit,b*unit];
  const vertical=Math.abs(b)>=Math.abs(a);
  const arrow=vertical?"↕":"↔",label=state.slice.axis+" "+state.slice.cell[axis]+" "+arrow;
  if(grip.textContent!==label)grip.textContent=label;
  grip.style.cursor=vertical?"ns-resize":"ew-resize";
  const left=vertical?w-grip.offsetWidth-7:clamp(x-grip.offsetWidth/2,6,w-grip.offsetWidth-6);
  const top=vertical?clamp(y-grip.offsetHeight/2,6,h-grip.offsetHeight-6):7;
  grip.style.transform="translate("+Math.round(left)+"px,"+Math.round(top)+"px)";
}
function locateLayer(slice,level,commit){
  if(!slice || !state.slice || reviewing)return;
  const i="XYZ".indexOf(slice.axis),cell=[...slice.cell],center=[...slice.center];
  const bounds=comparison?.diff || scene;
  cell[i]=center[i]=clamp(level,bounds.lo[i],bounds.hi[i]);
  if(cell[i]!==state.slice.cell[i])openSlice({...slice,cell,center},commit);
}
grip.onpointerdown=e=>{
  if(e.button || !state?.slice || reviewing)return;
  grip.setPointerCapture(e.pointerId);
  dragSlice={id:e.pointerId,slice:state.slice,x:e.clientX,y:e.clientY,direction:handleVector};
};
grip.onpointermove=e=>{
  if(!dragSlice || e.pointerId!==dragSlice.id)return;
  const {slice,x,y,direction:[dx,dy]}=dragSlice;
  const delta=Math.round(((e.clientX-x)*dx+(e.clientY-y)*dy)/(dx*dx+dy*dy));
  locateLayer(slice,slice.cell["XYZ".indexOf(slice.axis)]+delta,false);
};
grip.onlostpointercapture=grip.onpointerup=grip.onpointercancel=()=>{
  if(dragSlice){dragSlice=null;save()}
};
grip.onkeydown=e=>{
  if(!state.slice)return;
  const amount={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1,PageUp:1,PageDown:-1}[e.key];
  if(amount){
    e.preventDefault();
    const slice=state.slice;
    locateLayer(slice,slice.cell["XYZ".indexOf(slice.axis)]+amount,true);
  }
};
function updateCut(reset){
  const axis=state.axis, slider=el("cut");
  slider.hidden=axis<0;
  if(axis<0){el("level").textContent="";return}
  slider.min=scene.lo[axis];slider.max=scene.hi[axis];
  if(reset)state.cut=Math.floor((scene.lo[axis]+scene.hi[axis])/2);
  state.cut=clamp(state.cut,+slider.min,+slider.max);
  slider.value=state.cut;
  el("level").textContent="≤ "+state.cut;
}
function compass(cam){
  const ctx=el("compass").getContext("2d");
  ctx.clearRect(0,0,152,152);
  ctx.font="500 23px system-ui";ctx.textBaseline="middle";ctx.textAlign="center";
  for(const i of [0,1,2].sort((a,b)=>cam.eye[a]-cam.eye[b])){
    const dx=cam.right[i],dy=-cam.up[i];
    if(Math.hypot(dx,dy)<.22)continue;
    ctx.strokeStyle=ctx.fillStyle="rgb("+theme.axes[i].map(v=>Math.round(v*180+75)).join(",")+")";
    ctx.beginPath();ctx.moveTo(76,76);ctx.lineTo(76+dx*41,76+dy*41);ctx.lineWidth=3;ctx.stroke();
    ctx.fillText("XYZ"[i],76+dx*58,76+dy*58);
  }
}
function draw(quick=false, output=false, view=state){
  const w=stage.clientWidth,h=stage.clientHeight;
  if(!w || !h)return;
  gpu.resize(...actualSize(quick));
  const camera=gpu.draw(reviewing?.scene || scene,reviewing?.model || model,reviewing?.state || view,theme,quick,null,output);
  if(!output){
    compass(camera);positionSlice(camera);
    stats.drawn=camera.drawn;stats.method=camera.method;stats.panes=camera.panes;stats.traced=camera.traced;
    const detail=camera.method==="grid"?(camera.panes>=0?"体素投射 · 逐像素透明":
      camera.drawn?"体素投射 + 透明合并面":"体素投射"):state.renderer==="grid"?"当前使用合并面":
      stats.shaped?"当前提交 "+number(camera.drawn*2)+" 个三角面":"当前绘制 "+number(camera.drawn)+" 个矩形";
    const label=detail+"\n画幅 "+canvas.width+" × "+canvas.height+(quick?" · 拖动中":"");
    if(el("frame-stats").textContent!==label)el("frame-stats").textContent=label;
  }
  stats.frames++;
}
// Use the normal drag path and frame scheduler. Never mutate the saved camera or
// block on GPU readback here. Report page draw cadence, including missed frames.
let trial=null;
function stopTrial(){
  if(!trial)return;
  trial=null;
  el("trial").textContent="试转测速";
  request();
}
function trialFrame(now){
  const t=trial;
  if(t.start!==undefined && (stage.clientWidth!==t.w || stage.clientHeight!==t.h)){
    stopTrial();
    return;
  }
  t.warmup??=now;
  if(t.start===undefined && now-t.warmup>=300){
    t.start=now;t.w=stage.clientWidth;t.h=stage.clientHeight;
  }
  const elapsed=t.start===undefined?0:now-t.start;
  if(t.last!==undefined)t.gaps.push(now-t.last);
  if(elapsed>=3000){
    const fps=1000*t.gaps.length/elapsed;
    const p95=t.gaps.sort((a,b)=>a-b)[Math.ceil(t.gaps.length*.95)-1];
    const method=stats.method==="grid"?"体素投射":"合并面";
    stats.trial={fps,p95,frames:t.gaps.length,elapsed,method:stats.method,width:canvas.width,height:canvas.height};
    el("rate").textContent="上次 "+fps.toFixed(1)+" 帧/秒";
    el("trial-stats").textContent="上次试转 · "+method+" "+canvas.width+" × "+canvas.height+
      "\n"+fps.toFixed(1)+" 帧/秒 · P95 帧间隔 "+p95.toFixed(1)+" ms";
    el("rate").hidden=el("trial-stats").hidden=false;
    stopTrial();
    return;
  }
  if(t.start!==undefined)t.last=now;
  const cam={...state.cam,yaw:state.cam.yaw+tau*elapsed/3000};
  draw(state.boost,false,{...state,cam});
  request();
}
el("trial").onclick=()=>{
  if(trial){stopTrial();return}
  if(!state || loading || exporting || reviewing || el("trial").hidden)return;
  clearTimeout(delay);fast=false;
  el("rate").hidden=el("trial-stats").hidden=true;
  el("trial").textContent="停止测速";
  stats.trial=null;
  trial={gaps:[]};
  request();
};
for(const event of ["pointerdown","keydown","wheel","change","click"]){
  root.addEventListener(event,e=>{
    if(trial && (e.target!==el("trial") || e.key==="Escape"))stopTrial();
  },{capture:true,passive:true});
}
function tick(now){
  frame=0;
  if(loading || !model || !active || document.hidden || exporting)return;
  if(trial){trialFrame(now);return}
  const c=state.clock;
  if(!reviewing && state.playing && scene.animation){
    if(last)advance(c,scene.animation,Math.min(.25,(now-last)/1000));
    last=now;
    clockText();
    if(c.drive || c.mode!=="off" || c.phase>=0)request();
  }
  draw(fast);
  el("busy").hidden=true;
}
function request(){
  if(!frame && active && !document.hidden && !loading && !exporting)frame=requestAnimationFrame(tick);
}
function interacting(){
  if(state.boost && scene.counts.at(-1)>50000){
    fast=true;
    clearTimeout(delay);
    delay=setTimeout(()=>{fast=false;request();},160);
  }
  request();
}
function pan(dx,dy){
  const cam=cameraFor(scene,state,stage.clientWidth/stage.clientHeight);
  const scale=cam.height/stage.clientHeight;
  let delta=add(cam.right.map(n=>-dx*n*scale),cam.up,dy*scale);
  if(state.cam.follow)delta=turn(delta,-cam.rotation);
  state.cam.target=add(state.cam.target,delta);
}
function zoom(f,x=0,y=0){
  const cam=state.cam,before=cam.zoom;
  cam.zoom=clamp(before*f,.1,100);
  pan(x*(1-cam.zoom/before),y*(1-cam.zoom/before));
  el("zoom").textContent=Math.round(cam.zoom*100)+"%";
  interacting();
}
function clickCell(e){
  const r=canvas.getBoundingClientRect();
  const x=clamp(Math.floor((e.clientX-r.left)*canvas.width/r.width),0,canvas.width-1);
  const y=clamp(Math.floor((r.bottom-e.clientY)*canvas.height/r.height),0,canvas.height-1);
  select(gpu.draw(scene,model,state,theme,false,[x,y,e.altKey || el("through").checked]));
  request();
}
function cameraChoice(i){
  state.cam=preset(scene,i);
  el("camera").value=state.view=i;
  sync();request();save();
}

const pointers=new Map();
const pair=()=>{
  const [a,b]=pointers.values();
  return [(a.x+b.x)/2,(a.y+b.y)/2,Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))];
};
canvas.oncontextmenu=e=>e.preventDefault();
canvas.onpointerdown=e=>{
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,button:e.button,travel:0});
};
canvas.onpointermove=e=>{
  const p=pointers.get(e.pointerId);
  if(!p)return;
  const prev=pointers.size===2?pair():null;
  const dx=e.clientX-p.x,dy=e.clientY-p.y;
  p.x=e.clientX;p.y=e.clientY;p.travel+=Math.hypot(dx,dy);
  if(prev){
    pointers.forEach(v=>v.travel=10);
    const [x,y,d]=pair();
    pan(x-prev[0],y-prev[1]);zoom(d/prev[2]);
  }else if(e.shiftKey || p.button!==0)pan(dx,dy);
  else{
    state.cam.yaw-=dx*.008;
    state.cam.pitch=clamp(state.cam.pitch+dy*.008,-Math.PI/2,Math.PI/2);
  }
  interacting();
};
canvas.onpointerup=e=>{
  const p=pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  if(p?.travel<4 && !p.button)clickCell(e);
  save();
};
canvas.onlostpointercapture=canvas.onpointercancel=e=>pointers.delete(e.pointerId);
canvas.ondblclick=e=>{
  clickCell(e);
  if(!state.selected)return;
  const p=scene.parts[model.grid[state.selected]>>model.partShift];
  const follow=p.motion || !!p.rotor;
  const cam=cameraFor(scene,state,canvas.width/canvas.height);
  state.cam.yaw+=motionAngle(scene,state,state.cam.follow)-motionAngle(scene,state,follow);
  state.cam.follow=follow;
  state.cam.target=model.xyz(state.selected);
  state.cam.zoom=clamp(cam.height*state.cam.zoom/14,.5,100);
  sync();request();save();
};
canvas.addEventListener("wheel",e=>{
  e.preventDefault();
  const r=canvas.getBoundingClientRect();
  zoom(Math.exp(-clamp(e.deltaY*(e.deltaMode?16:1),-320,320)*.0016),
       e.clientX-r.left-r.width/2,e.clientY-r.top-r.height/2);
  clearTimeout(saveTimer);saveTimer=setTimeout(save,200);
},{passive:false});

el("camera").onchange=e=>cameraChoice(+e.target.value);
el("follow").onchange=e=>{
  const follow=e.target.value==="rotor"?true:e.target.value || false;
  const frame=cameraFor(scene,state,canvas.width/canvas.height);
  const pivot=motionPivot(scene,follow),angle=motionAngle(scene,state,follow);
  state.cam.yaw+=(state.cam.follow?frame.rotation:0)-angle;
  state.cam.target=follow?add(pivot,turn(offset(frame.target,pivot),-angle)):frame.target;
  state.cam.follow=follow;
  el("camera").value=state.view=-1;
  sync();request();save();
};
el("fit").onclick=()=>cameraChoice(0);
el("renderer").onchange=e=>{state.renderer=e.target.value;request()};
el("minus").onclick=()=>{zoom(.8);save()};
el("plus").onclick=()=>{zoom(1.25);save()};
el("all").onclick=()=>{state.hidden.clear();rebuild();save()};
el("aspect").onclick=()=>{state.frame=null;sizeFrame();sync();request();save()};
el("slice").onclick=()=>{
  if(!state)return;
  if(state.slice){closeSlice();save();return}
  const index=state.axis<0?1:state.axis;
  const center=scene.lo.map((n,i)=>Math.floor((n+scene.hi[i])/2));
  const cell=state.point?[...state.point]:[...center];
  if(state.axis>=0){state.lastCut={axis:state.axis,cut:state.cut};cell[index]=state.cut}
  center[index]=cell[index];
  openSlice({axis:"XYZ"[index],cell,center,view:state.point?"detail":"full"});
};
el("axis").onchange=e=>{
  clearTimeout(change);change=0;
  const axis=+e.target.value;
  if(state.slice)closeSlice(false);
  state.axis=axis;updateCut(true);rebuild();save();
};
el("cut").oninput=e=>{
  state.cut=+e.target.value;
  updateCut(false);
  if(!change)change=setTimeout(()=>{change=0;rebuild()},80);
};
el("cut").onchange=()=>{if(change){clearTimeout(change);change=0;rebuild()}save()};
el("toggle").onclick=()=>{
  const side=root.querySelector("aside");
  side.hidden=!side.hidden;
  el("toggle").setAttribute("aria-pressed",!side.hidden);
  save();
};
for(const key of options)el(key).onchange=e=>{
  state[key]=e.target.checked;
  if(key==="air")rebuild();
  request();save();
};
el("play").onclick=()=>{
  if(!state.playing)resumeMotion();
  state.playing=!state.playing;last=0;sync();request();save();
};
el("assembled").onclick=()=>{
  if(state.assembled)resumeMotion();
  else{
    state.playing=false;state.assembled=true;
    state.poseOverrides=Object.fromEntries(rotations(scene).map(g=>[g.id,0]));
  }
  sync();request();save();
};
el("mechanical").onfocus=()=>{state.playing=false;last=0;sync()};
el("mechanical").oninput=e=>{
  const t=e.target.valueAsNumber;
  if(!Number.isFinite(t) || t<0 || t>1e10)return;
  resumeMotion();state.clock.time=t;state.playing=false;
  sync();request();
};
el("mechanical").onchange=save;
el("mechanical").onblur=()=>clockText();
el("clock").oninput=e=>{
  state.playing=false;
  state.clock.phase=Math.min(+e.target.value,scene.animation.cycle-.000001);
  sync();request();
};
el("clock").onchange=save;
el("machine").onchange=async e=>{
  const index=+e.target.value;
  const locked=state && el("lock").checked;
  const view=locked?currentView():undefined;
  const previous=scenes.indexOf(scene);
  await load(index,null,{view,locked});
  if(locked && scene===scenes[index] && index!==previous)await compareWith(previous);
  save();
};
new ResizeObserver(()=>{sizeFrame();request()}).observe(stage.parentElement);
new ResizeObserver(request).observe(stage);
new IntersectionObserver(entries=>{active=entries[0].isIntersecting;if(!active)stopTrial();last=0;request()}).observe(stage);
document.addEventListener("visibilitychange",()=>{if(document.hidden){stopTrial();endReview()}last=0;request()});
new MutationObserver(readTheme).observe(document.documentElement,{attributes:true,attributeFilter:["class","style","data-theme"]});
window.addEventListener("openai:set_globals",e=>restore(e.detail?.globals?.widgetState));
canvas.addEventListener("webglcontextlost",e=>{e.preventDefault();active=false;stopTrial();error(Error("图形上下文丢失，等待恢复…"))});
canvas.addEventListener("webglcontextrestored",()=>{
  gpu=createRenderer(canvas);gpu.setSurfaces(model.maps);gpu.upload(scene,mesh);active=true;el("error").hidden=true;request();
});
try{
  gpu=createRenderer(canvas);readTheme();
  root.previewStats=()=>({...stats,machine:scene?.name,tier:state?.tier,lighting:state?.lighting!==false,ready:!!mesh && !loading,
    lightMode:state?.lightMode,exposure:state?.exposure,
    reviewing:!!reviewing,differences:comparison?.diff.total,angles:state?poseOf(scene,state):{}});
  const snapshot=window.openai?.widgetState;
  installComparison();installInspection();
  installImport();
  if(el("png")){installExports();installFiles()}
  const index=snapshotIndex(snapshot);
  load(Math.max(0,index),index>=0?snapshot:null);
}catch(e){error(e)}

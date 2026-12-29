// Geometry review always examines the complete selected tier, independent of the cut and hidden parts.
let inspectionJob=null,inspectedScene=null,inspectedTier=0;
function resetInspection(){
  if(inspectedScene===scene && inspectedTier===state.tier)return;
  inspectedScene=scene;inspectedTier=state.tier;
  inspectionJob?.abort();inspectionJob=null;
  el("check-result").replaceChildren();
  el("check-note").textContent="本级完整装配 · 含隐藏部件";
  el("check-mat").replaceChildren(...scene.materials.flatMap((m,i)=>m.air?[]:[new Option(m.name,i)]));
  el("check-motion").hidden=!scene.animation || !scene.parts.some(p=>p.motion||p.rotor);
  el("check-cancel").hidden=true;
  state.inspectionMarks=null;
}
function fullGrid(s,data,tier){
  const {origin,size,xyz}=data,[w,h]=size;
  const grid=new data.grid.constructor(data.grid.length);
  const runs=data.runs;
  for(let r=0;r<runs.length;r+=7){
    const x=runs[r],y=runs[r+1],z=runs[r+2],d=runs[r+3],m=runs[r+4],p=runs[r+5],t=runs[r+6];
    if(t>tier || s.materials[m].air)continue;
    let j=x-origin[0]+w*(y-origin[1]+h*(z-origin[2]));
    const code=(p<<data.partShift)|(m+1);
    for(let i=0;i<d;i++,j+=w*h)grid[j]=code;
  }
  return {grid,xyz,size,origin,matMask:data.matMask,partShift:data.partShift};
}
function focusPair(pair){
  closeSlice(false);
  state.axis=-1;state.playing=false;state.assembled=false;state.poseOverrides=null;
  if(pair.time!==null){
    state.clock.time=pair.time;
    state.poseOverrides=Object.fromEntries([pair.a,pair.b].flatMap((item,i)=>
      pair.ids[i] && item.angle!=null?[[pair.ids[i],item.angle]]:[]));
  }
  const points=[pair.a,pair.b].map(item=>{
    state.hidden.delete(item.part);
    const p=scene.parts[item.part],follow=p.motion || !!p.rotor;
    const center=motionPivot(scene,follow);
    return add(center,turn(offset(item.xyz,center),motionAngle(scene,state,follow)));
  });
  const span=Math.max(6,Math.hypot(...offset(...points))*1.8+3);
  state.cam={target:add(points[0],points[1]).map(n=>n/2),yaw:-.48,pitch:.58,span,zoom:1};
  state.point=pair.a.xyz;state.view=-1;
  state.inspectionMarks=[pair.a,pair.b].map(({xyz,part},i)=>({
    xyz,color:i?"#ff7373":"#60ccff",motion:scene.parts[part].motion || !!scene.parts[part].rotor
  }));
  el("camera").value=-1;el("axis").value=-1;
  updateCut(false);rebuild();sync();save();
  notice(pair.time===null?"仅定位候选格，未找到可复现的相交时刻":"已定位两格 · 机械 "+format(pair.time)+" s");
}
function describeGap(p){
  const names=p.groups.join(" ↔ ");
  const text=p.status==="collision"?"确认相撞":p.status==="review"?"包络接触 · 待复核":
    (p.exact?"净距 ":"净距至少 ")+Number(p.gap.toFixed(4))+" 格";
  const row=node("div","gap-result");
  const label=node("b","",names+" · "+text);
  row.dataset.status=p.status;
  const degrees=item=>item.angle===null?"":" · "+Number(item.angle.toFixed(3))+"°";
  row.append(label,...[p.a,p.b].map(item=>node("div","",scene.parts[item.part].name+" ("+
    item.xyz.join(", ")+")"+degrees(item))));
  const jump=node("button","btn",p.time===null?"定位候选格":"定位 · "+Number(p.time.toFixed(5))+" s");
  jump.onclick=()=>focusPair(p);
  row.append(jump);
  return row;
}
function describeMaterial(result,m){
  const label=node("span","",scene.materials[m].name+" · "+number(result.cells)+" 格，"+
    number(result.exposedFaces)+" 个裸露面");
  const rows=[label];
  for(const [key,title] of [["components","连通组"],["isolated","孤点"],["endpoints","端点"],["exposed","裸露格"]]){
    const samples=result.samples[key],count=result[key==="exposed"?"exposedCells":key];
    const block=node(samples.length?"details":"div","check-list");
    const name=title+" "+number(count)+(count>samples.length?" · 显示前 "+samples.length+" 处":"");
    if(!samples.length)block.textContent=name;
    else{
      block.append(node("summary","",name));
      for(const item of samples){
        const p=item.xyz;
        const label=node("button","btn btn-ghost","("+p.join(", ")+")"+
          (item.size?" · "+number(item.size)+" 格":"")+(item.faces?" · "+item.faces.join(" "):""));
        label.onclick=()=>{
          if(state.hidden.delete(item.part))rebuild();
          openSlice({axis:state.slice?.axis || "Y",cell:p,center:[...p],view:"detail"});
        };
        block.append(label);
      }
    }
    rows.push(block);
  }
  return rows;
}
async function runInspection(motion){
  inspectionJob?.abort();
  const job=inspectionJob=new AbortController(),m=+el("check-mat").value;
  const result=el("check-result"),note=el("check-note");
  result.replaceChildren();
  el("check-cancel").hidden=false;
  note.textContent="正在检查本级完整装配…";
  try{
    const all=fullGrid(scene,model,state.tier),settings={signal:job.signal,limit:8};
    const data=await (motion?inspectClearance(scene,all,settings):inspectMaterial(scene,all,m,settings));
    if(inspectionJob!==job)return;
    note.textContent="T"+state.tier+" 完整装配 · 含隐藏部件"+(motion?" · 角度按 +X 转向 +Z":"");
    if(motion && !data.pairs.length)result.textContent="本级没有相对转动的部件组";
    else result.replaceChildren(...(motion?data.pairs.map(describeGap):describeMaterial(data,m)));
  }catch(e){if(inspectionJob===job && !job.signal.aborted)error(e)}
  finally{
    if(inspectionJob===job){
      inspectionJob=null;
      if(job.signal.aborted)note.textContent="已取消检查";
      el("check-cancel").hidden=true;
    }
  }
}
function installInspection(){
  el("check-material").onclick=()=>runInspection(false);
  el("check-motion").onclick=()=>runInspection(true);
  el("check-cancel").onclick=()=>inspectionJob?.abort();
}

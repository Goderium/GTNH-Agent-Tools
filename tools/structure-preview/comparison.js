// Merge sorted Z runs in the two files. Never allocate a combined bounding volume.
// Store changed spans in small typed pages. A recolored building can have a
// million one-cell spans, while most revisions only need part of one page.
function diffModels(before,oldData,after,newData,tier){
  // MCEdit has no subregion names. A single named region and MCEdit's
  // implied whole building share one owner. Multiple regions stay distinct.
  const formats=[before.importInfo?.format,after.importInfo?.format];
  const crossFormat=formats.includes("MCEdit / Schematica") && formats.some(v=>v==="Litematica" || v==="Sponge");
  const onePart=crossFormat && before.parts.length===1 && after.parts.length===1;
  const keys=s=>crossFormat?s.materialKeys.map((key,m)=>s.materials[m].flatState || key):s.materialKeys;
  const oldKeys=keys(before),newKeys=keys(after);
  const counts={add:0,remove:0,material:0,part:0};
  const kinds=Object.keys(counts),pages=[],pageSize=4096;
  let page,spanCount=0;
  function cursor(s,data,materials){
    const ids=onePart?["building"]:s.parts.map(partKey);
    const runs=data.runs,row={};
    // A changed microblock can keep the same carrier, part and count.
    // Split only runs containing sparse geometry, using model coordinates,
    // not template indices (two exports can order the library differently).
    const shapes=(s.shapeCells || []).slice().sort((a,b)=>a[0]-b[0] || a[1]-b[1] || a[2]-b[2]);
    const signature=d=>d?JSON.stringify(d,(_,v)=>{
      if(!v || typeof v!=="object" || Array.isArray(v))return v;
      return Object.fromEntries(Object.keys(v).filter(k=>k!=="name").sort().map(k=>[k,v[k]]));
    }):"";
    const defs=(s.shapeTemplates || []).map(signature);
    const base=s.materials.map(m=>signature(m.geometry) || (!crossFormat && m.block?
      signature([m.block,m.meta,m.properties]):""));
    let i=0,k=0,x,y,z=0,last=0,m=0,p=0;
    function next(){
      while(z>=last){
        if(i>=runs.length)return null;
        x=runs[i++];y=runs[i++];z=runs[i++];const d=runs[i++];m=runs[i++];p=runs[i++];
        const t=runs[i++];
        last=t>tier?z:z+d;
        if(last===z)continue;
        break;
      }
      row.x=x;row.y=y;row.z=z;row.end=last;row.g=base[m];
      row.m=materials[m];row.p=ids[p];row.code=(p<<11)|(m+1);
      while(k<shapes.length){
        const c=shapes[k],cmp=c[0]-x || c[1]-y;
        if(cmp<0 || !cmp && c[2]<z){k++;continue}
        if(cmp || c[2]>=last)break;
        if(c[2]===z){row.g=defs[c[3]];row.end=z+1;k++}
        else row.end=c[2];
        break;
      }
      z=row.end;
      return row;
    }
    return next;
  }
  const left=cursor(before,oldData,oldKeys),right=cursor(after,newData,newKeys);
  let total=0,a=left(),b=right();
  function emit(row,end,prev,next){
    const kind=!prev?0:!next?1:prev.m!==next.m || prev.g!==next.g?2:prev.p!==next.p?3:-1;
    if(kind<0)return;
    const i=spanCount++%pageSize;
    if(!i){
      page={x:new Int16Array(pageSize),y:new Int16Array(pageSize),z:new Int16Array(pageSize),
        n:new Uint32Array(pageSize),first:new Uint32Array(pageSize),kind:new Uint8Array(pageSize),
        before:new Uint32Array(pageSize),after:new Uint32Array(pageSize),used:0};
      pages.push(page);
    }
    const n=end-row.z;
    page.x[i]=row.x;page.y[i]=row.y;page.z[i]=row.z;
    page.n[i]=n;page.first[i]=total;page.kind[i]=kind;
    page.before[i]=prev?.code || 0;page.after[i]=next?.code || 0;
    page.used++;
    counts[kinds[kind]]+=n;total+=n;
  }
  while(a || b){
    const order=!a?1:!b?-1:a.x-b.x || a.y-b.y || a.z-b.z;
    if(!order){
      const end=Math.min(a.end,b.end);
      emit(a,end,a,b);a.z=b.z=end;
    }else{
      const p=order<0?a:b,q=order<0?b:a;
      const end=q && p.x===q.x && p.y===q.y ? Math.min(p.end,q.z) : p.end;
      emit(p,end,order<0?a:null,order>0?b:null);p.z=end;
    }
    if(a && a.z===a.end)a=left();
    if(b && b.z===b.end)b=right();
  }
  const lo=after.lo.map((n,i)=>Math.min(n,before.lo[i])),hi=after.hi.map((n,i)=>Math.max(n,before.hi[i]));
  function labels(scene){
    const names=new Map();
    return code=>{
      if(!code)return undefined;
      if(!names.has(code))names.set(code,scene.materials[(code&2047)-1].name+" · "+scene.parts[code>>11].name);
      return names.get(code);
    };
  }
  const oldLabel=labels(before),newLabel=labels(after);
  function detail(s,i,k){
    return {cell:[s.x[i],s.y[i],s.z[i]+k],kind:kinds[s.kind[i]],
      before:oldLabel(s.before[i]),after:newLabel(s.after[i]),index:s.first[i]+k};
  }
  function at(index){
    if(index<0 || index>=total)return null;
    let l=0,r=spanCount;
    while(r-l>1){
      const mid=(l+r)>>>1;
      if(pages[Math.floor(mid/pageSize)].first[mid%pageSize]<=index)l=mid;else r=mid;
    }
    const s=pages[Math.floor(l/pageSize)],i=l%pageSize;
    return detail(s,i,index-s.first[i]);
  }
  let cached;
  function onLayer(slice){
    const axis="XYZ".indexOf(slice.axis),level=slice.cell[axis];
    if(cached?.axis===axis && cached.level===level)return cached;
    const changes=[];
    for(const s of pages){
      if(axis===0 && (level<s.x[0] || level>s.x[s.used-1]))continue;
      for(let i=0;i<s.used;i++){
        if(axis===2){
          const k=level-s.z[i];
          if(k>=0 && k<s.n[i])changes.push(detail(s,i,k));
        }else if((axis?s.y[i]:s.x[i])===level){
          for(let k=0;k<s.n[i];k++)changes.push(detail(s,i,k));
        }
      }
    }
    return cached={lo,hi,changes,axis,level};
  }
  return {counts,total,lo,hi,at,onLayer,crossFormat,onePart,oldKeys,newKeys};
}

let comparison=null,compareTicket=0,reviewing=null,diffIndex=-1;
function versionPicker(){
  const available=scenes.map((s,i)=>[s,i]).filter(([s])=>s!==scene);
  el("comparison").hidden=!available.length && !el("add-old");
  el("baseline").disabled=!available.length;
  el("lock").parentElement.hidden=!available.length;
  el("baseline").replaceChildren(new Option("选择旧版…",""),...available.map(([s,i])=>sceneOption(s,i)));
  el("baseline").value=comparison?.index ?? "";
}
function clearComparison(){
  endReview();compareTicket++;comparison=null;diffIndex=-1;
  el("diff-info").hidden=true;
  el("baseline").value="";
  el("compare-status").textContent="";
  if(state)state.markers=null;
}
async function compareWith(index,preparedMaps=null){
  clearComparison();
  syncSection();request();
  if(index==="" || index==null || !scenes[index] || scenes[index]===scene)return;
  const ticket=compareTicket;
  const source=scenes[index];
  el("baseline").value=index;
  el("compare-status").textContent="正在比对…";
  try{
    const [data,maps]=await Promise.all([decode(source),preparedMaps || readSurfaces(source)]);
    if(ticket!==compareTicket)return;
    data.maps=maps;
    comparison={source,data,index:+index};
    el("compare-status").textContent="";
    refreshDiff();syncSection();request();
  }catch(e){
    if(ticket===compareTicket){clearComparison();error(e)}
  }
}
function refreshDiff(){
  if(!comparison)return;
  const c=comparison;
  if(c.tier!==state.tier || c.current!==scene){
    c.diff=diffModels(c.source,c.data,scene,model,state.tier);
    c.tier=state.tier;c.current=scene;diffIndex=-1;
  }
  const {counts,total}=c.diff;
  el("diff-info").hidden=false;
  el("diff-step").hidden=!total;
  const countsLine=el("diff-counts");
  countsLine.replaceChildren();
  for(const [kind,n] of Object.entries(counts)){
    if(!n)continue;
    const span=node("span","",sectionKinds[kind]+" "+number(n));
    span.style.setProperty("--change",sectionChangeColors[kind]);countsLine.append(span);
  }
  if(!total)countsLine.textContent="本级格位、材料和归属相同";
  el("diff-scope").textContent=(c.diff.crossFormat?"跨格式方块状态对照 · ":"")+"本级全部格位 · "+number(total)+" 格变动"+
    (c.source.tiers.length<state.tier?" · 旧版按最高级":"")+(total>4096?" · 三维标前 4,096 格":"");
  updateMarkers();diffReadout();
}
function diffReadout(){
  if(!comparison)return;
  const {at,total}=comparison.diff,d=at(diffIndex);
  el("diff-cell").textContent=d?(diffIndex+1)+" / "+number(total)+"　("+d.cell.join(", ")+")":"逐格查看";
  el("diff-material").textContent=d?(d.before || "空格")+" → "+(d.after || "空格"):"";
}
function markersFor(s,data,st){
  const marks=[];
  if(comparison && el("changes").checked){
    const {at,total}=comparison.diff;
    for(let i=0;i<Math.min(total,4096);i++){
      const d=at(i);
      if(st.axis>=0 && d.cell[st.axis]>st.cut)continue;
      const code=data.grid[gridIndex(data,d.cell)],part=code?s.parts[code>>data.partShift]:null;
      marks.push({xyz:d.cell,color:sectionChangeColors[d.kind],motion:part?.motion || !!part?.rotor});
    }
  }
  return marks.concat(st.inspectionMarks || []);
}
function updateMarkers(){
  state.markers=markersFor(scene,model,state);
}
function nextDiff(delta){
  const diff=comparison?.diff;
  if(!diff?.total)return;
  diffIndex=(diffIndex<0?(delta<0?diff.total-1:0):(diffIndex+delta+diff.total)%diff.total);
  const {cell}=diff.at(diffIndex);
  diffReadout();
  const axis=state.slice?.axis || "Y";
  openSlice({axis,cell,center:[...cell],view:"detail"});
}
function beginReview(){
  if(!comparison || reviewing || loading || exporting)return;
  const {source:s,data,diff}=comparison;
  const keys=new Set([...state.hidden].map(i=>partKey(scene.parts[i])));
  const hidden=diff.onePart?new Set(state.hidden):new Set(s.parts.map((_,i)=>i).filter(i=>keys.has(partKey(s.parts[i]))));
  const colors={};
  for(const [key,value] of Object.entries(state.colors)){
    const i=diff.oldKeys.indexOf(diff.newKeys[key]);
    if(i>=0)colors[i]=value;
  }
  const frame=cameraFor(scene,state,canvas.width/canvas.height);
  const cam={...state.cam,follow:false,target:frame.target,
    yaw:state.cam.yaw+(state.cam.follow?frame.rotation:0)};
  const st={...state,tier:Math.min(state.tier,s.tiers.length),hidden,colors,cam,playing:false,
    clock:{...state.clock},poseOverrides:poseOf(scene,state),selected:gridIndex(data,state.point)};
  if(!finishOptions(s,data.maps).some(x=>x[1]===st.style))st.style="solid";
  const key=JSON.stringify([st.tier,[...hidden],st.axis,st.cut,st.air]);
  if(comparison.meshKey!==key){
    comparison.mesh=data.build(st);
    comparison.meshKey=key;
  }
  if(!data.grid[st.selected])st.selected=0;
  st.markers=markersFor(s,data,st);
  reviewing={scene:s,model:data,state:st};
  last=0;
  gpu.setSurfaces(data.maps);gpu.upload(s,comparison.mesh);
  el("hold").setAttribute("aria-pressed","true");
  el("old-label").hidden=false;el("old-label").textContent="旧版 · "+s.name;
  hitText(s,data,st);syncSection();draw();
}
function endReview(){
  if(!reviewing)return;
  reviewing=null;
  el("hold").setAttribute("aria-pressed","false");
  el("old-label").hidden=true;
  gpu.setSurfaces(model.maps);gpu.upload(scene,mesh);
  last=0;hitText(scene,model,state);syncSection();request();
}
function installComparison(){
  el("baseline").onchange=async e=>{await compareWith(e.target.value);save()};
  el("changes").onchange=()=>{updateMarkers();syncSection();request();save()};
  el("diff-prev").onclick=()=>nextDiff(-1);
  el("diff-next").onclick=()=>nextDiff(1);
  const button=el("hold");
  button.onpointerdown=e=>{
    if(e.button)return;
    button.setPointerCapture(e.pointerId);beginReview();
  };
  button.onpointerup=button.onlostpointercapture=button.onpointercancel=endReview;
  button.oncontextmenu=e=>e.preventDefault();
  button.onkeydown=e=>{
    if(e.key===" " || e.key==="Enter"){e.preventDefault();if(!e.repeat)beginReview()}
  };
  button.onkeyup=e=>{if(e.key===" " || e.key==="Enter")endReview()};
  button.onblur=endReview;
  window.addEventListener("blur",endReview);
}

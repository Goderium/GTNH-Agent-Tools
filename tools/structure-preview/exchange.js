// Versioned view documents use model coordinates and an effective (world-space) camera.
const partKey=p=>p.id ?? p.name;
const isTriple=(v,integer=false)=>Array.isArray(v) && v.length===3 && v.every(integer?Number.isInteger:Number.isFinite);
function ensure(condition,message){if(!condition)throw Error(message)}
function gridIndex(model,point){
  if(!isTriple(point,true))return 0;
  const [x,y,z]=offset(point,model.origin),[w,h,d]=model.size;
  return x>0 && x<w-1 && y>0 && y<h-1 && z>0 && z<d-1 ? x+w*(y+h*z) : 0;
}
function rotations(s){
  const a=s.animation;
  if(!a)return [];
  const legacy=s.parts.some(p=>p.rotor && !p.motion);
  return [...(legacy?[{id:"rotor",name:"转子",pivot:a.pivot,degreesPerSecond:360/a.period}]:[]),...(a.groups || [])];
}
function poseOf(s,st){
  return Object.fromEntries(rotations(s).map(g=>[g.id,motionAngle(s,st,g.id==="rotor"?true:g.id)*180/Math.PI]));
}
const previewDrives={run:"running",once:"once",idle:"idle",off:"off"};
function resolveSection(s,part){
  ensure(part && typeof part==="object","截面数据不完整");
  if(part.format)ensure(part.format==="voxel-section" && part.version===1,"无法读取此版本的单层截面");
  const {axis,view="detail",mode="slice"}=part;
  ensure(["X","Y","Z"].includes(axis),"截面轴须为 X、Y 或 Z");
  if(mode==="half"){
    ensure(Number.isInteger(part.level),"剖切层号应为整数");
    return {mode,axis,level:part.level};
  }
  ensure(mode==="slice" && ["detail","full"].includes(view),"未知的截面模式");
  const anchor=part.anchor ?? "model",zero=[0,0,0];
  const delta=anchor==="model"?zero:anchor==="origin"?s.origin || zero:
    anchor==="controller"?s.controller:s.anchors?.[anchor];
  ensure(isTriple(delta,true),"找不到整格锚点 "+anchor);
  ensure(isTriple(part.cell,true) && isTriple(part.center ?? part.cell,true),"截面需要整数格坐标");
  const cell=add(part.cell,delta),center=add(part.center ?? part.cell,delta);
  const i="XYZ".indexOf(axis);
  center[i]=cell[i];
  const result={mode,axis,cell,center,view};
  if(part.pan!==undefined){
    ensure(Array.isArray(part.pan) && part.pan.length===2 && part.pan.every(n=>Number.isFinite(n) && Math.abs(n)<=1e7),
      "截面平移需要两个有效的格数偏移");
    result.pan=[...part.pan];
  }
  return result;
}
function checkCamera(c){
  ensure(c && isTriple(c.target) && [c.yaw,c.pitch,c.span].every(Number.isFinite) && c.span>0 &&
    c.span<=1e6 && Math.abs(c.pitch)<=Math.PI/2,"无效的相机参数");
  ensure((c.projection ?? "orthographic")==="orthographic","工作台仅支持正交投影，未更改当前视图");
  ensure([c.width ?? 800,c.height ?? 800].every(n=>Number.isInteger(n)&&n>0&&n<=4096),"画幅每边须为 1 至 4096 像素");
  ensure(c.distance==null || (Number.isFinite(c.distance)&&c.distance>0&&c.distance<=1e6),"相机距离无效");
}
function stableHidden(s,v,warnings){
  const ids=s.parts.map(partKey), items=v.hiddenPartIds;
  if(items!==undefined){
    ensure(Array.isArray(items) && items.every(x=>typeof x==="string"),"无效的隐藏部件 ID");
    const result=new Set();
    for(const key of items){
      const i=ids.indexOf(key);
      if(i<0 || i!==ids.lastIndexOf(key))warnings.push("部件缺失或有重名，未隐藏 "+key);
      else result.add(i);
    }
    return result;
  }
  const old=v.hiddenParts ?? [];
  if(Array.isArray(old) && old.length && v.sourceSha256 && v.sourceSha256!==s.sourceSha256){
    warnings.push("旧视图只有数字下标且来源不同，已跳过隐藏项");
    return new Set();
  }
  ensure(Array.isArray(old) && old.every(i=>Number.isInteger(i) && s.parts[i]),"隐藏表中有未知部件");
  if(old.length)warnings.push("旧视图按原部件顺序读取，另存后可按标识重放");
  return new Set(old);
}
function fromView(s,base,v,styles){
  const warnings=[];
  const sliceOnly=v?.format==="voxel-section";
  ensure((sliceOnly || v?.format==="gtnh-preview-view") && v.version===1,"不支持的视图格式或版本");
  // All validation precedes changing the live camera, hidden set, grid or GPU state.
  const next={...base,playing:false,lastCut:null};
  const tier=v.tier ?? base.tier;
  ensure(Number.isInteger(tier) && tier>0,"无效的等级");
  next.tier=Math.min(s.tiers.length,tier);
  if(next.tier!==tier)warnings.push("无此等级，改用最高级");
  const point=v.selection;
  ensure(point==null || isTriple(point,true),"选格须为整数坐标");
  if(!sliceOnly){
    if(v.sourceSha256 && v.sourceSha256!==s.sourceSha256)warnings.push("结构来源已改变，按部件标识和绝对坐标重放");
    for(const k of ["origin","controller"]){
      if(k in v && JSON.stringify(v[k])!==JSON.stringify(s[k] ?? (k==="origin"?[0,0,0]:null)))
        warnings.push((k==="controller"?"主机":"原点")+"已变化，保留模型坐标");
    }
    next.hidden=stableHidden(s,v,warnings);
    next.point=point || null;
    next.machine=v.machine || s.machine;
    if(s.machine && v.machine && s.machine.id!==v.machine.id){
      warnings.push("机型不同，沿用当前机器参数");next.machine=s.machine;
    }
    next.layers=v.layers ?? "all";
    ensure(next.layers==="all" || typeof next.layers==="string" || Array.isArray(next.layers),"图层列表无效");
    const a=v.animation, fx=s.animation;
    next.poseOverrides=undefined;
    next.assembled=false;
    if(a && fx){
      const mode=Object.keys(previewDrives).find(k=>previewDrives[k]===a.drive);
      const assembled=a.drive==="assembled";
      ensure((mode || assembled) && Number.isFinite(a.time) && a.time>=0 && a.time<=1e10 && Number.isFinite(a.phase) &&
        (a.phase===-1 || a.phase>=0 && a.phase<fx.cycle),"驱动状态、机械秒或相位无效");
      const drive=a.ramp ?? (mode==="off" || assembled?0:1),left=a.left ?? 0;
      ensure(Number.isFinite(drive) && drive>=0 && drive<=1 && Number.isFinite(left) && left>=0,"无效的动力进度或剩余秒数");
      next.clock={mode:mode || "off",time:a.time,phase:a.phase,drive,left};
      next.assembled=assembled;
      const requested=a.poseOverrides || {};
      const pairs=[];
      for(const [id,value] of Object.entries(requested)){
        ensure(Number.isFinite(value),"姿态角度应为数字");
        if(rotations(s).some(g=>g.id===id))pairs.push([id,value]);
        else warnings.push("没有运动组 "+id);
      }
      if(assembled)next.poseOverrides=Object.fromEntries(rotations(s).map(g=>[g.id,0]));
      else if(pairs.length)next.poseOverrides=Object.fromEntries(pairs);
    }else if(a)warnings.push("静态模型未套用动画");
    const c=v.camera;
    checkCamera(c);
    const canFollow=c.follow===true ? !!fx : s.animation?.groups?.some(g=>g.id===c.follow);
    const follow=canFollow?c.follow:false;
    if(c.follow&&!canFollow)warnings.push("未找到随动组，已锁定世界机位");
    const pivot=motionPivot(s,follow),angle=motionAngle(s,next,follow);
    const zoom=Number.isFinite(c.zoom)&&c.zoom>0?clamp(c.zoom,.1,100):1;
    next.cam={target:follow?add(pivot,turn(offset(c.target,pivot),-angle)):[...c.target],
              yaw:c.yaw-angle,pitch:c.pitch,zoom,span:c.span*zoom,follow};
    next.frame=[c.width ?? 800,c.height ?? 800];
    next.distance=c.distance ?? c.span*1.5;
    next.view=-1;
    if(v.display){
      const d=v.display;
      if(d.style && styles.some(x=>x[1]===d.style))next.style=d.style;
      else if(d.style)warnings.push("当前结构不支持原材质模式");
      const colors={};
      for(const [key,hex] of Object.entries(d.colors || {})){
        const i=s.materialKeys.indexOf(key);
        ensure(/^#[a-fA-F0-9]{6}$/.test(hex),"颜色必须为 #RRGGBB");
        if(i>=0)colors[i]=hex;
        else warnings.push("未找到材料 "+key);
      }
      next.colors=colors;
      for(const k of options)if(typeof d[k]==="boolean")next[k]=d[k];
      if(typeof d.lighting==="boolean")next.lighting=d.lighting;
      if(d.lightMode==="daylight" || d.lightMode==="studio")next.lightMode=d.lightMode;
      else if(d.lightMode===undefined && typeof d.lighting==="boolean")next.lightMode="studio";
      if(Number.isFinite(d.exposure))next.exposure=clamp(Math.round(d.exposure),50,130);
      else if(typeof d.lighting==="boolean")next.exposure=100;
    }
  }
  next.axis=-1;next.slice=null;
  if(sliceOnly || v.section){
    const cut=resolveSection(s,sliceOnly?v:v.section),i="XYZ".indexOf(cut.axis);
    const value=cut.mode==="half"?cut.level:cut.cell[i];
    const level=clamp(value,s.lo[i],s.hi[i]);
    if(value!==level)warnings.push("截面超出当前范围，已定位到最近层");
    if(cut.mode==="half"){next.axis=i;next.cut=level}
    else{
      cut.cell[i]=cut.center[i]=level;
      next.slice=cut;next.point=cut.cell;
    }
  }
  return {next,warnings};
}
function makeView(s,data,st,dimensions){
  const [width,height]=st.frame || dimensions;
  const c=cameraFor(s,st,width/height),follow=st.cam.follow;
  const span=Math.min(c.height,c.width);
  const camera={target:c.target,yaw:st.cam.yaw+(follow?c.rotation:0),pitch:st.cam.pitch,span,
    projection:"orthographic",distance:st.distance ?? span*1.5,width,height,zoom:st.cam.zoom};
  if(follow)camera.follow=follow;
  const hiddenParts=[...st.hidden].sort((a,b)=>a-b);
  const display={style:st.style,colors:Object.fromEntries(Object.entries(st.colors).map(([i,hex])=>[s.materialKeys[i],hex]))};
  for(const k of options)display[k]=!!st[k];
  display.lighting=st.lighting!==false;
  if(!s.animation && !s.parts.some(p=>p.motion || p.rotor)){
    display.lightMode=st.lightMode ?? "studio";
    display.exposure=st.exposure ?? 100;
  }
  const v={format:"gtnh-preview-view",version:1,sourceSha256:s.sourceSha256,
    origin:s.origin || [0,0,0],controller:s.controller || null,tier:st.tier,camera,hiddenParts,
    hiddenPartIds:hiddenParts.map(i=>partKey(s.parts[i])),
    section:st.slice?{...st.slice,mode:"slice"}:st.axis<0?null:{mode:"half",axis:"XYZ"[st.axis],level:st.cut},
    selection:st.slice?.cell || st.point || (st.selected?data.xyz(st.selected):null),
    layers:st.layers || "all",machine:st.machine || s.machine,display};
  if(s.animation){
    const {mode,time,phase,drive,left}=st.clock;
    v.animation={drive:st.assembled?"assembled":previewDrives[mode],time,phase:st.assembled?-1:phase,ramp:drive,left};
    if(st.poseOverrides && !st.assembled)v.animation.poseOverrides={...st.poseOverrides};
    v.animation.angles=poseOf(s,st);
  }
  return v;
}
function unpackStructure(s,data){
  const {materialKeys,materials,lo,hi,counts,runs,initialPreview,compareWith,...structure}=s;
  structure.materials=Object.fromEntries(materialKeys.map((key,i)=>[key,materials[i]]));
  const a=data.runs;
  structure.boxes=new Array(a.length/7);
  for(let i=0;i<a.length;i+=7){
    structure.boxes[i/7]=[a[i],a[i+1],a[i+2],1,1,a[i+3],materialKeys[a[i+4]],a[i+5],a[i+6]];
  }
  return structure;
}

// Trusted adapters only. Never resolve an imported URL as a remote texture.
function pngWidth(value,tiles=1){
  const prefix="data:image/png;base64,";
  ensure(typeof value==="string" && value.startsWith(prefix),"浏览器仅导入内嵌 PNG，带相对路径的结构请先用 agent.py 打包");
  const raw=atob(value.slice(prefix.length,prefix.length+32));
  const header=Uint8Array.from(raw,c=>c.charCodeAt(0)), data=new DataView(header.buffer);
  ensure(header.length===24 && data.getUint32(0)===0x89504e47 && data.getUint32(4)===0x0d0a1a0a &&
    data.getUint32(12)===0x49484452,"不是有效的 PNG 文件");
  const w=data.getUint32(16),h=data.getUint32(20);
  ensure(w && w===h && w<=2048 && !(w%tiles),"PNG 应为正方形，边长不超过 2048 且能整除平铺数");
  return w;
}
function checkImages(s){
  if(s.compact){
    const tiles=s.compact.tiles;
    ensure(typeof s.compact.name==="string" && Array.isArray(tiles) && tiles.length===5 &&
      s.materials.some(m=>m.compact),"CTM 需要方块名称、替换材料与五张 PNG");
    ensure(new Set(tiles.map(tile=>pngWidth(tile,2))).size===1,"CTM 图块尺寸不一致");
  }
  for(const m of s.materials){
    ensure(m && typeof m.name==="string" && /^#[a-fA-F0-9]{6}$/.test(m.color),"材料须有名称和 #RRGGBB 颜色");
    ensure(["solid","frame","glass"].includes(m.surface ?? "solid") &&
      [m.opacity ?? 1,m.glow ?? 0].every(n=>Number.isFinite(n)&&n>=0&&n<=1),"无效的材料表面或透明度");
    ensure(m.cullSame===undefined || typeof m.cullSame==="boolean","cullSame 须为布尔值");
    ensure(!m.compact || s.compact && !m.air,"无效的 CTM 材料");
    ensure(Number.isInteger(m.tiles ?? 1) && (m.tiles ?? 1)>0,"平铺数应为正整数");
    if(m.texture)pngWidth(m.texture,m.tiles);
    for(const [key,tile] of Object.entries(m.faces || {})){
      ensure(directions.includes(key),"未知贴图面 "+key);pngWidth(tile,m.tiles);
    }
  }
}
function validateMotion(s){
  const a=s.animation;
  if(!a){
    ensure(!s.parts.some(p=>p.motion || p.rotor),"运动部件缺少动画配置");return;
  }
  const groups=a.groups || [];
  ensure(Array.isArray(groups) && groups.length<=255,"运动组过多或格式错误");
  ensure(!s.parts.some(p=>p.rotor&&!p.motion) || a.period,"旧式转子须有周期");
  const fx=s.animation={cycle:6,ramp:1.2,short:.5,initial:0,...a};
  if(groups.length){fx.pivot??=[0,0,0];fx.period??=fx.cycle}
  ensure(isTriple(fx.pivot) && [fx.period,fx.cycle,fx.ramp,fx.short].every(n=>Number.isFinite(n)&&n>0) &&
    Number.isFinite(fx.initial) && fx.initial>=0 && fx.initial<fx.cycle,"无效的动画时钟");
  ensure(!fx.durations || Array.isArray(fx.durations) && fx.durations.every(n=>Number.isInteger(n)&&n>=1&&n<=120),"无效的 GIF 时长");
  const ids=new Set();
  for(const g of groups){
    g.pivot??=fx.pivot;g.offsetDeg??=0;g.name??=g.id;
    ensure(typeof g.id==="string" && g.id.trim() && g.id!=="rotor" && !ids.has(g.id) && isTriple(g.pivot) &&
      Number.isFinite(g.degreesPerSecond) && Number.isFinite(g.offsetDeg) && [1,-1].includes(g.reportSign ?? 1),"无效的运动组");
    ids.add(g.id);
  }
  ensure(s.parts.every(p=>!p.motion || ids.has(p.motion)),"部件引用了不存在的运动组");
}
// Apply a bundled, declarative binding only to the corresponding legacy structure.
function withBinding(s,view){
  const machine=view?.machine || s.machine;
  const adapters=JSON.parse(el("adapters").textContent);
  if(!machine || !Object.hasOwn(adapters,machine.id) || !s.animation || s.animation.groups?.length ||
     s.machine && s.machine.id!==machine.id)return s;
  const spec=adapters[machine.id];
  if(!Object.keys(spec.motions).every(name=>s.parts.some(p=>p.name===name)))return s;
  const parts=s.parts.map(p=>{
    const next={...p};
    if(Object.hasOwn(spec.partIds,p.name))next.id??=spec.partIds[p.name];
    if(Object.hasOwn(spec.motions,p.name)){next.motion=spec.motions[p.name];delete next.rotor}
    return next;
  });
  const materials=s.materials.map((m,i)=>{
    const style=spec.surfaces.find(b=>b.keys.includes(s.materialKeys[i]));
    return m.surface || !style?m:{...m,surface:style.surface,opacity:m.opacity ?? style.opacity};
  });
  const groups=spec.groups.map(g=>({...g,pivot:s.animation.pivot,offsetDeg:0}));
  return {...s,machine,parts,materials,animation:{...s.animation,groups}};
}
async function encodeRuns(boxes,mid,lo,hi,n){
  // Sort by linear XYZ index, retaining a pointer into boxes in the low digits.
  // 32 million cells * 2 million boxes is well below Number.MAX_SAFE_INTEGER.
  const sy=hi[1]-lo[1]+1,sz=hi[2]-lo[2]+1,order=new Float64Array(n);
  for(let k=0,i=0;k<boxes.length;k++){
    const [x,y,z,w,h]=boxes[k];
    for(let a=x;a<x+w;a++)for(let b=y;b<y+h;b++){
      const start=((a-lo[0])*sy+b-lo[1])*sz+z-lo[2];
      order[i++]=start*boxes.length+k;
    }
  }
  order.sort();
  const wide=mid.size>255, planes=wide?10:9;
  const data=new Uint8Array(planes*n);
  let used=0,end=0,depth=0;
  for(let i=0;i<n;i++){
    const start=Math.floor(order[i]/boxes.length),box=boxes[order[i]-start*boxes.length];
    const d=box[5],m=mid.get(String(box[6])),p=box[7],t=box[8];
    if(start<end){
      const row=Math.floor(start/sz);
      throw Error("格位重叠 ("+[lo[0]+Math.floor(row/sy),lo[1]+row%sy,box[2]].join(", ")+")");
    }
    if(start===end && box[2]!==lo[2] && m===data[6*n+used-1]+(wide?256*data[9*n+used-1]:0) &&
       p===data[7*n+used-1] && t===data[8*n+used-1]){
      depth+=d;
    }else{
      const gap=start-end;
      data[used]=gap;data[n+used]=gap>>>8;data[2*n+used]=gap>>>16;data[3*n+used]=gap>>>24;
      data[6*n+used]=m;data[7*n+used]=p;data[8*n+used]=t;
      if(wide)data[9*n+used]=m>>>8;
      used++;depth=d;
    }
    data[4*n+used-1]=depth-1;data[5*n+used-1]=(depth-1)>>>8;
    end=start+d;
  }
  if(used<n)for(let i=1;i<planes;i++)data.copyWithin(i*used,i*n,i*n+used);
  const input=new Blob([wide?"ZRN2":"ZRN1",data.subarray(0,used*planes)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes=new Uint8Array(await new Response(input).arrayBuffer());
  let text="";
  for(let i=0;i<bytes.length;i+=16384)text+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(text);
}
async function encodeShapeCells(scene){
  const rows=scene.shapeCells;
  if(!Array.isArray(rows) || rows.length<256)return rows;
  const [x,y,z]=scene.lo,sy=scene.hi[1]-y+1,sz=scene.hi[2]-z+1,n=rows.length;
  const sorted=new Float64Array(n);
  for(let i=0;i<n;i++){
    const [a,b,c,id]=rows[i];
    sorted[i]=(((a-x)*sy+b-y)*sz+c-z)*65536+id;
  }
  sorted.sort();
  const data=new Uint8Array(n*6);
  let end=0;
  for(let i=0;i<n;i++){
    const at=Math.floor(sorted[i]/65536),gap=at-end,id=sorted[i]%65536;
    data[i]=gap;data[n+i]=gap>>>8;data[2*n+i]=gap>>>16;data[3*n+i]=gap>>>24;
    data[4*n+i]=id;data[5*n+i]=id>>>8;
    end=at+1;
  }
  const stream=new Blob(["VSC1",data]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes=new Uint8Array(await new Response(stream).arrayBuffer());
  let text="";
  for(let i=0;i<bytes.length;i+=16384)text+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(text);
}

async function packStructure(raw,view){
  ensure(raw && Array.isArray(raw.boxes) && raw.boxes.length && raw.boxes.length<=2000000,"结构须含 1 至 200 万条有效格位记录");
  ensure(raw.shapeCells===undefined || Array.isArray(raw.shapeCells),"异形格需要坐标和模板编号列表");
  const {boxes,...metadata}=raw;
  const keys=Object.keys(raw.materials || {}), parts=raw.parts, tiers=raw.tiers ?? ["整机"];
  ensure(typeof raw.name==="string" && raw.name.trim() && !Array.isArray(raw.materials) &&
    keys.length && keys.length<=2047 && Array.isArray(parts) && parts.length && parts.length<=255,"请检查场景名、材料（1–2,047 种）和部件（1–255 个）");
  ensure(Array.isArray(tiers) && tiers.length && tiers.length<=255 && tiers.every(n=>typeof n==="string"),"无效的等级列表");
  ensure(["north","east","south","west"].includes(raw.front ?? "north"),"无效的正面朝向");
  const ids=new Set();
  for(const p of parts){
    ensure(typeof p?.name==="string" && p.name.trim(),"部件缺少名称");
    if(p.id!==undefined){
      ensure(typeof p.id==="string" && p.id.trim() && !ids.has(p.id),"部件 ID 缺失或重复");ids.add(p.id);
    }
  }
  for(const k of ["controller","origin","player"])ensure(raw[k]==null || isTriple(raw[k],k==="controller"),"无效的 "+k);
  for(const [k,v] of Object.entries(raw.anchors || {}))ensure(k && !["controller","origin","model"].includes(k) && isTriple(v),"无效的锚点 "+k);
  const s=withBinding({...metadata,tiers,materialKeys:keys,materials:Object.values(raw.materials)},view);
  delete s.compareWith;delete s.initialPreview;
  checkImages(s);validateMotion(s);
  ensure([s.yaw ?? 0,s.pitch ?? 0].every(Number.isFinite) && Array.isArray(s.views ?? []),"无效的初始相机");
  for(const v of s.views || []){
    checkCamera(v);
    ensure(!v.follow || v.follow===true && s.animation || s.animation?.groups?.some(g=>g.id===v.follow),"无效的随动视角");
  }
  const lo=[32768,32768,32768],hi=[-32769,-32769,-32769],counts=tiers.map(()=>0);
  const mid=new Map(keys.map((key,i)=>[key,i]));
  let count=0,runs=0,controller=!s.controller;
  for(const box of boxes){
    ensure(Array.isArray(box) && box.length===9,"格位记录需有 9 列");
    const [x,y,z,w,h,d,key,part,tier]=box,m=mid.get(String(key));
    ensure([x,y,z,w,h,d,part,tier].every(Number.isInteger) && Math.min(w,h,d)>0 &&
      parts[part] && m!==undefined && tier>=1 && tier<=tiers.length,"未知材料、部件、等级或无效尺寸");
    for(let i=0;i<3;i++){
      lo[i]=Math.min(lo[i],box[i]);hi[i]=Math.max(hi[i],box[i]+box[3+i]-1);
      ensure(lo[i]>=-32768 && hi[i]<=32767,"格位坐标超出范围");
    }
    count+=w*h*d;
    ensure(count<=2000000,"单个场景最多 200 万格");
    if(!s.materials[m].air){
      counts[tier-1]+=w*h*d;
      if(tier===1 && s.controller?.every((v,i)=>v>=box[i] && v<box[i]+box[i+3]))controller=true;
    }
    runs+=w*h;
  }
  ensure(controller,"控制器不在初始等级的实体中");
  ensure(hi.reduce((v,x,i)=>v*(x-lo[i]+3),1)<=32000000,"场景包围盒过大");
  for(let i=1;i<tiers.length;i++)counts[i]+=counts[i-1];
  return {...s,lo,hi,counts,runs:await encodeRuns(boxes,mid,lo,hi,runs)};
}

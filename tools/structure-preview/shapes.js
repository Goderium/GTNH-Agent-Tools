// Keep the cell lattice and its material/part IDs intact. A shape is a reusable
// block-local mesh, not a second grid at 16x resolution. Coordinates below are
// sixteenths measured from the low corner until the final vertex packing step.
function compileShape(geometry, primary, materials, ids) {
  const id=key=>{
    if(key==null)return primary;
    if(typeof key!=="string" || !ids.has(key))throw Error("异形方块引用了未知材料 "+String(key).slice(0,64));
    return ids.get(key);
  };
  const rects=shapeBoxes.compile(geometry.boxes ?? [],key=>porous(materials[id(key)]));
  const tris=geometry.triangles ?? [];
  if(!Array.isArray(tris) || tris.length>65536)throw Error("异形方块的三角形列表无效或过长");
  const capacity=(rects.length*2+tris.length)*3;
  const data=new Float32Array(capacity*7),used=new Set(),edge=Array.from({length:6},()=>[]);
  let cursor=0,open=false,overhang=false;
  function emit(a,b,c,m,normal,face,boundary){
    const word=m+(face<<11)+(boundary?1<<(14+face):0);
    for(const v of [a,b,c]){
      for(const x of v){
        if(!Number.isFinite(x) || Math.abs(x)>256)throw Error("异形构件坐标无效或越界");
        if(x<0 || x>16)overhang=true;
        data[cursor++]=x/16-.5;
      }
      data[cursor++]=normal[0];data[cursor++]=normal[1];data[cursor++]=normal[2];
      data[cursor++]=word;
    }
    open ||= porous(materials[m]);
    used.add(m);
  }
  for(const r of rects){
    const face=r[6],axis=face>>1, u=(axis+1)%3,v=(axis+2)%3,sign=face&1?-1:1;
    const a=r.slice(0,3),b=a.slice(),c=r.slice(3,6),d=a.slice();
    b[u]=c[u];d[v]=c[v];
    const normal=[0,0,0];normal[axis]=sign;
    const m=id(r[7]),boundary=a[axis]===(sign<0?0:16);
    if(boundary)edge[face].push([a[u],a[v],c[u],c[v],porous(materials[m])?m:-1].join(","));
    emit(a,sign>0?b:d,c,m,normal,face,boundary);
    emit(a,c,sign>0?d:b,m,normal,face,boundary);
  }
  for(const t of tris){
    if(!Array.isArray(t) || t.length<9 || t.length>10 || !t.slice(0,9).every(Number.isFinite))
      throw Error("三角形需要九个有限坐标和可选材料键");
    const a=t.slice(0,3),b=t.slice(3,6),c=t.slice(6,9),m=id(t[9]);
    const u=b.map((n,i)=>n-a[i]),v=c.map((n,i)=>n-a[i]);
    const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
    const len=Math.hypot(...cross);
    if(len<1e-10)continue;
    const normal=cross.map(n=>n/len);
    let axis=1;
    if(Math.abs(normal[0])>Math.abs(normal[axis]))axis=0;
    if(Math.abs(normal[2])>Math.abs(normal[axis]))axis=2;
    const face=(axis<<1)+(normal[axis]<0?1:0),plane=face&1?0:16;
    const boundary=a[axis]===plane && b[axis]===plane && c[axis]===plane;
    emit(a,b,c,m,normal,face,boundary);
  }
  if(!cursor)throw Error("异形方块没有可绘制的面");
  const edges=edge.map(items=>!tris.length && items.length?items.sort().join("|"):null);
  return {vertices:data.subarray(0,cursor),triangles:cursor/21,materials:[...used],primary,
          open,overhang,edges,name:geometry.name || materials[primary].name,variant:geometry.variant};
}

function createCellShapes(scene,model){
  const {grid,origin,strides,moving,matMask,partShift,runs}=model;
  const {materials,shapeTemplates=[],shapeCells=[]}=scene;
  const states=materials.map(m=>m.geometry?null:vanillaShapes.describe(m));
  if(!states.some(Boolean) && !materials.some(m=>m.geometry!=null) && !shapeCells.length &&
      !shapeTemplates.length && Array.isArray(shapeCells) && Array.isArray(shapeTemplates))return null;
  if(!Array.isArray(shapeTemplates) || shapeTemplates.length>65535 ||
      !Array.isArray(shapeCells) || shapeCells.length>2000000)throw Error("异形方块表无效或过大");
  const keys=new Map(scene.materialKeys.map((key,i)=>[key,i]));
  let byCell=new Uint8Array(grid.length);
  const templates=[null],overrides=new Map();
  const library=scene.architecture;
  if(library){
    if(library.version!==1 || !library.models || typeof library.models!=="object" ||
       Object.keys(library.models).length>512)throw Error("建筑师模型库格式无效");
    let n=0;
    for(const faces of Object.values(library.models)){
      if(!Array.isArray(faces) || (n+=faces.length)>120000 ||
        !faces.every(t=>Array.isArray(t) && t.length===10 && t.every(v=>Number.isFinite(v) && Math.abs(v)<=4) &&
          Number.isInteger(t[9]) && t[9]>=0 && t[9]<=3))throw Error("建筑师模型数据无效");
    }
  }
  let architecture=null;
  function descriptor(value){
    if(!value || typeof value!=="object" || Array.isArray(value))throw Error("无效的异形方块定义");
    if(value.kind!=="architecture")return {kind:"custom",geometry:value};
    architecture ??= createStructureReaders().architecture;
    const d={side:0,turn:0,offset:0,disconnected:0,secondary:value.base,...value};
    if(![d.shape,d.side,d.turn,d.offset,d.disconnected].every(Number.isInteger) ||
      d.shape<0 || d.shape>116 || d.side<0 || d.side>5 || d.turn<0 || d.turn>3 ||
      d.offset< -128 || d.offset>127 || !keys.has(d.base) || !keys.has(d.secondary))
      throw Error("建筑师构件的姿态或基材无效");
    return d;
  }
  const defs=shapeTemplates.map(descriptor);
  const base=materials.map((m,i)=>m.geometry!=null?descriptor(m.geometry):states[i] ||
    {kind:"cube",block:String(m.block || m.canonicalBlock || "").replace(/:\d+$/,""),solid:!m.air && !porous(m)});
  // Validate sparse overrides against the source runs even at a lower tier.
  function owner(x,y,z){
    let lo=0,hi=runs.length/7;
    while(lo<hi){
      const mid=(lo+hi)>>>1,j=mid*7;
      const d=runs[j]-x || runs[j+1]-y || runs[j+2]-z;
      if(d<=0)lo=mid+1;else hi=mid;
    }
    const i=lo*7-7;
    return i>=0 && runs[i]===x && runs[i+1]===y && z<runs[i+2]+runs[i+3] &&
      !materials[runs[i+4]].air?runs[i+4]:-1;
  }
  for(const row of shapeCells){
    if(!Array.isArray(row) || row.length!==4 || !row.every(Number.isInteger) || !defs[row[3]])
      throw Error("异形格需要有效模板和对应的实体格位");
    const m=owner(...row);
    if(m<0)throw Error("异形格需要有效模板和对应的实体格位");
    defs[row[3]].primary=m;
    const j=row[0]-origin[0]+(row[1]-origin[1])*strides[1]+(row[2]-origin[2])*strides[2];
    if(overrides.has(j))throw Error("同一格有重复的异形定义");
    overrides.set(j,defs[row[3]]);
  }
  const cache=materials.map(()=>new Map()),lookups=new Map();
  let uniqueVertices=0;
  function compile(geom,m){
    const map=cache[m];
    if(map.has(geom))return map.get(geom);
    if(templates.length>65535)throw Error("可见异形模板超过 65,535 种，请分区预览");
    const tpl=compileShape(geom,m,materials,keys);
    if((uniqueVertices+=tpl.vertices.length/7)>3000000)throw Error("独立构件网格过大，请分区预览");
    tpl.id=templates.push(tpl)-1;
    if(tpl.id===256)byCell=Uint16Array.from(byCell);
    map.set(geom,tpl);
    return tpl;
  }
  // Cache the exact neighbor queries used by a procedural shape. Most angled
  // roofs only ask about two cells, while a window can also inspect diagonals.
  function architectural(desc,neighbor){
    let node=lookups.get(desc);
    if(!node)lookups.set(desc,node={variants:new Map()});
    const variants=node.variants;
    while(node.query){
      const known=neighbor(...node.query);
      let child=node.paths.get(known);
      if(!child)node.paths.set(known,child={});
      node=child;
    }
    if(node.value!==undefined)return node.value;
    const path=[];
    const geometry=architecture.resolve(desc,(x,y,z)=>{
      const other=neighbor(x,y,z);
      path.push([[x,y,z],other]);
      return other;
    },library);
    // A new branch may start after the common prefix of an earlier trace.
    let trace=lookups.get(desc);
    for(const [query,other] of path){
      if(!trace.query){trace.query=query;trace.paths=new Map()}
      let child=trace.paths.get(other);
      if(!child)trace.paths.set(other,child={});
      trace=child;
    }
    if(geometry.missingAssets || !geometry.triangles.length && !geometry.boxes.length)return trace.value=null;
    // Different neighbor states can produce the same join. Collapse those
    // variants before they become separate meshes, draw calls and ray tables.
    const key=JSON.stringify([geometry.boxes,geometry.triangles]);
    if(!variants.has(key))variants.set(key,geometry);
    return trace.value=variants.get(key);
  }
  const steps=[1,-1,strides[1],-strides[1],strides[2],-strides[2]];
  const current=at=>overrides.get(at) || base[(grid[at]&matMask)-1];
  let j=0,motion=0;
  function neighbor(dx,dy,dz){
    const at=j+dx+dy*strides[1]+dz*strides[2],word=grid[at];
    if(!word || moving[word>>partShift]!==motion || materials[(word&matMask)-1].air)return null;
    return current(at);
  }
  function architectureNeighbor(dx,dy,dz){
    const other=neighbor(dx,dy,dz);
    return other?.kind==="architecture"?other:null;
  }
  function build(positions,count){
    byCell.fill(0);
    const groups=new Map(),ids=[],usedMaterials=new Set();
    const cellMaterials=new Uint32Array(materials.length);
    let triangles=0,missing=0;
    for(let i=0;i<count;i++){
      j=positions[i];
      const code=grid[j],m=(code&matMask)-1;
      const d=overrides.size?current(j):base[m];
      if(d.kind==="cube" || d.kind==="slab" && d.half==="double")continue;
      motion=moving[code>>partShift];
      const geom=d.kind==="custom"?d.geometry:d.kind==="architecture"?
        architectural(d,architectureNeighbor):vanillaShapes.resolve(d,neighbor);
      if(!geom){missing++;continue}
      const tpl=compile(geom,m);
      const k=motion*65536+tpl.id;
      let group=groups.get(k);
      if(!group){
        group={motion,tpl,count:0,offset:0};
        groups.set(k,group);
        for(const mat of tpl.materials)usedMaterials.add(mat);
      }
      group.count++;
      byCell[j]=tpl.id;
      ids.push(j);cellMaterials[m]++;
      triangles+=tpl.triangles;
    }
    let offset=0;
    for(const g of groups.values()){g.offset=g.cursor=offset;offset+=g.count}
    // One packed address + part and boundary mask per instance. A matching
    // interface disappears only when both footprints (and glazing) agree.
    const instances=new Uint32Array(ids.length*2);
    for(const at of ids){
      const word=grid[at],part=word>>partShift,rotor=moving[part],tpl=templates[byCell[at]];
      const group=groups.get(rotor*65536+tpl.id);
      let mask=0;
      if(!tpl.overhang)for(let f=0;f<6;f++){
        const k=at+steps[f],adj=grid[k];
        if(!adj || moving[adj>>partShift]!==rotor)continue;
        const other=templates[byCell[k]];
        if(other){
          if(tpl.edges[f] && tpl.edges[f]===other.edges[f^1])mask|=1<<f;
        }else{
          const mat=materials[(adj&matMask)-1];
          if(!mat.air && !porous(mat))mask|=1<<f;
        }
      }
      const i=group.cursor++*2;
      instances[i]=at;
      instances[i+1]=part<<8 | mask;
    }
    return {instances,groups:[...groups.values()],count:ids.length,missing,triangles,usedMaterials,cellMaterials};
  }
  const directionsCN=["北","东","南","西"];
  const cn={north:"北",south:"南",east:"东",west:"西",top:"上半",bottom:"下半",
    straight:"直",inner_left:"左内角",inner_right:"右内角",outer_left:"左外角",outer_right:"右外角"};
  function label(at){
    const tpl=templates[byCell[at]];
    if(!tpl)return "";
    const d=current(at),words=tpl.variant?.split(":");
    if(d.kind==="slab")return cn[d.half];
    if(d.kind==="stairs")return cn[d.facing]+"向 · "+cn[d.half]+" · "+cn[words[3]];
    if(d.kind==="pane" || d.kind==="fence")
      return directionsCN.filter((_,i)=>+words[1]&(1<<i)).join("") || "未连接";
    if(d.kind==="gate")return cn[d.facing]+"向 · "+(d.open?"开":"关")+(+words[2]&2?" · 入墙":"");
    let detail=tpl.name;
    if(d.kind==="architecture")detail+=" · 底面"+["下","上","北","南","西","东"][d.side]+
      " · 转 "+d.turn*90+"°"+(d.offset?" · 偏移 "+d.offset+"/16":"");
    const parent=materials[tpl.primary].name;
    if(detail===parent || parent.startsWith(detail+" "))detail="";
    const names=tpl.materials.map(m=>materials[m].name.split(" · ")[0]);
    if(!tpl.materials.includes(tpl.primary) || names.length>1)
      detail+=(detail?" · ":"")+names.slice(0,3).join(" / ")+(names.length>3?" 等 "+names.length+" 种":"");
    return detail;
  }
  // Preflight user-provided boxes even if a lower tier hides them on load.
  // Compiled templates are reused in the normal build pass.
  for(let i=0;i<base.length;i++)if(base[i].kind==="custom")compile(base[i].geometry,i);
  for(const d of defs)if(d.kind==="custom"){
    const i=d.primary;
    if(i!==undefined)compile(d.geometry,i);
  }
  return {get byCell(){return byCell},templates,build,at:j=>templates[byCell[j]],label};
}

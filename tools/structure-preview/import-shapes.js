// Block entities are interpreted only as static geometry. Never put inventory,
// player, command or other arbitrary block-entity NBT in exported projects.
const blueprintShapes=(()=>{
  const carriers=/^(?:forgemultipart:block|littletiles:blocklittletiles|architecturecraft:shape(?:se)?)$/i;
  // Retain just the .objson variants that can occur after a cut or a visibility
  // change. The original JAR and the browser's complete import library stay local.
  function attach(model,library){
    const wanted=new Set();
    function want(desc){
      if(desc?.kind==="architecture")for(const name of architectureShapes.required(desc))wanted.add(name);
    }
    if(Array.isArray(model?.shapeTemplates))model.shapeTemplates.forEach(want);
    for(const mat of Object.values(model?.materials || {}))want(mat?.geometry);
    if(!wanted.size)return;
    const models=Object.create(null),missing=[];
    for(const key of wanted){
      const data=model.architecture?.models?.[key] ?? library?.models?.[key];
      if(data)models[key]=data;
      else missing.push(key);
    }
    if(Object.keys(models).length)model.architecture={version:1,models};
    if(missing.length){
      const note="有 "+missing.length+" 项建筑师模型资源缺失，对应构件按整格占位。可用 --architecture-jar 载入本机模型";
      const notes=model.importNotes??=[];
      if(!notes.includes(note))notes.push(note);
    }
  }
  function collect(model,regions,states,cells,min,shift,registry,opts){
    const {materials,boxes,importInfo:info,importNotes:notes}=model;
    const carried=new Set(Object.keys(materials).filter(k=>carriers.test(materials[k].block)));
    for(const key of carried){
      const m=materials[key];
      m.name=/^forgemultipart:/i.test(m.block)?"ForgeMultipart 微型方块":
        /^littletiles:/i.test(m.block)?"LittleTiles 小方块":"建筑师构件";
    }
    if(!carried.size && !regions.some(r=>r.entities?.length))return;
    const [,sy,sz]=info.extent,done=new Set(),seen=new Set(),keys=new Map(),templates=[],instances=[];
    let materialCount=Object.keys(materials).length,unresolved=0,cost=0,located=0;
    const warn=message=>{if(seen.size<20 && !seen.has(message)){seen.add(message);notes.push(message)}};
    const ctx={
      warn,architecture:opts.architecture,
      material(name,meta=0,tint){
        let entry;
        if(Number.isInteger(meta) && meta>=0 && meta<=15){
          if(Number.isInteger(name) && name>0 && name<=4095)
            entry=blueprintMaterials.legacy(name,meta,registry?.get(name));
          else if(typeof name==="string" && name.trim() && name.length<=1024)
            entry=blueprintMaterials.namedLegacy(name,meta);
        }
        if(!entry){
          warn("子块材料无效，已使用缺失材质占位");
          entry=blueprintMaterials.modern("missing:microblock");
        }
        let {key,...material}=entry;
        if(Number.isInteger(tint)){
          const color="#"+(tint&0xffffff).toString(16).padStart(6,"0");
          key+="@"+color;
          Object.assign(material,{name:material.name+" · "+color,color,tintRGB:tint&0xffffff});
        }
        if(!Object.hasOwn(materials,key)){
          if(++materialCount>2047)throw Error("投影含子块超过 2,047 种材料，请分区导出");
          materials[key]=material;
        }
        return key;
      },
      isTransparent(key){
        const m=materials[key];
        return m.surface==="glass" || m.surface==="frame" || m.opacity<1 || /:leaves2?$/.test(m.block);
      }
    };
    for(let p=0;p<regions.length;p++){
      const {entities,lo,size}=regions[p];
      if(!Array.isArray(entities))continue;
      for(const raw of entities){
        if(!raw || typeof raw!=="object")continue;
        const inner=raw.TileNBT ?? raw.Data;
        const pos=raw.Pos ?? raw.BlockPos ?? (raw.x!==undefined?raw:inner);
        const local=Array.isArray(pos)?pos:[pos?.x,pos?.y,pos?.z];
        if(local.length!==3 || !local.every((n,k)=>Number.isInteger(n) && n>=0 && n<size[k]))continue;
        const [x,y,z]=local.map((n,k)=>lo[k]+n);
        const index=((x-min[0])*sy+y-min[1])*sz+z-min[2],word=cells[index];
        // Overlapping regions use the last non-air winner, including its TileEntity.
        if(!word || word>>>16!==p)continue;
        const entry=states[word&65535];
        const tag=inner && typeof inner==="object" && !ArrayBuffer.isView(inner)?
          {...inner,id:inner.id ?? raw.Id ?? raw.id}:raw.id==null && raw.Id?{...raw,id:raw.Id}:raw;
        const block=entry.block;
        const shape=forgeShapes.decode(tag,block,ctx) || littleShapes.decode(tag,block,ctx) ||
          architectureShapes.decode(tag,block,ctx);
        if(!shape)continue;
        if(done.has(index)){warn("同一格有多个构件记录，仅取第一个有效记录");continue}
        if(shape.unsupported || shape.kind!=="architecture" && !shape.boxes?.length && !shape.triangles?.length)
          continue;
        done.add(index);
        if(carried.has(entry.key))located++;
        const signature=JSON.stringify(shape);
        let id=keys.get(signature);
        if(id===undefined){
          cost+=signature.length;
          if(cost>32000000 || templates.length>=65535)throw Error("不同的异形构件过多，请分区导出");
          keys.set(signature,id=templates.length);
          templates.push(shape);
        }
        instances.push([x+shift[0],y+shift[1],z+shift[2],id]);
      }
    }
    if(carried.size)for(const b of boxes)if(carried.has(b[6]))unresolved+=b[5];
    unresolved-=located;
    if(unresolved>0)warn(unresolved.toLocaleString("en-US")+" 格构件缺少可用的方块实体，保留整格占位");
    if(instances.length){
      model.shapeTemplates=templates;
      model.shapeCells=instances;
      info.shapeCells=instances.length;
      info.shapeTemplates=templates.length;
      attach(model,opts.architecture);
    }
    if(unresolved>0)info.missingShapes=unresolved;
  }
  return {collect,attach};
})();

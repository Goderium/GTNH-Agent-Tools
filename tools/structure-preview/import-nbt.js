// Bounded, big-endian Java NBT. Keep large primitive arrays as views into the
// decompressed payload. Only block entities feed geometry decoders. Mobile
// entities, inventories and scheduled ticks are skipped, never executed.
const blueprintNBT=(()=>{
  const fail=message=>{throw Error(message)};
  const requireValue=(ok,message)=>{if(!ok)fail(message)};
  const isMap=v=>v && typeof v==="object" && Object.getPrototypeOf(v)===null;
  const MAX_VOLUME=32000000, MAX_CELLS=2000000, MAX_PALETTE=65536;
  const utf8=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  function javaString(bytes){
    try{return utf8.decode(bytes)}catch{}
    // Java DataOutput.writeUTF stores NUL as C0 80 and non-BMP text as two
    // separately encoded UTF-16 surrogates. Plain UTF-8 is accepted above.
    let text="";
    for(let i=0;i<bytes.length;){
      const a=bytes[i++];
      if(a<128){text+=String.fromCharCode(a);continue}
      const b=bytes[i++];
      if(a<192 || a>=240 || (b&192)!==128)fail("NBT 字符串编码无效");
      if(a<224){
        const n=(a&31)<<6 | (b&63);
        if(n>0 && n<128)fail("NBT 字符串编码无效");
        text+=String.fromCharCode(n);
      }else{
        const c=bytes[i++],n=(a&15)<<12 | (b&63)<<6 | (c&63);
        if((c&192)!==128 || n<2048)fail("NBT 字符串编码无效");
        text+=String.fromCharCode(n);
      }
    }
    return text;
  }
  function read(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    let at=0,budget=5000000;
    function take(n){
      if(n<0 || n>bytes.length-at)fail("NBT 数据不完整或长度无效");
      const start=at;at+=n;return start;
    }
    const byte=()=>bytes[take(1)], int=()=>view.getInt32(take(4));
    function string(keep){
      const length=view.getUint16(take(2)),start=take(length);
      if(keep)return javaString(bytes.subarray(start,at));
    }
    const sizes=[0,1,2,4,8,4,8];
    function tag(type,depth,keep,blockList=false){
      if(depth>64 || --budget<0)fail("NBT 层级过深或标签过多");
      switch(type){
        case 1:return view.getInt8(take(1));
        case 2:return view.getInt16(take(2));
        case 3:return int();
        case 4:return Number(view.getBigInt64(take(8)));
        case 5:return view.getFloat32(take(4));
        case 6:return view.getFloat64(take(8));
        case 7:case 11:case 12:{
          const n=int(),stride=type===7?1:type===11?4:8,start=take(n*stride);
          if(!keep)return;
          if(type===7)return bytes.subarray(start,at);
          if(type===11 && n<=16)return Array.from({length:n},(_,i)=>view.getInt32(start+4*i));
          if(type===12)return new DataView(bytes.buffer,bytes.byteOffset+start,n*stride);
          // No supported format needs a long IntArray. Keep its tag distinct
          // from the LongArray required for Litematica's packed states.
          return {intCount:n};
        }
        case 8:return string(keep);
        case 9:{
          const item=byte(),n=int();
          if(n<0 || item>12 || !item && n)fail("NBT 列表类型或长度无效");
          if(sizes[item] && (!keep || n>65536)){take(n*sizes[item]);return}
          if(n>budget || keep && n>(blockList?262144:MAX_PALETTE))fail("NBT 列表过大");
          const list=keep?[]:null;
          for(let i=0;i<n;i++){
            const v=tag(item,depth+1,keep);
            if(keep)list.push(v);
          }
          return list;
        }
        case 10:{
          const obj=keep?Object.create(null):null;
          for(;;){
            const t=byte();
            if(!t)return obj;
            const key=string(keep);
            // Apply this only to actual entity/tick lists: a region may itself be named "Entities".
            const use=keep && !(t===9 && /^(?:Entities|Items|PendingBlockTicks|PendingFluidTicks|ScheduledTicks)$/.test(key));
            const v=tag(t,depth+1,use,use && t===9 && (key==="TileEntities" || key==="BlockEntities"));
            if(use){
              if(Object.hasOwn(obj,key))fail("NBT 包含同名字段 "+key.slice(0,64));
              obj[key]=v;
            }
          }
        }
        default:fail("无法识别 NBT 类型 "+type);
      }
    }
    if(byte()!==10)fail("文件没有 Java NBT 根节点");
    string(false);
    const root=tag(10,0,true);
    if(at!==bytes.length)fail("NBT 根节点后有多余数据");
    return root;
  }
  function xyz(obj,label){
    const value=Array.isArray(obj)?obj:[obj?.x,obj?.y,obj?.z];
    requireValue(value.length===3 && value.every(n=>Number.isSafeInteger(n) && Math.abs(n)<=2147483648),label+" 需要三个整数");
    return value;
  }
  function volume(size){
    const n=size[0]*size[1]*size[2];
    requireValue(size.every(k=>k>0 && k<=65536) && n<=MAX_VOLUME,"投影尺寸无效或单区超过 3,200 万格");
    return n;
  }
  function blockState(entry){
    requireValue(entry && typeof entry.Name==="string" && entry.Name.length && entry.Name.length<=1024,"缺少方块注册名");
    const p=entry.Properties;
    requireValue(p===undefined || isMap(p) && Object.values(p).every(v=>typeof v==="string"),"方块状态属性无效");
    return blueprintMaterials.modern(entry.Name,p || {});
  }
  function litematic(root,ctx){
    const regions=Object.entries(root.Regions);
    requireValue(regions.length>0 && regions.length<=255,"投影需要 1 到 255 个子区域");
    ctx.info.format="Litematica";ctx.info.version=root.Version;
    ctx.info.dataVersion=root.MinecraftDataVersion;
    if(Number.isInteger(root.Version) && root.Version>7)ctx.notes.push("新版 Litematica，按方块调色板和连续位流读取");
    if(typeof root.Metadata?.Name==="string" && root.Metadata.Name.trim())ctx.name=root.Metadata.Name.trim().slice(0,256);
    for(const [name,region] of regions){
      const pos=xyz(region.Position,"区域位置"),dim=xyz(region.Size,"区域尺寸"),size=dim.map(Math.abs);
      const low=pos.map((v,k)=>v+Math.min(0,dim[k]+1));
      const n=volume(size),pal=region.BlockStatePalette,bits=region.BlockStates;
      requireValue(Array.isArray(pal) && pal.length>0 && pal.length<=MAX_PALETTE,"缺少方块状态表，区域 "+name);
      // The data starts at the minimum corner, even when the selected primary corner is the maximum.
      const width=Math.max(2,Math.ceil(Math.log2(pal.length))),mask=(1<<width)-1;
      requireValue(bits instanceof DataView && bits.byteLength===8*Math.ceil(n*width/64),
                   "BlockStates 长度与区域尺寸或位宽不符，区域 "+name);
      const map=Int32Array.from(pal,entry=>ctx.intern(blockState(entry)));
      ctx.add(name,low,size,i=>{
        const bit=i*width,word=bit>>>5,shift=bit&31;
        // Big-endian longs contain a continuous bit stream, least-significant bit first.
        let value=bits.getUint32((word^1)*4)>>>shift;
        if(shift+width>32)value|=bits.getUint32(((word+1)^1)*4)<<(32-shift);
        const code=map[value&mask];
        if(code===undefined)fail("BlockStates 引用了不存在的方块状态");
        return code;
      },{position:pos,size:dim},region);
    }
  }
  function schematicSize(root){
    const size=xyz([root.Width,root.Height,root.Length],"投影尺寸").map(v=>v<0?v+65536:v);
    volume(size);return size;
  }
  function classic(root,ctx,opts){
    const size=schematicSize(root),n=volume(size);
    const blocks=root.Blocks,metadata=root.Data,extra=root.AddBlocks,add=root.Add;
    requireValue(blocks instanceof Uint8Array && blocks.length===n,"Blocks 长度与投影尺寸不符");
    requireValue(metadata===undefined || metadata instanceof Uint8Array && metadata.length===n,"Data 长度与投影尺寸不符");
    if(!metadata)ctx.notes.push("没有 Data，按方块元数据 0 读取");
    requireValue(extra===undefined || extra instanceof Uint8Array && extra.length<=Math.ceil(n/2),"AddBlocks 应为每格四位");
    requireValue(!add || add instanceof Uint8Array && add.length===n,"Add 长度与投影尺寸不符");
    const mapping=new Map();
    for(const [key,value] of Object.entries(root.SchematicaMapping || {})){
      if(!Number.isInteger(value) || value<0 || value>65535)fail("SchematicaMapping 编号无效");
      mapping.set(value,key);
    }
    for(const [id,value] of Object.entries(root.BlockIDs || {})){
      if(/^\d+$/.test(id) && typeof value==="string")mapping.set(+id,value);
    }
    ctx.registry=mapping;
    const mode=opts.nibbles || "auto";
    requireValue(["auto","high","low"].includes(mode),"AddBlocks 请选择 auto、high 或 low");
    // Schematica stores the even entry in the high nibble. WorldEdit stores it in the low nibble.
    const high=mode==="auto"?isMap(root.SchematicaMapping):mode==="high";
    if(extra){
      ctx.info.nibbles=high?"high":"low";
      ctx.notes.push("AddBlocks 偶数格取"+(high?"高位（Schematica）":"低位（WorldEdit）"));
      if(extra.length<Math.ceil(n/2))ctx.notes.push("AddBlocks 尾部缺省的高位按零处理");
    }
    const vector=key=>xyz(["X","Y","Z"].map(axis=>root[key+axis]??0),key);
    const offset=vector("WEOffset");
    ctx.info.format="MCEdit / Schematica";
    ctx.info.worldOrigin=vector("WEOrigin");
    if(root.Materials && root.Materials!=="Alpha")ctx.notes.push("方块编号按 Java 旧版表解析，请核对 "+String(root.Materials).slice(0,50));
    const codebook=new Map();
    ctx.add("主体",offset,size,i=>{
      const head=extra?((extra[i>>1]??0)>>(((i&1)^Number(high))*4))&15:add?add[i]:0;
      const id=blocks[i]|(head<<8),meta=metadata?metadata[i]:0,key=id*256+meta;
      let code=codebook.get(key);
      if(code===undefined){
        code=ctx.intern(blueprintMaterials.legacy(id,meta,mapping.get(id)));
        codebook.set(key,code);
      }
      return code;
    },null,root);
  }
  function sponge(root,ctx){
    const size=schematicSize(root),group=isMap(root.Blocks)?root.Blocks:root;
    const palette=group.Palette,states=group===root?root.BlockData:group.Data;
    requireValue(isMap(palette) && states instanceof Uint8Array,"Sponge 投影缺少方块调色板或方块数据");
    const map=new Map();
    for(const [key,id] of Object.entries(palette)){
      const pair=/^([^[\]]+)(?:\[([^\]]*)\])?$/.exec(key);
      requireValue(pair && Number.isInteger(id) && id>=0 && !map.has(id),"Sponge 调色板编号或名称无效");
      const props=Object.create(null);
      if(pair[2])for(const item of pair[2].split(",")){
        const equal=item.indexOf("=");
        requireValue(equal>0 && equal<item.length-1,"Sponge 状态属性缺失");
        props[item.slice(0,equal)]=item.slice(equal+1);
      }
      map.set(id,ctx.intern(blockState({Name:pair[1],Properties:props})));
    }
    let cursor=0;
    ctx.info.format="Sponge";ctx.info.version=root.Version;ctx.info.dataVersion=root.DataVersion;
    ctx.add("主体",xyz(root.Offset??[0,0,0],"Offset"),size,()=>{
      let code=0;
      for(let k=0;k<5;k++){
        if(cursor>=states.length)fail("Sponge 方块流被截断");
        const b=states[cursor++];
        code+=(b&127)*2**(7*k);
        if(b<128){
          if(!map.has(code))fail("Sponge 引用了未登记的方块编号");
          return map.get(code);
        }
      }
      fail("Sponge 方块编号过长");
    },null,group);
    ctx.checkEnd=()=>requireValue(cursor===states.length,"Sponge 方块流末尾有多余记录");
  }
  function decode(bytes,name,opts={}){
    const data=read(bytes),root=isMap(data.Schematic)?data.Schematic:data;
    const states=[null],ids=new Map(),regions=[],min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    let total=0;
    const ctx={name,notes:[],info:{},intern(entry){
      if(!entry)return 0;
      const known=ids.get(entry.key);
      if(known)return known;
      if(states.length>=MAX_PALETTE)fail("投影调色板过大");
      const i=states.push(entry)-1;
      ids.set(entry.key,i);
      return i;
    },add(label,lo,size,at,metadata,source){
      total+=volume(size);
      requireValue(total<=MAX_VOLUME*2,"投影分区累计体积超过 6,400 万格");
      for(let k=0;k<3;k++){
        min[k]=Math.min(min[k],lo[k]);
        max[k]=Math.max(max[k],lo[k]+size[k]-1);
      }
      const part=label.trim() || "分区 "+(regions.length+1);
      regions.push({part,lo,size,at,metadata,entities:source?.BlockEntities ?? source?.TileEntities});
    }};
    if(isMap(root.Regions))litematic(root,ctx);
    else if(root.Blocks instanceof Uint8Array)classic(root,ctx,opts);
    else if(root.BlockData || isMap(root.Blocks))sponge(root,ctx);
    else fail("这份 NBT 不包含 Litematica、MCEdit 或 Sponge 投影的方块数据");
    const size=max.map((v,k)=>v-min[k]+1),capacity=volume(size);
    // Region positions are relative to the placement origin. Keep that alignment
    // when importing several regions. Only rebase when a signed coordinate cannot fit.
    const shift=min.map((v,k)=>v < -32768 || max[k]>32767 ? -v-Math.floor(size[k]/2):0);
    if(shift.some(Boolean)){
      ctx.info.translation=shift;
      ctx.notes.push("坐标超出范围，整体平移 ("+shift.join(", ")+")");
    }
    const parts=regions.map((r,i)=>({id:"region:"+r.part,name:r.part,
      ...(r.metadata?{region:r.metadata}:{})}));
    const names=new Set();
    for(let i=0;i<parts.length;i++){
      while(names.has(parts[i].id))parts[i].id+="#"+i;
      names.add(parts[i].id);
    }
    const [sx,sy,sz]=size;
    const Grid=parts.length===1?Uint16Array:Uint32Array;
    const cells=new Grid(capacity);
    let occupied=0,overlap=0,replaced=0;
    for(let p=0;p<regions.length;p++){
      const {lo,size:[w,h,d],at}=regions[p];
      const start=((lo[0]-min[0])*sy+lo[1]-min[1])*sz+lo[2]-min[2];
      // Source order is X then Z then Y. Store in the same XYZ ordering as ZRN.
      for(let y=0,i=0;y<h;y++)for(let z=0;z<d;z++){
        let index=start+y*sz+z;
        for(let x=0;x<w;x++,index+=sy*sz){
          const m=at(i++);
          if(!m)continue;
          const old=cells[index];
          if(old){overlap++;if((old&65535)!==m)replaced++}
          else if(++occupied>MAX_CELLS)fail("投影非空气格超过 200 万，请分区导出");
          cells[index]=(p<<16)|m;
        }
      }
    }
    ctx.checkEnd?.();
    if(!occupied)fail("投影里没有可预览的非空气格");
    if(overlap)ctx.notes.push(overlap+" 处区域重叠，其中 "+replaced+" 处材料不同，按文件顺序保留后一个非空气格");
    const low=min.map((v,k)=>v+shift[k]),materials=Object.create(null),boxes=[];
    const used=new Uint8Array(states.length);
    let kinds=0;
    for(let x=0,index=0;x<sx;x++)for(let y=0;y<sy;y++){
      for(let z=0;z<sz;){
        const code=cells[index++];
        if(!code){z++;continue}
        const id=code&65535,entry=states[id];
        if(!used[id]){
          if(++kinds>2047)fail("本投影有超过 2,047 种方块状态，请分区导出");
          const {key,...mat}=entry;
          materials[key]=mat;
          used[id]=1;
        }
        const start=z++;
        while(z<sz && cells[index]===code){index++;z++}
        boxes.push([low[0]+x,low[1]+y,low[2]+start,1,1,z-start,entry.key,code>>>16,1]);
      }
    }
    Object.assign(ctx.info,{minimum:min,extent:size,occupied,overlap,replaced});
    const model={name:ctx.name,parts,materials,boxes,origin:shift,front:opts.front || "north",
                 importInfo:ctx.info,importNotes:ctx.notes};
    blueprintShapes.collect(model,regions,states,cells,min,shift,ctx.registry,opts);
    return model;
  }
  return {decode,read};
})();

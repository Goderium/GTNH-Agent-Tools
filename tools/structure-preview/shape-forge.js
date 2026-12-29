// ForgeMultipart 1.7.18, savedMultipart tile. Coordinates are sixteenths of one block.
// The direction pairs and the three corner bits both follow Y, Z, X (not XYZ).
const forgeShapes=(()=>{
  const axes=[1,2,0];
  const types=new Map([
    // Priority group, first PartMap slot, number of possible orientations.
    ["mcr_face",[0,0,6]],["mcr_hllw",[0,0,6]],["mcr_cnr",[1,7,8]],
    ["mcr_edge",[2,15,12]],["mcr_post",[3,27,3]] // Posts have no real slot.
  ]);

  function readPart(part,slots,ctx){
    const spec=types.get(part?.id);
    if(!spec){
      ctx.warn("ForgeMultipart 含未支持的部件，已跳过该部件");
      return;
    }
    const [kind,base,count]=spec, shape=part.shape;
    if(!Number.isInteger(shape) || shape<16 || shape>127 || (shape&15)>=count ||
       kind===3 && (shape&16)){
      ctx.warn("ForgeMultipart 的 "+part.id+" 尺寸或方向无效，已跳过");
      return;
    }
    const code=shape&15, size=shape>>4, slot=base+code;
    if(slots.has(slot)){
      ctx.warn("ForgeMultipart 部件槽位重复，保留第一件");
      return;
    }
    slots.add(slot);
    let name=part.material, meta=0;
    if(typeof name!=="string" || !name.trim()){
      ctx.warn("ForgeMultipart 微块没有材质，已使用缺失材质占位");
      name="forgemicroblock:missing";
    }
    // BlockMicroMaterial registers <registry name>[_<nonzero metadata>].
    const suffix=/_(1[0-5]|[1-9])$/.exec(name);
    if(suffix && suffix.index>0){meta=+suffix[1];name=name.slice(0,suffix.index)}
    const key=ctx.material(name,meta);
    const transparent=ctx.isTransparent?.(key) ??
      /(?:glass|(?:^|:)ice$|(?:^|:)leaves2?$)/i.test(name);
    // Fixed axes carry the sign bits of a corner. Edges omit their long axis,
    // and their two remaining bits cycle with it (Y: ZX, Z: XY, X: YZ).
    let axis=-1,fixed=0,bits=0;
    if(kind===0){
      axis=code>>1;fixed=1<<axis;bits=(code&1)<<axis;
    }else if(kind===1){
      fixed=7;bits=code;
    }else if(kind===2){
      axis=code>>2;fixed=7^(1<<axis);
      bits=((code&1)<<((axis+1)%3)) | (((code>>1)&1)<<((axis+2)%3));
    }else axis=code;
    const box=[0,0,0,16,16,16,key];
    for(let i=0;i<3;i++){
      const a=axes[i];
      if(kind===3 && i!==axis){box[a]=8-size;box[a+3]=8+size}
      if(fixed&(1<<i)){
        if(bits&(1<<i))box[a]=16-2*size;
        else box[a+3]=2*size;
      }
    }
    return {kind,code,slot,axis,fixed,bits,size,transparent,box,hollow:part.id==="mcr_hllw"};
  }

  function priority(a,b){
    if(a.kind!==b.kind)return a.kind-b.kind;
    const opaque=Number(a.transparent)-Number(b.transparent), thicker=b.size-a.size;
    // Covers compare opacity before thickness. Crossing posts prefer the lower axis.
    if(a.kind===0)return opaque || thicker || b.slot-a.slot;
    return thicker || opaque || (a.kind===3?a.slot-b.slot:b.slot-a.slot);
  }

  // A winning corner trims the full end of its incident edge, even when the edge
  // is thicker. Compare original bounds, never the previously trimmed geometry.
  function trim(box,part,other){
    let axis=other.axis, high=other.code&1;
    if(other.kind!==0){
      const diff=(part.bits^other.bits)&part.fixed&other.fixed;
      if(part.axis===other.axis){
        if(!diff || (diff&(diff-1)))return;
        axis=diff===1?0:diff===2?1:2;
      }else{
        if(diff)return;
        axis=part.axis;
      }
      high=other.bits&(1<<axis);
    }
    const a=axes[axis];
    if(high)box[a+3]=Math.min(box[a+3],other.box[a]);
    else box[a]=Math.max(box[a],other.box[a+3]);
  }

  const valid=b=>b[0]<b[3] && b[1]<b[4] && b[2]<b[5];
  function intersects(a,b){
    for(let i=0;i<3;i++)if(a[i]>=b[i+3] || b[i]>=a[i+3])return false;
    return true;
  }

  // Cut a box into disjoint slabs, retaining the material on each fragment.
  function subtract(box,cut,out){
    if(!intersects(box,cut)){out.push(box);return}
    for(let i=0;i<3;i++){
      if(box[i]<cut[i]){
        const low=box.slice();low[i+3]=box[i]=cut[i];out.push(low);
      }
      if(box[i+3]>cut[i+3]){
        const high=box.slice();high[i]=box[i+3]=cut[i+3];out.push(high);
      }
    }
  }

  function geometry(parts){
    const boxes=[];
    parts.sort(priority);
    for(let i=0;i<parts.length;i++){
      const p=parts[i],box=p.box.slice();
      for(let j=0;j<i;j++){
        const q=parts[j];
        // A post reaches through a hollow cover. Only the two solid end caps
        // shorten it. Other posts split it at the central crossing below.
        if(p.kind===3 && (q.kind!==0 || q.axis!==p.axis || q.hollow))continue;
        trim(box,p,q);
      }
      if(!valid(box))continue;
      let pieces=[];
      if(p.hollow){
        // The default aperture is 8/16, fixed at the block centre after trimming.
        // Third-party ISidedHollowConnect parts can override it at runtime.
        const cut=[4,4,4,12,12,12],a=axes[p.axis];
        cut[a]=0;cut[a+3]=16;
        subtract(box,cut,pieces);
      }else pieces.push(box);
      // Subtract any residual intersections (crossing posts, diagonal corners
      // or inconsistent save data). Nonempty pieces stay on the 2/16 lattice.
      const previous=boxes.length;
      for(let j=0;j<previous && pieces.length;j++){
        if(!intersects(p.box,boxes[j]))continue;
        const next=[];
        for(const piece of pieces)subtract(piece,boxes[j],next);
        pieces=next;
      }
      for(const piece of pieces)boxes.push(piece);
    }
    return boxes;
  }

  function decode(tag,block,ctx){
    if(tag?.id!=="savedMultipart" && !/^forgemultipart:block$/i.test(block))return null;
    const parts=[],slots=new Set();
    if(!Array.isArray(tag?.parts) || !tag.parts.length){
      ctx.warn("ForgeMultipart 缺少 parts 部件列表");
    }else{
      if(tag.parts.length>255)ctx.warn("ForgeMultipart 部件列表过长，只读取前 255 项");
      for(let i=0;i<Math.min(255,tag.parts.length);i++){
        const p=readPart(tag.parts[i],slots,ctx);
        if(p)parts.push(p);
      }
    }
    return {name:"ForgeMultipart 微型方块",boxes:geometry(parts),triangles:[]};
  }
  return {decode};
})();

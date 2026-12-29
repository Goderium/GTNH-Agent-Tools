// Block-local coordinates in sixteenths. Neighbor queries use +X east and +Z south.
// Cached boxes describe the visible union, not the taller collision bounds of a fence.
const vanillaShapes=(()=>{
  const dirs=["north","east","south","west"], dx=[0,1,0,-1], dz=[-1,0,1,0];
  const corners=["straight","inner_left","inner_right","outer_left","outer_right"];
  const stairMeta=["east","west","south","north"], gateMeta=["south","west","north","east"];
  const bool=v=>v===true || v==="true" ? true : v===false || v==="false" ? false : undefined;
  function describe(material) {
    if (!material || material.air) return null;
    let block=material.block || material.canonicalBlock;
    if (typeof block!=="string" || !block.startsWith("minecraft:")) return null;
    // Older hand-authored scenes can store the metadata inline, e.g. minecraft:stone_slab:8.
    const suffix=block.match(/:(\d+)$/);
    if (suffix) block=block.slice(0,suffix.index);
    const id=block.slice(10), props=material.properties || {}, meta=material.meta ?? Number(suffix?.[1] || 0);
    const legacy=Number.isInteger(material.meta) || !!suffix;
    const facing=dirs.includes(props.facing)?props.facing:null;
    if (id.endsWith("_stairs")) {
      const half=["top","bottom"].includes(props.half)?props.half:meta&4?"top":"bottom";
      return {kind:"stairs",block,facing:facing || (legacy?stairMeta[meta&3]:"north"),half,
        shape:corners.includes(props.shape)?props.shape:null};
    }
    if (id.endsWith("_slab") || id==="stone_slab2" || id==="double_stone_slab2") {
      const half=[props.type,props.half].find(v=>v==="bottom" || v==="top" || v==="double") ||
        (id.startsWith("double_") || id==="purpur_double_slab"?"double":meta&8?"top":"bottom");
      return {kind:"slab",block,half};
    }
    if (id==="fence_gate" || id.endsWith("_fence_gate"))
      return {kind:"gate",block,facing:facing || (legacy?gateMeta[meta&3]:"north"),
        open:bool(props.open) ?? !!(meta&4),inWall:bool(props.in_wall),legacy};
    const pane=id==="glass_pane" || id.endsWith("_stained_glass_pane") || id==="stained_glass_pane" || id==="iron_bars";
    if (!pane && id!=="fence" && !id.endsWith("_fence")) return null;
    const connections={};
    for (const dir of dirs) {
      const state=bool(props[dir]);
      if (state!==undefined) connections[dir]=state;
    }
    return {kind:pane?"pane":"fence",block,connections,legacy,nether:id==="nether_brick_fence"};
  }

  // Rotate from north clockwise. Upturned stairs mirror Y only, preserving left/right.
  function rotate(boxes,turns) {
    while (turns-->0) boxes=boxes.map(([x,y,z,X,Y,Z])=>[16-Z,y,x,16-z,Y,X]);
    return boxes;
  }
  function stairBoxes(i,half,shape) {
    const boxes=[[0,0,0,16,8,16]], left=shape.endsWith("_left");
    const x=left?0:8;
    if (shape.startsWith("outer")) boxes.push([x,8,0,x+8,16,8]);
    else {
      boxes.push([0,8,0,16,16,8]);
      if (shape.startsWith("inner")) boxes.push([x,8,8,x+8,16,16]);
    }
    if (half==="top") for (const b of boxes) [b[1],b[4]]=[16-b[4],16-b[1]];
    return rotate(boxes,i);
  }
  function linkBoxes(pane,mask) {
    const boxes=pane?[[7,0,7,9,16,9]]:[[6,0,6,10,16,10]];
    for (let i=0;i<4;i++) if (mask&(1<<i))
      boxes.push(...rotate(pane?[[7,0,0,9,16,7]]:[[7,6,0,9,9,6],[7,12,0,9,15,6]],i));
    return boxes;
  }
  function gateBoxes(i,open,inWall) {
    const boxes=[[0,5,7,2,16,9],[14,5,7,16,16,9]];
    if (open) {
      for (const x of [0,14])
        boxes.push([x,6,1,x+2,15,3],[x,6,3,x+2,9,7],[x,12,3,x+2,15,7]);
    } else {
      boxes.push([6,6,7,10,15,9]);
      for (const x of [2,10]) boxes.push([x,6,7,x+4,9,9],[x,12,7,x+4,15,9]);
    }
    if (inWall) for (const b of boxes) { b[1]-=3; b[4]-=3; }
    return rotate(boxes,i);
  }

  // A finite table lets the mesh and picking code share immutable results across builds.
  function entry(variant,boxes) {
    return Object.freeze({variant,boxes:Object.freeze(boxes.map(b=>Object.freeze(b)))});
  }
  const slabs={
    bottom:entry("slab:bottom",[[0,0,0,16,8,16]]),
    top:entry("slab:top",[[0,8,0,16,16,16]]),
    double:entry("slab:double",[[0,0,0,16,16,16]])
  };
  const stairs={}, gates={}, pane=[], fence=[];
  for (const [i,dir] of dirs.entries()) {
    stairs[dir]={bottom:{},top:{}};
    for (const half of ["bottom","top"]) for (const shape of corners)
      stairs[dir][half][shape]=entry("stairs:"+dir+":"+half+":"+shape,stairBoxes(i,half,shape));
    gates[dir]=Array.from({length:4},(_,state)=>
      entry("gate:"+dir+":"+state,gateBoxes(i,state&1,state&2)));
  }
  for (let mask=0;mask<16;mask++) {
    pane.push(entry("pane:"+mask,linkBoxes(true,mask)));
    fence.push(entry("fence:"+mask,linkBoxes(false,mask)));
  }
  function adjacent(neighbor,i) { return neighbor(dx[i],0,dz[i]); }
  function inferCorner(desc,neighbor) {
    const forward=dirs.indexOf(desc.facing);
    // A perpendicular stair in front trims the high step. A rear one adds a quarter.
    // An uninterrupted parallel row on that same seam prevents either turn.
    for (let rear=0;rear<2;rear++) {
      const turn=adjacent(neighbor,forward^(rear*2));
      if (turn?.kind!=="stairs" || turn.half!==desc.half) continue;
      const side=dirs.indexOf(turn.facing);
      if ((side&1)===(forward&1)) continue;
      const guard=adjacent(neighbor,rear?side:side^2);
      if (guard?.kind==="stairs" && guard.facing===desc.facing && guard.half===desc.half) continue;
      return (rear?"inner_":"outer_")+(side===((forward+1)&3)?"right":"left");
    }
    return "straight";
  }
  function wall(other) { return other?.block?.endsWith("_wall") || false; }
  function connects(desc,other,i) {
    if (!other) return false;
    const isPane=desc.kind==="pane";
    if (other.kind==="slab") return other.half==="double";
    if (other.kind==="stairs") {
      // Forge 1.7.10 exposes the high side to panes; old fences require a normal cube.
      if (desc.legacy) return isPane && other.facing===dirs[i^2];
      if (other.shape?.startsWith("outer")) return false;
      const front=dirs.indexOf(other.facing), side=i^2;
      return side===front || (other.shape==="inner_left" && side===((front+3)&3)) ||
        (other.shape==="inner_right" && side===((front+1)&3));
    }
    if (other.kind==="pane") return isPane;
    if (other.kind==="fence") return !isPane && other.nether===desc.nether;
    if (other.kind==="gate") {
      // BlockFence in 1.7.10 accepts the old gate on any side. New gates join at hinges.
      return !isPane && ((desc.legacy && other.legacy && other.block==="minecraft:fence_gate") ||
        (dirs.indexOf(other.facing)&1)!==(i&1));
    }
    if (other.kind!=="cube") return false;
    if (wall(other)) return isPane && !desc.legacy;
    if (/^minecraft:(?:glass|(?:\w+_)?stained_glass|tinted_glass)$/.test(other.block)) return isPane || !desc.legacy;
    if (desc.legacy && !isPane && /^minecraft:(?:pumpkin|lit_pumpkin|melon_block|melon|jack_o_lantern)$/.test(other.block))
      return false;
    return !!other.solid;
  }
  function resolve(desc,neighbor) {
    if (desc.kind==="slab") return slabs[desc.half];
    if (desc.kind==="stairs") return stairs[desc.facing][desc.half][desc.shape || inferCorner(desc,neighbor)];
    if (desc.kind==="gate") {
      let low=desc.inWall;
      if (low===undefined) {
        const side=(dirs.indexOf(desc.facing)+1)&3;
        const a=wall(adjacent(neighbor,side)), b=wall(adjacent(neighbor,side^2));
        low=desc.legacy?a&&b:a||b;
      }
      return gates[desc.facing][Number(desc.open)+(low?2:0)];
    }
    let mask=0, explicit=false;
    for (let i=0;i<4;i++) {
      const state=desc.connections[dirs[i]];
      if (state!==undefined) explicit=true;
      if (state ?? connects(desc,adjacent(neighbor,i),i)) mask|=1<<i;
    }
    // An unconnected old pane is a cross. Four explicit false states mean a modern post.
    return desc.kind==="pane"?pane[desc.legacy && !mask && !explicit?15:mask]:fence[mask];
  }
  return {describe,resolve};
})();

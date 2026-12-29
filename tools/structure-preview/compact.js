// Bits around a face run from left through bottom-left, bottom, ... to top-left.
// Each corner sees the two touching edges and their shared diagonal.
function quadrantTiles(mask) {
  return [[0,6,7],[4,6,5],[4,2,3],[0,2,1]].map(([x,y,d])=>{
    const horizontal=mask & (1<<x), vertical=mask & (1<<y);
    if (horizontal && vertical) return mask & (1<<d) ? 1 : 4;
    return horizontal ? 3 : vertical ? 2 : 0;
  });
}

// Only 47 distinct faces occur among the 256 masks. Reserve layer zero for single tiles.
const compactFaces=[];
const compactIndex=Uint8Array.from({length:256},(_,bits)=>{
  const tiles=quadrantTiles(bits);
  const index=compactFaces.findIndex(q=>q.every((t,i)=>t===tiles[i]));
  return index<0 ? compactFaces.push(tiles)-1 : index;
});

function compactOffsets([x,y,z]) {
  // +X, -X, +Y, -Y, +Z, -Z. Angelica flips the lower face to the upper UV frame.
  return [[-z,-y],[z,-y],[x,z],[x,z],[x,-y],[-x,-y]].map(([right,down])=>
    [-right,down-right,down,down+right,right,right-down,-down,-down-right]);
}

function connectedPattern(membership, index, steps) {
  const group=membership[index];
  if (!group) return 0;
  let mask=0;
  for (let bit=0;bit<8;bit++) {
    if (membership[index+steps[bit]]===group) mask|=1<<bit;
  }
  return compactIndex[mask];
}

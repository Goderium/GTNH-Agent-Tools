// Block-local coordinates, in sixteenths. Keep the actual end points, including
// fractional and overhanging ones. Material undefined denotes the parent block.
const shapeBoxes=(()=>{
  const MAX_BOXES=8192, MAX_CELLS=1048576, MAX_WRITES=4194304, MAX_FACES=65536;

  function compile(boxes,porous=()=>false){
    if(!Array.isArray(boxes) || typeof porous!=="function")throw TypeError("无效的异形方块参数");
    if(boxes.length>MAX_BOXES)throw RangeError("单个方块的子盒超过 "+MAX_BOXES+" 个");
    if(!boxes.length)return [];

    const cuts=[new Set(),new Set(),new Set()];
    for(const box of boxes){
      if(!Array.isArray(box) || box.length<6 || box.length>7 ||
         (box[6]!=null && typeof box[6]!=="string"))throw TypeError("子盒须包含六个坐标和可选材料键");
      for(let a=0;a<3;a++){
        const lo=box[a],hi=box[a+3];
        if(!Number.isFinite(lo) || !Number.isFinite(hi) || lo>=hi)
          throw RangeError("子盒坐标须为有限值且每个轴的起点小于终点");
        cuts[a].add(lo).add(hi);
      }
    }
    const coords=cuts.map(set=>[...set].sort((a,b)=>a-b));
    const n=coords.map(axis=>axis.length-1);
    const stride=[1,n[0],n[0]*n[1]], volume=stride[2]*n[2];
    if(volume>MAX_CELLS)throw RangeError("单个方块的坐标压缩网格超过 "+MAX_CELLS+" 格");

    const indices=coords.map(axis=>new Map(axis.map((x,i)=>[x,i])));
    const grid=new Uint16Array(volume);
    const ids=new Map(),keys=[null],open=[true]; // Zero is empty space, not the parent material.
    let writes=0;
    // The first box owns any overlap. Paint in reverse so overlapping boxes
    // never contribute duplicate or buried faces.
    for(let b=boxes.length-1;b>=0;b--){
      const box=boxes[b], key=box[6] ?? undefined;
      const x0=indices[0].get(box[0]),x1=indices[0].get(box[3]);
      const y0=indices[1].get(box[1]),y1=indices[1].get(box[4]);
      const z0=indices[2].get(box[2]),z1=indices[2].get(box[5]);
      writes+=(x1-x0)*(y1-y0)*(z1-z0);
      if(writes>MAX_WRITES)throw RangeError("单个方块的子盒重叠过于复杂");
      if(!ids.has(key)){
        ids.set(key,keys.length);
        keys.push(key);
        open.push(!!porous(key));
      }
      const id=ids.get(key);
      for(let z=z0;z<z1;z++)for(let y=y0;y<y1;y++){
        const row=z*stride[2]+y*stride[1];
        grid.fill(id,row+x0,row+x1);
      }
    }

    const faces=[];
    const mask=new Uint16Array(volume/Math.min(...n));
    for(let face=0;face<6;face++){
      const axis=face>>1,u=(axis+1)%3,v=(axis+2)%3;
      const width=n[u],height=n[v],forward=!(face&1);
      const step=forward ? stride[axis] : -stride[axis];
      for(let layer=0;layer<n[axis];layer++){
        const outside=layer===(forward?n[axis]-1:0);
        let size=0,visible=false;
        for(let y=0;y<height;y++){
          let j=layer*stride[axis]+y*stride[v];
          for(let x=0;x<width;x++,j+=stride[u]){
            const id=grid[j],next=outside ? 0 : grid[j+step];
            // Same glass joins seamlessly. Different glass retains both directed
            // faces. At a solid/glass interface only the solid backing remains.
            const show=id!==0 && id!==next && open[next];
            mask[size++]=show?id:0;
            if(show)visible=true;
          }
        }
        if(!visible)continue;
        const plane=coords[axis][layer+Number(forward)];
        for(let i=0;i<size;i++){
          const id=mask[i];
          if(!id)continue;
          const x=i%width,y=Math.floor(i/width);
          let w=1,h=1;
          while(x+w<width && mask[i+w]===id)w++;
          rows: for(let at=i+width;at<size;at+=width){
            for(let k=0;k<w;k++)if(mask[at+k]!==id)break rows;
            h++;
          }
          if(faces.length>=MAX_FACES)throw RangeError("单个方块的合并面超过 "+MAX_FACES+" 个");
          const rect=[0,0,0,0,0,0,face,keys[id]];
          rect[axis]=rect[axis+3]=plane;
          rect[u]=coords[u][x];rect[u+3]=coords[u][x+w];
          rect[v]=coords[v][y];rect[v+3]=coords[v][y+h];
          faces.push(rect);
          for(let row=0,at=i;row<h;row++,at+=width)mask.fill(0,at,at+w);
          i+=w-1;
        }
      }
    }
    return faces;
  }
  return {compile};
})();

// Orthographic voxel traversal. A packed hit holds a padded-grid address (<32M)
// and the entering face, numbered exactly as in the merged mesh. 0 is empty.
const hitMask=(1<<25)-1;
// Track tight local bounds for occupied 8³ bricks. The software renderer uses
// those bounds to start and stop a little before/after the visible depth range
// of a small screen tile. No visibility decision is made at this coarse level.
function brickIndex(model){
  const {grid,size:[sx,sy,sz]}=model;
  const w=(sx+5)>>3,h=(sy+5)>>3,d=(sz+5)>>3;
  const data=new Uint8Array(w*h*d*6);
  let count=0;
  for(let z=0;z<sz-2;z++)for(let y=0;y<sy-2;y++){
    const base=w*((y>>3)+h*(z>>3)),start=1+sx*(y+1+sy*(z+1));
    for(let x=0;x<sx-2;x++){
      if(!grid[start+x])continue;
      const i=(base+(x>>3))*6;
      if(!data[i+3]){
        data[i]=x&7;data[i+1]=y&7;data[i+2]=z&7;
        count++;
      }else{
        if((x&7)<data[i])data[i]=x&7;
        if((y&7)<data[i+1])data[i+1]=y&7;
      }
      if((x&7)>=data[i+3])data[i+3]=(x&7)+1;
      if((y&7)>=data[i+4])data[i+4]=(y&7)+1;
      data[i+5]=(z&7)+1;
    }
  }
  const boxes=new Float32Array(count*6);
  for(let i=0,p=0;i<data.length;i+=6){
    if(!data[i+3])continue;
    const k=i/6;
    for(let a=0;a<3;a++){
      const lo=data[i+a],hi=data[i+a+3];
      const brick=a===0?k%w:a===1?Math.floor(k/w)%h:Math.floor(k/(w*h));
      boxes[p+a]=brick*8+(hi+lo)*.5;
      boxes[p+a+3]=(hi-lo)*.5;
    }
    p+=6;
  }
  return {boxes};
}

function depthBounds(bricks,cam,width,height,cx,cy,cz){
  const a=cam.right,b=cam.up,c=cam.eye,r=bricks.boxes;
  const shift=Math.max(0,Math.min(8,Math.floor(Math.log2(width*2.5/cam.width))));
  const cell=1<<shift,w=Math.ceil(width/cell),h=Math.ceil(height/cell);
  const su=width/cam.width/cell,sv=height/cam.height/cell,ox=(width-1)*.5/cell,oy=(height-1)*.5/cell;
  if(!bricks.near || bricks.near.length<w*h){
    bricks.near=new Float64Array(w*h);
    bricks.far=new Float64Array(w*h);
  }
  const {near,far}=bricks;
  near.fill(Infinity,0,w*h);far.fill(-Infinity,0,w*h);
  for(let k=0;k<r.length;k+=6){
    const x=r[k]-cx,y=r[k+1]-cy,z=r[k+2]-cz,dx=r[k+3],dy=r[k+4],dz=r[k+5];
    const u=x*a[0]+y*a[1]+z*a[2],du=Math.abs(dx*a[0])+Math.abs(dy*a[1])+Math.abs(dz*a[2]);
    const x0=Math.max(0,Math.floor(ox+(u-du)*su-1e-7)),x1=Math.min(w-1,Math.floor(ox+(u+du)*su+1e-7));
    if(x1<x0)continue;
    const v=x*b[0]+y*b[1]+z*b[2],dv=Math.abs(dx*b[0])+Math.abs(dy*b[1])+Math.abs(dz*b[2]);
    const y0=Math.max(0,Math.floor(oy+(v-dv)*sv-1e-7)),y1=Math.min(h-1,Math.floor(oy+(v+dv)*sv+1e-7));
    if(y1<y0)continue;
    const t=-(x*c[0]+y*c[1]+z*c[2]),dt=Math.abs(dx*c[0])+Math.abs(dy*c[1])+Math.abs(dz*c[2])+1e-6;
    const lo=t-dt,hi=t+dt;
    for(let row=y0*w;row<=y1*w;row+=w)for(let i=row+x0;i<=row+x1;i++){
      if(lo<near[i])near[i]=lo;
      if(hi>far[i])far[i]=hi;
    }
  }
  return {near,far,w,shift};
}
function castGrid(model,cam,width,height,out,pixelX=0,pixelY=0,skip=null,bricks=null,panes=null,shapes=null){
  const {grid,origin,size,matMask=255}=model;
  const partial=model.shapes?.byCell;
  shapes?.start(cam);
  const sx=size[0],sxy=sx*size[1],inner=1+sx+sxy;
  const mx=sx-2,my=size[1]-2,mz=size[2]-2;
  const a=cam.right,b=cam.up,c=cam.eye;
  // Normalize even exact side/top views to a finite reciprocal in the slab test.
  const dx=Math.abs(c[0])<1e-12?0:-c[0];
  const dy=Math.abs(c[1])<1e-12?0:-c[1];
  const dz=Math.abs(c[2])<1e-12?0:-c[2];
  const ix=dx?1/dx:1e25,iy=dy?1/dy:1e25,iz=dz?1/dz:1e25;
  const tx=Math.abs(ix),ty=Math.abs(iy),tz=Math.abs(iz);
  const x0=dx<0?mx:0,x1=mx-x0,y0=dy<0?my:0,y1=my-y0,z0=dz<0?mz:0,z1=mz-z0;
  const ux=dx<0?0:1,uy=dy<0?0:1,uz=dz<0?0:1;
  const jumpX=dx<0?-1:1,jumpY=dy<0?-sx:sx,jumpZ=dz<0?-sxy:sxy;
  const faceX=ux<<25,faceY=(2+uy)<<25,faceZ=(4+uz)<<25;
  const normal=panes?[1,-1,sx,-sx,sxy,-sxy]:null;
  const u=cam.width/width,v=cam.height/height;
  const cx=cam.target[0]-origin[0]-.5,cy=cam.target[1]-origin[1]-.5,cz=cam.target[2]-origin[2]-.5;
  const scan=out!==null, xmax=scan?width:pixelX+1,ymax=scan?height:pixelY+1;
  const limits=scan && bricks?depthBounds(bricks,cam,width,height,cx,cy,cz):null;
  let offset=0;
  for(let row=pixelY;row<ymax;row++){
    const line=limits?(row>>limits.shift)*limits.w:0;
    const py=(row+.5-height*.5)*v;
    const bx=cx+py*b[0],by=cy+py*b[1],bz=cz+py*b[2];
    for(let col=pixelX;col<xmax;col++){
      const tile=limits?line+(col>>limits.shift):0;
      if(limits && limits.near[tile]===Infinity){out[offset++]=0;continue}
      const px=(col+.5-width*.5)*u;
      const ox=bx+px*a[0],oy=by+px*a[1],oz=bz+px*a[2];
      // Like floor() on the cell lattice, parallel rays own the low edge only.
      if((!dx && (ox<0 || ox>=mx)) || (!dy && (oy<0 || oy>=my)) || (!dz && (oz<0 || oz>=mz))){
        if(!scan)return 0;
        out[offset++]=0;
        continue;
      }
      const nearX=!dx && ox===0?-1e25:(x0-ox)*ix;
      const nearY=!dy && oy===0?-1e25:(y0-oy)*iy;
      const nearZ=!dz && oz===0?-1e25:(z0-oz)*iz;
      let t=Math.max(nearX,nearY,nearZ,limits?limits.near[tile]:-Infinity);
      const end=Math.min((x1-ox)*ix,(y1-oy)*iy,(z1-oz)*iz,limits?limits.far[tile]:Infinity);
      let hit=0;
      if(t<end-1e-9){
        let face=t===nearX?faceX:t===nearY?faceY:faceZ;
        let x=Math.max(0,Math.min(mx-1,Math.floor(ox+(t+1e-9)*dx)));
        let y=Math.max(0,Math.min(my-1,Math.floor(oy+(t+1e-9)*dy)));
        let z=Math.max(0,Math.min(mz-1,Math.floor(oz+(t+1e-9)*dz)));
        let j=inner+x+sx*y+sxy*z;
        let nx=(x+ux-ox)*ix,ny=(y+uy-oy)*iy,nz=(z+uz-oz)*iz;
        for(;;){
          const code=grid[j];
          // Tied planes touch intermediate cells at a corner only. Check the
          // intersection length on occupied candidates, not on every empty step.
          if(code && Math.min(nx,ny,nz)-t>1e-9){
            const detail=partial?.[j];
            if(detail){
              if(shapes){
                hit=shapes.hit(j,detail,code,ox+.5-j%sx,oy+.5-Math.floor(j/sx)%size[1],
                  oz+.5-Math.floor(j/sxy),skip,panes,offset,scan);
                if(hit)break;
              }
            }else{
              const material=code&matMask;
              if(!skip || !skip[material]){hit=j|face;break}
              if(panes && !panes.overflow && (skip[material]!==2 ||
                  (grid[j+normal[face>>>25]]&matMask)!==material || partial?.[j+normal[face>>>25]]))
                panes.add(offset,j|face);
            }
          }
          if(nx<ny && nx<nz){t=nx;nx+=tx;j+=jumpX;face=faceX}
          else if(ny<nz){t=ny;ny+=ty;j+=jumpY;face=faceY}
          else{t=nz;nz+=tz;j+=jumpZ;face=faceZ}
          if(t>=end-1e-9)break;
        }
      }
      if(!scan)return hit&hitMask;
      out[offset++]=hit;
    }
  }
}

// Store only glass intersections in front of a solid, in front-to-back order.
// Retain the opaque hit separately so an exceptionally deep view can fall
// back to the mesh for all covers without truncating any transparent layer.
function paneBuffer(){
  return {
    data:new Uint32Array(2048),
    start(limit){
      this.limit=limit;this.overflow=false;
      this.used=this.pixels=this.depth=0;
    },
    add(pixel,hit){
      const n=this.used;
      if(!n || this.data[n-2]!==pixel){this.pixels++;this.depth=0}
      if(++this.depth>32 || (n>>1)+1+this.pixels>this.limit){this.overflow=true;return}
      if(n===this.data.length){
        const bigger=new Uint32Array(n*2);
        bigger.set(this.data);this.data=bigger;
      }
      this.data[n]=pixel;this.data[n+1]=hit;this.used+=2;
    }
  };
}

// A normal texel holds a hit and its material flags. The high bit marks a
// pointer to a short list after the screen rows, ending in the solid if any.
// No per-pixel linked list or full-size allocation per transparency layer.
function visibleGrid(gl){
  const texture=gl.createTexture(),limit=gl.getParameter(gl.MAX_TEXTURE_SIZE),panes=paneBuffer();
  const planes=gl.createTexture();
  let prior="",bricks=null,hits,records,w=0,h=0,covered=-1,planeTable=null;
  function reset(){
    prior="";
    bricks=null;
  }
  function prepare(scene,model,cam,width,height,fast,skip,collect=false,shapes=null){
    if(shapes){
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D,planes);
      if(planeTable!==shapes.table){
        planeTable=shapes.table;
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1024,planeTable.length/4096,0,gl.RGBA,gl.FLOAT,planeTable);
      }
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.activeTexture(gl.TEXTURE0);
    const key=[width,height,cam.width,cam.height,...cam.target,...cam.eye,...cam.right,fast,collect,!!shapes].join(",");
    if(prior===key)return covered;
    const count=width*height;
    if(!hits || hits.length<count || hits.length>Math.max(count*8,3000000)){
      hits=new Uint32Array(count);
    }
    bricks ??= brickIndex(model);
    panes.start(Math.min(2097152,(limit-height)*width));
    castGrid(model,cam,width,height,hits,0,0,skip,bricks,collect?panes:null,shapes);
    covered=collect && !panes.overflow ? panes.used>>1 : -1;
    const extra=covered>0?covered+panes.pixels:0;
    const rows=height+Math.ceil(extra/width);
    const alloc=extra?Math.min(limit,height+Math.max(16,Math.ceil((rows-height)*1.25))):height;
    if(!records || records.length<width*rows*2 || records.length>Math.max(count*12,6000000)){
      records=new Uint32Array(width*alloc*2);
    }
    const {grid,size,matMask=255}=model,steps=[1,size[0],size[0]*size[1]];
    const connected=scene.compact && scene.materials.map(m=>!!m.compact);
    const offsets=connected && compactOffsets(steps);
    const partial=model.shapes?.byCell;
    const solid=at=>grid[at] && !partial?.[at] && !(skip && skip[grid[at]&matMask]);
    function flagsFor(id){
      const j=id&hitMask,f=id>>>25,axis=f>>1,code=grid[j]-1;
      let flags=faceCode(code+1,model.partShift);
      if(!fast){
        const adj=j+steps[axis]*(f&1?-1:1),u=steps[(axis+1)%3],v=steps[(axis+2)%3];
        const occlusion=(solid(adj-u)?1:0)|(solid(adj+u)?2:0)|(solid(adj-v)?4:0)|(solid(adj+v)?8:0);
        flags|=occlusion<<19;
      }
      if(connected && connected[code&matMask]){
        let mask=0;
        for(let k=0;k<8;k++)if(connected[(grid[j+offsets[f][k]]&matMask)-1])mask|=1<<k;
        flags|=compactIndex[mask]<<23;
      }
      return flags;
    }
    function write(i,id){
      if(id&0x40000000){shapes.copy(id,records,2*i);return}
      records[2*i]=id;
      if(id)records[2*i+1]=flagsFor(id);
    }
    for(let i=0;i<count;i++)write(i,hits[i]);
    if(covered>0){
      const data=panes.data;
      let cursor=count;
      for(let i=0;i<panes.used;){
        const pixel=data[i],start=cursor;
        do{
          const id=data[i+1];
          write(cursor,id);
          cursor++;i+=2;
        }while(i<panes.used && data[i]===pixel);
        if(hits[pixel]){
          records[2*cursor]=records[2*pixel];records[2*cursor+1]=records[2*pixel+1];
          cursor++;
        }
        records[2*pixel]=0x80000000|start;
        records[2*pixel+1]=cursor-start;
      }
    }
    gl.activeTexture(gl.TEXTURE3);
    if(w!==width || h<rows || h>Math.max(rows*3,1024)){
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RG32UI,width,alloc,0,gl.RG_INTEGER,gl.UNSIGNED_INT,null);
      w=width;h=alloc;
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,rows,gl.RG_INTEGER,gl.UNSIGNED_INT,records);
    gl.activeTexture(gl.TEXTURE0);
    prior=key;
    return covered;
  }
  return {prepare,reset};
}

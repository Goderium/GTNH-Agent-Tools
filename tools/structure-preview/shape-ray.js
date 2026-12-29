// Ray acceleration for static scenes. Project each distinct local mesh just
// once per camera, then intersect only the occupied cells reached by the DDA.
// The shader reconstructs texture gradients and depth from the actual plane.
function shapeRays(model,details){
  if(!details?.count)return null;
  // Cross-cell parts are still rendered by the depth-tested triangle pass.
  // They must not force all other instances back to software rasterization.
  let complete=true;
  const {partShift}=model;
  const templates=[],lookup=[],planes=[],index=new Map();
  for(const {tpl} of details.groups){
    if(lookup[tpl.id])continue;
    if(tpl.overhang){complete=false;continue}
    const v=tpl.vertices,ids=new Uint32Array(tpl.triangles);
    for(let i=0,j=0;i<v.length;i+=21,j++){
      const a=v[i+3],b=v[i+4],c=v[i+5],d=a*v[i]+b*v[i+1]+c*v[i+2];
      const key=a+","+b+","+c+","+d;
      let n=index.get(key);
      if(n===undefined){
        n=planes.length/4;
        if(n>=262144)return null;
        index.set(key,n);planes.push(a,b,c,d);
      }
      ids[j]=n;
    }
    const obj={v,ids,screen:new Float64Array(tpl.triangles*13),len:0};
    templates.push(obj);
    lookup[tpl.id]=obj;
  }
  if(!templates.length)return null;
  const table=new Float32Array(Math.ceil(planes.length/4096)*4096);
  table.set(planes);
  const masks=[];
  for(let i=0;i<details.instances.length;i+=2){
    const j=details.instances[i],mask=details.instances[i+1]&63;
    if(mask)(masks[j>>>8]??=new Uint8Array(256))[j&255]=mask;
  }
  let right,up,eye,cursor=0;
  let records=new Uint32Array(2048);
  function start(cam){
    right=cam.right;up=cam.up;eye=cam.eye;
    cursor=0;
    for(const item of templates){
      let p=0;
      const {v,screen:q,ids}=item;
      for(let i=0,k=0;i<v.length;i+=21,k++){
        if(v[i+3]*eye[0]+v[i+4]*eye[1]+v[i+5]*eye[2]<1e-8)continue;
        const x=v[i],y=v[i+1],z=v[i+2],bx=v[i+7]-x,by=v[i+8]-y,bz=v[i+9]-z;
        const cx=v[i+14]-x,cy=v[i+15]-y,cz=v[i+16]-z;
        const ux=bx*right[0]+by*right[1]+bz*right[2],uy=bx*up[0]+by*up[1]+bz*up[2];
        const vx=cx*right[0]+cy*right[1]+cz*right[2],vy=cx*up[0]+cy*up[1]+cz*up[2];
        const det=ux*vy-uy*vx;
        if(det<=1e-14)continue;
        q[p++]=x*right[0]+y*right[1]+z*right[2];
        q[p++]=x*up[0]+y*up[1]+z*up[2];
        q[p++]=vy/det;q[p++]=-vx/det;
        q[p++]=-uy/det;q[p++]=ux/det;
        q[p++]=x*eye[0]+y*eye[1]+z*eye[2];
        q[p++]=bx*eye[0]+by*eye[1]+bz*eye[2];
        q[p++]=cx*eye[0]+cy*eye[1]+cz*eye[2];
        const m=v[i+6]&2047,plane=ids[k];
        q[p++]=v[i+6]>>>14;
        q[p++]=m+1;
        // Bits 25..29 of the address and unused AO/CTM fields in the flags
        // form an 18-bit plane ID. Bit 30 distinguishes shaped hits.
        q[p++]=0x40000000|((plane&31)<<25);
        q[p++]=faceCode(m+1,partShift)|((plane>>>5)<<16);
      }
      item.len=p;
    }
  }
  function push(j,part,q,i){
    if(cursor===records.length){
      const next=new Uint32Array(cursor*2);next.set(records);records=next;
    }
    records[cursor++]=j|q[i+11];
    records[cursor++]=part|q[i+12];
    return 0x40000000|(cursor-2);
  }
  const covers=new Uint32Array(33),depths=new Float64Array(33);
  function hit(j,id,word,x,y,z,skip,panes,pixel,scan){
    const item=lookup[id];
    if(!item)return 0;
    const q=item.screen,hide=masks[j>>>8]?.[j&255] || 0;
    const h=x*right[0]+y*right[1]+z*right[2],v=x*up[0]+y*up[1]+z*up[2];
    let depth=-Infinity,solid=-1,n=0;
    for(let i=0;i<item.len;i+=13){
      if(hide&q[i+9])continue;
      const dx=h-q[i],dy=v-q[i+1];
      const s=dx*q[i+2]+dy*q[i+3];
      if(s< -1e-8 || s>1.00000001)continue;
      const t=dx*q[i+4]+dy*q[i+5];
      if(t< -1e-8 || s+t>1.00000001)continue;
      const d=q[i+6]+s*q[i+7]+t*q[i+8];
      if(d<=depth)continue;
      if(skip && skip[q[i+10]]){
        if(!panes || panes.overflow)continue;
        let k=0;
        while(k<n && depths[k]>d+1e-8)k++;
        // Both triangles of a quad own its shared diagonal. Count it once.
        if(k<n && Math.abs(depths[k]-d)<1e-8)continue;
        if(n===32){panes.overflow=true;continue}
        for(let r=n++;r>k;r--){covers[r]=covers[r-1];depths[r]=depths[r-1]}
        covers[k]=i;depths[k]=d;
      }else{
        if(!scan)return j;
        depth=d;solid=i;
      }
    }
    const part=(word>>>partShift)<<8;
    for(let i=0;i<n && depths[i]>depth+1e-8 && !panes.overflow;i++)
      panes.add(pixel,push(j,part,q,covers[i]));
    return solid<0?0:push(j,part,q,solid);
  }
  function copy(token,out,i){
    const k=token&0x3fffffff;
    out[i]=records[k];out[i+1]=records[k+1];
  }
  return {start,hit,copy,table,complete,includes:tpl=>!!lookup[tpl.id]};
}

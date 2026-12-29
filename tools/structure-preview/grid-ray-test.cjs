// Independent slab intersections for sparse signed coordinates, oblique views,
// edge-on views, through selection, and the two levels of grid traversal.
const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs"),vm=require("node:vm");
const source=["compact.js","model.js","grid-ray.js"].map(f=>fs.readFileSync(path.join(__dirname,f),"utf8")).join("\n");
const {castGrid,brickIndex,cameraFor,hitMask,paneBuffer}=vm.runInThisContext(
  "(()=>{"+source+"\nreturn {castGrid,brickIndex,cameraFor,hitMask,paneBuffer}})()");
let seed=73527;
function random(){seed=Math.imul(seed,1664525)+1013904223>>>0;return seed/4294967296}
let tested=0;
function fixture(dim,lo,n){
  const size=dim.map(x=>x+2),origin=lo.map(x=>x-1);
  const cells=[];
  const grid=new Uint16Array(size[0]*size[1]*size[2]);
  for(let i=0;i<n;i++){
    const point=dim.map((d,k)=>i===0?0:i===1?d-1:Math.floor(d*random()));
    const j=1+point[0]+size[0]*(1+point[1]+size[1]*(1+point[2]));
    if(grid[j])continue;
    const code=(i%4===0?2:1)|(i%5)<<8;
    grid[j]=code;
    cells.push({point:point.map((v,k)=>v+lo[k]),j,code});
  }
  return {size,origin,grid,cells};
}
function slab(model,cam,point,skip,layers=null){
  let distance=Infinity,hit=0;
  for(const cell of model.cells){
    const transparent=skip && skip[cell.code&255];
    if(transparent && !layers)continue;
    let near=-Infinity,far=Infinity,face=-1;
    for(let i=0;i<3;i++){
      const d=-cam.eye[i],v=cell.point[i]-point[i];
      if(Math.abs(d)<1e-12){
        if(Math.abs(v)>.5){far=-Infinity;break}
        continue;
      }
      const a=(v-.5)/d,b=(v+.5)/d,t=Math.min(a,b);
      if(t>near){near=t;face=2*i+(d>0?1:0)}
      far=Math.min(far,Math.max(a,b));
      if(near>=far)break;
    }
    if(near>=far)continue;
    if(transparent)layers.push({near,hit:cell.j|(face<<25)});
    else if(near<distance){hit=cell.j|(face<<25);distance=near}
  }
  if(layers){
    layers.sort((a,b)=>a.near-b.near);
    while(layers.length && layers.at(-1).near>=distance)layers.pop();
  }
  return hit;
}
const skip=[0,0,1];
function verify(dim,lo,n){
  const model=fixture(dim,lo,n),blocks=brickIndex(model);
  const poses=[[0,0],[Math.PI,0],[Math.PI/2,0],[-Math.PI/2,0],[0,Math.PI/2],[0,-Math.PI/2],
    ...Array.from({length:14},()=>[(random()*2-1)*Math.PI,(random()-.5)*Math.PI])];
  for(const [yaw,pitch] of poses){
    const target=dim.map((d,k)=>lo[k]+(d-1)/2+(random()-.5)*.25);
    const cam=cameraFor({}, {cam:{target,yaw,pitch,span:Math.max(...dim)*1.17,zoom:1}},1.25);
    const w=35,h=28,normal=new Uint32Array(w*h),fast=new Uint32Array(w*h),through=new Uint32Array(w*h);
    castGrid(model,cam,w,h,normal);
    castGrid(model,cam,w,h,fast,0,0,null,blocks);
    const panes=paneBuffer();
    panes.start(1<<20);
    castGrid(model,cam,w,h,through,0,0,skip,blocks,panes);
    let cursor=0;
    assert.deepEqual(fast,normal);
    for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++){
      const point=target.map((v,k)=>v+cam.right[k]*(x+.5-w/2)*cam.width/w+cam.up[k]*(y+.5-h/2)*cam.height/h);
      const layers=[];
      const expected=slab(model,cam,point,null),inside=slab(model,cam,point,skip,layers);
      for(const layer of layers){
        assert.equal(panes.data[cursor++],i,"layer pixel");
        assert.equal(panes.data[cursor++],layer.hit,"wrong face, layer order or hidden glass");
      }
      assert.equal(fast[i],expected,"front face "+[...lo,yaw,pitch,x,y]);
      assert.equal(through[i],inside,"behind cover "+[...lo,yaw,pitch,x,y]);
      assert.equal(castGrid(model,cam,w,h,null,x,y),expected&hitMask);
      assert.equal(castGrid(model,cam,w,h,null,x,y,skip),inside&hitMask);
      tested++;
    }
    assert.equal(panes.overflow,false);
    assert.equal(cursor,panes.used);
  }
}
// The sparse buffer reserves one extra slot per covered pixel, for its backing.
const budget=paneBuffer();
budget.start(5);
budget.add(0,13);budget.add(0,16);budget.add(1,33);
assert.equal(budget.overflow,false);
budget.add(1,38);
assert.equal(budget.overflow,true);
budget.start(128);
for(let i=0;i<32;i++)budget.add(0,i+1);
assert.equal(budget.overflow,false);
budget.add(0,33);
assert.equal(budget.overflow,true);
verify([1,1,1],[0,0,0],1);
verify([37,25,19],[-24,7,-18],310);
verify([23,1,14],[32000,-32768,36],84);
verify([8,23,33],[-9,0,8],190);
// Exact corner contacts at an 8-cell brick boundary and inside a brick.
for(const step of [2,8])for(const sign of [-1,1]){
  const size=[20,20,20],origin=[-1,-1,-1],grid=new Uint16Array(8000);
  const index=(x,y,z)=>1+x+20*(1+y+20*(1+z));
  const d=sign>0?step:17-step;
  const model={size,origin,grid};
  const cam={target:[d,d,d],width:1,height:1,right:[1,0,0],up:[0,1,0],eye:[-sign,-sign,-sign]};
  for(let mask=1;mask<7;mask++){
    const axes=[1,2,4].map(b=>mask&b?d:d-sign);
    grid[index(...axes)]=2;
  }
  assert.equal(castGrid(model,cam,1,1,null),0);
  grid[index(d,d,d)]=1;
  assert.equal(castGrid(model,cam,1,1,null),index(d,d,d));
  const image=new Uint32Array(1);
  castGrid(model,cam,1,1,image,0,0,null,brickIndex(model));
  assert.equal(image[0],index(d,d,d)|(sign>0?1<<25:0));
  cam.eye=[0,0,1];
  for(const [x,expected] of [[-.5,index(0,0,0)],[17.5,0]]){
    cam.target=[x,0,0];grid[index(0,0,0)]=grid[index(17,0,0)]=1;
    assert.equal(castGrid(model,cam,1,1,null),expected);
  }
}
// Compare the new depth bounds against unbounded traversal at extreme zooms,
// high signed coordinates, cropped views and camera targets outside the grid.
const sparse=fixture([136,81,173],[32000,-32650,129],32000),idx=brickIndex(sparse);
let ranged=0;
for(let i=0;i<40;i++){
  const w=127+i%9,h=90+i%11;
  const target=[32068+88*(random()-.5),-32610+52*(random()-.5),204+86*(random()-.5)];
  const cam=cameraFor({}, {cam:{target,yaw:i%7?random()*6:Math.PI/2,
    pitch:i%11?(random()-.5)*2:Math.PI/2,span:[1,8,75,255,600][i%5],zoom:1}},w/h);
  const a=new Uint32Array(w*h),b=new Uint32Array(w*h);
  castGrid(sparse,cam,w,h,a,0,0,i%2?skip:null);
  castGrid(sparse,cam,w,h,b,0,0,i%2?skip:null,idx);
  assert.deepEqual(a,b,"conservative depth bounds "+i);
  ranged+=w*h;
}
console.log(tested+" rays agree with independent box intersections; "+ranged+" clipped rays match full traversal");

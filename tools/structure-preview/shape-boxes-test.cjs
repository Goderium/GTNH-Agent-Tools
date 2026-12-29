// node shape-boxes-test.cjs — pure geometry, no browser or game assets.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"shape-boxes.js"),"utf8");
const {compile}=vm.runInThisContext("(()=>{"+source+"\nreturn shapeBoxes})()");
const transparent=key=>key==="glass" || key==="tint";
function areas(faces){
  const sums=[0,0,0,0,0,0];
  for(const rect of faces){
    const a=rect[6]>>1,u=(a+1)%3,v=(a+2)%3;
    assert.equal(rect.length,8);
    assert.equal(rect[a],rect[a+3]);
    assert(rect[u]<rect[u+3] && rect[v]<rect[v+3]);
    sums[rect[6]]+=(rect[u+3]-rect[u])*(rect[v+3]-rect[v]);
  }
  return sums;
}

// Independent integer-lattice oracle. Expand boxes to occupied unit cubes in
// source order, then remove each output tile from the expected directed faces.
const directions=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
function check(boxes,porous=transparent){
  const cells=new Map(),expected=new Map();
  for(const [x,y,z,X,Y,Z,key] of boxes){
    for(let i=x;i<X;i++)for(let j=y;j<Y;j++)for(let k=z;k<Z;k++){
      const point=[i,j,k],id=point.join();
      if(!cells.has(id))cells.set(id,{point,key});
    }
  }
  for(const {point,key} of cells.values()){
    for(const [face,d] of directions.entries()){
      const other=cells.get(point.map((n,i)=>n+d[i]).join());
      if(other && (other.key===key || !porous(other.key)))continue;
      const corner=point.map((n,i)=>n+Math.max(d[i],0));
      expected.set(corner.join()+"/"+face,key);
    }
  }
  const rects=compile(boxes,porous);
  areas(rects);
  for(const r of rects){
    const face=r[6],a=face>>1;
    assert(Number.isInteger(face) && face>=0 && face<6);
    assert(r.slice(0,6).every(Number.isInteger));
    for(let x=r[0];x<r[3]+(a===0);x++)
      for(let y=r[1];y<r[4]+(a===1);y++)
        for(let z=r[2];z<r[5]+(a===2);z++){
          const id=[x,y,z].join()+"/"+face;
          assert(expected.has(id),"unexpected or overlapping face "+id);
          assert.equal(r[7],expected.get(id),"wrong material "+id);
          expected.delete(id);
        }
  }
  assert.equal(expected.size,0,"missing faces");
  return rects;
}

function examples(){
  const slab=Object.freeze([0,0,0,16,8,16]);
  const stairs=Object.freeze([slab,Object.freeze([0,8,0,16,16,8])]);
  assert.deepEqual(compile([]),[]);
  assert.deepEqual(areas(check([slab])),[128,128,256,256,128,128]);
  const faces=check(stairs);
  assert.equal(faces.length,10);
  assert.deepEqual(areas(faces),[192,192,256,256,256,256]);
  assert.deepEqual(faces.filter(f=>f[6]===2),[
    [0,8,8,16,8,16,2,undefined],[0,16,0,16,16,8,2,undefined]
  ]);
  const pane=[[7,0,7,9,16,9],[7,0,0,9,16,7],[7,0,9,9,16,16]];
  assert.equal(check(pane,()=>true).length,6);
  check([[6,0,6,10,16,10],[7,6,0,9,9,6],[7,12,0,9,15,6]]);
  const tile=1/3;
  const fractional=compile([[-tile,-2.5,.25,0,1,16.25],[0,-2.5,.25,tile,1,16.25]]);
  assert.equal(fractional.length,6);
  assert.deepEqual(fractional[2],[-tile,1,.25,tile,1,16.25,2,undefined]);
  const solid=[0,0,0,1,1,1,"solid"],glass=[1,0,0,2,1,1,"glass"];
  assert.equal(check([solid,glass],()=>false).length,10);
  const backing=check([solid,glass]);
  assert.equal(backing.length,11);
  assert.deepEqual(backing.filter(r=>r[0]===1 && r[3]===1),[[1,0,0,1,1,1,0,"solid"]]);
  assert.equal(check([[0,0,0,1,1,1,"glass"],glass]).length,6);
  assert.equal(check([[0,0,0,1,1,1,"tint"],glass]).length,12);
  const overlap=check([solid,[0,0,0,1,1,1,"glass"]]);
  assert(overlap.every(r=>r[7]==="solid"));
  assert.equal(compile([[0,0,0,1,1,1,null]])[0][7],undefined);
}

function random(){
  let seed=0x6eb9;
  function next(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed*n/4294967296)}
  const keys=[undefined,"glass","_","tint","__proto__"];
  for(let trial=0;trial<250;trial++){
    const boxes=Array.from({length:1+next(14)},()=>{
      const min=[next(6)-2,next(6)-2,next(6)-2];
      return [...min,...min.map(n=>n+1+next(4)),keys[next(keys.length)]];
    });
    check(boxes);
  }
}

function limits(){
  const cube=[0,0,0,1,1,1];
  assert.throws(()=>compile(null),TypeError);
  assert.throws(()=>compile([cube],false),TypeError);
  for(const bad of [[1,2,3],[...cube,5],[...cube,"a","b"],null])
    assert.throws(()=>compile([bad]),TypeError);
  for(const x of [0,1,Infinity,NaN,"0"])
    assert.throws(()=>compile([[x,0,0,0,1,1]]),RangeError);
  assert.throws(()=>compile(Array(8193).fill(cube)),/8192/);
  const diagonal=n=>Array.from({length:n},(_,i)=>[2*i,2*i,2*i,2*i+1,2*i+1,2*i+1]);
  assert.throws(()=>compile(diagonal(52)),/1048576/);
  assert.throws(()=>compile([...diagonal(20),...Array(100).fill([0,0,0,39,39,39])]),/重叠/);
  const walls=[];
  for(let i=0;i<64;i+=2)walls.push([i,0,0,i+1,63,63],[0,i,0,63,i+1,63],[0,0,i,63,63,i+1]);
  assert.throws(()=>compile(walls),/65536/);
  assert.equal(compile([cube]).length,6);
}

function stress(){
  const tiles=[];
  for(let x=0;x<16;x++)for(let y=0;y<16;y++)for(let z=0;z<16;z++)
    tiles.push([x,y,z,x+1,y+1,z+1]);
  const start=performance.now();
  const solid=compile(tiles);
  const mid=performance.now();
  assert.equal(solid.length,6);
  assert.deepEqual(areas(solid),Array(6).fill(256));
  for(const t of tiles)t[6]=(t[0]+t[1]+t[2])%2?"glass":"tint";
  const t0=performance.now(),checker=compile(tiles,transparent),end=performance.now();
  assert.equal(checker.length,6*4096);
  assert.deepEqual(areas(checker),Array(6).fill(4096));
  console.log(JSON.stringify({trials:250,boxes:tiles.length,merged:solid.length,checker:checker.length,
    solidMs:+(mid-start).toFixed(2),checkerMs:+(end-t0).toFixed(2)}));
}
examples();
random();
limits();
stress();

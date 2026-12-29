// Fast CPU-only regression for bounds and complete rectangle records, including AO.
// node cpu-mesh-test.cjs
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm"), zlib=require("node:zlib");
const source=["compact.js","model.js"].map(name=>
  fs.readFileSync(path.join(__dirname,name),"utf8")).join("\n");
const decode=vm.runInThisContext("(()=>{"+source+"\nreturn decode})()");
const pack=runs=>zlib.gzipSync(JSON.stringify(runs)).toString("base64");

async function testBounds(){
  const scene={lo:[-2,0,-7],hi:[1,2,6],parts:[{},{}],materials:[{},{air:true}],
    runs:pack([[-2,0,-7,2,1,0,1],[-1,1,-4,9,0,1,1],[1,2,6,1,0,0,2]])};
  const model=await decode(scene);
  function verify(config,lo,hi,n){
    const mesh=model.build({tier:1,axis:-1,hidden:new Set(),...config});
    assert.deepEqual(mesh.lo,lo);
    assert.deepEqual(mesh.hi,hi);
    assert.deepEqual(mesh.byMaterial,[n,0]);
    if(!lo)assert(mesh.faces.every(batch=>!batch.length));
  }
  verify({},[-1,1,-4],[-1,1,4],9);
  verify({tier:2,air:true},[-2,0,-7],[1,2,6],10);
  verify({axis:2,cut:0},[-1,1,-4],[-1,1,0],5);
  verify({axis:0,cut:-2,air:true},[-2,0,-7],[-2,0,-6],0);
  verify({tier:2,hidden:new Set([1])},[1,2,6],[1,2,6],1);
  verify({axis:1,cut:0},null,null,0);
  verify({hidden:new Set([0,1])},null,null,0);
}

async function testRectangles(){
  // A two-cell bar has diagonal neighbours at opposite corners of its +X face.
  const scene={lo:[0,-1,0],hi:[1,1,2],parts:[{}],materials:[{},{}],
    runs:pack([[0,0,0,2,0,0,1],[1,-1,0,1,1,0,1],[1,0,2,1,1,0,1]])};
  const model=await decode(scene),state={tier:1,axis:-1,hidden:new Set()};
  const mesh=model.build(state);
  assert.equal(mesh.exposed,22);
  const batch=mesh.faces[0];
  assert.deepEqual(model.xyz(batch[0]),[0,0,0]);
  assert.equal(batch[1]>>>19,0b1001);
  assert.equal(batch[2],1|(2<<16));
  const cut=model.build({...state,axis:2,cut:0});
  assert.equal(cut.faces[0][1]>>>19,1);
  assert.equal(cut.faces[0][2],1|(1<<16));

  // Width and height are each packed into 16 bits. A full signed-coordinate
  // span must split into two rectangles and preserve the last cell.
  const bar=await decode({lo:[0,0,-32768],hi:[0,0,32767],parts:[{}],materials:[{}],
    runs:pack([[0,0,-32768,65536,0,0,1]])});
  const full=bar.build(state);
  assert.equal(full.exposed,4*65536+2);
  assert.equal(full.faces[0].length,6);
  assert.equal(full.faces[0][2]>>>16,65535);
  assert.equal(full.faces[2][2]&65535,65535);
  assert.deepEqual(bar.xyz(full.faces[0][3]),[0,0,32767]);
}

(async()=>{
  await testBounds();
  await testRectangles();
  console.log("CPU mesh bounds, air, cuts, AO and 16-bit extents passed");
})().catch(e=>{console.error(e);process.exitCode=1});

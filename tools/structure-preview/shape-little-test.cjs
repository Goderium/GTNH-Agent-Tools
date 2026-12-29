// Synthetic LittleTiles 1.6.67 world tags. No world, mod jar or graphics required.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname,"shape-little.js"),"utf8");
const {decode} = vm.runInThisContext("(()=>{"+source+"\nreturn littleShapes;})()");
const block = "littletiles:BlockLittleTiles", warnings = [], materials = [];
const ctx = {
  warn: message => warnings.push(message),
  material(name,meta,tint) { materials.push([name,meta,tint]); return [name,meta,tint].join("/"); }
};
const tile = {tID:"BlockTileBlock",block:"minecraft:stone",meta:0,bSize:1,
  bBox0minX:0,bBox0minY:0,bBox0minZ:0,bBox0maxX:16,bBox0maxY:16,bBox0maxZ:16};
const shape = {cutoutSizeX:16,cutoutSizeY:16,cutoutSizeZ:16,cutoutType:1};
const world = t0 => ({id:"LittleTilesTileEntity",x:-200,y:71,z:11,tilesCount:1,t0});
const solid = changes => decode(world({...tile,...shape,...changes}),block,ctx);
const near = (n,expected,tol=1e-8) => assert.ok(Math.abs(n-expected)<tol,n+" != "+expected);
function measure(mesh) {
  assert.equal(mesh.boxes.length,0,"cutout unexpectedly fell back to box");
  let signed = 0;
  const flux = [0,0,0];
  for (const t of mesh.triangles) {
    assert.equal(t.length,10);
    assert.ok(t.slice(0,9).every(n => Number.isFinite(n) && n>=0 && n<=16));
    assert.equal(t[9],"minecraft:stone/0/");
    const [x,y,z,a,b,c,d,e,f] = t;
    const n = [(b-y)*(f-z)-(c-z)*(e-y),(c-z)*(d-x)-(a-x)*(f-z),(a-x)*(e-y)-(b-y)*(d-x)];
    assert.ok(Math.hypot(...n)>1e-8,"degenerate triangle");
    n.forEach((v,i) => flux[i]+=v);
    signed += x*n[0]+y*n[1]+z*n[2];
  }
  near(Math.hypot(...flux),0,1e-6);
  return signed/(6*16**3);
}

function boxes() {
  assert.equal(decode({id:"Chest"},"minecraft:chest",ctx),null);
  const t0 = {...tile,bSize:2,bBox0maxY:4,bBox1minX:2,bBox1minY:4,bBox1minZ:3,
              bBox1maxX:5,bBox1maxY:15,bBox1maxZ:6};
  const t1 = {...tile,tID:"BlockTileColored",block:"minecraft:wool",meta:7,color:0x22aabb,
              bBox0minY:4,bBox0minX:5};
  const tag = {...world(t0),tilesCount:2,t1}, before = structuredClone(tag);
  const mesh = decode(tag,"numeric:3000",ctx);
  assert.deepEqual(mesh.boxes,[[0,0,0,16,4,16,"minecraft:stone/0/"],[2,4,3,5,15,6,"minecraft:stone/0/"],
                              [5,4,0,16,16,16,"minecraft:wool/7/2271931"]]);
  assert.deepEqual(materials,[["minecraft:stone",0,undefined],["minecraft:wool",7,0x22aabb]]);
  assert.deepEqual(tag,before);
  const legacy = {tileID:0,block:5,meta:2,ix:-8,iy:-5,iz:-3,ax:3,ay:8,az:7};
  assert.deepEqual(decode(world(legacy),block,ctx).boxes,[[0,3,5,11,16,15,"5/2/"]]);
  const black = decode(world({...t1,color:0}),block,ctx);
  assert.equal(black.boxes[0][6],"minecraft:wool/7/0");
  assert.equal(decode(world({...tile,tID:"BlockTileEntity"}),block,ctx).boxes.length,1);
}

function profiles() {
  const quarterDisk = 8*Math.sin(Math.PI/32);
  const expected = {1:.5,3:1-quarterDisk,4:quarterDisk,5:1/6,6:5/6,7:1/3,8:2/3,9:1/6,
                    10:.903213,11:.665061,13:.334939,14:.096787};
  for (const [id,volume] of Object.entries(expected)) {
    const cutoutType = Number(id);
    for (let cutoutOrientation=0; cutoutOrientation<48; cutoutOrientation++) {
      const mesh = solid({cutoutType,cutoutOrientation});
      near(measure(mesh),volume,2e-6);
    }
    near(measure(solid({cutoutType,cutoutInverted:1})),1-volume,2e-6);
  }
  const slope = solid({bBox0maxY:8,cutoutSizeY:8});
  assert.equal(slope.triangles.length,8);
  near(measure(slope),.25);
  for (const [id,condition] of [[0,(x,y,z)=>y+z<=16],[1,(x,y,z)=>z<=x],
                              [4,(x,y,z)=>x+y<=16],[28,(x,y,z)=>y<=x]]) {
    for (const t of solid({cutoutOrientation:id}).triangles)
      for (let i=0; i<9; i+=3) assert(condition(...t.slice(i,i+3)));
  }
}

function cutouts() {
  const clipped = {cutoutSizeZ:32,cutoutPosZ:-16};
  near(measure(solid(clipped)),.25);
  near(measure(solid({...clipped,cutoutInverted:1})),.75);
  near(measure(solid({cutoutPosZ:16})),0);
  near(measure(solid({cutoutPosZ:16,cutoutInverted:1})),1);
  near(measure(solid({cutoutFurtherShapes:[{...shape,cutoutOrientation:8}]})),.25);
  const arm = {cutoutType:2,cutoutFaceStart:1,cutoutFaceEnd:0,cutoutThickness:4};
  near(measure(solid(arm)),1/16);
  near(measure(solid({...arm,cutoutNegX:1,cutoutNegZ:1})),1/16);
  const bent = {cutoutType:12};
  for (let i=0; i<8; i++) {
    bent["cutoutCorner"+i+"X"] = i&1 ? 16 : 0;
    bent["cutoutCorner"+i+"Y"] = i&2 ? i&1 ? 8 : 16 : 0;
    bent["cutoutCorner"+i+"Z"] = i&4 ? 16 : 0;
  }
  near(measure(solid(bent)),.75);
  near(measure(solid({...bent,cutoutOrientation:43})),.75);
}

function malformed() {
  assert.deepEqual(warnings,[]);
  for (const tag of [null,{},world({...tile,block:""}),world({...tile,bBox0maxX:17}),
                     world({...tile,bSize:1e9}),world({...tile,bBox0minY:16}),{tilesCount:1e9}]) {
    const before = warnings.length;
    assert.deepEqual(decode(tag,block,ctx).boxes,[]);
    assert.ok(warnings.length>before);
  }
  for (const bad of [{cutoutOrientation:48},{cutoutType:12},{cutoutType:99},
                     {cutoutFurtherShapes:Array(17).fill(shape)},{cutoutSizeX:0}]) {
    const before = warnings.length;
    assert.equal(solid(bad).boxes.length,1);
    assert.ok(warnings.length>before);
  }
  assert.equal(decode({tilesCount:2,t1:tile},block,ctx).boxes.length,1);
}
boxes();
profiles();
cutouts();
malformed();
console.log("LittleTiles checks passed (12 profiles × 48 orientations, boxes, clipping, inversion, pillar and deformed box)");

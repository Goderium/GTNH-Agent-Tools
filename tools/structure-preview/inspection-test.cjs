// Synthetic regression tests. An optional page is data only, never executed.
// node inspection-test.cjs [preview.html [zeroBasedMaterialIndex]]
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const {gzipSync} = require("node:zlib");
const source = ["compact.js","model.js","inspection.js"].map(file =>
  fs.readFileSync(path.join(__dirname,file),"utf8")).join("\n");
const {decode,inspectMaterial,inspectClearance} = vm.runInThisContext(
  "(()=>{" + source + "\nreturn {decode,inspectMaterial,inspectClearance};})()"
);
const assembled = {tier:1,hidden:new Set(),axis:-1,air:true};

// Test cells are [x,y,z,part,material,tier] in the resting model.
async function fixture(cells, groups) {
  const runs = cells.map(([x,y,z,p,m=0,t=1]) => [x,y,z,1,m,p,t]);
  const bounds = op => [0,1,2].map(i => op(...cells.map(c => c[i])));
  const scene = {
    lo:bounds(Math.min),hi:bounds(Math.max),runs:gzipSync(JSON.stringify(runs)).toString("base64"),
    materials:[{name:"wire"},{name:"case"},{name:"void",air:true}],
    parts:groups ? groups.map(g => ({motion:g.id})) : [{},{rotor:true}],
    animation:{pivot:[0,0,0],period:4,groups}
  };
  const model = await decode(scene);
  model.build(assembled);
  return [scene,model];
}

async function checkMaterial() {
  const [scene,model] = await fixture([
    [-1,0,0,0],[0,0,0,0],[1,0,0,1],[2,1,0,0], // Diagonal adjacency does not join.
    [-1,-1,0,0,1],[-2,0,0,0,2],[2,0,0,0,0,2]
  ]);
  const before = model.grid.slice();
  const r = await inspectMaterial(scene,model,0);
  assert.equal(r.cells,4);
  assert.equal(r.components,2);
  assert.deepEqual(r.samples.components.map(c => c.size),[3,1]);
  assert.equal(r.endpoints,2);
  assert.equal(r.isolated,1);
  assert.equal(r.exposedCells,4);
  assert.equal(r.exposedFaces,19);
  assert.deepEqual(r.samples.exposed[0].faces,["west","up","south","north"]);
  assert.deepEqual(model.grid,before);
  model.build({...assembled,tier:2});
  const joined = await inspectMaterial(scene,model,0,{limit:1});
  assert.equal(joined.components,1);
  assert.equal(joined.endpoints,2);
  assert.equal(joined.samples.endpoints.length,1);
  model.build({...assembled,hidden:new Set([1]),axis:0,cut:0});
  const cut = await inspectMaterial(scene,model,0);
  assert.equal(cut.cells,2);
  assert.equal(cut.exposedFaces,9);
  assert.deepEqual((await inspectClearance(scene,model)).pairs,[]);
  await assert.rejects(inspectMaterial(scene,model,2));
  await assert.rejects(inspectMaterial(scene,model,99));
  const signal = AbortSignal.abort();
  await assert.rejects(inspectClearance(scene,model,{signal}),{name:"AbortError"});
  await assert.rejects(inspectMaterial(scene,model,0,{signal}),{name:"AbortError"});
}

async function checkMotion() {
  const pair = async (cells,groups) => (await inspectClearance(...await fixture(cells,groups))).pairs[0];
  const blocks = [[0,0,2,0],[2,0,0,1]];
  const impact = await pair(blocks);
  assert.equal(impact.status,"collision");
  assert.deepEqual(impact.ids,[null,"rotor"]);
  assert.equal(impact.b.angle,90);
  assert.equal(impact.time,1);
  assert.deepEqual(impact.b.xyz,[2,0,0]);
  const touch = await pair([[0,1,2,0],[2,0,0,1]]);
  assert.equal(touch.status,"review");
  assert.equal(touch.gap,0);
  const distance = await pair([[0,0,2,0],[2,5,0,1]]);
  assert.equal(distance.status,"clear");
  assert.equal(distance.gap,4);
  const anchor = [1.5,0,-.5];
  const groups = [{id:"a",pivot:anchor,degreesPerSecond:-15,offsetDeg:-10},
                  {id:"b",pivot:anchor,degreesPerSecond:10,offsetDeg:5}];
  const shifted = [[1,0,2,0],[4,0,0,1]];
  const opposed = await pair(shifted,groups);
  assert.equal(opposed.status,"collision");
  assert.equal(opposed.time,3);
  assert.equal(opposed.a.angle,-55);
  assert.equal(opposed.b.angle,35);
  const locked = groups.map(g => ({...g,degreesPerSecond:10,offsetDeg:0}));
  const coincident = await pair(shifted,locked);
  assert.equal(coincident.status,"review");
  assert.equal(coincident.time,null);
  assert.equal(coincident.exact,false);
  const separate = locked.map((g,i) => ({...g,pivot:[i?4:0,0,0]}));
  const offset = await pair([[1,0,0,0],[5,0,0,1]],separate);
  assert.equal(offset.status,"clear");
  assert.equal(offset.exact,false);
  assert.ok(Math.abs(offset.gap-(4-Math.sqrt(10)))<1e-9);
  const sampled = await pair([[0,0,2,0],[4,0,-2,1]],separate);
  assert.equal(sampled.status,"collision");
  assert.ok(sampled.time>0);
  assert.equal(sampled.a.angle,sampled.b.angle);
}

// Compare hierarchy pruning with every cell pair across many distinct layers.
async function checkBounds() {
  const cells = [];
  for (let i=0; i<80; i++) {
    cells.push([i%7-3,i-40,(i*3)%5-2,0]);
    cells.push([10+i%5,i-39,(i*4)%9-4,1]);
  }
  let expected = Infinity;
  for (const [x,y,z,p] of cells) for (const [u,v,w,q] of cells) {
    if (p!==0 || q!==1) continue;
    const dr = Math.hypot(u-.5,Math.max(0,Math.abs(w)-.5))-Math.hypot(Math.abs(x)+.5,Math.abs(z)+.5);
    expected = Math.min(expected,Math.hypot(dr,Math.max(0,Math.abs(y-v)-1)));
  }
  const report = await inspectClearance(...await fixture(cells));
  assert.equal(report.cells,cells.length);
  assert.equal(report.pairs[0].gap,expected);
  assert.equal(report.pairs[0].exact,true);
}

async function main() {
  await checkMaterial();
  await checkMotion();
  await checkBounds();
  console.log("Inspection checks passed");
  if (!process.argv[2]) return;
  const page = fs.readFileSync(process.argv[2],"utf8");
  const data = page.match(/<script type="application\/json" id="nh-data">([^<]+)<\/script>/);
  assert(data,"Expected a structure-preview page");
  for (const scene of JSON.parse(data[1])) {
    const model = await decode(scene);
    model.build({...assembled,tier:scene.tiers.length});
    const clearance = await inspectClearance(scene,model);
    assert.equal(clearance.cells,scene.counts.at(-1));
    const material = process.argv[3]===undefined ? undefined : await inspectMaterial(scene,model,Number(process.argv[3]));
    console.log(JSON.stringify({name:scene.name,clearance,material}));
  }
}
main().catch(e => {console.error(e); process.exitCode = 1;});

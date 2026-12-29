// Nonvisual regression checks. Only decode the data element of the supplied HTML.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const createStructureReaders=require("./import-cli.cjs");
const source = ["compact.js","shape-vanilla.js","shape-boxes.js","shapes.js","model.js"].map(p=>fs.readFileSync(path.join(__dirname,p),"utf8")).join("\n");
const {decode,initialClock,advance,command,compactFaces,compactIndex,compactOffsets,connectedPattern,porous} = vm.runInThisContext(
  "((createStructureReaders)=>{" + source + "\nreturn {decode,initialClock,advance,command,compactFaces,compactIndex,compactOffsets,connectedPattern,porous};})"
)(createStructureReaders);

function testConnections(){
  assert.equal(compactFaces.length,47);
  const stride=[1,5,25], mid=62;
  const steps=compactOffsets(stride);
  const cardinal=[[-25,-5],[25,-5],[1,25],[1,25],[1,-5],[-1,-5]];
  for(const [face,[right,down]] of cardinal.entries()){
    const grid=new Uint8Array(125);
    for(let mask=0;mask<256;mask++){
      grid.fill(0);grid[mid]=1;
      [-right,down-right,down,down+right,right,right-down,-down,-down-right].forEach((d,b)=>{
        grid[mid+d]=(mask&(1<<b))?1:2;
      });
      const n=connectedPattern(grid,mid,steps[face]);
      assert.equal(n,compactIndex[mask]);
      const expected=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>{
        const a=mid+right*x, b=mid+down*y;
        const bits=+(grid[a]===1)+2*(grid[b]===1)+4*(grid[a+b-mid]===1);
        return [0,3,2,4,0,3,2,1][bits];
      });
      assert.deepEqual(compactFaces[n],expected);
    }
  }
}

function testClock() {
  const fx={period:26,cycle:6,short:.5,ramp:1.2};
  const c=initialClock(fx);
  advance(c,fx,78);
  assert.equal(c.phase,0);
  assert.equal(c.time,78);
  command(c,fx,"idle");
  advance(c,fx,6);
  command(c,fx,"once");
  advance(c,fx,.5);
  assert.equal(c.left,0);
  assert.equal(c.phase,.5);
  command(c,fx,"once");
  assert.equal(c.phase,.5);
  advance(c,fx,5.5);
  assert.equal(c.phase,-1);
  assert.equal(c.mode,"idle");
  command(c,fx,"run");
  advance(c,fx,2);
  command(c,fx,"off");
  advance(c,fx,4);
  assert.equal(c.drive,1);
  advance(c,fx,1.2);
  const stopped=c.time;
  advance(c,fx,2);
  assert.equal(c.time,stopped);
  assert.equal(c.drive,0);
  command(c,fx,"idle");
  advance(c,fx,1.2);
  assert.equal(c.drive,1);
  assert(Math.abs(c.time-stopped-.6)<1e-8);
}

async function check(scene) {
  const model=await decode(scene);
  const {grid,size,matMask,partShift}=model, strides=[1,size[0],size[0]*size[1]];
  const cells=new Uint8Array(grid.length);
  for(let tier=1;tier<=scene.tiers.length;tier++){
    const start=performance.now();
    const mesh=model.build({tier,axis:-1,hidden:new Set()});
    const ms=performance.now()-start;
    const total=mesh.byMaterial.reduce((a,b)=>a+b,0);
    assert.equal(total,scene.counts[tier-1]);
    let quads=0,area=0;
    const groups=scene.compact?Uint16Array.from(grid,(v,j)=>
      v && !model.shapes?.byCell[j] && scene.materials[(v&matMask)-1].compact ? model.moving[v>>partShift]+1 : 0):null;
    const offsets=compactOffsets(strides);
    const patterns=new Set();
    cells.fill(0);
    for(const [k,batch] of mesh.faces.entries()) {
      const axis=(k%6)>>1,u=strides[(axis+1)%3],v=strides[(axis+2)%3];
      quads+=batch.length/3;
      for(let i=0;i<batch.length;i+=3){
        const flags=batch[i+1], face=(flags>>16)&7, m=(flags&255)|((flags>>>29)<<8);
        const code=(((flags>>8)&255)<<partShift)|(m+1);
        assert.equal(face,k%6);
        assert.equal(model.moving[code>>partShift],Math.floor(k/6));
        const w=batch[i+2]&65535, h=batch[i+2]>>>16;
        area+=w*h;
        for(let x=0;x<w;x++)for(let y=0;y<h;y++){
          const j=batch[i]+x*u+y*v;
          assert.equal(grid[j],code);
          if(groups && groups[j]){
            const value=(flags>>>23)&63;
            assert.equal(value,connectedPattern(groups,j,offsets[face]));
            patterns.add(value);
          }
          assert(!(cells[j]&(1<<face)), "duplicate face");
          cells[j]|=1<<face;
        }
      }
    }
    let count=0,shaped=0;
    if(mesh.details)for(let i=0;i<mesh.details.instances.length;i+=2){
      const j=mesh.details.instances[i];
      assert.equal(cells[j],0,"shaped cell also emitted a cube");
      assert.equal(model.shapes.at(j).primary,(grid[j]&matMask)-1);
      assert.equal(mesh.details.instances[i+1]>>>8,grid[j]>>partShift);
      cells[j]=64;
    }
    for(let j=0;j<grid.length;j++){
      if(!grid[j])continue;
      count++;
      if(model.shapes?.byCell[j]){assert.equal(cells[j],64);shaped++;continue}
      const moving=model.moving[grid[j]>>partShift];
      for(let f=0;f<6;f++){
        const k=j+strides[f>>1]*(f%2?-1:1),n=model.shapes?.byCell[k]?0:grid[k];
        const neighbor=scene.materials[(n&matMask)-1];
        const joined=(n&matMask)===(grid[j]&matMask) && neighbor?.surface==="glass" && neighbor.cullSame;
        const visible=!n || model.moving[n>>partShift]!==moving || (!joined && porous(neighbor));
        assert.equal(!!(cells[j]&(1<<f)),visible,"exposure mismatch");
      }
    }
    assert.equal(count,total);
    assert.equal(shaped,mesh.details?.count || 0);
    assert.equal(area,mesh.exposed);
    console.log(JSON.stringify({name:scene.name,tier,total,area,quads,shaped,triangles:mesh.details?.triangles,patterns:patterns.size,buildMs:+ms.toFixed(2)}));
  }
  const tier=scene.tiers.length;
  const hidden=model.build({tier,axis:-1,hidden:new Set([0])});
  assert.equal(hidden.byMaterial.reduce((a,b)=>a+b,0),scene.counts.at(-1)-hidden.totals[0]);
  const cut=Math.floor((scene.hi[1]+scene.lo[1])/2);
  model.build({tier,axis:1,cut,hidden:new Set()});
  for(let j=0;j<grid.length;j++)if(grid[j])assert(model.xyz(j)[1]<=cut);
}

async function main() {
  testConnections();
  testClock();
  const page=fs.readFileSync(process.argv[2],"utf8");
  const match=page.match(/<script type="application\/json" id="nh-data">([^<]+)<\/script>/);
  assert(match, "expected a structure-preview HTML file");
  for(const scene of JSON.parse(match[1]))await check(scene);
}
main().catch(e=>{console.error(e);process.exitCode=1});

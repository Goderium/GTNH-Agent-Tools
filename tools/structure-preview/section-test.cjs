// Nonvisual checks of layer counts, cell lookup and reversible projection on all axes.
// Accept the same offline page or fragment as check.cjs. Do not run scripts from the page.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=["compact.js","model.js","section.js"].map(f=>fs.readFileSync(path.join(__dirname,f),"utf8")).join("\n");
const {decode,sectionPlane,sectionProjection}=vm.runInThisContext(
  "(()=>{"+source+"\nreturn {decode,sectionPlane,sectionProjection};})()");

function verify(scene,model,state) {
  const {byMaterial}=model.build(state);
  const expected=byMaterial.reduce((sum,n)=>sum+n,0);
  const {lo,hi,materials}=scene;
  for(let a=0;a<3;a++){
    const totals=materials.map(()=>0);
    for(let level=lo[a];level<=hi[a];level++){
      const {u,v,at,counts,total,air}=sectionPlane(scene,model,a,level);
      assert.equal(at(lo[u]-1,lo[v]),0);
      assert.equal(at(hi[u],hi[v]+1),0);
      const observed=materials.map(()=>0);
      for(let j=lo[v];j<=hi[v];j++)for(let i=lo[u];i<=hi[u];i++){
        const code=at(i,j);
        if(!code)continue;
        const coords=[];
        coords[a]=level;coords[u]=i;coords[v]=j;
        const [x,y,z]=coords.map((n,k)=>n-model.origin[k]);
        const index=x+model.size[0]*(y+model.size[1]*z);
        assert.equal(code,model.grid[index]);
        observed[(code&model.matMask)-1]++;
      }
      assert.deepEqual(Array.from(counts),observed);
      assert.equal(observed.reduce((s,n)=>s+n,0),total+air);
      observed.forEach((n,i)=>{if(!materials[i].air)totals[i]+=n});
    }
    assert.deepEqual(totals,byMaterial);
    assert.equal(sectionPlane(scene,model,a,hi[a]+1).total,0);
    const {u,v}=sectionPlane(scene,model,a,lo[a]);
    // The midpoint of [-110,109] rounds to -0. Grid coordinates use canonical zero.
    for(const cell of [lo,hi,lo.map((x,i)=>Math.round((x+hi[i])/2) || 0)]){
      for(const view of ["full","detail"]){
        const slice={axis:"XYZ"[a],cell,center:cell,view};
        const {x,y,pick,step,shift}=sectionProjection(slice,lo,hi,301,407);
        assert.deepEqual(pick(x(cell[u]),y(cell[v])),cell);
        const next=pick(x(cell[u])+step,y(cell[v])-step);
        assert.equal(next[u],cell[u]+1);
        assert.equal(next[v],cell[v]+1);
        assert.equal(next[a],cell[a]);
        const moved=shift(37.5,-14.25);
        assert.deepEqual(moved.cell,cell);
        const shifted=sectionProjection(moved,lo,hi,301,407);
        assert(Math.abs(shifted.x(cell[u])-x(cell[u])-37.5)<1e-6);
        assert(Math.abs(shifted.y(cell[v])-y(cell[v])+14.25)<1e-6);
        assert.deepEqual(shifted.pick(x(cell[u])+37.5,y(cell[v])-14.25),cell);
        const reverse=shifted.shift(-37.5,14.25);
        assert(reverse.pan.every(n=>Math.abs(n)<1e-6));
        const edge=sectionProjection(shift(1e6,-1e6),lo,hi,301,407);
        assert(edge.x(lo[u])<=285.001 && edge.y(lo[v])>=15.999);
      }
    }
  }
  console.log(JSON.stringify({scene:scene.name,tier:state.tier,hidden:[...state.hidden],air:state.air,solid:expected}));
}

async function main() {
  const html=fs.readFileSync(process.argv[2],"utf8");
  const data=html.match(/<script type="application\/json" id="nh-data">([^<]+)<\/script>/);
  assert(data,"expected a structure-preview page or fragment");
  for(const scene of JSON.parse(data[1])){
    const model=await decode(scene);
    const tier=scene.tiers.length;
    for(let t=1;t<=tier;t++)verify(scene,model,{tier:t,hidden:new Set(),axis:-1,air:false});
    verify(scene,model,{tier,hidden:new Set([0]),axis:-1,air:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});

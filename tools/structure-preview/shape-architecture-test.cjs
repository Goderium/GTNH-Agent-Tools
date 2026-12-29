'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),cp=require('node:child_process');
const source=fs.readFileSync(path.join(__dirname,'shape-architecture.js'),'utf8');
const shapes=vm.runInThisContext(source+'\narchitectureShapes');
const warnings=[];
const ctx={material:(s,m)=>`${s}:${m}`,warn:s=>warnings.push(s)};
function decode(Shape,extra={},c=ctx){return shapes.decode({Shape,BaseName:'minecraft:stone',BaseData:2,...extra},'ArchitectureCraft:shape',c);}
function mesh(desc,n=null,assets=null){return shapes.resolve(desc,n,assets);}
function volume(triangles){let v=0;for(const t of triangles){const [x,y,z,a,b,c,d,e,f]=t;v+=x*(b*f-c*e)+y*(c*d-a*f)+z*(a*e-b*d);}return v/6;}
assert.equal(shapes.decode({},'minecraft:stone',ctx),null);
assert.equal(shapes.decode({id:'gcewing.shape',Shape:0},'minecraft:stone',ctx),null);
assert.equal(shapes.decode({id:'gcewing.shape',Shape:0},'legacy:347',ctx).shape,0);
assert.equal(shapes.decode({id:'gcewing.shape',Shape:0},347,ctx).shape,0);
assert.equal(shapes.decode({id:'different',Shape:0},'legacy:347',ctx),null);
const d=decode(0,{Name2:'minecraft:glass',Data2:0});
assert.equal(d.kind,'architecture');assert.equal(d.base,'minecraft:stone:2');assert.equal(d.secondary,'minecraft:glass:0');
assert.equal(d.boxes,undefined);assert.equal(d.triangles,undefined);assert.deepEqual(shapes.required(d),[]);
let r=mesh(d);assert(Math.abs(volume(r.triangles)-2048)<1e-7);assert(r.triangles.some(t=>t[9]==='minecraft:glass:0'));
for(let side=0;side<6;side++)for(let turn=0;turn<4;turn++){
 const o=mesh(decode(0,{side,turn}));assert(Math.abs(volume(o.triangles)-2048)<1e-7,`side=${side} turn=${turn}`);assert(o.triangles.every(t=>t.slice(0,9).every(v=>v>=0&&v<=16)));
}
const top=m=>m.triangles.filter(t=>t[9]==='minecraft:glass:0').flatMap(t=>[[t[0],t[1],t[2]],[t[3],t[4],t[5]],[t[6],t[7],t[8]]]);
let p=top(mesh(decode(0,{Name2:'minecraft:glass'})));assert(p.some(q=>q[1]===16&&q[2]===16));assert(!p.some(q=>q[1]===16&&q[2]===0));
p=top(mesh(decode(0,{turn:1,Name2:'minecraft:glass'})));assert(p.some(q=>q[1]===16&&q[0]===16));assert(!p.some(q=>q[1]===16&&q[0]===0));
for(const [id,expected] of [[1,4096/3],[2,8192/3],[3,1024],[4,4096/6],[5,3072],[6,4096*5/6]]){
 const got=volume(mesh(decode(id)).triangles); assert(Math.abs(got-expected)<1e-6,`shape=${id} volume=${got} expected=${expected}`);
}
for(let id=94;id<=111;id++)assert(mesh(decode(id)).triangles.length>0);
const valley=decode(5), slope=decode(0), adjacentValley=(x,y,z)=>x===0&&y===0&&z===1?valley:null;
const connectedRoof=mesh(slope,adjacentValley), blockedRoof=mesh({...slope,disconnected:1<<3},adjacentValley);
assert(connectedRoof.triangles.length>blockedRoof.triangles.length);
assert.equal(blockedRoof.triangles.length,mesh(slope).triangles.length);
for(const [shape,other,axis,bit] of [[1,3,[1,0,0],5],[2,5,[0,0,1],3],[4,3,[1,0,0],5],[6,5,[0,0,1],3]]){
 const local=decode(shape),n=decode(other),lookup=(x,y,z)=>[x,y,z].every((v,i)=>v===axis[i])?n:null;
 const isolated=mesh(local),joined=mesh(local,lookup),blocked=mesh({...local,disconnected:1<<bit},lookup);
 assert.notDeepEqual(joined.triangles,isolated.triangles,`shape ${shape} should respond to adjacent shape ${other}`);
 assert.deepEqual(blocked.triangles,isolated.triangles,`shape ${shape} should respect disabled connection`);
}
assert(mesh(decode(0,{offsetX:4})).outOfBounds);
assert.deepEqual(shapes.required(decode(90)),['slab']);
assert(warnings.some(x=>x.includes('JAR')));
const fake={version:1,models:{slab:[[-.5,-.5,-.5,.5,-.5,-.5,.5,.5,-.5,3]]}};
assert.equal(mesh(decode(90),null,fake).triangles[0][9],'minecraft:stone:2');
assert.equal(mesh(decode(90,{Name2:'minecraft:glass'}),null,fake).triangles[0][9],'minecraft:glass:0');
assert.equal(mesh(decode(90),null,{}).missingAssets,true);
assert.deepEqual(shapes.required(decode(30,{Name2:'minecraft:glass'})).sort(),['window_frame_end0','window_frame_end1','window_frame_side','window_glass','window_glass_edge'].sort());
assert.equal(decode(0,{side:6}).unsupported,true);
if(process.env.ARCHITECTURE_JAR){
 const script=`import sys,json\nsys.path.insert(0,sys.argv[1])\nfrom architecture_assets import load_architecture\nprint(json.dumps(load_architecture(sys.argv[2]),separators=(',',':')))\n`;
 const proc=cp.spawnSync('python',['-B','-X','utf8','-c',script,__dirname,process.env.ARCHITECTURE_JAR],{encoding:'utf8',maxBuffer:20000000});
 assert.equal(proc.status,0,proc.stderr); const assets=JSON.parse(proc.stdout);assert.equal(Object.keys(assets.models).length,111);
 for(const id of [7,8,9,10,15,18,21,33,61,70,77,90,91,92,93,113,114,115,116]){
  const desc=decode(id,{}, {...ctx,architecture:assets});const model=mesh(desc,null,assets);assert(!model.missingAssets,`missing ${id}`);assert(model.triangles.length>0,`empty ${id}`);assert(model.triangles.every(t=>t.slice(0,9).every(Number.isFinite)));
 }
 for(const id of [70,71,72,80,83,84,85,86,87]){
  const left=decode(id,{offsetX:-6}, {...ctx,architecture:assets});
  const right=decode(id,{offsetX:6}, {...ctx,architecture:assets});
  let calls=0;const a=mesh(left,()=>{calls++;return left;},assets),b=mesh(right,()=>{calls++;return right;},assets);
  assert.equal(calls,0,`shape ${id} should not inspect neighbours`);
  assert(!a.approximate&&!b.approximate);
  assert.equal(a.triangles.length,b.triangles.length);
  for(let i=0;i<a.triangles.length;i++)for(const v of [0,3,6]){
   assert(Math.abs(b.triangles[i][v]-a.triangles[i][v]-12)<1e-7,`shape ${id} offset`);
   assert.equal(b.triangles[i][v+1],a.triangles[i][v+1]);assert.equal(b.triangles[i][v+2],a.triangles[i][v+2]);
  }
  const rotated=mesh(decode(id,{turn:1,offsetX:6}, {...ctx,architecture:assets}),null,assets);
  const unshifted=mesh(decode(id,{turn:1}, {...ctx,architecture:assets}),null,assets);
  for(const v of [0,3,6])assert(Math.abs(rotated.triangles[0][v+2]-unshifted.triangles[0][v+2]+6)<1e-7);
 }
 const one=decode(30,{Name2:'minecraft:glass'}, {...ctx,architecture:assets});const isolated=mesh(one,null,assets);assert(!isolated.missingAssets);const neighbor=(x,y,z)=>x===1&&y===0&&z===0?one:null;const joined=mesh(one,neighbor,assets);assert(joined.triangles.length<isolated.triangles.length,`${joined.triangles.length} >= ${isolated.triangles.length}`);
 const disconnected=mesh({...one,disconnected:1<<5},neighbor,assets);assert.equal(disconnected.triangles.length,isolated.triangles.length);
 const oppositeDisabled={...one,disconnected:1<<4};
 assert.equal(mesh(one,(x,y,z)=>x===1&&y===0&&z===0?oppositeDisabled:null,assets).triangles.length,isolated.triangles.length);
 const queries=[];
 const square=(x,y,z)=>{queries.push([x,y,z]);return z===0 && x>=0&&x<=1&&y>=0&&y<=1&&(x||y)?one:null;};
 const squareMesh=mesh(one,square,assets);assert(queries.some(([x,y,z])=>x===1&&y===1&&z===0));
 assert.notDeepEqual(squareMesh.triangles,isolated.triangles);
 for(const id of [31,32]){const window=decode(id,{Name2:'minecraft:glass'}, {...ctx,architecture:assets});assert(shapes.required(window).every(n=>assets.models[n]));assert(!mesh(window,null,assets).missingAssets);}
 console.log('actual JAR:',Object.keys(assets.models).length,'models; window faces isolated/joined',isolated.triangles.length,joined.triangles.length);
}
console.log('shape-architecture synthetic tests passed');

// Independent execution of the local JAR's javap instructions. This compares
// vertex/material output rather than repeating the adapter's face table.
function roofReference(jar){
 const output=cp.spawnSync('javap',['-classpath',jar,'-c','-p','gcewing.architecture.client.render.RenderRoof'],{encoding:'utf8',maxBuffer:3000000});
 assert.equal(output.status,0,output.stderr);
 const methods=new Map();let method=null;
 for(const line of output.stdout.split(/\r?\n/)){
  const h=line.match(/^  (?:public|protected|private) (?:void|boolean) (\w+)\(/);
  if(h){method=[];methods.set(h[1],method);continue;}
  const v=line.match(/^\s*(\d+):\s+(\w+)(?:[ \t]+([^\r\n]*))?$/);
  if(v&&method)method.push([Number(v[1]),v[2],(v[3]||'').trim()]);
 }
 function trace(name,neighbours){
  const faces=[];let face=[],material='base';
  function flush(){if(face.length>=3){for(let i=1;i+1<face.length;i++)faces.push([...face[0],...face[i],...face[i+1],material]);}face=[];}
  function run(name,args=[]){
   const instructions=methods.get(name);assert(instructions,`missing method ${name}`);
   const indices=new Map(instructions.map((v,i)=>[v[0],i]));let ip=0,stack=[],local={};
   if(args.length===1)local[1]=args[0];else if(args.length===2){local[1]=args[0];local[3]=args[1];}
   while(ip<instructions.length){
    const [,op,arg]=instructions[ip++];
    if(op==='aload_0')stack.push('this');
    else if(/^dconst_[01]$/.test(op))stack.push(Number(op.at(-1)));
    else if(/^iconst_/.test(op))stack.push(op==='iconst_m1'?-1:Number(op.at(-1)));
    else if(op==='ldc2_w')stack.push(Number(arg.match(/\/\/ double ([\d.eE+-]+)d/)[1]));
    else if(op==='getfield'){assert.equal(stack.pop(),'this');assert(/renderBase|renderSecondary/.test(arg));stack.push(true);}
    else if(op==='istore_1')local[1]=stack.pop();
    else if(op==='iload_1')stack.push(local[1]);
    else if(/^dload_\d+$/.test(op))stack.push(local[Number(op.at(-1))]);
    else if(op==='dload'||op==='aload')stack.push(local[Number(arg)]);
    else if(op==='dstore'||op==='astore')local[Number(arg)]=stack.pop();
    else if(op==='dsub'){const b=stack.pop(),a=stack.pop();stack.push(a-b);}
    else if(op==='dadd'){const b=stack.pop(),a=stack.pop();stack.push(a+b);}
    else if(op==='dmul'){const b=stack.pop(),a=stack.pop();stack.push(a*b);}
    else if(op==='ddiv'){const b=stack.pop(),a=stack.pop();stack.push(a/b);}
    else if(op==='new')stack.push({});
    else if(op==='dup')stack.push(stack.at(-1));
    else if(op==='invokespecial'){stack.pop();stack.pop();stack.pop();stack.pop();}
    else if(op==='invokestatic'){assert(arg.includes('Math.sqrt'));stack.push(Math.sqrt(stack.pop()));}
    else if(op==='ifeq'||op==='ifne'){const value=stack.pop();if(op==='ifeq'?!value:!!value)ip=indices.get(Number(arg));}
    else if(op==='goto')ip=indices.get(Number(arg));
    else if(op==='return')return;
    else if(op==='invokevirtual'){
     const m=arg.match(/\/\/ Method (\w+):\(([^)]*)\)(\w)/);assert(m,`${name}: ${arg}`);
     const [,fn,sig]=m,argc=(sig.match(/L[^;]+;|[ZBCSIJFD]/g)||[]).length;
     const av=argc?stack.splice(-argc):[];assert.equal(stack.pop(),'this',`${name}.${fn}`);
     if(fn==='vertex')face.push(av.slice(0,3).map(x=>Math.round(x*16*1e8)/1e8));
     else if(fn==='beginTriangle'||fn==='beginQuad')face=[];
     else if(fn==='newTriangle'||fn==='newQuad')flush();
     else if(fn==='endFace')flush();
     else if(fn==='beginInnerFaces')material='secondary';
     else if(fn==='beginOuterFaces')material='base';
     else if(fn.startsWith('begin')&&(/(?:Face|Slope)$/.test(fn)))material=fn.endsWith('Slope')?'secondary':'base';
     else if(['ridgeAt','ridgeOrSlopeAt','valleyAt','valleyOrSlopeAt'].includes(fn)){
      const id=neighbours.get(av.join(','));
      const accepted={ridgeAt:[3,4],ridgeOrSlopeAt:[0,1,2,3,4],valleyAt:[5,6],valleyOrSlopeAt:[0,2,5,6]}[fn];
      stack.push(accepted.includes(id));
     }else run(fn,av);
    }else throw new Error(`unsupported bytecode ${name}: ${op} ${arg}`);
   }
  }
  run(name);return faces;
 }
 return trace;
}
function triangleKey(t){
 const v=[t.slice(0,3),t.slice(3,6),t.slice(6,9)];
 const rotations=[0,1,2].map(i=>[v[i],v[(i+1)%3],v[(i+2)%3]].flat().join(','));
 return t[9]+'|'+rotations.sort()[0];
}
function planeSignature(triangles){
 const planes=new Map();
 for(const t of triangles){const p=t.slice(0,3),q=t.slice(3,6),r=t.slice(6,9),u=q.map((v,i)=>v-p[i]),v=r.map((v,i)=>v-p[i]);
  let n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]],length=Math.hypot(...n);if(length<1e-8)continue;
  n=n.map(x=>x/length);const round=x=>Math.round(x*1e5)/1e5,key=[t[9],...n.map(round),round(n.reduce((s,x,i)=>s+x*p[i],0))].join('|');
  const value=planes.get(key)||[0,0,0,0],area=length/2;value[0]+=area;for(let i=0;i<3;i++)value[i+1]+=area*(p[i]+q[i]+r[i])/3;planes.set(key,value);
 }
 return [...planes].map(([k,v])=>[k,v.map(x=>Math.round(x*1e3)/1e3)]).sort((a,b)=>a[0].localeCompare(b[0]));
}
if(process.env.ARCHITECTURE_JAR){
 const native=roofReference(process.env.ARCHITECTURE_JAR),names=['renderSlope','renderOuterCorner','renderInnerCorner','renderRidge','renderSmartRidge','renderValley','renderSmartValley'];
 const directions=[[0,0,-1],[1,0,0],[0,0,1],[-1,0,0]],types=[null,0,1,2,3,4,5,6,112];let combinations=0;
 for(const shape of [0,1,2,3,4,5,6,112])for(let a=0;a<types.length**4;a++){
  let index=a;const neighbours=new Map();for(const dir of directions){const id=types[index%types.length];index=Math.floor(index/types.length);if(id!==null)neighbours.set(dir.join(','),id);}
  const callback=(...p)=>neighbours.has(p.join(','))?{kind:'architecture',shape:neighbours.get(p.join(',')),disconnected:0}:null;
  const actual=mesh(decode(shape,{Name2:'minecraft:glass'}),callback).triangles.map(t=>[...t.slice(0,9),t[9]==='minecraft:glass:0'?'secondary':'base']).map(triangleKey).sort();
  const expected=native(names[shape===112?0:shape],neighbours).map(triangleKey).sort();
  assert.deepEqual(actual,expected,`shape=${shape} neighbour combination ${a}`);combinations++;
 }
 for(const shape of [0,1,2,3,4,5,6,112])for(let mask=0;mask<16;mask++){
  const neighbours=new Map(directions.map((dir,i)=>[dir.join(','),shape===0&&i===2||shape===2||shape===5||shape===6?5:3]));
  const active=new Map([...neighbours].filter(([key])=>!(mask & (1<<directions.findIndex(v=>v.join(',')===key)))));
  const disabled=directions.reduce((bits,dir,i)=>bits|((mask>>i&1)<<(dir[0]===1?5:dir[0]===-1?4:dir[2]===1?3:2)),0);
  const callback=(...p)=>({kind:'architecture',shape:neighbours.get(p.join(',')),disconnected:0});
  const actual=mesh(decode(shape,{Name2:'minecraft:glass',Disconnected:disabled}),callback).triangles.map(t=>[...t.slice(0,9),t[9]==='minecraft:glass:0'?'secondary':'base']).map(triangleKey).sort();
  const expected=native(names[shape===112?0:shape],active).map(triangleKey).sort();
  assert.deepEqual(actual,expected,`shape=${shape} disabled mask ${mask}`);
 }
 const slopeMethods=['renderSlopeA1','renderSlopeA2','renderSlopeB1','renderSlopeB2','renderSlopeB3','renderSlopeC1','renderSlopeC2','renderSlopeC3','renderSlopeC4'];
 for(let shape=94;shape<=111;shape++){
  const actual=mesh(decode(shape,{Name2:'minecraft:glass'})).triangles.map(t=>[...t.slice(0,9),t[9]==='minecraft:glass:0'?'secondary':'base']);
  const expected=native(slopeMethods[(shape-94)%9],new Map());
  assert.deepEqual(planeSignature(actual),planeSignature(expected),`slope shape ${shape}`);
 }
 console.log('JAR bytecode face comparison:',combinations,'roof neighbour combinations; 128 disabled masks; 18 variable slopes');
}

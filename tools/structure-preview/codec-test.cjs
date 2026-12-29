// Node 22+ and Python 3.10+. Only synthetic inputs, no files written.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const {spawnSync}=require("node:child_process"),{gzipSync,gunzipSync}=require("node:zlib");
const code=["model.js","exchange.js","files.js"]
  .map(file=>fs.readFileSync(require("node:path").join(__dirname,file),"utf8")).join("\n");
const {decodeRuns,packStructure}=vm.runInThisContext(
  '(()=>{const el=()=>({textContent:"{}"});'+code+'\nreturn {decodeRuns,packStructure};})()');

function packPython(scene){
  const result=spawnSync(process.env.PYTHON || "python",["-B","-X","utf8","-c",
    "import json, sys, agent\ns=agent.pack(json.load(sys.stdin))\n"+
    "print(json.dumps([s, len(agent.render([s], True).encode())]))"],
    {cwd:__dirname,input:JSON.stringify(scene),encoding:"utf8"});
  if(result.error)throw result.error;
  if(result.status)throw Error(result.stderr);
  return JSON.parse(result.stdout);
}
const unpack=s=>gunzipSync(Buffer.from(s.runs,"base64"));
const zipped=raw=>gzipSync(raw).toString("base64");
const make=boxes=>({
  name:"Synthetic",materials:{a:{name:"Shell",color:"#125678"},b:{name:"Air",color:"#ffffff",air:true}},
  parts:[{name:"L"},{name:"R"}],tiers:["I","II"],boxes
});
async function roundtrip(scene,counts){
  const [cli,size]=packPython(scene),web=await packStructure(scene);
  assert(size<1000000);
  assert.deepEqual(cli.counts,counts);
  for(const field of ["counts","lo","hi","materialKeys"])assert.deepEqual(cli[field],web[field]);
  assert.deepEqual(unpack(cli),unpack(web)); // Deflate headers or compression levels may differ.
  const runs=await decodeRuns(cli);
  assert(runs instanceof Int32Array);
  return runs;
}
async function test(){
  const raw=make([[0,-1,0,1,1,2,"a",0,1],[0,-1,-2,1,1,2,"a",0,1],
    [0,0,-2,1,1,1,"a",0,1],[0,0,-1,1,1,1,"a",1,1],[0,0,0,1,1,1,"a",1,2],
    [0,0,1,1,1,1,"b",1,2]]);
  raw.controller=[0,-1,1];
  const rows=[[0,-1,-2,4,0,0,1],[0,0,-2,1,0,0,1],[0,0,-1,1,0,1,1],
    [0,0,0,1,0,1,2],[0,0,1,1,1,1,2]];
  const runs=await roundtrip(raw,[6,7]);
  assert.deepEqual([...runs],rows.flat());
  // Archive pages used sorted JSON. Also accept unsorted arrays from old fixtures.
  for(const old of [JSON.stringify(rows),JSON.stringify(rows.slice().reverse(),null,2)])
    assert.deepEqual(await decodeRuns({runs:zipped(old)}),runs);
  for(const bad of ["[[0]]","ZRN1","ZRN1xx"])await assert.rejects(()=>decodeRuns({runs:zipped(bad)}));
  const valid=await packStructure(raw),corrupt=unpack(valid);
  corrupt[4+3*rows.length]=255; // A huge gap must not wrap to a negative X in Int32Array.
  await assert.rejects(()=>decodeRuns({...valid,runs:zipped(corrupt)}),/越界/);
  const tall=make([[32767,-32768,0,1,1,32768,"a",0,1],[32767,-32768,-32768,1,1,32768,"a",0,1]]);
  assert.deepEqual([...await roundtrip(tall,[65536,65536])],[32767,-32768,-32768,65536,0,0,1]);
  const sparse=make([[0,0,0,1,1,1,"a",0,1],[259,259,259,1,1,1,"a",1,2]]);
  assert.deepEqual([...await roundtrip(sparse,[1,2])],[0,0,0,1,0,0,1,259,259,259,1,0,1,2]);
  const max=make([[0,0,0,1,1,1,"m254",254,255]]);
  max.parts=Array.from({length:255},(_,k)=>({name:"p"+k}));
  max.tiers=max.parts.map(p=>p.name);
  max.materials=Object.fromEntries(max.tiers.map((name,k)=>["m"+k,{name,color:"#abcdef"}]));
  assert.deepEqual([...await roundtrip(max,[...Array(254).fill(0),1])],[0,0,0,1,254,254,255]);
  const wide=make([0,254,255,256,2046,2046,254].map((m,z)=>[0,0,z,1,1,1,"m"+m,32,1]));
  wide.parts=max.parts.slice(0,33);
  wide.materials=Object.fromEntries(Array.from({length:2047},(_,i)=>["m"+i,{name:"M"+i,color:"#123456"}]));
  const expected=[0,254,255,256,2046,254].flatMap((m,i)=>[0,0,i===5?6:i,i===4?2:1,m,32,1]);
  assert.deepEqual([...await roundtrip(wide,[7,7])],expected);
  assert.equal(unpack(await packStructure(wide)).toString("ascii",0,4),"ZRN2");
  assert.equal(unpack(await packStructure(raw)).toString("ascii",0,4),"ZRN1");
  for(const [scene,reason] of [
    [{...wide,materials:{...wide.materials,a:raw.materials.a}},/2,047/],
    [make([[0,0,2,1,1,1,"a",1,2],[0,0,0,2,2,4,"a",0,1]]),/重叠/],
    [{...raw,controller:[0,0,0]},/控制器/],
    [make([[0,0,32767,1,1,2,"a",0,1]]),/坐标/],
    [make([[0,0,0,100,100,201,"a",0,1]]),/200 万格/],
    [make([[0,0,0,1,1,1,"a",0,1],[399,399,399,1,1,1,"b",0,1]]),/包围盒/]
  ]){
    assert.throws(()=>packPython(scene),reason);
    await assert.rejects(()=>packStructure(scene),reason);
  }
  const sheets=make(Array.from({length:128},(_,z)=>[-64,-32,2*z,128,64,1,"a",z%2,1]));
  const large=await roundtrip(sheets,[1048576,1048576]);
  assert.equal(large.length,7*1048576);
  for(let i=0;i<1048576;i++){
    const j=i*7;
    assert(large[j]===(i>>13)-64 && large[j+1]===((i>>7)&63)-32 && large[j+2]===2*(i&127));
    assert(large[j+3]===1 && large[j+4]===0 && large[j+5]===(i&1) && large[j+6]===1);
  }
  console.log("Python/browser codec, legacy pages, bounds, overlap and 1,048,576 runs passed.");
}
test().catch(e=>{console.error(e);process.exitCode=1});

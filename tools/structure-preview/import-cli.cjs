// Node entry for agent.py. Only the adjacent, trusted library sources are compiled.
// Filenames, Java shape strings, NBT payloads and options are always data.
"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
function createReaders(){
  const source=file=>fs.readFileSync(path.join(__dirname,file),"utf8");
  const modules=["import-materials.js","shape-forge.js","shape-little.js","shape-architecture.js",
    "import-shapes.js","import-nbt.js","import-gt.js"].map(source).join("\n");
  const library=source("import-source.js").replace("/* IMPORT ADAPTERS */",()=>modules);
  return vm.runInThisContext('(()=>{"use strict";\n'+library+'\nreturn createStructureReaders();})()',
    {filename:"structure-readers.js"});
}
async function main(){
  const readers=createReaders();
  const request=JSON.parse(fs.readFileSync(0,"utf8"));
  if(request.tilesOnly)return readers.tiles();
  if(request.resources){
    readers.attach(request.resources,request.architecture);
    const {architecture,importNotes}=request.resources;
    return {architecture,importNotes};
  }
  const entries=request.inputs.map(filename=>{
    if(fs.statSync(filename).size>readers.maxInput)throw Error("单个输入超过 128 MiB");
    return {name:path.basename(filename),bytes:fs.readFileSync(filename)};
  });
  return readers.read(entries,{...request.options,cli:true});
}
module.exports=createReaders;
if(require.main===module)main().then(doc=>process.stdout.write(JSON.stringify(doc)))
  .catch(e=>{console.error(e.message);process.exitCode=1});

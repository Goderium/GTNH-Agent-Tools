// Workers use trusted functions from this bundle only. File contents and settings
// travel by structured clone, never as code. A restricted file:// host can use the
// same decoder on the main thread if creating a worker is not allowed.
async function prepareInWorker(files,settings,signal){
  if(typeof Worker!=="function")return prepareLocal(files,settings);
  const code=[
    '"use strict";',createStructureReaders,ensure,checkCamera,pngWidth,checkImages,
    validateMotion,withBinding,encodeRuns,packStructure,prepareLocal,
    "const isTriple="+isTriple+",directions="+JSON.stringify(directions)+";",
    "let adapters;const el=()=>({textContent:adapters});",
    "self.onmessage=async({data})=>{adapters=data.adapters;try{",
    "postMessage({result:await prepareLocal(data.files,data.settings)})",
    "}catch(e){postMessage({failure:e.message||String(e),arrays:e.arrays})}};"
  ].join("\n");
  let worker;
  try{
    const url=URL.createObjectURL(new Blob([code],{type:"text/javascript"}));
    try{worker=new Worker(url)}finally{URL.revokeObjectURL(url)}
  }catch{return prepareLocal(files,settings)}
  let abort;
  try{
    return await new Promise((resolve,reject)=>{
      abort=()=>reject(Error("已取消导入"));
      if(signal.aborted)return abort();
      signal.addEventListener("abort",abort,{once:true});
      worker.onerror=e=>{
        e.preventDefault();
        worker.terminate();
        // CSP may reject a local Blob worker asynchronously.
        if(!e.message)resolve(prepareLocal(files,settings));
        else reject(Error("本地读取进程失败，"+e.message));
      };
      worker.onmessage=({data})=>{
        if(data.failure)reject(Object.assign(Error(data.failure),{arrays:data.arrays}));
        else resolve(data.result);
      };
      worker.postMessage({files,settings,adapters:el("adapters").textContent});
    });
  }finally{signal.removeEventListener("abort",abort);worker.terminate()}
}

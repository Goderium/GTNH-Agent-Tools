// The file reader and packer also run in an isolated worker on the offline page.
// The preview process only receives a validated scene, or a view to apply atomically.
async function prepareLocal(files,settings){
  const reader=createStructureReaders();
  ensure(files.length>=1 && files.length<=2,"请选择一份结构，或一起选择 STAR 和 STRG");
  for(const file of files)ensure(file.size>0 && file.size<=reader.maxInput,"文件为空或超过 128 MiB");
  const entries=await Promise.all(files.map(async file=>({name:file.name,bytes:new Uint8Array(await file.arrayBuffer())})));
  const doc=await reader.read(entries,settings.options);
  ensure(doc && typeof doc==="object","请选择结构、工程、投影或视图");
  if(["gtnh-preview-view","voxel-section"].includes(doc.format)){
    ensure(!settings.previous,"旧稿应为一份结构或工程");
    return {view:doc};
  }
  const project=doc.format==="gtnh-preview-project";
  ensure(!project || doc.version===1 && doc.view?.format==="gtnh-preview-view","工程版本不支持或缺少视图");
  const view=project?doc.view:null,raw=project?doc.structure:doc;
  ensure(raw && typeof raw==="object","没有结构数据");
  if(!raw.sourceSha256 && globalThis.crypto?.subtle){
    let bytes=entries[0].bytes;
    if(entries.length===2){
      const [a,b]=entries.slice().sort((u,v)=>Number(/star_rings/i.test(u.name))-Number(/star_rings/i.test(v.name)));
      bytes=new Uint8Array(a.bytes.length+b.bytes.length);
      bytes.set(a.bytes);bytes.set(b.bytes,a.bytes.length);
    }
    const digest=await crypto.subtle.digest("SHA-256",bytes);
    raw.sourceSha256=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,"0")).join("");
  }
  const packed=await packStructure(raw,view || (settings.previous?{machine:settings.machine}:undefined));
  if(view)packed.initialPreview=view;
  return {packed,view};
}

function installImport(){
  const picker=el("file"),source=el("source"),panel=el("import-options"),array=el("array");
  const tiles=JSON.parse(el("tiles").textContent),architecture=el("architecture")?.textContent || "";
  let previous=false,lastFiles=null,lastPrevious=false,lastPaste=false,job=null;
  function toggle(open){
    panel.hidden=!open;
    el("paste").setAttribute("aria-expanded",String(open));
  }
  function pending(active){
    el("import-status").hidden=!active;
    for(const key of ["import","add-old","read-source","reread"])el(key).disabled=active;
  }
  function stop(){
    if(!job)return;
    const prev=job;job=null;prev.abort();pending(false);
  }
  function options(){
    const text=el("offset").value.trim();
    const offset=text?text.split(/[\s,，]+/).map(Number):undefined;
    return {array:array.value || undefined,order:el("order").value || undefined,
            front:el("front").value,offset,nibbles:el("nibbles").value,tiles,architecture};
  }
  function resetChoices(){
    array.replaceChildren();
    el("array-wrap").hidden=true;
  }
  async function ingest(files,asOld=false,retry=false,paste=false){
    if(!files.length || loading || exporting || reviewing || !scene)return;
    stop();stopTrial();
    if(!retry)resetChoices();
    lastFiles=files;lastPrevious=asOld;lastPaste=paste;
    el("reread").hidden=false;
    el("selected-source").textContent=files.map(f=>f.name).join(" + ");
    const ticket=version,controller=job=new AbortController();
    const current=()=>controller===job && version===ticket && !exporting && !reviewing;
    el("error").hidden=true;
    pending(true);
    el("import-progress").textContent="正在读取 "+el("selected-source").textContent+"…";
    try{
      const settings={previous:asOld,machine:scene.machine,options:options()};
      const result=typeof prepareInWorker==="function"?
        await prepareInWorker(files,settings,controller.signal):await prepareLocal(files,settings);
      if(!current())return;
      const {packed:s,view}=result;
      pending(false);
      if(!s){
        const candidate=withBinding(scene,view);
        await load(scenes.indexOf(scene),null,{candidate,view,base:state,keepComparison:true});
      }else if(asOld){
        const maps=await readSurfaces(s);
        if(!current())return;
        const i=scenes.push(s)-1;
        el("machine").add(sceneOption(s,i));
        versionPicker();await compareWith(i,maps);save();
      }else{
        const lock=el("lock").checked && !view;
        const previousIndex=scenes.indexOf(scene);
        await load(scenes.length,null,{candidate:s,view:lock?currentView():view,locked:lock || undefined});
        if(scene===s && lock)await compareWith(previousIndex);
      }
      if(job===controller && el("error").hidden)toggle(false);
    }catch(e){
      if(!current())return;
      if(e.arrays){
        array.replaceChildren(...e.arrays.map(name=>new Option(name,name)));
        el("array-wrap").hidden=false;
        toggle(true);array.focus();
      }
      error(e);
    }finally{
      if(job===controller){job=null;pending(false)}
    }
  }
  function pick(asOld){previous=asOld;picker.value="";picker.click()}
  el("import").onclick=()=>pick(false);
  el("add-old").onclick=()=>pick(true);
  picker.onchange=()=>{
    const files=Array.from(picker.files);
    picker.value="";
    ingest(files,previous);
    previous=false;
  };
  el("paste").onclick=()=>{toggle(panel.hidden);if(!panel.hidden)source.focus()};
  el("import-cancel").onclick=()=>{stop();notice("已取消导入，保留当前场景")};
  el("reread").onclick=()=>{if(lastFiles)ingest(lastFiles,lastPrevious,true,lastPaste)};
  source.oninput=resetChoices;
  el("read-source").onclick=()=>{
    if(!source.value.trim()){error(Error("请先粘贴数组或 JSON"));source.focus();return}
    ingest([new File([source.value],"粘贴结构.txt",{type:"text/plain"})],false,lastPaste,true);
  };
  source.onkeydown=e=>{
    if(e.key==="Enter" && (e.ctrlKey || e.metaKey)){e.preventDefault();el("read-source").click()}
  };
  root.addEventListener("dragover",e=>{
    if(!Array.from(e.dataTransfer.types).includes("Files"))return;
    e.preventDefault();
    e.dataTransfer.dropEffect="copy";root.classList.add("drag-file");
  });
  root.addEventListener("dragleave",e=>{if(!root.contains(e.relatedTarget))root.classList.remove("drag-file")});
  root.addEventListener("drop",e=>{
    root.classList.remove("drag-file");
    if(!e.dataTransfer.files.length)return;
    e.preventDefault();ingest(Array.from(e.dataTransfer.files));
  });
}

import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {translateMui} from "../mui-language.mjs";

const lang="IKey.lang",raw="StatCollector.translateToLocal",formatted=raw+"Formatted";
function check(call,pattern,args,expected) {
  const diagnostics=[];
  const text=translateMui(call,["label",...args],{label:pattern},String,item=>diagnostics.push(item));
  assert.equal(text,expected);
  assert.deepEqual(diagnostics.map(d=>[d.code,d.key,d.call]),
    expected.startsWith("Format error: ")?[["format-error","label",call]]:[]);
}

test("literal percent and formatted translations in both languages",()=>{
  for(const label of ["容量上限 (%)","Capacity limit (%)"]) {
    check(raw,label,[],label);
    for(const call of [lang,formatted,"I18n.format"])check(call,label,[],"Format error: "+label);
  }
  check(raw,"%% %s %d",[],"%% %s %s");
  check(lang,"%%",[],"%");
  check(lang,"100%",[],"Format error: 100%");
  check(lang,"a\\nb",[],"a\nb");
});

test("Minecraft normalizes numeric placeholders before Java argument selection",()=>{
  check(lang,"%s %2$d",[],"null null");
  check(formatted,"%d",[],"Format error: %s");
  check(lang,"%s",[()=>[]],"Format error: %s");
  check(lang,"%2$d %s %<s %s %%",[()=>["A",7]],"7 A A 7 %");
  check(formatted,"%2$.2f %1$s",[["A","B"]],"B A");
  check(lang,"%2$s",["A"],"Format error: %2$s");
  check(lang,"%0$s",[3],"Format error: %0$s");
  check(lang,"%s %d",["%s","N/A"],"%s N/A");
  const warnings=[];
  assert.equal(translateMui(lang,["hex",255],{hex:"%02x"},String,d=>warnings.push(d)),"%02x");
  assert.equal(warnings[0].code,"format-unsupported");
});

test("CLI distinguishes overrides from wrong domains and reports the winning archive",t=>{
  const cwd=mkdtempSync(path.join(tmpdir(),"mui-diagnostics-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const file=name=>path.join(cwd,name);
  const save=(name,data)=>writeFileSync(file(name),data);
  const read=name=>JSON.parse(readFileSync(file(name+".report.json"),"utf8"));
  const asset="assets/example/textures/icons/Panel.png";
  mkdirSync(path.dirname(file(asset)),{recursive:true});
  // Synthetic 1x1 PNG in two archives to test resource priority.
  save(asset,Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64"));
  execFileSync("jar",["cf","pack.jar",asset],{cwd,windowsHide:true});
  save("later.zip",readFileSync(file("pack.jar")));
  save("Names.java",'class Names { static final String MODID = Tags.ID; } class Tags { static final String ID = "ExampleMod"; }');
  save("Panel.java",`import static fixture.Names.MODID;
    class Panel {
      static ModularPanel create() {
        return new ModularPanel("panel").size(16,16)
          .background(UITexture.fullImage(MODID, "icons/Panel"))
          .tooltipBuilder(t -> {
            t.addLine(IKey.lang("limit"));
            t.addLine(IKey.dynamic(() -> StatCollector.translateToLocal("limit")));
            t.addLine(IKey.lang("count", () -> new Object[] { "A", 7 }));
          });
      }
    }`);
  save("test.lang","limit=容量上限 (%)\ncount=%2$d %s %%\n");
  const jobs=["override","qualified","wrong","unknown"].map(name=>{
    const bindings=name==="wrong"?{}:{[name==="qualified"?"Names.MODID":"MODID"]:"example"};
    const sources=name==="unknown"?[]:["Names.java"];
    save(name+".json",JSON.stringify({source:"mui2",java:{file:"Panel.java",method:"create",sources},
      state:{bindings},files:{resources:["pack.jar","later.zip"],language:["test.lang"]}}));
    return {request:name+".json",out:name+".png",report:name+".report.json"};
  });
  save("batch.json",JSON.stringify({jobs}));
  const cli=fileURLToPath(new URL("../agent.mjs",import.meta.url));
  const run=spawnSync(process.execPath,[cli,"--batch","batch.json"],{cwd,encoding:"utf8",windowsHide:true});
  assert.equal(run.status,1,run.stderr);
  const result=JSON.parse(run.stdout);
  assert.deepEqual(result.jobs.map(j=>j.exitCode),[0,0,1,0],run.stdout);
  assert.deepEqual(result.jobs.map(({request,out,report})=>({request,out,report})),jobs);
  assert.ok(result.jobs[2].diagnostics.some(d=>d.code==="missing-texture"));
  for(const name of ["override","qualified","unknown"]) {
    const {diagnostics,textures,widgets}=read(name);
    const warning=diagnostics.find(d=>d.constant==="Names.MODID");
    assert.equal(warning.code,name==="unknown"?"binding-unverified":"binding-conflict");
    assert.equal(warning.sourceValue,name==="unknown"?undefined:"ExampleMod");
    assert.equal(warning.value,"example");
    assert.equal(textures[0].matchedPath,asset);
    assert.equal(textures[0].archive,"later.zip");
    assert.equal(textures[0].archiveIndex,1);
    assert.equal(read(name).pngPath,name+".png");
    assert.ok(!JSON.stringify(read(name)).includes(JSON.stringify(cwd).slice(1,-1)));
    assert.deepEqual(widgets[0].tooltip,["Format error: 容量上限 (%)","容量上限 (%)","7 A %"]);
    assert.equal(diagnostics.filter(d=>d.code==="format-error" && d.key==="limit").length,1);
  }
  const {textures,diagnostics}=read("wrong");
  assert.equal(textures[0].domain,"ExampleMod");
  assert.equal(textures[0].archive,null);
  assert.equal(textures[0].matchedPath,null);
  assert.ok(diagnostics.some(d=>d.code==="missing-texture" && d.path===asset.replace("example","ExampleMod")));
  assert.notDeepEqual(readFileSync(file("wrong.png")),readFileSync(file("override.png")));
});

test("reports omit source, language, output and failure paths",t=>{
  const cwd=mkdtempSync(path.join(tmpdir(),"tooltip-reports-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const file=name=>path.join(cwd,name);
  const lang="resources/assets/demo/lang";
  mkdirSync(file(lang),{recursive:true});
  mkdirSync(file("java"));
  writeFileSync(file("java/Block.java"),'class Block { void addInformation(List<String> tooltip) { tooltip.add("Example"); } }');
  writeFileSync(file(lang+"/en_US.lang"),"demo.title=Demo block\n");
  writeFileSync(file("block.json"),JSON.stringify({source:"java",java:{file:"java/Block.java",method:"addInformation"},
    item:{nameKey:"demo.title"}}));
  writeFileSync(file("missing.json"),JSON.stringify({source:"bridge",capture:file("missing-capture.json")}));
  const jobs=[{request:"block.json",out:"block.png",report:"block.report.json"},{request:"missing.json",out:"missing.png"}];
  writeFileSync(file("batch.json"),JSON.stringify({jobs}));
  const cli=fileURLToPath(new URL("../agent.mjs",import.meta.url));
  const run=spawnSync(process.execPath,[cli,"--batch","batch.json","--report","batch.report.json"],{cwd,encoding:"utf8",windowsHide:true});
  assert.equal(run.status,1,run.stderr);
  const batch=readFileSync(file("batch.report.json"),"utf8");
  assert.equal(batch,run.stdout);
  assert.deepEqual(JSON.parse(batch).jobs.map(job=>job.exitCode),[0,1],run.stderr);
  assert.match(run.stderr,/missing-capture/);
  const report=readFileSync(file("block.report.json"),"utf8");
  assert.deepEqual(JSON.parse(report).extraction.languageFiles,["en_US.lang"]);
  assert.match(report,/Demo block/);
  for(const output of [batch,report])assert.ok(!output.includes(path.basename(cwd)));
});

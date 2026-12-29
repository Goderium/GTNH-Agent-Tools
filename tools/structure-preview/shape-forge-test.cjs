// Node 22+. Synthetic savedMultipart NBT, no game classes or textures required.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const forge=Function(fs.readFileSync(path.join(__dirname,"shape-forge.js"),"utf8")+"\nreturn forgeShapes")();
const material=(name,meta)=>name+"@"+meta;
const ctx={material,warn:message=>assert.fail(message)};
const part=(id,size,code,material="minecraft:stone")=>({id:"mcr_"+id,shape:16*size+code,material});
const decode=(parts,context=ctx)=>forge.decode({id:"savedMultipart",x:-5,y:10,z:3,parts},"ForgeMultipart:block",context);
const coords=b=>b.slice(0,6);
const volume=boxes=>boxes.reduce((n,b)=>n+(b[3]-b[0])*(b[4]-b[1])*(b[5]-b[2]),0);
function verify(boxes){
  assert(boxes.length>0);
  for(let i=0;i<boxes.length;i++){
    const a=boxes[i];
    assert.equal(a.length,7);
    for(let k=0;k<3;k++)assert(a[k]>=0 && a[k]<a[k+3] && a[k+3]<=16);
    for(let j=0;j<i;j++){
      const b=boxes[j];
      assert([0,1,2].some(k=>a[k]>=b[k+3] || b[k]>=a[k+3]),"overlap "+JSON.stringify(boxes));
    }
  }
}

// Each +/- means a strip against the low/high side of an axis; * means full.
// Literal XYZ positions match PartMap, independent of the decoder's bit unpacking.
const locations={
  face:["*-*","*+*","**-","**+","-**","+**"],
  cnr:["---","-+-","--+","-++","+--","++-","+-+","+++"],
  edge:["-*-","-*+","+*-","+*+","--*","+-*","-+*","++*","*--","*+-","*-+","*++"],
  post:["=*=","==*","*=="]
};
locations.hllw=locations.face;
const cases=[];
for(const [kind,slots] of Object.entries(locations)){
  for(let slot=0;slot<slots.length;slot++)for(let size=1;size<=7;size++){
    if(kind==="post" && size%2)continue;
    const entry=part(kind,size,slot);
    cases.push(entry);
    const {boxes,triangles}=decode([entry]),chars=slots[slot].split("");
    verify(boxes);
    assert.deepEqual(triangles,[]);
    const low=chars.map(c=>c==="+"?16-2*size:c==="="?8-size:0);
    const high=chars.map(c=>c==="-"?2*size:c==="="?8+size:16);
    if(kind==="hllw"){
      assert.equal(boxes.length,4);
      assert.equal(volume(boxes),192*2*size);
      for(const box of boxes){
        assert(chars.some((c,k)=>c==="*" && (box[k+3]<=4 || box[k]>=12)));
        for(let k=0;k<3;k++)assert(box[k]>=low[k] && box[k+3]<=high[k]);
      }
    }else assert.deepEqual(boxes,[[...low,...high,"minecraft:stone@0"]]);
  }
}
assert.equal(cases.length,233);
let pairs=0;
for(let i=0;i<cases.length;i++)for(let j=0;j<i;j++){
  const a=cases[i],b=cases[j];
  if((a.id===b.id || ["mcr_face","mcr_hllw"].includes(a.id) && ["mcr_face","mcr_hllw"].includes(b.id))
      && (a.shape&15)===(b.shape&15))continue;
  const {boxes}=decode([a,b]);
  verify(boxes);
  assert.deepEqual(boxes,decode([b,a]).boxes);
  pairs++;
}

const sample=[part("hllw",1,0,"minecraft:stained_glass_5"),part("post",2,0,"minecraft:iron_block"),
  part("face",1,1,"minecraft:wool_14"),part("cnr",2,7,"minecraft:gold_block"),part("edge",1,3,"minecraft:stonebrick_2")];
const saved=structuredClone(sample),sampleBoxes=decode(sample).boxes;
assert.deepEqual(sample,saved);
assert.deepEqual(sampleBoxes,decode(sample.slice().reverse()).boxes);
verify(sampleBoxes);
assert.equal(sampleBoxes.length,8);
assert.equal(volume(sampleBoxes),1192);
const byKey=key=>coords(sampleBoxes.find(b=>b[6]==="minecraft:"+key));
assert.deepEqual(byKey("iron_block@0"),[6,0,6,10,14,10]);
assert.deepEqual(byKey("gold_block@0"),[12,12,12,16,14,16]);
assert.deepEqual(byKey("stonebrick@2"),[14,2,14,16,12,16]);
assert.deepEqual(byKey("wool@14"),[0,14,0,16,16,16]);
assert.equal(sampleBoxes.filter(b=>b[6]==="minecraft:stained_glass@5").length,4);

// Three crossing posts share one centre. Two end covers also trim a split post.
const cross=[0,1,2].map(axis=>part("post",2,axis));
const crossed=decode(cross).boxes;
assert.equal(crossed.length,5);
assert.equal(volume(crossed),640);
assert.deepEqual(coords(crossed[0]),[6,0,6,10,16,10]);
const cap=decode([...cross,part("face",1,2),part("face",1,3)]).boxes;
verify(cap);
assert.equal(volume(cap),640+2*(512-32));
assert.deepEqual(cap.slice(3,5).map(coords),[[6,6,2,10,10,6],[6,6,10,10,10,14]]);
const thick=decode([part("post",2,0),part("post",4,1)]).boxes;
assert.deepEqual(thick.map(coords),[[4,4,0,12,12,16],[6,0,6,10,4,10],[6,12,6,10,16,10]]);

// Transparency takes priority over cover thickness. A thin corner takes the
// whole end of a thicker incident edge. Equal edges prefer the higher slot.
const custom={...ctx,isTransparent:key=>key==="sample:clear@0"};
const glass=decode([part("face",4,0,"sample:clear"),part("face",1,2)],custom).boxes;
assert.deepEqual(glass.map(coords),[[0,0,0,16,16,2],[0,0,2,16,8,16]]);
assert.deepEqual(decode([part("cnr",1,0),part("edge",3,0)]).boxes.map(coords),
  [[0,0,0,2,2,2],[0,2,0,6,16,6]]);
assert.deepEqual(decode([part("edge",1,0),part("edge",1,4)]).boxes.map(coords),
  [[0,0,0,2,2,16],[0,2,0,2,16,2]]);
assert.deepEqual(decode([part("cnr",5,0),part("cnr",5,1)]).boxes.map(coords),
  [[0,6,0,10,16,10],[0,0,0,10,6,10]]);

const warnings=[],report={material,warn:s=>warnings.push(s)};
assert.equal(forge.decode({parts:sample},"example:unrelated",ctx),null);
assert.deepEqual(forge.decode({id:"savedMultipart",parts:sample},"unknown:block",ctx).boxes,sampleBoxes);
assert.deepEqual(forge.decode({parts:sample},"forgemultipart:block",ctx).boxes,sampleBoxes);
assert.deepEqual(forge.decode(null,"ForgeMultipart:block",report).boxes,[]);
const broken=decode([null,{id:"foreign"},part("face",0,0),part("edge",1,12),part("post",3,1),
  part("cnr",1,8),{id:"mcr_face",shape:"16"},part("face",1,0,"minecraft:wool_15"),part("hllw",1,0),
  {id:"mcr_cnr",shape:23}],report);
assert.equal(warnings.length,10);
assert.deepEqual(broken.boxes.map(b=>b[6]),["minecraft:wool@15","forgemicroblock:missing@0"]);
assert.equal(decode([part("face",1,0,"example:block_245")]).boxes[0][6],"example:block_245@0");
console.log("ForgeMultipart:",cases.length,"shapes,",pairs,"pairs, cap/hollow/edge/post clipping, materials and invalid NBT passed.");

"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"import-materials.js"),"utf8");
const {legacy,modern}=vm.runInNewContext(source+"\nblueprintMaterials");
const tiles=new Set(), keys=new Set();
for (let id=0;id<=4095;id++) for (let m=0;m<16;m++) {
  const value=legacy(id,m);
  if (!id) { assert.equal(value,null); continue; }
  assert.equal(value.legacyId,id);
  assert.equal(value.meta,m);
  assert.match(value.color,/^#[\da-f]{6}$/i);
  assert.ok(value.name && !keys.has(value.key));
  keys.add(value.key);
  if (id<=252 || id===255) assert.match(value.block,/^minecraft:/);
  else assert.equal(value.block,"legacy:"+id);
  const tile=value.vanillaTile;
  if (!tile) continue;
  if (typeof tile==="string") tiles.add(tile);
  else {
    assert.ok(tile.default);
    for (const [face,name] of Object.entries(tile)) {
      assert.match(face,/^(default|up|down|north|south|east|west)$/);
      tiles.add(name);
    }
  }
}
for (const tile of tiles) assert.match(tile,/^[a-z0-9_]+$/);
for (const id of ["air","minecraft:cave_air","void_air"]) {
  assert.equal(modern(id),null);
  assert.equal(legacy(300,0,id),null);
}
assert.ok(modern("other:air"));
assert.ok(modern("minecraft:structure_void"));
assert.throws(()=>legacy(4096,0));
assert.throws(()=>legacy(1,16));
for (const [id,m,key] of [
  [1,3,"diorite"],[2,0,"grass_block"],[5,5,"dark_oak_planks"],[17,5,"spruce_log"],
  [20,0,"glass"],[35,14,"red_wool"],[44,13,"stone_brick_slab"],[67,0,"cobblestone_stairs"],
  [95,8,"light_gray_stained_glass"],[98,1,"mossy_stone_bricks"],[155,4,"quartz_pillar"],
  [159,9,"cyan_terracotta"],[160,11,"blue_stained_glass_pane"],[162,1,"dark_oak_log"],
  [171,6,"pink_carpet"],[215,0,"red_nether_bricks"],[219,0,"white_shulker_box"],
  [250,0,"black_glazed_terracotta"],[251,14,"red_concrete"],[252,15,"black_concrete_powder"]
]) {
  const old=legacy(id,m), current=modern(key);
  assert.equal(old.canonicalBlock,current.block);
  assert.equal(old.color,current.color);
  assert.equal(old.name,current.name);
  assert.ok(!old.name.includes(":"),key);
}
assert.equal(legacy(17,5).vanillaTile.east,"log_spruce_top");
assert.equal(modern("oak_log",{axis:"z"}).vanillaTile.north,"log_oak_top");
assert.equal(legacy(155,4).vanillaTile.south,"quartz_block_lines_top");
assert.equal(legacy(95,8).vanillaTile,"glass_silver");
assert.equal(legacy(5,5).vanillaTile,"planks_big_oak");
assert.equal(legacy(251,5).vanillaTile,undefined);
assert.equal(legacy(124,0).vanillaTile,"redstone_lamp_on");
assert.equal(legacy(17,5).flatState,"minecraft:spruce_log[axis=x]");
assert.equal(legacy(155,3).flatState,"minecraft:quartz_pillar[axis=x]");
assert.equal(legacy(95,8).flatState,"minecraft:light_gray_stained_glass");
assert.equal(legacy(67,0).flatState,undefined); // Direction cannot be discarded.
assert.equal(legacy(20,1).flatState,undefined); // Unexpected metadata is not an ordinary glass cell.
assert.equal(legacy(300,0,"other:glass").flatState,undefined);
assert.equal(modern("stained_glass",{color:"silver"}).vanillaTile,"glass_silver");
assert.equal(modern("wool",{color:"red"}).canonicalBlock,"minecraft:red_wool");
assert.equal(modern("log",{variant:"spruce",axis:"x"}).vanillaTile.east,"log_spruce_top");
assert.equal(modern("planks",{variant:"birch"}).vanillaTile,"planks_birch");
assert.equal(modern("stonebrick",{variant:"mossy_stonebrick"}).canonicalBlock,"minecraft:mossy_stone_bricks");
assert.equal(modern("quartz_block",{variant:"lines_z"}).vanillaTile.north,"quartz_block_lines_top");
assert.equal(modern("custom:stained_glass",{color:"red"}).surface,undefined);
for (const mat of [legacy(20),legacy(95,8),modern("glass_pane"),modern("red_stained_glass")]) {
  assert.equal(mat.surface,"glass");
  assert.equal(mat.cullSame,true);
  assert.ok(mat.opacity>0 && mat.opacity<1);
}
const props={waterlogged:"false",facing:"north"};
const stair=modern("minecraft:spruce_stairs",props);
assert.equal(stair.key,"minecraft:spruce_stairs[facing=north,waterlogged=false]");
assert.equal(stair.key,modern("spruce_stairs",{facing:"north",waterlogged:"false"}).key);
props.facing="south";
assert.equal(stair.properties.facing,"north");
assert.notEqual(stair.key,modern("spruce_stairs",props).key);
assert.notEqual(modern("water",{level:"0"}).key,modern("water",{level:"3"}).key);
assert.equal(legacy(300,4,"minecraft:stained_glass").vanillaTile,"glass_yellow");
const mod=legacy(20,4,"mod:glass");
assert.equal(mod.block,"mod:glass");
assert.equal(mod.vanillaTile,undefined);
assert.notEqual(mod.key,legacy(300,4,"mod:glass").key);
assert.equal(mod.color,legacy(20,4,"mod:glass").color);
assert.notEqual(modern("abc:stone").color,modern("xyz:stone").color);
assert.equal(modern("abc:stone").name,"abc:stone");
assert.match(legacy(4095,12).name,/4095:12/);
console.log(JSON.stringify({legacyKeys:keys.size,tiles:tiles.size,
  ...(process.argv.includes("--tiles")?{names:[...tiles].sort()}:{})}));

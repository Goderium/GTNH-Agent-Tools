// Whole-cell approximations. Texture keys refer only to static 1.7.10 block PNGs.
const blueprintMaterials=(()=>{
  const dyes="white orange magenta light_blue yellow lime pink gray light_gray cyan purple blue brown green red black".split(" ");
  const dyeNames="白 橙 品红 淡蓝 黄 黄绿 粉红 灰 淡灰 青 紫 蓝 棕 绿 红 黑".split(" ");
  const colors="e9ecec f07613 bd44b3 3aafd9 f8c627 70b919 ed8dac 3f4447 8e8e86 158991 792aac 35399d 724728 546d1c a62924 202026".split(" ");
  const wood="oak spruce birch jungle acacia dark_oak mangrove cherry bamboo crimson warped pale_oak".split(" ");
  const woodNames="橡木 云杉木 白桦木 丛林木 金合欢木 深色橡木 红树木 樱花木 竹 绯红木 诡异木 苍白橡木".split(" ");
  const woodColors="ae8953 735432 d7c78c ac7955 b95f36 4d321c 773b36 e4b3ad c7b353 813c55 327e78 e4ded2".split(" ");

  // Pre-flattening registry names by numeric ID. An embedded registry overrides these.
  const registryNames=`
    air stone grass dirt cobblestone planks sapling bedrock flowing_water water
    flowing_lava lava sand gravel gold_ore iron_ore coal_ore log leaves sponge
    glass lapis_ore lapis_block dispenser sandstone noteblock bed golden_rail detector_rail sticky_piston
    web tallgrass deadbush piston piston_head wool piston_extension yellow_flower red_flower brown_mushroom
    red_mushroom gold_block iron_block double_stone_slab stone_slab brick_block tnt bookshelf mossy_cobblestone obsidian
    torch fire mob_spawner oak_stairs chest redstone_wire diamond_ore diamond_block crafting_table wheat
    farmland furnace lit_furnace standing_sign wooden_door ladder rail stone_stairs wall_sign lever
    stone_pressure_plate iron_door wooden_pressure_plate redstone_ore lit_redstone_ore unlit_redstone_torch redstone_torch stone_button snow_layer ice
    snow cactus clay reeds jukebox fence pumpkin netherrack soul_sand glowstone
    portal lit_pumpkin cake unpowered_repeater powered_repeater stained_glass trapdoor monster_egg stonebrick brown_mushroom_block
    red_mushroom_block iron_bars glass_pane melon_block pumpkin_stem melon_stem vine fence_gate brick_stairs stone_brick_stairs
    mycelium waterlily nether_brick nether_brick_fence nether_brick_stairs nether_wart enchanting_table brewing_stand cauldron end_portal
    end_portal_frame end_stone dragon_egg redstone_lamp lit_redstone_lamp double_wooden_slab wooden_slab cocoa sandstone_stairs emerald_ore
    ender_chest tripwire_hook tripwire emerald_block spruce_stairs birch_stairs jungle_stairs command_block beacon cobblestone_wall
    flower_pot carrots potatoes wooden_button skull anvil trapped_chest light_weighted_pressure_plate heavy_weighted_pressure_plate unpowered_comparator
    powered_comparator daylight_detector redstone_block quartz_ore hopper quartz_block quartz_stairs activator_rail dropper stained_hardened_clay
    stained_glass_pane leaves2 log2 acacia_stairs dark_oak_stairs slime barrier iron_trapdoor prismarine sea_lantern
    hay_block carpet hardened_clay coal_block packed_ice double_plant standing_banner wall_banner daylight_detector_inverted red_sandstone
    red_sandstone_stairs double_stone_slab2 stone_slab2 spruce_fence_gate birch_fence_gate jungle_fence_gate dark_oak_fence_gate acacia_fence_gate spruce_fence birch_fence
    jungle_fence dark_oak_fence acacia_fence spruce_door birch_door jungle_door acacia_door dark_oak_door end_rod chorus_plant
    chorus_flower purpur_block purpur_pillar purpur_stairs purpur_double_slab purpur_slab end_bricks beetroots grass_path end_gateway
    repeating_command_block chain_command_block frosted_ice magma nether_wart_block red_nether_brick bone_block structure_void observer
  `.trim().split(/\s+/);
  for (const suffix of ["shulker_box","glazed_terracotta"])
    for (const dye of dyes) registryNames.push(dye+"_"+suffix);
  registryNames.push("concrete","concrete_powder");
  registryNames[255]="structure_block";

  const variants=new Map(Object.entries({
    stone:"stone granite polished_granite diorite polished_diorite andesite polished_andesite",
    dirt:"dirt coarse_dirt podzol", sand:"sand red_sand", sponge:"sponge wet_sponge",
    sandstone:"sandstone chiseled_sandstone cut_sandstone",
    red_sandstone:"red_sandstone chiseled_red_sandstone cut_red_sandstone",
    stonebrick:"stone_bricks mossy_stone_bricks cracked_stone_bricks chiseled_stone_bricks",
    prismarine:"prismarine prismarine_bricks dark_prismarine",
    quartz_block:"quartz_block chiseled_quartz_block quartz_pillar quartz_pillar quartz_pillar",
    cobblestone_wall:"cobblestone_wall mossy_cobblestone_wall"
  }).map(([k,v])=>[k,v.split(" ")]));
  const aliases=new Map(Object.entries({
    grass:"grass_block", brick_block:"bricks", nether_brick:"nether_bricks", end_bricks:"end_stone_bricks",
    stone_stairs:"cobblestone_stairs", hardened_clay:"terracotta", quartz_ore:"nether_quartz_ore",
    flowing_water:"water", flowing_lava:"lava", snow:"snow_block", snow_layer:"snow", slime:"slime_block",
    fence:"oak_fence", fence_gate:"oak_fence_gate", trapdoor:"oak_trapdoor", wooden_door:"oak_door",
    stone_slab2:"red_sandstone_slab", double_stone_slab2:"red_sandstone_slab", purpur_double_slab:"purpur_slab",
    lit_pumpkin:"jack_o_lantern", lit_furnace:"furnace", lit_redstone_ore:"redstone_ore",
    lit_redstone_lamp:"redstone_lamp", magma:"magma_block", red_nether_brick:"red_nether_bricks"
  }));
  const slabs="smooth_stone sandstone petrified_oak cobblestone brick stone_brick nether_brick quartz".split(" ");
  const dyeTypes=new Set(["wool","carpet","stained_glass","stained_glass_pane","concrete","concrete_powder","stained_hardened_clay"]);
  function legacyType(type,m) {
    if (dyeTypes.has(type)) return dyes[m]+"_"+(type==="stained_hardened_clay"?"terracotta":type);
    if (type==="log" || type==="log2" || type==="leaves" || type==="leaves2") {
      const i=(m&3)+(type.endsWith("2")?4:0);
      if (i>=6) return type;
      return wood[i]+(type.startsWith("leaves")?"_leaves":(m&12)===12?"_wood":"_log");
    }
    if (type==="planks" && m<6) return wood[m]+"_planks";
    if ((type==="wooden_slab" || type==="double_wooden_slab") && (m&7)<6) return wood[m&7]+"_slab";
    if (type==="stone_slab" || type==="double_stone_slab") return slabs[m&7]+"_slab";
    return variants.get(type)?.[m] ?? aliases.get(type) ?? type;
  }

  const styles=new Map();
  function add(id,name,rgb,tile,extra) {
    styles.set(id,{name,color:"#"+rgb,...(tile?{vanillaTile:tile}:{}),...extra});
  }
  function ends(side,up,down=up) { return {default:side,up,down}; }
  const glass={surface:"glass",opacity:0.32,cullSame:true};
  // Columns: registry path, display name, fallback RGB, optional old tile (- for none).
  for (const line of `
    stone 石头 808080
    granite 花岗岩 a06c59 -
    polished_granite 磨制花岗岩 a97762 -
    andesite 安山岩 898989 -
    polished_andesite 磨制安山岩 858588 -
    diorite 闪长岩 c0bebf -
    polished_diorite 磨制闪长岩 c6c6c7 -
    deepslate 深板岩 505056 -
    cobbled_deepslate 深板岩圆石 4c4c51 -
    deepslate_bricks 深板岩砖 444449 -
    deepslate_tiles 深板岩瓦 39393d -
    tuff 凝灰岩 6e7069 -
    calcite 方解石 e1e2dc -
    blackstone 黑石 302a32 -
    polished_blackstone_bricks 磨制黑石砖 37313b -
    basalt 玄武岩 505057 -
    cobblestone 圆石 777776
    mossy_cobblestone 苔石 69795a cobblestone_mossy
    stone_bricks 石砖 7e7e7d stonebrick
    mossy_stone_bricks 苔石砖 747b65 stonebrick_mossy
    cracked_stone_bricks 裂纹石砖 757573 stonebrick_cracked
    chiseled_stone_bricks 錾制石砖 797978 stonebrick_carved
    bricks 红砖块 9d5646 brick
    bedrock 基岩 535356
    dirt 泥土 886243
    coarse_dirt 砂土 775638 -
    gravel 沙砾 837e7e
    sand 沙子 dccb94
    red_sand 红沙 bf6627
    clay 黏土 a1a6b3
    terracotta 陶瓦 985e44 hardened_clay
    snow_block 雪块 f5fbfc snow
    snow 雪 f5fbfc
    packed_ice 浮冰 91b7f5 ice_packed
    blue_ice 蓝冰 6ca1e9 -
    sponge 海绵 bfb344
    wet_sponge 湿海绵 a69a3e -
    obsidian 黑曜石 201834
    netherrack 下界岩 753334
    soul_sand 灵魂沙 584137
    nether_bricks 下界砖块 422129 nether_brick
    red_nether_bricks 红色下界砖块 5c1518 -
    end_stone 末地石 dce19c
    end_stone_bricks 末地石砖 d8dc98 -
    purpur_block 紫珀块 a879a7 -
    prismarine 海晶石 609b90 -
    prismarine_bricks 海晶石砖 64afa1 -
    dark_prismarine 暗海晶石 345e52 -
    red_sandstone 红砂岩 b86121 -
    cut_red_sandstone 切制红砂岩 bb6021 -
    chiseled_red_sandstone 錾制红砂岩 b15b20 -
    smooth_red_sandstone 平滑红砂岩 b45e22 -
    smooth_quartz 平滑石英块 e7e4de quartz_block_top
    quartz_bricks 石英砖 e5e1db -
    coal_block 煤炭块 181818
    iron_block 铁块 dadada
    gold_block 金块 f8d444
    diamond_block 钻石块 5be2df
    lapis_block 青金石块 244393
    emerald_block 绿宝石块 39cf68
    redstone_block 红石块 b62115
    copper_block 铜块 c77456 -
    cut_copper 切制铜块 ba684c -
    netherite_block 下界合金块 443f42 -
    coal_ore 煤矿石 646464
    iron_ore 铁矿石 988678
    gold_ore 金矿石 a69556
    lapis_ore 青金石矿石 566e9a
    diamond_ore 钻石矿石 69a9ac
    emerald_ore 绿宝石矿石 619478
    redstone_ore 红石矿石 985959
    copper_ore 铜矿石 918373 -
    nether_quartz_ore 下界石英矿石 976969 quartz_ore
    chest 箱子 a06a22 -
    crafting_table 工作台 986635 crafting_table_side
    furnace 熔炉 696969 furnace_side
    torch 火把 f2b85a -
    structure_void 结构空位 e36e8d -
  `.trim().split("\n")) {
    const [id,name,rgb,tile=id]=line.trim().split(/\s+/);
    add(id,name,rgb,tile==="-"?null:tile);
  }
  add("grass_block","草方块","70974b",ends("grass_side","grass_top","dirt"));
  add("podzol","灰化土","795335",ends("dirt_podzol_side","dirt_podzol_top","dirt"));
  add("mycelium","菌丝","806f78",ends("mycelium_side","mycelium_top","dirt"));
  add("bookshelf","书架","9b7d4f",ends("bookshelf","planks_oak"));
  add("smooth_stone","平滑石头","9e9e9e","stone_slab_top");
  add("smooth_stone_slab","平滑石台阶","a1a1a1",ends("stone_slab_side","stone_slab_top"));
  add("sandstone","砂岩","d9c998",ends("sandstone_normal","sandstone_top","sandstone_bottom"));
  add("chiseled_sandstone","錾制砂岩","daca9b",ends("sandstone_carved","sandstone_top"));
  add("cut_sandstone","切制砂岩","daca9b",ends("sandstone_smooth","sandstone_top"));
  add("smooth_sandstone","平滑砂岩","dacb9f","sandstone_top");
  add("quartz_block","石英块","e9e5de",ends("quartz_block_side","quartz_block_top","quartz_block_bottom"));
  add("chiseled_quartz_block","錾制石英块","e4e0d9",ends("quartz_block_chiseled","quartz_block_chiseled_top"));
  add("quartz_pillar","石英柱","e7e2da",ends("quartz_block_lines","quartz_block_lines_top"));
  add("hay_block","干草捆","c5a234",ends("hay_block_side","hay_block_top"));
  add("glass","玻璃","b5e5eb","glass",glass);
  add("glass_pane","玻璃板","b5e5eb",ends("glass","glass_pane_top"),glass);
  add("tinted_glass","遮光玻璃","584963",null,{...glass,opacity:0.55});
  add("ice","冰","88b8fa","ice",{...glass,opacity:0.6});
  add("water","水","3865b6",null,{...glass,opacity:0.5});
  add("slime_block","黏液块","7cc466",null,{...glass,opacity:0.65});
  add("iron_bars","铁栏杆","a1a2a2","iron_bars",{surface:"frame"});
  add("lava","熔岩","f37015",null,{glow:0.9});
  add("glowstone","萤石","e3b96a","glowstone",{glow:0.7});
  add("sea_lantern","海晶灯","c3e4da",null,{glow:0.7});
  add("beacon","信标","70dbd5","beacon",{glow:0.6});
  add("redstone_lamp","红石灯","604334","redstone_lamp_off");
  add("jack_o_lantern","南瓜灯","db8420",ends("pumpkin_face_on","pumpkin_top"),{glow:0.65});

  for (const [i,dye] of dyes.entries()) {
    const old=i===8?"silver":dye, name=dyeNames[i]+"色", rgb=colors[i];
    for (const [kind,label] of [["wool","羊毛"],["carpet","地毯"]])
      add(dye+"_"+kind,name+label,rgb,"wool_colored_"+old);
    for (const [kind,label] of [["stained_glass","染色玻璃"],["stained_glass_pane","染色玻璃板"]])
      add(dye+"_"+kind,name+label,rgb,kind.endsWith("_pane")?ends("glass_"+old,"glass_pane_top_"+old):"glass_"+old,glass);
    add(dye+"_terracotta",name+"陶瓦",rgb,"hardened_clay_stained_"+old);
    add(dye+"_glazed_terracotta",name+"带釉陶瓦",rgb);
    add(dye+"_concrete",name+"混凝土",rgb);
    add(dye+"_concrete_powder",name+"混凝土粉末",rgb);
    add(dye+"_shulker_box",name+"潜影盒",rgb);
  }
  const shapes=new Map(Object.entries({stairs:"楼梯",slab:"台阶",wall:"墙",fence:"栅栏",fence_gate:"栅栏门",
    door:"门",trapdoor:"活板门",pressure_plate:"压力板",button:"按钮"}));
  for (const [i,id] of wood.entries()) {
    const old=i===5?"big_oak":id, title=woodNames[i], rgb=woodColors[i];
    const plank=i<6?"planks_"+old:null, bark=i<6?"log_"+old:null;
    add(id+"_planks",title+"板",rgb,plank);
    add(id+"_log",title+"原木",rgb,bark&&ends(bark,bark+"_top"));
    add(id+"_wood",title+"木块",rgb,bark);
    add(id+"_leaves",title+"树叶",i===7?"f1aac8":"557b36");
    add("stripped_"+id+"_log","去皮"+title+"原木",rgb);
    add("stripped_"+id+"_wood","去皮"+title+"木块",rgb);
    for (const [suffix,label] of shapes) add(id+"_"+suffix,title+label,rgb,plank);
  }
  const roots=new Map(Object.entries({brick:"bricks",stone_brick:"stone_bricks",mossy_stone_brick:"mossy_stone_bricks",
    quartz:"quartz_block",prismarine_brick:"prismarine_bricks",nether_brick:"nether_bricks",
    red_nether_brick:"red_nether_bricks",end_stone_brick:"end_stone_bricks",purpur:"purpur_block",
    deepslate_brick:"deepslate_bricks",deepslate_tile:"deepslate_tiles",petrified_oak:"oak_planks",
    polished_blackstone_brick:"polished_blackstone_bricks"}));
  function appearance(type,axis,lit) {
    if (type==="redstone_lamp" && lit)
      return {name:"点亮的红石灯",color:"#eeae55",vanillaTile:"redstone_lamp_on",glow:0.7};
    let style=styles.get(type);
    if (!style) {
      const shape=/^(.+)_(slab|stairs|wall|fence)$/.exec(type);
      if (shape) {
        const base=styles.get(roots.get(shape[1])??shape[1]);
        if (base) style={...base,name:base.name.replace(/块$/,"")+shapes.get(shape[2])};
      }
    }
    if (!style) return null;
    const tile=style.vanillaTile;
    if (!tile || typeof tile==="string") return {...style};
    if ((type.endsWith("_log") || type==="quartz_pillar" || type==="hay_block") && (axis==="x" || axis==="z")) {
      const [a,b]=axis==="x"?["east","west"]:["north","south"];
      return {...style,vanillaTile:{default:tile.default,[a]:tile.up,[b]:tile.down}};
    }
    return {...style,vanillaTile:{...tile}};
  }

  // Unknown and modded blocks remain visible, without guessing their vanilla equivalents.
  function fallback(name,seed) {
    let h=2166136261;
    for (let i=0;i<seed.length;i++) h=Math.imul(h^seed.charCodeAt(i),16777619);
    h=Math.imul(h^(h>>>16),0x45d9f3b);
    const color="#"+[0,8,16].map(s=>(56+((h>>>s)&255)%168).toString(16)).join("");
    return {name,color};
  }
  function qualify(name) {
    const text=String(name).trim();
    return text.includes(":")?text:"minecraft:"+text;
  }
  function air(block) { return /^minecraft:(air|cave_air|void_air)$/.test(block); }
  // Only translate an old state for comparisons when all metadata is understood.
  // An appearance alone would silently conflate stair directions or slab halves.
  const simple=new Set((
    "cobblestone bedrock gravel gold_ore iron_ore coal_ore glass lapis_ore lapis_block gold_block iron_block "+
    "brick_block bookshelf mossy_cobblestone obsidian diamond_ore diamond_block crafting_table ice snow clay "+
    "netherrack soul_sand glowstone nether_brick end_stone emerald_ore emerald_block redstone_block quartz_ore "+
    "hardened_clay coal_block packed_ice slime sea_lantern purpur_block end_bricks magma nether_wart_block "+
    "red_nether_brick barrier structure_void"
  ).split(" "));
  function flattened(old,type,meta,axis){
    const name="minecraft:"+type;
    if(type==="quartz_pillar" || (old==="log" || old==="log2") && type.endsWith("_log") ||
       old==="hay_block" && [0,4,8].includes(meta))return name+"[axis="+(axis || "y")+"]";
    if(dyeTypes.has(old) || old==="planks" && meta<6 || old==="quartz_block" && meta<2 ||
       variants.has(old) && old!=="cobblestone_wall" && variants.get(old)[meta] || !meta && simple.has(old))return name;
    return null;
  }
  // Before flattening, e.g. 1.12 palettes may store stained_glass + color
  // instead of red_stained_glass. Preserve the actual source name and properties.
  function namedType(type,props){
    const color=props.color==="silver"?"light_gray":props.color;
    if(dyeTypes.has(type) && dyes.includes(color))return legacyType(type,dyes.indexOf(color));
    if(["wooden_slab","double_wooden_slab"].includes(type))
      return (wood.includes(props.variant)?props.variant:"oak")+"_slab";
    if(type==="double_stone_slab" || type==="stone_slab" && props.variant){
      const name={stone:"smooth_stone",wood_old:"petrified_oak",wood:"petrified_oak",
        smoothBrick:"stone_brick",smooth_brick:"stone_brick",stonebrick:"stone_brick",
        netherBrick:"nether_brick"}[props.variant] || props.variant;
      return (slabs.includes(name)?name:"smooth_stone")+"_slab";
    }
    if(["fence","fence_gate","stone_slab2","double_stone_slab2","purpur_double_slab"].includes(type))
      return aliases.get(type);
    if(type==="planks" && wood.includes(props.variant))return props.variant+"_planks";
    if(["log","log2","leaves","leaves2"].includes(type) && wood.includes(props.variant)){
      return props.variant+(type.startsWith("leaves")?"_leaves":props.axis==="none"?"_wood":"_log");
    }
    if(type==="stonebrick"){
      const kind=["stonebrick","mossy_stonebrick","cracked_stonebrick","chiseled_stonebrick"].indexOf(props.variant);
      return variants.get(type)[Math.max(0,kind)];
    }
    if(type==="quartz_block" && props.variant==="chiseled")return "chiseled_quartz_block";
    if(type==="quartz_block" && /^lines_[xyz]$/.test(props.variant))return "quartz_pillar";
    if(["stone","dirt","sand","sandstone","red_sandstone","prismarine"].includes(type)){
      const variant=props.variant || props.type;
      if(variants.get(type).includes(variant))return variant;
    }
    if(["brick_block","hardened_clay","end_bricks","lit_redstone_lamp"].includes(type))return aliases.get(type);
    return type;
  }
  function legacy(id,meta=0,registry) {
    if (!Number.isInteger(id) || id<0 || id>4095 || !Number.isInteger(meta) || meta<0 || meta>15)
      throw new RangeError("无效的旧版方块 ID 或元数据 "+id+":"+meta);
    const block=qualify(registry?.trim() || registryNames[id] || "legacy:"+id);
    if (air(block)) return null;
    const key=block+"[meta="+meta+",id="+id+"]";
    const vanilla=block.startsWith("minecraft:"), old=block.slice(10);
    const type=vanilla?legacyType(old,meta):null;
    const axis=old==="quartz_block"?({3:"x",4:"z"})[meta]:({4:"x",8:"z"})[meta&12];
    const style=vanilla && appearance(type,axis,old==="lit_redstone_lamp");
    const flatState=vanilla && flattened(old,type,meta,axis);
    return {key,block,legacyId:id,meta,canonicalBlock:vanilla?"minecraft:"+type:block,
      ...(flatState?{flatState}:{}),...(style||fallback(block+":"+meta,key))};
  }
  function modern(name,properties={}) {
    const block=qualify(name);
    if (air(block)) return null;
    const entries=Object.keys(properties).sort().map(k=>[k,String(properties[k])]);
    const suffix=entries.map(([k,v])=>encodeURIComponent(k)+"="+encodeURIComponent(v)).join(",");
    const key=block+(suffix?"["+suffix+"]":"");
    const vanilla=block.startsWith("minecraft:"), old=block.slice(10);
    const type=vanilla?namedType(old,properties):null;
    const axis=old==="quartz_block" && type==="quartz_pillar"?properties.variant.slice(-1):properties.axis;
    const style=vanilla && appearance(type,axis,old==="lit_redstone_lamp" || properties.lit==="true");
    return {key,block,canonicalBlock:vanilla?"minecraft:"+type:block,
      properties:Object.fromEntries(entries),...(style||fallback(block,block))};
  }
  function tileNames(){
    const names=new Set(["redstone_lamp_on"]);
    for(const {vanillaTile:tile} of styles.values()){
      if(typeof tile==="string")names.add(tile);
      else if(tile)for(const id of Object.values(tile))names.add(id);
    }
    return [...names].sort();
  }
  // A microblock stores the registry name and old metadata, normally without a numeric ID.
  function namedLegacy(name,meta=0){
    if(typeof name==="number")return legacy(name,meta);
    const block=qualify(name.trim());
    const id=block.startsWith("minecraft:")?registryNames.indexOf(block.slice(10)):-1;
    if(id>=0)return legacy(id,meta,block);
    const mat=modern(block);
    if(!mat || !meta)return mat;
    return {...mat,key:block+"[meta="+meta+"]",meta};
  }
  return {legacy,modern,namedLegacy,tileNames};
})();

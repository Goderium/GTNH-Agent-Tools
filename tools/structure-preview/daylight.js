// The projection has no surrounding chunks. Treat its open top and sides as
// outdoors. Keep skylight and local lamps independent so only lamps warm the scene.
function daylightMap(scene,model,width){
  const {grid,matMask,shapes,size:[sx,sy]}=model,sz=sx*sy,n=grid.length;
  const sky=new Uint8Array(Math.ceil(n/width)*width);
  const blocked=16;
  const emitters=new Map([
    ["glowstone",15],["lit_redstone_lamp",15],["sea_lantern",15],["jack_o_lantern",15],
    ["lit_pumpkin",15],["shroomlight",15],["beacon",15],["lantern",15],["lava",15],
    ["flowing_lava",15],["fire",15],["torch",14],["wall_torch",14],["end_rod",14],
    ["lit_furnace",13],["soul_torch",10],["soul_wall_torch",10],["soul_lantern",10],
    ["redstone_torch",7],["redstone_wall_torch",7]
  ]);
  // Upper bit marks a solid cell. Light sources also seed their own cell.
  const types=new Uint8Array(scene.materials.length+1);
  for(let i=0;i<scene.materials.length;i++){
    const m=scene.materials[i],id=String(m.block || "").replace(/:\d+$/,"").replace(/^minecraft:/,"");
    const lit=m.properties?.lit;
    let power=emitters.get(id) || 0;
    if(lit==="true" || lit===true){
      if(id==="redstone_lamp")power=15;
      if(["furnace","blast_furnace","smoker"].includes(id))power=13;
    }else if(lit==="false" || lit===false)power=0;
    if(lit!=="false" && lit!==false && !power && m.glow>0)power=Math.min(15,Math.ceil(15*m.glow));
    const pass=m.air || porous(m) || /(?:^|_)torch$|^(?:fire|lantern|soul_lantern|end_rod)$/.test(id);
    types[i+1]=(pass?0:blocked)|power;
  }
  const byCell=shapes?.byCell;
  const variants=shapes?.templates.map(t=>{
    if(!t)return 0;
    const pass=t.open || /^(?:pane|fence|gate):/.test(t.variant) || /^ForgeMultipart/.test(t.name);
    let power=types[t.primary+1]&15;
    for(const i of t.materials)power=Math.max(power,types[i+1]&15);
    return (pass?0:blocked)|power;
  });
  let lamp=null;
  // Rows go north to south, top to bottom. Direct sky crosses glass unchanged.
  for(let z=0;z<n;z+=sz){
    sky.fill(15,z+sz-sx,z+sz);
    for(let j=z+sz-sx-1;j>=z;j--){
      const word=grid[j];
      if(word){
        const type=byCell?.[j]?variants[byCell[j]]:types[word&matMask];
        if(type&15){
          lamp ??= new Uint8Array(n);
          lamp[j]=type&15;
        }
        if(type&blocked){sky[j]=blocked;continue}
      }
      if(sky[j+sx]===15)sky[j]=15;
    }
  }
  // Only the shadow boundary needs to enter the queue. A whole exposed sky
  // column would waste one queue entry per empty cell on large sparse maps.
  let queue=new Uint32Array(4096),head=0,end=0;
  function push(j){
    if(end===queue.length){
      if(head>queue.length/2){
        queue.copyWithin(0,head,end);
        end-=head;head=0;
      }else{
        const larger=new Uint32Array(queue.length*2);
        larger.set(queue);queue=larger;
      }
    }
    queue[end++]=j;
  }
  function spreadLamps(field){
    function visit(j,value){
      if(sky[j]===blocked || field[j]>=value)return;
      field[j]=value;
      if(value>1)push(j);
    }
    while(head<end){
      const j=queue[head++],v=field[j]-1;
      if(v<=0)continue;
      const x=j%sx,row=j%sz;
      if(x)visit(j-1,v);
      if(x<sx-1)visit(j+1,v);
      if(row>=sx)visit(j-sx,v);
      if(row<sz-sx)visit(j+sx,v);
      if(j>=sz)visit(j-sz,v);
      if(j<n-sz)visit(j+sz,v);
    }
    head=end=0;
  }
  for(let j=sz;j<n-sz;j++){
    // Both vertical neighbours of a shaded cell are shaded or obstructed.
    if(!sky[j] && (sky[j-1]===15 || sky[j+1]===15 || sky[j-sz]===15 || sky[j+sz]===15)){
      sky[j]=14;push(j);
    }
  }
  // Opaque cells (16) and the open border (15) are both brighter than
  // any queued skylight. The padded top also guards the lower row of the
  // next Z plane. Only the lamp pass has to check coordinate bounds.
  function extend(j,v){
    if(sky[j]>=v)return;
    sky[j]=v;
    if(v>1)push(j);
  }
  while(head<end){
    const j=queue[head++],v=sky[j]-1;
    extend(j-1,v);extend(j+1,v);extend(j-sx,v);extend(j+sx,v);extend(j-sz,v);extend(j+sz,v);
  }
  head=end=0;
  if(lamp){
    for(let j=0;j<n;j++)if(lamp[j]>1)push(j);
    spreadLamps(lamp);
    for(let j=0;j<n;j++)sky[j]=(sky[j]<<4)|lamp[j];
  }else for(let j=0;j<n;j++)sky[j]<<=4;
  return sky;
}

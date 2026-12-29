const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const tau = 2 * Math.PI;
const add = (a, b, k = 1) => a.map((v, i) => v + b[i] * k);
const dot = (a, b) => a.reduce((v, n, i) => v + n * b[i], 0);
const offset = (a, b) => add(a, b, -1);
const radians = {north: 0, east: Math.PI / 2, south: Math.PI, west: -Math.PI / 2};
const turn = ([x, y, z], a) => [x*Math.cos(a)-z*Math.sin(a), y, x*Math.sin(a)+z*Math.cos(a)];
const number = n => n.toLocaleString("en-US");

function porous(material) {
  return material.surface==="glass" || material.surface==="frame" || material.opacity<1;
}

function motionPivot(scene, follow) {
  const anim=scene.animation;
  return (follow===true ? anim?.pivot : follow && anim?.groups?.find(g=>g.id===follow)?.pivot) || [0,0,0];
}

function motionAngle(scene, state, follow) {
  const anim=scene.animation;
  if (!anim || !follow) return 0;
  const override=state.poseOverrides?.[follow===true ? "rotor" : follow];
  if (Number.isFinite(override)) return override%360*Math.PI/180;
  if (follow===true) return anim.period ? tau*(state.clock.time%anim.period)/anim.period : 0;
  const group=anim.groups?.find(g=>g.id===follow);
  if (!group) return 0;
  const degrees=(group.offsetDeg || 0)+state.clock.time*group.degreesPerSecond;
  return degrees%360*Math.PI/180;
}

// The packed page is private to this viewer. Keep the old gzip/JSON pages readable.
async function decodeRuns(scene){
  const text=atob(scene.runs), bytes=new Uint8Array(text.length);
  for(let i=0;i<text.length;i++)bytes[i]=text.charCodeAt(i);
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const raw=new Uint8Array(await new Response(stream).arrayBuffer());
  if(raw[0]!==90 || raw[1]!==82 || raw[2]!==78 || (raw[3]!==49 && raw[3]!==50)){
    return legacyRuns(raw);
  }
  // Each byte of <gap:u32, depth-1:u16, material:u8, part:u8, tier:u8>
  // forms its own plane, low byte first. See run_codec.py and encodeRuns.
  // ZRN2 appends the high material byte for scenes with more than 255 states.
  const wide=raw[3]===50, data=raw.subarray(4), n=data.length/(wide?10:9);
  if(!Number.isInteger(n) || !n || n>2000000)throw Error("无效的格位数据");
  const runs=new Int32Array(n*7), [x,y,z]=scene.lo;
  const sy=scene.hi[1]-y+1, sz=scene.hi[2]-z+1, volume=(scene.hi[0]-x+1)*sy*sz;
  let end=0,total=0;
  for(let i=0,j=0;i<n;i++,j+=7){
    const gap=data[i]+256*data[n+i]+65536*data[2*n+i]+16777216*data[3*n+i];
    const start=end+gap, row=Math.floor(start/sz), depth=1+data[4*n+i]+256*data[5*n+i];
    runs[j]=x+Math.floor(row/sy);
    runs[j+1]=y+row%sy;
    runs[j+2]=z+start%sz;
    runs[j+3]=depth;
    runs[j+4]=data[6*n+i]+(wide?256*data[9*n+i]:0);
    runs[j+5]=data[7*n+i];
    runs[j+6]=data[8*n+i];
    total+=depth;
    if(total>2000000 || start+depth>volume || runs[j+2]+depth-1>scene.hi[2] ||
       runs[j+4]>=scene.materials.length || runs[j+5]>=scene.parts.length ||
       !runs[j+6] || runs[j+6]>scene.tiers.length)throw Error("格位数据越界");
    end=start+depth;
  }
  return runs;
}

// Old pages contain arrays of seven decimal integers. Read the ASCII bytes directly
// so opening a large archive does not allocate a string and an array per run.
function legacyRuns(raw){
  const invalid=()=>{throw Error("无效的格位数据")};
  let n=-1;
  for(let i=0;i<raw.length;i++)if(raw[i]===91)n++;
  if(n<0 || n>2000000)invalid();
  const runs=new Int32Array(7*n);
  let at=0,sorted=true;
  function skip(){while(raw[at]===32 || raw[at]===10 || raw[at]===13 || raw[at]===9)at++}
  function expect(char){
    skip();
    if(raw[at++]!==char.charCodeAt(0))invalid();
  }
  const compare=(a,b)=>runs[a]-runs[b] || runs[a+1]-runs[b+1] || runs[a+2]-runs[b+2];
  expect("[");
  for(let j=0;j<runs.length;j+=7){
    if(j)expect(",");
    expect("[");
    for(let k=0;k<7;k++){
      if(k)expect(",");
      skip();
      const minus=raw[at]===45;
      if(minus)at++;
      const start=at;
      let value=0;
      while(raw[at]>=48 && raw[at]<=57)value=value*10+raw[at++]-48;
      if(start===at || value>65536)invalid();
      runs[j+k]=minus?-value:value;
    }
    expect("]");
    if(j && compare(j-7,j)>0)sorted=false;
  }
  expect("]");skip();
  if(at!==raw.length)invalid();
  if(sorted)return runs;
  const order=new Uint32Array(n), result=new Int32Array(runs.length);
  for(let i=0;i<n;i++)order[i]=7*i;
  order.sort(compare);
  for(let i=0;i<n;i++)for(let k=0;k<7;k++)result[7*i+k]=runs[order[i]+k];
  return result;
}

// Keep the 12-byte GPU rectangle layout. The upper 3 spare flag bits carry
// the high material bits while face, occlusion, part and CTM keep their offsets.
function faceCode(code,partShift){
  const word=code-1;
  return partShift===11 ? (word&255)|((word>>>11)<<8)|((word&0x700)<<21) : word;
}

// Only packed pages use VSC1. Imported and exported structures keep explicit
// [x,y,z,template] rows so that project tools do not need a private codec.
async function decodeShapeCells(scene){
  const bytes=Uint8Array.from(atob(scene.shapeCells),c=>c.charCodeAt(0));
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader=stream.getReader(),chunks=[];
  let total=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    if((total+=value.length)>12000004){await reader.cancel();throw Error("异形格超过 200 万")}
    chunks.push(value);
  }
  const raw=new Uint8Array(total);
  let offset=0;
  for(const c of chunks){raw.set(c,offset);offset+=c.length}
  const data=raw.subarray(4),n=data.length/6;
  if(String.fromCharCode(...raw.subarray(0,4))!=="VSC1" || !Number.isInteger(n))throw Error("异形格数据无效");
  const rows=new Array(n),[x,y,z]=scene.lo,sy=scene.hi[1]-y+1,sz=scene.hi[2]-z+1;
  let end=0;
  for(let i=0;i<n;i++){
    const at=end+data[i]+256*data[n+i]+65536*data[2*n+i]+16777216*data[3*n+i];
    const col=Math.floor(at/sz),id=data[4*n+i]+256*data[5*n+i];
    rows[i]=[x+Math.floor(col/sy),y+col%sy,z+at%sz,id];
    end=at+1;
  }
  return rows;
}

async function decode(scene) {
  const runs = await decodeRuns(scene);
  if(typeof scene.shapeCells==="string")scene.shapeCells=await decodeShapeCells(scene);
  const size = scene.hi.map((x, i) => x - scene.lo[i] + 3); // One empty cell on each side.
  const strides = [1, size[0], size[0]*size[1]];
  const origin = scene.lo.map(n => n-1);
  const partShift=scene.materials.length>255 ? 11 : 8, matMask=(1<<partShift)-1;
  const Grid=(scene.parts.length<<partShift)<=65536 ? Uint16Array : Uint32Array;
  const grid = new Grid(size[2]*strides[2]);
  // Keep zero for fixed parts and the next batch for the legacy rotor. Only
  // neighbours sharing one rigid transform can occlude or join each other's tiles.
  const motions=[false,true,...(scene.animation?.groups || []).map(g=>g.id)];
  const moving=scene.parts.map(p=>motions.indexOf(p.motion || !!p.rotor));
  if (moving.includes(-1)) throw Error("部件引用了不存在的运动组");
  const materials = scene.materials;
  // The tile test is per moving assembly, independent of logical parts and their original colors.
  const Membership=motions.length>255 ? Uint16Array : Uint8Array;
  const membership=scene.compact ? new Membership(grid.length) : null;
  const steps=[1,-1,strides[1],-strides[1],strides[2],-strides[2]];
  const widths=[strides[1],strides[1],strides[2],strides[2],1,1];
  const heights=[strides[2],strides[2],1,1,strides[1],strides[1]];
  const offsets=compactOffsets(strides);
  function xyz(j) {
    return [j%size[0]+origin[0], Math.floor(j/size[0])%size[1]+origin[1],
            Math.floor(j/strides[2])+origin[2]];
  }
  // Only visibility, tier and section changes rebuild exposed faces. Keep the original cells for picking.
  let cellCount=0;
  for(let i=3;i<runs.length;i+=7)cellCount+=runs[i];
  const shapes=typeof createCellShapes==="function"?
    createCellShapes(scene,{grid,origin,strides,moving,matMask,partShift,runs}):null;
  const positions = new Uint32Array(cellCount);
  const visited = new Uint8Array(grid.length);
  let populated=false;
  const buffers = Array.from({length:6*motions.length}, () => new Uint32Array(192));
  function build(state) {
    const opaque=[false,...materials.map(m=>!m.air && !porous(m))];
    // Static opaque scenes need only the occupancy bit for occlusion and AO.
    const fixed=moving.every(group=>group===0);
    const plain=fixed && materials.every((m,i)=>opaque[i+1] || (m.air && !state.air));
    // Joined glazing hides only the interface between matching glass cells.
    // The solid face behind a window and its AO neighbours still use opaque[].
    const cover=materials.map((m,i)=>{
      if(m.surface!=="glass" || !m.cullSame)return opaque;
      const same=opaque.slice();
      same[i+1]=true;
      return same;
    });
    const hidden=scene.parts.map((p,i)=>state.hidden.has(i));
    let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
    if(populated){
      visited.fill(0);
      grid.fill(0);
      membership?.fill(0);
    }
    populated=true;
    const totals = scene.parts.map(() => 0), byMaterial = materials.map(() => 0);
    let count = 0;
    let exposed = 0;
    for (let r=0;r<runs.length;r+=7) {
      const x=runs[r],y=runs[r+1],z=runs[r+2],len=runs[r+3],mat=runs[r+4],part=runs[r+5],tier=runs[r+6];
      if (tier > state.tier) continue;
      const air = materials[mat].air;
      if (!air) totals[part] += len;
      if (hidden[part] || (air && !state.air)) continue;
      if(state.axis>=0 && runs[r+state.axis]>state.cut)continue;
      const shown=state.axis===2?Math.min(len,state.cut-z+1):len;
      if(!air)byMaterial[mat]+=shown;
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      minY=Math.min(minY,y);maxY=Math.max(maxY,y);
      minZ=Math.min(minZ,z);maxZ=Math.max(maxZ,z+shown-1);
      let j = x-origin[0]+(y-origin[1])*size[0]+(z-origin[2])*strides[2];
      for (let k=0; k<shown; k++, j+=strides[2]) {
        positions[count++] = j;
        grid[j] = (part<<partShift) | (mat+1);
        if (membership && materials[mat].compact) membership[j]=moving[part]+1;
      }
    }
    const details=shapes?.build(positions,count);
    // Remove partial cells only from the greedy cube pass. Backing faces
    // remain visible through the empty part of a stair, pane or microblock.
    if(details)for(let i=0;i<details.instances.length;i+=2){
      const at=details.instances[i];
      grid[at]=0;visited[at]=63;
      if(membership)membership[at]=0;
    }
    const used = new Uint32Array(buffers.length);
    function blocked(index, rotor, blockers=opaque) {
      const v=grid[index];
      return plain ? v!==0 : blockers[v&matMask] && (fixed || moving[v>>partShift]===rotor);
    }
    function matches(at,code,bit,step,rotor,face,pattern,blockers){
      return grid[at]===code && !(visited[at]&bit) && !blocked(at+step,rotor,blockers) &&
             (!membership || connectedPattern(membership,at,offsets[face])===pattern);
    }
    // Traverse the same ordered cells once. Each face has its own visited bit,
    // so interleaving directions leaves all greedy rectangles and AO masks intact.
    for(let i=0;i<count;i++){
      const j=positions[i], code=grid[j], rotor=moving[code>>partShift];
      let remaining=63^visited[j];
      if(!remaining)continue;
      const px=grid[j+1],py=grid[j+strides[1]],pz=grid[j+strides[2]];
      // A face can only grow along the two axes perpendicular to its normal.
      const extend=(px===code?0b111100:0) | (py===code?0b110011:0) | (pz===code?0b001111:0);
      const blockers=plain?opaque:cover[(code&matMask)-1];
      if(plain){
        remaining &= (px?0:1) | (grid[j-1]?0:2) | (py?0:4) | (grid[j-strides[1]]?0:8) |
                     (pz?0:16) | (grid[j-strides[2]]?0:32);
      }else if(fixed){
        remaining &= (blockers[px&matMask]?0:1) | (blockers[grid[j-1]&matMask]?0:2) |
                     (blockers[py&matMask]?0:4) | (blockers[grid[j-strides[1]]&matMask]?0:8) |
                     (blockers[pz&matMask]?0:16) | (blockers[grid[j-strides[2]]&matMask]?0:32);
      }
      while(remaining){
        const face=31-Math.clz32(remaining), bit=1<<face;
        remaining^=bit;
        const step=steps[face], adj=j+step;
        if(!fixed && blocked(adj,rotor,blockers))continue;
        const u=widths[face],v=heights[face];
        const pattern=membership ? connectedPattern(membership,j,offsets[face]) : 0;
        let w=1,h=1;
        if(extend&bit){
          for(let at=j+u;w<65535 && matches(at,code,bit,step,rotor,face,pattern,blockers);at+=u)w++;
          rows: for(let start=j+v;h<65535;start+=v){
            for(let x=0,at=start;x<w;x++,at+=u){
              if(!matches(at,code,bit,step,rotor,face,pattern,blockers))break rows;
            }
            h++;
          }
          // The seed itself cannot be reached by a later rectangle.
          for(let y=0;y<h;y++){
            for(let x=y===0?1:0,at=j+y*v+x*u;x<w;x++,at+=u)visited[at]|=bit;
          }
        }
        exposed+=w*h;
        const k=face+rotor*6;
        const mask=plain ? (grid[adj-u]?1:0) | (grid[adj+w*u]?2:0) |
                           (grid[adj-v]?4:0) | (grid[adj+h*v]?8:0) :
                   +blocked(adj-u,rotor) | (blocked(adj+w*u,rotor)<<1) |
                   (blocked(adj-v,rotor)<<2) | (blocked(adj+h*v,rotor)<<3);
        const at=used[k];
        let batch=buffers[k];
        if(at===batch.length){
          // For highly fragmented surfaces each cell can yield a separate quad.
          // Reserve their upper bound once that persists for an eighth of the grid.
          const dense=plain && i*8>=count && at===i*3;
          const larger=new Uint32Array(dense ? count*3 : Math.min(count*3,batch.length*2));
          larger.set(batch);
          buffers[k]=batch=larger;
        }
        batch[at]=j;
        batch[at+1]=faceCode(code,partShift) | (face<<16) | (mask<<19) | (pattern<<23);
        batch[at+2]=w | (h<<16);
        used[k]=at+3;
      }
    }
    if(details)for(let i=0;i<details.instances.length;i+=2){
      const at=details.instances[i],part=details.instances[i+1]>>>8;
      grid[at]=(part<<partShift) | (shapes.at(at).primary+1);
    }
    const lo=count?[minX,minY,minZ]:null, hi=count?[maxX,maxY,maxZ]:null;
    return {faces:buffers.map((a,i)=>a.subarray(0,used[i])), totals, byMaterial, exposed, lo, hi, details};
  }
  return {size, origin, grid, xyz, build, motions, moving, runs, partShift, matMask, shapes};
}

function initialClock(anim) {
  return {mode:"run", time:anim?.initial ?? 0, phase:anim?.initial ?? 0, drive:1, left:0};
}

function command(clock, anim, mode) {
  clock.mode = mode;
  clock.left = mode === "once" ? anim.short : 0;
  if ((mode === "run" || mode === "once") && clock.phase < 0) clock.phase = 0;
}

function advance(clock, anim, dt) {
  const ramp = anim.ramp || 1;
  const integral = x => x*x*x*(1-.5*x);
  while (dt>0) {
    const active = clock.phase >= 0, powered = active || clock.mode !== "off";
    const step = active ? Math.min(dt, anim.cycle-clock.phase) : dt;
    const u = clock.drive, v = clamp(u+(powered ? step : -step)/ramp,0,1);
    clock.time += ramp*Math.abs(integral(v)-integral(u)) +
                  (powered ? Math.max(0,step-ramp*Math.abs(v-u)) : 0);
    clock.drive = v;
    dt -= step;
    if (!active) break;
    clock.left = Math.max(0, clock.left-step);
    if (clock.left < 1e-8) clock.left = 0;
    clock.phase += step;
    if (clock.phase >= anim.cycle-1e-9) {
      clock.phase = clock.mode === "run" || clock.left > 0 ? 0 : -1;
      if (clock.phase < 0 && clock.mode === "once") clock.mode = "idle";
    }
  }
}

function lighting(clock, anim) {
  if (!anim) return {};
  const smooth = x => (x = clamp(x,0,1), x*x*(3-2*x));
  const speed = smooth(clock.drive);
  const panel = clock.mode === "run" || clock.left > 0 ? 1 : 0;
  const pulse = speed*(.5-.5*Math.cos(2*Math.PI*clock.phase/anim.cycle));
  return {speed, panel, pulse};
}

function cameraFor(scene, state, aspect) {
  const cam = state.cam, pivot=motionPivot(scene,cam.follow);
  const rotation = motionAngle(scene,state,cam.follow || true);
  const yaw = cam.yaw + (cam.follow ? rotation : 0);
  const target = cam.follow ? add(pivot,turn(offset(cam.target,pivot),rotation)) : cam.target;
  const s = Math.sin(yaw), c = Math.cos(yaw), p = Math.sin(cam.pitch), q = Math.cos(cam.pitch);
  const right = [-c,0,-s], up = [-s*p,q,c*p], eye = [s*q,p,-c*q];
  const height = Math.max(cam.span, (cam.width || cam.span)/aspect)/cam.zoom;
  return {rotation,target,right,up,eye,height,width:height*aspect};
}

function preset(scene, view) {
  const front = radians[scene.front || "north"];
  const custom = scene.views?.[view-4];
  if (custom) return {...custom, zoom:1};
  const yaw = [scene.yaw ?? front-.46,front,front+Math.PI/2,front][view];
  const pitch = [scene.pitch ?? .32,0,0,Math.PI/2][view];
  const target = scene.lo.map((n,i) => (scene.hi[i]+n)/2);
  const cam = {yaw,pitch,target,span:1,zoom:1};
  const basis = cameraFor(scene,{cam,clock:{time:0}},1);
  // Fit the projected bounds of the model, even when the widest level is asymmetric.
  const extent = (dir) => dir.reduce((sum,k,i) => sum+Math.abs(k)*(scene.hi[i]-scene.lo[i]+1),0);
  cam.span = extent(basis.up)*1.10;
  cam.width = extent(basis.right)*1.10;
  return cam;
}

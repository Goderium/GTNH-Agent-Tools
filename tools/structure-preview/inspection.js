// Explicit checks only. Keep the snapshot stable across UI changes and share the
// same cooperative scheduler between offline pages, embedded pages and Node.
const {inspectMaterial, inspectClearance} = (() => {
  const epsilon = 1e-9, rad = Math.PI/180;
  async function run(job, signal) {
    let deadline = performance.now()+8;
    for (;;) {
      signal?.throwIfAborted();
      const next = job.next();
      if (next.done) return next.value;
      if (performance.now() >= deadline) {
        await new Promise(resolve => setTimeout(resolve, 0));
        deadline = performance.now()+8;
      }
    }
  }

  function* material(scene, model, mat, limit) {
    if (!Number.isInteger(mat) || !scene.materials[mat] || scene.materials[mat].air)
      throw new Error("请选择实体材料");
    const {size, xyz, matMask=255, partShift=8} = model, grid = model.grid.slice(), seen = new Uint8Array(grid.length);
    const plane = size[0]*size[1], steps = [1,-1,size[0],-size[0],plane,-plane];
    const names = ["east","west","up","down","south","north"];
    const samples = {components:[],isolated:[],endpoints:[],exposed:[]};
    const result = {cells:0,components:0,isolated:0,endpoints:0,exposedCells:0,exposedFaces:0,samples};
    function sample(kind, j, extra) {
      if (samples[kind].length < limit) samples[kind].push({xyz:xyz(j),part:grid[j]>>partShift,...extra});
    }
    // decode() supplies one empty padding cell on all six sides.
    let queue = new Uint32Array(1024);
    for (let i=0; i<grid.length; i++) {
      if (!(i & 131071)) yield;
      if (seen[i] || (grid[i]&matMask)!==mat+1) continue;
      let tail = 1;
      queue[0] = i;
      seen[i] = 1;
      for (let head=0; head<tail; head++) {
        if (!(++result.cells & 4095)) yield;
        const j = queue[head];
        let degree = 0, mask = 0;
        for (let f=0; f<6; f++) {
          const n = j+steps[f], value = grid[n];
          if ((value&matMask)===mat+1) {
            degree++;
            if (seen[n]) continue;
            seen[n] = 1;
            if (tail===queue.length) {
              const bigger = new Uint32Array(tail*2);
              bigger.set(queue);
              queue = bigger;
            }
            queue[tail++] = n;
          } else if (!value || scene.materials[(value&matMask)-1].air) {
            mask |= 1<<f;
            result.exposedFaces++;
          }
        }
        if (degree===0) { result.isolated++; sample("isolated", j); }
        if (degree===1) { result.endpoints++; sample("endpoints", j); }
        if (mask) {
          result.exposedCells++;
          if (samples.exposed.length < limit)
            sample("exposed", j, {faces:names.filter((_, f) => mask & (1<<f))});
        }
      }
      result.components++;
      sample("components", i, {size:tail});
    }
    return result;
  }

  // A complete Y sweep maps a unit cube to an annular slab. Build a hierarchy
  // over (radius, height) to avoid testing the Cartesian product of all cells.
  function* envelopes(group, pivot, xyz) {
    const count = group.cells.length, indices = new Uint32Array(count);
    const lo = new Float64Array(count), hi = new Float64Array(count), y = new Int32Array(count);
    for (let i=0; i<count; i++) {
      if (!(i & 8191)) yield;
      const p = xyz(group.cells[i]), x = Math.abs(p[0]-pivot[0]), z = Math.abs(p[2]-pivot[2]);
      indices[i] = i;
      lo[i] = Math.hypot(Math.max(0,x-.5),Math.max(0,z-.5));
      hi[i] = Math.hypot(x+.5,z+.5);
      y[i] = p[1];
    }
    function* branch(start, end) {
      let min = Infinity, max = -Infinity, bottom = Infinity, top = -Infinity;
      for (let j=start; j<end; j++) {
        if (!(j & 16383)) yield;
        const i = indices[j];
        min = Math.min(min,lo[i]); max = Math.max(max,hi[i]);
        bottom = Math.min(bottom,y[i]); top = Math.max(top,y[i]);
      }
      const node = {min,max,bottom,top,start,end};
      if (end-start > 12) {
        const vertical = top-bottom > max-min;
        const middle = vertical ? (bottom+top)/2 : (min+max)/2;
        let split = start;
        for (let j=start; j<end; j++) {
          if (!(j & 16383)) yield;
          const i = indices[j];
          if ((vertical ? y[i] : (lo[i]+hi[i])/2) < middle) {
            indices[j] = indices[split];
            indices[split++] = i;
          }
        }
        // Bound recursion even for dense rings at the same radius.
        if (Math.min(split-start,end-split) < (end-start)/8) split = (start+end)>>>1;
        node.left = yield* branch(start,split);
        node.right = yield* branch(split,end);
      }
      return node;
    }
    const root = yield* branch(0,count);
    return {root,indices,lo,hi,y,group,pivot};
  }

  function radialGap(amin,amax,bmin,bmax,d) {
    return Math.max(0, d-amax-bmax, amin-d-bmax, bmin-d-amax);
  }

  // Point on the diagonal from the closest point to a far corner, at radius r.
  // For strict radial overlap an intermediate radius gives an interior point.
  function bearing([x,,z], pivot, r) {
    x -= pivot[0]; z -= pivot[2];
    const a = Math.max(0,Math.abs(x)-.5), b = Math.max(0,Math.abs(z)-.5);
    const dx = Math.abs(x)+.5-a, dz = Math.abs(z)+.5-b;
    const k = dx*dx+dz*dz, q = a*dx+b*dz;
    const t = (Math.sqrt(Math.max(0,q*q+k*(r*r-a*a-b*b)))-q)/k;
    return Math.atan2((z<0?-1:1)*(b+t*dz),(x<0?-1:1)*(a+t*dx))/rad;
  }

  function point(p, pivot, angle) {
    const c = Math.cos(angle*rad), s = Math.sin(angle*rad);
    const x = p[0]-pivot[0], z = p[2]-pivot[2];
    return {x:pivot[0]+x*c-z*s,z:pivot[2]+x*s+z*c,c,s};
  }

  // Horizontal separating-axis test for two rotated unit squares. Vertical
  // interiors intersect only within the same integer layer. Touching is allowed.
  function penetrates(u,v) {
    const x = u.x-v.x, z = u.z-v.z;
    const limit = .5*(1+Math.abs(u.c*v.c+u.s*v.s)+Math.abs(u.s*v.c-u.c*v.s))-epsilon;
    return Math.abs(x*u.c+z*u.s)<limit && Math.abs(z*u.c-x*u.s)<limit &&
           Math.abs(x*v.c+z*v.s)<limit && Math.abs(z*v.c-x*v.s)<limit;
  }

  function* inspectPair(A,B,grid,xyz,partShift) {
    const a = A.group, b = B.group, speed = a.speed-b.speed;
    const d = Math.hypot(A.pivot[0]-B.pivot[0], A.pivot[2]-B.pivot[2]);
    const exact = d===0 && speed!==0;
    const groups = [a.name,b.name], ids = [a.id,b.id];
    let best = Infinity, answer, trials = 0, visits = 0;
    function examine(i,j,gap) {
      const ia = a.cells[i], ib = b.cells[j], pa = xyz(ia), pb = xyz(ib);
      function record(status,time) {
        const entry = (g,idx,p) => ({part:grid[idx]>>partShift,xyz:p,angle:time===null ? null : g.offset+time*g.speed});
        best = gap;
        answer = {groups,ids,status,gap,exact,time,a:entry(a,ia,pa),b:entry(b,ib,pb)};
      }
      const collides = t => penetrates(point(pa,A.pivot,a.offset+t*a.speed),point(pb,B.pivot,b.offset+t*b.speed));
      const timeAt = angle => {
        const delta = (angle-a.offset+b.offset)*Math.sign(speed);
        return ((delta%360+360)%360)/Math.abs(speed);
      };
      if (gap===0 && pa[1]===pb[1]) {
        if (exact) {
          // Prefer center alignment for an easily reproducible collision pose.
          const azimuth = p => Math.atan2(p[2]-A.pivot[2],p[0]-A.pivot[0])/rad;
          const t = timeAt(azimuth(pb)-azimuth(pa));
          if (collides(t)) return record("collision",t);
        } else {
          // Different pivots can couple both phases. A positive test is proof,
          // but a bounded sample that finds no hit must remain inconclusive.
          const rate = Math.max(Math.abs(a.speed),Math.abs(b.speed));
          for (let k=0; k<(rate ? 72 : 1); k++) {
            const t = rate ? 5*k/rate : 0;
            if (collides(t)) return record("collision",t);
          }
        }
      }
      if (exact) {
        const lo = Math.max(A.lo[i],B.lo[j]), hi = Math.min(A.hi[i],B.hi[j]);
        const r = (lo+hi)/2;
        const ra = Math.max(A.lo[i],Math.min(A.hi[i],r)), rb = Math.max(B.lo[j],Math.min(B.hi[j],r));
        const t = timeAt(bearing(pb,B.pivot,rb)-bearing(pa,A.pivot,ra));
        if (gap===0 && pa[1]===pb[1] && collides(t)) return record("collision",t);
        if (gap<best) record(gap===0 ? "review" : "clear",t);
      } else if (gap<best) record(gap===0 ? "review" : "clear",null);
    }

    const stack = [[A.root,B.root]];
    while (stack.length) {
      if (!(++visits & 63)) yield;
      const [u,v] = stack.pop();
      const dy = Math.max(0,u.bottom-v.top-1,v.bottom-u.top-1);
      const dr = radialGap(u.min,u.max,v.min,v.max,d);
      const bound = Math.hypot(dy,dr);
      if (best>0 ? bound>=best : bound>epsilon || u.bottom>v.top || v.bottom>u.top) continue;
      if (u.left && (!v.left || u.end-u.start > v.end-v.start)) {
        stack.push([u.right,v],[u.left,v]);
      } else if (v.left) {
        stack.push([u,v.right],[u,v.left]);
      } else {
        for (let m=u.start; m<u.end; m++) for (let n=v.start; n<v.end; n++) {
          const i = A.indices[m], j = B.indices[n];
          const gap = Math.hypot(Math.max(0,Math.abs(A.y[i]-B.y[j])-1),
                                 radialGap(A.lo[i],A.hi[i],B.lo[j],B.hi[j],d));
          if (best>0 ? gap>=best : gap>epsilon || A.y[i]!==B.y[j]) continue;
          if (best===0 && exact && Math.min(A.hi[i],B.hi[j])<=Math.max(A.lo[i],B.lo[j])) continue;
          examine(i,j,gap<=epsilon ? 0 : gap);
          if (answer?.status==="collision") return answer;
          if (best===0 && A.y[i]===B.y[j]) {
            if (!(++trials & 31)) yield;
            if (!exact && trials===512) return answer;
          }
        }
      }
    }
    return answer;
  }

  function* clearance(scene,model) {
    const {xyz, matMask=255, partShift=8} = model, grid = model.grid.slice(), animation = scene.animation;
    const fixed = {id:null,name:"固定件",speed:0,offset:0,cells:[]};
    const rotor = {id:"rotor",name:"转子",speed:360/animation?.period,offset:0,pivot:animation?.pivot,cells:[]};
    const named = new Map((animation?.groups || []).map(g => [g.id,{
      id:g.id,name:g.name || g.id,pivot:g.pivot || animation.pivot,
      speed:g.degreesPerSecond,offset:g.offsetDeg ?? 0,cells:[]
    }]));
    const membership = scene.parts.map(p => p.motion ? named.get(p.motion) : p.rotor ? rotor : fixed);
    const pairs = [];
    let cells = 0;
    for (let i=0; i<grid.length; i++) {
      if (!(i & 131071)) yield;
      const code = grid[i];
      if (!code || scene.materials[(code&matMask)-1].air) continue;
      const group = membership[code>>partShift];
      if (!group || (group!==fixed && (!group.pivot || !Number.isFinite(group.speed))))
        throw new Error("运动部件缺少有效的轴心或角速度");
      group.cells.push(i);
      cells++;
    }
    const moving = [rotor,...named.values()].filter(g => g.cells.length);
    const trees = [];
    let tower;
    for (const g of moving) {
      const tree = yield* envelopes(g,g.pivot,xyz);
      if (fixed.cells.length) {
        if (!tower || tower.pivot[0]!==g.pivot[0] || tower.pivot[2]!==g.pivot[2])
          tower = yield* envelopes(fixed,g.pivot,xyz);
        pairs.push(yield* inspectPair(tower,tree,grid,xyz,partShift));
      }
      for (const other of trees) pairs.push(yield* inspectPair(other,tree,grid,xyz,partShift));
      trees.push(tree);
    }
    return {cells,pairs};
  }

  return {
    inspectMaterial: (scene,model,mat,{signal,limit=12}={}) => run(material(scene,model,mat,limit),signal),
    inspectClearance: (scene,model,{signal}={}) => run(clearance(scene,model),signal)
  };
})();

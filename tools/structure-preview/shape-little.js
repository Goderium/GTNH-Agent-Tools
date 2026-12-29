// LittleTiles 1.6.67 world tiles. Geometry is constructed in sixteenths, with
// procedural profiles and no dependency on mod assets or Minecraft classes.
const littleShapes = (() => {
  const axes = ["X","Y","Z"], eps = 1e-8;
  const tileKinds = new Set(["BlockTileBlock","BlockTileColored","BlockTileEntity"]);
  const normals = [[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
  const sub = (p,q) => p.map((x,i) => x-q[i]);
  const dot = (p,q) => p[0]*q[0]+p[1]*q[1]+p[2]*q[2];
  const cross = (p,q) => [p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]];
  const normal = (a,b,c) => cross(sub(b,a),sub(c,a));
  const length2 = v => dot(v,v);
  const isInt = n => Number.isInteger(n) && n>=-2147483648 && n<=2147483647;
  const vec = (tag,key) => axes.map(k => tag[key+k]);
  const requireShape = ok => { if (!ok) throw Error("无效的切形参数"); };

  // OrientationMapper indexes the first occurrence of each Rx Ry Rz product,
  // followed by that same sequence reflected across the world X midplane.
  const rotations = [];
  for (let x=0; x<4; x++) for (let y=0; y<4; y++) for (let z=0; z<4; z++) {
    let [i,j,k] = [1,2,3];
    for (let n=0; n<z; n++) [i,j] = [-j,i];
    for (let n=0; n<y; n++) [i,k] = [k,-i];
    for (let n=0; n<x; n++) [j,k] = [-k,j];
    if (!rotations.some(r => r[0]===i && r[1]===j && r[2]===k)) rotations.push([i,j,k]);
  }
  rotations.push(...rotations.map(([i,j,k]) => [-i,j,k]));

  function clean(points) {
    const p = points.filter((a,i) => length2(sub(a,points[(i+1)%points.length]))>eps*eps);
    return p.filter((b,i) => length2(normal(p[(i+p.length-1)%p.length],b,p[(i+1)%p.length]))>eps*eps);
  }

  // Extrude a linear or circular profile. A corner's horizontal cross section
  // is the intersection (outer) or union (inner) of two perpendicular strips.
  function profile(type) {
    const linear = type===1 || type===7 || type===8;
    const inner = type===8 || type===10 || type===13;
    const outer = type===7 || type===11 || type===14;
    const convex = type===4 || type===10 || type===11;
    const steps = linear ? 1 : 16, faces = [];
    let prev;
    for (let i=0; i<=steps; i++) {
      const a = Math.PI*i/(2*steps);
      const y = linear ? i : convex ? Math.sin(a) : 1-Math.cos(a);
      const r = i===steps ? 0 : linear ? 1-i : convex ? Math.cos(a) : 1-Math.sin(a);
      const ring = inner ? [[0,0],[1,0],[1,r],[r,r],[r,1],[0,1]] :
                   outer ? [[0,0],[r,0],[r,r],[0,r]] : [[0,0],[1,0],[1,r],[0,r]];
      const next = ring.map(([u,v]) => type===7 || type===8 ? [1-u,v,y] : [u,y,v]);
      if (!i) faces.push(clean(next));
      else for (let j=0; j<next.length; j++) {
        const k = (j+1)%next.length;
        const side = clean([prev[j],next[j],next[k],prev[k]]);
        if (side.length>=3) faces.push(side);
      }
      prev = next;
    }
    return faces;
  }

  function corners(lo,hi) {
    return Array.from({length:8},(_,m) => lo.map((x,i) => m & (1<<i) ? hi[i] : x));
  }
  // Corner indices carry XYZ in bits 0, 1, 2. Use the shorter original
  // diagonal on each warped face, before the orientation and size transforms.
  function hexahedron(points, split=null) {
    const faces = [];
    for (const [a,b,c,d] of [[0,2,6,4],[1,5,7,3],[0,4,5,1],[2,3,7,6],[0,1,3,2],[4,6,7,5]]) {
      const [p,q,r,s] = [points[a],points[b],points[c],points[d]];
      if (!split) faces.push([p,s,r,q]);
      else if (split==="fixed" || length2(sub(p,r))<=length2(sub(q,s))) faces.push([p,r,q],[p,s,r]);
      else faces.push([q,s,r],[q,p,s]);
    }
    const valid = faces.filter(f => length2(normal(f[0],f[1],f[2]))>eps*eps);
    const volume6 = valid.reduce((v,f) => v+dot(f[0],cross(f[1],f[2]))*(split ? 1 : 2),0);
    requireShape(Math.abs(volume6)>eps);
    return volume6<0 ? valid.map(f => f.reverse()) : valid;
  }

  function deformed(t) {
    const points = Array.from({length:8},(_,i) => vec(t,"cutoutCorner"+i));
    requireShape(points.every(p => p.every(isInt)));
    const low = axes.map((_,i) => Math.min(...points.map(p => p[i])));
    const size = low.map((x,i) => Math.max(...points.map(p => p[i]))-x);
    requireShape(size.every(x => x>0));
    return hexahedron(points,"shortest").map(f => f.map(p => p.map((x,i) => (x-low[i])/size[i])));
  }

  function pillar(t,size) {
    requireShape(isInt(t.cutoutFaceStart) && isInt(t.cutoutFaceEnd));
    const w = t.cutoutThickness, start = normals[t.cutoutFaceStart], end = normals[t.cutoutFaceEnd];
    requireShape(isInt(w) && w>0 && w<=127 && start && end && start!==end);
    const neg = axes.map(k => !!t["cutoutNeg"+k]);
    const pivot = neg.map((n,i) => n ? size[i]-w : 0);
    const axis = cross(end,start); // Rotate the displaced face to point opposite the end face.
    const pts = corners([0,0,0],[w,w,w]).map(p => {
      let q = p.map(x => x-w/2);
      const displaced = dot(q,start)>0;
      if (displaced && length2(axis)) q = cross(axis,q).map((x,i) => x+axis[i]*dot(axis,q));
      return q.map((x,i) => x+w/2+pivot[i]+(displaced ? (neg[i]?-1:1)*(size[i]-w) : 0));
    });
    // Pillars displace one face of a pre-triangulated cube. Keep its diagonals.
    return hexahedron(pts,"fixed");
  }

  function tetrahedron(type) {
    const vertices = corners([0,0,0],[1,1,1]);
    // The corner variant removes one tetrahedron from a cube.
    if (type===6) return hexahedron(vertices).map(f => f.filter(p => p!==vertices[6]))
      .concat([[vertices[2],vertices[4],vertices[7]]]);
    const points = (type===9 ? [0,2,4,5] : [0,1,3,5]).map(i => vertices[i]);
    return points.map((p,i) => {
      const f = points.filter((_,j) => i!==j);
      return dot(normal(...f),sub(p,f[0]))>0 ? f.reverse() : f;
    });
  }

  const templates = new Map();
  function place(t,box) {
    const type = t.cutoutType, orientation = t.cutoutOrientation ?? 0;
    requireShape(isInt(orientation) && orientation>=0 && orientation<rotations.length);
    const rotation = rotations[orientation], size = vec(t,"cutoutSize");
    const pos = axes.map(k => t["cutoutPos"+k] ?? 0);
    requireShape(isInt(type) && type>=1 && type<=14 &&
                 size.every(v => isInt(v) && v>0) && pos.every(isInt));
    let mesh;
    if (type===2) mesh = pillar(t,size);
    else if (type===12) mesh = deformed(t);
    else {
      if (!templates.has(type)) templates.set(type,[5,6,9].includes(type) ? tetrahedron(type) : profile(type));
      mesh = templates.get(type);
    }
    const origin = pos.map((v,i) => v+box[i]);
    return mesh.map(face => {
      const transformed = face.map(p => origin.map((v,i) => {
        if (type===2) return v+p[i];
        const n = rotation[i], x = p[Math.abs(n)-1];
        return v+(n<0 ? 1-x : x)*size[i];
      }));
      return type!==2 && orientation>=24 ? transformed.reverse() : transformed;
    });
  }

  // A cutout may span several blocks. Clip the closed surface against the
  // tile bounds and extra solids, retaining cap faces and reversing cavities.
  // Partitioning convex polygons also handles the concave profiles above.
  function partition(faces,plane,chooseBack,budget) {
    const front = [], back = [];
    const {n,h} = plane;
    for (const f of faces) {
      if (--budget.left<0) throw Error("复合切形过于复杂");
      const ds = f.map(p => dot(n,p)-h);
      const plus = ds.some(d => d>eps), minus = ds.some(d => d< -eps);
      if (!plus && !minus) {
        if (chooseBack!==null)
          (chooseBack && dot(n,normal(f[0],f[1],f[2]))>0 ? back : front).push(f);
      } else if (!plus) back.push(f);
      else if (!minus) front.push(f);
      else {
        const a = [], b = [];
        for (let i=0; i<f.length; i++) {
          const p = f[i], j = (i+1)%f.length;
          const u = ds[i], v = ds[j];
          if (u>= -eps) a.push(p);
          if (u<=eps) b.push(p);
          if ((u>eps && v< -eps) || (u< -eps && v>eps)) {
            const x = p.map((d,k) => d+(f[j][k]-d)*u/(u-v));
            a.push(x); b.push(x);
          }
        }
        const fa = clean(a), fb = clean(b);
        if (fa.length>=3) front.push(fa);
        if (fb.length>=3) back.push(fb);
      }
    }
    return [front,back];
  }
  function tree(faces,budget,depth=0) {
    if (!faces.length) return null;
    if (depth>128) throw Error("切面层数超限");
    const [a,b,c] = faces[0], v = normal(a,b,c), len = Math.sqrt(length2(v));
    requireShape(len>eps);
    const n = v.map(x => x/len), node = {n,h:dot(n,a)};
    const [front,back] = partition(faces.slice(1),node,null,budget);
    node.front = tree(front,budget,depth+1);
    node.back = tree(back,budget,depth+1);
    return node;
  }
  function crop(faces,node,inside,includeCoincident,budget) {
    if (!faces.length) return [];
    const [front,back] = partition(faces,node,includeCoincident,budget);
    const a = node.front ? crop(front,node.front,inside,includeCoincident,budget) : (inside ? [] : front);
    const b = node.back ? crop(back,node.back,inside,includeCoincident,budget) : (inside ? back : []);
    return a.concat(b);
  }
  function combine(a,b,subtract,budget) {
    const outside = crop(a,tree(b,budget),!subtract,true,budget);
    const boundary = crop(b,tree(a,budget),true,false,budget);
    return outside.concat(subtract ? boundary.map(f => f.slice().reverse()) : boundary);
  }

  function shape(tile,box,key,budget) {
    const extra = tile.cutoutFurtherShapes ?? [];
    requireShape(Array.isArray(extra) && extra.length<=16);
    let faces;
    for (const part of [tile,...extra]) {
      requireShape(part && (part===tile || !part.cutoutFurtherShapes?.length));
      const solid = place(part,box);
      const fits = !faces && !part.cutoutInverted &&
        solid.every(f => f.every(p => p.every((v,i) => v>=box[i] && v<=box[i+3])));
      if (fits) faces = solid;
      else {
        faces ??= hexahedron(corners(box.slice(0,3),box.slice(3)));
        faces = combine(faces,solid,!!part.cutoutInverted,budget);
      }
      if (!faces.length) return [];
    }
    const result = [];
    for (const f of faces) for (let i=1; i+1<f.length; i++) {
      const tri = [f[0],f[i],f[i+1]];
      if (length2(normal(...tri))<eps*eps) continue;
      const flat = tri.flat();
      requireShape(flat.every(x => x>= -eps && x<=16+eps));
      result.push([...flat.map(x => Math.min(16,Math.max(0,x))),key]);
    }
    return result;
  }

  function decode(tag,block,ctx) {
    const id = tag?.id ?? tag?.Id;
    if (!(typeof block==="string" && /^littletiles:blocklittletiles(?::\d+)?$/i.test(block)) &&
        !(typeof id==="string" && /^(?:littletiles:)?littletilestileentity$/i.test(id)) &&
        !(tag?.tilesCount && tag.t0?.bBox0minX!==undefined && tileKinds.has(tag.t0?.tID))) return null;
    const out = {name:"LittleTiles",boxes:[],triangles:[]};
    const count = tag?.tilesCount, budget = {left:200000};
    let boxesLeft = 4096;
    const warn = text => ctx.warn("LittleTiles · "+text);
    if (!isInt(count) || count<1 || count>4096) {
      warn("缺失或无效的 tilesCount");
      return out;
    }
    const issues = new Set();
    for (let i=0; i<count; i++) {
      const tile = tag["t"+i];
      if (!tile || typeof tile!=="object") { issues.add("缺失子块"); continue; }
      const legacy = tile.tileID!==undefined;
      if (!legacy && !tileKinds.has(tile.tID)) {
        issues.add("未知子块类型");
        continue;
      }
      const mat = tile.block, meta = tile.meta ?? 0;
      if (!(typeof mat==="string" && mat.trim().length>0 && mat.length<=512 || isInt(mat) && mat>0 && mat<4096) ||
          !isInt(meta) || meta<0 || meta>15) {
        issues.add("无效的子块材料");
        continue;
      }
      let tint;
      if (!legacy && tile.tID==="BlockTileColored") {
        if (isInt(tile.color)) tint = tile.color & 0xffffff;
        else issues.add("缺少有效的子块颜色，沿用原色");
      }
      const n = legacy ? 1 : tile.bSize;
      if (!isInt(n) || n<1 || n>4096) { issues.add("无效的 bSize"); continue; }
      let key;
      // Current saves use bBox0 only. Also accept explicit bBox1, ... records
      // when a converter supplies several independent boxes for one tile.
      for (let j=0; j<n; j++) {
        if (boxesLeft--<=0 || out.triangles.length>=32768 || budget.left<0) {
          warn("单格几何超限，已省略余下部分");
          return out;
        }
        const prefix = "bBox"+j;
        const box = legacy ? ["ix","iy","iz","ax","ay","az"].map(k => isInt(tile[k]) ? tile[k]+8 : NaN) :
                    [...vec(tile,prefix+"min"),...vec(tile,prefix+"max")];
        if (!box.every(x => isInt(x) && x>=0 && x<=16) || box.slice(0,3).some((x,k) => x>=box[k+3])) {
          issues.add("无效的子块边界");
          if (n>1 && tile[prefix+"minX"]===undefined) break;
          continue;
        }
        key ??= ctx.material(mat,meta,tint);
        if (!key) { issues.add("未识别的子块材料"); break; }
        if (!legacy && tile.cutoutType!==undefined && tile.cutoutType!==0) {
          try {
            const triangles = shape(tile,box,key,budget);
            if (triangles.length+out.triangles.length>32768) throw Error("三角形数量超限");
            for (const triangle of triangles) out.triangles.push(triangle);
            continue;
          } catch (e) {
            issues.add(e.message+"，以外接盒显示");
          }
        }
        out.boxes.push([...box,key]);
      }
    }
    for (const message of issues) warn(message);
    return out;
  }
  return {decode};
})();

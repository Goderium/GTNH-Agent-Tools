const architectureShapes = (() => {
  // IDs and model paths follow ArchitectureCraft 1.12.19 Shape definitions.
  const modelNames = {
    7:'roof_overhang',8:'roof_overhang_outer_corner',9:'roof_overhang_inner_corner',
    10:'cylinder_full_r8h16',11:'cylinder_half_r8h16',12:'cylinder_quarter_r8h16',13:'cylinder_quarter_r16h16',14:'round_inner_corner',15:'cylinder_r6h16',16:'cylinder_r4h16',17:'cylinder_r2h16',18:'bevelled_outer_corner',19:'bevelled_inner_corner',20:'pillar_base',21:'doric_capital',22:'ionic_capital',23:'corinthian_capital',24:'doric_triglyph',25:'doric_triglyph_corner',26:'doric_metope',27:'architrave',28:'architrave_corner',
    33:'sphere_full_r8',34:'sphere_half_r8',35:'sphere_quarter_r8',36:'sphere_eighth_r8',37:'sphere_eighth_r16',38:'sphere_eighth_r16_rev',
    40:'roof_overhang_gable_lh',41:'roof_overhang_gable_rh',42:'roof_overhang_gable_end_lh',43:'roof_overhang_gable_end_rh',44:'roof_overhang_gable_ridge',45:'roof_overhang_gable_valley',50:'cornice_lh',51:'cornice_rh',52:'cornice_end_lh',53:'cornice_end_rh',54:'cornice_ridge',55:'cornice_valley',56:'cornice_bottom',60:'cladding',61:'arch_d1',62:'arch_d2',63:'arch_d3a',64:'arch_d3b',65:'arch_d3c',66:'arch_d4a',67:'arch_d4b',68:'arch_d4c',
    70:'balustrade_stair_plain_bottom',71:'balustrade_stair_plain',72:'balustrade_stair_plain_top',73:'balustrade_fancy',74:'balustrade_fancy_corner',75:'balustrade_fancy_with_newel',76:'balustrade_fancy_newel',77:'balustrade_plain',78:'balustrade_plain_outer_corner',79:'balustrade_plain_with_newel',80:'balustrade_stair_plain_end',81:'balustrade_fancy_newel_tall',82:'balustrade_plain_inner_corner',83:'balustrade_plain_end',84:'balustrade_stair_fancy_bottom',85:'balustrade_stair_fancy',86:'balustrade_stair_fancy_top',87:'balustrade_stair_fancy_end',88:'balustrade_stair_plain_inner_corner',90:'slab',91:'stairs',92:'stairs_outer_corner',93:'stairs_inner_corner',113:'square',114:'slab',115:'angled_roof_ridge',116:'double_roof_tile'
  };
  const roofNames=['Roof Tile','Roof Outer Corner','Roof Inner Corner','Gabled Roof Ridge','Hip Roof Ridge','Gabled Roof Valley','Hip Roof Valley'];
  // RenderRoof's unit-coordinate polygons, in original winding. Each character
  // encodes a coordinate in half-block units; b/s select the material layer.
  const roofFaces=['s222200000022','b222202200','b022000002','b002000200202','b022002202222','s111200110','s111110000','s222200111','s200000111','s000022111','s022112111','s222111112','b022002112','b002202112','b202222112','s022200000','s022202200','b022002202','s111211200','s111202211','s020111200','b020200000','s222111022','s022111020','b020000002022','s111020011','s111011022','b002022011','b000002011','b020000011','s211200000011','s011002202211','b211202200','b011000002','s111112202','s111002112','s111202200','s111000002','s111002202','s111200000','s111000011','s111011002','s111211220','s111222211','b222202211','b202200211','b200220211','s020111220','b220200000020','s020111110','s220110111','b220200110','b200200110','b000020110','s220111222','b222202200220'];
  const roofBase=[[0,1,2,3,4],[15,16,17,2,3],[20,7,21,1,3,22,4,23,24],[30,31,32,33,3],[36,37,38,39,3],[42,43,44,45,46,25,26,27,28,29,47,48,22,4,3],[54,55,23,24,47,48,22,4,3]];
  // Four deltas correspond to local -Z, +X, +Z, -X connections.
  const roofDelta=[[[[],[5,6]],[[],[]],[[0,4],[7,8,9,10,11,12,13,14]],[[],[]]],[[[],[5,6]],[[],[18,19]],[[],[]],[[],[]]],[[[],[]],[[],[]],[[22,4],[10,11,12,13,14]],[[23,24],[25,26,27,28,29]]],[[[],[5,6]],[[],[]],[[],[34,35]],[[],[]]],[[[39],[5,6]],[[36],[18,19]],[[38],[34,35]],[[37],[40,41]]],[[[47,48],[49,50,51,52,53]],[[],[]],[[22,4],[10,11,12,13,14]],[[],[]]],[[[47,48],[49,50,51,52,53]],[[54,55],[42,43,44,45,46]],[[22,4],[10,11,12,13,14]],[[23,24],[25,26,27,28,29]]]];
  const windows=['Window Frame','Window Corner','Window Mullion'];
  const slopeHeights=[[1,.5],[.5,0],[1,.66666],[.66666,.33333],[.33333,0],[1,.75],[.75,.5],[.5,.25],[.25,0]];
  const dirs=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
  function quarter(v,axis,n){ n=((n%4)+4)%4; let [x,y,z]=v; for(let i=0;i<n;i++){if(axis==='x')[y,z]=[-z,y];else if(axis==='y')[x,z]=[z,-x];else [x,y]=[-y,x];} return [x,y,z]; }
  function rotate(v,side,turn){ let p=quarter(v,'y',turn); switch(side){case 0:return p;case 1:return quarter(p,'x',2);case 2:return quarter(p,'x',1);case 3:return quarter(quarter(p,'y',2),'x',-1);case 4:return quarter(quarter(p,'y',1),'z',-1);case 5:return quarter(quarter(p,'y',-1),'z',1);} }
  function inverse(v,side,turn){ const basis=[[1,0,0],[0,1,0],[0,0,1]].map(p=>rotate(p,side,turn)); return basis.map(b=>b.reduce((a,n,i)=>a+n*v[i],0)); }
  function pos(p,d){ const q=rotate([p[0]+d.offset/16,p[1],p[2]],d.side,d.turn); return q.map(v=>Math.round((v+.5)*16*1e8)/1e8); }
  function tri(out,d,a,b,c,mat){ const p=[pos(a,d),pos(b,d),pos(c,d)]; if(p.some(v=>v.some(n=>!Number.isFinite(n)))) return; if(p.some(v=>v.some(n=>n<0||n>16)))out.outOfBounds=true; out.triangles.push([...p[0],...p[1],...p[2],mat]); }
  function polygon(out,d,points,mat,normal){
    points=points.filter((p,i)=>i===0||p.some((v,j)=>v!==points[i-1][j]));
    if(points.length>2&&points[0].every((v,i)=>v===points[points.length-1][i]))points.pop();
    if(points.length<3)return; let direction=0;
    for(let i=1;i+1<points.length&&!direction;i++){
      const u=points[i].map((v,j)=>v-points[0][j]),v=points[i+1].map((v,j)=>v-points[0][j]);
      const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      direction=cross.reduce((s,x,j)=>s+x*normal[j],0);
    }
    if(!direction)return; if(direction<0)points=points.slice().reverse();
    for(let i=1;i+1<points.length;i++)tri(out,d,points[0],points[i],points[i+1],mat);
  }
  function point(x,y,z){return [x-.5,y-.5,z-.5];}
  function box(out,d,a,b,mat){
    const faces=[[[a[0],a[1],a[2]],[a[0],a[1],b[2]],[a[0],b[1],b[2]],[a[0],b[1],a[2]]],[[b[0],a[1],a[2]],[b[0],b[1],a[2]],[b[0],b[1],b[2]],[b[0],a[1],b[2]]],[[a[0],a[1],a[2]],[b[0],a[1],a[2]],[b[0],a[1],b[2]],[a[0],a[1],b[2]]],[[a[0],b[1],a[2]],[a[0],b[1],b[2]],[b[0],b[1],b[2]],[b[0],b[1],a[2]]],[[a[0],a[1],a[2]],[a[0],b[1],a[2]],[b[0],b[1],a[2]],[b[0],a[1],a[2]]],[[a[0],a[1],b[2]],[b[0],a[1],b[2]],[b[0],b[1],b[2]],[a[0],b[1],b[2]]]];
    faces.forEach((f,i)=>polygon(out,d,f,mat,[[-1,0,0],[1,0,0],[0,-1,0],[0,1,0],[0,0,-1],[0,0,1]][i]));
  }
  function roofSlope(out,d,low,high,sideHigh=high){
    const a=point(0,low,0),b=point(1,low,0),c=point(1,high,1),e=point(0,high,1);
    polygon(out,d,[a,b,c,e],d.secondary,[0,1,0]);
    polygon(out,d,[point(0,0,0),point(1,0,0),point(1,0,1),point(0,0,1)],d.base,[0,-1,0]);
    polygon(out,d,[point(0,0,0),a,point(0,sideHigh,1),point(0,0,1)],d.base,[-1,0,0]);
    polygon(out,d,[point(1,0,0),point(1,0,1),point(1,sideHigh,1),b],d.base,[1,0,0]);
    if(low)polygon(out,d,[point(0,0,0),point(1,0,0),b,a],d.base,[0,0,-1]);
    if(high)polygon(out,d,[point(0,0,1),e,c,point(1,0,1)],d.base,[0,0,1]);
  }
  function emitModel(out,d,assets,name,extraRotate=null){
    if(!name)return true; const list=assets?.models?.[name]; if(!Array.isArray(list))return false;
    for(const t of list){if(!Array.isArray(t)||t.length!==10)continue;let p=[t.slice(0,3),t.slice(3,6),t.slice(6,9)]; if(extraRotate)p=p.map(extraRotate); tri(out,d,...p,t[9]>=2?d.secondary:d.base);}
    return true;
  }
  function linked(a,b,delta){
    if(!b||b.kind!=='architecture')return false;
    const ia=dirs.findIndex(v=>v.every((n,i)=>n===delta[i]));if(ia<0)return false;
    const ib=ia^1;if((a.disconnected&(1<<ia))||(b.disconnected&(1<<ib)))return false;
    return true;
  }
  function connected(a,b,delta){
    if(!linked(a,b,delta)||![30,31,32].includes(b.shape))return false;
    function frame(desc,world){const local=inverse(world,desc.side,desc.turn);const axis=dirs.findIndex(v=>v.every((n,i)=>n===local[i]));
      if(desc.shape===31){const k=['corner','corner',null,'plain','plain',null][axis];return k&&[k,rotate(axis<2?[1,0,0]:[0,1,0],desc.side,desc.turn)];}
      const k=['plain','plain',null,null,'plain','plain'][axis];return k&&[k,rotate(axis<2?[1,0,0]:[0,1,0],desc.side,desc.turn)];}
    const fa=frame(a,delta),fb=frame(b,delta.map(v=>-v));if(!fa||!fb||fa[0]!==fb[0])return false;
    return fa[0]==='plain' ? Math.abs(fa[1].reduce((s,x,i)=>s+x*fb[1][i],0))===1 : fa[1].every((x,i)=>x===fb[1][i]);
  }
  function windowGeometry(out,d,neighbor,assets){
    const corner=d.shape===31,mullion=d.shape===32, sides=corner?[[0,-1,0],[0,0,1],[0,1,0],[-1,0,0]]:[[0,-1,0],[1,0,0],[0,1,0],[-1,0,0]], global=sides.map(p=>rotate(p,d.side,d.turn));
    const flags=Array.from({length:4},()=>[false,false,false,false]);
    const get=(delta)=>neighbor?neighbor(...delta):null;
    for(let i=0;i<4;i++){
      const delta=global[i],other=get(delta);
      if(!connected(d,other,delta)){flags[i][1]=true;continue;}
      const a=(i+3)%4,b=(i+1)%4;
      const adjacent=j=>{const q=global[j],n=get(delta.map((v,k)=>v+q[k]));return connected(other,n,q);};
      if(!adjacent(a))flags[a][2]=true;if(!adjacent(b))flags[b][0]=true;
      flags[i][3]=!!other.hasSecondary;
    }
    let ok=true; const render=(n,r)=>{if(n&&!emitModel(out,d,assets,'window_'+n,r))ok=false;};
    const centre=corner?'corner_centre':mullion?'mullion_centre':null;
    const centreEnd=corner?['corner_centre_end0',null,'corner_centre_end2',null]:mullion?['mullion_centre_end0',null,'mullion_centre_end2',null]:[null,null,null,null];
    const side=corner?['corner_topbot','frame_side','corner_topbot','frame_side']:mullion?['mullion_topbot','frame_side','mullion_topbot','frame_side']:Array(4).fill('frame_side');
    const end1=corner?['corner_topbot_end1','frame_end1','corner_topbot_end1','frame_end1']:Array(4).fill('frame_end1');
    const glassEdge=corner?['corner_glass_edge','glass_edge','corner_glass_edge','glass_edge']:mullion?['mullion_glass_edge','glass_edge','mullion_glass_edge','glass_edge']:Array(4).fill('glass_edge');
    render(centre);
    for(let i=0;i<4;i++){
      const prev=(i+3)%4,next=(i+1)%4;
      const rot=p=>corner&&i===1?quarter(quarter(p,'z',1),'y',-1):corner&&i===2?quarter(quarter(p,'z',2),'y',-1):quarter(p,'z',i);
      if(flags[i][1])render(side[i],rot);else render(centreEnd[i]);
      if((flags[i][1]&&flags[prev][1])||(flags[i][0]&&flags[prev][2]))render('frame_end0',rot);
      if((flags[i][1]&&flags[next][1])||(flags[i][2]&&flags[next][0]))render(end1[i],rot);
      if(d.hasSecondary&&!flags[i][1]&&!flags[i][3])render(glassEdge[i],rot);
    }
    if(d.hasSecondary)render(corner?'corner_glass':'glass');
    return ok;
  }
  function decode(tag,block,ctx){
    ctx=ctx||{}; const warn=typeof ctx.warn==='function'?ctx.warn:()=>{};
    const named=typeof block==='string'&&/^architecturecraft:shape(?:se)?$/i.test(block);
    const unresolved=block==null||typeof block==='number'||(typeof block==='string'&&/^(?:legacy:\d+(?:\[.*\])?|\d+)?$/.test(block));
    const byEntity=unresolved&&tag&&tag.id==='gcewing.shape';
    if(!named&&!byEntity)return null;
    if(byEntity)warn('按方块实体 gcewing.shape 识别 ArchitectureCraft；旧版方块注册名未知。');
    if(!tag||typeof tag!=='object'){warn('ArchitectureCraft 构件缺少 TileEntity NBT');return {kind:'architecture',name:'ArchitectureCraft（缺少 NBT）',boxes:[],triangles:[],unsupported:true};}
    const shape=Number(tag.Shape??0),side=Number(tag.side??0),turn=Number(tag.turn??0),offset=Number(tag.offsetX??0),disconnected=Number(tag.Disconnected??0);
    if(![shape,side,turn,offset,disconnected].every(Number.isInteger)||side<0||side>5||turn<0||turn>3||offset < -128||offset>127){warn('ArchitectureCraft 的 Shape、side、turn 或 offsetX 无效');return {kind:'architecture',name:'ArchitectureCraft（数据无效）',boxes:[],triangles:[],unsupported:true};}
    const material=typeof ctx.material==='function'?ctx.material:(s,m)=>`${s}:${m}`;
    const base=material(tag.BaseName||'minecraft:planks',Number(tag.BaseData??0));
    const hasSecondary=typeof tag.Name2==='string'&&tag.Name2.length>0;
    const secondary=hasSecondary?material(tag.Name2,Number(tag.Data2??0)):base;
    const name=roofNames[shape]||windows[shape-30]||modelNames[shape]||(shape>=94&&shape<=112?'Slope '+shape:null);
    if(!name){warn('未知 ArchitectureCraft Shape 编号 '+shape);return {kind:'architecture',shape,name:'未知构件 '+shape,boxes:[],triangles:[],unsupported:true};}
    const d={kind:'architecture',name,shape,side,turn,offset,disconnected,base,secondary,hasSecondary};
    if(required(d).some(n=>!ctx.architecture?.models?.[n]))warn('ArchitectureCraft '+name+' 需要从本机 JAR 加载模型资源');
    return d;
  }
  function required(d){
    if(!d||d.kind!=='architecture')return [];
    if(d.shape>=30&&d.shape<=32){
      const a=['window_frame_side','window_frame_end0','window_frame_end1'];
      if(d.shape===31)a.push('window_corner_centre','window_corner_centre_end0','window_corner_centre_end2','window_corner_topbot','window_corner_topbot_end1');
      if(d.shape===32)a.push('window_mullion_centre','window_mullion_centre_end0','window_mullion_centre_end2','window_mullion_topbot');
      if(d.hasSecondary){a.push('window_glass_edge'); if(d.shape===31)a.push('window_corner_glass','window_corner_glass_edge');else {a.push('window_glass');if(d.shape===32)a.push('window_mullion_glass_edge');}}
      return a;
    }
    return modelNames[d.shape]?[modelNames[d.shape]]:[];
  }
  function resolve(d,neighbor,assets){
    const out={...d,boxes:[],triangles:[]};if(d.unsupported)return out;
    const s=d.shape;
    if(s<=6||s===112){
      const type=s===112?0:s, selected=roofBase[type].slice();
      const deltas=[[0,0,-1],[1,0,0],[0,0,1],[-1,0,0]];
      for(let i=0;i<4;i++){
        const world=rotate(deltas[i],d.side,d.turn),n=neighbor?.(...world);
        const allowed=type===0?(i===0?[3,4]:i===2?[5,6]:[]):type===1?[3,4]:type===2?[5,6]:type===3||type===4?[0,1,2,3,4]:[0,2,5,6];
        if(!linked(d,n,world)||!allowed.includes(n.shape))continue;
        const [remove,add]=roofDelta[type][i];
        for(const face of remove){const at=selected.indexOf(face);if(at>=0)selected.splice(at,1);}
        selected.push(...add);
      }
      for(const index of selected){
        const face=roofFaces[index],points=[];
        for(let i=1;i<face.length;i+=3)points.push(point(Number(face[i])/2,Number(face[i+1])/2,Number(face[i+2])/2));
        const material=face[0]==='s'?d.secondary:d.base;
        for(let i=1;i+1<points.length;i++)tri(out,d,points[0],points[i],points[i+1],material);
      }
    } else if(s>=94&&s<=111){
      const index=(s-94)%9,[high,low]=slopeHeights[index];
      roofSlope(out,d,low,high,index===2?low+.33333:high);
    } else if(s>=30&&s<=32){if(!windowGeometry(out,d,neighbor,assets))out.missingAssets=true;}
    else if(modelNames[s]){if(!emitModel(out,d,assets,modelNames[s]))out.missingAssets=true;}
    return out;
  }
  return {decode,resolve,required};
})();

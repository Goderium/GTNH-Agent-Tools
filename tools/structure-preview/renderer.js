// One instanced quad per merged face. No scene graph, per-cube buffers or network assets.
function createRenderer(canvas) {
  const gl = canvas.getContext("webgl2",{alpha:false,antialias:false,preserveDrawingBuffer:false});
  if (!gl) throw Error("需要 WebGL 2。请在启用硬件加速的浏览器中打开离线页。");
  const driver=gl.getExtension("WEBGL_debug_renderer_info");
  const software=!!driver && /swiftshader|llvmpipe|software|basic render|lavapipe|softpipe/i.test(
    gl.getParameter(driver.UNMASKED_RENDERER_WEBGL));
  // Older integrations can still load the mesh renderer without grid-ray.js.
  const rays=typeof visibleGrid==="function"?visibleGrid(gl):null;
  let gridFailed=false,dragFailed=false;
  let staticScene=false,quadCount=0,skip=null,details=null,detailPass=null,trace;
  function program(vert, frag) {
    const p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER,vert],[gl.FRAGMENT_SHADER,frag]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, "#version 300 es\nprecision highp float;\nprecision highp int;\n"+source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(p,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
    const u = {};
    for (let i=0; i<gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS); i++) {
      const key = gl.getActiveUniform(p,i).name;
      u[key] = gl.getUniformLocation(p,key);
    }
    return () => {gl.useProgram(p); return u;};
  }
  const screen = `
    out vec2 uv;
    void main(){
      uv=vec2(gl_VertexID==1?2.:0.,gl_VertexID==2?2.:0.);
      gl_Position=vec4(uv*2.-1.,0.,1.);
    }`;
  const camera = `
    uint materialIndex(uint flags){return (flags&255u)|((flags>>29u)<<8u);}
    uniform vec3 rightV,upV,eye,target;
    uniform vec2 span;
    uniform float farZ;
    vec4 project(vec3 pos){
      vec3 d=pos-target;
      return vec4(2.*vec2(dot(d,rightV),dot(d,upV))/span,-dot(d,eye)/farZ,1.);
    }`;
  const backdrop=`
    uniform vec3 low,high;
    uniform vec4 ground;
    vec4 sky(vec2 p,vec2 pixelStep){
      vec3 c=mix(low,high,max(0.,1.-1.48*length(p*vec2(.92,1.1))));
      if(eye.y>.015 && ground.w>0.){
        vec3 ray=target+rightV*p.x*span.x+upV*p.y*span.y;
        vec2 pos=ray.xz+eye.xz*((ground.y-ray.y)/eye.y);
        vec2 b=pos-ground.xz;
        float dist=length(b)/ground.w;
        float pitch=exp2(floor(log2(max(span.y/22.,1.))));
        vec2 unit=pos/pitch;
        #ifdef GRID_RAY
        // Analytic derivatives also work inside a divergent window branch.
        vec2 dx=(rightV.xz-eye.xz*(rightV.y/eye.y))*pixelStep.x;
        vec2 dy=(upV.xz-eye.xz*(upV.y/eye.y))*pixelStep.y;
        vec2 footprint=(abs(dx)+abs(dy))/pitch;
        #else
        vec2 footprint=fwidth(unit);
        #endif
        vec2 edge=abs(fract(unit-.5)-.5)/max(footprint,vec2(.0001));
        float grid=(1.-min(min(edge.x,edge.y),1.))*exp(-.65*dist*dist)*min(1.,eye.y*4.);
        c=mix(c,high+.13,.22*grid);
        c*=1.-.30*exp(-4.*dist*dist);
      }
      return vec4(c,0.);
    }`;
  const background = program(screen,camera+backdrop+`
    in vec2 uv;
    out vec4 color;
    void main(){color=sky(uv-.5,vec2(0.));}`);
  const faceVertex = camera+`
    layout(location=0) in uvec3 rect;
    uniform uvec3 size;
    uniform vec3 origin,pivot;
    uniform vec2 angle;
    uniform highp sampler2D palette;
    uniform highp usampler2D surfaceMap;
    uniform int compactMode;
    flat out uvec4 surface;
    flat out uvec2 cover;
    flat out float shade;
    flat out vec3 dayNormal;
    flat out vec4 tint;
    flat out vec2 extent;
    flat out uvec3 address;
    flat out vec4 mask;
    out vec2 uv;
    vec3 spin(vec3 p){return vec3(p.x*angle.x-p.z*angle.y,p.y,p.z*angle.x+p.x*angle.y);}
    void main(){
      uint j=rect.x, flags=rect.y, face=(flags>>16u)&7u;
      int a=int(face/2u),b=(a+1)%3,c=(a+2)%3;
      uvec3 strides=uvec3(1u,size.x,size.x*size.y);
      address=uvec3(j,strides[b],strides[c]);
      vec3 pos=vec3(uvec3(j%size.x,(j/size.x)%size.y,j/strides.z))+origin;
      vec3 normal=vec3(0.);
      normal[a]=(face&1u)==0u?1.:-1.;
      extent=vec2(rect.z&65535u,rect.z>>16u);
      uv=vec2(gl_VertexID&1,gl_VertexID>>1)*extent;
      pos[a]+=.5*normal[a];
      pos[b]+=uv.x-.5;
      pos[c]+=uv.y-.5;
      gl_Position=project(pivot+spin(pos-pivot));
      vec3 n=spin(normal);
      dayNormal=n;
      tint=texelFetch(palette,ivec2(materialIndex(flags),(flags>>8u)&255u),0);
      float diffuse=.78+.28*dot(n,normalize(vec3(-.55,.92,-.48)))+.12*abs(dot(eye,n));
      uvec4 map=texelFetch(surfaceMap,ivec2(face,materialIndex(flags)),0);
      cover=map.ba;
      bool replaceTile=compactMode!=0 && (map.b&1u)!=0u;
      uint layer=replaceTile ? 1u+(compactMode==2 ? ((flags>>23u)&63u) : 0u) : map.r;
      surface=uvec4(layer,map.g,face,replaceTile?1u:0u);
      shade=mix(diffuse,1.45,tint.a);
      mask=vec4((flags>>19u)&1u,(flags>>20u)&1u,(flags>>21u)&1u,(flags>>22u)&1u);
    }`;
  const facePixel=`
    #ifdef GRID_RAY
    uniform highp usampler2D hitGrid;
    uniform highp sampler2D detailPlanes;
    uniform vec2 gridPixel;
    uniform highp sampler2D palette;
    uniform highp usampler2D surfaceMap;
    uniform vec3 origin;
    uniform int compactMode;
    #else
    flat in vec4 tint;
    flat in vec2 extent;
    flat in uvec3 address;
    flat in vec4 mask;
    in vec2 uv;
    flat in uvec4 surface;
    flat in uvec2 cover;
    flat in float shade;
    flat in vec3 dayNormal;
    #endif
    uniform uint selected;
    uniform uvec3 size;
    uniform highp sampler2D lightField;
    uniform bool daylight;
    uniform float exposure;
    vec2 levels(uint at){
      uint code=uint(texelFetch(lightField,ivec2(at&4095u,at>>12u),0).r*255.+.5);
      return vec2(code>>4u,code&15u)/15.;
    }
    vec3 dayColor(uint at,uint face,vec3 n,float emissive){
      uint step=face<2u?1u:face<4u?size.x:size.x*size.y;
      uint adjacent=(face&1u)==0u?at+step:at-step;
      // Glass and other open shapes also see the light in their own cell.
      vec2 level=max(levels(adjacent),levels(at));
      vec2 light=level/(2.1-1.1*level);
      vec3 sky=vec3(.96,.97,1.)*light.x;
      vec3 lamp=vec3(1.,.91,.76)*light.y;
      vec3 indirect=.21+.79*max(sky,lamp);
      // Squared normal weights interpolate the six axial shades on ramps.
      float axis=dot(n*n,vec3(.60,n.y<0.?.50:1.,.80));
      return mix(indirect*axis,vec3(1.),emissive);
    }
    uniform highp sampler2DArray pixels;
    uniform bool picking,through,fast,textured,unlit;
    uniform float accumulation;
    layout(location=0) out vec4 color;
    layout(location=1) out float weight;
    vec2 tileUV(vec2 point,uint side,bool compactTile){
      return side<=1u ? vec2(side==0u?-point.y:point.y,-point.x) :
             side<=3u ? vec2(point.y,(side==2u || compactTile)?point.x:-point.x) :
                        vec2(side==4u?point.x:-point.x,-point.y);
    }
    #ifdef GRID_RAY
    vec4 shadeHit(uvec2 hit,out float faceDepth,out float opacity){
      uint index=hit.x&33554431u,face=hit.x>>25u,flags=hit.y;
      bool shaped=(hit.x&0x40000000u)!=0u;
      vec4 plane=vec4(0.);
      if(shaped){
        uint planeId=((hit.x>>25u)&31u)|(((flags>>16u)&8191u)<<5u);
        plane=texelFetch(detailPlanes,ivec2(planeId&1023u,planeId>>10u),0);
        int dir=abs(plane.x)>abs(plane.y)?0:1;
        if(abs(plane.z)>abs(plane[dir]))dir=2;
        face=uint(dir*2+(plane[dir]<0.?1:0));
        flags&=0xe000ffffu;
      }
      int a=int(face/2u),b=(a+1)%3,other=(a+2)%3;
      vec3 center=vec3(uvec3(index%size.x,index/size.x%size.y,index/(size.x*size.y)))+origin;
      vec2 pixel=gridPixel;
      vec2 q=gl_FragCoord.xy*pixel-.5*span;
      vec3 delta=target-center+rightV*q.x+upV*q.y;
      float signN=(face&1u)==0u?1.:-1.;
      if(!shaped){plane[a]=signN;plane.w=.5;}
      float denom=dot(plane.xyz,eye);
      float depth=(plane.w-dot(delta,plane.xyz))/denom;
      faceDepth=.5-.5*depth/farZ;
      vec3 pos=delta+eye*depth;
      vec2 uv=clamp(vec2(pos[b],pos[other])+.5,vec2(0.),vec2(.999999));
      // Derivatives within the face, even across a material boundary.
      vec2 slope=vec2(eye[b],eye[other])/denom;
      vec2 du=(vec2(rightV[b],rightV[other])-dot(rightV,plane.xyz)*slope)*pixel.x;
      vec2 dv=(vec2(upV[b],upV[other])-dot(upV,plane.xyz)*slope)*pixel.y;
      vec2 extent=vec2(1.);
      vec4 tint=texelFetch(palette,ivec2(materialIndex(flags),(flags>>8u)&255u),0);
      uvec4 map=texelFetch(surfaceMap,ivec2(face,materialIndex(flags)),0);
      uvec2 cover=map.ba;
      bool replaceTile=compactMode!=0 && (map.b&1u)!=0u;
      uint layer=replaceTile ? 1u+(compactMode==2 ? ((flags>>23u)&63u) : 0u) : map.r;
      uvec4 surface=uvec4(layer,map.g,face,replaceTile?1u:0u);
      float diffuse=.78+.28*dot(plane.xyz,normalize(vec3(-.55,.92,-.48)))+.12*abs(denom);
      float shade=mix(diffuse,1.45,tint.a);
      vec4 mask=vec4((flags>>19u)&1u,(flags>>20u)&1u,(flags>>21u)&1u,(flags>>22u)&1u);
    #else
    void main(){
      vec2 cell=clamp(floor(uv),vec2(0.),extent-1.);
      uint index=address.x+uint(cell.x)*address.y+uint(cell.y)*address.z;
      #endif
      bool porous=(cover.x&2u)!=0u;
      #ifndef GRID_RAY
      weight=0.;
      if(picking){
        if(through && porous)discard;
        color=vec4(uvec4(index,index>>8u,index>>16u,index>>24u)&255u)/255.;
        return;
      }
      #endif
      vec3 c=tint.rgb;
      uint side=surface.z;
      bool hasTile=textured && surface.x!=0u;
      float alpha=float(cover.y)/255.;
      if(hasTile){
        // Orient the original 2/16 pane-edge strip along each horizontal arm.
        vec2 tc=tileUV(uv,side,surface.w!=0u);
        bool swapAxis=(cover.x&16u)!=0u && abs(uv.y-.5)>abs(uv.x-.5);
        if(swapAxis)tc=tileUV(uv.yx,side,false);
        #ifdef GRID_RAY
        vec4 material=textureGrad(pixels,vec3(tc,float(surface.x)),tileUV(swapAxis?du.yx:du,side,surface.w!=0u),tileUV(swapAxis?dv.yx:dv,side,surface.w!=0u));
        #else
        vec4 material=texture(pixels,vec3(tc,float(surface.x)));
        #endif
        if(porous)alpha*=material.a;
        vec3 pigment=material.rgb/max(material.a,1./255.);
        if((cover.x&8u)!=0u)pigment*=tint.rgb;
        c=mix(c,pigment,(porous ? 1. : material.a)*(1.-.58*tint.a));
      }else if((cover.x&4u)!=0u){
        vec2 p=abs(fract(uv)-.5);
        if(max(p.x,p.y)<.405)alpha=0.;
      }
      if(porous && alpha>0.)alpha=mix(alpha,1.,tint.a*.87);
      #ifdef GRID_RAY
      opacity=alpha;
      if(alpha<=0.)return vec4(0.);
      #else
      if(alpha<=0. || ((alpha<1.)!=(accumulation>0.)))discard;
      #endif
      float glow=tint.a;
      if(!unlit && daylight){
        #ifdef GRID_RAY
        vec3 norm=plane.xyz;
        #else
        vec3 norm=dayNormal;
        #endif
        c*=dayColor(index,side,norm,min(1.,tint.a*1.35));
        glow*=.32;
      }else if(!unlit)c*=shade;
      if(!fast && !unlit){
        vec2 d=extent-uv;
        float ao=dot(mask,max(vec4(0.),1.-vec4(uv.x,d.x,uv.y,d.y)));
        #ifdef GRID_RAY
        vec2 aa=max(abs(du)+abs(dv),vec2(.00001));
        #else
        vec2 aa=max(fwidth(uv),vec2(.00001));
        #endif
        vec2 edge=min(fract(uv),1.-fract(uv))/aa;
        float line=(1.-smoothstep(.04,.64,min(edge.x,edge.y)))*
                   (1.-smoothstep(.07,.24,max(aa.x,aa.y)));
        float grain=fract(float(index%173u)*.61803);
        if(daylight)c*=1.-ao*.15;
        else if(surface.w!=0u)c*=1.-ao*.16;
        else c*=(1.015-.03*grain-(hasTile?.08:.21)*line)*(1.-ao*.16);
      }
      c*=exposure;
      if(index==selected) c=mix(c,vec3(1.,.66,.18),.86);
      #ifdef GRID_RAY
      return vec4(c,glow);
      #else
      color=vec4(c,glow);
      if(accumulation>0.){
        // Sum optical depths, independent of submission order. Preserve glow separately.
        weight=-log(max(.0001,1.-alpha))*accumulation;
        color*=weight;
      }
      #endif
    }
    #ifdef GRID_RAY
    void main(){
      uvec2 head=texelFetch(hitGrid,ivec2(gl_FragCoord.xy),0).rg;
      if(head.x==0u)discard;
      float depth,alpha;
      weight=0.;
      #ifdef GRID_WINDOWS
      if((head.x&0x80000000u)!=0u){
        // The ordered hits let us combine the same optical depths as the
        // two mesh passes without rasterizing a second fullscreen layer.
        uint first=head.x&0x7fffffffu,columns=uint(textureSize(hitGrid,0).x);
        vec4 layers=vec4(0.);
        float total=0.;
        for(uint i=0u;i<head.y;i++){
          uint at=first+i;
          uvec2 hit=texelFetch(hitGrid,ivec2(at%columns,at/columns),0).rg;
          vec4 paint=shadeHit(hit,depth,alpha);
          if(alpha>=1.){
            color=total>0.?mix(layers/total,paint,exp(-total)):paint;
            gl_FragDepth=depth;
            return;
          }
          if(alpha<=0.)continue;
          float density=-log(max(.0001,1.-alpha));
          layers+=paint*density;total+=density;
        }
        if(total<=0.)discard;
        color=mix(layers/total,sky(gl_FragCoord.xy*gridPixel/span-.5,gridPixel),exp(-total));
        gl_FragDepth=.999999;
        return;
      }
      #endif
      color=shadeHit(head,depth,alpha);
      gl_FragDepth=depth;
    }
    #endif`;
  const faces=program(faceVertex,facePixel);
  let gridFaces=null,gridWindows=null,windowsFailed=false;
  // While orbiting an opaque, static building, the mesh already encodes which
  // faces are visible. Skip texture, AO, motion and integer picking varyings.
  // This still submits the same rectangles at exactly the same coordinates.
  let solidDrag=null;
  function dragShader(){
    return program(camera+`
      layout(location=0) in uvec3 rect;
      uniform uvec3 size;
      uniform vec3 origin,normal,along,across,chosen;
      uniform highp sampler2D palette;
      uniform bool unlit;
      out vec3 rgb,delta;
      void main(){
        uint j=rect.x;
        vec3 p=vec3(uvec3(j%size.x,j/size.x%size.y,j/(size.x*size.y)))+origin;
        vec2 extent=vec2(rect.z&65535u,rect.z>>16u);
        vec2 d=vec2(gl_VertexID&1,gl_VertexID>>1)*extent-.5;
        vec3 onFace=p+along*d.x+across*d.y;
        gl_Position=project(onFace+normal*.5);
        vec4 tint=texelFetch(palette,ivec2(materialIndex(rect.y),(rect.y>>8u)&255u),0);
        float shade=.78+.28*dot(normal,normalize(vec3(-.55,.92,-.48)))+.12*abs(dot(eye,normal));
        rgb=unlit?tint.rgb:tint.rgb*mix(shade,1.45,tint.a);
        delta=onFace-chosen;
      }`,`
      in vec3 rgb,delta;
      out vec4 color;
      void main(){
        bool selected=all(lessThan(abs(delta),vec3(.5)));
        color=vec4(selected?mix(rgb,vec3(1.,.66,.18),.86):rgb,1.);
      }`);
  }
  const resolve = program(screen,`
    uniform sampler2D base,veil,density;
    uniform float scale;
    out vec4 color;
    void main(){
      ivec2 p=ivec2(gl_FragCoord.xy);
      vec4 back=texelFetch(base,p,0);
      float sum=texelFetch(density,p,0).r;
      vec4 front=texelFetch(veil,p,0)/max(sum,.000001);
      color=mix(front,back,exp(-sum/scale));
    }`);
  // All vertices in one guide have the same color. Keep it interpolated: on
  // ANGLE/D3D11 a flat varying can turn the lines after a strip into triangles.
  const guides = program(camera+`
    layout(location=0) in vec3 center;
    layout(location=1) in vec3 radius;
    layout(location=2) in vec3 tint;
    out vec4 line;
    uniform vec2 angle;
    uniform vec3 axisPoint;
    uniform int planeAxis;
    void main(){
      int axis=planeAxis<0?gl_VertexID/8:planeAxis;
      vec3 corner;
      int bits=planeAxis<0?gl_VertexID>>1:gl_VertexID;
      corner[axis]=planeAxis<0?float(gl_VertexID&1):.5;
      corner[(axis+1)%3]=float(bits&1);
      corner[(axis+2)%3]=float((bits>>1)&1);
      vec3 v=center-axisPoint+(corner*2.-1.)*radius;
      v.xz=mat2(angle,vec2(-angle.y,angle.x))*v.xz;
      gl_Position=project(axisPoint+v);
      line=vec4(tint,planeAxis<0?1.:.14);
    }`,`
    in vec4 line;
    out vec4 color;
    void main(){color=line;}
  `);
  // Display-only objects are depth-tested and never enter cell counts or the picking pass.
  const overlay = program(camera+`
    uniform vec3 center;
    uniform vec2 halfSize;
    out vec2 local;
    void main(){
      local=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;
      gl_Position=project(center+rightV*local.x*halfSize.x+upV*local.y*halfSize.y);
    }`,`
    in vec2 local;
    uniform float pulse;
    uniform bool person;
    out vec4 color;
    void main(){
      vec2 p=local;
      if(person){
        vec2 q=vec2(abs(p.x),p.y);
        vec3 c=vec3(.34,.47,.59);
        if(q.y>.52){
          if(q.x>.55)discard;
          c=(q.y<.84 && q.y>.69 && q.x<.46)?vec3(.16,.64,.86):vec3(.92,.91,.80);
        }else if(q.y<-.17){
          if(q.x>.60 || q.x<.045)discard;
          c=q.y<-.80?vec3(.18,.24,.30):vec3(.37,.52,.63);
        }else if(q.x>.96)discard;
        else if(q.x>.60 || abs(q.y-.22)<.1)c=vec3(.96,.72,.29);
        color=vec4(c,.1);
        return;
      }
      float r=length(p);
      if(r>1.)discard;
      float intensity=pulse*(1.-smoothstep(0.,1.,r));
      color=vec4(vec3(.32,.72,1.)*intensity,intensity);
    }`);
  const compose = program(screen,`
    in vec2 uv;
    uniform sampler2D image;
    out vec4 color;
    vec3 glow(float lod){
      vec4 v=textureLod(image,uv,lod);
      return v.rgb*v.a;
    }
    void main(){
      vec3 base=textureLod(image,uv,0.).rgb;
      color=vec4(base+.36*glow(2.4)+.55*glow(4.1)+.42*glow(5.5),1.);
    }`);

  const fbo=gl.createFramebuffer(), depth=gl.createRenderbuffer(), image=gl.createTexture();
  const palette=gl.createTexture(), surfaces=surfaceBank(gl);
  const batches=[];
  function newBatch() {
    const vao=gl.createVertexArray(), buffer=gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0,3,gl.UNSIGNED_INT,12,0);
    gl.vertexAttribDivisor(0,1);
    gl.bindVertexArray(null);
    return {vao,buffer,count:0,porous:0};
  }
  const wireVao=gl.createVertexArray(), wireBuffer=gl.createBuffer();
  gl.bindVertexArray(wireVao);
  gl.bindBuffer(gl.ARRAY_BUFFER,wireBuffer);
  for(let i=0;i<3;i++){
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i,3,gl.FLOAT,false,36,i*12);
    gl.vertexAttribDivisor(i,1);
  }
  gl.bindVertexArray(null);
  let previousMarkers=null, previousPlane=null, wireGroups=[];
  function drawGuides(scene, model, state, bind) {
    const {markers,sectionPlane:plane,selected}=state;
    if (!markers?.length && !plane && !selected) return;
    const g=bind(guides);
    gl.uniform1i(g.planeAxis,-1);
    function pose(follow){
      const angle=motionAngle(scene,state,follow);
      gl.uniform3fv(g.axisPoint,motionPivot(scene,follow));
      gl.uniform2f(g.angle,Math.cos(angle),Math.sin(angle));
    }
    gl.bindVertexArray(wireVao);
    if (previousMarkers!==markers || previousPlane!==plane) {
      previousMarkers=markers;
      previousPlane=plane;
      const count=(markers?.length || 0)+(plane?1:0);
      const data=new Float32Array(count*9);
      let n=0;
      const groups=new Map();
      for(const mark of markers || []){
        const follow=mark.motion || false;
        if(!groups.has(follow))groups.set(follow,[]);
        groups.get(follow).push(mark);
      }
      wireGroups=[];
      for(const [follow,group] of groups){
        wireGroups.push({follow,start:n*4,count:group.length});
        for(const {xyz,color} of group){
          const rgb=parseInt(color.slice(1),16);
          data.set(xyz,n);
          data.fill(.51,n+3,n+6);
          data[n+6]=(rgb>>16)/255;
          data[n+7]=((rgb>>8)&255)/255;
          data[n+8]=(rgb&255)/255;
          n+=9;
        }
      }
      if(plane){
        wireGroups.unshift({follow:false,start:n*4,count:1,fill:true});
        const {axis,level,lo=scene.lo,hi=scene.hi}=plane;
        for(let i=0;i<3;i++){
          data[n+i]=i===axis ? level : (lo[i]+hi[i])/2;
          data[n+i+3]=i===axis ? 0 : (hi[i]-lo[i]+1)/2;
        }
        data.set([.18,.9,1],n+6);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER,wireBuffer);
      gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
    }
    if(markers?.length || plane){
      gl.bindBuffer(gl.ARRAY_BUFFER,wireBuffer);
      for(const {follow,start,count,fill} of wireGroups){
        pose(follow);
        for(let i=0;i<3;i++)gl.vertexAttribPointer(i,3,gl.FLOAT,false,36,start+i*12);
        if(fill){
          gl.uniform1i(g.planeAxis,plane.axis);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,1);
          gl.disable(gl.BLEND);
          gl.uniform1i(g.planeAxis,-1);
        }
        gl.drawArraysInstanced(gl.LINES,0,24,count);
      }
    }
    gl.bindVertexArray(null);
    if(selected && model.grid[selected]){
      const part=scene.parts[model.grid[selected]>>model.partShift], follow=part.motion || !!part.rotor;
      pose(follow);
      gl.vertexAttrib3fv(0,model.xyz(selected));
      gl.vertexAttrib3f(1,.54,.54,.54);
      gl.vertexAttrib3f(2,1,.74,.13);
      gl.drawArrays(gl.LINES,0,24);
    }
  }
  gl.disable(gl.DITHER);
  let width=0, height=0, colors, paletteWidth, needsPalette=true, farZ;
  let transparent=false, layerWidth=0, layerHeight=0;
  const activeGroups=[];
  const layers=gl.createFramebuffer(), merged=gl.createFramebuffer();
  const veil=gl.createTexture(), density=gl.createTexture(), composite=gl.createTexture();
  const floating=!!gl.getExtension("EXT_color_buffer_float");
  const scale=floating ? 1 : .125;
  function complete() {
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error("帧缓冲初始化失败");
  }
  function attach(texture,slot,format=gl.RGBA8,channels=gl.RGBA,type=gl.UNSIGNED_BYTE){
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texImage2D(gl.TEXTURE_2D,0,format,width,height,0,channels,type,null);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,slot,gl.TEXTURE_2D,texture,0);
  }
  function prepareLayers(){
    if(layerWidth===width && layerHeight===height)return;
    gl.bindFramebuffer(gl.FRAMEBUFFER,layers);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
    const type=floating ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    attach(veil,gl.COLOR_ATTACHMENT0,floating ? gl.RGBA16F : gl.RGBA8,gl.RGBA,type);
    attach(density,gl.COLOR_ATTACHMENT1,floating ? gl.R16F : gl.R8,gl.RED,type);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
    complete();
    gl.bindFramebuffer(gl.FRAMEBUFFER,merged);
    attach(composite,gl.COLOR_ATTACHMENT0);
    complete();
    layerWidth=width;
    layerHeight=height;
  }
  function resize(w,h) {
    if (w===width && h===height) return;
    canvas.width=width=w;
    canvas.height=height=h;
    gl.viewport(0,0,w,h);
    gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
    gl.bindRenderbuffer(gl.RENDERBUFFER,depth);
    gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,w,h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
    attach(image,gl.COLOR_ATTACHMENT0);
    complete();
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  }
  const lightField=gl.createTexture();
  const maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const supportsDaylight=model=>typeof daylightMap==="function" && maxTexture>=4096 &&
    model.grid.length<=4096*maxTexture;
  let lightReady=false;
  function bindDaylight(scene,model){
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D,lightField);
    if(!lightReady){
      const data=daylightMap(scene,model,4096);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,4096,data.length/4096,0,gl.RED,gl.UNSIGNED_BYTE,data);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      lightReady=true;
    }
    gl.activeTexture(gl.TEXTURE0);
  }
  function upload(scene, mesh) {
    lightReady=false;
    const open=scene.materials.map(porous);
    staticScene=!scene.animation && !scene.parts.some(p=>p.motion || p.rotor);
    quadCount=mesh.faces.reduce((sum,a)=>sum+a.length/3,0)+(mesh.details?.triangles || 0)/2;
    skip=Uint8Array.from([false,...open]);
    scene.materials.forEach((m,i)=>{if(m.surface==="glass" && m.cullSame)skip[i+1]=2});
    rays?.reset();
    const hasOpen=open.some(Boolean);
    activeGroups.length=0;
    details=mesh.details?.count ? mesh.details : null;
    trace=undefined;
    if(details)detailPass ??= shapeRenderer(gl,program,camera,facePixel);
    transparent=detailPass?.upload(details) || false;
    previousMarkers=previousPlane=null;
    mesh.faces.forEach((data,i) => {
      const batch=batches[i] ||= newBatch();
      // Prefix the translucent instances once, so the extra pass only visits those.
      let prefix=0;
      if(hasOpen)for(let j=0;j<data.length;j+=3){
        if(!open[(data[j+1]&255)|((data[j+1]>>>29)<<8)])continue;
        if(j!==prefix)for(let s=0;s<3;s++){
          const item=data[j+s];
          data[j+s]=data[prefix+s];
          data[prefix+s]=item;
        }
        prefix+=3;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER,batch.buffer);
      gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
      batch.count=data.length/3;
      batch.porous=prefix/3;
      if(prefix)transparent=true;
    });
    paletteWidth=Math.max(256,scene.materials.length);
    colors=new Uint8Array(scene.parts.length*paletteWidth*4);
    const diagonal=Math.hypot(...offset(scene.hi,scene.lo));
    farZ=4*diagonal+128;
    const center=scene.lo.map((lo,i)=>(lo+scene.hi[i])/2);
    for(let k=0;k<mesh.faces.length;k+=6){
      if(!mesh.faces.slice(k,k+6).some(batch=>batch.length))continue;
      activeGroups.push(k/6);
    }
    // An external rotation axis may swing a small assembly well outside its static bounds.
    for(const part of scene.parts){
      const motion=part.motion || !!part.rotor;
      if(!motion)continue;
      const p=motionPivot(scene,motion);
      farZ=Math.max(farZ,4*Math.hypot(p[0]-center[0],p[2]-center[2])+2*diagonal+8);
    }
    needsPalette=true;
  }
  let lastUnlit=false;
  function paint(scene, lights, state) {
    gl.bindTexture(gl.TEXTURE_2D,palette);
    const unlit=state.lighting===false;
    if (!needsPalette && (!scene.animation || unlit) && lastUnlit===unlit) return;
    lastUnlit=unlit;
    scene.parts.forEach((part,p) => scene.materials.forEach((mat,m) => {
      const i=(p*paletteWidth+m)*4;
      const custom=state.style==="solid" && state.colors[m];
      let rgb=parseInt((custom || mat.color).slice(1),16), brightness=mat.glow || 0;
      if (mat.signal && !unlit) brightness=lights[mat.signal] || 0;
      const power=unlit?0:clamp(brightness,0,1);
      colors[i]=Math.min(255,(rgb>>16)+power*42);
      colors[i+1]=Math.min(255,((rgb>>8)&255)+power*65);
      colors[i+2]=Math.min(255,(rgb&255)+power*84);
      colors[i+3]=255*power;
    }));
    if(needsPalette){
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,paletteWidth,scene.parts.length,0,gl.RGBA,gl.UNSIGNED_BYTE,colors);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    } else gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,paletteWidth,scene.parts.length,gl.RGBA,gl.UNSIGNED_BYTE,colors);
    needsPalette=false;
  }
  function gridMode(state){
    return !!rays && !gridFailed && staticScene &&
      (state.renderer==="grid" || (state.renderer!=="mesh" && software && quadCount>=18000));
  }
  function draw(scene, model, state, theme, fast=false, pick=null, exporting=false) {
    const cam=cameraFor(scene,state,width/height);
    let grid=!pick && gridMode(state);
    if((pick || grid) && staticScene && rays && trace===undefined)
      trace=details && typeof shapeRays==="function"?shapeRays(model,details):null;
    if(pick && staticScene && rays && (!details || trace?.complete)){
      return castGrid(model,cam,width,height,null,pick[0],pick[1],pick[2]?skip:null,null,null,trace);
    }
    let windows=grid && transparent && (!details || trace?.complete) && !windowsFailed && !(scene.player && state.player);
    if(windows && !gridWindows){
      try{gridWindows=program(screen,camera+"\n#define GRID_RAY\n#define GRID_WINDOWS\n"+backdrop+facePixel)}
      catch(e){windows=false;windowsFailed=true;console.warn("透明表面切回合并面",e)}
    }
    // Keep per-face depth testing when the player intersects a window stack
    // or the number of intersections exceeds the bounded list.
    let traced=grid?trace:null;
    const prepare=()=>rays.prepare(scene,model,cam,width,height,fast || state.lighting===false,
      transparent?skip:null,windows,traced);
    cam.panes=grid?prepare():-1;
    windows=cam.panes>=0;
    if(grid && !windows && !gridFaces){
      try{gridFaces=program(screen,camera+"\n#define GRID_RAY\n"+facePixel)}
      catch(e){grid=false;gridFailed=true;console.warn("体素投射不可用，已切回合并面",e)}
    }
    const adjustable=staticScene && state.lighting!==false && !pick;
    const daylight=adjustable && state.lightMode==="daylight" && supportsDaylight(model);
    const exposure=adjustable?(state.exposure ?? 100)/100:1;
    if(daylight)bindDaylight(scene,model);
    let simple=!daylight && exposure===1 && !dragFailed && fast && !details && !grid && staticScene && !transparent && state.style==="solid" && !pick && !exporting;
    if(simple && !solidDrag){
      try{solidDrag=dragShader()}
      catch(e){simple=false;dragFailed=true;console.warn("拖动时沿用完整着色器",e)}
    }
    if(!grid)traced=null;
    cam.method=grid?"grid":"mesh";
    cam.traced=!!traced;
    cam.drawn=0;
    const separate=transparent && !windows;
    const fx=scene.animation, pivot=fx?.pivot || [0,0,0];
    const unlit=state.lighting===false;
    const lights=state.assembled || unlit?{}:lighting(state.clock,fx);

    const bloom=!unlit && !fast && state.glow && !pick;
    const bind = use => {
      const u=use();
      gl.uniform3fv(u.rightV,cam.right);
      gl.uniform3fv(u.upV,cam.up);
      gl.uniform3fv(u.eye,cam.eye);
      gl.uniform3fv(u.target,cam.target);
      gl.uniform2f(u.span,cam.width,cam.height);
      gl.uniform1f(u.farZ,farZ);
      return u;
    };
    if(!pick && separate)prepareLayers();
    gl.bindFramebuffer(gl.FRAMEBUFFER,bloom || pick || separate ? fbo : null);
    if(pick){
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(pick[0],pick[1],1,1);
    }
    gl.clearColor(0,0,0,0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    function setBackdrop(u){
      gl.uniform3fv(u.low,theme.low);
      gl.uniform3fv(u.high,theme.high);
      const {lo,hi}=scene;
      gl.uniform4f(u.ground,(lo[0]+hi[0])/2,lo[1]-.51,(lo[2]+hi[2])/2,
                   state.ground?Math.max(hi[0]-lo[0],hi[2]-lo[2],3):0);
    }
    if (!pick) {
      setBackdrop(bind(background));
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    gl.enable(gl.DEPTH_TEST);
    function bindMaterial(shader){
      const u=bind(shader);
      gl.uniform3uiv(u.size,model.size);
      gl.uniform3fv(u.origin,model.origin);
      gl.uniform1i(u.unlit,unlit);
      if(simple)return u;
      surfaces.bind();
      gl.uniform1i(u.daylight,daylight);
      gl.uniform1f(u.exposure,exposure);
      gl.uniform1i(u.lightField,daylight?5:0);
      gl.uniform1i(u.surfaceMap,1);
      gl.uniform1i(u.pixels,2);

      const compactMode=state.style==="compact"?2:state.style==="single"?1:0;
      gl.uniform1i(u.compactMode,compactMode);
      gl.uniform1i(u.textured,state.style==="texture" || compactMode!==0);
      gl.uniform1ui(u.selected,exporting ? 0 : state.selected);
      gl.uniform1i(u.picking,!!pick);
      gl.uniform1i(u.fast,fast || unlit);
      gl.uniform1i(u.through,!!pick?.[2]);
      return u;
    }
    let u=bindMaterial(windows?gridWindows:grid?gridFaces:simple?solidDrag:faces);
    paint(scene,lights,state);
    function drawGroups(layer) {
      gl.uniform1f(u.accumulation,layer ? scale : 0);
      for(const i of activeGroups){
        const motion=model.motions[i];
        const a=motionAngle(scene,state,motion), dir=turn(cam.eye,-a);
        gl.uniform3fv(u.pivot,motionPivot(scene,motion));
        gl.uniform2f(u.angle,Math.cos(a),Math.sin(a));
        for(let axis=0;axis<3;axis++){
          if(Math.abs(dir[axis])<1e-7)continue;
          const batch=batches[i*6+axis*2+(dir[axis]<0?1:0)];
          const count=layer || grid ? batch.porous : batch.count;
          if(!count)continue;
          cam.drawn+=count;
          gl.bindVertexArray(batch.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
        }
      }
      gl.bindVertexArray(null);
    }
    if(simple){
      gl.uniform3fv(u.chosen,state.selected?model.xyz(state.selected):model.origin);
      const axes=[[1,0,0],[0,1,0],[0,0,1]];
      for(let a=0;a<3;a++){
        if(Math.abs(cam.eye[a])<1e-7)continue;
        const sign=cam.eye[a]<0?-1:1,batch=batches[2*a+(sign<0?1:0)];
        if(!batch.count)continue;
        gl.uniform3fv(u.normal,axes[a].map(v=>v*sign));
        gl.uniform3fv(u.along,axes[(a+1)%3]);
        gl.uniform3fv(u.across,axes[(a+2)%3]);
        gl.bindVertexArray(batch.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,batch.count);
        cam.drawn+=batch.count;
      }
      gl.bindVertexArray(null);
    }else if(grid){
      if(windows)setBackdrop(u);
      gl.uniform1i(u.hitGrid,3);
      gl.uniform1i(u.detailPlanes,traced?4:0);
      gl.uniform2f(u.gridPixel,cam.width/width,cam.height/height);
      gl.uniform1f(u.accumulation,0);
      gl.drawArrays(gl.TRIANGLES,0,3);
      if(separate){
        u=bindMaterial(faces);
        drawGroups(false);
      }
    }else drawGroups(false);
    if(details && (!traced?.complete || separate))detailPass.draw(bindMaterial,scene,model,state,cam,0,traced);
    if(pick){
      const pixel=new Uint8Array(4);
      gl.readPixels(pick[0],pick[1],1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      return new DataView(pixel.buffer).getUint32(0,true);
    }
    if (scene.player && state.player) {
      const u=bind(overlay);
      gl.uniform1i(u.person,1);
      gl.uniform3fv(u.center,add(scene.player,[0,.9,0]));
      gl.uniform2f(u.halfSize,.43,.9);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    }
    if (!unlit && !state.assembled && fx?.effect==="pulse" && !state.hidden.has(fx.owner) && state.axis<0 && state.effects) {
      const u=bind(overlay);
      gl.uniform1i(u.person,0);
      gl.uniform3fv(u.center,pivot);
      gl.uniform2f(u.halfSize,1.5,1.5);
      gl.uniform1f(u.pulse,lights.pulse);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      gl.disable(gl.BLEND);
    }
    if(separate){
      // Share the solid depth buffer, so glass never bleeds through solid foreground.
      gl.bindFramebuffer(gl.FRAMEBUFFER,layers);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE);
      u=bindMaterial(faces);
      drawGroups(true);
      if(details)detailPass.draw(bindMaterial,scene,model,state,cam,scale);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.disable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER,bloom ? merged : null);
      const r=resolve();
      gl.uniform1f(r.scale,scale);
      gl.uniform1i(r.veil,1);
      gl.uniform1i(r.density,2);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D,veil);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D,density);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,image);
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    gl.disable(gl.DEPTH_TEST);
    if (bloom) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.bindTexture(gl.TEXTURE_2D,separate ? composite : image);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
      compose();
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    if(!exporting)drawGuides(scene,model,state,bind);
    return cam;
  }
  return {upload,resize,draw,gridMode,software,supportsDaylight,setSurfaces:surfaces.load,recolor(){needsPalette=true}};
}

// The regular and shaped passes share the palette, lighting, selection, depth
// buffer and two-pass transparency. Only vertex expansion is different.
function shapeRenderer(gl,program,camera,facePixel){
  const vertex=camera+`
    layout(location=0) in vec3 corner;
    layout(location=1) in vec3 normal;
    layout(location=2) in float packedFace;
    layout(location=3) in uvec2 instance;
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
      uint info=uint(packedFace);
      if(((info>>14u)&instance.y&63u)!=0u){gl_Position=vec4(2.,2.,2.,1.);return;}
      uint j=instance.x,m=info&2047u,face=(info>>11u)&7u;
      int a=int(face/2u),b=(a+1)%3,c=(a+2)%3;
      vec3 center=vec3(uvec3(j%size.x,j/size.x%size.y,j/(size.x*size.y)))+origin;
      gl_Position=project(pivot+spin(center+corner-pivot));
      vec3 n=spin(normal);
      dayNormal=n;
      address=uvec3(j,0u,0u);
      extent=vec2(1.);
      mask=vec4(0.);
      uv=vec2(corner[b],corner[c])+.5;
      tint=texelFetch(palette,ivec2(m,instance.y>>8u),0);
      float diffuse=.78+.28*dot(n,normalize(vec3(-.55,.92,-.48)))+.12*abs(dot(eye,n));
      uvec4 map=texelFetch(surfaceMap,ivec2(face,m),0);
      cover=map.ba;
      bool replaceTile=compactMode!=0 && (map.b&1u)!=0u;
      surface=uvec4(replaceTile?1u:map.r,map.g,face,replaceTile?1u:0u);
      shade=mix(diffuse,1.45,tint.a);
    }`;
  const vao=gl.createVertexArray(),vertices=gl.createBuffer(),instances=gl.createBuffer();
  let shader,batches=[];
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER,vertices);
  for(let i=0;i<3;i++){
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i,i===2?1:3,gl.FLOAT,false,28,i*12);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER,instances);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribIPointer(3,2,gl.UNSIGNED_INT,8,0);
  gl.vertexAttribDivisor(3,1);
  gl.bindVertexArray(null);
  function upload(details){
    batches=details?.groups || [];
    const starts=new Map();
    let floats=0,open=false;
    for(const group of batches){
      const {tpl}=group;
      if(!starts.has(tpl)){
        starts.set(tpl,floats);
        floats+=tpl.vertices.length;
      }
      group.first=starts.get(tpl)/7;
      open ||= tpl.open;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER,vertices);
    const mesh=new Float32Array(floats);
    for(const [tpl,offset] of starts)mesh.set(tpl.vertices,offset);
    gl.bufferData(gl.ARRAY_BUFFER,mesh,gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER,instances);
    gl.bufferData(gl.ARRAY_BUFFER,details?.instances || 0,gl.STATIC_DRAW);
    return open;
  }
  function draw(bind,scene,model,state,cam,amount,traced=null){
    if(!batches.length)return;
    shader ??= program(vertex,facePixel);
    const u=bind(shader);
    gl.uniform1f(u.accumulation,amount);
    gl.bindVertexArray(vao);
    gl.enable(gl.CULL_FACE);
    gl.bindBuffer(gl.ARRAY_BUFFER,instances);
    let previous=-1;
    for(const g of batches){
      if(!g.tpl.open && (amount || traced?.includes(g.tpl)))continue;
      if(g.motion!==previous){
        previous=g.motion;
        const motion=model.motions[previous],a=motionAngle(scene,state,motion);
        gl.uniform3fv(u.pivot,motionPivot(scene,motion));
        gl.uniform2f(u.angle,Math.cos(a),Math.sin(a));
      }
      gl.vertexAttribIPointer(3,2,gl.UNSIGNED_INT,8,g.offset*8);
      gl.drawArraysInstanced(gl.TRIANGLES,g.first,g.tpl.triangles*3,g.count);
      cam.drawn+=g.tpl.triangles*g.count/2;
    }
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
  }
  return {upload,draw};
}

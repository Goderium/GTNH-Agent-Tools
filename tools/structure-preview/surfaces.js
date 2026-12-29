// WebGL +X, -X, +Y, -Y, +Z, -Z. A missing layer is the material's color.
const directions=["east","west","up","down","south","north"];

async function readSurfaces(scene){
  const images=[], layers=new Map(), table=new Uint8Array(6*scene.materials.length*4);
  const tiles=(scene.compact?.tiles || []).map(url=>{
    const img=new Image();
    img.src=url;
    return img;
  });
  // Prepare connected layers once, before generating mipmaps, so quadrant edges filter together.
  const variants=tiles.length ? compactFaces : [];
  for(const [m,mat] of scene.materials.entries()){
    for(const [face,side] of directions.entries()){
      const i=4*(6*m+face);
      // Pane edge PNGs have color only in their two centre columns.
      const edgeTile=(face===2 || face===3) && mat.faces?.[side] &&
        /(?:^|:)\w*glass_pane(?::\d+)?$/.test(mat.block || mat.canonicalBlock);
      table[i+2]=(mat.compact?1:0) | (porous(mat)?2:0) | (mat.surface==="frame"?4:0) | (mat.tintRGB!=null?8:0) | (edgeTile?16:0);
      table[i+3]=Math.round(255*(mat.opacity ?? (mat.surface==="glass" ? .32 : 1)));
      table[i+1]=mat.slot || 0;
      const url=mat.faces?.[side] || mat.texture;
      if(!url)continue;
      const tiles=mat.tiles || 1;
      const key=tiles+":"+url;
      if(!layers.has(key)){
        if(images.length+variants.length>=255)throw Error("含 CTM 在内，一个场景最多支持 255 个贴图层");
        const img=new Image();
        img.src=url;
        images.push({img,tiles});
        layers.set(key,images.length);
      }
      table[i]=variants.length+layers.get(key);
    }
  }
  await Promise.all([...images.map(({img})=>img),...tiles].map(img=>img.decode()));
  return {images,table,tiles,variants};
}

function surfaceBank(gl){
  const codes=gl.createTexture(), array=gl.createTexture();
  function bind(){
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D,codes);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY,array);
    gl.activeTexture(gl.TEXTURE0);
  }
  function load({images,table,tiles,variants}){
    bind();
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8UI,6,table.length/24,0,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,table);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.activeTexture(gl.TEXTURE2);
    const target=gl.TEXTURE_2D_ARRAY;
    const width=Math.max(16,tiles[0]?.naturalWidth || 0,...images.map(({img,tiles})=>img.naturalWidth/tiles));
    const size=Math.min(128,Math.ceil(width/2)*2);
    const canvas=document.createElement("canvas");
    canvas.width=canvas.height=size;
    const ctx=canvas.getContext("2d");
    ctx.imageSmoothingEnabled=false;
    gl.texImage3D(target,0,gl.RGBA8,size,size,images.length+variants.length+1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    // Filter coverage-weighted color so transparent texels do not darken distant windows.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
    for(const [i,pattern] of variants.entries()){
      ctx.clearRect(0,0,size,size);
      for(const [q,source] of pattern.entries()){
        const img=tiles[source], half=img.naturalWidth/2;
        const x=+(q===1 || q===2), y=+(q>=2);
        ctx.drawImage(img,x*half,y*half,half,half,x*size/2,y*size/2,size/2,size/2);
      }
      gl.texSubImage3D(target,0,0,0,i+1,size,size,1,gl.RGBA,gl.UNSIGNED_BYTE,canvas);
    }
    for(const [i,{img,tiles}] of images.entries()){
      const side=img.naturalWidth/tiles;
      ctx.clearRect(0,0,size,size);
      ctx.drawImage(img,0,0,side,side,0,0,size,size);
      gl.texSubImage3D(target,0,0,0,i+variants.length+1,size,size,1,gl.RGBA,gl.UNSIGNED_BYTE,canvas);
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
    gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(target);
    gl.activeTexture(gl.TEXTURE0);
  }
  return {load,bind};
}

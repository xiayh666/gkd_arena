import {BufferAttribute,BufferGeometry,Group,Mesh,MeshLambertMaterial,MeshStandardMaterial,Color,WebGLRenderer} from 'three';
import {loadGLB} from '../downloads/loadModel';

// The CAD meshes can have several million triangles. Keep the PROTO tree,
// names and joint origins intact, and simplify each solid once per URL.
// Authoring, collision data and the downloaded asset are never rewritten.
const cache = new Map<string,Promise<Group>>();
export function softwareGraphics(renderer:WebGLRenderer) {
  const gl=renderer.getContext(), debug=gl.getExtension('WEBGL_debug_renderer_info');
  return !!debug && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
}
export function motionModel(url:string,software=false) {
  const key=(software?'cpu:':'gpu:')+url;
  const hit=cache.get(key);
  if(hit)return hit;
  const source=loadGLB(url).then(async({scene})=>{
    const {MeshoptSimplifier:opt}=await import('meshoptimizer/simplifier');
    if(!opt.supported)return scene;
    await opt.ready;
    const parts:Mesh[]=[];
    let total=0;
    scene.traverse(node=>{
      if(!(node instanceof Mesh) || !node.geometry.index || Array.isArray(node.material))return;
      const p=node.geometry.attributes.position;
      if(!(p instanceof BufferAttribute) || !(p.array instanceof Float32Array) || p.itemSize!==3 ||
        node.geometry.attributes.uv || 'isSkinnedMesh' in node || node.geometry.groups.length)return;
      parts.push(node);
      total+=node.geometry.index.count;
    });
    const ratio=Math.min(1,3*(software?36000:72000)/total);
    if(ratio===1)return scene;
    let start=performance.now();
    for(const part of parts){
      const g=part.geometry;
      if(!g.index || g.index.count<=144)continue;
      const p=g.attributes.position.array as Float32Array;
      const target=Math.max(144,3*Math.floor(g.index.count*ratio/3));
      const original=Uint32Array.from(g.index.array as ArrayLike<number>);
      // Cluster dense CAD first. Then preserve visible boundaries and
      // retain small components even when they cannot meet the budget.
      const [coarse]=original.length>target*6
        ? opt.simplifySloppy(original,p,3,null,target*3,.006) : [original];
      let [indices]=opt.simplify(coarse.length?coarse:original,p,3,target,.025,['Permissive']);
      if(indices.length>target*1.6){
        const [clustered]=opt.simplifySloppy(indices,p,3,null,target,.04);
        if(clustered.length>=36)indices=clustered;
      }
      if(!indices.length)continue;
      const [map,count]=opt.compactMesh(indices);
      const positions=new Float32Array(count*3);
      for(let src=0;src<map.length;src++){
        const dst=map[src];
        if(dst<count)positions.set(p.subarray(src*3,src*3+3),dst*3);
      }
      part.geometry=new BufferGeometry()
        .setAttribute('position',new BufferAttribute(positions,3))
        .setIndex(new BufferAttribute(indices,1));
      if(performance.now()-start>12){
        await new Promise(resolve=>setTimeout(resolve,0));
        start=performance.now();
      }
    }
    return scene;
  });
  cache.set(key,source);
  source.catch(()=>cache.delete(key));
  return source;
}

const graphite=new Color('#737483');
export function motionMaterial(material:MeshStandardMaterial,software=false) {
  material.metalness=Math.min(material.metalness,.32);
  material.roughness=.5;
  if(material.color.getHSL({h:0,s:0,l:0}).l < .025)material.color.lerp(graphite,.37);
  // Software rasterization competes with the input thread. Keep flat CAD
  // lighting but avoid the cost of a full physical material per fragment.
  if(software && !material.map && !material.transparent)return new MeshLambertMaterial({
    color:material.color,emissive:material.emissive,side:material.side,
    flatShading:true,vertexColors:material.vertexColors,
  });
  return material;
}

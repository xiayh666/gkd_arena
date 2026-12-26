import {BufferAttribute,BufferGeometry,Group,Mesh,MeshLambertMaterial,MeshStandardMaterial,Color,WebGLRenderer} from 'three';
import * as Effect from 'effect/Effect';
import {SharedReads} from '../core/files';
import {fromPromise} from '../core/tasks';
import {sceneModel} from '../downloads/loadModel';

// The CAD meshes can have several million triangles. Keep the PROTO tree,
// names and joint origins intact, and simplify each immutable source once per mode.
// Authoring, collision data and the downloaded asset are never rewritten.
const cache = new WeakMap<Group, SharedReads<boolean, Group>>();
export function softwareGraphics(renderer:WebGLRenderer) {
  const gl=renderer.getContext(), debug=gl.getExtension('WEBGL_debug_renderer_info');
  return !!debug && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
}
export function motionModel(url:string,software=false) {
  return Effect.flatMap(sceneModel(url), original => {
    let versions = cache.get(original);
    if (!versions) cache.set(original, versions = new SharedReads<boolean, Group>('success'));
    return versions.read(software, simplify(original, software));
  });
}

function simplify(originalScene: Group, software: boolean) {
  return Effect.gen(function*() {
    const {MeshoptSimplifier:opt} = yield* fromPromise(() => import('meshoptimizer/simplifier'));
    if(!opt.supported)return originalScene;
    yield* fromPromise(() => opt.ready);
    // Replacing geometry must never change the authoring scene or the other GPU mode.
    const scene = originalScene.clone(true);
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
        yield* Effect.sleep(0);
        start=performance.now();
      }
    }
    return scene;
  });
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

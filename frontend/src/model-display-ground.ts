import * as T from 'three';
import {Reflector} from 'three/addons/objects/Reflector.js';
// One presentation ground for robot and device workspaces. Scale is geometric only;
// reflection strength, palette, grid divisions and render quality are shared.
export function createModelDisplayGround(scene:T.Scene,bottom:number,scale=1,resolution=1024){
 const floor=new Reflector(new T.PlaneGeometry(200*scale,200*scale),{textureWidth:resolution,textureHeight:resolution,clipBias:.001,color:0xffffff,multisample:0});
 floor.position.z=bottom-.002*scale;
 const material=floor.material as T.ShaderMaterial;
 material.fragmentShader=material.fragmentShader.replace('vec4( blendOverlay( base.rgb, color ), 1.0 )','vec4( mix( vec3(0.98, 0.96, 0.98), base.rgb, 0.22 ), 1.0 )');
 material.toneMapped=false;
 const grid=new T.GridHelper(8*scale,32,0xb8afc4,0xd9d2e0);grid.rotation.x=Math.PI/2;grid.position.z=bottom-.001*scale;
 const gridMaterial=grid.material as T.LineBasicMaterial;gridMaterial.transparent=true;gridMaterial.opacity=.65;
 scene.add(floor,grid);
 return {floor,grid,dispose(){scene.remove(floor,grid);grid.geometry.dispose();gridMaterial.dispose();floor.geometry.dispose();floor.dispose();}};
}

import type {VisualModel} from '../api';
import {defaultPaint} from './robot-definition';
import {LinearSRGBColorSpace,Mesh,MeshStandardMaterial} from 'three';
export function updateRobotColors(meshes:Mesh[],colors:Record<string,string>={},meshColors:Record<string,string>={}){
 for(const mesh of meshes){
  const material=mesh.material as MeshStandardMaterial;
  const color=meshColors[mesh.name]||colors[mesh.userData.protoPart];
  if(color)material.color.set(color);
  else if(mesh.userData.baseColor)material.color.copy(mesh.userData.baseColor);
 }
}

// Convert Webots swatches once, on an instance-owned clone. Standard glTF
// factors are already linear. Never transform the cached source material.
export function displayMaterial(source:MeshStandardMaterial,visual:Pick<VisualModel,'color_encoding'|'source_kind'>){
 const material=source.clone();
 const encoding=visual.color_encoding??(visual.source_kind==='webots_proto'?'srgb':'legacy');
 if(encoding==='srgb')material.color.set('#'+source.color.getHexString(LinearSRGBColorSpace));
 if(encoding==='legacy'){
  material.color.set(defaultPaint);
  material.metalness=.35;
  material.roughness=.42;
 }
 material.flatShading=true;
 return material;
}

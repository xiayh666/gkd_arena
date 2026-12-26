import {expect,test} from 'vitest';
import {BoxGeometry,Mesh,MeshStandardMaterial} from 'three';
import {updateRobotColors} from '@/robots/robot-materials';
// 网格覆盖优先于部件颜色，清除覆盖能恢复原色，不替换材质与几何。
test('updates colors in place and restores source colors',()=>{
 const geometry=new BoxGeometry(),material=new MeshStandardMaterial({color:'#123456'}),mesh=new Mesh(geometry,material);mesh.name='BODY';mesh.userData.protoPart='chassis';mesh.userData.baseColor=material.color.clone();
 updateRobotColors([mesh],{chassis:'#ff0000'},{BODY:'#00ff00'});expect(material.color.getHexString()).toBe('00ff00');
 updateRobotColors([mesh],{chassis:'#ff0000'});expect(material.color.getHexString()).toBe('ff0000');
 updateRobotColors([mesh]);expect(material.color.getHexString()).toBe('123456');expect(mesh.geometry).toBe(geometry);expect(mesh.material).toBe(material);geometry.dispose();material.dispose();
});

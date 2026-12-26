import {expect,test} from 'vitest';
import {Vector3} from 'three';
import {primitiveGeometry} from '@/scene/scene-primitives';
// 编辑器几何使用与物理世界同一米制尺寸，圆柱高度沿Z。
test('primitive dimensions preserve the shared scene frame',()=>{
 for(const [spec,expected] of [
  [{kind:'box',size_m:[1,2,3]},[1,2,3]],
  [{kind:'sphere',radius_m:0.5},[1,1,1]],
  [{kind:'cylinder',radius_m:0.5,height_m:2},[1,1,2]],
 ] as const){const geometry=primitiveGeometry(spec.kind==='box'?{kind:'box',size_m:[...spec.size_m]}:spec);geometry.computeBoundingBox();const actual=geometry.boundingBox!.getSize(new Vector3()).toArray();actual.forEach((n,i)=>expect(n).toBeCloseTo(expected[i]));geometry.dispose();}
});

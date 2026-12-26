import {expect,test} from 'vitest';
import {gridPixels,inflationPixels,previewInflation,heading,denoisePair,type NavigationSnapshot} from '@/navigation/navigation-view';
import {mppiDefaults} from '@/navigation/navigation-tuning';
test('inflation overlay distinguishes zero, soft costs and collision',()=>{
 const p=inflationPixels({width:3,height:1,resolution:.1,origin:[0,0],data:[0,100,255]});
 expect(p[3]).toBe(0);expect(p[7]).toBeGreaterThan(0);expect(p[8]).toBe(160);expect(p[11]).toBe(115);
});
test('idle inflation preview matches padded Euclidean A* cost for every cell',()=>{
 const grid={width:7,height:6,resolution:.1,origin:[0,0] as [number,number],data:Array(42).fill(0)};grid.data[3*7+4]=100;
 const snapshot={state:'tracking',support_grid:grid,current_obstacle_grid:grid} as unknown as NavigationSnapshot;
 const config={...mppiDefaults,radius:.1,margin:.4,obstacle_weight:.08};
 const result=previewInflation(snapshot,config)!;
 for(let y=0;y<6;y++)for(let x=0;x<7;x++){
  const d=Math.min(x+1,7-x,y+1,6-y,Math.hypot(x-4,y-3));
  const gap=d*.1-.1*Math.SQRT2/2-.1;
  const expected=gap<=0?255:gap<.4?1+Math.floor(253*Math.min(Math.log1p(.08*(.4/gap-1))/Math.log(101),1)):0;
  expect(result.data[y*7+x]).toBe(expected);
 }
 expect(previewInflation({...snapshot,state:'insufficient_matches'},config)).toBeNull();
});
// 源数据Y向上；Canvas上下翻转，黑白与未知的含义不能颠倒。
test('raster preserves black-white semantics and flips source rows',()=>{
 const p=gridPixels({width:2,height:2,resolution:.05,origin:[-1,-1],data:[100,0,-1,100]});
 expect([p[0],p[4],p[8],p[12]]).toEqual([190,28,28,255]);
 expect([p[3],p[7],p[11],p[15]]).toEqual([255,255,255,255]);
});
// 倒置安装保留机器人前向，不能把翻转当作平面转向。
test('inverted IMU retains planar forward direction',()=>{
 expect(heading([1,0,0,0])).toBeCloseTo(0);
 expect(heading([0,0,Math.SQRT1_2,Math.SQRT1_2])).toBeCloseTo(Math.PI/2);
});

// 已撤销命中使用独立差异色，未知仍为灰色，绝不伪装白色自由空间。
test('removed hits are highlighted without changing unknown and no-hit pixels',()=>{
 const original={width:3,height:1,resolution:.05,origin:[0,0] as [number,number],data:[100,-1,0]};
 const cleaned={...original,data:[-1,-1,0]};
 expect([...gridPixels(cleaned,original).slice(0,12)]).toEqual([182,93,13,255,190,190,190,255,255,255,255,255]);
 expect(gridPixels(cleaned)[0]).toBe(190);
});
// 同屏必须消费模型携带的原图，代次和超时不一致时撤销对照。
test('pairs only same-session fresh denoising results',()=>{
 const result={sequence:9,time_ns:900000000,generation:[1],resets:2,source_epoch:1,raw_grid:{data:[100]},grid:{data:[-1]}};
 const snapshot={state:'tracking',sequence:10,time_ns:1000000000,generation:[1],resets:2,source_epoch:1,denoise:{state:'ready',result}} as unknown as NavigationSnapshot;
 expect(denoisePair(snapshot)?.raw_grid.data).toEqual([100]);
 expect(denoisePair({...snapshot,source_epoch:2})).toBeNull();
 expect(denoisePair({...snapshot,time_ns:2000000001})).toBeNull();
 expect(denoisePair({...snapshot,state:'input_stale'})).toBeNull();
});

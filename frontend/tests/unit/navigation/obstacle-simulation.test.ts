import {describe,it,expect} from 'vitest';
import {decodeSimulation,validNoiseDensity} from '@/navigation/obstacle-simulation';
function packet(){const json=new TextEncoder().encode(JSON.stringify({width:1,height:1,point_count:1,hits:[100],geometry:[0],model:[0],cells:[{offset:0,count:1}]}));const offset=16+Math.ceil(json.length/4)*4,result=new ArrayBuffer(offset+8*4),view=new DataView(result);[0x32444e41,json.length,3,5].forEach((v,i)=>view.setUint32(i*4,v,true));new Uint8Array(result,16,json.length).set(json);new Float32Array(result,offset,8).set([1,2,3,1,2,3,0,.2]);return result;}
describe('在线去噪结果',()=>{
 // 地图和点云必须来自同一完整响应，不允许静默接受截断的数据。
 it('decodes matching map and binary point arrays',()=>{const value=decodeSimulation(packet());expect(Array.from(value.cloud)).toEqual([1,2,3]);expect(value.patches[4]).toBeCloseTo(.2);expect(value.meta.hits).toEqual([100]);});
 // 拒绝截断、错误魔数和非法数组布局，避免误画旧的或损坏的数据。
 it('rejects truncated or malformed frames',()=>{const good=packet();expect(()=>decodeSimulation(good.slice(0,-1))).toThrow();new DataView(good).setUint32(0,0,true);expect(()=>decodeSimulation(good)).toThrow();const invalid=packet();new DataView(invalid).setUint32(8,4,true);expect(()=>decodeSimulation(invalid)).toThrow();});
 // 零密度是有效对照，高密度和非有限数必须在客户端被拦截。
 it('bounds density while allowing zero',()=>{for(const n of [0,40,200])expect(validNoiseDensity(n)).toBe(true);for(const n of [-1,201,NaN,Infinity])expect(validNoiseDensity(n)).toBe(false);});
});

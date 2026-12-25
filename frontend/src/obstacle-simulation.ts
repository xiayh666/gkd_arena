export type ExperimentCell={x:number;y:number;offset:number;count:number;evidence_count:number;plane:number[]|null;keep_score:number;reference_obstacle:boolean;central_count:number};
export type ExperimentData={width:number;height:number;origin:number[];resolution:number;point_count:number;hits:number[];geometry:number[];model:number[];cells:ExperimentCell[];source:string;weights_sha256:string;threshold:number;generation?:{density:number;seed:number;noise_count:number;elapsed_ms:number;timings_ms?:{noise:number;features:number;network:number;pack:number};noise_sha256:string};report?:{injected_noise_points:number;field:{false_area_removed_fraction:number;observed_true_region_retention:number}}};
export type ExperimentLoaded={meta:ExperimentData;cloud:Float32Array;patches:Float32Array};
export function validNoiseDensity(n:number){return Number.isFinite(n)&&n>=0&&n<=200;}
export function decodeSimulation(bytes:ArrayBuffer):ExperimentLoaded{
 if(bytes.byteLength<16||bytes.byteLength>24*1024*1024)throw Error('推演结果大小异常');
 const header=new DataView(bytes),magic=header.getUint32(0,true),jsonLength=header.getUint32(4,true),cloudSize=header.getUint32(8,true),patchSize=header.getUint32(12,true),offset=16+Math.ceil(jsonLength/4)*4;
 if(magic!==0x32444e41||offset>bytes.byteLength||cloudSize%3||patchSize%5||offset+(cloudSize+patchSize)*4!==bytes.byteLength)throw Error('推演结果格式异常');
 const meta:ExperimentData=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,16,jsonLength)));
 const cells=meta.width*meta.height;
 if(meta.point_count*3!==cloudSize||!Number.isInteger(cells)||cells<1||cells>1_000_000||meta.hits.length!==cells||meta.geometry.length!==cells||meta.model.length!==cells||!Array.isArray(meta.cells)||meta.cells.some(c=>c.offset<0||c.count<0||(c.offset+c.count)*5>patchSize))throw Error('推演结果尺寸异常');
 return {meta,cloud:new Float32Array(bytes,offset,cloudSize),patches:new Float32Array(bytes,offset+cloudSize*4,patchSize)};
}

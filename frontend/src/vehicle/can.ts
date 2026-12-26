// The on-wire unit is a microsecond at the device. Browser receive times are
// used for liveness only. Never use the workstation clock to estimate bus Hz.
export interface Frame {
  us:number; bus:string; id:number; data:string;
  ext?:boolean; fd?:boolean; flags?:number; rtr?:boolean; dlc?:number; err?:boolean;
}
export interface Packet {seq:number;dropped:number;invalid:number;rows:Frame[]}
export const busName=/^(v?can|slcan)[0-9]{1,4}$/;
const frameBus=/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,14}$/;
export const captureLimit=50000;
const logLimit=100000;
export const maxFileBytes=24*1024*1024;
const fdLengths=new Set([12,16,20,24,32,48,64]);
const nat=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;

export function validFrame(f:Frame):boolean {
  if(!f||!nat(f.us)||!nat(f.id)||f.id>(f.ext||f.err?0x1fffffff:0x7ff)||typeof f.bus!=='string'||
    !frameBus.test(f.bus)||typeof f.data!=='string'||f.data.length>128||f.data.length%2!==0||
    !/^[0-9A-F]*$/.test(f.data))return false;
  if([f.rtr,f.ext,f.err,f.fd].some(v=>v!==undefined&&typeof v!=='boolean')||
    (f.flags!==undefined&&(!nat(f.flags)||f.flags>(f.fd?15:0)))||
    (f.dlc!==undefined&&(!nat(f.dlc)||f.dlc>(f.rtr?8:0)))||
    (f.err&&(f.ext||f.fd||f.rtr)))return false;
  if(f.rtr)return !f.fd&&f.data==='';
  return f.data.length<=16||!!f.fd&&fdLengths.has(f.data.length/2);
}

export function validPacket(p:Packet,previous:number):boolean {
  return !!p&&nat(p.seq)&&p.seq===previous+1&&nat(p.dropped)&&nat(p.invalid)&&
    Array.isArray(p.rows)&&p.rows.length<=192&&p.rows.every(validFrame);
}
export const frameKey=(f:Frame)=>[f.bus,f.id,f.err?'err':f.ext?'ext':'std',f.fd?'fd':f.rtr?'rtr':'data'].join('/');
export const hexId=(id:number,wide=false)=>id.toString(16).toUpperCase().padStart(wide?8:3,'0');
export const idText=(f:Frame)=>hexId(f.id+(f.err?0x20000000:0),f.ext||f.err);
export const bytes=(f:Frame)=>f.data.match(/../g)??[];
export function traceLine(f:Frame):string {
  const ts=Math.floor(f.us/1e6)+'.'+String(f.us%1e6).padStart(6,'0');
  const body=f.rtr?'R'+(f.dlc||''):(f.fd?'#'+(f.flags??0).toString(16).toUpperCase():'')+f.data;
  return '('+ts+') '+f.bus+' '+idText(f)+'#'+body;
}

export function parseLine(line:string):Frame|null {
  if(line.length>512)return null;
  const m=/^\s*\((\d+)\.(\d{1,9})\)\s+(\S+)\s+([a-f\d]{3}|[a-f\d]{8})#(?:(R)([0-8]?)|(?:#([a-f\d]))?([a-f\d]*))\s*$/i.exec(line);
  if(!m)return null;
  const raw=parseInt(m[4],16);
  if(raw>0x3fffffff)return null;
  const f:Frame={us:Number(m[1])*1e6+Number((m[2]+'000000').slice(0,6)),
    bus:m[3],id:raw&0x1fffffff,data:(m[8]??'').toUpperCase()};
  if(raw&0x20000000)f.err=true;
  else if(m[4].length===8)f.ext=true;
  if(m[7]){f.fd=true;f.flags=parseInt(m[7],16);}
  if(m[5]){f.rtr=true;f.dlc=Number(m[6]);}
  return validFrame(f)?f:null;
}

export function parseTrace(text:string) {
  if(text.length>maxFileBytes)throw Error('记录超过 24 MB，请截取一段再打开。');
  const frames:Frame[]=[];
  let invalid=0;
  for(const line of text.matchAll(/[^\r\n]+/g)){
    if(!line[0].trim())continue;
    const row=parseLine(line[0]);
    if(row)frames.push(row);else invalid++;
    if(frames.length>logLimit)throw Error('单次可回放 10 万帧，请截取一段再打开。');
  }
  if(!frames.length)throw Error('没有识别到 CAN 帧，请使用 candump -L 的日志。');
  frames.sort((a,b)=>a.us-b.us);
  return {frames,invalid};
}

export interface Reading {
  key:string;frame:Frame;count:number;seen:number;hz?:number;
  previous?:Frame;first:number;intervals:number;
}
export interface Snapshot {
  readings:Reading[];total:number;dropped:number;invalid:number;overflow:number;now:number;last?:number;
}
export const emptySnapshot=():Snapshot=>({readings:[],total:0,dropped:0,invalid:0,overflow:0,now:0});
/** Bounded trace plus a bounded index. Preserve exact wire order in exports.
 * A paused inspector holds a snapshot independent of future writes. */
export class Trace {
  private rows:Frame[]=[];
  private head=0;
  private readings=new Map<string,Reading>();
  private total=0;
  private overflow=0;
  private last?:number;
  dropped=0;
  invalid=0;
  constructor(private readonly capacity=captureLimit){}
  add(f:Frame,now:number) {
    if(this.rows.length<this.capacity)this.rows.push(f);
    else {this.rows[this.head]=f;this.head=(this.head+1)%this.capacity;}
    this.total++;
    this.last=now;
    const key=frameKey(f);
    let r=this.readings.get(key);
    if(!r){
      if(this.readings.size>=512){this.overflow++;return;}
      r={key,frame:f,count:0,seen:now,first:f.us,intervals:0};
      this.readings.set(key,r);
    }else{
      const gap=f.us-r.frame.us;
      if(gap<0||gap>2e6){
        r.hz=undefined;r.intervals=0;r.first=f.us;
      }else{
        r.intervals++;
        const duration=f.us-r.first;
        if(duration>0&&(duration>=250000||r.hz===undefined))r.hz=r.intervals*1e6/duration;
        if(duration>=250000){r.intervals=0;r.first=f.us;}
      }
      r.previous=r.frame;
    }
    r.count++;r.seen=now;r.frame=f;
  }
  snapshot(now:number):Snapshot {
    const readings=Array.from(this.readings.values(),r=>({...r}));
    readings.sort((a,b)=>a.frame.bus.localeCompare(b.frame.bus,undefined,{numeric:true})||
      a.frame.id-b.frame.id||a.key.localeCompare(b.key));
    return {readings,total:this.total,last:this.last,now,dropped:this.dropped,invalid:this.invalid,overflow:this.overflow};
  }
  frames(){
    return this.head?[...this.rows.slice(this.head),...this.rows.slice(0,this.head)]:this.rows.slice();
  }
  /** Read a short time series without copying the complete log every repaint. */
  series(key:string,limit=240) {
    const values:Frame[]=[];
    for(let i=this.rows.length-1;i>=0&&values.length<limit;i--){
      const f=this.rows[(this.head+i)%this.rows.length];
      if(frameKey(f)===key)values.push(f);
    }
    return values.reverse();
  }
}

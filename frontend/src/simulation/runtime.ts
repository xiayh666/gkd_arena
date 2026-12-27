import * as Effect from 'effect/Effect';
import {lifetime, listen} from '../core/lifetime';
import {poll} from '../core/tasks';
import type {Catalog, Definition, SceneDocument, SceneTransform, Status, Workspace} from '../api';
import {controllers,infantryVersion,navigationWorkers} from './engine';
import {parseTuning,tuningDraft} from '../navigation/navigation-tuning';
import {sharedGeometrySource, simulationMotors} from './assembly';
import {SimulationConsole, type ConsoleFeed, type LogLevel} from './console';
import {checkMotorFaultCommand, readMotorFaults, type MotorFaultCommand, type MotorFaultState} from './motorFaults';

export type SimResponse = (path:string, init?:RequestInit) => Promise<Response>;
export type BodyPose = {id:string; base:number[]; head?:number[]; q?:number[]; enabled?:boolean; program?:boolean;
  initializing?:boolean; navigation?:string;navigationError?:string|null; links?:{name:string;rest:number[];pose:number[]}[]};
export type SimulationFrame = {ms:number; paused:boolean; contacts:number; poses:BodyPose[]};
export type LiveView = {subscribe:(fn:(frame:SimulationFrame)=>void)=>()=>void};
type Phase = 'starting'|'running'|'stopped'|'failed';
type Listener = (frame:SimulationFrame) => void;
type Pending = (value?:unknown,error?:Error)=>void;

// Stored preview IDs also cover the prototype name, colours and editor
// metadata. These published variants share the base geometry and limits.
// The 2026-12-18 Heavy assembly has different DM feedback addresses.
const compatible = new Map([
  ['heavy@1.0.6',new Set(['21bba6a2452a45a8','b23c02ce8e9b6983'])],
]);
const sentryDenoise='e369d4d968b79c2b';

export function browserDocument(doc:SceneDocument, workspace:Workspace, catalog:Catalog) {
  const names = new Set<string>();
  function add({id, roll_rad = 0, pitch_rad = 0, scale}:SceneTransform & {id:string}) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || names.has(id)) throw Error('请检查场景中的实例标识');
    names.add(id);
    // Older workers apply translation and yaw but silently discard the other axes and scale.
    if (controllers?.transforms === 1) return;
    const unsupported = [];
    if (roll_rad !== 0) unsupported.push('X 轴旋转');
    if (pitch_rad !== 0) unsupported.push('Y 轴旋转');
    if (scale?.some(value => value !== 1)) unsupported.push('缩放');
    if (unsupported.length)
      throw Error('当前版本不支持 ' + id + ' 的' + unsupported.join('、') + '，请升级浏览器仿真模块后重试。');
  }
  const definitions:Definition[] = [];
  let requiresDamiaoDrives = false;
  const robots = doc.document.robots.map(instance=>{
    add(instance);
    const template = workspace.templates.find(t=>t.key===instance.template);
    if (!template || (instance.model_revision && template.model_revision!==instance.model_revision))
      throw Error('机器人引用有变化，请刷新后再启动仿真。');
    const {definition_id,version} = template;
    const infantry=definition_id==='infantry' && !!infantryVersion && version===infantryVersion;
    const heavy=definition_id==='heavy' && !!version && ['1.0.6','1.0.7'].includes(version);
    if (!infantry && !heavy)
      throw Error(instance.id+' 暂无浏览器电控。当前支持 Heavy 1.0.6、1.0.7'+
        (infantryVersion?'、Infantry '+infantryVersion:'')+' 和几何体场景。');
    const control=infantry?'roboctrl':'heavyctrl';
    const revision=template.model_revision??template.visual?.model_revision;
    const model=definition_id+'@'+version;
    const published = controllers?.revisions[model];
    const shared = template.visual?.geometry_revision !== undefined;
    const geometry = template.visual?.geometry_revision ?? revision;
    const matches = catalog.robots.filter(r=>r.definition_id===definition_id && r.version===version);
    const source = shared
      ? sharedGeometrySource(template, workspace.templates, matches, instance.model_revision, published)
      : matches.find(r=>r.instance_id===instance.id && r.visual?.model_revision===geometry)
      ?? matches.find(r=>r.visual?.model_revision===geometry)
      ?? matches.find(r=>r.instance_id===instance.id) ?? matches[0];
    const lidar=infantry && !!controllers?.lidar && (geometry===controllers.lidar||geometry===sentryDenoise);
    if (!geometry || (shared && !source) ||
      (!lidar && published !== geometry && !compatible.get(model)?.has(geometry)))
      throw Error(instance.id+' 使用的 '+definition_id+' '+version+' 装配（'+(revision||'缺少修订号')+'）尚未适配浏览器仿真。');
    if (!source?.remotes.some(r=>r.name==='operator' && r.serial_port===(infantry?'serial1':'operator')))
      throw Error(instance.id+' 缺少对应版本的遥控器定义，请刷新项目。');
    const {motors, requiresDrives} = simulationMotors(template, source, geometry);
    requiresDamiaoDrives ||= requiresDrives;
    definitions.push({...source, motors, instance_id:instance.id, visual:template.visual ?? source.visual});
    const programs = instance.programs ?? template.programs;
    if (programs.some(name=>name!==control && name!=='observer' && !(lidar&&name==='navigation')))
      throw Error(instance.id+' 含浏览器尚未支持的程序，请在实例程序中取消选择后重试。');
    return {...instance, programs, control, definition:definition_id, version,lidar,
      denoise:lidar && (revision===sentryDenoise || template.key.includes('denoise')||doc.document.id==='navigation-denoise'),
      motors};
  });
  for (const object of doc.document.objects??[]) add(object);
  const extras = catalog.robots.filter(r=>!definitions.some(d=>r.definition_id===d.definition_id && r.version===d.version));
  return {document:{...doc.document,robots},catalog:{...catalog,scene_id:doc.document.id,robots:[...definitions,...extras]},
    ...(requiresDamiaoDrives ? {requiresDamiaoDrives:true} : {})};
}

let generation = 0;

// All commands, including release, are addressed to this immutable scene
// instance. No command falls through to the desktop transport on failure.
export class BrowserSimulation implements LiveView {
  readonly generation = Date.now()+'-'+(++generation)+'-1';
  private readonly worker:Worker;
  private readonly listeners = new Set<Listener>();
  private readonly pending = new Map<number,Pending>();
  private readonly console:SimulationConsole;
  readonly logs: ConsoleFeed;
  private seq = 0;
  private phase:Phase = 'starting';
  private lastFrame?:SimulationFrame;
  private lastUpdate = performance.now();
  private readonly release: () => void;
  private failure?:string;
  private readonly programs = new Map<string,{running:boolean;restarts:number;navigation?:string;
    navigationError?:string|null;navigationRestarts:number}>();
  private hidden = false;
  private manualPause = false;
  private faults?: readonly MotorFaultState[];
  private faultSeq = 0;
  constructor(takeWorker:()=>Worker, readonly input:ReturnType<typeof browserDocument>, private change:()=>void,
    private failed:(message:string)=>void, logLevel:LogLevel = 'info', saveLevel?:(level:LogLevel) => void) {
    const extra=input.document.robots.some(r=>r.lidar)?navigationWorkers():{};
    this.worker = takeWorker();
    this.console = new SimulationConsole(level => {
      this.worker.postMessage({type:'log-level', level});
      saveLevel?.(level);
    }, logLevel);
    this.logs = this.console;
    this.worker.onerror = event=>{
      event.preventDefault();
      this.fail(event.message || '仿真模块加载失败，请刷新后重试。');
    };
    this.worker.onmessageerror = ()=>this.fail('浏览器无法读取仿真数据。');
    let needsDriveSupport = !!input.requiresDamiaoDrives;
    this.worker.onmessage = ({data})=>{
      if (this.closed) return;
      if (data.type==='control-log') {
        if (!['stdout','stderr','warning'].includes(data.stream) || typeof data.text !== 'string' ||
            !this.input.document.robots.some(robot => robot.id === data.robot)) return;
        this.console.append(data.robot, data.stream, data.text);
        return;
      }
      if (data.type==='error') return this.fail(data.error);
      if (needsDriveSupport && (data.type === 'ready' || data.type === 'frame')) {
        if (data.type !== 'ready' || data.damiaoDrives !== true)
          return this.fail('当前仿真模块不支持这套达妙驱动配置，请升级浏览器仿真模块后重试。');
        needsDriveSupport = false;
      }
      if (data.type==='prepared') {
        this.lastUpdate = performance.now();
      } else if (data.type==='ready') {
        this.lastUpdate = performance.now();
        if (data.motorFaults === 1 && this.phase === 'starting') this.faults = [];
        this.visibility();
      } else if (data.type==='motor-faults') {
        // A slow tab can receive an acknowledgement after its UI request
        // timed out. The worker still owns the truth for this run.
        if (!this.faults || !this.faultSeq || data.seq !== this.faultSeq) return;
        this.faultSeq = 0;
        try {
          this.faults = readMotorFaults(this.input.document.robots, data.result);
        } catch {
          this.pending.get(data.seq)?.(undefined, Error('无法确认仿真电机的故障状态。'));
          return;
        }
        this.change();
        this.pending.get(data.seq)?.(data.result);
      } else if (data.type==='frame') {
        this.lastUpdate = performance.now();
        this.lastFrame = data;
        let changed = this.phase==='starting';
        for (const p of data.poses as BodyPose[]) if (p.program!==undefined) {
          const program = this.programs.get(p.id);
          if (!program || program.running!==p.program || program.navigation!==p.navigation ||
              program.navigationError!==p.navigationError) {
            this.programs.set(p.id,{running:p.program,restarts:program?.restarts??0,navigation:p.navigation,
              navigationError:p.navigationError,navigationRestarts:program?.navigationRestarts??0});
            changed = true;
          }
        }
        this.phase = 'running';
        for (const show of this.listeners) show(data);
        if (changed) this.change();
      } else if (data.seq === this.faultSeq && this.faultSeq) {
        this.faultSeq = 0;
        this.pending.get(data.seq)?.(undefined, Error(data.error || '无法确认仿真电机的故障状态。'));
      } else {
        this.pending.get(data.seq)?.(data.result, data.error?Error(data.error):undefined);
      }
    };
    // The runtime owns one Worker and its listeners. Keep the hot frame
    // callback synchronous and schedule the lower-frequency liveness check.
    const monitor = Effect.sync(() => {
      if (this.phase === 'running' && this.paused) return;
      if (performance.now() - this.lastUpdate > (this.phase === 'starting' ? 60000 : 3500))
        this.fail('仿真引擎没有响应，已停止。');
    });
    const worker = this.worker, visibility = this.visibility, pagehide = this.pagehide;
    this.release = lifetime(Effect.gen(function*() {
      yield* Effect.addFinalizer(() => Effect.sync(() => worker.terminate()));
      yield* listen(document, 'visibilitychange', visibility);
      yield* listen(window, 'pagehide', pagehide);
      yield* Effect.delay(poll(monitor, 1000), 1000);
    }));
    try {
      this.worker.postMessage({...input.document,...extra,logLevel});
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private pagehide = ()=>{this.close();this.change();};
  private visibility = ()=>{
    this.hidden = document.hidden;
    if (this.phase==='running' || this.hidden) this.setClock();
  };
  private setClock() {
    if (this.closed) return;
    this.lastUpdate = performance.now();
    try {
      this.worker.postMessage({type:'pause',paused:this.paused});
    } catch {
      return this.fail('浏览器仿真通信失败。');
    }
    this.change();
  }
  get paused() {return this.manualPause || this.hidden;}
  get closed() {return this.phase==='stopped'||this.phase==='failed';}
  get error() {return this.failure;}
  get motorFaults() {return this.phase === 'running' ? this.faults : undefined;}
  togglePause = ()=>{
    if (this.phase!=='running') return;
    this.manualPause = !this.manualPause;
    this.setClock();
  };
  get scene():Status['scene'] {
    const running = this.phase==='running';
    return {
      id:this.input.document.id, phase:this.phase, physics_running:running && !this.paused,
      competition_enabled:false,
      robots:this.input.document.robots.map(r=>{
        const source = this.input.catalog.robots.find(d=>d.instance_id===r.id)!;
        const program = this.programs.get(r.id);
        return {
          instance_id:r.id, definition_id:r.definition, phase:this.phase,
          environment_running:running, devices_ready:running,
          failure:this.failure??null,
          isolation:{generation:this.generation,can_buses:source.can_buses,serial_ports:source.serial_ports},
          programs:[{id:r.control,phase:program?.running && running?'running':'stopped',
            restart_count:program?.restarts??0,error:null},...(r.lidar?[{id:'navigation',
              phase:running?program?.navigation??'stopped':'stopped',restart_count:program?.navigationRestarts??0,
              error:program?.navigationError??null}]:[])],
        };
      }),
    };
  }
  subscribe = (fn:Listener)=>{
    this.listeners.add(fn);
    if (this.lastFrame) fn(this.lastFrame);
    return ()=>{this.listeners.delete(fn);};
  };
  private fail(message:string) {
    if (this.closed) return;
    this.failure = message;
    this.close();
    this.phase = 'failed';
    this.failed(message);
    this.change();
  }
  close() {
    if (this.closed) return;
    this.phase='stopped';
    this.release();
    this.console.close();
    for (const finish of this.pending.values()) finish(undefined, Error('仿真已停止'));
    this.listeners.clear();
    this.faultSeq=0;
    this.faults=undefined;
    this.lastFrame=undefined;
  }
  check = async()=>{
    if (this.phase!=='running' || this.paused) throw Error('请先启动或继续浏览器仿真。');
  };
  private async call(robot:string,type:string,body:unknown,signal:AbortSignal) {
    signal.throwIfAborted();
    if (this.closed || this.phase!=='running' || !this.programs.has(robot))
      throw Error('当前场景未绑定此机器人');
    if (this.paused && (type==='remote' || type==='program')) throw Error('浏览器仿真已暂停。');
    return this.request({robot,type,body},signal);
  }
  private async request(message:{robot?:string;type:string;body:unknown}, signal:AbortSignal) {
    signal.throwIfAborted();
    const seq = ++this.seq;
    if (message.type === 'motor-faults') this.faultSeq = seq;
    const result = await new Promise<unknown>((resolve,reject)=>{
      const abort = ()=>finish(undefined,signal.reason);
      const finish:Pending = (data,error)=>{
        this.pending.delete(seq);
        signal.removeEventListener('abort',abort);
        if (error) reject(error);
        else resolve(data);
      };
      this.pending.set(seq,finish);
      signal.addEventListener('abort',abort,{once:true});
      try {
        this.worker.postMessage({seq,...message,sentAt:performance.timeOrigin+performance.now()});
      } catch (error) {
        finish(undefined, error instanceof Error ? error : Error('浏览器仿真通信失败。'));
      }
    });
    // Even a synchronous acknowledgement can race a stop, a project change
    // or revocation of the account that owned this worker.
    signal.throwIfAborted();
    if (this.closed) throw Error('仿真已停止');
    return result;
  }
  // A simulation-only worker message. This operation has no URL and cannot
  // be routed through the desktop or vehicle transports.
  motorFault = async (command:MotorFaultCommand, signal:AbortSignal) => {
    if (!this.motorFaults) throw Error('当前仿真未提供电机故障模拟。');
    if (this.pending.has(this.faultSeq)) throw Error('正在更新仿真电机故障。');
    checkMotorFaultCommand(this.input.document.robots, command);
    await this.request({type:'motor-faults',body:command}, AbortSignal.any([signal, AbortSignal.timeout(2500)]));
  };
  program = async(path:string, signal?: AbortSignal)=>{
    const match = /^robots\/([a-zA-Z0-9_-]+)\/programs\/(heavyctrl|roboctrl|navigation)\/(start|stop|restart)$/.exec(path);
    if (!match) throw Error('不支持的程序操作');
    const [,instance,control,action] = match;
    const nav=control==='navigation';
    if(!this.input.document.robots.some(r=>r.id===instance && (nav?r.lidar:r.control===control)))
      throw Error('程序与当前实例不匹配');
    await this.call(instance,nav?'navigation-program':'program',action,
      signal ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500));
    // The request may have been acknowledged just before the owner retired.
    signal?.throwIfAborted();
    if (this.closed) throw Error('仿真已停止');
    const program = this.programs.get(instance);
    if (program && action==='restart') ++program[nav?'navigationRestarts':'restarts'];
    this.change();
  };
  response:SimResponse = async(path,init={})=>{
    const method = init.method??'GET';
    const signal = init.signal??AbortSignal.timeout(1500);
    const match = /^\/api\/v1\/robots\/([a-zA-Z0-9_-]+)\/(.+)$/.exec(path);
    if (!match) throw Error('无效的仿真请求');
    const [,robot,target] = match;
    let result;
    if (method==='GET' && target==='navigation'){
      const snapshot=await this.call(robot,'navigation',null,signal) as string;
      const scale=this.input.document.robots.find(instance=>instance.id===robot)?.scale?.[0] ?? 1;
      const header=JSON.stringify({runtime_generation:this.generation,available:snapshot!=='null',reason:'',
        robot_scale:scale===1?undefined:scale});
      return new Response(header.slice(0,-1)+',"snapshot":'+snapshot+'}',{headers:{'Content-Type':'application/json'}});
    }else if(method==='POST' && target==='navigation/mission' && typeof init.body==='string'){
      const mission=JSON.parse(init.body);
      if(mission.runtime_generation!==this.generation)throw Error('场景已重新启动，请重新选择路线。');
      if(mission.enabled){
        // Only the running instance determines its footprint. A caller cannot
        // override the scale in a start or a live configuration update.
        const scale=this.input.document.robots.find(instance=>instance.id===robot)?.scale?.[0] ?? 1;
        const {config,errors}=parseTuning(tuningDraft(mission.config),scale);
        if(Object.keys(errors).length)throw Error(errors.radius ?? '请先修正导航参数。');
        mission.config=config;
      }
      result=await this.call(robot,'mission',mission,signal);
    }else if (method==='POST' && target==='remotes/operator' && typeof init.body==='string')
      result = await this.call(robot,'remote',JSON.parse(init.body),signal);
    else if (method==='GET' && (target==='arm-positions' || target==='electromagnets'))
      result = await this.call(robot,target,null,signal);
    else if (method==='GET' && target.startsWith('can/'+this.generation+'/') && /^\d+$/.test(target.split('/')[2]) && target.split('/').length===3)
      result = await this.call(robot,'can',Number(target.split('/')[2]),signal);
    else throw Error('当前仿真未提供此接口');
    return Response.json(result);
  };
}

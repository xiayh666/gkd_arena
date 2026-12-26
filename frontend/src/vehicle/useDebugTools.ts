import * as Effect from 'effect/Effect';
import {lifetime, listen} from '../core/lifetime';
import {offlineEditor} from '../simulation/engine';
import {useCallback,useEffect,useMemo,useState,useSyncExternalStore} from 'react';
import type {Model} from 'flexlayout-react';
import type {Catalog,Definition} from '../api';
import type {RobotEntity} from '../scene/scene-objects';
import {robotKey} from '../robots/robot-definition';
import {AgentLink} from './agent';
import {mountedId} from './registry';
import {useDevices} from './useDevices';
import {openDebugTool,type DebugTool} from './tools';
import {bindings} from './feedback';
import {SimulationLink} from './simulation';
import type {SimResponse} from '../simulation/runtime';

type Input={id:string;name:string;robot:Definition;instance?:string;generation?:string;buses:string[]};
export function useDebugTools(project:string,catalog:Catalog|null,layout:Model,instances:RobotEntity[]=[],highlighted?:RobotEntity,response?:SimResponse) {
  const registry=useDevices(!offlineEditor);
  const [motor,selectMotor]=useState<string>();
  const definitions=useMemo(()=>Array.from(new Map((catalog?.robots||[]).map(r=>[robotKey(r),r])).values()),[catalog]);
  const configured=definitions.flatMap(robot=>{
    const key=robotKey(robot);
    const id=mountedId(registry.scope,key);
    const device=registry.devices.find(d=>d.id===id);
    return device?[{id:key,robot,device}]:[];
  });
  const [sshId,setSSH]=useState<string>();
  const [pick,choose]=useState<string>();
  const ssh=configured.find(n=>n.id===sshId)??(!sshId?configured.find(n=>n.robot.definition_id===project)??configured[0]:undefined);
  const device=ssh?.device;
  const sshScope=JSON.stringify([project,registry.scope,ssh?.id,device?.id,device?.revision]);
  const link=useMemo(()=>new AgentLink(registry.scope,device),[sshScope]);
  const status=useSyncExternalStore(link.subscribe,link.snapshot);
  const connected=status.phase==='connected';
  useEffect(() => lifetime(Effect.gen(function*() {
    const leave = () => link.disconnect();
    yield* Effect.addFinalizer(() => Effect.sync(leave));
    yield* listen(window, 'pagehide', leave);
  })), [link]);
  const inputs:Input[]=instances.flatMap(r=>{
    if(!r.definition)return [];
    const isolation=r.runtime?.environment_running?r.runtime.isolation:undefined;
    return [{id:'sim:'+r.id,name:'仿真 · '+r.label,robot:r.definition,instance:r.id,
      generation:isolation?.generation,buses:isolation?.can_buses??r.definition.can_buses}];
  });
  for(const {id,robot,device} of configured){
    inputs.push({id:'nuc:'+id,name:'NUC · '+robot.definition_id+' / '+device.name,robot,buses:[]});
  }
  for(const robot of definitions){
    inputs.push({id:'file:'+robotKey(robot),name:'记录 · '+robot.definition_id+' '+(robot.version??''),robot,buses:[]});
  }
  const source=inputs.find(s=>s.id===pick)??(!pick?(inputs.find(s=>s.instance===highlighted?.id&&s.instance)??inputs[0]):undefined);
  const simulation=!!source?.instance;
  const fromNUC=source?.id.startsWith('nuc:')??false;
  const sourceMatches=source?.id==='nuc:'+ssh?.id;
  const robot=source?.robot;
  const mapping=useMemo(()=>bindings(robot,catalog?.device_models??[]),[robot,catalog]);
  const scope=JSON.stringify([project,source?.id,source?.generation,robot&&robotKey(robot),fromNUC?sshScope:null]);
  const capture=useMemo(()=>fromNUC&&sourceMatches?link:new SimulationLink(source?.instance&&source.generation?
    {instance:source.instance,generation:source.generation,buses:source.buses}:undefined,response),[scope,fromNUC&&sourceMatches,response]);
  const selectSource=(id:string)=>{
    if(id.startsWith('nuc:')&&status.phase==='offline')setSSH(id.slice(4));
    choose(id);selectMotor(undefined);
  };
  const open=useCallback((id:DebugTool,target?:RobotEntity,motor?:string)=>{
    if(target){
      if(id==='debug-frames'||id==='debug-motors'){
        choose('sim:'+target.id);selectMotor(motor);
      }else if(target.definition&&status.phase==='offline'){
        setSSH(robotKey(target.definition));
      }
    }else if(!pick&&(id==='debug-frames'||id==='debug-motors')&&source)choose(source.id);
    openDebugTool(layout,id);
  },[layout,status.phase,pick,source?.id]);
  return {project,layout,registry,ssh,sshId,configured,setSSH,device,robot,mapping,motor,selectMotor,link,status,connected,open,
    inputs,source,simulation,fromNUC,sourceMatches,scope,sshScope,capture,selectSource,
    readable:simulation?!!source?.generation:fromNUC&&sourceMatches&&connected,
    buses:simulation?source?.buses??[]:fromNUC&&sourceMatches?status.buses:[]};
}
export type DebugTools=ReturnType<typeof useDebugTools>;

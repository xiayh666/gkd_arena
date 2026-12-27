import * as Effect from 'effect/Effect';
import {useService} from '../ui/useService';
import {offlineEditor} from '../simulation/engine';
import {useCallback,useMemo,useState} from 'react';
import type {Model} from 'flexlayout-react';
import type {Catalog} from '../api';
import type {RobotEntity} from '../scene/scene-objects';
import {robotKey} from '../robots/robot-definition';
import {browserDebug} from './browserAgent';
import {DebugSession, idleDebug} from './debug';
import {useDevices} from './useDevices';
import {openDebugTool,type DebugTool} from './tools';
import {bindings} from './feedback';
import {simulationSource} from './simulation';
import type {SimResponse} from '../simulation/runtime';
import {debugSources} from './sources';

const changes = Effect.map(DebugSession, owner => owner.changes);
const connect = Effect.flatMap(DebugSession, owner => owner.connect);
const disconnect = Effect.flatMap(DebugSession, owner => owner.disconnect);
const stopShortcut = Effect.flatMap(DebugSession, owner => owner.stop);

export function useDebugTools(project:string,catalog:Catalog|null,layout:Model,instances:RobotEntity[]=[],highlighted?:RobotEntity,response?:SimResponse) {
  const [motor,selectMotor]=useState<string>();
  const definitions=useMemo(()=>Array.from(new Map((catalog?.robots||[]).map(r=>[robotKey(r),r])).values()),[catalog]);
  const registry=useDevices(!offlineEditor,definitions.map(robotKey));
  const [sshId,setSSH]=useState<string>();
  const [pick,choose]=useState<string>();
  const {configured,ssh,sshScope,device,inputs,source,simulation,fromNUC,sourceMatches,robot,scope}=
    debugSources(project,definitions,registry,instances,sshId,pick,highlighted?.id);
  const layer=useMemo(()=>device?browserDebug(registry.scope,device):null,[sshScope]);
  const {state:{status,link,shortcut}, dispatch}=useService(layer,changes,idleDebug);
  const connected=status.phase==='connected';
  const stop=useCallback(()=>dispatch(stopShortcut),[dispatch]);
  // A stopped scene projects a fresh definition around the same assembly on
  // every render. Only changes to decoding inputs should retire its replay.
  const mapping=useMemo(()=>bindings(robot,catalog?.device_models??[]),
    [robot?.definition_id,robot?.version,robot?.motors,robot?.visual?.part_names,catalog?.device_models]);
  const agent=fromNUC&&sourceMatches?link:undefined;
  const read=simulation?response:undefined;
  const capture=useMemo(()=>agent?Effect.succeed(agent):simulationSource(source?.instance&&source.generation?
    {instance:source.instance,generation:source.generation,buses:source.buses}:undefined,read),[scope,agent,read]);
  const selectSource=(id:string)=>{
    if(id.startsWith('nuc:')&&status.phase==='offline')setSSH(id.slice(4));
    choose(id);selectMotor(undefined);
  };
  const open=useCallback((id:DebugTool,target?:RobotEntity,motor?:string)=>{
    if(target){
      if(id==='debug-frames'||id==='debug-motors'){
        choose('sim:'+target.id);selectMotor(motor);
      }else if(id!=='debug-heavy'&&target.definition&&status.phase==='offline'){
        setSSH(robotKey(target.definition));
      }
    }else if(!pick&&(id==='debug-frames'||id==='debug-motors')&&source)choose(source.id);
    openDebugTool(layout,id);
  },[layout,status.phase,pick,source?.id]);
  return {project,layout,registry,ssh,sshId,configured,setSSH,device,robot,mapping,motor,selectMotor,link,status,connected,open,
    connect:()=>dispatch(connect),disconnect:()=>dispatch(disconnect),shortcut,stopShortcut:stop,
    runShortcut:(id:string)=>dispatch(Effect.flatMap(DebugSession, owner=>owner.run(id))),
    inputs,source,simulation,fromNUC,sourceMatches,scope,sshScope,capture,selectSource,
    readable:simulation?!!source?.generation:fromNUC&&sourceMatches&&connected,
    buses:simulation?source?.buses??[]:fromNUC&&sourceMatches?status.buses:[]};
}
export type DebugTools=ReturnType<typeof useDebugTools>;

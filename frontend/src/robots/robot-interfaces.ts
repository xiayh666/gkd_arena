import type {Definition,InterfaceConfiguration,RobotVariantSpec,InterfaceConnection} from '../api';
export function interfaceConfiguration(definition:Definition,spec?:RobotVariantSpec|null):InterfaceConfiguration{
 return spec?.interfaces||definition.interfaces||{can:definition.can_buses.map(name=>({name,bitrate:1000000})),serial:definition.serial_ports.map(name=>({name,baud_rate:115200,data_bits:8,stop_bits:1,parity:'none'})),network:[],components:{},programs:{}};
}
export function resolveInterfaceDefinition(definition:Definition,spec?:RobotVariantSpec|null):Definition{
 if(!spec?.interfaces)return definition;
 const config=spec.interfaces;
 return {...definition,interfaces:config,can_buses:config.can.map(i=>i.name),serial_ports:config.serial.map(i=>i.name),motors:definition.motors.map(m=>{const c=config.components['motor:'+m.name];return c?{...m,bus:c.interface,id:c.address??m.id}:m;}),imus:definition.imus.map(i=>({...i,serial_port:config.components['imu:'+i.name]?.interface||i.serial_port})),remotes:definition.remotes.map(i=>({...i,serial_port:config.components['remote:'+i.name]?.interface||i.serial_port})),programs:definition.programs.map(p=>({...p,interfaces:config.programs[p.id]||p.interfaces||[]}))};
}
export interface ConnectedComponent {id:string;key:string;name:string;kind:'can'|'serial'|'network';connection?:InterfaceConnection}
export function interfaceComponents(definition:Definition,spec?:RobotVariantSpec|null):ConnectedComponent[]{
 const config=interfaceConfiguration(definition,spec),removed=spec?.removed_components||[];
 return [
  ...definition.motors.filter(m=>!removed.includes('motor:'+m.name)).map(m=>({id:'motor:'+m.name,key:'motor:'+m.name,name:spec?.component_names?.['motor:'+m.name]||m.name,kind:'can' as const,connection:config.components['motor:'+m.name]||{interface:m.bus,address:m.id}})),
  ...(['imus','remotes'] as const).flatMap((kind,index)=>definition[kind].filter(i=>!removed.includes((index?'remote:':'imu:')+i.name)).map(i=>{const key=(index?'remote:':'imu:')+i.name;return {id:key,key,name:spec?.component_names?.[key]||i.name,kind:'serial' as const,connection:config.components[key]||{interface:i.serial_port}};})),
  ...Object.entries(spec?.entries||{}).filter(([,e])=>e.kind==='component').map(([id,e])=>{const key=e.motor?'motor:'+e.motor.name:id;return {id,key,name:e.name,kind:e.motor?'can' as const:'network' as const,connection:config.components[key]||(e.motor?{interface:e.motor.bus,address:e.motor.id}:undefined)};}),
  ...[['camera:vision_camera','vision_camera','相机'],['video:dji_video_transmitter','dji_video_transmitter','图传']].filter(([id,node])=>!removed.includes(id)&&definition.visual?.nodes.includes(node)).map(([id,,name])=>({id,key:id,name:spec?.component_names?.[id]||name,kind:'network' as const,connection:config.components[id]})),
 ];
}
export function interfaceUsers(name:string,definition:Definition,spec?:RobotVariantSpec|null):string[]{
 const config=interfaceConfiguration(definition,spec);
 return [...interfaceComponents(definition,spec).filter(c=>c.connection?.interface===name).map(c=>c.name),...definition.programs.filter(p=>(config.programs[p.id]||p.interfaces||[]).includes(name)).map(p=>'程序 '+p.id)];
}
export function renameInterface(config:InterfaceConfiguration,oldName:string,newName:string,definition:Definition,spec?:RobotVariantSpec|null):InterfaceConfiguration{
 const components={...config.components},programs={...config.programs};
 for(const c of interfaceComponents(definition,spec))if(c.connection?.interface===oldName)components[c.key]={...c.connection,interface:newName};
 for(const p of definition.programs){const refs=programs[p.id]||p.interfaces||[];if(refs.includes(oldName))programs[p.id]=refs.map(i=>i===oldName?newName:i);}
 return {...config,can:config.can.map(i=>i.name===oldName?{...i,name:newName}:i),serial:config.serial.map(i=>i.name===oldName?{...i,name:newName}:i),network:config.network.map(i=>i.name===oldName?{...i,name:newName}:i),components,programs};
}

import {DropDownIcon, menuPosition} from '../ui/menu-trigger';
import {useRobotNuc} from '../vehicle/RobotNuc';
import {RobotPreviewModel as RobotModel} from '../downloads/ModelPreview';
import {useThumbnail} from '../downloads/thumbnail';
import {AssemblySteps,stages} from './RobotAssembly';
import {motorEditorDefinition} from '../devices/motor-joints';
import {damiaoRanges, isDamiao} from '../devices/damiao';
import DamiaoDriveFields from '../devices/DamiaoDriveFields';
import {variantModels} from './editing';
import {resolveRobot,robotComponents,type LoadedParts} from './robot-definition';
import {InspectorContext,PropertyTextField} from '../ui/InspectorContext';
import PropertySection from '../ui/PropertySection';
import {PropertyRows,PropertyRow} from '../ui/PropertyRows';
import {flushSync} from "react-dom";
import {useRobotInterfaces} from "./RobotInterfaces";
import ComponentDialog,{ComponentFields,componentKinds} from "./ComponentDialog";
import {otherPartOwners} from "../models/model-parts";
import type {ModelMarker} from "./RobotModel";
import {useVariantEditor} from "./useVariantEditor";
import ModuleTree from "./ModuleTree";
import {useProgramEditor} from "./useProgramEditor";
import ModelWorkspaceLayout from "../models/ModelWorkspaceLayout";

import {loadRobotLayout, saveRobotLayout, resetRobotLayout} from "./robot-layout";
import MotorIcon from "../devices/MotorIcon";
import { Suspense, useState, useEffect, useCallback, useRef } from "react";
import {
  Box,
  Button,
  Card,
  Chip,
  Divider,
  Stack,
  Typography,
  TextField,
  MenuItem,
  IconButton,
  Checkbox,
  FormControlLabel,
  Switch,
  Menu,
  ListItemIcon,
} from "@mui/material";
import { Box as HeadIcon, Cpu, Radio, RotateCw, Cable, Code, Palette, ChevronLeft, LayoutTemplate, Radar, Camera, Video, Plus, Pencil, Trash2 } from "lucide-react";
import type { Definition, DeviceModel } from "../api";
interface Module {
  id: string;
  name: string;
  kind: string;
  Icon: React.ComponentType<{ size?: number | string }>;
  values: Record<string, string>;
}
const nucId="nuc:onboard";
export function robotModules(d: Definition, components=robotComponents(d)): Module[] {
  return [
    {id:nucId,name:"车载 NUC",kind:"计算设备",Icon:Cpu,values:{}},
    ...components.map(({id,name,kind,properties,node})=>({
      id,name,kind:kind==='assembly'?'可拆组件':kind==='video'?'图传':'相机',
      Icon:kind==='assembly'?HeadIcon:kind==='video'?Video:Camera,
      values:properties??{名称:node},
    })),
    ...(d.visual?.hinges??[]).filter(h=>h.passive).map(h=>({
      id:'bearing:'+h.name,name:h.name,kind:'被动转轴',Icon:RotateCw,
      values:{转轴:h.axis.join(', '),'锚点 (m)':h.anchor.join(', ')},
    })),
    ...d.motors.map((m) => ({
      id: "motor:" + m.name,
      name: m.name,
      kind: "电机",
      Icon: MotorIcon,
      values: {
        名称: m.name,
        型号: m.model,
        总线: m.bus,
        地址: String(m.id),
        关节: m.joint,
      },
    })),
    ...d.imus.map((m) => ({
      id: "imu:" + m.name,
      name: m.name,
      kind: "IMU",
      Icon: Cpu,
      values: { 名称: m.name, 串口: m.serial_port },
    })),
    ...d.remotes.map((m) => ({
      id: "remote:" + m.name,
      name: m.name,
      kind: "遥控接收器",
      Icon: Radio,
      values: { 名称: m.name, 串口: m.serial_port },
    })),
    ...d.can_buses.map((name) => ({
      id: "can:" + name,
      name,
      kind: "CAN总线",
      Icon: Cable,
      values: { 名称: name },
    })),
    ...d.serial_ports.map((name) => ({
      id: "serial:" + name,
      name,
      kind: "串口",
      Icon: Cable,
      values: { 名称: name },
    })),
    ...d.programs.map((p) => ({
      id: "program:" + p.id,
      name: p.id,
      kind: "程序",
      Icon: Code,
      values: {
        名称: p.id,
        依赖: p.depends_on.join("、") || "无",
        关键程序: p.critical ? "是" : "否",
      },
    })),
  ];
}
export default function RobotDetails({
  definition: baseDefinition,
  assembling=false,finishAssembly,
  category = "component",
  onCategoryChange,
  deviceModels = [],
  onBack,
  active = true,
  onModelReady,
  onDefer,
  onModelError,
}: {
  definition: Definition;
  assembling?:boolean;finishAssembly?:()=>void;
  category?: string;
  onCategoryChange?: (category: string) => void;
  deviceModels?: DeviceModel[];
  onBack?: () => void;
  active?:boolean;
  onModelReady?:()=>void;
  onDefer?:()=>void;
  onModelError?:(message:string)=>void;
}) {
  const variantEditor = useVariantEditor(baseDefinition,deviceModels,assembling);
  const workflow=['interface','component','appearance','program'];
  const phase=workflow.indexOf(category);
  const [loaded,setLoaded]=useState<LoadedParts & {key:string}>();
  const receiveMeshParts=useCallback((groups:LoadedParts['groups'],colors:LoadedParts['colors'])=>{
    setLoaded({key:variantEditor.modelKey,groups,colors});
  },[variantEditor.modelKey]);
  const robot=resolveRobot(variantEditor.definition,variantEditor.spec,loaded?.key===variantEditor.modelKey?loaded:undefined);
  const {definition:d,colors:appearanceColors}=robot;
  const poster=useThumbnail(d.visual);
  useEffect(()=>{if(variantEditor.ready&&!variantEditor.definition.visual)onModelReady?.();},[variantEditor.ready,variantEditor.definition.visual,onModelReady]);
  useEffect(()=>{
    // A recoverable draft conflict needs the editor's reload controls.
    if(!variantEditor.ready&&variantEditor.error)onModelError?.(variantEditor.error);
  },[variantEditor.ready,variantEditor.error,onModelError]);
  const meshNames=Object.values(d.visual?.part_meshes||{}).flat();
  const [layout,setLayout] = useState(loadRobotLayout);
  const root=useRef<HTMLDivElement>(null);
  const nuc=useRobotNuc(robot.key,active&&category==='component');
  const [menuAnchor,setMenuAnchor]=useState<HTMLElement|null>(null);
  const resetView=()=>{
    setMenuAnchor(null);
    const flight:{forward:boolean;prepare:()=>void;finish?:()=>void}={forward:true,prepare:()=>{}};
    root.current?.querySelector('canvas[data-ready="true"]')?.dispatchEvent(new CustomEvent('robot-camera-flight',{cancelable:true,detail:flight}));
    flight.finish?.();
  };
  const [editingParts,setEditingParts]=useState(false);
  const [creatingComponent,setCreatingComponent]=useState(false);
  const [entryMenu,setEntryMenu]=useState<{left:number;top:number;id:string|null}|null>(null);
  const [entryEditing,setEntryEditing]=useState<{id:string|null;kind:'component'|'appearance'}|null>(null),[entryName,setEntryName]=useState('');
  const cancelEntry=useRef(false),pendingEntry=useRef<(()=>void)|null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const toggleSelected=(id:string|null)=>setSelected(current=>current===id?null:id);
  useEffect(()=>{if(!active){setSelected(null);setEditingParts(false);}},[active]);
  useEffect(()=>{const clear=()=>flushSync(()=>{setSelected(null);setEditingParts(false);});document.addEventListener('robot-clear-selection',clear);return()=>document.removeEventListener('robot-clear-selection',clear);},[]);
  useEffect(() => {
    setSelected(current => current && accepts(current) ? current : null);
  }, [category]);
  const interfaceEditor=useRobotInterfaces({definition:baseDefinition,spec:variantEditor.spec,patch:variantEditor.patch,readOnly:variantEditor.readOnly,selected,onSelect:setSelected,onVisit:id=>{setSelected(id);onCategoryChange?.("component");}});
  const programEditor=useProgramEditor(d,category === "program",selected,setSelected,()=>{if(variantEditor.id!=='default')void variantEditor.reload();},variantEditor.id);
  useEffect(()=>setEditingParts(false),[selected,category,variantEditor.readOnly]);
  const accepts = (id: string) =>
    category === "component"
      ? id===nucId || id.startsWith("bearing:") || id.startsWith("motor:") ||
        id.startsWith("imu:") ||
        id.startsWith("remote:") || id.startsWith("camera:") || id.startsWith("video:") || id.startsWith("component:")
      : category === "interface"
        ? id.startsWith("can:") || id.startsWith("serial:") || id.startsWith("network:")
        : category === "appearance" ? id.startsWith("appearance:") : id.startsWith("program:");
  const modules = [...robotModules(d,robot.components).filter(m=>!variantEditor.spec?.removed_components?.includes(m.id)),
    ...robot.appearance.map(({id,name,part})=>({id,name,kind:"外观",Icon:Palette,values:{部件:part}})),
    ...Object.entries(variantEditor.spec?.entries||{}).map(([id,entry])=>({id,name:entry.name,kind:entry.kind==='appearance'?'外观':componentKinds[entry.component_type||'custom'],Icon:entry.kind==='appearance'?Palette:entry.component_type==='lidar'?Radar:entry.component_type==='camera'?Camera:entry.component_type==='video'?Video:entry.component_type==='motor'?MotorIcon:Cpu,values:{名称:entry.name}}))].map(m=>({...m,name:variantEditor.spec?.component_names?.[m.id]||m.name})),
    module = modules.find((m) => m.id === selected);
  const visit = (id: string) => {
    setSelected(id);
    onCategoryChange?.(id.startsWith("can:") || id.startsWith("serial:") || id.startsWith("network:") ? "interface" : id.startsWith("program:") ? "program" : "component");
  };
  const sourceEntry=selected?variantEditor.spec?.entries?.[selected]:undefined;
  const entryConnection=sourceEntry?.motor?variantEditor.spec?.interfaces?.components['motor:'+sourceEntry.motor.name]:undefined;
  const selectedEntry=sourceEntry&&entryConnection&&sourceEntry.motor?{...sourceEntry,motor:{...sourceEntry.motor,bus:entryConnection.interface,id:entryConnection.address??sourceEntry.motor.id}}:sourceEntry;
  const baseMotor = d.motors.find(m => "motor:" + m.name === selected);
  const motor = baseMotor || selectedEntry?.motor;
  const models = variantModels(variantEditor.spec, deviceModels);
  const model = models.find(m => m.name === motor?.model);
  const damiao = isDamiao(model);
  const overrides = variantEditor.spec?.motor_drives ?? {};
  const frozen = !!variantEditor.spec?.device_models?.some(item=>item.name === model?.name);
  const receiver = d.imus.find(m => "imu:" + m.name === selected) || d.remotes.find(m => "remote:" + m.name === selected);
  const program = d.programs.find(p => "program:" + p.id === selected);
  const connections = selectedEntry?.motor ? ['can:'+selectedEntry.motor.bus] : selected?.startsWith("can:")
    ? [...d.motors.filter(m => m.bus === selected.slice(4)).map(m => "motor:" + m.name),...Object.entries(variantEditor.spec?.entries||{}).filter(([,entry])=>entry.motor?.bus===selected.slice(4)).map(([id])=>id)]
    : selected?.startsWith("serial:")
      ? [...d.imus.filter(m => m.serial_port === selected.slice(7)).map(m => "imu:" + m.name), ...d.remotes.filter(m => m.serial_port === selected.slice(7)).map(m => "remote:" + m.name)]
      : motor ? ["can:" + motor.bus] : receiver ? ["serial:" + receiver.serial_port] : [];
  const relations = [...connections, ...(program?.depends_on.map(id => "program:" + id) || [])];
  const dependents = program ? d.programs.filter(p => p.depends_on.includes(program.id)).map(p => "program:" + p.id) : [];
  const values = module?.values || {
    名称: d.definition_id,
    版本: d.version || "未版本化",
    电机: String(d.motors.length),
    IMU: String(d.imus.length),
    遥控接收器: String(d.remotes.length),
    程序: String(d.programs.length),
  };
  const selectedParts=robot.meshes(selected);
  const canAssociate=!!selected && ['motor:','imu:','remote:','camera:','video:','component:','appearance:'].some(prefix=>selected.startsWith(prefix));
  const setParts=(nodes:string[])=>{if(selected)variantEditor.patch({parts:{...variantEditor.spec?.parts,[selected]:nodes}});};
  const partEditor=canAssociate?<Box sx={{mt:3}}><PropertySection title="包含的模型部件">
    {selectedParts.some(node=>otherPartOwners(node,selected,modules,d,variantEditor.spec).length>0)&&<Typography variant="body2" color="warning.main" sx={{mb:1}}>所选网格存在其他关联</Typography>}
    <FormControlLabel control={<Switch checked={editingParts} disabled={variantEditor.readOnly} onChange={event=>setEditingParts(event.target.checked)}/>} label="在模型上多选"/>
    <Box sx={{maxHeight:240,overflowY:'auto'}}>{meshNames.map(node=><FormControlLabel key={node} sx={{display:'flex',m:0}} control={<Checkbox size="small" slotProps={{input:{'aria-label':node}}} checked={selectedParts.includes(node)} disabled={variantEditor.readOnly} onChange={event=>setParts(event.target.checked?[...selectedParts,node]:selectedParts.filter(n=>n!==node))}/>} label={<Box><Typography variant="body2">{node}</Typography>{selectedParts.includes(node)&&otherPartOwners(node,selected,modules,d,variantEditor.spec).length>0&&<Typography variant="caption" color="warning.main">也包含于：{otherPartOwners(node,selected,modules,d,variantEditor.spec).map(entry=>entry.name).join('、')}</Typography>}</Box>}/>)}</Box>
  </PropertySection></Box>:null;
  const modelPanel = (
      <Card
        onDragStartCapture={event=>event.preventDefault()}
        data-robot-surface={robot.key}
        data-robot-poster={poster}
        elevation={0}
        sx={{
          viewTransitionName: `robot-${d.definition_id.replace(/[^a-zA-Z0-9_-]/g,"-")}`,
          position: "relative",
          display: "flex",
          flexDirection: "column",
          height: "100%",
          minHeight: 0,
          overflow: "hidden",
          borderRadius: 0,
        }}
      >
        <Typography data-robot-caption variant="h5" sx={{position:"absolute",bottom:24,left:24,zIndex:1,fontWeight:700,fontFamily:'"Roboto", "Arial", sans-serif',viewTransitionName:`robot-title-${d.definition_id.replace(/[^a-zA-Z0-9_-]/g,"-")}`}}>{d.definition_id}</Typography>
        <Box sx={{ flex: 1, minHeight: 0 }}>
          <Suspense
            fallback={poster ? <Box component="img" draggable={false} onDragStart={event=>event.preventDefault()} src={poster} alt="机器人预览" sx={{width:"100%",height:"100%",objectFit:"contain"}}/> : <Typography sx={{p:3}}>加载模型预览…</Typography>}
          >
            {variantEditor.ready&&!d.visual&&<Box sx={{height:"100%",display:"grid",placeItems:"center",color:"text.secondary"}}>尚未关联模型</Box>}
            {variantEditor.ready&&d.visual&&<RobotModel
              name={d.definition_id}
              modelKey={variantEditor.modelKey}
              colors={variantEditor.spec?.colors}
              meshColors={variantEditor.spec?.mesh_colors}
              onReady={onModelReady}
              onDefer={onDefer}
              onLoadError={onModelError}
              visual={d.visual}
              selected={selected}
              onSelect={toggleSelected}
              onMeshParts={receiveMeshParts}
              selectedParts={selectedParts}
              editingParts={editingParts&&!variantEditor.readOnly}
              onTogglePart={node=>setParts(selectedParts.includes(node)?selectedParts.filter(n=>n!==node):[...selectedParts,node])}
              markers={modules
                .filter((m) => accepts(m.id))
                .flatMap<ModelMarker>((m) => {
                  const nodes=robot.meshes(m.id);
                  if(!nodes.length)return [];
                  if(robot.components.some(c=>c.id===m.id&&c.kind==='assembly'))return [{id:m.id,name:m.name,node:nodes[0],nodes,icon:'head' as const}];
                  if(m.id.startsWith("appearance:"))return [{id:m.id,name:m.name,node:nodes[0],nodes,icon:"appearance" as const}];
                  const motor = d.motors.find(
                    (x) => "motor:" + x.name === m.id,
                  );
                  const component=variantEditor.spec?.entries?.[m.id];
                  const joint = motor?.joint||component?.motor?.joint;
                  return nodes.length
                    ? [
                        {
                          id: m.id,
                          name:
                            (
                              {
                                left_front_motor: "左前轮",
                                right_front_motor: "右前轮",
                                left_rear_motor: "左后轮",
                                right_rear_motor: "右后轮",
                                gimbal_yaw_motor: "云台偏航",
                                gimbal_pitch_motor: "云台俯仰",
                                gimbal_pitch_aux_motor: "云台折叠",
                              } as Record<string, string>
                            )[m.name] || m.name,
                          node:nodes[0],
                          nodes,
                          detail: motor?.model,
                          icon: m.id.startsWith('component:') ? component?.component_type==='lidar'?'lidar':component?.component_type==='camera'?'camera':component?.component_type==='video'?'video':component?.component_type==='motor'?'wheel':'sensor' : m.id.startsWith('camera:') ? 'camera' : m.id.startsWith('video:') ? 'video' : m.id.startsWith('imu:') ? 'sensor' : m.id.startsWith('remote:') ? 'remote' : joint?.startsWith("wheel_")
                            ? ("wheel" as const)
                            : joint === "gimbal_yaw"
                              ? ("yaw" as const)
                              : joint === "gimbal_fold"
                                ? ("fold" as const)
                                : ("pitch" as const),
                        },
                      ]
                    : [];
                })}
            />}
          </Suspense>
        </Box>
      </Card>
  );
  const entryActions=(id:string)=>{
    const removable = !!variantEditor.spec?.entries?.[id] ||
      ['motor:','imu:','remote:','camera:','video:'].some(prefix=>id.startsWith(prefix));
    return {removable, rename:removable || id.startsWith('appearance:')};
  };
  const entryId = entryMenu?.id;
  const entryContext=(event:React.MouseEvent,id:string|null)=>{
    if(!['component','appearance'].includes(category))return;
    event.preventDefault();event.stopPropagation();if(id)setSelected(id);
    if(id && (variantEditor.readOnly || !entryActions(id).rename))return;
    setEntryMenu({...menuPosition(event),id});
  };
  const duplicateName=modules.some(m=>m.id!==entryEditing?.id&&accepts(m.id)&&m.name===entryName.trim());
  const finishEntry=()=>{
    if(cancelEntry.current){cancelEntry.current=false;return;}
    if(!entryEditing||!entryName.trim()||entryName.trim().length>64||duplicateName)return;
    const id=entryEditing.id||entryEditing.kind+':'+crypto.randomUUID();
    if(entryEditing.id&&!variantEditor.spec?.entries?.[id]){
      variantEditor.patch({component_names:{...variantEditor.spec?.component_names,[id]:entryName.trim()}});
      setSelected(id);setEntryEditing(null);setEntryName('');return;
    }
    variantEditor.patch({entries:{...variantEditor.spec?.entries,[id]:{...variantEditor.spec?.entries?.[id],name:entryName.trim(),kind:entryEditing.kind}},parts:{...variantEditor.spec?.parts,...(entryEditing.id?{}:{[id]:[]})}});
    setSelected(id);setEntryEditing(null);setEntryName('');
  };
  const entryInput=<TextField autoFocus fullWidth size="small" variant="standard" label={entryEditing?.kind==='appearance'?'外观名称':'组件名称'} value={entryName} error={!!entryName&&(duplicateName||entryName.trim().length>64)} onChange={event=>setEntryName(event.target.value)} onBlur={finishEntry} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();finishEntry();}if(event.key==='Escape'){cancelEntry.current=true;setEntryEditing(null);}}}/>;
  const startEntry=(id:string|null)=>{
    if(!id&&category==='component'){setCreatingComponent(true);return;}
    const entry=id?variantEditor.spec?.entries?.[id]:null;
    setEntryName(entry?.name||modules.find(m=>m.id===id)?.name||'');setEntryEditing({id,kind:entry?.kind||(category==='appearance'?'appearance':'component')});
  };
  const removeEntry=(id:string)=>{
    const entries={...variantEditor.spec?.entries}, parts={...variantEditor.spec?.parts};
    const component_names={...variantEditor.spec?.component_names};
    const existing=!!entries[id];
    const binding=entries[id]?.motor ? 'motor:'+entries[id].motor.name : id;
    const interfaces=variantEditor.spec?.interfaces ?
      {...variantEditor.spec.interfaces,components:{...variantEditor.spec.interfaces.components}} : undefined;
    if(interfaces)delete interfaces.components[binding];
    delete entries[id];delete parts[id];delete component_names[id];
    variantEditor.patch({entries,parts,component_names,...(interfaces?{interfaces}:{}),
      ...(!existing?{removed_components:[...new Set([...(variantEditor.spec?.removed_components||[]),id])]}:{})});
    setSelected(null);setEntryMenu(null);
  };
  const newEntryLabel=category==='appearance'?'新建外观':'新建组件';
  const modulesPanel = (
    <Box className="dock-content" aria-label="机器人模块" onContextMenu={event=>entryContext(event,null)}>
      {category !== 'program' && !variantEditor.readOnly && <Button size="small" startIcon={<Plus size={16}/>}
        disabled={!!entryEditing} onClick={()=>startEntry(null)} sx={{px:1,borderRadius:'8px'}}>{newEntryLabel}</Button>}
      {category === "program" ? programEditor.list : <ModuleTree selected={selected} onSelect={toggleSelected} onContextMenu={entryContext} extra={entryEditing&&!entryEditing.id?entryInput:undefined} groups={Array.from(new Set(modules.filter(m=>accepts(m.id)).map(m=>m.kind))).map(kind=>({id:'kind:'+kind,label:kind,items:modules.filter(m=>accepts(m.id)&&m.kind===kind).map(m=>({id:m.id,label:m.name,ariaLabel:m.kind+' '+m.name,icon:m.id.startsWith('appearance:')?<Box sx={{display:'flex',width:16,height:16,borderRadius:'4px',overflow:'hidden',border:'1px solid #0002'}}>
        {appearanceColors(m.id).map(color=><Box key={color} sx={{flex:1,bgcolor:color}}/>)}
      </Box>:<m.Icon size={16}/>,detail:m.id===nucId?nuc.detail:m.id.startsWith('appearance:')?appearanceColors(m.id).join(' / '):d.motors.find(motor=>'motor:'+motor.name===m.id)?.model,editor:entryEditing?.id===m.id?entryInput:undefined}))}))}/>}
      {creatingComponent&&<ComponentDialog definition={motorEditorDefinition(d,variantEditor.spec)} models={models} names={modules.filter(m=>!m.id.startsWith('appearance:')).map(m=>m.name)} onClose={()=>setCreatingComponent(false)} onCreate={entry=>{const id='component:'+crypto.randomUUID();variantEditor.patch({entries:{...variantEditor.spec?.entries,[id]:entry},parts:{...variantEditor.spec?.parts,...(entry.motor?{}:{[id]:[]})}});setSelected(id);setCreatingComponent(false);}}/>}
      <Menu disableRestoreFocus open={!!entryMenu} onClose={()=>setEntryMenu(null)} anchorReference="anchorPosition" anchorPosition={entryMenu?{left:entryMenu.left,top:entryMenu.top}:undefined} slotProps={{transition:{onExited:()=>{pendingEntry.current?.();pendingEntry.current=null;}}}}>
        {!entryId && <MenuItem disabled={variantEditor.readOnly || !!entryEditing}
          onClick={()=>{pendingEntry.current=()=>startEntry(null);setEntryMenu(null);}}>
          <ListItemIcon><Plus size={18}/></ListItemIcon>{newEntryLabel}
        </MenuItem>}
        {entryId && entryActions(entryId).rename && <MenuItem disabled={variantEditor.readOnly}
          onClick={()=>{pendingEntry.current=()=>startEntry(entryId);setEntryMenu(null);}}>
          <ListItemIcon><Pencil size={18}/></ListItemIcon>重命名
        </MenuItem>}
        {entryId && entryActions(entryId).removable && <MenuItem disabled={variantEditor.readOnly}
          onClick={()=>removeEntry(entryId)} sx={{color:'error.main'}}>
          <ListItemIcon sx={{color:'inherit'}}><Trash2 size={18}/></ListItemIcon>删除条目
        </MenuItem>}
      </Menu>
    </Box>
  );
  const propertiesPanel = (
    <InspectorContext.Provider value={true}><Box component="section" aria-label="模块配置" className="dock-content robot-properties">
      {category==="component"&&selected===nucId ? nuc.properties : category === "appearance" ? <Stack spacing={3}>
        {variantEditor.readOnly&&<Typography variant="body2">默认配置只读。要修改颜色，请在 PROTO 管理中选择「复制为新 PROTO」。</Typography>}
        {selected?.startsWith("appearance:") ? <><Typography variant="subtitle1">{module?.name||selected.slice(11)}</Typography><PropertySection title="外观设置"><PropertyTextField type="color" label="颜色" value={appearanceColors(selected)[0]} disabled={variantEditor.readOnly||!selectedParts.length} onChange={event=>variantEditor.patch({mesh_colors:{...variantEditor.spec!.mesh_colors,...Object.fromEntries(selectedParts.map(node=>[node,event.target.value]))}})} slotProps={{inputLabel:{shrink:true}}}/></PropertySection></> : <Typography color="text.secondary">选择部件</Typography>}
        {partEditor}
      </Stack> : category === "program" && programEditor.properties ? programEditor.properties : <Box key={selected||category} className="motion-content">

          <Stack
            direction="row"
            sx={{
              alignItems: "center",
              justifyContent: "space-between",
              mb: 2,
            }}
          >
            <Typography variant="h6">{module?.name || "机器人定义"}</Typography>
            {module && (
              <Button size="small" onClick={() => setSelected(null)}>
                整体
              </Button>
            )}
          </Stack>
          <Chip size="small" label={module?.kind || "整体配置"} />
          <Divider sx={{ my: 2 }} />
          <PropertySection title="基本属性"><PropertyRows>
            {Object.entries(values).map(([label,value])=><PropertyRow key={label} label={label}>
              {motor&&label==='型号'?<TextField select size="small" variant="standard" value={motor.model} disabled={variantEditor.readOnly} slotProps={{select:{inputProps:{'aria-label':'电机型号'}}}} onChange={event=>variantEditor.patch({motors:{...variantEditor.spec!.motors,[motor.name]:event.target.value}})}>
                {!models.some(model=>model.name===motor.model)&&<MenuItem value={motor.model}>{motor.model}</MenuItem>}{models.map(model=><MenuItem key={model.name} value={model.name}>{model.name}</MenuItem>)}
              </TextField>:<Typography variant="body2" sx={{fontSize:13,py:.5,overflowWrap:'anywhere'}}>{value}</Typography>}
            </PropertyRow>)}
          </PropertyRows></PropertySection>
          {module && <Box sx={{mt:3}}>
            <PropertySection title={program ? "依赖程序" : "连接关系"}>
            <Stack spacing={1}>
              {relations.length ? relations.map(id => {
                const target = modules.find(m => m.id === id);
                return target ? <Button key={id} variant="outlined" startIcon={<target.Icon size={18}/>} onClick={() => visit(id)} sx={{justifyContent:"flex-start"}}>{target.name}</Button>
                  : <Typography key={id} color="error" variant="body2">未声明：{id.slice(id.indexOf(":")+1)}</Typography>;
              }) : <Typography variant="body2" color="text.secondary">{program ? "无依赖程序" : "未连接组件"}</Typography>}
            </Stack>
            </PropertySection>
            {!!dependents.length && <Box sx={{mt:3}}><PropertySection title="被以下程序依赖"><Stack spacing={1}>{dependents.map(id => <Button key={id} variant="outlined" onClick={()=>visit(id)}>{id.slice(8)}</Button>)}</Stack></PropertySection></Box>}
          </Box>}
          {baseMotor && damiao && <Box sx={{mt:3}}><PropertySection title="电机驱动">
            <DamiaoDriveFields key={variantEditor.id} drive={baseMotor.drive} disabled={variantEditor.readOnly}
              defaultAssembly={variantEditor.id==='default'}
              onChange={drive=>variantEditor.patch({motor_drives:{...overrides,[baseMotor.name]:drive}})}
              reset={Object.hasOwn(overrides,baseMotor.name) ? ()=>{
                const next = {...overrides};
                delete next[baseMotor.name];
                variantEditor.patch({motor_drives:next});
              } : undefined}/>
          </PropertySection></Box>}
          {selectedEntry?.kind==='component'&&<Box sx={{mt:3}}><PropertySection title="组件参数"><ComponentFields entry={selectedEntry} definition={d} models={models} disabled={variantEditor.readOnly} onChange={entry=>variantEditor.patch({entries:{...variantEditor.spec?.entries,[selected!]:entry},...(entry.motor&&variantEditor.spec?.interfaces?{interfaces:{...variantEditor.spec.interfaces,components:{...variantEditor.spec.interfaces.components,['motor:'+entry.motor.name]:{interface:entry.motor.bus,address:entry.motor.id}}}}:{})})}/></PropertySection></Box>}
          {partEditor}
          {model && <Box sx={{mt:3}}>
            <PropertySection title={damiao ? '协议量程' : '设备型号参数'}>
            <Stack spacing={1}>
              {damiao && <Typography variant="caption" color="text.secondary">CAN 报文按这些量程编码和解码。实际输出受电机机械性能限制。</Typography>}
              {damiao && frozen && <Typography variant="caption" color="text.secondary">此装配使用已保存的型号快照。</Typography>}
              {Object.entries(damiao ? {
                协议:'达妙 CAN',
                ...damiaoRanges(model,baseMotor?.feedback ?? selectedEntry?.motor?.protocol_config),
              } : {协议:model.protocol,控制模式:model.command_mode,指令上限:model.command_limit,减速比:model.reduction,极限扭矩:model.torque_nm_at_limit === null ? "未定义" : `${model.torque_nm_at_limit} N·m`,...model.parameters}).map(([label,value]) => <PropertyRows key={label}><PropertyRow label={label}><Typography variant="body2" sx={{fontSize:13,py:.5,overflowWrap:"anywhere"}}>{typeof value === "object" ? JSON.stringify(value) : String(value)}</Typography></PropertyRow></PropertyRows>)}
              <PropertyRows><PropertyRow label="参数来源"><Typography variant="body2" sx={{fontSize:13,overflowWrap:"anywhere"}}>{model.parameter_source}</Typography></PropertyRow></PropertyRows>
            </Stack></PropertySection>
          </Box>}

      </Box>}
    </Box></InspectorContext.Provider>
  );
  return <Box ref={root} sx={{height:"100%",display:"flex",flexDirection:"column",minHeight:480}}>
    <Stack direction="row" aria-label="机器人编辑器顶栏" sx={{minHeight:56,px:1,gap:1,alignItems:'center',flexShrink:0,bgcolor:'background.paper',borderBottom:'1px solid',borderColor:'divider',overflowX:'auto'}}>
      {onBack&&<IconButton aria-label="返回机器人" onClick={()=>{flushSync(()=>{setSelected(null);setEditingParts(false);});onBack();}}><ChevronLeft size={24}/></IconButton>}
      <Typography component="h1" variant="subtitle1" sx={{fontWeight:600,px:1,whiteSpace:'nowrap'}}>{d.definition_id}</Typography>
      {variantEditor.toolbar}
      <Button id="robot-menu-trigger" color="inherit" aria-haspopup="menu"
        aria-controls={menuAnchor?'robot-menu':undefined} aria-expanded={!!menuAnchor}
        onClick={event=>setMenuAnchor(event.currentTarget)} endIcon={<DropDownIcon open={!!menuAnchor}/>}
        sx={{borderRadius:'8px',px:1,flexShrink:0,fontWeight:500,bgcolor:menuAnchor?'action.selected':undefined}}>视图</Button>
      <Menu id="robot-menu" anchorEl={menuAnchor} open={!!menuAnchor} onClose={()=>setMenuAnchor(null)}
        anchorOrigin={{vertical:'bottom',horizontal:'left'}} transformOrigin={{vertical:'top',horizontal:'left'}}
        slotProps={{list:{'aria-labelledby':'robot-menu-trigger'}}}>
        {d.visual&&<MenuItem onClick={resetView}><ListItemIcon><RotateCw size={18}/></ListItemIcon>重置视角</MenuItem>}
        <MenuItem onClick={()=>{setMenuAnchor(null);setLayout(resetRobotLayout());}}><ListItemIcon><LayoutTemplate size={18}/></ListItemIcon>恢复默认布局</MenuItem>
      </Menu>
      {onCategoryChange&&<Stack direction="row" role="tablist" aria-label="机器人模块分类" sx={{ml:'auto',gap:1,pl:2}}>
        {[["component","组件"],["appearance","外观"],["interface","接口"],["program","程序"]].map(([id,label])=><Button key={id} role="tab" aria-selected={category===id} variant={category===id?'contained':'text'} disableElevation onClick={()=>onCategoryChange(id)} sx={{minWidth:72,whiteSpace:'nowrap'}}>{label}</Button>)}
      </Stack>}
    </Stack>
    {assembling&&phase>=0&&<Stack sx={{px:2,flexShrink:0,borderBottom:1,borderColor:'divider',overflowX:'auto'}}>
      <AssemblySteps step={phase+3} review={d.visual?.cad_format?"核对部件":undefined}/>
      <Stack direction="row" sx={{alignItems:"center",gap:1,pb:1}}>
       <Typography variant="body2" sx={{flex:1}}>{[
         '添加 CAN 总线或串口，供后续组件连接。',
         '添加电机，选择型号和地址，绑定模型关节。',
         '选择部件并调整材质和颜色。',
         '配置控制程序。结束装配后仍可继续编辑，运行前需要单独验证。'
       ][phase]}</Typography>
       {phase>0&&<Button onClick={()=>onCategoryChange?.(workflow[phase-1])}>上一步</Button>}
       <Button variant="contained" disabled={!variantEditor.ready||variantEditor.dirty||!!variantEditor.error}
        onClick={()=>phase===3?finishAssembly?.():onCategoryChange?.(workflow[phase+1])}>
        {phase===3?'结束装配':'下一步 · '+stages[phase+4]}</Button>
      </Stack>
    </Stack>}
    <ModelWorkspaceLayout model={layout} onModelChange={saveRobotLayout} label="机器人可停靠工作区" panels={{model:modelPanel,modules:category==='interface'?interfaceEditor.list:modulesPanel,properties:category==='interface'?interfaceEditor.properties:propertiesPanel}}/>

  </Box>;
}

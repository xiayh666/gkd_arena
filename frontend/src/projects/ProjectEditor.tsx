import ProjectMenu,{debugMenu,useTabMenu} from '../vehicle/DebugMenu';
import {DebugPanel,DebugProvider,DebugRobotStatus} from '../vehicle/DebugPanels';
import {useDebugTools} from '../vehicle/useDebugTools';
import {isDebugTool} from '../vehicle/tools';
import {ObjectIcon, ObjectPanelFrame, objectMenu} from "../scene/ObjectTools";
import {capability, motorsAtMesh, sceneObjects, type ObjectId, type OpenTool, type ObjectSection, type SceneEntity} from "../scene/scene-objects";
import {robotIssues} from "../robots/robot-issues";
import {ProgramControls, type RunActions} from "../scene/SceneRuntime";
import SceneDevices from "../scene/SceneDevices";
import SceneRemotes from "../control/SceneRemotes";
import PropertySection from "../ui/PropertySection";
import InspectorField from "../ui/InspectorField";
import GroundFrictionField from "../scene/GroundFrictionField";
import {PropertyRow,PropertyRows} from "../ui/PropertyRows";
import SceneStatusBar from "../scene/SceneStatusBar";
import SceneSelector from "../scene/SceneSelector";
import NavigationView from "../navigation/NavigationView";
import SceneAddMenu, {sceneCreationEntries} from "../scene/SceneAddMenu";
import EditorContextMenu, {type EditorMenuEntry} from "./EditorContextMenu";
import SceneObjectProperties from "../scene/SceneObjectProperties";
import type {ObjectGeometry,SceneObject} from "../api";
import {sceneModels} from "../scene/scene-models";
import {hosted} from "../downloads/peer";
import {browserWorker, offlineEditor} from "../simulation/engine";
import {useBrowserSimulation} from "../simulation/useBrowserSimulation";
import { useSceneDraft } from "../scene/useSceneDraft";
import { useNotifications } from "../ui/notifications";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Actions, Layout, Model, TabNode } from "flexlayout-react";
import "flexlayout-react/style/light.css";
import {
  defaultLayout,
  loadLayout,
  saveLayout,
  syncMaximize,
  openEditorTab,
} from "./editor-layout";
import {
  Box,
  IconButton,
  Menu,
  Button,
  Tooltip,
  Divider,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Stack,
  Typography,
  TextField,
  MenuItem,
  FormControlLabel,
  Checkbox,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
} from "@mui/material";
import {
  Bot, Cpu, FileDown, FileUp,
  Ellipsis,
  FolderOpen,
  Layers,
  Play, Pause,
  Square,
  ChevronLeft,
  Menu as MenuIcon,
  Save,
  FileCheck,
  Undo2,
  FolderInput,
  RefreshCw,
  PanelsTopLeft,
  FilePlus2,
  Copy, ClipboardPaste, Trash2, Pencil, RotateCcw, Move3D, Crosshair, Plus, Scissors, Redo2, Settings2, ChevronDown, ChevronRight,
} from "lucide-react";
import { request, type Catalog, type Status } from "../api";
const SceneViewport = lazy(() => import("../scene/SceneViewport"));
export interface ProjectEditorProps {
  browserSimulation?:boolean;
  onSimulationChange?:(active:boolean)=>void;
  openExperiment?:()=>void;
  projectId?:string;
  onReady?:()=>void;
  onDefer?:()=>void;
  onLoadError?:(message:string)=>void;
  scene: Status["scene"];
  catalog: Catalog | null;
  disabled: boolean;
  operate: (path: string, label: string) => Promise<void>;
  onExit?: () => void;
  onRefresh?: () => void;
  connected?: boolean;
}
export default function ProjectEditor({
  projectId,
  browserSimulation, onSimulationChange, openExperiment,
  scene: serviceScene,
  catalog: sharedCatalog,
  disabled,
  operate,
  onExit,
  onRefresh,
  connected,
  onReady,
  onDefer,
  onLoadError,
}: ProjectEditorProps) {
  const browser=browserSimulation ?? (hosted || offlineEditor || !!browserWorker);
  const editor = useSceneDraft(onRefresh,onLoadError,projectId,browser&&!offlineEditor),
    notify = useNotifications();
  const simulation = useBrowserSimulation(editor,sharedCatalog,browser);
  const importFile=useRef<HTMLInputElement>(null);
  const liveScene = browser ? simulation.scene : serviceScene;
  const catalog = browser ? simulation.session?.input.catalog ?? sharedCatalog : sharedCatalog;
  useLayoutEffect(()=>{
    onSimulationChange?.(simulation.locked);
    return ()=>onSimulationChange?.(false);
  },[onSimulationChange,simulation.locked]);
  const graph = sceneObjects({...editor, sceneKey:editor.saved?.key, live:liveScene, catalog,
    dirty: browser && simulation.locked ? false : editor.dirty,
    applied: browser ? simulation.locked : editor.applied});
  const layoutKey = browser ? 'project.' + projectId : serviceScene.id;
  const [selection,setSelection]=useState<{scope:string;id:ObjectId;motor?:string}>();
  const target = selection?.scope===graph.scope ? graph.byId.get(selection.id) ?? graph.root : graph.root;
  const selected = target.id;
  const motor = target.kind==='robot' && selection?.motor && target.parts[selection.motor] ? selection.motor : undefined;
  const setSelected=(id:ObjectId,motor?:string)=>setSelection({scope:graph.scope,id,motor});
  const panelRoot=useRef<HTMLDivElement>(null);
  const [sectionRequest,setSectionRequest]=useState<{section:ObjectSection;key:string}>();
  const [newScene, setNewScene] = useState(false),
    [sceneName, setSceneName] = useState("");
  const [hierarchyMenu,setHierarchyMenu]=useState<{left:number;top:number;target:string|null;mesh?:string}|null>(null);
  const [sceneSelectorOpen, setSceneSelectorOpen] = useState(false);
  const [sceneTarget,setSceneTarget]=useState<string|null>(null);
  const [copySceneSource,setCopySceneSource]=useState<string|null>(null);
  const [clipboard,setClipboard]=useState<SceneObject|NonNullable<typeof editor.draft>['robots'][number]|null>(null);
  const [renaming,setRenaming]=useState<string|null>(null),[renameValue,setRenameValue]=useState('');
  const [focusRequest,setFocusRequest]=useState(0);
  const [sceneExpanded,setSceneExpanded]=useState(true);
  const [clipboardCut,setClipboardCut]=useState(false);
  const object=editor.draft?.objects?.find(o=>o.id===selected);
  const needsRestart=liveScene.phase==='failed'||(!hosted&&liveScene.robots.some(r=>r.phase==='failed'));
  const [sceneMenu, setSceneMenu] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [layout, setLayout] = useState(() => loadLayout(layoutKey));
  const [docks,setDocks]=useState(()=>visibleControls(layout));
  useEffect(()=>setDocks(visibleControls(layout)),[layout]);
  const [remoteHost,setRemoteHost]=useState<HTMLDivElement|null>(null);
  const [teachingHost,setTeachingHost]=useState<HTMLDivElement|null>(null);
  const debug=useDebugTools(projectId??editor.workspace?.id??liveScene.id,catalog,layout,graph.robots,target.kind==='robot'?target:undefined,
    browser ? simulation.session?.response : undefined);
  const tabMenu=useTabMenu(layout);
  const scene = {id:graph.root.label,robots:graph.robots};
  const robot = target.kind==='robot' ? target : undefined;
  const instance = robot?.instance;
  const template = robot?.template;
  const online = browser || connected !== false;
  const canStop = browser ? simulation.locked : !['configured','stopped'].includes(liveScene.phase);
  const canStart = !canStop || needsRestart;
  const startScene = () => void (async()=>{
    if (needsRestart) {
      await editor.checkRuntime();
      await operate("scene/stop","停止故障场景");
      const status=await request<Status>("status");
      if (status.scene.phase!=="stopped") {notify("场景尚未停止，请稍后重试","error");return;}
    }
    if(await editor.prepareRun()) await operate("scene/start",needsRestart?"重新启动场景":"启动场景");
  })().catch(error=>notify(error instanceof Error?error.message:String(error),"error"));
  async function runOperation(path:string,label:string){
    try {
      await editor.checkRuntime();
      await operate(path,label);
    } catch(e){notify(e instanceof Error?e.message:String(e),'warning');}
  }
  const run:RunActions=browser ? {
    scene:liveScene,online,
    response:simulation.session?.response,
    disabled:!browserWorker||editor.working||!editor.draft||!catalog||!!simulation.session?.paused,
    start:canStart?()=>{
      if(!simulation.start())return;
      const active=robot??(graph.robots.length===1?graph.robots[0]:undefined);
      if(!active)return;
      if(!robot)setSelected(active.id);
      if(active.programs.includes('navigation'))showPanel('navigation');
      else if(!docks.remote&&!docks.teaching&&capability('remote').supports(active))showPanel('remote');
    }:undefined,
    stop:canStop?simulation.stop:undefined, operate:simulation.program,
    checkRuntime:async()=>{
      if(!simulation.session)throw Error('请先启动浏览器仿真。');
      await simulation.session.check();
    },
  } : {
    scene:liveScene, disabled:disabled||editor.working||!editor.draft||!online, online,
    start:canStart?startScene:undefined, stop:canStop?() => void runOperation('scene/stop','停止场景'):undefined,
    operate:runOperation,checkRuntime:editor.checkRuntime,
  };
  const showPanel=(name:string)=>{
    openEditorTab(layout,name);
    if(name==='remote'||name==='teaching'){
      requestAnimationFrame(()=>panelRoot.current?.querySelector<HTMLElement>(
        name==='remote'?'.remote-control':'.teaching-control',
      )?.focus({preventScroll:true}));
    }
  };
  const locate=(entity:SceneEntity,part?:string)=>{
    setSelected(entity.id,part);
    setSceneExpanded(true);
    showPanel('viewport');
    setFocusRequest(n=>n+1);
  };
  const open:OpenTool=(entity,tool)=>{
    if(tool==='locate'){locate(entity);return;}
    const feature=capability(tool);
    if(!feature.supports(entity))return;
    setSelected(entity.id);
    setSceneExpanded(true);
    showPanel(feature.panel);
    if(feature.section)setSectionRequest({section:feature.section,key:entity.key});
    else if(feature.panel==='inspector')panelRoot.current?.querySelector('.dock-content-inspector .object-panel-body')?.scrollTo?.(0,0);
  };
  const openControl=(panel:'remote'|'teaching')=>{
    const supports=capability(panel).supports;
    if(!supports(target)){
      const candidates=graph.robots.filter(supports);
      if(candidates.length===1)return open(candidates[0],panel);
    }
    showPanel(panel);
  };
  const context={graph,target,open};
  const pick=(id:ObjectId)=>{
    const entity=graph.byId.get(id);
    if(!entity)return;
    setSelected(id);
    if(id!==null)setSceneExpanded(true);
  };

  const focusMotor=(name:string)=>{
    if(target.kind!=='robot'||!target.parts[name])return;
    setSelected(target.id,name);
    if((layout.getNodeById('viewport') as TabNode|undefined)?.isVisible())setFocusRequest(n=>n+1);
  };
  useEffect(()=>{
    setHierarchyMenu(null);setRenaming(null);setSectionRequest(undefined);
    setSceneExpanded(true);setFocusRequest(0);
  },[graph.scope]);
  useEffect(()=>{
    if(selection&&(selection.scope!==graph.scope||selection.id!==selected))setSelection(undefined);
  },[graph.scope,selected,selection]);
  useEffect(()=>{
    const selectedRow=panelRoot.current?.querySelector('.dock-content-hierarchy [data-selected="true"]');
    selectedRow?.scrollIntoView?.({block:'nearest'});
  },[target.key,focusRequest,sceneExpanded]);
  useEffect(()=>{
    if(!sectionRequest || sectionRequest.key!==target.key)return;
    const frame=requestAnimationFrame(()=>{
      const section=panelRoot.current?.querySelector<HTMLElement>('[data-object-section="'+sectionRequest.section+'"]');
      section?.focus({preventScroll:true});
      section?.scrollIntoView?.({block:'start'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[sectionRequest,target.key]);
  const editDisabled = editor.working || !editor.draft || simulation.locked;
  const patch = (value: Partial<NonNullable<typeof instance>>) =>
    editor.setDraft((d) =>
      d
        ? {
            ...d,
            robots: d.robots.map((r) =>
              r.id === selected ? { ...r, ...value } : r,
            ),
          }
        : d,
    );
  function addRobot(key:string) {
    const t = editor.workspace?.templates.find(t=>t.key===key);
    if (!t) {
      notify("当前工程没有可用机器人引用。", "warning");
      return;
    }
    let n = 1;
    while (editor.draft?.robots.some((r) => r.id === "robot-" + n)||editor.draft?.objects?.some(o=>o.id==="robot-"+n)) n++;
    const id = "robot-" + n;
    editor.setDraft((d) =>
      d
        ? {
            ...d,
            robots: [
              ...d.robots,
              {
                id,
                template: t.key,
                model_revision: t.model_revision ?? null,
                translation_m: [0, 0, 0],
                yaw_rad: 0,
                programs: null,
              },
            ],
          }
        : d,
    );
    setSelected(id);
  }
  const addObject=(geometry:ObjectGeometry)=>{
    let n=1;const prefix=geometry.kind;while([...editor.draft?.robots||[],...editor.draft?.objects||[]].some(o=>o.id===prefix+'-'+n))n++;
    const id=prefix+'-'+n;
    const height=geometry.kind==='box'?geometry.size_m[2]:geometry.kind==='sphere'?geometry.radius_m*2:geometry.height_m;
    editor.setDraft(d=>d?{...d,objects:[...(d.objects||[]),{id,geometry,translation_m:[0,0,height/2],yaw_rad:0,color:'#8f9eaf',mass_kg:null}]}:d);setSelected(id);
  };
  const patchObject=(value:Partial<SceneObject>)=>{editor.setDraft(d=>d?{...d,objects:d.objects?.map(o=>o.id===selected?{...o,...value}:o)}:d);if(value.id!==undefined)setSelected(value.id);};
  const issues = robotIssues(liveScene, online, (runtime, programs) => {
    const entity = graph.robots.find(item => item.runtime === runtime);
    if (!entity) return;
    if (programs && capability('programs').supports(entity))
      return {label: '查看实例程序', run: () => open(entity, 'programs')};
    return {label: '在场景中定位', run: () => locate(entity)};
  });
  useEffect(() => {
    if (!editor.dirty || simulation.locked) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [editor.dirty,simulation.locked]);
  const menuTarget=hierarchyMenu?hierarchyMenu.target:selected;
  const targetInstance=editor.draft?.robots.find(item=>item.id===menuTarget);
  const targetObject=editor.draft?.objects?.find(item=>item.id===menuTarget);
  const targetItem=targetInstance||targetObject;
  const nextId=(base:string)=>{
    const ids=new Set([...(editor.draft?.robots||[]),...(editor.draft?.objects||[])].map(item=>item.id));
    let number=1;
    const candidate=()=>`${base.slice(0,63-String(number).length)}-${number}`;
    while(ids.has(candidate()))number++;
    return candidate();
  };
  const pasteItem=(source:NonNullable<typeof clipboard>)=>{
    const item=structuredClone(source);item.id=clipboardCut&&![...(editor.draft?.robots||[]),...(editor.draft?.objects||[])].some(value=>value.id===source.id)?source.id:nextId(source.id);
    editor.setDraft(d=>!d?d:'geometry' in item?{...d,objects:[...(d.objects||[]),item]}:{...d,robots:[...d.robots,item]});
    setSelected(item.id);
    if(clipboardCut){setClipboard(null);setClipboardCut(false);}
  };
  const removeTarget=()=>{
    editor.setDraft(d=>d?{...d,robots:d.robots.filter(item=>item.id!==menuTarget),objects:d.objects?.filter(item=>item.id!==menuTarget)}:d);
    setSelected(null);
  };
  const resetTarget=(position:boolean,rotation:boolean)=>{
    const reset=<T extends {id:string;translation_m:[number,number,number];yaw_rad:number}>(item:T):T=>item.id!==menuTarget?item:{...item,...(position?{translation_m:[0,0,0] as [number,number,number]}:{}),...(rotation?{yaw_rad:0}:{})};
    editor.setDraft(d=>d?{...d,robots:d.robots.map(reset),objects:d.objects?.map(reset)}:d);
  };
  const finishRename=()=>{
    const id=renameValue.trim();
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(id)){notify('实例标识只能包含字母、数字、短横线或下划线，长度为1至64。','warning');return;}
    if([...(editor.draft?.robots||[]),...(editor.draft?.objects||[])].some(item=>item.id===id&&item.id!==renaming)){notify('实例标识已存在。','warning');return;}
    editor.setDraft(d=>d?{...d,robots:d.robots.map(item=>item.id===renaming?{...item,id}:item),objects:d.objects?.map(item=>item.id===renaming?{...item,id}:item)}:d);
    setSelected(id);setRenaming(null);
  };
  const focusSelected=()=>locate(target,motor);
  const copyTarget=()=>{if(targetItem){setClipboard(structuredClone(targetItem));setClipboardCut(false);}};
  const cutTarget=()=>{if(targetItem){setClipboard(structuredClone(targetItem));setClipboardCut(true);removeTarget();}};
  const duplicateTarget=()=>{
    if(!targetItem)return;
    const item=structuredClone(targetItem);item.id=nextId(item.id);
    editor.setDraft(d=>!d?d:'geometry' in item?{...d,objects:[...(d.objects||[]),item]}:{...d,robots:[...d.robots,item]});setSelected(item.id);
  };
  const renameTarget=()=>{if(targetItem){setRenaming(targetItem.id);setRenameValue(targetItem.id);}};
  const templateForTarget=editor.workspace?.templates.find(t=>t.key===targetInstance?.template);
  const changeTargetTemplate=(key:string)=>{
    const next=editor.workspace?.templates.find(t=>t.key===key);if(!next)return;
    editor.setDraft(d=>d?{...d,robots:d.robots.map(item=>item.id===menuTarget?{...item,template:next.key,model_revision:next.model_revision??null,programs:null}:item)}:d);
  };
  const matchedMotors=motorsAtMesh(target,hierarchyMenu?.mesh);
  const hierarchyEntries:EditorMenuEntry[]=[
    ...(targetItem?[
      ...matchedMotors.map(name=>({id:'motor-'+name,label:'查看电机 '+name,icon:<Cpu size={16}/>,action:()=>{focusMotor(name);showPanel('devices');}})),
      ...objectMenu(target,open),
      ...(target.kind==='robot'&&target.definition?[debugMenu(debug,target,matchedMotors[0])]:[]),
      ...(targetInstance&&templateForTarget?[{id:'robot-settings',label:'机器人',icon:<Bot size={16}/>,dividerBefore:true,children:[
        {id:'select-proto',label:'切换 PROTO',disabled:editDisabled,children:(editor.workspace?.templates||[]).filter(t=>t.is_current!==false&&t.definition_id===templateForTarget.definition_id&&t.version===templateForTarget.version).map(t=>({id:t.key,label:t.variant_name||t.variant_id||'基础 PROTO',checked:t.key===targetInstance.template,action:()=>changeTargetTemplate(t.key)}))},
        {id:'programs',label:'场景程序',disabled:editDisabled,children:[
          {id:'all-programs',label:'使用定义中的全部程序',checked:targetInstance.programs===null,action:()=>editor.setDraft(d=>d?{...d,robots:d.robots.map(item=>item.id===menuTarget?{...item,programs:null}:item)}:d)},
          ...templateForTarget.programs.map(program=>({id:program,label:program,checked:targetInstance.programs===null||targetInstance.programs.includes(program),action:()=>{
            const current=targetInstance.programs??templateForTarget.programs;
            const programs=current.includes(program)?current.filter(value=>value!==program):[...current,program];
            editor.setDraft(d=>d?{...d,robots:d.robots.map(item=>item.id===menuTarget?{...item,programs}:item)}:d);
          }})),
        ]},
      ]}]:[]),
      {id:'transform',label:'变换',icon:<Move3D size={16}/>,disabled:editDisabled,children:[
        {id:'reset-position',label:'重置位置',action:()=>resetTarget(true,false)},
        {id:'reset-rotation',label:'重置旋转',action:()=>resetTarget(false,true)},
        {id:'reset-transform',label:'重置位置和旋转',icon:<RotateCcw size={16}/>,action:()=>resetTarget(true,true)},
      ]},

      {id:'rename',label:'重命名',shortcut:'F2',icon:<Pencil size={16}/>,dividerBefore:true,disabled:editDisabled,action:renameTarget},
      {id:'duplicate',label:'创建副本',shortcut:'Ctrl+D',icon:<Copy size={16}/>,disabled:editDisabled,action:duplicateTarget},
      {id:'cut',label:'剪切',shortcut:'Ctrl+X',icon:<Scissors size={16}/>,disabled:editDisabled,action:cutTarget},
      {id:'copy',label:'复制',shortcut:'Ctrl+C',icon:<Copy size={16}/>,action:copyTarget},
      {id:'paste',label:'粘贴',shortcut:'Ctrl+V',icon:<ClipboardPaste size={16}/>,disabled:editDisabled||!clipboard,action:()=>clipboard&&pasteItem(clipboard)},
      {id:'delete',label:'删除',shortcut:'Delete',icon:<Trash2 size={16}/>,disabled:editDisabled,danger:true,dividerBefore:true,action:removeTarget},
    ]:[
      ...sceneCreationEntries(editor.workspace?.templates||[],editDisabled,addRobot,addObject).map(entry=>({...entry,id:'create-'+entry.id,label:entry.id==='robots'?'添加机器人':'3D 物体'})),
      {id:'paste',label:'粘贴',shortcut:'Ctrl+V',icon:<ClipboardPaste size={16}/>,dividerBefore:true,disabled:editDisabled||!clipboard,action:()=>clipboard&&pasteItem(clipboard)},
      {id:'undo',label:'撤销',shortcut:'Ctrl+Z',icon:<Undo2 size={16}/>,disabled:editDisabled||!editor.canUndo,action:editor.undo},
      {id:'redo',label:'重做',shortcut:'Ctrl+Shift+Z',icon:<Redo2 size={16}/>,disabled:editDisabled||!editor.canRedo,action:editor.redo},
      {id:'expand-all',label:'展开层级',dividerBefore:true,action:()=>setSceneExpanded(true)},
      {id:'collapse-all',label:'折叠层级',action:()=>setSceneExpanded(false)},
    ]),
  ];
  const sceneNodeEntries:EditorMenuEntry[]=[
    ...objectMenu(graph.root,open),
    {id:'save',label:'保存场景',dividerBefore:true,shortcut:'Ctrl+S',icon:<Save size={16}/>,disabled:editDisabled||!editor.dirty,action:()=>void editor.save()},
    {id:'validate',label:'校验场景',icon:<FileCheck size={16}/>,disabled:editDisabled,action:()=>void editor.validate()},
    {id:'load',label:'加载场景',icon:<FolderInput size={16}/>,disabled:editDisabled||editor.dirty||!editor.saved?.revision||!['configured','stopped','failed'].includes(liveScene.phase),action:()=>void editor.load()},
    {id:'expand-scene',label:sceneExpanded?'折叠层级':'展开层级',dividerBefore:true,action:()=>setSceneExpanded(value=>!value)},
    ...sceneCreationEntries(editor.workspace?.templates||[],editDisabled,addRobot,addObject).map((entry,index)=>({...entry,label:entry.id==='robots'?'添加机器人':'3D 物体',dividerBefore:index===0})),
  ];
  const onHierarchyKeyDown=(event:React.KeyboardEvent)=>{
    if((event.target as HTMLElement).closest('input,textarea,[contenteditable="true"]'))return;
    if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){
      event.preventDefault();event.stopPropagation();
      const rect=event.currentTarget.querySelector('[data-selected="true"]')?.getBoundingClientRect()??event.currentTarget.getBoundingClientRect();
      setHierarchyMenu({target:selected??'@scene',left:rect.left+32,top:rect.bottom});
      return;
    }
    const modifier=event.ctrlKey||event.metaKey,key=event.key.toLowerCase();
    let action:(()=>void)|undefined;
    if(modifier&&key==='s'&&!editDisabled)action=()=>void editor.save();
    else if(!editDisabled){
      if(modifier&&key==='z')action=event.shiftKey?editor.redo:editor.undo;
      if(modifier&&key==='y')action=editor.redo;
      if(modifier&&key==='v'&&clipboard)action=()=>pasteItem(clipboard);
      if(targetItem){
        if(modifier&&key==='c')action=copyTarget;
        if(modifier&&key==='x')action=cutTarget;
        if(modifier&&key==='d')action=duplicateTarget;
        if(event.key==='F2')action=renameTarget;
        if(event.key==='Delete')action=removeTarget;
      }
    }
    if(targetItem&&!modifier&&key==='f')action=focusSelected;
    if(action){event.preventDefault();event.stopPropagation();action();}
  };
  const openHierarchyMenu=(event:React.MouseEvent,target:string|null)=>{
    event.preventDefault();event.stopPropagation();pick(target==='@scene'?null:target);
    const rect=event.currentTarget.getBoundingClientRect();
    setHierarchyMenu({left:event.clientX||rect.left,top:event.clientY||rect.bottom,target});
  };
  const hierarchyName=(id:string)=>renaming===id?<TextField size="small" autoFocus value={renameValue} slotProps={{htmlInput:{'aria-label':'重命名实例'}}}
    onFocus={event=>event.target.select()} onClick={event=>event.stopPropagation()} onChange={event=>setRenameValue(event.target.value)}
    onBlur={()=>setRenaming(null)} onKeyDown={event=>{event.stopPropagation();if(event.key==='Enter'){event.preventDefault();finishRename();}if(event.key==='Escape')setRenaming(null);}}/>:<ListItemText primary={id} title={id} slotProps={{primary:{noWrap:true}}}/>;
  const hierarchy = (
    <Box sx={{height:'100%',minHeight:120}} aria-label="层级面板" tabIndex={0} onKeyDown={onHierarchyKeyDown} onContextMenu={event=>openHierarchyMenu(event,null)}>
      <SceneAddMenu templates={editor.workspace?.templates||[]} disabled={editDisabled} onRobot={addRobot} onObject={addObject}/>
      <List dense>
        {graph.entities.filter(entity=>sceneExpanded||entity.kind==='scene').map(entity=>{
          const root=entity.kind==='scene', key=entity.id??'@scene', chosen=selected===entity.id;
          return <Box component="li" key={entity.key} sx={{display:'flex',alignItems:'center',minHeight:38,
            bgcolor:chosen?'action.selected':undefined,'&:hover':{bgcolor:'action.hover'},
            '& .object-more':{opacity:.55},'&:hover .object-more, &:focus-within .object-more':{opacity:1}}}
            data-selected={chosen} onContextMenu={event=>openHierarchyMenu(event,key)}>
            {root&&<IconButton size="small" aria-label={sceneExpanded?'折叠场景':'展开场景'} aria-expanded={sceneExpanded} onClick={()=>setSceneExpanded(value=>!value)}>
              {sceneExpanded?<ChevronDown size={16}/>:<ChevronRight size={16}/>}
            </IconButton>}
            <ListItemButton aria-label={entity.label} sx={{py:.5,pl:root ? .5 : 3.75,pr:.5,minWidth:0}}
              onClick={()=>pick(entity.id)} onDoubleClick={()=>locate(entity)}>
              <ListItemIcon sx={{minWidth:26,color:chosen?'primary.main':'text.secondary'}}><ObjectIcon target={entity}/></ListItemIcon>
              {root||entity.kind==='world'?<ListItemText primary={entity.label}/>:hierarchyName(entity.label)}
            </ListItemButton>
            <Tooltip title="更多操作"><IconButton size="small" className="object-more" aria-label={'管理对象 '+entity.label}
              aria-haspopup="menu" onClick={event=>openHierarchyMenu(event,key)} sx={{mr:.5}}><Ellipsis size={17}/></IconButton></Tooltip>
          </Box>;
        })}
      </List>
    </Box>
  );
  const inspector = selected==='@world'&&editor.draft?.world?<Stack spacing={3}>
    <PropertySection title="场地资源"><Property label="资源" value={editor.draft.world.key}/>
    <Property label="资源指纹" value={editor.draft.world.fingerprint}/>
    <Property label="场景预览" value={editor.draft.world.mesh_url?'可用':'缺少预览'}/></PropertySection>
    <PropertySection title="地面接触" section="physics">
      <GroundFrictionField disabled={editDisabled} value={editor.draft.ground_friction}
        onChange={value=>editor.setDraft(d=>d?{...d,ground_friction:value}:d)}/>
      <GroundFrictionField label="滚动阻力系数" maximum={1} placeholder="默认 0.005" disabled={editDisabled}
        value={editor.draft.ground_rolling_resistance} onChange={value=>editor.setDraft(d=>d?{...d,ground_rolling_resistance:value}:d)}/>
      <Typography variant="caption" color="text.secondary">滚动阻力作用于轮轴，默认值为 0.005，设为 0 可关闭。{browser?'下次启动仿真时生效。':'保存并重新加载后生效。'}</Typography>
    </PropertySection>
  </Stack>:object ? <SceneObjectProperties object={object} disabled={editDisabled} onChange={patchObject} onRemove={()=>{editor.setDraft(d=>d?{...d,objects:d.objects?.filter(o=>o.id!==selected)}:d);setSelected(null);}}/> : (
    <Stack spacing={3}>
      {robot && instance ? (
        <>
          <PropertySection title="实例配置">
          <InspectorField
            size="small"
            label="实例标识"
            value={instance.id}
            disabled={editDisabled}
            onChange={(e) => {
              patch({ id: e.target.value });
              setSelected(e.target.value);
            }}
          />
          <InspectorField
            size="small"
            select
            label="机器人引用"
            value={instance.template}
            disabled={editDisabled}
            onChange={(e) =>
              patch({ template: e.target.value, programs: null, model_revision: editor.workspace?.templates.find(t=>t.key===e.target.value)?.model_revision ?? null })
            }
          >
            {editor.workspace?.templates.filter(t=>t.is_current!==false||t.key===instance.template).map((t) => (
              <MenuItem key={t.key} value={t.key}>
                {t.definition_id} {t.version || ""} · {t.variant_name || "默认配置"}{t.is_current===false ? "（历史PROTO）" : ""}
              </MenuItem>
            ))}
          </InspectorField>
          </PropertySection>
          <PropertySection title="初始位姿" section="pose">
          {(["X", "Y", "Z"] as const).map((axis, index) => (
            <InspectorField
              key={axis}
              size="small"
              type="number"
              label={axis + " 位置（米）"}
              value={instance.translation_m[index]}
              disabled={editDisabled}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) {
                  const position = [...instance.translation_m] as [
                    number,
                    number,
                    number,
                  ];
                  position[index] = n;
                  patch({ translation_m: position });
                }
              }}
              slotProps={{ htmlInput: { step: 0.1 } }}
            />
          ))}
          <InspectorField
            size="small"
            type="number"
            label="朝向（弧度）"
            value={instance.yaw_rad}
            disabled={editDisabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) patch({ yaw_rad: n });
            }}
            slotProps={{ htmlInput: { step: 0.1 } }}
          />
          </PropertySection>
          <PropertySection title="实例程序" section="programs">
          <FormControlLabel
            control={
              <Checkbox
                checked={instance.programs === null}
                disabled={editDisabled}
                onChange={(_, all) =>
                  patch({
                    programs: all ? null : [...(template?.programs || [])],
                  })
                }
              />
            }
            label="使用定义中的全部程序"
          />
          <ProgramControls robot={robot.runtime} run={run} definitions={template?.programs ?? []}
            enabled={instance.programs} disabled={editDisabled} onChange={programs => patch({programs})}/>
          </PropertySection>
          <Button
            color="error"
            disabled={editDisabled}
            onClick={() => {
              editor.setDraft((d) =>
                d
                  ? { ...d, robots: d.robots.filter((r) => r.id !== selected) }
                  : d,
              );
              setSelected(null);
            }}
          >
            移除实例
          </Button>
        </>
      ) : (
        <PropertySection title="场景概况">
          <Property
            label="物理步进"
            value={!browser&&!graph.bound?"当前版本未加载":liveScene.physics_running ? "运行中" : simulation.session?.paused ? "已暂停" : "未运行"}
          />
          <Property label="机器人数量" value={String(scene.robots.length)} />
          {!browser&&<Property
            label="赛事"
            value={!graph.bound?"当前版本未加载":liveScene.competition_enabled ? "已启用" : "未启用"}
          />}
        </PropertySection>
      )}
    </Stack>
  );
  const viewport = (
    <Suspense fallback={<Typography sx={{ p: 2 }}>加载场景视图…</Typography>}>
      {editor.draft&&<SceneViewport
        realtime={browser}
        simulation={browser&&simulation.locked?simulation.session:undefined}
        onReady={onReady}
        onDefer={onDefer}
        onLoadError={onLoadError}
        key={editor.saved?.key}
        instances={editor.draft?.robots || []}
        objects={editor.draft?.objects||[]}
        world={editor.draft?.world}
        models={sceneModels(editor.workspace?.templates || [],catalog)}
        selected={selected}
        focusRequest={focusRequest}
        disabled={editDisabled}
        onSelect={pick}
        partNames={robot&&motor?robot.parts[motor]:undefined}
        onObjectMenu={(id,left,top,mesh)=>{pick(id);setHierarchyMenu({left,top,target:id,mesh});}}
        onChange={(id, pose) =>
          editor.setDraft((d) =>
            d
              ? {
                  ...d,
                  robots: d.robots.map((r) =>
                    r.id === id ? { ...r, ...pose } : r,
                  ),
                  objects:d.objects?.map(o=>o.id===id?{...o,...pose}:o),
                }
              : d,
          )
        }
      />}
    </Suspense>
  );
  const navigation = (active:boolean) => {
    if (!robot) return null;
    const nav = robot.runtime?.programs.find(program=>program.id==='navigation');
    const message = !online ? '连接已断开，暂时无法获取导航状态。'
      : !robot.programs.includes('navigation')&&!nav ? '此实例未启用导航程序。'
      : !robot.runtime?.environment_running ? '启动场景后可查看导航。'
      : nav?.error || (nav?.phase==='starting'?'正在启动雷达定位…':nav?.phase!=='running' ? '导航程序尚未运行。' : null);
    if (message || !robot.runtime)
      return <Typography role="status" variant="body2" color="text.secondary" sx={{p:2}}>{message}</Typography>;
    return <NavigationView embedded key={robot.key} robots={[robot.runtime]} sceneId={liveScene.id} active={active} openExperiment={openExperiment}
      response={run.response} paused={browser&&simulation.session?.paused}
      denoise={browser?simulation.session?.input.document.robots.find(r=>r.id===robot.id)?.denoise:undefined}/>;
  };
  const sceneMenuActions = (entries: EditorMenuEntry[]): EditorMenuEntry[] => entries.filter(entry => !browser || !['load-selected','load-scene'].includes(entry.id)).map(entry => ({
    ...entry,
    children: entry.children ? sceneMenuActions(entry.children) : undefined,
    action: entry.action ? () => { setSceneSelectorOpen(false); entry.action?.(); } : undefined,
  }));
  return (
    <Box ref={panelRoot} className="project-editor">
      <Stack
        direction="row"
        className="editor-toolbar"
        spacing={1}
        sx={{ alignItems: "center", flexWrap: "wrap", gap: 1 }}
      >
        {onExit && (
          <IconButton
            aria-label="返回项目"
            onClick={() => {
              if (simulation.locked) notify("请先停止仿真，再切换页面。","warning");
              else if (editor.dirty)
                notify("请先保存或放弃当前场景修改。", "warning");
              else onExit();
            }}
          >
            <ChevronLeft size={20} />
          </IconButton>
        )}
        {offlineEditor&&<input ref={importFile} type="file" aria-label="选择场景文件" hidden accept=".json,application/json"
          onChange={e=>{
            const file=e.target.files?.[0];
            e.target.value='';
            if(file&&!editDisabled)void editor.importScene(file).then(ok=>{if(ok)setSelected(null);});
          }}/>}
        <ProjectMenu v={debug} layout={layout} openControl={openControl} extra={[
          {id:'validate',label:'校验场景',dividerBefore:true,disabled:editDisabled,icon:<FileCheck size={20}/>,action:()=>void editor.validate()},
          {id:'save',label:'保存场景',disabled:editDisabled||!editor.dirty,icon:<Save size={20}/>,action:()=>void editor.save()},
          {id:'discard',label:'放弃修改',disabled:editDisabled||!editor.dirty,icon:<Undo2 size={20}/>,action:()=>void editor.discard()},
          ...(offlineEditor?[
            {id:'import',label:'导入场景…',disabled:editDisabled||editor.dirty,icon:<FileUp size={20}/>,action:()=>importFile.current?.click()},
            {id:'export',label:'导出场景',disabled:!editor.draft,icon:<FileDown size={20}/>,action:editor.exportScene},
          ]:[]),
          {id:'load',label:'加载场景',icon:<FolderInput size={20}/>,
            disabled:disabled||editor.working||editor.dirty||editor.applied||!['configured','stopped'].includes(liveScene.phase),action:()=>void editor.load()},
          {id:'refresh',label:'刷新',disabled:simulation.locked,dividerBefore:true,icon:<RefreshCw size={20}/>,action:()=>{onRefresh?.();void editor.retry();}},
          {id:'reset',label:'重置布局',icon:<PanelsTopLeft size={20}/>,action:()=>{
            const model=Model.fromJson(defaultLayout());setLayout(model);saveLayout(layoutKey,model);
          }},
        ].filter(item => !browser || item.id !== 'load')}/>
        <Typography variant="subtitle2" noWrap sx={{maxWidth:170}}>{offlineEditor?'GKD Arena':projectId}</Typography>
        <SceneSelector
          open={sceneSelectorOpen}
          contextMenuOpen={!!sceneMenu}
          currentKey={editor.saved?.key}
          currentName={scene.id}
          scenes={editor.workspace?.scenes || []}
          busy={editor.working||simulation.locked}
          dirty={editor.dirty}
          onOpen={() => setSceneSelectorOpen(true)}
          onClose={() => setSceneSelectorOpen(false)}
          onSelect={key => { void editor.open(key); }}
          onCreate={() => { setCopySceneSource(null); setSceneName(""); setNewScene(true); }}
          onManage={(event, key) => { if(simulation.locked)return;setSceneTarget(key); setSceneMenu({ left: event.clientX, top: event.clientY }); }}
        />
        <Box sx={{ flexGrow: 1 }} />
        {browser&&!browserWorker&&<Typography variant="caption" color="warning.main">
          当前版本未包含浏览器仿真模块
        </Typography>}
        {browser && liveScene.phase==='running' && <Button size="small" variant="outlined"
          startIcon={simulation.session?.paused?<Play size={15}/>:<Pause size={15}/>}
          onClick={simulation.session?.togglePause}>{simulation.session?.paused?'继续仿真':'暂停仿真'}</Button>}
        <Button
          size="small"
          variant="contained"
          sx={{display:browser && simulation.locked?'none':undefined}}
          disabled={run.disabled||!run.start}
          startIcon={<Play size={15} />}
          onClick={run.start}
        >
          {browser ? liveScene.phase==='starting'?'正在启动…':needsRestart?'重新启动仿真':'启动仿真'
            : needsRestart?"重新启动场景":"启动场景"}
        </Button>
        <Button
          size="small"
          variant="outlined"
          title={browser?'结束本次运行，恢复场景初始姿态':undefined}
          disabled={browser ? !canStop : run.disabled||!run.stop}
          startIcon={<Square size={14} />}
          onClick={run.stop}
        >
          {browser ? liveScene.phase==='starting'?'取消启动':'停止仿真'
            : '停止场景'}
        </Button>
      </Stack>
      <EditorContextMenu key={hierarchyMenu?`${hierarchyMenu.left}:${hierarchyMenu.top}:${hierarchyMenu.target}`:'hierarchy-closed'} label="层级操作" position={hierarchyMenu} entries={hierarchyMenu?.target==='@scene'?sceneNodeEntries.filter(item => !browser || item.id !== 'load'):hierarchyMenu?.target==='@world'?objectMenu(target,open):hierarchyEntries} onClose={()=>setHierarchyMenu(null)}/>
      <EditorContextMenu key={sceneMenu?`${sceneMenu.left}:${sceneMenu.top}:${sceneTarget}`:'scene-closed'} label="项目场景操作" position={sceneMenu} onClose={()=>setSceneMenu(null)} entries={sceneMenuActions([
        {id:'create-scene',label:'创建',icon:<Plus size={18}/>,disabled:editor.working,children:[{id:'new-scene',label:'新建场景',icon:<FilePlus2 size={18}/>,action:()=>{setCopySceneSource(null);setSceneName('');setNewScene(true);}}]},
        ...(sceneTarget?[
          {id:'open-scene',label:'打开场景',icon:<FolderOpen size={18}/>,disabled:editor.working,action:()=>void editor.open(sceneTarget)},
          {id:'show-scene',label:'在层级中显示',icon:<Layers size={16}/>,disabled:editor.working||editor.dirty,action:()=>{void editor.open(sceneTarget).then(()=>{setSelected(null);setSceneExpanded(true);showPanel('hierarchy');});}},
          {id:'load-selected',label:'加载选中场景',icon:<FolderInput size={16}/>,disabled:editor.working||editor.dirty||!['configured','stopped','failed'].includes(liveScene.phase),action:()=>void editor.loadScene(sceneTarget)},
          {id:'copy-scene',label:'复制为新场景',icon:<Copy size={18}/>,disabled:editor.working,action:()=>{setCopySceneSource(sceneTarget);setSceneName('');setNewScene(true);}},
        ]:[]),
        ...(!sceneTarget||sceneTarget===editor.saved?.key?[{id:'save-scene',label:'保存当前场景',shortcut:'Ctrl+S',icon:<Save size={18}/>,disabled:!editor.dirty||editDisabled,dividerBefore:true,action:()=>void editor.save()},
        {id:'validate-scene',label:'校验当前场景',icon:<FileCheck size={18}/>,disabled:editDisabled,action:()=>void editor.validate()},
        {id:'load-scene',label:'加载当前场景',icon:<FolderInput size={18}/>,disabled:editDisabled||editor.dirty||!editor.saved?.revision||!['configured','stopped','failed'].includes(liveScene.phase),action:()=>void editor.load()}]:[]),
        {id:'refresh',label:'刷新项目',icon:<RefreshCw size={18}/>,dividerBefore:true,disabled:editor.working,action:()=>void editor.retry()},
      ])}/>
      <Dialog open={newScene} onClose={() => !editor.working && setNewScene(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{copySceneSource?"复制为新场景":"新建场景"}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            label="场景标识"
            value={sceneName}
            onChange={(e) => setSceneName(e.target.value)}
            helperText="使用字母、数字、短横线或下划线"
          />
        </DialogContent>
        <DialogActions>
          <Button disabled={editor.working} onClick={() => setNewScene(false)}>取消</Button>
          <Button
            disabled={editor.working || !sceneName.trim()}
            onClick={async () => {
              if (await editor.create(sceneName,copySceneSource)) {
                setNewScene(false);
                setSceneName("");
                setSelected(null);
              }
            }}
          >
            创建
          </Button>
        </DialogActions>
      </Dialog>
      {tabMenu.menu}
      <DebugProvider v={debug}>
      <Box className="editor-dock" aria-label="编辑器可停靠工作区">
        <Layout
          model={layout}
          realtimeResize
          onContextMenu={tabMenu.context}
          factory={(node) => {
            const id=node.getId();
            if(isDebugTool(id))return <Box className={'dock-content dock-content-'+id}><DebugPanel id={id}/></Box>;
            if(id==='remote'||id==='teaching'){
              const mount=id==='remote'?setRemoteHost:setTeachingHost;
              return <Box className={'dock-content dock-content-'+id}>
                <ObjectPanelFrame {...context} panel={id}>
                  <div className="operator-host" ref={mount}/>
                </ObjectPanelFrame>
              </Box>;
            }
            const content: Record<string, ReactNode> = {
              hierarchy,
              viewport,
              navigation:<ObjectPanelFrame {...context} panel="navigation">{navigation(node.isVisible())}</ObjectPanelFrame>,
              inspector:<ObjectPanelFrame {...context} panel="inspector">{inspector}</ObjectPanelFrame>,
              devices:<ObjectPanelFrame {...context} panel="devices">
                {robot&&<SceneDevices target={robot} motor={motor} focusMotor={focusMotor}/>}
              </ObjectPanelFrame>,
              console:<Stack spacing={1} sx={{alignItems:"flex-start"}}>
                {browser && <Typography variant="body2" color={simulation.session?.error?'error':'text.secondary'}>
                  {simulation.session?.error || 'MuJoCo 在当前标签页运行。切到后台会暂停并释放操控，返回后需要重新解锁。'}
                </Typography>}
                {simulation.session?.error ? null : !online ? <Typography variant="body2">连接已断开，无法获取运行故障。</Typography> :
                  issues.length ? issues.map(({key,name,details}) =>
                    <Typography key={key} color="error" variant="body2" sx={{overflowWrap:'anywhere'}}>
                      {name} · {details.join('、')}
                    </Typography>) : <Typography variant="body2">暂无运行故障</Typography>}
              </Stack>,
            };
            return (
              <Box className={"dock-content dock-content-" + node.getId()}>
                {content[node.getComponent() || ""]}
              </Box>
            );
          }}
          onModelChange={(model) => {
            syncMaximize(model);
            const next=visibleControls(model);
            setDocks(previous=>previous.remote===next.remote && previous.teaching===next.teaching?previous:next);
            saveLayout(layoutKey, model);
          }}
        />
      </Box>
      {robot && ((docks.remote && remoteHost) || (docks.teaching && teachingHost)) &&
        <SceneRemotes key={robot.key} target={robot} run={run}
          remoteHost={docks.remote?remoteHost:null} teachingHost={docks.teaching?teachingHost:null}/>}

      <SceneStatusBar
        connected={connected}
        browser={browser}
        local={offlineEditor}
        simulation={browser&&simulation.locked?simulation.session:undefined}
        dirty={editor.dirty}
        applied={graph.bound}
        working={editor.working}
        scenePhase={liveScene.phase}
        physicsRunning={liveScene.physics_running}
        robotStatus={<DebugRobotStatus issues={issues} unavailable={!online ? '连接已断开，暂时无法获取仿真状态。' : undefined}/>}
        onNavigate={showPanel}
        onOpenScenes={() => setSceneSelectorOpen(true)}
      />
      </DebugProvider>
    </Box>
  );
}
function visibleControls(layout:Model) {
  const maximized=layout.getMaximizedTabset();
  const visible=(id:string)=>{
    const tab=layout.getNodeById(id);
    return tab instanceof TabNode && tab.isSelected() && (!maximized || tab.getParent()===maximized || tab.getParent()?.getParent()===maximized);
  };
  return {remote:visible('remote'),teaching:visible('teaching')};
}
function Property({ label, value }: { label: string; value: string }) {
  return <PropertyRows><PropertyRow label={label}><Typography variant="body2" sx={{fontSize:13,py:.5,overflowWrap:"anywhere"}}>{value}</Typography></PropertyRow></PropertyRows>;
}

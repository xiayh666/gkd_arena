import {motorFaultLabels} from '../scene/MotorFaultControls';
import type {ViewportMarker} from '../scene/SceneViewport';
import PanelDock from '../ui/PanelDock';
import {menuPosition} from '../ui/menu-trigger';
import ProjectTools from './ProjectTools';
import {useTabMenu} from './ViewMenu';
import {DebugPanel,DebugProvider,DebugRobotStatus} from '../vehicle/DebugPanels';
import {useDebugTools} from '../vehicle/useDebugTools';
import {isDebugTool} from '../vehicle/tools';
import {ObjectIcon, ObjectPanelFrame} from "../scene/ObjectTools";
import {capability, sceneObjects, type ObjectId, type OpenTool, type ObjectSection, type SceneEntity} from "../scene/scene-objects";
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
import EditorContextMenu from "./EditorContextMenu";
import {hierarchyEntries} from "./hierarchy-menu";
import SceneObjectProperties, {SceneIdentifier} from "../scene/SceneObjectProperties";
import type {ObjectGeometry} from "../api";
import {sceneModels} from "../scene/scene-models";
import {hosted} from "../downloads/peer";
import {browserWorker, offlineEditor} from "../simulation/engine";
import {useBrowserSimulation} from "../simulation/useBrowserSimulation";
import { useSceneDraft } from "../scene/useSceneDraft";
import { useNotifications } from "../ui/notifications";
import type {Preparation} from "../ui/usePreparedView";
import type {SceneEdit} from "../scene/edits";
import type {SceneSource} from "../scene/scene-source";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Model, TabNode } from "flexlayout-react";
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
  Button,
  Tooltip,
  Collapse,
  useTheme,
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
  Play, Pause, Square, ChevronLeft, Save, ChevronRight,
} from "lucide-react";
import type { Catalog, Status } from "../api";
const SceneViewport = lazy(() => import("../scene/SceneViewport"));
export interface ProjectEditorProps {
  browserSimulation?:boolean;
  openExperiment?:()=>void;
  projectId:string;
  preparation: Preparation | undefined;
  initial: SceneSource;
  scene: Status["scene"];
  catalog: Catalog | null;
  disabled: boolean;
  onExit?: () => void;
  connected?: boolean;
}
export default function ProjectEditor({
  projectId,
  browserSimulation, openExperiment,
  scene: serviceScene,
  catalog: sharedCatalog,
  disabled,
  onExit,
  connected,
  preparation,
  initial,
}: ProjectEditorProps) {
  const browser=browserSimulation ?? (hosted || offlineEditor || !!browserWorker);
  const editor = useSceneDraft(initial),
    notify = useNotifications();
  const simulation = useBrowserSimulation(editor,sharedCatalog,browser);
  const importFile=useRef<HTMLInputElement>(null);
  const liveScene = browser ? simulation.scene : serviceScene;
  const catalog = browser ? simulation.session?.input.catalog ?? sharedCatalog : sharedCatalog;
  const graph = sceneObjects({...editor, sceneKey:editor.saved?.key, live:liveScene, catalog,
    dirty: browser && simulation.locked ? false : editor.dirty,
    applied: browser ? simulation.locked : editor.applied});
  const layoutKey = browser ? 'project.' + projectId : serviceScene.id;
  const [selection,setSelection]=useState<{scope:string;id:ObjectId;motor?:string}>();
  const target = selection?.scope===graph.scope ? graph.byId.get(selection.id) ?? graph.root : graph.root;
  const selected = target.id;
  const motor = target.kind==='robot' && selection?.motor && target.definition?.motors.some(item => item.name === selection.motor) ? selection.motor : undefined;
  const setSelected=(id:ObjectId,motor?:string)=>setSelection({scope:graph.scope,id,motor});
  const panelRoot=useRef<HTMLDivElement>(null);
  const [sectionRequest,setSectionRequest]=useState<{section:ObjectSection;key:string}>();
  const [newScene, setNewScene] = useState(false),
    [sceneName, setSceneName] = useState("");
  const [hierarchyMenu,setHierarchyMenu]=useState<{left:number;top:number;target:string|null;mesh?:string}|null>(null);
  const [sceneSelectorOpen, setSceneSelectorOpen] = useState(false);
  const [copySceneSource,setCopySceneSource]=useState<string|null>(null);
  const clipboard = editor.clipboard;
  const [renaming,setRenaming]=useState<string|null>(null),[renameValue,setRenameValue]=useState('');
  const [focusRequest,setFocusRequest]=useState(0);
  const [sceneExpanded,setSceneExpanded]=useState(true);
  const {transitions} = useTheme();
  const treeDuration = sceneExpanded ? transitions.duration.short : transitions.duration.shorter;
  const treeEasing = sceneExpanded ? transitions.easing.easeOut : transitions.easing.easeIn;
  const object=editor.draft?.objects?.find(o=>o.id===selected);
  const needsRestart=liveScene.phase==='failed'||(!hosted&&liveScene.robots.some(r=>r.phase==='failed'));
  const [layout, setLayout] = useState(() => loadLayout(layoutKey));
  const [docks,setDocks]=useState(()=>visibleControls(layout));
  useEffect(()=>setDocks(visibleControls(layout)),[layout]);
  const [remoteHost,setRemoteHost]=useState<HTMLDivElement|null>(null);
  const [teachingHost,setTeachingHost]=useState<HTMLDivElement|null>(null);
  const debug=useDebugTools(projectId,catalog,layout,graph.robots,target.kind==='robot'?target:undefined,
    browser ? simulation.session?.response : undefined);
  const tabMenu=useTabMenu(layout);
  const scene = {id:graph.root.label,robots:graph.robots};
  const robot = target.kind==='robot' ? target : undefined;
  const instance = robot?.instance;
  const template = robot?.template;
  const online = browser || connected !== false;
  const canStop = browser ? simulation.locked : !['configured','stopped'].includes(liveScene.phase);
  const canStart = !canStop || needsRestart;
  const startScene = () => void editor.startScene(needsRestart);
  const runOperation = (path:string, label:string) => editor.runOperation(path, label);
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
    if(target.kind!=='robot'||!target.definition?.motors.some(motor => motor.name === name))return;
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
  const revealSelection = () => {
    const row = panelRoot.current?.querySelector('.dock-content-hierarchy [data-selected="true"]');
    row?.scrollIntoView?.({block:'nearest'});
  };
  useEffect(revealSelection, [target.key, focusRequest]);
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
  const apply = (action:SceneEdit, accepted?:() => void) => {
    if (editDisabled && action.type !== 'copy') return;
    editor.applyEdit(action, result => {
      if (result.selection !== undefined) setSelected(result.selection);
      accepted?.();
    });
  };
  const addRobot = (key:string) => apply({type:'addRobot', key});
  const addObject = (geometry:ObjectGeometry) => apply({type:'addObject', geometry});
  const faults = simulation.motorFaults;
  const issues = robotIssues(liveScene, online, (runtime, programs) => {
    const entity = graph.robots.find(item => item.runtime === runtime);
    if (!entity) return;
    if (programs && capability('programs').supports(entity))
      return {label: '查看实例程序', run: () => open(entity, 'programs')};
    return {label: '在场景中定位', run: () => locate(entity)};
  }, graph.robots);
  for (const entity of graph.robots) {
    const motorFaults = faults?.states.filter(state => state.robot === entity.id);
    if (!motorFaults?.length) continue;
    const key = 'sim:' + entity.id;
    const details = motorFaults.map(state => state.motor + ' · ' + motorFaultLabels[state.fault]);
    const issue = issues.find(item => item.key === key);
    if (issue) issue.details.push(...details);
    else issues.push({key, name:entity.label, details, action:{
      label:'查看电机状态', run:() => {setSelected(entity.id, motorFaults[0].motor); showPanel('devices');},
    }});
  }
  const faultTarget = robot?.definition?.motors.length ? robot
    : graph.robots.find(entity => entity.definition?.motors.length);
  const markers: ViewportMarker[] = graph.robots.flatMap(entity => {
    const issue = entity.runtime ? issues.find(item => item.key === 'sim:' + entity.id) : undefined;
    const runtime = online ? entity.runtime : undefined;
    const ready = graph.bound && ['running','software_running'].includes(liveScene.phase) &&
      runtime?.phase === 'running' && runtime.environment_running && runtime.devices_ready;
    const motorFaults = faults?.states.filter(state => state.robot === entity.id) ?? [];
    const state = issue ? '异常' : ready ? '运行中' : !online ? '离线'
      : runtime?.phase === 'starting' ? '启动中' : '未运行';
    const status = issue?.details.join(' · ') ?? state;
    return [{
      id:entity.key, robot:entity.id, label:entity.label + ' · ' + state, detail:status,
      tone:issue || motorFaults.length ? 'fault' : ready ? 'healthy' : 'idle',
      select:issue?.action?.run ?? (() => open(entity, 'inspector')),
    }, ...motorFaults.flatMap(({motor, fault}): ViewportMarker[] => entity.parts[motor]?.length ? [{
      id:entity.key + '/' + motor, robot:entity.id, meshes:entity.parts[motor], label:motor,
      detail:motorFaultLabels[fault], tone:'fault',
      select:() => {setSelected(entity.id, motor); showPanel('devices');},
    }] : [])];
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
  const creation = editDisabled ? [] :
    sceneCreationEntries(editor.workspace.templates, false, addRobot, addObject);
  const menuTarget = hierarchyMenu?.target;
  const menuEntity = menuTarget === '@scene' ? graph.root : menuTarget ? graph.byId.get(menuTarget) : null;
  const rename = (id:string) => {
    setSceneExpanded(true);
    showPanel('hierarchy');
    setRenaming(id);
    setRenameValue(id);
  };
  const finishRename = () => apply({type:'rename', id:renaming, name:renameValue}, () => setRenaming(null));
  const menuEntries = hierarchyMenu && menuEntity !== undefined ? hierarchyEntries({
    target:menuEntity, mesh:hierarchyMenu.mesh, templates:editor.workspace.templates, creation, open, edit:apply,
    rename:() => {if (menuEntity?.id) rename(menuEntity.id);},
    inspectMotor:name => {focusMotor(name); showPanel('devices');}, debug:debug.open,
    editable:!editDisabled, canPaste:!!clipboard,
    undo:editor.canUndo ? editor.undo : undefined, redo:editor.canRedo ? editor.redo : undefined,
    expanded:sceneExpanded, toggle:() => setSceneExpanded(value => !value),
  }) : [];
  const saveShortcut = (event:React.KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's' || event.altKey || event.shiftKey) return;
    if ((event.target as HTMLElement).closest('[role="dialog"], .xterm, .remote-control, .teaching-control')) return;
    event.preventDefault();
    if (editor.dirty && !editDisabled && !event.repeat) void editor.save();
  };
  const onHierarchyKeyDown=(event:React.KeyboardEvent)=>{
    if((event.target as HTMLElement).closest('input,textarea,[contenteditable="true"]'))return;
    if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){
      event.preventDefault();event.stopPropagation();
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-hierarchy-target]')
        ?? event.currentTarget.querySelector<HTMLElement>(sceneExpanded ? '[data-selected="true"]' : '[data-hierarchy-target="@scene"]');
      const key = row?.dataset.hierarchyTarget ?? '@scene';
      const rect = (row ?? event.currentTarget).getBoundingClientRect();
      if (key !== (selected ?? '@scene')) pick(key === '@scene' ? null : key);
      setHierarchyMenu({target:key, left:rect.left + 32, top:rect.bottom});
      return;
    }
    const modifier=event.ctrlKey||event.metaKey,key=event.key.toLowerCase();
    const editableTarget = target.kind==='robot'||target.kind==='object';
    let action:(()=>void)|undefined;
    if (!editDisabled) {
      if(modifier&&key==='z')action=event.shiftKey?editor.redo:editor.undo;
      if(modifier&&key==='y')action=editor.redo;
      if(modifier&&key==='v'&&clipboard)action=()=>apply({type:'paste'});
      if(editableTarget){
        if(modifier&&key==='x')action=()=>apply({type:'cut',id:target.id});
        if(modifier&&key==='d')action=()=>apply({type:'duplicate',id:target.id});
        if(event.key==='F2')action=()=>rename(target.id);
        if(event.key==='Delete')action=()=>apply({type:'remove',id:target.id});
      }
    }
    if(editableTarget && modifier && key==='c')action=()=>apply({type:'copy',id:target.id});
    if(!modifier&&key==='f')action=()=>locate(target,motor);
    if(action){event.preventDefault();event.stopPropagation();action();}
  };
  const openHierarchyMenu=(event:React.MouseEvent,target:string|null)=>{
    event.preventDefault();event.stopPropagation();pick(target==='@scene'?null:target);
    setHierarchyMenu({...menuPosition(event),target});
  };
  const hierarchyName=(id:string)=>renaming===id?<TextField size="small" autoFocus value={renameValue} slotProps={{htmlInput:{'aria-label':'重命名实例'}}}
    onFocus={event=>event.target.select()} onContextMenu={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} onChange={event=>setRenameValue(event.target.value)}
    onBlur={()=>setRenaming(null)} onKeyDown={event=>{event.stopPropagation();if(event.key==='Enter'){event.preventDefault();finishRename();}if(event.key==='Escape')setRenaming(null);}}/>:<ListItemText primary={id} title={id} slotProps={{primary:{noWrap:true}}}/>;
  // A child's icon starts directly beneath the scene label.
  const disclosureWidth = 28, iconWidth = 26, iconGap = 4;
  const hierarchyRow = (entity: SceneEntity) => {
    const root = entity.kind === 'scene', key = entity.id ?? '@scene', chosen = selected === entity.id;
    return <Box component={root ? 'div' : 'li'} key={entity.key} data-hierarchy-target={key} data-selected={chosen}
      onContextMenu={(event: React.MouseEvent) => openHierarchyMenu(event, key)}
      sx={{display:'flex', alignItems:'center', minHeight:38,
        bgcolor:chosen ? 'action.selected' : undefined, '&:hover':{bgcolor:'action.hover'}}}>
      {root && <IconButton size="small" aria-label={sceneExpanded ? '折叠场景' : '展开场景'}
        aria-expanded={sceneExpanded} onClick={() => setSceneExpanded(value => !value)}
        sx={{width:disclosureWidth, height:disclosureWidth, '& svg':{
          transform:sceneExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
          transition:transitions.create('transform', {duration:treeDuration, easing:treeEasing}),
        }}}>
        <ChevronRight size={16}/>
      </IconButton>}
      <ListItemButton aria-label={entity.label} aria-keyshortcuts="Shift+F10"
        sx={{py:.5, pl:(root ? iconGap : disclosureWidth + iconGap + iconWidth) + 'px', pr:1, minWidth:0}}
        onClick={() => pick(entity.id)} onDoubleClick={() => locate(entity)}>
        <ListItemIcon sx={{minWidth:iconWidth, color:chosen ? 'primary.main' : 'text.secondary'}}>
          <ObjectIcon target={entity}/>
        </ListItemIcon>
        {root || entity.kind === 'world'
          ? <ListItemText primary={entity.label} title={entity.label} slotProps={{primary:{noWrap:true}}}/>
          : hierarchyName(entity.label)}
      </ListItemButton>
    </Box>;
  };
  const hierarchy = (
    <Box sx={{height:'100%',minHeight:120}} aria-label="层级面板" tabIndex={0} onKeyDown={onHierarchyKeyDown} onContextMenu={event=>openHierarchyMenu(event,null)}>
      <SceneAddMenu entries={creation}/>
      <List dense>
        <li>
          {hierarchyRow(graph.root)}
          <Collapse in={sceneExpanded} timeout={treeDuration} easing={treeEasing} unmountOnExit onEntered={revealSelection}>
            <List dense disablePadding aria-label="场景对象">
              {graph.entities.slice(1).map(hierarchyRow)}
            </List>
          </Collapse>
        </li>
      </List>
    </Box>
  );
  const inspector = selected==='@world'&&editor.draft?.world?<Stack spacing={3}>
    <PropertySection title="场地资源"><Property label="资源" value={editor.draft.world.key}/>
    <Property label="资源指纹" value={editor.draft.world.fingerprint}/>
    <Property label="场景预览" value={editor.draft.world.mesh_url?'可用':'缺少预览'}/></PropertySection>
    <PropertySection title="地面接触" section="physics">
      <GroundFrictionField disabled={editDisabled} value={editor.draft.ground_friction}
        onChange={value=>apply({type:'ground', field:'ground_friction', value})}/>
      <GroundFrictionField label="滚动阻力系数" maximum={1} placeholder="默认 0.005" disabled={editDisabled}
        value={editor.draft.ground_rolling_resistance} onChange={value=>apply({type:'ground', field:'ground_rolling_resistance', value})}/>
      <Typography variant="caption" color="text.secondary">滚动阻力作用于轮轴，默认值为 0.005，设为 0 可关闭。{browser?'下次启动仿真时生效。':'保存并重新加载后生效。'}</Typography>
    </PropertySection>
  </Stack>:object && editor.draft ? <SceneObjectProperties object={object} draft={editor.draft} disabled={editDisabled} apply={apply}/> : (
    <Stack spacing={3}>
      {robot && instance && editor.draft ? (
        <>
          <PropertySection title="实例配置">
          <SceneIdentifier label="实例标识" draft={editor.draft} id={instance.id} disabled={editDisabled} apply={apply}/>
          <InspectorField
            size="small"
            select
            label="机器人引用"
            value={instance.template}
            disabled={editDisabled}
            onChange={e => apply({type:'template', id:selected, key:e.target.value})}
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
                if (Number.isFinite(n)) apply({type:'coordinate', id:selected, axis:index, value:n});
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
              if (Number.isFinite(n)) apply({type:'pose', id:selected, value:{yaw_rad:n}});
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
                onChange={(_, all) => apply({type:'programs', id:selected, all})}
              />
            }
            label="使用定义中的全部程序"
          />
          <ProgramControls robot={robot.runtime} run={run} definitions={template?.programs ?? []}
            enabled={instance.programs} disabled={editDisabled} onChange={(program, enabled) => apply({type:'program', id:selected, program, enabled})}/>
          </PropertySection>
          <Button
            color="error"
            disabled={editDisabled}
            onClick={() => apply({type:'remove', id:selected})}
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
        {...preparation}
        key={editor.saved?.key}
        instances={editor.draft?.robots || []}
        objects={editor.draft?.objects||[]}
        world={editor.draft?.world}
        models={sceneModels(editor.workspace?.templates || [],catalog)}
        selected={selected}
        focusRequest={focusRequest}
        disabled={editDisabled}
        onSelect={pick}
        markers={markers}
        partNames={robot&&motor?robot.parts[motor]:undefined}
        onObjectMenu={(id,left,top,mesh)=>{pick(id);setHierarchyMenu({left,top,target:id,mesh});}}
        onChange={(id, value) => apply({type:'pose', id, value})}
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
  const canLoad = !browser && !disabled && !editDisabled && ['configured','stopped','failed'].includes(liveScene.phase);
  return (
    <Box ref={panelRoot} className="project-editor" onKeyDown={saveShortcut}>
      <DebugProvider v={debug}>
        <Stack
          direction="row"
          className="editor-toolbar scene-toolbar"
          sx={{alignItems:"center", flexWrap:"wrap"}}
        >
          <Stack direction="row" className="scene-identity">
            {onExit && (
              <IconButton
                aria-label="返回项目"
                onClick={() => {
                  if (editor.dirty && !simulation.locked)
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
            <Typography component="span" variant="subtitle2" noWrap className="project-name">
              {offlineEditor ? 'GKD Arena' : projectId}
            </Typography>
            <ChevronRight className="scene-separator" size={15} aria-hidden/>
            <SceneSelector
              open={sceneSelectorOpen}
              currentKey={editor.saved.key}
              currentName={scene.id}
              scenes={editor.workspace.scenes}
              busy={editDisabled}
              dirty={editor.dirty}
              onOpen={() => setSceneSelectorOpen(true)}
              onClose={() => setSceneSelectorOpen(false)}
              onSelect={key => { void editor.open(key); }}
              onCreate={source => { setCopySceneSource(source ?? null); setSceneName(''); setNewScene(true); }}
              onValidate={() => void editor.validate()}
              onRefresh={() => void editor.retry()}
              onDiscard={() => void editor.discard()}
              onLoad={canLoad ? key => void (key === editor.saved.key ? editor.load() : editor.loadScene(key)) : undefined}
              onImport={offlineEditor ? () => importFile.current?.click() : undefined}
              onExport={offlineEditor ? editor.exportScene : undefined}
            />
            {editor.dirty && <Tooltip title="保存场景 (Ctrl+S)">
              <IconButton aria-label="保存场景" aria-keyshortcuts="Control+s Meta+s" color="primary" size="small"
                disabled={editDisabled} onClick={() => void editor.save()}><Save size={18}/></IconButton>
            </Tooltip>}
          </Stack>
          <ProjectTools debug={debug} robots={graph.robots}
            scene={graph.bound ? liveScene : {...liveScene, id:graph.root.label}}
            online={online} browser={browser} bound={graph.bound}
            validate={editDisabled ? undefined : () => void editor.validate()}
            checkCompatibility={simulation.checkCompatibility}
            motorFaults={faults && faultTarget ? () => open(faultTarget, 'devices') : undefined}
            openControl={openControl} resetLayout={() => {
              const model = Model.fromJson(defaultLayout());
              setLayout(model);
              saveLayout(layoutKey, model);
            }}/>
          <Stack direction="row" className="scene-run-actions" sx={{alignItems:'center', ml:'auto', gap:1}}>
            {browser&&!browserWorker&&<Typography variant="caption" color="warning.main">
              当前版本未包含浏览器仿真模块
            </Typography>}
            {browser && liveScene.phase==='running' && <Button size="small" variant="outlined"
              startIcon={simulation.session?.paused?<Play size={15}/>:<Pause size={15}/>}
              onClick={simulation.session?.togglePause}>{simulation.session?.paused?'继续仿真':'暂停仿真'}</Button>}
            {(!browser || !simulation.locked) && <Button
              size="small"
              variant="contained"
              disabled={run.disabled||!run.start}
              startIcon={<Play size={15} />}
              onClick={run.start}
            >
              {browser ? liveScene.phase==='starting'?'正在启动…':needsRestart?'重新启动仿真':'启动仿真'
                : needsRestart?"重新启动场景":"启动场景"}
            </Button>}
            {canStop && <Button
              size="small"
              variant="outlined"
              title={browser?'结束本次运行，恢复场景初始姿态':undefined}
              disabled={browser ? !canStop : run.disabled||!run.stop}
              startIcon={<Square size={14} />}
              onClick={run.stop}
            >
              {browser ? liveScene.phase==='starting'?'取消启动':'停止仿真'
                : '停止场景'}
            </Button>}
          </Stack>
        </Stack>
        <EditorContextMenu key={hierarchyMenu ? JSON.stringify(hierarchyMenu) : 'closed'}
          label="层级操作" position={hierarchyMenu} entries={menuEntries} onClose={() => setHierarchyMenu(null)}/>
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
        <PanelDock label="编辑器可停靠工作区"
          model={layout}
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
                {robot&&<SceneDevices target={robot} motor={motor} focusMotor={focusMotor} faults={faults}/>}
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
        {robot && ((docks.remote && remoteHost) || (docks.teaching && teachingHost)) &&
          <SceneRemotes key={robot.key} target={robot} run={run}
            remoteHost={docks.remote?remoteHost:null} teachingHost={docks.teaching?teachingHost:null}/>}

        <SceneStatusBar
          connected={connected}
          robots={graph.robots}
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

import SceneRemotes from "./SceneRemotes";
import PropertySection from "./PropertySection";
import InspectorField from "./InspectorField";
import GroundFrictionField from "./GroundFrictionField";
import {PropertyRow,PropertyRows} from "./PropertyRows";
import SceneStatusBar from "./SceneStatusBar";
import SceneSelector from "./SceneSelector";
import NavigationView from "./NavigationView";
import SceneAddMenu, {sceneCreationEntries} from "./SceneAddMenu";
import EditorContextMenu, {type EditorMenuEntry} from "./EditorContextMenu";
import SceneObjectProperties from "./SceneObjectProperties";
import type {ObjectGeometry,SceneObject} from "./api";
import {sceneModels} from "./scene-models";
import { useSceneDraft } from "./useSceneDraft";
import { useNotifications } from "./notifications";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Actions, Layout, Model } from "flexlayout-react";
import "flexlayout-react/style/light.css";
import {
  defaultLayout,
  loadLayout,
  saveLayout,
  syncMaximize,
} from "./editor-layout";
import {
  Box,
  IconButton,
  Menu,
  Button,
  Chip,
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
  Bot,
  Box as ObjectIcon,
  FolderOpen,
  Layers,
  Play,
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
import { request, phase, type Catalog, type Status } from "./api";
const SceneViewport = lazy(() => import("./SceneViewport"));
export interface ProjectEditorProps {
  onReady?:()=>void;
  onLoadError?:(message:string)=>void;
  scene: Status["scene"];
  catalog: Catalog | null;
  disabled: boolean;
  operate: (path: string, label: string) => Promise<void>;
  runtimePanel: (id: string) => ReactNode;
  onExit?: () => void;
  onRefresh?: () => void;
  connected?: boolean;
}
export default function ProjectEditor({
  scene: liveScene,
  catalog,
  disabled,
  operate,
  runtimePanel,
  onExit,
  onRefresh,
  connected,
  onReady,
  onLoadError,
}: ProjectEditorProps) {
  const editor = useSceneDraft(onRefresh,onLoadError),
    notify = useNotifications();
  const [selected, setSelected] = useState<string | null>(null),
    [newScene, setNewScene] = useState(false),
    [sceneName, setSceneName] = useState("");
  const [hierarchyMenu,setHierarchyMenu]=useState<{left:number;top:number;target:string|null}|null>(null);
  const [sceneSelectorOpen, setSceneSelectorOpen] = useState(false);
  const [sceneTarget,setSceneTarget]=useState<string|null>(null);
  const [copySceneSource,setCopySceneSource]=useState<string|null>(null);
  const [clipboard,setClipboard]=useState<SceneObject|NonNullable<typeof editor.draft>['robots'][number]|null>(null);
  const [renaming,setRenaming]=useState<string|null>(null),[renameValue,setRenameValue]=useState('');
  const [focusRequest,setFocusRequest]=useState(0);
  const [sceneExpanded,setSceneExpanded]=useState(true);
  const [clipboardCut,setClipboardCut]=useState(false);
  const object=editor.draft?.objects?.find(o=>o.id===selected);
  const needsRestart=liveScene.phase==='failed'||liveScene.robots.some(r=>r.phase==='failed');
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [sceneMenu, setSceneMenu] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [layout, setLayout] = useState(() => loadLayout(liveScene.id));
  const scene: Status["scene"] = editor.draft
    ? {
        ...liveScene,
        id: editor.draft.id,
        robots: editor.draft.robots.map((r) => {
          const template = editor.workspace?.templates.find(
            (t) => t.key === r.template,
          );
          const live = editor.applied
            ? liveScene.robots.find((x) => x.instance_id === r.id)
            : undefined;
          return (
            live || {
              instance_id: r.id,
              definition_id: template?.definition_id || r.template,
              phase: "configured",
              environment_running: false,
              devices_ready: false,
              programs: [],
              failure: null,
            }
          );
        }),
      }
    : liveScene;
  const robot = scene.robots.find((r) => r.instance_id === selected);
  const instance = editor.draft?.robots.find((r) => r.id === selected);
  const template = editor.workspace?.templates.find(
    (t) => t.key === instance?.template,
  );
  const definition = catalog?.robots.find(
    (r) =>
      r.definition_id === (template?.definition_id || robot?.definition_id),
  );
  const editDisabled = editor.working || !editor.draft;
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
  const errors = liveScene.robots.flatMap((r) => [
    ...(r.failure ? [`${r.instance_id}：${r.failure}`] : []),
    ...r.programs
      .filter((p) => p.error)
      .map((p) => `${r.instance_id} 的 ${p.id} 程序：${p.error}`),
  ]);
  useEffect(() => {
    if (!editor.dirty) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [editor.dirty]);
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
  const focusSelected=()=>{layout.doAction(Actions.selectTab('viewport'));setFocusRequest(n=>n+1);};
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
  const hierarchyEntries:EditorMenuEntry[]=[
    {id:'undo',label:'撤销',shortcut:'Ctrl+Z',icon:<Undo2 size={16}/>,disabled:editDisabled||!editor.canUndo,action:editor.undo},
    {id:'redo',label:'重做',shortcut:'Ctrl+Shift+Z',icon:<Redo2 size={16}/>,disabled:editDisabled||!editor.canRedo,action:editor.redo},
    ...(targetItem?[
      {id:'cut',label:'剪切',shortcut:'Ctrl+X',icon:<Scissors size={16}/>,dividerBefore:true,disabled:editDisabled,action:cutTarget},
      {id:'copy',label:'复制',shortcut:'Ctrl+C',icon:<Copy size={16}/>,action:copyTarget},
    ]:[]),
    {id:'paste',label:'粘贴',shortcut:'Ctrl+V',icon:<ClipboardPaste size={16}/>,disabled:editDisabled||!clipboard,action:()=>clipboard&&pasteItem(clipboard)},
    ...(targetItem?[
      {id:'duplicate',label:'创建副本',shortcut:'Ctrl+D',icon:<Copy size={16}/>,disabled:editDisabled,action:duplicateTarget},
      {id:'rename',label:'重命名',shortcut:'F2',icon:<Pencil size={16}/>,disabled:editDisabled,action:renameTarget},
      {id:'delete',label:'删除',shortcut:'Delete',icon:<Trash2 size={16}/>,disabled:editDisabled,danger:true,action:removeTarget},
      {id:'focus',label:'聚焦选中项',shortcut:'F',icon:<Crosshair size={16}/>,dividerBefore:true,action:focusSelected},
      {id:'properties',label:'属性',icon:<Settings2 size={16}/>,action:()=>layout.doAction(Actions.selectTab('inspector'))},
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
    ]:[]),
    ...sceneCreationEntries(editor.workspace?.templates||[],editDisabled,addRobot,addObject).map((entry,index)=>({...entry,id:'create-'+entry.id,label:entry.id==='robots'?'添加机器人':'3D 物体',dividerBefore:index===0})),
    ...(!targetItem?[
      {id:'expand-all',label:'展开层级',dividerBefore:true,action:()=>setSceneExpanded(true)},
      {id:'collapse-all',label:'折叠层级',action:()=>setSceneExpanded(false)},
    ]:[]),
  ];
  const sceneNodeEntries:EditorMenuEntry[]=[
    {id:'save',label:'保存场景',shortcut:'Ctrl+S',icon:<Save size={16}/>,disabled:editDisabled||!editor.dirty,action:()=>void editor.save()},
    {id:'validate',label:'校验场景',icon:<FileCheck size={16}/>,disabled:editDisabled,action:()=>void editor.validate()},
    {id:'load',label:'加载场景',icon:<FolderInput size={16}/>,disabled:editDisabled||editor.dirty||!editor.saved?.revision||!['configured','stopped','failed'].includes(liveScene.phase),action:()=>void editor.load()},
    {id:'expand-scene',label:sceneExpanded?'折叠层级':'展开层级',dividerBefore:true,action:()=>setSceneExpanded(value=>!value)},
    ...sceneCreationEntries(editor.workspace?.templates||[],editDisabled,addRobot,addObject).map((entry,index)=>({...entry,label:entry.id==='robots'?'添加机器人':'3D 物体',dividerBefore:index===0})),
  ];
  const onHierarchyKeyDown=(event:React.KeyboardEvent)=>{
    if((event.target as HTMLElement).closest('input,textarea,[contenteditable="true"]'))return;
    const modifier=event.ctrlKey||event.metaKey,key=event.key.toLowerCase();
    let action:(()=>void)|undefined;
    if(modifier&&key==='s')action=()=>void editor.save();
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
    event.preventDefault();event.stopPropagation();setSelected(target==='@scene'?null:target);setHierarchyMenu({left:event.clientX,top:event.clientY,target});
  };
  const hierarchyName=(id:string)=>renaming===id?<TextField size="small" autoFocus value={renameValue} slotProps={{htmlInput:{'aria-label':'重命名实例'}}}
    onFocus={event=>event.target.select()} onClick={event=>event.stopPropagation()} onChange={event=>setRenameValue(event.target.value)}
    onBlur={()=>setRenaming(null)} onKeyDown={event=>{event.stopPropagation();if(event.key==='Enter'){event.preventDefault();finishRename();}if(event.key==='Escape')setRenaming(null);}}/>:<ListItemText primary={id}/>;
  const hierarchy = (
    <Box sx={{height:'100%',minHeight:120}} aria-label="层级面板" tabIndex={0} onKeyDown={onHierarchyKeyDown} onContextMenu={event=>openHierarchyMenu(event,null)}>
      <SceneAddMenu templates={editor.workspace?.templates||[]} disabled={editDisabled} onRobot={addRobot} onObject={addObject}/>
      <List dense>
        <ListItemButton selected={selected===null} onContextMenu={event=>openHierarchyMenu(event,'@scene')} onClick={() => {setSelected(null);setSceneExpanded(value=>!value);}}>
          {sceneExpanded?<ChevronDown size={16}/>:<ChevronRight size={16}/>}
          <ListItemIcon><Layers size={18}/></ListItemIcon><ListItemText primary={scene.id}/>
        </ListItemButton>
        {sceneExpanded&&editor.draft?.world&&<ListItemButton onContextMenu={event=>openHierarchyMenu(event,'@world')} selected={selected==='@world'} onClick={()=>setSelected('@world')} sx={{pl:4}}>
          <ListItemIcon><Layers size={18}/></ListItemIcon><ListItemText primary="场地" secondary={editor.draft.world.mesh_url?editor.draft.world.key:'缺少场地预览，禁止运行'}/>
        </ListItemButton>}
        {sceneExpanded&&scene.robots.map(r=><ListItemButton key={r.instance_id} selected={selected===r.instance_id} onClick={()=>setSelected(r.instance_id)} onContextMenu={event=>openHierarchyMenu(event,r.instance_id)} sx={{pl:4}}>
          <ListItemIcon><Bot size={18}/></ListItemIcon>{hierarchyName(r.instance_id)}
        </ListItemButton>)}
        {sceneExpanded&&editor.draft?.objects?.map(o=><ListItemButton key={o.id} selected={selected===o.id} onClick={()=>setSelected(o.id)} onContextMenu={event=>openHierarchyMenu(event,o.id)} sx={{pl:4}}>
          <ListItemIcon><ObjectIcon size={18}/></ListItemIcon>{hierarchyName(o.id)}
        </ListItemButton>)}
      </List>
    </Box>
  );
  const inspector = selected==='@world'&&editor.draft?.world?<Stack spacing={3}>
    <Typography variant="h6">场地</Typography><PropertySection title="场地资源"><Property label="资源" value={editor.draft.world.key}/>
    <Property label="资源指纹" value={editor.draft.world.fingerprint}/>
    <Property label="场景预览" value={editor.draft.world.mesh_url?'已配置':'未配置'}/></PropertySection>
    <PropertySection title="地面接触">
      <GroundFrictionField disabled={editDisabled} value={editor.draft.ground_friction}
        onChange={value=>editor.setDraft(d=>d?{...d,ground_friction:value}:d)}/>
      <GroundFrictionField label="滚动阻力系数" maximum={1} placeholder="默认 0.005" disabled={editDisabled}
        value={editor.draft.ground_rolling_resistance} onChange={value=>editor.setDraft(d=>d?{...d,ground_rolling_resistance:value}:d)}/>
      <Typography variant="caption" color="text.secondary">滚动阻力作用于轮轴，留空使用默认值 0.005，设为 0 可关闭；保存、重新加载并启动场景后生效。</Typography>
    </PropertySection>
  </Stack>:object ? <SceneObjectProperties object={object} disabled={editDisabled} onChange={patchObject} onRemove={()=>{editor.setDraft(d=>d?{...d,objects:d.objects?.filter(o=>o.id!==selected)}:d);setSelected(null);}}/> : (
    <Stack spacing={3}>
      <Typography variant="h6">{robot?.instance_id || scene.id}</Typography>
      {robot && <Chip
        sx={{ alignSelf: "start" }}
        size="small"
        label={
          phase[robot?.phase || scene.phase] || robot?.phase || scene.phase
        }
      />}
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
          <PropertySection title="初始位姿">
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
          <PropertySection title="实例程序">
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
          {instance.programs !== null &&
            template?.programs.map((id) => (
              <FormControlLabel
                key={id}
                control={
                  <Checkbox
                    checked={instance.programs?.includes(id) || false}
                    disabled={editDisabled}
                    onChange={(_, checked) =>
                      patch({
                        programs: checked
                          ? [...(instance.programs || []), id]
                          : (instance.programs || []).filter((p) => p !== id),
                      })
                    }
                  />
                }
                label={id}
              />
            ))}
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
          <PropertySection title="定义与运行">
          <Property label="机器人定义" value={robot.definition_id} />
          <Property
            label="定义版本"
            value={definition?.version || "未版本化"}
          />
          <Property
            label="运行环境"
            value={robot.environment_running ? "运行中" : "未运行"}
          />
          <Property
            label="设备"
            value={robot.devices_ready ? "就绪" : "未就绪"}
          />
          </PropertySection>
        </>
      ) : (
        <PropertySection title="场景概况">
          <Property
            label="物理步进"
            value={scene.physics_running ? "运行中" : "未运行"}
          />
          <Property label="机器人数量" value={String(scene.robots.length)} />
          <Property
            label="赛事"
            value={scene.competition_enabled ? "已启用" : "未启用"}
          />
        </PropertySection>
      )}
    </Stack>
  );
  const viewport = (
    <Suspense fallback={<Typography sx={{ p: 2 }}>加载场景视图…</Typography>}>
      {editor.draft&&<SceneViewport
        onReady={onReady}
        onLoadError={onLoadError}
        key={editor.saved?.key}
        instances={editor.draft?.robots || []}
        objects={editor.draft?.objects||[]}
        world={editor.draft?.world}
        models={sceneModels(editor.workspace?.templates || [],catalog)}
        selected={selected}
        focusRequest={focusRequest}
        disabled={editDisabled}
        onSelect={setSelected}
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
  const devices = definition ? (
    <Stack spacing={2}>
      <Typography variant="subtitle2">{definition.definition_id}</Typography>
      <Property label="CAN" value={definition.can_buses.join("、") || "无"} />
      <Property
        label="串口"
        value={definition.serial_ports.join("、") || "无"}
      />
      {definition.motors.map((m) => (
        <Box key={m.name}>
          <Typography variant="body2">{m.name}</Typography>
          <Typography variant="caption" color="text.secondary">
            {m.model}，{m.bus} 地址 {m.id}
          </Typography>
        </Box>
      ))}
    </Stack>
  ) : (
    <Typography variant="body2" color="text.secondary">
      在场景层级中选择机器人，查看设备连接。
    </Typography>
  );
  const sceneMenuActions = (entries: EditorMenuEntry[]): EditorMenuEntry[] => entries.map(entry => ({
    ...entry,
    children: entry.children ? sceneMenuActions(entry.children) : undefined,
    action: entry.action ? () => { setSceneSelectorOpen(false); entry.action?.(); } : undefined,
  }));
  return (
    <Box className="project-editor">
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
              if (editor.dirty)
                notify("请先保存或放弃当前场景修改。", "warning");
              else onExit();
            }}
          >
            <ChevronLeft size={20} />
          </IconButton>
        )}
        <IconButton
          id="project-menu-trigger"
          aria-controls={menuAnchor ? "project-menu" : undefined}
          sx={{ bgcolor: menuAnchor ? "action.selected" : undefined }}
          aria-label="项目菜单"
          aria-haspopup="menu"
          aria-expanded={!!menuAnchor}
          onClick={(e) => setMenuAnchor(e.currentTarget)}
        >
          <MenuIcon size={20} />
        </IconButton>
        <Menu
          id="project-menu"
          anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
          transformOrigin={{ vertical: "top", horizontal: "left" }}
          slotProps={{ list: { "aria-labelledby": "project-menu-trigger" } }}
          anchorEl={menuAnchor}
          open={!!menuAnchor}
          onClose={() => setMenuAnchor(null)}
        >
          <MenuItem
            disabled={editDisabled}
            onClick={() => {
              setMenuAnchor(null);
              void editor.validate();
            }}
          >
            <ListItemIcon>
              <FileCheck size={24} strokeWidth={1.75} />
            </ListItemIcon>
            <ListItemText>校验场景</ListItemText>
          </MenuItem>
          <MenuItem
            disabled={editDisabled || !editor.dirty}
            onClick={() => {
              setMenuAnchor(null);
              void editor.save();
            }}
          >
            <ListItemIcon>
              <Save size={24} strokeWidth={1.75} />
            </ListItemIcon>
            <ListItemText>保存场景</ListItemText>
          </MenuItem>
          <MenuItem
            disabled={editDisabled || !editor.dirty}
            onClick={() => {
              setMenuAnchor(null);
              void editor.discard();
            }}
          >
            <ListItemIcon>
              <Undo2 size={24} strokeWidth={1.75} />
            </ListItemIcon>
            <ListItemText>放弃修改</ListItemText>
          </MenuItem>
          <MenuItem
            disabled={
              disabled ||
              editor.working ||
              editor.dirty ||
              editor.applied ||
              !["configured", "stopped"].includes(liveScene.phase)
            }
            onClick={() => {
              setMenuAnchor(null);
              void editor.load();
            }}
          >
            <ListItemIcon>
              <FolderInput size={24} strokeWidth={1.75} />
            </ListItemIcon>
            <ListItemText>加载场景</ListItemText>
          </MenuItem>
          <Divider />
          <MenuItem
            onClick={() => {
              setMenuAnchor(null);
              onRefresh?.();
              void editor.retry();
            }}
          >
            <ListItemIcon>
              <RefreshCw size={24} strokeWidth={1.75} />
            </ListItemIcon>
            <ListItemText>刷新</ListItemText>
          </MenuItem>
          <MenuItem
            onClick={() => {
              setMenuAnchor(null);
              const model = Model.fromJson(defaultLayout());
              setLayout(model);
              saveLayout(scene.id, model);
            }}
          >
            <ListItemIcon>
              <PanelsTopLeft size={24} strokeWidth={1.75} />
            </ListItemIcon>
            <ListItemText>重置布局</ListItemText>
          </MenuItem>
        </Menu>
        <SceneSelector
          open={sceneSelectorOpen}
          contextMenuOpen={!!sceneMenu}
          currentKey={editor.saved?.key}
          currentName={scene.id}
          scenes={editor.workspace?.scenes || []}
          busy={editor.working}
          dirty={editor.dirty}
          onOpen={() => setSceneSelectorOpen(true)}
          onClose={() => setSceneSelectorOpen(false)}
          onSelect={key => { void editor.open(key); setSelected(null); }}
          onCreate={() => { setCopySceneSource(null); setSceneName(""); setNewScene(true); }}
          onManage={(event, key) => { setSceneTarget(key); setSceneMenu({ left: event.clientX, top: event.clientY }); }}
        />
        <Box sx={{ flexGrow: 1 }} />
        <Button
          size="small"
          variant="contained"
          disabled={
            disabled || editor.working || !editor.draft || (!["configured", "stopped"].includes(liveScene.phase)&&!needsRestart)
          }
          startIcon={<Play size={15} />}
          onClick={() => void (async () => {
            if(needsRestart){await operate("scene/stop","停止故障场景");const status=await request<Status>("status");if(status.scene.phase!=="stopped"){notify("场景尚未停止，请稍后重试","error");return;}if(await editor.prepareRun())await operate("scene/start","重新启动场景");}
            else if(await editor.prepareRun())await operate("scene/start","启动场景");
          })().catch(error=>notify(error instanceof Error?error.message:String(error),"error"))}
        >
          {needsRestart?"重新启动场景":"启动场景"}
        </Button>
        <Button
          size="small"
          variant="outlined"
          disabled={disabled}
          startIcon={<Square size={14} />}
          onClick={() => void operate("scene/stop", "停止场景")}
        >
          停止场景
        </Button>
      </Stack>
      <EditorContextMenu key={hierarchyMenu?`${hierarchyMenu.left}:${hierarchyMenu.top}:${hierarchyMenu.target}`:'hierarchy-closed'} label="层级操作" position={hierarchyMenu} entries={hierarchyMenu?.target==='@scene'?sceneNodeEntries:hierarchyMenu?.target==='@world'?[
        {id:'world-properties',label:'场地属性',icon:<Layers size={16}/>,action:()=>layout.doAction(Actions.selectTab('inspector'))},
      ]:hierarchyEntries} onClose={()=>setHierarchyMenu(null)}/>
      <EditorContextMenu key={sceneMenu?`${sceneMenu.left}:${sceneMenu.top}:${sceneTarget}`:'scene-closed'} label="项目场景操作" position={sceneMenu} onClose={()=>setSceneMenu(null)} entries={sceneMenuActions([
        {id:'create-scene',label:'创建',icon:<Plus size={18}/>,disabled:editor.working,children:[{id:'new-scene',label:'新建场景',icon:<FilePlus2 size={18}/>,action:()=>{setCopySceneSource(null);setSceneName('');setNewScene(true);}}]},
        ...(sceneTarget?[
          {id:'open-scene',label:'打开场景',icon:<FolderOpen size={18}/>,disabled:editor.working,action:()=>{void editor.open(sceneTarget);setSelected(null);}},
          {id:'show-scene',label:'在层级中显示',icon:<Layers size={16}/>,disabled:editor.working||editor.dirty,action:()=>{void editor.open(sceneTarget).then(()=>{setSelected(null);setSceneExpanded(true);layout.doAction(Actions.selectTab('hierarchy'));});}},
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
      <Box className="editor-dock" aria-label="编辑器可停靠工作区">
        <Layout
          model={layout}
          realtimeResize
          factory={(node) => {
            const content: Record<string, ReactNode> = {
              hierarchy,
              viewport,
              navigation:<NavigationView robots={liveScene.robots} sceneId={liveScene.id} active={node.isVisible()}/>,
              remote: <SceneRemotes scene={liveScene} catalog={catalog} disabled={disabled || connected === false}/>,
              runtime: (
                <Stack spacing={2}>
                  {(robot ? [robot] : scene.robots).map((r) => (
                    <Box key={r.instance_id}>
                      {editor.applied &&
                      liveScene.robots.some(
                        (live) => live.instance_id === r.instance_id,
                      ) ? (
                        <Stack spacing={2}>

                          {runtimePanel(r.instance_id)}
                        </Stack>
                      ) : (
                        <Typography variant="body2">
                          此场景配置尚未加载到运行环境。
                        </Typography>
                      )}
                    </Box>
                  ))}
                </Stack>
              ),
              inspector,
              devices,
              console: (
                <Stack spacing={1}>
                  <Typography variant="caption" color="text.secondary">
                    显示运行服务当前报告的故障，尚未接入进程日志流。
                  </Typography>
                  {errors.length ? (
                    errors.map((e, i) => (
                      <Typography key={i} color="error" variant="body2">
                        {e}
                      </Typography>
                    ))
                  ) : (
                    <Typography variant="body2">暂无运行故障</Typography>
                  )}
                </Stack>
              ),
            };
            return (
              <Box className={"dock-content dock-content-" + node.getId()}>
                {content[node.getComponent() || ""]}
              </Box>
            );
          }}
          onModelChange={(model) => {
            syncMaximize(model);
            saveLayout(scene.id, model);
          }}
        />
      </Box>
      <SceneStatusBar
        connected={connected}
        dirty={editor.dirty}
        applied={editor.applied}
        working={editor.working}
        scenePhase={liveScene.phase}
        physicsRunning={liveScene.physics_running}
        onNavigate={panel => {
          const maximized = layout.getMaximizedTabset();
          if (maximized && layout.getNodeById(panel)?.getParent() !== maximized) {
            layout.doAction(Actions.maximizeToggle(maximized.getId()));
          }
          layout.doAction(Actions.selectTab(panel));
        }}
        onOpenScenes={() => setSceneSelectorOpen(true)}
      />
    </Box>
  );
}
function Property({ label, value }: { label: string; value: string }) {
  return <PropertyRows><PropertyRow label={label}><Typography variant="body2" sx={{fontSize:13,py:.5,overflowWrap:"anywhere"}}>{value}</Typography></PropertyRow></PropertyRows>;
}

import {forwardRef,useEffect,useImperativeHandle,useState} from 'react';
import {Alert,Box,Chip,Link,LinearProgress,List,ListItemButton,Menu,MenuItem,Stack,Typography} from '@mui/material';
import {request,type DeviceModel} from './api';
import DeviceParameterForm from './DeviceParameterForm';
import {useDeviceModelEditor} from './useDeviceModelEditor';
import {productFor} from './device-products';
import PropertySection from './PropertySection';
import DeviceProductSpecifications from './DeviceProductSpecifications';
import {sameModel,type DeviceModelEntry,type ModelDetails,type ModelHistory,type ProtocolSchema} from './device-models';
export interface DeviceEditorHandle {dirty:boolean;saving:boolean;blocked:boolean;discard:(latest:DeviceModelEntry)=>void;retry:(latest:DeviceModelEntry)=>void}
interface Props {tab:number;entry:DeviceModelEntry;schemas:ProtocolSchema[];onSaved:(entry:DeviceModelEntry)=>void}
export default forwardRef<DeviceEditorHandle,Props>(function DeviceModelDetails({entry,schemas,onSaved,tab},ref){
 const editor=useDeviceModelEditor(entry,schemas,onSaved),[details,setDetails]=useState<ModelDetails|null>(null),[error,setError]=useState('');
 const [reloadToken,setReloadToken]=useState(0);
 useEffect(()=>{const refresh=()=>setReloadToken(value=>value+1);window.addEventListener('arena-device-details-refresh',refresh);return()=>window.removeEventListener('arena-device-details-refresh',refresh);},[]);
 const [chosen,setChosen]=useState<ModelHistory|null>(null),[menu,setMenu]=useState<{revision:ModelHistory;left:number;top:number}|null>(null);
 useImperativeHandle(ref,()=>({dirty:editor.dirty,saving:editor.saving,blocked:editor.blocked,discard:editor.discard,retry:editor.retry}));
 useEffect(()=>{let active=true;setError('');void request<ModelDetails>('device-models/'+encodeURIComponent(entry.definition.name)+'/details').then(value=>{if(!value.history||!value.usage)throw Error('型号详情响应无效');if(active)setDetails(value);}).catch(e=>{if(active){setDetails(null);setError(String(e));}});return()=>{active=false;};},[entry.definition.name,entry.revision,reloadToken]);
 const product=productFor(editor.draft);
 return <Box sx={{height:'100%',display:'flex',flexDirection:'column',minHeight:0,backgroundColor:'background.paper',containerType:'inline-size',borderLeft:'1px solid',borderColor:'divider'}} aria-label="型号信息面板">
  <Box sx={{px:2.5,py:2,overflow:'auto',flex:1,minHeight:0,'@container (max-width: 320px)':{px:1.5}}}>
   <Stack direction="row" spacing={1} sx={{mb:2,alignItems:'center',flexWrap:'wrap',gap:1}}><Chip size="small" label={entry.read_only?'内置 · 只读':'自定义'}/><Typography variant="caption" color="text.secondary">{editor.saving?'正在同步':editor.blocked?'草稿待处理':editor.dirty?'本地修改':'已同步'}</Typography><Typography variant="caption" sx={{fontFamily:'monospace',ml:'auto!important'}}>{entry.revision.slice(0,12)}</Typography></Stack>
   {editor.blocked&&<Alert severity="warning" sx={{mb:2}}>草稿已保留。通过菜单重新加载，或以当前草稿重试。</Alert>}
   {tab===0&&<DeviceParameterForm draft={editor.draft} parameters={editor.parameters} schemas={schemas} errors={entry.read_only?{}:editor.errors} readOnly={entry.read_only} patch={editor.patch} raw={editor.raw}/>}
   {(tab===1||tab===2)&&(!details&&!error?<LinearProgress aria-label="加载型号详情"/>:error?<Alert severity="error">{error}</Alert>:null)}
   {tab===1&&details&&<>
    {!details.usage_available?<Alert severity="info">文件模式不提供全局引用查询。</Alert>:!details.usage.length?<Typography color="text.secondary">尚未被机器人 PROTO 引用</Typography>:<Stack spacing={1.5}>{details.usage.map((row,index)=><Box key={index} sx={{p:1.5,border:'1px solid',borderColor:'divider',borderRadius:2}}>
     <Typography sx={{fontWeight:600}}>{row.component_name}</Typography>
     <Typography variant="body2" color="text.secondary" sx={{my:.5}}>{row.robot} · {row.version} · {row.proto_name}</Typography>
     <Stack direction="row" spacing={1}><Chip size="small" label={row.is_current_proto?'当前 PROTO':'场景保留的 PROTO'}/><Chip size="small" variant="outlined" label={row.model_revision===entry.revision?'当前型号修订':'历史型号修订'}/></Stack>
     <Typography variant="caption" sx={{display:'block',mt:1,fontFamily:'monospace'}}>{row.model_revision}</Typography>
     {row.scenes.map(scene=><Typography key={[scene.project,scene.scene,scene.instance].join(':')} variant="body2" sx={{mt:1}}>{scene.project} · {scene.scene} · {scene.instance}</Typography>)}
    </Box>)}</Stack>}
   </>}
   {tab===2&&details&&<>
    {!details.history_available&&<Alert severity="info" sx={{mb:1}}>文件模式仅提供当前修订。</Alert>}
    <List disablePadding>{details.history.map(row=><ListItemButton key={row.revision} selected={chosen?.revision===row.revision} onClick={()=>setChosen(row)} onContextMenu={event=>{event.preventDefault();event.stopPropagation();setMenu({revision:row,left:event.clientX,top:event.clientY});}} sx={{borderRadius:2,mb:.5,px:1.5,py:1.5}}><Box sx={{flex:1}}><Typography variant="body2" sx={{fontFamily:'monospace'}}>{row.revision}</Typography><Typography variant="caption" color="text.secondary">{row.definition.protocol} · 命令上限 {row.definition.command_limit}</Typography></Box>{row.is_current&&<Chip size="small" label="当前"/>}</ListItemButton>)}</List>
    {chosen&&<Box sx={{mt:2,borderTop:'1px solid',borderColor:'divider',pt:2}}><Typography variant="subtitle2" sx={{mb:1}}>与当前修订的差异</Typography><RevisionDifference current={entry.definition} previous={chosen.definition}/></Box>}
   </>}
   {tab===3&&(product?<Stack spacing={3}>
    <Typography variant="subtitle1" sx={{fontWeight:600}}>{product.name}</Typography><Typography variant="body2" color="text.secondary">{product.manufacturer}</Typography>
    <Box component="img" src={product.photo} alt={product.name+' 产品图'} draggable={false} sx={{width:'100%',maxHeight:300,objectFit:'contain',background:'#fff',borderRadius:2}}/>
    {product.specifications&&<DeviceProductSpecifications product={product}/>}
    <PropertySection title="官方资料">
     <Link href={product.source} target="_blank" rel="noreferrer">{product.distributor?'产品页面 · '+product.distributor:'官方产品页面'}</Link><Link href={product.cad} target="_blank" rel="noreferrer">{product.distributor?'产品配套三维模型 · '+product.distributor:'官方三维模型来源'}</Link>
     {product.documents?.map(document=><Link key={document.url} href={document.url} target="_blank" rel="noreferrer">{document.label}</Link>)}
     {product.repository&&<Link href={product.repository} target="_blank" rel="noreferrer">厂家资料仓库</Link>}
    </PropertySection>
    {product.notes?.map(note=><Typography key={note} variant="body2" color="text.secondary">{note}</Typography>)}
    {product.checkedAt&&<Typography variant="body2" color="text.secondary">资料核对：{product.checkedAt}</Typography>}
   </Stack>:<Typography color="text.secondary">该型号尚未关联已核实的官方资料</Typography>)}
  </Box>
  <Menu open={!!menu} onClose={()=>setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined}><MenuItem disabled={entry.read_only||!!menu?.revision.is_current||editor.saving||editor.blocked||editor.dirty} onClick={()=>{if(menu)editor.patch({...menu.revision.definition,name:entry.definition.name,product_key:menu.revision.definition.product_key});setMenu(null);}}>采用此修订</MenuItem></Menu>
 </Box>;
});
function RevisionDifference({current,previous}:{current:DeviceModel;previous:DeviceModel}){
 const keys=[...new Set([...Object.keys(current),...Object.keys(previous)])].filter(key=>!sameModel((current as any)[key],(previous as any)[key]));
 if(!keys.length)return <Typography variant="body2" color="text.secondary">与当前修订一致</Typography>;
 return <Stack spacing={1.5}>{keys.map(key=><Box key={key}><Typography variant="caption" color="primary">{({command_limit:'命令上限',protocol:'协议',command_mode:'控制模式',reduction:'减速比',torque_nm_at_limit:'上限力矩',parameter_source:'参数来源',parameters:'协议参数',product_key:'产品模型'} as Record<string,string>)[key]||key}</Typography><Typography variant="body2" sx={{overflowWrap:'anywhere',fontFamily:'monospace'}}>{JSON.stringify((previous as any)[key])??'未设置'} → {JSON.stringify((current as any)[key])??'未设置'}</Typography></Box>)}</Stack>;
}

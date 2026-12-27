import PanelDock from '../ui/PanelDock';
import {useState,type ReactNode} from 'react';
import {Box,IconButton,Stack,Typography} from '@mui/material';
import {ChevronLeft} from 'lucide-react';
import {Model} from 'flexlayout-react';
import type {Catalog} from '../api';
import {useDebugTools} from './useDebugTools';
import {isDebugTool} from './tools';
import {DebugPanel,DebugProvider,DebugRobotStatus} from './DebugPanels';
import {DebugMenu} from './DebugMenu';
import ViewMenu, {useTabMenu} from '../projects/ViewMenu';

/** Standalone debug workspace without any simulation controls. */
export default function ParkedProject({project,catalog,back,navigation}:{
  project:string;catalog:Catalog|null;back:()=>void;navigation:ReactNode;
}){
  const [layout]=useState(()=>Model.fromJson({
    global:{tabEnableClose:false,tabSetEnableMaximize:true,tabEnableRename:false,tabEnableFloat:false,tabEnableRenderOnDemand:false},
    layout:{type:'row',children:[
      {type:'tabset',weight:72,children:[{type:'tab',id:'project-home',component:'home',name:'项目'}]},
    ]},
  }));
  const v=useDebugTools(project,catalog,layout);
  const tabMenu=useTabMenu(layout);
  return <Box sx={{display:'flex',height:'100dvh',overflow:'hidden'}}>
    {navigation}
    <Box component="main" className="editor-fullscreen" sx={{flex:1,minWidth:0}}>
      <Box className="project-editor">
        <DebugProvider v={v} benchBlocked={undefined}>
          <Stack direction="row" className="editor-toolbar" sx={{alignItems:'center',gap:1}}>
            <IconButton aria-label="返回项目" onClick={back}><ChevronLeft size={20}/></IconButton>
            <Typography variant="subtitle1" noWrap>{project}</Typography>
            <ViewMenu layout={layout}/>
            <DebugMenu v={v}/>
          </Stack>
          {tabMenu.menu}
          <PanelDock label="编辑器可停靠工作区" model={layout} onContextMenu={tabMenu.context} factory={node=>{
            const id=node.getId();
            if(isDebugTool(id))return <Box className={'dock-content dock-content-'+id}><DebugPanel id={id}/></Box>;
            return <Stack spacing={2.5} sx={{p:3}}>
              <Typography variant="h6">{project}</Typography>
            </Stack>;
          }}/>
          <Box component="footer" aria-label="项目状态栏" sx={{height:36, display:'flex', flexShrink:0, alignItems:'center', justifyContent:'flex-end', borderTop:1, borderColor:'divider', px:1, color:'text.secondary', bgcolor:'background.paper'}}>
            <DebugRobotStatus issues={[]}/>
          </Box>
        </DebugProvider>
      </Box>
    </Box>
  </Box>;
}

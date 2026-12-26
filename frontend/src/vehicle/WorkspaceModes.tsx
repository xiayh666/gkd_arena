import {ToggleButton,ToggleButtonGroup} from '@mui/material';
import {Cpu,Settings2} from 'lucide-react';
import {Link,useInRouterContext} from 'react-router-dom';

export default function WorkspaceModes({view}:{view:'motors'|'nuc'}) {
  const router=useInRouterContext();
  return <ToggleButtonGroup exclusive value={view} size="small" color="primary"
    aria-label="设备类别" sx={{flexShrink:0,'& .MuiToggleButton-root':{px:1.8,gap:0.9,borderRadius:'8px'}}}>
    {[{id:'motors',label:'电机',url:'/devices',Icon:Settings2},
      {id:'nuc',label:'NUC',url:'/devices?type=nuc',Icon:Cpu}].map(({id,label,url,Icon})=>{
      const content=<><Icon size={17}/>{label}</>;
      if(id===view)return <ToggleButton key={id} value={id}>{content}</ToggleButton>;
      return router?<ToggleButton key={id} value={id} component={Link} to={url}>{content}</ToggleButton>
        :<ToggleButton key={id} value={id} component="a" href={url}>{content}</ToggleButton>;
    })}
  </ToggleButtonGroup>;
}

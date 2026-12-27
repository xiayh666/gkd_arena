import {ToggleButton,ToggleButtonGroup} from '@mui/material';
import {Cpu,Settings2} from 'lucide-react';
import {Link,useInRouterContext} from 'react-router-dom';

export default function WorkspaceModes({view}:{view:'motors'|'nuc'}) {
  const router=useInRouterContext();
  return <ToggleButtonGroup exclusive value={view} size="small" color="primary"
    aria-label="设备类别" sx={{flexShrink:0,p:'3px',borderRadius:'10px',bgcolor:'#f0ebf6',gap:.25,
      '&& .MuiToggleButton-root':{px:1.6,gap:.9,minHeight:32,py:0,m:0,border:0,borderRadius:'7px',color:'text.secondary',
        '&.Mui-selected':{bgcolor:'#fff',color:'primary.main',boxShadow:'0 1px 3px #32234a24'},
        '&.Mui-focusVisible':{outline:'2px solid',outlineColor:'primary.main'}}}}>
    {[{id:'motors',label:'电机',url:'/devices',Icon:Settings2},
      {id:'nuc',label:'NUC',url:'/devices?type=nuc',Icon:Cpu}].map(({id,label,url,Icon})=>{
      const content=<><Icon size={17}/>{label}</>;
      if(id===view)return <ToggleButton key={id} value={id}>{content}</ToggleButton>;
      return router?<ToggleButton key={id} value={id} component={Link} to={url}>{content}</ToggleButton>
        :<ToggleButton key={id} value={id} component="a" href={url}>{content}</ToggleButton>;
    })}
  </ToggleButtonGroup>;
}

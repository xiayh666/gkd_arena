import {Button,LinearProgress,Stack,Typography} from '@mui/material';

export default function MaintenanceProgress({title,fraction,cancel}:{
  title:string;fraction?:number;cancel?:(()=>void);
}){
  return <Stack role="status" spacing={.75}>
    <Stack direction="row" sx={{alignItems:'center',justifyContent:'space-between',gap:1,flexWrap:'wrap'}}>
      <Typography variant="body2" sx={{fontSize:13,fontVariantNumeric:'tabular-nums'}}>
        {title}{fraction===undefined?'…':' · '+Math.round(fraction*100)+'%'}
      </Typography>
      {cancel?<Button size="small" onClick={cancel}>取消</Button>:
        <Typography variant="caption" sx={{color:'text.secondary'}}>请保持页面打开</Typography>}
    </Stack>
    <LinearProgress aria-label={title} variant={fraction===undefined?'indeterminate':'determinate'}
      value={(fraction??0)*100} sx={{borderRadius:'4px'}}/>
  </Stack>;
}

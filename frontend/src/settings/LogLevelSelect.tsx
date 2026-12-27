import {MenuItem, Select} from '@mui/material';
import {ListFilter} from 'lucide-react';
import {levelNames, logLevels, type LogLevel} from '../simulation/console';

export default function LogLevelSelect({level, change, compact = false}: {
  level:LogLevel; change:(value:LogLevel) => void; compact?:boolean;
}) {
  return <Select<LogLevel> size="small" value={level} inputProps={{'aria-label':'日志级别'}}
    title="电控日志最低级别" onChange={event => change(event.target.value as LogLevel)}
    {...(compact ? {variant:'standard' as const, disableUnderline:true,
      renderValue:(value:LogLevel) => <span style={{display:'inline-flex', alignItems:'center', gap:5}}>
        <ListFilter aria-hidden size={15}/>{value.toUpperCase()}
      </span>,
      sx:{fontSize:12, maxWidth:'100%'}} : {variant:'outlined' as const,
      sx:{minWidth:'min(158px, 100%)', maxWidth:'100%', borderRadius:'8px', fontSize:14}})}>
    {logLevels.map(value => <MenuItem value={value} key={value}>{value.toUpperCase()} · {levelNames[value]}</MenuItem>)}
  </Select>;
}

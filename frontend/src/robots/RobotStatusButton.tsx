import {useId, useState} from 'react';
import {Badge, Box, Divider, IconButton, List, ListItemButton, Popover, Stack, Tooltip, Typography} from '@mui/material';
import {Bot, BotOff, ChevronRight, CircleAlert} from 'lucide-react';
import type {RobotIssue} from './robot-issues';

export default function RobotStatusButton({issues, unavailable}: {
  issues: RobotIssue[];
  unavailable?: string;
}) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const count = issues.length;
  const summary = count ? count + ' 台异常' : unavailable ? '暂不可用' : '暂无异常';
  const label = '机器人状态 · ' + summary;
  return <>
    <Tooltip title={label} describeChild>
      <IconButton size="small" aria-label={label} aria-live="polite" aria-haspopup="dialog"
        aria-expanded={!!anchor} aria-controls={anchor ? id : undefined} color={count ? 'error' : 'inherit'}
        onClick={event => setAnchor(event.currentTarget)}>
        {count ? <Badge badgeContent={count} color="error" aria-hidden sx={{
          '& .MuiBadge-badge': {height: 14, minWidth: 14, px: .375, fontSize: 10, fontWeight: 600},
        }}><Bot size={17}/></Badge> : unavailable ? <BotOff size={17} aria-hidden/> : <Bot size={17} aria-hidden/>}
      </IconButton>
    </Tooltip>
    <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{vertical: 'top', horizontal: 'right'}} transformOrigin={{vertical: 'bottom', horizontal: 'right'}}
      slotProps={{paper: {id, role: 'dialog', 'aria-label': '机器人异常', sx: {
        mt: -.75, width: 'min(360px, calc(100vw - 32px))', maxHeight: 'min(460px, 70vh)',
        borderRadius: '12px', overflowWrap: 'anywhere',
      }}}}>
      <Stack direction="row" sx={{alignItems: 'center', gap: 1, px: 2, py: 1.5}}>
        <Bot size={19}/><Typography variant="subtitle2">机器人异常</Typography>
      </Stack>
      <Divider/>
      {unavailable && <Typography variant="body2" color="text.secondary" sx={{p: 2}}>{unavailable}</Typography>}
      {!count && !unavailable && <Typography variant="body2" color="text.secondary" sx={{p: 2}}>暂无机器人异常</Typography>}
      {count > 0 && <List disablePadding aria-live="polite">
        {issues.map(({key, name, details, action}) => {
          const body = <>
            <Box sx={{color: 'error.main', display: 'flex', pt: .25}}><CircleAlert size={17}/></Box>
            <Stack spacing={.5} sx={{minWidth: 0, flex: 1}}>
              <Typography variant="subtitle2">{name}</Typography>
              {details.map(detail => <Typography variant="body2" color="text.secondary" key={detail}>{detail}</Typography>)}
              {action && <Typography variant="caption" color="primary">{action.label}</Typography>}
            </Stack>
            {action && <Box sx={{display: 'flex', alignSelf: 'center', color: 'text.secondary'}}><ChevronRight size={17}/></Box>}
          </>;
          const sx = {display: 'flex', px: 2, py: 1.5, gap: 1, alignItems: 'flex-start'};
          return <Box component="li" key={key} sx={{'&:not(:first-of-type)': {borderTop: 1, borderColor: 'divider'}}}>
            {action ? <ListItemButton sx={sx} onClick={() => {setAnchor(null); action.run();}}>{body}</ListItemButton>
              : <Box sx={sx}>{body}</Box>}
          </Box>;
        })}
      </List>}
    </Popover>
  </>;
}

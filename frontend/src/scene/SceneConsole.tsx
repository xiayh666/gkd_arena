import {Box, Button, ButtonBase, IconButton, MenuItem, Select, Stack, Tab, Tabs, Tooltip, Typography} from '@mui/material';
import {Activity, Check, Copy, SquareTerminal, Terminal} from 'lucide-react';
import {memo, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {fromPromise} from '../core/tasks';
import {emptyConsole, groupLines, logLevels, type ConsoleFeed, type ConsoleLine, type ControllerLine} from '../simulation/console';
import LogLevelSelect from '../settings/LogLevelSelect';
import {useCommand} from '../ui/useCommand';

type Props = {
  logs?: ConsoleFeed;
  error?: string;
  offline: boolean;
  issues: readonly {key:string; name:string; details:string[]}[];
};
const idle:ConsoleFeed = {snapshot:() => emptyConsole, subscribe:() => () => {}};

function EmptyConsole() {
  return <Stack spacing={1} sx={{alignItems:'center', justifyContent:'center', flex:1, minHeight:0,
    height:'100%', color:'text.secondary'}}>
    <Terminal size={24} aria-hidden/><Typography variant="body2">空空如也~</Typography>
  </Stack>;
}

const color = {debug:'#625b71', info:undefined, warn:'#885900', error:'#b3261e'};
const OutputRow = memo(function OutputRow({line}:{line:ConsoleLine}) {
  return <span style={{color:color[line.level]}}>
    <span style={{userSelect:'none', color:color[line.level] ?? '#625b71'}}>
      [{line.stream !== 'warning' && line.stream + ' · '}{line.robot}]{' '}
    </span>
    {line.spans.map(({text, style}, index) => <span key={index} style={style}>{text}</span>)}
  </span>;
});

function MessageGroup({rows}:{rows:readonly ConsoleLine[]}) {
  const [expanded, setExpanded] = useState(false);
  const count = rows.at(-1)!.repeat;
  return <div>
    <OutputRow line={rows[0]}/>
    {count > 1 && <ButtonBase aria-label={(expanded ? '收起' : '展开') + '重复消息，共 ' + count + ' 条'}
      aria-expanded={expanded} title={expanded ? '收起原文' : '查看原文'}
      onClick={() => setExpanded(!expanded)}
      sx={{ml:.75, px:.75, bgcolor:'action.selected', color:'primary.main', fontSize:11, lineHeight:'17px',
        fontWeight:600, borderRadius:'9px', verticalAlign:'middle', '&:hover':{bgcolor:'action.focus'},
        '&.Mui-focusVisible':{outline:'2px solid'}}}>×{count}</ButtonBase>}
    {expanded && count > rows.length && <Box color="text.secondary">较早的 {count - rows.length} 条原文已省略</Box>}
    {expanded && rows.slice(1).map(line => <div key={line.id}><OutputRow line={line}/></div>)}
  </div>;
}

function Log({children, label}: {children: ReactNode; label: string}) {
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const follow = () => {
    const el = scroll.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(follow, [children]);
  useLayoutEffect(() => {
    // A dock can stay mounted at zero height until its tab is selected.
    const observer = new ResizeObserver(follow);
    observer.observe(scroll.current!);
    return () => observer.disconnect();
  }, []);
  return <Box ref={scroll} role="log" aria-label={label} aria-live="off" tabIndex={0}
    onScroll={event => {
      const el = event.currentTarget;
      if (el.clientHeight) following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 12;
    }}
    sx={{flex:1, minHeight:0, overflow:'auto', px:1.75, py:1, fontFamily:'monospace', fontSize:13, lineHeight:1.55,
      whiteSpace:'pre-wrap', overflowWrap:'anywhere', '&:focus-visible':{outlineColor:'primary.main'}}}>
    {children}
  </Box>;
}

function Filter({label, all, values, value, change}: {
  label:string; all:string; values:string[]; value:string; change:(value:string) => void;
}) {
  if (values.length < 2 && !value) return null;
  return <Select variant="standard" disableUnderline displayEmpty inputProps={{'aria-label':label}}
    sx={{fontSize:12, minWidth:0, maxWidth:148}} value={value} onChange={event => change(event.target.value)}>
    <MenuItem value="">{all}</MenuItem>
    {value && !values.includes(value) && <MenuItem value={value}>{value}</MenuItem>}
    {values.map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
  </Select>;
}

function CopyOutput({lines}: {lines:readonly ControllerLine[]}) {
  const {busy, submit} = useCommand();
  const [copied, setCopied] = useState<number>();
  const [manual, setManual] = useState<string>();
  const last = lines.at(-1)?.id;
  const copy = () => {
    const raw = lines.map(line => line.text).join('\n');
    void submit(fromPromise(() => navigator.clipboard.writeText(raw)), {
      success:() => {setCopied(last); setManual(undefined);},
      failure:() => setManual(raw),
    });
  };
  return <>
    <Tooltip describeChild title={copied && copied === last ? '已复制' : '复制电控原文（含 ANSI 颜色码）'}>
      <span><IconButton size="small" aria-label="复制电控原文" disabled={busy || !last} onClick={copy}>
        {copied && copied === last ? <Check size={16}/> : <Copy size={16}/>}
      </IconButton></span>
    </Tooltip>
    {manual !== undefined && <Box sx={{width:'100%', display:'flex', gap:1, alignItems:'center'}}>
      <Typography variant="caption" color="error">请手动复制</Typography>
      <Box component="textarea" readOnly autoFocus rows={1} aria-label="电控原文" value={manual}
        onFocus={event => event.target.select()} sx={{flex:1, minWidth:0, fontFamily:'monospace'}}/>
      <Button size="small" onClick={() => setManual(undefined)}>关闭</Button>
    </Box>}
  </>;
}

export default function SceneConsole(props:Props) {
  // Replacing a run also retires its filter, copy and expansion state, even
  // when the new worker already has output and reuses the same line numbers.
  const [run, setRun] = useState({logs:props.logs, key:0});
  if (run.logs !== props.logs) setRun({logs:props.logs, key:run.key + 1});
  return <RunConsole key={run.key} {...props}/>;
}

function RunConsole({logs = idle, error, issues, offline}:Props) {
  const {level, output, diagnostics, discarded} = useSyncExternalStore(logs.subscribe, logs.snapshot);
  const id = useId();
  const [channel, setChannel] = useState<'output'|'diagnostics'>();
  const [robot, setRobot] = useState('');
  const [source, setSource] = useState('');
  const robots = [...new Set(output.map(line => line.robot))];
  const streams = [...new Set(output.map(line => line.stream))];
  const lines = output.filter(line => logLevels.indexOf(line.level) >= logLevels.indexOf(level)
    && (!robot || line.robot === robot) && (!source || line.stream === source));
  const problems = issues.filter(issue => !error || issue.details.some(detail => detail !== error));
  const count = diagnostics.length + Number(!!error) + Number(offline) + problems.length;
  const picker = logs.setLogLevel && <LogLevelSelect compact level={level} change={logs.setLogLevel}/>;
  if (!output.length && !count && !picker) return <EmptyConsole/>;
  const showOutput = channel ? channel === 'output' : !!output.length || !count;
  const omitted = showOutput ? discarded.output : discarded.diagnostics;
  const severe = error || problems.length > 0;
  return <Stack className="scene-console">
    <Box className="console-header">
      <Tabs className="console-sources" aria-label="控制台来源" selectionFollowsFocus
        value={showOutput ? 'output' : 'diagnostics'} onChange={(_, value) => setChannel(value)}>
        <Tab value="output" id={id+'-output'} aria-controls={id+'-lines'}
          icon={<SquareTerminal size={16} aria-hidden/>} iconPosition="start" label="电控输出"/>
        <Tab value="diagnostics" id={id+'-diagnostics'} aria-controls={id+'-issues'}
          icon={<Activity size={16} aria-hidden/>} iconPosition="start" label={<>Arena 诊断
            {count > 0 && <Box component="span" className="console-count" data-severe={!!severe}
              aria-label={count+' 条诊断'}>{count}</Box>}
          </>}/>
      </Tabs>
      {showOutput && <Box className="console-tools" role="group" aria-label="电控输出工具">
        {picker}
        <Filter label="电控实例" all="全部实例" values={robots} value={robot} change={setRobot}/>
        <Filter label="输出流" all="全部流" values={streams} value={source} change={setSource}/>
        {output.length > 0 && <CopyOutput key={robot + '/' + source + '/' + level} lines={lines}/>}
      </Box>}
    </Box>
    {omitted > 0 && <Typography variant="caption" color="text.secondary" sx={{px:1.75, pt:.5}}>
      已省略较早的 {omitted} 行
    </Typography>}
    <div role="tabpanel" id={id+'-lines'} aria-labelledby={id+'-output'} hidden={!showOutput}>
      {showOutput && (lines.length ? <Log key={robot + '/' + source + '/' + level} label="电控输出">
        {groupLines(lines).map(rows => <MessageGroup key={rows[0].group} rows={rows}/>)}
      </Log> : <EmptyConsole/>)}
    </div>
    <div role="tabpanel" id={id+'-issues'} aria-labelledby={id+'-diagnostics'} hidden={showOutput}>
      {!showOutput && (count ? <Log label="Arena 诊断">
        {groupLines(diagnostics).map(rows => <MessageGroup key={rows[0].group} rows={rows}/>)}
        {error && <Box color="error.main">{error}</Box>}
        {offline && <Box color="warning.dark">连接已断开，无法获取运行故障。</Box>}
        {problems.map(issue => <Box key={issue.key} color="error.main">
          {issue.name} · {issue.details.join('、')}
        </Box>)}
      </Log> : <EmptyConsole/>)}
    </div>
  </Stack>;
}

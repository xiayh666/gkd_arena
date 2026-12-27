import {useRef} from 'react';
import {
  Cable, ClipboardCheck, Download, FileCheck, FileUp, Gauge, ListChecks, Pause, Play, Server, Square, Zap,
} from 'lucide-react';
import {EditorMenuButton, type EditorMenuEntry} from '../projects/EditorContextMenu';
import {offlineEditor} from '../simulation/engine';
import {PanelIcon} from '../ui/panel-icons';
import {useDebugMonitor} from './DebugPanels';
import {debugTools} from './tools';
import type {DebugTools} from './useDebugTools';

type SceneCommands = {
  diagnose: () => void;
  validate?: () => void;
  checkCompatibility?: () => void;
  motorFaults?: () => void;
};

// Commands share the monitor owned by DebugProvider. Opening this menu never
// starts a capture, selects a different robot or connects to a NUC.
export function DebugMenu({v, scene}: {v: DebugTools; scene?: SceneCommands}) {
  const monitor = useDebugMonitor();
  const file = useRef<HTMLInputElement>(null);
  const panels = (vehicle: boolean) => debugTools.filter(tool => (tool.channel !== 'monitor') === vehicle).map(({id, label, channel}) => ({
    id, label, icon:<PanelIcon id={id}/>, action:() => v.open(id), dividerBefore:channel === 'bench',
  }));
  const signals: EditorMenuEntry[] = panels(false);
  if (scene?.motorFaults) signals.push({
    id:'faults', label:'模拟电机故障', icon:<Zap size={18}/>, action:scene.motorFaults,
  });
  if (monitor.active) {
    if (monitor.state === 'connected') signals.push({
      id:'freeze', label:monitor.paused ? '恢复实时显示' : '暂停实时显示', dividerBefore:true,
      icon:monitor.paused ? <Play size={18}/> : <Pause size={18}/>, action:monitor.freeze,
    });
    signals.push({id:'stop', label:'停止采集', icon:<Square size={18}/>, action:monitor.stop});
  } else {
    signals.push({id:'log', label:'打开 CAN 记录…', icon:<FileUp size={18}/>, dividerBefore:true,
      action:() => file.current?.click()});
    if (monitor.record?.duration) signals.push({
      id:'play', label:monitor.playing ? '暂停回放' : '播放记录',
      icon:monitor.playing ? <Pause size={18}/> : <Play size={18}/>, action:monitor.togglePlay,
    });
  }
  if (monitor.snapshot.total || monitor.record) signals.push({
    id:'export', label:'导出 CAN 日志', icon:<Download size={18}/>, action:monitor.save,
  });
  const entries: EditorMenuEntry[] = [];
  if (scene) {
    entries.push({id:'diagnose', label:'运行诊断', icon:<Gauge size={18}/>, action:scene.diagnose});
    const validate = {id:'validate', label:'校验场景', icon:<FileCheck size={18}/>,
      disabled:!scene.validate, action:scene.validate};
    entries.push(scene.checkCompatibility ? {
      id:'checks', label:'场景检查', icon:<ListChecks size={18}/>, children:[validate, {
        id:'compatible', label:'检查仿真兼容性', icon:<ClipboardCheck size={18}/>, action:scene.checkCompatibility,
      }],
    } : validate);
  }
  entries.push({id:'signals', label:'电机与 CAN', icon:<Cable size={18}/>, dividerBefore:true, children:signals});
  if (!offlineEditor) entries.push({id:'vehicle', label:'车载 NUC', icon:<Server size={18}/>, children:panels(true)});
  return <>
    <EditorMenuButton label="调试" entries={entries}/>
    <input hidden ref={file} type="file" aria-label="从调试菜单选择 CAN 记录" accept=".log,.txt" onChange={event => {
      const selected = event.target.files?.[0];
      event.target.value = '';
      if (!selected || monitor.active) return;
      v.open('debug-frames');
      monitor.openLog(selected);
    }}/>
  </>;
}

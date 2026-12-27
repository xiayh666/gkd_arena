import {useState} from 'react';
import {Button, Stack, Tooltip} from '@mui/material';
import {capability, type RobotEntity} from '../scene/scene-objects';
import type {Status} from '../api';
import {PanelIcon} from '../ui/panel-icons';
import {DebugMenu} from '../vehicle/DebugMenu';
import type {DebugTools} from '../vehicle/useDebugTools';
import {editorTabs} from './editor-layout';
import ViewMenu, {controls, type Control} from './ViewMenu';
import RunDiagnostics from './RunDiagnostics';

export default function ProjectTools({debug, robots, scene, online, browser, bound, openControl, resetLayout,
  validate, checkCompatibility, motorFaults}: {
  debug: DebugTools;
  robots: RobotEntity[];
  scene: Status['scene'];
  online: boolean;
  browser: boolean;
  bound: boolean;
  openControl: (id: Control) => void;
  resetLayout: () => void;
  validate?: () => void;
  checkCompatibility?: () => void;
  motorFaults?: () => void;
}) {
  const [diagnostics, showDiagnostics] = useState(false);
  const supported = controls.filter(id => robots.some(capability(id).supports));
  return <Stack direction="row" role="group" aria-label="项目工具" className="editor-tools">
    <ViewMenu layout={debug.layout} scene={{supported, openControl, resetLayout}}/>
    <DebugMenu v={debug} scene={{diagnose:() => showDiagnostics(true), validate, checkCompatibility, motorFaults}}/>
    {supported.map(id => <Tooltip key={id} title={editorTabs[id]} describeChild>
      <Button size="small" color="inherit" aria-label={editorTabs[id]} className="editor-control"
        onClick={() => openControl(id)}>
        <PanelIcon id={id} size={17}/><span>{editorTabs[id]}</span>
      </Button>
    </Tooltip>)}
    {diagnostics && <RunDiagnostics scene={scene} online={online} robots={robots}
      browser={browser} bound={bound} onClose={() => showDiagnostics(false)}/>}
  </Stack>;
}

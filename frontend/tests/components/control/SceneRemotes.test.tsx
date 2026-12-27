import {ObjectPanelFrame} from '@/scene/ObjectTools';
import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor, within} from '../../fixtures/render';
import SceneRemotes from '@/control/SceneRemotes';
import type {RunActions} from '@/scene/SceneRuntime';
import type {RobotEntity} from '@/scene/scene-objects';
import type {Definition} from '@/api';

vi.mock('@/teaching/ArmPoseScene', () => ({default: () => null}));
function host(){
  const element=document.createElement('div');
  element.className='operator-host';
  document.body.append(element);
  return element;
}
afterEach(() => {
  cleanup();
  document.querySelectorAll('.operator-host').forEach(e=>e.remove());
  vi.restoreAllMocks();
});

const definition: Definition = {
  instance_id: 'robot-1', definition_id: 'heavy', version: '1', operator_profile: 'dual_arm',
  can_buses: ['can0'], serial_ports: ['receiver'], imus: [], programs: [],
  remotes: [{name:'rc', serial_port:'receiver'}],
  electromagnets: [{name: 'left', bus: 'can0', command_id: 1, bit: 0}],
  motors: ['left', 'right'].flatMap(side => ['base','shoulder','elbow','wrist'].map((part, i) => ({
    name: side + part, joint: 'arm_' + side + '_' + part, model:'fixture', bus:'can0', id:i+1+(side==='right'?4:0),
  }))),
};
const robot: RobotEntity = {
  kind:'robot', id:definition.instance_id, label:'test', key:'test', definition, parts:{}, programs:[],
  instance:{id:definition.instance_id, template:'heavy', translation_m:[0,0,0],yaw_rad:0, programs:[]},
};
const run: RunActions = {
  scene:{id:'demo', phase:'stopped', robots:[], physics_running:false, competition_enabled:false},
  disabled:false, online:true, start:vi.fn(),
  operate:vi.fn(async () => {}), checkRuntime:vi.fn(async () => {}),
};

test('an idle robot offers a pose preview without starting Webots or polling devices', () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected network call'));
  render(<SceneRemotes run={run} target={robot} remoteHost={null} teachingHost={host()}/>);
  expect(screen.getByRole('button',{name:'发送解锁手势'})).toBeDisabled();
  expect(screen.getByRole('button',{name:'左电磁铁'})).toBeDisabled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'关节微调'}));
  expect(screen.getByLabelText('腕微调')).toBeEnabled();
  fireEvent.change(screen.getByLabelText('腕微调'),{target:{value:'10'}});
  expect(screen.getByRole('button',{name:'执行目标'})).toBeDisabled();
  expect(run.start).not.toHaveBeenCalled();
  expect(run.checkRuntime).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test('the visible definition alone never allows control of a running instance', () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected network call'));
  const runtime = {instance_id:robot.id, definition_id:'heavy', phase:'running', environment_running:true,
    devices_ready:true, programs:[], failure:null};
  const live = {...run, scene:{...run.scene, phase:'running', physics_running:true, robots:[runtime]}};
  const view = render(<SceneRemotes run={live} target={{...robot, runtime}} remoteHost={host()} teachingHost={null}/>);
  expect(screen.getByRole('button',{name:'发送解锁手势'})).toBeDisabled();
  view.rerender(<SceneRemotes run={live} target={{...robot,runtime,endpoint:definition}} remoteHost={null} teachingHost={null}/>);
  expect(screen.queryByRole('button',{name:'发送解锁手势'})).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});


test('both docks share one lease, keep it when switching, and release when the last dock closes', async()=>{
  const actions:string[]=[];
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
    if(!options?.body)return Response.json({});
    const {action}=JSON.parse(String(options.body));
    actions.push(action);
    return Response.json(action==='claim'?{lease:'fixture'}:{});
  });
  const runtime={instance_id:robot.id,definition_id:'heavy',phase:'running',environment_running:true,devices_ready:true,programs:[],failure:null};
  const live={...run,scene:{...run.scene,phase:'running',physics_running:true,robots:[runtime]}};
  const target={...robot,runtime,endpoint:definition};
  const remote=host(), arm=host();
  const panels=(r:HTMLElement|null,t:HTMLElement|null)=>
    <SceneRemotes run={live} target={target} remoteHost={r} teachingHost={t}/>;
  const view=render(panels(remote,null));
  expect(within(remote).queryByText('示教执行')).toBeNull();
  fireEvent.click(within(remote).getByRole('button',{name:'发送解锁手势'}));
  await within(remote).findByText('再次解锁',{}, {timeout:2000});
  view.rerender(panels(remote,arm));
  expect(screen.getAllByText('再次解锁')).toHaveLength(1);
  expect(within(arm).queryByText('底盘')).toBeNull();
  view.rerender(panels(null,arm));
  expect(within(arm).getByText('再次解锁')).toBeVisible();
  expect(live.checkRuntime).toHaveBeenCalledOnce();
  expect(actions.filter(a=>a==='claim')).toHaveLength(1);
  expect(actions).not.toContain('release');
  view.unmount();
  await waitFor(()=>expect(actions.filter(a=>a==='release')).toHaveLength(1));
});

test('only the header selects the robot in each empty object panel', () => {
  const root = {kind:'scene',id:null,key:'scene',label:'demo'} as const;
  const second = {...robot, id:'robot-2',key:'second',label:'second'};
  const robots=[robot,second];
  const graph={root,robots,entities:[root,...robots],byId:new Map(),scope:'demo',bound:false};
  const open=vi.fn();
  for(const panel of ['remote','teaching','devices'] as const){
    const view=render(<ObjectPanelFrame graph={graph} target={root} panel={panel} open={open}>
      <div>仅选中时显示</div>
    </ObjectPanelFrame>);
    const region=screen.getByRole('region');
    expect(region.textContent).toBe('选择对象');
    const picker=within(region).getByRole('button');
    if (panel === 'teaching') {
      expect(region).toHaveAccessibleName('示教执行面板');
      expect(picker).toHaveAccessibleName('示教执行对象 选择对象');
    }
    fireEvent.click(picker);
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
    fireEvent.click(screen.getByRole('menuitem',{name:'second'}));
    expect(open).toHaveBeenLastCalledWith(second,panel);
    view.unmount();
  }
});

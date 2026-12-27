import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import RobotControl from '@/control/RobotControl';
import {Notifications} from '@/ui/notifications';
vi.mock("@/teaching/ArmPoseScene",()=>({default:()=>null}));
afterEach(()=>{cleanup();vi.restoreAllMocks();});

async function unlock(){
 fireEvent.click(screen.getByRole('button',{name:'发送解锁手势'}));
 await screen.findByText('再次解锁',{}, {timeout:2000});
}
// 遥控面板只接管手动源，不再通过右键位给导航授权。
test('manual panel has no navigation permission or automatic input',()=>{
 const {calls}=setup();expect(calls).toHaveLength(0);
 expect(screen.queryByRole('button',{name:'接管输入'})).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'允许原生导航'})).not.toBeInTheDocument();
});
function setup(profile:'chassis_gimbal'|'dual_arm'='chassis_gimbal'){const calls:{action:string;values?:number[]}[]=[];vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{const body=JSON.parse(String(options?.body));calls.push(body);return new Response(JSON.stringify(body.action==='claim'?{lease:'fixture-lease'}:{}));});const view=render(<Notifications><RobotControl robot="test" receiver="operator" enabled profile={profile}/></Notifications>);return {calls,view};}

// Heavy joint selection shares the formal lease; release and joint changes clear jog input.
test('selects heavy arm axes and stops jogging on release or axis change',async()=>{
 const {calls}=setup('dual_arm');await unlock();
 fireEvent.click(screen.getByRole('button',{name:'右腕'}));
 fireEvent.keyDown(window,{key:'x',code:'KeyX'});
 await waitFor(()=>expect(calls.at(-1)?.values?.[4]).toBe(660));expect(calls.at(-1)?.values?.[12]).toBe(7);
 fireEvent.keyUp(window,{key:'x',code:'KeyX'});await waitFor(()=>expect(calls.at(-1)?.values?.[4]).toBe(0));
 fireEvent.keyDown(window,{key:'z',code:'KeyZ'});await waitFor(()=>expect(calls.at(-1)?.values?.[4]).toBe(-660));
 fireEvent.click(screen.getByRole('button',{name:'左肩'}));await waitFor(()=>expect(calls.at(-1)?.values?.[4]).toBe(0));expect(calls.at(-1)?.values?.[12]).toBe(1);
});
// 场景运行不自动接管或解锁；显式点击手势后才发送解锁通道。
test('a single deliberate Enter in the panel claims, sends neutral then unlocks once',async()=>{
 const {calls}=setup();
 fireEvent.keyDown(window,{key:'Enter',code:'Enter'});
 expect(calls).toHaveLength(0);
 const panel=screen.getByLabelText('test 仿真操控');
 fireEvent.keyDown(panel,{key:'Enter',code:'Enter'});
 fireEvent.keyDown(panel,{key:'Enter',code:'Enter',repeat:true});
 await screen.findByText('输入已接管');
 expect(screen.getByRole('button',{name:'前进'})).toBeDisabled();
 await screen.findByText('再次解锁',{}, {timeout:2000});
 expect(calls.filter(c=>c.action==='claim')).toHaveLength(1);
 expect(calls[0].action).toBe('claim');
 expect(calls[1].values?.[4]).toBe(0);
 expect(calls.some(c=>c.values?.[4]===-660)).toBe(true);
 expect(calls.at(-1)?.values?.[4]).toBe(0);
 fireEvent.blur(window);await screen.findByText('待解锁');expect(calls.at(-1)?.action).toBe('release');
 const count=calls.length;await new Promise(r=>setTimeout(r,80));expect(calls).toHaveLength(count);
});
test('cancelling while waiting for the lease never sends a frame',async()=>{
 const calls:string[]=[];
 let reply!:(r:Response)=>void;
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
  const {action}=JSON.parse(String(options?.body));calls.push(action);
  if(action==='claim')return new Promise<Response>(resolve=>{reply=resolve});
  return Response.json({});
 });
 render(<RobotControl robot="test" receiver="operator" enabled/>);
 fireEvent.click(screen.getByRole('button',{name:'发送解锁手势'}));
 fireEvent.keyDown(window,{key:'Escape'});
 reply(Response.json({lease:'late'}));
 await waitFor(()=>expect(calls).toEqual(['claim','release']));
});
test('switching robots during admission leaves the new panel idle and releases only the original lease',async()=>{
 const calls:string[]=[];
 let reply!:(r:Response)=>void;
 vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>{
  const {action}=JSON.parse(String(options?.body));
  calls.push(action+' '+String(url));
  if(action==='claim')return new Promise<Response>(resolve=>{reply=resolve});
  return Response.json({});
 });
 const panel=(robot:string)=><RobotControl robot={robot} receiver="operator" enabled/>;
 const view=render(panel('first'));
 fireEvent.click(screen.getByRole('button',{name:'发送解锁手势'}));
 expect(screen.getByRole('button',{name:'发送解锁手势'})).toBeDisabled();
 view.rerender(panel('second'));
 expect(screen.getByRole('button',{name:'发送解锁手势'})).toBeEnabled();
 expect(screen.queryByRole('button',{name:'释放操控'})).toBeNull();
 reply(Response.json({lease:'late'}));
 await waitFor(()=>expect(calls).toEqual([
  expect.stringMatching(/^claim .*\/robots\/first\/remotes\/operator$/),
  expect.stringMatching(/^release .*\/robots\/first\/remotes\/operator$/),
 ]));
 expect(screen.getByText('待解锁')).toBeVisible();
});
// 按键松开归中；面板卸载释放租约，不能在后台继续输入。
test('clears movement on keyup and releases on unmount',async()=>{
 const {calls,view}=setup();await unlock();
 const panel=screen.getByLabelText('test 仿真操控');fireEvent.keyDown(panel,{key:'w'});
 await waitFor(()=>expect(calls.some(c=>c.values?.[2]===660)).toBe(true));
 fireEvent.keyUp(panel,{key:'w'});await waitFor(()=>expect(calls.at(-1)?.values?.[2]).toBe(0));
 view.unmount();expect(calls.at(-1)?.action).toBe('release');
});
// 发送失败只释放，不自动重连或重新解锁。
test('stops after rejected input without retrying ownership',async()=>{
 const calls:string[]=[];vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{const body=JSON.parse(String(options?.body));calls.push(body.action);return new Response(JSON.stringify(body.action==='claim'?{lease:'fixture-lease'}:{message:'remote lease expired'}),{status:body.action==='send'?409:200});});
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled/></Notifications>);
 fireEvent.click(screen.getByRole('button',{name:'发送解锁手势'}));await screen.findByText('remote lease expired');await screen.findByText('待解锁');
 expect(calls).toEqual(['claim','send','release']);
});

// 键盘使用物理按键，支持组合速度与空格归中；接管后无需把焦点锁在面板。
test('uses physical keys globally with boost precision and neutral',async()=>{
 const {calls}=setup();await unlock();
 fireEvent.keyDown(window,{key:'W',code:'KeyW'});
 await waitFor(()=>expect(calls.at(-1)?.values?.[2]).toBe(660));
 expect(screen.getByRole('button',{name:'前进'})).toHaveAttribute('aria-pressed','true');
 fireEvent.keyDown(window,{key:'Shift',code:'ShiftLeft'});await waitFor(()=>expect(calls.at(-1)?.values?.[2]).toBe(660));
 fireEvent.keyDown(window,{key:'Control',code:'ControlLeft'});await waitFor(()=>expect(calls.at(-1)?.values?.[2]).toBe(132));
 fireEvent.keyDown(window,{key:'q',code:'KeyQ'});await waitFor(()=>expect(calls.at(-1)?.values?.[0]).toBe(-132));
 fireEvent.keyDown(window,{key:' ',code:'Space'});await waitFor(()=>expect(calls.at(-1)?.values?.slice(0,4)).toEqual([0,0,0,0]));
 fireEvent.keyDown(window,{key:'Escape',code:'Escape'});expect(calls.at(-1)?.action).toBe('release');
});
// 编辑文本会释放操控，不将打字发送给机器人；Enter只在操控面板获得焦点后解锁。
test('releases when entering a text field and ignores shortcuts while typing',async()=>{
 const {calls}=setup();const input=document.createElement('input');document.body.append(input);
 fireEvent.keyDown(window,{key:'Enter',code:'Enter'});expect(calls).toHaveLength(0);
 await unlock();
 fireEvent.focusIn(input);await screen.findByText('待解锁');expect(calls.at(-1)?.action).toBe('release');
 const count=calls.length;fireEvent.keyDown(input,{key:'w',code:'KeyW'});await new Promise(r=>setTimeout(r,50));expect(calls).toHaveLength(count);input.remove();
});

// 俯仰使用完整遥控通道量程，避免仅60计数造成目标角度约1.6度。
test('uses full stick range for pitch and recenters on release',async()=>{
 const {calls}=setup();await unlock();
 fireEvent.keyDown(window,{key:'ArrowUp',code:'ArrowUp'});await waitFor(()=>expect(calls.at(-1)?.values?.[1]).toBe(660));
 fireEvent.keyUp(window,{key:'ArrowUp',code:'ArrowUp'});await waitFor(()=>expect(calls.at(-1)?.values?.[1]).toBe(0));
 fireEvent.keyDown(window,{key:'ArrowDown',code:'ArrowDown'});await waitFor(()=>expect(calls.at(-1)?.values?.[1]).toBe(-660));
});

// 左右转向默认增大输入，Shift满速，Ctrl优先微调，松键归零。
test('provides faster yaw with boost and precision',async()=>{
 const {calls}=setup();await unlock();
 fireEvent.keyDown(window,{key:'e',code:'KeyE'});await waitFor(()=>expect(calls.at(-1)?.values?.[0]).toBe(660));
 fireEvent.keyDown(window,{key:'Shift',code:'ShiftLeft'});await waitFor(()=>expect(calls.at(-1)?.values?.[0]).toBe(660));
 fireEvent.keyDown(window,{key:'Control',code:'ControlLeft'});await waitFor(()=>expect(calls.at(-1)?.values?.[0]).toBe(132));
 fireEvent.keyUp(window,{key:'e',code:'KeyE'});await waitFor(()=>expect(calls.at(-1)?.values?.[0]).toBe(0));
});

// 多个别名指向同一动作时，松开其中一个不能把仍按住的输入取消。
test('keeps yaw active until all alias keys release and supports selected range',async()=>{
 const {calls}=setup();await unlock();
 fireEvent.click(screen.getByRole('button',{name:'50%'}));
 fireEvent.keyDown(window,{key:'q',code:'KeyQ'});fireEvent.keyDown(window,{key:'ArrowLeft',code:'ArrowLeft'});
 await waitFor(()=>expect(calls.at(-1)?.values?.[0]).toBe(-330));
 fireEvent.keyUp(window,{key:'q',code:'KeyQ'});await new Promise(r=>setTimeout(r,40));expect(calls.at(-1)?.values?.[0]).toBe(-330);
 fireEvent.keyUp(window,{key:'ArrowLeft',code:'ArrowLeft'});await waitFor(()=>expect(calls.at(-1)?.values?.[0]).toBe(0));
});

test('removed heavy yaw has no controls or keyboard output while pitch works',async()=>{
 const calls:{action:string;values?:number[]}[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{const body=JSON.parse(String(options?.body));calls.push(body);return new Response(JSON.stringify(body.action==='claim'?{lease:'fixture-lease'}:{}));});
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled profile="dual_arm" yawEnabled={false}/></Notifications>);
 expect(screen.queryByRole('button',{name:'云台左转'})).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'云台右转'})).not.toBeInTheDocument();
 await unlock();
 fireEvent.keyDown(window,{key:'q',code:'KeyQ'});
 fireEvent.keyDown(window,{key:'ArrowUp',code:'ArrowUp'});
 await waitFor(()=>expect(calls.at(-1)?.values?.[1]).toBe(660));
 expect(calls.filter(c=>c.action==='send').every(c=>c.values?.[0]===0)).toBe(true);
});

test('three-axis arms omit wrist selection and preserve right elbow CAN slot',async()=>{
 const calls:{action:string;values?:number[]}[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{const body=JSON.parse(String(options?.body));calls.push(body);return new Response(JSON.stringify(body.action==='claim'?{lease:'fixture-lease'}:{}));});
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled profile="dual_arm" armJointNames={['arm_left_base','arm_left_shoulder','arm_left_elbow','arm_right_base','arm_right_shoulder','arm_right_elbow']}/></Notifications>);
 expect(screen.queryByRole('button',{name:'左腕'})).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'右腕'})).not.toBeInTheDocument();
 await unlock();
 fireEvent.click(screen.getByRole('button',{name:'右肘'}));
 fireEvent.keyDown(window,{key:'x',code:'KeyX'});
 await waitFor(()=>expect(calls.at(-1)?.values?.[4]).toBe(660));
 expect(calls.at(-1)?.values?.[12]).toBe(6);
});

// 电磁铁只使用现有正式租约；失焦释放后重新接管不能保留上次通电位。
test('magnet power clears when control is released and reclaimed',async()=>{
 const calls:{action:string;values?:number[]}[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
  if(!options?.body)return new Response('{}');
  const body=JSON.parse(String(options.body));calls.push(body);
  return new Response(JSON.stringify(body.action==='claim'?{lease:'fixture-lease'}:{}));
 });
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled profile="dual_arm" magnetsEnabled/></Notifications>);
 expect(screen.getByRole('button',{name:'左电磁铁'})).toBeDisabled();
 await unlock();
 fireEvent.click(screen.getByRole('button',{name:'左电磁铁'}));
 await waitFor(()=>expect(calls.at(-1)?.values?.[9]).toBe(1));
 fireEvent.click(screen.getByRole('button',{name:'右电磁铁'}));
 await waitFor(()=>expect(calls.at(-1)?.values?.[9]).toBe(3));
 fireEvent.blur(window);await screen.findByText('待解锁');
 await unlock();
 await waitFor(()=>expect(calls.at(-1)?.values?.[9]).toBe(0));
});

test('teaching previews never command motion',async()=>{
 const calls:{action:string;values?:number[]}[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
  if(!options?.body)return new Response(JSON.stringify({...Object.fromEntries(names.map(n=>[n,0])),arm_left_base_velocity_rad_s:1,arm_left_shoulder_velocity_rad_s:.35,arm_left_elbow_velocity_rad_s:.123,arm_left_wrist_velocity_rad_s:-.2}));
  const body=JSON.parse(String(options.body));calls.push(body);
  return new Response(JSON.stringify(body.action==='claim'?{lease:'fixture-lease'}:{}));
 });
 const names=['left','right'].flatMap(side=>['base','shoulder','elbow','wrist'].map(j=>'arm_'+side+'_'+j));
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled profile="dual_arm" magnetsEnabled teachingVisible remoteVisible={false} yawEnabled={false} pitchEnabled={false} armJointNames={names}/></Notifications>);
 const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));
 await unlock();
 click('关节微调');
 const elbow=await screen.findByLabelText('肘微调');
 await waitFor(()=>expect(elbow.hasAttribute('disabled')).toBe(false));
 expect(screen.getByText('-0.272')).toBeInTheDocument();
 expect(screen.getByText('-0.123')).toBeInTheDocument();
 expect(screen.getByText(/基座传动比/)).toBeInTheDocument();
 fireEvent.change(screen.getByLabelText('加速度上限'),{target:{value:'1.2'}});
 expect(screen.getByText('1.20 rad/s²')).toBeInTheDocument();
 const execute=screen.getByRole('button',{name:'执行目标'});
 const shoulder=screen.getByLabelText('肩微调');
 fireEvent.change(shoulder,{target:{value:String(180/Math.PI)}});
 await screen.findByText(/路径避碰已暂停/);
 await waitFor(()=>expect(execute.hasAttribute('disabled')).toBe(false));
 click('同步当前');
 fireEvent.change(elbow,{target:{value:'25'}});
 expect((elbow as HTMLInputElement).value).toBe('25');
 await screen.findByText(/路径避碰已暂停/);
 await waitFor(()=>expect(execute.hasAttribute('disabled')).toBe(false));
 click('右臂');
 await waitFor(()=>expect(calls.at(-1)?.values?.[12]).toBe(9));
 expect(calls.every(c=>!c.values||c.values[12]<12)).toBe(true);

});

test('a delayed acknowledgement and transient contention do not block fresh inputs',async()=>{
 const sent:number[]=[];
 let release=0,resolve!:(value:Response)=>void;
 const delayed=new Promise<Response>(r=>{resolve=r;});
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_,options)=>{
  const p=JSON.parse(String(options?.body));
  if(p.action==='claim')return new Response('{"lease":"fixture"}');
  if(p.action==='release'){release++;return new Response('{}');}
  sent.push(p.sequence);
  if(p.sequence===1)return delayed;
  if(p.sequence===2)return new Response('{"message":"runtime is busy"}',{status:409});
  return new Response('{}');
 });
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled/></Notifications>);
 fireEvent.click(screen.getByRole('button',{name:'发送解锁手势'}));
 await waitFor(()=>expect(sent.length).toBeGreaterThan(6));
 resolve(new Response('{}'));
 await waitFor(()=>expect(sent.length).toBeGreaterThan(9));
 expect(release).toBe(0);
 expect(screen.getByText('输入已接管')).toBeVisible();
});

test('a stalled connection stops quietly with bounded requests and no automatic claim',async()=>{
 const calls:string[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_,options)=>{
  const p=JSON.parse(String(options?.body));calls.push(p.action);
  if(p.action==='send')return new Promise<Response>(()=>{});
  return new Response('{"lease":"fixture"}');
 });
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled/></Notifications>);
 fireEvent.click(screen.getByRole('button',{name:'发送解锁手势'}));
 await screen.findByText('操控已暂停，请重新解锁。');
 expect(calls).toEqual(['claim','send','send','send','release']);
 expect(screen.queryByRole('alert')).toBeNull();
});

test('left teaching changes a moving target without resetting the ramp',async()=>{
 const frames:number[][]=[];
 const joints=Object.fromEntries(['left','right'].flatMap(side=>['base','shoulder','elbow','wrist'].map(j=>['arm_'+side+'_'+j,0])));
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
  if(!options?.body)return Response.json(joints);
  const body=JSON.parse(String(options.body));
  if(body.values?.[12]===12)frames.push(body.values);
  return Response.json(body.action==='claim'?{lease:'fixture-lease'}:{});
 });
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled profile="dual_arm" magnetsEnabled teachingVisible remoteVisible={false} yawEnabled={false} pitchEnabled={false} armJointNames={Object.keys(joints)}/></Notifications>);
 const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));
 await unlock();
 click('关节微调');
 const elbow=await screen.findByLabelText('肘微调');
 await waitFor(()=>expect(elbow).toBeEnabled());
 fireEvent.change(screen.getByLabelText('运动速度上限'),{target:{value:'1.2'}});
 fireEvent.change(elbow,{target:{value:'60'}});
 const execute=screen.getByRole('button',{name:'执行目标'});
 await waitFor(()=>expect(execute).toBeEnabled());
 await new Promise(resolve=>setTimeout(resolve,520));
 fireEvent.click(execute);
 await waitFor(()=>expect(frames.at(-1)?.[4]??0).toBeGreaterThan(10));
 fireEvent.change(elbow,{target:{value:'3'}});
 const update=screen.getByRole('button',{name:'更新目标'});
 await waitFor(()=>expect(update).toBeEnabled());
 const index=frames.length;
 fireEvent.click(update);
 await waitFor(()=>expect(frames.length).toBeGreaterThan(index+1));
 expect(frames[index][4]).toBeGreaterThanOrEqual(frames[index-1][4]);
 click('停止');
});

test('both attached locks the asymmetric grasp and losing one stops paired output',async()=>{
 const frames:number[][]=[];
 const names=['left','right'].flatMap(side=>['base','shoulder','elbow','wrist'].map(j=>'arm_'+side+'_'+j));
 const q=[0,1.1,1.35,-.2,0,.83,1.14,-.14];
 let attached=true;
 vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>{
  if(String(url).endsWith('/electromagnets'))return Response.json({});
  if(!options?.body)return Response.json({...Object.fromEntries(names.map((n,i)=>[n,q[i]])),both_attached:attached});
  const body=JSON.parse(String(options.body));
  if(body.values)frames.push(body.values);
  return Response.json(body.action==='claim'?{lease:'fixture-lease'}:{});
 });
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled profile="dual_arm" magnetsEnabled teachingVisible remoteVisible={false} yawEnabled={false} pitchEnabled={false} armJointNames={names}/></Notifications>);
 const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));
 await unlock();
 click('左电磁铁');click('右电磁铁');
 await screen.findByText(/双臂联动 · 左臂/);
 const z=screen.getByLabelText('目标Z') as HTMLInputElement;
 fireEvent.change(z,{target:{value:String(Number(z.value)+35)}});
 const execute=screen.getByRole('button',{name:'双臂同步执行'});
 await waitFor(()=>expect(execute).toBeEnabled());
 await new Promise(resolve=>setTimeout(resolve,520));
 fireEvent.click(execute);
 await waitFor(()=>expect(frames.at(-1)?.[12]).toBeGreaterThanOrEqual(49152));
 expect(frames.at(-1)?.[9]).toBe(3);
 attached=false;
 await screen.findByText(/双吸附解除/);
 await waitFor(()=>expect(frames.at(-1)?.[12]).toBe(8));
 expect(frames.some(f=>f[12]===12||f[12]===13)).toBe(false);
});

test('tab arrows and confirmation buttons keep browser keyboard behavior while controlling a robot', async () => {
 const {calls}=setup();
 await unlock();
 const tab=document.createElement('button');
 tab.setAttribute('role','tab');
 const dialog=document.createElement('div');
 dialog.setAttribute('role','dialog');
 const cancel=dialog.appendChild(document.createElement('button'));
 document.body.append(tab,dialog);
 try {
  expect(fireEvent.keyDown(tab,{key:'ArrowLeft',code:'ArrowLeft'})).toBe(true);
  expect(fireEvent.keyUp(tab,{key:'ArrowLeft',code:'ArrowLeft'})).toBe(true);
  expect(fireEvent.keyDown(cancel,{key:'Escape',code:'Escape'})).toBe(true);
  expect(fireEvent.keyDown(cancel,{key:' ',code:'Space'})).toBe(true);
  expect(fireEvent.keyUp(cancel,{key:' ',code:'Space'})).toBe(true);
  expect(calls.some(c=>c.action==='release')).toBe(false);
  fireEvent.keyDown(window,{key:'w',code:'KeyW'});
  await waitFor(()=>expect(calls.at(-1)?.values?.[2]).toBe(660));
  fireEvent.keyUp(cancel,{key:'w',code:'KeyW'});
  await waitFor(()=>expect(calls.at(-1)?.values?.[2]).toBe(0));
 } finally {
  tab.remove();
  dialog.remove();
 }
});

test('discarded packets do not acknowledge a remote session or automatically reclaim it', async () => {
 const actions:string[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_,options)=>{
  const {action}=JSON.parse(String(options?.body));
  actions.push(action);
  return Response.json(action==='claim'?{lease:'fixture'}:{dropped:true});
 });
 render(<Notifications><RobotControl robot="test" receiver="operator" enabled/></Notifications>);
 fireEvent.click(screen.getByRole('button',{name:'发送解锁手势'}));
 await screen.findByText('操控已暂停，请重新解锁。');
 expect(actions.filter(action=>action!=='send')).toEqual(['claim','release']);
 expect(actions).toContain('send');
 expect(screen.queryByText('再次解锁')).toBeNull();
});
